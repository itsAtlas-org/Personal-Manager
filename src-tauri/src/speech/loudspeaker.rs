// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The loudspeaker: the one the system uses, open only while PM has something to say aloud.
//!
//! What is to be heard waits in memory in the device's own rate, and the device takes it from there. When
//! nothing waits it plays silence, so a sentence that is still being made leaves a gap and no noise.

use std::collections::VecDeque;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

use super::resample::Resampler;
use super::Trouble;

/// How many samples ALSA holds, in four parts. A sound server's own choice is two seconds, and PM would go
/// on speaking for that long after it was told to stop.
const BUFFER: u32 = 8192;
/// A device that takes no sound for this long is gone: not every system says so.
const GONE: Duration = Duration::from_secs(5);
/// How long the sound takes to die away when it is cut short, in seconds. Cut at once it would click.
const FADE: f64 = 0.03;
/// The most that is waited for a device to play what it has taken.
const LATEST: Duration = Duration::from_millis(600);

/// What waits to be heard.
struct Waiting {
    sound: VecDeque<f32>,
    /// How many samples were ever put in, and taken out.
    put: u64,
    taken: u64,
    /// How long after it was taken a sample is heard, as far as the device says.
    late: Duration,
    asked: Instant,
    lost: bool,
}

#[derive(Clone)]
pub struct Queue(Arc<Mutex<Waiting>>);

impl Queue {
    fn new() -> Self {
        Self(Arc::new(Mutex::new(Waiting {
            sound: VecDeque::new(),
            put: 0,
            taken: 0,
            late: Duration::ZERO,
            asked: Instant::now(),
            lost: false,
        })))
    }

    /// The device wants `out` filled, which is heard `late` from now.
    fn fill(&self, out: impl Iterator<Item = impl FnOnce(f32)>, late: Duration) {
        let mut waiting = self.0.lock().unwrap();
        waiting.asked = Instant::now();
        waiting.late = late.min(LATEST);
        for put in out {
            match waiting.sound.pop_front() {
                Some(sample) => {
                    waiting.taken += 1;
                    put(sample);
                }
                None => put(0.0),
            }
        }
    }
}

