// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Apple pass's tests, on a scripted address book (a fake iCloud behind the DAV client's own
//! scripted transport, in the style of `mods::netfetch`'s `ScriptedHops`) and a throwaway store. Every
//! person is invented (example.org addresses, made-up names and ids). The fake keeps real state, with
//! versions and a sync token that moves, so what PM asks for and reads is what is tested, and it
//! reproduces what iCloud did in the probes: the book lists itself without its closing `/`, and a
//! multiget naming it answers 400.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Duration, Utc};
use rusqlite::params;

use super::super::pass::{Ctl, End, Stop};
use super::super::test_support::{store, TestStore};
use super::super::{due_accounts, groups, settle_turn, AccountRun, Due};
use super::*;
use crate::contacts_accounts::{ListsMode, SyncMode};
use crate::dav::client::fake::{client, reply, ScriptedHops, Seen};
use crate::dav::client::{Client, HopReply};
use crate::dav::unread::GIVE_UP_AFTER;
use crate::people::{self, PersonDraft};

/// What PM sends, on the same fake.
#[path = "outbound_icloud_tests.rs"]
mod sending;

const APPLE_ID: &str = "ramit@example.org";
const ACCOUNT: Acct<'static> = Acct {
    provider: crate::people::PROVIDER_ICLOUD,
    email: APPLE_ID,
};
const BOOK: &str = "/1234567/carddavhome/card/";
const BOOK_NO_SLASH: &str = "/1234567/carddavhome/card";
/// A second address book, for an account that has two.
const WORK: &str = "/1234567/carddavhome/work/";

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-18T10:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
}

fn ctl(force_full: bool) -> Ctl {
    Ctl {
        now: now(),
        force_full,
        full_blocked: false,
        scope: None,
        held: Vec::new(),
    }
}

// --- the fake address book -------------------------------------------------------------------------------

const PRINCIPAL: &str = r#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/</D:href>
    <D:propstat><D:prop><D:current-user-principal><D:href>/1234567/principal/</D:href>
    </D:current-user-principal></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
    </D:response></D:multistatus>"#;
const HOME: &str = r#"<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
    <D:response><D:href>/1234567/principal/</D:href><D:propstat><D:prop><C:addressbook-home-set>
    <D:href>https://p12-contacts.icloud.com:443/1234567/carddavhome/</D:href>
    </C:addressbook-home-set></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>
    </D:response></D:multistatus>"#;
const BOOKS: &str = r#"<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">
    <D:response><D:href>/1234567/carddavhome/</D:href><D:propstat><D:prop>
    <D:resourcetype><D:collection/></D:resourcetype></D:prop>
    <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>
    <D:response><D:href>/1234567/carddavhome/card/</D:href><D:propstat><D:prop>
    <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>
    <D:displayname>Contacts</D:displayname></D:prop>
    <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>"#;
/// The second book's entry, put before the closing tag of [`BOOKS`] when the fake has two.
const WORK_ENTRY: &str = r#"<D:response><D:href>/1234567/carddavhome/work/</D:href><D:propstat><D:prop>
    <D:resourcetype><D:collection/><C:addressbook/></D:resourcetype></D:prop>
    <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"#;

struct Stored {
    data: String,
    etag: String,
    at: u32,
}

/// What a request was, as the fake saw it. Anything PM has no business sending panics the fake.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Req {
    /// PM asked whether the book answers at all.
    There,
    /// A card put at this path, over this version (`None`: only where nothing is).
    Put(String, Option<String>),
    Delete(String),
    Discovery,
    Versions,
    /// A sync-collection with this token.
    Sync(Option<String>),
    /// A multiget naming these paths.
    Multiget(Vec<String>),
    Get(String),
}

#[derive(Default)]
struct Book {
    version: u32,
    cards: BTreeMap<String, Stored>,
    /// Cards removed: path and the version they went at.
    removed: Vec<(String, u32)>,
    log: Vec<Req>,
    // How it misbehaves.
    /// The book lists itself without its closing slash, and answers 400 to a multiget naming it.
    lists_itself: bool,
    /// Every multiget answers 400.
    multiget_400: bool,
    /// A sync-collection that carries a token answers this status.
    token_refusal: Option<u16>,
    /// Every sync-collection answers this status.
    sync_refusal: Option<u16>,
    /// A GET of a path ending in one of these answers 500, and a multiget leaves it out.
    broken: Vec<String>,
    /// What a GET of a broken card answers instead of 500.
    broken_status: Option<u16>,
    /// A listing says it was cut short (a 507 response in the multistatus).
    cut_short: bool,
    /// The book answers 404 (its address changed, or it went) unless asked at this path.
    moved_to: Option<String>,
    /// The password was refused.
    signed_out: bool,
    /// Discovery finds a second address book, [`WORK`], whose cards are those under its path.
    second_book: bool,
    /// The n-th multiget since the log was last cleared (counting from 1) never gets an answer.
    offline_on_multiget: Option<usize>,
    /// Every request is throttled, with this Retry-After.
    busy: Option<&'static str>,
    /// A refused token's error names `valid-sync-token` (RFC 6578).
    stale_body: bool,
    /// No request gets an answer.
    offline: bool,
    /// A GET of a path ending in one of these gets no answer, and a multiget leaves it out.
    silent: Vec<String>,
    /// What becomes of the next writes, in order; after them each is done and answered.
    fates: VecDeque<Fate>,
    /// Something that happens as each request arrives, before it is answered.
    meanwhile: Option<Meanwhile>,
}

type Meanwhile = Arc<dyn Fn(&mut Book, &Seen) + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fate {
    /// Done, and the answer never arrives.
    Lost,
    /// Never arrives.
    Dropped,
    /// Not done: this status.
    Refused(u16),
    /// Done, and answered with a server error all the same.
    DoneBut(u16),
}

impl Book {
    fn set(&mut self, path: &str, data: &str) {
        self.version += 1;
        let v = self.version;
        self.removed.retain(|(p, _)| p != path);
        let stored = Stored {
            data: data.to_string(),
            etag: format!("\"e{v}\""),
            at: v,
        };
        self.cards.insert(path.to_string(), stored);
    }

    fn drop_card(&mut self, path: &str) {
        self.version += 1;
        self.cards.remove(path);
        self.removed.push((path.to_string(), self.version));
    }

    /// A PUT or a DELETE, as iCloud was seen to answer them: a stale `If-Match` is refused on a PUT and
    /// ignored on a DELETE, and a new card over an existing one is a 403.
    fn write(&mut self, seen: &Seen) -> std::result::Result<HopReply, DavError> {
        let path = seen.path();
        let (over, new) = (seen.header("if-match"), seen.header("if-none-match"));
        let over = over.map(str::to_string);
        self.log.push(match seen.method {
            "PUT" => Req::Put(path.clone(), over.clone()),
            _ => Req::Delete(path.clone()),
        });
        assert_ne!(over.as_deref(), Some("*"), "a write over whatever is there");
        assert!(
            over.is_some() != (new == Some("*")),
            "a write with no condition"
        );
        let fate = self.fates.pop_front();
        match fate {
            Some(Fate::Dropped) => return Err(DavError::Offline),
            Some(Fate::Refused(status)) => return Ok(reply(status, &[], "")),
            _ => {}
        }
        let there = self.cards.get(&path).map(|c| c.etag.clone());
        let status = match (seen.method, &over, &there) {
            ("DELETE", _, None) => 404,
            ("DELETE", _, Some(_)) => {
                self.drop_card(&path);
                204
            }
            (_, None, Some(_)) => 403,
            (_, Some(over), there) if there.as_ref() != Some(over) => 412,
            _ => {
                self.set(&path, seen.body.as_deref().unwrap());
                if there.is_some() {
                    204
                } else {
                    201
                }
            }
        };
        match fate {
            Some(Fate::Lost) => Err(DavError::Offline),
            Some(Fate::DoneBut(status)) => Ok(reply(status, &[], "")),
            _ => {
                let now = self.cards.get(&path).map(|c| c.etag.clone());
                let etag = now.filter(|_| status < 300 && seen.method == "PUT");
                let headers: Vec<_> = etag.iter().map(|e| ("ETag", e.as_str())).collect();
                Ok(reply(status, &headers, ""))
            }
        }
    }
}

#[derive(Clone, Default)]
struct Apple(Arc<Mutex<Book>>);

fn path_of(name: &str) -> String {
    format!("{BOOK}{name}.vcf")
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;")
}

fn work_path_of(name: &str) -> String {
    format!("{WORK}{name}.vcf")
}

impl Apple {
    fn put(&self, name: &str, data: &str) {
        self.put_at(&path_of(name), data);
    }

    /// A card of the second book.
    fn put_work(&self, name: &str, data: &str) {
        self.put_at(&work_path_of(name), data);
    }

    fn put_at(&self, path: &str, data: &str) {
        self.0.lock().unwrap().set(path, data);
    }

    fn remove(&self, name: &str) {
        self.0.lock().unwrap().drop_card(&path_of(name));
    }

    /// A card exactly as it is now (its text and its version), to put back later.
    fn take(&self, name: &str) -> (String, String) {
        self.with(|b| {
            let c = &b.cards[&path_of(name)];
            (c.data.clone(), c.etag.clone())
        })
    }

    /// A card put back with the very version it had: the book lists it as a change, with an etag
    /// PM has seen before.
    fn restore(&self, name: &str, (data, etag): (String, String)) {
        let mut b = self.0.lock().unwrap();
        b.version += 1;
        let v = b.version;
        let path = path_of(name);
        b.removed.retain(|(p, _)| *p != path);
        b.cards.insert(path, Stored { data, etag, at: v });
    }

    fn with<T>(&self, f: impl FnOnce(&mut Book) -> T) -> T {
        f(&mut self.0.lock().unwrap())
    }

    fn log(&self) -> Vec<Req> {
        self.0.lock().unwrap().log.clone()
    }

    fn clear_log(&self) {
        self.0.lock().unwrap().log.clear();
    }

    fn client(&self) -> Client<ScriptedHops> {
        let this = self.clone();
        client(ScriptedHops::new(move |seen| this.answer(seen)))
    }

