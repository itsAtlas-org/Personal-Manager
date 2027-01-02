// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::io::{BufRead, BufReader, Read, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::*;

/// What the made-up model says, a word at a time.
pub(in super::super) const SAYS: [&str; 4] = ["Your", " computer", " says", " hello."];

/// A computer with a made-up model server.
#[derive(Clone)]
pub(in super::super) struct MadeUp {
    pub base_url: String,
    pub model: String,
    rt: Arc<LocalRuntime>,
    /// `<path> <model>` of every request.
    pub asked: Arc<Mutex<Vec<String>>>,
}

impl Lender for MadeUp {
    fn server(&self) -> Result<Server> {
        Ok(Server {
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            token: None,
        })
    }

    fn runtime(&self) -> &LocalRuntime {
        &self.rt
    }
}

/// A model server like Ollama's, whose list holds `model`. It waits `pause` before each word.
pub(in super::super) fn made_up(model: &str, handed_on: bool, pause: Duration) -> MadeUp {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let rt = LocalRuntime::default();
    rt.set_local_ai_on(true);
    let made_up = MadeUp {
        base_url: format!("http://{}", listener.local_addr().unwrap()),
        model: model.to_owned(),
        rt: Arc::new(rt),
        asked: Arc::default(),
    };
    let (asked, name) = (made_up.asked.clone(), model.to_owned());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let (asked, name) = (asked.clone(), name.clone());
            std::thread::spawn(move || {
                // Somebody who hangs up in the middle is no failure of the server's.
                let _ = one(stream.unwrap(), &asked, &name, handed_on, pause);
            });
        }
    });
    made_up
}

fn one(
    mut stream: std::net::TcpStream,
    asked: &Mutex<Vec<String>>,
    name: &str,
    handed_on: bool,
    pause: Duration,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let (mut first, mut length) = (String::new(), 0);
    reader.read_line(&mut first)?;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" {
            break;
        }
        if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = n.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body)?;
    let body: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    let path = first.split(' ').nth(1).unwrap_or_default();
    let model = body["model"].as_str().unwrap_or_default();
    asked.lock().unwrap().push(format!("{path} {model}"));
    let whole = |text: String| {
        let size = text.len();
        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n{text}")
    };
    if path != CHAT {
        let text = match path {
            "/api/version" => r#"{"version":"0.33.0"}"#.to_owned(),
            "/api/tags" => {
                let mut row = serde_json::json!({ "name": name, "model": name });
                if handed_on {
                    row["remote_host"] = "https://example.com".into();
                    row["remote_model"] = "big".into();
                }
                serde_json::json!({ "models": [row] }).to_string()
            }
            _ => r#"{"models":[],"data":[]}"#.to_owned(),
        };
        return stream.write_all(whole(text).as_bytes());
    }
    if body["stream"] != true {
        let says = SAYS.concat();
        let text = serde_json::json!({ "choices": [{ "message": { "content": says } }] });
        return stream.write_all(whole(text.to_string()).as_bytes());
    }
    stream.write_all(
        b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
    )?;
    for word in SAYS {
        std::thread::sleep(pause);
        let piece = serde_json::json!({ "choices": [{ "delta": { "content": word } }] });
        stream.write_all(format!("data: {piece}\n\n").as_bytes())?;
    }
    stream.write_all(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n")?;
    stream.write_all(b"data: [DONE]\n\n")
}

pub(in super::super) fn chat(model: &str, stream: bool) -> String {
    let said = [serde_json::json!({ "role": "user", "content": "Hello" })];
    serde_json::json!({ "model": model, "messages": said, "stream": stream }).to_string()
}

/// Ask, and wait for all of it: the status, the text, and whether it was whole.
async fn ask(computer: &MadeUp, path: &str, body: Option<String>) -> (u16, String, bool) {
    let (out, mut says) = mpsc::channel(4);
    let mut lending = Lending::new(out);
    lending.ask(computer, 7, path.to_owned(), body);
    let (mut status, mut text) = (0, Vec::new());
    while let Some(word) = says.recv().await {
        match word {
            Word::Answer {
                id: 7, status: s, ..
            } => status = s,
            Word::Piece { id: 7, bytes } => text.extend(STANDARD.decode(bytes).unwrap()),
            Word::End { id: 7, whole } => return (status, String::from_utf8(text).unwrap(), whole),
            other => panic!("{other:?}"),
        }
    }
    unreachable!("there is always an end")
}

pub(in super::super) fn store(dir: &tempfile::TempDir) -> Connection {
    db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap()
}

