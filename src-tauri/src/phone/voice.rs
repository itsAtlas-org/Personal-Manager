// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whose voice a note on the phone is in, once the person has read six sentences for it and for as long as they
//! want it (INVARIANTS.md I-48). Whoever holds the phone can speak a note without unlocking PM. It waits
//! (`board.rs`), and with this what was surely the person's own voice no longer has to be confirmed by hand: it
//! is their card as soon as they have unlocked PM. What wasn't waits for them, with the reason.
//!
//! - **It opens nothing.** A recording of the person passes, and a good copy of their voice. So a voice never unlocks
//!   PM, and before somebody has done that nothing says what came of it.
//! - **It has to be sure.** On the computer PM leaves out what is clearly somebody else's. Here the whole note has to
//!   be like the person's voice, and every two seconds of it, or a sentence could be added to theirs. Anything
//!   else waits, also a note that PM didn't get to check.
//! - **The sound never leaves the engine.** Android's side hands it over as it comes (`Mic.kt`), the page only gets
//!   the recording's number. It is in memory until it is judged, and wiped. What is kept of it is one word.
//!
//! In the open PM it is as on the computer: only what is clearly somebody else's is put aside, and shown.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use pm_voiceprint::{Broken, Ear, Print, Profile, SAMPLE_RATE};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

/// What PM makes of the voice in a note. Kept with the note while it waits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Whose {
    /// The person's, all along.
    Mine,
    /// Clearly somebody else's.
    Other,
    /// The person's on the whole, but not in each part of it.
    Mixed,
    /// Too little was said to tell.
    Short,
    /// Like theirs, though not enough to be sure. What a newer PM wrote is this too.
    #[serde(other)]
    Unsure,
}

/// More than this, in samples, PM doesn't keep. Nobody has heard the end of such a note, so it is never sure.
const LONGEST: usize = 5 * 60 * SAMPLE_RATE;

/// A recording, in the pieces it came in. Each is wiped when it goes; one list that grows would leave copies behind.
#[derive(Default)]
pub struct Sound {
    pieces: Vec<Zeroizing<Vec<i16>>>,
    samples: usize,
    /// It went on for longer than this is.
    cut: bool,
}

impl Sound {
    fn add(&mut self, piece: &[i16]) {
        if self.samples + piece.len() > LONGEST {
            self.cut = true;
            return;
        }
        self.samples += piece.len();
        self.pieces.push(Zeroizing::new(piece.to_vec()));
    }

    pub fn whole(&self) -> Zeroizing<Vec<f32>> {
        let mut whole = Zeroizing::new(Vec::with_capacity(self.samples));
        let samples = self.pieces.iter().flat_map(|piece| piece.iter());
        whole.extend(samples.map(|sample| f32::from(*sample) / 32_768.0));
        whole
    }
}

/// Whose voice it is. `clearly` hears early whether it is clearly somebody else's: the open PM needs no more.
/// `surely` gets the voice when it is the person's all along, and for how many seconds it speaks.
pub fn judge(
    ear: &Ear,
    mine: &Profile,
    sound: &Sound,
    clearly: impl FnOnce(bool),
    surely: impl FnOnce(Print, f32),
) -> Result<Whose, Broken> {
    let whole = sound.whole();
    let Some((voice, seconds)) = ear.voice(&whole)? else {
        clearly(false);
        return Ok(Whose::Short);
    };
    let other = mine.is_somebody_else(&voice, seconds);
    clearly(other == Some(true));
    match other {
        None => return Ok(Whose::Short),
        Some(true) => return Ok(Whose::Other),
        Some(false) => {}
    }
    if sound.cut || !mine.is_surely(&voice, seconds) {
        return Ok(Whose::Unsure);
    }
    for stretch in ear.stretches(&whole) {
        if !mine.goes_on_in(&stretch?) {
            return Ok(Whose::Mixed);
        }
    }
    surely(voice, seconds);
    Ok(Whose::Mine)
}

