// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How a file becomes the text PM indexes, and reading the connected files again when the person chooses
//! otherwise (`kept_text::Choices`).
//!
//! A file goes through the document engine, as before. Three kinds lose what people ask about there, so
//! they are read their own way: the pages of a PDF that are pictures, by text recognition; an Excel file
//! by its rows, each with the names of its columns, as an imported one is; and what Google makes for a
//! Doc or a Sheet (`drive::fetch_body`).

use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::connector_sync::StartedBy;
use crate::error::Result;
use crate::kept_text::{self, Choices};
use crate::power_saving::{self, Save};
use crate::readers::{ReadText, Reader};
use crate::sidecar::SidecarManager;
use crate::{db, drive, onedrive, AppState};

/// How many pages of one PDF are read by text recognition. A page takes a second or more, so this is some
/// minutes for one file; the rest of a longer scan is left out.
const MOST_SCANNED: usize = 200;

/// Which of a PDF's scanned pages to read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Scans {
    No,
    All,
    /// These alone, counted from 0: for an answer, which somebody waits for.
    Pages(Vec<usize>),
}

/// How a file is read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct How {
    pub scans: Scans,
    pub sheet_rows: bool,
    /// With the headings and tables of a Google Doc, and the rows of an Excel file each with the names of
    /// its columns. Without: bare text, as it is for what follows a document line by line
    /// (`commands::read_at_source`).
    pub formatted: bool,
}

impl How {
    /// As the index has it.
    pub fn for_index(choices: Choices) -> Self {
        Self {
            scans: if choices.scans { Scans::All } else { Scans::No },
            sheet_rows: choices.sheet_rows,
            formatted: true,
        }
    }

    /// Bare text, and nothing that takes long.
    pub fn plain() -> Self {
        Self {
            scans: Scans::No,
            sheet_rows: false,
            formatted: false,
        }
    }
}

/// The heading a scanned page gets in the text, which is how a passage says what page it is from.
fn page_heading(page: usize) -> String {
    format!("Page {}", page + 1)
}

/// The page a passage under `heading` was read from, counted from 0, if it is from a scan.
pub(crate) fn page_of(heading: &str) -> Option<usize> {
    let number = heading.rsplit(" > ").next()?.strip_prefix("Page ")?;
    number.parse::<usize>().ok()?.checked_sub(1)
}

/// A file as Markdown, `None` for one without text, and its title if it states one. Gives way between the
/// pages of a scan, so that a caller that no longer waits stops it there.
pub(crate) async fn text_of(
    sidecar: &SidecarManager,
    path: &Path,
    how: &How,
) -> Result<(Option<ReadText>, String)> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if how.formatted && ext == "xlsx" {
        // One it can't read goes on to the conversion, which says why in the words the sync knows.
        if let Some((rows, _)) = sidecar
            .analyze_spreadsheet(path, &ext)
            .ok()
            .and_then(|sheets| crate::spreadsheets::to_markdown(&sheets))
        {
            return Ok((ReadText::of(&rows, &[Reader::Rows]), String::new()));
        }
    }
    let (mut text, title) = sidecar.convert(path)?;
    let mut by = vec![Reader::Convert];
    if ext != "pdf" || how.scans == Scans::No || !sidecar.optional_ocr_ready() {
        return Ok((ReadText::of(&text, &by), title));
    }
    let scanned = match sidecar.scanned_pages(path) {
        Ok(pages) => pages,
        Err(e) => {
            eprintln!("file-reading: no look for scanned pages ({e})");
            return Ok((ReadText::of(&text, &by), title));
        }
    };
    let wanted = scanned.into_iter().filter(|n| match &how.scans {
        Scans::Pages(pages) => pages.contains(n),
        Scans::All | Scans::No => true,
    });
    for page in wanted.take(MOST_SCANNED) {
        tokio::task::yield_now().await;
        match sidecar.read_page(path, page) {
            Ok(read) if !read.trim().is_empty() => {
                if !text.trim().is_empty() {
                    text.push_str("\n\n");
                }
                text.push_str(&format!("## {}\n\n{}", page_heading(page), read.trim()));
                if !by.contains(&Reader::Ocr) {
                    by.push(Reader::Ocr);
                }
            }
            Ok(_) => {}
            // The text recognition is broken rather than the page: what there is stays.
            Err(e) => {
                eprintln!("file-reading: a scanned page couldn't be read ({e})");
                break;
            }
        }
    }
    Ok((ReadText::of(&text, &by), title))
}