    fn answer(&self, seen: &Seen) -> std::result::Result<HopReply, DavError> {
        let mut b = self.0.lock().unwrap();
        if let Some(happens) = b.meanwhile.clone() {
            happens(&mut b, seen);
        }
        if b.offline {
            return Err(DavError::Offline);
        }
        if b.signed_out {
            return Ok(reply(401, &[], ""));
        }
        if let Some(wait) = b.busy {
            return Ok(reply(429, &[("Retry-After", wait)], ""));
        }
        let path = seen.path();
        let body = seen.body.clone().unwrap_or_default();
        let at_work = b.second_book && (path == WORK || path == WORK.trim_end_matches('/'));
        let at_book = at_work
            || match &b.moved_to {
                Some(new) => path == *new || path == new.trim_end_matches('/'),
                None => path == BOOK || path == BOOK_NO_SLASH,
            };
        // The cards of the book asked: a card's path says which book it is in.
        let prefix = if at_work { WORK } else { BOOK };
        Ok(match seen.method {
            "PROPFIND" => match (seen.url.as_str(), seen.header("depth")) {
                ("https://contacts.icloud.com/", Some("0")) => {
                    b.log.push(Req::Discovery);
                    reply(207, &[], PRINCIPAL)
                }
                ("https://contacts.icloud.com/1234567/principal/", Some("0")) => {
                    b.log.push(Req::Discovery);
                    reply(207, &[], HOME)
                }
                ("https://p12-contacts.icloud.com/1234567/carddavhome/", Some("1")) => {
                    b.log.push(Req::Discovery);
                    if b.second_book {
                        let both = BOOKS
                            .replace("</D:multistatus>", &format!("{WORK_ENTRY}</D:multistatus>"));
                        reply(207, &[], &both)
                    } else {
                        reply(207, &[], BOOKS)
                    }
                }
                (_, Some("1")) if at_book => {
                    b.log.push(Req::Versions);
                    let mut out = String::from("<D:multistatus xmlns:D=\"DAV:\">");
                    for (p, c) in b.cards.iter().filter(|(p, _)| p.starts_with(prefix)) {
                        out.push_str(&format!(
                            "<D:response><D:href>{p}</D:href><D:propstat><D:prop>\
                             <D:getetag>{}</D:getetag></D:prop>\
                             <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>",
                            c.etag
                        ));
                    }
                    if b.cut_short {
                        out.push_str(&format!(
                            "<D:response><D:href>{BOOK}</D:href>\
                             <D:status>HTTP/1.1 507 Insufficient Storage</D:status></D:response>"
                        ));
                    }
                    out.push_str("</D:multistatus>");
                    reply(207, &[], &out)
                }
                (_, Some("0")) if at_book => {
                    b.log.push(Req::There);
                    reply(207, &[], "<D:multistatus xmlns:D=\"DAV:\"/>")
                }
                _ => reply(404, &[], ""),
            },
            "REPORT" if body.contains("sync-collection") => {
                let token = body
                    .split("<D:sync-token>")
                    .nth(1)
                    .and_then(|t| t.split("</D:sync-token>").next())
                    .filter(|t| !t.is_empty())
                    .map(str::to_string);
                b.log.push(Req::Sync(token.clone()));
                if !at_book {
                    return Ok(reply(404, &[], ""));
                }
                if let Some(status) = b.sync_refusal {
                    return Ok(reply(status, &[], ""));
                }
                if let (Some(_), Some(status)) = (&token, b.token_refusal) {
                    let error = if b.stale_body {
                        r#"<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>"#
                    } else {
                        ""
                    };
                    return Ok(reply(status, &[], error));
                }
                let since: u32 = token
                    .as_deref()
                    .and_then(|t| t.trim_start_matches('t').parse().ok())
                    .unwrap_or(0);
                let mut out = String::from("<D:multistatus xmlns:D=\"DAV:\">");
                for (p, c) in b
                    .cards
                    .iter()
                    .filter(|(p, c)| c.at > since && p.starts_with(prefix))
                {
                    out.push_str(&format!(
                        "<D:response><D:href>{p}</D:href><D:propstat><D:prop>\
                         <D:getetag>{}</D:getetag></D:prop>\
                         <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>",
                        c.etag
                    ));
                }
                if b.lists_itself {
                    out.push_str(&format!(
                        "<D:response><D:href>{BOOK_NO_SLASH}</D:href><D:propstat><D:prop>\
                         <D:getetag>\"book\"</D:getetag></D:prop>\
                         <D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
                    ));
                }
                if token.is_some() {
                    for (p, _) in b
                        .removed
                        .iter()
                        .filter(|(p, at)| *at > since && p.starts_with(prefix))
                    {
                        out.push_str(&format!(
                            "<D:response><D:href>{p}</D:href>\
                             <D:status>HTTP/1.1 404 Not Found</D:status></D:response>"
                        ));
                    }
                }
                if b.cut_short {
                    out.push_str(&format!(
                        "<D:response><D:href>{BOOK}</D:href>\
                         <D:status>HTTP/1.1 507 Insufficient Storage</D:status></D:response>"
                    ));
                }
                out.push_str(&format!(
                    "<D:sync-token>t{}</D:sync-token></D:multistatus>",
                    b.version
                ));
                reply(207, &[], &out)
            }
            "REPORT" => {
                assert_eq!(seen.header("depth"), Some("0"), "a multiget is Depth 0");
                let hrefs: Vec<String> = body
                    .split("<D:href>")
                    .skip(1)
                    .filter_map(|h| h.split("</D:href>").next())
                    .map(str::to_string)
                    .collect();
                b.log.push(Req::Multiget(hrefs.clone()));
                let nth = b
                    .log
                    .iter()
                    .filter(|r| matches!(r, Req::Multiget(_)))
                    .count();
                if b.offline_on_multiget == Some(nth) {
                    return Err(DavError::Offline);
                }
                if !at_book {
                    return Ok(reply(404, &[], ""));
                }
                if b.multiget_400 || (b.lists_itself && hrefs.iter().any(|h| h == BOOK_NO_SLASH)) {
                    return Ok(reply(400, &[], ""));
                }
                let mut out = String::from(
                    "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:carddav\">",
                );
                for href in hrefs {
                    let mut out_of_reach = b.broken.iter().chain(&b.silent);
                    if out_of_reach.any(|s| href.ends_with(s.as_str())) {
                        continue;
                    }
                    match b.cards.get(&href) {
                        Some(c) => out.push_str(&format!(
                            "<D:response><D:href>{href}</D:href><D:propstat><D:prop>\
                             <D:getetag>{}</D:getetag><C:address-data>{}</C:address-data>\
                             </D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>\
                             </D:response>",
                            c.etag,
                            xml_escape(&c.data)
                        )),
                        None => out.push_str(&format!(
                            "<D:response><D:href>{href}</D:href>\
                             <D:status>HTTP/1.1 404 Not Found</D:status></D:response>"
                        )),
                    }
                }
                out.push_str("</D:multistatus>");
                reply(207, &[], &out)
            }
            "GET" => {
                b.log.push(Req::Get(path.clone()));
                if b.silent.iter().any(|s| path.ends_with(s.as_str())) {
                    return Err(DavError::Offline);
                }
                if path == BOOK_NO_SLASH && b.lists_itself {
                    reply(400, &[], "")
                } else if b.broken.iter().any(|s| path.ends_with(s.as_str())) {
                    reply(b.broken_status.unwrap_or(500), &[], "")
                } else if let Some(c) = b.cards.get(&path) {
                    let mut out = reply(200, &[("ETag", &c.etag)], &c.data);
                    // A card whose bytes aren't UTF-8, which a `String` can't hold: this stands in.
                    if let Some((before, after)) = c.data.split_once('\u{E000}') {
                        out.body = [before.as_bytes(), &[0xff], after.as_bytes()].concat();
                    }
                    out
                } else {
                    reply(404, &[], "")
                }
            }
            "PUT" | "DELETE" => return b.write(seen),
            other => panic!("PM sent {other} to iCloud"),
        })
    }
}

// --- cards -----------------------------------------------------------------------------------------------

const RAMIT: &str = "11111111-2222-3333-4444-555555555555";
const DEE: &str = "66666666-7777-8888-9999-000000000000";
const CY: &str = "aaaaaaaa-0000-1111-2222-333333333333";

fn crlf(lines: &[&str]) -> String {
    let mut out = lines.join("\r\n");
    out.push_str("\r\n");
    out
}

fn person(uid: &str, given: &str, email: &str) -> String {
    crlf(&[
        "BEGIN:VCARD",
        "VERSION:3.0",
        &format!("N:Example;{given};;;"),
        &format!("FN:{given} Example"),
        &format!("EMAIL;type=INTERNET;type=HOME:{email}"),
        &format!("UID:{uid}"),
        "END:VCARD",
    ])
}

fn list(uid: &str, name: &str, members: &[&str]) -> String {
    let mut lines = vec![
        "BEGIN:VCARD".to_string(),
        "VERSION:3.0".into(),
        format!("N:{name};;;;"),
        format!("FN:{name}"),
        "X-ADDRESSBOOKSERVER-KIND:group".into(),
    ];
    for m in members {
        lines.push(format!("X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:{m}"));
    }
    lines.push(format!("UID:{uid}"));
    lines.push("END:VCARD".into());
    let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
    crlf(&refs)
}

/// The usual book: Ramit and Dee, and a list of both.
fn usual() -> Apple {
    let apple = Apple::default();
    apple.put("ramit", &person(RAMIT, "Ramit", "ramit@example.org"));
    apple.put("dee", &person(DEE, "Dee", "dee@example.org"));
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE]));
    apple
}

// --- the store -------------------------------------------------------------------------------------------

struct Env {
    _dir: tempfile::TempDir,
    /// Shared, so something can happen in PM while a request is out ([`Book::meanwhile`]).
    store: Arc<TestStore>,
}

fn env() -> Env {
    let (dir, conn) = store();
    contacts_accounts::upsert_source_for(&conn, ACCOUNT).unwrap();
    contacts_accounts::set_sync_mode_for(&conn, ACCOUNT, Some(SyncMode::Live)).unwrap();
    Env {
        _dir: dir,
        store: Arc::new(TestStore::new(conn)),
    }
}

impl Env {
    fn n(&self, sql: &str) -> i64 {
        self.store
            .read(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    fn names(&self, sql: &str) -> Vec<String> {
        self.store.read(|c| {
            let mut stmt = c.prepare(sql).unwrap();
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
            rows.map(|r| r.unwrap()).collect()
        })
    }

    fn labels_of(&self, name: &str) -> Vec<String> {
        self.names(&format!(
            "SELECT l.name FROM person_labels pl JOIN contact_labels l ON l.id = pl.label_id \
               JOIN people p ON p.id = pl.person_id WHERE p.display_name = '{name}' ORDER BY l.name"
        ))
    }

    fn state_of(&self, name: &str) -> String {
        self.store.read(|c| {
            c.query_row(
                "SELECT state FROM person_sources WHERE external_id = ?1",
                params![path_of(name)],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    fn cursor(&self) -> IcloudCursor {
        self.store.read(|c| load_cursor(c, ACCOUNT).unwrap())
    }

    async fn pass(&self, apple: &Apple) -> End {
        sync_account(&self.store, &apple.client(), ACCOUNT, &ctl(false)).await
    }

    async fn pass_full(&self, apple: &Apple) -> End {
        sync_account(&self.store, &apple.client(), ACCOUNT, &ctl(true)).await
    }
}

fn syncs(log: &[Req]) -> Vec<Option<String>> {
    log.iter()
        .filter_map(|r| match r {
            Req::Sync(t) => Some(t.clone()),
            _ => None,
        })
        .collect()
}

fn multigets(log: &[Req]) -> Vec<Vec<String>> {
    log.iter()
        .filter_map(|r| match r {
            Req::Multiget(h) => Some(h.clone()),
            _ => None,
        })
        .collect()
}

// --- a first read ----------------------------------------------------------------------------------------

#[tokio::test]
async fn a_first_read_makes_the_people_and_the_list_and_keeps_a_token() {
    let env = env();
    let apple = usual();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none(), "a first read ends whole");
    assert!(end.report.full && end.report.changed);
    assert_eq!(end.report.created, 2);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(
        env.names("SELECT display_name FROM people ORDER BY display_name"),
        ["Dee Example", "Ramit Example"]
    );
    // Both are linked to this account by the card's path, and nothing waits to be sent.
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE provider = 'icloud' AND account = 'ramit@example.org' AND state = 'linked'"),
        2
    );
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        0
    );
    // The list is a label, with both in it, linked by the card's path.
    assert_eq!(env.labels_of("Ramit Example"), ["Book Club"]);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert_eq!(
        env.names("SELECT external_id FROM label_sources WHERE provider = 'icloud'"),
        [path_of("book")]
    );
    // The cursor holds the book, its token and the day of the full listing.
    let cur = env.cursor();
    assert_eq!(cur.books.len(), 1);
    assert_eq!(
        cur.books[0].url,
        "https://p12-contacts.icloud.com/1234567/carddavhome/card/"
    );
    assert_eq!(cur.books[0].token.as_deref(), Some("t3"));
    assert!(cur.books[0].full_at.is_some());
    // What PM asked: discovery, a change list from nothing, one multiget naming the three cards.
    let log = apple.log();
    assert_eq!(log[..3], [Req::Discovery, Req::Discovery, Req::Discovery]);
    assert_eq!(syncs(&log), [None]);
    assert_eq!(multigets(&log).len(), 1);
    assert_eq!(multigets(&log)[0].len(), 3);
    assert!(!log.iter().any(|r| matches!(r, Req::Get(_))));
}

/// Nobody is changed by what PM never asked for: only PROPFIND, REPORT and GET ever reach the fake
/// (it panics on anything else), and a pass over a book with nothing new asks for nothing but its
/// change list.
#[tokio::test]
async fn a_pass_with_nothing_new_asks_for_the_change_list_and_nothing_else() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && !end.report.changed && !end.report.full);
    assert_eq!(apple.log(), [Req::Sync(Some("t3".into()))]);
    assert_eq!(env.cursor().books[0].token.as_deref(), Some("t3"));
}

// --- changes ---------------------------------------------------------------------------------------------

/// Only the card that changed is read, with the lists (which say who is in what); and a person's own
/// edit leaves them in their list, which is the one thing a card read on its own can't tell.
#[tokio::test]
async fn a_changed_card_is_read_with_the_lists_and_keeps_its_labels() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("dee", &person(DEE, "Dee", "dee.new@example.org"));
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.changed && !end.report.full);
    assert_eq!(end.report.updated, 1);
    assert_eq!(syncs(&apple.log()), [Some("t3".to_string())]);
    assert_eq!(
        multigets(&apple.log()),
        [vec![path_of("dee"), path_of("book")]]
    );
    assert_eq!(
        env.names("SELECT d.value FROM person_details d JOIN people p ON p.id = d.person_id WHERE p.display_name = 'Dee Example'"),
        ["dee.new@example.org"]
    );
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert_eq!(env.cursor().books[0].token.as_deref(), Some("t4"));
}

/// A list is a card of its own, so adding someone to it moves nobody's own card: the people PM holds
/// are read again, and the label follows the list, both ways.
#[tokio::test]
async fn adding_and_removing_someone_from_a_list_moves_their_label() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    assert!(env.labels_of("Cy Example").is_empty());
    // Cy joins, Dee leaves. Neither person's card changed.
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, CY]));
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.changed);
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert_eq!(env.labels_of("Ramit Example"), ["Book Club"]);
    assert!(env.labels_of("Dee Example").is_empty());
    // A person's link says nothing was sent anywhere: this is all reading.
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        0
    );
    // The people PM holds were read once more, in the same round trip as nothing else.
    let read: Vec<String> = multigets(&apple.log()).concat();
    for name in ["ramit", "dee", "cy", "book"] {
        assert!(read.contains(&path_of(name)), "{name}");
    }
}

#[tokio::test]
async fn a_list_that_is_renamed_renames_its_label_and_one_that_goes_leaves_the_label() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Reading Group", &[RAMIT, DEE]));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Dee Example"), ["Reading Group"]);
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    // The list goes: the label stays on everyone, and PM keeps a note for the user to decide.
    apple.remove("book");
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels_of("Dee Example"), ["Reading Group"]);
    assert_eq!(env.labels_of("Ramit Example"), ["Reading Group"]);
    let notes = env.store.read(|c| groups::notes_of(c, ACCOUNT).unwrap());
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].kind, groups::NOTE_DELETED);
}

