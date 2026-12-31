// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who waits for whom, over made-up mail.

use super::*;
use crate::mail::store::{self, NewMessage, Role, Scope, Wanted};
use crate::mail::text::{Head, Party, Talk, Text};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

fn at(day: u32, hour: u32) -> DateTime<Utc> {
    chrono::TimeZone::with_ymd_and_hms(&Utc, 2026, 12, day, hour, 0, 0).unwrap()
}

struct Mailbox {
    conn: Connection,
    _dir: tempfile::TempDir,
    inbox: i64,
    sent: i64,
    junk: i64,
    uid: std::cell::Cell<u32>,
}

/// An iCloud mailbox of Mia's, who also writes from another address of hers.
fn mailbox() -> Mailbox {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    let sign_in = store::SignIn {
        address: "Mia@example.org".into(),
        login: "mia".into(),
        files: false,
        sends: false,
        rules: false,
        name: String::new(),
        assistant: None,
        server: None,
        sends_by: None,
    };
    store::link(&conn, "mia@example.org", &sign_in).unwrap();
    let folder = |path: &str, role: Role| {
        conn.execute(
            "INSERT INTO mail_folders(source_id, path, name, role) VALUES ('icloudmail:mia@example.org', ?1, ?1, ?2)",
            [path, role.word()],
        )
        .unwrap();
        conn.last_insert_rowid()
    };
    let (inbox, sent, junk) = (
        folder("INBOX", Role::Inbox),
        folder("Sent Messages", Role::Sent),
        folder("Junk", Role::Junk),
    );
    Mailbox {
        conn,
        _dir: dir,
        inbox,
        sent,
        junk,
        uid: 1.into(),
    }
}

struct Said<'a> {
    folder: i64,
    from: &'a str,
    to: &'a str,
    cc: &'a str,
    id: &'a str,
    after: &'a [&'a str],
    subject: &'a str,
    text: &'a str,
    list: Option<&'a str>,
    when: DateTime<Utc>,
}

impl Mailbox {
    fn tom<'a>(&self, id: &'a str, text: &'a str) -> Said<'a> {
        Said {
            folder: self.inbox,
            from: "tom@pier4.example",
            to: "mia@example.org",
            cc: "",
            id,
            after: &[],
            subject: "The room",
            text,
            list: None,
            when: at(20, 9),
        }
    }

    fn mia<'a>(&self, id: &'a str, text: &'a str) -> Said<'a> {
        Said {
            folder: self.sent,
            from: "mia@example.org",
            to: "tom@pier4.example",
            ..self.tom(id, text)
        }
    }

    fn put(&self, m: Said<'_>) -> i64 {
        let uid = self.uid.replace(self.uid.get() + 1);
        let party = |address: &str| Party {
            name: String::new(),
            address: address.into(),
        };
        let many = |all: &str| all.split_whitespace().map(party).collect::<Vec<_>>();
        let message = NewMessage {
            uid,
            remote_id: None,
            received_at: stamp(m.when),
            seen: true,
            flagged: false,
            answered: false,
            head: Head {
                from: party(m.from),
                to: many(m.to),
                cc: many(m.cc),
                subject: m.subject.into(),
                sent: None,
                message_id: Some(m.id.into()),
                list: m.list.map(str::to_string),
                talk: Talk::After(m.after.iter().map(|s| s.to_string()).collect()),
            },
            shape: Default::default(),
        };
        store::put_messages(&self.conn, m.folder, vec![message]).unwrap();
        let text = Text {
            text: m.text.into(),
            links: Vec::new(),
        };
        store::put_text(&self.conn, m.folder, uid, &text).unwrap();
        let find = "SELECT id FROM mail_messages WHERE folder_id = ?1 AND uid = ?2";
        self.conn
            .query_row(find, params![m.folder, uid], |r| r.get(0))
            .unwrap()
    }

    fn on(&self, list: Waiting) -> Vec<i64> {
        let mut ids = ids(&self.conn, list, at(29, 12)).unwrap();
        ids.sort_unstable();
        ids
    }
}

const ASKED: &str = "Is the room free on Friday?";

#[test]
fn the_last_mail_of_a_conversation_says_who_waits() {
    let b = mailbox();
    let first = b.put(b.tom("1@x.example", ASKED));
    assert_eq!(
        (b.on(Waiting::You), b.on(Waiting::Others)),
        (vec![first], vec![])
    );
    // Mia answers with a question of her own.
    let back = b.put(Said {
        after: &["1@x.example"],
        subject: "Re: The room",
        when: at(21, 9),
        ..b.mia("2@x.example", "From two. How many are you?\n\nOn 20 December 2026 at 09:00, Tom wrote:\n> Is it free?")
    });
    assert_eq!(
        (b.on(Waiting::You), b.on(Waiting::Others)),
        (vec![], vec![back])
    );
    // And Tom ends it.
    b.put(Said {
        after: &["1@x.example", "2@x.example"],
        subject: "Re: The room",
        when: at(22, 9),
        ..b.tom("3@x.example", "Six of us. See you there!\n\nOn 21 December 2026 at 09:00,\nMia <mia@example.org>\nwrote:\n> How many are you?")
    });
    assert_eq!(
        (b.on(Waiting::You), b.on(Waiting::Others)),
        (vec![], vec![])
    );
}

