// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The sender's own rules, on a scripted network: what it takes an answer to mean, what it refuses to
//! hold, and the list a dev build may not step outside.

use super::super::test_support::store;
use super::dev_allow::resolve_for;
use super::*;
use crate::dav::client::fake::{client, reply, ScriptedHops, Seen};
use crate::dav::client::HopReply;
use crate::people::{self, PROVIDER_GOOGLE, PROVIDER_ICLOUD};

const BOOK: &str = "https://p12-contacts.icloud.com/1/carddavhome/card/";
const CARD: &str = "/1/carddavhome/card/a.vcf";
const EMAIL: &str = "ramit@example.org";

fn book() -> Url {
    Url::parse(BOOK).unwrap()
}

fn icloud() -> Acct<'static> {
    Acct::new(PROVIDER_ICLOUD, EMAIL)
}

/// A reply with a body that needn't be text.
fn bytes(status: u16, etag: Option<&str>, body: &[u8]) -> HopReply {
    let headers: Vec<_> = etag.iter().map(|e| ("ETag", *e)).collect();
    let mut out = reply(status, &headers, "");
    out.body = body.to_vec();
    out
}

async fn read_when(answer: fn(&Seen) -> std::result::Result<HopReply, DavError>) -> Asked<Got> {
    let (client, book) = (client(ScriptedHops::new(answer)), book());
    let sender = Sender::new(&client, &book, Gate::Open);
    sender.read(CARD).await
}

#[tokio::test]
async fn a_card_is_only_held_whole_and_with_its_version() {
    let whole = read_when(|_| Ok(bytes(200, Some("\"v1\""), "héllo".as_bytes()))).await;
    assert!(
        matches!(whole, Ok(Got::Card(f)) if f.exact && f.text == "héllo" && f.version.as_str() == "\"v1\"")
    );
    // Bytes that aren't UTF-8 would go back as something else: the card is read as the reading pass
    // reads it, and never written from.
    let odd = |_: &Seen| Ok(bytes(200, Some("\"v1\""), &[b'a', 0xff]));
    let (client, book) = (client(ScriptedHops::new(odd)), book());
    let sender = Sender::new(&client, &book, Gate::Open);
    let Ok(Got::Card(fresh)) = sender.read(CARD).await else {
        panic!("read");
    };
    assert!(!fresh.exact);
    assert!(matches!(
        sender
            .change(&fresh, "BEGIN:VCARD", About::Card(None))
            .await,
        Ok(Sent::Refused)
    ));
    // A card with no version of its own can't be written under a condition.
    assert!(matches!(
        read_when(|_| Ok(bytes(200, None, b"a"))).await,
        Ok(Got::Refused)
    ));
    assert!(matches!(
        read_when(|_| Ok(bytes(200, Some("W/\"v1\""), b"a"))).await,
        Ok(Got::Refused)
    ));
    assert!(matches!(
        read_when(|_| Ok(bytes(404, None, b""))).await,
        Ok(Got::Gone)
    ));
    assert!(matches!(
        read_when(|_| Ok(bytes(403, None, b""))).await,
        Ok(Got::Refused)
    ));
}

#[tokio::test]
async fn no_answer_and_a_server_error_are_nobodys_word() {
    for answer in [
        (|_| Err(DavError::Offline)) as fn(&Seen) -> std::result::Result<HopReply, DavError>,
        |_| Ok(bytes(500, None, b"")),
        |_| Ok(bytes(503, None, b"")),
    ] {
        assert!(matches!(read_when(answer).await, Err(Trouble::Silent)));
        let (client, book) = (client(ScriptedHops::new(answer)), book());
        let sender = Sender::new(&client, &book, Gate::Open);
        let sent = sender.create("n.vcf", "card", About::New(&[])).await;
        assert!(matches!(sent, Err(Trouble::Silent)));
    }
    // What the whole account stops for.
    assert!(matches!(
        read_when(|_| Ok(bytes(401, None, b""))).await,
        Err(Trouble::Stop(Stop::SignedOut))
    ));
    assert!(matches!(
        read_when(|_| Ok(bytes(429, None, b""))).await,
        Err(Trouble::Stop(Stop::Busy))
    ));
}

