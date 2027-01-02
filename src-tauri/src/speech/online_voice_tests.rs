// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What goes to a company that reads aloud and what comes back, against a made-up one on this computer.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::*;
use crate::speech::cloud::Bill;
use crate::speech::made_up::{http, once};
use crate::speech::tone::Tone;

/// Somebody at OpenRouter, the bills that were booked, and whether they are still the user's choice.
fn ann() -> (Online, Arc<Mutex<Vec<Bill>>>, Arc<AtomicBool>) {
    let booked = Arc::<Mutex<Vec<Bill>>>::default();
    let chosen = Arc::new(AtomicBool::new(true));
    let (book, still) = (booked.clone(), chosen.clone());
    let ann = Online {
        by: CloudProvider::OpenRouter,
        key: "made-up-key".into(),
        voice: CloudVoice::default(),
        speed: 1.0,
        own: "en".into(),
        still: Arc::new(move || still.load(Ordering::SeqCst)),
        book: Arc::new(move |bill| book.lock().unwrap().push(bill)),
        so_far: String::new(),
    };
    (ann, booked, chosen)
}

#[test]
fn nothing_goes_to_a_company_that_is_no_longer_chosen() {
    let (mut ann, booked, chosen) = ann();
    chosen.store(false, Ordering::SeqCst);
    let (sound, _, mut out) = Out::scripted();
    let why = ann
        .say(&["Your mail from the bank.".into()], &mut out)
        .unwrap_err();
    assert_eq!(
        why.to_string(),
        "PM no longer sends what it says to OpenRouter."
    );
    assert!(sound().is_empty() && booked.lock().unwrap().is_empty());
}

#[test]
fn what_has_no_word_in_it_is_not_sent() {
    let (mut ann, booked, _) = ann();
    let (sound, _, mut out) = Out::scripted();
    ann.say(&["…".into()], &mut out).unwrap();
    assert!(sound().is_empty() && booked.lock().unwrap().is_empty());
}

/// The tone is written back into the words only for a model that takes it, and nothing else in brackets is
/// one. A model that doesn't would read both out.
#[test]
fn only_a_model_that_takes_a_tone_is_told_one() {
    let sentence = |text: &str, tone| Sentence {
        text: text.into(),
        tone,
    };
    let sentences = [
        sentence("Good morning.", Some(Tone::Warm)),
        sentence("…", Some(Tone::Calm)),
        sentence("[laughs] Call the bank is due today.", None),
    ];
    let (mut ann, ..) = ann();
    ann.so_far = "There is [one]. ".into();
    let (text, before, language) = ann.next(&sentences);
    assert_eq!(text, "Good morning. [laughs] Call the bank is due today.");
    assert_eq!(
        (before.as_str(), language.as_str()),
        ("There is [one]. ", "en")
    );

    ann.voice.model = "elevenlabs/eleven-v4-turbo".into();
    ann.so_far = "There is [one]. ".into();
    let (text, before, _) = ann.next(&sentences);
    assert_eq!(
        text,
        "[warm] Good morning. (laughs) Call the bank is due today."
    );
    assert_eq!(before, "There is (one). ");
}

async fn coming(body: &str) -> Coming {
    let (url, _asked) = once(http("200 OK", body));
    Coming {
        response: crate::speech::line::HTTP.get(url).send().await.unwrap(),
        rate: 100,
        channels: 1,
    }
}

#[tokio::test]
async fn the_sound_is_heard_in_its_order_with_a_pause_after_it() {
    let (ann, ..) = ann();
    let (sound, hush, mut out) = Out::scripted();
    // Less than what is waited for at first is heard too.
    ann.pass_on(coming("\0\x40").await, &mut out).await.unwrap();
    let pause = vec![0.0; (PAUSE * 100.0) as usize];
    assert_eq!(sound(), [(100, [vec![0.5], pause].concat())]);

    hush.store(true, Ordering::SeqCst);
    let long = "\0\x40".repeat(1_000);
    ann.pass_on(coming(&long).await, &mut out).await.unwrap();
    assert!(sound().is_empty(), "nobody wants to hear it");
}

#[test]
fn bytes_cut_anywhere_are_the_same_sound() {
    let sound: Vec<u8> = [0i16, 16_384, -32_768, 8_192]
        .iter()
        .flat_map(|s| s.to_le_bytes())
        .collect();
    for cut in 1..=sound.len() {
        let (mut one, mut two) = (Vec::new(), Vec::new());
        let (mut mono, mut stereo) = (Samples::new(1), Samples::new(2));
        for piece in sound.chunks(cut) {
            mono.take(piece, &mut one);
            stereo.take(piece, &mut two);
        }
        assert_eq!(one, [0.0, 0.5, -1.0, 0.25], "{cut}");
        assert_eq!(two, [0.25, -0.375], "{cut}");
    }
}

#[test]
fn only_plain_sound_is_played_and_at_its_own_speed() {
    assert_eq!(plain_sound("audio/pcm"), Some((24_000, 1)));
    assert_eq!(
        plain_sound("audio/pcm;rate=44100;channels=2"),
        Some((44_100, 2))
    );
    assert_eq!(plain_sound("audio/pcm; rate=\"16000\""), Some((16_000, 1)));
    for odd in [
        "audio/mpeg",
        "application/json",
        "",
        "audio/pcm;rate=0",
        "audio/pcm;rate=fast",
        "audio/pcm;channels=99",
    ] {
        assert_eq!(plain_sound(odd), None, "{odd}");
    }
}
