// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Speaking into a text box, or with the assistant: the microphone on one side, the words on the other.
//!
//! One at a time for the whole app, because there is one user. It has a thread of its own from the moment
//! the microphone opens until the last words are out. The microphone is open first and the engine is read
//! from the disk behind it, so nothing that is said in those seconds is lost.
//!
//! **The microphone is closed the moment the user stops**, before the last words are worked out. It is also
//! closed when a minute goes by without a word, and when the window it was for is gone. The sound is never
//! written down.
//!
//! Somebody who talks with the assistant ([`Dictation::begin_turn`]) presses nothing when they are done: a
//! pause ends what they say ([`Turn`]), and only then does the page send it.
//!
//! When the user wants that, a model then makes a clean text of the words ([`Tidy`]). They are in the box
//! by then, as they were spoken, and stay so when nothing comes of it. The model is asked only once the page
//! has said that it shows who reads them ([`Dictation::tidy`]): a user who has gone on, or a page that knows
//! nothing of this, sends the words nowhere.

use std::cell::{Cell, RefCell};
use std::convert::Infallible;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::sync::oneshot;

use super::microphone::{Deaf, Microphone, Sound, ALLOW};
use super::pauses::Pauses;
use super::{Heard, Trouble, SAMPLE_RATE};
use crate::lang;

/// The least that the engine is given at a time, and the most, so that Stop is heard in between.
const LEAST: usize = SAMPLE_RATE / 10;
const MOST: usize = SAMPLE_RATE;
/// How long the thread waits for sound before it looks at what else there is to do.
const LOOK: Duration = Duration::from_millis(80);
/// How long the page has to say that it shows who tidies up.
const ANSWER: Duration = Duration::from_secs(2);
/// This much sound without a word, and PM stops listening.
const QUIET: usize = 60 * SAMPLE_RATE;
/// Said when there were words, and none of them the user's.
const ONLY_OTHERS: &str = "PM stopped listening: for a minute it heard only somebody else.";
/// This much sound without the least noise in it isn't a quiet room: a microphone that is off, or that
/// the system keeps from PM without saying so, as macOS does.
const NOTHING: usize = 2 * SAMPLE_RATE;

/// What the page is told.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    /// The microphone is open.
    Open,
    /// How loud it is, from 0 to 1.
    Level { level: f32 },
    /// Nothing at all comes from the microphone, and what the user can do about it.
    Nothing { hint: &'static str },
    /// The passages that are done since the last time, and the one being said.
    Words { done: Vec<String>, text: String },
    /// What is being said now, when PM only takes the user's words ([`super::whose`]) and can't tell before the
    /// passage is over whether these are. They aren't among the words, and go nowhere.
    Saying { text: String },
    /// A passage that isn't among the words, because another voice said it.
    Another { text: String },
    /// The last words are out and a model tidies them up: who reads them for that, unless that stays on
    /// this computer.
    Tidying { sent_to: Option<&'static str> },
    /// The clean text, in place of all the words that were told.
    Tidied { text: String },
    /// It is over, with why when the user didn't ask for it. Nothing comes after this. `again` is the
    /// number for [`Dictation::again`], when PM still has sound whose words never came.
    Over {
        why: Option<String>,
        again: Option<u64>,
    },
}

/// How it goes with the tidying up.
enum Tidying {
    /// The model could be asked now. The same as [`Event::Tidying`].
    By(Option<&'static str>),
    /// The clean text, or why there is none.
    Done(Result<String, String>),
}

/// Makes a clean text of the words it is given, on a thread of its own, and says how that goes. One that
/// says nothing leaves them as they are.
pub type Tidy = Box<dyn FnOnce(String, Waiting) + Send>;

/// Whoever waits for a clean text: the page, and the user in front of it.
pub struct Waiting {
    say: Sender<Tidying>,
    shown: oneshot::Receiver<()>,
    gone: oneshot::Receiver<Infallible>,
}

impl Waiting {
    /// Say who will read the words, or `None` when they stay on this computer. True once the page shows
    /// that. False when nobody wants a clean text any more, and then the words may go nowhere.
    pub async fn show(&mut self, sent_to: Option<&'static str>) -> bool {
        self.say.send(Tidying::By(sent_to)).is_ok() && (&mut self.shown).await.is_ok()
    }

    /// Ends when nobody waits any more.
    pub async fn gone(&mut self) {
        let _ = (&mut self.gone).await;
    }

    /// The clean text, or why there is none.
    pub fn done(self, clean: Result<String, String>) {
        let _ = self.say.send(Tidying::Done(clean));
    }
}

/// Something that turns sound into words: a [`super::Session`], and in a test a made-up one.
pub trait Listener: Send {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble>;
    fn finish(&mut self) -> Result<Heard, Trouble>;

    /// Whether somebody spoke a moment ago, for a listener whose words come only at the end.
    fn speaking(&self) -> bool {
        false
    }

    /// Whether its words come only at the end, so that a pause has to be told from the sound alone.
    fn waits(&self) -> bool {
        false
    }

    /// Why it can't go on, when it had words to tell as well.
    fn trouble(&mut self) -> Option<Trouble> {
        None
    }

    /// The sound that never became words, for a listener that can be given it again.
    fn unsent(&mut self) -> Vec<i16> {
        Vec::new()
    }
}

impl Listener for Box<dyn Listener> {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        (**self).hear(sound)
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        (**self).finish()
    }

    fn speaking(&self) -> bool {
        (**self).speaking()
    }

    fn waits(&self) -> bool {
        (**self).waits()
    }

    fn trouble(&mut self) -> Option<Trouble> {
        (**self).trouble()
    }

    fn unsent(&mut self) -> Vec<i16> {
        (**self).unsent()
    }
}

impl Listener for super::Session {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        super::Session::hear(self, sound)
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        super::Session::finish(self)
    }
}

const GO_ON: u8 = 0;
/// The user is done: the last words are still wanted.
const STOP: u8 = 1;
/// The page has been told who would tidy up,
const ASKED: u8 = 2;
/// and shows it.
const SHOWN: u8 = 3;
/// The user went on by hand: nothing more is wanted.
const DROP: u8 = 4;

#[derive(Default)]
struct Running {
    last: u64,
    now: Option<(u64, Arc<AtomicU8>)>,
    /// That one is a turn in a talk.
    in_talk: bool,
    /// The window of the last talk that began. One in another window is over with that.
    talk: Option<String>,
    /// A turn that ended because nobody sees its window any more.
    unseen: Option<u64>,
    /// The sound whose words never came, and whose it was. In memory only, until the user has the words or
    /// doesn't want them, speaks again, or PM locks.
    unsent: Option<(u64, Vec<i16>)>,
    /// The one whose page went away while its last words were being worked out.
    left: Option<u64>,
}

