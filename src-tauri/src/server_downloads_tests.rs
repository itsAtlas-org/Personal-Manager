// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::io::{BufRead, BufReader, Read, Write};
use std::sync::{Arc, Mutex};

use super::*;

const TAG: &str = "hf.co/example/Small-GGUF:Q4_K_M";

struct Fake {
    base_url: String,
    asked: Arc<Mutex<Vec<String>>>,
}

impl Fake {
    fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

/// A server on this computer. `answer` gets "GET /path body" and how often that was asked before, and gives the
/// status, the kind and the body.
fn fake(answer: fn(&str, usize) -> (u16, &'static str, String)) -> Fake {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = asked.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let log = log.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut first, mut length) = (String::new(), 0);
                reader.read_line(&mut first).unwrap();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
                        break;
                    }
                    if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = n.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let what = first.trim_end().trim_end_matches(" HTTP/1.1");
                let line = format!("{what} {}", String::from_utf8_lossy(&body));
                let line = line.trim_end().to_owned();
                let before = {
                    let mut log = log.lock().unwrap();
                    log.push(line.clone());
                    log.iter().filter(|l| **l == line).count() - 1
                };
                let (status, kind, body) = answer(&line, before);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
            });
        }
    });
    Fake { base_url, asked }
}

fn json_answer(body: &str) -> (u16, &'static str, String) {
    (200, "application/json", body.to_owned())
}

fn not_there() -> (u16, &'static str, String) {
    (404, "text/plain", "not found".to_owned())
}

