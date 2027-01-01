// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which mail the assistant gets to read, and whom a line means, over an invented mailbox.

use super::*;
use crate::mail::store::{NewMessage, Role};
use crate::mail::text::{Answering, Head, Talk, Text};

struct Mailbox {
    conn: Connection,
    _dir: tempfile::TempDir,
    inbox: i64,
    uid: std::cell::Cell<u32>,
}

const MINE: &str = "gmail:sam@example.org";

fn mailbox() -> Mailbox {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    store::link_gmail(&conn, "sam@example.org", true, true).unwrap();
    store::link_outlook(&conn, "work@example.org", false, true).unwrap();
    conn.execute(
        "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, 'INBOX', 'INBOX', ?2)",
        [MINE, Role::Inbox.word()],
    )
    .unwrap();
    let inbox = conn.last_insert_rowid();
    Mailbox {
        conn,
        _dir: dir,
        inbox,
        uid: 1.into(),
    }
}

impl Mailbox {
    fn comes(&self, from: (&str, &str), day: u32, thread: &str, text: &str) -> i64 {
        let uid = self.uid.get();
        self.uid.set(uid + 1);
        let mail = NewMessage {
            uid,
            remote_id: None,
            received_at: format!("2026-12-{day:02}T09:00:00Z"),
            seen: true,
            flagged: false,
            answered: false,
            head: Head {
                message_id: Some(format!("m{uid}@pier4.example")),
                from: Party {
                    name: from.0.into(),
                    address: from.1.into(),
                },
                talk: Talk::Named(thread.into()),
                ..Head::default()
            },
            shape: Default::default(),
        };
        store::put_messages(&self.conn, self.inbox, vec![mail]).unwrap();
        let text = Text {
            text: text.into(),
            links: Vec::new(),
        };
        store::put_text(&self.conn, self.inbox, uid, &text).unwrap();
        self.conn
            .query_row("SELECT MAX(id) FROM mail_messages", [], |r| r.get(0))
            .unwrap()
    }

    fn answer(&self, mail: i64) -> i64 {
        let account = store::account(&self.conn, MINE).unwrap().unwrap();
        let (mail, _) = store::mail(&self.conn, mail).unwrap().unwrap();
        let text = mail.text.clone().unwrap_or_default();
        outbox::start_about(
            &self.conn,
            &account,
            Kind::Reply,
            &mail,
            &text,
            Some(&Answering::default()),
            &["sam@example.org".into()],
        )
        .unwrap()
    }

    fn whom(&self, line: &str) -> ForWords {
        whom(&self.conn, &letters::order(line).unwrap(), true).unwrap()
    }
}

const ANN: (&str, &str) = ("Ann Reed", "ann@pier4.example");

#[test]
fn only_an_account_with_the_persons_yes_is_read() {
    let m = mailbox();
    let first = m.comes(
        ANN,
        28,
        "t",
        "Shall we walk?\n\nOn 27 December 2026 at 10:15, Sam wrote:\n> old",
    );
    let draft = m.answer(first);
    let refused = |id| {
        let said = read(&m.conn, id).err().expect("refused").to_string();
        assert!(
            said.contains("may not read") && !said.contains("example.org"),
            "{said}"
        );
    };
    refused(draft);
    store::let_assistant(&m.conn, MINE, false).unwrap();
    refused(draft);
    store::let_assistant(&m.conn, MINE, true).unwrap();
    let kept = read(&m.conn, draft).unwrap();
    assert_eq!(kept.before.len(), 1);
    assert_eq!(kept.before[0].text.trim(), "Shall we walk?");
    assert_eq!(
        kept.to,
        [("Ann Reed".to_string(), "ann@pier4.example".to_string())]
    );

    // An answer that goes from another account: that one needs a yes as well.
    m.conn
        .execute(
            "UPDATE mail_drafts SET source_id = 'outlookmail:work@example.org' WHERE id = ?1",
            [draft],
        )
        .unwrap();
    refused(draft);
    store::let_assistant(&m.conn, "outlookmail:work@example.org", true).unwrap();
    assert!(read(&m.conn, draft).is_ok());
    store::let_assistant(&m.conn, MINE, false).unwrap();
    refused(draft);
}

