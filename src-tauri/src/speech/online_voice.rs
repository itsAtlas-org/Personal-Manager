// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An answer of the assistant read aloud by a company on the internet. **Off until the user chooses it**:
//! then what PM says to them is sent, a few sentences at a time, to the one company they chose, and Settings
//! and the bar above the assistant say so. Each time asks the daily limit (`llm_gateway::speech_call`) and
//! is booked by its letters, whether or not it was heard to its end: the company is paid for it either way.

use std::time::{Duration, Instant};

use chrono::Datelike;
use futures_util::StreamExt;

use super::aloud::{Out, Sentence, Voice};
use super::choice::CloudVoice;
use super::cloud::{bill, may_ask_again, said, Book, Still};
use super::tone::{in_tone, takes_tone};
use super::{spoken, Trouble};
use crate::llm_gateway::{speech_call, CloudProvider};
use crate::openrouter::{self, Usage};
use crate::secret::Secret;
use crate::{elevenlabs_speech, error};

/// So much of a sentence is there before the first of it is heard, in seconds: the rest comes faster than it
/// is spoken, and a gap after the first word would be worse than a moment more.
const FIRST: f64 = 0.25;
/// How long the company may leave a sentence without any more of its sound.
const PATIENCE: Duration = Duration::from_secs(15);
/// How often PM looks whether anybody still listens.
const LOOK: Duration = Duration::from_millis(100);
/// The pause after a sentence, in seconds. The voices leave some of it themselves.
const PAUSE: f64 = 0.12;
/// So many letters are read in one go, about a quarter of a minute. More would be money for nothing when the
/// person stops it.
const IN_ONE_GO: usize = 250;

/// Sound on its way: 16-bit samples, little-endian.
pub struct Coming {
    pub response: reqwest::Response,
    pub rate: u32,
    pub channels: usize,
}

impl Coming {
    /// What `response` says of its sound in its header, as `audio/pcm;rate=24000;channels=1`. Anything but
    /// plain sound is an error: played as if it were, it would be a loud noise.
    pub fn of(response: reqwest::Response) -> error::Result<Self> {
        let kind = response.headers().get(reqwest::header::CONTENT_TYPE);
        let kind = kind.and_then(|k| k.to_str().ok()).unwrap_or_default();
        let (rate, channels) = plain_sound(&kind.to_ascii_lowercase()).ok_or_else(|| {
            error::Error::Other("The answer had a sound in it that PM can't play.".into())
        })?;
        Ok(Self {
            response,
            rate,
            channels,
        })
    }
}

/// How many samples a second, and of how many channels. Where it isn't said it is what these companies all
/// give.
fn plain_sound(kind: &str) -> Option<(u32, usize)> {
    let mut parts = kind.split(';').map(str::trim);
    if !matches!(
        parts.next(),
        Some("audio/pcm" | "audio/l16" | "audio/x-pcm")
    ) {
        return None;
    }
    let (mut rate, mut channels) = (24_000, 1);
    for part in parts {
        match part.split_once('=') {
            Some(("rate", n)) => rate = n.trim_matches('"').parse().ok()?,
            Some(("channels", n)) => channels = n.trim_matches('"').parse().ok()?,
            _ => {}
        }
    }
    ((8_000..=192_000).contains(&rate) && (1..=8).contains(&channels)).then_some((rate, channels))
}

/// Somebody at a company, for one answer.
pub struct Online {
    pub by: CloudProvider,
    pub key: Secret,
    pub voice: CloudVoice,
    pub speed: f32,
    /// The user's language, for words that could be of any.
    pub own: String,
    /// Whether it is still the user's choice. Asked before each sentence.
    pub still: Still,
    pub book: Book,
    /// What was read before, which the next sentence sounds better with.
    pub so_far: String,
}

impl Voice for Online {
    fn in_one_go(&self) -> usize {
        IN_ONE_GO
    }

    fn say(&mut self, sentences: &[Sentence], out: &mut Out) -> Result<(), Trouble> {
        if !(self.still)() {
            return Err(Trouble::Unpaid(format!(
                "PM no longer sends what it says to {}.",
                self.by.display_name()
            )));
        }
        let (text, before, language) = self.next(sentences);
        if text.is_empty() {
            return Ok(());
        }
        tauri::async_runtime::block_on(async {
            let mut tries = 0;
            let coming = loop {
                tries += 1;
                match self.ask(&text, &before, &language).await {
                    Ok(coming) => break coming,
                    Err(e) if tries < 3 && may_ask_again(&e) && out.wanted() => {
                        tokio::time::sleep(Duration::from_millis(500 * tries)).await;
                    }
                    Err(e) => return Err(said(self.by, &e)),
                }
            };
            self.pass_on(coming, out).await
        })
    }
}

