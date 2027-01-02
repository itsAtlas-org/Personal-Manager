// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Rules over made-up mail.

use super::*;
use crate::mail::store;
use chrono::TimeZone;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const A: &str = "icloudmail:mia@example.org";
const G: &str = "gmail:ann@example.org";

fn at(day: u32, hour: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, day, hour, 0, 0).unwrap()
}

/// An iCloud account with folders 1 to 5, and a Gmail one with 11 to 13.
fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    conn.execute_batch(&format!(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('{A}', 'icloud', 'mail', 'a', 'mia@example.org'), ('{G}', 'google', 'mail', 'g', 'ann@example.org'); \
         INSERT INTO mail_folders(id, source_id, path, name, role) VALUES (1, '{A}', 'INBOX', 'Inbox', 'inbox'), \
             (2, '{A}', 'Receipts', 'Receipts', 'other'), (3, '{A}', 'Bin', 'Bin', 'trash'), \
             (4, '{A}', 'Sent', 'Sent', 'sent'), (5, '{A}', 'Trips', 'Trips', 'other'), \
             (11, '{G}', 'ALL', 'All mail', 'all'), (12, '{G}', 'INBOX', 'Inbox', 'inbox'), \
             (13, '{G}', 'Label_1', 'Boat', 'other');"
    ))
    .unwrap();
    (conn, dir)
}

struct Letter<'a> {
    folder: i64,
    from: (&'a str, &'a str),
    to: &'a str,
    subject: &'a str,
    came: DateTime<Utc>,
}

fn letter<'a>(from: (&'a str, &'a str), subject: &'a str) -> Letter<'a> {
    Letter {
        folder: 1,
        from,
        to: "mia@example.org",
        subject,
        came: at(29, 9),
    }
}

fn put(conn: &Connection, l: &Letter<'_>) -> i64 {
    conn.execute(
        "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, subject, \
             received_at, seen, flagged, answered, files) \
         SELECT ?1, n, 'm' || n, ?2, ?3, json_object('to', json_array(json_object('name', '', 'address', ?4))), \
                ?5, ?6, 0, 0, 0, '[]' FROM (SELECT COALESCE(MAX(uid), 0) + 1 AS n FROM mail_messages)",
        params![
            l.folder,
            l.from.0,
            l.from.1,
            l.to,
            l.subject,
            l.came.format("%Y-%m-%dT%H:%M:%SZ").to_string()
        ],
    )
    .unwrap();
    conn.last_insert_rowid()
}

const SHOP: (&str, &str) = ("Corner Shop", "orders@corner-shop.example");
const TOM: (&str, &str) = ("Tom Reed", "tom@pier4.example");

fn terms(all: &[&str]) -> Vec<String> {
    all.iter().map(|t| t.to_string()).collect()
}

fn from(all: &[&str]) -> When {
    When {
        from: terms(all),
        ..When::default()
    }
}

fn subject(all: &[&str]) -> When {
    When {
        subject: terms(all),
        ..When::default()
    }
}

fn draft(when: When, does: Does) -> RuleDraft {
    RuleDraft {
        source_id: A.into(),
        said: "Put receipts in Receipts".into(),
        when,
        does,
        at_provider: false,
    }
}

fn to_folder(folder: i64) -> Does {
    Does {
        folder: Some(folder),
        ..Does::default()
    }
}

fn found(conn: &Connection, when: &When) -> usize {
    would_catch(conn, A, when, false).unwrap().count
}

#[test]
fn words_are_looked_for_whole_and_in_their_order() {
    let (conn, _dir) = store();
    put(&conn, &letter(SHOP, "Your receipt for order 4471"));
    put(&conn, &letter(TOM, "Joanna's plans, Pier 4"));
    for (when, count) in [
        (subject(&["receipt"]), 1),
        (subject(&["RECEIPT"]), 1),
        (subject(&["order 4471"]), 1),
        (subject(&["4471 order"]), 0),
        (subject(&["receipts", "pier 4"]), 1),
        (subject(&["anna", "joan"]), 0),
        (from(&["corner shop"]), 1),
        (from(&["corner-shop.example"]), 1),
        (from(&["@pier4.example"]), 1),
        (from(&["tom@pier4.example"]), 1),
        (from(&["om@pier4.example"]), 0),
        (from(&["shop", "tom"]), 2),
        (
            When {
                subject: terms(&["pier"]),
                ..from(&["shop"])
            },
            0,
        ),
        (
            When {
                to: terms(&["mia"]),
                ..from(&["tom"])
            },
            1,
        ),
        (
            When {
                to: terms(&["ann"]),
                ..from(&["tom"])
            },
            0,
        ),
    ] {
        assert_eq!(found(&conn, &when), count, "{when:?}");
    }
    // The other account's mail isn't looked at.
    assert_eq!(
        would_catch(&conn, G, &from(&["tom"]), false).unwrap().count,
        0
    );
}

