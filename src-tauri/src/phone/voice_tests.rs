// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

/// What was written down with which note, by each test under names of its own.
static KEPT: Mutex<Vec<(String, Whose)>> = Mutex::new(Vec::new());

fn takes() -> &'static Takes {
    Box::leak(Box::new(Takes::new(|note, whose| {
        KEPT.lock().unwrap().push((note.to_owned(), whose));
    })))
}

fn kept(note: &str) -> Vec<Whose> {
    let kept = KEPT.lock().unwrap();
    kept.iter()
        .filter(|(one, _)| one == note)
        .map(|(_, whose)| *whose)
        .collect()
}

/// It says `whose` of a recording once that is there.
fn says(
    whose: Option<Whose>,
) -> impl FnOnce(Receiver<Sound>, &dyn Fn(bool)) -> Option<Whose> + Send + 'static {
    move |sound, clearly| {
        sound.recv().ok()?;
        clearly(whose == Some(Whose::Other));
        whose
    }
}

#[test]
fn a_note_is_told_whichever_comes_first() {
    let takes = takes();
    // Its words are kept before the voice is judged.
    let take = takes.begin(says(Some(Whose::Mine)));
    takes.hears(take, &[1; 1600]);
    takes.is_in(take, "first");
    assert!(kept("first").is_empty());
    takes.ends(take, true);
    takes.all_told();
    assert_eq!(kept("first"), [Whose::Mine]);

    // And after that.
    let take = takes.begin(says(Some(Whose::Other)));
    takes.ends(take, true);
    takes.is_over(take);
    takes.is_in(take, "second");
    assert_eq!(kept("second"), [Whose::Other]);
    // A second note can't come by the same voice.
    takes.is_in(take, "third");
    assert!(kept("third").is_empty());
}

#[test]
fn what_is_thrown_away_or_breaks_says_nothing_and_holds_nobody_up() {
    let takes = takes();
    let thrown = takes.begin(says(Some(Whose::Mine)));
    takes.is_in(thrown, "thrown");
    takes.ends(thrown, false);
    takes.all_told();

    // Another recording begins before this one is over.
    let left = takes.begin(says(Some(Whose::Mine)));
    takes.is_in(left, "left");
    let next = takes.begin(says(None));
    takes.all_told();
    // What comes late belongs to none.
    takes.hears(left, &[1; 1600]);
    takes.ends(left, true);

    takes.is_in(next, "unjudged");
    takes.ends(next, true);
    takes.all_told();

    let broken = takes.begin(|sound, _| {
        let _ = sound.recv();
        panic!("as it should");
    });
    takes.is_in(broken, "broken");
    takes.ends(broken, true);
    takes.all_told();
    assert_eq!(takes.is_clearly_other(broken), None);
    for note in ["thrown", "left", "unjudged", "broken"] {
        assert!(kept(note).is_empty(), "{note}");
    }
}

#[test]
fn the_open_pm_hears_early_whether_it_is_somebody_else() {
    static GOES_ON: AtomicUsize = AtomicUsize::new(0);
    let takes = takes();
    let take = takes.begin(|sound, clearly| {
        sound.recv().ok()?;
        clearly(true);
        while GOES_ON.load(Ordering::SeqCst) == 0 {
            std::thread::sleep(Duration::from_millis(1));
        }
        Some(Whose::Other)
    });
    takes.ends(take, true);
    assert_eq!(takes.is_clearly_other(take), Some(true));
    takes.is_in(take, "early");
    assert!(kept("early").is_empty());
    GOES_ON.store(1, Ordering::SeqCst);
    takes.all_told();
    assert_eq!(kept("early"), [Whose::Other]);
    assert_eq!(takes.is_clearly_other(99), None, "there was none");
}

#[test]
fn a_recording_is_put_together_and_has_an_end() {
    let mut sound = Sound::default();
    sound.add(&[0, 16_384]);
    sound.add(&[-32_768]);
    assert_eq!(*sound.whole(), [0.0, 0.5, -1.0]);
    assert!(!sound.cut);
    for _ in 0..LONGEST / 1600 {
        sound.add(&[0; 1600]);
    }
    assert!(sound.cut && sound.samples <= LONGEST);
}

