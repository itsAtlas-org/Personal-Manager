// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

fn a_store() -> (tempfile::TempDir, AppState) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::for_tests(dir.path(), &"00".repeat(32));
    (dir, state)
}

fn one(epoch: u64, chat: i64) -> Looking {
    Looking {
        id: 0,
        epoch,
        question: "q".into(),
        words: None,
        both: false,
        shown: true,
        asked_at: Utc::now(),
        chat,
        fresh: true,
        stop: Arc::new(Notify::new()),
        failed: None,
    }
}

#[test]
fn a_few_at_once_and_only_those_of_the_open_vault() {
    let lookups = Lookups::default();
    let ids: Vec<u64> = (0..MOST)
        .map(|n| {
            lookups.check_room(1).unwrap();
            lookups.add(one(1, n as i64)).id
        })
        .collect();
    assert!(lookups.check_room(1).is_err());
    assert!(lookups.again(ids[0], 1).is_none(), "it still runs");

    // One that failed stays to be seen, and makes room.
    lookups.fail(ids[0], "no network".into());
    lookups.check_room(1).unwrap();
    let shown = lookups.shown(1);
    assert_eq!(shown.len(), MOST);
    assert_eq!(shown[0].failed.as_deref(), Some("no network"));
    assert!(lookups.is_in(0, 1));
    assert_eq!(lookups.again(ids[0], 1).unwrap().chat, 0);
    assert!(lookups.shown(1)[0].failed.is_none());

    assert!(lookups.take(ids[1], 1).is_some());
    assert!(lookups.take(ids[1], 1).is_none());

    // Another vault has the same numbers.
    assert!(lookups.shown(2).is_empty() && lookups.take(ids[0], 2).is_none());
    lookups.check_room(2).unwrap();
    lookups.add(one(2, 0));
    assert!(lookups.shown(1).is_empty());
}

/// Nothing is searched for without a press, but the person's own line where they let PM decide.
#[test]
fn what_may_go_without_a_press() {
    for (pressed, written, auto, may) in [
        (true, false, false, true),
        (true, true, false, true),
        (false, false, true, true),
        (false, false, false, false),
        (false, true, true, false),
    ] {
        assert_eq!(may_go(pressed, written, auto), may);
    }
}

fn an_answer(state: &AppState, question: &str, both: bool) -> i64 {
    let conn = state.conn().unwrap();
    let chat = lookup::start(&conn, question).unwrap();
    for role in ["user", "assistant"] {
        conn.execute(
            "INSERT INTO messages(conversation_id, role, content) VALUES (?1, ?2, 'x')",
            rusqlite::params![chat, role],
        )
        .unwrap();
    }
    let web = FromWeb {
        chat,
        message: conn.last_insert_rowid(),
        both,
        words: None,
    };
    let new = New {
        question,
        answer: "It rains.",
        model: "m",
        local: true,
        asked_at: Utc::now(),
        about_pm: None,
        web: Some(&web),
        health: false,
        typed: false,
    };
    focus::keep(&conn, &new, Utc::now()).unwrap();
    chat
}

/// "and on Friday?" goes on in the chat that looked up the last line, unless that chat was given words with
/// something of the person's in them.
#[test]
fn a_line_that_leans_goes_on_in_the_last_chat() {
    let (_dir, state) = a_store();
    let goes_on = |typed: &str| goes_on_in(&state, &state.conn().unwrap(), typed).unwrap();
    assert_eq!(goes_on("and on Friday?"), None);
    let chat = an_answer(&state, "weather in Porto tomorrow", false);
    assert_eq!(goes_on("and on Friday?"), Some(chat));
    assert_eq!(goes_on("who won the match last night?"), None);
    state.lookups.add(one(state.store_epoch(), chat));
    assert_eq!(goes_on("and on Friday?"), None, "it is busy there");

    an_answer(&state, "will it rain at the launch?", true);
    assert_eq!(goes_on("and on Friday?"), None);
}

/// The box shows where an answer came from, and the chat with the whole of it is not one of the chats the
/// assistant reads.
#[test]
fn an_answer_from_the_web_says_so() {
    let (_dir, state) = a_store();
    let chat = an_answer(&state, "weather in Porto tomorrow", false);
    state.lookups.add(one(state.store_epoch(), 7));
    let talk = talk(&state).unwrap();
    let web = talk.exchanges[0].exchange.web.as_ref().unwrap();
    assert_eq!(web.chat, chat);
    assert!(talk.exchanges[0].pages.is_empty());
    assert_eq!(talk.lookups[0].chat, 7);

    let conn = state.conn().unwrap();
    forget_conversation(&state, &conn, chat).unwrap();
    assert!(lookup::all(&conn).unwrap().is_empty());
    drop(conn);
    // The answer outlives its chat.
    assert_eq!(super::talk(&state).unwrap().exchanges.len(), 1);
}

/// Only this file sends a chat a line of Focus's, and no command of a screen's can ask for one.
#[test]
fn only_focus_starts_a_lookup() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut stack = vec![root.clone()];
    let mut named = Vec::new();
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.extension().is_some_and(|e| e == "rs") {
                let code = std::fs::read_to_string(&path).unwrap();
                if code.contains(concat!("Sending::", "lookup(")) {
                    named.push(path.file_name().unwrap().to_string_lossy().into_owned());
                }
            }
        }
    }
    assert_eq!(named, ["assistant_lookup.rs"]);
}