/// [`text_of`] for code that runs on a thread of its own.
pub(crate) fn text_of_blocking(
    sidecar: &SidecarManager,
    path: &Path,
    how: &How,
) -> Result<(Option<ReadText>, String)> {
    tauri::async_runtime::block_on(text_of(sidecar, path, how))
}

// --- reading the connected files again ---------------------------------------------------------------

/// How far the reading again has come, for Settings.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub running: bool,
    pub done: usize,
    pub total: usize,
}

/// What [`read_again`] holds between its files. In the app's state, one for each run of PM.
#[derive(Default)]
pub struct ReadingAgain {
    progress: Progress,
    /// The files that couldn't be read, by the store they are in. Not tried again until PM starts anew or
    /// the choices change: a file that never can be would be downloaded every quarter of an hour.
    failed: HashSet<(u64, i64)>,
}

pub(crate) type Slot = Mutex<ReadingAgain>;

const PROGRESS_EVENT: &str = "files-read-again";

fn with<T>(state: &AppState, f: impl FnOnce(&mut ReadingAgain) -> T) -> T {
    f(&mut state
        .reading_again
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner))
}

pub(crate) fn progress(state: &AppState) -> Progress {
    with(state, |again| again.progress)
}

fn show(app: &AppHandle, progress: Progress) {
    with(&app.state::<AppState>(), |again| again.progress = progress);
    let _ = app.emit(PROGRESS_EVENT, progress);
}

/// Whether the text in pictures can be read, and is wanted.
fn reads_scans(state: &AppState) -> Result<bool> {
    Ok(state.sidecar.optional_ocr_ready() && Choices::read(&*state.conn()?)?.scans)
}

fn waiting(state: &AppState) -> Result<Vec<i64>> {
    let epoch = state.store_epoch();
    let scans = reads_scans(state)?;
    let ids = kept_text::to_read_again(&*state.conn()?, scans)?;
    Ok(with(state, |again| {
        ids.into_iter()
            .filter(|id| !again.failed.contains(&(epoch, *id)))
            .collect()
    }))
}

/// Read every connected file again that isn't as the choices want it, one after the other, each replacing
/// what PM had of it. One run at a time. It stops while the index is somebody else's, and the next run
/// goes on with what is left: what was done is in the store. PM's own runs also stop while power is being
/// saved; one the person's choices started goes on, file by file with pauses.
pub(crate) async fn read_again(app: &AppHandle, asked_by: StartedBy) {
    let state = app.state::<AppState>();
    let taken = with(&state, |again| {
        !std::mem::replace(&mut again.progress.running, true)
    });
    if !taken {
        return;
    }
    let done = state.in_one_vault(read_waiting(app, asked_by)).await;
    if let Err(e) = done {
        eprintln!("file-reading: stopped reading the connected files again ({e})");
    }
    show(app, Progress::default());
}

async fn read_waiting(app: &AppHandle, asked_by: StartedBy) -> Result<()> {
    let waits = || asked_by == StartedBy::Pm && power_saving::on(Save::Files);
    let state = app.state::<AppState>();
    let mut done = 0;
    loop {
        let ids = waiting(&state)?;
        if ids.is_empty() {
            return Ok(());
        }
        let total = done + ids.len();
        for id in ids {
            if waits() || state.index_free_soon().await.is_err() {
                return Ok(());
            }
            show(
                app,
                Progress {
                    running: true,
                    done,
                    total,
                },
            );
            // Chosen otherwise meanwhile, or read by a sync.
            let scans = reads_scans(&state)?;
            if !kept_text::is_to_be_read_again(&*state.conn()?, id, scans)? {
                continue;
            }
            let read = crate::commands::read_connected_again(app, id).await;
            let still = kept_text::is_to_be_read_again(&*state.conn()?, id, scans)?;
            if read.is_err() || still {
                // The reason stays out of the log: it can name the file.
                eprintln!("file-reading: document {id} couldn't be read again");
                let epoch = state.store_epoch();
                with(&state, |again| again.failed.insert((epoch, id)));
            }
            done += 1;
            let pause = db::indexing_pause_ms(&*state.conn()?);
            if pause > 0 {
                tokio::time::sleep(Duration::from_millis(pause)).await;
            }
        }
    }
}

/// The choices changed: files that couldn't be read get another try.
pub(crate) fn try_all_again(state: &AppState) {
    with(state, |again| again.failed.clear());
}

