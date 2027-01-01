// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A document of PM's and its original, and what becomes of edits on both sides, on an original that only
//! pretends.

use std::sync::Mutex;

use super::*;
use crate::connected_edit::send::{self, Edit, Outcome, Place, Sent};
use crate::connected_edit::{stale, Change, Home, Saved};
use crate::db;
use crate::file_copies::BothChanged;
use crate::ingest::hex_digest;

const ID: &str = "gdrive:robin@example.org:F1";

/// A Google Doc of these paragraphs, as it stands at Google.
struct Original {
    lines: Mutex<Vec<String>>,
    picture: bool,
}

fn blocks_of(lines: &[String], picture: bool) -> Value {
    let p = |(k, text): (usize, &String)| json!({ "t": "p", "k": k, "r": [{ "x": text }] });
    let mut blocks: Vec<Value> = lines.iter().enumerate().map(p).collect();
    if picture {
        let run = json!({ "at": 1, "what": "picture", "alt": "a map", "w": 300 });
        blocks.push(json!({ "t": "p", "k": 90, "r": [run] }));
    }
    Value::Array(blocks)
}

fn opened_of(blocks: Value) -> Opened {
    Opened {
        kind: Kind::GoogleDoc,
        mark: hex_digest(blocks.to_string().as_bytes()),
        body: None,
        page: Some(json!({ "blocks": blocks, "notes": {} })),
        edited: None,
        raw: Raw::Doc(json!({})),
        changed_at: None,
    }
}

impl Original {
    fn new(lines: &[&str]) -> Self {
        Self {
            lines: Mutex::new(lines.iter().map(|line| line.to_string()).collect()),
            picture: false,
        }
    }
    fn lines(&self) -> Vec<String> {
        self.lines.lock().unwrap().clone()
    }
    fn write(&self, at: usize, line: &str) {
        self.lines.lock().unwrap()[at] = line.into();
    }
    fn opened(&self) -> Opened {
        opened_of(blocks_of(&self.lines(), self.picture))
    }
    fn link(&self) -> Link {
        begun(ID, &self.opened(), album(self.picture), Utc::now()).unwrap()
    }
}

fn album(has: bool) -> Album {
    match has {
        false => Album::default(),
        true => Album {
            at: BTreeMap::from([(1, MAP.into())]),
            known: BTreeMap::from([("object-1".into(), MAP.into())]),
        },
    }
}

const MAP: &str = "0123456789abcdef0123456789abcdef.png";

impl Place for Original {
    fn home(&self) -> Home {
        Home::GoogleDrive
    }
    async fn open(&self) -> Result<Answer<Opened>> {
        Ok(Ok(self.opened()))
    }
    async fn save(&self, mark: &str, change: Change) -> Result<Answer<Saved>> {
        if self.opened().mark != mark {
            return Ok(Err(stale(Home::GoogleDrive)));
        }
        let Change::Page { now, .. } = change else {
            unreachable!()
        };
        let now = now.as_array().unwrap();
        let text = |block: &Value| -> String {
            let runs = block["r"].as_array().unwrap();
            runs.iter().filter_map(|run| run["x"].as_str()).collect()
        };
        *self.lines.lock().unwrap() = now.iter().map(text).collect();
        Ok(Ok(Saved {
            opened: self.opened(),
            changed: true,
            came_back_different: false,
        }))
    }
    fn ahead(&self) -> Option<i64> {
        Some(0)
    }
}

struct Nobody;
impl Engine for Nobody {
    async fn ask(&self, method: &'static str, _: Value, _: Option<Vec<u8>>) -> Result<Value> {
        unreachable!("{method}")
    }
}

