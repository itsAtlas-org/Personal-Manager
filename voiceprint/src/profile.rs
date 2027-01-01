// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is kept of one person's voice, and whether another sound could be theirs.

use zeroize::Zeroizing;

use crate::ear::{Print, NUMBERS};

/// How many sentences are read aloud.
pub const SENTENCES: usize = 6;
/// Less speech than this, in seconds, says too little about whose it is.
pub const LEAST: f32 = 2.0;
/// Each sentence is at least this much like the others, or they weren't all read by one person.
const ONE_PERSON: f32 = 0.45;
/// Less alike than this, by how many seconds of speech there are, is somebody else. Measured with a hundred
/// readers on three microphones (README.md): a person is taken for somebody else about once in a hundred times.
const SOMEBODY_ELSE: [(f32, f32); 4] = [(2.0, 0.29), (3.0, 0.35), (5.0, 0.42), (10.0, 0.50)];
/// At least this alike, by how many seconds of speech there are, is surely the same person, as far as a voice can
/// say so: a stranger reaches it less than once in a thousand times, the person themselves about 99 times in a
/// hundred where it is quiet.
const SURELY: [(f32, f32); 4] = [(2.0, 0.46), (3.0, 0.48), (5.0, 0.50), (10.0, 0.52)];
/// Each stretch of it ([`crate::Ear::stretches`]) is at least this alike, or somebody else may have added a
/// sentence to what the person said.
const GOES_ON: f32 = 0.30;

/// Of the bytes in [`Profile::to_bytes`]: what follows are the sentences, as [`NUMBERS`] numbers each.
const FORM: u8 = 1;

/// One person's voice: the sentences they have read.
#[derive(Clone, Debug)]
pub struct Profile {
    sentences: Vec<Print>,
    /// What the sentences have in common. What is heard is compared with this.
    middle: Print,
}

impl Profile {
    /// `None` when that isn't every sentence, or not all of them sound like the same person.
    pub fn of(sentences: Vec<Print>) -> Option<Self> {
        if sentences.len() != SENTENCES {
            return None;
        }
        for (at, one) in sentences.iter().enumerate() {
            let others = sentences
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != at);
            let others = Print::middle(others.map(|(_, other)| other))?;
            if one.alike(&others) < ONE_PERSON {
                return None;
            }
        }
        let middle = Print::middle(&sentences)?;
        Some(Self { sentences, middle })
    }

    /// Whether `voice`, which spoke for so many seconds, is clearly somebody else's. `None` when that is too
    /// short to tell. A "no" isn't proof that it is theirs: a stranger may sound like them, and so does a
    /// recording of them.
    pub fn is_somebody_else(&self, voice: &Print, seconds: f32) -> Option<bool> {
        (seconds >= LEAST).then(|| self.middle.alike(voice) < at(&SOMEBODY_ELSE, seconds))
    }

    /// Whether `voice`, which spoke for so many seconds, is so much like theirs that nobody has to be asked. That
    /// says nothing about a few words of somebody else in between: [`Self::goes_on_in`] does.
    pub fn is_surely(&self, voice: &Print, seconds: f32) -> bool {
        seconds >= LEAST && self.middle.alike(voice) >= at(&SURELY, seconds)
    }

    /// Whether they can be who speaks in `stretch`, one of [`crate::Ear::stretches`].
    pub fn goes_on_in(&self, stretch: &Print) -> bool {
        self.middle.alike(stretch) >= GOES_ON
    }

    /// As it is kept. Whoever has these bytes can imitate the voice, so they are kept encrypted.
    pub fn to_bytes(&self) -> Zeroizing<Vec<u8>> {
        // All of it at once: a list that grows leaves copies behind.
        let mut bytes = Zeroizing::new(Vec::with_capacity(1 + SENTENCES * NUMBERS * 4));
        bytes.push(FORM);
        for number in self.sentences.iter().flat_map(Print::numbers) {
            bytes.extend_from_slice(&number.to_le_bytes());
        }
        bytes
    }

    /// `None` when those aren't bytes of [`Self::to_bytes`].
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let sentences = bytes.strip_prefix(&[FORM])?;
        if sentences.len() != SENTENCES * NUMBERS * 4 {
            return None;
        }
        let print = |bytes: &[u8; NUMBERS * 4]| {
            let mut numbers = Zeroizing::new([0.0; NUMBERS]);
            for (number, bytes) in numbers.iter_mut().zip(bytes.as_chunks().0) {
                *number = f32::from_le_bytes(*bytes);
            }
            Print::new(*numbers)
        };
        Self::of(
            sentences
                .as_chunks()
                .0
                .iter()
                .map(print)
                .collect::<Option<_>>()?,
        )
    }
}

