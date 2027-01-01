// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where in a sound somebody speaks. What lies between the words says nothing about a voice, and it would
//! make a short note look long enough to judge.

use std::ops::Range;

use crate::SAMPLE_RATE;

/// A fiftieth of a second.
const WINDOW: usize = SAMPLE_RATE / 50;
/// This much quieter than the loudest words, in decibels, is no speech of the same person.
const QUIETER: f32 = 30.0;
/// This much louder than the room is somebody who speaks.
const ABOVE_THE_ROOM: f32 = 3.0;
/// So many windows before and after go with the words: soft sounds begin and end them.
const AROUND: usize = 5;
/// Fewer windows than this in a row are a key or a click.
const A_SOUND: usize = 4;
/// Quieter than this, measured from the loudest there is, is a microphone that hears nothing.
const NOTHING: f32 = -65.0;

/// The speech in a sound.
pub struct Speech {
    /// The parts with speech in them, in samples.
    pub parts: Vec<Range<usize>>,
    /// How much louder the words are than the room, in decibels.
    pub above: f32,
}

impl Speech {
    pub fn find(sound: &[f32]) -> Self {
        let loud: Vec<f32> = sound.as_chunks().0.iter().map(decibels).collect();
        if loud.is_empty() {
            return Self {
                parts: Vec::new(),
                above: 0.0,
            };
        }
        let mut sorted = loud.clone();
        sorted.sort_by(f32::total_cmp);
        let at = |share: f32| sorted[((sorted.len() - 1) as f32 * share) as usize];
        let (room, words) = (at(0.1), at(0.95));
        let least = (words - QUIETER).max(room + ABOVE_THE_ROOM).max(NOTHING);

        let mut spoken = vec![false; loud.len()];
        for run in runs(loud.iter().map(|loud| *loud >= least)) {
            if run.len() >= A_SOUND {
                let to = (run.end + AROUND).min(spoken.len());
                spoken[run.start.saturating_sub(AROUND)..to].fill(true);
            }
        }
        let parts = runs(spoken.into_iter())
            .map(|run| run.start * WINDOW..run.end * WINDOW)
            .collect();
        Self {
            parts,
            above: words - room,
        }
    }

    /// How much there is, in seconds.
    pub fn seconds(&self) -> f32 {
        self.parts.iter().map(ExactSizeIterator::len).sum::<usize>() as f32 / SAMPLE_RATE as f32
    }

    /// The parts one after another, without what lies between them: what a voice is told from.
    pub fn joined(&self, sound: &[f32]) -> Vec<f32> {
        self.parts
            .iter()
            .flat_map(|part| &sound[part.clone()])
            .copied()
            .collect()
    }
}

/// Where `yes` holds without a break.
fn runs(yes: impl Iterator<Item = bool>) -> impl Iterator<Item = Range<usize>> {
    let mut yes = yes.enumerate().peekable();
    std::iter::from_fn(move || {
        let (from, _) = yes.find(|(_, yes)| *yes)?;
        let mut to = from + 1;
        while yes.next_if(|(_, yes)| *yes).is_some() {
            to += 1;
        }
        Some(from..to)
    })
}

fn decibels(window: &[f32; WINDOW]) -> f32 {
    let power = window.iter().map(|sample| sample * sample).sum::<f32>() / WINDOW as f32;
    10.0 * power.max(1e-12).log10()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// So many seconds of a buzz that loud, from 0 to 1, on top of a room that is a hundred times quieter.
    fn sound(parts: &[(f32, f32)]) -> Vec<f32> {
        let mut at = 0;
        let mut out = Vec::new();
        for (seconds, loud) in parts {
            for _ in 0..(seconds * SAMPLE_RATE as f32) as usize {
                at += 1;
                let buzz = (at % 80) as f32 / 40.0 - 1.0;
                let room = ((at * 7_919) % 101) as f32 / 50.0 - 1.0;
                out.push(loud * buzz + 0.001 * room);
            }
        }
        out
    }

    #[test]
    fn what_lies_between_the_words_doesnt_count() {
        let sound = sound(&[(1.0, 0.0), (1.5, 0.3), (1.0, 0.0), (0.5, 0.2), (2.0, 0.0)]);
        let speech = Speech::find(&sound);
        // A tenth of a second goes with each end of the words.
        assert_eq!(speech.parts.len(), 2);
        assert!((speech.seconds() - 2.4).abs() < 0.1, "{}", speech.seconds());
        assert!(speech.above > 30.0);
        assert_eq!(
            speech.joined(&sound).len(),
            (speech.seconds() * 16_000.0) as usize
        );
    }

    #[test]
    fn a_click_is_no_speech() {
        let sound = sound(&[(1.0, 0.0), (0.04, 0.4), (1.0, 0.0), (1.0, 0.3), (1.0, 0.0)]);
        assert!((Speech::find(&sound).seconds() - 1.2).abs() < 0.1);
    }

    #[test]
    fn a_microphone_that_hears_nothing_hears_no_speech() {
        for silence in [vec![], vec![0.0; 10], vec![0.0; 48_000], vec![1e-5; 48_000]] {
            assert_eq!(Speech::find(&silence).seconds(), 0.0);
        }
    }

    #[test]
    fn what_is_just_as_loud_all_along_is_no_speech() {
        assert_eq!(Speech::find(&sound(&[(3.0, 0.3)])).seconds(), 0.0);
    }
}