impl Running {
    /// Whether the microphone is open: nobody has said yet that they are done.
    fn hears(&self) -> bool {
        let asked = self.now.as_ref().map(|(_, asked)| asked);
        asked.is_some_and(|asked| asked.load(Ordering::SeqCst) == GO_ON)
    }
}

/// Why a talk doesn't go on.
pub const TAKEN: &str = "PM is listening somewhere else now.";
pub const UNSEEN: &str = "PM's window is out of sight, so the talk waits.";

/// Managed state, one for the app.
#[derive(Clone, Default)]
pub struct Dictation(Arc<Mutex<Running>>);

impl Dictation {
    /// Begin, in place of whatever was being listened to. Returns at once, with the number to stop it by.
    ///
    /// `open` opens the microphone and `listen` gets the engine ready; each may take its time. `tidy` is
    /// there when the user wants a clean text of it all, and `tell` says whether anybody is still there to be
    /// told.
    pub fn begin<L: Listener + 'static>(
        &self,
        open: impl FnOnce() -> Result<Microphone, Deaf> + Send + 'static,
        listen: impl FnOnce() -> Result<L, Trouble> + Send + 'static,
        tidy: Option<Tidy>,
        tell: impl Fn(Event) -> bool + Send + 'static,
    ) -> u64 {
        let mut running = self.0.lock().unwrap();
        running.unsent = None;
        running.in_talk = false;
        self.go(&mut running, tidy, None, tell, move |tell, asked| {
            listen_to(open, listen, None, tell, asked)
        })
    }

    /// The same for one turn in a talk, which ends by itself once something was said and a pause of `pause`
    /// seconds came after it. The words are never tidied up: nobody waits for a text. `begins` with the first
    /// turn of a talk in `window`. Any other is the next turn of somebody who may speak into a text box by now,
    /// or have begun to talk in another window, and then that goes first.
    pub fn begin_turn<L: Listener + 'static>(
        &self,
        window: &str,
        begins: bool,
        open: impl FnOnce() -> Result<Microphone, Deaf> + Send + 'static,
        listen: impl FnOnce() -> Result<L, Trouble> + Send + 'static,
        pause: f64,
        tell: impl Fn(Event) -> bool + Send + 'static,
    ) -> Result<u64, Trouble> {
        let mut running = self.0.lock().unwrap();
        let elsewhere = !begins && running.talk.as_deref() != Some(window);
        if !running.in_talk && running.hears() || elsewhere {
            return Err(Trouble::Other(TAKEN.into()));
        }
        running.unsent = None;
        running.in_talk = true;
        running.talk = Some(window.to_owned());
        // The page would begin the next turn, and take the microphone back.
        Ok(
            self.go(&mut running, None, Some(TAKEN), tell, move |tell, asked| {
                listen_to(open, listen, Some(Turn::new(pause)), tell, asked)
            }),
        )
    }

    /// Try once more to get the words of what the one with this number couldn't send. `None` when that
    /// sound is gone.
    pub fn again<L: Listener + 'static>(
        &self,
        id: u64,
        listen: impl FnOnce() -> Result<L, Trouble> + Send + 'static,
        tidy: Option<Tidy>,
        tell: impl Fn(Event) -> bool + Send + 'static,
    ) -> Option<u64> {
        let mut running = self.0.lock().unwrap();
        let (_, sound) = running.unsent.take_if(|(whose, _)| *whose == id)?;
        running.in_talk = false;
        Some(self.go(&mut running, tidy, None, tell, move |tell, asked| {
            let listener = match ready(&beside(listen), asked) {
                Ok(Some(listener)) => listener,
                Ok(None) => return Ok(()),
                Err(end) => {
                    return Err(End {
                        unsent: sound,
                        ..end
                    })
                }
            };
            last_words(listener, &sound, Before::default(), tell, asked)
        }))
    }

    /// Do `work` on a thread of its own, in place of whatever is going on, and then tidy up. `taken` is why it
    /// ended, when that was for another one.
    fn go(
        &self,
        running: &mut Running,
        tidy: Option<Tidy>,
        taken: Option<&str>,
        tell: impl Fn(Event) -> bool + Send + 'static,
        work: impl FnOnce(&dyn Fn(Event) -> bool, &AtomicU8) -> Result<(), End> + Send + 'static,
    ) -> u64 {
        let asked = Arc::new(AtomicU8::new(GO_ON));
        if let Some((_, other)) = &running.now {
            other.store(DROP, Ordering::SeqCst);
        }
        running.last += 1;
        let id = running.last;
        running.now = Some((id, asked.clone()));
        let this = self.clone();
        let taken = taken.map(str::to_owned);
        std::thread::spawn(move || {
            let said = RefCell::new(Vec::new());
            let noting = |event: Event| {
                if let Event::Words { done, .. } = &event {
                    said.borrow_mut().extend_from_slice(done);
                }
                tell(event)
            };
            let end = work(&noting, &asked).err();
            let (mut why, unsent) =
                end.map_or((None, Vec::new()), |end| (Some(end.why), end.unsent));
            // One that broke off may have ended in the middle of a passage, and what is here is no whole text.
            if let Some(tidy) = tidy.filter(|_| why.is_none()) {
                why = tidy_up(tidy, lang::joined(&said.take()), &tell, &asked);
            }
            let mut again = None;
            {
                let mut running = this.0.lock().unwrap();
                if running.now.as_ref().is_some_and(|(now, _)| *now == id) {
                    running.now = None;
                    if !unsent.is_empty() && asked.load(Ordering::SeqCst) != DROP {
                        running.unsent = Some((id, unsent));
                        again = Some(id);
                    }
                } else if running.now.is_some() {
                    why = why.or(taken);
                }
                if running.unseen.take_if(|unseen| *unseen == id).is_some() {
                    why = Some(UNSEEN.to_owned());
                }
            }
            if !tell(Event::Over { why, again }) {
                this.drop_it(id);
            }
        });
        id
    }

    /// Close the microphone, and tell the last words.
    pub fn stop(&self, id: u64) {
        self.ask(Some(id), STOP);
    }

    /// The page shows who reads the words, as [`Event::Tidying`] said: they may go there now.
    pub fn tidy(&self, id: u64) {
        if let Some((now, asked)) = &self.0.lock().unwrap().now {
            if id == *now {
                let _ = asked.compare_exchange(ASKED, SHOWN, Ordering::SeqCst, Ordering::SeqCst);
            }
        }
    }

    /// Close the microphone, and forget what wasn't told yet.
    pub fn drop_it(&self, id: u64) {
        self.ask(Some(id), DROP);
        let _ = self
            .0
            .lock()
            .unwrap()
            .unsent
            .take_if(|(whose, _)| *whose == id);
    }

    /// Its page is gone, or about to go, and the user wants the last words all the same: they come to whoever
    /// asks [`Self::was_left`]. Whether there is anything to come.
    pub fn leave(&self, id: u64) -> bool {
        let mut running = self.0.lock().unwrap();
        let Some((_, asked)) = running.now.as_ref().filter(|(now, _)| *now == id) else {
            return false;
        };
        if asked.fetch_max(STOP, Ordering::SeqCst) >= ASKED {
            // Every word is told by then, and a clean text of them has no box to go into any more.
            asked.store(DROP, Ordering::SeqCst);
            return false;
        }
        running.left = Some(id);
        true
    }

    pub fn was_left(&self, id: u64) -> bool {
        self.0.lock().unwrap().left == Some(id)
    }

    /// Close the microphone and forget what wasn't told yet, whichever it is.
    pub fn drop_any(&self) {
        self.ask(None, DROP);
        self.0.lock().unwrap().unsent = None;
    }

    /// Whether the microphone is open for anything but a talk in `window`: a text box, or a talk in another
    /// one. It would hear PM speak.
    pub fn hears_for_another(&self, window: &str) -> bool {
        let running = self.0.lock().unwrap();
        running.hears() && !(running.in_talk && running.talk.as_deref() == Some(window))
    }

    /// Close the microphone if it is open for a talk in `window`, which nobody sees any more.
    pub fn drop_talk_in(&self, window: &str) {
        let id = {
            let mut running = self.0.lock().unwrap();
            let theirs = running.in_talk && running.talk.as_deref() == Some(window);
            running.unseen = running.now.as_ref().filter(|_| theirs).map(|(id, _)| *id);
            running.unseen
        };
        if let Some(id) = id {
            self.drop_it(id);
        }
    }

    pub fn is_on(&self) -> bool {
        self.0.lock().unwrap().now.is_some()
    }

    fn ask(&self, id: Option<u64>, what: u8) {
        if let Some((now, asked)) = &self.0.lock().unwrap().now {
            if id.is_none_or(|id| id == *now) {
                // Never back from "forget it" to "the last words, please".
                asked.fetch_max(what, Ordering::SeqCst);
            }
        }
    }
}