/// A PM label of the same name is adopted, never doubled (the rule Google's groups follow).
#[tokio::test]
async fn a_list_is_adopted_by_a_label_of_the_same_name() {
    let env = env();
    env.store
        .read(|c| people::create_label(c, "book club").unwrap());
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    assert_eq!(
        env.names("SELECT l.name FROM contact_labels l JOIN label_sources s ON s.label_id = l.id"),
        ["book club"]
    );
    assert_eq!(env.labels_of("Ramit Example"), ["book club"]);
}

#[tokio::test]
async fn a_card_the_book_drops_marks_the_link_gone_and_deletes_nobody() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.remove("dee");
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.gone == 1);
    assert_eq!(env.state_of("dee"), "gone");
    assert_eq!(env.state_of("ramit"), "linked");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    // Her card comes back: the link is live again.
    apple.put("dee", &person(DEE, "Dee", "dee@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.state_of("dee"), "linked");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
}

// --- when iCloud refuses or stumbles ----------------------------------------------------------------------

/// The probes' book: it lists itself with no closing `/`, and a multiget naming it fails as a whole.
#[tokio::test]
async fn a_book_that_lists_itself_is_read_without_it() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.lists_itself = true);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(end.report.created, 2);
    assert_eq!(end.report.skipped, 0);
    // One multiget, and the book was never named in it or asked for.
    assert_eq!(multigets(&apple.log()).len(), 1);
    assert!(!multigets(&apple.log())[0].contains(&BOOK_NO_SLASH.to_string()));
    assert!(!apple.log().iter().any(|r| matches!(r, Req::Get(_))));
}

/// Whatever the cause of a multiget's 400, every card is read, one request each.
#[tokio::test]
async fn when_a_multiget_always_fails_every_card_is_read_by_get() {
    let env = env();
    let apple = usual();
    apple.with(|b| {
        b.lists_itself = true;
        b.multiget_400 = true;
    });
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    let gets = apple
        .log()
        .iter()
        .filter(|r| matches!(r, Req::Get(_)))
        .count();
    assert_eq!(gets, 3);
}

/// A token iCloud refuses is dropped: the book is listed from nothing, and only the cards whose
/// version PM doesn't hold are read.
#[tokio::test]
async fn a_refused_token_falls_back_to_a_full_listing_that_reads_only_what_changed() {
    for refusal in [403, 409, 412, 507] {
        let env = env();
        let apple = usual();
        assert!(env.pass(&apple).await.stop.is_none());
        apple.put("cy", &person(CY, "Cy", "cy@example.org"));
        apple.with(|b| b.token_refusal = Some(refusal));
        apple.clear_log();
        let end = env.pass(&apple).await;
        assert!(end.stop.is_none(), "{refusal}");
        assert!(end.report.full && end.report.created == 1, "{refusal}");
        assert_eq!(
            syncs(&apple.log()),
            [Some("t3".to_string()), None],
            "{refusal}"
        );
        // Ramit and Dee hold the versions the listing named: only Cy, and the list, were read.
        assert_eq!(
            multigets(&apple.log()),
            [vec![path_of("cy"), path_of("book")]],
            "{refusal}"
        );
        assert_eq!(env.state_of("ramit"), "linked", "{refusal}");
        assert_eq!(env.cursor().books[0].token.as_deref(), Some("t4"));
    }
}

/// The same full listing is what finds a card that went while PM held a token it could no longer use.
#[tokio::test]
async fn a_full_listing_marks_the_cards_it_no_longer_names_gone() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    // A link written in the last half hour is left for the next complete listing (writes can take
    // minutes to show); these were written long ago.
    env.store.read(|c| {
        let at = (Utc::now() - Duration::minutes(90)).to_rfc3339();
        c.execute("UPDATE person_sources SET synced_at = ?1", params![at])
            .unwrap()
    });
    apple.remove("dee");
    apple.with(|b| b.token_refusal = Some(403));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full && end.report.gone == 1);
    assert_eq!(env.state_of("dee"), "gone");
    assert_eq!(env.state_of("ramit"), "linked");
}

/// A Copy once, a first link and the 7th day all list from nothing, whatever token is held.
#[tokio::test]
async fn a_requested_or_aged_full_listing_ignores_the_token_and_reads_nothing_it_holds() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.clear_log();
    let end = env.pass_full(&apple).await;
    assert!(end.stop.is_none() && end.report.full && !end.report.changed);
    assert_eq!(syncs(&apple.log()), [None]);
    // Everyone was listed and everyone is still there: nobody was taken for absent.
    assert_eq!(env.state_of("ramit"), "linked");
    assert_eq!(env.state_of("dee"), "linked");
    assert_eq!(multigets(&apple.log()), [vec![path_of("book")]]);
    // A token older than 7 days is not used.
    let eight_days_on = Ctl {
        now: now() + Duration::days(8),
        ..ctl(false)
    };
    apple.clear_log();
    let end = sync_account(&env.store, &apple.client(), ACCOUNT, &eight_days_on).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(syncs(&apple.log()), [None]);
}

/// A book that gives no change list at all is listed by PROPFIND, which has no token: complete, and
/// listed from nothing again next time.
#[tokio::test]
async fn a_book_with_no_change_list_is_listed_by_propfind() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.sync_refusal = Some(403));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(end.report.created, 2);
    assert!(apple.log().contains(&Req::Versions));
    assert_eq!(env.cursor().books[0].token, None);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    // The next pass lists the same way and reads only the list.
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && !end.report.changed);
    assert_eq!(multigets(&apple.log()), [vec![path_of("book")]]);
}

#[tokio::test]
async fn a_pass_that_left_a_card_unread_keeps_no_token_and_tries_it_again() {
    let env = env();
    let apple = usual();
    apple.with(|b| {
        b.multiget_400 = true;
        b.broken = vec!["/dee.vcf".to_string()];
    });
    let end = env.pass(&apple).await;
    // What was read is in; the pass says some cards are left for the next one.
    assert!(matches!(end.stop, Some(Stop::Failed(SOME_UNREAD))));
    // Not whole: no token, no full sync, and nobody is taken for absent.
    assert!(!end.report.full);
    assert_eq!(env.cursor().books[0].token, None);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    // The next pass reads what is left, and then the book is whole.
    apple.with(|b| {
        b.multiget_400 = false;
        b.broken.clear();
    });
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(env.cursor().books[0].token.as_deref(), Some("t3"));
}

/// If a list PM knows can't be read, everyone in it would read as taken off it: nothing changes.
#[tokio::test]
async fn a_list_that_cannot_be_read_stops_the_pass_before_it_changes_anyone() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("dee", &person(DEE, "Deedee", "dee@example.org"));
    apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Failed(_))));
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE display_name = 'Deedee Example'"),
        0
    );
    // The old token stands, so the change is listed again once the list can be read.
    assert_eq!(env.cursor().books[0].token.as_deref(), Some("t3"));
    apple.with(|b| b.broken.clear());
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE display_name = 'Deedee Example'"),
        1
    );
}

#[tokio::test]
async fn a_listing_cut_short_is_refused_whole() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.cut_short = true);
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Failed(_))));
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 0);
    assert_eq!(env.cursor().books[0].token, None);
}

#[tokio::test]
async fn a_card_that_is_no_card_is_counted_and_the_pass_still_finishes() {
    let env = env();
    let apple = usual();
    apple.put("junk", "<html>not a card</html>");
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(end.report.skipped, 1);
    assert_eq!(end.report.created, 2);
}

// --- the account -----------------------------------------------------------------------------------------

#[tokio::test]
async fn a_refused_password_stops_the_pass_signed_out_and_pauses_the_account() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.signed_out = true);
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::SignedOut)));
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 0);
    // The turn takes that in: the row is paused (nothing runs until the account is reconnected), and
    // no person or link changes.
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    let mut run = AccountRun::default();
    let _ = settle_turn(&env.store, &due, &mut run, now(), end);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM connector_sources WHERE state = 'unreachable'"),
        1
    );
    let due_now = env.store.read(|c| due_accounts(c, None).unwrap());
    assert!(due_now.is_empty());
}

#[tokio::test]
async fn a_book_that_moved_is_found_again_once_and_one_that_is_gone_stops_the_pass() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    // The cursor holds an address the book no longer answers at.
    let mut cur = env.cursor();
    cur.books[0].url = "https://p12-contacts.icloud.com/9/old/card/".into();
    env.store.read(|c| store_cursor(c, ACCOUNT, &cur).unwrap());
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(
        env.cursor().books[0].url,
        "https://p12-contacts.icloud.com/1234567/carddavhome/card/"
    );
    assert_eq!(apple.log()[0], Req::Sync(Some("t3".into())));
    assert!(apple.log().contains(&Req::Discovery));
    // Whatever the old address still owed went with it, so the list and its people are each read
    // once more, though PM holds their versions; and then it is quiet.
    let mut read = multigets(&apple.log()).concat();
    read.sort();
    assert_eq!(read, [path_of("book"), path_of("dee"), path_of("ramit")]);
    apple.clear_log();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.log(), [Req::Sync(Some("t3".into()))]);
    // Found, and still 404: the pass says so in words, and doesn't look again.
    apple.with(|b| b.moved_to = Some("/elsewhere/".to_string()));
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Failed(BOOK_GONE))));
}

#[test]
fn a_finished_copy_releases_for_google_and_apple_and_no_other_provider() {
    let done = End {
        report: Report {
            full: true,
            ..Report::default()
        },
        stop: None,
    };
    let partial = End {
        report: Report::default(),
        stop: None,
    };
    let acct = |p| crate::contacts_accounts::Acct::new(p, "me@example.org");
    for provider in ["google", "icloud"] {
        assert!(super::super::copy_complete(
            acct(provider),
            SyncMode::Once,
            &done
        ));
        assert!(!super::super::copy_complete(
            acct(provider),
            SyncMode::Live,
            &done
        ));
        assert!(!super::super::copy_complete(
            acct(provider),
            SyncMode::Once,
            &partial
        ));
    }
    assert!(!super::super::copy_complete(
        acct(crate::contacts_accounts::SECOND_PROVIDER),
        SyncMode::Once,
        &done
    ));
}

// --- the cursor ------------------------------------------------------------------------------------------

#[test]
fn a_full_listing_is_owed_on_the_seventh_day_and_when_none_is_recorded() {
    let day = |d: i64| (now() - Duration::days(d)).to_rfc3339();
    assert!(!aged(Some(&day(6)), now()));
    assert!(aged(Some(&day(7)), now()));
    assert!(aged(Some(&day(30)), now()));
    assert!(aged(None, now()));
    assert!(aged(Some("not a time"), now()));
}

