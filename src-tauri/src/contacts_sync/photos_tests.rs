// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for the photo round (`photos.rs`): the rule of what is asked and kept on an album made up here, and
//! each provider's album on its own scripted wire.

use std::collections::HashMap;
use std::io::Cursor;
use std::sync::Mutex;

use base64::Engine;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use rusqlite::{params, Connection};
use serde_json::json;

use super::super::fake::{Answer, Script, Step};
use super::super::test_support::{linked_store, TestStore, ACCOUNT, ACCT};
use super::*;
use crate::dav::client::fake::{client, reply, ScriptedHops};
use crate::people::{self, PersonDraft, STATE_LINKED};

fn jpeg(shade: u8) -> Vec<u8> {
    let picture = DynamicImage::ImageRgb8(RgbImage::from_pixel(50, 50, Rgb([shade, 0, 0])));
    let mut out = Cursor::new(Vec::new());
    picture.write_to(&mut out, ImageFormat::Jpeg).unwrap();
    out.into_inner()
}

/// Somebody linked to `contact` of `acct`, at version "v1".
fn put(conn: &Connection, acct: Acct<'_>, given: &str, contact: &str) -> i64 {
    let draft = PersonDraft {
        given_name: given.into(),
        ..PersonDraft::default()
    };
    let id = people::create_person(conn, &draft).unwrap();
    conn.execute(
        "INSERT INTO person_sources(person_id, provider, account, external_id, etag, state) \
         VALUES (?1, ?2, ?3, ?4, 'v1', ?5)",
        params![id, acct.provider, acct.email, contact, STATE_LINKED],
    )
    .unwrap();
    id
}

fn touch(store: &TestStore, version: &str) {
    store.read(|c| {
        c.execute("UPDATE person_sources SET etag = ?1", params![version])
            .unwrap()
    });
}

fn has(store: &TestStore, id: i64) -> Option<String> {
    store.read(|c| people::photos::number(c, id).unwrap())
}

fn waiting(store: &TestStore, acct: Acct<'_>) -> usize {
    store.read(|c| people::photos::owed(c, acct, 1000).unwrap().len())
}

// --- the rule --------------------------------------------------------------------------------------------

/// Pictures by contact: `None` is a contact without one.
#[derive(Default)]
struct Made {
    addresses: Mutex<HashMap<String, Option<String>>>,
    files: Mutex<HashMap<String, Vec<u8>>>,
    fetched: Mutex<Vec<String>>,
    /// Every fetch after this many ends the round.
    gives_up_after: Mutex<Option<usize>>,
}

impl Made {
    fn set(&self, contact: &str, address: Option<&str>, file: &[u8]) {
        let address = address.map(str::to_string);
        if let Some(address) = &address {
            let mut files = self.files.lock().unwrap();
            files.insert(address.clone(), file.to_vec());
        }
        let mut addresses = self.addresses.lock().unwrap();
        addresses.insert(contact.to_string(), address);
    }

    fn fetched(&self) -> usize {
        self.fetched.lock().unwrap().len()
    }
}

impl Album for Made {
    const AT_ONCE: usize = 2;
    const TOGETHER: usize = 1;

    async fn look(&self, of: &[Owed]) -> Result<Vec<Seen>, Stop> {
        assert!(of.len() <= 2);
        let addresses = self.addresses.lock().unwrap();
        Ok(of
            .iter()
            .map(|o| match addresses.get(&o.external_id) {
                None => Seen::Unsaid,
                Some(None) => Seen::None,
                Some(Some(address)) => Seen::At(address.clone()),
            })
            .collect())
    }

    async fn fetch(&self, address: &str) -> Result<Got, Stop> {
        let mut fetched = self.fetched.lock().unwrap();
        fetched.push(address.to_string());
        if self
            .gives_up_after
            .lock()
            .unwrap()
            .is_some_and(|n| fetched.len() > n)
        {
            return Err(Stop::Offline);
        }
        Ok(Got::File(self.files.lock().unwrap()[address].clone()))
    }
}