/// Why it ended, when the user didn't ask for it.
#[derive(Debug, Default)]
struct End {
    why: String,
    /// What was said and never became words, when it may be tried again.
    unsent: Vec<i16>,
}

impl<T: ToString> From<T> for End {
    fn from(why: T) -> Self {
        Self {
            why: why.to_string(),
            unsent: Vec::new(),
        }
    }
}

/// Tell what `listener` made of the sound it was given: whether that was news, or `None` when nobody is
/// there any more. What it heard is told before why it can't go on.
fn told(
    listener: &mut impl Listener,
    heard: Result<Heard, Trouble>,
    before: &mut Before,
    tell: &dyn Fn(Event) -> bool,
) -> Result<Option<bool>, End> {
    let (heard, trouble) = match heard {
        Ok(heard) => (Some(heard), listener.trouble()),
        Err(trouble) => (None, Some(trouble)),
    };
    let news = heard.map_or_else(Vec::new, |heard| news(heard, before));
    let new = !news.is_empty();
    for event in news {
        if !tell(event) {
            return Ok(None);
        }
    }
    match trouble {
        None => Ok(Some(new)),
        Some(trouble) => Err(End {
            unsent: listener.unsent(),
            ..trouble.into()
        }),
    }
}

/// Finds the end of what somebody says in a talk.
struct Turn {
    /// How long a pause is the end, in seconds.
    pause: f64,
    sound: Pauses,
    /// The last words so far, and how many samples came since there were new ones.
    words: String,
    since: usize,
    /// The last passage that is done.
    done: String,
}

/// Words without a mark at their end may be half a sentence: so much longer PM waits for the rest.
const UNFINISHED: f64 = 1.6;
/// In a loud room no pause is quiet. So many seconds more without a new word are one too: words come up to a
/// second after they were said.
const LOUD: f64 = 1.2;

impl Turn {
    fn new(pause: f64) -> Self {
        Self {
            pause,
            sound: Pauses::default(),
            words: String::new(),
            since: 0,
            done: String::new(),
        }
    }

    fn hear(&mut self, sound: &[i16]) {
        self.sound.take(sound);
        self.since += sound.len();
    }

    fn told(&mut self, event: &Event) {
        match event {
            Event::Words { done, text } => {
                let said = |t: &&String| !t.trim().is_empty();
                if let Some(done) = done.last().filter(said) {
                    done.trim().clone_into(&mut self.done);
                }
                if let Some(last) = Some(text).filter(said).or(done.last().filter(said)) {
                    last.trim().clone_into(&mut self.words);
                    self.since = 0;
                }
            }
            Event::Saying { text } if !text.trim().is_empty() => {
                text.trim().clone_into(&mut self.words);
                self.since = 0;
            }
            // Somebody else has said something, so the user's turn is where it was.
            Event::Another { .. } => self.words.clone_from(&self.done),
            _ => {}
        }
    }

    /// `waits` when the listener gives its words only at the end: then it goes by the sound alone.
    fn is_over(&self, waits: bool) -> bool {
        if waits {
            let quiet = self.sound.they_are_quiet_for();
            return quiet.is_some_and(|quiet| quiet >= self.pause);
        }
        if self.words.is_empty() {
            return false;
        }
        let closed = self
            .words
            .ends_with(['.', '!', '?', '…', '。', '！', '？', '।']);
        let pause = if closed {
            self.pause
        } else {
            self.pause * UNFINISHED
        };
        let since = self.since as f64 / SAMPLE_RATE as f64;
        self.sound.quiet_for() >= pause || since >= pause + LOUD
    }

    /// Whether there was nothing but noises, which aren't worth being sent to anybody.
    fn is_noise(&self, waits: bool) -> bool {
        waits && self.sound.they_are_quiet_for().is_none()
    }
}