/// What `known` says for `seconds`, which lie between two of its steps or outside them.
fn at(known: &[(f32, f32)], seconds: f32) -> f32 {
    let after = known.partition_point(|(from, _)| *from <= seconds);
    match (
        after.checked_sub(1).map(|before| known[before]),
        known.get(after).copied(),
    ) {
        (Some((from, low)), Some((to, high))) => {
            low + (high - low) * (seconds - from) / (to - from)
        }
        (Some((_, limit)), None) | (None, Some((_, limit))) => limit,
        (None, None) => 0.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A voice that is `like` this much like the first one, and different in a way of its own for each `way`.
    fn print(like: f32, way: usize) -> Print {
        let mut numbers = [0.0; NUMBERS];
        numbers[0] = like;
        numbers[1 + way] = (1.0 - like * like).sqrt();
        Print::new(numbers).unwrap()
    }

    /// Six sentences of one person.
    fn read() -> Vec<Print> {
        (0..SENTENCES).map(|way| print(0.9, way)).collect()
    }

    #[test]
    fn six_sentences_of_one_person_are_a_profile() {
        assert!(Profile::of(read()).is_some());
        assert!(
            Profile::of(read()[..5].to_vec()).is_none(),
            "one is missing"
        );
        let mut mixed = read();
        mixed[3] = print(0.1, 20);
        assert!(Profile::of(mixed).is_none(), "somebody else has read one");
    }

    #[test]
    fn the_shorter_it_is_the_less_alike_it_may_be() {
        let profile = Profile::of(read()).unwrap();
        let voice = |like| print(like, 30);
        assert_eq!(profile.is_somebody_else(&voice(0.9), 5.0), Some(false));
        assert_eq!(profile.is_somebody_else(&voice(0.1), 5.0), Some(true));
        assert_eq!(profile.is_somebody_else(&voice(0.4), 2.5), Some(false));
        assert_eq!(profile.is_somebody_else(&voice(0.4), 30.0), Some(true));
        assert_eq!(
            profile.is_somebody_else(&voice(0.1), 1.9),
            None,
            "too short to tell"
        );
    }

    #[test]
    fn to_be_sure_takes_more_than_not_to_be_somebody_else() {
        let profile = Profile::of(read()).unwrap();
        let voice = |like| print(like, 30);
        assert!(profile.is_surely(&voice(0.9), 5.0));
        assert!(!profile.is_surely(&voice(0.9), 1.9), "too short to tell");
        // Neither surely theirs nor clearly somebody else's.
        assert!(!profile.is_surely(&voice(0.45), 5.0));
        assert_eq!(profile.is_somebody_else(&voice(0.45), 5.0), Some(false));
        assert!(profile.goes_on_in(&voice(0.45)) && !profile.goes_on_in(&voice(0.2)));
        for seconds in [2.0, 3.0, 4.0, 5.0, 8.0, 10.0, 60.0] {
            assert!(
                at(&SURELY, seconds) > at(&SOMEBODY_ELSE, seconds),
                "{seconds}"
            );
        }
    }

    #[test]
    fn a_limit_between_two_lengths_lies_between_theirs() {
        let known = [(2.0, 0.2), (4.0, 0.4)];
        for (seconds, limit) in [(1.0, 0.2), (2.0, 0.2), (3.0, 0.3), (4.0, 0.4), (60.0, 0.4)] {
            assert!((at(&known, seconds) - limit).abs() < 1e-6, "{seconds}");
        }
    }

    #[test]
    fn a_profile_is_read_as_it_was_kept() {
        let profile = Profile::of(read()).unwrap();
        let bytes = profile.to_bytes();
        let again = Profile::from_bytes(&bytes).unwrap();
        assert!(again.middle.alike(&profile.middle) > 0.999_999);

        assert!(Profile::from_bytes(&[]).is_none());
        assert!(Profile::from_bytes(&bytes[..bytes.len() - 1]).is_none());
        let mut other = bytes.to_vec();
        other[0] = 2;
        assert!(Profile::from_bytes(&other).is_none(), "another form");
        let mut broken = bytes.to_vec();
        broken[1..5].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(Profile::from_bytes(&broken).is_none());
    }

    #[test]
    fn nobody_finds_the_numbers_in_a_log() {
        let text = format!("{:?}", Profile::of(read()).unwrap());
        assert!(!text.contains("0."), "{text}");
    }
}
