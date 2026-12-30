// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Fetching a mail's files from the three kinds of mailbox, against made-up servers.

use std::cell::RefCell;

use serde_json::{json, Value};

use super::*;
use crate::mail::imap::fake::{Drawer, Letter, Mailbox};
use crate::mail::sync::tests::{a_store, read};
use crate::microsoft::GraphReply;

fn known(names: &[&str]) -> Vec<MailFile> {
    let file = |name: &&str| MailFile {
        name: name.to_string(),
        size: 9,
    };
    names.iter().map(file).collect()
}

/// Longer than the pieces PM asks for, and not a whole number of them.
fn long() -> Vec<u8> {
    (0..5_000u32).map(|n| (n * 7 % 251) as u8).collect()
}

#[tokio::test]
async fn an_icloud_file_comes_whole_a_piece_at_a_time() {
    let store = a_store();
    let mut letter = Letter::new(
        4,
        "Ann <ann@example.org>",
        "The pier",
        "29-Dec-2026 09:00:00 +0000",
        "Hello Sam",
    );
    letter.html = Some("<p>Hello Sam</p>".into());
    letter.pictures = vec![("pier@example.org", vec![1, 2, 3])];
    letter.files = vec![("plan.pdf", long()), ("bill.pdf", b"four".to_vec())];
    let mailbox = Mailbox::with(vec![Drawer::new("INBOX", vec![letter])]);
    read(&store, &mailbox).await.unwrap();
    let (id, files): (i64, String) = store
        .conn
        .query_row("SELECT id, files FROM mail_messages", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    // The list PM kept is the list it finds again.
    let kept: Vec<MailFile> = serde_json::from_str(&files).unwrap();
    assert_eq!(kept.len(), 2);
    let at = store::mail(&store.conn, id).unwrap().unwrap().1.unwrap();

    let mut client = mailbox.open().await;
    let got = of_icloud(&mut client, &at, &kept, &[1, 0]).await.unwrap();
    assert_eq!(got, [b"four".to_vec(), long()]);
    // Six thousand letters and more, a thousand at a time. The picture isn't one of the files.
    let heard = mailbox.heard();
    let asked = |words: &str| heard.iter().filter(|l| l.contains(words)).count();
    assert_eq!(
        (asked("PEEK[3]"), asked("PEEK[4]"), asked("PEEK[5]")),
        (0, 7, 1)
    );

    let mut old = at;
    old.uid_validity = Some(77);
    let gone = of_icloud(&mut client, &old, &kept, &[0]).await;
    assert_eq!(gone.unwrap_err(), MailError::Gone);
}

struct AtGmail(Value, RefCell<Vec<String>>);

impl gmail::Ask for &AtGmail {
    async fn get(&self, path: &str, _: &[(&str, &str)]) -> gmail::Answer<(u16, String)> {
        self.1.borrow_mut().push(path.to_string());
        let b64 = |b: &[u8]| base64::engine::general_purpose::URL_SAFE.encode(b);
        Ok(match path {
            "messages/a1" => (200, self.0.to_string()),
            "messages/a1/attachments/f1" => (200, json!({"data": b64(&long())}).to_string()),
            "messages/a1/attachments/f2" => (200, json!({"data": "!"}).to_string()),
            _ => (404, String::new()),
        })
    }
}

#[tokio::test(start_paused = true)]
async fn a_gmail_file_is_the_one_that_was_shown_or_none() {
    let file = |name: &str, body: Value| json!({"mimeType": "application/pdf", "filename": name, "body": body});
    let gmail = AtGmail(
        json!({"id": "a1", "payload": {"mimeType": "multipart/mixed", "parts": [
            {"partId": "0", "mimeType": "text/plain", "body": {"data": "SGk=", "size": 2}},
            file("plan.pdf", json!({"attachmentId": "f1", "size": 5000})),
            file("half.pdf", json!({"attachmentId": "f2", "size": 5})),
            file("small.txt", json!({"data": "Zm91cg==", "size": 4})),
            file("empty.txt", json!({"size": 0})),
            file("huge.iso", json!({"attachmentId": "f1", "size": 60_000_000})),
        ]}}),
        RefCell::default(),
    );
    let mut client = gmail::Client::new(&gmail);
    let names = ["plan.pdf", "half.pdf", "small.txt", "empty.txt", "huge.iso"];
    let all = known(&names);
    let got = of_gmail(&mut client, "a1", &all, &[0, 2, 3]).await.unwrap();
    assert_eq!(got, [long(), b"four".to_vec(), Vec::new()]);
    // One that came broken is no file, and one in another's place isn't fetched.
    assert!(of_gmail(&mut client, "a1", &all, &[1]).await.is_err());
    let asked = gmail.1.borrow().len();
    for (list, n, means) in [
        (known(&["plan.pdf"]), 7, NOT_THE_SAME),
        (known(&["bill.pdf"]), 0, NOT_THE_SAME),
        (all, 4, TOO_LARGE),
    ] {
        let said = of_gmail(&mut client, "a1", &list, &[n]).await;
        assert_eq!(said.unwrap_err(), means);
    }
    assert_eq!(gmail.1.borrow().len(), asked + 3, "only the mail itself");
}

struct AtMicrosoft;

impl outlook::Ask for AtMicrosoft {
    async fn get(&self, url: &str, _: &[&str]) -> std::result::Result<GraphReply, MailError> {
        let path = url.split("/me/messages/m1/attachments").nth(1).unwrap();
        let (status, body) = match path.split('?').next().unwrap() {
            "" => (
                200,
                json!({"value": [
                    {"id": "p", "name": "logo.png", "size": 9, "isInline": true},
                    {"id": "f1", "name": "plan.pdf", "size": 5000, "isInline": false},
                    {"id": "f2", "name": "A mail", "size": 5000, "isInline": false},
                    {"id": "f3", "name": "late.pdf", "size": 9},
                ]}),
            ),
            "/f1" => (200, json!({"contentBytes": STANDARD.encode(long())})),
            "/f2" => (
                200,
                json!({"@odata.type": "#microsoft.graph.itemAttachment"}),
            ),
            _ => (404, json!({"error": {"code": "ErrorItemNotFound"}})),
        };
        Ok(GraphReply {
            status,
            body: body.to_string(),
            retry_after: None,
        })
    }
}

#[tokio::test]
async fn an_outlook_file_is_fetched_by_its_place_among_the_files() {
    let client = outlook::Client::new(AtMicrosoft);
    let all = known(&["plan.pdf", "A mail", "late.pdf"]);
    let got = of_outlook(&client, "m1", &all, &[0]).await.unwrap();
    assert_eq!(got, [long()]);
    let mail_within = of_outlook(&client, "m1", &all, &[1]).await.unwrap_err();
    assert!(mail_within.words().contains("Open it in Outlook"));
    let gone = of_outlook(&client, "m1", &all, &[2]).await.unwrap_err();
    assert_eq!(gone, MailError::Gone);
}

#[test]
fn a_file_is_what_it_was_before_it_was_a_mail() {
    let undone = |how: &str, b: &[u8]| undone(how, b.to_vec());
    assert_eq!(
        undone("base64", b"Zm9\r\n1cg==\r\n"),
        Some(b"four".to_vec())
    );
    assert_eq!(undone("base64", b"Zm9*"), None);
    assert_eq!(
        undone("quoted-printable", b"n=F6t=\r\ne"),
        Some(b"n\xf6te".to_vec())
    );
    assert_eq!(undone("7bit", b"a\r\nb"), Some(b"a\r\nb".to_vec()));
}

#[test]
fn a_name_from_a_stranger_is_only_a_name() {
    for (name, is) in [
        ("Pier 4 caf\u{e9}.pdf", "Pier 4 caf\u{e9}.pdf"),
        ("../../.ssh/config", "_.._.ssh_config"),
        ("C:\\Windows\\a.exe", "C__Windows_a.exe"),
        ("file.txt:hidden", "file.txt_hidden"),
        (".bashrc", "bashrc"),
        ("..", "File"),
        ("", "File"),
        ("a\nb.txt", "a_b.txt"),
        ("report.pdf. . ", "report.pdf"),
        ("con", "_con"),
        ("COM1.txt", "_COM1.txt"),
        ("aux.tar.gz", "_aux.tar.gz"),
        ("command.txt", "command.txt"),
    ] {
        assert_eq!(plain_name(name), is, "{name}");
    }
    let long = plain_name(&format!("{}.pdf", "\u{6771}".repeat(300)));
    assert!(long.len() <= 200 && long.ends_with(".pdf"));
}

#[test]
fn a_saved_file_is_the_whole_file() {
    let dir = tempfile::tempdir().unwrap();
    let to = dir.path().join("plan.pdf");
    std::fs::write(&to, b"the old one, which is longer").unwrap();
    write(&to, b"four").unwrap();
    assert_eq!(std::fs::read(&to).unwrap(), b"four");
    assert!(write(&dir.path().join("no such folder/x"), b"four").is_err());
}
