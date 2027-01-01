// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A document as the reader shows it: with its formatting, from the file itself.
//!
//! What PM indexes and searches is plain text (`ingest`, `drive::fetch_body`), and it stays that: this
//! reads the same file once more, for the screen only. The file is opened by the sealed document engine
//! (`sidecar/pm_view.py`), never by the page, and what comes back is text, numbers and pictures, which
//! the page draws with its own elements (`src/components/docView/`).
//!
//! Where the file is: on disk for a watched folder's (its location) and for an import (where it was when
//! it was added, if it is still that file), and at the provider for Google Drive and OneDrive. A Google
//! document has no file, so Google makes one: Word for a Doc, Excel for a Sheet, a PDF for Slides.
//!
//! A file from Google Drive is shown from PM's copy when that is the version Drive has, or when Drive can't
//! be asked; one that was fetched becomes the copy, if the account's settings keep those (`file_copies`).
//! Nothing else here is stored. A PDF from the internet is held in memory while it is on screen, because its
//! pages are drawn as they are reached; [`close_document_view`], another document or another vault lets
//! go of it. No text, title or path goes into an error or a log.

use std::path::{Path, PathBuf};

use rusqlite::params;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use super::reader;
use crate::blocking::spawn_blocking_result;
use crate::cloud_sync::stage_temp;
use crate::error::{Error, Result};
use crate::file_copies::{self, fetch::ToKeep, source::Source, Instead};
use crate::index_only::SourceState;
use crate::{ingest, pathguard, AppState};

/// The kinds of file the engine has a formatted view of (`pm_view.view`), by extension.
pub(crate) const SHOWN: &[&str] = &[
    "docx", "pdf", "pptx", "xlsx", "xlsm", "csv", "tsv", "png", "jpg", "jpeg", "gif", "bmp", "tif",
    "tiff", "webp", "heic", "heif",
];

/// The pictures every web engine PM runs on can draw as they are.
const DRAWN_AS_THEY_ARE: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/bmp",
];

/// What the reader is given. `view` is `pm_view`'s answer, or nothing when there is no formatted view:
/// the reader then shows the text, and `note` under it when a person would wonder why.
#[derive(Debug, Default, Serialize)]
pub struct DocumentView {
    pub view: Option<Value>,
    /// The text was changed in PM since the file was added, so the file isn't the newest any more: the
    /// reader opens with the text.
    pub changed: bool,
    pub note: Option<&'static str>,
    /// It is from PM's copy, because the source couldn't give the file.
    pub copy: Option<Instead>,
    /// Instead of the document's own text: a text file with an edit that isn't where the file lives yet.
    pub text: Option<String>,
}

const MOVED: &str =
    "This is the text PM took from the file. The file itself has moved or changed since you added it, \
     so PM can't show its formatting.";

/// The file behind a document.
enum Original {
    OnDisk(PathBuf),
    /// Its bytes, and the extension that says what they are.
    Fetched(Vec<u8>, String),
}

/// The PDF on screen, for its pages.
struct OnScreen {
    doc_id: i64,
    /// The store it was opened from: another vault has a document by the same number.
    epoch: u64,
    file: Original,
}

/// The one PDF the reader has open, in [`AppState`].
#[derive(Default)]
pub struct ShownPdf(std::sync::Mutex<Held>);

#[derive(Default)]
struct Held {
    /// Counts what the reader has opened and closed. A file that took long to fetch may arrive after the
    /// reader went on to the next document, and must not take that one's place.
    turn: u64,
    shown: Option<std::sync::Arc<OnScreen>>,
}

impl ShownPdf {
    fn held(&self) -> std::sync::MutexGuard<'_, Held> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Lets go of the PDF. What comes back says whose turn it is now, for [`ShownPdf::set`].
    pub(crate) fn forget(&self) -> u64 {
        let mut held = self.held();
        held.turn += 1;
        held.shown = None;
        held.turn
    }

