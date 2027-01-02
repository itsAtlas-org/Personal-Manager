// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What adds up and what doesn't, over made-up facts. Today is Wednesday, 11 November 2026, 10:00.

use super::*;

fn day(d: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 11, d).unwrap()
}

fn tom() -> Who {
    Who {
        id: 1,
        uid: "t".repeat(32),
        name: "Tom Okafor".into(),
    }
}

fn ada() -> Who {
    Who {
        id: 2,
        uid: "a".repeat(32),
        name: "Ada Brandt".into(),
    }
}

fn nothing() -> Facts {
    Facts {
        today: day(11),
        now: 10 * 60,
        things: Vec::new(),
        letters: Vec::new(),
        meetings: Vec::new(),
        booked: Vec::new(),
        on_projects: Vec::new(),
    }
}

fn task(id: i64, title: &str, due: Option<u32>) -> Thing {
    Thing {
        target: Target::Task { id },
        title: title.into(),
        project: Some("Tea house".into()),
        due: due.map(day),
        until_event: false,
        begun: false,
        people: Vec::new(),
    }
}

fn letter(id: i64, with: Who, waits: Waits, on: u32) -> Letter {
    Letter {
        id,
        with,
        waits,
        subject: "Cups and prices".into(),
        on: day(on),
        project: None,
    }
}

fn meeting(id: &str, on: u32, with: Vec<Who>) -> Meeting {
    Meeting {
        id: id.into(),
        title: "Tasting".into(),
        start: format!("2026-11-{on:02}T15:00:00Z"),
        all_day: false,
        day: day(on),
        with,
    }
}

/// Each reminder as its facts' kinds, with what they name.
fn told(facts: &Facts) -> Vec<Vec<String>> {
    let word = |f: &Fact| match f {
        Fact::Letter { who, waits, .. } => format!("{waits:?} {}", who.name),
        Fact::Due { title, days, .. } => format!("due {title} {days}"),
        Fact::Open { title, .. } => format!("open {title}"),
        Fact::Meeting { who, days, .. } => format!("meet {} {days}", who.name),
        Fact::More { count } => format!("more {count}"),
        Fact::Booked { minutes } => format!("booked {minutes}"),
    };
    reminders(facts)
        .iter()
        .map(|r| r.facts.iter().map(word).collect())
        .collect()
}

#[test]
fn no_reply_yet_and_the_deadline_is_friday() {
    let mut facts = nothing();
    facts.things = vec![Thing {
        people: vec![1],
        ..task(7, "Order the cups", Some(13))
    }];
    assert!(told(&facts).is_empty(), "a deadline alone is no news");
    facts.letters = vec![letter(3, tom(), Waits::Them, 6)];
    assert_eq!(told(&facts), [["Them Tom Okafor", "due Order the cups 2"]]);
    // The same facts the other way round: the answer that is missing is the person's.
    facts.letters[0].waits = Waits::You;
    assert_eq!(told(&facts), [["You Tom Okafor", "due Order the cups 2"]]);
    // Somebody it isn't for has nothing to do with it.
    facts.letters[0].with = ada();
    assert!(told(&facts).is_empty());
}

#[test]
fn only_what_is_due_soon_and_what_had_time_to_be_answered() {
    let with = |due: u32, on: u32| {
        let mut facts = nothing();
        facts.things = vec![Thing {
            people: vec![1],
            begun: true,
            ..task(7, "Order the cups", Some(due))
        }];
        facts.letters = vec![letter(3, tom(), Waits::Them, on)];
        told(&facts).len()
    };
    assert_eq!(with(16, 6), 1, "five days ahead");
    assert_eq!(with(17, 6), 0, "six");
    assert_eq!(with(9, 6), 1, "two days late");
    assert_eq!(with(13, 11), 0, "written today");
    assert_eq!(with(13, 10), 1, "yesterday, and it is urgent");
    assert_eq!(with(16, 10), 0, "yesterday, and it isn't");
    assert_eq!(with(16, 9), 1);
}

