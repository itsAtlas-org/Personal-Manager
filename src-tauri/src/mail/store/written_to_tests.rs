// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whom the person writes to, over made-up mail. Everyone here is invented.

use rusqlite::params;
use serde_json::json;

use super::*;
use crate::mail::store;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const INBOX: i64 = 1;
const SENT: i64 = 2;
const DRAFTS: i64 = 3;
const TRASH: i64 = 4;

fn mailbox() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    store::link_gmail(&conn, "mia@example.org", false, false).unwrap();
    for (id, role) in [
        (INBOX, "inbox"),
        (SENT, "sent"),
        (DRAFTS, "drafts"),
        (TRASH, "trash"),
    ] {
        conn.execute(
            "INSERT INTO mail_folders(id, source_id, path, name, role) \
             VALUES (?1, 'gmail:mia@example.org', ?2, ?2, ?2)",
            params![id, role],
        )
        .unwrap();
    }
    (conn, dir)
}

/// A mail on a day of January, to these (`Name <address>`, or the address alone).
fn mail(conn: &Connection, folder: i64, id: &str, day: u32, to: &[&str], cc: &[&str]) -> i64 {
    let parties = |list: &[&str]| -> Vec<serde_json::Value> {
        list.iter()
            .map(|who| match who.split_once(" <") {
                Some((name, rest)) => json!({"name": name, "address": rest.trim_end_matches('>')}),
                None => json!({"name": "", "address": who}),
            })
            .collect()
    };
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, \
             subject, received_at, seen, flagged, answered, files, thread) \
         VALUES (?1, (SELECT COUNT(*) + 1 FROM mail_messages), ?2, '', 'mia@example.org', ?3, ?2, ?4, \
             1, 0, 0, '[]', ?2)",
        params![
            folder,
            id,
            json!({"to": parties(to), "cc": parties(cc)}).to_string(),
            format!("2026-01-{day:02}T09:00:00Z")
        ],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn found(conn: &Connection) -> Vec<(String, String, usize, String)> {
    everybody_written_to(conn)
        .unwrap()
        .into_iter()
        .map(|w| (w.name, w.address, w.mails, w.last[8..10].to_string()))
        .collect()
}

fn who(name: &str, address: &str, mails: usize, day: &str) -> (String, String, usize, String) {
    (name.into(), address.into(), mails, day.into())
}

#[test]
fn the_most_written_to_come_first_under_their_newest_name() {
    let (conn, _dir) = mailbox();
    mail(&conn, SENT, "a", 2, &["Tom Pier <tom@pier4.example>"], &[]);
    mail(&conn, SENT, "b", 3, &["A. L. <ada@example.com>"], &[]);
    mail(
        &conn,
        SENT,
        "c",
        5,
        &["Ada Lovelace <ADA@example.com>", "zoe@example.com"],
        &["Cara <cara@example.com>"],
    );
    // The newest has no name, or the address where it goes: the last real one stays.
    mail(&conn, SENT, "d", 8, &["ada@example.com"], &[]);
    mail(
        &conn,
        SENT,
        "e",
        9,
        &["'ada@example.com' <ada@example.com>"],
        &[],
    );
    assert_eq!(
        found(&conn),
        [
            who("Ada Lovelace", "ada@example.com", 4, "09"),
            who("", "zoe@example.com", 1, "05"),
            who("Tom Pier", "tom@pier4.example", 1, "02"),
        ]
    );
}

#[test]
fn only_what_was_sent_counts_and_each_mail_once() {
    let (conn, _dir) = mailbox();
    mail(&conn, INBOX, "in", 2, &["in@example.com"], &[]);
    mail(&conn, DRAFTS, "draft", 2, &["draft@example.com"], &[]);
    mail(&conn, TRASH, "gone", 2, &["gone@example.com"], &[]);
    assert!(found(&conn).is_empty());
    // Gmail's mail stands in one folder, and a label says that it was sent.
    let labelled = mail(&conn, INBOX, "one", 3, &["ada@example.com"], &[]);
    conn.execute(
        "INSERT INTO mail_labels(message_id, folder_id) VALUES (?1, ?2)",
        params![labelled, SENT],
    )
    .unwrap();
    mail(&conn, SENT, "one", 3, &["ada@example.com"], &[]);
    assert_eq!(found(&conn), [who("", "ada@example.com", 1, "03")]);
}

#[test]
fn nobody_is_shown_who_is_no_person_or_the_user() {
    let (conn, _dir) = mailbox();
    let to = [
        "mia@example.org",
        "Mia+notes@example.org",
        "no-reply@shop.example",
        "list-unsubscribe-77@news.example",
        "reply+ab12@code.example",
        "not an address",
        "reply.hall@example.com",
    ];
    mail(&conn, SENT, "a", 2, &to, &[]);
    assert_eq!(found(&conn), [who("", "reply.hall@example.com", 1, "02")]);
}
