// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Try it on this computer": whether a model keeps up here, measured as the test on issue #1334 did.
//!
//! PM hands the engine the model's own recording exactly as a microphone would, a tenth of a second at a
//! time and never early, twice with a pause between. It reads how long each piece took to be dealt with,
//! how soon the first word came, and how many words were wrong. No microphone is opened, nothing is played
//! aloud, and nothing leaves the computer.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::{Heard, Trouble, SAMPLE_RATE};
use crate::lang;

/// A piece of sound: a tenth of a second.
pub const PIECE: usize = SAMPLE_RATE / 10;
/// Long enough that the engine closes the first passage, as it does when somebody pauses.
const GAP: usize = SAMPLE_RATE * 3 / 2;

/// How the computer did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
    /// Words come as they are said, with time to spare.
    KeepsUp,
    /// They do now, with little to spare: another busy program would make them late.
    Barely,
    /// They come later and later.
    TooSlow,
    /// The words themselves were wrong, so how fast they came says nothing.
    WrongWords,
}

/// What a try came to. Kept in `voice.json`, so a new field needs a default.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trial {
    pub model: String,
    /// The day, `YYYY-MM-DD`.
    pub day: String,
    pub verdict: Verdict,
    /// Reading the model from the disk.
    pub load_ms: u64,
    /// From the first sound of speech to the first word, or none when no word came.
    pub first_word_ms: Option<u64>,
    /// How long after a microphone would have given it a piece had been dealt with, for all but the
    /// slowest twentieth of them, and for the slowest.
    pub delay_ms: u64,
    pub longest_delay_ms: u64,
    /// The share of the time the engine was at work. At 100 it can't keep up.
    pub busy_percent: u64,
    /// How many processor cores it kept busy, in tenths.
    pub cores_tenths: u64,
    /// The most memory it used, or none where the system doesn't say.
    pub memory_bytes: Option<u64>,
    /// Words that were wrong, left out or added, of how many.
    pub words_wrong: u64,
    pub words: u64,
    /// How often a word that was shown changed again.
    pub rewrites: u64,
}

/// What a try is told by the engine it tries.
pub trait Engine {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble>;
    fn finish(&mut self) -> Result<Heard, Trouble>;
    /// Seconds of processor time so far, and the most memory used.
    fn used(&mut self) -> Result<(f64, Option<u64>), Trouble>;
}

/// The words so far, as somebody would read them.
#[derive(Default)]
struct Said {
    closed: String,
    now: String,
}

impl Said {
    fn take(&mut self, heard: Heard) {
        for passage in heard.done {
            if !self.closed.is_empty() {
                self.closed
                    .push_str(lang::between(&self.closed, &passage.text));
            }
            self.closed.push_str(&passage.text);
        }
        self.now = heard.text;
    }

    fn all(&self) -> String {
        format!("{} {}", self.closed, self.now).trim().to_string()
    }
}