/// Listen until the user stops, or in a talk until they are done. `Err` is why it ended otherwise.
fn listen_to<L: Listener + 'static>(
    open: impl FnOnce() -> Result<Microphone, Deaf>,
    listen: impl FnOnce() -> Result<L, Trouble> + Send + 'static,
    turn: Option<Turn>,
    tell: &dyn Fn(Event) -> bool,
    asked: &AtomicU8,
) -> Result<(), End> {
    let mic = open()?;
    if !tell(Event::Open) {
        return Ok(());
    }
    let engine = beside(listen);
    let mut listener: Option<L> = None;
    let mut waiting: Vec<i16> = Vec::new();
    let mut quiet = 0;
    let mut nothing = Some(0);
    let mut before = Before::default();
    let mut why = None;
    let turn = RefCell::new(turn);
    // How much sound came since the user's last words, and whether somebody else has just said something.
    let (not_mine, others) = (Cell::new(0), Cell::new(false));
    let tell = &|event: Event| {
        if let Some(turn) = turn.borrow_mut().as_mut() {
            turn.told(&event);
        }
        match &event {
            Event::Words { .. } => not_mine.set(0),
            Event::Another { .. } => others.set(true),
            _ => {}
        }
        tell(event)
    };

    while asked.load(Ordering::SeqCst) == GO_ON {
        match take_in(&mic.sound, &mut waiting) {
            Some([]) => {}
            Some(new) => {
                quiet += new.len();
                not_mine.set(not_mine.get() + new.len());
                if !tell(Event::Level {
                    level: loudness(new),
                }) {
                    return Ok(());
                }
                if let Some(so_far) = nothing.as_mut() {
                    if new.iter().any(|s| *s != 0) {
                        nothing = None;
                    } else {
                        *so_far += new.len();
                        if *so_far >= NOTHING {
                            nothing = None;
                            tell(Event::Nothing { hint: ALLOW });
                        }
                    }
                }
            }
            None => {
                why = Some("The microphone is gone.");
                break;
            }
        }
        if listener.is_none() {
            match engine.try_recv() {
                Ok(ready) => listener = Some(ready?),
                Err(TryRecvError::Empty) => {}
                Err(TryRecvError::Disconnected) => return Err(Trouble::Died.into()),
            }
        }
        let Some(listener) = listener.as_mut() else {
            continue;
        };
        if waiting.len() >= LEAST {
            let piece: Vec<i16> = waiting.drain(..waiting.len().min(MOST)).collect();
            let heard = listener.hear(&piece);
            if let Some(turn) = turn.borrow_mut().as_mut() {
                turn.hear(&piece);
            }
            if listener.speaking() {
                quiet = 0;
            }
            match told(listener, heard, &mut before, tell).map_err(|end| with(end, &waiting))? {
                Some(true) => quiet = 0,
                Some(false) => {}
                None => return Ok(()),
            }
            // A radio would keep the microphone open for good.
            if others.take() && not_mine.get() >= QUIET {
                why = Some(ONLY_OTHERS);
                break;
            }
            let turn = turn.borrow();
            if waiting.len() < LEAST && turn.as_ref().is_some_and(|t| t.is_over(listener.waits())) {
                break;
            }
        }
        if quiet >= QUIET {
            let why_ = "PM stopped listening: nothing was said for a minute.";
            let turn = turn.borrow();
            if turn.as_ref().is_some_and(|t| t.is_noise(listener.waits())) {
                return Err(why_.into());
            }
            why = Some(why_);
            break;
        }
    }

    // Closed first, whatever is still to be worked out.
    let rest = mic.sound.try_iter().collect::<Vec<_>>();
    drop(mic);
    for sound in rest {
        if let Sound::Piece(piece) = sound {
            waiting.extend(piece);
        }
    }
    let listener = match listener {
        Some(listener) => listener,
        None => match ready(&engine, asked)? {
            Some(listener) => listener,
            None => return Ok(()),
        },
    };
    last_words(listener, &waiting, before, tell, asked)?;
    why.map_or(Ok(()), |why| Err(why.into()))
}

/// `end`, with the sound that came after what it couldn't send.
fn with(mut end: End, more: &[i16]) -> End {
    if !end.unsent.is_empty() {
        end.unsent.extend_from_slice(more);
    }
    end
}

/// Wait for the engine, or for the user to want nothing more.
fn ready<L>(engine: &Receiver<Result<L, Trouble>>, asked: &AtomicU8) -> Result<Option<L>, End> {
    loop {
        match engine.recv_timeout(LOOK) {
            Ok(ready) => return Ok(Some(ready?)),
            Err(RecvTimeoutError::Timeout) if asked.load(Ordering::SeqCst) == DROP => {
                return Ok(None)
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err(Trouble::Died.into()),
        }
    }
}

/// The words of `sound`, which ends there.
fn last_words(
    mut listener: impl Listener,
    sound: &[i16],
    mut before: Before,
    tell: &dyn Fn(Event) -> bool,
    asked: &AtomicU8,
) -> Result<(), End> {
    let still = |event: Event| asked.load(Ordering::SeqCst) != DROP && tell(event);
    let mut done = 0;
    for piece in sound.chunks(MOST) {
        if asked.load(Ordering::SeqCst) == DROP {
            return Ok(());
        }
        done += piece.len();
        let heard = listener.hear(piece);
        let told = told(&mut listener, heard, &mut before, &still);
        if told.map_err(|end| with(end, &sound[done..]))?.is_none() {
            return Ok(());
        }
    }
    if asked.load(Ordering::SeqCst) != DROP {
        let heard = listener.finish();
        told(&mut listener, heard, &mut before, &still)?;
    }
    Ok(())
}

/// Have `said` tidied up, for as long as the user waits for it. What is returned is why it didn't work.
fn tidy_up(
    tidy: Tidy,
    said: String,
    tell: &dyn Fn(Event) -> bool,
    asked: &AtomicU8,
) -> Option<String> {
    if said.is_empty() || asked.load(Ordering::SeqCst) == DROP {
        return None;
    }
    let (say, take) = std::sync::mpsc::channel();
    let (show, shown) = oneshot::channel();
    // Goes with this function, which says so to whoever tidies up.
    let (_here, gone) = oneshot::channel();
    std::thread::spawn(move || tidy(said, Waiting { say, shown, gone }));
    let mut show = Some(show);
    let mut since = None;
    loop {
        let step = take.recv_timeout(LOOK);
        match asked.load(Ordering::SeqCst) {
            DROP => return None,
            SHOWN => {
                if let Some(show) = show.take() {
                    let _ = show.send(());
                }
            }
            _ if since.is_some_and(|told: Instant| told.elapsed() >= ANSWER) => return None,
            _ => {}
        }
        match step {
            Ok(Tidying::By(sent_to)) => {
                asked.fetch_max(ASKED, Ordering::SeqCst);
                if !tell(Event::Tidying { sent_to }) {
                    return None;
                }
                since = Some(Instant::now());
            }
            Ok(Tidying::Done(Ok(text))) => {
                tell(Event::Tidied { text });
                return None;
            }
            Ok(Tidying::Done(Err(why))) => return Some(why),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return None,
        }
    }
}

/// Do `work` on a thread of its own, and give what it comes to. What nobody waits for any more is dropped,
/// which ends a session.
fn beside<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Receiver<T> {
    let (give, take) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = give.send(work());
    });
    take
}

/// Add what has come to `waiting`, and return the new part of it; `None` when the microphone is gone.
fn take_in<'a>(sound: &Receiver<Sound>, waiting: &'a mut Vec<i16>) -> Option<&'a [i16]> {
    let from = waiting.len();
    match sound.recv_timeout(LOOK) {
        Ok(Sound::Piece(piece)) => waiting.extend(piece),
        Ok(Sound::Lost) | Err(RecvTimeoutError::Disconnected) => return None,
        Err(RecvTimeoutError::Timeout) => {}
    }
    loop {
        match sound.try_recv() {
            Ok(Sound::Piece(piece)) => waiting.extend(piece),
            Ok(Sound::Lost) => return None,
            Err(_) => return Some(&waiting[from..]),
        }
    }
}

