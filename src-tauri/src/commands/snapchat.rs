// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing in Snapchat's data export: choose the file, see what is in it, tick what PM may keep.
//!
//! Choosing it writes nothing. Friends and chats are separate presses of the page's own, each for what the
//! person ticked, and no chat is ticked for them. A chat becomes a document, so what may read documents may
//! read it from then on, and the window says so before.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::shared::{require_people_main_window, try_resolve_zone};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::ingest::edit::{create_document, document_edit_text, save_document_text, DocumentWrite};
use crate::people::from_snapchat::{self, Known, Pick};
use crate::people::import::{ImportOptions, ImportResult};
use crate::snapchat::{self, Export, Upto};
use crate::{db, ingest, people, AppState};

/// Which conversations are in PM, and up to where: JSON, by Snapchat's name for each.
const CHATS_KEY: &str = "snapchat_chats";
/// A document is cut here, well under the most it can be saved with, so that the next export's messages fit.
const DOCUMENT_BYTES: usize = 1024 * 1024;
/// One chat at a time. What is in PM already is looked up before a document is written, so the same chat asked
/// for twice at once (a page that loads again sends its open call a second time) would become two documents.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize)]
pub struct FriendRow {
    pub name: String,
    pub username: String,
    pub known: Known,
}

#[derive(Clone, Serialize)]
pub struct ChatRow {
    pub name: String,
    pub messages: usize,
    /// Of them, the ones that aren't in PM. Fewer than `messages` when the chat was brought in before.
    pub fresh: usize,
    /// The first and the last day, `YYYY-MM-DD`.
    pub first: String,
    pub last: String,
}

/// What the window shows. The rows keep the export's order: the page names one by its place.
#[derive(Clone, Serialize)]
pub struct SnapchatPreview {
    pub preview_id: String,
    pub friends: Vec<FriendRow>,
    /// Deleted and blocked people and open requests, who are left out.
    pub others: usize,
    pub chats: Vec<ChatRow>,
    pub places: usize,
}

/// How far each conversation is in PM. One that can't be read counts as none, so nothing is lost: its chats
/// come in as new documents.
fn brought_in(conn: &Connection) -> Result<BTreeMap<String, Upto>> {
    let kept = db::get_setting(conn, CHATS_KEY)?;
    let all: BTreeMap<String, Upto> = kept
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    let mut there = BTreeMap::new();
    for (key, upto) in all {
        // A document the person deleted isn't in PM any more, so its chat can come in again.
        if document_of(conn, &upto.doc)?.is_some() {
            there.insert(key, upto);
        }
    }
    Ok(there)
}

fn document_of(conn: &Connection, source_id: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM documents WHERE source_id = ?1",
            [source_id],
            |r| r.get(0),
        )
        .optional()?)
}

fn preview(conn: &Connection, id: String, export: &Export) -> Result<SnapchatPreview> {
    let known = from_snapchat::look(conn, &export.friends)?;
    let zone = try_resolve_zone(conn)?;
    let day = |m: Option<&snapchat::Message>| {
        m.map(|m| m.at.with_timezone(&zone).format("%Y-%m-%d").to_string())
            .unwrap_or_default()
    };
    let there = brought_in(conn)?;
    Ok(SnapchatPreview {
        preview_id: id,
        friends: export
            .friends
            .iter()
            .zip(known)
            .map(|(f, known)| FriendRow {
                name: f.name.clone(),
                username: f.username.clone(),
                known,
            })
            .collect(),
        others: export.others,
        chats: export
            .chats
            .iter()
            .map(|c| ChatRow {
                name: c.name.clone(),
                messages: c.messages.len(),
                fresh: c.after(there.get(&c.key)).len(),
                first: day(c.messages.first()),
                last: day(c.messages.last()),
            })
            .collect(),
        places: export.places,
    })
}

