// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What goes to OpenAI and what comes back, against a made-up OpenAI on this computer.

use std::time::Duration;

use super::*;
use crate::error::{Billing, FailureClass};
use crate::speech::line::{Line, News};
use crate::speech::made_up::{self, http, next, next_event, once};

const KEY: &str = "sk-made-up-key-for-a-test";

async fn listen_at(url: &str, language: Option<&str>) -> Result<Line> {
    let call = call_at(&reqwest::Client::new(), url, KEY);
    Line::open_with(&LIVE, call, language).await
}

#[tokio::test]
async fn a_recording_goes_as_a_form_and_its_words_come_back_priced() {
    let answer = r#"{"text":"Buy milk.","usage":{"type":"duration","seconds":60}}"#;
    let (url, asked) = once(http("200 OK", answer));
    let done = transcribe_at(&url, KEY, b"RIFFsound", 59.0, Some("en"))
        .await
        .unwrap();
    assert_eq!(done.text, "Buy milk.");
    assert!((done.usage.cost.unwrap() - 0.0045).abs() < 1e-9);
    let asked = String::from_utf8_lossy(&asked.recv().unwrap()).into_owned();
    assert!(asked.contains(&format!("Bearer {KEY}")) || asked.contains("bearer"));
    for part in [
        "name=\"model\"\r\n\r\ngpt-transcribe\r\n",
        "name=\"languages[]\"\r\n\r\nen\r\n",
        "filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\nRIFFsound\r\n--",
    ] {
        assert!(asked.contains(part), "{part:?} in {asked}");
    }
}

#[tokio::test]
async fn a_refused_key_cost_nothing_and_isnt_repeated_back() {
    let body = r#"{"error":{"message":"Incorrect API key provided: sk-made*****test.","type":"invalid_request_error","code":"invalid_api_key"}}"#;
    let (url, _asked) = once(http("401 Unauthorized", body));
    let e = transcribe_at(&url, KEY, b"RIFF", 1.0, None)
        .await
        .err()
        .unwrap();
    let f = e.provider_failure().unwrap();
    assert_eq!(
        (f.class, f.billing),
        (FailureClass::KeyBad, Billing::Rejected)
    );
    assert!(!f.message.contains("sk-"), "{}", f.message);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_line_sends_sound_and_brings_words() {
    let (url, told) = made_up::line(vec![], |said| match said["type"].as_str().unwrap() {
        "input_audio_buffer.commit" => vec![
            json!({ "type": "session.updated" }),
            json!({ "type": "conversation.item.input_audio_transcription.delta", "item_id": "a", "delta": "Hi" }),
        ],
        _ => vec![],
    })
    .await;
    let line = listen_at(&url, Some("de")).await.unwrap();
    line.sound(&[1, -2]).unwrap();
    line.close_passage().unwrap();
    let hi = Event::More {
        id: "a".into(),
        text: "Hi".into(),
    };
    assert_eq!(next_event(&line), hi, "what doesn't matter was left out");

    let session = told.recv().unwrap();
    let input = &session["session"]["audio"]["input"];
    assert_eq!(session["session"]["type"], "transcription");
    assert_eq!(
        input["format"],
        json!({ "type": "audio/pcm", "rate": 24000 })
    );
    assert_eq!(input["transcription"]["model"], "gpt-live-transcribe");
    assert_eq!(input["transcription"]["languages"], json!(["de"]));
    assert!(input["turn_detection"].is_null() && input.get("turn_detection").is_some());
    let sound = told.recv().unwrap();
    assert_eq!(sound["type"], "input_audio_buffer.append");
    assert_eq!(sound["audio"], "AQD+/w==");
    assert_eq!(told.recv().unwrap()["type"], "input_audio_buffer.commit");
    // Dropping the line hangs up: nothing more comes at the other end.
    drop(line);
    assert!(told.recv_timeout(Duration::from_secs(5)).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failure_on_the_line_ends_it_in_words() {
    let (url, _told) = made_up::line(vec![], |_| {
        vec![json!({ "type": "error", "error": {
            "type": "insufficient_quota", "code": "insufficient_quota", "message": "You exceeded your quota",
        } })]
    })
    .await;
    let line = listen_at(&url, None).await.unwrap();
    let News::Over(e) = next(&line) else {
        panic!("it is over")
    };
    assert_eq!(e.provider_failure().unwrap().class, FailureClass::NoCredit);
}

#[tokio::test]
async fn a_key_that_isnt_allowed_is_told_before_any_sound() {
    let body =
        r#"{"error":{"message":"no","type":"invalid_request_error","code":"invalid_api_key"}}"#;
    let (url, asked) = once(http("401 Unauthorized", body));
    let e = listen_at(&url, None).await.err().unwrap();
    assert_eq!(e.provider_failure().unwrap().class, FailureClass::KeyBad);
    let asked = String::from_utf8_lossy(&asked.recv().unwrap()).to_lowercase();
    for header in [
        "upgrade: websocket",
        "sec-websocket-version: 13",
        "sec-websocket-key: ",
    ] {
        assert!(asked.contains(header), "{header} in {asked}");
    }
}

/// The key goes to OpenAI and nowhere else.
#[test]
fn both_addresses_are_openais() {
    for url in [FILES_ENDPOINT, LIVE_ENDPOINT] {
        assert!(url.starts_with("https://api.openai.com/v1/"));
    }
}

/// Each of OpenAI's messages about a passage, as `speech/cloud.rs` takes it.
#[test]
fn its_messages_are_read() {
    let item = "conversation.item.input_audio_transcription";
    let event = |message: Value| read(&message.to_string()).unwrap();
    let begun = json!({ "type": "input_audio_buffer.committed", "item_id": "a" });
    assert_eq!(event(begun), Some(Event::Begun { id: "a".into() }));
    let whole = event(json!({
        "type": format!("{item}.completed"), "item_id": "a", "transcript": "Call the bank.",
        "usage": { "type": "duration", "seconds": 3.0 },
    }));
    let is = Event::Whole {
        id: "a".into(),
        text: Some("Call the bank.".into()),
        seconds: 3.0,
        tokens: (None, None),
    };
    assert_eq!(whole, Some(is));
    let empty = json!({ "type": "error", "error": { "code": "input_audio_buffer_commit_empty" } });
    assert_eq!(event(empty), Some(Event::Empty));
    let failed = json!({ "type": format!("{item}.failed"), "error": { "code": "server_error" } });
    assert!(read(&failed.to_string()).is_err());
}
