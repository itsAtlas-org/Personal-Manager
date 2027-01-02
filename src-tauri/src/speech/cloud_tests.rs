// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is sent, when, and what is made of the answers, with a made-up company in place of a real one.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

use super::*;

fn talk(seconds: f64) -> Vec<i16> {
    (0..(seconds * SAMPLE_RATE as f64) as usize)
        .map(|i| (3000.0 * (i as f64 * 0.2).sin()) as i16)
        .collect()
}

fn quiet(seconds: f64) -> Vec<i16> {
    vec![5; (seconds * SAMPLE_RATE as f64) as usize]
}

fn answer(text: &str) -> Answer {
    Answer {
        text: text.into(),
        words: Vec::new(),
    }
}

/// Says how long each file was, in whole seconds, and keeps them.
fn company() -> (Send1, Arc<Mutex<Vec<Vec<u8>>>>) {
    let files = Arc::new(Mutex::new(Vec::new()));
    let kept = files.clone();
    let send: Send1 = Arc::new(move |wav, seconds| {
        kept.lock().unwrap().push(wav);
        Box::pin(async move { Ok(answer(&format!(" {seconds:.0} seconds "))) })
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

/// When somebody asks who said which words, each has a time: the company's, or a guess in short pieces.
#[test]
fn the_words_of_a_meeting_have_times() {
    let timed = |send| Pieces {
        timed: true,
        ..Pieces::with(send)
    };
    let (send, _files) = company();
    let mut pieces = timed(send).in_short();
    let mut done = Vec::new();
    for _ in 0..3 {
        done.extend(feed(
            &mut pieces,
            &[quiet(1.0), talk(18.0), quiet(1.0)].concat(),
        ));
    }
    done.extend(pieces.finish().unwrap().done);
    assert_eq!(done.len(), 3, "{done:?}");
    let words = &done[1].words;
    assert_eq!(done[1].text, "20 seconds");
    assert_eq!(
        (words[0].0.as_str(), words[1].0.as_str()),
        ("20", " seconds")
    );
    assert!(
        words[0].1 >= 21.0 && words[1].1 > words[0].1 + 2.0,
        "{words:?}"
    );

    let send: Send1 = Arc::new(|_, _| {
        Box::pin(async {
            Ok(Answer {
                text: "One two.".into(),
                words: vec![Word("One".into(), 0.5), Word(" two.".into(), 1.5)],
            })
        })
    });
    let mut pieces = timed(send);
    let mut done = feed(
        &mut pieces,
        &[quiet(1.0), talk(119.0), quiet(1.0), talk(3.0)].concat(),
    );
    done.extend(pieces.finish().unwrap().done);
    assert_eq!(
        done[1].words,
        [Word("One".into(), 121.5), Word(" two.".into(), 122.5)]
    );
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
            Ok(answer(&format!("piece {n}")))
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
        let its = match *n {
            2 => Err(Trouble::Other("busy".into())),
            n => Ok(answer(&format!("piece {n}"))),
        };
        Box::pin(async move {
            while !wait.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            its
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
    assert_eq!(gone(CloudProvider::ElevenLabs).to_string(), "404");
}

#[test]
fn a_word_pm_does_not_know_is_this_computer() {
    assert_eq!(By::from_setting(None), By::Here);
    assert_eq!(By::from_setting(Some("elsewhere")), By::Here);
    for by in [By::Here, By::OpenRouter, By::OpenAi, By::ElevenLabs] {
        assert_eq!(By::from_setting(Some(by.as_str())), by);
        assert_eq!(serde_json::to_value(by).unwrap(), by.as_str());
    }
}

/// OpenAI says why before it hangs up, and PM finds the line closed only when it says something.
#[test]
fn a_line_that_was_closed_says_why() {
    let (line, tell) = Line::broken(&openai_speech::LIVE);
    let mut live = Live::on(line, Arc::new(|_| {}));
    tell.send(News::Event(more("a", "Call"))).unwrap();
    let refused = Error::provider(CloudProvider::OpenAi, FailureClass::KeyBad, "401".into());
    tell.send(News::Over(refused)).unwrap();
    let why = live.hear(&talk(1.0)).unwrap_err().to_string();
    assert!(why.contains("doesn't accept your key"), "{why}");
}

// ---- Live -----------------------------------------------------------------------------------------

fn more(id: &str, text: &str) -> Event {
    Event::More {
        id: id.into(),
        text: text.into(),
    }
}

fn whole(id: &str, text: &str, seconds: f64) -> Event {
    Event::Whole {
        id: id.into(),
        text: Some(text.into()),
        seconds,
        tokens: (None, None),
    }
}

fn texts(heard: &Heard) -> Vec<&str> {
    heard.done.iter().map(|p| p.text.as_str()).collect()
}

#[test]
fn live_words_grow_and_are_done_in_order() {
    let mut told = Told::default();
    told.take(more("a", "Call the"));
    told.take(more("a", " bank"));
    assert_eq!(told.heard(1.0), Heard::saying("Call the bank"));
    told.open = 2;
    told.take(Event::Begun { id: "a".into() });
    told.take(more("b", "Then"));
    assert_eq!(told.heard(1.0).text, "Call the bank Then");
    // The second is done first, and waits for the first.
    told.take(whole("b", "Then eat.", 2.0));
    assert!(told.heard(2.0).done.is_empty());
    told.take(whole("a", "Call the bank.", 3.0));
    let heard = told.heard(3.0);
    assert_eq!(texts(&heard), ["Call the bank.", "Then eat."]);
    assert_eq!((heard.text.as_str(), told.open), ("", 0));
    assert_eq!(told.seconds, 5.0);
}

/// ElevenLabs says all the words again each time, and has no names for its passages.
#[test]
fn live_words_that_are_said_anew_take_the_place_of_the_old_ones() {
    let so_far = |text: &str| Event::SoFar {
        id: String::new(),
        text: text.into(),
    };
    let mut told = Told::default();
    told.take(so_far("Call the bang"));
    told.take(so_far("Call the bank and"));
    assert_eq!(told.heard(1.0), Heard::saying("Call the bank and"));
    // The next passage has begun before anybody looked.
    told.take(whole("", "Call the bank.", 0.0));
    told.take(so_far("Then"));
    let heard = told.heard(2.0);
    assert_eq!(texts(&heard), ["Call the bank."]);
    assert_eq!(heard.text, "Then");
}

#[test]
fn an_empty_passage_is_not_waited_for() {
    let mut told = Told::default();
    told.close(1.0);
    told.take(Event::Empty);
    assert_eq!(told.open, 0);
    told.close(2.0);
    told.take(whole("a", "After it.", 0.0));
    assert_eq!(
        times(&told.heard(9.0)),
        [(0.0, 2.0)],
        "its sound goes along"
    );
}

fn times(heard: &Heard) -> Vec<(f64, f64)> {
    heard.done.iter().map(|p| (p.start, p.end)).collect()
}

/// The words of a passage come a moment after it was said, and so may those of two at once.
#[test]
fn a_passage_lasts_from_the_end_of_the_last_one_to_where_it_was_closed() {
    let mut told = Told::default();
    told.close(3.0);
    told.close(5.0);
    told.take(Event::Begun { id: "a".into() });
    told.take(Event::Begun { id: "b".into() });
    told.take(whole("b", "Second.", 0.0));
    told.take(whole("a", "First.", 0.0));
    assert_eq!(times(&told.heard(6.5)), [(0.0, 3.0), (3.0, 5.0)]);
    // One with nothing in it has its time all the same, and one that the company ended goes to the last sound.
    told.close(7.0);
    told.take(whole("c", " ", 0.0));
    told.take(whole("d", "Third.", 0.0));
    assert_eq!(times(&told.heard(8.0)), [(7.0, 8.0)]);
    // The second of three was empty.
    for at in [9.0, 10.0, 11.0] {
        told.close(at);
    }
    told.take(Event::Begun { id: "e".into() });
    told.take(Event::Empty);
    told.take(whole("e", "Fourth.", 0.0));
    told.take(whole("f", "Fifth.", 0.0));
    assert_eq!(times(&told.heard(12.0)), [(8.0, 9.0), (9.0, 11.0)]);
}

/// A made-up ElevenLabs hears a whole dictation: sound goes out as it comes, a pause closes a passage, the
/// last words come after the microphone is closed, and what it cost is booked once.
#[test]
fn a_whole_dictation_over_a_line() {
    let served = tauri::async_runtime::block_on(super::super::made_up::line(
        vec![json!({ "message_type": "session_started" })],
        |said| {
            if said["commit"] == true {
                vec![json!({ "message_type": "committed_transcript", "text": "Call the bank." })]
            } else {
                vec![]
            }
        },
    ));
    let (url, told) = served;
    let protocol = &elevenlabs_speech::LIVE;
    let call = reqwest::Client::new().get(url);
    let line = tauri::async_runtime::block_on(Line::open_with(protocol, call, None)).unwrap();
    let bills = Arc::new(Mutex::new(Vec::new()));
    let kept = bills.clone();
    let mut live = Live::on(
        line,
        Arc::new(move |bill: Bill| kept.lock().unwrap().push(bill)),
    );
    let mut done = Vec::new();
    for sound in [talk(1.0), quiet(1.5), talk(1.0)] {
        for piece in sound.chunks(SAMPLE_RATE / 10) {
            done.append(&mut live.hear(piece).unwrap().done);
        }
    }
    done.append(&mut live.finish().unwrap().done);
    assert_eq!(done.len(), 2, "one at the pause and one at the end");
    let [one, two] = [&done[0], &done[1]];
    assert!((one.start, two.end) == (0.0, 3.5) && one.end == two.start);
    assert!((2.1..2.5).contains(&one.end), "{}", one.end);
    drop(live);
    let bills = bills.lock().unwrap();
    assert_eq!(bills.len(), 1);
    assert_eq!(bills[0].model, "scribe_v3_live");
    let cost = bills[0].usage.cost.unwrap();
    assert!((cost - 3.5 * 0.22 / 3600.0).abs() < 1e-9, "{cost}");
    let told: Vec<_> = told.try_iter().collect();
    assert_eq!(told.iter().filter(|t| t["commit"] == true).count(), 2);
    assert_eq!(told.len(), 37, "35 tenths of a second and two ends");
}

/// After how many tenths of a second each passage was closed.
fn ends(protocol: &'static Protocol, sound: &[i16]) -> Vec<usize> {
    let (line, mut sent) = Line::to_nobody(protocol);
    let mut live = Live::on(line, Arc::new(|_| {}));
    let close = (protocol.close)().to_string();
    let mut ends = Vec::new();
    for (tenth, piece) in sound.chunks(SAMPLE_RATE / 10).enumerate() {
        live.hear(piece).unwrap();
        while let Ok(said) = sent.try_recv() {
            if said == close {
                ends.push(tenth + 1);
            }
        }
    }
    ends
}

/// Somebody who talks on is cut before the company does it by itself, and between two words if it can be.
#[test]
fn a_passage_without_a_pause_ends_at_a_gap_or_all_the_same() {
    let elevenlabs = &elevenlabs_speech::LIVE;
    assert_eq!(ends(elevenlabs, &talk(70.0)), [300, 600]);
    assert_eq!(ends(&openai_speech::LIVE, &talk(70.0)), [650]);
    // A gap is no reason to stop before that.
    let gap = quiet(0.5);
    let sound = [talk(10.0), gap.clone(), talk(15.5), gap, talk(10.0)].concat();
    assert_eq!(ends(elevenlabs, &sound), [262]);
}

/// A line to a made-up ElevenLabs, which gives the first passage's end the first of `answers`, and so on.
fn elevenlabs(answers: [Vec<Value>; 2]) -> Live {
    let ended = AtomicUsize::new(0);
    let (url, _) = tauri::async_runtime::block_on(super::super::made_up::line(
        vec![json!({ "message_type": "session_started" })],
        move |said| {
            if said["commit"] != true {
                return vec![];
            }
            let nth = ended.fetch_add(1, Ordering::SeqCst);
            answers.get(nth).cloned().unwrap_or_default()
        },
    ));
    let call = reqwest::Client::new().get(url);
    let line = Line::open_with(&elevenlabs_speech::LIVE, call, None);
    let line = tauri::async_runtime::block_on(line).unwrap();
    Live::on(line, Arc::new(|_| {}))
}

/// ElevenLabs hangs up over a passage with too little in it to be one. In the middle that ends it. At the end
/// every word is there, and nothing went wrong.
#[test]
fn a_line_that_ends_over_an_empty_passage_has_lost_nothing() {
    let words = json!({ "message_type": "committed_transcript", "text": "Call the bank." });
    let too_short = json!({ "message_type": "commit_throttled", "error": "too short" });
    let hangs_up = vec![too_short, Value::Null];
    let said = [talk(1.0), quiet(2.0)].concat();

    let mut live = elevenlabs([vec![words], hangs_up.clone()]);
    let mut done = Vec::new();
    for piece in said.chunks(SAMPLE_RATE / 10) {
        done.append(&mut live.hear(piece).unwrap().done);
    }
    done.append(&mut live.finish().unwrap().done);
    assert_eq!(done.len(), 1);
    assert_eq!(done[0].text, "Call the bank.");

    let mut live = elevenlabs([hangs_up, vec![]]);
    let why = said
        .chunks(SAMPLE_RATE / 10)
        .chain(std::iter::repeat_n(&said[..1], 1000))
        .find_map(|piece| {
            std::thread::sleep(Duration::from_millis(5));
            live.hear(piece).err()
        });
    let why = why.expect("the line is over").to_string();
    assert!(why.contains("broke off"), "{why}");
}
