// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Questions about an invented mailbox. It is Tuesday 29-12-2026, 12:00 UTC.

use super::*;
use crate::mail::store::{NewMessage, Role};
use crate::mail::text::{Head, Party, Talk, Text};

struct Mailbox {
    conn: Connection,
    _dir: tempfile::TempDir,
    inbox: i64,
    sent: i64,
    junk: i64,
    uid: std::cell::Cell<u32>,
}

const SAM: &str = "gmail:sam@example.org";
const ANN: (&str, &str) = ("Ann Reed", "ann@pier4.example");
const TOM: (&str, &str) = ("Tom Vale", "tom@pier4.example");

fn mailbox() -> Mailbox {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    store::link_gmail(&conn, "sam@example.org", true, true).unwrap();
    store::link_outlook(&conn, "work@example.org", false, true).unwrap();
    let folder = |role: Role| {
        conn.execute(
            "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?2, ?2)",
            [SAM, role.word()],
        )
        .unwrap();
        conn.last_insert_rowid()
    };
    let (inbox, sent, junk) = (folder(Role::Inbox), folder(Role::Sent), folder(Role::Junk));
    store::let_assistant(&conn, SAM, true).unwrap();
    Mailbox {
        conn,
        _dir: dir,
        inbox,
        sent,
        junk,
        uid: 1.into(),
    }
}

