// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Reads aloud with the voices on this computer: words to the engine, sound back. Nothing leaves it.

use base64::Engine as _;
use chrono::Datelike;
use serde_json::{json, Value};

use super::aloud::{Out, Sentence, Voice as Speaks};
use super::catalogue::{self, OnDisk, Voice};
use super::choice::AloudView;
use super::{spoken, Held, Speech, Trouble};

/// The most signs the engine makes the sound of at once. The first part is shorter, because the user waits
/// for it. In signs that are a word each, a third of it.
const FIRST: usize = 90;
const MOST: usize = 220;
/// Below this it is silence. The voices begin and end a sentence with up to half a second of it.
const SILENCE: f32 = 0.004;
/// What is left of that, in seconds, and how long the pause after a sentence and within one is.
const BEFORE: f64 = 0.03;
const AFTER: f64 = 0.06;
const PAUSE: f64 = 0.28;
const BREATH: f64 = 0.1;

const NO_VOICE: &str =
    "PM has no voice for this language on this computer. Download one in Settings, under Voice.";

/// Somebody who reads aloud, for one answer.
pub struct Reader {
    held: Held,
    /// How it speaks, where that isn't as the user has chosen.
    trying: Option<AloudView>,
    /// The user's language, for words that could be of any.
    own: String,
    /// All that was read so far: the more there is, the surer its language.
    so_far: String,
}

impl Speech {
    /// Get ready to read an answer aloud, to somebody whose language is `own`, in the voice they chose or in
    /// the one they are `trying`. **Blocking**, for some seconds when the engine isn't running.
    pub fn read_aloud(&self, own: &str, trying: Option<AloudView>) -> Result<Reader, Trouble> {
        self.require_a_voice()?;
        let held = self.hold();
        self.set_up()?;
        Ok(Reader {
            held,
            trying,
            own: own.to_owned(),
            so_far: String::new(),
        })
    }

    /// The voice that reads `language` on this computer, unless there is none.
    pub fn voice_for(&self, language: &str) -> Option<&'static Voice> {
        let models = self.models_dir();
        catalogue::voices()
            .iter()
            .find(|v| v.speaks(language) && v.on_disk(&models) == OnDisk::Whole)
    }

    /// Refuses while there is no voice at all on this computer, or no engine: the user downloads both, and
    /// nothing else does.
    pub fn require_a_voice(&self) -> Result<(), Trouble> {
        let models = self.models_dir();
        let any = catalogue::voices()
            .iter()
            .any(|v| v.on_disk(&models) == OnDisk::Whole);
        (any && self.manager().was_installed())
            .then_some(())
            .ok_or(Trouble::Other(NO_VOICE.into()))
    }

    /// Read a voice from the disk, so that the next answer doesn't wait for that: the one of the last answer,
    /// and before the first the one for `own`. The engine holds one at a time.
    pub fn warm_up_voice(&self, own: &str) -> Result<(), Trouble> {
        let last = *self.0.read_last.lock().unwrap();
        let last = last.filter(|v| v.on_disk(&self.models_dir()) == OnDisk::Whole);
        let Some(voice) = last.or_else(|| self.voice_for(&spoken::language_of("", own))) else {
            return Ok(());
        };
        self.require_a_voice()?;
        self.set_up()?;
        self.load_voice(voice)
    }
}

impl Speaks for Reader {
    /// The voices here have one tone.
    fn say(&mut self, sentences: &[Sentence], out: &mut Out) -> Result<(), Trouble> {
        let text: Vec<&str> = sentences.iter().map(|s| s.text.as_str()).collect();
        let text = text.join(" ");
        self.so_far.push_str(&text);
        self.so_far.push(' ');
        let language = spoken::language_of(&self.so_far, &self.own);
        let speech = &self.held.speech;
        let voice = speech
            .voice_for(&language)
            .ok_or(Trouble::Other(NO_VOICE.into()))?;
        *speech.0.read_last.lock().unwrap() = Some(voice);
        let choice = self.trying.clone().unwrap_or_else(|| speech.aloud());
        let text = spoken::in_words(&text, &language, true, chrono::Local::now().year());
        let parts = parts(&text, FIRST, MOST);
        for (i, part) in parts.iter().enumerate() {
            if !out.wanted() {
                return Ok(());
            }
            let params = json!({
                "voice": voice.id,
                "kind": voice.kind,
                "threads": voice.threads,
                "speaker": choice.sounds[&voice.id],
                "speed": choice.speed,
                "language": language,
                "text": part,
            });
            let (rate, sound) = sound(&speech.call("say", params)?)?;
            let pause = if i + 1 == parts.len() { PAUSE } else { BREATH };
            if !out.give(rate, trimmed(&sound, rate, pause)) {
                return Ok(());
            }
        }
        Ok(())
    }
}

