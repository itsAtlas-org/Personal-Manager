// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whole meetings, with a made-up microphone and a made-up PM around the recorder.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::sync::mpsc::Sender;

use super::*;

const SECOND: usize = SAMPLE_RATE;

/// The microphone alone.
const ALONE: Option<fn() -> SystemSound> = None;

/// Says how many seconds it was given, one passage for each two until the words end, and fails where the
/// desk says so.
struct Ear {
    heard: usize,
    told: usize,
    ends: usize,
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
        if self.heard > self.ends {
            return Ok(Heard::default());
        }
        let mut heard = Heard::saying("and so on");
        while self.heard >= (self.told + 1) * 2 * SECOND {
            let start = self.told as f64 * 2.0;
            self.told += 1;
            let number = format!(" {}", self.told);
            heard.done.push(Passage {
                text: format!("words{number}"),
                start,
                end: start + 2.0,
                words: vec![Word("words".into(), start), Word(number, start + 1.0)],
                guessed: false,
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
                ..Passage::default()
            }],
            ..Heard::default()
        })
    }
}

/// A document: its name, the words and the summary.
type Saved = (String, Vec<Said>, Option<String>);

/// Hears another voice in each half of the recording, and loses it all as often as the desk says.
struct Apart {
    heard: usize,
    of: usize,
    loses: bool,
}

/// The frames of 80 ms in a number of samples.
const FRAME: usize = SECOND * 2 / 25;

impl Voices for Apart {
    fn hear(&mut self, sound: &[i16]) -> Result<Option<Vec<Chances>>, String> {
        let before = self.heard / FRAME;
        self.heard += sound.len();
        if self.loses {
            return Ok(None);
        }
        let voice = |frame: usize| usize::from(frame * FRAME >= self.of / 2);
        let chances = |frame| {
            let mut chances = [0; speakers::VOICES];
            chances[voice(frame)] = 250;
            chances
        };
        Ok(Some((before..self.heard / FRAME).map(chances).collect()))
    }

    fn finish(&mut self) -> Result<Option<Vec<Chances>>, String> {
        Ok(Some(Vec::new()))
    }
}

struct Pm {
    kept: Mutex<Option<Kept>>,
    /// How each listener in turn fails, if it does. After the last one they all go well.
    fails: Mutex<VecDeque<(usize, Trouble)>>,
    paid: bool,
    /// After how many samples nobody says anything any more.
    ends: AtomicUsize,
    listeners: Mutex<usize>,
    summary: Mutex<Result<String, String>>,
    /// How long the recording is whose voices it can tell apart, in samples, or why it can't.
    voices: Mutex<Result<Option<usize>, String>>,
    /// How many times that is lost on the way.
    loses: AtomicUsize,
    cannot_save: AtomicBool,
    saved: Mutex<Vec<Saved>>,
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
            ends: AtomicUsize::new(usize::MAX),
            listeners: Mutex::default(),
            summary: Mutex::new(Ok("It went well.".into())),
            voices: Mutex::new(Ok(None)),
            loses: AtomicUsize::new(0),
            cannot_save: AtomicBool::new(false),
            saved: Mutex::default(),
            open: AtomicBool::new(true),
            told: Mutex::default(),
        })
    }
}

impl Desk for Pm {
    fn ears(&self, _speakers: bool) -> Result<Ears, Trouble> {
        *self.listeners.lock().unwrap() += 1;
        Ok(Ears {
            listener: Box::new(Ear {
                heard: 0,
                told: 0,
                ends: self.ends.load(Ordering::SeqCst),
                fails: self.fails.lock().unwrap().pop_front(),
            }),
            paid: self.paid,
        })
    }

