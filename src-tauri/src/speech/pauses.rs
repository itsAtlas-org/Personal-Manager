// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where somebody pauses, told from how loud it is alone. The model on this computer finds the pauses by
//! itself. A service on the internet is paid for what it is sent, so PM looks for them first: that is where
//! a long recording can be cut without cutting a word, and what holds no speech isn't sent at all.

use super::SAMPLE_RATE;

/// A tenth of a second: long enough to have a loudness, shorter than any word.
const WINDOW: usize = SAMPLE_RATE / 10;
/// This much louder than the room is somebody who speaks.
const ABOVE_THE_ROOM: f64 = 9.0;
/// Below this nothing is speech, however quiet the room.
const NOTHING: f64 = -58.0;
/// The room may get louder, so what counts as quiet follows it, this much in each window.
const FOLLOWS: f64 = 0.1;
/// So many windows of speech are a word, and not a key or a chair.
const A_WORD: usize = 3;
/// Somebody in front of the microphone is hardly ever this much quieter than at their loudest, in decibels.
/// Whoever is, is somebody else in the room.
const SOMEBODY_ELSE: f64 = 14.0;

#[derive(Default)]
pub struct Pauses {
    window: Vec<i16>,
    /// How loud the room is, in decibels under the loudest there is. `None` before the first window.
    room: Option<f64>,
    /// Samples since the last window with speech in it.
    quiet: usize,
    /// Whether anything was said since [`Self::forget`].
    spoken: bool,
    /// The loudest windows since then with speech in them, loudest first, and samples since the last one that
    /// was about as loud.
    loudest: Vec<f64>,
    apart: usize,
}

impl Pauses {
    pub fn take(&mut self, sound: &[i16]) {
        for sample in sound {
            self.window.push(*sample);
            if self.window.len() < WINDOW {
                continue;
            }
            let loud = decibels(&self.window);
            self.window.clear();
            let room = self.room.map_or(loud, |room| (room + FOLLOWS).min(loud));
            self.room = Some(room);
            if loud > NOTHING && (loud > room + ABOVE_THE_ROOM || loud > -30.0) {
                self.quiet = 0;
                self.spoken = true;
                let at = self.loudest.partition_point(|other| *other >= loud);
                self.loudest.insert(at, loud);
                self.loudest.truncate(A_WORD);
                // Not the loudest of all: a door that shuts is louder than anybody.
                let own = self.loudest[self.loudest.len() - 1];
                self.apart = match loud > own - SOMEBODY_ELSE {
                    true => 0,
                    false => self.apart + WINDOW,
                };
            } else {
                self.quiet += WINDOW;
                self.apart += WINDOW;
            }
        }
    }

    /// How long it has been quiet, in seconds.
    pub fn quiet_for(&self) -> f64 {
        self.quiet as f64 / SAMPLE_RATE as f64
    }

    /// Whether anything was said since the last [`Self::forget`].
    pub fn spoken(&self) -> bool {
        self.spoken
    }

    /// How long the one who speaks into the microphone has been quiet, in seconds, whoever else there is to be
    /// heard. `None` before they have said a word.
    pub fn they_are_quiet_for(&self) -> Option<f64> {
        let spoke = self.loudest.len() == A_WORD;
        spoke.then_some(self.apart as f64 / SAMPLE_RATE as f64)
    }

    /// A new piece begins.
    pub fn forget(&mut self) {
        self.spoken = false;
        self.loudest.clear();
    }
}

pub fn decibels(sound: &[i16]) -> f64 {
    let sum: f64 = sound.iter().map(|s| f64::from(*s).powi(2)).sum();
    let rms = (sum / sound.len().max(1) as f64).sqrt() / 32_768.0;
    20.0 * rms.max(1e-6).log10()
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
    fn finds_the_pause_after_the_words() {
        let mut p = Pauses::default();
        p.take(&tone(1.0, 20.0));
        assert!(!p.spoken(), "a quiet room");
        p.take(&tone(2.0, 3000.0));
        assert!(p.spoken() && p.quiet_for() < 0.01);
        p.take(&tone(1.5, 20.0));
        assert!((p.quiet_for() - 1.5).abs() < 0.11, "{}", p.quiet_for());
        p.forget();
        assert!(!p.spoken());
    }

    /// Somebody who speaks from the first moment is heard, though there was no quiet to compare with.
    #[test]
    fn words_from_the_first_moment_are_words() {
        let mut p = Pauses::default();
        p.take(&tone(1.0, 3000.0));
        assert!(p.spoken());
        // A quiet talker is told from the room once there was a gap.
        let mut p = Pauses::default();
        p.take(&tone(0.5, 200.0));
        p.take(&tone(0.2, 15.0));
        p.take(&tone(0.5, 200.0));
        assert!(p.spoken());
    }

    #[test]
    fn a_fan_that_starts_is_not_somebody_who_speaks_for_ever() {
        let mut p = Pauses::default();
        p.take(&tone(1.0, 20.0));
        p.take(&tone(60.0, 100.0));
        assert!(p.quiet_for() > 30.0, "{}", p.quiet_for());
    }

    #[test]
    fn a_click_is_no_word_and_a_television_is_somebody_else() {
        let mut p = Pauses::default();
        p.take(&tone(1.0, 20.0));
        p.take(&tone(0.1, 9000.0));
        p.take(&tone(2.0, 20.0));
        assert!(p.spoken() && p.they_are_quiet_for().is_none());
        p.take(&tone(1.0, 3000.0));
        p.take(&tone(0.2, 1500.0));
        assert!(p.they_are_quiet_for().unwrap() < 0.01);
        p.take(&tone(1.5, 300.0));
        assert!(p.quiet_for() < 0.01);
        let quiet = p.they_are_quiet_for().unwrap();
        assert!((quiet - 1.5).abs() < 0.11, "{quiet}");
    }

    #[test]
    fn silence_is_nothing() {
        let mut p = Pauses::default();
        p.take(&vec![0; SAMPLE_RATE * 3]);
        assert!(!p.spoken());
        assert!((p.quiet_for() - 3.0).abs() < 0.11);
    }
}
