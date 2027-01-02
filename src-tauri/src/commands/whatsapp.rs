// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing in chats that were exported by hand from WhatsApp (`crate::whatsapp`): choose the files, see what
//! is in them, tick what PM may keep.
//!
//! Choosing writes nothing, and no chat is ticked for the person. A chat becomes a document that waits under To
//! review, so what may read documents may read it from then on, and the window says so before.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use chrono::NaiveDate;
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use super::chat_documents::{document_of, App, ChatDone, Writer, DOCUMENT_BYTES};
use super::shared::{require_people_main_window, try_resolve_zone};
use crate::app_language::say_with;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::held_export::STALE;
use crate::people::{self, from_chat};
use crate::whatsapp::{self, Chat, Export, Kept, Message, Order, Place};
use crate::written_by::WrittenBy;
use crate::{chat_documents, db, AppState};

/// Which chats are in PM, and up to where: JSON, a list of [`Kept`].
const CHATS_KEY: &str = "whatsapp_chats";
/// One chat at a time, for the reason `commands/snapchat.rs` has one: what is there is looked up before a
/// document is written.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

/// How a chat stands to what is in PM.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Standing {
    New,
    /// It goes on where the one in PM ends, or is in PM already.
    GoesOn,
    /// It goes on, but it begins later than the one in PM ends.
    AfterAGap,
}

/// One way to read a chat's dates, and what the chat is by it.
#[derive(Clone, Serialize)]
pub struct Reading {
    pub order: Order,
    /// The first and the last day, `YYYY-MM-DD`.
    pub first: String,
    pub last: String,
    /// How many of its messages aren't in PM.
    pub fresh: usize,
    pub standing: Standing,
}

/// Somebody in a chat who may be a contact.
#[derive(Clone, Serialize)]
pub struct ChatPerson {
    /// Their place among the chat's people.
    pub n: usize,
    /// What the chat calls them: a name, or a number.
    pub shown: String,
    pub who: from_chat::Maybe,
}

#[derive(Clone, Serialize)]
pub struct WhatsappChat {
    pub name: String,
    pub group: bool,
    pub messages: usize,
    /// Of them, the ones with a picture or another file, which stays out.
    pub with_files: usize,
    /// Two when nothing in the file says whether the day or the month comes first: then the person does.
    pub readings: Vec<Reading>,
    pub people: Vec<ChatPerson>,
}

/// What the window shows. The page names a chat by its place.
#[derive(Clone, Serialize)]
pub struct WhatsappPreview {
    pub preview_id: String,
    pub chats: Vec<WhatsappChat>,
    /// Chosen files with no chat in them.
    pub others: usize,
}

/// How far each chat is in PM. What can't be read counts as none, so nothing is lost: a chat comes in as a new
/// document.
fn brought_in(conn: &Connection) -> Result<Vec<Kept>> {
    let kept = db::get_setting(conn, CHATS_KEY)?;
    let all: Vec<Kept> = kept
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    let mut there = Vec::new();
    for kept in all {
        // A document the person deleted isn't in PM any more, so its chat can come in again.
        if document_of(conn, &kept.doc)?.is_some() {
            there.push(kept);
        }
    }
    Ok(there)
}

/// What of a chat isn't in PM, and how it stands to what is.
fn fresh(chat: &Chat, place: Option<Place>) -> (&[Message], Standing) {
    match place {
        None => (&chat.messages, Standing::New),
        Some(Place::Known(n)) => (&chat.messages[n..], Standing::GoesOn),
        Some(Place::AfterAGap) => (&chat.messages, Standing::AfterAGap),
    }
}

fn iso(day: NaiveDate) -> String {
    day.format("%Y-%m-%d").to_string()
}

