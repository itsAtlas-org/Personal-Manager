// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM speaks: sentences on one side, a loudspeaker on the other.
//!
//! One at a time for the whole app. The sentences come while the assistant still writes its answer, so the
//! first is heard while the next ones are made. Two threads: one makes the sound, which may take as long as
//! the sentence, and one sees to the loudspeaker and tells the page which sentence is being heard.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;

use super::loudspeaker::Loudspeaker;
use super::tone::Tone;
use super::Trouble;

/// How often each thread looks at what there is to do.
const LOOK: Duration = Duration::from_millis(40);
/// How much sound is made before it is heard. More would be work for nothing, and with a company money, when
/// the person stops it.
const AHEAD: Duration = Duration::from_secs(12);

/// What the page is told.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    /// The sentence with this number, counted from 0, begins to be heard, and with it those that are read in
    /// one go with it.
    Saying { n: usize },
    /// All was heard, or it was stopped, or with why when it couldn't go on. Nothing comes after this.
    Over { why: Option<String> },
}

/// One to be said, and how, for a voice that can.
#[derive(Debug, Clone, PartialEq)]
pub struct Sentence {
    pub text: String,
    pub tone: Option<Tone>,
}

impl From<&str> for Sentence {
    fn from(text: &str) -> Self {
        Self {
            text: text.into(),
            tone: None,
        }
    }
}

/// Turns sentences into sound.
pub trait Voice: Send {
    /// How many letters it reads in one go where more than one sentence waits. What is read in one go sounds
    /// like one person talking, and not like one line after the other.
    fn in_one_go(&self) -> usize {
        0
    }

    /// Put the sound of `sentences`, which is at least one, into `out`, a piece at a time. **Blocking.**
    fn say(&mut self, sentences: &[Sentence], out: &mut Out) -> Result<(), Trouble>;
}

impl Voice for Box<dyn Voice> {
    fn in_one_go(&self) -> usize {
        (**self).in_one_go()
    }

    fn say(&mut self, sentences: &[Sentence], out: &mut Out) -> Result<(), Trouble> {
        (**self).say(sentences, out)
    }
}

/// Where a [`Voice`] puts its sound.
pub struct Out {
    give: Sender<Made>,
    /// The sentence it is at.
    n: usize,
    /// How long all of it is that was made, and how much of that was heard, in milliseconds.
    made: Duration,
    heard: Arc<AtomicU64>,
    hush: Arc<AtomicBool>,
}

impl Out {
    /// Whether anybody still wants to hear it.
    pub fn wanted(&self) -> bool {
        !self.hush.load(Ordering::SeqCst)
    }

    /// Hand over `sound` with `rate` samples a second. False when nobody wants to hear it any more.
    pub fn give(&mut self, rate: u32, sound: Vec<f32>) -> bool {
        self.made += Duration::from_secs_f64(sound.len() as f64 / f64::from(rate.max(1)));
        let n = self.n;
        self.wanted() && self.give.send(Made::Sound { n, rate, sound }).is_ok()
    }

    /// Wait until not too much is left to hear.
    fn not_too_far_ahead(&self) {
        let heard = || Duration::from_millis(self.heard.load(Ordering::SeqCst));
        while self.wanted() && self.made.saturating_sub(heard()) > AHEAD {
            std::thread::sleep(LOOK);
        }
    }
}

/// What was handed over: each with its samples a second.
#[cfg(test)]
type Given = Vec<(u32, Vec<f32>)>;

#[cfg(test)]
impl Out {
    /// One whose sound a test can look at. Nobody wants it any more once the flag is set.
    pub fn scripted() -> (impl Fn() -> Given, Arc<AtomicBool>, Self) {
        let (give, take) = std::sync::mpsc::channel();
        let hush = Arc::<AtomicBool>::default();
        let out = Self {
            give,
            n: 0,
            made: Duration::ZERO,
            heard: Arc::default(),
            hush: hush.clone(),
        };
        let sound = move || {
            take.try_iter()
                .filter_map(|made| match made {
                    Made::Sound { rate, sound, .. } => Some((rate, sound)),
                    Made::End(_) => None,
                })
                .collect()
        };
        (sound, hush, out)
    }
}

enum Made {
    Sound {
        n: usize,
        rate: u32,
        sound: Vec<f32>,
    },
    End(Result<(), Trouble>),
}

