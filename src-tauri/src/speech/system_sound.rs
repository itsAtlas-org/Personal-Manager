// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What this computer plays, for a meeting that is a call: the others are in there, and the microphone hears
//! them only when they come out of a loudspeaker.
//!
//! It is everything the computer plays, music too, so PM takes it only for a meeting whose user left that
//! switched on (I-48). It goes into the recording together with the microphone, as one sound, and is
//! never kept apart from it: only how loud each of the two was is noted ([`super::speakers`]).
//!
//! The two have clocks of their own. The microphone's is the one that counts: for each piece of it as much
//! is taken from the computer, out of a small cushion that evens out what comes in lumps. A computer that
//! plays nothing may give nothing at all, and that is silence.

use std::collections::VecDeque;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

use super::SAMPLE_RATE;

#[cfg_attr(target_os = "linux", path = "system_sound/linux.rs")]
#[cfg_attr(windows, path = "system_sound/windows.rs")]
#[cfg_attr(target_os = "macos", path = "system_sound/macos.rs")]
#[cfg_attr(mobile, path = "system_sound/phone.rs")]
mod ear;

/// How often PM looks whether it still hears the loudspeakers or headphones that are in use.
const LOOK: Duration = Duration::from_secs(2);
/// This much is held before any of it is used, a fifth of a second.
const CUSHION: usize = SAMPLE_RATE / 5;
/// With more than this left the others come late, and PM catches up where the computer is quiet.
const MUCH: usize = CUSHION * 3 / 2;
/// More than this and the two would drift apart.
const MOST: usize = SAMPLE_RATE;

/// How the microphone is turned down while the computer speaks. What comes out of a loudspeaker is heard by
/// it too, a moment later, and a voice that is there twice can't be written down.
const LOW: f32 = 0.2;
/// The computer speaks from here on: the root of the mean square, of 1.
const LOUD: f32 = 0.01;
/// How long that is looked at, and how long it stays turned down afterwards, for the room to go quiet.
const GLANCE: usize = SAMPLE_RATE / 50;
const HOLD: usize = SAMPLE_RATE * 3 / 10;
/// Up and down within a hundredth of a second, so that nothing clicks.
const STEP: f32 = 100.0 / SAMPLE_RATE as f32;
/// Anything above this is a sound, and not the noise of a sound card.
const SOUND: u16 = 100;

/// How it goes with the computer's own sound.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "is", content = "why", rename_all = "snake_case")]
pub enum Computer {
    /// Nobody asked for it.
    #[default]
    Off,
    /// PM listens, and nothing was played so far.
    Quiet,
    Heard,
    /// It can't be had, and the recording goes on with the microphone alone.
    Trouble(String),
}

/// The computer's own sound, while it is wanted. **Dropping it lets go of it.**
pub struct SystemSound {
    both: Arc<Mutex<Both>>,
    /// Going away is what tells the thread that listens to end. Nobody waits for it: a sound server that
    /// doesn't answer mustn't hold up the end of a meeting.
    _keep: Sender<()>,
}

impl SystemSound {
    /// Begin to listen. It returns at once, because the system may ask the user first. With `headphones`
    /// nothing it plays reaches the microphone, as the user says: PM can't tell.
    pub fn open(headphones: bool) -> Self {
        let (this, kept) = Self::new(headphones);
        let both = this.both.clone();
        let thread = std::thread::Builder::new().name("pm-system-sound".into());
        if let Err(e) = thread.spawn(move || follow(&both, &kept)) {
            this.both.lock().unwrap().trouble = Some(e.to_string());
        }
        this
    }

    fn new(headphones: bool) -> (Self, Receiver<()>) {
        let (keep, kept) = mpsc::channel();
        let both = Arc::new(Mutex::new(Both {
            headphones,
            ..Both::default()
        }));
        (Self { both, _keep: keep }, kept)
    }

    /// The two as one sound, as long as `mic`, and the computer's part of it.
    pub fn with(&self, mic: &[i16]) -> (Vec<i16>, Vec<i16>) {
        self.both.lock().unwrap().mix(mic)
    }

    /// A new microphone begins. What was played while there was none has no place beside its sound.
    pub fn catch_up(&self) {
        self.both.lock().unwrap().trim();
    }