/// Try `engine`, whose model took `load` to read, on `sample`, in which `words` are said. `show` is told how
/// far it is, of how much, and the words so far; it ends the try by returning an error.
pub fn run(
    engine: &mut impl Engine,
    model: &str,
    load: Duration,
    sample: &[i16],
    words: &str,
    mut show: impl FnMut(usize, usize, &str) -> Result<(), Trouble>,
) -> Result<Trial, Trouble> {
    let sound = [sample, &vec![0; GAP][..], sample].concat();
    let spoken_from = Duration::from_secs_f64(onset(sample) as f64 / SAMPLE_RATE as f64);
    let (cpu_before, _) = engine.used()?;

    let mut said = Said::default();
    let mut before = String::new();
    let mut first_word = None;
    let mut rewrites = 0;
    let mut delays = Vec::new();
    let mut busy = Duration::ZERO;
    let began = Instant::now();
    for (i, piece) in sound.chunks(PIECE).enumerate() {
        // When a microphone would have had this piece.
        let due = began + Duration::from_millis(100) * (i as u32 + 1);
        std::thread::sleep(due.saturating_duration_since(Instant::now()));
        let from = Instant::now();
        said.take(engine.hear(piece)?);
        let to = Instant::now();
        busy += to - from;
        delays.push(to - due);

        let all = said.all();
        if first_word.is_none() && !all.is_empty() {
            first_word = Some((to - began).saturating_sub(spoken_from));
        }
        if !all.starts_with(&before) {
            rewrites += 1;
        }
        show((i + 1) * PIECE, sound.len(), &all)?;
        before = all;
    }
    let wall = began.elapsed();
    let (cpu_after, memory_bytes) = engine.used()?;
    said.take(engine.finish()?);

    let said = said.all();
    show(sound.len(), sound.len(), &said)?;
    let (words_wrong, words) = word_errors(&format!("{words} {words}"), &said);
    delays.sort_unstable();
    let ms = |d: Duration| d.as_millis() as u64;
    let audio = sound.len() as f64 / SAMPLE_RATE as f64;
    let mut trial = Trial {
        model: model.into(),
        day: chrono::Local::now().format("%Y-%m-%d").to_string(),
        verdict: Verdict::KeepsUp,
        load_ms: ms(load),
        first_word_ms: first_word.map(ms),
        delay_ms: ms(delays[(delays.len() * 95 / 100).min(delays.len() - 1)]),
        longest_delay_ms: ms(delays[delays.len() - 1]),
        busy_percent: (100.0 * busy.as_secs_f64() / audio).round() as u64,
        cores_tenths: (10.0 * (cpu_after - cpu_before) / wall.as_secs_f64()).round() as u64,
        memory_bytes,
        words_wrong,
        words,
        rewrites,
    };
    trial.verdict = verdict(&trial);
    Ok(trial)
}

/// A model that is behind by a second is one nobody wants to talk to; one that is at work four fifths of
/// the time has nothing left for a page that loads beside it.
fn verdict(t: &Trial) -> Verdict {
    if t.words_wrong * 4 > t.words {
        Verdict::WrongWords
    } else if t.busy_percent >= 100 || t.delay_ms > 2_500 {
        Verdict::TooSlow
    } else if t.busy_percent > 80 || t.delay_ms > 1_000 {
        Verdict::Barely
    } else {
        Verdict::KeepsUp
    }
}

/// Where speech begins: the first tenth of a second that is clearly louder than the quiet of the recording.
fn onset(sound: &[i16]) -> usize {
    const STEP: usize = SAMPLE_RATE / 50;
    let loud: Vec<f64> = sound
        .as_chunks::<STEP>()
        .0
        .iter()
        .map(|c| (c.iter().map(|&s| f64::from(s).powi(2)).sum::<f64>() / STEP as f64).sqrt())
        .collect();
    let mut sorted = loud.clone();
    sorted.sort_unstable_by(f64::total_cmp);
    let (Some(quiet), Some(top)) = (sorted.get(sorted.len() / 10), sorted.last()) else {
        return 0;
    };
    let bar = (quiet * 4.0).max(top * 0.08);
    let from = loud.windows(5).position(|w| w.iter().all(|&e| e > bar));
    from.unwrap_or(0) * STEP
}

/// How many words of `heard` are wrong, left out or added against `reference`, and how many it has. Capitals
/// and punctuation don't count, and in a script without spaces each letter is a word.
fn word_errors(reference: &str, heard: &str) -> (u64, u64) {
    let words = |text: &str| -> Vec<String> {
        text.split_whitespace()
            .flat_map(|w| {
                let each = |c: char| lang::is_unspaced(c) || lang::is_wide_mark(c);
                w.split_inclusive(each).flat_map(move |part| {
                    let last = part.char_indices().next_back().filter(|(_, c)| each(*c));
                    let (word, letter) = part.split_at(last.map_or(part.len(), |(at, _)| at));
                    [word, letter]
                })
            })
            .map(|w| {
                w.chars()
                    .filter(|c| c.is_alphanumeric() || *c == '\'')
                    .flat_map(char::to_lowercase)
                    .collect()
            })
            .filter(|w: &String| !w.is_empty())
            .collect()
    };
    let (want, got) = (words(reference), words(heard));
    // The edit distance, a row at a time.
    let mut row: Vec<u64> = (0..=got.len() as u64).collect();
    for (i, w) in want.iter().enumerate() {
        let mut corner = row[0];
        row[0] = i as u64 + 1;
        for (j, g) in got.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (above + 1).min(row[j] + 1).min(corner + u64::from(w != g));
            corner = above;
        }
    }
    (row[got.len()], want.len() as u64)
}