/// Choose the export's zip files and read what is in them, writing nothing. PM opens the picker, so no path
/// passes through the page. `None` when it was closed without a choice.
#[tauri::command]
pub async fn pick_snapchat_export(
    window: tauri::Window,
    app: AppHandle,
) -> Result<Option<SnapchatPreview>> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    let app2 = app.clone();
    // Not `spawn_blocking_result`: the picker answers an `Option`, as the vCard one does.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title(crate::app_language::say(
                "Choose the zip files from Snapchat",
            ))
            .add_filter("Snapchat", &["zip", "json"])
            .blocking_pick_files()
    })
    .await
    .map_err(|_| Error::Other("The file dialog didn't open.".into()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let paths = picked
        .into_iter()
        .map(|p| {
            p.into_path()
                .map_err(|_| Error::Other("PM couldn't read the chosen file's place.".into()))
        })
        .collect::<Result<Vec<_>>>()?;
    spawn_blocking_result("Snapchat export", move || {
        let export = Arc::new(snapchat::read(&paths)?);
        let state = app.state::<AppState>();
        // The epoch is read under the guard, so a store that changes afterwards makes the export stale.
        let conn = state.conn()?;
        let mut shown = preview(&conn, String::new(), &export)?;
        shown.preview_id = state
            .snapchat
            .lock()
            .map_err(|_| Error::Other("PM couldn't hold that file.".into()))?
            .put(state.store_epoch(), export, Instant::now());
        Ok(Some(shown))
    })
    .await
}

fn held(state: &AppState, id: &str) -> Result<Arc<Export>> {
    state
        .snapchat
        .lock()
        .map_err(|_| Error::Other(snapchat::STALE.into()))?
        .get(id, state.store_epoch(), Instant::now())
}

/// Bring in the ticked friends, as one step: new people, or the Snapchat name put with a contact.
#[tauri::command]
pub async fn add_snapchat_friends(
    window: tauri::Window,
    app: AppHandle,
    preview_id: String,
    picks: Vec<Pick>,
    options: ImportOptions,
) -> Result<ImportResult> {
    require_people_main_window(&window)?;
    let app2 = app.clone();
    let done = spawn_blocking_result("Snapchat friends", move || {
        let state = app2.state::<AppState>();
        // The contacts sync leaves the store to an import while it is written.
        let _importing = state.contacts_sync.importing();
        let conn = state.conn()?;
        let export = held(&state, &preview_id)?;
        let mut done = from_snapchat::add(&conn, &export.friends, &picks, &options)?;
        // A courtesy, as after a vCard import: failing to count it is no failure of the import.
        if let Ok(input) = people::dupes::load(&conn) {
            let (paired, _) = people::import::paired_split(&input);
            done.review = people::import::review_in(&paired, &done.touched);
        }
        Ok(done)
    })
    .await?;
    people::announce_changed(&app);
    Ok(done)
}

/// What became of one chat.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatDone {
    Added,
    /// Its new messages were put at the end of the document it is in.
    Continued,
    NothingNew,
}

/// Bring in one chat as a document (the page asks for one after the other, so it can say how far it is and
/// stop). One that is in PM already gets its new messages at the end, whatever the person changed above.
#[tauri::command]
pub async fn add_snapchat_chat(
    window: tauri::Window,
    app: AppHandle,
    preview_id: String,
    n: usize,
) -> Result<ChatDone> {
    require_people_main_window(&window)?;
    spawn_blocking_result("Snapchat chat", move || {
        let state = app.state::<AppState>();
        let export = held(&state, &preview_id)?;
        add_chat(&state, &export, n, &mut App(&app))
    })
    .await
}

/// What writes a chat's documents: PM's own editor code, or a stand-in in the tests, which have no engine.
trait Writer {
    /// A new document. Answers its lasting name, `documents.source_id`.
    fn create(&mut self, title: &str, text: &str) -> Result<String>;
    /// Put `more` at the end of a document. False when that would make it too long, or it can't be edited.
    fn append(&mut self, id: i64, more: &str) -> Result<bool>;
}

struct App<'a>(&'a AppHandle);