/// llama-server b13665 without a model, word for word but for the model's name.
fn a_router(line: &str, _: usize) -> (u16, &'static str, String) {
    match line.split(' ').nth(1).unwrap() {
        "/props" => json_answer(r#"{"role":"router","max_instances":4,"models_autoload":true}"#),
        "/models" if line.contains("Gone") => (
            400,
            "application/json",
            r#"{"error":{"code":400,"message":"model 'example/Gone-GGUF:Q8_0' resolves no file to download","type":"invalid_request_error"}}"#.to_owned(),
        ),
        "/models" if line.contains("Coming") => (
            400,
            "application/json",
            r#"{"error":{"code":400,"message":"model 'example/Coming-GGUF:Q8_0' is already downloading","type":"invalid_request_error"}}"#.to_owned(),
        ),
        "/models" if line.starts_with("GET") => json_answer(
            r#"{"data":[{"id":"example/Coming-GGUF:Q8_0","status":{"value":"downloading"}}],"object":"list"}"#,
        ),
        "/models" | "/models/unload" => json_answer(r#"{"success":true}"#),
        "/models/sse" => (200, "text/event-stream", [
            r#"{"model":"somebody/Else-GGUF:Q8_0","event":"download_finished"}"#,
            r#"{"model":"example/Small-GGUF:Q4_K_M","event":"model_status","data":{"status":"downloading"}}"#,
            r#"{"model":"example/Small-GGUF:Q4_K_M","event":"download_progress","data":{"progress":{"https://a/mmproj.gguf":{"done":0,"total":0}}}}"#,
            r#"{"model":"example/Small-GGUF:Q4_K_M","event":"download_progress","data":{"progress":{"https://a/mmproj.gguf":{"done":20,"total":20},"https://a/small.gguf":{"done":30,"total":80}}}}"#,
            r#"{"model":"example/Small-GGUF:Q4_K_M","event":"download_progress","data":{"progress":{"https://a/small.gguf":{"done":60,"total":80}}}}"#,
            r#"{"model":"example/Small-GGUF:Q4_K_M","event":"download_finished"}"#,
            r#"{"model":"example/Coming-GGUF:Q8_0","event":"download_finished"}"#,
            r#"{"model":"*","event":"models_reload"}"#,
        ].map(|e| format!("data: {e}\n\n")).concat()),
        _ => not_there(),
    }
}

/// LM Studio 0.4, as its documentation has it.
fn an_lm_studio(line: &str, before: usize) -> (u16, &'static str, String) {
    match line.split(' ').nth(1).unwrap() {
        "/api/v1/models" => json_answer(r#"{"models":[]}"#),
        "/api/v1/models/download" if line.contains("Here") => {
            json_answer(r#"{"status":"already_downloaded"}"#)
        }
        "/api/v1/models/download" => json_answer(
            r#"{"job_id":"job_49","status":"downloading","total_size_bytes":100,"started_at":"2026-01-01T00:00:00Z"}"#,
        ),
        "/api/v1/models/download/status/job_49" => match before {
            0 => json_answer(
                r#"{"job_id":"job_49","status":"downloading","total_size_bytes":100,"downloaded_bytes":40}"#,
            ),
            1 => (500, "text/plain", "busy".to_owned()),
            _ => json_answer(
                r#"{"job_id":"job_49","status":"completed","total_size_bytes":100,"downloaded_bytes":100}"#,
            ),
        },
        _ => json_answer(r#"{"error":"Unexpected endpoint or method."}"#),
    }
}

async fn run(into: DownloadsInto, server: &Fake, tag: &str) -> (LocalResult<()>, Vec<String>) {
    let mut seen = Vec::new();
    let outcome = download(into, &server.base_url, tag, None, |p| {
        let bytes = |b: Option<u64>| b.map_or("?".to_owned(), |b| b.to_string());
        seen.push(format!(
            "{} {}/{}{}",
            p.status,
            bytes(p.completed_bytes),
            bytes(p.total_bytes),
            if p.done { " done" } else { "" }
        ));
    })
    .await;
    (outcome, seen)
}

#[tokio::test]
async fn a_server_is_asked_what_it_can_do() {
    let old_router: fn(&str, usize) -> (u16, &'static str, String) = |line, n| {
        if line.contains("sse") {
            not_there()
        } else {
            a_router(line, n)
        }
    };
    for (answer, can) in [
        (
            a_router as fn(&str, usize) -> _,
            Some(DownloadsInto::LlamaServer),
        ),
        (an_lm_studio, Some(DownloadsInto::LmStudio)),
        // One with a model, and one from before downloads.
        (
            |line, _| {
                if line.contains("props") {
                    json_answer(r#"{"total_slots":1}"#)
                } else {
                    not_there()
                }
            },
            None,
        ),
        (old_router, None),
        // LM Studio before 0.4.
        (
            |_, _| json_answer(r#"{"error":"Unexpected endpoint or method."}"#),
            None,
        ),
        (
            |line, _| {
                if line.contains("/api/tags") {
                    json_answer(r#"{"models":[]}"#)
                } else {
                    not_there()
                }
            },
            Some(DownloadsInto::Ollama),
        ),
    ] {
        let server = fake(answer);
        assert_eq!(downloads_into(&server.base_url, None).await, can);
    }
}

#[tokio::test]
async fn llama_server_fetches_it_and_says_how_far_it_is() {
    let server = fake(a_router);
    let (outcome, seen) = run(DownloadsInto::LlamaServer, &server, TAG).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    // Somebody else's download isn't this one, and a file that is done still counts.
    assert_eq!(
        seen,
        [
            "downloading ?/?",
            "downloading 0/?",
            "downloading 50/100",
            "downloading 80/100",
            "success ?/? done"
        ]
    );
    assert_eq!(
        server.asked(),
        [
            "GET /models/sse",
            r#"POST /models {"model":"example/Small-GGUF:Q4_K_M"}"#
        ]
    );
}

#[tokio::test]
async fn llama_servers_own_words_say_why_it_cant() {
    let server = fake(a_router);
    let gone = "hf.co/example/Gone-GGUF:Q8_0";
    let (outcome, _) = run(DownloadsInto::LlamaServer, &server, gone).await;
    assert_eq!(
        outcome.unwrap_err().detail,
        "model 'example/Gone-GGUF:Q8_0' resolves no file to download"
    );
}

#[tokio::test]
async fn one_that_llama_server_is_still_at_is_waited_for() {
    let server = fake(a_router);
    let coming = "hf.co/example/Coming-GGUF:Q8_0";
    let (outcome, seen) = run(DownloadsInto::LlamaServer, &server, coming).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert_eq!(seen, ["downloading ?/?", "success ?/? done"]);
}

#[tokio::test]
async fn stopping_reaches_only_a_server_that_can_be_stopped() {
    for (into, wanted) in [
        (DownloadsInto::LlamaServer, 1),
        (DownloadsInto::LmStudio, 0),
        (DownloadsInto::Ollama, 0),
    ] {
        let server = fake(a_router);
        stop(into, &server.base_url, TAG, None).await;
        let asked = server.asked();
        assert_eq!(asked.len(), wanted, "{asked:?}");
        assert!(asked.iter().all(|a| a.starts_with("POST /models/unload")));
    }
}

#[tokio::test]
async fn lm_studio_fetches_it_and_is_asked_how_far_it_is() {
    let server = fake(an_lm_studio);
    let (outcome, seen) = run(DownloadsInto::LmStudio, &server, TAG).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    // One answer that didn't come is no failure.
    assert_eq!(
        seen,
        [
            "downloading ?/100",
            "downloading 40/100",
            "success 100/100 done"
        ]
    );
    assert_eq!(
        server.asked()[0],
        r#"POST /api/v1/models/download {"model":"https://huggingface.co/example/Small-GGUF","quantization":"Q4_K_M"}"#
    );
}

#[tokio::test]
async fn what_lm_studio_already_has_is_done_at_once() {
    let server = fake(an_lm_studio);
    let here = "hf.co/example/Here-GGUF:Q8_0";
    let (outcome, seen) = run(DownloadsInto::LmStudio, &server, here).await;
    assert!(outcome.is_ok());
    assert_eq!(seen, ["success ?/? done"]);
}

#[tokio::test]
async fn only_a_file_on_hugging_face_is_asked_for() {
    let server = fake(a_router);
    for tag in [
        "gemma3:4b",
        "hf.co/example/Small-GGUF",
        "hf.co/one/two/three:Q8_0",
        "hf.co/../x:Q8_0?y",
    ] {
        for into in [DownloadsInto::LlamaServer, DownloadsInto::LmStudio] {
            assert!(run(into, &server, tag).await.0.is_err(), "{tag}");
        }
    }
    assert!(server.asked().is_empty());
}
