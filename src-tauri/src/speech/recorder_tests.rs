// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whole meetings, with a made-up microphone and a made-up PM around the recorder.

use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::Sender;

use super::*;

const SECOND: usize = SAMPLE_RATE;

/// Says how many seconds it was given, one passage for each two, and fails where the desk says so.
struct Ear {
    heard: usize,
    told: usize,
    fails: Option<(usize, Trouble)>,
}

impl Listener for Ear {
    fn hear(&mut self, sound: &[i16]) -> Result<Heard, Trouble> {
        self.heard += sound.len();
        if let Some((at, trouble)) = &self.fails {
            if self.heard >= *at {
                return Err(trouble.clone());
            }
        }
        let mut heard = Heard::saying("and so on");
        while self.heard >= (self.told + 1) * 2 * SECOND {
            let start = self.told as f64 * 2.0;
            self.told += 1;
            heard.done.push(Passage {
                text: format!("words {}", self.told),
                start,
                end: start + 2.0,
            });
        }
        Ok(heard)
    }

    fn finish(&mut self) -> Result<Heard, Trouble> {
        Ok(Heard {
            done: vec![Passage {
                text: "the end".into(),
                start: self.told as f64 * 2.0,
                end: self.heard as f64 / SECOND as f64,
            }],
            text: String::new(),
        })
    }
}

struct Pm {
    kept: Mutex<Option<Kept>>,
    /// How each listener in turn fails, if it does. After the last one they all go well.
    fails: Mutex<VecDeque<(usize, Trouble)>>,
    paid: bool,
    listeners: Mutex<usize>,
    summary: Mutex<Result<String, String>>,
    cannot_save: AtomicBool,
    saved: Mutex<Vec<(String, Vec<Passage>, Option<String>)>>,
    open: AtomicBool,
    told: Mutex<Vec<View>>,
}

impl Pm {
    fn new() -> Arc<Self> {
        Self::failing(&[], false)
    }

    fn failing(fails: &[(usize, Trouble)], paid: bool) -> Arc<Self> {
        Arc::new(Self {
            kept: Mutex::default(),
            fails: Mutex::new(fails.iter().cloned().collect()),
            paid,
            listeners: Mutex::default(),
            summary: Mutex::new(Ok("It went well.".into())),
            cannot_save: AtomicBool::new(false),
            saved: Mutex::default(),
            open: AtomicBool::new(true),
            told: Mutex::default(),
        })
    }
}

impl Desk for Pm {
    fn ears(&self) -> Result<Ears, Trouble> {
        *self.listeners.lock().unwrap() += 1;
        Ok(Ears {
            listener: Box::new(Ear {
                heard: 0,
                told: 0,
                fails: self.fails.lock().unwrap().pop_front(),
            }),
            paid: self.paid,
        })
    }

    fn keep(&self, kept: Option<&Kept>) -> Result<(), String> {
        *self.kept.lock().unwrap() = kept.cloned();
        Ok(())
    }

    fn summary(&self, words: &str) -> Result<String, String> {
        assert!(words.starts_with("[0:00] words 1"), "{words}");
        self.summary.lock().unwrap().clone()
    }

    fn save(
        &self,
        kept: &Kept,
        _seconds: f64,
        words: &[Passage],
        summary: Option<&str>,
    ) -> Result<i64, String> {
        if self.cannot_save.load(Ordering::SeqCst) {
            return Err("The disk is full.".into());
        }
        let summary = summary.map(Into::into);
        let mut saved = self.saved.lock().unwrap();
        saved.push((kept.title.clone(), words.to_vec(), summary));
        Ok(41 + saved.len() as i64)
    }

    fn is_open(&self) -> bool {
        self.open.load(Ordering::SeqCst)
    }

    fn tell(&self, view: &View) {
        self.told.lock().unwrap().push(view.clone());
    }
}

struct Room {
    dir: tempfile::TempDir,
    pm: Arc<Pm>,
    recorder: Recorder,
}