#[tokio::test]
async fn every_contact_is_asked_once_and_again_only_when_it_changed() {
    let (_d, conn) = linked_store();
    let ids: Vec<i64> = ["a", "b", "c", "d", "e"]
        .iter()
        .map(|name| put(&conn, ACCOUNT, name, &format!("people/{name}")))
        .collect();
    let store = TestStore::new(conn);
    let album = Made::default();
    for (n, name) in ["a", "b", "c"].iter().enumerate() {
        album.set(&format!("people/{name}"), Some(name), &jpeg(n as u8));
    }
    album.set("people/d", None, b"");
    // "e" isn't answered: it holds nobody up and stays waiting.
    assert!(round(&store, &album, ACCOUNT).await);
    assert_eq!(album.fetched(), 3);
    assert!(ids[..3].iter().all(|id| has(&store, *id).is_some()));
    assert!(ids[3..].iter().all(|id| has(&store, *id).is_none()));
    assert_eq!(waiting(&store, ACCOUNT), 1);

    album.set("people/e", None, b"");
    assert!(!round(&store, &album, ACCOUNT).await);
    assert!(!round(&store, &album, ACCOUNT).await);
    assert_eq!((album.fetched(), waiting(&store, ACCOUNT)), (3, 0));

    // All five changed, and one of them its picture: that one is fetched, one lost its own.
    touch(&store, "v2");
    album.set("people/a", Some("a2"), &jpeg(200));
    album.set("people/b", None, b"");
    let before = has(&store, ids[2]);
    assert!(round(&store, &album, ACCOUNT).await);
    assert_eq!(album.fetched(), 4);
    assert!(has(&store, ids[1]).is_none());
    assert_eq!(has(&store, ids[2]), before);
}

#[tokio::test]
async fn a_round_that_is_cut_off_keeps_what_it_has_and_goes_on_next_time() {
    let (_d, conn) = linked_store();
    for name in ["a", "b", "c"] {
        put(&conn, ACCOUNT, name, name);
    }
    let store = TestStore::new(conn);
    let album = Made::default();
    for name in ["a", "b", "c"] {
        album.set(name, Some(name), &jpeg(9));
    }
    *album.gives_up_after.lock().unwrap() = Some(1);
    assert!(round(&store, &album, ACCOUNT).await);
    assert_eq!(waiting(&store, ACCOUNT), 2);
    *album.gives_up_after.lock().unwrap() = None;
    // With no time left nothing is asked at all.
    assert!(!round_for(&store, &album, ACCOUNT, Duration::ZERO).await);
    assert_eq!(waiting(&store, ACCOUNT), 2);
    assert!(round(&store, &album, ACCOUNT).await);
    assert_eq!(waiting(&store, ACCOUNT), 0);
}

#[tokio::test]
async fn what_is_no_picture_is_written_down_as_none_and_not_asked_for_again() {
    let (_d, conn) = linked_store();
    let id = put(&conn, ACCOUNT, "a", "a");
    let store = TestStore::new(conn);
    let album = Made::default();
    album.set("a", Some("a"), b"<html>no</html>");
    assert!(!round(&store, &album, ACCOUNT).await);
    assert!(!round(&store, &album, ACCOUNT).await);
    assert_eq!(album.fetched(), 1);
    assert!(has(&store, id).is_none());
}

#[tokio::test]
async fn an_account_that_was_let_go_or_paused_is_not_asked() {
    for paused in [true, false] {
        let (_d, conn) = linked_store();
        put(&conn, ACCOUNT, "a", "a");
        if paused {
            let since = Some("2027-01-01T10:00:00Z".to_string());
            contacts_accounts::set_paused_for(&conn, ACCOUNT, since).unwrap();
        } else {
            conn.execute("DELETE FROM connector_sources", []).unwrap();
        }
        let store = TestStore::new(conn);
        let album = Made::default();
        album.set("a", Some("a"), &jpeg(9));
        assert!(!round(&store, &album, ACCOUNT).await);
        assert_eq!(album.fetched(), 0);
    }
}

// --- Google ----------------------------------------------------------------------------------------------

#[test]
fn only_googles_own_host_for_pictures_is_asked() {
    for ok in [
        "https://lh3.googleusercontent.com/contacts/abc=s100",
        "https://lh4.googleusercontent.com/a/b",
    ] {
        assert!(is_googles(&Url::parse(ok).unwrap()), "{ok}");
    }
    for no in [
        "http://lh3.googleusercontent.com/a",
        "https://lh3.googleusercontent.com:8443/a",
        "https://lh3.googleusercontent.com.example.org/a",
        "https://evilgoogleusercontent.com/a",
        "https://me@lh3.googleusercontent.com/a",
        "https://192.168.1.1/a",
        "https://example.org/a.jpg",
    ] {
        assert!(!is_googles(&Url::parse(no).unwrap()), "{no}");
    }
}

