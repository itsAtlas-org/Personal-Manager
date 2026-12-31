// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Conversations in one row each, over made-up mail.

use rusqlite::params;

use super::*;
use crate::mail::store::{list, Scope, Wanted};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const INBOX: i64 = 1;
const SENT: i64 = 2;
const BIN: i64 = 3;
const ANNS: i64 = 4;

/// Two accounts with an inbox each; the first has a sent folder and a bin too.
fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    conn.execute_batch(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('a', 'icloud', 'mail', 'a', 'mia@example.org'), ('b', 'icloud', 'mail', 'b', 'ann@example.org'); \
         INSERT INTO mail_folders(id, source_id, path, name, role) VALUES (1, 'a', 'INBOX', 'Inbox', 'inbox'), \
             (2, 'a', 'Sent', 'Sent', 'sent'), (3, 'a', 'Bin', 'Bin', 'trash'), (4, 'b', 'INBOX', 'Inbox', 'inbox');",
    )
    .unwrap();
    (conn, dir)
}

/// A mail that came `minute` minutes into the day, in the conversation `thread`.
fn put(conn: &Connection, folder: i64, minute: i64, thread: Option<&str>) -> i64 {
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, subject, \
             received_at, seen, flagged, answered, files, thread) \
         VALUES (?1, (SELECT COALESCE(MAX(uid), 0) + 1 FROM mail_messages), 'm' || ?2 || '@' || ?1, '', \
             'tom@pier4.example', '{}', 'Hi', \
             strftime('%Y-%m-%dT%H:%M:%SZ', '2026-12-29', ?2 || ' minutes'), 1, 0, 0, '[]', ?3)",
        params![folder, minute, thread],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn stacked(scope: Scope, after: Option<After>) -> Wanted {
    Wanted {
        scope,
        words: String::new(),
        unread_only: false,
        stacked: true,
        after,
    }
}

/// Each row's mails, its own first.
fn stacks(page: &Page) -> Vec<Vec<i64>> {
    let ids = |r: &MailRow| {
        std::iter::once(r.id)
            .chain(r.rest.iter().map(|m| m.id))
            .collect()
    };
    page.rows.iter().map(ids).collect()
}

#[test]
fn a_conversation_is_one_row_with_what_the_list_has_of_it() {
    let (conn, _dir) = store();
    let first = put(&conn, INBOX, 1, Some("boat"));
    let alone = put(&conn, INBOX, 2, Some(""));
    let unasked = put(&conn, INBOX, 3, None);
    let sent = put(&conn, SENT, 4, Some("boat"));
    let anns = put(&conn, ANNS, 5, Some("boat"));
    let last = put(&conn, INBOX, 6, Some("boat"));
    let binned = put(&conn, BIN, 7, Some("boat"));

    // The account next door has conversations of its own, and what was sent isn't in an inbox.
    let inboxes = list(&conn, &stacked(Scope::Inboxes, None)).unwrap();
    assert_eq!(
        stacks(&inboxes),
        [vec![last, first], vec![anns], vec![unasked], vec![alone]]
    );
    let all = list(&conn, &stacked(Scope::Everything, None)).unwrap();
    assert_eq!(stacks(&all)[0], [last, sent, first]);
    // Without the wish each mail has its row.
    let plain = Wanted {
        stacked: false,
        ..stacked(Scope::Inboxes, None)
    };
    assert_eq!(list(&conn, &plain).unwrap().rows.len(), 5);

    // The whole conversation, whichever of its mails is asked for.
    let whole = |id| -> Vec<i64> { talk(&conn, id).unwrap().iter().map(|r| r.id).collect() };
    assert_eq!(whole(first), [first, sent, last]);
    assert_eq!(whole(last), [first, sent, last]);
    for id in [alone, unasked, anns] {
        assert!(whole(id).is_empty());
    }
    // What is in the bin is only there when it is the one that is open.
    assert_eq!(whole(binned), [first, sent, last, binned]);
}

#[test]
fn the_pages_have_every_conversation_once() {
    let (conn, _dir) = store();
    // Long ones and short ones between each other, so that one page's go on under the next.
    let mut minute = 0;
    let mut mails = 0;
    for round in 0..6 {
        for talk in 0..100 {
            if round == 0 || talk % 3 == 0 {
                minute += 1;
                mails += 1;
                put(&conn, INBOX, minute, Some(&format!("talk {talk}")));
            }
        }
    }
    let mut seen = Vec::new();
    let mut after = None;
    let mut pages = 0;
    loop {
        let page = list(&conn, &stacked(Scope::Folder { id: INBOX }, after)).unwrap();
        pages += 1;
        seen.extend(stacks(&page));
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    assert_eq!((pages, seen.len()), (2, 100));
    let mut ids = seen.concat();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), mails);
    for stack in &seen {
        assert!(stack.windows(2).all(|two| two[0] > two[1]), "{stack:?}");
    }
}

#[test]
fn a_very_long_one_takes_more_than_one_row_in_turn() {
    let (conn, _dir) = store();
    for minute in 0..130 {
        put(&conn, INBOX, minute, Some("builds"));
    }
    let page = list(&conn, &stacked(Scope::Inboxes, None)).unwrap();
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.rows[0].rest.len(), IN_ONE - 1);
    assert!(page.next.is_none());
}

#[test]
fn a_mail_in_two_folders_is_in_its_conversation_once() {
    let (conn, _dir) = store();
    let one = put(&conn, INBOX, 1, Some("boat"));
    // To themselves: it was sent, and it came.
    let came = put(&conn, INBOX, 2, Some("boat"));
    let sent = put(&conn, SENT, 2, Some("boat"));
    conn.execute(
        "UPDATE mail_messages SET message_id = 'same' WHERE id IN (?1, ?2)",
        [came, sent],
    )
    .unwrap();
    for (open, other) in [(came, sent), (sent, came)] {
        let ids: Vec<i64> = talk(&conn, open).unwrap().iter().map(|r| r.id).collect();
        assert_eq!(ids, [one, open], "not {other}");
    }
}

#[test]
fn the_mails_are_found_by_their_conversation() {
    let (conn, _dir) = store();
    let sql = format!(
        "EXPLAIN QUERY PLAN SELECT m.id {} WHERE f.role = 'inbox'",
        OF_THREADS.replace("{}", "'boat', 'house'")
    );
    let plan: Vec<String> = conn
        .prepare(&sql)
        .unwrap()
        .query_map([], |r| r.get(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let plan = plan.join("\n");
    assert!(plan.contains("idx_mail_messages_thread"), "{plan}");
    assert!(!plan.contains("SCAN mail_messages"), "{plan}");
}
