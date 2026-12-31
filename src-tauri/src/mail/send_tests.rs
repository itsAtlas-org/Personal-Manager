// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The iCloud side of sending against the made-up server: what an answer needs of a mail, and the copy in
//! Sent. Each way out has its own tests (`gmail/send.rs`, `outlook/send.rs`, `smtp.rs`), and what goes out
//! has the outbox's.

use super::*;
use crate::mail::imap::fake::{Drawer, Letter as Got, Mailbox, Says};
use crate::mail::text::Party;
use crate::secret::Secret;

fn mailbox() -> Mailbox {
    let mut asked = Got::new(
        7,
        "Tom Reed <tom@pier4.example>",
        "The room",
        "28-Dec-2026 09:00:00 +0000",
        "Hello",
    );
    asked.headers =
        "From: Tom Reed <tom@pier4.example>\r\nReply-To: Rooms <rooms@pier4.example>\r\n\
                     References: <1@pier4.example> <2@pier4.example>\r\n\r\n"
            .into();
    let mut sent = Drawer::new("Sent Messages", Vec::new());
    sent.marks = "\\HasNoChildren \\Sent";
    Mailbox {
        files: Some(Says::NewNumbers),
        ..Mailbox::with(vec![Drawer::new("INBOX", vec![asked]), sent])
    }
}

async fn client(mailbox: &Mailbox) -> Client<tokio::io::DuplexStream> {
    let mut client = mailbox.open().await;
    client.login("sam", &Secret::from("abcd")).await.unwrap();
    client
}

fn at(uid: u32, uid_validity: Option<u64>) -> AtServer {
    AtServer {
        source_id: "icloudmail:sam@example.org".into(),
        id: 1,
        remote_id: None,
        folder_id: 1,
        path: "INBOX".into(),
        uid_validity,
        uid,
        part: crate::mail::shape::TextPart::unknown(),
    }
}

#[tokio::test]
async fn an_answer_goes_where_the_mail_asks_and_keeps_the_conversation() {
    let mailbox = mailbox();
    let mut client = client(&mailbox).await;
    let found = from_folder(&mut client, &at(7, Some(1))).await.unwrap();
    assert_eq!(found.reply_to[0].address, "rooms@pier4.example");
    assert_eq!(found.before, ["1@pier4.example", "2@pier4.example"]);
    // The number is another mail's by now, or nobody's.
    for gone in [at(7, Some(2)), at(8, Some(1))] {
        let said = from_folder(&mut client, &gone).await.unwrap_err();
        assert_eq!(said, MailError::Gone);
    }
}

#[tokio::test]
async fn a_mail_that_went_out_lies_in_sent_once() {
    let party = |address: &str| Party {
        name: String::new(),
        address: address.into(),
    };
    let letter = Letter {
        from: party("sam@example.org"),
        to: vec![party("tom@pier4.example")],
        cc: Vec::new(),
        bcc: vec![party("ann@example.org")],
        subject: "The room".into(),
        text: "Tuesday is fine.".into(),
        quote: None,
        files: Vec::new(),
        message_id: "one@example.org".into(),
        answers: None,
        before: Vec::new(),
        date: "2026-12-29T12:00:00Z".parse().unwrap(),
    };
    let mailbox = mailbox();
    let mut client = client(&mailbox).await;
    keep(&mut client, "icloudmail:sam@example.org", &letter)
        .await
        .unwrap();
    assert_eq!(mailbox.holds("Sent Messages"), ["The room"]);
    // The person's own copy says who had a blind one.
    let now = mailbox.now();
    let copy = &now[1].letters[0];
    assert!(copy.headers.contains("Bcc: ann@example.org\r\n"));
    assert!(copy.text.contains("Tuesday is fine."));
    // Found there, by PM's own copy or by one the server made: no second one.
    keep(&mut client, "icloudmail:sam@example.org", &letter)
        .await
        .unwrap();
    assert_eq!(mailbox.holds("Sent Messages").len(), 1);
}
