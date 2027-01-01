// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whose voice it is (INVARIANTS.md I-48): once the user has read six sentences aloud and wants it, PM leaves
//! out what another voice says into a text box or in a talk. The model and the arithmetic are in the crate
//! `voiceprint/`, which says how often it is wrong; what is kept is `crate::voice_profile`.
//!
//! **It sorts out, and proves nothing.** A recording of the user passes. So it unlocks nothing, nothing is ever
//! allowed because of it, and what it leaves out is shown to the user, who can put it back.
//!
//! [`Checked`] stands between whoever turns the sound into words and whoever is told them, so it is the same
//! for a model on this computer and for a company. The sound is in memory only, until its words are told.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pm_voiceprint::{Ear, Print, Profile, SENTENCES};
use serde::Serialize;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::catalogue::{self, OnDisk};
use super::dictation::Listener;
use super::pauses::Pauses;
use super::{Heard, Trouble, SAMPLE_RATE};
use crate::voice_profile;

/// The file of the model that is in `models` (`Speech::own_voice_dir`).
pub fn model(models: &Path) -> Result<PathBuf, Trouble> {
    let weights = catalogue::own_voice();
    if weights.on_disk(models) != OnDisk::Whole {
        return Err(Trouble::Other(
            "The model that knows your voice isn't on this computer. Download it in Settings, under Voice."
                .into(),
        ));
    }
    Ok(weights.dir(models).join(&weights.files[0].path))
}

/// Read it, if it is the one PM fetched: it runs in PM's own process, so its SHA-256 is checked each time.
/// Takes about a tenth of a second.
pub fn ear(model: &Path) -> Result<Ear, Trouble> {
    let bytes = std::fs::read(model).map_err(cant)?;
    if hex::encode(Sha256::digest(&bytes)) != catalogue::own_voice().files[0].sha256 {
        return Err(Trouble::Other(
            "The model that knows your voice is damaged. Remove it in Settings, under Voice, and download it again."
                .into(),
        ));
    }
    Ear::open(bytes).map_err(cant)
}

/// Words nobody should take for the user's are worse than none, so PM stops listening.
fn cant(why: impl std::fmt::Display) -> Trouble {
    eprintln!("[speech] the voice check: {why}");
    Trouble::Other(
        "PM couldn't check whose voice it is. Try again, or switch that off in Settings, under Voice.".into(),
    )
}

/// As the model takes it, and wiped when it goes.
fn samples(sound: &[i16]) -> Zeroizing<Vec<f32>> {
    let samples = sound.iter().map(|s| f32::from(*s) / 32_768.0);
    Zeroizing::new(samples.collect())
}

/// Who speaks in `sound`, and for how many seconds.
fn voice(ear: &Ear, sound: &[f32]) -> Result<Option<(Print, f32)>, Trouble> {
    ear.voice(sound).map_err(cant)
}

/// Says whether somebody else is heard in a sound, clearly enough to say so.
pub type Judge = Box<dyn FnMut(&[i16]) -> Result<bool, Trouble> + Send>;

/// With `keep`, PM also learns from what was surely the user alone, which is kept with it.
pub fn judge(ear: Ear, mut profile: Profile, keep: Option<Keep>) -> Judge {
    Box::new(move |sound| {
        let sound = samples(sound);
        let Some((print, seconds)) = voice(&ear, &sound)? else {
            return Ok(false);
        };
        // Too short to tell is the user's: who else presses the microphone and says one word?
        let other = profile.is_somebody_else(&print, seconds) == Some(true);
        if let Some(keep) = keep.as_ref().filter(|_| !other) {
            learn(&ear, &mut profile, &sound, (&print, seconds), keep);
        }
        Ok(other)
    })
}

// ---- Learning more of it, on ordinary days ------------------------------------------------------------

/// Adds something that was said to what PM keeps of the voice: on which day, and for how many seconds.
pub type Keep = Box<dyn Fn(Print, f32, u32) + Send>;

/// Days since 1970.
pub(crate) fn today() -> u32 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0, |since| (since.as_secs() / 86_400) as u32)
}