#[test]
fn a_damaged_or_foreign_cursor_reads_as_none_and_a_stored_one_reads_back() {
    let (_dir, conn) = store();
    contacts_accounts::upsert_source_for(&conn, ACCOUNT).unwrap();
    for bad in [
        "not json",
        "{\"icloud\":99,\"books\":[{\"url\":\"x\"}]}",
        "[]",
        "{}",
    ] {
        conn.execute("UPDATE connector_sources SET cursor = ?1", params![bad])
            .unwrap();
        assert!(
            load_cursor(&conn, ACCOUNT).unwrap().books.is_empty(),
            "{bad}"
        );
    }
    let cur = IcloudCursor {
        icloud: CURSOR_VERSION,
        books: vec![BookCursor {
            url: "https://p12-contacts.icloud.com/1/card/".into(),
            token: Some("t".into()),
            full_at: Some(now().to_rfc3339()),
            regroup: true,
            unread: vec![Unread {
                path: path_of("dee"),
                etag: Some("\"e2\"".into()),
                tries: 3,
            }],
        }],
        ..IcloudCursor::default()
    };
    store_cursor(&conn, ACCOUNT, &cur).unwrap();
    assert!(load_cursor(&conn, ACCOUNT).unwrap() == cur);
    // One stored before a field was added reads with nothing owed and nothing unread.
    conn.execute(
        "UPDATE connector_sources SET cursor = ?1",
        params![r#"{"icloud":1,"books":[{"url":"https://p12-contacts.icloud.com/1/card/","token":"t"}]}"#],
    )
    .unwrap();
    let old = load_cursor(&conn, ACCOUNT).unwrap();
    assert_eq!(old.books[0].token.as_deref(), Some("t"));
    assert!(!old.books[0].regroup && old.books[0].unread.is_empty());
    // A row that isn't there (the account was stopped meanwhile) is left alone.
    store_cursor(&conn, Acct::new("icloud", "nobody@example.org"), &cur).unwrap();
}

#[test]
fn a_version_is_the_same_whatever_its_quotes() {
    assert!(same_etag(Some("\"abc\""), Some("abc")));
    assert!(same_etag(Some("W/\"abc\""), Some("\"abc\"")));
    assert!(!same_etag(Some("\"abc\""), Some("\"abd\"")));
    // No version held, or none listed, is never "the same".
    assert!(!same_etag(None, Some("abc")));
    assert!(!same_etag(Some("abc"), None));
    assert!(!same_etag(None, None));
}

// --- finding the person by id ----------------------------------------------------------------------------

fn pm_person(env: &Env, given: &str) -> (i64, String) {
    env.store.read(|c| {
        let id = people::create_person(
            c,
            &PersonDraft {
                given_name: given.into(),
                family_name: "Example".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let uid: String = c
            .query_row("SELECT uid FROM people WHERE id = ?1", params![id], |r| {
                r.get(0)
            })
            .unwrap();
        (id, uid)
    })
}

/// A card PM wrote carries the person's own id, which finds them (the lost-create recovery).
#[tokio::test]
async fn a_card_is_linked_to_the_person_whose_id_it_carries_and_never_by_name() {
    let env = env();
    let (id, uid) = pm_person(&env, "Ramit");
    // Another person with the very same name and email as a card below: not a link.
    let (twin, _) = pm_person(&env, "Dee");
    let apple = Apple::default();
    apple.put("ramit", &person(&uid, "Ramit", "ramit@example.org"));
    apple.put("dee", &person(DEE, "Dee", "dee@example.org"));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    // Ramit's card joined the person with that id; Dee's card (another id) is a person of its own.
    assert_eq!(end.report.created, 1);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    let linked: i64 = env.store.read(|c| {
        c.query_row(
            "SELECT person_id FROM person_sources WHERE external_id = ?1",
            params![path_of("ramit")],
            |r| r.get(0),
        )
        .unwrap()
    });
    assert_eq!(linked, id);
    let dees: i64 = env.store.read(|c| {
        c.query_row(
            "SELECT person_id FROM person_sources WHERE external_id = ?1",
            params![path_of("dee")],
            |r| r.get(0),
        )
        .unwrap()
    });
    assert_ne!(dees, twin);
}

/// A vCard import keeps each card's UID as its source's id; a card with that UID is that person.
#[tokio::test]
async fn a_card_is_linked_to_the_person_an_earlier_vcard_import_made_from_it() {
    let env = env();
    let (id, _) = pm_person(&env, "Cy");
    env.store.read(|c| {
        c.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state) \
             VALUES (?1, 'vcard', '', ?2, 'linked')",
            params![id, CY],
        )
        .unwrap();
    });
    let apple = Apple::default();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(end.report.created, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(
        env.n(&format!(
            "SELECT COUNT(*) FROM person_sources WHERE provider = 'icloud' AND person_id = {id}"
        )),
        1
    );
}

/// Only an Apple card is looked up among earlier vCard imports: the same UID on a Google contact
/// finds nobody there (Google's ids are its own, and PM's people carry theirs in `pm.uid`).
#[test]
fn only_an_apple_card_is_found_by_an_earlier_vcard_imports_id() {
    let env = env();
    let (id, _) = pm_person(&env, "Cy");
    env.store.read(|c| {
        c.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state) \
             VALUES (?1, 'vcard', '', ?2, 'linked')",
            params![id, CY],
        )
        .unwrap();
        let card = card_map::read_person(
            &path_of("cy"),
            Some("\"e1\""),
            &person(CY, "Cy", "cy@example.org"),
        )
        .unwrap();
        let mut idx = Index::default();
        let google = Acct::google(APPLE_ID);
        assert!(matches!(
            super::super::matching::find(c, google, &card, &mut idx).unwrap(),
            super::super::matching::Match::New
        ));
        let mut idx = Index::default();
        assert!(matches!(
            super::super::matching::find(c, ACCOUNT, &card, &mut idx).unwrap(),
            super::super::matching::Match::AddTo(p) if p == id
        ));
    });
}

/// A person in both Google and iCloud keeps one link per account, each with its own state.
#[tokio::test]
async fn a_person_in_google_and_icloud_keeps_one_link_per_account() {
    let env = env();
    let (id, uid) = pm_person(&env, "Ramit");
    env.store.read(|c| {
        c.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state) \
             VALUES (?1, 'google', 'ramit@example.org', 'people/c1', 'linked')",
            params![id],
        )
        .unwrap();
    });
    let apple = Apple::default();
    apple.put("ramit", &person(&uid, "Ramit", "ramit@example.org"));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(
        env.names(&format!(
            "SELECT provider FROM person_sources WHERE person_id = {id} ORDER BY provider"
        )),
        ["google", "icloud"]
    );
    // Google's link is the one it was: the Apple pass never touched it.
    assert_eq!(
        env.names("SELECT external_id FROM person_sources WHERE provider = 'google'"),
        ["people/c1"]
    );
    // A card gone from Apple marks only Apple's link.
    apple.remove("ramit");
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(
        env.names("SELECT state FROM person_sources ORDER BY provider"),
        ["linked", "gone"]
    );
    // Answering "deleted in iCloud" answers for Apple's link, the one the note is about; Google's
    // stays linked, and the person stays.
    let apple_link: i64 = env.store.read(|c| {
        c.query_row(
            "SELECT id FROM person_sources WHERE provider = 'icloud'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    });
    env.store.read(|c| {
        let tx = c.unchecked_transaction().unwrap();
        super::super::answers::answer_deleted(
            &tx,
            apple_link,
            super::super::answers::DeletedAnswer::KeepInPmOnly,
        )
        .unwrap();
        tx.commit().unwrap();
    });
    assert_eq!(
        env.names("SELECT state FROM person_sources WHERE provider = 'google'"),
        ["linked"]
    );
    assert_ne!(
        env.names("SELECT state FROM person_sources WHERE provider = 'icloud'"),
        ["gone"]
    );
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE trashed_at IS NULL"),
        1
    );
}

// --- a membership is never lost between the lists and the people ------------------------------------------

/// The lists' new versions are kept before the people are read again. A pass that stops in between
/// (offline on the second multiget) leaves the regroup owed, and the next pass reads the people
/// though its listing says the list is the version PM holds.
#[tokio::test]
async fn a_membership_change_survives_a_pass_that_stops_before_the_people_are_read() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    // Cy joins, Dee leaves; the people's own cards don't move.
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, CY]));
    apple.clear_log();
    apple.with(|b| b.offline_on_multiget = Some(2));
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Offline)));
    assert!(env.labels_of("Cy Example").is_empty());
    assert!(env.cursor().books[0].regroup, "the regroup is owed");
    // Back online: the list is the version PM holds, and still the people are read.
    apple.with(|b| b.offline_on_multiget = None);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert!(env.labels_of("Dee Example").is_empty());
    assert!(!env.cursor().books[0].regroup, "a complete pass clears it");
    // And then it is a quiet pass again.
    apple.clear_log();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.log(), [Req::Sync(Some("t5".into()))]);
}

/// The same when one person's card can't be read in the regroup: those read are applied, the regroup
/// stays owed, and the next pass gives the person the label.
#[tokio::test]
async fn a_membership_change_survives_a_card_that_fails_to_read() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, CY]));
    apple.with(|b| b.broken = vec!["/cy.vcf".to_string()]);
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Failed(SOME_UNREAD))));
    assert!(env.labels_of("Dee Example").is_empty());
    assert!(env.labels_of("Cy Example").is_empty());
    assert!(env.cursor().books[0].regroup);
    apple.with(|b| b.broken.clear());
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert!(!env.cursor().books[0].regroup);
}

// --- renames: the name PM last read, never a version that moved --------------------------------------------

fn label_id(env: &Env, name: &str) -> i64 {
    env.store.read(|c| {
        c.query_row(
            "SELECT id FROM contact_labels WHERE name = ?1",
            params![name],
            |r| r.get(0),
        )
        .unwrap()
    })
}

fn label_names(env: &Env) -> Vec<String> {
    env.names("SELECT name FROM contact_labels ORDER BY name")
}

/// A list card's version moves whenever someone joins or leaves. A name PM gave the label (one that
/// is a Google group too) stays through that; only a rename at Apple renames it.
#[tokio::test]
async fn a_pm_rename_survives_a_member_change_and_an_apple_rename_still_wins() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    let label = label_id(&env, "Book Club");
    // The label is a Google group too, and PM renames it.
    env.store.read(|c| {
        c.execute(
            "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
             VALUES (?1, 'google', 'ramit@example.org', 'contactGroups/g1', 'g-e1')",
            params![label],
        )
        .unwrap();
        people::rename_label(c, label, "Readers").unwrap();
    });
    // Cy joins at Apple: the list's version moved, its name didn't.
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE, CY]));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(label_names(&env), ["Readers"]);
    assert_eq!(env.labels_of("Cy Example"), ["Readers"]);
    // Renamed at Apple: Apple's name is the label's now.
    apple.put("book", &list("list-1", "Reading Group", &[RAMIT, DEE, CY]));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(label_names(&env), ["Reading Group"]);
    // Google's link is the one it was.
    assert_eq!(
        env.names("SELECT external_id FROM label_sources WHERE provider = 'google'"),
        ["contactGroups/g1"]
    );
}

/// A rename at Apple onto another label's name is a question; once answered "keep PM's name", a member
/// change doesn't ask it again.
#[tokio::test]
async fn an_answered_collision_survives_a_member_change() {
    let env = env();
    env.store
        .read(|c| people::create_label(c, "Walks").unwrap());
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Walks", &[RAMIT, DEE]));
    assert!(env.pass(&apple).await.stop.is_none());
    let book = label_id(&env, "Book Club");
    let notes = env.store.read(|c| groups::notes_of(c, ACCOUNT).unwrap());
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].kind, groups::NOTE_COLLIDES);
    env.store.read(|c| {
        let tx = c.unchecked_transaction().unwrap();
        super::super::answers::answer_label_collision(
            &tx,
            ACCOUNT,
            book,
            super::super::answers::CollisionAnswer::KeepPmName,
        )
        .unwrap();
        tx.commit().unwrap();
    });
    // Someone leaves the list at Apple: its version moves, its name is the one already answered.
    apple.put("book", &list("list-1", "Walks", &[RAMIT]));
    assert!(env.pass(&apple).await.stop.is_none());
    assert!(env
        .store
        .read(|c| groups::notes_of(c, ACCOUNT).unwrap())
        .is_empty());
    assert_eq!(label_names(&env), ["Book Club", "Walks"]);
    assert!(env.labels_of("Dee Example").is_empty());
}

// --- a label that is a group in two providers ------------------------------------------------------------

/// "Delete the label in PM" is refused while another account (another provider's included) still has a
/// group for it, both ways round; "Keep it in PM only" answers for its own provider's link alone.
#[tokio::test]
async fn a_label_alive_at_another_provider_is_never_deleted_by_an_answer() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    let label = label_id(&env, "Book Club");
    let google = Acct::google(APPLE_ID);
    let answer = |acct: Acct<'_>, a: super::super::answers::LabelDeletedAnswer| {
        env.store.read(|c| {
            let tx = c.unchecked_transaction().unwrap();
            let out = super::super::answers::answer_label_deleted(&tx, acct, label, a);
            tx.commit().unwrap();
            out
        })
    };
    use super::super::answers::LabelDeletedAnswer::{DeleteInPm, KeepInPmOnly};
    // Google's group for the same label goes; Apple's list stands.
    env.store.read(|c| {
        c.execute(
            "INSERT INTO label_sources(label_id, provider, account, external_id, etag) \
             VALUES (?1, 'google', ?2, 'contactGroups/g1', 'g-e1')",
            params![label, APPLE_ID],
        )
        .unwrap();
        let tx = c.unchecked_transaction().unwrap();
        groups::apply_groups(
            &tx,
            google,
            &[GroupEntry {
                resource_name: "contactGroups/g1".into(),
                name: String::new(),
                etag: None,
                user_group: false,
                deleted: true,
            }],
            false,
            &mut HashSet::new(),
        )
        .unwrap();
        tx.commit().unwrap();
    });
    let said = answer(google, DeleteInPm).expect_err("refused").to_string();
    assert!(said.contains("another linked account"), "{said}");
    assert!(!said.contains("Google"), "{said}");
    // Apple's list goes too, while Google's link still has its id: refused the other way round.
    apple.remove("book");
    assert!(env.pass(&apple).await.stop.is_none());
    let said = answer(ACCOUNT, DeleteInPm)
        .expect_err("refused")
        .to_string();
    assert!(said.contains("another linked account"), "{said}");
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    // Keep it in PM only, for Apple: Apple's link loses its id, Google's is untouched.
    answer(ACCOUNT, KeepInPmOnly).unwrap();
    assert_eq!(
        env.n(
            "SELECT COUNT(*) FROM label_sources WHERE provider = 'icloud' AND external_id IS NULL"
        ),
        1
    );
    assert_eq!(
        env.names("SELECT external_id FROM label_sources WHERE provider = 'google'"),
        ["contactGroups/g1"]
    );
    // Now no other account holds a group for it, and Google's answer deletes it in PM.
    answer(google, DeleteInPm).unwrap();
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 0);
}

// --- lists that can't be read, or went ---------------------------------------------------------------------

