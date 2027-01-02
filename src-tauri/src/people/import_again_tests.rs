// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for bringing the same contact file in again (`contacts_sync::from_file`). Every person is invented: example.com addresses and
//! Ofcom drama-range numbers.

use rusqlite::Connection;
use serde_json::Value;

use super::import::{commit_file_in, commit_in, prepare, ImportOptions, ImportResult};
use super::tests::{add_source, count, store, text};
use super::vcard::parse_vcf;
use super::*;
use crate::contacts_sync::answers::{answer_conflict, ConflictAnswer, ConflictRef};
use crate::contacts_sync::status::{changes, ChangeItem};
use crate::people_google::merge::Conflict;

/// A file with one person, "Ada Park", and these lines.
fn ada(lines: &[&str]) -> String {
    let lines = lines.join("\r\n");
    format!("BEGIN:VCARD\r\nVERSION:3.0\r\nUID:ada-1\r\nFN:Ada Park\r\nN:Park;Ada;;;\r\n{lines}\r\nEND:VCARD\r\n")
}

fn bring_in(conn: &Connection, file: &str) -> ImportResult {
    let parsed = prepare(parse_vcf(file.as_bytes()));
    let options = ImportOptions::default();
    in_tx(conn, |tx| commit_file_in(tx, &parsed.cards, &options)).unwrap()
}

/// Ada, from her file's first reading.
fn first(conn: &Connection, lines: &[&str]) -> i64 {
    let result = bring_in(conn, &ada(lines));
    assert_eq!((result.added, result.asked), (1, 0));
    result.touched[0]
}

fn edit(conn: &Connection, id: i64, change: impl FnOnce(&mut PersonDraft)) {
    let p = get_person(conn, id).unwrap();
    let details = p.details.iter().map(|d| DetailDraft {
        id: Some(d.id),
        kind: d.kind.clone(),
        label: d.label.clone(),
        value: d.value.clone(),
        parts: d.parts.clone(),
        from_date: d.from_date.clone(),
        to_date: d.to_date.clone(),
        is_current: d.is_current,
        linked: None,
    });
    let mut draft = PersonDraft {
        display_name: p.display_name.clone(),
        given_name: p.given_name.clone(),
        family_name: p.family_name.clone(),
        notes: p.notes.clone(),
        born_on: p.born_on.clone(),
        starred: p.starred,
        details: details.collect(),
        ..PersonDraft::default()
    };
    change(&mut draft);
    update_person(conn, id, &draft, &p.updated_at).unwrap();
}

/// Change the one detail of this kind.
fn edit_value(conn: &Connection, id: i64, kind: &str, value: &str) {
    edit(conn, id, |d| {
        let row = d.details.iter_mut().find(|d| d.kind == kind).unwrap();
        row.value = value.into();
    });
}

fn values(conn: &Connection, id: i64, kind: &str) -> Vec<String> {
    let details = get_person(conn, id).unwrap().details.into_iter();
    let of_kind = details.filter(|d| d.kind == kind);
    of_kind.map(|d| d.value).collect()
}

/// The open questions, each with the link it is on.
fn asked(conn: &Connection) -> Vec<(i64, Conflict)> {
    let items = changes(conn, None).unwrap().into_iter();
    items
        .flat_map(|item| match item {
            ChangeItem::Conflicts {
                provider,
                acct,
                source_id,
                conflicts,
                ..
            } => {
                assert_eq!((provider.as_str(), acct.as_str()), (PROVIDER_VCARD, ""));
                conflicts.into_iter().map(|c| (source_id, c)).collect()
            }
            _ => Vec::new(),
        })
        .collect()
}

fn answer(conn: &Connection, (link, about): &(i64, Conflict), said: ConflictAnswer) {
    let which = ConflictRef {
        field: about.field.clone(),
        item_key: about.item_key.clone(),
        attribute: about.attribute.clone(),
    };
    in_tx(conn, |tx| answer_conflict(tx, *link, &which, said)).unwrap();
}

fn said(v: &Value) -> &str {
    v.as_str()
        .or_else(|| v.get("value")?.as_str())
        .unwrap_or("")
}

