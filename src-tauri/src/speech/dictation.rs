// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Speaking into a text box: the microphone on one side, the words on the other.
//!
//! One at a time for the whole app, because there is one user. It has a thread of its own from the moment
//! the microphone opens until the last words are out. The microphone is open first and the engine is read
//! from the disk behind it, so nothing that is said in those seconds is lost.
//!
//! **The microphone is closed the moment the user stops**, before the last words are worked out. It is also
//! closed when a minute goes by without a word, and when the window it was for is gone. The sound is never
//! written down.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

use super::microphone::{Deaf, Microphone, Sound, ALLOW};
use super::{Heard, Trouble, SAMPLE_RATE};

/// The least that the engine is given at a time, and the most, so that Stop is heard in between.
const LEAST: usize = SAMPLE_RATE / 10;
const MOST: usize = SAMPLE_RATE;
/// How long the thread waits for sound before it looks at what else there is to do.
const LOOK: Duration = Duration::from_millis(80);
/// This much sound without a word, and PM stops listening.
const QUIET: usize = 60 * SAMPLE_RATE;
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
    /// It is over, with why when the user didn't ask for it. Nothing comes after this.
    Over { why: Option<String> },
}

/// Something that turns sound into words: a [`super::Session`], and in a test a made-up one.
pub trait Listener: Send {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble>;
    fn finish(&mut self) -> Result<Heard, Trouble>;

