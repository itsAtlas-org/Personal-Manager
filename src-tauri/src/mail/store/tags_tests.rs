// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tags over made-up mail.

use super::*;
use crate::mail::store::{self, Scope, Wanted};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// Two accounts with an inbox each, and a second folder and the bin in the first.
fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    conn.execute_batch(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('a', 'icloud', 'mail', 'a', 'mia@example.org'), ('b', 'icloud', 'mail', 'b', 'ann@example.org'); \
         INSERT INTO mail_folders(id, source_id, path, name, role) VALUES (1, 'a', 'INBOX', 'Inbox', 'inbox'), \
             (2, 'a', 'Trips', 'Trips', 'other'), (3, 'a', 'Bin', 'Bin', 'trash'), (4, 'b', 'INBOX', 'Inbox', 'inbox');",
    )
    .unwrap();
    (conn, dir)
}

fn put(conn: &Connection, folder: i64, message_id: Option<&str>, seen: bool) -> i64 {
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, subject, \
             received_at, seen, flagged, answered, files) \
         VALUES (?1, (SELECT COALESCE(MAX(uid), 0) + 1 FROM mail_messages), ?2, '', 'tom@pier4.example', '{}', 'Hi', \
             '2026-12-29T09:00:00Z', ?3, 0, 0, '[]')",
        params![folder, message_id, seen],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn with(conn: &Connection, tag: i64) -> Vec<i64> {
    let wanted = Wanted {
        scope: Scope::Tag { id: tag },
        words: String::new(),
        unread_only: false,
        stacked: false,
        after: None,
    };
    let page = store::list(conn, &wanted).unwrap();
    let mut ids: Vec<i64> = page.rows.iter().map(|r| r.id).collect();
    ids.sort_unstable();
    ids
}

fn on(conn: &Connection, mail: i64) -> Vec<String> {
    let row = store::mail(conn, mail).unwrap().unwrap().0.row;
    row.tags.into_iter().map(|t| t.name).collect()
}

#[test]
fn a_tag_goes_on_mail_of_every_account_and_comes_off() {
    let (conn, _dir) = store();
    let (one, other, plain) = (
        put(&conn, 1, Some("m1"), false),
        put(&conn, 4, Some("m2"), true),
        put(&conn, 4, Some("m1"), true),
    );
    let trip = make_tag(&conn, "  Porto \n trip ").unwrap();
    assert_eq!(trip.name, "Porto trip");
    let bills = make_tag(&conn, "bills").unwrap();
    for mail in [one, other] {
        put_tag(&conn, mail, trip.id, true).unwrap();
    }
    put_tag(&conn, one, bills.id, true).unwrap();
    put_tag(&conn, one, bills.id, true).unwrap();
    assert_eq!(on(&conn, one), ["bills", "Porto trip"]);
    // The same mail in the other account is another one.
    assert!(on(&conn, plain).is_empty());
    assert_eq!(with(&conn, trip.id), [one, other]);
    let rows = tags(&conn).unwrap();
    let said: Vec<_> = rows
        .iter()
        .map(|t| (t.tag.name.as_str(), t.mails, t.unread))
        .collect();
    assert_eq!(said, [("bills", 1, 1), ("Porto trip", 2, 1)]);
    put_tag(&conn, one, trip.id, false).unwrap();
    assert_eq!(with(&conn, trip.id), [other]);
    // Gone from the last, the tag is still there to use.
    put_tag(&conn, one, bills.id, false).unwrap();
    assert_eq!(tags(&conn).unwrap()[0].mails, 0);
}

#[test]
fn a_tag_follows_its_mail_and_leaves_with_the_account() {
    let (conn, _dir) = store();
    let tag = make_tag(&conn, "Boat").unwrap().id;
    for id in [Some("m1"), None] {
        let mail = put(&conn, 1, id, false);
        put_tag(&conn, mail, tag, true).unwrap();
        // Moved at the server: gone here, and new there.
        conn.execute("DELETE FROM mail_messages WHERE id = ?1", [mail])
            .unwrap();
        let moved = put(&conn, 2, id, false);
        assert_eq!(on(&conn, moved), ["Boat"], "{id:?}");
        assert!(with(&conn, tag).contains(&moved));
        // In the bin it is in the bin's own list and in no other.
        conn.execute(
            "UPDATE mail_messages SET folder_id = 3 WHERE id = ?1",
            [moved],
        )
        .unwrap();
        assert!(with(&conn, tag).is_empty());
        assert_eq!(tags(&conn).unwrap()[0].mails, 0);
    }
    conn.execute("DELETE FROM connector_sources WHERE id = 'a'", [])
        .unwrap();
    let left = "SELECT COUNT(*) FROM mail_tagged";
    assert_eq!(conn.query_row(left, [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    assert_eq!(tags(&conn).unwrap().len(), 1);
}

#[test]
fn a_name_is_one_tag_whatever_its_letters() {
    let (conn, _dir) = store();
    let boat = make_tag(&conn, "Boat").unwrap();
    assert_eq!(make_tag(&conn, "boat").unwrap(), boat);
    let trips = make_tag(&conn, "Trips").unwrap();
    assert!(rename_tag(&conn, trips.id, "BOAT").is_err());
    rename_tag(&conn, boat.id, "BOAT").unwrap();
    assert_eq!(tags(&conn).unwrap()[0].tag.name, "BOAT");
    for bad in ["", " \n ", &"x".repeat(LONGEST + 1)] {
        assert!(make_tag(&conn, bad).is_err());
        assert!(rename_tag(&conn, trips.id, bad).is_err());
    }
    let mail = put(&conn, 1, Some("m1"), false);
    put_tag(&conn, mail, trips.id, true).unwrap();
    delete_tag(&conn, trips.id).unwrap();
    assert!(on(&conn, mail).is_empty());
    // A mail or a tag that isn't there any more.
    put_tag(&conn, mail, trips.id, true).unwrap();
    put_tag(&conn, 99, boat.id, true).unwrap();
    assert!(on(&conn, mail).is_empty());
}
