// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM asks Notion, against a server on this computer that answers what the test wants.

use std::collections::VecDeque;

use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;

const KEY: &str = "a-made-up-key-for-the-test";

fn id(n: u8) -> PageId {
    PageId::read(&format!("{n:032x}")).unwrap()
}

fn every_question() -> Vec<Ask> {
    let from = || Some("cursor".to_string());
    vec![
        Ask::Me,
        Ask::Search { from: from() },
        Ask::Page(id(1)),
        Ask::Property {
            page: id(1),
            property: "a/../b".into(),
            from: from(),
        },
        Ask::Inside {
            block: id(1),
            from: from(),
        },
        Ask::Block(id(1)),
        Ask::Database(id(1)),
        Ask::DataSource(id(1)),
        Ask::Rows {
            source: id(1),
            since: Some("2026-01-01T00:00:00.000Z".into()),
            from: from(),
        },
    ]
}

/// The rule of this connection: nothing PM can ask changes anything at Notion. A new question is named here,
/// and one that isn't a reading belongs in another type.
#[test]
fn pm_can_only_read() {
    for ask in every_question() {
        // Without an arm of its own a new question doesn't compile.
        match ask {
            Ask::Me
            | Ask::Search { .. }
            | Ask::Page(_)
            | Ask::Property { .. }
            | Ask::Inside { .. } => {}
            Ask::Block(_) | Ask::Database(_) | Ask::DataSource(_) | Ask::Rows { .. } => {}
        }
        let (method, path, _, body) = ask.request();
        let searches = path == "/v1/search"
            || (path.starts_with("/v1/data_sources/") && path.ends_with("/query"));
        assert_eq!(
            method,
            if searches { Method::POST } else { Method::GET },
            "{path}"
        );
        assert_eq!(body.is_some(), searches, "{path}");
    }
    let source = include_str!("api.rs");
    for other in ["PATCH", "PUT", "DELETE"] {
        assert!(!source.contains(&format!("Method::{other}")), "{other}");
    }
    assert_eq!(source.matches("Method::POST").count(), 1);
    for call in [".post(", ".put(", ".patch(", ".delete("] {
        assert!(!source.contains(call), "{call}");
    }
}

#[test]
fn a_name_out_of_a_page_stays_one_step_of_the_address() {
    let (_, path, ..) = Ask::Property {
        page: id(1),
        property: "a/../b?c#d".into(),
        from: None,
    }
    .request();
    assert!(
        path.ends_with("/properties/a%2F%2E%2E%2Fb%3Fc%23d"),
        "{path}"
    );
    let (_, path, ..) = Ask::Property {
        page: id(1),
        property: "%3AUPp".into(),
        from: None,
    }
    .request();
    assert!(path.ends_with("/properties/%3AUPp"), "{path}");
}

/// A server that gives the answers in turn, and what it was asked.
async fn notion(answers: &[(&str, &str, &str)]) -> (String, Arc<Mutex<Vec<String>>>) {
    let mut answers: VecDeque<String> = answers
        .iter()
        .map(|(status, more, body)| {
            format!(
                "HTTP/1.1 {status}\r\nConnection: close\r\n{more}Content-Length: {}\r\n\r\n{body}",
                body.len()
            )
        })
        .collect();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let home = format!("http://{}", listener.local_addr().unwrap());
    let heard = Arc::new(Mutex::new(Vec::new()));
    let hears = heard.clone();
    tokio::spawn(async move {
        while let Some(answer) = answers.pop_front() {
            let (mut line, _) = listener.accept().await.unwrap();
            let mut all = Vec::new();
            let mut piece = [0; 4096];
            loop {
                let n = line.read(&mut piece).await.unwrap();
                all.extend_from_slice(&piece[..n]);
                let text = String::from_utf8_lossy(&all).to_string();
                let Some((head, body)) = text.split_once("\r\n\r\n") else {
                    continue;
                };
                let long = head.to_lowercase();
                let long = long
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: ")?.parse().ok());
                if n == 0 || body.len() >= long.unwrap_or(0) {
                    hears.lock().unwrap().push(text);
                    break;
                }
            }
            line.write_all(answer.as_bytes()).await.unwrap();
        }
    });
    (home, heard)
}