    fn voices(&self) -> Result<Option<Box<dyn Voices + '_>>, String> {
        let less = |n: usize| n.checked_sub(1);
        let loses = self
            .loses
            .try_update(Ordering::SeqCst, Ordering::SeqCst, less);
        let of = self.voices.lock().unwrap().clone()?;
        Ok(of.map(|of| -> Box<dyn Voices> {
            Box::new(Apart {
                heard: 0,
                of,
                loses: loses.is_ok(),
            })
        }))
    }

    fn keep(&self, kept: Option<&Kept>) -> Result<(), String> {
        *self.kept.lock().unwrap() = kept.cloned();
        Ok(())
    }

    fn summary(&self, words: &str) -> Result<String, String> {
        assert!(words.contains("words 1"), "{words}");
        self.summary.lock().unwrap().clone()
    }

    fn save(
        &self,
        kept: &Kept,
        _seconds: f64,
        words: &[Said],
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
        Kept::new(Utc::now(), "Garden".into(), keep_sound, summary, false).unwrap()
    }

    /// Begin, and return what puts sound into the microphone.
    fn begin(&self, keep_sound: bool, summary: bool) -> Sender<Sound> {
        self.begin_with(self.kept(keep_sound, summary), ALONE)
    }

    fn begin_with(
        &self,
        kept: Kept,
        computer: Option<impl FnOnce() -> SystemSound>,
    ) -> Sender<Sound> {
        let (speak, mic) = Microphone::scripted();
        let mic = Mutex::new(Some(mic));
        let open = move || mic.lock().unwrap().take().ok_or(Deaf::None);
        self.recorder
            .begin(self.dir.path(), kept, self.pm.clone(), open, computer)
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
    assert_eq!(
        (view.saying[0].text.as_str(), view.saying[0].who),
        ("and so on", None)
    );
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
        Some(|| panic!("nobody listens to the computer")),
    );
    assert_eq!(
        again.unwrap_err(),
        "Save or delete the sound of the last meeting first."
    );

    // PM is closed and opened in between.
    let kept = room.pm.kept.lock().unwrap().clone().unwrap();
    assert_eq!(kept.document, Some(42));
    let later = Recorder::default();
    assert!(later
        .take_up(room.dir.path(), kept, room.pm.clone())
        .unwrap());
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
    room.until(|v| v.why.is_some());
    // It is no longer said once the words come again.
    let view = room.until(|v| v.why.is_none() && v.words.len() > 2);
    assert_eq!(view.stage, Stage::Recording);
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
    tape.add(&vec![900; 6 * SECOND], &[]).unwrap();
    drop(tape);
    assert!(room
        .recorder
        .take_up(room.dir.path(), kept, room.pm.clone())
        .unwrap());
    let view = room.recorder.view();
    assert_eq!((view.stage, view.seconds), (Stage::Stuck, 5.0));
    room.recorder.go_on();
    room.at(Stage::Done);
    assert_eq!(room.pm.saved.lock().unwrap().len(), 1);

    // A line in a backup, whose sound was never in it.
    let recorder = Recorder::default();
    let kept = room.kept(false, false);
    *room.pm.kept.lock().unwrap() = Some(kept.clone());
    assert!(!recorder
        .take_up(room.dir.path(), kept, room.pm.clone())
        .unwrap());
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

/// Otherwise there would be a document of a meeting that the page says is deleted.
#[test]
fn a_document_that_is_being_made_is_not_deleted_half_way() {
    let room = Room::new(Pm::new());
    let mic = room.begin(false, false);
    say(&mic, 3);
    let slow = room.pm.saved.lock().unwrap();
    room.recorder.stop();
    room.at(Stage::Saving);
    let why = room.recorder.delete().unwrap_err();
    assert!(why.starts_with("PM is making the document."), "{why}");
    drop(slow);
    assert_eq!(room.at(Stage::Done).document, Some(42));
}

/// The process ends right after it.
#[test]
fn when_pm_ends_the_last_seconds_are_on_the_disk() {
    let room = Room::new(Pm::new());
    let mic = room.begin(false, false);
    say(&mic, 3);
    room.until(|v| v.seconds == 3.0);
    room.recorder.leave_for_good();
    let kept = room.pm.kept.lock().unwrap().clone().unwrap();
    let tape = Tape::open(room.dir.path(), &kept.id, kept.key().unwrap(), true).unwrap();
    assert_eq!(tape.len(), 3 * SECOND);
}