#[test]
fn files_and_newsletters_are_kinds_of_mail() {
    let (conn, _dir) = store();
    let (one, other) = (
        put(&conn, &letter(SHOP, "One")),
        put(&conn, &letter(SHOP, "Two")),
    );
    conn.execute(
        "UPDATE mail_messages SET files = '[{\"name\": \"a.pdf\", \"size\": 1}]' WHERE id = ?1",
        [one],
    )
    .unwrap();
    conn.execute(
        "UPDATE mail_messages SET list_id = 'shop' WHERE id = ?1",
        [other],
    )
    .unwrap();
    let files = When {
        files: true,
        ..When::default()
    };
    let newsletters = When {
        newsletters: true,
        ..When::default()
    };
    assert_eq!(found(&conn, &files), 1);
    let caught = would_catch(&conn, A, &newsletters, false).unwrap();
    assert_eq!(
        caught.some.iter().map(|m| m.id).collect::<Vec<_>>(),
        [other]
    );
}

#[test]
fn before_the_yes_it_says_what_it_would_have_caught() {
    let (conn, _dir) = store();
    for (n, folder) in [1, 1, 2, 3, 4, 1, 1, 1, 1].into_iter().enumerate() {
        put(
            &conn,
            &Letter {
                folder,
                came: at(1 + n as u32, 9),
                ..letter(SHOP, "Receipt")
            },
        );
    }
    let caught = would_catch(&conn, A, &subject(&["receipt"]), false).unwrap();
    // Not what is in the bin, nor what they sent.
    assert_eq!((caught.count, caught.inbox, caught.some.len()), (7, 6, 6));
    assert!(caught.some[0].received_at > caught.some[1].received_at);
    assert!(would_catch(&conn, A, &When::default(), false).is_err());
    assert!(would_catch(&conn, A, &subject(&[" ", "?!"]), false).is_err());
}

fn todo(conn: &Connection, now: DateTime<Utc>) -> Vec<(i64, Option<i64>, bool, usize)> {
    work(conn, A, now)
        .unwrap()
        .iter()
        .map(|w| (w.mail, w.folder, w.read, w.rules.len()))
        .collect()
}

#[test]
fn a_rule_is_for_what_comes_after_it_and_once_for_each_mail() {
    let (conn, _dir) = store();
    put(&conn, &letter(SHOP, "Receipt from before"));
    let rule = save_rule(
        &conn,
        None,
        &draft(subject(&["receipt"]), to_folder(2)),
        None,
        at(29, 10),
    )
    .unwrap();
    assert_eq!(todo(&conn, at(29, 11)), []);
    let new = put(
        &conn,
        &Letter {
            came: at(29, 12),
            ..letter(SHOP, "Receipt")
        },
    );
    put(
        &conn,
        &Letter {
            came: at(29, 12),
            ..letter(TOM, "The boat")
        },
    );
    assert_eq!(todo(&conn, at(29, 13)), [(new, Some(2), false, 1)]);
    let work = work(&conn, A, at(29, 13)).unwrap();
    // Until it is said to be done it is there to do.
    assert_eq!(todo(&conn, at(29, 14)).len(), 1);
    worked(&conn, &[&work[0]], at(29, 14)).unwrap();
    assert_eq!(todo(&conn, at(29, 15)), []);
    let now = super::rule(&conn, rule).unwrap().unwrap();
    assert_eq!((now.caught, now.last_at.is_some()), (1, true));
    // The person put it back, and the server gave it a new number: it stays there.
    conn.execute("DELETE FROM mail_messages WHERE id = ?1", [new])
        .unwrap();
    put(
        &conn,
        &Letter {
            came: at(29, 12),
            ..letter(SHOP, "Receipt")
        },
    );
    conn.execute(
        "UPDATE mail_messages SET message_id = (SELECT mail FROM mail_ruled) WHERE id = (SELECT MAX(id) FROM mail_messages)",
        [],
    )
    .unwrap();
    assert_eq!(todo(&conn, at(29, 16)), []);
}