    fn set(&self, turn: u64, shown: OnScreen) {
        let mut held = self.held();
        if held.turn == turn {
            held.shown = Some(std::sync::Arc::new(shown));
        }
    }

    fn get(&self, doc_id: i64, epoch: u64) -> Option<std::sync::Arc<OnScreen>> {
        self.held()
            .shown
            .clone()
            .filter(|s| s.doc_id == doc_id && s.epoch == epoch)
    }
}

/// The extension of a name, in lower case.
pub(crate) fn ext_of(name: &str) -> Option<String> {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
}

/// The extension that says how to show a file from a provider: its name's, or, for a file named without
/// one, its type's. `None` when there is no formatted view of it.
pub(crate) fn shown_ext(name: &str, mime: &str) -> Option<String> {
    if let Some(ext) = ext_of(name).filter(|e| SHOWN.contains(&e.as_str())) {
        return Some(ext);
    }
    let by_type = match mime {
        "application/pdf" => "pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => "docx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => "pptx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => "xlsx",
        "text/csv" => "csv",
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/heic" | "image/heif" => "heic",
        "image/tiff" => "tiff",
        _ => return None,
    };
    Some(by_type.to_string())
}

/// A file on this computer, if it is still there and still a kind PM shows. The extension is asked of
/// where the path really leads, so a link put in its place can't show something else
/// (`reader::photo_original` has the reasoning).
fn on_disk(stored: &str) -> Option<PathBuf> {
    let path = pathguard::sanitize_source(stored).ok()?;
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    (path.is_file() && SHOWN.contains(&ext.as_str())).then_some(path)
}

/// The file an import came from, if it is still the file it was: the one at its place, as long as it was.
/// One that has been changed since says something else than the text PM has.
fn imported_from(stored: &str, size: Option<i64>) -> Option<PathBuf> {
    let path = on_disk(stored)?;
    let now = i64::try_from(std::fs::metadata(&path).ok()?.len()).ok()?;
    (size == Some(now)).then_some(path)
}

/// What a document's row says of its file.
struct Row {
    source_type: String,
    source_path: Option<String>,
    ext: Option<String>,
    byte_size: Option<i64>,
    /// For a document in the vault: its text was saved in the editor (`ingest::edit`).
    changed: bool,
    epoch: u64,
}

/// A document's file, ready to be read.
struct Found {
    file: Original,
    epoch: u64,
    changed: bool,
    copy: Option<Instead>,
}

/// Finds the file and reads it if it is elsewhere. `Ok(Err(view))` is an answer without one.
async fn original_of(
    app: &AppHandle,
    doc_id: i64,
) -> Result<std::result::Result<Found, DocumentView>> {
    let state = app.state::<AppState>();
    let row = {
        let conn = state.conn()?;
        let epoch = state.store_epoch();
        conn.query_row(
            "SELECT source_type, source_path, ext, byte_size, pm_refreshed_at IS NOT NULL \
             FROM documents WHERE id = ?1",
            params![doc_id],
            |r| {
                Ok(Row {
                    source_type: r.get(0)?,
                    source_path: r.get(1)?,
                    ext: r.get(2)?,
                    byte_size: r.get(3)?,
                    changed: r.get(4)?,
                    epoch,
                })
            },
        )?
    };
    let nothing = || Ok(Err(DocumentView::default()));
    // PM never changes a file that lives elsewhere, so it is always the newest there is.
    let epoch = row.epoch;
    let as_it_is = |file| Found {
        file,
        epoch,
        changed: false,
        copy: None,
    };
    if row.source_type != ingest::SOURCE_TYPE_INDEX_ONLY {
        let ext = row.ext.unwrap_or_default().to_ascii_lowercase();
        let stored = row.source_path.filter(|p| !p.is_empty());
        let (Some(stored), true) = (stored, SHOWN.contains(&ext.as_str())) else {
            return nothing();
        };
        let size = row.byte_size;
        let found =
            spawn_blocking_result("find document", move || Ok(imported_from(&stored, size)))
                .await?;
        return Ok(match found {
            Some(path) => Ok(Found {
                file: Original::OnDisk(path),
                epoch: row.epoch,
                changed: row.changed,
                copy: None,
            }),
            None => Err(DocumentView {
                note: Some(MOVED),
                ..DocumentView::default()
            }),
        });
    }

    let Some(location) = crate::locations::fetchable(&*state.conn()?, doc_id)? else {
        return nothing();
    };
    if location.state == SourceState::SourceMissing {
        // Without a copy, the reader's own words say that it is gone.
        return Ok(from_copy(app, doc_id, epoch, true)
            .await
            .unwrap_or_else(|| Err(DocumentView::default())));
    }
    let source_id = location.source_id;
    if source_id.starts_with("local:") {
        let Some(stored) = location.external_ref else {
            return nothing();
        };
        let found = spawn_blocking_result("find document", move || Ok(on_disk(&stored))).await?;
        let Some(path) = found else {
            return nothing();
        };
        // Before the document engine has it, which one slow download would hold up for every other file.
        crate::cloud_files::bring(&path).await?;
        return Ok(Ok(as_it_is(Original::OnDisk(path))));
    }
    let place = Source::of_place(&*state.conn()?, &source_id)?;
    let Some((source, file_id)) = place else {
        return nothing();
    };
    match in_the_cloud(app, doc_id, epoch, &source_id, &source, &file_id).await {
        Ok(Some((bytes, ext))) => Ok(Ok(as_it_is(Original::Fetched(bytes, ext)))),
        Ok(None) => nothing(),
        Err(e) => from_copy(app, doc_id, epoch, false).await.ok_or(e),
    }
}