    pub fn how(&self) -> Computer {
        let both = self.both.lock().unwrap();
        match &both.trouble {
            Some(why) => Computer::Trouble(why.clone()),
            None if both.heard => Computer::Heard,
            None => Computer::Quiet,
        }
    }

    /// One that plays what a test puts in, and what it puts in the way.
    #[cfg(test)]
    pub fn scripted() -> (impl Fn(Result<&[i16], &str>), Self) {
        let (this, _) = Self::new(false);
        let both = this.both.clone();
        let play = move |sound: Result<&[i16], &str>| match sound {
            Ok(sound) => both.lock().unwrap().add(sound),
            Err(why) => both.lock().unwrap().trouble = Some(why.into()),
        };
        (play, this)
    }
}

/// Listen to what is in use now, and to another when that changes, until nobody wants it any more.
fn follow(both: &Arc<Mutex<Both>>, kept: &Receiver<()>) {
    loop {
        let to = both.clone();
        let ear = ear::Ear::open(move |sound| to.lock().unwrap().add(sound));
        {
            let mut both = both.lock().unwrap();
            let trouble = ear.as_ref().err().cloned();
            if let Some(why) = trouble.as_ref().filter(|_| trouble != both.trouble) {
                eprintln!("[speech] the computer's own sound: {why}");
            }
            both.trouble = trouble;
        }
        loop {
            if !matches!(kept.recv_timeout(LOOK), Err(RecvTimeoutError::Timeout)) {
                return;
            }
            if !ear.as_ref().is_ok_and(ear::Ear::is_right) {
                break;
            }
        }
    }
}

/// What was played and isn't used yet, and how it becomes one sound with the microphone's.
struct Both {
    /// The microphone is never turned down: it doesn't hear what is played.
    headphones: bool,
    held: VecDeque<i16>,
    /// The cushion was full, and since then it was never empty.
    flows: bool,
    /// How many samples the microphone gave since the computer last gave any.
    alone: usize,
    /// How many samples the microphone stays turned down for, and how loud it is now, of 1.
    low: usize,
    gain: f32,
    heard: bool,
    trouble: Option<String>,
}

impl Default for Both {
    fn default() -> Self {
        Self {
            headphones: false,
            held: VecDeque::new(),
            flows: false,
            alone: 0,
            low: 0,
            gain: 1.0,
            heard: false,
            trouble: None,
        }
    }
}

impl Both {
    fn add(&mut self, sound: &[i16]) {
        self.heard |= sound.iter().any(|s| s.unsigned_abs() > SOUND);
        self.held.extend(sound);
        self.alone = 0;
        if self.held.len() > MOST {
            self.trim();
        }
    }

    /// Leave no more than the cushion, the newest of it.
    fn trim(&mut self) {
        let over = self.held.len().saturating_sub(CUSHION);
        self.held.drain(..over);
    }

    fn mix(&mut self, mic: &[i16]) -> (Vec<i16>, Vec<i16>) {
        // A computer that has stopped playing may give nothing more, not even silence. Then the end of what
        // it played won't fill the cushion, and has waited long enough.
        self.flows |= self.held.len() >= CUSHION || self.alone >= CUSHION;
        self.alone += mic.len();
        while self.held.len() > mic.len() + MUCH && !is_loud(&self.held.make_contiguous()[..GLANCE])
        {
            self.held.drain(..GLANCE);
        }
        // What is still to come counts: out of the loudspeaker it came already.
        if !self.headphones && self.held.make_contiguous().chunks(GLANCE).any(is_loud) {
            self.low = HOLD.max(mic.len());
        }
        mic.iter()
            .map(|mic| {
                let played = if self.flows {
                    self.held.pop_front()
                } else {
                    None
                };
                self.flows = played.is_some();
                let aim = if self.low > 0 { LOW } else { 1.0 };
                self.low = self.low.saturating_sub(1);
                self.gain += (aim - self.gain).clamp(-STEP, STEP);
                let played = played.unwrap_or(0);
                let sum = f32::from(*mic) * self.gain + f32::from(played);
                // The cast keeps it within what 16 bits hold.
                (sum.round() as i16, played)
            })
            .unzip()
    }
}