fn preview(conn: &Connection, id: String, export: &Export) -> Result<WhatsappPreview> {
    let there = brought_in(conn)?;
    let mut chats = Vec::with_capacity(export.chats.len());
    for chat in &export.chats {
        let readings = chat.orders.iter().filter_map(|&order| {
            let (first, last) = chat.days(&chat.messages, order)?;
            let place = whatsapp::place(chat, order, &there).map(|(_, p)| p);
            let (fresh, standing) = fresh(chat, place);
            Some(Reading {
                order,
                first: iso(first),
                last: iso(last),
                fresh: fresh.len(),
                standing,
            })
        });
        let known = from_chat::look(conn, &chat.names)?;
        chats.push(WhatsappChat {
            name: chat.name.clone(),
            group: chat.is_group(),
            messages: chat.messages.len(),
            with_files: chat.with_files(),
            readings: readings.collect(),
            people: known
                .into_iter()
                .zip(&chat.names)
                .enumerate()
                .filter_map(|(n, (who, shown))| {
                    Some(ChatPerson {
                        n,
                        shown: shown.clone(),
                        who: who?,
                    })
                })
                .collect(),
        });
    }
    Ok(WhatsappPreview {
        preview_id: id,
        chats,
        others: export.others,
    })
}

/// Choose exported chats and read what is in them, writing nothing. PM opens the picker, so no path passes
/// through the page. `None` when it was closed without a choice.
#[tauri::command]
pub async fn pick_whatsapp_chats(
    window: tauri::Window,
    app: AppHandle,
) -> Result<Option<WhatsappPreview>> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    let app2 = app.clone();
    // Not `spawn_blocking_result`: the picker answers an `Option`.
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title(crate::app_language::say(
                "Choose the chats you exported from WhatsApp",
            ))
            .add_filter("WhatsApp", &["zip", "txt"])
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
    spawn_blocking_result("WhatsApp chats", move || {
        let state = app.state::<AppState>();
        let zone = try_resolve_zone(&*state.conn()?)?;
        let today = chrono::Utc::now().with_timezone(&zone).date_naive();
        let export = Arc::new(whatsapp::read(&paths, today)?);
        // The epoch is read under the guard, so a store that changes afterwards makes the export stale.
        let conn = state.conn()?;
        let mut shown = preview(&conn, String::new(), &export)?;
        shown.preview_id = state
            .whatsapp
            .lock()
            .map_err(|_| Error::Other("PM couldn't hold that file.".into()))?
            .put(state.store_epoch(), export, Instant::now());
        Ok(Some(shown))
    })
    .await
}

/// Bring in one chat as a document (the page asks for one after the other, so it can say how far it is and
/// stop), or put its new messages at the end of the one it is in. `people` are the ones in it, by their place,
/// whom the person said to be the contact that was offered.
#[tauri::command]
pub async fn add_whatsapp_chat(
    window: tauri::Window,
    app: AppHandle,
    preview_id: String,
    n: usize,
    order: Order,
    people: Vec<usize>,
) -> Result<ChatDone> {
    require_people_main_window(&window)?;
    let linked = !people.is_empty();
    let app2 = app.clone();
    let done = spawn_blocking_result("WhatsApp chat", move || {
        let state = app2.state::<AppState>();
        let export = state
            .whatsapp
            .lock()
            .map_err(|_| Error::Other(STALE.into()))?
            .get(&preview_id, state.store_epoch(), Instant::now())?;
        let chat = export
            .chats
            .get(n)
            .filter(|chat| chat.orders.contains(&order))
            .ok_or_else(|| Error::Other(STALE.into()))?;
        add_chat(
            &state,
            chat,
            order,
            &people,
            &mut App(&app2, WrittenBy::NotKnown),
        )
    })
    .await?;
    if linked && done != ChatDone::NothingNew {
        people::announce_changed(&app);
    }
    Ok(done)
}

