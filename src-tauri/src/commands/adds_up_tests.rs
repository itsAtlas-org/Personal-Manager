// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What adds up, read out of a store with made-up people, mail, tasks and events. Wednesday, 11 November
//! 2026, 10:00 UTC.

use rusqlite::params;
use serde_json::{json, Value};

use super::*;
use crate::mail::store::{NewMessage, Role, SignIn};
use crate::mail::text::{Head, Party, Talk, Text};
use crate::people::{create_person, DetailDraft, PersonDraft};
use crate::tasks::TaskFields;

const MIA: &str = "mia@example.org";
const TOM: &str = "tom@pier4.example";

struct Desk {
    conn: Connection,
    _dir: tempfile::TempDir,
    inbox: i64,
    sent: i64,
}

fn now() -> DateTime<Utc> {
    "2026-11-11T10:00:00Z".parse().unwrap()
}

/// Mia's PM: her mailbox, her calendar, Tom in People and on the project "Tea house".
fn desk() -> (Desk, i64) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    let sign_in = SignIn {
        address: MIA.into(),
        login: "mia".into(),
        files: false,
        sends: false,
        rules: false,
        name: String::new(),
        assistant: None,
        server: None,
        sends_by: None,
    };
    store::link(&conn, MIA, &sign_in).unwrap();
    let folder = |path: &str, role: Role| {
        conn.execute(
            "INSERT INTO mail_folders(source_id, path, name, role) \
             VALUES ('icloudmail:mia@example.org', ?1, ?1, ?2)",
            [path, role.word()],
        )
        .unwrap();
        conn.last_insert_rowid()
    };
    let (inbox, sent) = (
        folder("INBOX", Role::Inbox),
        folder("Sent Messages", Role::Sent),
    );
    conn.execute_batch(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('gcal:mia@example.org', 'google', 'calendar', 'cal', 'mia@example.org'); \
         INSERT INTO calendars(id, source_id, provider, name) \
             VALUES ('main', 'gcal:mia@example.org', 'p', 'c');",
    )
    .unwrap();
    crate::projects::ensure_named(&conn, "Tea house").unwrap();
    let desk = Desk {
        conn,
        _dir: dir,
        inbox,
        sent,
    };
    let tom = desk.person("Tom", TOM);
    desk.on_project(tom, "Tea house");
    (desk, tom)
}

