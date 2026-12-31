// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The meeting recorder (#1271): the microphone for as long as a meeting lasts, with what the computer
//! plays when the user wants that too, and a document with what was said at the end.
//!
//! Two threads, with the [`Tape`] between them. One has the microphone and does nothing but write down the
//! sound, so nothing that goes wrong with the words costs any of it. The other turns the tape into words at
//! its own pace, then has the document made. A computer that is too slow for the model only finishes later.
//!
//! **The sound goes when the document is there**, unless the user said to keep it. Until then a line in the
//! database ([`Kept`]) has the tape's key, so a meeting that PM's end cut short can still be written down.
//!
//! One at a time for the app. Where the words, the summary and the document come from is a [`Desk`], which
//! is PM in the app and a made-up one in a test.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::dictation::{loudness, Listener};
use super::microphone::{Deaf, Microphone, Sound, ALLOW};
use super::pauses::Pauses;
use super::system_sound::{Computer, SystemSound};
use super::tape::{Key, Tape};
use super::{minutes, Heard, Passage, Trouble, SAMPLE_RATE};

/// How long a thread waits before it looks again at what there is to do.
const LOOK: Duration = Duration::from_millis(80);
/// How often the page is told how it goes.
const TELL: Duration = Duration::from_millis(250);
/// The least that is listened to at a time while more is to come, and the most.
const LEAST: usize = SAMPLE_RATE / 10;
const MOST: usize = SAMPLE_RATE;
/// This many seconds without anybody speaking, and the meeting is over: somebody forgot to stop.
const QUIET: f64 = 15.0 * 60.0;
/// The words aren't behind while no more sound than this waits for them.
const LATE: usize = 5 * SAMPLE_RATE;
/// The longest there is.
const LONGEST: usize = 8 * 60 * 60 * SAMPLE_RATE;
/// Sound without the least noise in it, for this long, isn't a quiet room.
const NOTHING: usize = 2 * SAMPLE_RATE;
/// How long PM looks for a microphone again after the one it had is gone: a headset that was unplugged.
const AGAIN: Duration = Duration::from_secs(20);
/// How often the words are tried again by themselves once the meeting is over.
const TRIES: u32 = 3;
/// How many of the last passages the page is shown.
const SHOWN: usize = 6;

/// What turns sound into words now.
pub struct Ears {
    pub listener: Box<dyn Listener>,
    /// It is a company, which is paid: asked again by itself only when that surely costs nothing (I-41).
    pub paid: bool,
}

/// Everything a recording needs from the rest of PM.
pub trait Desk: Send + Sync {
    fn ears(&self) -> Result<Ears, Trouble>;
    /// Remember this recording, or, with `None`, that there is none any more.
    fn keep(&self, kept: Option<&Kept>) -> Result<(), String>;
    fn summary(&self, words: &str) -> Result<String, String>;
    /// Make the document, and return its number.
    fn save(
        &self,
        kept: &Kept,
        seconds: f64,
        words: &[Passage],
        summary: Option<&str>,
    ) -> Result<i64, String>;
    /// Whether the vault this began in is still the one that is open.
    fn is_open(&self) -> bool;
    fn tell(&self, view: &View);
}

/// What the database has of a recording, in one line of the settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kept {
    pub id: String,
    /// The tape's, in hexadecimal. It never leaves Rust.
    key: String,
    pub title: String,
    #[serde(with = "moment")]
    pub began: DateTime<Utc>,
    pub keep_sound: bool,
    pub summary: bool,
    /// The document, once it is there. Then only the sound waits for the user.
    #[serde(default)]
    pub document: Option<i64>,
}

