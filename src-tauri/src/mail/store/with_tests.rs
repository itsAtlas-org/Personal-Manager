// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail with somebody, by their addresses. Everyone here is invented.

use rusqlite::params;

use super::*;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const INBOX: i64 = 1;
const SENT: i64 = 2;
const BIN: i64 = 3;
const WORK: i64 = 4;

/// Two accounts, mia@example.org with three folders and mia@work.example with one.
fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    crate::mail::store::link_gmail(&conn, "mia@example.org", false, false).unwrap();
    crate::mail::store::link_outlook(&conn, "mia@work.example", false, false).unwrap();
    conn.execute_batch(
        "INSERT INTO mail_folders(id, source_id, path, name, role) VALUES \
             (1, 'gmail:mia@example.org', 'INBOX', 'Inbox', 'inbox'), \
             (2, 'gmail:mia@example.org', 'Sent', 'Sent', 'sent'), \
             (3, 'gmail:mia@example.org', 'Bin', 'Bin', 'trash'), \
             (4, 'outlookmail:mia@work.example', 'INBOX', 'Inbox', 'inbox');",
    )
    .unwrap();
    (conn, dir)
}

/// A mail on `day` of December 2026. Gives back its row.
fn come(conn: &Connection, folder: i64, thread: &str, day: u32, from: &str, to: &[&str]) -> i64 {
    let to: Vec<_> = to
        .iter()
        .map(|a| serde_json::json!({ "name": "Some \"address\":\"body", "address": a }))
        .collect();
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, subject, \
             received_at, seen, flagged, answered, files, thread) \
         VALUES (?1, (SELECT COUNT(*) + 1 FROM mail_messages), ?2 || '/' || ?3, '', ?4, ?5, 'About ' || ?2, \
             printf('2026-12-%02dT09:00:00Z', ?3), 1, 0, 0, '[]', ?2)",
        params![
            folder,
            thread,
            day,
            from,
            serde_json::json!({ "to": to, "cc": [] }).to_string()
        ],
    )
    .unwrap();
    conn.last_insert_rowid()
}

fn of(conn: &Connection, addresses: &[&str]) -> Vec<WithMail> {
    let addresses: Vec<String> = addresses.iter().map(|a| a.to_string()).collect();
    with_somebody(conn, &addresses, None).unwrap().entries
}

fn subjects(conn: &Connection, addresses: &[&str]) -> Vec<String> {
    of(conn, addresses).into_iter().map(|e| e.subject).collect()
}

const ADA: &str = "ada@example.com";
const BEN: &str = "ben@example.com";
const CLEO: &str = "cleo@example.com";
const MIA: &str = "mia@example.org";

#[test]
fn a_conversation_of_three_is_one_entry_for_each_of_them() {
    let (conn, _dir) = store();
    come(&conn, INBOX, "hall", 1, ADA, &[MIA, BEN, CLEO]);
    come(&conn, SENT, "hall", 2, MIA, &[ADA, BEN, CLEO]);
    let last = come(&conn, INBOX, "hall", 3, BEN, &[MIA, ADA, CLEO]);
    come(&conn, INBOX, "chairs", 4, CLEO, &[MIA]);

    for (who, mails, from_them) in [(ADA, 3, false), (BEN, 3, true)] {
        let found = of(&conn, &[who]);
        assert_eq!(found.len(), 1, "{who}");
        assert_eq!((found[0].id, found[0].mails), (last, mails));
        assert_eq!(found[0].received_at, "2026-12-03T09:00:00Z");
        assert_eq!(found[0].from_them, from_them, "{who}");
    }
    assert_eq!(subjects(&conn, &[CLEO]), ["About chairs", "About hall"]);
}

#[test]
fn the_entry_is_the_newest_mail_with_them_not_the_newest_of_the_conversation() {
    let (conn, _dir) = store();
    let theirs = come(&conn, INBOX, "hall", 1, ADA, &[MIA]);
    come(&conn, INBOX, "hall", 5, BEN, &[MIA]);
    let found = of(&conn, &[ADA]);
    assert_eq!((found[0].id, found[0].mails), (theirs, 1));
}