/// One turn with something written in PM: what `commands::linked_documents` does. `text` was read when it
/// began, and PM has `by_now` when it ends.
async fn turn(there: &Original, link: &Link, text: &str, by_now: &str) -> (Link, String) {
    let now = link.unsent(text).expect("something to send");
    let edit = Edit {
        kind: link.kind,
        mark: link.mark.clone(),
        base: link.raw(),
        base_at: link.base_at,
        change: Change::Page {
            was: Value::Array(link.blocks().to_vec()),
            now: Value::Array(now.clone()),
        },
        typed_at: Utc::now(),
        ahead: Some(0),
    };
    let sent: Sent = match send::deliver(there, &Nobody, &edit, BothChanged::Join, None)
        .await
        .unwrap()
        .unwrap()
    {
        Outcome::Sent(sent) => *sent,
        Outcome::Ask(clashes) => panic!("{clashes:?}"),
    };
    let album = link.album.clone();
    link.taken_over(
        Some(&now),
        &sent.saved.opened,
        album,
        text,
        by_now,
        Utc::now(),
    )
    .unwrap()
}

#[tokio::test]
async fn an_edit_here_changes_its_paragraph_there_and_nothing_comes_back() {
    let there = Original::new(&["We meet at nine.", "Bring the long list."]);
    let link = there.link();
    assert_eq!(link.body, "We meet at nine.\n\nBring the long list.");
    assert!(link.unsent(&link.body).is_none());

    let text = link.body.replace("nine", "ten");
    let (link, written) = turn(&there, &link, &text, &text).await;
    assert_eq!(there.lines(), ["We meet at ten.", "Bring the long list."]);
    assert_eq!((written.as_str(), link.body.as_str()), (&*text, &*text));
    assert!(link.unsent(&written).is_none());
    assert_eq!(link.content_hash, pointer_content_hash(ID, &text));
}

#[tokio::test]
async fn edits_on_both_sides_end_in_both() {
    let there = Original::new(&["We meet at nine.", "Bring the long list."]);
    let link = there.link();
    there.write(1, "Bring the short list.");
    let text = link.body.replace("nine", "ten");
    let (link, written) = turn(&there, &link, &text, &text).await;
    assert_eq!(there.lines(), ["We meet at ten.", "Bring the short list."]);
    assert_eq!(written, "We meet at ten.\n\nBring the short list.");
    assert!(link.unsent(&written).is_none());
}

#[tokio::test]
async fn what_is_typed_while_an_edit_is_on_its_way_stays_and_is_sent_next() {
    let there = Original::new(&["We meet at nine.", "Bring the long list."]);
    let link = there.link();
    there.write(1, "Bring the short list.");
    let text = link.body.replace("nine", "ten");
    let more = format!("{text}\n\nAnd a pen.");
    let (link, written) = turn(&there, &link, &text, &more).await;
    assert_eq!(
        written,
        "We meet at ten.\n\nBring the short list.\n\nAnd a pen."
    );
    assert_ne!(link.content_hash, pointer_content_hash(ID, &written));

    let (link, last) = turn(&there, &link, &written, &written).await;
    assert_eq!(there.lines().last().unwrap(), "And a pen.");
    assert_eq!(last, written);
    assert!(link.unsent(&last).is_none());
}

#[test]
fn a_change_there_alone_comes_here_alone() {
    let there = Original::new(&["We meet at nine.", "Bring the long list."]);
    let link = there.link();
    there.write(0, "We meet at eight.");
    let text = link.body.clone();
    let (next, written) = link
        .taken_over(
            None,
            &there.opened(),
            Album::default(),
            &text,
            &text,
            Utc::now(),
        )
        .unwrap();
    assert_eq!(written, "We meet at eight.\n\nBring the long list.");
    assert!(next.unsent(&written).is_none() && next.mark != link.mark);
}

/// A picture put into PM's document is PM's alone: it is no edit, and no later turn takes it out.
#[test]
fn what_the_original_cant_have_stays_here_and_is_said() {
    let mut there = Original::new(&["We meet at nine."]);
    there.picture = true;
    let link = there.link();
    assert_eq!(
        link.body,
        format!("We meet at nine.\n\n![a map|400](pictures/{MAP})")
    );
    assert_eq!(link.only_here(&link.body), OnlyHere::default());

    let own = "![](pictures/fedcba9876543210fedcba9876543210.jpg)";
    let text = format!("{}\n\n{own}\n\n---", link.body);
    assert!(link.unsent(&text).is_none());
    let link = link.in_step(&text);
    assert_eq!(link.content_hash, pointer_content_hash(ID, &text));
    let only = link.only_here(&text);
    assert_eq!((only.pictures, only.lines), (1, 1));

    there.write(0, "We meet at eight.");
    let (_, written) = link
        .taken_over(None, &there.opened(), album(true), &text, &text, Utc::now())
        .unwrap();
    assert_eq!(written, text.replace("nine", "eight"));
}