/// A list PM knows that reads as no list (no name, here) stops the pass as a failed read would: nobody
/// is taken off it, and a full listing doesn't note it deleted.
#[tokio::test]
async fn a_known_list_that_reads_as_no_list_stops_the_pass() {
    for full in [false, true] {
        let env = env();
        let apple = usual();
        assert!(env.pass(&apple).await.stop.is_none());
        apple.put(
            "book",
            &crlf(&[
                "BEGIN:VCARD",
                "VERSION:3.0",
                "X-ADDRESSBOOKSERVER-KIND:group",
                "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:66666666-7777-8888-9999-000000000000",
                "UID:list-1",
                "END:VCARD",
            ]),
        );
        apple.put("dee", &person(DEE, "Deedee", "dee@example.org"));
        let end = if full {
            env.pass_full(&apple).await
        } else {
            env.pass(&apple).await
        };
        assert!(
            matches!(end.stop, Some(Stop::Failed(LISTS_UNREADABLE))),
            "full = {full}"
        );
        assert_eq!(
            env.labels_of("Ramit Example"),
            ["Book Club"],
            "full = {full}"
        );
        assert!(env
            .store
            .read(|c| groups::notes_of(c, ACCOUNT).unwrap())
            .is_empty());
        assert_eq!(env.cursor().books[0].token.as_deref(), Some("t3"));
    }
}

/// A list already noted deleted is news once: later passes don't ask for it, nor read every person
/// again because of it. If a listing names it again, even with the version PM last saw, the note goes.
#[tokio::test]
async fn a_list_noted_deleted_is_not_asked_for_again_until_it_comes_back() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    let kept = apple.take("book");
    apple.remove("book");
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(
        env.store
            .read(|c| groups::notes_of(c, ACCOUNT).unwrap())
            .len(),
        1
    );
    apple.put("dee", &person(DEE, "Dee", "dee.new@example.org"));
    apple.clear_log();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(multigets(&apple.log()), [vec![path_of("dee")]]);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    // Back, exactly as it was.
    apple.restore("book", kept);
    assert!(env.pass(&apple).await.stop.is_none());
    assert!(env
        .store
        .read(|c| groups::notes_of(c, ACCOUNT).unwrap())
        .is_empty());
    assert_eq!(env.labels_of("Ramit Example"), ["Book Club"]);
}

// --- listings -----------------------------------------------------------------------------------------------

/// The PROPFIND of last resort cut short is refused as a change list cut short is: a part of the book
/// read as all of it would take everyone it left out for gone.
#[tokio::test]
async fn a_propfind_listing_cut_short_is_refused_whole() {
    let env = env();
    let apple = usual();
    apple.with(|b| {
        b.sync_refusal = Some(403);
        b.cut_short = true;
    });
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Failed(CUT_SHORT))));
    assert!(apple.log().contains(&Req::Versions));
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 0);
}

/// A token refused with a 400, a 410 or an error naming `valid-sync-token` is dropped like the others.
#[tokio::test]
async fn a_token_refused_by_400_410_or_its_precondition_falls_back_to_a_full_listing() {
    for (status, stale_body) in [(400, false), (410, false), (500, true)] {
        let env = env();
        let apple = usual();
        assert!(env.pass(&apple).await.stop.is_none());
        apple.put("cy", &person(CY, "Cy", "cy@example.org"));
        apple.with(|b| {
            b.token_refusal = Some(status);
            b.stale_body = stale_body;
        });
        apple.clear_log();
        let end = env.pass(&apple).await;
        assert!(end.stop.is_none(), "{status}");
        assert!(end.report.full && end.report.created == 1, "{status}");
        assert_eq!(
            syncs(&apple.log()),
            [Some("t3".to_string()), None],
            "{status}"
        );
    }
}

/// A gone link holds no version: a card that comes back with the very etag it had is read again, and
/// the link is live.
#[tokio::test]
async fn a_card_back_with_its_old_version_relinks_its_person() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    let kept = apple.take("dee");
    apple.remove("dee");
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.state_of("dee"), "gone");
    apple.restore("dee", kept);
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.state_of("dee"), "linked");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
}

/// An Apple card for a person in Trash still changes them, and makes nobody new.
#[tokio::test]
async fn a_change_to_a_person_in_trash_is_applied_to_them() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    env.store.read(|c| {
        c.execute(
            "UPDATE people SET trashed_at = '2026-12-18T09:00:00Z' WHERE display_name = 'Dee Example'",
            [],
        )
        .unwrap()
    });
    apple.put("dee", &person(DEE, "Deedee", "dee@example.org"));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(end.report.created, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE display_name = 'Deedee Example' AND trashed_at IS NOT NULL"),
        1
    );
}

// --- an account with two books ------------------------------------------------------------------------------

const WENDY: &str = "bbbbbbbb-0000-1111-2222-333333333333";

/// Each book is read on its own and absence is judged over both: one book's full listing never marks
/// the other's people gone or notes its lists deleted.
#[tokio::test]
async fn two_books_never_take_each_others_cards_for_gone() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.second_book = true);
    apple.put_work("wendy", &person(WENDY, "Wendy", "wendy@example.org"));
    apple.put_work("walks", &list("list-2", "Walks", &[WENDY]));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    assert_eq!(env.labels_of("Wendy Example"), ["Walks"]);
    assert_eq!(env.cursor().books.len(), 2);
    // Long ago, so a full listing may judge them.
    env.store.read(|c| {
        let at = (Utc::now() - Duration::minutes(90)).to_rfc3339();
        c.execute("UPDATE person_sources SET synced_at = ?1", params![at])
            .unwrap()
    });
    let end = env.pass_full(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(end.report.gone, 0);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'linked'"),
        3
    );
    assert!(env
        .store
        .read(|c| groups::notes_of(c, ACCOUNT).unwrap())
        .is_empty());
    // A card that went from the second book is gone, judged once both books were listed.
    apple.with(|b| {
        b.cards.remove(&work_path_of("wendy"));
    });
    let end = env.pass_full(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(end.report.gone, 1);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'gone'"),
        1
    );
}

// --- the turn ------------------------------------------------------------------------------------------------

/// A throttle's Retry-After is waited out, beyond the ladder's first step.
#[tokio::test]
async fn a_throttle_waits_at_least_what_apple_asked() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.busy = Some("50"));
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Busy)));
    assert_eq!(end.report.wait, Some(std::time::Duration::from_secs(50)));
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    let mut run = AccountRun::default();
    let _ = settle_turn(&env.store, &due, &mut run, now(), end);
    assert!(run
        .not_before
        .is_some_and(|t| t >= now() + Duration::seconds(50)));
    assert!(run.error.is_none(), "a throttle says it is waiting");
}

/// A pass's fixed sentence reaches the account's status, whichever provider's it is.
#[test]
fn a_failure_sentence_reaches_the_status_of_either_provider() {
    let env = env();
    let failed = || End {
        report: Report::default(),
        stop: Some(Stop::Failed(LISTS_UNREADABLE)),
    };
    let apple = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    let mut run = AccountRun::default();
    let _ = settle_turn(&env.store, &apple, &mut run, now(), failed());
    assert_eq!(run.error.as_deref(), Some(LISTS_UNREADABLE));
    // A pass that ends whole clears it.
    let whole = End {
        report: Report::default(),
        stop: None,
    };
    let _ = settle_turn(&env.store, &apple, &mut run, now(), whole);
    assert!(run.error.is_none());
    let google = Due {
        acct: Acct::google(APPLE_ID).key(),
        mode: SyncMode::Live,
    };
    let mut run = AccountRun::default();
    let _ = settle_turn(&env.store, &google, &mut run, now(), failed());
    assert_eq!(run.error.as_deref(), Some(LISTS_UNREADABLE));
}

/// A change that couldn't be sent is said as that, not left to read as a throttle: it backs off, a
/// clean pass clears the sentence, and a real throttle has none.
#[test]
fn a_failed_send_is_said_until_a_pass_sends_everything() {
    let env = env();
    let ended = |send_failed, stop| End {
        report: Report {
            send_failed,
            ..Report::default()
        },
        stop,
    };
    for (acct, company) in [
        (ACCOUNT.key(), "iCloud"),
        (Acct::google(APPLE_ID).key(), "Google"),
    ] {
        let due = Due {
            acct,
            mode: SyncMode::Live,
        };
        let mut run = AccountRun::default();
        let mut turn = |end| {
            let _ = settle_turn(&env.store, &due, &mut run, now(), end);
            (run.error.clone(), run.live(now(), false).backing_off)
        };
        let said = format!("PM couldn't send all your changes to {company}.");
        assert_eq!(turn(ended(1, None)), (Some(said.clone()), true));
        assert_eq!(turn(ended(0, None)), (None, false));
        assert_eq!(turn(ended(2, None)), (Some(said), true));
        assert_eq!(turn(ended(1, Some(Stop::Busy))), (None, true));
    }
}

#[test]
fn a_failed_send_tells_the_screens() {
    let env = env();
    let due = Due {
        acct: Acct::google(APPLE_ID).key(),
        mode: SyncMode::Live,
    };
    let ended = |sent, send_failed, refused, stop| End {
        report: Report {
            sent,
            send_failed,
            refused,
            ..Report::default()
        },
        stop,
    };
    let mut run = AccountRun::default();
    let _ = settle_turn(&env.store, &due, &mut run, now(), ended(0, 0, None, None));
    let quiet = run.says();
    let end = settle_turn(
        &env.store,
        &due,
        &mut run,
        now(),
        ended(0, 1, Some(400), None),
    );
    let announces = super::super::announces;
    assert!(announces(&end, &quiet, &run));
    assert_eq!(
        run.error.as_deref(),
        Some("PM couldn't send all your changes to Google (Google error 400).")
    );
    let failed = run.says();
    assert!(failed != quiet);
    // Without a change in what is said, nobody is told again.
    let end = settle_turn(
        &env.store,
        &due,
        &mut run,
        now(),
        ended(0, 1, Some(400), None),
    );
    assert!(!announces(&end, &failed, &run));
    // The wait alone is something to say: a throttle has no sentence.
    let mut waiting = AccountRun::default();
    let before = waiting.says();
    let busy = ended(0, 0, None, Some(Stop::Busy));
    let _ = settle_turn(&env.store, &due, &mut waiting, now(), busy);
    assert!(waiting.error.is_none() && waiting.says() != before);
    // A change in PM is announced whatever is said of the account.
    let mut read = ended(0, 0, None, None);
    read.report.changed = true;
    assert!(announces(&read, &run.says(), &run));

    // What the log says of a turn: counts and fixed words.
    let line = |end: End| super::super::end_line(&end);
    assert_eq!(line(ended(3, 0, None, None)), None);
    assert_eq!(
        line(ended(1, 2, Some(400), None)).as_deref(),
        Some("contacts: pass ended: 1 sent, 2 not sent, stopped: no")
    );
    let off = Stop::ApiDisabled("Turn it on: https://example.com/project-7".into());
    assert_eq!(
        line(ended(0, 0, None, Some(off))).as_deref(),
        Some("contacts: pass ended: 0 sent, 0 not sent, stopped: the People API is off")
    );
}

/// A dev build refuses every change while the write allow list is unset, and says so.
#[cfg(debug_assertions)]
#[test]
fn a_dev_build_says_it_sent_nothing_without_the_write_allow_list() {
    let ended = |send_failed| End {
        report: Report {
            send_failed,
            ..Report::default()
        },
        stop: None,
    };
    for unset in [None, Some("  ".to_string())] {
        let why = super::super::dev_refusal(&ended(1), unset);
        assert!(why.is_some_and(|w| w.contains("so nothing was sent")));
    }
    // A label is named: the failure is Google's or iCloud's, and keeps the usual words.
    assert_eq!(
        super::super::dev_refusal(&ended(1), Some("Test".into())),
        None
    );
    assert_eq!(super::super::dev_refusal(&ended(0), None), None);
}

/// No password in the keychain: the turn is signed out and the account paused, and nothing is asked.
/// Copy once is always a full listing, whatever token the cursor holds.
#[tokio::test]
async fn an_apple_turn_with_no_password_pauses_and_copy_once_lists_everything() {
    let env = env();
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    let mut run = AccountRun::default();
    let none: crate::error::Result<Option<Client<ScriptedHops>>> = Ok(None);
    let end =
        super::super::run_turn_icloud_with(&env.store, none, &due, &mut run, now(), false).await;
    assert!(matches!(end.stop, Some(Stop::SignedOut)));
    assert_eq!(
        env.n("SELECT COUNT(*) FROM connector_sources WHERE state = 'unreachable'"),
        1
    );
    // Reconnected, and in Copy once.
    env.store.read(|c| {
        c.execute("UPDATE connector_sources SET state = 'ok'", [])
            .unwrap();
        contacts_accounts::set_sync_mode_for(c, ACCOUNT, Some(SyncMode::Once)).unwrap();
    });
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.clear_log();
    let once = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Once,
    };
    let end = super::super::run_turn_icloud_with(
        &env.store,
        Ok(Some(apple.client())),
        &once,
        &mut run,
        now(),
        false,
    )
    .await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(syncs(&apple.log()), [None]);
}

// --- a card Apple lists and never gives ----------------------------------------------------------------------

