// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The rules of a save, on places and an engine that only pretend. What an edit does to a Word file or a
//! Google Doc is tested where it is made, in `sidecar/test_pm_edit.py`.

use std::collections::VecDeque;
use std::sync::Mutex;

use super::*;

/// A file, what each write shall come to, and what each write brought.
struct Shelf {
    now: Mutex<Vec<u8>>,
    kind: Kind,
    outcome: Mutex<VecDeque<Outcome>>,
    written: Mutex<Vec<Vec<u8>>>,
}

enum Outcome {
    /// Taken, and kept as it came or with something of the provider's own at its end.
    Kept(&'static [u8]),
    Says(Wrote),
    /// The answer never came: with the file taken, or not.
    Lost {
        taken: bool,
    },
    /// Neither the old one nor the new one is there.
    Muddled,
}

impl Shelf {
    fn new(kind: Kind, bytes: &[u8], outcome: Outcome) -> Self {
        Shelf {
            now: Mutex::new(bytes.to_vec()),
            kind,
            outcome: Mutex::new([outcome].into()),
            written: Mutex::default(),
        }
    }
    fn writes(&self) -> usize {
        self.written.lock().unwrap().len()
    }
}

/// The kind of error a broken connection gives.
async fn broken() -> Error {
    reqwest::get("http://127.0.0.1:1/")
        .await
        .unwrap_err()
        .into()
}

impl Files for Shelf {
    fn home(&self) -> Home {
        Home::OneDrive
    }
    async fn read(&self) -> Result<Held> {
        Ok(Held {
            kind: Some(self.kind),
            mime: String::new(),
            bytes: self.now.lock().unwrap().clone(),
            version: "v".into(),
            locked: None,
            changed_at: None,
        })
    }
    async fn write(&self, _: &Held, bytes: Vec<u8>) -> Result<Wrote> {
        self.written.lock().unwrap().push(bytes.clone());
        let outcome = self.outcome.lock().unwrap().pop_front().unwrap();
        let put = |bytes| *self.now.lock().unwrap() = bytes;
        match outcome {
            Outcome::Kept(more) => put([&bytes, more].concat()),
            Outcome::Says(wrote) => return Ok(wrote),
            Outcome::Lost { taken } => {
                if taken {
                    put(bytes);
                }
                return Err(broken().await);
            }
            Outcome::Muddled => {
                put(b"else".to_vec());
                return Err(broken().await);
            }
        }
        Ok(Wrote::Done)
    }
}

/// An engine whose Word file is its text: `edit_save` answers with `now`, `edit_open` shows what is there.
#[derive(Default)]
struct Pretend {
    differs: u64,
    says: Option<Value>,
}

impl Engine for Pretend {
    async fn ask(&self, method: &'static str, p: Value, word: Option<Vec<u8>>) -> Result<Value> {
        use base64::Engine;
        if let (Some(says), "edit_save") = (&self.says, method) {
            return Ok(says.clone());
        }
        Ok(match (method, word) {
            ("edit_open", Some(word)) => {
                json!({ "mark": hex_digest(&word), "blocks": String::from_utf8(word).unwrap() })
            }
            ("edit_save", Some(_)) => json!({
                "file": base64::engine::general_purpose::STANDARD.encode(p["now"].as_str().unwrap()),
                "differs": self.differs,
            }),
            ("edit_open", None) => {
                json!({ "mark": p["google"]["text"], "blocks": p["google"]["text"] })
            }
            ("edit_save", None) if p["mark"] != p["google"]["text"] => {
                json!({ "refused": "x", "stale": true })
            }
            ("edit_save", None) if p["now"] == p["google"]["text"] => json!({ "requests": [] }),
            ("edit_save", None) => json!({ "requests": [p["now"]] }),
            ("edit_check", None) => json!({ "same": p["google"]["text"] == p["now"] }),
            _ => unreachable!("{method}"),
        })
    }
}

fn page(now: &str) -> Change {
    Change::Page {
        was: "old".into(),
        now: now.into(),
    }
}

async fn save_word(
    shelf: &Shelf,
    engine: &Pretend,
    mark: &[u8],
    anyway: bool,
) -> Result<Answer<Saved>> {
    save_file(shelf, engine, &hex_digest(mark), page("new"), anyway).await
}

fn because(answer: Result<Answer<Saved>>) -> Because {
    answer.unwrap().unwrap_err().because
}

#[tokio::test]
async fn a_word_file_is_opened_and_saved_and_what_comes_back_is_what_is_there() {
    let shelf = Shelf::new(Kind::Word, b"old", Outcome::Kept(b" and a note"));
    let opened = open_file(&shelf, &Pretend::default())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(opened.mark, hex_digest(b"old"));
    assert_eq!(opened.page.unwrap(), json!({ "blocks": "old" }));
    let saved = save_word(&shelf, &Pretend::default(), b"old", false)
        .await
        .unwrap()
        .unwrap();
    assert!(saved.changed);
    // The provider wrote something of its own in it: the next save has to be made on that.
    assert_eq!(saved.opened.mark, hex_digest(b"new and a note"));
}

#[tokio::test]
async fn a_file_that_changed_where_it_lives_stands() {
    let shelf = Shelf::new(Kind::Word, b"newer", Outcome::Kept(b""));
    let answer = save_word(&shelf, &Pretend::default(), b"old", true).await;
    assert_eq!(because(answer), Because::Stale);
    assert_eq!(shelf.writes(), 0);
    // And one that changed while it was being saved.
    let shelf = Shelf::new(Kind::Word, b"old", Outcome::Says(Wrote::Changed));
    let answer = save_word(&shelf, &Pretend::default(), b"old", false).await;
    assert_eq!(because(answer), Because::Stale);
    let shelf = Shelf::new(Kind::Word, b"old", Outcome::Says(Wrote::InUse("open")));
    let answer = save_word(&shelf, &Pretend::default(), b"old", false).await;
    assert_eq!(because(answer), Because::OpenElsewhere);
}

#[tokio::test]
async fn one_that_would_look_different_is_asked_about_first() {
    let engine = Pretend {
        differs: 2,
        says: None,
    };
    let shelf = Shelf::new(Kind::Word, b"old", Outcome::Kept(b""));
    assert_eq!(
        because(save_word(&shelf, &engine, b"old", false).await),
        Because::LooksDifferent
    );
    assert_eq!(shelf.writes(), 0);
    save_word(&shelf, &engine, b"old", true)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(shelf.writes(), 1);
}

#[tokio::test]
async fn what_the_engine_refuses_is_not_written() {
    for (says, wanted) in [
        (
            json!({ "refused": "No.", "stale": false }),
            Because::NotEditable,
        ),
        (json!({ "refused": "No.", "stale": true }), Because::Stale),
    ] {
        let engine = Pretend {
            differs: 0,
            says: Some(says),
        };
        let shelf = Shelf::new(Kind::Word, b"old", Outcome::Kept(b""));
        assert_eq!(
            because(save_word(&shelf, &engine, b"old", true).await),
            wanted
        );
        assert_eq!(shelf.writes(), 0);
    }
}

#[tokio::test]
async fn a_connection_that_breaks_is_looked_into() {
    let engine = Pretend::default();
    let shelf = Shelf::new(Kind::Word, b"old", Outcome::Lost { taken: true });
    let saved = save_word(&shelf, &engine, b"old", false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.opened.mark, hex_digest(b"new"));

    let shelf = Shelf::new(Kind::Word, b"old", Outcome::Lost { taken: false });
    let e = save_word(&shelf, &engine, b"old", false).await.unwrap_err();
    assert!(matches!(e, Error::Http(_)));

    let shelf = Shelf::new(Kind::Word, b"old", Outcome::Muddled);
    let e = save_word(&shelf, &engine, b"old", false).await.unwrap_err();
    assert_eq!(e.to_string(), CANT_TELL);
}

#[tokio::test]
async fn a_text_file_keeps_its_ends_and_one_with_nothing_new_is_not_written() {
    let engine = Pretend::default();
    let file = b"one\r\ntwo\r\n";
    let shelf = Shelf::new(Kind::Text, file, Outcome::Kept(b""));
    let opened = open_file(&shelf, &engine).await.unwrap().unwrap();
    assert_eq!(opened.body.as_deref(), Some("one\ntwo"));
    let text = |text: &str| Change::Text { text: text.into() };
    let same = save_file(&shelf, &engine, &opened.mark, text("one\ntwo"), false).await;
    assert!(!same.unwrap().unwrap().changed);
    assert_eq!(shelf.writes(), 0);
    let saved = save_file(&shelf, &engine, &opened.mark, text("one\n2"), false).await;
    assert_eq!(
        saved.unwrap().unwrap().opened.body.as_deref(),
        Some("one\n2")
    );
    assert_eq!(shelf.written.lock().unwrap()[0], b"one\r\n2\r\n");
}

/// A Google Doc that is its text.
struct Paper {
    now: Mutex<String>,
    outcome: Mutex<Option<Outcome>>,
    asked: Mutex<Vec<String>>,
}

impl Paper {
    fn new(outcome: Outcome) -> Self {
        Paper {
            now: Mutex::new("old".into()),
            outcome: Mutex::new(Some(outcome)),
            asked: Mutex::default(),
        }
    }
}

impl Doc for Paper {
    async fn about(&self) -> Result<DocAbout> {
        Ok(DocAbout {
            locked: None,
            changed_at: None,
        })
    }
    async fn read(&self) -> Result<Value> {
        let now = self.now.lock().unwrap().clone();
        Ok(json!({ "text": now, "revisionId": format!("r-{now}") }))
    }
    async fn change(&self, requests: &Value, revision: &str) -> Result<Wrote> {
        self.asked.lock().unwrap().push(revision.into());
        let text = requests[0].as_str().unwrap().to_string();
        let outcome = self.outcome.lock().unwrap().take().unwrap();
        let put = |text: String| *self.now.lock().unwrap() = text;
        match outcome {
            Outcome::Kept(more) => put(text + std::str::from_utf8(more).unwrap()),
            Outcome::Says(wrote) => return Ok(wrote),
            Outcome::Lost { taken } => {
                if taken {
                    put(text);
                }
                return Err(broken().await);
            }
            Outcome::Muddled => {
                put("else".into());
                return Err(broken().await);
            }
        }
        Ok(Wrote::Done)
    }
}

async fn save_paper(paper: &Paper, mark: &str, now: &str) -> Result<Answer<Saved>> {
    save_doc(paper, &Pretend::default(), mark, page(now)).await
}

#[tokio::test]
async fn a_google_doc_is_changed_at_the_revision_it_was_read_at() {
    let paper = Paper::new(Outcome::Kept(b""));
    let saved = save_paper(&paper, "old", "new").await.unwrap().unwrap();
    assert!(saved.changed && !saved.came_back_different);
    assert_eq!(saved.opened.mark, "new");
    assert_eq!(*paper.asked.lock().unwrap(), ["r-old"]);

    let paper = Paper::new(Outcome::Kept(b""));
    assert_eq!(
        because(save_paper(&paper, "older", "new").await),
        Because::Stale
    );
    assert!(
        !save_paper(&paper, "old", "old")
            .await
            .unwrap()
            .unwrap()
            .changed
    );
    assert!(paper.asked.lock().unwrap().is_empty());

    let paper = Paper::new(Outcome::Says(Wrote::Changed));
    assert_eq!(
        because(save_paper(&paper, "old", "new").await),
        Because::Stale
    );
}

#[tokio::test]
async fn a_google_doc_that_came_back_different_or_not_at_all_says_so() {
    let paper = Paper::new(Outcome::Kept(b"!"));
    assert!(
        save_paper(&paper, "old", "new")
            .await
            .unwrap()
            .unwrap()
            .came_back_different
    );

    let paper = Paper::new(Outcome::Lost { taken: true });
    assert_eq!(
        save_paper(&paper, "old", "new")
            .await
            .unwrap()
            .unwrap()
            .opened
            .mark,
        "new"
    );
    let paper = Paper::new(Outcome::Lost { taken: false });
    let e = save_paper(&paper, "old", "new").await.unwrap_err();
    assert!(matches!(e, Error::Http(_)));
    let paper = Paper::new(Outcome::Muddled);
    let e = save_paper(&paper, "old", "new").await.unwrap_err();
    assert_eq!(e.to_string(), CANT_TELL);
}

#[test]
fn the_kind_is_told_before_anything_is_fetched() {
    use Home::*;
    let doc = "https://docs.google.com/document/d/x/edit?usp=drivesdk";
    let office = "https://docs.google.com/document/d/x/edit?usp=drivesdk&rtpof=true&sd=true";
    for (home, title, place, wanted) in [
        (GoogleDrive, "Plan", doc, Some(Kind::GoogleDoc)),
        // A Google Doc may be called anything.
        (GoogleDrive, "Plan.pdf", doc, Some(Kind::GoogleDoc)),
        (GoogleDrive, "Plan.docx", office, Some(Kind::Word)),
        (GoogleDrive, "Plan", office, Some(Kind::Word)),
        (
            GoogleDrive,
            "a.md",
            "https://drive.google.com/file/d/x/view",
            Some(Kind::Markdown),
        ),
        (
            GoogleDrive,
            "Sums",
            "https://docs.google.com/spreadsheets/d/x",
            None,
        ),
        (
            GoogleDrive,
            "Talk",
            "https://docs.google.com/presentation/d/x",
            None,
        ),
        (
            OneDrive,
            "Plan.DOCX",
            "https://example.com/x",
            Some(Kind::Word),
        ),
        (OneDrive, "Plan.pdf", "https://example.com/x", None),
        // On this computer the title may be the document's own, so its place is asked.
        (
            Computer,
            "A plan. For what",
            "/home/a/plan.docx",
            Some(Kind::Word),
        ),
        (Computer, "x", "/home/a/notes.txt", Some(Kind::Text)),
        (Computer, "x", "/home/a/old.doc", None),
    ] {
        assert_eq!(
            kind_by_row(home, title, place).ok(),
            wanted,
            "{title} {place}"
        );
    }
    assert_eq!(kind_of("Plan", GOOGLE_DOC), Some(Kind::GoogleDoc));
    assert_eq!(kind_of("Plan", WORD), Some(Kind::Word));
    assert_eq!(kind_of("Plan.pdf", "application/pdf"), None);
}

#[test]
fn a_yes_is_one_account_s_and_a_grant_alone_is_not_enough() {
    let dir = tempfile::tempdir().unwrap();
    let key = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), key).unwrap();
    let on_disk = Target {
        home: Home::Computer,
        at: "/a.docx".into(),
        token_key: None,
    };
    assert!(allowed(&conn, &on_disk).unwrap());
    set_allowed(&conn, "Key::A", true).unwrap();
    let yes = || crate::calendar_editing::read_account_set(&conn, ALLOWED_KEY).unwrap();
    assert!(yes().contains("key::a") && !yes().contains("key::b"));
    set_allowed(&conn, "key::a", false).unwrap();
    assert_eq!(crate::db::get_setting(&conn, ALLOWED_KEY).unwrap(), None);
}