impl Mailbox {
    fn put(
        &self,
        folder: i64,
        from: (&str, &str),
        at: &str,
        seen: bool,
        subject: &str,
        text: &str,
    ) {
        let uid = self.uid.get();
        self.uid.set(uid + 1);
        let party = |(name, address): (&str, &str)| Party {
            name: name.into(),
            address: address.into(),
        };
        let mail = NewMessage {
            uid,
            remote_id: None,
            received_at: format!("2026-12-{at}:00Z"),
            seen,
            flagged: false,
            answered: false,
            head: Head {
                message_id: Some(format!("m{uid}@pier4.example")),
                from: party(from),
                to: vec![party(if folder == self.sent {
                    TOM
                } else {
                    ("Sam", "sam@example.org")
                })],
                subject: subject.into(),
                talk: Talk::Named(format!("t{uid}")),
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
    }

    fn filled() -> Self {
        let m = mailbox();
        m.put(m.inbox, ANN, "20T09:00", true, "Boat trip", "The invoice for the boat is 40.\n\nOn 3 December 2026 at 10:15, Sam wrote:\n> is it a secret?");
        m.put(
            m.inbox,
            ANN,
            "28T09:00",
            false,
            "Lunch",
            "Could you bring bread?",
        );
        m.put(
            m.inbox,
            TOM,
            "28T23:30",
            true,
            "Garden",
            "The invoice for the hedge is here.",
        );
        m.put(m.inbox, TOM, "29T08:00", false, "Ladder", "I put it back.");
        m.put(
            m.sent,
            ("Sam", "sam@example.org"),
            "27T10:00",
            true,
            "Keys",
            "I have your spare keys.",
        );
        m.put(
            m.junk,
            TOM,
            "29T09:00",
            false,
            "You won an invoice",
            "Click",
        );
        m
    }

    fn ask(&self, typed: &str, people: &[&str]) -> Option<Mails> {
        let today = NaiveDate::from_ymd_opt(2026, 12, 29).unwrap();
        let question = Question::read(typed, today);
        let people: Vec<String> = people.iter().map(|p| p.to_string()).collect();
        let asked = question
            .about
            .contains(&crate::assistant::bundle::Kind::Mail);
        look(
            &self.conn,
            &Wanted {
                question: &question,
                asked,
                at_google: false,
                people: &people,
                now: Utc.with_ymd_and_hms(2026, 12, 29, 12, 0, 0).unwrap(),
                today,
                zone: Tz::Europe__Amsterdam,
            },
        )
        .unwrap()
    }

    fn subjects(&self, typed: &str) -> Vec<String> {
        let found = self.ask(typed, &[]).map(|m| m.items).unwrap_or_default();
        let label = |i: Item| i.about.unwrap().label;
        found.into_iter().map(label).collect()
    }
}

#[test]
fn the_words_the_names_and_the_days_of_a_question_find_its_mail() {
    let m = Mailbox::filled();
    for (typed, found) in [
        (
            "what did the email from Ann say about the invoice?",
            vec!["Boat trip"],
        ),
        (
            "which mails mention an invoice?",
            vec!["Garden", "Boat trip"],
        ),
        ("any new emails?", vec!["Ladder", "Lunch"]),
        // 23:30 UTC on Monday is Tuesday in Amsterdam.
        ("what emails came in today?", vec!["Ladder", "Garden"]),
        ("which mail is waiting on me?", vec!["Lunch"]),
        ("did I email Tom about the keys?", vec!["Keys"]),
        (
            "show me my inbox",
            vec!["Ladder", "Garden", "Lunch", "Boat trip"],
        ),
        (
            "summarise my emails",
            vec!["Ladder", "Garden", "Lunch", "Boat trip"],
        ),
        // Not about mail, but one mail holds all of its words.
        ("how much was the boat invoice?", vec!["Boat trip"]),
        ("how much is a boat?", vec![]),
        ("how much is a boat in Rome?", vec![]),
    ] {
        assert_eq!(m.subjects(typed), found, "{typed}");
    }
    let none = m.ask("any mail about a violin?", &[]).unwrap();
    assert_eq!(none.items.len(), 4);
    assert!(none.note.unwrap().starts_with("No mail holds the words"));
}

#[test]
fn mail_is_found_in_german_hindi_and_chinese() {
    let m = Mailbox::filled();
    let (inbox, day) = (m.inbox, "10T09:00");
    m.put(
        inbox,
        ANN,
        day,
        true,
        "Rückgabe",
        "Der Schlüssel liegt hier.",
    );
    m.put(inbox, ANN, day, true, "किराया", "मकान का किराया भेज दिया है।");
    m.put(inbox, ANN, day, true, "合同", "租房合同在附件里。");
    for (typed, found) in [
        ("Welche Mail erwähnt den Schlüssel?", "Rückgabe"),
        ("किराया वाला ईमेल दिखाओ", "किराया"),
        ("关于合同的邮件", "合同"),
    ] {
        assert_eq!(m.subjects(typed), [found], "{typed}");
    }
    for typed in ["Gibt es neue Mails?", "क्या कोई नया ईमेल है?", "有新邮件吗？"]
    {
        assert_eq!(m.subjects(typed), ["Ladder", "Lunch"], "{typed}");
    }
}

#[test]
fn a_contact_is_found_by_the_name_on_the_mail() {
    let m = Mailbox::filled();
    let mails = m.ask("any emails from auntie?", &["Ann Reed"]).unwrap();
    assert_eq!(mails.items.len(), 2);
    assert!(mails
        .items
        .iter()
        .all(|i| i.text.contains("ann@pier4.example")));
}

#[test]
fn a_line_says_who_when_and_what_without_what_it_quotes() {
    let m = Mailbox::filled();
    let line = |typed: &str| m.ask(typed, &[]).unwrap().items.remove(0).text;
    assert_eq!(
        line("the email about the boat"),
        "Sunday 2026-12-20 10:00, from Ann Reed <ann@pier4.example>: \"Boat trip\". The invoice for the boat is 40."
    );
    assert_eq!(
        line("the email about the keys"),
        "Sunday 2026-12-27 11:00, the user wrote to Tom Vale <tom@pier4.example>: \"Keys\". I have your spare keys."
    );
    assert!(line("any new emails?").contains(", unread: "));
}

#[test]
fn an_account_without_a_yes_is_not_read_and_only_counted() {
    let m = Mailbox::filled();
    let all = holds(&m.conn).unwrap();
    assert_eq!(
        (all.addresses.as_slice(), all.mails, all.kept),
        (["sam@example.org".to_string()].as_slice(), 5, 1)
    );
    store::let_assistant(&m.conn, SAM, false).unwrap();
    let none = m.ask("any new emails?", &[]).unwrap();
    assert!(none.items.is_empty() && none.note.unwrap().contains("hasn't let"));
    assert!(m.ask("how much was the boat invoice?", &[]).is_none());
    assert!(!may_be_read(&m.conn).unwrap());
    assert_eq!(holds(&m.conn).unwrap().mails, 0);
}

/// The check for what may be seen is in `for_chat.rs`, so nothing else may look here.
#[test]
fn only_the_look_up_asks_for_mail() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut left = vec![root];
    while let Some(dir) = left.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                left.push(path);
                continue;
            }
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            // The list of sources asks it how many there are, and reads none.
            let may = [
                "for_chat.rs",
                "for_chat_tests.rs",
                "mail_found_tests.rs",
                "sources.rs",
            ];
            if name.ends_with(".rs") && !may.contains(&name.as_str()) {
                let mut source = std::fs::read_to_string(&path).unwrap();
                if name == "gather.rs" {
                    // The days of the last mails, for whom the person keeps in touch with (#1689).
                    source = source.replacen("mail_found::last_with(conn, who)", "", 1);
                }
                assert!(!source.contains("mail_found::"), "{name} looks in the mail");
            }
        }
    }
}

/// Whom the person keeps in touch with: when their last mail was, out of the accounts that may be read.
#[test]
fn the_last_mail_with_somebody_needs_the_accounts_yes() {
    let m = Mailbox::filled();
    let last = || last_with(&m.conn, &[ANN.1]).unwrap().remove(ANN.1);
    assert_eq!(last().as_deref(), Some("2026-12-28T09:00:00Z"));
    store::let_assistant(&m.conn, SAM, false).unwrap();
    assert_eq!(last(), None);
}