/// The date the account's status shows, once a pass has finished.
fn last_synced(env: &Env) -> Option<String> {
    env.store.read(|c| {
        c.query_row(
            "SELECT last_synced_at FROM connector_sources WHERE provider = 'icloud'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    })
}

/// Every link was written long ago, so a full listing may judge it.
fn age_links(env: &Env) {
    env.store.read(|c| {
        let at = (Utc::now() - Duration::minutes(90)).to_rfc3339();
        c.execute("UPDATE person_sources SET synced_at = ?1", params![at])
            .unwrap()
    });
}

fn left_unread(end: &End) -> bool {
    matches!(end.stop, Some(Stop::Failed(SOME_UNREAD)))
}

fn notes(env: &Env) -> usize {
    env.store
        .read(|c| groups::notes_of(c, ACCOUNT).unwrap())
        .len()
}

/// The contacts and the lists the account's status says PM couldn't take.
fn left_out(env: &Env) -> (i64, i64) {
    let shown = env
        .store
        .read(|c| super::super::status::account_statuses(c, |_| Default::default()).unwrap());
    let mine = shown.iter().find(|s| s.acct == APPLE_ID).unwrap();
    (mine.skipped, mine.skipped_lists)
}

/// A pass as the app runs one: a complete full one is noted, with what it left out.
async fn noted_pass(env: &Env, apple: &Apple, full: bool) -> End {
    let end = sync_account(&env.store, &apple.client(), ACCOUNT, &ctl(full)).await;
    if end.stop.is_none() && end.report.full {
        env.store
            .read(|c| super::super::record_full_sync(c, ACCOUNT, end.report.skipped).unwrap());
    }
    end
}

/// One card that always fails holds a copy up for a few passes, and then the copy finishes without it
/// and says so: with a list to read beside it or none, and whatever the card's GET answers. Until
/// then nothing says the copy is done.
#[tokio::test]
async fn a_copy_finishes_without_the_one_card_apple_never_gives() {
    for (status, with_list) in [(500, true), (500, false), (400, false), (503, false)] {
        let env = env();
        let apple = usual();
        if !with_list {
            apple.remove("book");
        }
        apple.with(|b| {
            b.broken = vec!["/dee.vcf".to_string()];
            b.broken_status = Some(status);
        });
        for n in 1..GIVE_UP_AFTER {
            let end = env.pass_full(&apple).await;
            assert!(left_unread(&end), "{status}, pass {n}");
            assert!(!super::super::copy_complete(ACCOUNT, SyncMode::Once, &end));
            assert_eq!(last_synced(&env), None, "{status}, pass {n}");
            assert_eq!(env.cursor().books[0].token, None);
        }
        let end = env.pass_full(&apple).await;
        assert!(end.stop.is_none(), "{status}");
        assert!(super::super::copy_complete(ACCOUNT, SyncMode::Once, &end));
        assert_eq!(end.report.skipped, 1, "{status}");
        assert!(last_synced(&env).is_some());
        assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
        assert!(env.cursor().books[0].token.is_some());
    }
}

/// Apple giving nothing is an outage, however few cards are asked for, and so is Apple failing more
/// cards than could each be at fault: neither ever counts against a card, so a copy waits it out.
#[tokio::test]
async fn an_outage_never_finishes_a_copy() {
    let long = 3 * GIVE_UP_AFTER;
    // Nothing at all is given.
    let env = env();
    let apple = usual();
    apple.with(|b| b.broken = vec![".vcf".to_string()]);
    for _ in 0..long {
        assert!(left_unread(&env.pass_full(&apple).await));
    }
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 0);
    // It mends, and everyone comes in at once.
    apple.with(|b| b.broken.clear());
    let end = env.pass_full(&apple).await;
    assert!(end.stop.is_none() && end.report.full && end.report.skipped == 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);

    // Some are given and many aren't.
    let env = self::env();
    let apple = usual();
    let many: Vec<String> = (0..crate::dav::items::FEW + 1)
        .map(|i| format!("m{i}"))
        .collect();
    for name in &many {
        apple.put(name, &person(name, name, &format!("{name}@example.org")));
    }
    apple.with(|b| b.broken = many.iter().map(|n| format!("/{n}.vcf")).collect());
    for _ in 0..long {
        assert!(left_unread(&env.pass_full(&apple).await));
    }
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    apple.with(|b| b.broken.clear());
    let end = env.pass_full(&apple).await;
    assert!(end.stop.is_none() && end.report.full && end.report.skipped == 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2 + many.len() as i64);
}

/// In Keep in sync a change is usually one card on its own. PM asks for one it holds beside it, so an
/// outage isn't taken for that card's trouble, and the card's trouble doesn't hold the account up.
#[tokio::test]
async fn a_change_that_fails_on_its_own_is_judged_beside_a_card_pm_holds() {
    let env = env();
    let apple = usual();
    apple.remove("book");
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("dee", &person(DEE, "Deedee", "dee@example.org"));
    // An outage, for a long time.
    apple.with(|b| b.broken = vec![".vcf".to_string()]);
    for _ in 0..3 * GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await));
    }
    // Then only her card fails: its count starts now.
    apple.with(|b| b.broken = vec!["/dee.vcf".to_string()]);
    let held = env.cursor().books[0].token.clone();
    for n in 1..GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await), "pass {n}");
        assert_eq!(env.cursor().books[0].token, held, "pass {n}");
    }
    assert!(env.pass(&apple).await.stop.is_none());
    assert_ne!(env.cursor().books[0].token, held);
    // And the account is quiet again.
    apple.clear_log();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.log().len(), 1);
    assert_eq!(env.state_of("dee"), "linked");
}

/// A person whose card PM goes on without stays linked through a full listing (Apple still lists
/// them) and keeps their labels, whatever happens to the list meanwhile.
#[tokio::test]
async fn a_card_pm_goes_on_without_marks_nobody_gone_and_takes_no_label() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("dee", &person(DEE, "Deedee", "dee@example.org"));
    apple.with(|b| b.broken = vec!["/dee.vcf".to_string()]);
    for _ in 1..GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await));
    }
    assert!(env.pass(&apple).await.stop.is_none());
    age_links(&env);
    let end = env.pass_full(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!((end.report.gone, end.report.skipped), (0, 1));
    assert_eq!(env.state_of("dee"), "linked");
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    // Someone else changes, in a pass that doesn't ask for her card.
    apple.put("ramit", &person(RAMIT, "Ramit", "ramit.new@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    // The list changes: everyone is read again, and her card holds nobody up.
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE, CY]));
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert!(!env.cursor().books[0].regroup);
    apple.clear_log();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.log().len(), 1, "a quiet pass again");
    // Her card goes from Apple: that is news like anyone's, and PM stops keeping count of it.
    apple.remove("dee");
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.state_of("dee"), "gone");
    assert!(env.cursor().books[0].unread.is_empty());
}

/// A card PM went on without is asked for again when Apple lists a new version of it (which has its own
/// count) and at every full listing.
#[tokio::test]
async fn a_card_pm_went_on_without_is_tried_again() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.broken = vec!["/dee.vcf".to_string()]);
    for _ in 1..GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await));
    }
    assert!(env.pass(&apple).await.stop.is_none());
    // A new version that fails too is counted from the start.
    apple.put("dee", &person(DEE, "Dee", "dee.new@example.org"));
    for _ in 1..GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await));
    }
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    // It reads again, at that same version: the next full listing brings her in, label and all.
    apple.with(|b| b.broken.clear());
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    let end = env.pass_full(&apple).await;
    assert!(end.stop.is_none() && end.report.skipped == 0);
    assert_eq!(end.report.created, 1);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert!(env.cursor().books[0].unread.is_empty());
}

/// The same for a person whose version PM does hold: a list changed, their card couldn't be read for
/// it, and PM went on. A full listing asks for the card again though its version never moved.
#[tokio::test]
async fn a_membership_pm_went_on_without_arrives_at_the_next_full_listing() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE, CY]));
    apple.with(|b| b.broken = vec!["/cy.vcf".to_string()]);
    for _ in 1..GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await));
        assert!(env.cursor().books[0].regroup);
    }
    assert!(env.pass(&apple).await.stop.is_none());
    assert!(!env.cursor().books[0].regroup);
    assert!(env.labels_of("Cy Example").is_empty());
    apple.with(|b| b.broken.clear());
    assert!(env.pass_full(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
}

/// A 503 is Apple asking PM to wait when nothing beside it is given, and that card's own trouble when
/// something is.
#[tokio::test]
async fn a_503_is_a_throttle_unless_another_card_is_given() {
    let env = env();
    let apple = usual();
    apple.with(|b| {
        b.broken = vec![".vcf".to_string()];
        b.broken_status = Some(503);
    });
    for _ in 0..2 * GIVE_UP_AFTER {
        let end = env.pass(&apple).await;
        assert!(matches!(end.stop, Some(Stop::Busy)));
    }
    apple.with(|b| b.broken.clear());
    assert!(env.pass(&apple).await.stop.is_none());
    // One changed card on its own, and Apple gives nothing: a throttle still.
    apple.remove("book");
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("dee", &person(DEE, "Deedee", "dee@example.org"));
    apple.with(|b| b.broken = vec![".vcf".to_string()]);
    assert!(matches!(env.pass(&apple).await.stop, Some(Stop::Busy)));
    // Only hers: that card's, with the same way out as any other.
    apple.with(|b| b.broken = vec!["/dee.vcf".to_string()]);
    for _ in 1..GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await));
    }
    assert!(env.pass(&apple).await.stop.is_none());
}

// --- a list Apple never gives --------------------------------------------------------------------------------

/// A list PM knows that never reads (or reads as no list) stops the account for as many passes as any
/// other card. Then the account goes on: the list's label stays on whoever carries it, and the list
/// isn't taken for deleted.
#[tokio::test]
async fn a_list_that_never_reads_stops_holding_the_account_up() {
    for nameless in [false, true] {
        let env = env();
        let apple = usual();
        assert!(env.pass(&apple).await.stop.is_none());
        if nameless {
            apple.put(
                "book",
                &crlf(&[
                    "BEGIN:VCARD",
                    "VERSION:3.0",
                    "X-ADDRESSBOOKSERVER-KIND:group",
                    "UID:list-1",
                    "END:VCARD",
                ]),
            );
        } else {
            apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
        }
        apple.put("dee", &person(DEE, "Deedee", "dee@example.org"));
        for n in 1..GIVE_UP_AFTER {
            let end = env.pass(&apple).await;
            assert!(
                matches!(end.stop, Some(Stop::Failed(LISTS_UNREADABLE))),
                "nameless = {nameless}, pass {n}"
            );
            assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
        }
        assert!(env.pass(&apple).await.stop.is_none());
        assert_eq!(env.labels_of("Deedee Example"), ["Book Club"]);
        assert_eq!(env.labels_of("Ramit Example"), ["Book Club"]);
        age_links(&env);
        let end = env.pass_full(&apple).await;
        assert!(end.stop.is_none() && end.report.full);
        assert_eq!((end.report.gone, end.report.skipped), (0, 0));
        assert_eq!(left_out(&env), (0, 1), "a list is no contact");
        assert_eq!(notes(&env), 0, "nameless = {nameless}");
        assert_eq!(env.labels_of("Deedee Example"), ["Book Club"]);
        assert_eq!(env.labels_of("Ramit Example"), ["Book Club"]);
    }
}

/// When the list reads again, even at the version PM holds, everyone is read against it: whoever came in
/// while it couldn't be read gets its label.
#[tokio::test]
async fn a_list_that_reads_again_catches_up_with_its_people() {
    let env = env();
    let apple = usual();
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE, CY]));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    for _ in 1..GIVE_UP_AFTER {
        assert!(env.pass(&apple).await.stop.is_some());
        assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    }
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    assert!(env.labels_of("Cy Example").is_empty());
    apple.with(|b| b.broken.clear());
    assert!(env.pass_full(&apple).await.stop.is_none());
    for name in ["Ramit Example", "Dee Example", "Cy Example"] {
        assert_eq!(env.labels_of(name), ["Book Club"], "{name}");
    }
}

/// While a list can't be read, PM still remembers who it last said was in it. Once it reads again, someone
/// taken off it at Apple meanwhile loses the label, and someone PM took it off doesn't get it back,
/// though everyone was read without it in between.
#[tokio::test]
async fn a_label_follows_both_sides_across_a_list_that_couldnt_be_read() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    apple.put("work", &list("list-2", "Work", &[RAMIT]));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
    // The other list changes, so everyone is read again without this one.
    apple.put("work", &list("list-2", "Work", &[RAMIT, CY]));
    for _ in 1..GIVE_UP_AFTER {
        assert!(env.pass(&apple).await.stop.is_some());
    }
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert_eq!(env.labels_of("Ramit Example"), ["Book Club", "Work"]);
    // PM takes Ramit off the label, Apple takes Dee off the list, and it reads again.
    let club = label_id(&env, "Book Club");
    let ramit = env.n("SELECT id FROM people WHERE display_name = 'Ramit Example'");
    env.store
        .read(|c| people::unlabel_people(c, &[ramit], club).unwrap());
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, CY]));
    apple.with(|b| b.broken.clear());
    assert!(env.pass(&apple).await.stop.is_none());
    assert!(env.labels_of("Dee Example").is_empty());
    assert_eq!(env.labels_of("Ramit Example"), ["Work"]);
    assert_eq!(env.labels_of("Cy Example"), ["Book Club", "Work"]);
}