#[test]
fn without_a_person_on_it_the_project_has_to_be_plain() {
    let mut facts = nothing();
    facts.things = vec![Thing {
        begun: true,
        ..task(7, "Order the cups", Some(13))
    }];
    facts.letters = vec![letter(3, tom(), Waits::Them, 6)];
    assert!(told(&facts).is_empty(), "Tom is on no project");
    facts.on_projects = vec![(1, "Tea house".into())];
    assert_eq!(told(&facts).len(), 1, "his only project");
    facts.on_projects.push((1, "Harbour walk".into()));
    assert!(told(&facts).is_empty(), "which of the two is a guess");
    facts.letters[0].project = Some("Tea house".into());
    assert_eq!(told(&facts).len(), 1, "the subject says which");
    facts.letters[0].project = Some("Harbour walk".into());
    assert!(told(&facts).is_empty());
}

#[test]
fn a_mail_is_told_once_beside_what_is_due_first() {
    let mut facts = nothing();
    facts.on_projects = vec![(1, "Tea house".into())];
    facts.things = vec![
        Thing {
            begun: true,
            ..task(8, "Print the menu", Some(14))
        },
        Thing {
            begun: true,
            ..task(7, "Order the cups", Some(13))
        },
        Thing {
            people: vec![1],
            begun: true,
            ..task(9, "Choose the cups", Some(13))
        },
    ];
    facts.letters = vec![letter(3, tom(), Waits::Them, 6)];
    assert_eq!(told(&facts), [["Them Tom Okafor", "due Choose the cups 2"]]);
}

#[test]
fn it_says_when_they_meet_before_it_is_due() {
    let mut facts = nothing();
    facts.things = vec![Thing {
        people: vec![1],
        ..task(7, "Order the cups", Some(13))
    }];
    facts.letters = vec![letter(3, tom(), Waits::Them, 6)];
    facts.meetings = vec![
        meeting("e1", 12, vec![ada(), tom()]),
        meeting("e2", 13, vec![tom()]),
    ];
    assert_eq!(
        told(&facts),
        [vec![
            "Them Tom Okafor",
            "due Order the cups 2",
            "meet Tom Okafor 1"
        ],],
        "and the meeting's own reminder, which says less, is left out"
    );
    facts.meetings = vec![meeting("e3", 14, vec![tom()])];
    assert_eq!(told(&facts), [["Them Tom Okafor", "due Order the cups 2"]]);
}

#[test]
fn whom_you_meet_and_what_you_owe_them() {
    let mut facts = nothing();
    facts.meetings = vec![meeting("e1", 11, vec![tom(), ada()])];
    assert!(told(&facts).is_empty(), "a meeting alone is no news");
    facts.things = vec![
        Thing {
            people: vec![1],
            ..task(7, "The signed contract", None)
        },
        Thing {
            people: vec![1],
            ..task(8, "Much later", Some(30))
        },
    ];
    facts.letters = vec![
        letter(3, ada(), Waits::You, 2),
        letter(4, ada(), Waits::Them, 2),
    ];
    assert_eq!(
        told(&facts),
        [
            ["meet Tom Okafor 0", "open The signed contract"],
            ["meet Ada Brandt 0", "You Ada Brandt"],
        ]
    );
    // Of two meetings on the day, the next one says it.
    facts.meetings.push(meeting("e2", 11, vec![ada()]));
    assert_eq!(told(&facts).len(), 2);
    facts.meetings.pop();
    // The day after tomorrow is early enough to say it tomorrow.
    facts.meetings[0].day = day(13);
    assert!(told(&facts).is_empty());
    // A gathering is no meeting with anybody.
    facts.meetings[0].day = day(11);
    facts.meetings[0].with = (1..10).map(|id| Who { id, ..tom() }).collect();
    assert!(told(&facts).is_empty());
}

#[test]
fn not_started_and_tomorrow_is_full() {
    let mut facts = nothing();
    facts.now = 17 * 60;
    facts.things = vec![task(7, "The slides", Some(12))];
    assert!(
        told(&facts).is_empty(),
        "a day with nothing in it is time enough"
    );
    facts.booked = vec![
        (day(12), 9 * 60, 12 * 60),
        // Two at a time take the time once, and the evening is nobody's.
        (day(12), 10 * 60, 13 * 60),
        (day(12), 14 * 60, 18 * 60),
        (day(12), 19 * 60, 23 * 60),
    ];
    assert_eq!(told(&facts), [["due The slides 1", "booked 480"]]);
    facts.things[0].begun = true;
    assert!(told(&facts).is_empty());
    facts.things[0].begun = false;
    facts.things[0].due = Some(day(14));
    assert!(told(&facts).is_empty(), "three days off");
}

