// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail of a morning, over an invented mailbox. It is Tuesday 29-12-2026, 07:00 UTC.

use super::*;
use crate::assistant::daily::{set_choices, Choices};
use crate::mail::store::{NewMessage, Role};
use crate::mail::text::{Head, Party, Talk, Text};
use chrono::TimeZone;

const SAM: &str = "gmail:sam@example.org";
const WORK: &str = "outlookmail:work@example.org";
const ANN: (&str, &str) = ("Ann Reed", "ann@pier4.example");
const TOM: (&str, &str) = ("", "tom@pier4.example");
const ME: (&str, &str) = ("Sam", "sam@example.org");

struct Mailbox {
    conn: Connection,
    _dir: tempfile::TempDir,
    uid: std::cell::Cell<u32>,
}

fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 29, 7, 0, 0).unwrap()
}

fn mailbox() -> Mailbox {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    store::link_gmail(&conn, "sam@example.org", true, true).unwrap();
    store::link_outlook(&conn, "work@example.org", false, true).unwrap();
    for source in [SAM, WORK] {
        for role in [Role::Inbox, Role::Sent, Role::Junk] {
            conn.execute(
                "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?2, ?2)",
                [source, role.word()],
            )
            .unwrap();
        }
    }
    store::let_assistant(&conn, SAM, true).unwrap();
    Mailbox {
        conn,
        _dir: dir,
        uid: 1.into(),
    }
}