impl Desk {
    fn person(&self, name: &str, address: &str) -> i64 {
        let who = PersonDraft {
            given_name: name.into(),
            details: vec![DetailDraft {
                kind: "email".into(),
                value: address.into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        create_person(&self.conn, &who).unwrap()
    }

    fn on_project(&self, person: i64, project: &str) {
        self.conn
            .execute(
                "INSERT INTO person_projects(person_id, project_name) VALUES (?1, ?2)",
                params![person, project],
            )
            .unwrap();
    }

    fn task(&self, title: &str, due: Option<&str>) -> i64 {
        let fields = TaskFields {
            title: title.into(),
            why: None,
            project: Some("Tea house".into()),
            milestone_id: None,
            event_uid: None,
            do_start: None,
            do_end: None,
            deadline: due.map(str::to_owned),
            deadline_kind: "soft".into(),
            deadline_from: tasks::FROM_DATE.into(),
            lane: "foreground".into(),
            stack_id: None,
            parked: false,
        };
        tasks::add(&self.conn, &fields, tasks::SOURCE_USER).unwrap()
    }

    /// A mail that asks something, `days` ago.
    fn mail(&self, from: &str, to: &str, subject: &str, days: i64) -> i64 {
        let folder = if from == MIA { self.sent } else { self.inbox };
        let uid = 1 + self
            .conn
            .query_row("SELECT count(*) FROM mail_messages", [], |r| {
                r.get::<_, u32>(0)
            })
            .unwrap();
        let party = |address: &str| Party {
            name: String::new(),
            address: address.into(),
        };
        let message = NewMessage {
            uid,
            remote_id: None,
            received_at: (now() - Duration::days(days))
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            seen: true,
            flagged: false,
            answered: false,
            head: Head {
                from: party(from),
                to: vec![party(to)],
                cc: Vec::new(),
                subject: subject.into(),
                sent: None,
                message_id: Some(format!("{uid}@x.example")),
                list: None,
                talk: Talk::After(Vec::new()),
            },
            shape: Default::default(),
        };
        store::put_messages(&self.conn, folder, vec![message]).unwrap();
        let text = Text {
            text: "Which cups shall we take?".into(),
            links: Vec::new(),
        };
        store::put_text(&self.conn, folder, uid, &text).unwrap();
        self.conn
            .query_row(
                "SELECT id FROM mail_messages WHERE folder_id = ?1 AND uid = ?2",
                params![folder, uid],
                |r| r.get(0),
            )
            .unwrap()
    }

    /// An event of Mia's with these guests: an address, or "address no" for a decline.
    fn event(&self, id: &str, start: &str, end: &str, guests: &[&str]) {
        let mut list = vec![json!({ "email": MIA, "response": "accepted", "self": true })];
        for guest in guests {
            let (email, reply) = guest.split_once(' ').unwrap_or((guest, "yes"));
            let reply = if reply == "no" {
                "declined"
            } else {
                "accepted"
            };
            list.push(json!({ "email": email, "response": reply }));
        }
        self.conn
            .execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, end, all_day, uid, attendees) \
                 VALUES (?1, 'main', 'Tasting', ?2, ?3, 0, ?1, ?4)",
                params![id, start, end, json!(list).to_string()],
            )
            .unwrap();
    }

    fn all(&self, mail: bool) -> Vec<Reminder> {
        reminders(&self.conn, now(), mail).unwrap()
    }

    fn told(&self) -> Value {
        json!(self.all(true).iter().map(|r| &r.facts).collect::<Vec<_>>())
    }
}

fn uid(desk: &Desk, person: i64) -> String {
    desk.conn
        .query_row("SELECT uid FROM people WHERE id = ?1", [person], |r| {
            r.get(0)
        })
        .unwrap()
}

#[test]
fn no_answer_a_deadline_and_the_next_meeting_are_one_reminder() {
    let (desk, tom) = desk();
    let who = json!({ "uid": uid(&desk, tom), "name": "Tom" });
    let task = desk.task("Order the cups", Some("2026-11-13"));
    assert_eq!(desk.told(), json!([]));
    let mail = desk.mail(MIA, TOM, "Cups", 5);
    desk.event("e1", "2026-11-12T14:00:00Z", "2026-11-12T15:00:00Z", &[TOM]);
    assert_eq!(
        desk.told(),
        json!([[
            { "kind": "letter", "who": who, "waits": "them", "subject": "Cups", "on": "2026-11-06", "days": -5,
              "href": format!("#pm-open/mail/{mail}") },
            { "kind": "due", "title": "Order the cups", "project": "Tea house", "on": "2026-11-13",
              "days": 2, "begun": false, "href": format!("#pm-open/task/{task}") },
            { "kind": "meeting", "who": who, "title": "Tasting", "on": "2026-11-12", "start": "2026-11-12T14:00:00Z",
              "all_day": false, "days": 1, "href": "#pm-open/event/e1" },
        ]])
    );
    // Without the mail it is a task and a meeting, each of which says it alone.
    assert!(desk.all(false).is_empty());
}

#[test]
fn a_mail_that_was_answered_or_that_nobody_waits_for_adds_nothing() {
    let (desk, _) = desk();
    desk.task("Order the cups", Some("2026-11-13"));
    let mail = desk.mail(TOM, MIA, "Cups", 5);
    assert_eq!(desk.all(true).len(), 1);
    store::settle(&desk.conn, mail, false).unwrap();
    assert!(desk.all(true).is_empty());
    // One from long ago, and one from somebody who isn't in People.
    desk.mail(TOM, MIA, "Cups of old", 40);
    desk.mail("sue@pier4.example", MIA, "Tea house", 5);
    assert!(desk.all(true).is_empty());
}

#[test]
fn whom_a_task_is_for_counts_over_the_project() {
    let (desk, tom) = desk();
    let task = desk.task("Order the cups", Some("2026-11-13"));
    desk.mail(MIA, TOM, "Cups", 5);
    let ada = desk.person("Ada", "ada@example.org");
    crate::task_people::change(&desk.conn, task, &[ada], &[]).unwrap();
    assert!(desk.all(true).is_empty(), "it is for Ada, not for Tom");
    crate::task_people::change(&desk.conn, task, &[tom], &[ada]).unwrap();
    assert_eq!(desk.all(true).len(), 1);
    // And it is what Mia owes Tom when they meet, whatever day it is due.
    desk.task("The signed contract", None);
    let owed = desk.task("The price list", None);
    crate::task_people::change(&desk.conn, owed, &[tom], &[]).unwrap();
    desk.event("e1", "2026-11-11T14:00:00Z", "2026-11-11T15:00:00Z", &[TOM]);
    let facts = desk.told();
    let open = facts
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|r| r.as_array().unwrap());
    let open: Vec<_> = open
        .filter(|f| f["kind"] == "open")
        .map(|f| &f["title"])
        .collect();
    assert_eq!(open, ["The price list"]);
}

#[test]
fn what_is_done_parked_or_archived_is_no_deadline() {
    let (desk, _) = desk();
    let task = desk.task("Order the cups", Some("2026-11-13"));
    desk.mail(MIA, TOM, "Cups", 5);
    let count = || desk.all(true).len();
    assert_eq!(count(), 1);
    tasks::change_status(&desk.conn, task, tasks::STATUS_DONE).unwrap();
    assert_eq!(count(), 0);
    tasks::change_status(&desk.conn, task, tasks::STATUS_TODO).unwrap();
    desk.conn
        .execute(
            "UPDATE projects SET archived_at = 'x' WHERE name = 'Tea house'",
            [],
        )
        .unwrap();
    assert_eq!(count(), 0);
}

