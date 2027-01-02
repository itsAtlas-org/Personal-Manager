// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Links from the web that the person shared into PM on the phone (#1691). The phone keeps each until the
//! computer says what became of it. There it is saved as any link is (`commands/saved_links.rs`), a document
//! under "To review". It goes one way, and the phone says a link again on every connection until it is saved.
//!
//! Both sides keep them as rows of `settings`, one for each link.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::{params, Connection};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::db;
use crate::error::{Error, Result};
use crate::AppState;

/// What `Hello::takes` calls it.
pub(super) const KIND: &str = "web_link";
/// On the phone.
const OUT: &str = "link_out.";
/// On the computer.
const IN: &str = "link_in.";
/// As long as `saved_links` takes them.
const MOST_URL: usize = 2000;
const MOST_TITLE: usize = 200;
const MOST_NOTE: usize = 10_000;
/// The most that wait here at once.
const MOST: usize = 500;
/// How long the computer knows a link it saved, so that one that is said again isn't saved again.
const KNOWN: i64 = 90 * 24 * 60 * 60;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct WebLink {
    pub id: String,
    pub url: String,
    /// What the other app said it is called.
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub note: String,
    /// Unix seconds.
    pub at: i64,
}

/// What became of one on the computer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Filed {
    pub id: String,
    /// The document's.
    #[serde(default)]
    pub title: String,
    /// Why it couldn't be saved. The phone keeps it then, and says it again next time.
    #[serde(default)]
    pub trouble: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Row {
    #[serde(flatten)]
    pub link: WebLink,
    pub filed: Option<Filed>,
}

impl Row {
    pub fn is_saved(&self) -> bool {
        self.filed.as_ref().is_some_and(|f| f.trouble.is_none())
    }
}

/// What was said of them on this connection.
#[derive(Debug, Default)]
pub(super) struct Said(BTreeSet<String>);