/// Learn from `sound`, in which `voice` speaks for so many seconds, if it is surely the user and nobody else
/// (`pm_voiceprint::Profile::learn`). That is at most a few times a day. When it can't be found out, PM learns
/// nothing, and nobody has to know.
pub(crate) fn learn(
    ear: &Ear,
    mine: &mut Profile,
    sound: &[f32],
    (voice, seconds): (&Print, f32),
    keep: &Keep,
) {
    let day = today();
    if !mine.would_learn(voice, seconds, day, voice_profile::HERE) {
        return;
    }
    let alone = ear
        .stretches(sound)
        .all(|stretch| stretch.is_ok_and(|stretch| mine.goes_on_in(&stretch)));
    if alone && mine.learn(voice, seconds, day, voice_profile::HERE) {
        keep(voice.clone(), seconds, day);
    }
}

/// Into `data_dir`, while PM goes on listening: the keychain can take its time.
pub(crate) fn keep_in(data_dir: &Path) -> Keep {
    let data_dir = data_dir.to_owned();
    Box::new(move |voice, seconds, day| {
        let data_dir = data_dir.clone();
        std::thread::spawn(move || {
            let learned = voice_profile::change(&data_dir, |mine| {
                mine.learn(&voice, seconds, day, voice_profile::HERE)
            });
            if let Err(e) = learned {
                eprintln!("[speech] PM couldn't keep what it learned: {e}");
            }
        });
    })
}

/// The time of a word is the one it was understood at. So much earlier, in seconds, it began.
const WORD: f64 = 0.3;

/// A listener whose passages are told only when they can be the user's. What another voice said comes in
/// [`Heard::others`], and what is being said in [`Heard::unsure`] until it is over and can be judged.
pub struct Checked<L> {
    listener: L,
    judge: Judge,
    /// The sound whose words haven't come yet, and how much came before it.
    sound: Vec<i16>,
    before: usize,
}

impl<L: Listener> Checked<L> {
    pub fn new(listener: L, judge: Judge) -> Self {
        Self {
            listener,
            judge,
            sound: Vec::new(),
            before: 0,
        }
    }

    fn sort(&mut self, mut heard: Heard) -> Result<Heard, Trouble> {
        heard.unsure = std::mem::take(&mut heard.text);
        heard.words.clear();
        if heard.done.is_empty() {
            return Ok(heard);
        }
        let at = |seconds: f64| {
            let sample = (seconds * SAMPLE_RATE as f64).round() as usize;
            sample.saturating_sub(self.before).min(self.sound.len())
        };
        let mut told = 0;
        for passage in std::mem::take(&mut heard.done) {
            let to = at(passage.end);
            // The engine on this computer dates a passage from when it had understood the first word of it.
            let start = passage.words.first().map(|word| word.1 - WORD);
            let sound = at(start.unwrap_or(passage.start)).max(told)..to;
            // Words without a sound of their own can't be judged, and aren't taken for the user's.
            if sound.is_empty() || (self.judge)(&self.sound[sound])? {
                heard.others.push(passage.text);
            } else {
                heard.done.push(passage);
            }
            told = told.max(to);
        }
        self.sound.drain(..told);
        self.before += told;
        Ok(heard)
    }
}

impl<L: Listener> Listener for Checked<L> {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        self.sound.extend_from_slice(sound);
        let heard = self.listener.hear(sound)?;
        self.sort(heard)
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        let heard = self.listener.finish()?;
        self.sort(heard)
    }

    fn speaking(&self) -> bool {
        self.listener.speaking()
    }

    fn waits(&self) -> bool {
        self.listener.waits()
    }

    fn trouble(&mut self) -> Option<Trouble> {
        self.listener.trouble()
    }

    fn unsent(&mut self) -> Vec<i16> {
        self.listener.unsent()
    }
}

// ---- Learning it ------------------------------------------------------------------------------------

/// How it goes with one sentence, or with all of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Read {
    /// PM heard it. The next one, please.
    Next,
    /// Too little was said. The same one once more.
    Short,
    /// That was the last one, and PM knows the voice now.
    Learned,
    /// That was the last one, and they weren't all read by one person. It is over, and nothing was learned.
    Mixed,
}

/// Less speech than this, in seconds, isn't one of PM's sentences.
const A_SENTENCE: f32 = 2.0;
/// And more sound than this, in samples, is more than one: each takes about five seconds.
const LONGEST: usize = 30 * SAMPLE_RATE;
/// PM asked whether it's the user when the lesson began, and for so long it takes that for an answer.
const LASTS: Duration = Duration::from_secs(5 * 60);

