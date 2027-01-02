// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail with a person, from their record to the mailbox. Everyone here is invented.

use rusqlite::params;

use super::*;
use crate::people::merge::{self, MergeChoices};
use crate::people::{create_person, trash_people, DetailDraft, PersonDraft};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    (conn, dir)
}

fn link(conn: &Connection) {
    store::link_gmail(conn, "mia@example.org", false, false).unwrap();
    conn.execute_batch(
        "INSERT INTO mail_folders(id, source_id, path, name, role) \
         VALUES (1, 'gmail:mia@example.org', 'INBOX', 'Inbox', 'inbox')",
    )
    .unwrap();
}

fn person(conn: &Connection, name: &str, email: &str) -> i64 {
    create_person(
        conn,
        &PersonDraft {
            given_name: name.into(),
            details: vec![DetailDraft {
                kind: "email".into(),
                value: email.into(),
                ..Default::default()
            }],
            ..Default::default()
        },
    )
    .unwrap()
}

fn come(conn: &Connection, id: &str, from: &str) {
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, subject, \
             received_at, seen, flagged, answered, files, thread) \
         VALUES (1, (SELECT COUNT(*) + 1 FROM mail_messages), ?1, '', ?2, '{}', ?1, \
             '2026-12-29T09:00:00Z', 1, 0, 0, '[]', ?1)",
        params![id, from],
    )
    .unwrap();
}

fn found(conn: &Connection, person: i64) -> usize {
    read(conn, person, None).unwrap().page.entries.len()
}

#[test]
fn it_is_off_until_the_person_switches_it_on() {
    let (conn, _dir) = store();
    let ada = person(&conn, "Ada", "Ada@example.com");
    let none = read(&conn, ada, None).unwrap();
    assert!(!none.linked && !none.shown);
    link(&conn);
    come(&conn, "hall", "ada@example.com");
    let off = read(&conn, ada, None).unwrap();
    assert!(off.linked && !off.shown && off.page.entries.is_empty());
    db::set_setting(&conn, SHOWN, "on").unwrap();
    assert_eq!(found(&conn, ada), 1);
    db::set_setting(&conn, SHOWN, "off").unwrap();
    assert_eq!(found(&conn, ada), 0);
}

/// "Last met" stays about meeting (#1506), and what the assistant reads of a person has no mail in it.
#[test]
fn a_mail_is_no_meeting_and_is_written_nowhere_in_people() {
    let (conn, _dir) = store();
    link(&conn);
    db::set_setting(&conn, SHOWN, "on").unwrap();
    let ada = person(&conn, "Ada", "ada@example.com");
    come(&conn, "hall", "ada@example.com");
    assert_eq!(found(&conn, ada), 1);
    let record = people::get_person(&conn, ada).unwrap();
    assert!(record.last_met.is_none() && record.timeline.entries.is_empty());
}

#[test]
fn a_merge_brings_both_ones_mail_and_trash_shows_none() {
    let (conn, _dir) = store();
    link(&conn);
    db::set_setting(&conn, SHOWN, "on").unwrap();
    let (ada, twin) = (
        person(&conn, "Ada", "ada@example.com"),
        person(&conn, "Ada", "ada@home.example"),
    );
    come(&conn, "hall", "ada@example.com");
    come(&conn, "chairs", "ada@home.example");
    assert_eq!((found(&conn, ada), found(&conn, twin)), (1, 1));
    let (_, step) = merge::merge_people(&conn, ada, twin, &MergeChoices::default()).unwrap();
    assert_eq!(found(&conn, ada), 2);
    merge::undo_steps(&conn, &[step]).unwrap();
    assert_eq!((found(&conn, ada), found(&conn, twin)), (1, 1));
    trash_people(&conn, &[ada], &[]).unwrap();
    assert_eq!(found(&conn, ada), 0);
}

#[test]
fn your_own_page_shows_no_mail() {
    let (conn, _dir) = store();
    link(&conn);
    db::set_setting(&conn, SHOWN, "on").unwrap();
    let mia = person(&conn, "Mia", "mia@other.example");
    come(&conn, "hall", "mia@other.example");
    assert_eq!(found(&conn, mia), 1);
    people::me::set_me(&conn, Some(mia)).unwrap();
    assert_eq!(found(&conn, mia), 0);
}

/// Whom the person writes to (#1725): only who isn't in People, and looking leaves nothing behind.
#[test]
fn whom_the_person_writes_to_is_worked_out_and_kept_nowhere() {
    let (conn, _dir) = store();
    assert!(!written_to(&conn).unwrap().linked);
    link(&conn);
    conn.execute_batch(
        "INSERT INTO mail_folders(id, source_id, path, name, role) \
         VALUES (2, 'gmail:mia@example.org', 'SENT', 'Sent', 'sent'); \
         INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, subject, \
             received_at, seen, flagged, answered, files, thread) \
         VALUES (2, 1, 'm', '', 'mia@example.org', \
             '{\"to\":[{\"name\":\"Ada\",\"address\":\"ada@example.com\"}, \
                       {\"name\":\"Tom\",\"address\":\"tom@pier4.example\"}],\"cc\":[]}', \
             'The room', '2026-12-29T09:00:00Z', 1, 0, 0, '[]', 'm')",
    )
    .unwrap();
    person(&conn, "Ada", "ada@example.com");
    let before = conn.total_changes();
    let shown = written_to(&conn).unwrap();
    assert!(shown.linked);
    let addresses: Vec<&str> = shown.people.iter().map(|p| p.address.as_str()).collect();
    assert_eq!(addresses, ["tom@pier4.example"]);
    assert_eq!(conn.total_changes(), before);
    from_mail::add(
        &conn,
        &[Pick {
            name: "Tom".into(),
            address: "tom@pier4.example".into(),
            onto: None,
        }],
    )
    .unwrap();
    assert!(written_to(&conn).unwrap().people.is_empty());
}