/// From 0 for a quiet room to 1 for somebody who speaks up, as an ear would have it.
pub fn loudness(sound: &[i16]) -> f32 {
    let sum: f64 = sound.iter().map(|s| f64::from(*s).powi(2)).sum();
    let rms = (sum / sound.len().max(1) as f64).sqrt() / 32_768.0;
    let decibels = 20.0 * rms.max(1e-6).log10();
    ((decibels + 55.0) / 40.0).clamp(0.0, 1.0) as f32
}

/// The passage being said, as it was told last: the user's, or whosever it is.
#[derive(Default)]
struct Before {
    text: String,
    unsure: String,
}

/// What there is to tell of `heard`: what is done comes once, so anything that is done is news.
fn news(heard: Heard, before: &mut Before) -> Vec<Event> {
    let mut news = Vec::new();
    if !heard.done.is_empty() || heard.text != before.text {
        before.text.clone_from(&heard.text);
        news.push(Event::Words {
            done: heard.done.into_iter().map(|p| p.text).collect(),
            text: heard.text,
        });
    }
    news.extend(heard.others.into_iter().map(|text| Event::Another { text }));
    if heard.unsure != before.unsure {
        before.unsure.clone_from(&heard.unsure);
        news.push(Event::Saying { text: heard.unsure });
    }
    news
}

#[cfg(test)]
mod tests {
    use super::super::Passage;
    use super::*;
    use std::sync::mpsc::{self, Sender};

    /// Says one word more for each tenth of a second it hears, and closes a passage when it is over.
    struct Echo {
        heard: usize,
        fail: bool,
    }

    impl Echo {
        fn text(&self) -> String {
            vec!["word"; self.heard / LEAST].join(" ")
        }
    }

    impl Listener for Echo {
        fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
            if self.fail {
                return Err(Trouble::Died);
            }
            if sound.iter().any(|s| *s > 100) {
                self.heard += sound.len();
            }
            Ok(Heard::saying(&self.text()))
        }