#[test]
fn an_editor_goes_on_with_its_own_words_and_what_came() {
    let was = "We meet at nine.\n\nBring the long list.";
    let theirs = "We meet at nine.\n\nBring the short list.";
    let mine = "We meet at ten.\n\nBring the long list.";
    assert_eq!(joined(was, theirs, was), theirs);
    assert_eq!(
        joined(was, theirs, mine),
        "We meet at ten.\n\nBring the short list."
    );
}

// --- the pictures --------------------------------------------------------------------------------

struct Says(Value);
impl Engine for Says {
    async fn ask(&self, method: &'static str, _: Value, _: Option<Vec<u8>>) -> Result<Value> {
        assert_eq!(method, "edit_holds");
        Ok(self.0.clone())
    }
}

/// Keeps what it is given, unless it says "broken".
#[derive(Default)]
struct Shelf {
    asked: Mutex<Vec<String>>,
    gone: bool,
}
impl Vault for Shelf {
    async fn keep(&self, picture: Found) -> Result<Option<String>> {
        let what = match picture {
            Found::Bytes(bytes) => String::from_utf8(bytes).unwrap(),
            Found::At(address) => address,
        };
        self.asked.lock().unwrap().push(what.clone());
        Ok((what != "broken").then(|| format!("{what}.png")))
    }
    async fn has(&self, _: &str) -> Result<bool> {
        Ok(!self.gone)
    }
}

#[tokio::test]
async fn each_picture_is_got_once_and_again_only_when_the_vault_has_it_no_more() {
    let run = |at: i64| json!({ "at": at, "what": "picture" });
    let blocks = json!([{ "t": "p", "k": 1, "r": [run(1), run(2), run(3), run(4)] }]);
    let opened = opened_of(blocks);
    let says = Says(json!({ "holds": {}, "pictures": [
        { "at": 1, "id": "a", "from": "one" }, { "at": 2, "id": "a", "from": "one" },
        { "at": 3, "id": "b", "from": "broken" }, { "at": 4, "data": "dHdv" },
    ] }));
    let shelf = Shelf::default();
    let first = pictures_of(&opened, &Album::default(), &says, &shelf)
        .await
        .unwrap();
    let at = BTreeMap::from([
        (1, "one.png".into()),
        (2, "one.png".into()),
        (4, "two.png".into()),
    ]);
    assert_eq!(first.at, at);
    assert_eq!(*shelf.asked.lock().unwrap(), ["one", "broken", "two"]);

    let again = pictures_of(&opened, &first, &says, &shelf).await.unwrap();
    assert_eq!(again, first);
    assert_eq!(
        *shelf.asked.lock().unwrap(),
        ["one", "broken", "two", "broken"]
    );

    let empty = Shelf {
        gone: true,
        ..Shelf::default()
    };
    assert_eq!(
        pictures_of(&opened, &first, &says, &empty).await.unwrap(),
        first
    );
    assert!(empty.asked.lock().unwrap().contains(&"two".to_string()));

    // One without pictures doesn't ask at all.
    let none = opened_of(blocks_of(&["Only words.".into()], false));
    assert_eq!(
        pictures_of(&none, &first, &Nobody, &shelf).await.unwrap(),
        Album::default()
    );
}

// --- the table -----------------------------------------------------------------------------------

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    let conn = db::open(&dir.path().join("pm.sqlite"), key).unwrap();
    (dir, conn)
}