/// The samples of a WAV file as the models' own recordings are: 16-bit, one channel, 16 kHz.
pub fn read_wav(bytes: &[u8]) -> Option<Vec<i16>> {
    let word = |at: usize| Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?));
    let long = |at: usize| Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
    if bytes.get(..4)? != b"RIFF" || bytes.get(8..12)? != b"WAVE" {
        return None;
    }
    let mut at = 12;
    let mut fits = false;
    loop {
        let (kind, size) = (bytes.get(at..at + 4)?, long(at + 4)? as usize);
        at += 8;
        match kind {
            b"fmt " => {
                fits = word(at)? == 1
                    && word(at + 2)? == 1
                    && long(at + 4)? as usize == SAMPLE_RATE
                    && word(at + 14)? == 16;
            }
            b"data" if fits => {
                let data = &bytes[at..bytes.len().min(at.checked_add(size)?)];
                let samples = data.as_chunks::<2>().0.iter();
                let sound: Vec<i16> = samples.map(|s| i16::from_le_bytes(*s)).collect();
                return (!sound.is_empty()).then_some(sound);
            }
            _ => {}
        }
        at = at.checked_add(size)?.checked_add(size % 2)?;
    }
}

#[cfg(test)]
mod tests {
    use super::super::Passage;
    use super::*;

    fn wav(samples: &[i16], rate: u32) -> Vec<u8> {
        let mut out = b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0".to_vec();
        out.extend(rate.to_le_bytes());
        out.extend((rate * 2).to_le_bytes());
        out.extend([2, 0, 16, 0]);
        // A part nobody asked for, of an odd length and so with a byte after it.
        out.extend(b"LIST\x03\0\0\0abc\0data");
        out.extend((samples.len() as u32 * 2).to_le_bytes());
        out.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
        out
    }

    #[test]
    fn a_wav_is_read_only_as_the_engine_takes_it() {
        assert_eq!(
            read_wav(&wav(&[1, -2, 300], 16_000)),
            Some(vec![1, -2, 300])
        );
        assert_eq!(read_wav(&wav(&[1, -2], 44_100)), None);
        for cut in 0..58 {
            assert_eq!(read_wav(&wav(&[1], 16_000)[..cut]), None, "{cut}");
        }
        assert_eq!(read_wav(b"not a wav at all"), None);
    }

    #[test]
    fn speech_begins_where_it_gets_loud() {
        let mut sound = vec![3i16; SAMPLE_RATE / 2];
        sound.extend((0..SAMPLE_RATE).map(|i| if i % 2 == 0 { 5_000 } else { -5_000 }));
        assert_eq!(onset(&sound), SAMPLE_RATE / 2);
        assert_eq!(onset(&[]), 0);
        assert_eq!(onset(&vec![0; SAMPLE_RATE]), 0);
    }

    #[test]
    fn wrong_words_are_counted() {
        let of = |heard| word_errors("The chief called for the boy", heard);
        assert_eq!(of("the chief called, for the boy."), (0, 6));
        assert_eq!(of("the thief called for boy now"), (3, 6));
        assert_eq!(of(""), (6, 6));
        let of = |heard| word_errors("昨天是 Monday today is 礼拜二", heard);
        assert_eq!(of("昨天是Monday，today is 礼拜二。"), (0, 9));
        assert_eq!(of("昨天是 Monday， today is 礼拜 三"), (1, 9));
    }