fn rows<T: DeserializeOwned>(conn: &Connection, of: &str) -> Result<Vec<T>> {
    let all: Vec<String> = conn
        .prepare("SELECT value FROM settings WHERE substr(key, 1, ?2) = ?1")?
        .query_map(params![of, i64::try_from(of.len()).unwrap_or(0)], |r| {
            r.get(0)
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(all
        .iter()
        .filter_map(|row| serde_json::from_str(row).ok())
        .collect())
}

fn row(conn: &Connection, of: &str, id: &str) -> Result<Option<Row>> {
    let row = db::get_setting(conn, &format!("{of}{id}"))?;
    Ok(row.and_then(|row| serde_json::from_str(&row).ok()))
}

fn write(conn: &Connection, of: &str, row: &Row) -> Result<()> {
    let text = serde_json::to_string(row)
        .map_err(|e| Error::Other(format!("can't be written down: {e}")))?;
    db::set_setting(conn, &format!("{of}{}", row.link.id), &text)
}

fn cut(text: &str, most: usize) -> String {
    text.trim().chars().take(most).collect()
}

/// All the phone has, the newest first.
#[cfg_attr(not(any(mobile, test)), allow(dead_code))]
pub(crate) fn all(conn: &Connection) -> Result<Vec<Row>> {
    let mut all: Vec<Row> = rows(conn, OUT)?;
    all.sort_by(|a, b| (b.link.at, &b.link.id).cmp(&(a.link.at, &a.link.id)));
    Ok(all)
}

/// Keep a link on the phone. The same one again puts its note with the first, or goes once more with the new
/// note if the computer has it already.
#[cfg_attr(not(any(mobile, test)), allow(dead_code))]
pub(crate) fn keep(conn: &Connection, url: &str, title: &str, note: &str, now: i64) -> Result<Row> {
    let there = all(conn)?;
    let note = cut(note, MOST_NOTE);
    let same = there.iter().find(|row| row.link.url == url);
    let mut link = WebLink {
        id: uuid::Uuid::new_v4().simple().to_string(),
        url: cut(url, MOST_URL),
        title: cut(title, MOST_TITLE),
        note,
        at: now,
    };
    match same {
        Some(old) if old.is_saved() && link.note.is_empty() => return Ok(old.clone()),
        Some(old) => {
            if link.title.is_empty() {
                link.title = old.link.title.clone();
            }
            if !old.is_saved() && !old.link.note.is_empty() {
                let both = format!("{}\n\n{}", old.link.note, link.note);
                link.note = cut(&both, MOST_NOTE);
            }
            forget(conn, &old.link.id)?;
        }
        None if there.iter().filter(|row| !row.is_saved()).count() >= MOST => {
            return Err(Error::Other(
                "Too many links are waiting for your computer.".into(),
            ));
        }
        None => {}
    }
    let row = Row { link, filed: None };
    write(conn, OUT, &row)?;
    Ok(row)
}

/// Take one off the phone's list. The computer keeps what it has.
#[cfg_attr(not(any(mobile, test)), allow(dead_code))]
pub(crate) fn forget(conn: &Connection, id: &str) -> Result<()> {
    db::delete_setting(conn, &format!("{OUT}{id}"))
}

/// What the computer has goes from a phone that is removed there ([`super::leave`]).
pub(super) fn give_back(conn: &Connection) -> Result<()> {
    for row in rows::<Row>(conn, OUT)?.iter().filter(|r| r.is_saved()) {
        forget(conn, &row.link.id)?;
    }
    Ok(())
}

/// The phone: what the computer hasn't saved and wasn't told on this connection.
pub(super) fn to_say(conn: &Connection, said: &mut Said) -> Result<Vec<WebLink>> {
    let mut all = all(conn)?;
    all.retain(|row| !row.is_saved() && said.0.insert(row.link.id.clone()));
    Ok(all.into_iter().rev().map(|row| row.link).collect())
}

/// The computer: take one in, to be saved by [`save_all`]. False when it is saved or about to be.
pub(super) fn take(conn: &Connection, said: &mut Said, link: WebLink, now: i64) -> Result<bool> {
    let plain = link.id.len() <= 64 && link.id.bytes().all(|b| b.is_ascii_alphanumeric());
    if !plain || link.id.is_empty() {
        return Ok(false);
    }
    said.0.remove(&link.id);
    if let Some(there) = row(conn, IN, &link.id)? {
        if there.filed.is_none() || there.is_saved() {
            return Ok(there.filed.is_none());
        }
    }
    let there: Vec<Row> = rows(conn, IN)?;
    for old in &there {
        if old.is_saved() && old.link.at < now - KNOWN {
            db::delete_setting(conn, &format!("{IN}{}", old.link.id))?;
        }
    }
    if there.iter().filter(|row| !row.is_saved()).count() >= MOST {
        return Ok(false);
    }
    let link = WebLink {
        url: cut(&link.url, MOST_URL),
        title: cut(&link.title, MOST_TITLE),
        note: cut(&link.note, MOST_NOTE),
        // Counted here, whatever the phone's clock says.
        at: now,
        ..link
    };
    write(conn, IN, &Row { link, filed: None })?;
    Ok(true)
}

/// The computer: whether any wait to be saved.
pub(super) fn waits(conn: &Connection) -> Result<bool> {
    Ok(rows::<Row>(conn, IN)?.iter().any(|r| r.filed.is_none()))
}

/// The computer: what became of them, each told once on a connection.
pub(super) fn to_tell(conn: &Connection, said: &mut Said) -> Result<Vec<Filed>> {
    let filed = rows::<Row>(conn, IN)?.into_iter().filter_map(|r| r.filed);
    Ok(filed.filter(|f| said.0.insert(f.id.clone())).collect())
}

/// The phone: hear what became of one.
pub(super) fn hear(conn: &Connection, filed: Filed) -> Result<bool> {
    let Some(mut row) = row(conn, OUT, &filed.id)? else {
        return Ok(false);
    };
    if row.filed.as_ref() == Some(&filed) {
        return Ok(false);
    }
    if !filed.title.is_empty() {
        row.link.title = cut(&filed.title, MOST_TITLE);
    }
    row.filed = Some(filed);
    write(conn, OUT, &row)?;
    Ok(true)
}

/// The computer: what was saved, or why it wasn't.
pub(super) fn done(
    conn: &Connection,
    id: &str,
    title: &str,
    trouble: Option<String>,
) -> Result<()> {
    let Some(mut row) = row(conn, IN, id)? else {
        return Ok(());
    };
    row.filed = Some(Filed {
        id: id.to_owned(),
        title: title.to_owned(),
        trouble,
    });
    // It is in the document now.
    if row.is_saved() {
        row.link.note.clear();
    }
    write(conn, IN, &row)
}

/// One round at a time.
static SAVING: AtomicBool = AtomicBool::new(false);

/// The computer: save what waits, in the background. Never while holding the DB guard.
pub(super) fn save_all(app: &AppHandle) {
    if SAVING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = save_each(&app).await {
            eprintln!("[link] a shared link: {e}");
        }
        SAVING.store(false, Ordering::SeqCst);
    });
}