impl Online {
    /// What is sent for `sentences`, nothing where none has a word in it, then what was read before them, and
    /// the language of it all.
    fn next(&mut self, sentences: &[Sentence]) -> (String, String, String) {
        let before = self.so_far.clone();
        for sentence in sentences {
            self.so_far.push_str(&sentence.text);
            self.so_far.push(' ');
        }
        let language = spoken::language_of(&self.so_far, &self.own);
        let takes_tone = takes_tone(&self.voice.model);
        let this_year = chrono::Local::now().year();
        let said: Vec<String> = sentences
            .iter()
            // A company reads amounts and times by itself, and PM's own way to write a day it may get wrong.
            .map(|s| {
                (
                    spoken::in_words(&s.text, &language, false, this_year),
                    s.tone,
                )
            })
            .filter(|(text, _)| text.chars().any(char::is_alphanumeric))
            .map(|(text, tone)| match takes_tone {
                true => in_tone(&text, tone),
                false => text,
            })
            .collect();
        let before = match takes_tone {
            true => in_tone(&before, None),
            false => before,
        };
        (said.join(" "), before, language)
    }

    /// Ask for the sound of `text`, and book it once the company has said yes.
    async fn ask(&self, text: &str, before: &str, language: &str) -> error::Result<Coming> {
        let began = Instant::now();
        let (key, voice) = (self.key.expose(), &self.voice);
        let speed = voice.speeds.map(|(low, high)| self.speed.clamp(low, high));
        let model = &voice.model;
        let answer = match self.by {
            CloudProvider::ElevenLabs => {
                let how = elevenlabs_speech::How {
                    voice: &voice.voice,
                    language,
                    before,
                };
                speech_call(self.by, model, elevenlabs_speech::speak(key, text, &how))
                    .await
                    .map(Ok)?
            }
            _ => {
                let speak = openrouter::speak(key, model, &voice.voice, text, speed);
                // A sound that PM can't play was paid for too.
                speech_call(self.by, model, speak).await.map(Coming::of)?
            }
        };
        let letters = text.chars().count() as f64;
        let usage = Usage {
            cost: voice.usd_per_thousand.map(|usd| usd * letters / 1_000.0),
            ..Usage::default()
        };
        (self.book)(bill(self.by, model, usage, began.elapsed()));
        answer
    }

    async fn pass_on(&self, coming: Coming, out: &mut Out) -> Result<(), Trouble> {
        let rate = coming.rate;
        let first = (FIRST * f64::from(rate)) as usize;
        let mut samples = Samples::new(coming.channels);
        let mut stream = coming.response.bytes_stream();
        let (mut waiting, mut begun) = (Vec::new(), false);
        let mut since = Instant::now();
        loop {
            let piece = tokio::select! {
                piece = stream.next() => piece,
                () = tokio::time::sleep(LOOK) => {
                    if !out.wanted() {
                        return Ok(());
                    }
                    if since.elapsed() > PATIENCE {
                        return Err(Trouble::Other(format!(
                            "{} stopped in the middle of a sentence.",
                            self.by.display_name()
                        )));
                    }
                    continue;
                }
            };
            since = Instant::now();
            let Some(piece) = piece else { break };
            let piece = piece.map_err(|_| {
                Trouble::Other(format!(
                    "PM lost the connection to {} in the middle of a sentence.",
                    self.by.display_name()
                ))
            })?;
            samples.take(&piece, &mut waiting);
            if begun || waiting.len() >= first {
                begun = true;
                if !out.give(rate, std::mem::take(&mut waiting)) {
                    return Ok(());
                }
            }
        }
        waiting.resize(waiting.len() + (PAUSE * f64::from(rate)) as usize, 0.0);
        out.give(rate, waiting);
        Ok(())
    }
}

/// Turns bytes, cut anywhere, into samples of one channel.
struct Samples {
    channels: usize,
    rest: Vec<u8>,
}

impl Samples {
    fn new(channels: usize) -> Self {
        Self {
            channels: channels.clamp(1, 8),
            rest: Vec::new(),
        }
    }

    fn take(&mut self, bytes: &[u8], out: &mut Vec<f32>) {
        self.rest.extend_from_slice(bytes);
        let frame = 2 * self.channels;
        let whole = self.rest.len() / frame * frame;
        for frame in self.rest[..whole].chunks(frame) {
            let (samples, _) = frame.as_chunks::<2>();
            let sum: f32 = samples
                .iter()
                .map(|b| f32::from(i16::from_le_bytes(*b)))
                .sum();
            out.push(sum / self.channels as f32 / 32_768.0);
        }
        self.rest.drain(..whole);
    }
}

#[cfg(test)]
#[path = "online_voice_tests.rs"]
mod tests;
