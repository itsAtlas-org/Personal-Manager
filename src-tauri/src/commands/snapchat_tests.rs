// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Chats becoming documents, with a stand-in for the editor's code, which needs PM's engine. Invented
//! people and words only.

use rusqlite::params;

use super::*;
use crate::snapchat::Friend;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// Keeps the texts, and a bare row for each document, which is all that is asked of the store.
struct Desk<'a> {
    state: &'a AppState,
    texts: Vec<(String, String)>,
    /// What is put at the end of a document that is there. `None` when it can't take any more.
    more: Option<Vec<String>>,
    fails_at: Option<usize>,
}

impl<'a> Desk<'a> {
    fn new(state: &'a AppState) -> Self {
        Self {
            state,
            texts: Vec::new(),
            more: Some(Vec::new()),
            fails_at: None,
        }
    }
}

impl Writer for Desk<'_> {
    fn create(&mut self, title: &str, text: &str) -> Result<String> {
        let n = self.texts.len();
        if self.fails_at == Some(n) {
            return Err(Error::Other("the engine stopped".into()));
        }
        let id = format!("doc:{}", uuid::Uuid::new_v4());
        self.state.conn()?.execute(
            "INSERT INTO documents(title, vault_path, content_hash, source_id) VALUES (?1, ?2, ?2, ?2)",
            params![title, id],
        )?;
        self.texts.push((title.into(), text.into()));
        Ok(id)
    }

    fn append(&mut self, _id: i64, more: &str) -> Result<bool> {
        Ok(match &mut self.more {
            Some(all) => {
                all.push(more.into());
                true
            }
            None => false,
        })
    }
}

fn export(days: &[&str]) -> Export {
    let messages: Vec<_> = days
        .iter()
        .map(|day| {
            serde_json::json!({"From": "zoe.example", "Media Type": "TEXT", "IsSender": false,
                "Created": format!("{day} 10:00:00 UTC"), "Content": format!("words of {day}")})
        })
        .collect();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("chat_history.json");
    let all = serde_json::json!({ "zoe.example": messages });
    std::fs::write(&path, all.to_string()).unwrap();
    let mut export = snapchat::read(&[path]).unwrap();
    export.friends.push(Friend {
        username: "zoe.example".into(),
        name: "Zoë Example".into(),
    });
    export
}

fn state() -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::for_tests(dir.path(), KEY);
    (dir, state)
}

fn fresh(state: &AppState, export: &Export) -> usize {
    let conn = state.conn().unwrap();
    preview(&conn, String::new(), export).unwrap().chats[0].fresh
}

#[test]
fn a_chat_becomes_a_document_and_a_later_export_only_adds_to_it() {
    let (_dir, state) = state();
    let mut desk = Desk::new(&state);
    let first = export(&["2026-01-30", "2026-01-31"]);
    assert_eq!(fresh(&state, &first), 2);
    assert_eq!(
        add_chat(&state, &first, 0, &mut desk).unwrap(),
        ChatDone::Added
    );
    let (title, text) = &desk.texts[0];
    assert_eq!(title, "Snapchat with zoe.example");
    assert!(text.starts_with("Messages that were saved"));
    assert!(text.contains("**Zoë Example** (10:00) words of 2026-01-30"));

    assert_eq!(fresh(&state, &first), 0);
    assert_eq!(
        add_chat(&state, &first, 0, &mut desk).unwrap(),
        ChatDone::NothingNew
    );

    let later = export(&["2026-01-30", "2026-01-31", "2026-02-01"]);
    assert_eq!(fresh(&state, &later), 1);
    assert_eq!(
        add_chat(&state, &later, 0, &mut desk).unwrap(),
        ChatDone::Continued
    );
    assert_eq!(desk.texts.len(), 1);
    assert_eq!(
        desk.more.as_ref().unwrap(),
        &["\n## 01-02-2026\n\n**Zoë Example** (10:00) words of 2026-02-01\n"]
    );
    assert_eq!(fresh(&state, &later), 0);
}

#[test]
fn a_full_document_is_followed_by_a_new_one_and_a_deleted_one_comes_in_again() {
    let (_dir, state) = state();
    let mut desk = Desk::new(&state);
    add_chat(&state, &export(&["2026-01-30"]), 0, &mut desk).unwrap();
    desk.more = None;
    let later = export(&["2026-01-30", "2026-01-31"]);
    assert_eq!(
        add_chat(&state, &later, 0, &mut desk).unwrap(),
        ChatDone::Added
    );
    assert!(!desk.texts[1].1.contains("2026-01-30"));
    assert!(desk.texts[1].1.contains("2026-01-31"));

    state
        .conn()
        .unwrap()
        .execute("DELETE FROM documents", [])
        .unwrap();
    assert_eq!(fresh(&state, &later), 2);
}

#[test]
fn a_long_chat_is_several_documents_and_a_failure_carries_on_where_it_stopped() {
    let (_dir, state) = state();
    let long = "x".repeat(DOCUMENT_BYTES * 2 / 3);
    let days = ["2026-01-29", "2026-01-30", "2026-01-31"];
    let messages: Vec<_> = days
        .iter()
        .map(|day| {
            serde_json::json!({"From": "zoe.example", "Media Type": "TEXT",
                "Created": format!("{day} 10:00:00 UTC"), "Content": format!("{day} {long}")})
        })
        .collect();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("chat_history.json");
    std::fs::write(
        &path,
        serde_json::json!({ "zoe.example": messages }).to_string(),
    )
    .unwrap();
    let export = snapchat::read(&[path]).unwrap();

    let mut desk = Desk::new(&state);
    desk.fails_at = Some(2);
    assert!(add_chat(&state, &export, 0, &mut desk).is_err());
    let titles: Vec<_> = desk.texts.iter().map(|(t, _)| t.as_str()).collect();
    assert_eq!(
        titles,
        [
            "Snapchat with zoe.example (1)",
            "Snapchat with zoe.example (2)"
        ]
    );
    assert_eq!(fresh(&state, &export), 1);

    desk.fails_at = None;
    desk.more = None;
    assert_eq!(
        add_chat(&state, &export, 0, &mut desk).unwrap(),
        ChatDone::Added
    );
    assert_eq!(desk.texts.len(), 3);
    assert!(desk.texts[2].1.contains("2026-01-31"));
    assert_eq!(fresh(&state, &export), 0);
}

#[test]
fn a_chat_asked_for_twice_at_once_becomes_one_document() {
    struct Slow<'a>(Desk<'a>);
    impl Writer for Slow<'_> {
        fn create(&mut self, title: &str, text: &str) -> Result<String> {
            std::thread::sleep(std::time::Duration::from_millis(100));
            self.0.create(title, text)
        }
        fn append(&mut self, id: i64, more: &str) -> Result<bool> {
            self.0.append(id, more)
        }
    }
    let (_dir, state) = state();
    let export = export(&["2026-01-30"]);
    std::thread::scope(|all| {
        for _ in 0..2 {
            all.spawn(|| add_chat(&state, &export, 0, &mut Slow(Desk::new(&state))).unwrap());
        }
    });
    let conn = state.conn().unwrap();
    let documents: i64 = conn
        .query_row("SELECT COUNT(*) FROM documents", [], |r| r.get(0))
        .unwrap();
    assert_eq!(documents, 1);
}