#[test]
fn a_word_of_a_newer_pm_is_not_sure() {
    let read = |word: &str| serde_json::from_str::<Whose>(word).unwrap();
    for whose in [
        Whose::Mine,
        Whose::Other,
        Whose::Mixed,
        Whose::Short,
        Whose::Unsure,
    ] {
        assert_eq!(read(&serde_json::to_string(&whose).unwrap()), whose);
    }
    assert_eq!(read("\"sung\""), Whose::Unsure);
}

/// With the model itself, which isn't in the repository: `PM_VOICE_CHECK_MODEL=<the .onnx file>`. Without it
/// there is nothing to do here.
#[test]
fn it_is_sure_of_one_voice_only_and_all_along() {
    let Some(file) = std::env::var_os("PM_VOICE_CHECK_MODEL") else {
        return;
    };
    let ear = Ear::open(std::fs::read(file).unwrap()).unwrap();
    /// How high a voice is, where its overtones are loud, and how wide that is.
    type Voice = (f32, [f32; 2], f32);
    const ONE: Voice = (100.0, [500.0, 500.0], 200.0);
    const OTHER: Voice = (260.0, [900.0, 3_000.0], 80.0);
    let hum = |(pitch, [vowel, above], wide): Voice, seconds: f32| -> Vec<i16> {
        let whole = (seconds * SAMPLE_RATE as f32) as usize;
        (0..whole)
            .map(|at| {
                let t = at as f32 / SAMPLE_RATE as f32;
                // A word about three times a second, with the quiet between them.
                let word = (t * 3.0 * std::f32::consts::PI).sin().abs().max(0.001);
                let vowel = vowel * (1.0 + 0.6 * (t * 3.0 * std::f32::consts::TAU).sin());
                let near = |high: f32, to: f32| 1.0 / (1.0 + ((high - to) / wide).powi(2));
                let tones = (1..60)
                    .map(|tone| pitch * tone as f32)
                    .take_while(|high| *high < 7_000.0);
                let sound = tones.map(|high| {
                    let loud = near(high, vowel) + 0.7 * near(high, above);
                    loud * (std::f32::consts::TAU * high * t).sin()
                });
                (1_000.0 * word * sound.sum::<f32>()) as i16
            })
            .collect()
    };
    let sound = |parts: &[(Voice, f32)]| {
        let mut sound = Sound::default();
        // A room before and after it.
        sound.add(&[1; 8_000]);
        for (voice, seconds) in parts {
            sound.add(&hum(*voice, *seconds));
        }
        sound.add(&[1; 8_000]);
        sound
    };
    let read = (0..pm_voiceprint::SENTENCES).map(|one| {
        let sentence = sound(&[(ONE, 4.0 + one as f32 / 4.0)]).whole();
        ear.voice(&sentence).unwrap().unwrap().0
    });
    let mine = Profile::of(read.collect(), 1).unwrap();
    let whose = |parts: &[(Voice, f32)]| {
        let (early, sure) = (Mutex::new(None), Mutex::new(None));
        let clearly = |other| *early.lock().unwrap() = Some(other);
        let surely = |_, seconds| *sure.lock().unwrap() = Some(seconds);
        let whose = judge(&ear, &mine, &sound(parts), clearly, surely).unwrap();
        assert_eq!(early.into_inner().unwrap(), Some(whose == Whose::Other));
        // Only the person's own voice is ever handed on to learn from.
        let sure: Option<f32> = sure.into_inner().unwrap();
        assert_eq!(sure.is_some(), whose == Whose::Mine);
        whose
    };
    assert_eq!(whose(&[(ONE, 6.0)]), Whose::Mine);
    assert_eq!(whose(&[(OTHER, 6.0)]), Whose::Other);
    assert_eq!(whose(&[(ONE, 1.0)]), Whose::Short);
    assert_eq!(whose(&[(ONE, 12.0), (OTHER, 3.5)]), Whose::Mixed);
    assert_eq!(whose(&[]), Whose::Short);
}