        fn finish(&mut self) -> Result<Heard, Trouble> {
            Ok(Heard {
                done: vec![Passage::of(&format!("{}.", self.text()))],
                ..Heard::default()
            })
        }
    }

    fn echo() -> Result<Echo, Trouble> {
        Ok(Echo {
            heard: 0,
            fail: false,
        })
    }

    /// What is told, without how loud it was.
    fn telling() -> (impl Fn(Event) -> bool + Send + 'static, Receiver<Event>) {
        let (give, told) = mpsc::channel();
        let tell = move |event| matches!(event, Event::Level { .. }) || give.send(event).is_ok();
        (tell, told)
    }

    fn next(told: &Receiver<Event>) -> Event {
        told.recv_timeout(Duration::from_secs(10)).unwrap()
    }

    /// In a talk, somebody who speaks for three tenths of a second and is quiet then.
    #[test]
    fn a_turn_ends_when_somebody_has_spoken_and_is_quiet() {
        let d = Dictation::default();
        let (mic, sound) = Microphone::scripted();
        let (tell, told) = telling();
        d.begin_turn("main", true, move || Ok(sound), echo, 0.5, tell)
            .unwrap();
        assert_eq!(next(&told), Event::Open);
        // However long they think first.
        mic.send(Sound::Piece(vec![3; 20 * LEAST])).unwrap();
        assert!(told.recv_timeout(Duration::from_millis(200)).is_err());
        for so_far in ["word", "word word", "word word word"] {
            say(&mic, 1);
            assert_eq!(next(&told), said(so_far));
        }
        // That was no whole sentence, so it waits a little longer than for one.
        hush(&mic, 6);
        assert!(told.recv_timeout(Duration::from_millis(200)).is_err());
        hush(&mic, 3);
        let last = Event::Words {
            done: vec!["word word word.".into()],
            text: String::new(),
        };
        assert_eq!(next(&told), last);
        assert!(matches!(next(&told), Event::Over { why: None, .. }));
        assert!(mic.send(Sound::Piece(vec![0])).is_err(), "it is closed");
    }

    #[test]
    fn a_turn_says_that_another_one_took_the_microphone() {
        let d = Dictation::default();
        let (_mic, sound) = Microphone::scripted();
        let (tell, told) = telling();
        d.begin_turn("main", true, move || Ok(sound), echo, 0.5, tell)
            .unwrap();
        assert_eq!(next(&told), Event::Open);
        let (_other_mic, sound) = Microphone::scripted();
        let (tell, others) = telling();
        let other = d.begin(move || Ok(sound), echo, None, tell);
        assert!(
            matches!(next(&told), Event::Over { why: Some(why), .. } if why.contains("somewhere else"))
        );
        // Nor does the next turn take it back, while that one hears.
        let (_mic, sound) = Microphone::scripted();
        let (tell, _told) = telling();
        assert!(d
            .begin_turn("main", true, move || Ok(sound), echo, 0.5, tell)
            .is_err());
        // Whoever ends it on purpose needs no reason.
        assert_eq!(next(&others), Event::Open);
        d.drop_it(other);
        assert!(matches!(next(&others), Event::Over { why: None, .. }));
        for _ in 0..2 {
            let (_mic, sound) = Microphone::scripted();
            let (tell, told) = telling();
            d.begin_turn("main", true, move || Ok(sound), echo, 0.5, tell)
                .unwrap();
            assert_eq!(next(&told), Event::Open);
        }
    }

    #[test]
    fn a_turn_knows_a_whole_sentence_and_a_loud_room() {
        let words = |text: &str| Event::Words {
            done: vec![],
            text: text.into(),
        };
        let tone = |tenths: usize| -> Vec<i16> {
            let wave = |i| (3_000.0 * (i as f64 * 0.2).sin()) as i16;
            (0..tenths * LEAST).map(wave).collect()
        };
        let quiet = |tenths: usize| vec![0; tenths * LEAST];

        let mut turn = Turn::new(1.0);
        turn.hear(&quiet(5));
        turn.hear(&tone(10));
        assert!(
            !turn.is_over(false) && !turn.is_over(true),
            "still speaking"
        );
        turn.hear(&quiet(11));
        // No words yet, which one that waits has only at the end.
        assert!(!turn.is_over(false) && turn.is_over(true));
        turn.told(&words("Good morning"));
        assert!(!turn.is_over(false));
        turn.told(&words("Good morning."));
        assert!(turn.is_over(false));
        turn.told(&words("  "));
        assert!(turn.is_over(false), "a new passage has begun without words");

        // Music, and somebody who spoke over it.
        let mut turn = Turn::new(1.0);
        turn.hear(&tone(10));
        turn.told(&words("Good morning."));
        turn.hear(&tone(20));
        assert!(!turn.is_over(false));
        turn.hear(&tone(3));
        assert!(turn.is_over(false));

        // A key that is pressed while they think is no turn, for a listener that can't tell.
        let mut turn = Turn::new(1.0);
        turn.hear(&quiet(5));
        turn.hear(&tone(1));
        turn.hear(&quiet(30));
        assert!(!turn.is_over(true) && turn.is_noise(true) && !turn.is_noise(false));
        turn.hear(&tone(5));
        // The words of its first part came, and they still speak.
        turn.told(&words("Good morning."));
        turn.hear(&tone(40));
        assert!(!turn.is_over(true) && !turn.is_noise(true));
        turn.hear(&quiet(11));
        assert!(turn.is_over(true));
    }

    #[test]
    fn what_another_voice_said_is_told_apart_and_ends_no_turn() {
        let words = |done: &[&str], text: &str| Event::Words {
            done: done.iter().map(|t| (*t).into()).collect(),
            text: text.into(),
        };
        let another = || Event::Another {
            text: "Not mine.".into(),
        };
        let saying = |text: &str| Event::Saying { text: text.into() };
        let heard = |done: &[&str], others: &[&str], unsure: &str| Heard {
            done: done.iter().map(|t| Passage::of(t)).collect(),
            others: others.iter().map(|t| (*t).into()).collect(),
            unsure: unsure.into(),
            ..Heard::default()
        };
        let mut before = Before::default();
        assert_eq!(news(heard(&[], &[], "Not"), &mut before), [saying("Not")]);
        assert_eq!(news(heard(&[], &[], "Not"), &mut before), []);
        assert_eq!(
            news(heard(&[], &["Not mine."], ""), &mut before),
            [another(), saying("")]
        );
        assert_eq!(
            news(heard(&["Mine."], &["Not mine."], "And"), &mut before),
            [words(&["Mine."], ""), another(), saying("And")]
        );

        let quiet = vec![0; 30 * LEAST];
        let wave = |i| (3_000.0 * (i as f64 * 0.2).sin()) as i16;
        let tone: Vec<i16> = (0..10 * LEAST).map(wave).collect();
        let mut turn = Turn::new(1.0);
        turn.told(&saying("Not mine."));
        turn.hear(&quiet);
        assert!(turn.is_over(false));
        turn.told(&another());
        turn.told(&saying(""));
        assert!(!turn.is_over(false), "the user hasn't said anything yet");
        // What the user said before that is a turn.
        turn.told(&words(&["Mine."], ""));
        turn.hear(&tone);
        turn.told(&saying("Not"));
        turn.hear(&quiet[..12 * LEAST]);
        assert!(!turn.is_over(false));
        turn.told(&another());
        assert!(turn.is_over(false));
    }

    /// Somebody else who talks on and on, and the user once, after `mine` seconds.
    struct Radio {
        seconds: usize,
        mine: usize,
    }

    impl Listener for Radio {
        fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
            self.seconds += sound.len() / SAMPLE_RATE;
            let (said, others) = match self.seconds == self.mine {
                true => (vec![Passage::of("Mine.")], vec![]),
                false => (vec![], vec!["Not mine.".into()]),
            };
            Ok(Heard {
                done: said,
                others,
                ..Heard::default()
            })
        }

        fn finish(&mut self) -> Result<Heard, Trouble> {
            Ok(Heard::default())
        }
    }

    #[test]
    fn a_minute_of_somebody_else_closes_the_microphone() {
        for (mine, lasts) in [(0, 60), (20, 80)] {
            let d = Dictation::default();
            let (mic, sound) = Microphone::scripted();
            let (tell, told) = telling();
            let radio = move || Ok(Radio { seconds: 0, mine });
            d.begin(move || Ok(sound), radio, None, tell);
            assert_eq!(next(&told), Event::Open);
            for second in 1..=lasts {
                mic.send(Sound::Piece(vec![3_000; SAMPLE_RATE])).unwrap();
                let said = next(&told);
                match second == mine {
                    true => assert!(matches!(said, Event::Words { .. })),
                    false => assert!(matches!(said, Event::Another { .. })),
                }
            }
            let Event::Over { why, .. } = next(&told) else {
                panic!("it goes on after {lasts} seconds");
            };
            assert_eq!(why.as_deref(), Some(ONLY_OTHERS));
        }
    }

    #[test]
    fn a_talk_in_another_window_takes_its_place() {
        let d = Dictation::default();
        let begin = |window: &str, begins: bool| {
            let (mic, sound) = Microphone::scripted();
            let (tell, told) = telling();
            let id = d.begin_turn(window, begins, move || Ok(sound), echo, 0.5, tell);
            id.map(|id| (id, mic, told))
        };
        let (_, _mic, told) = begin("main", true).unwrap();
        assert!(!d.hears_for_another("main") && d.hears_for_another("small"));
        assert_eq!(next(&told), Event::Open);
        let (id, _other_mic, _small) = begin("small", true).unwrap();
        assert!(matches!(next(&told), Event::Over { why: Some(why), .. } if why == TAKEN));
        // Nor does the next turn of the first take it back, whether or not the other hears just then.
        assert!(begin("main", false).is_err());
        d.stop(id);
        assert!(!d.hears_for_another("main"));
        assert!(begin("main", false).is_err());
        let (_, _mic, small) = begin("small", false).unwrap();
        // Nobody sees that window any more.
        d.drop_talk_in("main");
        assert!(d.hears_for_another("main"));
        d.drop_talk_in("small");
        assert!(!d.hears_for_another("main"));
        let end = std::iter::from_fn(|| small.recv_timeout(Duration::from_secs(5)).ok()).last();
        assert!(matches!(end, Some(Event::Over { why: Some(why), .. }) if why == UNSEEN));
    }

    fn hush(mic: &Sender<Sound>, tenths: usize) {
        mic.send(Sound::Piece(vec![0; tenths * LEAST])).unwrap();
    }

    fn say(mic: &Sender<Sound>, tenths: usize) {
        mic.send(Sound::Piece(vec![2_000; tenths * LEAST])).unwrap();
    }

    fn said(text: &str) -> Event {
        Event::Words {
            done: vec![],
            text: text.into(),
        }
    }

    fn over(why: Option<&str>) -> Event {
        Event::Over {
            why: why.map(Into::into),
            again: None,
        }
    }

    #[test]
    fn words_come_while_somebody_speaks_and_the_last_ones_after_stop() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 1);
        assert_eq!(next(&told), said("word"));
        say(&speak, 1);
        assert_eq!(next(&told), said("word word"));
        assert!(dictation.is_on());
        dictation.stop(id + 1);
        assert!(told.recv_timeout(Duration::from_millis(200)).is_err());
        dictation.stop(id);
        let last = Event::Words {
            done: vec!["word word.".into()],
            text: String::new(),
        };
        assert_eq!(next(&told), last);
        assert_eq!(next(&told), over(None));
        assert!(told.recv().is_err());
        assert!(!dictation.is_on());
    }

    #[test]
    fn what_is_said_while_the_engine_gets_ready_is_heard() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let (ready, wait) = mpsc::channel::<()>();
        let dictation = Dictation::default();
        let id = dictation.begin(
            || Ok(mic),
            move || {
                wait.recv().unwrap();
                echo()
            },
            None,
            tell,
        );
        assert_eq!(next(&told), Event::Open);
        say(&speak, 3);
        // Stopped before it was ready, too.
        dictation.stop(id);
        std::thread::sleep(Duration::from_millis(200));
        ready.send(()).unwrap();
        assert_eq!(next(&told), said("word word word"));
        assert!(matches!(next(&told), Event::Words { .. }));
        assert_eq!(next(&told), over(None));
    }

    #[test]
    fn going_on_typing_ends_it_without_a_word_more() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 1);
        assert_eq!(next(&told), said("word"));
        dictation.drop_it(id);
        dictation.stop(id);
        assert_eq!(next(&told), over(None));
        // The microphone is closed: nobody takes what it gives.
        assert!(speak.send(Sound::Lost).is_err());
    }

    #[test]
    fn a_second_one_takes_the_place_of_the_first() {
        let (_speak, mic) = Microphone::scripted();
        let (tell, first) = telling();
        let dictation = Dictation::default();
        dictation.begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&first), Event::Open);
        let (_speak, mic) = Microphone::scripted();
        let (tell, second) = telling();
        dictation.begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&first), over(None));
        assert_eq!(next(&second), Event::Open);
        assert!(dictation.is_on());
        dictation.drop_any();
        assert_eq!(next(&second), over(None));
    }

    #[test]
    fn what_goes_wrong_is_said() {
        let (tell, told) = telling();
        Dictation::default().begin(|| Err(Deaf::None), echo, None, tell);
        assert_eq!(next(&told), over(Some(&Deaf::None.to_string())));

        let (_speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        Dictation::default().begin(|| Ok(mic), || Err::<Echo, _>(Trouble::NotHere), None, tell);
        assert_eq!(next(&told), Event::Open);
        assert_eq!(next(&told), over(Some(&Trouble::NotHere.to_string())));

        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        Dictation::default().begin(
            || Ok(mic),
            || {
                Ok(Echo {
                    heard: 0,
                    fail: true,
                })
            },
            None,
            tell,
        );
        assert_eq!(next(&told), Event::Open);
        say(&speak, 1);
        assert_eq!(next(&told), over(Some(&Trouble::Died.to_string())));
    }

    /// Can't send anything, but keeps it.
    struct Cut(Vec<i16>);

    impl Listener for Cut {
        fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
            self.0.extend_from_slice(sound);
            Ok(Heard::default())
        }

        fn finish(&mut self) -> Result<Heard, Trouble> {
            Err(Trouble::Other("no way out".into()))
        }

        fn unsent(&mut self) -> Vec<i16> {
            std::mem::take(&mut self.0)
        }
    }

    /// Nothing that was said is lost with a request that failed.
    #[test]
    fn what_could_not_be_sent_can_be_tried_again() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), || Ok(Cut(Vec::new())), None, tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 3);
        dictation.stop(id);
        let failed = |id| Event::Over {
            why: Some("no way out".into()),
            again: Some(id),
        };
        assert_eq!(next(&told), failed(id));

        // Still no way out, and then there is one.
        let (tell, told) = telling();
        assert!(dictation.again(id + 1, echo, None, |_| true).is_none());
        let second = dictation
            .again(id, || Ok(Cut(Vec::new())), None, tell)
            .unwrap();
        assert_eq!(next(&told), failed(second));
        let (tell, told) = telling();
        let third = dictation
            .again(second, || Err::<Echo, _>(Trouble::NotHere), None, tell)
            .unwrap();
        assert!(matches!(next(&told), Event::Over { again: Some(id), .. } if id == third));
        let (tell, told) = telling();
        dictation.again(third, echo, None, tell).unwrap();
        assert_eq!(next(&told), said("word word word"));
        assert!(matches!(next(&told), Event::Words { .. }));
        assert_eq!(next(&told), over(None));
        assert!(dictation.again(third, echo, None, |_| true).is_none());
    }

    #[test]
    fn what_could_not_be_sent_goes_when_nobody_wants_it() {
        let fail = |dictation: &Dictation| {
            let (speak, mic) = Microphone::scripted();
            let (tell, told) = telling();
            let id = dictation.begin(|| Ok(mic), || Ok(Cut(Vec::new())), None, tell);
            assert_eq!(next(&told), Event::Open);
            say(&speak, 3);
            dictation.stop(id);
            assert!(matches!(next(&told), Event::Over { again: Some(_), .. }));
            id
        };
        let dictation = Dictation::default();
        let id = fail(&dictation);
        dictation.drop_it(id);
        assert!(dictation.again(id, echo, None, |_| true).is_none());
        let id = fail(&dictation);
        dictation.drop_any();
        assert!(dictation.again(id, echo, None, |_| true).is_none());
        let id = fail(&dictation);
        fail(&dictation);
        assert!(dictation.again(id, echo, None, |_| true).is_none());
    }

    /// Speak three tenths of a second, stop, and have that tidied up by `tidy`. What is told after the
    /// last words.
    fn tidied(
        dictation: &Dictation,
        tidy: impl FnOnce(String, Waiting) + Send + 'static,
    ) -> (u64, Receiver<Event>) {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let id = dictation.begin(|| Ok(mic), echo, Some(Box::new(tidy)), tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 3);
        assert_eq!(next(&told), said("word word word"));
        dictation.stop(id);
        assert!(matches!(next(&told), Event::Words { done, .. } if done == ["word word word."]));
        (id, told)
    }

    /// `ask` on a thread that waits for it.
    fn now<T>(ask: impl std::future::Future<Output = T>) -> T {
        tauri::async_runtime::block_on(ask)
    }

    #[test]
    fn a_clean_text_comes_after_the_last_words() {
        let dictation = Dictation::default();
        let (id, told) = tidied(&dictation, |said, mut waiting| {
            assert!(now(waiting.show(Some("OpenAI"))));
            std::thread::sleep(LOOK * 3);
            waiting.done(Ok(said.replace("word word", "Words,")));
        });
        let sent_to = Some("OpenAI");
        assert_eq!(next(&told), Event::Tidying { sent_to });
        dictation.tidy(id);
        let text = "Words, word.".into();
        assert_eq!(next(&told), Event::Tidied { text });
        assert_eq!(next(&told), over(None));

        // One that can't says why, and one with nothing to do says nothing.
        let (_, told) = tidied(&dictation, |_, waiting| {
            waiting.done(Err("too tired".into()))
        });
        assert_eq!(next(&told), over(Some("too tired")));
        let (_, told) = tidied(&dictation, |_, _| {});
        assert_eq!(next(&told), over(None));
    }

    /// The words go nowhere unless the page shows who reads them. One that doesn't know the question, or whose
    /// user has gone on, never says that it does.
    #[test]
    fn nobody_reads_the_words_before_the_page_shows_who() {
        let dictation = Dictation::default();
        let asks = || {
            let (sends, sent) = mpsc::channel();
            let (go, wait) = mpsc::channel();
            let (id, told) = tidied(&dictation, move |_, mut waiting| {
                wait.recv().unwrap();
                sends.send(now(waiting.show(Some("OpenAI")))).unwrap();
            });
            // Too early is no answer.
            dictation.tidy(id);
            go.send(()).unwrap();
            assert!(matches!(next(&told), Event::Tidying { .. }));
            (id, told, sent)
        };
        let (_, told, sent) = asks();
        assert_eq!(next(&told), over(None));
        assert!(!sent.recv().unwrap());
        let (id, told, sent) = asks();
        dictation.drop_it(id);
        assert_eq!(next(&told), over(None));
        assert!(!sent.recv().unwrap());
        dictation.tidy(id);
        assert!(!dictation.is_on());
    }

    /// The last passage may have been cut off: a clean text of the ones before it would take it away.
    #[test]
    fn what_broke_off_stays_as_it_was_spoken() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let tidy: Tidy = Box::new(|_, waiting| waiting.done(Ok("Never.".into())));
        Dictation::default().begin(|| Ok(mic), echo, Some(tidy), tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 2);
        assert_eq!(next(&told), said("word word"));
        speak.send(Sound::Lost).unwrap();
        assert!(matches!(next(&told), Event::Words { .. }));
        assert_eq!(next(&told), over(Some("The microphone is gone.")));
    }

    #[test]
    fn nobody_waits_for_a_clean_text_once_the_user_goes_on() {
        gone_while_it_tidies(false);
    }

    #[test]
    fn nor_once_its_page_is_gone() {
        gone_while_it_tidies(true);
    }

    fn gone_while_it_tidies(leaves: bool) {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let (give, wait) = mpsc::channel::<()>();
        let dictation = Dictation::default();
        let tidy: Tidy = Box::new(move |_, mut waiting| {
            assert!(now(waiting.show(None)));
            // Heard at once by one that is still at work.
            now(waiting.gone());
            give.send(()).unwrap();
            waiting.done(Ok("Too late.".into()));
        });
        let id = dictation.begin(|| Ok(mic), echo, Some(tidy), tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 1);
        assert_eq!(next(&told), said("word"));
        dictation.stop(id);
        assert!(matches!(next(&told), Event::Words { .. }));
        assert_eq!(next(&told), Event::Tidying { sent_to: None });
        dictation.tidy(id);
        assert!(wait.recv_timeout(LOOK * 3).is_err());
        assert!(dictation.is_on());
        if leaves {
            assert!(!dictation.leave(id), "there are no words to come");
            assert!(!dictation.was_left(id));
        } else {
            dictation.drop_it(id);
        }
        assert_eq!(next(&told), over(None));
        wait.recv().unwrap();
        assert!(told.recv().is_err());
    }

    /// Unplugged in the middle: what was said before it is still told.
    #[test]
    fn a_microphone_that_goes_away_leaves_the_words() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        Dictation::default().begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 2);
        assert_eq!(next(&told), said("word word"));
        speak.send(Sound::Lost).unwrap();
        assert!(matches!(next(&told), Event::Words { .. }));
        assert_eq!(next(&told), over(Some("The microphone is gone.")));
    }

    #[test]
    fn a_minute_without_a_word_ends_it_and_so_does_a_page_that_is_gone() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        Dictation::default().begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&told), Event::Open);
        speak.send(Sound::Piece(vec![3; QUIET])).unwrap();
        assert!(matches!(next(&told), Event::Words { .. }));
        assert!(
            matches!(next(&told), Event::Over { why: Some(why), .. } if why.contains("minute"))
        );

        let (_speak, mic) = Microphone::scripted();
        let dictation = Dictation::default();
        dictation.begin(|| Ok(mic), echo, None, |_| false);
        for _ in 0..100 {
            if !dictation.is_on() {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("it goes on for nobody");
    }

    /// Its page is gone, but not the wish: the last words are told.
    #[test]
    fn the_last_words_of_one_whose_page_is_gone_still_come() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&told), Event::Open);
        say(&speak, 2);
        assert_eq!(next(&told), said("word word"));
        assert!(!dictation.was_left(id));
        assert!(dictation.leave(id));
        assert!(dictation.was_left(id));
        assert!(matches!(next(&told), Event::Words { .. }));
        assert_eq!(next(&told), over(None));
        // Nothing is at work any more.
        assert!(!dictation.leave(id));

        // Nor is there anything to come of one that nobody wants, whether its thread has seen that or not.
        let (_speak, mic) = Microphone::scripted();
        let (tell, _told) = telling();
        let id = dictation.begin(|| Ok(mic), echo, None, tell);
        dictation.drop_it(id);
        assert!(!dictation.leave(id));
        assert!(!dictation.was_left(id));

        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let id = dictation.begin(|| Ok(mic), || Ok(Cut(Vec::new())), None, tell);
        assert!(!dictation.was_left(id));
        assert_eq!(next(&told), Event::Open);
        say(&speak, 3);
        dictation.stop(id);
        assert!(matches!(next(&told), Event::Over { again: Some(_), .. }));
        // Its page may still be there to try that again.
        assert!(!dictation.leave(id));
        assert!(!dictation.was_left(id));
        assert!(dictation.again(id, echo, None, |_| true).is_some());
    }

    #[test]
    fn a_microphone_that_gives_nothing_at_all_is_told_once() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), echo, None, tell);
        assert_eq!(next(&told), Event::Open);
        for _ in 0..5 {
            speak.send(Sound::Piece(vec![0; NOTHING / 2])).unwrap();
        }
        assert_eq!(next(&told), Event::Nothing { hint: ALLOW });
        assert!(told.recv_timeout(Duration::from_millis(300)).is_err());
        dictation.drop_it(id);
        assert_eq!(next(&told), over(None));
    }

    #[test]
    fn how_loud_it_is() {
        assert_eq!(loudness(&[]), 0.0);
        assert_eq!(loudness(&[0; 100]), 0.0);
        assert!(loudness(&[40; 100]) < 0.1);
        assert!((0.3..0.9).contains(&loudness(&[1_000; 100])));
        assert_eq!(loudness(&[i16::MAX; 100]), 1.0);
    }
}