impl Mailbox {
    /// An unread mail in `talk`, at `at` ("28T09:00") of December. From Sam it is one they sent.
    fn put(&self, source: &str, from: (&str, &str), at: &str, talk: &str, text: &str) -> i64 {
        let uid = self.uid.replace(self.uid.get() + 1);
        let party = |(name, address): (&str, &str)| Party {
            name: name.into(),
            address: address.into(),
        };
        let (role, to) = match from {
            ME => (Role::Sent, ANN),
            _ => (Role::Inbox, ME),
        };
        let folder: i64 = self
            .conn
            .query_row(
                "SELECT id FROM mail_folders WHERE source_id = ?1 AND role = ?2",
                [source, role.word()],
                |r| r.get(0),
            )
            .unwrap();
        let mail = NewMessage {
            uid,
            remote_id: None,
            received_at: format!("2026-12-{at}:00Z"),
            seen: from == ME,
            flagged: false,
            answered: false,
            head: Head {
                message_id: Some(format!("m{uid}@pier4.example")),
                from: party(from),
                to: vec![party(to)],
                subject: if talk == "no subject" { "" } else { talk }.into(),
                talk: Talk::Named(talk.into()),
                ..Head::default()
            },
            shape: Default::default(),
        };
        store::put_messages(&self.conn, folder, vec![mail]).unwrap();
        let text = Text {
            text: text.into(),
            links: Vec::new(),
        };
        store::put_text(&self.conn, folder, uid, &text).unwrap();
        self.conn
            .query_row(
                "SELECT id FROM mail_messages WHERE folder_id = ?1 AND uid = ?2",
                rusqlite::params![folder, uid],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn today(&self) -> Today {
        today(&self.conn, now()).unwrap().unwrap()
    }

    /// New, waiting for Sam, waiting for somebody else.
    fn counts(&self) -> (usize, usize, usize) {
        let t = self.today();
        (t.new, t.you, t.others)
    }

    fn longest(&self) -> Vec<String> {
        let longest = self.today().longest;
        longest.into_iter().map(|w| w.subject).collect()
    }

    fn section(&self) -> Gathered {
        section(&self.conn, now(), chrono_tz::Asia::Tokyo).unwrap()
    }
}

#[test]
fn it_counts_conversations_and_names_what_has_waited_longest() {
    let m = mailbox();
    assert_eq!(m.counts(), (0, 0, 0));
    m.put(SAM, ANN, "26T09:00", "Keys", "Do you have mine?");
    m.put(SAM, ANN, "20T09:00", "Boat", "Shall we paint it?");
    m.put(SAM, TOM, "28T09:00", "Ladder", "Can I have it back?");
    m.put(SAM, ANN, "27T09:00", "Lunch", "Could you bring bread?");
    // Two mails of one conversation are one that is new, and it waits for nobody.
    m.put(SAM, TOM, "28T20:00", "Hedge", "It is cut.");
    m.put(SAM, TOM, "29T06:00", "Hedge", "And swept.");
    m.put(SAM, ME, "28T10:00", "Oars", "Where are they?");
    assert_eq!(m.counts(), (2, 4, 1));
    assert_eq!(m.longest(), ["Boat", "Keys", "Lunch"]);
}

#[test]
fn only_accounts_with_a_yes_are_looked_at() {
    let m = mailbox();
    m.put(WORK, ANN, "28T09:00", "Budget", "Can you check it?");
    assert_eq!(m.counts(), (0, 0, 0));
    assert!(m.section().items.is_empty());
    store::let_assistant(&m.conn, WORK, true).unwrap();
    assert_eq!(m.counts(), (1, 1, 0));
    store::let_assistant(&m.conn, WORK, false).unwrap();
    store::let_assistant(&m.conn, SAM, false).unwrap();
    assert!(today(&m.conn, now()).unwrap().is_none());
}

/// A phone counts every account, whatever its assistant may read.
#[test]
fn a_phone_looks_at_every_account() {
    let m = mailbox();
    m.put(WORK, ANN, "28T09:00", "Budget", "Can you check it?");
    store::let_assistant(&m.conn, SAM, false).unwrap();
    let all = store::every(&m.conn).unwrap();
    let t = store::today(&m.conn, &all, now()).unwrap();
    assert_eq!((t.new, t.you, t.others), (1, 1, 0));
}

#[test]
fn switched_off_nobody_is_told_of_mail() {
    let m = mailbox();
    m.put(SAM, ANN, "28T09:00", "Lunch", "Could you bring bread?");
    let off = Choices {
        mail: false,
        ..Choices::default()
    };
    set_choices(&m.conn, off).unwrap();
    assert!(today(&m.conn, now()).unwrap().is_none());
    assert!(m.section().items.is_empty());
}

#[test]
fn the_plan_is_told_who_waits_and_since_when_but_no_word_of_the_mail() {
    let m = mailbox();
    // Where the person is, it was Monday by then.
    let id = m.put(
        SAM,
        ANN,
        "20T23:30",
        "Boat",
        "Shall we paint the secret hull?",
    );
    m.put(SAM, TOM, "27T09:00", "no subject", "Are you there?");
    let section = m.section();
    let lines: Vec<&str> = section.items.iter().map(|i| i.text.as_str()).collect();
    assert_eq!(
        lines,
        [
            "Ann Reed has waited since Monday 2026-12-21 for an answer to the mail \"Boat\"",
            "tom@pier4.example has waited since Sunday 2026-12-27 for an answer to a mail without a subject",
        ]
    );
    let about = section.items[0].about.as_ref().unwrap();
    assert!(about.target == Target::Mail { id } && about.label == "Boat");
    assert!(!lines.concat().contains("hull"));
}

#[test]
fn a_new_mail_that_asks_nothing_leaves_what_the_plan_is_told_as_it_was() {
    let m = mailbox();
    m.put(SAM, ANN, "20T09:00", "Boat", "Shall we paint it?");
    let told = |m: &Mailbox| {
        let section = m.section();
        (
            section.note,
            section.items[0].text.clone(),
            section.items.len(),
        )
    };
    let before = told(&m);
    m.put(SAM, TOM, "29T06:00", "Hedge", "It is cut.");
    assert_eq!(m.today().new, 1);
    assert_eq!(told(&m), before);
}

#[test]
fn a_mail_is_over_once_it_is_answered_settled_or_gone() {
    let m = mailbox();
    let boat = m.put(SAM, ANN, "20T09:00", "Boat", "Shall we paint it?");
    let keys = m.put(SAM, ANN, "21T09:00", "Keys", "Do you have mine?");
    let lunch = m.put(SAM, ANN, "22T09:00", "Lunch", "Could you bring bread?");
    for id in [boat, keys, lunch] {
        assert!(!is_over(&m.conn, id).unwrap());
    }
    m.put(SAM, ME, "28T09:00", "Boat", "Yes, in blue.");
    store::settle(&m.conn, keys, false).unwrap();
    assert!(is_over(&m.conn, boat).unwrap() && is_over(&m.conn, keys).unwrap());
    assert_eq!(m.longest(), ["Lunch"]);
    store::settle(&m.conn, keys, true).unwrap();
    assert!(!is_over(&m.conn, keys).unwrap());
    m.conn
        .execute("DELETE FROM mail_messages WHERE id = ?1", [lunch])
        .unwrap();
    assert!(is_over(&m.conn, lunch).unwrap());
}

#[test]
fn it_goes_along_with_everything_else_for_the_plan() {
    let m = mailbox();
    let id = m.put(SAM, ANN, "20T09:00", "Boat", "Shall we paint it?");
    let ask = gather::Ask {
        mode: gather::Mode::Everything,
        room: crate::assistant::bundle::Room::for_window(None),
        contacts: false,
        zone: chrono_tz::Asia::Tokyo,
        now: now(),
        since: None,
    };
    let mail = |m: &Mailbox| {
        let read = gather::read(&m.conn, &ask).unwrap();
        let mut all = read.sections.into_iter().filter(|s| s.kind == Kind::Mail);
        let one = all.next().unwrap();
        assert!(all.next().is_none(), "one part on mail");
        one.items
    };
    let items = mail(&m);
    assert_eq!(items.len(), 1);
    assert!(items[0].about.as_ref().unwrap().target == Target::Mail { id });
    store::let_assistant(&m.conn, SAM, false).unwrap();
    assert!(mail(&m).is_empty());
}