#[test]
fn a_picture_is_asked_for_in_the_size_pm_keeps() {
    let base = "https://lh3.googleusercontent.com/contacts/a=b";
    assert_eq!(in_size(&format!("{base}=s100")), format!("{base}=s512"));
    assert_eq!(in_size(&format!("{base}=s100-c")), format!("{base}=s512"));
    assert_eq!(in_size(base), base);
}

#[test]
fn the_photo_somebody_chose_is_taken_and_googles_letter_is_none() {
    let at = |n: u8| format!("https://lh3.googleusercontent.com/{n}=s100");
    let photo = |n: u8, kind: &str, default: bool| json!({ "url": at(n), "default": default, "metadata": { "source": { "type": kind } } });
    let of = |photos: Vec<Value>| googles_photo(&json!({ "photos": photos }));
    assert_eq!(of(vec![photo(1, "CONTACT", true)]), None);
    assert_eq!(of(vec![]), None);
    assert_eq!(googles_photo(&json!({})), None);
    assert_eq!(
        of(vec![photo(1, "CONTACT", true), photo(2, "PROFILE", false)]),
        Some(at(2))
    );
    assert_eq!(
        of(vec![photo(1, "PROFILE", false), photo(2, "CONTACT", false)]),
        Some(at(2))
    );
    assert_eq!(
        of(vec![json!({ "url": "https://example.org/a.jpg" })]),
        None
    );
}

#[tokio::test]
async fn google_is_asked_for_the_photos_alone_and_by_the_name_it_was_asked_by() {
    let (_d, conn) = linked_store();
    let (a, b) = (
        put(&conn, ACCOUNT, "a", "people/c1"),
        put(&conn, ACCOUNT, "b", "people/c2"),
    );
    let owed = people::photos::owed(&conn, ACCOUNT, 10).unwrap();
    assert_eq!((owed[0].person_id, owed[1].person_id), (a, b));
    let url = "https://lh3.googleusercontent.com/x=s100";
    // The answers come in another order, and one contact has another name by now.
    let script = Script::new(vec![Step::photos(Answer::Json(json!({ "responses": [
        { "requestedResourceName": "people/c2", "person": { "resourceName": "people/c9", "photos": [{ "url": url }] } },
        { "requestedResourceName": "people/c1", "person": { "resourceName": "people/c1" } }
    ]})))]);
    let album = Google::new(&script).unwrap();
    let seen = album.look(&owed).await.ok().unwrap();
    assert!(matches!(seen[0], Seen::None));
    assert!(matches!(&seen[1], Seen::At(at) if at == url));
    script.finished();
    let asked = &script.sent()[0].url;
    assert!(asked.contains("personFields=photos&"));
    assert!(!asked.contains("names"));
}

#[tokio::test]
async fn a_refusal_of_google_ends_the_round_quietly() {
    let (_d, conn) = linked_store();
    put(&conn, ACCOUNT, "a", "people/c1");
    let store = TestStore::new(conn);
    for answer in [Answer::Status(429, json!({})), Answer::SignedOut] {
        let script = Script::new(vec![Step::photos(answer)]);
        assert!(!round_google(&store, &script, ACCOUNT).await);
        script.finished();
    }
    assert_eq!(waiting(&store, ACCOUNT), 1);
    // Nothing of the account changed: it is as signed in as before.
    let state: String = store.read(|c| {
        c.query_row(
            "SELECT state FROM connector_sources WHERE account_email = ?1",
            params![ACCT],
            |r| r.get(0),
        )
        .unwrap()
    });
    assert_eq!(state, "ok");
}

// --- Apple -----------------------------------------------------------------------------------------------

const APPLE: Acct<'static> = Acct {
    provider: PROVIDER_ICLOUD,
    email: "me@example.org",
};

fn apple_store(contacts: &[&str]) -> (tempfile::TempDir, TestStore) {
    let (dir, conn) = linked_store();
    contacts_accounts::upsert_source_for(&conn, APPLE).unwrap();
    for contact in contacts {
        put(&conn, APPLE, contact, &format!("/1/card/{contact}.vcf"));
    }
    (dir, TestStore::new(conn))
}

fn card(name: &str, photo: &str) -> String {
    format!(
        "<D:response><D:href>/1/card/{name}.vcf</D:href><D:propstat><D:prop>\
         <D:getetag>\"v1\"</D:getetag><C:address-data>BEGIN:VCARD\r\nVERSION:3.0\r\nFN:{name}\r\n\
         {photo}END:VCARD\r\n</C:address-data></D:prop><D:status>HTTP/1.1 200 OK</D:status>\
         </D:propstat></D:response>"
    )
}