/// A file in Google Drive or OneDrive as it is there now: PM's copy when that is the same version, or the
/// file itself, which PM then keeps if it may. `None` when there is no formatted view of its kind.
async fn in_the_cloud(
    app: &AppHandle,
    doc_id: i64,
    epoch: u64,
    source_id: &str,
    source: &Source,
    file_id: &str,
) -> Result<Option<(Vec<u8>, String)>> {
    let state = app.state::<AppState>();
    let file = file_copies::fetch::ask(app, doc_id, source, file_id).await?;
    let version = file.version();
    if let Some(copy) = file_copies::fetch::read(app, doc_id).await {
        if version.as_ref() == Some(&copy.version) {
            return Ok(Some(copy.shown()).filter(|(_, ext)| SHOWN.contains(&ext.as_str())));
        }
    }
    let shown = source.show(&file).await?;
    let Some((bytes, ext)) = shown.as_ref().filter(|(_, ext)| file.kept_as_shown(ext)) else {
        // The reader has its text or another form of it, and PM fetches the file itself.
        if file_copies::want(&*state.conn()?, doc_id, source_id)? {
            state.copies_wanted.notify_one();
        }
        return Ok(shown);
    };
    if let Some(version) = version {
        let (app, source_id) = (app.clone(), source_id.to_string());
        let kept = ToKeep::held(bytes.clone(), ext.clone(), file.is_written_out());
        let source = source.clone();
        // Behind what the person is waiting for, which it can't fail either.
        tauri::async_runtime::spawn(async move {
            let _ = file_copies::fetch::keep(
                &app, epoch, doc_id, source_id, &source, &file, version, kept,
            )
            .await;
        });
    }
    Ok(shown)
}

/// PM's copy, when the source can't give the file. `None` when there is none, and an answer without a
/// file when there is no formatted view of its kind: then its text is read from the copy as well.
async fn from_copy(
    app: &AppHandle,
    doc_id: i64,
    epoch: u64,
    gone: bool,
) -> Option<std::result::Result<Found, DocumentView>> {
    let copy = file_copies::fetch::read(app, doc_id).await?;
    let instead = Some(Instead {
        kept_at: copy.kept_at.clone(),
        gone,
    });
    let (bytes, ext) = copy.shown();
    Some(if SHOWN.contains(&ext.as_str()) {
        Ok(Found {
            file: Original::Fetched(bytes, ext),
            epoch,
            changed: false,
            copy: instead,
        })
    } else {
        Err(DocumentView {
            copy: instead,
            ..DocumentView::default()
        })
    })
}

