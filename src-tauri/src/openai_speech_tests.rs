// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What goes to OpenAI and what comes back, against a made-up OpenAI on this computer.

use std::io::{Read, Write};
use std::time::Duration;

use super::*;
use crate::error::Billing;

const KEY: &str = "sk-made-up-key-for-a-test";

/// Answer one request with `reply`, and give back all that was asked.
fn once(reply: String) -> (String, std::sync::mpsc::Receiver<Vec<u8>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", listener.local_addr().unwrap());
    let (give, take) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (mut sock, _) = listener.accept().unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(300)))
            .unwrap();
        let (mut seen, mut buf) = (Vec::new(), [0; 4096]);
        while let Ok(n) = sock.read(&mut buf) {
            if n == 0 {
                break;
            }
            seen.extend_from_slice(&buf[..n]);
        }
        sock.write_all(reply.as_bytes()).unwrap();
        give.send(seen).unwrap();
    });
    (url, take)
}

fn http(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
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

/// A made-up OpenAI: writes down what it is told, and answers each closed passage.
async fn live_server(
    answer: impl Fn(&Value) -> Vec<Value> + Send + 'static,
) -> (String, std::sync::mpsc::Receiver<Value>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1/realtime", listener.local_addr().unwrap());
    let (give, take) = std::sync::mpsc::channel();
    tokio::spawn(async move {
        let (sock, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(sock).await.unwrap();
        while let Some(Ok(message)) = socket.next().await {
            let Message::Text(text) = message else { break };
            let told: Value = serde_json::from_str(&text).unwrap();
            for reply in answer(&told) {
                socket.send(Message::text(reply.to_string())).await.unwrap();
            }
            let _ = give.send(told);
        }
    });
    (url, take)
}

fn next(line: &Line) -> News {
    line.news.recv_timeout(Duration::from_secs(5)).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_line_sends_sound_and_brings_words() {
    let (url, told) = live_server(|said| match said["type"].as_str().unwrap() {
        "input_audio_buffer.commit" => vec![
            json!({ "type": "session.updated" }),
            json!({ "type": "conversation.item.input_audio_transcription.delta", "item_id": "a", "delta": "Hi" }),
        ],
        _ => vec![],
    })
    .await;
    let line = listen_at(&url, KEY, Some("de")).await.unwrap();
    line.sound(&[1, -2]).unwrap();
    line.close_passage().unwrap();
    let News::Event(event) = next(&line) else {
        panic!("an event")
    };
    assert_eq!(event["delta"], "Hi", "what doesn't matter was left out");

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
    let (url, _told) = live_server(|_| {
        vec![json!({ "type": "error", "error": {
            "type": "insufficient_quota", "code": "insufficient_quota", "message": "You exceeded your quota",
        } })]
    })
    .await;
    let line = listen_at(&url, KEY, None).await.unwrap();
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
    let e = listen_at(&url, KEY, None).await.err().unwrap();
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