impl Room {
    fn new(pm: Arc<Pm>) -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
            pm,
            recorder: Recorder::default(),
        }
    }

    fn kept(&self, keep_sound: bool, summary: bool) -> Kept {
        Kept::new(Utc::now(), "Garden".into(), keep_sound, summary).unwrap()
    }

    /// Begin, and return what puts sound into the microphone.
    fn begin(&self, keep_sound: bool, summary: bool) -> Sender<Sound> {
        let (speak, mic) = Microphone::scripted();
        let mic = Mutex::new(Some(mic));
        let kept = self.kept(keep_sound, summary);
        self.recorder
            .begin(self.dir.path(), kept, self.pm.clone(), move || {
                mic.lock().unwrap().take().ok_or(Deaf::None)
            })
            .unwrap();
        speak
    }

    fn until(&self, what: impl Fn(&View) -> bool) -> View {
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let view = self.recorder.view();
            if what(&view) {
                return view;
            }
            assert!(Instant::now() < end, "{view:?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn at(&self, stage: Stage) -> View {
        self.until(|v| v.stage == stage)
    }

    fn tapes(&self) -> usize {
        std::fs::read_dir(self.dir.path()).unwrap().count()
    }
}

fn say(mic: &Sender<Sound>, seconds: usize) {
    for _ in 0..seconds * 10 {
        mic.send(Sound::Piece(vec![2_000; SECOND / 10])).unwrap();
    }
}

#[test]
fn a_meeting_becomes_one_document_and_its_sound_goes() {
    let room = Room::new(Pm::new());
    let mic = room.begin(false, true);
    say(&mic, 7);
    let view = room.until(|v| v.words.len() == 3);
    assert_eq!(view.stage, Stage::Recording);
    assert_eq!(view.saying, "and so on");
    assert!(room.recorder.is_on() && view.level > 0.0);
    assert!(room.pm.kept.lock().unwrap().is_some());
    say(&mic, 1);
    room.recorder.stop();
    let view = room.at(Stage::Done);
    assert_eq!(
        (view.document, view.sound, view.why),
        (Some(42), false, None)
    );
    assert_eq!(view.seconds, 8.0);
    let saved = room.pm.saved.lock().unwrap();
    let (title, words, summary) = &saved[0];
    assert_eq!(title, "Garden");
    let words: Vec<&str> = words.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(
        words,
        ["words 1", "words 2", "words 3", "words 4", "the end"]
    );
    assert_eq!(summary.as_deref(), Some("It went well."));
    assert_eq!(room.tapes(), 0);
    assert_eq!(*room.pm.kept.lock().unwrap(), None);
    let mut stages: Vec<Stage> = room
        .pm
        .told
        .lock()
        .unwrap()
        .iter()
        .map(|v| v.stage)
        .collect();
    stages.dedup();
    let all = [
        Stage::Recording,
        Stage::Writing,
        Stage::Summing,
        Stage::Saving,
        Stage::Done,
    ];
    assert_eq!(stages, all);
}

#[test]
fn a_sound_that_is_kept_waits_for_the_user() {
    let room = Room::new(Pm::new());
    let mic = room.begin(true, false);
    say(&mic, 3);
    room.recorder.stop();
    assert!(room.at(Stage::Done).sound);
    let again = room.recorder.begin(
        room.dir.path(),
        room.kept(true, false),
        room.pm.clone(),
        || panic!("the microphone stays closed"),
    );
    assert_eq!(
        again.unwrap_err(),
        "Save or delete the sound of the last meeting first."
    );

    // PM is closed and opened in between.
    let kept = room.pm.kept.lock().unwrap().clone().unwrap();
    assert_eq!(kept.document, Some(42));
    let later = Recorder::default();
    assert!(later.take_up(room.dir.path(), kept, room.pm.clone()));
    let view = later.view();
    assert_eq!(
        (view.stage, view.document, view.sound),
        (Stage::Done, Some(42), true)
    );

    let to = tempfile::tempdir().unwrap();
    let to = to.path().join("kept.wav");
    later.save_sound(&to).unwrap();
    assert_eq!(
        std::fs::metadata(&to).unwrap().len(),
        44 + 2 * 3 * SECOND as u64
    );
    assert!(!later.view().sound);
    assert_eq!(room.tapes(), 0);
    assert_eq!(*room.pm.kept.lock().unwrap(), None);
}