/// A moment as RFC 3339 has it, like the other ones in the settings.
mod moment {
    use chrono::{DateTime, Utc};
    use serde::{de::Error, Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(at: &DateTime<Utc>, to: S) -> Result<S::Ok, S::Error> {
        to.serialize_str(&at.to_rfc3339())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(from: D) -> Result<DateTime<Utc>, D::Error> {
        let text = String::deserialize(from)?;
        let at = DateTime::parse_from_rfc3339(&text).map_err(D::Error::custom)?;
        Ok(at.with_timezone(&Utc))
    }
}

impl Kept {
    pub fn new(
        began: DateTime<Utc>,
        title: String,
        keep_sound: bool,
        summary: bool,
    ) -> Result<Self, String> {
        let mut key: Key = [0; 32];
        getrandom::fill(&mut key).map_err(|e| format!("PM couldn't make a key: {e}"))?;
        Ok(Self {
            id: began.format("%Y%m%d-%H%M%S").to_string(),
            key: hex::encode(key),
            title,
            began,
            keep_sound,
            summary,
            document: None,
        })
    }

    fn key(&self) -> Option<Key> {
        hex::decode(&self.key).ok()?.try_into().ok()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    /// There is none.
    None,
    /// The microphone is open.
    Recording,
    /// The microphone is closed, and the last words are being worked out.
    Writing,
    Summing,
    Saving,
    /// It can't go on without the user: `why` says what is in the way.
    Stuck,
    /// The document is there, or nothing was said.
    Done,
}

/// What the page is shown.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub stage: Stage,
    pub title: String,
    /// How long it is, in seconds, and how much of that has no words yet.
    pub seconds: f64,
    pub behind: f64,
    /// How loud the microphone is, from 0 to 1, and how loud all that is recorded.
    pub level: f32,
    pub heard: f32,
    /// How it goes with what the computer plays, while PM records.
    pub computer: Computer,
    /// The last passages, and the one being said.
    pub words: Vec<String>,
    pub saying: String,
    /// What the user should know: what is in the way, or why it ended by itself.
    pub why: Option<String>,
    pub document: Option<i64>,
    /// The sound is still here, for the user to save or to delete.
    pub sound: bool,
}

impl View {
    fn none() -> Self {
        Self {
            stage: Stage::None,
            title: String::new(),
            seconds: 0.0,
            behind: 0.0,
            level: 0.0,
            heard: 0.0,
            computer: Computer::Off,
            words: Vec::new(),
            saying: String::new(),
            why: None,
            document: None,
            sound: false,
        }
    }
}

const GO_ON: u8 = 0;
/// The meeting is over: write it down.
const STOP: u8 = 1;
/// The vault is closing: leave everything as it is, for the next time it is open.
const LEAVE: u8 = 2;
/// The user doesn't want it.
const DROP: u8 = 3;

struct State {
    stage: Stage,
    level: f32,
    heard: f32,
    computer: Computer,
    words: Vec<Passage>,
    saying: String,
    /// The words are all there.
    whole: bool,
    /// How many samples were listened to.
    here: usize,
    /// How many those were when words last came. `None` while there were none, and always for a company:
    /// that gives them minutes later, so nobody can tell from them whether somebody speaks now.
    spoke: Option<usize>,
    /// The microphone is there and has given nothing so far. Apart from `why`, because the words of the others
    /// in a call come nevertheless, and mustn't take that away.
    deaf: bool,
    why: Option<String>,
    /// Why it ended by itself. Unlike `why` it is still worth knowing when all went well.
    ended: Option<String>,
    sound: bool,
}

impl State {
    /// Whether there were words, and none for so long that nobody speaks any more. Words that are behind the
    /// `all` samples there are, or don't come at all, say nothing about that.
    fn no_words(&self, all: usize) -> bool {
        let since = |spoke| self.here.saturating_sub(spoke) as f64 / SAMPLE_RATE as f64;
        all.saturating_sub(self.here) <= LATE
            && self.spoke.is_some_and(|spoke| since(spoke) >= QUIET)
    }
}

/// Whether nobody has spoken for so long that the meeting is over.
#[derive(Default)]
struct Silence {
    /// In the microphone's own sound: a steady noise from the computer turns that down in the whole, and would
    /// hide there that somebody speaks.
    own: Pauses,
    /// And with what the computer plays, where there may be the others in a call.
    whole: Pauses,
}

impl Silence {
    /// Music from the computer isn't quiet. Then the words have to agree that nobody speaks: somebody who only
    /// listens to the others isn't cut off.
    fn is_over(&self, no_words: impl FnOnce() -> bool) -> bool {
        self.own.quiet_for() >= QUIET && (self.whole.quiet_for() >= QUIET || no_words())
    }
}

struct Meeting {
    kept: Mutex<Kept>,
    tape: Tape,
    asked: AtomicU8,
    state: Mutex<State>,
    told: Mutex<Instant>,
    desk: Arc<dyn Desk>,
}

/// Why the words stopped coming.
enum Halt {
    /// Somebody asked for it.
    Asked,
    Stuck(String),
}

/// Managed state, one for the app.
#[derive(Clone, Default)]
pub struct Recorder(Arc<Mutex<Option<Arc<Meeting>>>>);

impl Recorder {
    /// Open the microphone and begin. **Blocking**, until it is open. `dir` is where the tapes are, and
    /// `computer` what the computer plays, when the user wants it in the recording.
    pub fn begin(
        &self,
        dir: &Path,
        kept: Kept,
        desk: Arc<dyn Desk>,
        open: impl Fn() -> Result<Microphone, Deaf> + Send + 'static,
        computer: Option<impl FnOnce() -> SystemSound>,
    ) -> Result<(), String> {
        let mut now = self.0.lock().unwrap();
        if let Some(meeting) = &*now {
            let state = meeting.state.lock().unwrap();
            if state.stage != Stage::Done {
                return Err("PM is still busy with the last recording.".into());
            }
            if state.sound {
                return Err("Save or delete the sound of the last meeting first.".into());
            }
        }
        let mic = open().map_err(|deaf| deaf.to_string())?;
        let key = kept.key().ok_or("PM couldn't make a key.")?;
        let tape = Tape::begin(dir, &kept.id, key)
            .map_err(|e| format!("PM couldn't make a file for the recording: {e}"))?;
        if let Err(why) = desk.keep(Some(&kept)) {
            let _ = tape.delete();
            return Err(why);
        }
        let meeting = Meeting::new(kept, tape, desk, Stage::Recording, None);
        *now = Some(meeting.clone());
        drop(now);
        meeting.tell();
        let recording = meeting.clone();
        let computer = computer.map(|listen| listen());
        std::thread::spawn(move || recording.record(mic, &open, computer));
        let this = self.clone();
        std::thread::spawn(move || this.write_down(&meeting));
        Ok(())
    }

    /// Take up what was left behind when PM ended, or when the vault was closed. Whether there was any.
    pub fn take_up(&self, dir: &Path, kept: Kept, desk: Arc<dyn Desk>) -> Result<bool, String> {
        let mut now = self.0.lock().unwrap();
        if now.is_some() {
            return Ok(true);
        }
        let tape = match kept.key().map(|key| Tape::open(dir, &kept.id, key)) {
            Some(Ok(tape)) if tape.len() > 0 => tape,
            // A disk that doesn't answer now may do so later, and it is still somebody's meeting.
            Some(Err(e)) if !matches!(e.kind(), ErrorKind::NotFound | ErrorKind::InvalidData) => {
                return Err(format!("PM couldn't open the last recording: {e}"));
            }
            _ => {
                // Nothing to be made of it: a backup that was put back, or a file that is gone.
                let _ = std::fs::remove_file(super::tape::path(dir, &kept.id));
                let _ = desk.keep(None);
                return Ok(false);
            }
        };
        let (stage, why) = if kept.document.is_some() {
            (Stage::Done, None)
        } else {
            let why = "PM closed before this meeting was written down.";
            (Stage::Stuck, Some(why.to_string()))
        };
        let meeting = Meeting::new(kept, tape, desk, stage, why);
        *now = Some(meeting.clone());
        drop(now);
        meeting.tell();
        Ok(true)
    }

    fn now(&self) -> Option<Arc<Meeting>> {
        self.0.lock().unwrap().clone()
    }

    pub fn view(&self) -> View {
        self.now().map_or_else(View::none, |meeting| meeting.view())
    }

    /// Whether the microphone is open.
    pub fn is_on(&self) -> bool {
        self.now()
            .is_some_and(|m| m.state.lock().unwrap().stage == Stage::Recording)
    }

    /// Close the microphone, and write down what there is.
    pub fn stop(&self) {
        if let Some(meeting) = self.now() {
            meeting.asked.fetch_max(STOP, Ordering::SeqCst);
        }
    }

    /// The vault is closing: close the microphone, and leave the rest for when it is open again.
    pub fn leave(&self) {
        if let Some(meeting) = self.now() {
            meeting.asked.fetch_max(LEAVE, Ordering::SeqCst);
            self.let_go(&meeting);
        }
    }

    /// PM ends: write the last seconds to the disk, and leave the rest for the next time. Only for a moment,
    /// and for nobody else's sake: the process ends right after this.
    pub fn leave_for_good(&self) {
        // Whoever has this now may wait for the thread that calls.
        let Some(meeting) = self.0.try_lock().ok().and_then(|now| now.clone()) else {
            return;
        };
        meeting.asked.fetch_max(LEAVE, Ordering::SeqCst);
        let until = Instant::now() + Duration::from_secs(1);
        while !meeting.tape.ended() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Make room, unless another has begun already.
    fn let_go(&self, meeting: &Arc<Meeting>) {
        let mut now = self.0.lock().unwrap();
        if now.as_ref().is_some_and(|m| Arc::ptr_eq(m, meeting)) {
            *now = None;
            drop(now);
            // After whatever is being told at this moment.
            let _last = meeting.told.lock().unwrap();
            meeting.desk.tell(&View::none());
        }
    }

    /// The recording, if there is one of the vault that is open now. One of another is left for later.
    fn of_this_vault(&self) -> Option<Arc<Meeting>> {
        let meeting = self.now()?;
        if meeting.desk.is_open() {
            return Some(meeting);
        }
        self.leave();
        None
    }

    /// Whether [`Self::take_up`] has nothing to look for.
    pub fn has_one(&self) -> bool {
        self.of_this_vault().is_some()
    }

    /// Try again to write it down.
    pub fn go_on(&self) {
        let Some(meeting) = self.now() else { return };
        {
            let mut state = meeting.state.lock().unwrap();
            if state.stage != Stage::Stuck {
                return;
            }
            state.stage = Stage::Writing;
            state.why = None;
        }
        meeting.tell();
        let this = self.clone();
        std::thread::spawn(move || this.write_down(&meeting));
    }

    /// Forget all of it: the sound, and the words unless they are a document already.
    pub fn delete(&self) -> Result<(), String> {
        let Some(meeting) = self.now() else {
            return Ok(());
        };
        {
            // Under this lock the stage changes too, so no document is begun after this.
            let state = meeting.state.lock().unwrap();
            if state.stage == Stage::Saving {
                return Err(
                    "PM is making the document. In a moment you can delete it like any other."
                        .into(),
                );
            }
            meeting.asked.fetch_max(DROP, Ordering::SeqCst);
        }
        meeting.forget_sound()?;
        self.let_go(&meeting);
        Ok(())
    }

    /// Save the sound to `to`, then let go of PM's own.
    pub fn save_sound(&self, to: &Path) -> Result<(), String> {
        let meeting = self.now().ok_or("There is no recording.")?;
        if meeting.state.lock().unwrap().stage != Stage::Done {
            return Err("Wait until the meeting is written down.".into());
        }
        meeting
            .tape
            .save(to)
            .map_err(|e| format!("PM couldn't save the sound: {e}"))?;
        meeting.forget_sound()
    }

    /// Delete the sound, and leave the document.
    pub fn delete_sound(&self) -> Result<(), String> {
        let meeting = self.now().ok_or("There is no recording.")?;
        if meeting.state.lock().unwrap().stage != Stage::Done {
            return Err("Wait until the meeting is written down.".into());
        }
        meeting.forget_sound()
    }

    /// The words, then the document.
    fn write_down(&self, meeting: &Arc<Meeting>) {
        let done = meeting.words().and_then(|()| meeting.finish());
        if let Err(Halt::Stuck(why)) = done {
            let mut state = meeting.state.lock().unwrap();
            state.stage = Stage::Stuck;
            state.why = Some(why);
        }
        meeting.tell();
        if meeting.asked() == LEAVE {
            self.let_go(meeting);
        }
    }
}

impl Meeting {
    fn new(
        kept: Kept,
        tape: Tape,
        desk: Arc<dyn Desk>,
        stage: Stage,
        why: Option<String>,
    ) -> Arc<Self> {
        Arc::new(Self {
            kept: Mutex::new(kept),
            tape,
            asked: AtomicU8::new(GO_ON),
            state: Mutex::new(State {
                stage,
                level: 0.0,
                heard: 0.0,
                computer: Computer::Off,
                words: Vec::new(),
                saying: String::new(),
                whole: false,
                here: 0,
                spoke: None,
                deaf: false,
                why,
                ended: None,
                sound: stage == Stage::Done,
            }),
            told: Mutex::new(Instant::now()),
            desk,
        })
    }

    fn asked(&self) -> u8 {
        self.asked.load(Ordering::SeqCst)
    }

    fn seconds(&self) -> f64 {
        self.tape.len() as f64 / SAMPLE_RATE as f64
    }

    fn view(&self) -> View {
        let kept = self.kept.lock().unwrap();
        let state = self.state.lock().unwrap();
        let samples = self.tape.len();
        let seconds = |n: usize| n as f64 / SAMPLE_RATE as f64;
        let from = state.words.len().saturating_sub(SHOWN);
        View {
            stage: state.stage,
            title: kept.title.clone(),
            seconds: seconds(samples),
            behind: if state.whole {
                0.0
            } else {
                seconds(samples.saturating_sub(state.here))
            },
            level: state.level,
            heard: state.heard,
            computer: state.computer.clone(),
            words: state.words[from..].iter().map(|p| p.text.clone()).collect(),
            saying: state.saying.clone(),
            why: if state.deaf {
                Some(format!("Nothing comes from the microphone. {ALLOW}"))
            } else {
                state.why.clone().or_else(|| state.ended.clone())
            },
            document: kept.document,
            sound: state.sound,
        }
    }

    /// Tell the page how it goes. One at a time, and nothing once it was left or deleted: the last the page
    /// hears of it is then that there is none ([`Recorder::let_go`]).
    fn tell(&self) {
        let mut told = self.told.lock().unwrap();
        if self.asked() < LEAVE {
            *told = Instant::now();
            self.desk.tell(&self.view());
        }
    }

    /// The same, a few times a second at most.
    fn tell_sometimes(&self) {
        let long_ago = self.told.lock().unwrap().elapsed() >= TELL;
        if long_ago {
            self.tell();
        }
    }

    // ---- The microphone ---------------------------------------------------------------------------

    fn record(
        &self,
        mic: Microphone,
        open: &impl Fn() -> Result<Microphone, Deaf>,
        computer: Option<SystemSound>,
    ) {
        let awake = super::awake::keep();
        let ended = self.hear(mic, open, computer.as_ref());
        drop(computer);
        drop(awake);
        // Before the tape ends: from then on it is the other thread that says how it goes.
        {
            let mut state = self.state.lock().unwrap();
            state.stage = Stage::Writing;
            state.deaf = false;
            state.level = 0.0;
            state.heard = 0.0;
            state.computer = Computer::Off;
            state.ended = ended;
        }
        if let Err(e) = self.tape.end() {
            eprintln!("[speech] the end of a recording wasn't written to the disk: {e}");
        }
        self.tell();
    }

    /// Write the sound down until the user stops, or until PM does: then it returns why.
    fn hear(
        &self,
        mut mic: Microphone,
        open: &impl Fn() -> Result<Microphone, Deaf>,
        computer: Option<&SystemSound>,
    ) -> Option<String> {
        // The microphone has the clock: as much of the other goes in as there is of it.
        let whole = |mic: Vec<i16>| match computer {
            Some(computer) => computer.with(&mic),
            None => mic,
        };
        let mut silence = Silence::default();
        let mut nothing = Some(0);
        // Whether this microphone gave any sound. One that is there and gives none isn't opened again and
        // again.
        let mut gave = false;
        while self.asked() == GO_ON {
            if !self.desk.is_open() {
                self.asked.fetch_max(LEAVE, Ordering::SeqCst);
                break;
            }
            let sound = match mic.sound.recv_timeout(LOOK) {
                Ok(Sound::Piece(piece)) => piece,
                Err(RecvTimeoutError::Timeout) => continue,
                Ok(Sound::Lost) | Err(RecvTimeoutError::Disconnected) => {
                    let other = if gave { self.another(open) } else { None };
                    match other {
                        Some(other) => {
                            mic = other;
                            gave = false;
                            continue;
                        }
                        None if self.asked() == GO_ON => {
                            return Some("PM stopped recording: the microphone is gone.".into());
                        }
                        None => break,
                    }
                }
            };
            if let Some(computer) = computer.filter(|_| !gave) {
                computer.catch_up();
            }
            gave = true;
            let silent = sound.iter().all(|s| *s == 0);
            // The page shows with it that the microphone hears something, which the others mustn't hide.
            let level = loudness(&sound);
            silence.own.take(&sound);
            let sound = whole(sound);
            if let Err(e) = self.tape.add(&sound) {
                return Some(format!(
                    "PM stopped recording, because it couldn't write to the disk: {e}"
                ));
            }
            silence.whole.take(&sound);
            {
                let mut state = self.state.lock().unwrap();
                state.level = level;
                state.heard = level.max(loudness(&sound));
                state.computer = computer.map_or(Computer::Off, SystemSound::how);
                if let Some(so_far) = nothing.as_mut() {
                    if !silent {
                        nothing = None;
                        state.deaf = false;
                    } else {
                        *so_far += sound.len();
                        state.deaf = *so_far >= NOTHING;
                    }
                }
            }
            self.tell_sometimes();
            if silence.is_over(|| self.state.lock().unwrap().no_words(self.tape.len())) {
                return Some("PM stopped recording: nobody spoke for 15 minutes.".into());
            }
            if self.tape.len() >= LONGEST {
                return Some("PM stopped recording after 8 hours, which is the longest.".into());
            }
        }
        // What was said before the user pressed Stop, and hasn't been taken yet.
        for sound in mic.sound.try_iter() {
            if let Sound::Piece(piece) = sound {
                let _ = self.tape.add(&whole(piece));
            }
        }
        None
    }

    /// The microphone the system uses now, after the one that was is gone.
    fn another(&self, open: &impl Fn() -> Result<Microphone, Deaf>) -> Option<Microphone> {
        let until = Instant::now() + AGAIN;
        while self.asked() == GO_ON && Instant::now() < until {
            if let Ok(mic) = open() {
                return Some(mic);
            }
            self.wait(Duration::from_secs(1));
        }
        None
    }

    /// Wait, but not once somebody asked for the end.
    fn wait(&self, how_long: Duration) {
        let asked = self.asked();
        let until = Instant::now() + how_long;
        while self.asked() == asked && Instant::now() < until {
            std::thread::sleep(LOOK.min(until.saturating_duration_since(Instant::now())));
        }
    }

    // ---- The words --------------------------------------------------------------------------------

    /// Turn the tape into words, to its end.
    fn words(&self) -> Result<(), Halt> {
        let mut tries = 0;
        let mut before = 0;
        while !self.state.lock().unwrap().whole {
            let (trouble, paid) = match self.listen() {
                Ok(()) => break,
                Err(Failed::Asked) => return Err(Halt::Asked),
                Err(Failed::By { trouble, paid }) => (trouble, paid),
            };
            let words = self.state.lock().unwrap().words.len();
            tries = if words > before { 1 } else { tries + 1 };
            before = words;
            let may = match trouble {
                Trouble::Unpaid(_) => true,
                Trouble::NotHere | Trouble::Stopped => false,
                Trouble::Lost | Trouble::Died | Trouble::Other(_) => !paid,
            };
            if !may || (self.tape.ended() && tries > TRIES) {
                self.trouble(&trouble);
                // The recording goes on without them.
                while !self.tape.ended() && self.asked() < LEAVE {
                    std::thread::sleep(LOOK);
                }
                return Err(if self.asked() >= LEAVE {
                    Halt::Asked
                } else {
                    Halt::Stuck(trouble.to_string())
                });
            }
            self.trouble(&trouble);
            self.wait(Duration::from_secs(1 << tries.min(6)));
        }
        Ok(())
    }

    fn trouble(&self, trouble: &Trouble) {
        {
            let mut state = self.state.lock().unwrap();
            state.saying.clear();
            state.why = Some(format!("The words have to wait: {trouble}"));
        }
        self.tell();
    }

    /// Listen from the end of the last passage on, until the tape has ended.
    fn listen(&self) -> Result<(), Failed> {
        let from = {
            let mut state = self.state.lock().unwrap();
            state.spoke = None;
            let end = state.words.last().map_or(0.0, |p| p.end);
            (end * SAMPLE_RATE as f64).ceil() as usize
        };
        let mut ears = self.desk.ears().map_err(|trouble| Failed::By {
            trouble,
            paid: false,
        })?;
        let paid = ears.paid;
        let by = |trouble| Failed::By { trouble, paid };
        let read = |e: std::io::Error| Failed::By {
            trouble: Trouble::Other(format!("PM couldn't read the recording: {e}")),
            paid: false,
        };
        let mut here = from.min(self.tape.len());
        loop {
            if self.asked() >= LEAVE {
                return Err(Failed::Asked);
            }
            // Asked first: what comes after it is then the last there is.
            let ended = self.tape.ended();
            if !ended && self.tape.len() - here < LEAST {
                std::thread::sleep(LOOK);
                continue;
            }
            let sound = self.tape.read(here, MOST).map_err(read)?;
            if sound.is_empty() {
                let heard = ears.listener.finish().map_err(by)?;
                self.heard(heard, from, here, paid);
                self.state.lock().unwrap().whole = true;
                return Ok(());
            }
            here += sound.len();
            let heard = ears.listener.hear(&sound).map_err(by)?;
            self.heard(heard, from, here, paid);
            self.tell_sometimes();
        }
    }

    fn heard(&self, heard: Heard, from: usize, here: usize, paid: bool) {
        let from = from as f64 / SAMPLE_RATE as f64;
        let mut state = self.state.lock().unwrap();
        if !heard.done.is_empty() || !heard.text.is_empty() {
            // They come again.
            state.why = None;
            state.spoke = (!paid).then_some(here);
        }
        state.words.extend(heard.done.into_iter().map(|p| Passage {
            text: p.text,
            start: p.start + from,
            end: p.end + from,
        }));
        state.saying = heard.text;
        state.here = here;
    }

    // ---- The document -----------------------------------------------------------------------------

    fn stage(&self, stage: Stage) -> Result<(), Halt> {
        {
            let mut state = self.state.lock().unwrap();
            if self.asked() >= LEAVE {
                return Err(Halt::Asked);
            }
            state.stage = stage;
        }
        self.tell();
        Ok(())
    }

    fn finish(&self) -> Result<(), Halt> {
        let words = {
            let mut state = self.state.lock().unwrap();
            state.why = None;
            state.words.retain(|p| !p.text.trim().is_empty());
            state.words.clone()
        };
        let kept = self.kept.lock().unwrap().clone();
        if words.is_empty() {
            if !kept.keep_sound {
                self.forget_sound().map_err(Halt::Stuck)?;
            }
            let mut state = self.state.lock().unwrap();
            state.sound = kept.keep_sound;
            let ended = state.ended.take();
            let nothing = "Nothing was said, so there is no document.";
            state.why = Some(ended.map_or(nothing.into(), |e| format!("{e} {nothing}")));
            state.stage = Stage::Done;
            return Ok(());
        }
        let mut no_summary = None;
        let mut summary = None;
        if kept.summary {
            self.stage(Stage::Summing)?;
            match self.desk.summary(&minutes::plain(&words)) {
                Ok(text) => summary = Some(text),
                Err(why) => no_summary = Some(format!("There is no summary: {why}")),
            }
        }
        self.stage(Stage::Saving)?;
        let document = self
            .desk
            .save(&kept, self.seconds(), &words, summary.as_deref())
            .map_err(Halt::Stuck)?;
        if self.asked() >= LEAVE {
            // Made again under the same key, if PM comes back to it.
            return Err(Halt::Asked);
        }
        let kept = {
            let mut kept = self.kept.lock().unwrap();
            kept.document = Some(document);
            kept.clone()
        };
        if kept.keep_sound {
            // At worst PM asks about the sound again after it was closed.
            if let Err(e) = self.desk.keep(Some(&kept)) {
                eprintln!("[speech] a recording's document wasn't noted: {e}");
            }
        } else {
            self.forget_sound().map_err(Halt::Stuck)?;
        }
        let mut state = self.state.lock().unwrap();
        state.sound = kept.keep_sound;
        state.why = no_summary;
        state.stage = Stage::Done;
        Ok(())
    }

    /// The key first: without it the file is noise, even if the disk won't let go of it.
    fn forget_sound(&self) -> Result<(), String> {
        self.desk.keep(None)?;
        if let Err(e) = self.tape.delete() {
            eprintln!("[speech] a recording's file is still on the disk, without its key: {e}");
        }
        self.state.lock().unwrap().sound = false;
        Ok(())
    }
}

enum Failed {
    Asked,
    By { trouble: Trouble, paid: bool },
}

/// Where the tapes are, in the data folder.
pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("recordings")
}

#[cfg(test)]
#[path = "recorder_tests.rs"]
mod tests;