struct Now {
    id: u64,
    /// The window that asked for it.
    window: String,
    hush: Arc<AtomicBool>,
    /// Gone once no more sentences come.
    sentences: Option<Sender<Sentence>>,
}

impl Now {
    fn hush(&mut self) {
        self.hush.store(true, Ordering::SeqCst);
        self.sentences = None;
    }
}

#[derive(Default)]
struct Running {
    last: u64,
    now: Option<Now>,
}

/// Managed state, one for the app.
#[derive(Clone, Default)]
pub struct Aloud(Arc<Mutex<Running>>);

impl Aloud {
    /// Begin to speak, in place of whatever was being said. Returns at once, with the number that
    /// [`Self::say`] wants.
    ///
    /// `open` opens the loudspeaker and `voice` gets whoever speaks ready; each may take its time. `tell` says
    /// whether anybody is still there to be told, in `window`.
    pub fn begin<V: Voice + 'static>(
        &self,
        window: &str,
        open: impl FnOnce() -> Result<Loudspeaker, Trouble> + Send + 'static,
        voice: impl FnOnce() -> Result<V, Trouble> + Send + 'static,
        tell: impl Fn(Event) -> bool + Send + 'static,
    ) -> u64 {
        let (give, sentences) = mpsc::channel();
        let hush = Arc::new(AtomicBool::new(false));
        let mut running = self.0.lock().unwrap();
        if let Some(other) = &mut running.now {
            other.hush();
        }
        running.last += 1;
        let id = running.last;
        running.now = Some(Now {
            id,
            window: window.to_owned(),
            hush: hush.clone(),
            sentences: Some(give),
        });
        let this = self.clone();
        std::thread::spawn(move || {
            let why = run(open, voice, sentences, &hush, &tell).err();
            // Whoever makes the sound stops too, however this ended.
            hush.store(true, Ordering::SeqCst);
            this.0.lock().unwrap().now.take_if(|now| now.id == id);
            tell(Event::Over {
                why: why.map(|why| why.to_string()),
            });
        });
        id
    }

    /// One more sentence. False when that is over, or was told that no more come.
    pub fn say(&self, id: u64, sentence: Sentence) -> bool {
        let running = self.0.lock().unwrap();
        let now = running.now.as_ref().filter(|now| now.id == id);
        now.and_then(|now| now.sentences.as_ref())
            .is_some_and(|sentences| sentences.send(sentence).is_ok())
    }

    /// No more sentences come: it is over once those it has were heard.
    pub fn end(&self, id: u64) {
        if let Some(now) = now(&mut self.0.lock().unwrap(), Some(id)) {
            now.sentences = None;
        }
    }

    /// Be quiet, now.
    pub fn hush(&self, id: u64) {
        if let Some(now) = now(&mut self.0.lock().unwrap(), Some(id)) {
            now.hush();
        }
    }

    /// The same, whatever is being said.
    pub fn hush_any(&self) {
        if let Some(now) = now(&mut self.0.lock().unwrap(), None) {
            now.hush();
        }
    }

    /// The same, if it is said in `window`, which nobody sees any more.
    pub fn hush_in(&self, window: &str) {
        let mut running = self.0.lock().unwrap();
        if let Some(now) = running.now.as_mut().filter(|now| now.window == window) {
            now.hush();
        }
    }

    pub fn is_on(&self) -> bool {
        self.0.lock().unwrap().now.is_some()
    }
}

fn now(running: &mut Running, id: Option<u64>) -> Option<&mut Now> {
    let now = running.now.as_mut();
    now.filter(|now| id.is_none_or(|id| id == now.id))
}