/// The engine closes in the middle of a meeting: the next one goes on after the last whole passage, and the
/// times stay those of the meeting.
#[test]
fn an_engine_that_dies_costs_no_words() {
    let room = Room::new(Pm::failing(&[(5 * SECOND, Trouble::Died)], false));
    let mic = room.begin(false, false);
    say(&mic, 9);
    room.recorder.stop();
    room.at(Stage::Done);
    let saved = room.pm.saved.lock().unwrap();
    let words: Vec<(&str, f64)> = saved[0]
        .1
        .iter()
        .map(|p| (p.text.as_str(), p.start))
        .collect();
    assert_eq!(
        words[..3],
        [("words 1", 0.0), ("words 2", 2.0), ("words 1", 4.0)]
    );
    assert_eq!(saved[0].1.last().unwrap().end, 9.0);
}

/// I-41: what may have been paid for is asked for again only when the user says so.
#[test]
fn a_company_that_may_have_been_paid_is_not_asked_again_by_itself() {
    let room = Room::new(Pm::failing(
        &[(3 * SECOND, Trouble::Other("No answer.".into()))],
        true,
    ));
    let mic = room.begin(false, false);
    say(&mic, 5);
    let view = room.until(|v| v.why.is_some());
    assert_eq!(view.stage, Stage::Recording, "the recording goes on");
    assert_eq!(
        view.why.as_deref(),
        Some("The words have to wait: No answer.")
    );
    room.recorder.stop();
    let view = room.at(Stage::Stuck);
    assert_eq!(view.why.as_deref(), Some("No answer."));
    assert_eq!((*room.pm.listeners.lock().unwrap(), room.tapes()), (1, 1));
    room.recorder.go_on();
    room.at(Stage::Done);
    assert_eq!(*room.pm.listeners.lock().unwrap(), 2);

    let free = (3 * SECOND, Trouble::Unpaid("Busy.".into()));
    let room = Room::new(Pm::failing(&[free], true));
    let mic = room.begin(false, false);
    say(&mic, 5);
    room.recorder.stop();
    room.at(Stage::Done);
    assert_eq!(*room.pm.listeners.lock().unwrap(), 2);
}

#[test]
fn what_a_crash_left_is_written_down_later() {
    let room = Room::new(Pm::new());
    let kept = room.kept(false, false);
    let tape = Tape::begin(room.dir.path(), &kept.id, kept.key().unwrap()).unwrap();
    tape.add(&vec![900; 6 * SECOND]).unwrap();
    drop(tape);
    assert!(room
        .recorder
        .take_up(room.dir.path(), kept, room.pm.clone()));
    let view = room.recorder.view();
    assert_eq!((view.stage, view.seconds), (Stage::Stuck, 5.0));
    room.recorder.go_on();
    room.at(Stage::Done);
    assert_eq!(room.pm.saved.lock().unwrap().len(), 1);

    // A line in a backup, whose sound was never in it.
    let recorder = Recorder::default();
    let kept = room.kept(false, false);
    *room.pm.kept.lock().unwrap() = Some(kept.clone());
    assert!(!recorder.take_up(room.dir.path(), kept, room.pm.clone()));
    assert_eq!(*room.pm.kept.lock().unwrap(), None);
    assert_eq!(recorder.view().stage, Stage::None);
}

#[test]
fn a_document_that_cannot_be_saved_can_be_tried_again() {
    let room = Room::new(Pm::new());
    room.pm.cannot_save.store(true, Ordering::SeqCst);
    *room.pm.summary.lock().unwrap() = Err("No model.".into());
    let mic = room.begin(false, true);
    say(&mic, 3);
    room.recorder.stop();
    assert_eq!(
        room.at(Stage::Stuck).why.as_deref(),
        Some("The disk is full.")
    );
    assert_eq!(room.tapes(), 1);
    room.pm.cannot_save.store(false, Ordering::SeqCst);
    room.recorder.go_on();
    let view = room.at(Stage::Done);
    assert_eq!(view.why.as_deref(), Some("There is no summary: No model."));
    assert_eq!(
        *room.pm.listeners.lock().unwrap(),
        1,
        "the words were there"
    );
}

