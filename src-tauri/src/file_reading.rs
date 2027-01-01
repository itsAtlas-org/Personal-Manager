// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! How a file becomes the text PM indexes, and reading the connected files again when the person chooses
//! otherwise (`kept_text::Choices`).
//!
//! A file goes through the document engine, as before. Some kinds lose what people ask about there, so
//! they are read their own way: the pages of a PDF that are pictures, and photos, by text recognition; an
//! Excel file
//! by its rows, each with the names of its columns, as an imported one is; and what Google makes for a
//! Doc or a Sheet (`drive::fetch_body`).

use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::connector_sync::StartedBy;
use crate::error::{Error, Result};
use crate::ingest::photo_description;
use crate::kept_text::{self, Choices};
use crate::power_saving::{self, Save};
use crate::readers::{self, Describing, Pictures, ReadText, Reader};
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
    /// Say what a photo shows, where the model for it is here.
    pub describe: bool,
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
            describe: choices.describe != Describing::Off,
            formatted: true,
        }
    }

    /// As the index has a document PM already has, which `read_by` read. A photo from before they were
    /// described stays without a description until the person asks for it, and one that has one keeps it.
    pub(crate) fn keeping_the_photo(mut self, read_by: Option<&str>, choices: Choices) -> Self {
        self.describe = choices.describe == Describing::All || readers::is_described(read_by);
        self
    }

    /// Bare text, and nothing that takes long.
    pub fn plain() -> Self {
        Self {
            scans: Scans::No,
            sheet_rows: false,
            describe: false,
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
    if is_photo_ext(&ext) {
        return Ok((photo_text(sidecar, path, how.describe)?, String::new()));
    }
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
    if how.formatted && ext == "json" {
        text = crate::json_text::readable(&text).unwrap_or(text);
    }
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

/// A text file of a connected account, as it came.
pub(crate) fn text_file(bytes: &[u8], mime: &str, how: &How) -> Option<ReadText> {
    let text = String::from_utf8_lossy(bytes);
    let json = (how.formatted && mime == "application/json")
        .then(|| crate::json_text::readable(&text))
        .flatten();
    ReadText::of(json.as_deref().unwrap_or(&text), &[Reader::Plain])
}

fn is_photo_ext(ext: &str) -> bool {
    crate::ingest::PHOTO_EXTS.contains(&ext)
}

/// What [`photo_text`] fails with when the text recognition is there and doesn't work, or the model that
/// describes photos.
const NOT_LOOKED_AT: &str = "PM's models did not run on this photo";

/// Whether a file wasn't read because one of them failed on it. It is left out like one without
/// text, so that one photo can't hold up its whole account, but it is looked at again.
pub(crate) fn is_photo_not_looked_at(e: &Error) -> bool {
    e.to_string().contains(NOT_LOOKED_AT)
}

/// The text in a photo that is in a connected account or a watched folder, and what it shows when the
/// person wants that. `None` for one with neither: where somebody keeps thousands of photos, a document for
/// each with no more in it than a date would bury their documents.
fn photo_text(sidecar: &SidecarManager, path: &Path, describe: bool) -> Result<Option<ReadText>> {
    if !sidecar.optional_ocr_ready() {
        return Ok(None);
    }
    let photo = sidecar.analyze_image(path, true)?;
    if photo.width.is_some() && !photo.ocr_ran {
        return Err(Error::Other(NOT_LOOKED_AT.into()));
    }
    let description = match describe && sidecar.describer_ready() {
        true => match sidecar.describe_image(path) {
            Ok(said) => Some(said),
            Err(e) => {
                eprintln!("file-reading: a photo wasn't described ({e})");
                None
            }
        },
        false => None,
    };
    let text = crate::photos::connected_photo_markdown(&photo, description.as_deref());
    if text.is_none() && describe && description.is_none() && sidecar.describer_ready() {
        return Err(Error::Other(NOT_LOOKED_AT.into()));
    }
    let by: &[Reader] = match description {
        Some(_) => &[Reader::Photo, Reader::Ocr, Reader::Describe],
        None => &[Reader::Photo, Reader::Ocr],
    };
    Ok(text.and_then(|text| ReadText::of(&text, by)))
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

/// A document [`read_waiting`] has to look at again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Again {
    /// At its source, from the start.
    Connected(i64),
    /// A photo somebody added to PM, to say what it shows.
    Photo(i64),
}

impl Again {
    fn id(self) -> i64 {
        match self {
            Self::Connected(id) | Self::Photo(id) => id,
        }
    }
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

/// What PM does with pictures now.
pub(crate) fn pictures(state: &AppState) -> Result<Pictures> {
    let ready = state.sidecar.optional_ocr_ready();
    let choices = Choices::read(&*state.conn()?)?;
    Ok(Pictures {
        scans: ready && choices.scans,
        photos: ready && choices.photos,
        describe: match state.sidecar.describer_ready() {
            true => choices.describe,
            false => Describing::Off,
        },
    })
}

fn waiting(state: &AppState) -> Result<Vec<Again>> {
    let epoch = state.store_epoch();
    let seen = pictures(state)?;
    let conn = state.conn()?;
    let mut all: Vec<Again> = kept_text::to_read_again(&conn, seen)?
        .into_iter()
        .map(Again::Connected)
        .collect();
    if seen.describe == Describing::All {
        let photos = photo_description::missing(&conn)?;
        all.extend(photos.into_iter().map(Again::Photo));
    }
    drop(conn);
    Ok(with(state, |again| {
        all.retain(|one| !again.failed.contains(&(epoch, one.id())));
        all
    }))
}

fn still_waits(state: &AppState, one: Again) -> Result<bool> {
    let seen = pictures(state)?;
    let conn = state.conn()?;
    match one {
        Again::Connected(id) => kept_text::is_to_be_read_again(&conn, id, seen),
        Again::Photo(id) => Ok(
            seen.describe == Describing::All && photo_description::missing(&conn)?.contains(&id)
        ),
    }
}

/// Read every connected file again that isn't as the choices want it, and describe the photos in PM itself
/// when the person asked for that, one after the other, each replacing what PM had of it. One run at a time. It stops while the index is somebody else's, and the next run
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
        let all = waiting(&state)?;
        if all.is_empty() {
            return Ok(());
        }
        let total = done + all.len();
        for one in all {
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
            if !still_waits(&state, one)? {
                continue;
            }
            let id = one.id();
            let read = match one {
                Again::Connected(_) => crate::commands::read_connected_again(app, id).await,
                Again::Photo(_) => crate::commands::describe_added_photo(app, id).await,
            };
            if read.is_err() || still_waits(&state, one)? {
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

// --- what is left out of the index -------------------------------------------------------------------

/// A new file in a connected account or a watched folder, before it is fetched.
pub(crate) struct NewFile<'a> {
    pub source_id: &'a str,
    /// Its name's ending in small letters, or what its type says it should be.
    pub ext: Option<&'a str>,
    /// What changes when the file does, as its source says it.
    pub version: Option<&'a str>,
}

impl NewFile<'_> {
    fn is_photo(&self) -> bool {
        self.ext.is_some_and(is_photo_ext)
    }

    /// This look at the file, for [`note_without_text`]. `None` for a file that is quick to read again, or
    /// whose source doesn't say when it changes.
    fn look(&self, seen: Pictures) -> Option<String> {
        match self.ext {
            _ if self.is_photo() && seen.photos && seen.describe != Describing::Off => {
                self.look_by(&[Reader::Photo, Reader::Ocr, Reader::Describe])
            }
            _ if self.is_photo() && seen.photos => self.look_by(&[Reader::Photo, Reader::Ocr]),
            Some("pdf") if seen.scans => self.look_by(&[Reader::Convert, Reader::Ocr]),
            _ => None,
        }
    }

    /// A hash, because an address can name an account.
    fn look_by(&self, by: &[Reader]) -> Option<String> {
        let look = [self.source_id, self.version?, &readers::line(by)].join("\n");
        Some(crate::ingest::hex_digest(look.as_bytes()))
    }
}

/// Whether reading `file` would give nothing, so that it isn't even fetched: a photo, while PM doesn't read
/// those, or a file that was looked at as it is now and had no text. A watched folder and a chosen cloud
/// folder are listed whole every time, and looking takes a second or more for each photo.
pub(crate) fn is_passed_over(conn: &Connection, file: &NewFile, seen: Pictures) -> Result<bool> {
    if file.is_photo() && !seen.photos {
        return Ok(true);
    }
    let Some(look) = file.look(seen) else {
        return Ok(false);
    };
    // One that was looked at before photos were described is an older photo, which the person asks for.
    let before = (file.is_photo() && seen.describe == Describing::New)
        .then(|| file.look_by(&[Reader::Photo, Reader::Ocr]))
        .flatten();
    Ok(conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM looks_without_text WHERE look IN (?1, ?2))")?
        .query_row(params![look, before], |r| r.get(0))?)
}

/// `file` was read, and had no text.
pub(crate) fn note_without_text(conn: &Connection, file: &NewFile, seen: Pictures) -> Result<()> {
    if let Some(look) = file.look(seen) {
        conn.execute(
            "INSERT OR IGNORE INTO looks_without_text(look) VALUES (?1)",
            params![look],
        )?;
    }
    Ok(())
}

/// What to tell the person about a file without text, by its ending. Nothing about a photo that has none, or
/// that isn't to be read: most photos are like that, and a long list of them would hide the files that do
/// have a fault.
pub(crate) fn why_without_text(
    state: &AppState,
    ext: Option<&str>,
) -> Result<Option<&'static str>> {
    if !ext.is_some_and(is_photo_ext) {
        return Ok(Some(
            "No text found in it. It may be empty, too large, or a kind of file PM can't read",
        ));
    }
    let wanted = Choices::read(&*state.conn()?)?.photos;
    Ok((wanted && !state.sidecar.optional_ocr_ready()).then_some(
        "PM needs its text recognition to read photos. You can download it in Settings, under Search",
    ))
}

/// `settings` keys: the scans, and the photos, of every account were looked for since PM could read them,
/// and the photos once more since the person asked for the older ones to be described.
const SCANS_LOOKED_FOR_KEY: &str = "scans_looked_for";
const PHOTOS_LOOKED_FOR_KEY: &str = "photos_looked_for";
const OLDER_LOOKED_FOR_KEY: &str = "older_photos_looked_for";

/// What there is to look for, and whether PM reads it now.
fn looked_for(seen: Pictures) -> [(bool, &'static str); 3] {
    [
        (seen.scans, SCANS_LOOKED_FOR_KEY),
        (seen.photos, PHOTOS_LOOKED_FOR_KEY),
        (
            seen.photos && seen.describe == Describing::All,
            OLDER_LOOKED_FOR_KEY,
        ),
    ]
}

/// A file without text was left out of the index, so PM doesn't know it is there, and a provider only says
/// what has changed. So once PM can read the text in scans or in photos, every account is listed from the
/// start, once. Files PM has are not read again for it. A watched folder is always listed whole.
pub(crate) fn look_for_pictures(state: &AppState) -> Result<()> {
    let busy = [&state.drive_sync, &state.onedrive_sync]
        .iter()
        .any(|slot| slot.lock().map_or(true, |s| s.running));
    let seen = pictures(state)?;
    let conn = state.conn()?;
    let mut new = false;
    for (is_seen, key) in looked_for(seen) {
        if is_seen {
            new |= !db::get_bool(&conn, key, false)?;
        } else {
            db::set_bool(&conn, key, false)?;
        }
    }
    // A sync that runs writes its own place in the listing when it ends, over this.
    if busy || !new {
        return Ok(());
    }
    list_from_the_start(&conn, seen)
}

fn list_from_the_start(conn: &Connection, seen: Pictures) -> Result<()> {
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
    for (is_seen, key) in looked_for(seen) {
        db::set_bool(&tx, key, is_seen)?;
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const SCANS: Pictures = Pictures {
        scans: true,
        photos: false,
        describe: Describing::Off,
    };
    const ALL: Pictures = Pictures {
        scans: true,
        photos: true,
        describe: Describing::Off,
    };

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
    fn looking_for_pictures_lists_every_drive_from_the_start_once() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        conn.execute_batch(
            "INSERT INTO connector_sources(id, provider, service, label, account_email, cursor) VALUES \
               ('gdrive:a@example.com', 'google', 'drive', 'Work', 'a@example.com', 'here'), \
               ('onedrive:a@example.com', 'microsoft', 'onedrive', 'Work', 'a@example.com', 'here'), \
               ('local:k1', 'local', 'folder', 'Papers', NULL, 'here')",
        )
        .unwrap();
        list_from_the_start(&conn, SCANS).unwrap();
        let left: Vec<String> = conn
            .prepare("SELECT id FROM connector_sources WHERE cursor IS NOT NULL")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        assert_eq!(left, ["local:k1"]);
        assert!(db::get_bool(&conn, SCANS_LOOKED_FOR_KEY, false).unwrap());
        // Switched on later, photos are looked for too.
        assert!(!db::get_bool(&conn, PHOTOS_LOOKED_FOR_KEY, true).unwrap());
    }

    #[test]
    fn a_file_without_text_is_looked_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        let file = |ext, version| NewFile {
            source_id: "onedrive:a@example.com:1",
            ext: Some(ext),
            version,
        };
        let passes = |f: &NewFile, seen| is_passed_over(&conn, f, seen).unwrap();
        for ext in ["jpg", "pdf"] {
            let (seen_now, changed) = (file(ext, Some("v1")), file(ext, Some("v2")));
            assert!(!passes(&seen_now, ALL), "{ext}");
            note_without_text(&conn, &seen_now, ALL).unwrap();
            note_without_text(&conn, &seen_now, ALL).unwrap();
            assert!(passes(&seen_now, ALL), "{ext}");
            assert!(!passes(&changed, ALL), "{ext}");
        }
        // Without scans a PDF is read the quick way, and what that gives isn't noted.
        let none = Pictures {
            scans: false,
            ..SCANS
        };
        note_without_text(&conn, &file("pdf", Some("v3")), none).unwrap();
        assert!(!passes(&file("pdf", Some("v3")), ALL));
        for never in [file("docx", Some("v1")), file("jpg", None)] {
            note_without_text(&conn, &never, ALL).unwrap();
            assert!(!passes(&never, ALL));
        }
        // Nobody's address is in the store.
        let kept: Vec<String> = conn
            .prepare("SELECT look FROM looks_without_text")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap();
        assert!(!kept.is_empty() && kept.iter().all(|k| !k.contains("example")));
    }

    #[test]
    fn a_photo_looked_at_before_is_described_only_when_that_was_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        let photo = |source_id| NewFile {
            source_id,
            ext: Some("jpg"),
            version: Some("v1"),
        };
        let with = |describe| Pictures { describe, ..ALL };
        let passes = |id, describe| is_passed_over(&conn, &photo(id), with(describe)).unwrap();
        note_without_text(&conn, &photo("older"), ALL).unwrap();
        assert!(passes("older", Describing::New) && !passes("older", Describing::All));
        for describe in [Describing::New, Describing::All] {
            assert!(!passes("new", describe));
        }
        // The model had nothing to say about it.
        note_without_text(&conn, &photo("older"), with(Describing::All)).unwrap();
        assert!(passes("older", Describing::All));
    }

    #[test]
    fn a_photo_isn_t_fetched_while_photos_aren_t_read() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        let file = |ext| NewFile {
            source_id: "gdrive:a@example.com:1",
            ext,
            version: Some("v1"),
        };
        for ext in crate::ingest::PHOTO_EXTS {
            assert!(is_passed_over(&conn, &file(Some(ext)), SCANS).unwrap());
            assert!(!is_passed_over(&conn, &file(Some(ext)), ALL).unwrap());
        }
        for ext in [Some("pdf"), Some("txt"), Some("gif"), None] {
            assert!(!is_passed_over(&conn, &file(ext), SCANS).unwrap());
        }
    }

    #[test]
    fn a_photo_without_text_is_only_explained_when_something_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        let why = |ext| why_without_text(&state, Some(ext)).unwrap();
        assert!(why("txt").unwrap().starts_with("No text found"));
        assert!(why("jpg").unwrap().contains("text recognition"));
        let choices = Choices {
            photos: false,
            ..Choices::default()
        };
        choices.write(&state.conn().unwrap()).unwrap();
        assert_eq!(why("jpg"), None);
    }

    #[test]
    fn looking_for_pictures_waits_for_the_text_recognition() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(dir.path(), KEY);
        look_for_pictures(&state).unwrap();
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
        assert!(matches!(ids[..], [Again::Connected(_)]));
        let epoch = state.store_epoch();
        with(&state, |again| again.failed.insert((epoch, ids[0].id())));
        assert!(waiting(&state).unwrap().is_empty());
        try_all_again(&state);
        assert_eq!(waiting(&state).unwrap(), ids);
    }
}