/// Hands the file to `read` as a path. A fetched one is on disk for only as long as that takes.
fn with_path<T>(file: &Original, read: impl FnOnce(&Path, &str) -> Result<T>) -> Result<T> {
    match file {
        Original::OnDisk(path) => {
            let ext = ext_of(&path.to_string_lossy()).unwrap_or_default();
            read(path, &ext)
        }
        Original::Fetched(bytes, ext) => {
            let staged = stage_temp("pm-view-", &format!("shown.{ext}"), bytes)?;
            let result = read(&staged, ext);
            let _ = std::fs::remove_file(&staged);
            result
        }
    }
}

/// The longest a spreadsheet may take to arrive and be read.
const LONGEST: std::time::Duration = std::time::Duration::from_secs(90);

/// The tabs of a connected spreadsheet as it is at its source now, for the rows PM follows
/// (`super::tracked`). Never PM's own copy of a file that can't be reached: what is new there would be
/// missing, and what is gone would still be there.
pub(super) async fn tabs_of(
    app: &AppHandle,
    doc_id: i64,
) -> Result<Vec<crate::spreadsheets::SheetData>> {
    let read = async {
        let found = match original_of(app, doc_id).await? {
            Ok(found) if found.copy.is_none() => found.file,
            _ => {
                return Err(Error::Other(
                    "PM can't reach the spreadsheet right now.".into(),
                ))
            }
        };
        let app = app.clone();
        spawn_blocking_result("read spreadsheet", move || {
            let state = app.state::<AppState>();
            state.sidecar.ensure_installed()?;
            with_path(&found, |path, ext| {
                if !matches!(ext, "xlsx" | "xlsm" | "csv") {
                    return Err(Error::Other("This isn't a spreadsheet PM can read.".into()));
                }
                state.sidecar.analyze_spreadsheet(path, ext)
            })
        })
        .await
    };
    tokio::time::timeout(LONGEST, read)
        .await
        .unwrap_or_else(|_| Err(Error::Other("The source took too long to answer.".into())))
}

/// The view of a file PM holds in memory.
pub(super) fn view_bytes(app: &AppHandle, bytes: Vec<u8>, ext: &str) -> Result<Value> {
    let state = app.state::<AppState>();
    state.sidecar.ensure_installed()?;
    with_path(&Original::Fetched(bytes, ext.into()), |path, ext| {
        state.sidecar.view(path, ext)
    })
}

/// A photo PM holds or knows the place of. `None` when neither is there any more: its text is shown.
fn photo_view(state: State<'_, AppState>, doc_id: i64) -> Result<Option<Value>> {
    use base64::Engine;
    let Some(image) = reader::read_document_image(state.clone(), doc_id)? else {
        return Ok(None);
    };
    if DRAWN_AS_THEY_ARE.contains(&image.mime.as_str()) {
        return Ok(Some(serde_json::json!({
            "kind": "image",
            "mime": image.mime,
            "data": image.base64,
        })));
    }
    // An iPhone's own format, or a scanner's: no web engine on Linux or Windows draws it.
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&image.base64)
        .map_err(|_| Error::Other("the photo can't be read".into()))?;
    state.sidecar.ensure_installed()?;
    let ext = if image.mime == "image/tiff" {
        "tiff"
    } else {
        "heic"
    };
    with_path(&Original::Fetched(bytes, ext.into()), |path, ext| {
        state.sidecar.view(path, ext).map(Some)
    })
}

