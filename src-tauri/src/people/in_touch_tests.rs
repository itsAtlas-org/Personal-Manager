// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Keeping in touch (#1689). Everyone here is invented.

use super::super::merge::{self, MergeChoices, Side};
use super::super::tests::{add_source, count, draft, person, store};
use super::super::timeline::{add_interaction, InteractionDraft};
use super::super::*;
use super::*;

fn every(word: &str) -> Every {
    Every::from_word(word).unwrap()
}

fn on(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

/// Set a period as if it was chosen on `since`.
fn set(conn: &Connection, id: i64, word: &str, since: &str) {
    keep(conn, &[id], Some(every(word))).unwrap();
    conn.execute(
        "UPDATE people SET touch_since = ?2 WHERE id = ?1",
        params![id, since],
    )
    .unwrap();
}

fn entry(conn: &Connection, kind: &str, date: &str, people: &[i64]) {
    add_interaction(
        conn,
        &InteractionDraft {
            kind: kind.into(),
            on_date: date.into(),
            people: people.to_vec(),
            ..Default::default()
        },
    )
    .unwrap();
}

fn to_reach(conn: &Connection, today: &str) -> Vec<(String, String)> {
    reach_out_on(conn, today, &Mail::default())
        .unwrap()
        .into_iter()
        .map(|r| (r.display_name, r.in_touch.due))
        .collect()
}

fn who(name: &str, due: &str) -> (String, String) {
    (name.into(), due.into())
}

#[test]
fn a_period_is_one_number_and_one_unit() {
    for word in ["P1D", "P6W", "P3M", "P1Y", "P365D"] {
        assert_eq!(every(word).word(), word);
    }
    for word in [
        "",
        "P",
        "PW",
        "6W",
        "P0W",
        "P366D",
        "P-1W",
        "P+1W",
        "P1Y6M",
        "PT1H",
        "P1.5W",
        "P6w",
        "PÄ",
        "P99999999999W",
    ] {
        assert!(Every::from_word(word).is_none(), "{word}");
    }
    assert_eq!(every("P1W").in_words(), "every week");
    assert_eq!(every("P6W").in_words(), "every 6 weeks");
}

#[test]
fn the_next_day_is_the_period_after_the_last_contact() {
    let due_on = |word, last: Option<&str>, snoozed: Option<&str>| {
        due(every(word), last.map(on), on("2025-06-01"), snoozed.map(on)).to_string()
    };
    assert_eq!(due_on("P6W", Some("2026-01-01"), None), "2026-02-12");
    // A month is a calendar month, and the last day stands in for one that isn't there.
    assert_eq!(due_on("P1M", Some("2026-01-31"), None), "2026-02-28");
    assert_eq!(due_on("P1Y", Some("2028-02-29"), None), "2029-02-28");
    // With nothing since the day it was chosen it counts from that day, so nobody is overdue at once.
    assert_eq!(due_on("P10D", None, None), "2025-06-11");
    assert_eq!(due_on("P10D", Some("2020-01-01"), None), "2025-06-11");
    // Put off, it waits; an earlier day changes nothing.
    assert_eq!(
        due_on("P6W", Some("2026-01-01"), Some("2026-03-01")),
        "2026-03-01"
    );
    assert_eq!(
        due_on("P6W", Some("2026-01-01"), Some("2026-01-02")),
        "2026-02-12"
    );
}

#[test]
fn a_meeting_a_call_or_a_message_is_contact_and_a_note_is_not() {
    let (_d, conn) = store();
    for (given, kind) in [
        ("Ann", "met"),
        ("Ben", "call"),
        ("Cleo", "message"),
        ("Dan", "note"),
    ] {
        let id = person(&conn, given, "Reed");
        set(&conn, id, "P1W", "2026-01-01");
        entry(&conn, kind, "2026-05-01", &[id]);
    }
    assert_eq!(
        to_reach(&conn, "2026-05-07"),
        [who("Dan Reed", "2026-01-08")]
    );
    // From the day itself on, the longest overdue first and then by name.
    assert_eq!(
        to_reach(&conn, "2026-05-08"),
        [
            who("Dan Reed", "2026-01-08"),
            who("Ann Reed", "2026-05-08"),
            who("Ben Reed", "2026-05-08"),
            who("Cleo Reed", "2026-05-08"),
        ]
    );
}

#[test]
fn nobody_is_asked_about_unless_the_user_said_so() {
    let (_d, conn) = store();
    let ann = person(&conn, "Ann", "Reed");
    let ben = person(&conn, "Ben", "Reed");
    let you = person(&conn, "Yuna", "Yu");
    entry(&conn, "met", "2020-01-01", &[ann, ben, you]);
    assert!(to_reach(&conn, "2026-05-08").is_empty());
    assert!(get_person(&conn, ann).unwrap().in_touch.is_none());

    // You can't be given one, and one you had before saying it is you is not asked about.
    set(&conn, you, "P1W", "2026-01-01");
    me::set_me(&conn, Some(you)).unwrap();
    assert!(to_reach(&conn, "2026-05-08").is_empty());
    assert_eq!(keep(&conn, &[you, ben], Some(every("P2W"))).unwrap(), 1);
    // Chosen today, so it isn't time yet, however long ago they met.
    assert!(reach_out(&conn, &Mail::default()).unwrap().is_empty());
    set(&conn, ben, "P2W", "2020-01-01");
    assert_eq!(
        to_reach(&conn, "2026-05-08"),
        [who("Ben Reed", "2020-01-15")]
    );

    // Nor anyone in Trash, until they are back.
    trash_people(&conn, &[ben], &[]).unwrap();
    assert!(to_reach(&conn, "2026-05-08").is_empty());
    restore_people(&conn, &[ben]).unwrap();
    assert_eq!(to_reach(&conn, "2026-05-08").len(), 1);

    // And off again.
    assert_eq!(keep(&conn, &[ben], None).unwrap(), 1);
    assert!(to_reach(&conn, "2026-05-08").is_empty());
    assert_eq!(
        count(
            &conn,
            "SELECT COUNT(*) FROM people WHERE id <> 3 AND \
               (touch_every IS NOT NULL OR touch_since IS NOT NULL OR touch_snoozed IS NOT NULL)"
        ),
        0
    );
}

#[test]
fn putting_it_off_waits_from_today_and_a_new_period_starts_anew() {
    let (_d, conn) = store();
    let ann = person(&conn, "Ann", "Reed");
    assert!(put_off(&conn, ann, every("P1W")).is_err());
    set(&conn, ann, "P1M", "2020-01-01");
    let until = put_off(&conn, ann, every("P1W")).unwrap();
    assert_eq!(on(&until), every("P1W").after(on(&zone_hint::today(&conn))));
    assert!(reach_out(&conn, &Mail::default()).unwrap().is_empty());
    assert_eq!(to_reach(&conn, &until), [who("Ann Reed", &until)]);

    // The same period again changes nothing, another one begins today and is put off no more.
    assert_eq!(keep(&conn, &[ann], Some(every("P1M"))).unwrap(), 0);
    let due_now = || of(&conn, ann, &Mail::default()).unwrap().unwrap().due;
    assert_eq!(due_now(), until);
    assert_eq!(keep(&conn, &[ann], Some(every("P2D"))).unwrap(), 1);
    let today = on(&zone_hint::today(&conn));
    assert_eq!(due_now(), every("P2D").after(today).to_string());
}

#[test]
fn choosing_a_period_marks_nobody_for_sending_and_an_open_editor_hears_of_it() {
    let (_d, conn) = store();
    let ann = person(&conn, "Ann", "Reed");
    add_source(&conn, ann, "google", Some("people/c1"), "linked", None);
    conn.execute("UPDATE person_sources SET dirty_at = NULL", [])
        .unwrap();
    let before = get_person(&conn, ann).unwrap().updated_at;
    keep(&conn, &[ann], Some(every("P6W"))).unwrap();
    put_off(&conn, ann, every("P1W")).unwrap();
    assert_eq!(
        count(
            &conn,
            "SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"
        ),
        0
    );
    let p = get_person(&conn, ann).unwrap();
    assert!(p.updated_at > before);
    // A save of the record leaves it alone: the editor doesn't hold it.
    update_person(&conn, ann, &draft("Annie", "Reed"), &p.updated_at).unwrap();
    assert_eq!(
        get_person(&conn, ann).unwrap().in_touch.unwrap().every,
        every("P6W")
    );
}

#[test]
fn a_merge_keeps_the_more_frequent_and_its_undo_puts_both_back() {
    let choices = MergeChoices {
        name: Some(Side::Survivor),
        ..Default::default()
    };
    for (ours, theirs, kept) in [
        (None, Some("P6W"), Some("P6W")),
        (Some("P6W"), None, Some("P6W")),
        (Some("P1M"), Some("P2W"), Some("P2W")),
        (Some("P2W"), Some("P1M"), Some("P2W")),
        (None, None, None),
    ] {
        let (_d, conn) = store();
        let ann = person(&conn, "Ann", "Reed");
        let anna = person(&conn, "Anna", "Reed");
        for (id, word) in [(ann, ours), (anna, theirs)] {
            if let Some(word) = word {
                set(&conn, id, word, "2026-01-01");
            }
        }
        let word = |id| {
            get_person(&conn, id)
                .unwrap()
                .in_touch
                .map(|t| t.every.word())
        };
        let (_, step) = merge::merge_people(&conn, ann, anna, &choices).unwrap();
        assert_eq!(word(ann).as_deref(), kept);
        merge::undo_steps(&conn, &[step]).unwrap();
        assert_eq!(
            (word(ann).as_deref(), word(anna).as_deref()),
            (ours, theirs)
        );
    }
}

#[test]
fn a_mail_counts_where_it_may_be_seen_and_is_no_entry() {
    let (_d, conn) = store();
    let ann = person(&conn, "Ann", "Reed");
    let ben = person(&conn, "Ben", "Reed");
    for (id, address) in [(ann, "Ann@Example.com"), (ben, "ben@example.com")] {
        let mut d = draft("X", "Reed");
        d.details = vec![super::super::tests::detail("email", address)];
        update_person(&conn, id, &d, &get_person(&conn, id).unwrap().updated_at).unwrap();
    }
    // Nobody is looked up while nobody has a period.
    let none = Mail::look(&conn, None, |_| panic!("asked for nobody")).unwrap();
    assert!(none.with(ann).is_none());

    set(&conn, ann, "P1W", "2026-01-01");
    entry(&conn, "call", "2026-05-01", &[ann]);
    let mail = |at: &str| {
        Mail::look(&conn, None, |who| {
            assert_eq!(who, ["ann@example.com"]);
            Ok([(who[0].to_owned(), at.to_owned())].into())
        })
        .unwrap()
    };
    // Newer than the call, it moves the day; older, the call stays.
    let newer = of(&conn, ann, &mail("2026-05-06T10:00:00Z"))
        .unwrap()
        .unwrap();
    assert_eq!(
        (newer.last.as_deref(), newer.mail, newer.due.as_str()),
        (Some("2026-05-06"), true, "2026-05-13")
    );
    let older = of(&conn, ann, &mail("2026-04-06T10:00:00Z"))
        .unwrap()
        .unwrap();
    assert_eq!(
        (older.last.as_deref(), older.mail, older.due.as_str()),
        (Some("2026-05-01"), false, "2026-05-08")
    );
    assert!(
        reach_out_on(&conn, "2026-05-10", &mail("2026-05-06T10:00:00Z"))
            .unwrap()
            .is_empty()
    );
    assert_eq!(to_reach(&conn, "2026-05-10").len(), 1);
    assert_eq!(count(&conn, "SELECT COUNT(*) FROM interactions"), 1);
    // One person alone.
    set(&conn, ben, "P1W", "2026-01-01");
    Mail::look(&conn, Some(ben), |who| {
        assert_eq!(who, ["ben@example.com"]);
        Ok(HashMap::new())
    })
    .unwrap();
}

#[test]
fn a_period_a_later_pm_wrote_is_none_and_breaks_nothing() {
    let (_d, conn) = store();
    let ann = person(&conn, "Ann", "Reed");
    set(&conn, ann, "P1W", "2026-01-01");
    conn.execute("UPDATE people SET touch_every = 'P1M15D'", [])
        .unwrap();
    assert!(get_person(&conn, ann).unwrap().in_touch.is_none());
    assert!(to_reach(&conn, "2026-05-08").is_empty());
}