#[test]
fn the_first_rule_with_a_folder_decides_and_the_others_add_to_it() {
    let (conn, _dir) = store();
    let tag = store::make_tag(&conn, "Shop").unwrap().id;
    let tagged = Does {
        tag: Some(tag),
        read: true,
        ..Does::default()
    };
    for (when, does) in [
        (from(&["shop"]), tagged),
        (subject(&["receipt"]), to_folder(2)),
        (from(&["shop"]), to_folder(5)),
    ] {
        save_rule(&conn, None, &draft(when, does), None, at(29, 8)).unwrap();
    }
    let mail = put(&conn, &letter(SHOP, "Receipt"));
    let work = work(&conn, A, at(29, 10)).unwrap();
    assert_eq!(todo(&conn, at(29, 10)), [(mail, Some(2), true, 3)]);
    assert_eq!(work[0].tags, [tag]);
    // Mail that left the inbox is no longer theirs to file.
    conn.execute("UPDATE mail_messages SET folder_id = 5", [])
        .unwrap();
    assert_eq!(todo(&conn, at(29, 10)), []);
}

#[test]
fn a_gmail_mail_is_in_the_inbox_by_its_label() {
    let (conn, _dir) = store();
    let (one, other) = (
        put(
            &conn,
            &Letter {
                folder: 11,
                ..letter(TOM, "The boat")
            },
        ),
        put(
            &conn,
            &Letter {
                folder: 11,
                ..letter(TOM, "The boat")
            },
        ),
    );
    conn.execute(
        "INSERT INTO mail_labels(message_id, folder_id) VALUES (?1, 12), (?2, 13)",
        [one, other],
    )
    .unwrap();
    let rule = RuleDraft {
        source_id: G.into(),
        ..draft(from(&["tom"]), to_folder(13))
    };
    let id = save_rule(&conn, None, &rule, None, at(29, 8)).unwrap();
    let caught = would_catch(&conn, G, &rule.when, false).unwrap();
    assert_eq!((caught.count, caught.inbox), (2, 1));
    let mails = |work: Vec<Work>| work.iter().map(|w| w.mail).collect::<Vec<_>>();
    assert_eq!(mails(work(&conn, G, at(29, 10)).unwrap()), [one]);
    let rule = super::rule(&conn, id).unwrap().unwrap();
    assert_eq!(mails(work_now(&conn, &rule).unwrap()), [one]);
}

#[test]
fn a_rule_is_switched_off_changed_and_forgotten() {
    let (conn, _dir) = store();
    let rule = draft(subject(&["receipt"]), to_folder(2));
    let id = save_rule(&conn, None, &rule, None, at(29, 8)).unwrap();
    let came = |hour| {
        put(
            &conn,
            &Letter {
                came: at(29, hour),
                ..letter(SHOP, "Receipt")
            },
        )
    };
    turn_rule(&conn, id, false, None, at(29, 9)).unwrap();
    came(10);
    assert_eq!(todo(&conn, at(29, 11)), []);
    // On again, it leaves alone what came while it was off.
    turn_rule(&conn, id, true, None, at(29, 11)).unwrap();
    assert_eq!(todo(&conn, at(29, 12)), []);
    let later = came(13);
    assert_eq!(todo(&conn, at(29, 14)), [(later, Some(2), false, 1)]);
    // Said to be on when it is, it forgets nothing.
    turn_rule(&conn, id, true, None, at(29, 15)).unwrap();
    assert_eq!(todo(&conn, at(29, 16)).len(), 1);
    save_rule(
        &conn,
        Some(id),
        &draft(from(&["tom"]), to_folder(5)),
        None,
        at(29, 17),
    )
    .unwrap();
    assert_eq!(rules(&conn).unwrap().len(), 1);
    assert_eq!(todo(&conn, at(29, 18)), []);
    delete_rule(&conn, id).unwrap();
    assert!(rules(&conn).unwrap().is_empty());
    assert!(save_rule(&conn, Some(id), &rule, None, at(29, 17)).is_err());
}