impl App<'_> {
    /// What the person is told of a document that was written, or the refusal as an error in its own words.
    fn landed(&self, write: DocumentWrite) -> Result<Option<String>> {
        let document = match write {
            DocumentWrite::Saved { document, .. } => document,
            DocumentWrite::Refused { message, .. } => return Err(Error::Other(message)),
        };
        if !document.reviewed {
            let _ = self.0.emit(ingest::DOCUMENT_LANDED, &document);
        }
        crate::duplicates::note_arrival(&self.0.state::<AppState>(), document.id);
        Ok(document.source_id)
    }
}

impl Writer for App<'_> {
    fn create(&mut self, title: &str, text: &str) -> Result<String> {
        let write = create_document(&self.0.state::<AppState>(), title, "", text, None)?;
        self.landed(write)?
            .ok_or_else(|| Error::Other("PM couldn't keep that chat.".into()))
    }

    fn append(&mut self, id: i64, more: &str) -> Result<bool> {
        let state = self.0.state::<AppState>();
        let now = document_edit_text(&state, id)?;
        let (Some(body), Some(base)) = (now.body, now.base_hash) else {
            return Ok(false);
        };
        if body.len() + more.len() > DOCUMENT_BYTES + DOCUMENT_BYTES / 2 {
            return Ok(false);
        }
        let text = format!("{}\n{more}", body.trim_end());
        self.landed(save_document_text(&state, id, &base, &text, None)?)?;
        Ok(true)
    }
}

fn add_chat(
    state: &AppState,
    export: &Export,
    n: usize,
    writer: &mut impl Writer,
) -> Result<ChatDone> {
    let chat = export
        .chats
        .get(n)
        .ok_or_else(|| Error::Other(snapchat::STALE.into()))?;
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let (zone, there) = {
        let conn = state.conn()?;
        let there = match brought_in(&conn)?.remove(&chat.key) {
            Some(upto) => document_of(&conn, &upto.doc)?.map(|id| (upto, id)),
            None => None,
        };
        (try_resolve_zone(&conn)?, there)
    };
    let fresh = chat.after(there.as_ref().map(|(upto, _)| upto));
    if fresh.is_empty() {
        return Ok(ChatDone::NothingNew);
    }
    let names: HashMap<String, String> = export
        .friends
        .iter()
        .map(|f| (f.username.clone(), f.name.clone()))
        .collect();
    let words = |part: &[snapchat::Message], after| snapchat::markdown(part, &names, zone, after);

    let mut done = chat.messages.len() - fresh.len();
    if let Some((upto, id)) = there {
        let before = chat.messages[..done].last().map(|m| m.at);
        if writer.append(id, &words(fresh, before))? {
            remember(state, &chat.key, chat.upto(upto.doc, chat.messages.len()))?;
            return Ok(ChatDone::Continued);
        }
    }
    let parts = snapchat::pieces(fresh, |part| words(part, None).len(), DOCUMENT_BYTES);
    for (at, part) in parts.iter().enumerate() {
        let title = match parts.len() {
            1 => snapchat::title(chat),
            _ => format!("{} ({})", snapchat::title(chat), at + 1),
        };
        let text = format!("{}{}", snapchat::intro(), words(part, None));
        let doc = writer.create(&title, &text)?;
        done += part.len();
        // After each: if the next one fails, a second try carries on from here.
        remember(state, &chat.key, chat.upto(doc, done))?;
    }
    Ok(ChatDone::Added)
}

fn remember(state: &AppState, key: &str, upto: Upto) -> Result<()> {
    let conn = state.conn()?;
    let mut all = brought_in(&conn)?;
    all.insert(key.to_string(), upto);
    let text = serde_json::to_string(&all)
        .map_err(|_| Error::Other("PM couldn't write down how far that chat is.".into()))?;
    db::set_setting(&conn, CHATS_KEY, &text)
}

/// Forget the export: its window is closed. Nothing is written.
#[tauri::command]
pub fn discard_snapchat_export(
    window: tauri::Window,
    state: State<'_, AppState>,
    preview_id: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    if let Ok(mut held) = state.snapchat.lock() {
        held.finish(&preview_id);
    }
    Ok(())
}

#[cfg(test)]
#[path = "snapchat_tests.rs"]
mod tests;