fn document(conn: &Connection, source_id: &str, hash: &str) -> i64 {
    conn.execute(
        "INSERT INTO documents(vault_path, title, content_hash, source_type, source_id) \
         VALUES (?1, 'Plan', ?2, 'vault', ?1)",
        params![source_id, hash],
    )
    .unwrap();
    conn.last_insert_rowid()
}

#[test]
fn a_link_is_read_as_it_was_written_and_found_by_its_document() {
    let (_dir, conn) = store();
    let mut there = Original::new(&["We meet at nine."]);
    there.picture = true;
    let link = Link {
        seen: Some("v1".into()),
        looked_at: Some(Utc::now()),
        why: Some(Why::SignedOut),
        ..there.link()
    };
    put(&conn, &link).unwrap();
    let id = document(&conn, ID, &link.content_hash);
    let found = of(&conn, id).unwrap().unwrap();
    // The store keeps whole milliseconds.
    let whole = |link: &Link| Link {
        base_at: stamp(link.base_at).parse().unwrap(),
        looked_at: link.looked_at.map(|at| stamp(at).parse().unwrap()),
        ..link.clone()
    };
    assert_eq!(whole(&found), whole(&link));
    assert!(is_linked(&conn, id).unwrap());

    // Written again it is the same link, as it is now.
    put(&conn, &link.in_step("Other words.")).unwrap();
    assert_eq!(of(&conn, id).unwrap().unwrap().body, "Other words.");

    // A file with the same id that isn't a document of PM's has none.
    conn.execute("UPDATE documents SET source_type = 'index_only'", [])
        .unwrap();
    assert!(of(&conn, id).unwrap().is_none() && !is_linked(&conn, id).unwrap());
}

#[test]
fn the_link_outlives_its_document_s_number_and_ends_with_a_word() {
    let (_dir, conn) = store();
    let link = Original::new(&["We meet at nine."]).link();
    put(&conn, &link).unwrap();
    let first = document(&conn, ID, &link.content_hash);
    conn.execute("DELETE FROM documents WHERE id = ?1", [first])
        .unwrap();
    let second = document(&conn, ID, &link.content_hash);
    assert!(is_linked(&conn, second).unwrap());

    assert!(forget(&conn, second).unwrap());
    assert!(!is_linked(&conn, second).unwrap() && !forget(&conn, second).unwrap());
}

#[test]
fn what_was_written_here_goes_first_and_an_original_is_looked_at_now_and_then() {
    let (_dir, conn) = store();
    let now = Utc::now();
    let add = |n: i64, looked: Option<i64>, written: bool, why: Option<Why>| {
        let source_id = format!("gdrive:robin@example.org:F{n}");
        let opened = Original::new(&["We meet at nine."]).opened();
        let link = Link {
            looked_at: looked.map(|minutes| now - TimeDelta::minutes(minutes)),
            why,
            ..begun(&source_id, &opened, Album::default(), now).unwrap()
        };
        put(&conn, &link).unwrap();
        let hash = if written {
            format!("other {n}")
        } else {
            link.content_hash
        };
        document(&conn, &source_id, &hash)
    };
    let fresh = add(1, Some(1), false, None);
    let old = add(2, Some(60), false, None);
    let edited = add(3, Some(1), true, None);
    let never = add(4, None, false, None);
    let stuck = add(5, Some(5), true, Some(Why::Gone));
    let due_now = due(&conn, now, 5).unwrap();
    assert_eq!(due_now, [edited, never, old]);
    assert!(!due_now.contains(&fresh) && !due_now.contains(&stuck));
    // A clock that was set back doesn't keep PM from looking.
    assert!(due(&conn, now - TimeDelta::days(1), 5)
        .unwrap()
        .contains(&fresh));
    assert!(due(&conn, now + TimeDelta::hours(1), 5)
        .unwrap()
        .contains(&stuck));

    looked(&conn, "gdrive:robin@example.org:F2", Some("v2"), None, now).unwrap();
    assert!(!due(&conn, now, 5).unwrap().contains(&old));
    looked(
        &conn,
        "gdrive:robin@example.org:F2",
        None,
        Some(Why::Gone),
        now,
    )
    .unwrap();
    let link = of(&conn, old).unwrap().unwrap();
    assert_eq!(
        (link.seen.as_deref(), link.why),
        (Some("v2"), Some(Why::Gone))
    );
}

