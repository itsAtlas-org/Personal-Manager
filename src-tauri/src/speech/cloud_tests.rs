// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is sent, when, and what is made of the answers, with a made-up company in place of a real one.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde_json::json;

use super::*;

fn talk(seconds: f64) -> Vec<i16> {
    (0..(seconds * SAMPLE_RATE as f64) as usize)
        .map(|i| (3000.0 * (i as f64 * 0.2).sin()) as i16)
        .collect()
}

fn quiet(seconds: f64) -> Vec<i16> {
    vec![5; (seconds * SAMPLE_RATE as f64) as usize]
}

/// Says how long each file was, in whole seconds, and keeps them.
fn company() -> (Send1, Arc<Mutex<Vec<Vec<u8>>>>) {
    let files = Arc::new(Mutex::new(Vec::new()));
    let kept = files.clone();
    let send: Send1 = Arc::new(move |wav, seconds| {
        kept.lock().unwrap().push(wav);
        Box::pin(async move { Ok(format!(" {seconds:.0} seconds ")) })
    });
    (send, files)
}

fn feed(to: &mut Pieces, sound: &[i16]) -> Vec<Passage> {
    sound
        .chunks(SAMPLE_RATE)
        .flat_map(|s| to.hear(s).unwrap().done)
        .collect()
}

#[test]
fn what_is_said_goes_out_once_when_the_user_stops() {
    let (send, files) = company();
    let mut pieces = Pieces::with(send);
    assert!(feed(&mut pieces, &quiet(1.0)).is_empty());
    assert!(feed(&mut pieces, &talk(3.0)).is_empty());
    assert!(pieces.speaking());
    assert!(
        files.lock().unwrap().is_empty(),
        "nothing leaves before that"
    );
    let heard = pieces.finish().unwrap();
    assert_eq!(heard.done.len(), 1);
    assert_eq!(heard.done[0].text, "4 seconds");
    assert_eq!(files.lock().unwrap().len(), 1);
}

#[test]
fn silence_is_never_sent() {
    let (send, files) = company();
    let mut pieces = Pieces::with(send);
    feed(&mut pieces, &quiet(700.0));
    assert_eq!(pieces.finish().unwrap(), Heard::default());
    assert!(files.lock().unwrap().is_empty());
    assert!(!pieces.speaking());
}

/// A meeting is cut where somebody pauses, nothing is left out, and the times are those of the whole.
#[test]
fn a_long_recording_is_cut_at_a_pause() {
    let (send, files) = company();
    let mut pieces = Pieces::with(send);
    let mut done = feed(&mut pieces, &quiet(1.0));
    for _ in 0..5 {
        done.extend(feed(&mut pieces, &talk(50.0)));
        done.extend(feed(&mut pieces, &quiet(1.0)));
    }
    done.extend(pieces.finish().unwrap().done);
    assert_eq!(done.len(), 2, "{done:?}");
    assert_eq!(done[0].start, 0.0);
    assert_eq!(done[0].end, done[1].start);
    assert_eq!(done[1].end, 256.0);
    let sent: usize = files
        .lock()
        .unwrap()
        .iter()
        .map(|f| (f.len() - 44) / 2)
        .sum();
    assert_eq!(sent, 256 * SAMPLE_RATE);
}

#[test]
fn somebody_who_never_pauses_is_cut_all_the_same() {
    let (send, _files) = company();
    let mut pieces = Pieces::with(send);
    let mut done = feed(&mut pieces, &quiet(1.0));
    done.extend(feed(&mut pieces, &talk(650.0)));
    done.extend(pieces.finish().unwrap().done);
    assert_eq!(done.len(), 3);
}

