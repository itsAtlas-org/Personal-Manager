// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The microphone: the one the system uses, opened only while somebody asked PM to listen.
//!
//! Rust opens it, and no page or mod ever does (I-48): a webview's own way to it is refused in
//! `mods/engine.rs`. The sound stays in memory, as the 16 kHz the speech engine takes, and is gone once
//! it was heard, unless a recording is what was asked for.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};

use super::resample::Resampler;

/// How many samples ALSA holds, in four parts: a part is a twentieth of a second at 44.1 kHz. A power of
/// two, because some devices take nothing else.
const BUFFER: u32 = 8192;

/// Nothing at all for this long, not even silence, and the microphone is gone: macOS and Linux don't say
/// so when it is unplugged.
const GONE: Duration = Duration::from_secs(3);
/// How many times as long the first sound may take: the system may be asking the user first.
const FIRST: u32 = 20;

/// What comes from the microphone.
#[derive(Debug, PartialEq, Eq)]
pub enum Sound {
    /// 16 kHz, one channel.
    Piece(Vec<i16>),
    /// It was unplugged, or the system took it away. Nothing comes after it.
    Lost,
}

/// Why there is no sound to be had.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Deaf {
    /// This computer has no microphone, or none that is switched on.
    None,
    /// The system doesn't let PM use it.
    NotAllowed,
    Other(String),
}

impl std::fmt::Display for Deaf {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::None => f.write_str("PM can't find a microphone on this computer."),
            Self::NotAllowed => write!(
                f,
                "This computer doesn't let PM use the microphone. {ALLOW}"
            ),
            Self::Other(why) => write!(f, "PM couldn't open the microphone: {why}"),
        }
    }
}

/// Where the user lets PM use the microphone, on each system.
pub const ALLOW: &str = if cfg!(windows) {
    "Allow it in Windows Settings, under Privacy & security, Microphone."
} else if cfg!(target_os = "macos") {
    "Allow it in System Settings, under Privacy & Security, Microphone."
} else {
    "See that it is on in your sound settings."
};