#[test]
fn the_yes_stays_when_the_account_is_signed_in_to_again() {
    let m = mailbox();
    let reads = || {
        store::account(&m.conn, MINE)
            .unwrap()
            .unwrap()
            .sign_in
            .assistant
    };
    assert_eq!(reads(), None, "nobody was asked yet");
    store::let_assistant(&m.conn, MINE, true).unwrap();
    store::link_gmail(&m.conn, "sam@example.org", false, true).unwrap();
    assert_eq!(reads(), Some(true));
    store::unlink_gmail(&m.conn, "sam@example.org").unwrap();
    store::link_gmail(&m.conn, "sam@example.org", false, true).unwrap();
    assert_eq!(reads(), None, "linked anew, it is asked anew");
}

#[test]
fn a_conversation_is_read_up_to_the_mail_that_is_answered() {
    let m = mailbox();
    store::let_assistant(&m.conn, MINE, true).unwrap();
    m.comes(ANN, 20, "t", "The first");
    m.comes(("Sam", "sam@example.org"), 21, "t", "My own");
    let answered = m.comes(ANN, 22, "t", "The third");
    m.comes(ANN, 23, "t", "A later one");
    m.comes(ANN, 21, "other", "Something else");
    m.comes(ANN, 21, "", "Alone");
    let kept = read(&m.conn, m.answer(answered)).unwrap();
    let said: Vec<(&str, bool)> = kept.before.iter().map(|b| (b.text.trim(), b.own)).collect();
    assert_eq!(
        said,
        [("The first", false), ("My own", true), ("The third", false)]
    );
    // A mail that is in no conversation stands alone.
    let alone = m.comes(ANN, 24, "", "Just this");
    assert_eq!(read(&m.conn, m.answer(alone)).unwrap().before.len(), 1);
}

#[test]
fn the_words_of_a_mail_that_is_gone_stay_out() {
    let m = mailbox();
    store::let_assistant(&m.conn, MINE, true).unwrap();
    let mail = m.comes(ANN, 20, "t", "Shall we walk?");
    let draft = m.answer(mail);
    m.conn
        .execute("DELETE FROM mail_messages WHERE id = ?1", [mail])
        .unwrap();
    let kept = read(&m.conn, draft).unwrap();
    assert!(kept.draft.quote.is_some() && kept.before.is_empty());
}

#[test]
fn a_line_finds_whom_it_means_and_the_person_picks_between_two() {
    let m = mailbox();
    let old = m.comes(ANN, 20, "a", "Hello");
    assert_eq!(
        m.whom("email Ann that it works").to[0].address,
        "ann@pier4.example"
    );
    assert_eq!(m.whom("reply to Ann, it works").about, Some(old));
    let new = m.comes(ANN, 22, "b", "Again");
    assert_eq!(m.whom("reply to ann reed").about, Some(new), "the newest");
    assert_eq!(m.whom("email Ann Thursday works").to.len(), 1);
    // Two of that name: a new mail asks which, and an answer goes to the one who wrote last.
    let other = m.comes(("Ann Moor", "moor@example.net"), 25, "c", "Hi");
    let both = m.whom("email Ann that it works");
    assert!(both.to.is_empty() && both.pick.len() == 2);
    assert_eq!(m.whom("answer Ann").about, Some(other));
    // Nobody of that name, and the person's own address.
    let none = m.whom("email Joanna that it works");
    assert!(none.about.is_none() && none.to.is_empty() && none.pick.is_empty());
    assert!(m.whom("email sam@example.org hello").to.is_empty());
    assert_eq!(
        m.whom("email new@example.net hello").to[0].address,
        "new@example.net"
    );
}