/// The second answer may come first. The words stay in the order they were said.
#[test]
fn answers_are_told_in_the_order_of_the_words() {
    let count = Arc::new(Mutex::new(0));
    let send: Send1 = Arc::new(move |_, _| {
        let mut n = count.lock().unwrap();
        *n += 1;
        let n = *n;
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(if n == 1 { 200 } else { 1 })).await;
            Ok(format!("piece {n}"))
        })
    });
    let mut pieces = Pieces::with(send);
    let mut done = feed(&mut pieces, &quiet(1.0));
    done.extend(feed(&mut pieces, &talk(310.0)));
    done.extend(pieces.finish().unwrap().done);
    let words: Vec<_> = done.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(words, ["piece 1", "piece 2"]);
}

#[test]
fn a_refusal_ends_it_with_why() {
    let send: Send1 = Arc::new(|_, _| Box::pin(async { Err(Trouble::Other("no credit".into())) }));
    let mut pieces = Pieces::with(send);
    feed(&mut pieces, &quiet(1.0));
    feed(&mut pieces, &talk(2.0));
    assert_eq!(pieces.finish(), Err(Trouble::Other("no credit".into())));
}

/// The middle one of three fails: the words of the others are told, and only its sound is kept.
#[test]
fn a_piece_that_fails_takes_no_other_with_it() {
    let count = Arc::new(Mutex::new(0));
    let all_sent = Arc::new(AtomicBool::new(false));
    let wait = all_sent.clone();
    let send: Send1 = Arc::new(move |_, _| {
        let mut n = count.lock().unwrap();
        *n += 1;
        let wait = wait.clone();
        let answer = match *n {
            2 => Err(Trouble::Other("busy".into())),
            n => Ok(format!("piece {n}")),
        };
        Box::pin(async move {
            while !wait.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            answer
        })
    });
    let mut pieces = Pieces::with(send);
    feed(&mut pieces, &quiet(1.0));
    assert!(feed(&mut pieces, &talk(650.0)).is_empty());
    all_sent.store(true, Ordering::SeqCst);
    let done = pieces.finish().unwrap().done;
    let words: Vec<_> = done.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(words, ["piece 1", "piece 3"]);
    assert_eq!(pieces.trouble(), Some(Trouble::Other("busy".into())));
    assert_eq!(pieces.trouble(), None);
    assert_eq!(pieces.unsent().len(), MOST);
    assert!(pieces.unsent().is_empty());
}

/// The user changed their mind in the middle of it: nothing more goes there.
#[test]
fn a_company_that_is_no_longer_the_choice_gets_nothing() {
    let way = Way {
        by: CloudProvider::OpenRouter,
        key: "no-key".into(),
        model: "a/model".into(),
        language: None,
        still: Arc::new(|| false),
    };
    let mut pieces = Pieces::new(way, Arc::new(|_| panic!("nothing was bought")));
    feed(&mut pieces, &quiet(1.0));
    feed(&mut pieces, &talk(2.0));
    let why = pieces.finish().unwrap_err().to_string();
    assert_eq!(why, "PM no longer sends your voice to OpenRouter.");
    assert_eq!(pieces.unsent().len(), 3 * SAMPLE_RATE);
}

#[test]
fn what_was_not_sent_is_all_that_is_left() {
    let send: Send1 = Arc::new(|_, _| Box::pin(async { Err(Trouble::Other("no".into())) }));
    let mut pieces = Pieces::with(send);
    let sound = [quiet(1.0), talk(2.0)].concat();
    feed(&mut pieces, &sound);
    assert!(pieces.finish().is_err());
    assert_eq!(pieces.unsent(), sound);
}

#[test]
fn a_wav_file_is_one() {
    let sound = talk(0.5);
    let file = wav(&sound);
    assert_eq!(super::super::trial::read_wav(&file), Some(sound));
}

/// Only what surely cost nothing is asked again.
#[test]
fn a_request_that_may_have_cost_something_is_never_sent_twice() {
    let or = CloudProvider::OpenRouter;
    let after =
        |class, status: u16| Error::provider(or, class, "why".into()).with_response_status(status);
    assert!(may_ask_again(&after(FailureClass::Busy, 503)));
    assert!(may_ask_again(&after(FailureClass::RateLimited, 429)));
    assert!(!may_ask_again(&after(FailureClass::Busy, 500)));
    assert!(!may_ask_again(&after(FailureClass::KeyBad, 401)));
    assert!(!may_ask_again(&after(FailureClass::NoCredit, 402)));
    assert!(!may_ask_again(&Error::provider(
        or,
        FailureClass::Other,
        "a timeout".into()
    )));
}

