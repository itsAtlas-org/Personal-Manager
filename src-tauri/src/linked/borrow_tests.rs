// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::sync::Mutex;

use super::super::lend::{
    tests::{chat, made_up, MadeUp, SAYS},
    Lending,
};
use super::*;

/// The two devices without the connection between them.
#[derive(Default)]
struct Both {
    computer: Mutex<Option<MadeUp>>,
    comes: std::sync::atomic::AtomicBool,
}

impl Way for Both {
    fn ask(&self, asked: Asked) -> std::result::Result<(), Asked> {
        let Some(computer) = self.computer.lock().unwrap().clone() else {
            return Err(asked);
        };
        tokio::spawn(async move {
            let (out, mut says) = mpsc::channel(4);
            let mut lending = Lending::new(out);
            lending.ask(&computer, 1, asked.path, asked.body);
            loop {
                let word = tokio::select! {
                    word = says.recv() => word.unwrap(),
                    // As the link finds out that nobody waits.
                    () = asked.back.closed() => return,
                };
                let over = matches!(word, Word::End { .. });
                let _ = asked.back.send(word);
                if over {
                    return;
                }
            }
        });
        Ok(())
    }

    fn may_come(&self) -> bool {
        self.comes.load(std::sync::atomic::Ordering::Relaxed)
    }

    fn token_is(&self, said: &str) -> bool {
        said == "ours"
    }
}

async fn phone() -> (String, Arc<Both>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let both = Arc::new(Both::default());
    tokio::spawn(serve(listener, both.clone()));
    (address, both)
}

fn client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}

async fn post(address: &str, body: String) -> reqwest::Response {
    let url = format!("{address}/v1/chat/completions");
    let req = client().post(url).bearer_auth("ours").body(body);
    req.send().await.unwrap()
}

#[tokio::test]
async fn the_computers_answer_reaches_the_phone_as_it_is_written() {
    let (address, both) = phone().await;
    let computer = made_up("good:30b", false, Duration::from_millis(40));
    *both.computer.lock().unwrap() = Some(computer);
    let mut answer = post(&address, chat("good:30b", true)).await;
    assert_eq!(answer.status(), 200);
    assert_eq!(answer.headers()["content-type"], "text/event-stream");
    let (mut text, mut pieces) = (String::new(), 0);
    while let Some(piece) = answer.chunk().await.unwrap() {
        text.push_str(std::str::from_utf8(&piece).unwrap());
        pieces += 1;
    }
    assert!(pieces > 1, "it didn't wait for the end");
    for word in SAYS {
        assert!(text.contains(word), "{text}");
    }
    let whole = post(&address, chat("good:30b", false)).await.text().await;
    assert!(whole.unwrap().contains(&SAYS.concat()));
}

#[tokio::test]
async fn another_app_on_the_phone_gets_nothing() {
    let (address, both) = phone().await;
    let computer = made_up("good:30b", false, Duration::ZERO);
    *both.computer.lock().unwrap() = Some(computer.clone());
    for token in ["", "our", "theirs"] {
        let url = format!("{address}/api/tags");
        let req = client().get(url).bearer_auth(token);
        assert_eq!(req.send().await.unwrap().status(), 401, "{token}");
    }
    assert!(computer.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_question_waits_a_moment_for_the_computer() {
    let (address, both) = phone().await;
    let now = std::sync::atomic::Ordering::Relaxed;
    both.comes.store(true, now);
    let comes = both.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(600)).await;
        let computer = made_up("good:30b", false, Duration::ZERO);
        *comes.computer.lock().unwrap() = Some(computer);
    });
    let answer = post(&address, chat("good:30b", false)).await;
    assert_eq!(answer.status(), 200);
    *both.computer.lock().unwrap() = None;
    let url = format!("{address}/api/version");
    let none = client().get(url).bearer_auth("ours").send().await.unwrap();
    assert_eq!(
        none.status(),
        502,
        "looking whether anybody is there doesn't wait"
    );
    both.comes.store(false, now);
    let began = std::time::Instant::now();
    let none = post(&address, chat("good:30b", false)).await;
    assert_eq!(none.status(), 502);
    assert_eq!(none.text().await.unwrap(), AWAY);
    assert!(began.elapsed() < Duration::from_secs(2));
}

#[tokio::test]
async fn a_broken_connection_isnt_a_whole_answer() {
    let (address, both) = phone().await;
    let computer = made_up("good:30b", false, Duration::from_millis(300));
    *both.computer.lock().unwrap() = Some(computer.clone());
    let mut answer = post(&address, chat("good:30b", true)).await;
    answer.chunk().await.unwrap();
    super::super::lend::tests::switch_off(&computer);
    let rest = loop {
        match answer.chunk().await {
            Ok(Some(_)) => {}
            other => break other,
        }
    };
    assert!(rest.is_err(), "{rest:?}");
}

#[test]
fn the_computers_model_is_the_assistants() {
    let dir = tempfile::tempdir().unwrap();
    let conn = super::super::lend::tests::store(&dir);
    assert!(take_model(&conn, "good:30b").unwrap());
    assert!(!take_model(&conn, "good:30b").unwrap());
    assert!(take_model(&conn, "better:30b").unwrap());
    let key = llm_gateway::local_model_keys(Role::Assistant).0;
    let has = db::get_setting(&conn, key).unwrap();
    assert_eq!(has.as_deref(), Some("better:30b"));
}