/// Speak until every sentence was heard. `Err` is why it ended otherwise; what was made until then is heard.
fn run<V: Voice + 'static>(
    open: impl FnOnce() -> Result<Loudspeaker, Trouble>,
    voice: impl FnOnce() -> Result<V, Trouble> + Send + 'static,
    sentences: Receiver<Sentence>,
    hush: &Arc<AtomicBool>,
    tell: &dyn Fn(Event) -> bool,
) -> Result<(), Trouble> {
    let (give, made) = mpsc::channel();
    let heard = Arc::new(AtomicU64::new(0));
    let out = Out {
        give: give.clone(),
        n: 0,
        made: Duration::ZERO,
        heard: heard.clone(),
        hush: hush.clone(),
    };
    // It is being made while the loudspeaker opens, which takes a moment with some.
    std::thread::spawn(move || {
        let end = make(voice, &sentences, out);
        let _ = give.send(Made::End(end));
    });
    let mut speaker = open()?;
    let mut begins = VecDeque::new();
    let mut last = None;
    let mut end = None;
    loop {
        if end.is_some() {
            std::thread::sleep(LOOK);
        } else {
            match made.recv_timeout(LOOK) {
                Ok(Made::Sound { n, rate, sound }) => {
                    let at = speaker.add(rate, &sound);
                    if last != Some(n) {
                        begins.push_back((n, at));
                        last = Some(n);
                    }
                }
                Ok(Made::End(how)) => end = Some(how),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => end = Some(Err(Trouble::Died)),
            }
        }
        let at = speaker.heard();
        heard.store(speaker.time_of(at).as_millis() as u64, Ordering::SeqCst);
        let mut there = true;
        while let Some((n, _)) = begins.pop_front_if(|(_, from)| *from <= at) {
            there &= tell(Event::Saying { n });
        }
        if !there || hush.load(Ordering::SeqCst) {
            speaker.hush();
            return Ok(());
        }
        if speaker.is_lost() {
            return Err(Trouble::Other("The loudspeaker is gone.".into()));
        }
        if speaker.is_done() {
            if let Some(end) = end.take_if(|_| begins.is_empty()) {
                speaker.rest();
                return end;
            }
        }
    }
}