/// The card asked for beside a failing list is never one Apple has just dropped: it would answer 404 at
/// every pass (a pass a list stops doesn't tell PM it went), and the list would be tried for ever.
#[tokio::test]
async fn a_failing_list_is_judged_beside_a_card_that_is_still_there() {
    for full in [false, true] {
        let env = env();
        let apple = usual();
        // The first card PM would ask for.
        apple.put("aaa", &person(CY, "Cy", "cy@example.org"));
        assert!(env.pass(&apple).await.stop.is_none());
        age_links(&env);
        apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
        apple.remove("aaa");
        for _ in 1..GIVE_UP_AFTER {
            assert!(noted_pass(&env, &apple, full).await.stop.is_some());
        }
        let end = noted_pass(&env, &apple, full).await;
        assert!(end.stop.is_none(), "full = {full}");
        assert_eq!(env.state_of("aaa"), "gone", "full = {full}");
    }
}

// --- what PM went on without is said, and still owed -------------------------------------------------------------

/// In Keep in sync PM goes on without a card in an ordinary pass, not a full one, and the account says so
/// from then on, people and lists apart. What reads again isn't counted any more.
#[tokio::test]
async fn keep_in_sync_says_what_it_went_on_without() {
    let env = env();
    let apple = usual();
    assert!(noted_pass(&env, &apple, false).await.stop.is_none());
    assert_eq!(left_out(&env), (0, 0));
    apple.put("dee", &person(DEE, "Dee", "dee.new@example.org"));
    apple.with(|b| b.broken = vec!["/dee.vcf".to_string(), "/book.vcf".to_string()]);
    for _ in 1..GIVE_UP_AFTER {
        assert!(noted_pass(&env, &apple, false).await.stop.is_some());
        assert_eq!(left_out(&env), (0, 0), "still trying, and saying that");
    }
    let end = noted_pass(&env, &apple, false).await;
    assert!(end.stop.is_none() && !end.report.full);
    assert_eq!(left_out(&env), (1, 1));
    // A pass with nothing new, and the weekly full listing, say the same.
    assert!(noted_pass(&env, &apple, false).await.stop.is_none());
    assert_eq!(left_out(&env), (1, 1));
    let end = noted_pass(&env, &apple, true).await;
    assert!(end.stop.is_none() && end.report.full && end.report.skipped == 1);
    assert_eq!(left_out(&env), (1, 1));
    // Her card reads at its next version, and then the list does.
    apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
    apple.put("dee", &person(DEE, "Dee", "dee.newer@example.org"));
    assert!(noted_pass(&env, &apple, false).await.stop.is_none());
    assert_eq!(left_out(&env), (0, 1));
    apple.with(|b| b.broken.clear());
    apple.put("dee", &person(DEE, "Dee", "dee.newest@example.org"));
    assert!(noted_pass(&env, &apple, false).await.stop.is_none());
    assert_eq!(left_out(&env), (0, 0));
}

/// A finished copy says the same once its row, and the cursor with it, is gone.
#[tokio::test]
async fn a_finished_copy_still_says_what_it_went_on_without() {
    let env = env();
    let apple = usual();
    assert!(noted_pass(&env, &apple, true).await.stop.is_none());
    apple.put("dee", &person(DEE, "Dee", "dee.new@example.org"));
    apple.with(|b| b.broken = vec!["/dee.vcf".to_string(), "/book.vcf".to_string()]);
    for _ in 1..GIVE_UP_AFTER {
        assert!(noted_pass(&env, &apple, true).await.stop.is_some());
    }
    assert!(noted_pass(&env, &apple, true).await.stop.is_none());
    env.store
        .read(|c| crate::icloud_accounts::settle_copy_finished(c, APPLE_ID).unwrap());
    assert_eq!(left_out(&env), (1, 1));
}

/// A pass that a list stops applies nothing, so a card PM had gone on without is still owed though it
/// read in that pass: PM holds its version, and nothing else would ask for it again.
#[tokio::test]
async fn a_card_that_reads_in_a_stopped_pass_is_still_owed() {
    // Cy joined the list and couldn't be read for it; at the full listing it is the list that fails.
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE, CY]));
    apple.with(|b| b.broken = vec!["/cy.vcf".to_string()]);
    for _ in 1..GIVE_UP_AFTER {
        assert!(left_unread(&env.pass(&apple).await));
    }
    assert!(env.pass(&apple).await.stop.is_none());
    apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
    assert!(env.pass_full(&apple).await.stop.is_some());
    apple.with(|b| b.broken.clear());
    assert!(env.pass_full(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);

    // The same for a list, when it is another list that stops the pass it reads in.
    let env = self::env();
    let apple = usual();
    apple.put("work", &list("list-2", "Work", &[RAMIT]));
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, DEE, CY]));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    for _ in 1..GIVE_UP_AFTER {
        assert!(env.pass(&apple).await.stop.is_some());
    }
    assert!(env.pass(&apple).await.stop.is_none());
    apple.with(|b| b.broken = vec!["/work.vcf".to_string()]);
    apple.put("dee", &person(DEE, "Dee", "dee.new@example.org"));
    assert!(env.pass(&apple).await.stop.is_some());
    apple.with(|b| b.broken.clear());
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
}

/// Trying one bad card again asks for it and one card beside it, not for the whole book each time.
#[tokio::test]
async fn a_card_that_fails_is_tried_again_on_its_own() {
    let env = env();
    let apple = Apple::default();
    for i in 0..20 {
        let name = format!("p{i:02}");
        apple.put(&name, &person(&name, &name, &format!("{name}@example.org")));
    }
    apple.with(|b| b.broken = vec!["/p00.vcf".to_string()]);
    assert!(left_unread(&env.pass(&apple).await));
    for n in 2..=GIVE_UP_AFTER {
        apple.clear_log();
        assert_eq!(env.pass(&apple).await.stop.is_some(), n < GIVE_UP_AFTER);
        let asked: usize = multigets(&apple.log()).iter().map(Vec::len).sum();
        assert_eq!(asked, 2, "pass {n}");
    }
}

// --- nothing owed is lost between passes ------------------------------------------------------------------------

/// Stopping the account drops its cursor and the regroup it owed, while the lists keep the versions PM
/// read. Linking it again reads everyone against their lists.
#[tokio::test]
async fn a_membership_change_survives_a_stop_and_a_relink() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, CY]));
    apple.clear_log();
    apple.with(|b| b.offline_on_multiget = Some(2));
    assert!(matches!(env.pass(&apple).await.stop, Some(Stop::Offline)));
    apple.with(|b| b.offline_on_multiget = None);
    env.store.read(|c| {
        crate::icloud_accounts::settle_contacts_stopped(c, APPLE_ID).unwrap();
        crate::icloud_accounts::record_link(c, APPLE_ID, SyncMode::Live).unwrap();
    });
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert!(env.labels_of("Dee Example").is_empty());
    assert!(!env.cursor().books[0].regroup);
}

/// The token of a full listing is kept only with what the listing said about who went. Wherever the
/// vault is locked or switched during the pass, a later pass still learns that Dee's card is gone.
#[tokio::test]
async fn a_full_listing_cut_off_anywhere_still_finds_who_went() {
    for after in 0.. {
        let env = env();
        let apple = usual();
        assert!(env.pass(&apple).await.stop.is_none());
        age_links(&env);
        apple.remove("dee");
        apple.with(|b| b.token_refusal = Some(403));
        env.store.switch_after(after);
        let end = env.pass(&apple).await;
        env.store.switch_back();
        apple.with(|b| b.token_refusal = None);
        assert!(env.pass(&apple).await.stop.is_none());
        assert_eq!(env.state_of("dee"), "gone", "cut off after {after} calls");
        if end.stop.is_none() {
            assert!(after > 5, "the pass was cut off at each of its calls");
            break;
        }
    }
}

/// With two books, one listed in full and one not, nothing can be said about who went, so the next
/// pass lists both in full.
#[tokio::test]
async fn two_books_listed_differently_are_both_listed_in_full_next_time() {
    let env = env();
    let apple = usual();
    apple.with(|b| b.second_book = true);
    apple.put_work("wendy", &person(WENDY, "Wendy", "wendy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    age_links(&env);
    apple.remove("dee");
    // The first book's token is lost; the second's stands.
    let mut cur = env.cursor();
    cur.books[0].token = None;
    env.store.read(|c| store_cursor(c, ACCOUNT, &cur).unwrap());
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && !end.report.full);
    assert_eq!(env.state_of("dee"), "linked");
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(syncs(&apple.log()), [None, None]);
    assert_eq!(env.state_of("dee"), "gone");
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'linked'"),
        2
    );
    // And then both are quiet.
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none() && !end.report.full);
}

/// A rename at Apple that clashed with another PM label goes ahead at the next change to the list once
/// that name is free.
#[tokio::test]
async fn a_collision_clears_when_the_other_label_lets_go_of_the_name() {
    let env = env();
    let walks = env
        .store
        .read(|c| people::create_label(c, "Walks").unwrap());
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Walks", &[RAMIT, DEE]));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(notes(&env), 1);
    // A member change while the name is still taken asks nothing new.
    apple.put("book", &list("list-1", "Walks", &[RAMIT]));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(notes(&env), 1);
    assert_eq!(label_names(&env), ["Book Club", "Walks"]);
    env.store
        .read(|c| people::rename_label(c, walks, "Hikes").unwrap());
    apple.put("book", &list("list-1", "Walks", &[RAMIT, DEE]));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(notes(&env), 0);
    assert_eq!(label_names(&env), ["Hikes", "Walks"]);
    assert_eq!(env.labels_of("Dee Example"), ["Walks"]);
}

// --- random trouble ------------------------------------------------------------------------------------------

/// xorshift: a seed always tells the same story.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) % n as u64) as usize
    }
}

const FOLK: usize = 5;

/// What Apple really holds in a random story: who is there, which version of their address, and who is
/// in each of two lists.
#[derive(Default)]
struct Real {
    there: [bool; FOLK],
    mail: [usize; FOLK],
    lists: [[bool; FOLK]; 2],
}

impl Real {
    fn mail_of(&self, i: usize) -> String {
        format!("p{i}.{}@example.org", self.mail[i])
    }

    fn put(&mut self, apple: &Apple, i: usize) {
        self.there[i] = true;
        self.mail[i] += 1;
        let card = person(&format!("uid-{i}"), &format!("P{i}"), &self.mail_of(i));
        apple.put(&format!("p{i}"), &card);
    }

    fn flip(&mut self, apple: &Apple, l: usize, i: usize) {
        self.lists[l][i] = !self.lists[l][i];
        let members = (0..FOLK).filter(|&i| self.lists[l][i]);
        let members: Vec<String> = members.map(|i| format!("uid-{i}")).collect();
        let members: Vec<&str> = members.iter().map(String::as_str).collect();
        let card = list(&format!("list-{l}"), &format!("L{l}"), &members);
        apple.put(&format!("l{l}"), &card);
    }
}

/// People and lists change at Apple while it won't give this card or that list, or nothing at all, refuses
/// tokens and multigets, and the vault is switched at any moment. All along, nobody loses the label of a
/// list they never left; and once Apple is well, PM agrees with it, owes nothing and goes quiet. With
/// `choosing`, the user also leaves the lists alone, copies them once and keeps them in sync, at will.
async fn a_random_story(seed: u64, choosing: bool) {
    let mut r = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let env = env();
    let apple = Apple::default();
    let mut real = Real::default();
    for i in 0..FOLK {
        real.put(&apple, i);
        real.flip(&apple, r.below(2), i);
    }
    // Who has PM's label of a list and hasn't been off that list since.
    let mut steady = [[false; FOLK]; 2];
    let label = |i: usize, l: usize| {
        env.labels_of(&format!("P{i} Example"))
            .contains(&format!("L{l}"))
    };
    for _ in 0..40 {
        let i = r.below(FOLK);
        let l = r.below(2);
        match r.below(if choosing { 15 } else { 12 }) {
            0 | 1 => real.put(&apple, i),
            2 if real.there[i] => {
                real.there[i] = false;
                apple.remove(&format!("p{i}"));
            }
            3 | 4 => real.flip(&apple, l, i),
            5 => apple.with(|b| b.broken = vec![format!("/p{i}.vcf")]),
            6 | 7 => apple.with(|b| b.broken = vec![format!("/l{l}.vcf")]),
            8 => apple.with(|b| b.broken = vec![".vcf".to_string()]),
            9 => apple.with(|b| b.broken.clear()),
            10 => apple.with(|b| b.broken_status = [None, Some(503)][l]),
            12 => choose_lists(&env, ListsMode::Off),
            13 => choose_lists(&env, ListsMode::Once),
            14 => choose_lists(&env, ListsMode::Keep),
            _ => apple.with(|b| {
                b.token_refusal = [None, Some(403)][l];
                b.multiget_400 = i == 0;
            }),
        }
        age_links(&env);
        for _ in 0..1 + r.below(7) {
            if r.below(5) == 0 {
                env.store.switch_after(r.below(12));
            }
            noted_pass(&env, &apple, r.below(6) == 0).await;
            env.store.switch_back();
            for (l, i) in (0..2).flat_map(|l| (0..FOLK).map(move |i| (l, i))) {
                let stayed = real.there[i] && real.lists[l][i];
                assert!(
                    label(i, l) || !(steady[l][i] && stayed),
                    "seed {seed}: P{i} lost L{l} and never left it"
                );
                steady[l][i] = stayed && label(i, l);
            }
        }
    }
    apple.with(|b| {
        b.broken.clear();
        b.token_refusal = None;
        b.multiget_400 = false;
    });
    choose_lists(&env, ListsMode::Keep);
    age_links(&env);
    assert!(noted_pass(&env, &apple, true).await.stop.is_none());
    for i in 0..FOLK {
        let path = path_of(&format!("p{i}"));
        let mine = format!("FROM person_sources WHERE external_id = '{path}' AND state = 'linked'");
        let linked = env.n(&format!("SELECT COUNT(*) {mine}")) == 1;
        assert_eq!(linked, real.there[i], "seed {seed}: P{i}'s link");
        if !linked {
            continue;
        }
        let mail = format!(
            "SELECT value FROM person_details WHERE kind = 'email' AND person_id = (SELECT person_id {mine})"
        );
        assert_eq!(env.names(&mail), [real.mail_of(i)], "seed {seed}: P{i}");
        for (l, list) in real.lists.iter().enumerate() {
            assert_eq!(label(i, l), list[i], "seed {seed}: P{i} in L{l}");
        }
    }
    assert!(env.n("SELECT COUNT(*) FROM people") <= FOLK as i64);
    assert_eq!((notes(&env), left_out(&env)), (0, (0, 0)), "seed {seed}");
    let book = &env.cursor().books[0];
    assert!(book.unread.is_empty() && !book.regroup && book.token.is_some());
    apple.clear_log();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.log().len(), 1, "seed {seed}: quiet");
}

