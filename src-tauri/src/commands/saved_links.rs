// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Save a link from the web as a document (`saved_links/`, #1691). First PM looks what the link is, when the
//! person presses the button, and then the person reads it and saves it. Saving asks the web nothing, so a link
//! that was shared from somewhere else, or saved without a connection, goes the same way.

use std::sync::{Mutex, PoisonError};

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::chat_documents::{document_of, App, Writer};
use super::shared::{main_window_ok, try_resolve_zone};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::mods::netfetch::SystemHops;
use crate::saved_links::link::{self, Link, NotALink, Site};
use crate::saved_links::look::{look, Looked};
use crate::saved_links::{self, CameFrom};
use crate::written_by::WrittenBy;
use crate::AppState;

/// Two presses, or a press and a share, never save one link twice.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn on_the_main_window(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        return Ok(());
    }
    Err(Error::Other(
        "Links can only be saved from PM's main window.".into(),
    ))
}

fn link_in(text: &str) -> Result<Link> {
    link::find(text).map_err(|why| {
        let words = match why {
            NotALink::NoneThere => "There is no link in that. It should begin with https://.",
            NotALink::Private => {
                "That link only works on your own computer or network, so PM doesn't save it."
            }
        };
        Error::Other(words.into())
    })
}

/// A document that has the link already.
#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub struct HasIt {
    pub document_id: i64,
    pub title: String,
}

/// What PM found out about a link.
#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub struct ReadLink {
    /// The link as it will be kept.
    pub url: String,
    pub site: Site,
    #[serde(flatten)]
    pub looked: Looked,
    pub saved: Option<HasIt>,
}

fn has_it(conn: &Connection, url: &str) -> Result<Option<HasIt>> {
    Ok(saved_links::saved(conn, url)?.map(|there| HasIt {
        document_id: there.id,
        title: there.title,
    }))
}

/// Find the link in `text` and, if `ask`, ask its site what it is, unless it is in PM already.
#[tauri::command]
pub async fn read_link(
    window: tauri::Window,
    app: AppHandle,
    text: String,
    ask: bool,
) -> Result<ReadLink> {
    on_the_main_window(&window)?;
    let found = link_in(&text)?;
    let state = app.state::<AppState>();
    let saved = has_it(&*state.conn()?, &found.url)?;
    if saved.is_some() || !ask {
        return Ok(ReadLink {
            url: found.url,
            site: found.site,
            looked: Looked::default(),
            saved,
        });
    }
    let (found, looked) = look(&SystemHops::new(), found).await;
    // A short link may have led to one that is saved.
    let saved = has_it(&*state.conn()?, &found.url)?;
    Ok(ReadLink {
        url: found.url,
        site: found.site,
        looked,
        saved,
    })
}

/// What was read and written on the page, or came with a link from somewhere else.
#[derive(serde::Deserialize)]
pub struct LinkToSave {
    /// The link, or words with a link in them.
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub text: String,
    pub from: CameFrom,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkDone {
    Saved,
    /// It was in PM already, and the note is at the end of its document now.
    NoteAdded,
    AlreadyThere,
}

#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub struct SavedLink {
    pub document_id: i64,
    pub title: String,
    pub done: LinkDone,
}

/// Save a link as a document, which is then filed as any other that arrives.
#[tauri::command]
pub async fn save_link(
    window: tauri::Window,
    app: AppHandle,
    link: LinkToSave,
) -> Result<SavedLink> {
    on_the_main_window(&window)?;
    spawn_blocking_result("saved link", move || {
        // The page's words and the channel's name are theirs, so the document isn't taken for the person's.
        let mut writer = App(&app, WrittenBy::SomebodyElse);
        save(&app.state::<AppState>(), &link, &mut writer)
    })
    .await
}

/// Save a link that was shared on the linked phone (`linked/handed.rs`). The person pressed "Save" there, so PM
/// asks the site here what it is, as it does for a link that is pasted.
pub(crate) async fn save_shared_link(
    app: &AppHandle,
    url: &str,
    title: &str,
    note: &str,
) -> Result<SavedLink> {
    let mut link = link_in(url)?;
    let saved = has_it(&*app.state::<AppState>().conn()?, &link.url)?;
    let mut looked = Looked::default();
    if saved.is_none() {
        (link, looked) = look(&SystemHops::new(), link).await;
    }
    let link = LinkToSave {
        url: link.url,
        title: looked.title.unwrap_or_else(|| title.to_owned()),
        by: looked.by.unwrap_or_default(),
        note: note.to_owned(),
        text: looked.text.unwrap_or_default(),
        from: CameFrom::Share,
    };
    let app = app.clone();
    spawn_blocking_result("shared link", move || {
        let mut writer = App(&app, WrittenBy::SomebodyElse);
        save(&app.state::<AppState>(), &link, &mut writer)
    })
    .await
}