fn is_loud(sound: &[i16]) -> bool {
    let sum: f32 = sound
        .iter()
        .map(|s| (f32::from(*s) / 32_768.0).powi(2))
        .sum();
    sum / sound.len() as f32 > LOUD * LOUD
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tenth of a second.
    const PIECE: usize = SAMPLE_RATE / 10;

    fn tone(loud: i16, samples: usize) -> Vec<i16> {
        (0..samples)
            .map(|i| if i / 20 % 2 == 0 { loud } else { -loud })
            .collect()
    }

    #[test]
    fn a_computer_that_plays_nothing_changes_nothing() {
        let mut both = Both::default();
        let mic = tone(3000, PIECE);
        assert_eq!(both.mix(&mic).0, mic);
        both.add(&vec![0; SAMPLE_RATE / 2]);
        assert_eq!(both.mix(&mic).0, mic);
        assert!(!both.heard);
    }

    #[test]
    fn what_is_played_comes_out_whole_however_it_comes_in() {
        let mut both = Both::default();
        let played: Vec<i16> = (0..SAMPLE_RATE).map(|i| (i % 30_000) as i16).collect();
        let mut out = Vec::new();
        let (mut pieces, mut there) = (played.chunks(PIECE), 0);
        for step in 0..20 {
            // Two pieces at once, and then none, as from a computer that is busy.
            for piece in pieces.by_ref().take(if step % 2 == 0 { 2 } else { 0 }) {
                both.add(piece);
                there += piece.len();
            }
            assert!(both.held.len() <= there);
            out.extend(both.mix(&vec![0; PIECE]).0);
        }
        assert_eq!(out[..played.len()], played);
        assert!(
            out[played.len()..].iter().all(|s| *s == 0),
            "then it is quiet"
        );
        assert!(both.heard);
    }

    /// What each side put into the sound can be told apart afterwards.
    #[test]
    fn the_computers_part_is_told_beside_the_whole() {
        let mut both = Both::default();
        both.add(&tone(5000, SAMPLE_RATE));
        let mic = vec![100; PIECE];
        for _ in 0..3 {
            let (whole, played) = both.mix(&mic);
            assert_eq!(whole.len(), played.len());
            let own = whole.iter().zip(&played).map(|(w, p)| w - p);
            assert!(own.into_iter().all(|s| (20..=100).contains(&s)));
        }
        assert!(both.mix(&mic).1.iter().all(|s| s.abs() == 5000));
        assert_eq!(Both::default().mix(&mic), (mic, vec![0; PIECE]));
    }

    /// The first word after a silence isn't torn apart by sound that is only just coming in.
    #[test]
    fn it_waits_for_the_cushion_again_after_a_silence() {
        let mut both = Both::default();
        both.add(&tone(5000, CUSHION));
        both.mix(&vec![0; CUSHION + 1]);
        both.add(&tone(5000, CUSHION - 1));
        assert!(both.mix(&vec![0; PIECE]).0.iter().all(|s| *s == 0));
        both.add(&tone(5000, 1));
        assert!(both.mix(&vec![0; PIECE]).0.iter().any(|s| *s != 0));
    }

    #[test]
    fn it_never_falls_far_behind() {
        let mut both = Both::default();
        for _ in 0..50 {
            both.add(&tone(5000, PIECE));
            assert!(both.held.len() <= MOST);
        }
        both.add(&vec![7; MOST]);
        assert_eq!(both.held.len(), CUSHION, "the newest is what is left");
        assert!(both.held.iter().all(|s| *s == 7));
    }

    #[test]
    fn a_short_sound_is_played_out_though_nothing_comes_after_it() {
        let mut both = Both::default();
        let played = tone(5000, CUSHION / 2);
        both.add(&played);
        let out: Vec<i16> = (0..4).flat_map(|_| both.mix(&vec![0; PIECE]).0).collect();
        assert_eq!(out[CUSHION..][..played.len()], played, "after the cushion");
        assert!(both.held.is_empty());
        // The microphone isn't left turned down.
        let mic = vec![10_000; PIECE];
        let after: Vec<i16> = (0..4).flat_map(|_| both.mix(&mic).0).collect();
        assert_eq!(after[after.len() - 1], 10_000);
    }

    #[test]
    fn what_piled_up_is_worked_off_where_the_computer_is_quiet() {
        let mut both = Both::default();
        let late = MOST - PIECE;
        both.add(&tone(5000, late));
        let mut out = Vec::new();
        for _ in 0..20 {
            both.add(&tone(5000, PIECE));
            out.extend(both.mix(&vec![0; PIECE]).0);
            assert_eq!(both.held.len(), late, "nothing is cut out of a word");
        }
        for _ in 0..20 {
            both.add(&vec![0; PIECE]);
            out.extend(both.mix(&vec![0; PIECE]).0);
        }
        assert_eq!(both.held.len(), MUCH);
        let words = out.iter().filter(|s| **s != 0).count();
        assert_eq!(words, late + 20 * PIECE, "and all of the words are there");
        // From there on nothing more is dropped.
        both.add(&vec![0; PIECE]);
        both.mix(&vec![0; PIECE]);
        assert_eq!(both.held.len(), MUCH);
    }

    #[test]
    fn the_microphone_is_turned_down_while_the_computer_speaks() {
        let mut both = Both::default();
        let mic = vec![10_000; PIECE];
        both.add(&vec![0; CUSHION]);
        assert_eq!(both.mix(&mic).0, mic);
        // It came out of the loudspeaker a moment ago, though it isn't its turn in the cushion yet.
        both.add(&tone(5000, PIECE));
        let out = both.mix(&mic).0;
        assert_eq!(
            out[PIECE - 1],
            2000,
            "turned down, and the sound isn't there yet"
        );
        assert!(out[0] > 9900, "without a jump");
        for pair in out.windows(2) {
            assert!(pair[0].abs_diff(pair[1]) < 100, "{pair:?}");
        }
        both.add(&vec![0; PIECE * 3]);
        let quiet: Vec<i16> = (0..8).flat_map(|_| both.mix(&mic).0).collect();
        assert_eq!(quiet[quiet.len() - 1], 10_000, "and up again after it");
        // Music far in the background is no reason.
        both.add(&tone(100, CUSHION));
        assert!(both.mix(&mic).0[PIECE - 1] >= 9900);
    }

    #[test]
    fn with_headphones_the_microphone_is_as_loud_as_ever() {
        let (system, _) = SystemSound::new(true);
        let mic = vec![10_000; CUSHION];
        let played = tone(5000, CUSHION);
        system.both.lock().unwrap().add(&played[1..]);
        assert_eq!(system.with(&mic).0, mic, "it is on its way");
        system.both.lock().unwrap().add(&played[..1]);
        let out = system.with(&mic).0;
        assert!(out.iter().all(|s| [5000, 15_000].contains(s)), "both whole");
    }

    #[test]
    fn two_loud_ones_dont_wrap_around() {
        let mut both = Both::default();
        both.add(&vec![i16::MAX; CUSHION]);
        let (out, _) = both.mix(&vec![i16::MAX; CUSHION]);
        assert!(out.iter().all(|s| *s == i16::MAX));
        both.add(&vec![i16::MIN; CUSHION]);
        let (out, _) = both.mix(&vec![i16::MIN; CUSHION]);
        assert!(out.iter().all(|s| *s == i16::MIN));
    }

    #[test]
    fn it_says_how_it_goes() {
        let (play, system) = SystemSound::scripted();
        assert_eq!(system.how(), Computer::Quiet);
        play(Ok(&[3, -3, 0]));
        assert_eq!(system.how(), Computer::Quiet, "that is no sound");
        play(Ok(&[400, -400]));
        assert_eq!(system.how(), Computer::Heard);
        play(Err("No."));
        let how = serde_json::to_value(system.how()).unwrap();
        assert_eq!(how, serde_json::json!({ "is": "trouble", "why": "No." }));
    }

    /// The real way in. By hand, while something plays:
    ///   cargo test … by_hand_the_computers_own_sound -- --ignored --nocapture
    #[test]
    #[ignore = "needs a computer that plays something"]
    fn by_hand_the_computers_own_sound() {
        let system = SystemSound::open(false);
        let mut out = Vec::new();
        for _ in 0..80 {
            std::thread::sleep(Duration::from_millis(100));
            out.extend(system.with(&vec![0; PIECE]).0);
        }
        assert_eq!(system.how(), Computer::Heard);
        let sound = out.iter().filter(|s| s.unsigned_abs() > SOUND).count();
        println!("{sound} of {} samples", out.len());
        if let Some(path) = std::env::var_os("PM_SYSTEM_SOUND_TO") {
            let bytes: Vec<u8> = out.iter().flat_map(|s| s.to_le_bytes()).collect();
            std::fs::write(path, bytes).unwrap();
        }
    }
}