#[test]
fn only_a_persons_mail_to_the_person_waits_on_them() {
    let b = mailbox();
    b.put(Said {
        to: "sue@pier4.example",
        cc: "mia@example.org",
        ..b.tom("copy@x.example", ASKED)
    });
    b.put(Said {
        list: Some("news.pier4.example"),
        ..b.tom("list@x.example", ASKED)
    });
    b.put(Said {
        from: "no-reply@pier4.example",
        ..b.tom("robot@x.example", ASKED)
    });
    b.put(Said {
        folder: b.junk,
        ..b.tom("spam@x.example", ASKED)
    });
    b.put(b.tom(
        "told@x.example",
        "The room is free. Please note the new door.",
    ));
    b.put(Said {
        when: at(1, 9) - chrono::Duration::days(40),
        ..b.tom("old@x.example", ASKED)
    });
    let answered = b.put(b.tom("answered@x.example", ASKED));
    b.conn
        .execute(
            "UPDATE mail_messages SET answered = 1 WHERE id = ?1",
            [answered],
        )
        .unwrap();
    assert!(b.on(Waiting::You).is_empty());
    let tagged = b.put(Said {
        to: "MIA+trips@example.org",
        ..b.tom("tag@x.example", ASKED)
    });
    // An address of hers that no account has, once she wrote from it.
    b.put(Said {
        from: "mia@old.example",
        ..b.mia("alias@x.example", "Here it is.")
    });
    let alias = b.put(Said {
        to: "mia@old.example",
        ..b.tom("to-alias@x.example", ASKED)
    });
    assert_eq!(b.on(Waiting::You), [tagged, alias]);
}

#[test]
fn what_the_person_wrote_waits_on_others_only_when_it_asks_them() {
    let b = mailbox();
    b.put(b.mia(
        "tell@x.example",
        "Here is the plan. If you have any questions, let me know.",
    ));
    b.put(Said {
        to: "mia@example.org",
        ..b.mia("self@x.example", ASKED)
    });
    b.put(Said {
        to: "noreply@pier4.example",
        ..b.mia("robot@x.example", ASKED)
    });
    assert!(b.on(Waiting::Others).is_empty());
    let asked = b.put(b.mia(
        "ask@x.example",
        "Here is the plan. Let me know what you think.",
    ));
    assert_eq!(b.on(Waiting::Others), [asked]);
}

#[test]
fn not_waiting_stays_until_a_newer_mail_comes() {
    let b = mailbox();
    let first = b.put(b.tom("1@x.example", ASKED));
    settle(&b.conn, first, false).unwrap();
    assert!(b.on(Waiting::You).is_empty());
    settle(&b.conn, first, true).unwrap();
    assert_eq!(b.on(Waiting::You), [first]);
    settle(&b.conn, first, false).unwrap();
    let second = b.put(Said {
        after: &["1@x.example"],
        when: at(21, 9),
        ..b.tom("2@x.example", "Or on Saturday?")
    });
    assert_eq!(b.on(Waiting::You), [second]);
}

#[test]
fn the_tab_lists_them_and_counts_them() {
    let b = mailbox();
    let recent = |m| Said {
        when: Utc::now() - chrono::Duration::days(2),
        ..m
    };
    let first = b.put(recent(b.tom("1@x.example", ASKED)));
    let news = b.put(recent(Said {
        list: Some("news.pier4.example"),
        ..b.tom("2@x.example", "Open day")
    }));
    b.conn
        .execute("UPDATE mail_messages SET seen = 0 WHERE id = ?1", [news])
        .unwrap();
    let asked = b.put(recent(b.mia("3@x.example", "And in May?")));
    let listed = |scope: Scope| -> Vec<i64> {
        let wanted = Wanted {
            scope,
            words: String::new(),
            unread_only: false,
            stacked: false,
            after: None,
        };
        store::list(&b.conn, &wanted)
            .unwrap()
            .rows
            .iter()
            .map(|r| r.id)
            .collect()
    };
    assert_eq!(listed(Scope::Waiting { list: Waiting::You }), [first]);
    let others = Scope::Waiting {
        list: Waiting::Others,
    };
    assert_eq!(listed(others), [asked]);
    // What she wrote says whom it went to, and what came doesn't.
    let to = |id| store::mail(&b.conn, id).unwrap().unwrap().0.row.to;
    assert_eq!(to(asked)[0].address, "tom@pier4.example");
    assert!(to(first).is_empty());
    assert_eq!(listed(Scope::Newsletters), [news]);
    let said = lists(&b.conn, Utc::now()).unwrap();
    assert_eq!(
        said,
        Lists {
            you: 1,
            others: 1,
            newsletters: 1,
            tags: Vec::new(),
            coming: false
        }
    );
    b.conn
        .execute("UPDATE mail_messages SET thread = NULL", [])
        .unwrap();
    assert!(lists(&b.conn, Utc::now()).unwrap().coming);
}

#[test]
fn what_asks() {
    for body in [
        "Is it free?",
        "Is it free (the large one)?)\nTom",
        "\u{51}\u{75}\u{e9}?",
        "\u{7a7a}\u{3044}\u{3066}\u{3044}\u{307e}\u{3059}\u{304b}\u{ff1f}",
        "Please confirm by Friday.",
        "Could you\nsend it over.",
        "I wrote: is it free?",
    ] {
        assert!(asks("Re: The room", body), "{body}");
    }
    for body in [
        "",
        "It is free.",
        "Look: https://pier4.example/room?day=5",
        "Please find it attached.",
        "Should you have any questions, please let me know.",
        "Fine.\n\nAm 3. Januar 2026 um 10:15 schrieb Tom <tom@pier4.example>:\nIst es frei?",
        "Fine.\n\n________________________________\nFrom: Tom\nIs it free?",
        "Fine.\nVon: Tom Reed\nIst es frei?",
        "Fine.\n> Is it free?",
        "Fine.\n--\nTom Reed. Questions?",
    ] {
        assert!(!asks("Re: Is it free?", body), "{body}");
    }
    assert!(asks("Lunch on Friday?", ""));
    assert!(!asks("AW: Lunch on Friday?", "Yes."));
}