#[test]
fn what_changed_in_the_file_changes_in_pm() {
    let (_d, conn) = store();
    let id = first(
        &conn,
        &[
            "EMAIL;TYPE=HOME:ada@example.com",
            "TEL;TYPE=CELL:+44 20 7946 0101",
            "BDAY:1990-04-15",
            "NOTE:Likes tea",
        ],
    );
    add_source(&conn, id, "google", Some("people/c1"), "linked", None);
    let later = ada(&[
        "EMAIL;TYPE=HOME:ada.park@example.com",
        "TEL;TYPE=CELL:+44 20 7946 0101",
        "TEL;TYPE=WORK:+44 20 7946 0102",
        "BDAY:1990-04-16",
        "NOTE:Likes coffee",
    ]);
    let result = bring_in(&conn, &later);
    assert_eq!((result.updated, result.asked, result.kept.len()), (1, 0, 0));
    let p = get_person(&conn, id).unwrap();
    assert_eq!(values(&conn, id, "email"), ["ada.park@example.com"]);
    assert_eq!(values(&conn, id, "phone").len(), 2);
    assert_eq!(p.born_on.as_deref(), Some("1990-04-16"));
    assert_eq!(p.notes, "Likes coffee");
    // It goes on to the contact PM sends to.
    let due =
        "SELECT COUNT(*) FROM person_sources WHERE provider = 'google' AND dirty_at IS NOT NULL";
    assert_eq!(count(&conn, due), 1);
    // And once more, nothing is new.
    let again = bring_in(&conn, &later);
    assert_eq!((again.updated, again.unchanged), (0, 1));
}

#[test]
fn what_the_user_changed_stays_while_the_file_says_what_it_did() {
    let (_d, conn) = store();
    let lines = [
        "EMAIL:ada@example.com",
        "TEL:+44 20 7946 0101",
        "NOTE:Likes tea",
    ];
    let id = first(&conn, &lines);
    edit_value(&conn, id, "email", "new@example.com");
    edit(&conn, id, |d| {
        d.notes = "Likes cake".into();
        d.details.retain(|d| d.kind != "phone");
    });
    for _ in 0..2 {
        let result = bring_in(&conn, &ada(&lines));
        assert_eq!((result.unchanged, result.asked), (1, 0));
        // The number the user took off is not brought back, and the old address isn't either.
        assert_eq!(values(&conn, id, "email"), ["new@example.com"]);
        assert!(values(&conn, id, "phone").is_empty());
        assert_eq!(get_person(&conn, id).unwrap().notes, "Likes cake");
    }
}

#[test]
fn both_changed_is_asked_about() {
    for how in [
        ConflictAnswer::KeepPm,
        ConflictAnswer::UseGoogle,
        ConflictAnswer::KeepBoth,
    ] {
        let (_d, conn) = store();
        let id = first(&conn, &["EMAIL:ada@example.com", "BDAY:1990-04-15"]);
        edit_value(&conn, id, "email", "mine@example.com");
        edit(&conn, id, |d| d.born_on = Some("1991-04-15".into()));
        let file = ada(&["EMAIL:theirs@example.com", "BDAY:1990-04-16"]);
        // Brought in twice before anybody answers, it is asked once.
        for _ in 0..2 {
            let result = bring_in(&conn, &file);
            assert_eq!((result.asked, result.unchanged), (2, 1));
        }
        assert_eq!(values(&conn, id, "email"), ["mine@example.com"]);
        let open = asked(&conn);
        let words: Vec<_> = open
            .iter()
            .map(|(_, c)| (said(&c.pm), said(&c.google)))
            .collect();
        assert_eq!(
            words,
            [
                ("1991-04-15", "1990-04-16"),
                ("mine@example.com", "theirs@example.com")
            ]
        );
        let day = if how == ConflictAnswer::KeepBoth {
            ConflictAnswer::KeepPm
        } else {
            how
        };
        answer(&conn, &open[0], day);
        answer(&conn, &open[1], how);
        assert!(asked(&conn).is_empty());
        let (mails, born): (&[&str], _) = match how {
            ConflictAnswer::KeepPm => (&["mine@example.com"], "1991-04-15"),
            ConflictAnswer::UseGoogle => (&["theirs@example.com"], "1990-04-16"),
            ConflictAnswer::KeepBoth => (&["mine@example.com", "theirs@example.com"], "1991-04-15"),
        };
        assert_eq!(values(&conn, id, "email"), mails);
        assert_eq!(
            get_person(&conn, id).unwrap().born_on.as_deref(),
            Some(born)
        );
        // Answered is answered: the same file asks nothing more, and brings nothing back.
        let result = bring_in(&conn, &file);
        assert_eq!((result.asked, result.unchanged), (0, 1));
        assert_eq!(values(&conn, id, "email"), mails);
        // A file's card is never waiting to be sent.
        let waiting = "SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL";
        assert_eq!(count(&conn, waiting), 0);
    }
}

