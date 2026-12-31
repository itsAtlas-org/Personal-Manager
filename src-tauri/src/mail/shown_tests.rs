// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mail's page from both kinds of mailbox, against made-up servers.

use std::cell::RefCell;

use serde_json::{json, Value};

use super::*;
use crate::mail::gmail::Ask;
use crate::mail::imap::fake::{Drawer, Letter, Mailbox};
use crate::mail::sync::tests::{a_store, read, SOURCE};
use crate::web_picture::a_png;

const PAGE: &str = "<p>Hello <b>Sam</b></p><img src=\"cid:pier%40example.org\">\
    <img src=\"cid:missing\"><img src=\"https://example.org/boat.png\" width=300 height=200>";

fn shows(shown: &Shown) {
    assert_eq!(
        shown.page.pictures,
        [
            Picture::Sent("pier@example.org".into()),
            Picture::Sent("missing".into()),
            Picture::Web("https://example.org/boat.png".into()),
        ]
    );
    let pier = shown.picture(0).unwrap();
    assert!(pier.starts_with("data:image/png;base64,"));
    assert_eq!((shown.picture(1), shown.picture(2)), (None, None));
    assert_eq!(shown.on_the_web(2), Some("https://example.org/boat.png"));
    assert_eq!((shown.on_the_web(0), shown.on_the_web(9)), (None, None));
}

#[tokio::test]
async fn an_icloud_mails_page_comes_with_the_pictures_it_shows() {
    let store = a_store();
    let mut with_page = Letter::new(
        4,
        "Ann <ann@example.org>",
        "The pier",
        "29-Dec-2026 09:00:00 +0000",
        "Hello Sam",
    );
    with_page.html = Some(PAGE.into());
    with_page.pictures = vec![
        ("unused@example.org", a_png(9, 9)),
        ("Pier@example.org", a_png(30, 20)),
    ];
    let words = Letter::new(
        5,
        "Ann <ann@example.org>",
        "Only words",
        "29-Dec-2026 10:00:00 +0000",
        "Hello",
    );
    let mailbox = Mailbox::with(vec![Drawer::new("INBOX", vec![with_page, words])]);
    read(&store, &mailbox).await.unwrap();
    let at = |subject: &str| {
        let id = store
            .conn
            .query_row(
                "SELECT id FROM mail_messages WHERE subject = ?1",
                [subject],
                |r| r.get(0),
            )
            .unwrap();
        store::mail(&store.conn, id).unwrap().unwrap().1.unwrap()
    };

    let mut client = mailbox.open().await;
    let shown = of_icloud(&mut client, &at("The pier")).await.unwrap();
    shows(&shown.unwrap());
    // One look at the mail, its page, and the one picture that the page has.
    let heard = mailbox.heard();
    let asked = |words: &str| heard.iter().filter(|l| l.contains(words)).count();
    assert_eq!((asked("PEEK[3]"), asked("PEEK[4]")), (0, 1));

    assert_eq!(
        of_icloud(&mut client, &at("Only words")).await.unwrap(),
        None
    );
    let mut old = at("The pier");
    old.uid_validity = Some(77);
    assert_eq!(
        of_icloud(&mut client, &old).await.unwrap_err(),
        MailError::Gone
    );
    assert_eq!(old.source_id, SOURCE);
}