#[test]
fn a_name_is_the_contact_who_has_it_and_never_another_of_the_same_first_name() {
    let m = mailbox();
    for (name, address) in [
        ("Ann Moor", Some("moor@example.net")),
        ("Lee Park", None),
        ("Mia Hale", Some("mia@example.net")),
    ] {
        m.conn
            .execute(
                "INSERT INTO people(uid, display_name, given_name, sort_key) VALUES (?1, ?1, ?2, ?1)",
                [name, name.split(' ').next().unwrap()],
            )
            .unwrap();
        let id = m.conn.last_insert_rowid();
        let mut details = vec![("to_you", "sister")];
        details.truncate(usize::from(name == "Mia Hale"));
        details.extend(address.map(|a| ("email", a)));
        for (kind, value) in details {
            m.conn
                .execute(
                    "INSERT INTO person_details(person_id, kind, value, value_key) VALUES (?1, ?2, ?3, ?3)",
                    rusqlite::params![id, kind, value],
                )
                .unwrap();
        }
    }
    let to = |line: &str| -> Vec<String> {
        let found = m.whom(line);
        found
            .to
            .into_iter()
            .chain(found.pick)
            .map(|p| p.address)
            .collect()
    };
    assert_eq!(to("email Ann Thursday works"), ["moor@example.net"]);
    assert_eq!(
        to("email Ann Reed that Thursday works"),
        Vec::<String>::new()
    );
    assert_eq!(
        to("email my sister that Thursday works"),
        ["mia@example.net"]
    );
    // PM has no address for them, and another Lee isn't meant.
    m.comes(("Lee Stone", "stone@example.net"), 20, "a", "Hi");
    assert_eq!(to("email Lee Park"), Vec::<String>::new());
    m.comes(("Lee Park", "park@example.net"), 21, "b", "Hi");
    assert_eq!(to("email Lee Park"), ["park@example.net"]);
    m.comes(ANN, 22, "c", "Hi");
    assert_eq!(
        to("email Ann Reed that Thursday works"),
        ["ann@pier4.example"]
    );
}

/// A model gets to read mail here and nowhere else, only through [`read`], which asks for the person's yes
/// first, and nothing here can send or change a mailbox.
#[test]
fn a_model_reads_mail_only_here_and_only_after_the_yes() {
    let source = include_str!("mail_writing.rs");
    let shipped = source.split("#[cfg(test)]").next().unwrap();
    assert_eq!(shipped.matches("llm_gateway::complete(").count(), 1);
    assert_eq!(shipped.matches("store::conversation(").count(), 1);
    let reading = shipped.split("\nfn read(").nth(1).unwrap();
    let reading = reading.split("\n}\n").next().unwrap();
    let yes = reading.find("sign_in.assistant != Some(true)").unwrap();
    assert!(yes < reading.find("store::conversation(").unwrap());
    for never in [
        "mail::send",
        "filing::",
        "outbox::save",
        "outbox::claim",
        "imap",
        "web_search",
    ] {
        assert!(!shipped.contains(never), "{never}");
    }
    let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
    assert_eq!(commands.len(), 4);
    for chunk in commands {
        let body = chunk.split_once("{\n").expect("a body").1;
        assert!(
            body.trim_start()
                .starts_with("require_own_mail(&window, &app)?;"),
            "{chunk}"
        );
    }

    // No other file names both the mail and a model.
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut both = Vec::new();
    for dir in ["commands", "assistant"] {
        for entry in std::fs::read_dir(root.join(dir)).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if path.is_dir() || !name.ends_with(".rs") || name.ends_with("_tests.rs") {
                continue;
            }
            let source = std::fs::read_to_string(&path).unwrap();
            let live = source.split("#[cfg(test)]").next().unwrap();
            if live.contains("mail::store") && live.contains("llm_gateway::") {
                both.push(name);
            }
        }
    }
    assert_eq!(both, ["mail_writing.rs"]);
}