#[test]
fn a_failure_is_said_to_somebody_who_was_speaking() {
    let or = CloudProvider::OpenRouter;
    let offline = Error::refused_before_send(or, FailureClass::Other, "error sending".into());
    assert_eq!(
        said(or, &offline).to_string(),
        "PM couldn't reach OpenRouter. Check your internet connection."
    );
    let limit = Error::refused_before_send(or, FailureClass::LimitReached, "The limit.".into());
    assert_eq!(said(or, &limit).to_string(), "The limit.");
    // The user can choose another model only with OpenRouter.
    let gone = |by| {
        said(
            by,
            &Error::provider(by, FailureClass::ModelGone, "404".into()),
        )
    };
    assert!(gone(or).to_string().contains("Choose another one"));
    assert!(gone(CloudProvider::OpenAi)
        .to_string()
        .contains("platform.openai.com"));
}

#[test]
fn a_word_pm_does_not_know_is_this_computer() {
    assert_eq!(By::from_setting(None), By::Here);
    assert_eq!(By::from_setting(Some("elsewhere")), By::Here);
    for by in [By::Here, By::OpenRouter, By::OpenAi] {
        assert_eq!(By::from_setting(Some(by.as_str())), by);
        assert_eq!(serde_json::to_value(by).unwrap(), by.as_str());
    }
}

/// OpenAI says why before it hangs up, and PM finds the line closed only when it says something.
#[test]
fn a_line_that_was_closed_says_why() {
    let (line, tell) = Line::broken();
    let mut live = Live::on(line, Arc::new(|_| {}));
    tell.send(News::Event(delta("a", "Call"))).unwrap();
    tell.send(News::Over(crate::openai_direct::stream_error(
        &json!({ "code": "invalid_api_key", "message": "Incorrect API key provided" }),
    )))
    .unwrap();
    let why = live.hear(&talk(1.0)).unwrap_err().to_string();
    assert!(why.contains("doesn't accept your key"), "{why}");
}

// ---- Live -----------------------------------------------------------------------------------------

const ITEM: &str = "conversation.item.input_audio_transcription";

fn delta(id: &str, text: &str) -> Value {
    json!({ "type": format!("{ITEM}.delta"), "item_id": id, "delta": text })
}

fn completed(id: &str, text: &str, seconds: f64) -> Value {
    json!({
        "type": format!("{ITEM}.completed"), "item_id": id, "transcript": text,
        "usage": { "type": "duration", "seconds": seconds },
    })
}

#[test]
fn live_words_grow_and_are_done_in_order() {
    let mut told = Told::default();
    told.take(&delta("a", "Call the"));
    told.take(&delta("a", " bank"));
    assert_eq!(told.heard(1.0), Heard::saying("Call the bank"));
    told.open = 2;
    told.take(&json!({ "type": "input_audio_buffer.committed", "item_id": "a" }));
    told.take(&delta("b", "Then"));
    assert_eq!(told.heard(1.0).text, "Call the bank Then");
    // The second is done first, and waits for the first.
    told.take(&completed("b", "Then eat.", 2.0));
    assert!(told.heard(2.0).done.is_empty());
    told.take(&completed("a", "Call the bank.", 3.0));
    let heard = told.heard(3.0);
    let done: Vec<_> = heard.done.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(done, ["Call the bank.", "Then eat."]);
    assert_eq!((heard.text.as_str(), told.open), ("", 0));
    assert_eq!(told.seconds, 5.0);
}

#[test]
fn an_empty_passage_is_not_waited_for() {
    let mut told = Told {
        open: 1,
        ..Told::default()
    };
    told.take(&json!({ "type": "error", "error": { "code": "input_audio_buffer_commit_empty" } }));
    assert_eq!(told.open, 0);
}