#[test]
fn a_milestone_counts_unless_its_tasks_say_it() {
    let (desk, _) = desk();
    let due = Some("2026-11-13".to_string());
    let id = milestones::add(&desk.conn, "Tea house", "Opening", due, None).unwrap();
    desk.mail(MIA, TOM, "Cups", 5);
    let titles = || {
        let facts = desk.told();
        let all = facts.as_array().unwrap().clone();
        all.iter()
            .map(|r| r[1]["title"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(titles(), ["Opening"]);
    let task = desk.task("Order the cups", Some("2026-11-14"));
    desk.conn
        .execute(
            "UPDATE tasks SET milestone_id = ?1 WHERE id = ?2",
            [id, task],
        )
        .unwrap();
    assert_eq!(titles(), ["Order the cups"]);
}

#[test]
fn whom_you_meet_today_and_whose_mail_waits() {
    let (desk, _) = desk();
    desk.mail(TOM, MIA, "Cups", 5);
    desk.event(
        "no",
        "2026-11-11T14:00:00Z",
        "2026-11-11T15:00:00Z",
        &["tom@pier4.example no"],
    );
    desk.event(
        "over",
        "2026-11-11T08:00:00Z",
        "2026-11-11T09:00:00Z",
        &[TOM],
    );
    assert!(
        desk.all(true).is_empty(),
        "he declined one, and the other is over"
    );
    desk.event("e1", "2026-11-11T16:00:00Z", "2026-11-11T17:00:00Z", &[TOM]);
    let facts = desk.told();
    assert_eq!(facts[0][0]["href"], "#pm-open/event/e1");
    assert_eq!(
        (&facts[0][1]["waits"], facts[0][1]["who"]["name"].as_str()),
        (&json!("you"), Some("Tom"))
    );
    assert!(desk.all(true)[0].pressing);
}

#[test]
fn not_started_and_tomorrow_is_full() {
    let (desk, _) = desk();
    desk.task("The slides", Some("2026-11-12"));
    desk.event("a", "2026-11-11T10:00:00Z", "2026-11-11T18:00:00Z", &[]);
    assert!(desk.all(true).is_empty(), "tomorrow is free");
    // It runs past midnight, and only the working day counts.
    desk.event("b", "2026-11-12T09:30:00Z", "2026-11-13T01:00:00Z", &[]);
    let facts = desk.told();
    assert_eq!(facts[0][0]["title"], "The slides");
    assert_eq!(
        facts[0][1],
        json!({ "kind": "booked", "minutes": 8 * 60 + 510 })
    );
    // What is only marked in the calendar takes no time.
    desk.conn
        .execute(
            "UPDATE calendar_events SET show_as = 'free' WHERE id = 'b'",
            [],
        )
        .unwrap();
    assert!(desk.all(true).is_empty());
}

#[test]
fn it_goes_until_tomorrow_or_until_the_facts_change_and_comes_back_on_undo() {
    let (desk, _) = desk();
    let task = desk.task("Order the cups", Some("2026-11-13"));
    desk.mail(MIA, TOM, "Cups", 5);
    let at = |days| {
        reminders(&desk.conn, now() + Duration::days(days), true)
            .unwrap()
            .len()
    };
    let key = desk.all(true)[0].key.clone();
    let go = |going| put_away(&desk.conn, now(), &key, going).unwrap();
    go(PutAway::Today);
    assert_eq!((at(0), at(1)), (0, 1));
    go(PutAway::Back);
    assert_eq!(at(0), 1);
    go(PutAway::AsItIs);
    assert_eq!((at(0), at(1)), (0, 0));
    desk.conn
        .execute(
            "UPDATE tasks SET deadline = '2026-11-12' WHERE id = ?1",
            [task],
        )
        .unwrap();
    assert_eq!(at(0), 1, "it is due a day earlier, which is news");
    assert!(put_away(&desk.conn, now(), "nonsense", PutAway::Today).is_err());
}

#[test]
fn nobody_in_trash_and_not_the_person_themselves() {
    let (desk, tom) = desk();
    desk.task("Order the cups", Some("2026-11-13"));
    desk.mail(MIA, TOM, "Cups", 5);
    crate::people::me::set_me(&desk.conn, Some(tom)).unwrap();
    assert!(desk.all(true).is_empty());
    crate::people::me::set_me(&desk.conn, None).unwrap();
    assert_eq!(desk.all(true).len(), 1);
    desk.conn
        .execute("UPDATE people SET trashed_at = 'x' WHERE id = ?1", [tom])
        .unwrap();
    assert!(desk.all(true).is_empty());
}

#[test]
fn whom_mia_put_on_an_event_is_met_and_a_colleagues_guests_are_not() {
    let (desk, tom) = desk();
    desk.mail(TOM, MIA, "Cups", 5);
    desk.event("e1", "2026-11-11T14:00:00Z", "2026-11-11T15:00:00Z", &[TOM]);
    desk.conn
        .execute(
            "UPDATE calendar_events SET attendees = '[{\"email\":\"tom@pier4.example\"}]'",
            [],
        )
        .unwrap();
    assert!(
        desk.all(true).is_empty(),
        "she isn't on it, so she doesn't meet him there"
    );
    crate::event_kept::keep_new(&desk.conn, "e1", &[tom], None).unwrap();
    assert_eq!(desk.all(true).len(), 1);
}