#[test]
fn a_file_becomes_a_document_by_itself_only_when_that_was_chosen() {
    let (_dir, conn) = store();
    let turns = |kind| turns(&conn, ID, Home::GoogleDrive, kind).unwrap();
    assert!(!turns(Kind::GoogleDoc));
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
         VALUES ('gdrive:robin@example.org', 'google', 'drive', 'Robin', 'robin@example.org')",
        [],
    )
    .unwrap();
    let settings = crate::file_copies::Settings {
        turn: true,
        ..Default::default()
    };
    crate::file_copies::save_settings(&conn, "gdrive:robin@example.org", &settings).unwrap();
    assert!(turns(Kind::GoogleDoc) && turns(Kind::Word) && !turns(Kind::Markdown));
    stays_a_file(&conn, ID).unwrap();
    stays_a_file(&conn, ID).unwrap();
    assert!(!turns(Kind::GoogleDoc));
}

#[test]
fn a_disconnect_asks_about_the_documents_only_that_account_reaches() {
    let (_dir, conn) = store();
    let (robin, sam) = ("gdrive:robin@example.org", "gdrive:sam@example.org");
    for email in ["robin@example.org", "sam@example.org"] {
        crate::drive::upsert_account(&conn, email, email).unwrap();
    }
    crate::onedrive::upsert_account(&conn, "robin@example.org", "Robin").unwrap();
    for (drive, account) in [("D1", robin), ("D1", sam), ("D2", robin)] {
        conn.execute(
            "INSERT INTO shared_drive_access(drive_id, account_id, is_owner) VALUES (?1, ?2, 0)",
            [drive, account],
        )
        .unwrap();
    }
    let add = |source_id: &str, sent: bool| {
        let opened = Original::new(&["We meet at nine."]).opened();
        let link = begun(source_id, &opened, Album::default(), Utc::now()).unwrap();
        put(&conn, &link).unwrap();
        let hash = format!("{source_id} {}", link.content_hash);
        let link = Link {
            content_hash: if sent {
                hash.clone()
            } else {
                link.content_hash
            },
            ..link
        };
        put(&conn, &link).unwrap();
        document(&conn, source_id, &hash)
    };
    let mine = add(ID, true);
    let both = add("gdrive:sd:D1:F2", true);
    let shared = add("gdrive:sd:D2:F3", false);
    let hers = add("gdrive:sam@example.org:F4", true);
    let one = add("onedrive:robin@example.org:F5", true);
    let gone = add("gdrive:alex@example.org:F6", true);
    // A file that isn't a document of PM's, and a document whose link was ended, aren't asked about.
    document(&conn, "gdrive:robin@example.org:F7", "h7");

    let parted = |leaving: &[&str]| -> Vec<(i64, bool)> {
        let all = parted_by(&conn, |account| leaving.contains(&account)).unwrap();
        all.iter().map(|doc| (doc.id, doc.unsent)).collect()
    };
    assert_eq!(parted(&[robin]), [(mine, false), (shared, true)]);
    assert_eq!(parted(&[sam]), [(hers, false)]);
    assert_eq!(parted(&["onedrive:robin@example.org"]), [(one, false)]);
    let every = [(mine, false), (both, false), (shared, true), (hers, false)];
    assert_eq!(parted(&[robin, sam]), every);

    let all = [mine, both, shared, hers, one, gone];
    assert_eq!(parted_now(&conn, &all).unwrap(), [gone]);
    assert!(goes_on(&conn, mine).unwrap() && !goes_on(&conn, gone).unwrap());
    conn.execute("DELETE FROM connector_sources WHERE id = ?1", [robin])
        .unwrap();
    let now = parted_now(&conn, &all).unwrap();
    assert_eq!(now, [mine, shared, gone]);
    assert_eq!(parted_now(&conn, &[shared, hers]).unwrap(), [shared]);
}