fn make<V: Voice>(
    voice: impl FnOnce() -> Result<V, Trouble>,
    sentences: &Receiver<Sentence>,
    mut out: Out,
) -> Result<(), Trouble> {
    let mut voice = voice()?;
    let letters = |one: &Sentence| one.text.chars().count();
    let mut next = None;
    while let Some(first) = next.take().or_else(|| sentences.recv().ok()) {
        out.not_too_far_ahead();
        if !out.wanted() {
            break;
        }
        // The first one never waits for another. While it is heard, more come.
        let mut room = voice.in_one_go().saturating_sub(letters(&first));
        let mut go = vec![first];
        while room > 0 {
            let Ok(more) = sentences.try_recv() else {
                break;
            };
            if letters(&more) > room {
                next = Some(more);
                break;
            }
            room -= letters(&more);
            go.push(more);
        }
        voice.say(&go, &mut out)?;
        out.n += go.len();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::loudspeaker::Queue;
    use super::*;

    const RATE: u32 = 1_000;

    /// Gives a tenth of a second for each letter, as loud as the number of its sentence.
    struct Made1 {
        told: Arc<Mutex<Vec<String>>>,
        said: f32,
        in_one_go: usize,
    }

    impl Voice for Made1 {
        fn in_one_go(&self) -> usize {
            self.in_one_go
        }

        fn say(&mut self, sentences: &[Sentence], out: &mut Out) -> Result<(), Trouble> {
            let text: Vec<&str> = sentences.iter().map(|s| s.text.as_str()).collect();
            let text = text.join(" ");
            self.told.lock().unwrap().push(text.clone());
            if text == "fail" {
                return Err(Trouble::Other("No voice.".into()));
            }
            self.said += 0.1;
            for _ in text.chars() {
                if !out.give(RATE, vec![self.said; 100]) {
                    break;
                }
            }
            Ok(())
        }
    }

    struct Trial {
        aloud: Aloud,
        id: u64,
        queue: Queue,
        told: Receiver<Event>,
        texts: Arc<Mutex<Vec<String>>>,
    }

    fn begin() -> Trial {
        begin_with(0)
    }

    fn begin_with(in_one_go: usize) -> Trial {
        let aloud = Aloud::default();
        let (queue, speaker) = Loudspeaker::scripted(RATE);
        let (give, told) = mpsc::channel();
        let texts = Arc::new(Mutex::new(Vec::new()));
        let theirs = texts.clone();
        let voice = move || {
            Ok(Made1 {
                told: theirs,
                said: 0.0,
                in_one_go,
            })
        };
        let id = aloud.begin(
            "main",
            move || Ok(speaker),
            voice,
            move |event| give.send(event).is_ok(),
        );
        Trial {
            aloud,
            id,
            queue,
            told,
            texts,
        }
    }

    impl Trial {
        fn next(&self) -> Event {
            self.told.recv_timeout(Duration::from_secs(5)).unwrap()
        }

        /// Let the device take sound until it has had `count` samples that aren't silence.
        fn hear(&self, count: usize) -> Vec<f32> {
            let mut out = Vec::new();
            for _ in 0..1_000 {
                let wanted = (count - out.len()).min(50);
                out.extend(self.queue.take(wanted).into_iter().filter(|s| *s != 0.0));
                if out.len() == count {
                    return out;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            panic!("{} of {count}", out.len());
        }

        fn say(&self, text: &str) -> bool {
            self.aloud.say(self.id, text.into())
        }
    }

    #[test]
    fn sentences_are_heard_in_their_order_and_the_page_knows_which() {
        let t = begin();
        assert!(t.say("ab") && t.say("c"));
        let heard = t.hear(200);
        assert!((heard[0] - 0.1).abs() < 0.001);
        assert_eq!(t.next(), Event::Saying { n: 0 });
        let heard = t.hear(100);
        assert!((heard[0] - 0.2).abs() < 0.001);
        assert_eq!(t.next(), Event::Saying { n: 1 });
        // It waits for more, until it is told that there is none.
        assert!(t.told.recv_timeout(Duration::from_millis(150)).is_err());
        assert!(t.say("d"));
        t.aloud.end(t.id);
        assert!(!t.say("e"));
        t.hear(100);
        assert_eq!(t.next(), Event::Saying { n: 2 });
        assert_eq!(t.next(), Event::Over { why: None });
        assert!(!t.say("f"));
        assert_eq!(*t.texts.lock().unwrap(), ["ab", "c", "d"]);
    }

    #[test]
    fn told_to_be_quiet_it_is_quiet_and_makes_nothing_more() {
        let t = begin();
        for _ in 0..30 {
            t.say("0123456789");
        }
        t.hear(100);
        assert_eq!(t.next(), Event::Saying { n: 0 });
        std::thread::sleep(Duration::from_millis(100));
        let made = t.texts.lock().unwrap().len();
        // Each is a second long.
        assert!((12..=14).contains(&made), "{made} sentences ahead");
        t.aloud.hush(t.id + 1);
        t.aloud.hush_in("small");
        t.say("still");
        t.aloud.hush(t.id);
        assert!(!t.say("more"));
        t.queue.take(200);
        assert_eq!(t.next(), Event::Over { why: None });
        // What was being heard is faded out, or it would crack.
        t.queue.take(50);
        assert_eq!(t.queue.take(50), [0.0; 50]);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(t.texts.lock().unwrap().len(), made);
    }

    /// The first is never kept waiting, and the page still knows which one it hears.
    #[test]
    fn sentences_that_wait_are_read_in_one_go() {
        let t = begin_with(8);
        // Longer than is made ahead, so that the next ones wait.
        t.say(&"a".repeat(130));
        t.hear(50);
        for text in ["bb", "ccc", "dddd", "0123456789", "e"] {
            t.say(text);
        }
        t.aloud.end(t.id);
        t.hear(12_950 + 600 + 400 + 1_000 + 100);
        assert_eq!(
            t.texts.lock().unwrap()[1..],
            ["bb ccc", "dddd", "0123456789", "e"]
        );
        for n in [0, 1, 3, 4, 5] {
            assert_eq!(t.next(), Event::Saying { n });
        }
        assert_eq!(t.next(), Event::Over { why: None });
    }

    #[test]
    fn what_went_wrong_is_told_after_what_was_made() {
        let t = begin();
        t.say("a");
        t.say("fail");
        t.hear(100);
        assert_eq!(t.next(), Event::Saying { n: 0 });
        let why = Some("No voice.".into());
        assert_eq!(t.next(), Event::Over { why });

        let t = begin();
        t.say("a");
        t.hear(50);
        assert_eq!(t.next(), Event::Saying { n: 0 });
        t.queue.lose();
        assert!(matches!(t.next(), Event::Over { why: Some(why) } if why.contains("gone")));
    }

    #[test]
    fn a_new_answer_takes_the_place_of_the_old_one() {
        let t = begin();
        t.say("abc");
        t.hear(50);
        assert_eq!(t.next(), Event::Saying { n: 0 });
        let id = t.aloud.begin(
            "main",
            || Err::<Loudspeaker, _>(Trouble::Other("none".into())),
            || {
                Ok(Made1 {
                    told: Arc::default(),
                    said: 0.0,
                    in_one_go: 0,
                })
            },
            |_| true,
        );
        assert!(id != t.id);
        t.queue.take(200);
        assert_eq!(t.next(), Event::Over { why: None });
        t.aloud.hush_any();
    }
}
