// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Chats becoming documents, with a stand-in for the editor's code. Invented people and words only.

use super::super::chat_documents::desk::{state, Desk};
use super::*;
use crate::people::{create_person, DetailDraft, PersonDraft};

fn chat(lines: &[&str]) -> Chat {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("WhatsApp Chat with Hiking.txt");
    std::fs::write(&path, lines.join("\n")).unwrap();
    let today = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
    whatsapp::read(&[path], today).unwrap().chats.remove(0)
}

const FIRST: [&str; 2] = [
    "30/01/2026, 10:00 - Ada: one",
    "31/01/2026, 10:00 - +44 7700 900123: two",
];

fn look(state: &AppState, chat: &Chat) -> WhatsappChat {
    let export = Export {
        chats: vec![chat.clone()],
        others: 0,
    };
    let conn = state.conn().unwrap();
    preview(&conn, String::new(), &export)
        .unwrap()
        .chats
        .remove(0)
}

fn add(state: &AppState, desk: &mut Desk, chat: &Chat, people: &[usize]) -> ChatDone {
    add_chat(state, chat, Order::DayFirst, people, desk).unwrap()
}

#[test]
fn a_chat_becomes_a_document_and_a_later_export_goes_on_in_it() {
    let (_dir, state) = state();
    let mut desk = Desk::new(&state);
    let first = chat(&FIRST);
    let row = look(&state, &first);
    assert_eq!((row.messages, row.readings[0].fresh), (2, 2));
    assert_eq!(row.readings[0].standing, Standing::New);
    assert_eq!(add(&state, &mut desk, &first, &[]), ChatDone::Added);
    assert_eq!(desk.texts[0].0, "WhatsApp with Hiking");
    assert_eq!(
        desk.texts[0].1,
        "A WhatsApp chat, from its export.\n\n## 30-01-2026\n\n**Ada** (10:00) one\n\
         \n## 31-01-2026\n\n**+44 7700 900123** (10:00) two\n"
    );
    assert_eq!(look(&state, &first).readings[0].fresh, 0);
    assert_eq!(add(&state, &mut desk, &first, &[]), ChatDone::NothingNew);

    let later = chat(&[FIRST[0], FIRST[1], "31/01/2026, 10:00 - Ada: two"]);
    let row = look(&state, &later);
    assert_eq!(row.readings[0].fresh, 1);
    assert_eq!(row.readings[0].standing, Standing::GoesOn);
    assert_eq!(add(&state, &mut desk, &later, &[]), ChatDone::Continued);

    let gap = chat(&["05/02/2026, 10:00 - Ada: three"]);
    assert_eq!(look(&state, &gap).readings[0].standing, Standing::AfterAGap);
    assert_eq!(add(&state, &mut desk, &gap, &[]), ChatDone::Continued);
    assert_eq!(look(&state, &gap).readings[0].fresh, 0);
    assert_eq!(desk.texts.len(), 1);
    assert_eq!(
        desk.more.as_ref().unwrap(),
        &[
            "\n**Ada** (10:00) two\n",
            "\n*Messages may be missing here: one export ended on 31-01-2026, and the next begins on \
             05-02-2026.*\n\n## 05-02-2026\n\n**Ada** (10:00) three\n"
        ]
    );
}

#[test]
fn a_full_document_is_followed_by_a_new_one_and_a_deleted_one_comes_in_again() {
    let (_dir, state) = state();
    let mut desk = Desk::new(&state);
    add(&state, &mut desk, &chat(&FIRST[..1]), &[]);
    desk.more = None;
    let later = chat(&FIRST);
    assert_eq!(add(&state, &mut desk, &later, &[]), ChatDone::Added);
    assert!(!desk.texts[1].1.contains("one"));
    assert_eq!(look(&state, &later).readings[0].fresh, 0);
    let conn = state.conn().unwrap();
    assert_eq!(brought_in(&conn).unwrap().len(), 1);
    conn.execute("DELETE FROM documents", []).unwrap();
    drop(conn);
    assert_eq!(look(&state, &later).readings[0].fresh, 2);
}

#[test]
fn a_long_chat_is_several_documents_and_a_failure_carries_on_where_it_stopped() {
    let (_dir, state) = state();
    let long = "x".repeat(DOCUMENT_BYTES * 2 / 3);
    let lines: Vec<_> = (1..4)
        .map(|d| format!("{d:02}/01/2026, 10:00 - Ada: {d} {long}"))
        .chain(["13/01/2026, 10:00 - Ada: end".to_string()])
        .collect();
    let chat = chat(&lines.iter().map(String::as_str).collect::<Vec<_>>());
    let mut desk = Desk::new(&state);
    desk.fails_at = Some(2);
    assert!(add_chat(&state, &chat, Order::DayFirst, &[], &mut desk).is_err());
    assert_eq!(desk.texts[1].0, "WhatsApp with Hiking (2)");
    assert_eq!(look(&state, &chat).readings[0].fresh, 2);
    desk.fails_at = None;
    desk.more = None;
    assert_eq!(add(&state, &mut desk, &chat, &[]), ChatDone::Added);
    assert_eq!(desk.texts.len(), 3);
    assert_eq!(look(&state, &chat).readings[0].fresh, 0);
}

#[test]
fn a_contact_the_person_said_yes_to_is_named_and_has_the_chat_on_their_timeline() {
    let (_dir, state) = state();
    let mut desk = Desk::new(&state);
    let first = chat(&FIRST);
    let id = {
        let conn = state.conn().unwrap();
        let phone = DetailDraft {
            kind: "phone".into(),
            value: "07700 900123".into(),
            ..DetailDraft::default()
        };
        let draft = PersonDraft {
            display_name: "Zoë Example".into(),
            details: vec![phone],
            ..PersonDraft::default()
        };
        create_person(&conn, &draft).unwrap()
    };
    let row = look(&state, &first);
    let [found] = &row.people[..] else {
        panic!("one person")
    };
    assert_eq!((found.n, found.who.id), (1, id));
    let entries = |state: &AppState| -> Vec<(String, String, String)> {
        let conn = state.conn().unwrap();
        let mut stmt = conn
            .prepare("SELECT kind, on_date, note FROM interactions")
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    // A place PM offered nobody for counts for nothing.
    add(&state, &mut desk, &chat(&FIRST[..1]), &[0]);
    assert!(entries(&state).is_empty());

    add(&state, &mut desk, &first, &[1]);
    assert!(desk.more.as_ref().unwrap()[0].contains("**Zoë Example** (10:00) two"));
    assert_eq!(
        entries(&state),
        [(
            "message".to_string(),
            "2026-01-31".to_string(),
            "WhatsApp with Hiking, 31-01-2026 to 31-01-2026. Messages: 1.".to_string()
        )]
    );
}