/// An open loudspeaker. **Dropping it closes it.**
pub struct Loudspeaker {
    queue: Queue,
    rate: u32,
    /// Turns sound of the first number of samples a second into the device's.
    to: Option<(u32, Resampler)>,
    /// Going away is what tells the thread that holds the stream to end.
    keep: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Loudspeaker {
    /// Open the loudspeaker the system uses. **Blocking**, for a moment.
    pub fn open() -> Result<Self, Trouble> {
        let queue = Queue::new();
        let (keep, kept) = mpsc::channel::<()>();
        let (say, opened) = mpsc::channel();
        let theirs = queue.clone();
        // A stream can't leave the thread it was made on, on some systems.
        let thread = std::thread::Builder::new()
            .name("pm-loudspeaker".into())
            .spawn(move || hold(&theirs, &say, &kept))
            .map_err(|e| mute(&e.to_string()))?;
        let rate = opened
            .recv()
            .unwrap_or_else(|_| Err(mute("it didn't answer")))?;
        Ok(Self {
            queue,
            rate,
            to: None,
            keep: Some(keep),
            thread: Some(thread),
        })
    }

    /// One whose device is a test, which takes what it wants from the [`Queue`].
    #[cfg(test)]
    pub fn scripted(rate: u32) -> (Queue, Self) {
        let queue = Queue::new();
        let speaker = Self {
            queue: queue.clone(),
            rate,
            to: None,
            keep: None,
            thread: None,
        };
        (queue, speaker)
    }

    /// Have `sound` heard after what already waits. Returns where it begins, as [`Self::heard`] counts.
    pub fn add(&mut self, rate: u32, sound: &[f32]) -> u64 {
        if self.to.as_ref().is_none_or(|(of, _)| *of != rate) {
            self.to = Some((rate, Resampler::to(rate, self.rate, 1)));
        }
        let mut new = Vec::new();
        if let Some((_, to)) = &mut self.to {
            to.take(sound.iter().copied(), &mut new);
        }
        let mut waiting = self.queue.0.lock().unwrap();
        let begins = waiting.put;
        waiting.put += new.len() as u64;
        waiting
            .sound
            .extend(new.into_iter().map(|s| f32::from(s) / 32_768.0));
        begins
    }

    /// How many samples the device has taken.
    pub fn heard(&self) -> u64 {
        self.queue.0.lock().unwrap().taken
    }

    /// Whether it has taken all there was.
    pub fn is_done(&self) -> bool {
        self.queue.0.lock().unwrap().sound.is_empty()
    }

    /// How long `samples` of its own take.
    pub fn time_of(&self, samples: u64) -> Duration {
        Duration::from_secs_f64(samples as f64 / f64::from(self.rate))
    }

    /// Whether it was unplugged, or takes nothing any more.
    pub fn is_lost(&self) -> bool {
        let waiting = self.queue.0.lock().unwrap();
        waiting.lost || waiting.asked.elapsed() > GONE
    }

    /// Wait until what the device has taken was heard.
    pub fn rest(&self) {
        let late = self.queue.0.lock().unwrap().late;
        std::thread::sleep(late);
    }

    /// Let the sound die away, and forget the rest of it.
    pub fn hush(&self) {
        let fade = (FADE * f64::from(self.rate)) as usize;
        {
            let mut waiting = self.queue.0.lock().unwrap();
            waiting.sound.truncate(fade);
            for (i, sample) in waiting.sound.iter_mut().enumerate() {
                *sample *= 1.0 - i as f32 / fade as f32;
            }
        }
        let began = Instant::now();
        while !self.is_done() && began.elapsed() < LATEST {
            std::thread::sleep(Duration::from_millis(5));
        }
        self.rest();
    }
}

impl Drop for Loudspeaker {
    fn drop(&mut self) {
        self.keep = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn mute(why: &str) -> Trouble {
    Trouble::Other(format!("PM couldn't open the loudspeaker: {why}"))
}

fn none() -> Trouble {
    Trouble::Other("PM can't find a loudspeaker on this computer.".into())
}

/// Hold the stream until nobody wants it any more.
fn hold(queue: &Queue, say: &Sender<Result<u32, Trouble>>, kept: &Receiver<()>) {
    match stream(queue) {
        Ok((_stream, rate)) => {
            // Opening may have taken a while, and that isn't the device being gone.
            queue.0.lock().unwrap().asked = Instant::now();
            let _ = say.send(Ok(rate));
            let _ = kept.recv();
        }
        Err(trouble) => {
            let _ = say.send(Err(trouble));
        }
    }
}

/// The stream, and how many samples a second it takes.
fn stream(queue: &Queue) -> Result<(cpal::Stream, u32), Trouble> {
    let device = cpal::default_host()
        .default_output_device()
        .ok_or_else(none)?;
    let supported = device.default_output_config().map_err(|e| match e {
        cpal::DefaultStreamConfigError::BackendSpecific { err } => mute(&err.description),
        _ => none(),
    })?;
    let mut config = supported.config();
    let format = supported.sample_format();
    let rate = config.sample_rate.0;
    if cfg!(target_os = "linux") {
        config.buffer_size = cpal::BufferSize::Fixed(BUFFER);
        if let Ok(stream) = begin(&device, &config, format, queue) {
            return Ok((stream, rate));
        }
        config.buffer_size = cpal::BufferSize::Default;
    }
    begin(&device, &config, format, queue).map(|stream| (stream, rate))
}

fn begin(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    format: SampleFormat,
    queue: &Queue,
) -> Result<cpal::Stream, Trouble> {
    let stream = match format {
        SampleFormat::I8 => play::<i8>(device, config, queue),
        SampleFormat::I16 => play::<i16>(device, config, queue),
        SampleFormat::I24 => play::<cpal::I24>(device, config, queue),
        SampleFormat::I32 => play::<i32>(device, config, queue),
        SampleFormat::I64 => play::<i64>(device, config, queue),
        SampleFormat::U8 => play::<u8>(device, config, queue),
        SampleFormat::U16 => play::<u16>(device, config, queue),
        SampleFormat::U32 => play::<u32>(device, config, queue),
        SampleFormat::U64 => play::<u64>(device, config, queue),
        SampleFormat::F32 => play::<f32>(device, config, queue),
        SampleFormat::F64 => play::<f64>(device, config, queue),
        other => Err(mute(&format!(
            "it speaks a format PM doesn't know ({other})"
        ))),
    }?;
    stream.play().map_err(|e| match e {
        cpal::PlayStreamError::DeviceNotAvailable => none(),
        cpal::PlayStreamError::BackendSpecific { err } => mute(&err.description),
    })?;
    Ok(stream)
}

fn play<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    queue: &Queue,
) -> Result<cpal::Stream, Trouble>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = usize::from(config.channels.max(1));
    let (theirs, lost) = (queue.clone(), queue.clone());
    let wanted = move |out: &mut [T], info: &cpal::OutputCallbackInfo| {
        let times = info.timestamp();
        let late = times.playback.duration_since(&times.callback);
        let frames = out.chunks_mut(channels);
        theirs.fill(
            frames.map(|frame| move |sample| put(frame, sample)),
            late.unwrap_or_default(),
        );
    };
    let mut said = false;
    let trouble = move |e: cpal::StreamError| match e {
        cpal::StreamError::DeviceNotAvailable => lost.0.lock().unwrap().lost = true,
        // A gap, as when the computer was too busy for a moment, and it goes on by itself. On Windows cpal
        // has stopped by the time it says this.
        cpal::StreamError::BackendSpecific { err } => {
            if !said {
                eprintln!("[speech] speaking: {}", err.description);
            }
            said = true;
            if cfg!(windows) {
                lost.0.lock().unwrap().lost = true;
            }
        }
    };
    device
        .build_output_stream(config, wanted, trouble, None)
        .map_err(|e| match e {
            cpal::BuildStreamError::DeviceNotAvailable => none(),
            cpal::BuildStreamError::BackendSpecific { err } => mute(&err.description),
            other => mute(&other.to_string()),
        })
}

/// A sample in front, left and right. Whatever other loudspeakers there are stay silent.
fn put<T: SizedSample + FromSample<f32>>(frame: &mut [T], sample: f32) {
    for (channel, out) in frame.iter_mut().enumerate() {
        *out = T::from_sample(if channel < 2 { sample } else { 0.0 });
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    impl Queue {
        /// What a device would get that asks for `count` samples now.
        pub fn take(&self, count: usize) -> Vec<f32> {
            let mut out = vec![9.0; count];
            self.fill(
                out.iter_mut().map(|o| move |s| *o = s),
                Duration::from_millis(1),
            );
            out
        }

        pub fn lose(&self) {
            self.0.lock().unwrap().lost = true;
        }
    }

    #[test]
    fn what_is_put_in_comes_out_in_order_and_then_silence() {
        let (queue, mut speaker) = Loudspeaker::scripted(24_000);
        assert_eq!(speaker.add(24_000, &[0.5; 100]), 0);
        assert_eq!(speaker.add(24_000, &[-0.25; 50]), 100);
        assert_eq!(queue.take(60), [0.5; 60]);
        assert!(!speaker.is_done() && speaker.heard() == 60);
        let rest = queue.take(100);
        assert_eq!(rest[..40], [0.5; 40]);
        assert_eq!(rest[40..90], [-0.25; 50]);
        assert_eq!(rest[90..], [0.0; 10]);
        assert!(speaker.is_done() && !speaker.is_lost());
        // Silence isn't counted as heard.
        assert_eq!(speaker.heard(), 150);
        assert_eq!(speaker.time_of(24_000), Duration::from_secs(1));
    }

    #[test]
    fn a_second_is_a_second_whatever_the_device_takes() {
        for (rate, device) in [(44_100, 48_000), (24_000, 44_100), (24_000, 48_000)] {
            let (_, mut speaker) = Loudspeaker::scripted(device);
            speaker.add(rate, &vec![0.1; rate as usize]);
            let put = speaker.queue.0.lock().unwrap().put;
            assert!(u64::from(device) - put < 200, "{rate} to {device}: {put}");
        }
    }

    #[test]
    fn told_to_be_quiet_it_dies_away_and_forgets_the_rest() {
        let (queue, mut speaker) = Loudspeaker::scripted(24_000);
        speaker.add(24_000, &[0.5; 24_000]);
        let device = std::thread::spawn(move || {
            let mut out = Vec::new();
            for _ in 0..40 {
                out.extend(queue.take(240));
                std::thread::sleep(Duration::from_millis(5));
            }
            out
        });
        std::thread::sleep(Duration::from_millis(30));
        speaker.hush();
        assert!(speaker.is_done());
        let out = device.join().unwrap();
        let last = out.iter().rposition(|s| *s != 0.0).unwrap();
        assert!(last < 15_000 && out[last] < 0.01, "{last}: {}", out[last]);
        let steps = out.windows(2).map(|w| (w[1] - w[0]).abs());
        assert!(steps.fold(0.0, f32::max) < 0.01, "no click");
    }

    #[test]
    fn the_sound_comes_from_the_front() {
        let mut frame = [0.0f32; 6];
        put(&mut frame, 0.5);
        assert_eq!(frame, [0.5, 0.5, 0.0, 0.0, 0.0, 0.0]);
        let mut one = [0i16; 1];
        put(&mut one, 0.5);
        assert_eq!(one, [16_384]);
    }
}