#[test]
fn a_late_afternoon_alone_is_no_full_calendar() {
    let mut facts = nothing();
    facts.now = 17 * 60;
    facts.things = vec![task(7, "The slides", Some(11))];
    facts.booked = vec![(day(11), 17 * 60, 18 * 60)];
    assert!(told(&facts).is_empty());
}

#[test]
fn the_day_of_the_event_it_is_for_is_no_time_to_work_on_it() {
    let mut facts = nothing();
    facts.booked = vec![(day(11), 10 * 60, 16 * 60)];
    facts.things = vec![task(7, "The slides", Some(12))];
    assert!(told(&facts).is_empty(), "all of tomorrow is free");
    facts.things[0].until_event = true;
    assert_eq!(told(&facts), [["due The slides 1", "booked 360"]]);
}

#[test]
fn a_full_calendar_is_one_reminder_however_much_it_stands_in_the_way_of() {
    let mut facts = nothing();
    facts.booked = vec![(day(11), 9 * 60, 18 * 60), (day(12), 9 * 60, 18 * 60)];
    facts.things = (1..=5)
        .map(|n| task(n, &format!("T{n}"), Some(12)))
        .collect();
    assert_eq!(
        told(&facts),
        [["due T1 1", "due T2 1", "due T3 1", "more 2", "booked 1020"]]
    );
}

#[test]
fn it_is_put_away_by_what_it_rests_on() {
    let mut facts = nothing();
    facts.things = vec![Thing {
        people: vec![1],
        ..task(7, "Order the cups", Some(13))
    }];
    facts.letters = vec![letter(3, tom(), Waits::Them, 6)];
    let key = |facts: &Facts| reminders(facts)[0].key.clone();
    let first = key(&facts);
    assert!(focus_shown::is_key(&first));
    facts.things[0].title = "Order the small cups".into();
    facts.today = day(12);
    assert_eq!(key(&facts), first, "another day or name is no news");
    facts.things[0].due = Some(day(12));
    assert_ne!(key(&facts), first, "a nearer deadline is");
}

#[test]
fn the_soonest_comes_first_and_then_what_rests_on_more() {
    let mut facts = nothing();
    let for_tom = |id, title: &str, due| Thing {
        people: vec![1],
        begun: true,
        ..task(id, title, Some(due))
    };
    facts.things = vec![
        for_tom(7, "Order the cups", 14),
        Thing {
            people: vec![2],
            ..for_tom(8, "Print the menu", 12)
        },
    ];
    facts.letters = vec![
        letter(3, tom(), Waits::Them, 6),
        letter(4, ada(), Waits::You, 6),
    ];
    assert_eq!(
        told(&facts),
        [
            ["You Ada Brandt", "due Print the menu 1"],
            ["Them Tom Okafor", "due Order the cups 3"]
        ]
    );
}

#[test]
fn it_says_what_cannot_wait_until_tomorrow() {
    let pressing = |due: u32, met: u32| {
        let mut facts = nothing();
        facts.things = vec![Thing {
            people: vec![2],
            begun: true,
            ..task(7, "Order the cups", Some(due))
        }];
        facts.letters = vec![
            letter(3, ada(), Waits::Them, 6),
            letter(4, tom(), Waits::You, 6),
        ];
        facts.meetings = vec![meeting("e1", met, vec![tom()])];
        let all = reminders(&facts);
        let of = |id: i64| {
            let about = |f: &Fact| matches!(f, Fact::Letter { href, .. } if href.ends_with(&format!("/{id}")));
            all.iter()
                .find(|r| r.facts.iter().any(about))
                .unwrap()
                .pressing
        };
        (of(3), of(4))
    };
    assert_eq!(pressing(12, 11), (true, true));
    assert_eq!(pressing(13, 12), (false, false));
}