/// `settings` key: the scans of every account were looked for since PM could read them.
const SCANS_LOOKED_FOR_KEY: &str = "scans_looked_for";

/// A scan without text was left out of the index, so PM doesn't know it is there, and a provider only says
/// what has changed. So once PM can read them, every account is listed from the start, once. Files PM has
/// are not read again for it. A watched folder is always listed whole.
pub(crate) fn look_for_scans(state: &AppState) -> Result<()> {
    let busy = [&state.drive_sync, &state.onedrive_sync]
        .iter()
        .any(|slot| slot.lock().map_or(true, |s| s.running));
    let ready = state.sidecar.optional_ocr_ready();
    let conn = state.conn()?;
    if !ready || !Choices::read(&conn)?.scans {
        return db::set_bool(&conn, SCANS_LOOKED_FOR_KEY, false);
    }
    // A sync that runs writes its own place in the listing when it ends, over this.
    if busy || db::get_bool(&conn, SCANS_LOOKED_FOR_KEY, false)? {
        return Ok(());
    }
    list_from_the_start(&conn)
}

fn list_from_the_start(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let accounts: Vec<(String, String)> = tx
        .prepare(
            "SELECT provider, account_email FROM connector_sources \
              WHERE service IN ('drive', 'onedrive') AND account_email IS NOT NULL",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    for (provider, email) in &accounts {
        match provider.as_str() {
            "google" => drive::clear_cursors(&tx, email)?,
            _ => onedrive::clear_cursor(&tx, email)?,
        }
    }
    db::set_bool(&tx, SCANS_LOOKED_FOR_KEY, true)?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    #[test]
    fn a_scanned_page_is_known_by_its_heading() {
        assert_eq!(page_heading(0), "Page 1");
        for page in [0, 1, 41] {
            assert_eq!(page_of(&page_heading(page)), Some(page));
            let under = format!("Contract > {}", page_heading(page));
            assert_eq!(page_of(&under), Some(page));
        }
        for other in ["", "Page", "Page 0", "Page one", "Pages 3", "Page 2 > Rent"] {
            assert_eq!(page_of(other), None, "{other}");
        }
    }

    #[test]
    fn what_follows_a_document_gets_bare_text_whatever_was_chosen() {
        let how = How::plain();
        assert!(!how.formatted && !how.sheet_rows && how.scans == Scans::No);
        let how = How::for_index(Choices::default());
        assert!(how.formatted && how.sheet_rows && how.scans == Scans::All);
    }

    #[test]
    fn looking_for_scans_lists_every_drive_from_the_start_once() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        conn.execute_batch(
            "INSERT INTO connector_sources(id, provider, service, label, account_email, cursor) VALUES \
               ('gdrive:a@example.com', 'google', 'drive', 'Work', 'a@example.com', 'here'), \
               ('onedrive:a@example.com', 'microsoft', 'onedrive', 'Work', 'a@example.com', 'here'), \
               ('local:k1', 'local', 'folder', 'Papers', NULL, 'here')",
        )
        .unwrap();
        list_from_the_start(&conn).unwrap();
        let left: Vec<String> = conn
            .prepare("SELECT id FROM connector_sources WHERE cursor IS NOT NULL")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        assert_eq!(left, ["local:k1"]);
        assert!(db::get_bool(&conn, SCANS_LOOKED_FOR_KEY, false).unwrap());
    }

    #[test]
    fn looking_for_scans_waits_for_the_text_recognition() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        look_for_scans(&state).unwrap();
        let conn = state.conn().unwrap();
        assert!(!db::get_bool(&conn, SCANS_LOOKED_FOR_KEY, true).unwrap());
    }

    #[test]
    fn a_file_that_cant_be_read_is_left_until_the_choices_change() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        {
            let conn = state.conn().unwrap();
            conn.execute(
                "INSERT INTO documents(vault_path, title, content_hash, source_type, source_state) \
                 VALUES ('a', 'A', 'a', 'index_only', 'ok')",
                [],
            )
            .unwrap();
        }
        let ids = waiting(&state).unwrap();
        assert_eq!(ids.len(), 1);
        let epoch = state.store_epoch();
        with(&state, |again| again.failed.insert((epoch, ids[0])));
        assert!(waiting(&state).unwrap().is_empty());
        try_all_again(&state);
        assert_eq!(waiting(&state).unwrap(), ids);
    }
}
