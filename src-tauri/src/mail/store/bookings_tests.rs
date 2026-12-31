// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which mails are looked into, over made-up ones.

use super::*;
use crate::mail::store::{link_gmail, Role};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const SOURCE: &str = "gmail:sam@example.org";

struct TestBox {
    conn: Connection,
    _dir: tempfile::TempDir,
}

impl TestBox {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        link_gmail(&conn, "sam@example.org", false, false).unwrap();
        conn.execute("DELETE FROM mail_folders", []).unwrap();
        TestBox { conn, _dir: dir }
    }

    fn folder(&self, role: Role) -> i64 {
        let word = role.word();
        self.conn
            .execute(
                "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?2, ?2)",
                [SOURCE, word],
            )
            .unwrap();
        self.conn.last_insert_rowid()
    }

    fn put(&self, folder: i64, subject: &str, day: u32, list: Option<&str>, message: &str) -> i64 {
        self.conn
            .execute(
                "INSERT INTO mail_messages(folder_id, uid, remote_id, message_id, list_id, from_name, from_address, \
                        recipients, subject, received_at, seen, flagged, answered, files) \
                 VALUES (?1, abs(random() % 1000000000), ?2, ?2, ?3, '', '', '{}', ?4, ?5, 1, 0, 0, '[]')",
                rusqlite::params![
                    folder,
                    message,
                    list,
                    subject,
                    format!("2026-05-{day:02}T10:00:00.000Z")
                ],
            )
            .unwrap();
        self.conn.last_insert_rowid()
    }

    fn found(&self) -> Vec<i64> {
        let all = maybe_bookings(&self.conn).unwrap();
        all.iter().map(|m| m.id).collect()
    }
}

#[test]
fn the_words_of_a_booking_are_found_in_many_languages_and_offers_come_last() {
    let mail = TestBox::new();
    let all = mail.folder(Role::All);
    let offer = mail.put(
        all,
        "Flights from 19 euros",
        30,
        Some("offers.example"),
        "o",
    );
    let mut wanted: Vec<i64> = [
        "Your FLIGHT to Athens",
        "Booking confirmed: The Olive Yard",
        "Ihre Buchung QX7RTZ",
        "Votre r\u{e9}servation",
        "Tu reserva en Lisboa",
        "La tua prenotazione",
        "Je boeking",
        "\u{822a}\u{73ed} XY 304",
        "\u{92c}\u{941}\u{915}\u{93f}\u{902}\u{917} QX7RTZ",
    ]
    .iter()
    .enumerate()
    .map(|(n, subject)| mail.put(all, subject, n as u32 + 1, None, subject))
    .collect();
    mail.put(all, "Lunch on Friday?", 20, None, "lunch");
    // The newest first, and what a list sent after all of them, however new.
    wanted.reverse();
    wanted.push(offer);
    assert_eq!(mail.found(), wanted);
    let one = &maybe_bookings(&mail.conn).unwrap()[wanted.len() - 1];
    assert_eq!(
        (one.source_id.as_str(), one.remote_id.as_deref()),
        (SOURCE, Some("o"))
    );
}

#[test]
fn spam_the_bin_drafts_and_what_was_sent_are_left_out_and_one_in_two_folders_is_there_once() {
    let mail = TestBox::new();
    for role in [Role::Junk, Role::Trash, Role::Drafts] {
        mail.put(mail.folder(role), "Your booking", 1, None, role.word());
    }
    let (all, sent) = (mail.folder(Role::All), mail.folder(Role::Sent));
    let own = mail.put(all, "Re: our booking", 2, None, "own");
    mail.conn
        .execute(
            "INSERT INTO mail_labels(message_id, folder_id) VALUES (?1, ?2)",
            [own, sent],
        )
        .unwrap();
    mail.put(sent, "Our booking", 3, None, "sent");
    let inbox = mail.folder(Role::Inbox);
    mail.put(all, "Your booking", 4, None, "twice");
    let newer = mail.put(inbox, "Your booking", 5, None, "twice");
    assert_eq!(mail.found(), [newer]);
}