/// The engine's sound, and how many samples a second it has.
fn sound(reply: &Value) -> Result<(u32, Vec<f32>), Trouble> {
    let rate = reply["rate"].as_u64().and_then(|r| u32::try_from(r).ok());
    let bytes = reply["audio"]
        .as_str()
        .and_then(|text| base64::engine::general_purpose::STANDARD.decode(text).ok());
    let (Some(rate @ 8_000..=192_000), Some(bytes)) = (rate, bytes) else {
        return Err(Trouble::Other(
            "The speech engine answered in a way PM doesn't know.".into(),
        ));
    };
    let (samples, _) = bytes.as_chunks::<4>();
    let sane = |s: f32| {
        if s.is_finite() {
            s.clamp(-1.0, 1.0)
        } else {
            0.0
        }
    };
    Ok((
        rate,
        samples
            .iter()
            .map(|b| sane(f32::from_le_bytes(*b)))
            .collect(),
    ))
}

/// `sound` without the silence at both its ends, and then `pause` seconds of it. Nothing when it is silent.
fn trimmed(sound: &[f32], rate: u32, pause: f64) -> Vec<f32> {
    let samples = |seconds: f64| (seconds * f64::from(rate)) as usize;
    let loud = |s: &f32| s.abs() > SILENCE;
    let (Some(first), Some(last)) = (sound.iter().position(loud), sound.iter().rposition(loud))
    else {
        return Vec::new();
    };
    let from = first.saturating_sub(samples(BEFORE));
    let to = (last + samples(AFTER)).min(sound.len());
    let mut out = sound[from..to].to_vec();
    out.resize(out.len() + samples(pause), 0.0);
    out
}

/// `text` in parts that are quick to make, cut where somebody who reads it would take a breath: the first up
/// to `first` signs long, the others up to `most`.
fn parts(text: &str, first: usize, most: usize) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let limit = if parts.is_empty() { first } else { most };
        let (mut weight, mut breath, mut space, mut end) = (0, None, None, None);
        let mut before = ' ';
        for (at, c) in rest.char_indices() {
            if weight > limit {
                end = Some(at);
                break;
            }
            // Nothing shorter than a third, which would be a lonely word and a pause.
            if weight * 3 > limit {
                let closes = matches!(before, ',' | ';' | ':' | '–' | '—') && c == ' ';
                if closes || matches!(before, '，' | '；' | '：' | '、' | '।') {
                    breath = Some(at);
                } else if c == ' ' {
                    space = Some(at);
                }
            }
            weight += if c >= '\u{2e80}' { 3 } else { 1 };
            before = c;
        }
        let Some(end) = end else {
            parts.push(rest);
            break;
        };
        let (part, more) = rest.split_at(breath.or(space).unwrap_or(end));
        parts.push(part.trim());
        rest = more.trim_start();
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_sentence_is_cut_where_somebody_would_breathe() {
        assert!(parts("  ", 20, 40).is_empty());
        assert_eq!(parts(" Short one. ", 20, 40), ["Short one."]);
        let text = "First we look at the calendar, then at the list of tasks for today, and after that there is \
                    nothing left to do";
        let cut = parts(text, 40, 60);
        assert_eq!(
            cut,
            [
                "First we look at the calendar,",
                "then at the list of tasks for today,",
                "and after that there is nothing left to do",
            ]
        );
        // Not after the first word, and a number keeps its comma.
        assert_eq!(
            parts("Yes, you have 1,482 of them all", 20, 40)[0],
            "Yes, you have 1,482"
        );
        let chinese = "今天下午三点你和小王有一个会议，之后没有别的安排了，可以休息。";
        assert_eq!(
            parts(chinese, 60, 60),
            [
                "今天下午三点你和小王有一个会议，",
                "之后没有别的安排了，可以休息。"
            ]
        );
        // A word without an end is cut all the same, and nothing of it is lost.
        let long = "a".repeat(100);
        assert_eq!(parts(&long, 20, 40).concat(), long);
    }

    #[test]
    fn the_silence_around_the_words_goes_and_a_pause_comes() {
        let mut sound = vec![0.0; 1_000];
        sound.extend([0.5; 200]);
        sound.extend([0.001; 900]);
        let out = trimmed(&sound, 1_000, 0.1);
        assert_eq!(out.len(), 30 + 200 + 59 + 100);
        assert_eq!((out[29], out[30]), (0.0, 0.5));
        assert!(trimmed(&[0.0; 500], 1_000, 0.1).is_empty());
        assert!(trimmed(&[], 1_000, 0.1).is_empty());
    }

    #[test]
    fn what_the_engine_gives_is_read_as_it_wrote_it() {
        let bytes: Vec<u8> = [0.5f32, -2.0, f32::NAN]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        let audio = base64::engine::general_purpose::STANDARD.encode(bytes);
        let (rate, samples) = sound(&json!({ "rate": 24000, "audio": audio })).unwrap();
        assert_eq!((rate, samples), (24_000, vec![0.5, -1.0, 0.0]));
        for odd in [json!({}), json!({ "rate": 0, "audio": "" })] {
            assert!(sound(&odd).is_err());
        }
    }
}
