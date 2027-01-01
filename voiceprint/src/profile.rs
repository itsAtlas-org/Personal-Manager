// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is kept of one person's voice, and whether another sound could be theirs.

use zeroize::Zeroizing;

use crate::ear::{Print, NUMBERS};
use crate::later::{self, tidy, Later, On, A_DAY};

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

/// At least this much like the sentences is so surely the person that PM may learn from it, and only when there is
/// this much of it, in seconds. What was learned before doesn't count here: step by step it could lead to
/// somebody else's voice.
const TEACHES: f32 = 0.60;
const TEACHES_FROM: f32 = 3.0;
/// From so many on, what was said later counts as much as the sentences, and never more.
const AS_MUCH: usize = 6;

/// Of the bytes in [`Profile::to_bytes`]: when the sentences were read, and they, and what was said later.
const FORM: u8 = 2;
/// Of a PM that knew nothing but the sentences.
const ONLY_SENTENCES: u8 = 1;
/// The sentences, in bytes.
const READ: usize = SENTENCES * NUMBERS * 4;

/// One person's voice: the sentences they have read, and what they said later.
#[derive(Clone, Debug)]
pub struct Profile {
    /// When they were read, in seconds since 1970. 0: nobody knows.
    read_at: u64,
    sentences: Vec<Print>,
    later: Vec<Later>,
    /// What the sentences have in common.
    read: Print,
    /// And what all of it has in common. What is heard is compared with this.
    middle: Print,
}

impl Profile {
    /// `None` when that isn't every sentence, or not all of them sound like the same person.
    pub fn of(sentences: Vec<Print>, read_at: u64) -> Option<Self> {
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
        let read = Print::middle(&sentences)?;
        Some(Self {
            read_at,
            sentences,
            later: Vec::new(),
            middle: read.clone(),
            read,
        })
    }

    /// Learn from `voice`, in which nobody else spoke for so many seconds ([`Self::goes_on_in`]), on this `day`
    /// since 1970. Whether it did: most of what is said is too short, too unlike the sentences or one too many.
    pub fn learn(&mut self, voice: &Print, seconds: f32, day: u32, on: On) -> bool {
        if !self.would_learn(voice, seconds, day, on) {
            return false;
        }
        let new = Later {
            day,
            on,
            print: voice.clone(),
        };
        if self.later.contains(&new) {
            return false;
        }
        self.later.push(new.clone());
        self.weigh();
        // One that is older than all that are kept is gone again.
        self.later.contains(&new)
    }

    /// Whether it would. That costs nothing, unlike finding out that nobody else spoke.
    pub fn would_learn(&self, voice: &Print, seconds: f32, day: u32, on: On) -> bool {
        let today = self.later.iter().filter(|l| l.day == day && l.on == on);
        seconds >= TEACHES_FROM && self.teaches(voice) && today.count() < A_DAY
    }

    fn teaches(&self, voice: &Print) -> bool {
        self.read.alike(voice) >= TEACHES
    }

    /// How many things it has learned from since the sentences.
    pub fn learned(&self) -> usize {
        self.later.len()
    }

    /// The same, of a profile that is so many bytes long.
    pub fn learned_in(bytes: usize) -> usize {
        bytes.saturating_sub(1 + 8 + READ) / later::BYTES
    }

    /// Whether both come from the same sentences, so that [`Self::join`] makes one of them.
    pub fn is_same_lesson(&self, other: &Self) -> bool {
        self.sentences == other.sentences
    }

    /// When the sentences were read, in seconds since 1970. 0: nobody knows.
    pub fn read_at(&self) -> u64 {
        self.read_at
    }

    /// Whether the sentences of this one were read later.
    pub fn is_newer(&self, other: &Self) -> bool {
        self.read_at > other.read_at
    }

    /// Take in what another device of the person's has learned since the same sentences. Whether that was
    /// anything new.
    pub fn join(&mut self, other: &Self, today: u32) -> bool {
        if !self.is_same_lesson(other) {
            return false;
        }
        let before = self.later.clone();
        // A device whose clock is years ahead would push out everything else. A day is the time zones.
        let new = other.later.iter().filter(|l| l.day <= today + 1);
        self.later.extend(new.cloned());
        self.weigh();
        self.later != before
    }

