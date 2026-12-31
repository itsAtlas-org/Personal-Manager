// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! When each word was said, for an engine that only gives the text of a recording. The letters are laid evenly
//! over the parts of the recording in which somebody speaks. That is about right for a recording of half a
//! minute, and right enough to ask whose voice it was.

use super::pauses::decibels;
use super::{Word, SAMPLE_RATE};

/// A stretch that is speech or isn't.
const SLOT: usize = SAMPLE_RATE / 10;
/// This much louder than the quietest twentieth of the recording is somebody who speaks, in decibels.
const ABOVE: f64 = 9.0;

/// The words of `text`, which is what was said in `sound`, with the seconds since its beginning.
pub fn spread(text: &str, sound: &[i16]) -> Vec<Word> {
    let spoken = spoken(sound);
    let words = split(text);
    let all: usize = words.iter().map(|w| letters(w)).sum();
    let mut before = 0;
    let mut timed = Vec::with_capacity(words.len());
    for word in words {
        let at = spoken.get(before * spoken.len() / all.max(1));
        let slot = at.or(spoken.last()).copied().unwrap_or_default();
        before += letters(&word);
        timed.push(Word(word, (slot * SLOT) as f64 / SAMPLE_RATE as f64));
    }
    timed
}

/// The numbers of the slots in which somebody speaks. All of them where that can't be told.
fn spoken(sound: &[i16]) -> Vec<usize> {
    let loud: Vec<f64> = sound.chunks(SLOT).map(decibels).collect();
    let mut sorted = loud.clone();
    sorted.sort_by(f64::total_cmp);
    let room = sorted.get(sorted.len() / 20).copied().unwrap_or_default();
    let spoken: Vec<usize> = (0..loud.len())
        .filter(|i| loud[*i] > room + ABOVE)
        .collect();
    if spoken.is_empty() {
        (0..loud.len()).collect()
    } else {
        spoken
    }
}

fn letters(word: &str) -> usize {
    word.chars().filter(|c| !c.is_whitespace()).count()
}

/// The words, each with the space before it. In a script without spaces each letter is one, as with the
/// engine on this computer (`words_of` in `pm_voice.py`), and a full stop belongs to what is before it.
fn split(text: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for (n, part) in text.split_whitespace().enumerate() {
        let mut begins = true;
        for letter in part.chars() {
            if begins {
                words.push(if n > 0 { " ".into() } else { String::new() });
            } else if is_unspaced(letter) && letter.is_alphanumeric() {
                words.push(String::new());
            }
            begins = false;
            words.last_mut().expect("one began").push(letter);
        }
    }
    words
}

/// `UNSPACED` in `pm_voice.py`.
fn is_unspaced(letter: char) -> bool {
    matches!(
        u32::from(letter),
        0x0E00..=0x0EFF
            | 0x1000..=0x109F
            | 0x1780..=0x17FF
            | 0x2E80..=0x312F
            | 0x3190..=0xA4CF
            | 0xF900..=0xFAFF
            | 0xFF66..=0xFF9F
            | 0x20000..=0x3FFFF
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(seconds: f64, loud: f64) -> Vec<i16> {
        (0..(seconds * SAMPLE_RATE as f64) as usize)
            .map(|i| (loud * (i as f64 * 0.2).sin()) as i16)
            .collect()
    }

    #[test]
    fn the_words_are_where_somebody_speaks() {
        let sound = [
            tone(1.0, 5.0),
            tone(2.0, 3000.0),
            tone(3.0, 5.0),
            tone(2.0, 3000.0),
        ];
        let words = spread("aaaa bbbb  cccc dddd", &sound.concat());
        let told: Vec<(&str, f64)> = words.iter().map(|w| (w.0.as_str(), w.1)).collect();
        assert_eq!(
            told,
            [
                ("aaaa", 1.0),
                (" bbbb", 2.0),
                (" cccc", 6.0),
                (" dddd", 7.0)
            ]
        );
    }

    #[test]
    fn a_script_without_spaces_has_words_too() {
        assert_eq!(split("你好。 PM 很好"), ["你", "好。", " PM", " 很", "好"]);
    }

    #[test]
    fn it_never_needs_a_pause_or_a_sound() {
        let even = spread("one two", &tone(2.0, 3000.0));
        assert_eq!((even[0].1, even[1].1), (0.0, 1.0));
        assert_eq!(spread("one", &[]), [Word("one".into(), 0.0)]);
        assert!(spread(" ", &tone(1.0, 5.0)).is_empty());
    }
}