async fn save_each(app: &AppHandle) -> Result<()> {
    loop {
        let waiting: Vec<Row> = {
            let state = app.state::<AppState>();
            let conn = state.conn()?;
            rows(&conn, IN)?
        };
        let next = waiting
            .into_iter()
            .filter(|row| row.filed.is_none())
            .min_by_key(|row| row.link.at);
        let Some(Row { link, .. }) = next else {
            return Ok(());
        };
        let saved = crate::commands::save_shared_link(app, &link.url, &link.title, &link.note);
        let (title, trouble) = match saved.await {
            Ok(saved) => (saved.title, None),
            Err(e) => (String::new(), Some(e.to_string())),
        };
        done(&*app.state::<AppState>().conn()?, &link.id, &title, trouble)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap();
        (dir, conn)
    }

    const PAGE: &str = "https://example.org/boats";

    #[test]
    fn a_link_is_said_until_the_computer_has_saved_it_and_saved_there_once() {
        let ((_a, phone), (_b, computer)) = (store(), store());
        let (mut said, mut told) = (Said::default(), Said::default());
        let id = keep(&phone, PAGE, "Boats", "For June", 10).unwrap().link.id;
        let [link] = to_say(&phone, &mut said).unwrap().try_into().unwrap();
        assert!(to_say(&phone, &mut said).unwrap().is_empty());
        assert!(take(&computer, &mut told, link.clone(), 20).unwrap());
        assert!(waits(&computer).unwrap());
        assert!(to_tell(&computer, &mut told).unwrap().is_empty());

        // The computer couldn't, and says why. On the next connection it is tried again.
        done(&computer, &id, "", Some("The disk is full.".into())).unwrap();
        let [no] = to_tell(&computer, &mut told).unwrap().try_into().unwrap();
        assert!(hear(&phone, no).unwrap());
        assert!(!all(&phone).unwrap()[0].is_saved());
        let [link] = to_say(&phone, &mut Said::default())
            .unwrap()
            .try_into()
            .unwrap();
        assert!(take(&computer, &mut told, link.clone(), 30).unwrap());
        done(&computer, &id, "All about boats", None).unwrap();

        // Its answer was lost: the phone says it once more, and it isn't saved a second time.
        to_tell(&computer, &mut told).unwrap();
        assert!(!take(&computer, &mut told, link, 40).unwrap());
        assert!(!waits(&computer).unwrap());
        let [yes] = to_tell(&computer, &mut told).unwrap().try_into().unwrap();
        assert!(hear(&phone, yes.clone()).unwrap());
        assert!(!hear(&phone, yes).unwrap());
        let [row] = all(&phone).unwrap().try_into().unwrap();
        assert!(row.is_saved() && row.link.title == "All about boats");
        assert!(to_say(&phone, &mut Said::default()).unwrap().is_empty());

        give_back(&phone).unwrap();
        assert!(all(&phone).unwrap().is_empty());
    }

    #[test]
    fn the_same_link_again_keeps_every_note() {
        let (_a, phone) = store();
        keep(&phone, PAGE, "Boats", "For June", 10).unwrap();
        let both = keep(&phone, PAGE, "", "Ask Ada", 20).unwrap();
        assert_eq!(
            (both.link.note.as_str(), both.link.title.as_str()),
            ("For June\n\nAsk Ada", "Boats")
        );
        let filed = Filed {
            id: both.link.id.clone(),
            title: String::new(),
            trouble: None,
        };
        hear(&phone, filed).unwrap();
        // Saved there: without a note there is nothing to say, with one it goes again.
        assert!(keep(&phone, PAGE, "", "", 30).unwrap().is_saved());
        let more = keep(&phone, PAGE, "", "It floats", 40).unwrap();
        assert_eq!(
            (more.is_saved(), more.link.note.as_str()),
            (false, "It floats")
        );
        assert_eq!(all(&phone).unwrap().len(), 1);
    }

    #[test]
    fn a_strange_id_is_not_taken() {
        let (_a, computer) = store();
        for id in ["", "../x", "a%b"] {
            let link = WebLink {
                id: id.into(),
                url: PAGE.into(),
                title: String::new(),
                note: String::new(),
                at: 1,
            };
            assert!(!take(&computer, &mut Said::default(), link, 1).unwrap());
        }
    }
}