/// One attribute of an item: the label of a number.
#[test]
fn a_label_both_changed_is_asked_about_by_itself() {
    let (_d, conn) = store();
    let id = first(&conn, &["TEL;TYPE=HOME:+44 20 7946 0101"]);
    edit(&conn, id, |d| d.details[0].label = "Boat".into());
    bring_in(&conn, &ada(&["TEL;TYPE=WORK:+44 20 7946 0101"]));
    let open = asked(&conn);
    assert_eq!(open.len(), 1);
    assert_eq!(open[0].1.attribute.as_deref(), Some("label"));
    answer(&conn, &open[0], ConflictAnswer::UseGoogle);
    assert_eq!(get_person(&conn, id).unwrap().details[0].label, "work");
}

#[test]
fn what_a_file_leaves_out_is_not_taken_away_or_asked_about() {
    let (_d, conn) = store();
    let full = [
        "EMAIL;TYPE=HOME:ada@example.com",
        "TEL;TYPE=CELL:+44 20 7946 0101",
        "ORG:Example Ltd;Design",
        "TITLE:Chair",
        "BDAY:1990-04-15",
        "NOTE:Likes tea",
    ];
    let id = first(&conn, &full);
    let before = get_person(&conn, id).unwrap();
    // One program drops most of it, and the label of the address with it.
    let bare = bring_in(
        &conn,
        &ada(&["EMAIL:ada@example.com", "ORG:Example Ltd", "BDAY:--04-15"]),
    );
    assert_eq!((bare.unchanged, bare.asked), (1, 0));
    let after = get_person(&conn, id).unwrap();
    assert_eq!(after.updated_at, before.updated_at);
    assert_eq!(after.born_on.as_deref(), Some("1990-04-15"));

    // What the user changed meanwhile is no question either, and a full file after that isn't news.
    edit_value(&conn, id, "phone", "+44 20 7946 0109");
    edit(&conn, id, |d| d.notes = "Likes cake".into());
    for file in [ada(&[]), ada(&full)] {
        let result = bring_in(&conn, &file);
        assert_eq!((result.unchanged, result.asked), (1, 0));
        assert_eq!(values(&conn, id, "phone"), ["+44 20 7946 0109"]);
        assert_eq!(get_person(&conn, id).unwrap().notes, "Likes cake");
    }
    // A question that is open stays what it was when the next file says nothing of it.
    bring_in(&conn, &ada(&["NOTE:Likes coffee"]));
    assert_eq!(bring_in(&conn, &ada(&[])).asked, 1);
    assert_eq!(said(&asked(&conn)[0].1.google), "Likes coffee");
}

/// Another program writes the addresses in another order, and knows nothing of a job that has ended.
#[test]
fn the_order_in_a_file_says_nothing() {
    let (_d, conn) = store();
    let (a, b) = (
        "EMAIL;TYPE=HOME:ada@example.com",
        "EMAIL;TYPE=WORK:ada@example.org",
    );
    let id = first(&conn, &[a, b, "ORG:Example Ltd"]);
    edit(&conn, id, |d| {
        let job = d.details.iter_mut().find(|d| d.kind == "work").unwrap();
        job.is_current = false;
        job.to_date = Some("2025-12".into());
    });
    let result = bring_in(&conn, &ada(&[b, a, "ORG:Example Ltd"]));
    assert_eq!((result.unchanged, result.asked), (1, 0));
    assert_eq!(
        values(&conn, id, "email"),
        ["ada@example.com", "ada@example.org"]
    );
}