/// Whether the trouble is one card's: the book itself is asked, and a server that stumbles over that too
/// is an outage.
#[tokio::test]
async fn a_book_that_answers_makes_it_the_cards_trouble() {
    for (status, stop) in [
        (207, None),
        (403, None),
        (500, Some(Stop::Busy)),
        (503, Some(Stop::Busy)),
        (401, Some(Stop::SignedOut)),
    ] {
        let client = client(ScriptedHops::new(move |_| Ok(bytes(status, None, b""))));
        let book = book();
        let sender = Sender::new(&client, &book, Gate::Open);
        assert_eq!(sender.answers().await.err(), stop, "{status}");
        assert_eq!(sender.silences(), 0, "only a card's silence counts");
    }
}

#[tokio::test]
async fn a_change_goes_where_the_card_answered_and_a_new_card_beside_the_others() {
    // Listed with an encoded @, served with a plain one.
    let client = client(ScriptedHops::new(|seen| {
        Ok(match (seen.method, seen.path().contains("%40")) {
            ("GET", true) => bytes(404, None, b""),
            ("GET", false) => bytes(200, Some("\"v1\""), b"text"),
            _ => bytes(204, Some("\"v2\""), b""),
        })
    }));
    let book = book();
    let sender = Sender::new(&client, &book, Gate::Open);
    let Ok(Got::Card(fresh)) = sender.read("/1/carddavhome/card/d%40x.vcf").await else {
        panic!("a card");
    };
    let sent = sender.change(&fresh, "new", About::Card(None)).await;
    assert!(matches!(sent, Ok(Sent::Done(Some(v))) if v.as_str() == "\"v2\""));
    let sent = sender.create("n.vcf", "card", About::New(&[])).await;
    assert!(matches!(sent, Ok(Sent::Done(_))));
    let seen = client.transport().seen();
    let went = |i: usize| (seen[i].method, seen[i].path(), seen[i].header("if-match"));
    assert_eq!(
        went(2),
        ("PUT", "/1/carddavhome/card/d@x.vcf".into(), Some("\"v1\""))
    );
    assert_eq!(went(3), ("PUT", "/1/carddavhome/card/n.vcf".into(), None));
}