/// The seeds are ones that failed before the rule they broke was mended, and a few more.
#[tokio::test]
async fn whatever_goes_wrong_pm_ends_up_agreeing_with_apple() {
    for seed in 1..=12 {
        a_random_story(seed, false).await;
    }
}

#[tokio::test]
async fn whatever_the_user_chooses_for_the_lists_pm_ends_up_agreeing_with_apple() {
    // `PM_SIM_SEEDS=1000 cargo test ...` looks further than the suite's second or two.
    let more = std::env::var("PM_SIM_SEEDS").ok();
    let seeds = more.map_or(10, |n| n.parse().unwrap());
    for seed in 1..=seeds {
        a_random_story(seed, true).await;
    }
}

#[test]
fn nothing_here_names_a_write() {
    // The pass and its tools only read: what is sent goes through `outbound_icloud` and its one sender.
    let source = include_str!("pass_icloud.rs");
    let shipped = source.split("#[cfg(test)]").next().unwrap();
    for verb in ["Write::", "\"PUT\"", "\"DELETE\"", "\"PROPPATCH\""] {
        assert!(!shipped.contains(verb), "{verb}");
    }
}

// --- the Sync switch and the Lists choice --------------------------------------------------------------

fn choose_lists(env: &Env, mode: ListsMode) {
    env.store.read(|c| {
        let tx = c.unchecked_transaction().unwrap();
        super::super::choices::set_lists(&tx, ACCOUNT, mode, false).unwrap();
        tx.commit().unwrap();
    });
}

fn list_versions(env: &Env) -> Vec<String> {
    env.names("SELECT etag FROM label_sources")
}

#[tokio::test]
async fn lists_left_alone_are_not_marked_read_and_keep_finds_what_moved() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    choose_lists(&env, ListsMode::Off);
    let seen = list_versions(&env);
    // Renamed and re-membered while left alone: the list is not even asked for.
    apple.put("book", &list("list-1", "Reading Group", &[RAMIT, CY]));
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert!(!multigets(&apple.log()).concat().contains(&path_of("book")));
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert!(env.labels_of("Cy Example").is_empty());
    assert_eq!(list_versions(&env), seen);
    assert!(!env.cursor().books[0].regroup);
    // Kept in sync again: the rename and both membership changes land, and nothing is doubled.
    choose_lists(&env, ListsMode::Keep);
    let end = env.pass(&apple).await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels_of("Ramit Example"), ["Reading Group"]);
    assert_eq!(env.labels_of("Cy Example"), ["Reading Group"]);
    assert!(env.labels_of("Dee Example").is_empty());
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
}

#[tokio::test]
async fn a_list_that_goes_while_left_alone_is_noted_only_once_kept_again() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    choose_lists(&env, ListsMode::Off);
    apple.remove("book");
    assert!(env.pass_full(&apple).await.stop.is_none());
    assert!(env
        .store
        .read(|c| groups::notes_of(c, ACCOUNT).unwrap())
        .is_empty());
    choose_lists(&env, ListsMode::Keep);
    assert!(env.pass(&apple).await.stop.is_none());
    let notes = env.store.read(|c| groups::notes_of(c, ACCOUNT).unwrap());
    assert_eq!(notes.len(), 1);
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
}

#[tokio::test]
async fn apple_lists_copied_once_are_dated_and_then_left_alone() {
    let env = env();
    let apple = usual();
    choose_lists(&env, ListsMode::Once);
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    let choice = env
        .store
        .read(|c| contacts_accounts::lists_for(c, ACCOUNT).unwrap());
    assert!(choice.copied.is_some());
    apple.put("book", &list("list-1", "Book Club", &[RAMIT]));
    apple.clear_log();
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"]);
    assert!(!multigets(&apple.log()).concat().contains(&path_of("book")));
}

/// Someone who couldn't be read when their list changed is owed a reading for it, and only a pass that
/// reads the lists can settle that: one that leaves them alone, though it reads the person, does not.
#[tokio::test]
async fn a_regroup_owed_before_the_lists_were_left_alone_stays_owed() {
    let env = env();
    let apple = usual();
    apple.put("cy", &person(CY, "Cy", "cy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    apple.put("book", &list("list-1", "Book Club", &[RAMIT, CY]));
    apple.with(|b| b.broken = vec!["/cy.vcf".to_string()]);
    assert!(left_unread(&env.pass(&apple).await));
    assert!(env.cursor().books[0].regroup);
    choose_lists(&env, ListsMode::Off);
    apple.with(|b| b.broken.clear());
    apple.put("cy", &person(CY, "Cy", "cy.new@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    assert!(env.cursor().books[0].regroup, "Cy was not read for a list");
    assert!(env.labels_of("Cy Example").is_empty());
    choose_lists(&env, ListsMode::Keep);
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
    assert!(!env.cursor().books[0].regroup);
}

/// A list PM went on without isn't said to be missing once the user has said to leave the lists alone,
/// and is again when they are kept in sync.
#[tokio::test]
async fn a_list_pm_went_on_without_is_not_missed_while_lists_are_left_alone() {
    let env = env();
    let apple = usual();
    assert!(noted_pass(&env, &apple, false).await.stop.is_none());
    apple.with(|b| b.broken = vec!["/book.vcf".to_string()]);
    apple.put("dee", &person(DEE, "Dee", "dee.new@example.org"));
    for _ in 1..GIVE_UP_AFTER {
        assert!(noted_pass(&env, &apple, false).await.stop.is_some());
    }
    assert!(noted_pass(&env, &apple, false).await.stop.is_none());
    assert_eq!(left_out(&env), (0, 1));
    choose_lists(&env, ListsMode::Off);
    assert!(noted_pass(&env, &apple, true).await.stop.is_none());
    assert_eq!(left_out(&env), (0, 0));
    choose_lists(&env, ListsMode::Keep);
    assert!(noted_pass(&env, &apple, true).await.stop.is_none());
    assert_eq!(left_out(&env), (0, 1));
    assert_eq!(env.labels_of("Dee Example"), ["Book Club"], "still theirs");
}

/// A label deleted while the lists were left alone (or already copied) comes back with everyone in it,
/// and nobody reads as someone PM took off the list: sending to iCloud would empty it.
#[tokio::test]
async fn a_label_deleted_while_apples_lists_are_left_alone_comes_back_with_its_people() {
    for (apart, back) in [
        (ListsMode::Off, ListsMode::Keep),
        (ListsMode::Once, ListsMode::Once),
    ] {
        let env = env();
        let apple = usual();
        assert!(env.pass(&apple).await.stop.is_none());
        choose_lists(&env, apart);
        assert!(env.pass(&apple).await.stop.is_none());
        let label = label_id(&env, "Book Club");
        env.store.read(|c| people::delete_label(c, label).unwrap());
        assert!(env.pass(&apple).await.stop.is_none());
        choose_lists(&env, back);
        assert!(env.pass(&apple).await.stop.is_none());
        for name in ["Ramit Example", "Dee Example"] {
            assert_eq!(env.labels_of(name), ["Book Club"]);
        }
        let waiting = env
            .store
            .read(|c| super::super::outbound::waiting_counts(c, ACCOUNT).unwrap());
        assert_eq!(waiting, super::super::outbound::Waiting::default());
    }
}

/// Whatever makes an Apple account read its lists again finds what moved while they were left alone:
/// Remove… with the links kept and a new sign-in, or a switch to Copy once.
#[tokio::test]
async fn what_moved_on_apple_is_found_whatever_starts_reading_its_lists_again() {
    for (apart, mode) in [
        (ListsMode::Off, SyncMode::Live),
        (ListsMode::Once, SyncMode::Once),
    ] {
        let env = env();
        let apple = usual();
        apple.put("cy", &person(CY, "Cy", "cy@example.org"));
        assert!(env.pass(&apple).await.stop.is_none());
        choose_lists(&env, apart);
        assert!(env.pass(&apple).await.stop.is_none());
        apple.put("book", &list("list-1", "Book Club", &[RAMIT, CY]));
        assert!(env.pass(&apple).await.stop.is_none());
        assert_eq!(env.labels_of("Dee Example"), ["Book Club"], "left alone");
        env.store.read(|c| {
            if mode == SyncMode::Live {
                crate::icloud_accounts::settle_contacts_stopped(c, APPLE_ID).unwrap();
            }
            crate::icloud_accounts::record_link(c, APPLE_ID, mode).unwrap();
        });
        let end = if mode == SyncMode::Once {
            env.pass_full(&apple).await
        } else {
            env.pass(&apple).await
        };
        assert!(end.stop.is_none());
        assert_eq!(env.labels_of("Cy Example"), ["Book Club"]);
        assert!(env.labels_of("Dee Example").is_empty());
    }
}

/// Copying the lists of two books once is over with the first pass that finishes, wherever the one
/// before it was cut off.
#[tokio::test]
async fn copying_two_books_lists_once_ends_with_the_next_whole_pass() {
    for after in 0.. {
        let env = env();
        let apple = usual();
        apple.with(|b| b.second_book = true);
        apple.put_work("wendy", &person(WENDY, "Wendy", "wendy@example.org"));
        assert!(env.pass(&apple).await.stop.is_none());
        choose_lists(&env, ListsMode::Once);
        env.store.switch_after(after);
        let done = env.pass(&apple).await.stop.is_none();
        env.store.switch_back();
        if !done {
            assert!(env.pass(&apple).await.stop.is_none());
        }
        let lists = env
            .store
            .read(|c| contacts_accounts::lists_for(c, ACCOUNT).unwrap());
        assert!(lists.copied.is_some(), "cut off after {after} calls");
        if done {
            assert!(after > 5, "the pass was cut off at each of its calls");
            break;
        }
    }
    // One book's token is good and the other's isn't: both are listed whole all the same.
    let env = env();
    let apple = usual();
    apple.with(|b| b.second_book = true);
    apple.put_work("wendy", &person(WENDY, "Wendy", "wendy@example.org"));
    assert!(env.pass(&apple).await.stop.is_none());
    let tokens = env.cursor();
    choose_lists(&env, ListsMode::Once);
    let mut cur = env.cursor();
    cur.books[0] = tokens.books[0].clone();
    env.store.read(|c| store_cursor(c, ACCOUNT, &cur).unwrap());
    assert!(env.pass(&apple).await.stop.is_none());
    let lists = env
        .store
        .read(|c| contacts_accounts::lists_for(c, ACCOUNT).unwrap());
    assert!(lists.copied.is_some());
}

#[tokio::test]
async fn a_paused_apple_account_asks_apple_nothing_and_resumes_from_its_token() {
    let env = env();
    let apple = usual();
    assert!(env.pass(&apple).await.stop.is_none());
    let pause = |paused| {
        env.store.read(|c| {
            let tx = c.unchecked_transaction().unwrap();
            super::super::choices::set_paused(&tx, ACCOUNT, paused, false).unwrap();
            tx.commit().unwrap();
        });
    };
    pause(true);
    apple.clear_log();
    let end = env.pass(&apple).await;
    assert!(matches!(end.stop, Some(Stop::Stopped)));
    assert!(apple.log().is_empty());
    pause(false);
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(apple.log(), [Req::Sync(Some("t3".into()))]);
    // A token iCloud no longer takes falls back to listing everything, and doubles nobody.
    pause(true);
    pause(false);
    apple.with(|b| b.token_refusal = Some(403));
    assert!(env.pass(&apple).await.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
}