    /// Whether somebody spoke a moment ago, for a listener whose words come only at the end.
    fn speaking(&self) -> bool {
        false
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
/// The user went on by hand: nothing more is wanted.
const DROP: u8 = 2;

#[derive(Default)]
struct Running {
    last: u64,
    now: Option<(u64, Arc<AtomicU8>)>,
}

/// Managed state, one for the app.
#[derive(Clone, Default)]
pub struct Dictation(Arc<Mutex<Running>>);

impl Dictation {
    /// Begin, in place of whatever was being listened to. Returns at once, with the number to stop it by.
    ///
    /// `open` opens the microphone and `listen` gets the engine ready; each may take its time. `tell` says
    /// whether anybody is still there to be told.
    pub fn begin<L: Listener + 'static>(
        &self,
        open: impl FnOnce() -> Result<Microphone, Deaf> + Send + 'static,
        listen: impl FnOnce() -> Result<L, Trouble> + Send + 'static,
        tell: impl Fn(Event) -> bool + Send + 'static,
    ) -> u64 {
        let asked = Arc::new(AtomicU8::new(GO_ON));
        let id = {
            let mut running = self.0.lock().unwrap();
            if let Some((_, other)) = &running.now {
                other.store(DROP, Ordering::SeqCst);
            }
            running.last += 1;
            running.now = Some((running.last, asked.clone()));
            running.last
        };
        let this = self.clone();
        std::thread::spawn(move || {
            let why = run(open, listen, &tell, &asked).err();
            {
                let mut running = this.0.lock().unwrap();
                if running.now.as_ref().is_some_and(|(now, _)| *now == id) {
                    running.now = None;
                }
            }
            tell(Event::Over { why });
        });
        id
    }

    /// Close the microphone, and tell the last words.
    pub fn stop(&self, id: u64) {
        self.ask(Some(id), STOP);
    }

    /// Close the microphone, and forget what wasn't told yet.
    pub fn drop_it(&self, id: u64) {
        self.ask(Some(id), DROP);
    }

    /// The same, whichever it is.
    pub fn drop_any(&self) {
        self.ask(None, DROP);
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

/// Listen until the user stops. `Err` is why it ended otherwise, for the user.
fn run<L: Listener + 'static>(
    open: impl FnOnce() -> Result<Microphone, Deaf>,
    listen: impl FnOnce() -> Result<L, Trouble> + Send + 'static,
    tell: &impl Fn(Event) -> bool,
    asked: &AtomicU8,
) -> Result<(), String> {
    let mic = open().map_err(|deaf| deaf.to_string())?;
    if !tell(Event::Open) {
        return Ok(());
    }
    let engine = beside(listen);
    let mut listener: Option<L> = None;
    let mut waiting: Vec<i16> = Vec::new();
    let mut quiet = 0;
    let mut nothing = Some(0);
    let mut before = String::new();
    let mut why = None;

    while asked.load(Ordering::SeqCst) == GO_ON {
        match take_in(&mic.sound, &mut waiting) {
            Some([]) => {}
            Some(new) => {
                quiet += new.len();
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
                why = Some("The microphone is gone.".to_string());
                break;
            }
        }
        if listener.is_none() {
            match engine.try_recv() {
                Ok(ready) => listener = Some(ready.map_err(|t| t.to_string())?),
                Err(TryRecvError::Empty) => {}
                Err(TryRecvError::Disconnected) => return Err(Trouble::Died.to_string()),
            }
        }
        let Some(listener) = listener.as_mut() else {
            continue;
        };
        if waiting.len() >= LEAST {
            let piece: Vec<i16> = waiting.drain(..waiting.len().min(MOST)).collect();
            let heard = listener.hear(&piece).map_err(|t| t.to_string())?;
            if listener.speaking() {
                quiet = 0;
            }
            if let Some(news) = news(heard, &mut before) {
                quiet = 0;
                if !tell(news) {
                    return Ok(());
                }
            }
        }
        if quiet >= QUIET {
            why = Some("PM stopped listening: nothing was said for a minute.".to_string());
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
    let dropped = || asked.load(Ordering::SeqCst) == DROP;
    if dropped() {
        return Ok(());
    }
    let mut listener = match listener {
        Some(listener) => listener,
        None => loop {
            match engine.recv_timeout(LOOK) {
                Ok(ready) => break ready.map_err(|t| t.to_string())?,
                Err(RecvTimeoutError::Timeout) if dropped() => return Ok(()),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Err(Trouble::Died.to_string()),
            }
        },
    };
    for piece in waiting.chunks(MOST) {
        let heard = listener.hear(piece).map_err(|t| t.to_string())?;
        if dropped() || !news(heard, &mut before).is_none_or(tell) {
            return Ok(());
        }
    }
    let heard = listener.finish().map_err(|t| t.to_string())?;
    if !dropped() {
        news(heard, &mut before).map(tell);
    }
    why.map_or(Ok(()), Err)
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

/// What there is to tell of `heard`, when the passage being said was `before`: what is done comes once, so
/// anything that is done is news.
fn news(heard: Heard, before: &mut String) -> Option<Event> {
    if heard.done.is_empty() && heard.text == *before {
        return None;
    }
    before.clone_from(&heard.text);
    Some(Event::Words {
        done: heard.done.into_iter().map(|p| p.text).collect(),
        text: heard.text,
    })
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
                text: String::new(),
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
        }
    }

    #[test]
    fn words_come_while_somebody_speaks_and_the_last_ones_after_stop() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), echo, tell);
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
    fn going_on_by_hand_ends_it_without_a_word_more() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), echo, tell);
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
        dictation.begin(|| Ok(mic), echo, tell);
        assert_eq!(next(&first), Event::Open);
        let (_speak, mic) = Microphone::scripted();
        let (tell, second) = telling();
        dictation.begin(|| Ok(mic), echo, tell);
        assert_eq!(next(&first), over(None));
        assert_eq!(next(&second), Event::Open);
        assert!(dictation.is_on());
        dictation.drop_any();
        assert_eq!(next(&second), over(None));
    }

    #[test]
    fn what_goes_wrong_is_said() {
        let (tell, told) = telling();
        Dictation::default().begin(|| Err(Deaf::None), echo, tell);
        assert_eq!(next(&told), over(Some(&Deaf::None.to_string())));

        let (_speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        Dictation::default().begin(|| Ok(mic), || Err::<Echo, _>(Trouble::NotHere), tell);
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
            tell,
        );
        assert_eq!(next(&told), Event::Open);
        say(&speak, 1);
        assert_eq!(next(&told), over(Some(&Trouble::Died.to_string())));
    }

    /// Unplugged in the middle: what was said before it is still told.
    #[test]
    fn a_microphone_that_goes_away_leaves_the_words() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        Dictation::default().begin(|| Ok(mic), echo, tell);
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
        Dictation::default().begin(|| Ok(mic), echo, tell);
        assert_eq!(next(&told), Event::Open);
        speak.send(Sound::Piece(vec![3; QUIET])).unwrap();
        assert!(matches!(next(&told), Event::Words { .. }));
        assert!(matches!(next(&told), Event::Over { why: Some(why) } if why.contains("minute")));

        let (_speak, mic) = Microphone::scripted();
        let dictation = Dictation::default();
        dictation.begin(|| Ok(mic), echo, |_| false);
        for _ in 0..100 {
            if !dictation.is_on() {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("it goes on for nobody");
    }

    #[test]
    fn a_microphone_that_gives_nothing_at_all_is_told_once() {
        let (speak, mic) = Microphone::scripted();
        let (tell, told) = telling();
        let dictation = Dictation::default();
        let id = dictation.begin(|| Ok(mic), echo, tell);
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