#[test]
fn a_word_of_a_newer_pm_is_passed_over() {
    let word = Word::read(br#"{"say":"sings","id":3}"#);
    assert_eq!(word, Word::Unknown);
    assert_eq!(Word::read(b"what"), Word::Unknown);
    let ask = Word::Ask {
        id: 3,
        path: "/v1/models".into(),
        body: None,
    };
    assert_eq!(Word::read(&ask.bytes()), ask);
}

#[test]
fn only_a_model_that_runs_here_is_lent() {
    let dir = tempfile::tempdir().unwrap();
    let conn = store(&dir);
    let set = |key, value| db::set_setting(&conn, key, value).unwrap();
    assert_eq!(model(&conn).unwrap(), None, "nothing is set up");
    set(llm_gateway::LOCAL_BASE_URL_KEY, "http://127.0.0.1:11434");
    set(llm_gateway::local_model_keys(Role::Chat).0, "small:4b");
    db::set_bool(&conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, true).unwrap();
    assert_eq!(model(&conn).unwrap().as_deref(), Some("small:4b"));
    // The assistant's own goes first, unless it runs in somebody's cloud.
    let own = llm_gateway::local_model_keys(Role::Assistant).0;
    set(own, "big:120b-cloud");
    assert_eq!(model(&conn).unwrap().as_deref(), Some("small:4b"));
    set(own, "good:30b");
    assert_eq!(model(&conn).unwrap().as_deref(), Some("good:30b"));
    db::set_bool(&conn, LENDS, false).unwrap();
    assert_eq!(model(&conn).unwrap(), None, "the person said no");
    db::set_bool(&conn, LENDS, true).unwrap();
    db::set_bool(&conn, crate::local_ai_switch::LOCAL_AI_ENABLED_KEY, false).unwrap();
    assert_eq!(model(&conn).unwrap(), None, "Local AI is off");
}

#[tokio::test]
async fn an_answer_comes_as_it_is_written() {
    let computer = made_up("good:30b", false, Duration::ZERO);
    let (status, text, whole) = ask(&computer, CHAT, Some(chat("good:30b", true))).await;
    assert!(status == 200 && whole);
    assert!(
        text.contains(" hello.") && text.ends_with("[DONE]\n\n"),
        "{text}"
    );
    let (status, text, whole) = ask(&computer, "/api/version", None).await;
    assert!(status == 200 && whole && text.contains("0.33.0"), "{text}");
}

#[tokio::test]
async fn a_phone_can_only_ask_the_model_it_was_lent() {
    let computer = made_up("good:30b", false, Duration::ZERO);
    for (path, body) in [
        (CHAT, Some(chat("other:7b", false))),
        (CHAT, Some("{".into())),
        (
            "/api/generate",
            Some(r#"{"model":"good:30b","keep_alive":0}"#.into()),
        ),
        ("/api/pull", Some(r#"{"model":"good:30b"}"#.into())),
        ("/api/delete", None),
        ("/v1/models?x=1", None),
        ("/../etc", None),
    ] {
        let (status, _, _) = ask(&computer, path, body).await;
        assert_eq!(status, 404, "{path}");
    }
    assert!(computer.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_model_that_hands_its_questions_on_isnt_asked() {
    let computer = made_up("looks-local", true, Duration::ZERO);
    let (status, text, _) = ask(&computer, CHAT, Some(chat("looks-local", false))).await;
    assert_eq!(status, 502);
    assert!(text.contains("hands its questions on"), "{text}");
    assert!(!computer
        .asked
        .lock()
        .unwrap()
        .iter()
        .any(|a| a.starts_with(CHAT)));
}

#[tokio::test]
async fn without_its_server_the_phone_is_told_so() {
    let mut computer = made_up("good:30b", false, Duration::ZERO);
    let nobody = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    computer.base_url = format!("http://{}", nobody.local_addr().unwrap());
    drop(nobody);
    let (status, text, whole) = ask(&computer, CHAT, Some(chat("good:30b", false))).await;
    assert!(status == 502 && whole);
    assert_eq!(text, "The model server on your computer isn't running.");
}

#[tokio::test]
async fn what_nobody_waits_for_ends_and_the_next_has_its_turn() {
    let computer = made_up("good:30b", false, Duration::from_secs(60));
    let (out, mut says) = mpsc::channel(4);
    let mut lending = Lending::new(out);
    lending.ask(&computer, 1, CHAT.into(), Some(chat("good:30b", true)));
    let began = says.recv().await;
    assert!(
        matches!(began, Some(Word::Answer { id: 1, .. })),
        "{began:?}"
    );
    lending.forget(1);
    lending.ask(&computer, 2, CHAT.into(), Some(chat("good:30b", false)));
    let next = tokio::time::timeout(Duration::from_secs(5), says.recv()).await;
    assert!(
        matches!(next, Ok(Some(Word::Answer { id: 2, .. }))),
        "{next:?}"
    );
}

#[tokio::test]
async fn switching_local_ai_off_ends_an_answer() {
    let computer = made_up("good:30b", false, Duration::from_secs(60));
    let (out, mut says) = mpsc::channel(4);
    let mut lending = Lending::new(out);
    lending.ask(&computer, 1, CHAT.into(), Some(chat("good:30b", true)));
    says.recv().await.unwrap();
    computer.rt.set_local_ai_on(false);
    let end = tokio::time::timeout(Duration::from_secs(5), says.recv()).await;
    assert_eq!(
        end.unwrap(),
        Some(Word::End {
            id: 1,
            whole: false
        })
    );
}

pub(in super::super) fn switch_off(computer: &MadeUp) {
    computer.rt.set_local_ai_on(false);
}