/// Say what a photo shows that was added to PM before, for `file_reading::read_again`. Fails when neither
/// the photo nor a copy of it is there any more, or another file is in its place.
pub(crate) async fn describe_added_photo(app: &AppHandle, doc_id: i64) -> Result<()> {
    use base64::Engine;
    // Before the photo is looked up: another vault has a document by the same number.
    let epoch = app.state::<AppState>().store_epoch();
    let app = app.clone();
    spawn_blocking_result("describe photo", move || {
        let state = app.state::<AppState>();
        state.sidecar.ensure_installed()?;
        let (hash, ext): (String, Option<String>) = state.conn()?.query_row(
            "SELECT p.file_hash, d.ext FROM photos p JOIN documents d ON d.id = p.document_id \
              WHERE p.document_id = ?1",
            params![doc_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let bytes = reader::read_document_image(state.clone(), doc_id)?
            .and_then(|image| {
                base64::engine::general_purpose::STANDARD
                    .decode(&image.base64)
                    .ok()
            })
            .filter(|bytes| ingest::hex_digest(bytes) == hash)
            .ok_or_else(|| Error::Other("the photo isn't where it was".into()))?;
        let photo = Original::Fetched(bytes, ext.unwrap_or_else(|| "jpg".into()));
        let said = with_path(&photo, |path, _| state.sidecar.describe_image(path))?;
        let gateway = {
            let conn = state.conn()?;
            state.gateway_for_write(&conn)?
        };
        ingest::photo_description::add(&state, &gateway, doc_id, epoch, &said)
    })
    .await
}

/// A document with its formatting, for the reader.
#[tauri::command]
pub async fn view_document(app: AppHandle, doc_id: i64) -> Result<DocumentView> {
    let turn = app.state::<AppState>().shown_pdf.forget();
    let is_photo = {
        let state = app.state::<AppState>();
        let kind: String = state.conn()?.query_row(
            "SELECT source_type FROM documents WHERE id = ?1",
            params![doc_id],
            |r| r.get(0),
        )?;
        kind == ingest::SOURCE_TYPE_PHOTO
    };
    if is_photo {
        let view = spawn_blocking_result("view photo", move || {
            photo_view(app.state::<AppState>(), doc_id)
        })
        .await?;
        return Ok(DocumentView {
            view,
            ..DocumentView::default()
        });
    }
    // What the person wrote is what they see, wherever it is by now.
    if let Some(edited) = super::kept_edits::edit_to_show(&app, doc_id).await? {
        return Ok(DocumentView {
            view: edited.view,
            text: edited.text,
            ..DocumentView::default()
        });
    }
    let Found {
        file,
        epoch,
        changed,
        copy,
    } = match original_of(&app, doc_id).await? {
        Ok(found) => found,
        Err(answer) => return Ok(answer),
    };
    let view = spawn_blocking_result("view document", move || {
        let state = app.state::<AppState>();
        // Only now: a note or a chat has no file, and opening one doesn't wait for the engine.
        state.sidecar.ensure_installed()?;
        let view = with_path(&file, |path, ext| state.sidecar.view(path, ext))?;
        if view["kind"] == "pages" && state.store_epoch() == epoch {
            state.shown_pdf.set(
                turn,
                OnScreen {
                    doc_id,
                    epoch,
                    file,
                },
            );
        }
        Ok(view)
    })
    .await?;
    Ok(DocumentView {
        view: Some(view),
        changed,
        note: None,
        copy,
        text: None,
    })
}

/// Pages of the PDF on screen, `width` pixels wide. Refused once the reader has gone on to another
/// document: the page asks for its view again.
#[tauri::command]
pub async fn view_document_pages(
    app: AppHandle,
    doc_id: i64,
    pages: Vec<u32>,
    width: u32,
) -> Result<Value> {
    spawn_blocking_result("view pages", move || {
        let state = app.state::<AppState>();
        let shown = state
            .shown_pdf
            .get(doc_id, state.store_epoch())
            .ok_or_else(|| Error::Other("This document isn't open any more.".into()))?;
        with_path(&shown.file, |path, _| {
            state.sidecar.view_pages(path, &pages, width)
        })
    })
    .await
}

/// The reader was closed: let go of what it was showing.
#[tauri::command]
pub fn close_document_view(state: State<'_, AppState>) {
    state.shown_pdf.forget();
}

#[cfg(test)]
#[path = "document_view_tests.rs"]
mod tests;