fn save(state: &AppState, asked: &LinkToSave, writer: &mut impl Writer) -> Result<SavedLink> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let link = link_in(&asked.url)?;
    let now = chrono::Utc::now();
    let (there, day) = {
        let conn = state.conn()?;
        let day = now.with_timezone(&try_resolve_zone(&conn)?);
        (
            saved_links::saved(&conn, &link.url)?,
            day.format("%d-%m-%Y").to_string(),
        )
    };
    if let Some(there) = there {
        let done = match saved_links::another_note(&asked.note, &day) {
            None => LinkDone::AlreadyThere,
            Some(note) if writer.append(there.id, &note)? => LinkDone::NoteAdded,
            Some(_) => {
                return Err(Error::Other(
                    "This link is saved already, and its document can't take the note. Open the document to write it there."
                        .into(),
                ))
            }
        };
        return Ok(SavedLink {
            document_id: there.id,
            title: there.title,
            done,
        });
    }
    let title = saved_links::title(&asked.title, &link);
    let text = saved_links::markdown(&link, &asked.by, &asked.note, &asked.text);
    let document = writer.create(&title, &text)?;
    let conn = state.conn()?;
    let document_id = document_of(&conn, &document)?
        .ok_or_else(|| Error::Other("PM saved the link, but its document is gone.".into()))?;
    // The document is in PM whatever becomes of this: at worst the same link can be saved a second time.
    if saved_links::remember(&conn, &link.url, asked.from, &document, now.timestamp()).is_err() {
        eprintln!("saved links: couldn't write down which document has a link");
    }
    Ok(SavedLink {
        document_id,
        title,
        done: LinkDone::Saved,
    })
}

#[cfg(test)]
mod tests {
    use super::super::chat_documents::desk::{state, Desk};
    use super::*;

    fn asked(url: &str, note: &str) -> LinkToSave {
        LinkToSave {
            url: url.into(),
            title: "How to graft".into(),
            by: "Ada".into(),
            note: note.into(),
            text: String::new(),
            from: CameFrom::Paste,
        }
    }

    #[test]
    fn a_link_is_saved_once_and_a_second_note_goes_to_its_document() {
        let (_dir, state) = state();
        let mut desk = Desk::new(&state);
        let first = save(
            &state,
            &asked("https://youtu.be/aBc-123_xYz", "Try it"),
            &mut desk,
        )
        .unwrap();
        assert_eq!(
            (first.done, first.title.as_str()),
            (LinkDone::Saved, "How to graft")
        );
        assert!(desk.texts[0]
            .1
            .contains("YouTube · Ada\n\n## Your note\n\nTry it\n"));

        let same = "https://www.youtube.com/watch?v=aBc-123_xYz&feature=share";
        let again = save(&state, &asked(same, " "), &mut desk).unwrap();
        assert_eq!(
            (again.done, again.document_id),
            (LinkDone::AlreadyThere, first.document_id)
        );
        let noted = save(&state, &asked(same, "It worked"), &mut desk).unwrap();
        assert_eq!(noted.done, LinkDone::NoteAdded);
        assert_eq!(desk.texts.len(), 1);
        let more = desk.more.take().unwrap();
        assert!(
            more.len() == 1 && more[0].ends_with("\n\nIt worked\n"),
            "{more:?}"
        );

        let full = save(&state, &asked(same, "Once more"), &mut desk).unwrap_err();
        assert!(full.to_string().contains("can't take the note"));
    }

    #[test]
    fn a_link_whose_document_was_deleted_can_be_saved_again() {
        let (_dir, state) = state();
        let mut desk = Desk::new(&state);
        let link = asked("https://example.org/a", "");
        save(&state, &link, &mut desk).unwrap();
        state
            .conn()
            .unwrap()
            .execute("DELETE FROM documents", [])
            .unwrap();
        assert_eq!(
            save(&state, &link, &mut desk).unwrap().done,
            LinkDone::Saved
        );
        assert_eq!(desk.texts.len(), 2);
    }

    #[test]
    fn what_isnt_a_link_to_the_web_is_refused_and_nothing_is_written() {
        let (_dir, state) = state();
        let mut desk = Desk::new(&state);
        for not in ["no link", "http://localhost/a", "file:///etc/passwd"] {
            assert!(save(&state, &asked(not, ""), &mut desk).is_err(), "{not}");
        }
        assert!(desk.texts.is_empty());
    }

    #[test]
    fn a_link_is_shared_with_its_words_and_little_else() {
        let shared = r#"{"url":"Look: https://youtu.be/aBc-123_xYz","from":"share"}"#;
        let asked: LinkToSave = serde_json::from_str(shared).unwrap();
        let (_dir, state) = state();
        let saved = save(&state, &asked, &mut Desk::new(&state)).unwrap();
        assert_eq!(saved.title, "Link to YouTube");
    }
}