#[test]
fn an_address_is_found_however_it_is_written_and_only_whole() {
    let (conn, _dir) = store();
    come(&conn, INBOX, "a", 1, "Ada@Example.com", &[MIA]);
    come(&conn, SENT, "b", 2, MIA, &["ADA@example.COM"]);
    come(
        &conn,
        INBOX,
        "c",
        3,
        "xada@example.com",
        &["ada@example.com.au"],
    );
    come(&conn, INBOX, "d", 4, "ada@home.example", &[MIA]);
    assert_eq!(
        subjects(&conn, &[" ada@EXAMPLE.com "]),
        ["About b", "About a"]
    );
    assert_eq!(subjects(&conn, &[ADA, "ada@home.example"]).len(), 3);
    // A word that is no address finds nothing, and neither does nobody.
    assert!(of(&conn, &["body"]).is_empty() && of(&conn, &["", "ada"]).is_empty());
    assert!(of(&conn, &[]).is_empty());
}

#[test]
fn the_persons_own_address_finds_nothing() {
    let (conn, _dir) = store();
    come(&conn, INBOX, "a", 1, ADA, &[MIA]);
    assert!(of(&conn, &["MIA@example.org"]).is_empty());
    assert!(of(&conn, &["mia@work.example"]).is_empty());
}

#[test]
fn spam_and_the_bin_are_left_out_and_two_accounts_are_two_entries() {
    let (conn, _dir) = store();
    come(&conn, BIN, "old", 9, ADA, &[MIA]);
    come(&conn, INBOX, "same", 1, ADA, &[MIA]);
    come(&conn, WORK, "same", 2, ADA, &["mia@work.example"]);
    assert_eq!(of(&conn, &[ADA]).len(), 2);
}

#[test]
fn a_mail_that_is_gone_leaves_no_line() {
    let (conn, _dir) = store();
    let first = come(&conn, INBOX, "hall", 1, ADA, &[MIA]);
    let last = come(&conn, INBOX, "hall", 2, ADA, &[MIA]);
    conn.execute("DELETE FROM mail_messages WHERE id = ?1", [last])
        .unwrap();
    assert_eq!(of(&conn, &[ADA])[0].id, first);
    conn.execute("DELETE FROM mail_messages WHERE id = ?1", [first])
        .unwrap();
    assert!(of(&conn, &[ADA]).is_empty());
}

#[test]
fn it_comes_in_pages_with_nothing_twice_and_nothing_missing() {
    let (conn, _dir) = store();
    // More than a page, several of them in the same second, and mails that belong to no conversation.
    for n in 0..25 {
        come(&conn, INBOX, &format!("t{n}"), 1 + n / 3, ADA, &[MIA]);
    }
    conn.execute("UPDATE mail_messages SET thread = '' WHERE id % 2 = 0", [])
        .unwrap();
    let (mut ids, mut after) = (Vec::new(), None);
    loop {
        let page = with_somebody(&conn, &[ADA.into()], after.as_ref()).unwrap();
        assert!(page.entries.len() <= WITH_PAGE);
        ids.extend(page.entries.iter().map(|e| e.id));
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    let mut once = ids.clone();
    once.sort_unstable();
    once.dedup();
    assert_eq!((ids.len(), once.len()), (25, 25));
    assert_eq!(ids[0], 25, "the newest first");
}

/// The text of a mail stands in the same row: a large mailbox would be read from end to end for each person
/// that is opened.
#[test]
fn the_mails_themselves_are_not_read_for_it() {
    let (conn, _dir) = store();
    let plan: Vec<String> = conn
        .prepare(
            "EXPLAIN QUERY PLAN SELECT m.id, MAX(m.received_at), m.from_address, \
                    COUNT(DISTINCT COALESCE(m.message_id, m.id)) \
               FROM mail_messages m INDEXED BY idx_mail_messages_with \
               JOIN mail_folders f ON f.id = m.folder_id \
              WHERE f.role NOT IN ('trash') AND (lower(m.from_address) IN ('a') \
                    OR instr(lower(m.recipients), 'a')) \
              GROUP BY f.source_id, COALESCE(NULLIF(m.thread, ''), m.message_id, m.id)",
        )
        .unwrap()
        .query_map([], |r| r.get(3))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap();
    assert!(
        plan.iter()
            .any(|p| p.contains("USING COVERING INDEX idx_mail_messages_with")),
        "{plan:?}"
    );
}
