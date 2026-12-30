// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tidying a made-up inbox.

use super::*;
use chrono::TimeZone;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const A: &str = "icloudmail:mia@example.org";
const G: &str = "gmail:ann@example.org";

fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 30, 12, 0, 0).unwrap()
}

/// An iCloud account with an inbox (1), Trips (2), an archive (3) and Sent (4), and a Gmail one with All mail
/// (11), an inbox (12) and Boat (13), where PM may not file yet.
fn store() -> (Connection, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    conn.execute_batch(&format!(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('{A}', 'icloud', 'mail', 'a', 'mia@example.org'), ('{G}', 'google', 'mail', 'g', 'ann@example.org'); \
         INSERT INTO mail_folders(id, source_id, path, name, role) VALUES (1, '{A}', 'INBOX', 'Inbox', 'inbox'), \
             (2, '{A}', 'Trips', 'Trips', 'other'), (3, '{A}', 'Archive', 'Archive', 'archive'), \
             (4, '{A}', 'Sent', 'Sent', 'sent'), (11, '{G}', '', 'All mail', 'all'), \
             (12, '{G}', 'INBOX', 'Inbox', 'inbox'), (13, '{G}', 'Label_1', 'Boat', 'other');"
    ))
    .unwrap();
    (conn, dir)
}

/// Put `count` mails of somebody in a folder, a day apart and the newest `days` days old.
fn put(conn: &Connection, folder: i64, who: (&str, &str), days: i64, count: i64) -> Vec<i64> {
    (0..count)
        .map(|n| {
            conn.execute(
                "INSERT INTO mail_messages(folder_id, uid, message_id, from_name, from_address, recipients, \
                     subject, received_at, seen, flagged, answered, files) \
                 SELECT ?1, n, 'm' || n, ?2, ?3, '{}', 'Hello ' || n, ?4, 1, 0, 0, '[]' \
                   FROM (SELECT COALESCE(MAX(uid), 0) + 1 AS n FROM mail_messages)",
                params![folder, who.0, who.1, stamp(now() - Duration::days(days + n))],
            )
            .unwrap();
            conn.last_insert_rowid()
        })
        .collect()
}

const SHOP: (&str, &str) = ("Corner Shop", "orders@shop.example");
const TOM: (&str, &str) = ("Tom Reed", "tom@pier4.example");
const MIA: (&str, &str) = ("Mia Hale", "mia-hale@gmail.com");

fn yes(who: &str, folder: i64, mails: &[i64]) -> Yes {
    Yes {
        source_id: A.into(),
        who: who.into(),
        name: "Corner Shop".into(),
        folder,
        mails: mails.to_vec(),
    }
}

fn told(look: &Look) -> Vec<(&str, usize, Option<i64>, &str)> {
    look.piles
        .iter()
        .map(|p| {
            (
                p.who.as_str(),
                p.mails.len(),
                p.folder,
                p.new_folder.as_str(),
            )
        })
        .collect()
}

#[test]
fn an_inbox_becomes_piles_with_the_folder_pm_expects() {
    let (conn, _dir) = store();
    put(&conn, 1, SHOP, 20, 4);
    put(&conn, 1, TOM, 30, 3);
    // Mail of his went to Trips before.
    put(&conn, 2, TOM, 90, 3);
    // From long ago, by three who wrote once.
    for n in 0..3 {
        put(&conn, 1, ("", &format!("p{n}@gmail.com")), 500, 1);
    }
    put(&conn, 1, MIA, 40, 1);
    let look = look(&conn, A, 14, now()).unwrap();
    assert_eq!(
        told(&look),
        [
            ("at:shop.example", 4, None, "Corner Shop"),
            ("at:pier4.example", 3, Some(2), "Tom Reed"),
            ("old", 3, Some(3), ""),
        ]
    );
    assert_eq!(look.rest, 1);
    // A folder that is called as the new one would be is that one.
    conn.execute(
        "UPDATE mail_folders SET name = 'corner shop' WHERE id = 2",
        [],
    )
    .unwrap();
    let again = super::look(&conn, A, 14, now()).unwrap();
    assert_eq!(again.piles[0].folder, Some(2));
}

#[test]
fn what_is_new_flagged_or_waits_on_the_person_stays_out() {
    let (conn, _dir) = store();
    let shop = put(&conn, 1, SHOP, 10, 8);
    // Ten to seventeen days old: four of them older than two weeks.
    let count = |days| look(&conn, A, days, now()).unwrap().piles[0].mails.len();
    assert_eq!((count(0), count(14)), (8, 3));
    conn.execute(
        "UPDATE mail_messages SET flagged = 1 WHERE id = ?1",
        [shop[7]],
    )
    .unwrap();
    assert_eq!(count(0), 7);
    // A question to them that nobody answered.
    conn.execute(
        "UPDATE mail_messages SET thread = 't', subject = 'Shall we?', \
             recipients = '{\"to\": [{\"name\": \"\", \"address\": \"mia@example.org\"}], \"cc\": []}' WHERE id = ?1",
        [shop[6]],
    )
    .unwrap();
    assert_eq!(count(0), 6);
    // An account PM may not file in has nothing to tidy.
    assert!(look(&conn, G, 0, now()).is_err());
}

#[test]
fn a_pile_left_alone_says_so_until_it_is_shown_again() {
    let (conn, _dir) = store();
    put(&conn, 1, SHOP, 20, 4);
    let left = || look(&conn, A, 14, now()).unwrap().piles[0].left;
    assert!(!left());
    leave(&conn, A, "at:shop.example", true).unwrap();
    leave(&conn, A, "at:shop.example", true).unwrap();
    assert!(left());
    leave(&conn, A, "at:shop.example", false).unwrap();
    assert!(!left());
}