/// A label that is a list in this account, at this path.
fn list(conn: &Connection, acct: Acct, name: &str, path: &str) {
    let id = conn
        .query_row(
            "SELECT id FROM contact_labels WHERE name = ?1",
            [name],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or_else(|_| people::create_label(conn, name).unwrap());
    conn.execute(
        "INSERT INTO label_sources(label_id, provider, account, external_id) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![id, acct.provider, acct.email, path],
    )
    .unwrap();
}

#[test]
fn a_dev_build_names_one_icloud_list_or_may_change_nothing() {
    let (_dir, conn) = store();
    let google = Acct::new(PROVIDER_GOOGLE, EMAIL);
    list(&conn, icloud(), "PM test", "/1/card/list.vcf");
    list(&conn, google, "PM test", "contactGroups/a1");
    list(&conn, google, "Google only", "contactGroups/b2");
    let opens = |named: Option<&str>| match resolve_for(&conn, icloud(), named).unwrap() {
        Gate::List { path, .. } => Some(path),
        Gate::Shut => None,
        Gate::Open => panic!("a dev build is never open"),
    };
    assert_eq!(
        opens(Some(" pm TEST ")).as_deref(),
        Some("/1/card/list.vcf")
    );
    for shut in [
        None,
        Some(""),
        Some("  "),
        Some("Nothing"),
        Some("Google only"),
    ] {
        assert_eq!(opens(shut), None, "{shut:?}");
    }
    // Nor does another account's list at another address open this one.
    let other = Acct::new(PROVIDER_ICLOUD, "someone@example.org");
    assert!(matches!(
        resolve_for(&conn, other, Some("PM test")).unwrap(),
        Gate::Shut
    ));
}

/// A card that was read at another address is changed there, not sent round by the old one.
#[tokio::test]
async fn a_change_goes_to_the_address_that_gave_the_card() {
    const MOVED: &str = "https://p99-contacts.icloud.com/1/carddavhome/card/a.vcf";
    let went = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = went.clone();
    let client = client(ScriptedHops::new(move |seen| {
        log.lock().unwrap().push((seen.method, seen.url.clone()));
        Ok(match (seen.method, seen.url == MOVED) {
            (_, false) => reply(301, &[("Location", MOVED)], ""),
            ("PUT", true) => reply(204, &[("ETag", "\"v2\"")], ""),
            (_, true) => reply(200, &[("ETag", "\"v1\"")], "BEGIN:VCARD"),
        })
    }));
    let book = book();
    let sender = Sender::new(&client, &book, Gate::Open);
    let Ok(Got::Card(fresh)) = sender.read(CARD).await else {
        panic!("read");
    };
    went.lock().unwrap().clear();
    let sent = sender
        .change(&fresh, "BEGIN:VCARD", About::Card(None))
        .await;
    assert!(matches!(sent, Ok(Sent::Done(_))));
    assert_eq!(*went.lock().unwrap(), [("PUT", MOVED.to_string())]);
}

#[tokio::test]
async fn a_dev_build_changes_only_who_is_in_the_list() {
    let members = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:PM test\r\nX-ADDRESSBOOKSERVER-KIND:group\r\n\
                   X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:IN-IT\r\nEND:VCARD\r\n";
    let gate = || Gate::List {
        path: "/1/carddavhome/card/list.vcf".into(),
        label_key: "pm test".into(),
    };
    let answer = move |seen: &Seen| {
        Ok(match (seen.method, seen.path().ends_with("list.vcf")) {
            ("GET", true) => bytes(200, Some("\"g\""), members.as_bytes()),
            ("GET", false) => bytes(200, Some("\"v1\""), b"text"),
            _ => bytes(204, None, b""),
        })
    };
    let writes = |c: &Client<ScriptedHops>| {
        let seen = c.transport().seen();
        seen.iter().filter(|s| s.method != "GET").count()
    };
    let (net, book) = (client(ScriptedHops::new(answer)), book());
    let sender = Sender::new(&net, &book, gate());
    let Ok(Got::Card(fresh)) = sender.read(CARD).await else {
        panic!("a card");
    };
    for (ident, may) in [
        (Some("in-it"), true),
        (Some("not-in-it"), false),
        (None, false),
    ] {
        let before = writes(&net);
        let changed = sender.change(&fresh, "new", About::Card(ident)).await;
        let deleted = sender.delete(&fresh, About::Card(ident)).await;
        assert_eq!(matches!(changed, Ok(Sent::Done(_))), may, "{ident:?}");
        assert_eq!(matches!(deleted, Ok(Sent::Done(_))), may, "{ident:?}");
        assert_eq!(writes(&net) - before, if may { 2 } else { 0 }, "{ident:?}");
    }
    // A new person goes only where PM has given them the list's label.
    for (labels, may) in [
        (vec!["PM Test".to_string()], true),
        (vec!["Other".into()], false),
    ] {
        let made = sender.create("n.vcf", "card", About::New(&labels)).await;
        assert_eq!(matches!(made, Ok(Sent::Done(_))), may, "{labels:?}");
    }
    // Of the lists themselves, only the one named; and no new one.
    for (path, may) in [
        ("/1/carddavhome/card/list.vcf", true),
        ("/1/carddavhome/card/other.vcf", false),
    ] {
        let changed = sender.change(&fresh, "new", About::List(path)).await;
        let deleted = sender.delete(&fresh, About::List(path)).await;
        assert_eq!(matches!(changed, Ok(Sent::Done(_))), may, "{path}");
        assert_eq!(matches!(deleted, Ok(Sent::Done(_))), may, "{path}");
    }
    let before = writes(&net);
    let made = sender.create("l.vcf", members, About::NewList).await;
    assert!(matches!(made, Ok(Sent::Refused)) && writes(&net) == before);
    // With no list named, nothing at all is sent.
    let (net, before) = (client(ScriptedHops::new(answer)), 0);
    let shut = Sender::new(&net, &book, Gate::Shut);
    for about in [
        About::Card(Some("in-it")),
        About::List("/1/carddavhome/card/list.vcf"),
    ] {
        let sent = shut.change(&fresh, "new", about).await;
        assert!(matches!(sent, Ok(Sent::Refused)) && writes(&net) == before);
    }
}