/// The recordings: the one that is being made, and what came of those before it.
///
/// A note is saved at once, so its words can be there before its voice is judged, or after. Whichever comes second
/// puts the two together.
pub struct Takes {
    now: Mutex<Now>,
    changed: Condvar,
    /// Write down what came of it, with the note that it's in.
    keep: fn(&str, Whose),
}

#[derive(Default)]
struct Now {
    last: u32,
    recording: Option<(u32, Sound, Sender<Sound>)>,
    /// Begun, and not judged yet.
    due: BTreeSet<u32>,
    /// Whether it is clearly somebody else's, as soon as that is known.
    clearly: BTreeMap<u32, bool>,
    /// What came of it, until it is with its note. `None`: PM couldn't judge it.
    came: BTreeMap<u32, Option<Whose>>,
    /// The note that waits to be told.
    notes: BTreeMap<u32, String>,
}

impl Takes {
    pub const fn new(keep: fn(&str, Whose)) -> Self {
        Self {
            now: Mutex::new(Now {
                last: 0,
                recording: None,
                due: BTreeSet::new(),
                clearly: BTreeMap::new(),
                came: BTreeMap::new(),
                notes: BTreeMap::new(),
            }),
            changed: Condvar::new(),
            keep,
        }
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The number of a new recording. `judge` runs beside it: it can make itself ready, and then waits for the
    /// whole sound, which never comes when the recording is thrown away.
    pub fn begin(
        &'static self,
        judge: impl FnOnce(Receiver<Sound>, &dyn Fn(bool)) -> Option<Whose> + Send + 'static,
    ) -> u32 {
        let (whole, sound) = mpsc::channel();
        let take = {
            let mut now = self.now();
            now.last += 1;
            let take = now.last;
            // One at a time. The one before loses its sender, and with it its judge.
            now.recording = Some((take, Sound::default(), whole));
            now.due.insert(take);
            // Nobody has asked for these in a long time.
            let old = take.saturating_sub(50);
            now.clearly.retain(|one, _| *one > old);
            now.came.retain(|one, _| *one > old);
            take
        };
        std::thread::spawn(move || {
            // A judge that breaks has judged nothing, and nobody may wait for it for ever.
            let over = Over { takes: self, take };
            let clearly = |other| {
                self.now().clearly.insert(take, other);
                self.changed.notify_all();
            };
            let came = judge(sound, &clearly);
            self.now().came.insert(take, came);
            drop(over);
        });
        take
    }

    pub fn hears(&self, take: u32, piece: &[i16]) {
        if let Some((_, sound, _)) = self.now().recording.as_mut().filter(|r| r.0 == take) {
            sound.add(piece);
        }
    }

    /// The recording is over. With `whole` it is judged, without it is thrown away.
    pub fn ends(&self, take: u32, whole: bool) {
        let Some((_, sound, judge)) = self.now().recording.take_if(|r| r.0 == take) else {
            return;
        };
        if whole {
            let _ = judge.send(sound);
        }
    }

    /// The words of this recording are in this note.
    pub fn is_in(&self, take: u32, note: &str) {
        let mut now = self.now();
        if now.due.contains(&take) {
            // The first note: another one can't have the same voice.
            now.notes.entry(take).or_insert_with(|| note.to_owned());
            return;
        }
        // Once, for the same reason.
        let came = now.came.remove(&take).flatten();
        drop(now);
        if let Some(whose) = came {
            (self.keep)(note, whose);
        }
    }

    /// Wait until `done`, for a while at most.
    fn until<T>(&self, mut done: impl FnMut(&mut Now) -> Option<T>) -> Option<T> {
        let end = Instant::now() + Duration::from_secs(20);
        let mut now = self.now();
        loop {
            if let Some(done) = done(&mut now) {
                return Some(done);
            }
            let left = end.checked_duration_since(Instant::now())?;
            let woken = self.changed.wait_timeout(now, left);
            now = woken.unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    /// Whether it is clearly somebody else's. `None` when PM can't say.
    pub fn is_clearly_other(&self, take: u32) -> Option<bool> {
        self.until(|now| match now.clearly.get(&take) {
            Some(other) => Some(Some(*other)),
            None => (!now.due.contains(&take)).then_some(None),
        })
        .flatten()
    }

    /// Returns once it is judged.
    pub fn is_over(&self, take: u32) {
        self.until(|now| (!now.due.contains(&take)).then_some(()));
    }

    /// Returns once every note has been told whose voice it is.
    pub fn all_told(&self) {
        self.until(|now| now.notes.is_empty().then_some(()));
    }

    fn judged(&self, take: u32) {
        let mut now = self.now();
        now.due.remove(&take);
        let note = now.notes.get(&take).cloned();
        let came = match note {
            Some(_) => now.came.remove(&take).flatten(),
            None => None,
        };
        drop(now);
        if let (Some(note), Some(whose)) = (note, came) {
            (self.keep)(&note, whose);
        }
        self.now().notes.remove(&take);
        self.changed.notify_all();
    }
}

struct Over {
    takes: &'static Takes,
    take: u32,
}

impl Drop for Over {
    fn drop(&mut self) {
        self.takes.judged(self.take);
    }
}

#[cfg(mobile)]
pub use on_the_phone::*;

#[cfg(mobile)]
mod on_the_phone {
    use tauri::{AppHandle, Manager};

    use super::*;
    use crate::error::{Error, Result};
    use crate::identity::{self, What};
    use crate::phone::{ask, board};
    use crate::speech::whose::{self, Learning, Read};
    use crate::speech::{Speech, Status, Trouble};
    use crate::voice_profile::{self, HERE};
    use crate::AppState;

    static TAKES: Takes = Takes::new(|note, whose| {
        let Some(app) = ask::app() else { return };
        let state = app.state::<AppState>();
        let kept = state
            .conn()
            .and_then(|conn| board::judged(&conn, note, whose));
        if let Err(e) = kept {
            eprintln!("[voice] a note doesn't know whose voice it is: {e}");
        }
    });

    /// Android's side has more of the sound (`Mic.kt`).
    pub fn hears(take: u32, piece: &[i16]) {
        TAKES.hears(take, piece);
    }

    /// Android's side has closed the microphone.
    pub fn ends(take: u32, whole: bool) {
        TAKES.ends(take, whole);
    }

    /// The person is about to speak. The number of the recording when PM is to tell whose voice it is.
    /// An error when it should and can't: in the open PM nobody is listened to then. `shut`: PM is locked, and
    /// whatever is said waits anyway.
    pub(crate) fn for_words(app: &AppHandle, shut: bool) -> Result<Option<u32>> {
        let speech = app.state::<Speech>().inner().clone();
        if !speech.only_me() {
            return Ok(None);
        }
        let ready = (|| {
            let model = whose::model(&speech.own_voice_dir()).ok()?;
            Some((model, voice_profile::load(speech.data_dir()).ok()?))
        })();
        let Some((model, mine)) = ready else {
            return if shut { Ok(None) } else { Err(cant()) };
        };
        // PM learns only while it is open. Behind its lock it is the phone that somebody else may hold.
        let keep = (!shut && speech.learns()).then(|| whose::keep_in(speech.data_dir()));
        let judge = move |sound: Receiver<Sound>, clearly: &dyn Fn(bool)| {
            let ear = whose::ear(&model).map_err(|e| e.to_string());
            let sound = sound.recv().ok()?;
            let learn = |voice: Print, seconds| {
                let day = whose::today();
                let keep = keep.filter(|_| mine.would_learn(&voice, seconds, day, HERE));
                if let Some(keep) = keep {
                    keep(voice, seconds, day);
                }
            };
            let came = ear.and_then(|ear| {
                judge(&ear, &mine, &sound, clearly, learn).map_err(|e| e.to_string())
            });
            // The person wanted it checked, so the note says that PM couldn't tell.
            Some(came.unwrap_or_else(|e| {
                eprintln!("[voice] {e}");
                Whose::Unsure
            }))
        };
        Ok(Some(TAKES.begin(judge)))
    }

    /// The person is about to read a sentence aloud.
    pub(crate) fn for_a_sentence(app: &AppHandle) -> Result<u32> {
        let learning = app.state::<Learning>().inner().clone();
        if !learning.is_on() {
            return Err(Error::Other("That took too long.".into()));
        }
        let speech = app.state::<Speech>().inner().clone();
        let model = whose::model(&speech.own_voice_dir()).map_err(|_| cant())?;
        let judge = move |sound: Receiver<Sound>, _: &dyn Fn(bool)| {
            let ear = whose::ear(&model);
            let sound = sound.recv().ok()?;
            let voice = ear.and_then(|ear| {
                ear.voice(&sound.whole())
                    .map_err(|e| Trouble::Other(e.to_string()))
            });
            learning.heard(voice, |profile| {
                voice_profile::keep(speech.data_dir(), &profile)
                    .map_err(|e| Trouble::Other(e.to_string()))?;
                speech.choose_only_me(true)
            });
            None
        };
        Ok(TAKES.begin(judge))
    }

    fn cant() -> Error {
        Error::Other("PM can't tell whose voice it hears.".into())
    }

    /// The words of this recording are in this note, which waits.
    pub(crate) fn is_in(take: u32, note: &str) {
        TAKES.is_in(take, note);
    }

    /// Download the model that knows a voice. [`crate::commands::voice_status`] tells how far that is.
    #[tauri::command]
    pub async fn phone_voice_get(app: AppHandle) -> Result<Status> {
        crate::blocking::spawn_blocking_result("voice", move || {
            let speech = app.state::<Speech>();
            speech
                .install_own_voice()
                .map_err(|e| Error::Other(e.to_string()))?;
            Ok(speech.status())
        })
        .await
    }

    /// Begin with the first sentence. What PM knows already stays until the last one is read.
    #[tauri::command]
    pub async fn phone_voice_learn(app: AppHandle) -> Result<()> {
        identity::confirm(&app, What::Voice).await?;
        app.state::<Learning>().begin(crate::mods::MAIN_LABEL);
        Ok(())
    }

    /// How a sentence went, once its recording is over. `None` when PM didn't get to hear it.
    #[tauri::command]
    pub async fn phone_voice_read(app: AppHandle, take: u32) -> Result<Option<Read>> {
        crate::blocking::spawn_blocking_result("voice", move || {
            TAKES.is_over(take);
            let read = app.state::<Learning>().take().transpose();
            read.map_err(|e| Error::Other(e.to_string()))
        })
        .await
    }

    /// Whether what was just said in the open PM is clearly somebody else's. `None` when PM can't say.
    #[tauri::command]
    pub async fn phone_voice_other(take: u32) -> Result<Option<bool>> {
        crate::blocking::spawn_blocking_result("voice", move || Ok(TAKES.is_clearly_other(take)))
            .await
    }

    /// The person has unlocked PM: what was surely said by them is a card of the Pinboard from here on, and so is
    /// `spoke`, the note they spoke right before they showed that it's them, unless that was clearly another
    /// voice. Gives back which ones.
    #[tauri::command]
    pub async fn phone_voice_mine(app: AppHandle, spoke: Option<String>) -> Result<Vec<String>> {
        crate::blocking::spawn_blocking_result("voice", move || {
            TAKES.all_told();
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            board::recognised(&conn, spoke.as_deref())
        })
        .await
    }
}

#[cfg(test)]
#[path = "voice_tests.rs"]
mod tests;