#[test]
fn a_meeting_the_user_does_not_want_leaves_nothing() {
    let room = Room::new(Pm::new());
    let mic = room.begin(true, true);
    say(&mic, 6);
    room.until(|v| v.words.len() == 3);
    room.recorder.delete().unwrap();
    assert_eq!(room.recorder.view().stage, Stage::None);
    assert_eq!(
        (room.tapes(), room.pm.kept.lock().unwrap().is_some()),
        (0, false)
    );
    // The microphone closes at once.
    let end = Instant::now() + Duration::from_secs(10);
    while mic.send(Sound::Piece(vec![1; 10])).is_ok() {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(room.pm.saved.lock().unwrap().is_empty());
}

#[test]
fn another_vault_closes_the_microphone_and_leaves_the_rest() {
    let room = Room::new(Pm::new());
    let _mic = {
        let mic = room.begin(false, false);
        say(&mic, 6);
        room.until(|v| v.seconds >= 6.0);
        mic
    };
    room.pm.open.store(false, Ordering::SeqCst);
    say(&_mic, 1);
    room.at(Stage::None);
    assert!(!room.recorder.has_one());
    let kept = room.pm.kept.lock().unwrap().clone().unwrap();
    room.pm.open.store(true, Ordering::SeqCst);
    let end = Instant::now() + Duration::from_secs(10);
    while Arc::strong_count(&room.pm) > 1 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(room
        .recorder
        .take_up(room.dir.path(), kept, room.pm.clone()));
    assert!(room.recorder.view().seconds >= 5.0);
}

#[test]
fn a_microphone_that_is_unplugged_is_looked_for_again() {
    let room = Room::new(Pm::new());
    let (first, one) = Microphone::scripted();
    let (second, two) = Microphone::scripted();
    let mics = Mutex::new(vec![Err(Deaf::None), Ok(one)]);
    let two = Mutex::new(Some(two));
    room.recorder
        .begin(
            room.dir.path(),
            room.kept(false, false),
            room.pm.clone(),
            move || match mics.lock().unwrap().pop() {
                Some(mic) => mic,
                None => two.lock().unwrap().take().ok_or(Deaf::None),
            },
        )
        .unwrap();
    say(&first, 2);
    first.send(Sound::Lost).unwrap();
    say(&second, 2);
    room.until(|v| v.seconds == 4.0);
    assert!(room.recorder.is_on());
    room.recorder.stop();
    room.at(Stage::Done);
}

#[test]
fn a_meeting_nobody_spoke_in_makes_no_document() {
    struct Deaf2;
    impl Listener for Deaf2 {
        fn hear(&mut self, _: &[i16]) -> Result<Heard, Trouble> {
            Ok(Heard::default())
        }
        fn finish(&mut self) -> Result<Heard, Trouble> {
            Ok(Heard::default())
        }
    }
    struct Quiet(Arc<Pm>);
    impl Desk for Quiet {
        fn ears(&self) -> Result<Ears, Trouble> {
            Ok(Ears {
                listener: Box::new(Deaf2),
                paid: false,
            })
        }
        fn keep(&self, kept: Option<&Kept>) -> Result<(), String> {
            self.0.keep(kept)
        }
        fn summary(&self, _: &str) -> Result<String, String> {
            panic!("of nothing")
        }
        fn save(&self, _: &Kept, _: f64, _: &[Passage], _: Option<&str>) -> Result<i64, String> {
            panic!("nothing to save")
        }
        fn is_open(&self) -> bool {
            true
        }
        fn tell(&self, view: &View) {
            self.0.tell(view);
        }
    }
    let room = Room::new(Pm::new());
    let (speak, mic) = Microphone::scripted();
    let mic = Mutex::new(Some(mic));
    let desk = Arc::new(Quiet(room.pm.clone()));
    room.recorder
        .begin(room.dir.path(), room.kept(true, true), desk, move || {
            mic.lock().unwrap().take().ok_or(Deaf::None)
        })
        .unwrap();
    // A quarter of an hour, in which nothing is louder than the room.
    for _ in 0..902 {
        speak.send(Sound::Piece(vec![3; SECOND])).unwrap();
    }
    let view = room.at(Stage::Done);
    let why = view.why.unwrap();
    assert!(
        why.contains("nobody spoke for 15 minutes") && why.ends_with("no document."),
        "{why}"
    );
    assert_eq!((view.document, view.sound, room.tapes()), (None, false, 0));
}