mod in_a_chat {
    use super::super::super::access::{self, Access, Area};
    use super::super::super::for_chat::{self, Ask, Found, Reader};
    use super::*;

    fn ask<'a>(
        reader: Reader,
        typed: &'a str,
        scope: Option<&'a str>,
        access: &'a Access,
    ) -> Ask<'a> {
        Ask {
            reader,
            typed,
            before: None,
            answer: None,
            scope,
            pinned: &[],
            now: Utc.with_ymd_and_hms(2026, 12, 29, 12, 0, 0).unwrap(),
            zone: Tz::UTC,
            access,
        }
    }

    fn found(m: &Mailbox, areas: &[Area], scope: Option<&str>, typed: &str) -> Found {
        let access = Access::of(areas.iter().copied());
        for_chat::look_up(&m.conn, &ask(Reader::Chat, typed, scope, &access)).unwrap()
    }

    const ALL_BUT_MAIL: [Area; 6] = [
        Area::Calendar,
        Area::Work,
        Area::Files,
        Area::People,
        Area::Notes,
        Area::Learned,
    ];

    use crate::google_live::{self, gmail::Mail, Own, Part};

    fn at_google(conn: &Connection) {
        google_live::link(conn, Part::Gmail, "sam@example.org").unwrap();
        google_live::turn(conn, true).unwrap();
    }

    fn letter(id: &str, subject: &str, text: &str) -> Mail {
        Mail {
            id: id.into(),
            account: "sam@example.org".into(),
            from: (ANN.0.into(), ANN.1.into()),
            to: vec![(String::new(), "sam@example.org".into())],
            sent: false,
            unread: false,
            subject: subject.into(),
            at: "2021-05-03T09:00:00Z".into(),
            text: text.into(),
            url: Some(format!("https://mail.google.com/mail/#all/{id}")),
        }
    }

    /// Gmail is searched at Google only for what may see mail, and only once that is on.
    #[test]
    fn what_to_look_for_in_gmail_takes_the_same_yes() {
        let m = Mailbox::filled();
        let typed = "what did the email from Ann say about the invoice?";
        let sought = |areas: &[Area], scope| found(&m, areas, scope, typed).at_google.mail;
        assert_eq!(
            sought(&[Area::Mail], None),
            None,
            "no account is linked for it"
        );
        at_google(&m.conn);
        let mail = sought(&[Area::Mail], None).unwrap();
        assert_eq!(mail.words, ["invoice", "Ann"]);
        assert!(mail.some_will_do && mail.days.is_none());
        assert_eq!(sought(&ALL_BUT_MAIL, None), None);
        assert_eq!(sought(&[Area::Mail], Some("Boat")), None);
        google_live::turn(&m.conn, false).unwrap();
        assert_eq!(sought(&[Area::Mail], None), None);

        google_live::turn(&m.conn, true).unwrap();
        let of = |typed| found(&m, &[Area::Mail], None, typed).at_google.mail;
        // Who waits for whom is PM's to work out, and one word is too little where no mail is asked for.
        assert_eq!(of("which emails am I waiting on?"), None);
        assert_eq!(of("Lisbon?"), None);
        let beside = of("how much was the boat invoice?").unwrap();
        assert!(!beside.some_will_do && beside.words.len() == 2);
        assert!(of("any unread mail?").unwrap().unread);
    }

    #[test]
    fn a_mail_only_gmail_has_is_told_of_with_its_page_there() {
        let m = Mailbox::filled();
        at_google(&m.conn);
        let typed = "what did the email from Ann say about the invoice?";
        let mut found = found(&m, &[Area::Mail], None, typed);
        let here: Vec<i64> = found.mails().iter().filter_map(|m| m.id).collect();
        let held = here[0];
        m.conn
            .execute(
                "UPDATE mail_messages SET remote_id = 'known' WHERE id = ?1",
                [held],
            )
            .unwrap();
        let own = Own {
            threads: vec![
                vec![
                    letter(
                        "old",
                        "The first boat",
                        "The invoice was 12.\n\n> An older quote",
                    ),
                    letter("off", "Lunch", "Nothing on that here"),
                ],
                vec![letter(
                    "known",
                    "Boat trip",
                    "The invoice for the boat is 40.",
                )],
            ],
            ..Own::default()
        };
        found.add_from_google(&m.conn, &own).unwrap();
        let text = found.text(None);
        assert!(
            text.contains("The invoice was 12. (in Gmail, not in PM)"),
            "{text}"
        );
        assert!(!text.contains("An older quote") && !text.contains("Lunch"));
        assert_eq!(text.matches("Boat trip").count(), 1, "PM has that one");
        assert!(found.tells_of_mail());
        let links = found.mails();
        assert_eq!(links.len(), here.len() + 1);
        let there = links.iter().find(|l| l.id.is_none()).unwrap();
        assert_eq!(
            (there.label.as_str(), there.url.as_deref()),
            (
                "The first boat",
                Some("https://mail.google.com/mail/#all/old")
            )
        );
    }

    #[test]
    fn mail_goes_along_only_with_a_yes_and_with_a_link_to_each() {
        let m = Mailbox::filled();
        let typed = "what did the email from Ann say about the invoice?";
        let yes = found(&m, &[Area::Mail], None, typed);
        assert!(yes.text(None).contains("The invoice for the boat is 40."));
        assert_eq!(yes.looked_in(), ["Mail"]);
        let links: Vec<String> = yes.mails().into_iter().map(|m| m.label).collect();
        assert_eq!(links, ["Boat trip"]);

        for typed in [
            typed,
            "how much was the boat invoice?",
            "what should I focus on?",
        ] {
            let no = found(&m, &ALL_BUT_MAIL, None, typed);
            let text = no.text(None);
            assert!(
                !text.contains("invoice for") && no.mails().is_empty(),
                "{text}"
            );
            assert!(text.contains("hasn't let this chat see: mail."), "{text}");
        }
    }

    #[test]
    fn what_can_you_see_names_the_accounts_and_not_the_one_that_is_kept() {
        let m = Mailbox::filled();
        let text = found(&m, &[Area::Mail], None, "what can you see?").text(None);
        assert!(
            text.contains("the mail of sam@example.org (5 mails)"),
            "{text}"
        );
        assert!(text.contains("keeps one more mail account"), "{text}");
        assert!(
            !text.contains("work@example.org") && !text.contains("Boat trip"),
            "{text}"
        );
        store::let_assistant(&m.conn, SAM, false).unwrap();
        let text = found(&m, &[Area::Mail], None, "what can you see?").text(None);
        assert!(
            text.contains("keeps their mail from the assistant"),
            "{text}"
        );
        assert!(!text.contains("sam@example.org"), "{text}");
    }

    #[test]
    fn a_projects_own_chat_has_no_mail_and_does_not_ask_for_it() {
        let m = Mailbox::filled();
        m.conn
            .execute(
                "INSERT INTO entities(name, kind) VALUES ('Boat', 'project')",
                [],
            )
            .ok();
        let text = found(&m, &Area::ALL, Some("Boat"), "any new emails?").text(None);
        assert!(
            text.contains("own chat never sees mail") && !text.contains("Ladder"),
            "{text}"
        );
        let access = Access::default();
        let needs = |scope| {
            let ask = ask(Reader::Chat, "any new emails?", scope, &access);
            for_chat::needs(&m.conn, &ask).unwrap()
        };
        assert!(needs(Some("Boat")).is_empty());
        assert_eq!(needs(None), [Area::Mail]);
    }

    #[test]
    fn it_is_asked_for_only_where_an_account_may_be_read() {
        let m = Mailbox::filled();
        store::let_assistant(&m.conn, SAM, false).unwrap();
        let access = Access::default();
        let needs = |reader| {
            for_chat::needs(&m.conn, &ask(reader, "any new emails?", None, &access)).unwrap()
        };
        assert!(needs(Reader::Chat).is_empty());
        // Typed in Focus it is about the person's own things all the same, and nothing for the web.
        assert_eq!(needs(Reader::Assistant), [Area::Mail]);
    }

    #[test]
    fn a_chat_that_was_told_of_mail_is_found_only_where_mail_may_be_seen() {
        let m = Mailbox::filled();
        m.conn
            .execute_batch(
                "INSERT INTO conversations(id, title) VALUES (1, 'Violin strings'), (2, 'Violin bow');
                 INSERT INTO chat_sessions(conversation_id, scope, summary, title_state, last_active_at)
                 VALUES (1, 'general', 'Which strings to buy.', 'custom', '2026-12-28T10:00:00Z'),
                        (2, 'general', 'Which bow to buy.', 'custom', '2026-12-28T11:00:00Z');",
            )
            .unwrap();
        access::note_told_of_mail(&m.conn, 1).unwrap();
        let typed = "which chats were about the violin?";
        let with = found(&m, &[Area::Files, Area::Mail], None, typed).text(None);
        assert!(
            with.contains("Violin strings") && with.contains("Violin bow"),
            "{with}"
        );
        let without = found(&m, &[Area::Files], None, typed).text(None);
        assert!(
            !without.contains("Violin strings") && without.contains("Violin bow"),
            "{without}"
        );
        access::forget(&m.conn, 1).unwrap();
        assert!(access::told_of_mail(&m.conn).unwrap().is_empty());
    }
}