#[test]
fn another_vault_closes_the_microphone_and_leaves_the_rest() {
    let room = Room::new(Pm::new());
    let mic = room.begin(false, false);
    say(&mic, 6);
    room.until(|v| v.seconds >= 6.0);
    room.pm.open.store(false, Ordering::SeqCst);
    room.at(Stage::None);
    assert!(!room.recorder.has_one());
    let kept = room.pm.kept.lock().unwrap().clone().unwrap();
    room.pm.open.store(true, Ordering::SeqCst);
    let end = Instant::now() + Duration::from_secs(10);
    while Arc::strong_count(&room.pm) > 1 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
    let last = room.pm.told.lock().unwrap().last().map(|v| v.stage);
    assert_eq!(last, Some(Stage::None), "the last that the page hears");
    assert!(room
        .recorder
        .take_up(room.dir.path(), kept, room.pm.clone())
        .unwrap());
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
            ALONE,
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

fn who_said(room: &Room) -> Vec<(Option<Who>, String)> {
    let saved = room.pm.saved.lock().unwrap();
    let words = saved[0].1.iter();
    words.map(|w| (w.who, w.text.clone())).collect()
}

/// Once the words are there the recording is gone through again for its voices, in one piece also when the
/// engine began anew in between.
#[test]
fn the_voices_are_told_apart_after_the_meeting() {
    for loses in [0, TRIES as usize - 1] {
        let room = Room::new(Pm::new());
        *room.pm.voices.lock().unwrap() = Ok(Some(8 * SECOND));
        room.pm.loses.store(loses, Ordering::SeqCst);
        let mut kept = room.kept(false, true);
        kept.speakers = true;
        let mic = room.begin_with(kept, ALONE);
        say(&mic, 8);
        let view = room.until(|v| v.words.len() == 4);
        assert!(
            view.words.iter().all(|w| w.who.is_none()),
            "it isn't known yet"
        );
        room.recorder.stop();
        let view = room.at(Stage::Done);
        assert_eq!((view.document, view.why), (Some(42), None));
        let (one, two) = (Some(Who::Speaker(1)), Some(Who::Speaker(2)));
        let right = [
            (one, "words 1"),
            (one, "words 2"),
            (two, "words 3"),
            (two, "words 4"),
            (two, "the end"),
        ];
        assert_eq!(
            who_said(&room),
            right.map(|(who, text)| (who, text.to_string()))
        );
        let told = room.pm.told.lock().unwrap();
        let mut stages: Vec<Stage> = told.iter().map(|v| v.stage).collect();
        // There may be nothing left to write down by then.
        stages.retain(|s| *s != Stage::Writing);
        stages.dedup();
        let right = [
            Stage::Recording,
            Stage::Voices,
            Stage::Summing,
            Stage::Saving,
            Stage::Done,
        ];
        assert_eq!(stages, right);
        let behind = |v: &&View| v.stage == Stage::Voices && v.behind == 8.0;
        assert!(told.iter().any(|v| behind(&v)));
    }
}

/// What goes wrong with the voices costs only that.
#[test]
fn a_meeting_is_written_down_without_its_voices() {
    let room = Room::new(Pm::new());
    *room.pm.voices.lock().unwrap() = Err("Not today.".into());
    let lost = Room::new(Pm::new());
    *lost.pm.voices.lock().unwrap() = Ok(Some(8 * SECOND));
    lost.pm.loses.store(TRIES as usize, Ordering::SeqCst);
    for (room, why) in [(room, "Not today."), (lost, "closed by itself")] {
        let mut kept = room.kept(false, false);
        kept.speakers = true;
        let mic = room.begin_with(kept, ALONE);
        say(&mic, 8);
        room.recorder.stop();
        let view = room.at(Stage::Done);
        assert_eq!(view.document, Some(42));
        let told = view.why.unwrap();
        assert!(
            told.starts_with("PM couldn't tell the voices apart: ") && told.contains(why),
            "{told}"
        );
        assert!(who_said(&room).iter().all(|(who, _)| who.is_none()));
    }
}

/// While it goes on, and without the model for the voices, a call has two sides.
#[test]
fn in_a_call_the_two_sides_are_told_apart_at_once() {
    let room = Room::new(Pm::new());
    let (play, computer) = SystemSound::scripted();
    let mut kept = room.kept(false, false);
    kept.speakers = true;
    let mic = room.begin_with(kept, Some(|| computer));
    say(&mic, 4);
    room.until(|v| v.words.len() == 2);
    for tenth in 1..=40 {
        play(Ok(&vec![9000; SECOND / 10]));
        mic.send(Sound::Piece(vec![3; SECOND / 10])).unwrap();
        room.until(|v| v.seconds > 3.95 + f64::from(tenth) / 10.0);
    }
    let view = room.until(|v| v.words.len() == 4);
    let who: Vec<_> = view.words.iter().map(|w| w.who).collect();
    let (you, others) = (Some(Who::You), Some(Who::Others));
    assert_eq!(who, [you, you, others, others]);
    room.recorder.stop();
    room.at(Stage::Done);
    let said = who_said(&room);
    assert_eq!((said[0].0, said[3].0), (you, others), "{said:?}");
}

/// An online call: the others are in what the computer plays.
#[test]
fn what_the_computer_plays_goes_into_the_recording() {
    let room = Room::new(Pm::new());
    let (play, computer) = SystemSound::scripted();
    let mic = room.begin_with(room.kept(true, false), Some(|| computer));
    // As long as the user's own microphone gives nothing they are told, though words come from the others.
    let speak = |loud: i16, tenths: usize| {
        for _ in 0..tenths {
            mic.send(Sound::Piece(vec![loud; SECOND / 10])).unwrap();
        }
    };
    speak(0, 25);
    let view = room.until(|v| v.seconds == 2.5 && v.behind == 0.0);
    assert!(!view.words.is_empty());
    assert!(view
        .why
        .unwrap()
        .contains("Nothing comes from the microphone"));
    assert_eq!(view.computer, Computer::Quiet);
    play(Ok(&vec![4000; SECOND / 2]));
    speak(1000, 15);
    let view = room.until(|v| v.seconds == 4.0);
    assert_eq!((view.computer, view.why), (Computer::Heard, None));
    room.recorder.stop();
    let view = room.at(Stage::Done);
    assert_eq!((view.computer, view.document), (Computer::Off, Some(42)));
    // The two are one sound, and the microphone is itself again once the others are quiet.
    let wav = room.dir.path().join("sound.wav");
    room.recorder.save_sound(&wav).unwrap();
    let wav = std::fs::read(wav).unwrap();
    let sound: Vec<i16> = wav[wav.len() - 8 * SECOND..]
        .chunks(2)
        .map(|s| i16::from_le_bytes([s[0], s[1]]))
        .collect();
    let at = |seconds: f64| sound[(seconds * SECOND as f64) as usize];
    assert_eq!((at(2.4), at(2.9), at(3.9)), (0, 4200, 1000));
}

/// Whether PM still records after 17 minutes in which the computer plays and the microphone hears nobody.
/// The words end after `ends` samples.
fn goes_on_without_the_user(ends: usize) -> bool {
    let room = Room::new(Pm::new());
    room.pm.ends.store(ends, Ordering::SeqCst);
    let (play, computer) = SystemSound::scripted();
    let mic = room.begin_with(room.kept(false, false), Some(|| computer));
    for minute in 1..=17 {
        play(Ok(&vec![4000; SECOND / 2]));
        for _ in 0..60 {
            // It closes when PM stops.
            let _ = mic.send(Sound::Piece(vec![3; SECOND]));
        }
        let view = room.until(|v| {
            let all_heard = v.seconds == f64::from(minute * 60) && v.behind == 0.0;
            v.stage != Stage::Recording || all_heard
        });
        if view.stage != Stage::Recording {
            assert!(minute >= 16, "after {minute} minutes");
            let why = room.at(Stage::Done).why.unwrap();
            assert_eq!(why, "PM stopped recording: nobody spoke for 15 minutes.");
            return false;
        }
    }
    room.recorder.delete().unwrap();
    true
}

/// Music on the computer isn't quiet, but there are no words in it.
#[test]
fn a_forgotten_recording_ends_though_the_computer_plays() {
    assert!(!goes_on_without_the_user(10 * SECOND));
}

#[test]
fn a_call_in_which_the_user_only_listens_goes_on() {
    assert!(goes_on_without_the_user(usize::MAX));
}

/// A wrong end costs a meeting, so it takes words that came, are up to date and have stopped.
#[test]
fn words_that_say_nothing_about_now_end_no_meeting() {
    let room = Room::new(Pm::new());
    let kept = room.kept(false, false);
    let tape = Tape::begin(room.dir.path(), &kept.id, kept.key().unwrap()).unwrap();
    let meeting = Meeting::new(kept, tape, room.pm.clone(), Stage::Recording, None);
    let minutes = |n: usize| n * 60 * SECOND;
    let words = |at, paid| meeting.heard(Heard::saying("Good morning"), 0, minutes(at), paid);
    let nothing = |at| meeting.heard(Heard::default(), 0, minutes(at), false);
    let over = |all| meeting.state.lock().unwrap().no_words(minutes(all));

    nothing(20);
    assert!(!over(20), "there never were any");
    words(1, false);
    nothing(15);
    assert!(!over(15), "not long enough");
    nothing(16);
    assert!(over(16));
    assert!(!over(17), "they are a minute behind");
    words(17, false);
    nothing(18);
    assert!(!over(18), "they came again");
    words(18, true);
    nothing(40);
    assert!(!over(40), "a company gives them minutes later");
}

/// Rain, or a call in which somebody's fan runs. In the whole that hides somebody at the microphone.
#[test]
fn a_steady_noise_from_the_computer_ends_no_meeting_in_which_somebody_speaks() {
    let wave = |loud: f64| -> Vec<i16> {
        let at = |i| (loud * f64::sin(f64::from(i) * 0.2)) as i16;
        (0..SECOND as i32 / 10).map(at).collect()
    };
    let (noise, talk, nobody) = (wave(700.0), wave(2_200.0), wave(5.0));
    let (play, computer) = SystemSound::scripted();
    let over_after = |mic: [&Vec<i16>; 2]| {
        let mut silence = Silence::default();
        (0..16 * 60 * 10).position(|tenth| {
            let mic = mic[usize::from(tenth % 10 < 5)];
            play(Ok(&noise));
            silence.own.take(mic);
            silence.whole.take(&computer.with(mic).0);
            silence.is_over(|| false)
        })
    };
    assert_eq!(over_after([&nobody, &talk]), None);
    // Nobody there, and it is the noise that isn't taken for somebody.
    assert!(over_after([&nobody, &nobody]).is_some_and(|tenth| tenth >= 15 * 60 * 10 - 1));
}

/// It is there to show a microphone that hears nothing.
#[test]
fn the_loudness_is_that_of_the_microphone_alone() {
    let room = Room::new(Pm::new());
    let (play, computer) = SystemSound::scripted();
    let mic = room.begin_with(room.kept(false, false), Some(|| computer));
    play(Ok(&vec![4000; SECOND / 2]));
    mic.send(Sound::Piece(vec![0; SECOND / 10])).unwrap();
    let view = room.until(|v| v.computer == Computer::Heard);
    assert_eq!(view.level, 0.0);
    mic.send(Sound::Piece(vec![2_000; SECOND / 10])).unwrap();
    room.until(|v| v.level > 0.0);
    room.recorder.delete().unwrap();
}

/// While there is no microphone the computer plays on, and none of that is said late afterwards.
#[test]
fn a_new_microphone_begins_with_what_is_played_now() {
    let room = Room::new(Pm::new());
    let (play, computer) = SystemSound::scripted();
    let (first, one) = Microphone::scripted();
    let (second, two) = Microphone::scripted();
    let mics = Mutex::new(vec![two, one]);
    room.recorder
        .begin(
            room.dir.path(),
            room.kept(true, false),
            room.pm.clone(),
            move || mics.lock().unwrap().pop().ok_or(Deaf::None),
            Some(|| computer),
        )
        .unwrap();
    let quiet = |mic: &Sender<Sound>| mic.send(Sound::Piece(vec![0; SECOND / 10])).unwrap();
    quiet(&first);
    room.until(|v| v.seconds == 0.1);
    play(Ok(&vec![1000; SECOND / 2]));
    play(Ok(&vec![2000; SECOND / 5]));
    first.send(Sound::Lost).unwrap();
    quiet(&second);
    room.until(|v| v.seconds == 0.2);
    room.recorder.stop();
    room.at(Stage::Done);
    let wav = room.dir.path().join("sound.wav");
    room.recorder.save_sound(&wav).unwrap();
    let wav = std::fs::read(wav).unwrap();
    let last = &wav[wav.len() - SECOND / 5..];
    assert!(last.chunks(2).all(|s| s == 2000_i16.to_le_bytes()));
}

#[test]
fn a_call_that_cannot_be_heard_is_said_and_the_microphone_goes_on() {
    let room = Room::new(Pm::new());
    let (play, computer) = SystemSound::scripted();
    play(Err("Nothing here plays."));
    let mic = room.begin_with(room.kept(false, false), Some(|| computer));
    say(&mic, 4);
    let view = room.until(|v| v.words.len() == 2);
    let trouble = Computer::Trouble("Nothing here plays.".into());
    assert_eq!((view.stage, view.computer), (Stage::Recording, trouble));
    room.recorder.stop();
    assert_eq!(room.at(Stage::Done).document, Some(42));
}

/// It is there and opens, and no sound ever comes from it.
#[test]
fn a_microphone_that_gives_nothing_is_not_opened_again_and_again() {
    let room = Room::new(Pm::new());
    let (first, one) = Microphone::scripted();
    let (second, two) = Microphone::scripted();
    let mics = Mutex::new(vec![two, one]);
    let opened = Arc::new(Mutex::new(0));
    let count = opened.clone();
    room.recorder
        .begin(
            room.dir.path(),
            room.kept(false, false),
            room.pm.clone(),
            move || {
                *count.lock().unwrap() += 1;
                mics.lock().unwrap().pop().ok_or(Deaf::None)
            },
            ALONE,
        )
        .unwrap();
    say(&first, 2);
    first.send(Sound::Lost).unwrap();
    second.send(Sound::Lost).unwrap();
    let view = room.at(Stage::Done);
    assert_eq!(
        view.why.as_deref(),
        Some("PM stopped recording: the microphone is gone.")
    );
    assert_eq!(*opened.lock().unwrap(), 2);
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
        fn ears(&self, _speakers: bool) -> Result<Ears, Trouble> {
            Ok(Ears {
                listener: Box::new(Deaf2),
                paid: false,
            })
        }
        fn voices(&self) -> Result<Option<Box<dyn Voices + '_>>, String> {
            self.0.voices()
        }
        fn keep(&self, kept: Option<&Kept>) -> Result<(), String> {
            self.0.keep(kept)
        }
        fn summary(&self, _: &str) -> Result<String, String> {
            panic!("of nothing")
        }
        fn save(&self, _: &Kept, _: f64, _: &[Said], _: Option<&str>) -> Result<i64, String> {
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
    let open = move || mic.lock().unwrap().take().ok_or(Deaf::None);
    room.recorder
        .begin(room.dir.path(), room.kept(true, true), desk, open, ALONE)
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
    // PM may be wrong about that, and the user asked for the sound.
    assert_eq!((view.document, view.sound, room.tapes()), (None, true, 1));
    room.recorder.delete_sound().unwrap();
    assert_eq!((room.recorder.view().sound, room.tapes()), (false, 0));
}

/// A real meeting: speak for some seconds once it says "Recording". By hand, on a data folder that has the
/// engine and the model (`the_real_engine…` in `tests.rs` makes one):
///   PM_SPEECH_SMOKE_DATA=/that/folder cargo test … by_hand_a_real -- --ignored --nocapture
/// With `PM_SPEECH_SMOKE_CALL=1` what the computer plays goes in too.
#[test]
#[ignore = "needs a microphone, somebody who speaks, and the real engine"]
fn by_hand_a_real_meeting_is_written_down() {
    struct Real {
        speech: crate::speech::Speech,
        text: Mutex<Option<String>>,
    }
    impl Desk for Real {
        fn ears(&self, _speakers: bool) -> Result<Ears, Trouble> {
            let listener = Box::new(self.speech.listen()?);
            Ok(Ears {
                listener,
                paid: false,
            })
        }
        fn voices(&self) -> Result<Option<Box<dyn Voices + '_>>, String> {
            Ok(None)
        }
        fn keep(&self, _: Option<&Kept>) -> Result<(), String> {
            Ok(())
        }
        fn summary(&self, _: &str) -> Result<String, String> {
            Err("nobody writes one here".into())
        }
        fn save(
            &self,
            kept: &Kept,
            seconds: f64,
            words: &[Said],
            summary: Option<&str>,
        ) -> Result<i64, String> {
            let text = minutes::document(kept.began, chrono_tz::UTC, seconds, words, summary);
            *self.text.lock().unwrap() = Some(text);
            Ok(1)
        }
        fn is_open(&self) -> bool {
            true
        }
        fn tell(&self, _: &View) {}
    }

    let data = std::env::var("PM_SPEECH_SMOKE_DATA").expect("set PM_SPEECH_SMOKE_DATA");
    let sidecar = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sidecar");
    let speech = crate::speech::Speech::new(sidecar.canonicalize().unwrap(), data.into());
    let pm = Arc::new(Real {
        speech: speech.clone(),
        text: Mutex::default(),
    });
    let dir = tempfile::tempdir().unwrap();
    let recorder = Recorder::default();
    let kept = Kept::new(Utc::now(), "A real one".into(), true, false, true).unwrap();
    let computer = std::env::var_os("PM_SPEECH_SMOKE_CALL").map(|_| || SystemSound::open(false));
    recorder
        .begin(dir.path(), kept, pm.clone(), Microphone::open, computer)
        .unwrap();
    println!("Recording");
    let seconds = std::env::var("PM_SPEECH_SMOKE_SECONDS");
    let seconds = seconds.map_or(20, |s| s.parse().unwrap());
    let began = Instant::now();
    let mut behind = 0.0_f64;
    while began.elapsed() < Duration::from_secs(seconds) {
        std::thread::sleep(Duration::from_millis(500));
        let view = recorder.view();
        // The model takes a moment to load.
        if view.seconds > 10.0 {
            behind = behind.max(view.behind);
        }
    }
    let stopped = Instant::now();
    recorder.stop();
    while !matches!(recorder.view().stage, Stage::Done | Stage::Stuck) {
        std::thread::sleep(Duration::from_millis(50));
    }
    let view = recorder.view();
    println!(
        "{:?} after Stop, at most {behind:.1} s behind",
        stopped.elapsed()
    );
    println!(
        "{view:?}\n{}",
        pm.text.lock().unwrap().clone().unwrap_or_default()
    );
    assert_eq!(view.stage, Stage::Done);
    assert!(view.document.is_some() && view.sound);
    let wav = dir.path().join("sound.wav");
    recorder.save_sound(&wav).unwrap();
    let kept = std::fs::metadata(wav).unwrap().len() as f64 / 2.0 / SECOND as f64;
    assert!(
        (kept - view.seconds).abs() < 0.1,
        "{kept} of {}",
        view.seconds
    );
    speech.end_everything();
}