/// The sentences that have been read so far. Managed state, one for the app; nothing of it is written down
/// before the last one.
#[derive(Clone, Default)]
pub struct Learning(Arc<Mutex<Option<Lesson>>>);

struct Lesson {
    /// The window it is in.
    window: String,
    /// The microphone that is open for it, or was last.
    listening: Option<u64>,
    /// No more sentences after that.
    until: Instant,
    prints: Vec<Print>,
    /// How the last one went, until the page has asked.
    last: Option<Result<Read, Trouble>>,
}

impl Learning {
    /// Begin with the first sentence, in `window`.
    pub fn begin(&self, window: &str) {
        *self.0.lock().unwrap() = Some(Lesson {
            window: window.to_owned(),
            listening: None,
            until: Instant::now() + LASTS,
            prints: Vec::with_capacity(SENTENCES),
            last: None,
        });
    }

    /// Forget what has been read.
    pub fn end(&self) {
        *self.0.lock().unwrap() = None;
    }

    /// Whether another sentence may be read.
    pub fn is_on(&self) -> bool {
        let lesson = self.0.lock().unwrap();
        lesson.as_ref().is_some_and(|l| Instant::now() < l.until)
    }

    /// The microphone with this number is open for it.
    pub fn listens(&self, id: u64) {
        if let Some(lesson) = self.0.lock().unwrap().as_mut() {
            lesson.listening = Some(id);
        }
    }

    /// How the last sentence went. `None` when none was read, or PM has locked since.
    pub fn take(&self) -> Option<Result<Read, Trouble>> {
        self.0.lock().unwrap().as_mut()?.last.take()
    }

    /// One more sentence was read. `keep` is given the whole of it after the last one.
    pub(crate) fn heard(
        &self,
        voice: Result<Option<(Print, f32)>, Trouble>,
        keep: impl FnOnce(Profile) -> Result<(), Trouble>,
    ) {
        // Held while it is kept, or a lesson that was ended in between would still be learned from.
        let mut lesson = self.0.lock().unwrap();
        let Some(lesson) = lesson.as_mut().filter(|l| Instant::now() < l.until) else {
            return;
        };
        let Lesson {
            prints,
            last,
            until,
            ..
        } = lesson;
        *last = Some(voice.and_then(|voice| {
            let Some((print, _)) = voice.filter(|(_, seconds)| *seconds >= A_SENTENCE) else {
                return Ok(Read::Short);
            };
            prints.push(print);
            if prints.len() < SENTENCES {
                return Ok(Read::Next);
            }
            // Whoever reads them once more begins anew, and is asked who they are.
            *until = Instant::now();
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
            match Profile::of(std::mem::take(prints), now.map_or(0, |n| n.as_secs())) {
                Some(profile) => keep(profile).map(|()| Read::Learned),
                None => Ok(Read::Mixed),
            }
        }));
    }
}

/// PM locks, or nobody sees the window any more that it is `only_in`: what was read of the sentences goes, and
/// nobody is listened to for one.
pub fn stop_learning(app: &tauri::AppHandle, only_in: Option<&str>) {
    use tauri::Manager;
    let Some(learning) = app.try_state::<Learning>() else {
        return;
    };
    let over = learning
        .0
        .lock()
        .unwrap()
        .take_if(|lesson| only_in.is_none_or(|window| window == lesson.window));
    if let Some(id) = over.and_then(|lesson| lesson.listening) {
        app.state::<super::dictation::Dictation>().drop_it(id);
    }
}

/// Listens to one sentence that is read aloud. There are no words: what comes of it is in [`Learning`].
pub struct Sentence<K> {
    ear: Ear,
    sound: Vec<i16>,
    pauses: Pauses,
    learning: Learning,
    keep: Option<K>,
}

impl<K: FnOnce(Profile) -> Result<(), Trouble> + Send> Sentence<K> {
    pub fn new(ear: Ear, learning: Learning, keep: K) -> Self {
        Self {
            ear,
            sound: Vec::new(),
            pauses: Pauses::default(),
            learning,
            keep: Some(keep),
        }
    }
}