    /// Hears "one two" in the first second of every sound, and "three" by the end of it, and takes `slow`
    /// over each piece.
    struct Slow {
        slow: Duration,
        pieces: usize,
        words: [&'static str; 3],
    }

    impl Engine for Slow {
        fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
            std::thread::sleep(self.slow);
            assert!(sound.len() <= PIECE);
            self.pieces += 1;
            let [half, whole, _] = self.words;
            Ok(match self.pieces {
                0..=2 => Heard::default(),
                3..=5 => Heard::saying(half),
                6 => Heard {
                    done: vec![Passage::of(whole)],
                    ..Heard::default()
                },
                _ => Heard::default(),
            })
        }
        fn finish(&mut self) -> Result<Heard, Trouble> {
            Ok(Heard {
                done: vec![Passage::of(self.words[2])],
                ..Heard::default()
            })
        }
        fn used(&mut self) -> Result<(f64, Option<u64>), Trouble> {
            Ok((0.0, Some(7)))
        }
    }

    fn try_with(slow: u64, words: [&'static str; 3]) -> Trial {
        let mut engine = Slow {
            slow: Duration::from_millis(slow),
            pieces: 0,
            words,
        };
        let sample = vec![0; PIECE * 4];
        let load = Duration::from_millis(40);
        run(
            &mut engine,
            "m",
            load,
            &sample,
            "one two three",
            |_, _, _| Ok(()),
        )
        .unwrap()
    }

    #[test]
    fn an_engine_with_time_to_spare_keeps_up() {
        let t = try_with(1, ["one two", "one two three", "one two three"]);
        assert_eq!(t.verdict, Verdict::KeepsUp);
        assert_eq!((t.words_wrong, t.words, t.rewrites), (0, 6, 0));
        assert_eq!((t.load_ms, t.memory_bytes), (40, Some(7)));
        // The third piece brought it, and a microphone has that after 0.3 s.
        assert!((300..600).contains(&t.first_word_ms.unwrap()), "{t:?}");
    }

    #[test]
    fn one_that_takes_longer_than_the_sound_is_too_slow() {
        let t = try_with(120, ["one two", "one two three", "one two three"]);
        assert_eq!(t.verdict, Verdict::TooSlow);
        assert!(t.busy_percent >= 120 && t.longest_delay_ms > 400, "{t:?}");
    }

    #[test]
    fn wrong_words_are_said_before_anything_about_speed() {
        let t = try_with(1, ["uh", "won too free", "won too free"]);
        assert_eq!(t.verdict, Verdict::WrongWords);
        assert_eq!((t.words_wrong, t.rewrites), (6, 1));
    }

    #[test]
    fn between_the_two_is_barely() {
        let mut t = try_with(1, ["one two", "one two three", "one two three"]);
        for (busy, delay, says) in [
            (80, 1_000, Verdict::KeepsUp),
            (81, 200, Verdict::Barely),
            (50, 1_001, Verdict::Barely),
            (99, 2_501, Verdict::TooSlow),
        ] {
            (t.busy_percent, t.delay_ms) = (busy, delay);
            assert_eq!(verdict(&t), says, "{busy} {delay}");
        }
    }

    #[test]
    fn a_try_ends_the_moment_it_is_told_to() {
        let mut engine = Slow {
            slow: Duration::ZERO,
            pieces: 0,
            words: ["", "", ""],
        };
        let stopped = run(
            &mut engine,
            "m",
            Duration::ZERO,
            &[0; PIECE * 9],
            "a",
            |at, _, _| {
                if at >= PIECE * 2 {
                    Err(Trouble::Stopped)
                } else {
                    Ok(())
                }
            },
        );
        assert_eq!(stopped, Err(Trouble::Stopped));
        assert_eq!(engine.pieces, 2);
    }
}
