// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The chats of an export as documents: what Snapchat's import (`commands/snapchat.rs`) and WhatsApp's
//! (`commands/whatsapp.rs`) share. A chat is a new document, written by the editor's own code, and a later
//! export puts its new messages at the end of it, whatever the person changed above. A saved link
//! (`commands/saved_links.rs`) is written by the same code.

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::{Error, Result};
use crate::ingest::edit::{
    create_document_by, document_edit_text, save_document_text, DocumentWrite,
};
use crate::written_by::WrittenBy;
use crate::{ingest, AppState};

/// A document is cut here, well under the most it can be saved with, so that the next export's messages fit.
pub(super) const DOCUMENT_BYTES: usize = 1024 * 1024;

/// What became of one chat.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatDone {
    Added,
    /// Its new messages were put at the end of the document it is in.
    Continued,
    NothingNew,
}

/// The document with a lasting name (`documents.source_id`), while it is in PM.
pub(super) fn document_of(conn: &Connection, source_id: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM documents WHERE source_id = ?1",
            [source_id],
            |r| r.get(0),
        )
        .optional()?)
}

/// What writes a chat's documents: PM's own editor code, or a stand-in in the tests, which have no engine.
pub(super) trait Writer {
    /// A new document. Answers its lasting name, `documents.source_id`.
    fn create(&mut self, title: &str, text: &str) -> Result<String>;
    /// Put `more` at the end of a document. False when that would make it too long, or it can't be edited.
    fn append(&mut self, id: i64, more: &str) -> Result<bool>;
}

/// PM's own writer, and who the documents it makes are by.
pub(super) struct App<'a>(pub(super) &'a AppHandle, pub(super) WrittenBy);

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
        let write = create_document_by(&self.0.state::<AppState>(), title, text, self.1)?;
        self.landed(write)?.ok_or_else(|| {
            Error::Other(
                "PM couldn't save that. Check that the disk isn't full and try again.".into(),
            )
        })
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

/// A stand-in for the editor's code, which needs PM's engine, for the tests of each import.
#[cfg(test)]
pub(super) mod desk {
    use rusqlite::params;

    use super::*;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    /// Keeps the texts, and a bare row for each document, which is all that is asked of the store.
    pub struct Desk<'a> {
        pub state: &'a AppState,
        pub texts: Vec<(String, String)>,
        /// What is put at the end of a document that is there. `None` when it can't take any more.
        pub more: Option<Vec<String>>,
        pub fails_at: Option<usize>,
    }

    impl<'a> Desk<'a> {
        pub fn new(state: &'a AppState) -> Self {
            Self {
                state,
                texts: Vec::new(),
                more: Some(Vec::new()),
                fails_at: None,
            }
        }
    }

    impl Writer for Desk<'_> {
        fn create(&mut self, title: &str, text: &str) -> Result<String> {
            let n = self.texts.len();
            if self.fails_at == Some(n) {
                return Err(Error::Other("the engine stopped".into()));
            }
            let id = format!("doc:{}", uuid::Uuid::new_v4());
            self.state.conn()?.execute(
                "INSERT INTO documents(title, vault_path, content_hash, source_id) VALUES (?1, ?2, ?2, ?2)",
                params![title, id],
            )?;
            self.texts.push((title.into(), text.into()));
            Ok(id)
        }

        fn append(&mut self, _id: i64, more: &str) -> Result<bool> {
            Ok(match &mut self.more {
                Some(all) => {
                    all.push(more.into());
                    true
                }
                None => false,
            })
        }
    }

    pub fn state() -> (tempfile::TempDir, AppState) {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        (dir, state)
    }
}