    fn weigh(&mut self) {
        let later = std::mem::take(&mut self.later);
        self.later = later
            .into_iter()
            .filter(|l| self.teaches(&l.print))
            .collect();
        tidy(&mut self.later);
        let share = self.later.len().min(AS_MUCH) as f32 / AS_MUCH as f32;
        let later = Print::middle(self.later.iter().map(|l| &l.print));
        let both = later.and_then(|later| Print::weighed([(&self.read, 1.0), (&later, share)]));
        self.middle = both.unwrap_or_else(|| self.read.clone());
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
        let room = 1 + 8 + READ + self.later.len() * later::BYTES;
        let mut bytes = Zeroizing::new(Vec::with_capacity(room));
        bytes.push(FORM);
        bytes.extend_from_slice(&self.read_at.to_le_bytes());
        self.sentences.iter().for_each(|s| s.write(&mut bytes));
        self.later.iter().for_each(|l| l.write(&mut bytes));
        bytes
    }

    /// `None` when those aren't bytes of [`Self::to_bytes`].
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        let (read_at, rest) = match bytes.split_first()? {
            (&ONLY_SENTENCES, rest) => (0, rest),
            (&FORM, rest) => {
                let (read_at, rest) = rest.split_first_chunk()?;
                (u64::from_le_bytes(*read_at), rest)
            }
            _ => return None,
        };
        let (sentences, later) = rest.split_at_checked(READ)?;
        let sentences = sentences.as_chunks().0.iter().map(Print::read);
        let mut profile = Self::of(sentences.collect::<Option<_>>()?, read_at)?;
        let (later, []) = later.as_chunks() else {
            return None;
        };
        profile.later = later.iter().map(Later::read).collect::<Option<_>>()?;
        profile.weigh();
        Some(profile)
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
        assert!(Profile::of(read(), 0).is_some());
        assert!(
            Profile::of(read()[..5].to_vec(), 0).is_none(),
            "one is missing"
        );
        let mut mixed = read();
        mixed[3] = print(0.1, 20);
        assert!(
            Profile::of(mixed, 0).is_none(),
            "somebody else has read one"
        );
    }

    #[test]
    fn the_shorter_it_is_the_less_alike_it_may_be() {
        let profile = Profile::of(read(), 0).unwrap();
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
        let profile = Profile::of(read(), 0).unwrap();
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

    /// Like the sentences this much, and different in a way of its own.
    fn said(like: f32, way: usize) -> Print {
        print(like, 40 + way)
    }

    #[test]
    fn it_learns_only_from_what_is_surely_theirs() {
        let mut mine = Profile::of(read(), 0).unwrap();
        assert!(
            !mine.learn(&said(0.95, 0), 2.9, 100, On::Phone),
            "too short"
        );
        assert!(!mine.learn(&said(0.55, 0), 9.0, 100, On::Phone), "unlike");
        assert_eq!(mine.learned(), 0);
        for way in 0..3 {
            assert!(mine.learn(&said(0.8, way), 3.0, 100, On::Phone));
        }
        assert!(
            !mine.learn(&said(0.8, 3), 3.0, 100, On::Phone),
            "enough for one day"
        );
        assert!(mine.learn(&said(0.8, 3), 3.0, 100, On::Computer));
        assert!(mine.learn(&said(0.8, 4), 3.0, 101, On::Phone));
        assert!(
            !mine.learn(&said(0.8, 4), 3.0, 101, On::Phone),
            "twice the same"
        );
        assert_eq!(mine.learned(), 5);
    }

    #[test]
    fn what_it_learns_helps_and_never_counts_more_than_the_sentences() {
        let mut mine = Profile::of(read(), 0).unwrap();
        // With a cold, say: always different in the same way.
        let cold = said(0.7, 0);
        let (before, read) = (mine.middle.alike(&cold), mine.read.clone());
        for day in 0..40 {
            let today = Print::weighed([(&cold, 1.0), (&said(0.9, 1 + day), 0.1)]).unwrap();
            assert!(mine.learn(&today, 5.0, day as u32, On::Phone));
        }
        assert!(mine.middle.alike(&cold) > before + 0.1);
        assert!(mine.middle.alike(&read) >= mine.middle.alike(&cold) - 0.02);
        assert_eq!(mine.learned(), later::KEPT);
        assert!(mine.later.iter().all(|l| l.day >= 10), "the newest");
    }

    #[test]
    fn it_cant_be_led_to_another_voice_step_by_step() {
        let mut mine = Profile::of(read(), 0).unwrap();
        let other = said(0.0, 0);
        // Each is a little more like the other one than what was learned before.
        for day in 0..400 {
            let like = 1.0 - day as f32 / 400.0;
            mine.learn(&said(like, 0), 9.0, day, On::Computer);
        }
        assert!(mine.learned() > 0);
        assert!(
            !mine.is_surely(&other, 2.0),
            "{}",
            mine.middle.alike(&other)
        );
    }

    #[test]
    fn two_devices_come_to_know_the_same() {
        let lesson = Profile::of(read(), 7).unwrap();
        let (mut phone, mut computer) = (lesson.clone(), lesson);
        for way in 0..40 {
            phone.learn(&said(0.8, way), 4.0, 100 + way as u32, On::Phone);
            computer.learn(&said(0.7, 50 + way), 4.0, 90 + way as u32, On::Computer);
        }
        assert!(phone.join(&computer, 200) && computer.join(&phone, 200));
        assert_eq!(
            phone.learned(),
            2 * later::KEPT,
            "neither pushes out the other's"
        );
        assert_eq!(*phone.to_bytes(), *computer.to_bytes());
        assert!(!phone.join(&computer, 200), "nothing new");

        // What another device says is held against the sentences here as well, and its clock may be wrong.
        let mut wrong = computer.clone();
        wrong.later[0].print = said(0.3, 3);
        wrong.later[1].day = 5000;
        assert!(!phone.join(&wrong, 200));
    }

    #[test]
    fn another_lesson_is_never_joined() {
        let mut mine = Profile::of(read(), 7).unwrap();
        let mut again: Vec<Print> = read();
        again[0] = print(0.9, 20);
        let mut again = Profile::of(again, 9).unwrap();
        assert!(again.learn(&said(0.8, 0), 4.0, 100, On::Phone));
        assert!(!mine.is_same_lesson(&again) && !mine.join(&again, 100));
        assert!(again.is_newer(&mine) && !mine.is_newer(&again));
        assert_eq!(mine.learned(), 0);
    }

    #[test]
    fn a_profile_is_read_as_it_was_kept() {
        let mut profile = Profile::of(read(), 1_800_000_000).unwrap();
        profile.learn(&said(0.8, 1), 3.0, 100, On::Computer);
        profile.learn(&said(0.8, 2), 3.0, 101, On::Phone);
        let bytes = profile.to_bytes();
        let again = Profile::from_bytes(&bytes).unwrap();
        assert_eq!(*again.to_bytes(), *bytes, "to the last bit");
        assert_eq!(Profile::learned_in(bytes.len()), 2);
        assert!(again.middle.alike(&profile.middle) > 0.999_999);

        assert!(Profile::from_bytes(&[]).is_none());
        assert!(Profile::from_bytes(&bytes[..bytes.len() - 1]).is_none());
        let changed = |at: usize, to: &[u8]| {
            let mut bytes = bytes.to_vec();
            bytes[at..at + to.len()].copy_from_slice(to);
            Profile::from_bytes(&bytes)
        };
        assert!(changed(0, &[3]).is_none(), "another form");
        assert!(changed(9, &f32::NAN.to_le_bytes()).is_none());
        assert!(
            changed(9 + READ + 4, &[9]).is_none(),
            "an unknown kind of device"
        );
    }

    #[test]
    fn a_profile_from_before_it_learned_is_still_read() {
        let now = Profile::of(read(), 0).unwrap();
        let mut old = vec![ONLY_SENTENCES];
        now.sentences.iter().for_each(|s| s.write(&mut old));
        assert_eq!(Profile::learned_in(old.len()), 0);
        let old = Profile::from_bytes(&old).unwrap();
        assert!(old.is_same_lesson(&now) && old.learned() == 0);
    }

    #[test]
    fn nobody_finds_the_numbers_in_a_log() {
        let text = format!("{:?}", Profile::of(read(), 0).unwrap());
        assert!(!text.contains("0."), "{text}");
    }
}