/// An open microphone. **Dropping it closes it**, and returns once it is closed.
pub struct Microphone {
    pub sound: Receiver<Sound>,
    /// Going away is what tells the thread that holds the stream to end.
    keep: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Microphone {
    /// Open the microphone the system uses. **Blocking**, for a moment.
    pub fn open() -> Result<Self, Deaf> {
        let (give, sound) = mpsc::channel();
        let (keep, kept) = mpsc::channel::<()>();
        let (say, opened) = mpsc::channel();
        // A stream can't leave the thread it was made on, on some systems.
        let thread = std::thread::Builder::new()
            .name("pm-microphone".into())
            .spawn(move || {
                let pieces = Arc::new(AtomicU64::new(0));
                let stream = match stream(&give, &pieces) {
                    Ok(stream) => stream,
                    Err(deaf) => {
                        let _ = say.send(Err(deaf));
                        return;
                    }
                };
                let _ = say.send(Ok(()));
                let lost = goes_quiet(&kept, &pieces, GONE);
                // Before it is told: on Linux one that is gone keeps a whole core busy.
                drop(stream);
                if lost {
                    let _ = give.send(Sound::Lost);
                }
            })
            .map_err(|e| Deaf::Other(e.to_string()))?;
        opened
            .recv()
            .unwrap_or_else(|_| Err(Deaf::Other("it didn't answer".into())))?;
        Ok(Self {
            sound,
            keep: Some(keep),
            thread: Some(thread),
        })
    }

    /// One that gives what a test puts in.
    #[cfg(test)]
    pub fn scripted() -> (Sender<Sound>, Self) {
        let (give, sound) = mpsc::channel();
        let mic = Self {
            sound,
            keep: None,
            thread: None,
        };
        (give, mic)
    }
}

impl Drop for Microphone {
    fn drop(&mut self) {
        self.keep = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Wait until nobody wants the microphone any more, which is false, or until no piece has come for `gone`.
fn goes_quiet(kept: &Receiver<()>, pieces: &AtomicU64, gone: Duration) -> bool {
    let mut before = 0;
    let mut waited = 0;
    while let Err(RecvTimeoutError::Timeout) = kept.recv_timeout(gone) {
        let now = pieces.load(Ordering::Relaxed);
        waited += 1;
        if now == before && (now > 0 || waited >= FIRST) {
            return true;
        }
        before = now;
    }
    false
}

fn stream(sound: &Sender<Sound>, pieces: &Arc<AtomicU64>) -> Result<cpal::Stream, Deaf> {
    let device = cpal::default_host()
        .default_input_device()
        .ok_or(Deaf::None)?;
    let supported = device.default_input_config().map_err(|e| match e {
        cpal::DefaultStreamConfigError::BackendSpecific { err } => refused(err.description),
        _ => Deaf::None,
    })?;
    let mut config = supported.config();
    let format = supported.sample_format();
    let (sound, pieces) = (sound.clone(), pieces.clone());
    let give = move |piece: Sound| {
        pieces.fetch_add(1, Ordering::Relaxed);
        let _ = sound.send(piece);
    };
    // ALSA would otherwise take the longest buffer there is, and a sound server's is two seconds: the
    // words would come that much later. A device that refuses this one gets its own.
    if cfg!(target_os = "linux") {
        config.buffer_size = cpal::BufferSize::Fixed(BUFFER);
        if let Ok(stream) = begin(&device, &config, format, give.clone()) {
            return Ok(stream);
        }
        config.buffer_size = cpal::BufferSize::Default;
    }
    begin(&device, &config, format, give)
}

/// Listen to `device`, and hand over what comes from it.
pub(super) fn begin(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    format: SampleFormat,
    give: impl Fn(Sound) + Clone + Send + 'static,
) -> Result<cpal::Stream, Deaf> {
    let stream = match format {
        SampleFormat::I8 => listen::<i8>(device, config, give),
        SampleFormat::I16 => listen::<i16>(device, config, give),
        SampleFormat::I24 => listen::<cpal::I24>(device, config, give),
        SampleFormat::I32 => listen::<i32>(device, config, give),
        SampleFormat::I64 => listen::<i64>(device, config, give),
        SampleFormat::U8 => listen::<u8>(device, config, give),
        SampleFormat::U16 => listen::<u16>(device, config, give),
        SampleFormat::U32 => listen::<u32>(device, config, give),
        SampleFormat::U64 => listen::<u64>(device, config, give),
        SampleFormat::F32 => listen::<f32>(device, config, give),
        SampleFormat::F64 => listen::<f64>(device, config, give),
        other => Err(Deaf::Other(format!(
            "it speaks a format PM doesn't know ({other})"
        ))),
    }?;
    stream.play().map_err(|e| match e {
        cpal::PlayStreamError::DeviceNotAvailable => Deaf::None,
        cpal::PlayStreamError::BackendSpecific { err } => refused(err.description),
    })?;
    Ok(stream)
}

fn listen<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    give: impl Fn(Sound) + Clone + Send + 'static,
) -> Result<cpal::Stream, Deaf>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let mut to = Resampler::new(config.sample_rate.0, config.channels);
    let lost = give.clone();
    let heard = move |sound: &[T], _: &cpal::InputCallbackInfo| {
        let mut piece = Vec::new();
        to.take(sound.iter().map(|s| f32::from_sample(*s)), &mut piece);
        if !piece.is_empty() {
            give(Sound::Piece(piece));
        }
    };
    let mut said = false;
    let trouble = move |e: cpal::StreamError| match e {
        cpal::StreamError::DeviceNotAvailable => {
            lost(Sound::Lost);
        }
        // A gap in the sound, as when the computer was too busy for a moment, and it goes on by itself. Or
        // the microphone is gone, and this comes without an end until [`goes_quiet`] notices.
        cpal::StreamError::BackendSpecific { err } => {
            if !said {
                eprintln!("[speech] listening: {}", err.description);
            }
            said = true;
            // On Windows nothing goes on: cpal has stopped listening by the time it says this.
            if cfg!(windows) {
                lost(Sound::Lost);
            }
        }
    };
    device
        .build_input_stream(config, heard, trouble, None)
        .map_err(|e| match e {
            cpal::BuildStreamError::DeviceNotAvailable => Deaf::None,
            cpal::BuildStreamError::BackendSpecific { err } => refused(err.description),
            other => Deaf::Other(other.to_string()),
        })
}

/// A system's own words for why, and Windows' "access is denied" for what it is.
fn refused(why: String) -> Deaf {
    if why.contains("0x80070005") {
        Deaf::NotAllowed
    } else {
        Deaf::Other(why)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_says_where_to_allow_it() {
        let deaf = refused("Access is denied. (0x80070005)".into());
        assert_eq!(deaf, Deaf::NotAllowed);
        assert!(deaf.to_string().ends_with(ALLOW));
        assert_eq!(refused("busy".into()), Deaf::Other("busy".into()));
    }

    #[test]
    fn one_that_stops_giving_sound_is_gone() {
        let gone = Duration::from_millis(250);
        let pieces = Arc::new(AtomicU64::new(0));
        let (keep, kept) = mpsc::channel::<()>();
        let sound = pieces.clone();
        let speaker = std::thread::spawn(move || {
            for _ in 0..100 {
                sound.fetch_add(1, Ordering::Relaxed);
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let began = std::time::Instant::now();
        assert!(goes_quiet(&kept, &pieces, gone));
        assert!(
            began.elapsed() >= Duration::from_millis(500),
            "it had sound"
        );
        speaker.join().unwrap();

        // Before the first one the system may be asking the user, for a while.
        pieces.store(0, Ordering::Relaxed);
        let began = std::time::Instant::now();
        assert!(goes_quiet(&kept, &pieces, Duration::from_millis(5)));
        assert!(began.elapsed() >= Duration::from_millis(5) * FIRST);
        drop(keep);
        assert!(
            !goes_quiet(&kept, &pieces, gone),
            "nobody wants it any more"
        );
    }

    /// The person opens the microphone (I-48): these two files do it for them, and nothing else in PM does. A new caller is a decision, not an accident.
    #[test]
    fn two_commands_open_it_and_nothing_else_does() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        assert!(files.len() > 200, "the tree was read");
        let mut names: Vec<String> = files
            .iter()
            // A test that is run by hand opens it too.
            .filter(|path| !path.to_string_lossy().ends_with("tests.rs"))
            .filter(|path| {
                let text = std::fs::read_to_string(path).unwrap();
                [
                    "Microphone::open",
                    "SystemSound::open",
                    "cpal::",
                    "pulseaudio::",
                ]
                .iter()
                .any(|name| text.contains(name))
            })
            .map(|path| {
                path.strip_prefix(&root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            })
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "commands/meetings.rs",
                // The sentences PM learns a voice from.
                "commands/own_voice.rs",
                "commands/voice.rs",
                // What PM says. Never the microphone.
                "speech/loudspeaker.rs",
                "speech/microphone.rs",
                // What the computer plays, for a meeting. Never the microphone.
                "speech/system_sound.rs",
                "speech/system_sound/linux.rs",
                "speech/system_sound/macos.rs",
                "speech/system_sound/windows.rs",
            ]
        );
    }

    /// The real way in, with a file in the place of a microphone. By hand, on Linux:
    ///   ALSA_CONFIG_PATH=/a/config/whose/default/reads/a/file cargo test … a_real_microphone -- --ignored
    #[test]
    #[ignore = "needs a microphone, or an ALSA configuration that passes for one"]
    fn by_hand_a_real_microphone_gives_sound() {
        let mic = Microphone::open().unwrap();
        let mut heard = 0;
        while heard < super::super::SAMPLE_RATE {
            match mic.sound.recv_timeout(std::time::Duration::from_secs(5)) {
                Ok(Sound::Piece(piece)) => heard += piece.len(),
                other => panic!("{other:?}"),
            }
        }
        drop(mic);
    }
}