#[test]
fn a_rule_without_its_folder_does_nothing_and_says_so() {
    let (conn, _dir) = store();
    save_rule(
        &conn,
        None,
        &draft(subject(&["receipt"]), to_folder(2)),
        None,
        at(29, 8),
    )
    .unwrap();
    put(&conn, &letter(SHOP, "Receipt"));
    conn.execute("DELETE FROM mail_folders WHERE id = 2", [])
        .unwrap();
    assert!(rules(&conn).unwrap()[0].lost);
    assert_eq!(todo(&conn, at(29, 10)), []);
    // And the account takes its rules along.
    conn.execute("DELETE FROM connector_sources WHERE id = ?1", [A])
        .unwrap();
    assert!(rules(&conn).unwrap().is_empty());
}

#[test]
fn what_makes_no_rule() {
    let (conn, _dir) = store();
    let ok = subject(&["receipt"]);
    for (when, does) in [
        (When::default(), to_folder(2)),
        (ok.clone(), Does::default()),
        // The bin, what was sent, the inbox, and another account's folder.
        (ok.clone(), to_folder(3)),
        (ok.clone(), to_folder(4)),
        (ok.clone(), to_folder(1)),
        (ok.clone(), to_folder(13)),
        (subject(&[&"x".repeat(TERM + 1)]), to_folder(2)),
    ] {
        assert!(
            save_rule(
                &conn,
                None,
                &draft(when.clone(), does.clone()),
                None,
                at(29, 8)
            )
            .is_err(),
            "{when:?} {does:?}"
        );
    }
    let kept = save_rule(
        &conn,
        None,
        &draft(subject(&[" receipt ", "Receipt", "\n"]), to_folder(2)),
        None,
        at(29, 8),
    )
    .unwrap();
    assert_eq!(rule(&conn, kept).unwrap().unwrap().when, ok);
}

/// A rule that runs in Gmail itself is kept with Gmail's id for it, and PM doesn't carry it out as well.
#[test]
fn pm_leaves_a_rule_that_runs_at_the_provider_to_it() {
    let (conn, _dir) = store();
    let mail = letter(SHOP, "Your receipt");
    let mut rule = draft(subject(&["receipt"]), to_folder(2));
    rule.at_provider = true;
    let id = save_rule(&conn, None, &rule, Some("ANe1"), at(29, 8)).unwrap();
    put(&conn, &mail);
    assert!(work(&conn, A, at(29, 10)).unwrap().is_empty());
    let kept = super::rule(&conn, id).unwrap().unwrap();
    assert!(kept.at_provider && kept.there.as_deref() == Some("ANe1"));
    turn_rule(&conn, id, false, None, at(29, 11)).unwrap();
    let off = super::rule(&conn, id).unwrap().unwrap();
    assert!(!off.on && off.at_provider && off.there.is_none());
    // Moved to PM, it is PM's work.
    rule.at_provider = false;
    save_rule(&conn, Some(id), &rule, None, at(29, 8)).unwrap();
    assert_eq!(work(&conn, A, at(29, 12)).unwrap().len(), 1);
}

/// Outlook looks for letters where PM looks for words, so what it would catch is worked out its way.
#[test]
fn outlook_finds_letters_inside_a_word() {
    let (conn, _dir) = store();
    super::super::link_outlook(&conn, "mia@example.org", false, false).unwrap();
    let outlook = "outlookmail:mia@example.org";
    conn.execute(
        "INSERT INTO mail_folders(id, source_id, path, name, role) VALUES (31, ?1, 'F1', 'Inbox', 'inbox')",
        [outlook],
    )
    .unwrap();
    put(
        &conn,
        &Letter {
            folder: 31,
            ..letter(("Joanna", "jo@example.org"), "Receipts")
        },
    );
    let count = |when: &When, there| would_catch(&conn, outlook, when, there).unwrap().count;
    for when in [from(&["ann"]), subject(&["receipt"])] {
        assert_eq!((count(&when, true), count(&when, false)), (1, 0));
    }
    put(&conn, &letter(("Joanna", "jo@example.org"), "Hello"));
    let gmail_like = would_catch(&conn, A, &from(&["ann"]), true).unwrap();
    assert_eq!(gmail_like.count, 0);
}