/// PM's own export, changed elsewhere and brought back: PM kept no copy of it, so what differs is asked.
#[test]
fn a_file_of_somebody_pm_never_read_one_of() {
    let (_d, conn) = store();
    let id = create_person(
        &conn,
        &PersonDraft {
            given_name: "Ada".into(),
            family_name: "Park".into(),
            display_name: "Ada Park".into(),
            notes: "Likes tea".into(),
            details: vec![DetailDraft {
                kind: "email".into(),
                value: "ada@example.com".into(),
                ..Default::default()
            }],
            ..Default::default()
        },
    )
    .unwrap();
    let uid = text(&conn, "SELECT uid FROM people");
    let file = |lines: &[&str]| ada(lines).replace("ada-1", &uid);
    let same = bring_in(&conn, &file(&["EMAIL:ada@example.com", "NOTE:Likes tea"]));
    assert_eq!((same.unchanged, same.asked), (1, 0));
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM person_sources"), 0);

    let other = file(&[
        "EMAIL:ada@example.com",
        "TEL:+44 20 7946 0101",
        "NOTE:Likes coffee",
    ]);
    let result = bring_in(&conn, &other);
    assert_eq!((result.updated, result.asked), (1, 1));
    assert_eq!(values(&conn, id, "phone").len(), 1);
    assert_eq!(said(&asked(&conn)[0].1.pm), "Likes tea");
    // From now on there is a copy to go by.
    answer(&conn, &asked(&conn)[0], ConflictAnswer::KeepPm);
    edit_value(&conn, id, "phone", "+44 20 7946 0109");
    assert_eq!(bring_in(&conn, &other).unchanged, 1);
    assert_eq!(values(&conn, id, "phone"), ["+44 20 7946 0109"]);
}

#[test]
fn a_name_changes_with_the_file_or_is_asked_about() {
    let (_d, conn) = store();
    let id = first(&conn, &[]);
    let named = |name: &str, parts: &str| {
        ada(&[])
            .replace("FN:Ada Park", &format!("FN:{name}"))
            .replace("N:Park;Ada", parts)
    };
    bring_in(&conn, &named("Ada Fern", "N:Fern;Ada"));
    assert_eq!(get_person(&conn, id).unwrap().display_name, "Ada Fern");
    edit(&conn, id, |d| {
        d.family_name = "Moss".into();
        d.display_name = "Ada Moss".into();
    });
    let result = bring_in(&conn, &named("Ada Reed", "N:Reed;Ada"));
    assert_eq!((result.asked, result.kept.len()), (1, 0));
    answer(&conn, &asked(&conn)[0], ConflictAnswer::UseGoogle);
    assert_eq!(get_person(&conn, id).unwrap().display_name, "Ada Reed");
    // Shown by a name of the user's own choosing, that stays, and the result says so.
    edit(&conn, id, |d| d.display_name = "Captain".into());
    let result = bring_in(&conn, &named("Ada Lake", "N:Lake;Ada"));
    assert_eq!(result.kept[0].fields, ["name"]);
    let p = get_person(&conn, id).unwrap();
    assert_eq!((&*p.display_name, &*p.family_name), ("Captain", "Lake"));
}

/// The imports from other services bring somebody in again as before: only what is missing.
#[test]
fn other_imports_only_fill_in() {
    let (_d, conn) = store();
    let id = first(&conn, &["EMAIL:ada@example.com", "NOTE:Likes tea"]);
    let parsed = prepare(parse_vcf(
        ada(&["EMAIL:new@example.com", "NOTE:Likes coffee"]).as_bytes(),
    ));
    let options = ImportOptions::default();
    let result = in_tx(&conn, |tx| commit_in(tx, &parsed.cards, &options)).unwrap();
    assert_eq!(result.kept[0].fields, ["notes"]);
    assert_eq!(values(&conn, id, "email").len(), 2);
    assert_eq!(get_person(&conn, id).unwrap().notes, "Likes tea");
}

/// A file can have a question about somebody, and its card is still no link that can be switched or retried.
#[test]
fn a_question_goes_with_the_person_and_their_trash() {
    let (_d, conn) = store();
    let id = first(&conn, &["NOTE:Likes tea"]);
    edit(&conn, id, |d| d.notes = "Likes cake".into());
    bring_in(&conn, &ada(&["NOTE:Likes coffee"]));
    let open = asked(&conn);
    assert!(crate::contacts_sync::answers::answer_deleted(
        &conn.unchecked_transaction().unwrap(),
        open[0].0,
        crate::contacts_sync::answers::DeletedAnswer::KeepInPmOnly
    )
    .is_err());
    trash_people(&conn, &[id], &[]).unwrap();
    assert!(asked(&conn).is_empty());
    restore_people(&conn, &[id]).unwrap();
    assert_eq!(asked(&conn).len(), 1);
    assert!(text(&conn, "SELECT conflicts FROM person_sources").contains("coffee"));
}
