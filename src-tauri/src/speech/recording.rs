// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The recording ElevenLabs keeps of each of its voices, so that somebody can hear one before they choose it.
//! It costs nothing. PM asks for it at the address ElevenLabs' list named, without the key, and only where
//! ElevenLabs keeps them ([`is_one`]).

use std::io::Cursor;
use std::time::Duration;

use futures_util::StreamExt;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as Undecoded;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

use super::aloud::{Out, Sentence, Voice};
use super::{line, Trouble};

/// The most one may be. They are some seconds long, and a tenth of this.
const MOST: usize = 8 << 20;
/// So much of it is heard. A file that small can hold hours.
const LONGEST: Duration = Duration::from_secs(60);
/// How long it may take to come.
const PATIENCE: Duration = Duration::from_secs(20);

const DID_NOT_COME: &str = "The recording of this voice didn't come. Try again in a moment.";
const UNREADABLE: &str = "PM can't play the recording of this voice.";

/// Whether `url` is where ElevenLabs keeps the recordings of its voices.
pub fn is_one(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    let plain = url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    plain
        && match url.host_str() {
            Some("storage.googleapis.com") => url.path().starts_with("/eleven-public-"),
            Some(host) => host.ends_with(".elevenlabs.io"),
            None => false,
        }
}

/// Plays the one at `url`, once, whatever it is given to say.
pub struct Recording {
    /// Until it was played.
    url: Option<String>,
}

impl Recording {
    /// `None` when that isn't one.
    pub fn at(url: &str) -> Option<Self> {
        is_one(url).then(|| Self {
            url: Some(url.into()),
        })
    }
}

impl Voice for Recording {
    fn say(&mut self, _: &[Sentence], out: &mut Out) -> Result<(), Trouble> {
        let Some(url) = self.url.take() else {
            return Ok(());
        };
        let bytes = tauri::async_runtime::block_on(fetch(&url))
            .ok_or_else(|| Trouble::Other(DID_NOT_COME.into()))?;
        play(bytes, LONGEST, out)
    }
}

async fn fetch(url: &str) -> Option<Vec<u8>> {
    let coming = async {
        // Follows no redirect, so it stays where ElevenLabs keeps them.
        let response = line::HTTP.get(url).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(piece) = stream.next().await {
            bytes.extend_from_slice(&piece.ok()?);
            if bytes.len() > MOST {
                return None;
            }
        }
        Some(bytes)
    };
    tokio::time::timeout(PATIENCE, coming).await.ok()?
}