impl<K: FnOnce(Profile) -> Result<(), Trouble> + Send> Listener for Sentence<K> {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        if self.sound.len() > LONGEST {
            return Err(Trouble::Other(
                "That took longer than one sentence, so PM stopped listening. Once more, please."
                    .into(),
            ));
        }
        self.sound.extend_from_slice(sound);
        self.pauses.take(sound);
        Ok(Heard::default())
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        if let Some(keep) = self.keep.take() {
            let sound = samples(&self.sound);
            self.learning.heard(voice(&self.ear, &sound), keep);
        }
        Ok(Heard::default())
    }

    fn speaking(&self) -> bool {
        self.pauses.quiet_for() < 1.0
    }

    fn waits(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Passage, Word};
    use super::*;

    /// Tells these passages, one list for each time it hears something.
    struct Script(Vec<Vec<Passage>>);

    impl Listener for Script {
        fn hear(&mut self, _: &[i16]) -> Result<Heard, Trouble> {
            Ok(Heard {
                done: self.0.remove(0),
                ..Heard::default()
            })
        }

        fn finish(&mut self) -> Result<Heard, Trouble> {
            self.hear(&[])
        }
    }

    /// Says how long the sound was that it was given.
    struct Saying;

    impl Listener for Saying {
        fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
            Ok(Heard::saying(&format!("{} samples", sound.len())))
        }

        fn finish(&mut self) -> Result<Heard, Trouble> {
            Ok(Heard::default())
        }
    }

    fn passage(text: &str, start: f64, end: f64) -> Passage {
        Passage {
            text: text.into(),
            start,
            end,
            ..Passage::default()
        }
    }

    /// Takes a sound for somebody else's when it begins with a 2, and writes down how long each was.
    fn judged(seen: &Arc<Mutex<Vec<(i16, usize)>>>) -> Judge {
        let seen = seen.clone();
        Box::new(move |sound| {
            let first = sound.first().copied().unwrap_or(0);
            seen.lock()
                .unwrap()
                .push((first, sound.len() / SAMPLE_RATE));
            Ok(first == 2)
        })
    }

    fn sound(parts: &[(i16, usize)]) -> Vec<i16> {
        let parts = parts.iter();
        parts
            .flat_map(|(voice, seconds)| vec![*voice; seconds * SAMPLE_RATE])
            .collect()
    }

    fn texts(heard: &Heard) -> (Vec<&str>, Vec<&str>) {
        (
            heard.done.iter().map(|p| p.text.as_str()).collect(),
            heard.others.iter().map(String::as_str).collect(),
        )
    }

    #[test]
    fn each_passage_is_judged_by_its_own_sound() {
        let seen = Arc::default();
        let script = Script(vec![
            vec![],
            vec![passage("mine", 0.0, 3.0), passage("not mine", 3.0, 5.0)],
            vec![passage("mine again", 6.0, 8.0)],
        ]);
        let mut checked = Checked::new(script, judged(&seen));
        assert_eq!(
            texts(&checked.hear(&sound(&[(1, 3), (2, 1)])).unwrap()),
            (vec![], vec![])
        );
        let heard = checked.hear(&sound(&[(2, 1), (1, 3)])).unwrap();
        assert_eq!(texts(&heard), (vec!["mine"], vec!["not mine"]));
        let heard = checked.finish().unwrap();
        assert_eq!(texts(&heard), (vec!["mine again"], vec![]));
        assert_eq!(*seen.lock().unwrap(), [(1, 3), (2, 2), (1, 2)]);
        assert!(
            checked.sound.is_empty(),
            "no sound stays once its words are told"
        );
    }

    #[test]
    fn a_passage_is_judged_from_where_its_first_word_was_said() {
        let seen = Arc::default();
        let mut one = passage("It was understood late", 3.9, 6.0);
        one.words = vec![
            Word("It".into(), 2.3),
            Word(" was understood late".into(), 2.8),
        ];
        // It can't have begun before the one before it ended.
        let mut two = passage("Right after", 6.4, 8.0);
        two.words = vec![Word("Right after".into(), 6.1)];
        let mut checked = Checked::new(Script(vec![vec![one, two]]), judged(&seen));
        checked.hear(&sound(&[(1, 2), (2, 4), (1, 2)])).unwrap();
        assert_eq!(*seen.lock().unwrap(), [(2, 4), (1, 2)]);
    }

    #[test]
    fn words_without_a_sound_of_their_own_arent_the_users() {
        let seen = Arc::default();
        let script = Script(vec![
            vec![passage("one", 0.0, 2.0), passage("two", 2.0, 2.0)],
            // Later than the last sound there was.
            vec![passage("three", 9.0, 9.5)],
        ]);
        let mut checked = Checked::new(script, judged(&seen));
        let heard = checked.hear(&sound(&[(1, 2)])).unwrap();
        assert_eq!(texts(&heard), (vec!["one"], vec!["two"]));
        assert_eq!(texts(&checked.finish().unwrap()), (vec![], vec!["three"]));
        assert_eq!(*seen.lock().unwrap(), [(1, 2)]);
    }

    #[test]
    fn what_is_being_said_is_nobodys_yet() {
        let mut checked = Checked::new(Saying, judged(&Arc::default()));
        let heard = checked.hear(&[0; 7]).unwrap();
        assert_eq!(
            (heard.text.as_str(), heard.unsure.as_str()),
            ("", "7 samples")
        );
    }

    #[test]
    fn a_check_that_fails_tells_no_words() {
        let script = Script(vec![vec![passage("whose", 0.0, 1.0)]]);
        let judge: Judge = Box::new(|_| Err(Trouble::Other("broken".into())));
        assert!(Checked::new(script, judge).hear(&sound(&[(1, 1)])).is_err());
    }

    /// A voice like the others, and a little different each time.
    fn print(person: usize, way: usize) -> Print {
        let mut numbers = [0.0; pm_voiceprint::NUMBERS];
        numbers[person] = 1.0;
        numbers[20 + way] = 0.3;
        Print::new(numbers).unwrap()
    }

    fn learn(voices: &[(usize, f32)]) -> (Vec<Read>, usize) {
        let learning = Learning::default();
        learning.begin("main");
        let kept = std::cell::Cell::new(0);
        let went = voices.iter().enumerate().map(|(way, (person, seconds))| {
            learning.heard(Ok(Some((print(*person, way), *seconds))), |_| {
                kept.set(kept.get() + 1);
                Ok(())
            });
            learning.take().unwrap().unwrap()
        });
        let went = (went.collect(), kept.get());
        assert!(!learning.is_on(), "after the last one nothing more is read");
        went
    }

    #[test]
    fn six_sentences_are_learned_from_and_a_short_one_is_read_again() {
        use Read::{Learned, Mixed, Next, Short};
        let read = [
            (0, 4.0),
            (0, 1.0),
            (0, 4.0),
            (0, 4.0),
            (0, 4.0),
            (0, 4.0),
            (0, 4.0),
        ];
        assert_eq!(
            learn(&read),
            (vec![Next, Short, Next, Next, Next, Next, Learned], 1)
        );
        let mixed = [(0, 4.0), (0, 4.0), (0, 4.0), (1, 4.0), (0, 4.0), (0, 4.0)];
        assert_eq!(
            learn(&mixed),
            (vec![Next, Next, Next, Next, Next, Mixed], 0)
        );
    }

    #[test]
    fn nothing_is_learned_from_a_lesson_that_was_ended() {
        let learning = Learning::default();
        let hear = || learning.heard(Ok(Some((print(0, 0), 4.0))), |_| panic!("nothing to keep"));
        learning.begin("main");
        learning.end();
        hear();
        assert!(learning.take().is_none() && !learning.is_on());
        // Nor from one that somebody else might go on with much later.
        learning.begin("main");
        assert!(learning.is_on());
        learning.0.lock().unwrap().as_mut().unwrap().until = Instant::now();
        hear();
        assert!(learning.take().is_none() && !learning.is_on());
    }

    #[test]
    fn a_model_that_isnt_here_or_isnt_pms_is_refused() {
        let models = tempfile::tempdir().unwrap();
        assert!(model(models.path()).is_err());
        // The right size, and other bytes.
        let weights = catalogue::own_voice();
        let file = &weights.files[0];
        std::fs::create_dir_all(weights.part_dir(models.path())).unwrap();
        std::fs::File::create(weights.part_dir(models.path()).join(&file.path))
            .unwrap()
            .set_len(file.bytes)
            .unwrap();
        weights.finish(models.path()).unwrap();
        let why = ear(&model(models.path()).unwrap())
            .err()
            .unwrap()
            .to_string();
        assert!(why.contains("damaged"), "{why}");
    }
}