fn add_chat(
    state: &AppState,
    chat: &Chat,
    order: Order,
    people: &[usize],
    writer: &mut impl Writer,
) -> Result<ChatDone> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let (there, known) = {
        let conn = state.conn()?;
        let all = brought_in(&conn)?;
        let there = match whatsapp::place(chat, order, &all) {
            Some((n, place)) => {
                document_of(&conn, &all[n].doc)?.map(|id| (all[n].clone(), id, place))
            }
            None => None,
        };
        // Only whom PM offered: the page sends places, never a contact.
        let known: Vec<(usize, from_chat::Maybe)> = from_chat::look(&conn, &chat.names)?
            .into_iter()
            .enumerate()
            .filter(|(n, _)| people.contains(n))
            .filter_map(|(n, who)| Some((n, who?)))
            .collect();
        (there, known)
    };
    let (new, standing) = fresh(chat, there.as_ref().map(|(.., place)| *place));
    let Some((first, last)) = chat.days(new, order) else {
        return Ok(ChatDone::NothingNew);
    };
    let names: Vec<(usize, String)> = known.iter().map(|(n, w)| (*n, w.name.clone())).collect();
    let words = |part: &[Message], after: Option<NaiveDate>| {
        chat_documents::markdown(chat.said(part, order, &names), after)
    };
    let before = there.as_ref().map(|(kept, ..)| kept);
    let mut done = chat.messages.len() - new.len();

    let mut how = ChatDone::Added;
    if let Some((kept, id, _)) = &there {
        let more = match standing {
            Standing::AfterAGap => {
                format!("{}{}", whatsapp::gap(kept.ended(), first), words(new, None))
            }
            _ => {
                let day = chat.days(&chat.messages[..done], order).map(|(_, day)| day);
                words(new, day)
            }
        };
        if writer.append(*id, &more)? {
            let all = chat.messages.len();
            let now = chat.kept(kept.doc.clone(), order, all, before);
            remember(state, Some(&kept.doc), now)?;
            how = ChatDone::Continued;
        }
    }
    if how == ChatDone::Added {
        let mut was = before.map(|kept| kept.doc.clone());
        let parts = chat_documents::pieces(new, |part| words(part, None).len(), DOCUMENT_BYTES);
        for (at, part) in parts.iter().enumerate() {
            let title = match parts.len() {
                1 => chat.title(),
                _ => format!("{} ({})", chat.title(), at + 1),
            };
            let text = format!("{}{}", whatsapp::intro(), words(part, None));
            let doc = writer.create(&title, &text)?;
            done += part.len();
            // After each: if the next one fails, a second try carries on from here.
            remember(
                state,
                was.as_deref(),
                chat.kept(doc.clone(), order, done, before),
            )?;
            was = Some(doc);
        }
    }
    let note = say_with(
        "{title}, {from} to {to}. Messages: {n}.",
        &[
            ("title", &chat.title()),
            ("from", &first.format("%d-%m-%Y").to_string()),
            ("to", &last.format("%d-%m-%Y").to_string()),
            ("n", &new.len().to_string()),
        ],
    );
    let ids: Vec<i64> = known.iter().map(|(_, who)| who.id).collect();
    // The chat is in PM whatever becomes of this, so it is no failure of the import.
    if from_chat::on_timelines(&*state.conn()?, &ids, &iso(last), note).is_err() {
        eprintln!("whatsapp: a chat couldn't be put on the timelines it was meant for");
    }
    Ok(how)
}

/// Write down how far a chat is, in place of what was known of it by the document it was in (`was`).
fn remember(state: &AppState, was: Option<&str>, kept: Kept) -> Result<()> {
    let conn = state.conn()?;
    let mut all = brought_in(&conn)?;
    all.retain(|k| k.doc != kept.doc && Some(k.doc.as_str()) != was);
    all.push(kept);
    let text = serde_json::to_string(&all)
        .map_err(|_| Error::Other("PM couldn't write down how far that chat is.".into()))?;
    db::set_setting(&conn, CHATS_KEY, &text)
}

/// Forget the chosen chats: their window is closed. Nothing is written.
#[tauri::command]
pub fn discard_whatsapp_chats(
    window: tauri::Window,
    state: State<'_, AppState>,
    preview_id: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    if let Ok(mut held) = state.whatsapp.lock() {
        held.finish(&preview_id);
    }
    Ok(())
}

#[cfg(test)]
#[path = "whatsapp_tests.rs"]
mod tests;