/// The sound in `bytes`, an MP3, to `out`, but no more than `longest` of it.
fn play(bytes: Vec<u8>, longest: Duration, out: &mut Out) -> Result<(), Trouble> {
    let unreadable = || Trouble::Other(UNREADABLE.into());
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut format = symphonia::default::get_probe()
        .probe(
            Hint::new().with_extension("mp3"),
            source,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|_| unreadable())?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(unreadable)?;
    let id = track.id;
    let params = track.codec_params.as_ref().and_then(|p| p.audio());
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(
            params.ok_or_else(unreadable)?,
            &AudioDecoderOptions::default(),
        )
        .map_err(|_| unreadable())?;
    let mut heard = 0.0;
    // What breaks off in the middle is heard until there.
    while heard < longest.as_secs_f64() {
        let Ok(Some(packet)) = format.next_packet() else {
            break;
        };
        if packet.track_id != id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(Undecoded::DecodeError(_) | Undecoded::IoError(_)) => continue,
            Err(_) => break,
        };
        let (rate, channels) = (decoded.spec().rate(), decoded.spec().channels().count());
        let mut all: Vec<f32> = Vec::new();
        decoded.copy_to_vec_interleaved(&mut all);
        let one: Vec<f32> = all
            .chunks(channels.max(1))
            .map(|c| (c.iter().sum::<f32>() / c.len() as f32).clamp(-1.0, 1.0))
            .collect();
        heard += one.len() as f64 / f64::from(rate.max(1));
        if !out.give(rate, one) {
            return Ok(());
        }
    }
    (heard > 0.0).then_some(()).ok_or_else(unreadable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_elevenlabs_keeps_is_asked_for() {
        for url in [
            "https://storage.googleapis.com/eleven-public-prod/premade/voices/a1/b.mp3",
            "https://api.us.elevenlabs.io/v1/voices/a1/preview.mp3?x=1",
        ] {
            assert!(is_one(url), "{url}");
            assert!(Recording::at(url).is_some());
        }
        for url in [
            "http://storage.googleapis.com/eleven-public-prod/a.mp3",
            "https://storage.googleapis.com/somebody/eleven-public-prod/a.mp3",
            "https://storage.googleapis.com.example.com/eleven-public-prod/a.mp3",
            "https://elevenlabs.io.example.com/a.mp3",
            "https://notelevenlabs.io/a.mp3",
            "https://api.elevenlabs.io:8443/a.mp3",
            "https://api.elevenlabs.io@example.com/a.mp3",
            "https://127.0.0.1/a.mp3",
            "file:///etc/passwd",
            "",
        ] {
            assert!(!is_one(url), "{url}");
            assert!(Recording::at(url).is_none());
        }
    }

    /// A made-up tone of half a second, in two channels.
    const TONE: &[u8] = include_bytes!("../../tests/golden/tone.mp3");

    #[test]
    fn an_mp3_is_heard_as_one_channel_at_its_own_speed() {
        let (sound, _, mut out) = Out::scripted();
        play(TONE.to_vec(), LONGEST, &mut out).unwrap();
        let heard = sound();
        assert!(heard.iter().all(|(rate, _)| *rate == 22_050));
        let samples: Vec<f32> = heard.into_iter().flat_map(|(_, s)| s).collect();
        let seconds = samples.len() as f64 / 22_050.0;
        assert!((0.45..0.65).contains(&seconds), "{seconds}");
        let loudest = samples.iter().fold(0.0f32, |most, s| most.max(s.abs()));
        assert!((0.15..0.5).contains(&loudest), "{loudest}");

        // One that goes on for too long is broken off.
        let (sound, _, mut out) = Out::scripted();
        play(TONE.to_vec(), Duration::from_millis(100), &mut out).unwrap();
        let samples: usize = sound().iter().map(|(_, s)| s.len()).sum();
        let seconds = samples as f64 / 22_050.0;
        assert!((0.1..0.2).contains(&seconds), "{seconds}");
    }

    /// The page asks for a sample of some sentences, whichever way a voice is heard.
    #[test]
    fn it_is_heard_once_however_much_there_is_to_say() {
        let mut played = Recording { url: None };
        let (sound, _, mut out) = Out::scripted();
        let sentence = Sentence {
            text: "Hello.".into(),
            tone: None,
        };
        played.say(&[sentence], &mut out).unwrap();
        assert!(sound().is_empty());
    }

    #[test]
    fn what_is_no_recording_says_so() {
        for bytes in [&b""[..], b"<html>Not found</html>", &[0xff; 3_000]] {
            let (sound, _, mut out) = Out::scripted();
            let why = play(bytes.to_vec(), LONGEST, &mut out).unwrap_err();
            assert_eq!(why.to_string(), UNREADABLE);
            assert!(sound().is_empty());
        }
        // Cut off in the middle it is heard until there, and nobody is told of it.
        let (sound, hush, mut out) = Out::scripted();
        play(TONE[..TONE.len() / 2].to_vec(), LONGEST, &mut out).unwrap();
        assert!(!sound().is_empty());
        hush.store(true, std::sync::atomic::Ordering::SeqCst);
        play(TONE.to_vec(), LONGEST, &mut out).unwrap();
        assert!(sound().is_empty());
    }
}