#[tokio::test]
async fn apples_photo_is_in_the_card_or_at_icloud_and_nowhere_else() {
    let (_d, store) = apple_store(&["in", "at", "off", "none", "refused"]);
    let letters = base64::engine::general_purpose::STANDARD.encode(jpeg(120));
    let inline = format!("PHOTO;ENCODING=b;TYPE=JPEG:{letters}\r\n");
    let at = "PHOTO;VALUE=uri:https://gateway.icloud.com/contacts/1\r\n";
    let refused = "PHOTO;VALUE=uri:https://gateway.icloud.com/contacts/2\r\n";
    let off = "PHOTO;VALUE=uri:https://example.org/who-reads-this.jpg\r\n";
    let body = format!(
        "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:carddav\">{}{}{}{}{}\
         </D:multistatus>",
        card("in", &inline),
        card("at", at),
        card("off", off),
        card("none", ""),
        card("refused", refused)
    );
    let client = client(ScriptedHops::new(move |seen| {
        Ok(match (seen.method, seen.url.as_str()) {
            ("REPORT", _) => reply(207, &[], &body),
            (_, "https://gateway.icloud.com/contacts/1") => {
                let mut picture = reply(200, &[], "");
                picture.body = jpeg(50);
                picture
            }
            _ => reply(401, &[], ""),
        })
    }));
    let album = Apple {
        client: &client,
        books: vec![Url::parse("https://p12-contacts.icloud.com/1/card/").unwrap()],
    };
    assert!(round(&store, &album, APPLE).await);
    let with: Vec<String> = store.read(|c| {
        let mut stmt = c
            .prepare(
                "SELECT p.given_name FROM person_photos h JOIN people p ON p.id = h.person_id \
                  WHERE h.picture IS NOT NULL ORDER BY p.id",
            )
            .unwrap();
        let rows = stmt.query_map([], |r| r.get(0)).unwrap();
        rows.collect::<Result<_, _>>().unwrap()
    });
    assert_eq!(with, ["in", "at"]);
    assert_eq!(waiting(&store, APPLE), 0);
    let asked = client.transport().seen();
    assert!(asked.iter().all(|s| s.url.contains(".icloud.com/")));
}

// --- Microsoft -------------------------------------------------------------------------------------------

struct Pictures(Mutex<Vec<String>>, u16);

impl PictureWire for Pictures {
    async fn picture(&self, url: &str) -> Result<(u16, Vec<u8>), WireError> {
        self.0.lock().unwrap().push(url.to_string());
        Ok(match url.contains("with") {
            true => (200, jpeg(70)),
            false => (self.1, Vec::new()),
        })
    }
}

#[tokio::test]
async fn outlook_is_asked_for_each_contact_by_itself() {
    let outlook = Acct::new(PROVIDER_MICROSOFT, "me@example.com");
    let (_d, conn) = linked_store();
    contacts_accounts::upsert_source_for(&conn, outlook).unwrap();
    let with = put(&conn, outlook, "a", "with/1=");
    let without = put(&conn, outlook, "b", "none");
    let store = TestStore::new(conn);
    let album = Outlook {
        pictures: Pictures(Mutex::default(), 404),
    };
    assert!(round(&store, &album, outlook).await);
    assert!(has(&store, with).is_some() && has(&store, without).is_none());
    let mut asked = album.pictures.0.lock().unwrap().clone();
    asked.sort();
    assert_eq!(
        asked,
        [
            "https://graph.microsoft.com/v1.0/me/contacts/none/photo/$value",
            "https://graph.microsoft.com/v1.0/me/contacts/with%2F1=/photo/$value",
        ]
    );
    // Another version with the same picture is asked for, and is no change.
    touch(&store, "v2");
    assert!(!round(&store, &album, outlook).await);
    assert_eq!(waiting(&store, outlook), 0);
}

#[tokio::test]
async fn outlook_that_may_not_be_asked_is_asked_once_in_a_round() {
    let outlook = Acct::new(PROVIDER_MICROSOFT, "me@example.com");
    let (_d, conn) = linked_store();
    contacts_accounts::upsert_source_for(&conn, outlook).unwrap();
    for name in ["a", "b", "c", "d", "e", "f", "g", "h"] {
        put(&conn, outlook, name, name);
    }
    let store = TestStore::new(conn);
    let album = Outlook {
        pictures: Pictures(Mutex::default(), 403),
    };
    assert!(!round(&store, &album, outlook).await);
    assert!(album.pictures.0.lock().unwrap().len() <= 5);
    assert_eq!(waiting(&store, outlook), 8);
}