#[test]
fn a_move_goes_on_until_no_mail_is_left_and_asks_for_none_twice() {
    let (conn, _dir) = store();
    let shop = put(&conn, 1, SHOP, 20, 5);
    let elsewhere = put(&conn, 2, SHOP, 20, 1);
    let mut asked = shop.clone();
    asked.extend(&elsewhere);
    asked.push(shop[0]);
    let id = begin(&conn, &yes("at:shop.example", 2, &asked), now()).unwrap();
    let the_move = || moves(&conn).unwrap().remove(0);
    assert_eq!((the_move().mails, the_move().to_go), (5, 5));
    assert_eq!(next(&conn).unwrap().unwrap().id, id);
    // What is about to move is in no pile, and in no second move.
    assert!(look(&conn, A, 14, now()).unwrap().piles.is_empty());
    assert!(begin(&conn, &yes("at:shop.example", 3, &shop), now()).is_err());
    assert_eq!(
        moves(&conn).unwrap().len(),
        1,
        "nothing is kept of a refused one"
    );

    let first = next_mails(&conn, id, 2).unwrap();
    assert_eq!(first.len(), 2);
    conn.execute(
        "UPDATE mail_messages SET folder_id = 2 WHERE id IN (?1, ?2)",
        [first[0], first[1]],
    )
    .unwrap();
    // PM was closed before it noted them: they aren't in the inbox, so they aren't asked for again.
    let second = next_mails(&conn, id, 2).unwrap();
    assert!(!second.iter().any(|m| first.contains(m)));
    went(&conn, id, &second, now()).unwrap();
    assert_eq!((the_move().state, the_move().to_go), (State::Moving, 1));
    // One that goes from PM's copy goes from the move.
    let last = next_mails(&conn, id, 2).unwrap();
    conn.execute("DELETE FROM mail_messages WHERE id = ?1", [last[0]])
        .unwrap();
    assert!(next_mails(&conn, id, 2).unwrap().is_empty());
    went(&conn, id, &[], now()).unwrap();
    assert_eq!(the_move().state, State::Done);
    assert!(next(&conn).unwrap().is_none());
    sweep_moves(&conn, now() + Duration::days(6)).unwrap();
    assert_eq!(moves(&conn).unwrap().len(), 1);
    sweep_moves(&conn, now() + Duration::days(8)).unwrap();
    assert!(moves(&conn).unwrap().is_empty());
}

#[test]
fn a_move_can_only_go_to_a_folder_of_its_account_that_holds_mail() {
    let (conn, _dir) = store();
    let shop = put(&conn, 1, SHOP, 20, 3);
    for folder in [1, 4, 13, 99] {
        assert!(
            begin(&conn, &yes("x", folder, &shop), now()).is_err(),
            "{folder}"
        );
    }
    assert!(begin(&conn, &yes("x", 3, &shop), now()).is_ok());
}

#[test]
fn a_move_is_stopped_goes_on_and_is_taken_back() {
    let (conn, _dir) = store();
    let shop = put(&conn, 1, SHOP, 20, 4);
    let tom = put(&conn, 1, TOM, 20, 4);
    let a = begin(&conn, &yes("a", 2, &shop), now()).unwrap();
    let b = begin(&conn, &yes("b", 2, &tom), now()).unwrap();
    let presses: Vec<i64> = moves(&conn).unwrap().iter().map(|m| m.press).collect();
    assert_ne!(
        presses[0], presses[1],
        "each is taken back by itself, also within a moment"
    );
    let state = |id| {
        moves(&conn)
            .unwrap()
            .into_iter()
            .find(|m| m.id == id)
            .map(|m| m.state)
    };
    let first = || next(&conn).unwrap().map(|m| m.id);

    stop(&conn, a, true).unwrap();
    assert_eq!((state(a), first()), (Some(State::Stopped), Some(b)));
    stop(&conn, a, false).unwrap();
    assert_eq!((state(a), first()), (Some(State::Moving), Some(a)));

    // One that fails lets the other by, and stands still after a few tries.
    stuck(&conn, a, "Busy.", 3).unwrap();
    assert_eq!(first(), Some(b));
    stuck(&conn, a, "Busy.", 3).unwrap();
    assert_eq!(state(a), Some(State::Moving));
    stuck(&conn, a, "Busy.", 3).unwrap();
    assert_eq!(state(a), Some(State::Stopped));

    // Back goes before forth. When that can't go on, it still knows which way it goes.
    take_back(&conn, a).unwrap();
    assert_eq!((state(a), first()), (Some(State::Back), Some(a)));
    assert!(next_mails(&conn, a, 9).unwrap().is_empty());
    stuck(&conn, a, "Busy.", 1).unwrap();
    assert_eq!(state(a), Some(State::BackStopped));
    stop(&conn, a, false).unwrap();
    assert_eq!(state(a), Some(State::Back));
    is_back(&conn, a, now()).unwrap();
    assert_eq!(state(a), None);

    // What couldn't be put back is told until the person closes it.
    take_back(&conn, b).unwrap();
    close_move(&conn, b).unwrap();
    assert_eq!(state(b), Some(State::Back), "not while it goes on");
    missed(&conn, b, "Some are gone.").unwrap();
    is_back(&conn, b, now()).unwrap();
    let left = moves(&conn).unwrap().remove(0);
    assert_eq!(
        (left.state, left.trouble.as_deref()),
        (State::Done, Some("Some are gone."))
    );
    close_move(&conn, b).unwrap();
    assert_eq!(state(b), None);
}

#[test]
fn every_state_is_read_as_it_is_written() {
    for state in State::EVERY {
        assert_eq!(State::read(state.word()), state);
        assert_eq!(serde_json::to_value(state).unwrap(), state.word());
    }
    assert_eq!(State::read("other"), State::Stopped);
}