#[tokio::test]
async fn a_question_carries_the_key_and_the_version() {
    let (home, heard) = notion(&[("200 OK", "", r#"{"object":"user"}"#)]).await;
    let client = Client::at(&home, KEY);
    client.ask(&Ask::Search { from: None }).await.unwrap();
    let heard = heard.lock().unwrap()[0].to_lowercase();
    assert!(heard.starts_with("post /v1/search http/1.1"), "{heard}");
    assert!(heard.contains(&format!("authorization: bearer {KEY}")));
    assert!(heard.contains(&format!("notion-version: {VERSION}")));
}

#[tokio::test]
async fn pm_waits_when_notion_is_busy_and_asks_again() {
    let (home, heard) = notion(&[
        (
            "429 Too Many Requests",
            "Retry-After: 3\r\n",
            r#"{"code":"rate_limited"}"#,
        ),
        ("529 Busy", "", r#"{"code":"service_overload"}"#),
        ("503 Unavailable", "", "not json"),
        ("200 OK", "", r#"{"object":"list"}"#),
    ])
    .await;
    let client = Client::at(&home, KEY);
    assert_eq!(client.ask(&Ask::Me).await.unwrap()["object"], "list");
    assert_eq!(heard.lock().unwrap().len(), 4);
}

#[tokio::test]
async fn what_notion_refuses_is_said_in_pms_words() {
    for (status, code, ends) in [
        ("401 Unauthorized", "unauthorized", true),
        ("403 Forbidden", "restricted_resource", false),
        ("404 Not Found", "object_not_found", false),
        ("400 Bad Request", "validation_error", false),
        ("429 Too Many Requests", "public_api_request_blocked", false),
    ] {
        let said = format!(r#"{{"code":"{code}","message":"SAID-BY-NOTION {KEY}"}}"#);
        let (home, _) = notion(&[(status, "", &said)]).await;
        let fault = Client::at(&home, KEY).ask(&Ask::Me).await.unwrap_err();
        assert_eq!(fault.ends_it(), ends, "{status}");
        let words = format!("{fault:?} {}", fault.words());
        for secret in [KEY, "SAID-BY-NOTION", "127.0.0.1"] {
            assert!(!words.contains(secret), "{words}");
        }
    }
}

#[tokio::test]
async fn nobody_there_is_no_connection() {
    let client = Client::at("http://127.0.0.1:1", KEY);
    let fault = client.ask(&Ask::Me).await.unwrap_err();
    assert!(matches!(fault, Fault::Unreachable));
}

#[tokio::test]
async fn stop_ends_a_wait() {
    let (home, _) = notion(&[("429 Too Many Requests", "Retry-After: 60\r\n", "{}")]).await;
    let mut client = Client::at(&home, KEY);
    client.second = Duration::from_secs(1);
    let stop = client.stop.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        stop.press();
    });
    let fault = client.ask(&Ask::Me).await.unwrap_err();
    assert!(matches!(fault, Fault::Stopped));
}

#[test]
fn pm_stays_under_what_notion_allows_in_any_minute() {
    let pace = Pace::new();
    let mut now = Instant::now();
    let mut asked = Vec::new();
    while asked.len() < 600 {
        match pace.take(now) {
            None => asked.push(now),
            Some(wait) => now += wait,
        }
    }
    for (i, at) in asked.iter().enumerate() {
        let within = asked[i..]
            .iter()
            .take_while(|t| t.duration_since(*at) < Duration::from_secs(60));
        assert!(within.count() <= 180);
    }
}

#[tokio::test]
async fn a_file_is_only_fetched_from_the_public_internet() {
    struct Never;
    impl Sink for Never {
        fn take(&mut self, _: &[u8]) -> crate::error::Result<bool> {
            panic!("nothing may come")
        }
        fn again(&mut self) -> crate::error::Result<()> {
            Ok(())
        }
    }
    let (home, heard) = notion(&[("200 OK", "", "secret")]).await;
    for url in [
        home.clone(),
        home.replace("http:", "https:"),
        "https://169.254.169.254/latest".into(),
        "https://[::1]/x".into(),
        "file:///etc/passwd".into(),
        "nothing".into(),
    ] {
        let stop = Stop::default();
        assert!(fetch_file(&url, &mut Never, &stop).await.is_err(), "{url}");
    }
    assert!(heard.lock().unwrap().is_empty());
}

#[test]
fn a_key_is_one_long_word() {
    use super::super::run::parse_key;
    let key = format!("  {}\n", "k".repeat(50));
    assert_eq!(parse_key(&key).unwrap().expose(), "k".repeat(50));
    for no in [
        "",
        "short",
        &format!("{} {}", "k".repeat(30), "k".repeat(30)),
        &"é".repeat(40),
    ] {
        assert!(parse_key(no).is_err(), "{no}");
    }
}