/// Gmail, as far as one mail goes: what it answers by the path it is asked.
struct OneMail {
    mail: Value,
    apart: Vec<(&'static str, Vec<u8>)>,
    asked: RefCell<Vec<String>>,
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE.encode(bytes)
}

impl Ask for &OneMail {
    async fn get(&self, path: &str, _: &[(&str, &str)]) -> gmail::Answer<(u16, String)> {
        self.asked.borrow_mut().push(path.to_string());
        if path == "messages/a1" {
            return Ok((200, self.mail.to_string()));
        }
        let piece = path.strip_prefix("messages/a1/attachments/").unwrap();
        Ok(match self.apart.iter().find(|(id, _)| *id == piece) {
            Some((_, bytes)) => (200, json!({"data": b64(bytes)}).to_string()),
            None => (404, String::new()),
        })
    }
}

#[tokio::test(start_paused = true)]
async fn a_gmail_mails_page_comes_with_the_pictures_it_shows() {
    let picture = |name: &str, id: &str| {
        json!({"mimeType": "image/png", "filename": "", "body": {"attachmentId": id, "size": 90},
               "headers": [{"name": "Content-Id", "value": format!("<{name}>")}]})
    };
    let gmail = OneMail {
        mail: json!({"id": "a1", "payload": {"mimeType": "multipart/related", "parts": [
            {"partId": "0", "mimeType": "multipart/alternative", "parts": [
                {"partId": "0.0", "mimeType": "text/plain", "body": {"data": b64(b"Hello Sam"), "size": 9}},
                // So long that Gmail keeps it apart.
                {"partId": "0.1", "mimeType": "text/html", "body": {"attachmentId": "page", "size": 900}},
            ]},
            picture("unused@example.org", "p1"),
            picture("pier@example.org", "p2"),
            picture("missing", "p3"),
        ]}}),
        apart: vec![("page", PAGE.into()), ("p2", a_png(30, 20))],
        asked: RefCell::default(),
    };
    let mut client = gmail::Client::new(&gmail);
    shows(&of_gmail(&mut client, "a1").await.unwrap().unwrap());
    let asked = gmail.asked.take();
    let pieces: Vec<_> = asked
        .iter()
        .map(|p| p.rsplit('/').next().unwrap())
        .collect();
    assert_eq!(pieces, ["a1", "page", "p2", "p3"]);

    let words = OneMail {
        mail: json!({"id": "a1", "payload": {"mimeType": "text/plain", "body": {"data": b64(b"Hi")}}}),
        apart: Vec::new(),
        asked: RefCell::default(),
    };
    let mut client = gmail::Client::new(&words);
    assert_eq!(of_gmail(&mut client, "a1").await.unwrap(), None);
}

/// Outlook, as far as one mail goes.
struct OneAtMicrosoft {
    body: Value,
    attached: Vec<(&'static str, bool, &'static str, Vec<u8>)>,
    asked: RefCell<Vec<String>>,
    /// Which of them asked for the page as it was sent.
    as_sent: RefCell<Vec<bool>>,
}

impl outlook::Ask for &OneAtMicrosoft {
    async fn get(
        &self,
        url: &str,
        prefer: &[&str],
    ) -> std::result::Result<crate::microsoft::GraphReply, MailError> {
        let path = url.split("/me/messages/m1").nth(1).unwrap();
        let path = path.split('?').next().unwrap();
        self.asked.borrow_mut().push(path.to_string());
        let as_sent = prefer.contains(&"outlook.allow-unsafe-html");
        self.as_sent.borrow_mut().push(as_sent);
        let body = match path.strip_prefix("/attachments") {
            None => json!({"id": "m1", "body": self.body}),
            Some("") => {
                let all: Vec<Value> = self
                    .attached
                    .iter()
                    .map(|(id, inline, _, bytes)| {
                        json!({"@odata.type": "#microsoft.graph.fileAttachment", "id": id,
                               "isInline": inline, "size": bytes.len(), "contentType": "image/png"})
                    })
                    .chain([json!({"id": "x", "size": 9, "contentType": "application/pdf"})])
                    .collect();
                json!({"value": all})
            }
            Some(one) => {
                let one = self.attached.iter().find(|a| a.0 == &one[1..]).unwrap();
                json!({"id": one.0, "contentId": one.2, "contentBytes": STANDARD.encode(&one.3)})
            }
        };
        Ok(crate::microsoft::GraphReply {
            status: 200,
            body: body.to_string(),
            retry_after: None,
        })
    }
}

#[tokio::test]
async fn an_outlook_mails_page_comes_with_the_pictures_it_shows() {
    let mut mail = OneAtMicrosoft {
        body: json!({"contentType": "html", "content": PAGE}),
        attached: vec![
            ("p1", false, "holiday", a_png(9, 9)),
            ("p2", true, "Pier@example.org", a_png(30, 20)),
        ],
        asked: RefCell::default(),
        as_sent: RefCell::default(),
    };
    shows(
        &of_outlook(&outlook::Client::new(&mail), "m1")
            .await
            .unwrap()
            .unwrap(),
    );
    assert_eq!(
        *mail.asked.borrow(),
        ["", "/attachments", "/attachments/p2", "/attachments/p1"]
    );

    // A page without pictures of its own costs one question, and plain words are no page.
    mail.asked.borrow_mut().clear();
    mail.body = json!({"contentType": "html", "content": "<p>Hi</p>"});
    let shown = of_outlook(&outlook::Client::new(&mail), "m1").await;
    assert!(shown.unwrap().is_some());
    mail.body = json!({"contentType": "text", "content": "Hi"});
    let shown = of_outlook(&outlook::Client::new(&mail), "m1").await;
    assert_eq!(shown.unwrap(), None);
    assert_eq!(*mail.asked.borrow(), ["", ""]);
    // What is shown is what Microsoft lets through.
    assert!(!mail.as_sent.borrow().contains(&true));
}

/// `looking.rs` reads the same pages for what they book, which stands in a script. Of a page's pictures it
/// asks for none.
#[tokio::test(start_paused = true)]
async fn a_booking_in_a_page_comes_from_every_kind_of_mailbox() {
    let page = format!(
        "{PAGE}<script type=\"application/ld+json\">{}</script>",
        json!({"@type": "FlightReservation", "reservationFor": {
            "departureAirport": {"iataCode": "LHR"}, "arrivalAirport": {"iataCode": "ATH"},
            "departureTime": "2026-07-01T09:00:00+01:00"}})
    );
    let holds = |markup: &str| assert_eq!(crate::mail::bookings::read(markup).len(), 1);

    let gmail = OneMail {
        mail: json!({"id": "a1", "payload": {"mimeType": "text/html", "body": {"data": b64(page.as_bytes())}}}),
        apart: Vec::new(),
        asked: RefCell::default(),
    };
    let got = gmail_markup(&mut gmail::Client::new(&gmail), "a1").await;
    holds(&got.unwrap().unwrap().1);
    assert_eq!(*gmail.asked.borrow(), ["messages/a1"]);

    let outlook = OneAtMicrosoft {
        body: json!({"contentType": "html", "content": page}),
        attached: Vec::new(),
        asked: RefCell::default(),
        as_sent: RefCell::default(),
    };
    let got = outlook::Client::new(&outlook).page_as_sent("m1").await;
    holds(got.unwrap().page(PAGE_LIMIT).unwrap());
    assert_eq!(
        (outlook.asked.take(), outlook.as_sent.take()),
        (vec![String::new()], vec![true])
    );

    let mut letter = Letter::new(
        4,
        "Example Air <air@example.org>",
        "Your flight",
        "29-Dec-2026 09:00:00 +0000",
        "Hello Sam",
    );
    letter.html = Some(page);
    let mailbox = Mailbox::with(vec![Drawer::new("INBOX", vec![letter])]);
    let store = a_store();
    read(&store, &mailbox).await.unwrap();
    let [mail] = &store::maybe_bookings(&store.conn).unwrap()[..] else {
        panic!("one mail sounds like a booking")
    };
    let mut client = mailbox.open().await;
    let place = (mail.path.as_str(), mail.uid_validity, mail.uid);
    holds(&server_markup(&mut client, place).await.unwrap().unwrap().1);
    let other_life = (mail.path.as_str(), Some(77), mail.uid);
    assert_eq!(
        server_markup(&mut client, other_life).await,
        Err(MailError::Gone)
    );
}

#[test]
fn the_last_pages_are_held_while_the_store_is_open() {
    let pages = Pages::default();
    let shown = Some(Arc::new(Shown::default()));
    for mail in 0..20 {
        pages.put(1, mail, shown.clone());
    }
    pages.put(1, 20, None);
    assert_eq!(pages.get(1, 20), Some(None));
    assert_eq!(pages.get(1, 19), Some(shown.clone()));
    assert_eq!(pages.get(1, 1), None);
    // Another store's mail can have the same number.
    assert_eq!(pages.get(2, 19), None);
    pages.put(2, 5, shown);
    assert_eq!(pages.get(1, 19), None);
    pages.forget();
    assert_eq!(pages.get(2, 5), None);
}

#[test]
fn a_senders_pictures_are_remembered_and_go_with_the_last_mailbox() {
    let store = a_store();
    let conn = &store.conn;
    assert!(!always_from(conn, "ann@example.org").unwrap());
    put_always_from(conn, "ann@example.org", true).unwrap();
    put_always_from(conn, "ann@example.org", true).unwrap();
    put_always_from(conn, "eve@example.org", true).unwrap();
    put_always_from(conn, "", true).unwrap();
    assert_eq!(
        senders(conn).unwrap(),
        ["ann@example.org", "eve@example.org"]
    );
    assert!(always_from(conn, "ann@example.org").unwrap() && !always_from(conn, "").unwrap());
    put_always_from(conn, "eve@example.org", false).unwrap();
    assert!(!always_from(conn, "eve@example.org").unwrap());

    store::unlink(conn, "sam@icloud.com").unwrap();
    assert_eq!(crate::db::get_setting(conn, PICTURES_FROM).unwrap(), None);
}
