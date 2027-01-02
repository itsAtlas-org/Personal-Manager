// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The pictures in PM's own documents.
//!
//! Each is a file in the vault's `pictures` folder, named after its own bytes and encrypted as the notes
//! beside it are, and a document points at it as any Markdown does: `![what it shows](pictures/<name>)`
//! (`src/lib/docEditor/picture.ts` has the page's half). So a picture is in a backup, goes along when the
//! vault moves or its key changes, and is in the readable export, where the address finds the file
//! (INVARIANTS.md I-15).
//!
//! Only the texts say which pictures are used, those typed and not saved yet too (`document_drafts.rs`). One
//! that none has named for [`KEEP_UNUSED`] is removed ([`tidy`]); until then Undo, an older copy of a document
//! or a paste still finds it.
//!
//! PM never fetches a picture from an address. What is added comes from the clipboard or from a file somebody
//! chose, and is kept only when its first bytes are those of a kind PM shows.

use std::borrow::Cow;
use std::collections::BTreeSet;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use chrono::{DateTime, TimeDelta, Utc};
use regex::Regex;
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::vault::hold::HeldFor;
use crate::vault::{MarkdownCipher, ENCRYPTED_SUFFIX};
use crate::{ingest, AppState};

/// The most one picture can weigh.
pub(crate) const MAX_BYTES: u64 = 25 * 1024 * 1024;

/// How long a picture that no document has any more is kept.
const KEEP_UNUSED: TimeDelta = TimeDelta::days(30);

const TIDY_EVERY: TimeDelta = TimeDelta::days(7);
/// How often PM looks whether that is due.
const LOOK_EVERY: Duration = Duration::from_secs(60 * 60);
const TIDIED_AT: &str = "pictures_tidied_at";

static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"pictures/([0-9a-f]{32}\.(?:png|jpg|gif|webp))\b").expect("a valid pattern")
});
static IN_TEXT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"!\[([^\[\]\\|<>&`\n]*)(?:\\?\|[1-9][0-9]{1,3})?\]\(pictures/[0-9a-f]{32}\.(?:png|jpg|gif|webp)\)",
    )
    .expect("a valid pattern")
});

/// The kinds every one of PM's web views draws, by their first bytes.
fn kind_of(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, ..] => Some("png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("jpg"),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some("gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        _ => None,
    }
}

/// Whether `name` is one PM gives a picture. Everything that turns a name into a path asks this first.
pub(crate) fn is_name(name: &str) -> bool {
    name.split_once('.').is_some_and(|(stem, kind)| {
        stem.len() == 32
            && stem.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            && matches!(kind, "png" | "jpg" | "gif" | "webp")
    })
}

/// The pictures a text names.
fn named_in(text: &str) -> impl Iterator<Item = &str> {
    NAMED
        .captures_iter(text)
        .filter_map(|found| found.get(1).map(|name| name.as_str()))
}

/// `text` with each of its pictures as the words that say what it shows.
pub(crate) fn as_words(text: &str) -> Cow<'_, str> {
    IN_TEXT.replace_all(text, "$1")
}

/// The file of a picture under each of the two names it can have: one that was saved before the vault's files
/// were encrypted, or stopped being, keeps the name it was given (`ingest::convert_bytes`).
fn files(vault: &Path, name: &str) -> [PathBuf; 2] {
    let folder = vault.join(ingest::PICTURES_SUBDIR);
    [
        folder.join(format!("{name}{ENCRYPTED_SUFFIX}")),
        folder.join(name),
    ]
}

/// What became of a picture that was to be added.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Added {
    Kept {
        name: String,
    },
    /// It is no picture, or of a kind PM can't show.
    UnknownKind,
    /// It is over [`MAX_BYTES`].
    TooLarge,
}

/// Keep a picture. The same one again is the same file. Blocking, with no DB guard held.
pub(crate) fn add(state: &AppState, bytes: &[u8]) -> Result<Added> {
    if bytes.len() as u64 > MAX_BYTES {
        return Ok(Added::TooLarge);
    }
    let Some(kind) = kind_of(bytes) else {
        return Ok(Added::UnknownKind);
    };
    let name = format!("{}.{kind}", &ingest::hex_digest(bytes)[..32]);
    let hold = state.hold_vault(HeldFor::AMoment)?;
    let conn = state.conn()?;
    let already = files(&hold.vault, &name)
        .iter()
        .any(|file| hold.cipher.read_bytes(file).is_ok_and(|was| was == bytes));
    if !already {
        let folder = hold.vault.join(ingest::PICTURES_SUBDIR);
        std::fs::create_dir_all(&folder)?;
        let file = folder.join(hold.cipher.on_disk_name(&name));
        hold.cipher.write_bytes_to(&file, bytes)?;
    }
    conn.execute(
        "INSERT INTO pictures(name, added_at) VALUES (?1, ?2) \
         ON CONFLICT(name) DO UPDATE SET unused_since = NULL",
        params![name, Utc::now().to_rfc3339()],
    )?;
    Ok(Added::Kept { name })
}

/// Whether the vault still has the picture of this name.
pub(crate) fn is_kept(state: &AppState, name: &str) -> Result<bool> {
    let (vault, _) = state.markdown_io_to_read()?;
    Ok(is_name(name) && files(&vault, name).iter().any(|file| file.is_file()))
}

/// Keep the picture in a file somebody chose or dropped. `path` comes from the page.
pub(crate) fn add_file(state: &AppState, path: &str) -> Result<Added> {
    let path = crate::pathguard::sanitize_source(path)?;
    let about = std::fs::metadata(&path)?;
    if !about.is_file() {
        return Ok(Added::UnknownKind);
    }
    if about.len() > MAX_BYTES {
        return Ok(Added::TooLarge);
    }
    add(state, &std::fs::read(&path)?)
}

/// A picture's bytes, or `None` when the vault has no such picture.
pub(crate) fn read(state: &AppState, name: &str) -> Result<Option<Vec<u8>>> {
    if !is_name(name) {
        return Ok(None);
    }
    let (vault, cipher) = state.markdown_io_to_read()?;
    for file in files(&vault, name) {
        match cipher.read_bytes(&file) {
            Ok(bytes) => return Ok(Some(bytes)),
            Err(Error::Io(e)) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(None)
}

/// The pictures `text` names are used again. Every save of a document says so in its own transaction, or a
/// [`tidy`] that had read the vault before it would take them for unused.
pub(crate) fn used(conn: &Connection, text: &str) -> Result<()> {
    for name in named_in(text).collect::<BTreeSet<_>>() {
        conn.execute(
            "UPDATE pictures SET unused_since = NULL WHERE name = ?1 AND unused_since IS NOT NULL",
            params![name],
        )?;
    }
    Ok(())
}

/// Every picture a text in the vault names, or `None` when one of the texts can't be read: then PM can't know.
fn named_in_the_vault(vault: &Path, cipher: &MarkdownCipher) -> Result<Option<BTreeSet<String>>> {
    let (texts, unseen) = ingest::walk_vault_markdown(vault)?;
    if unseen > 0 {
        return Ok(None);
    }
    let mut named = BTreeSet::new();
    for text in texts {
        match cipher.read_bytes(&text.path) {
            Ok(bytes) => named.extend(named_in(&String::from_utf8_lossy(&bytes)).map(String::from)),
            // Deleted since the walk.
            Err(Error::Io(e)) if e.kind() == ErrorKind::NotFound => {}
            Err(_) => return Ok(None),
        }
    }
    Ok(Some(named))
}

/// Write down which pictures no text names any more, and remove those that none has for [`KEEP_UNUSED`].
/// Returns how many went. Reads every text in the vault, so it is for the background. Nothing is removed when
/// part of the vault can't be read.
pub(crate) fn tidy(state: &AppState, now: DateTime<Utc>) -> Result<usize> {
    let epoch = state.store_epoch();
    let (vault, cipher) = state.markdown_io_to_read()?;
    let (pictures, unseen) = ingest::walk_vault_bytes(&vault, ingest::PICTURES_SUBDIR)?;
    if unseen > 0 || pictures.is_empty() {
        return Ok(0);
    }
    // What was typed and not saved first: saved meanwhile, it is in the vault by the time that is read.
    let typed = crate::document_drafts::texts(&*state.conn()?)?;
    let Some(mut named) = named_in_the_vault(&vault, &cipher)? else {
        return Ok(0);
    };
    named.extend(
        typed
            .iter()
            .flat_map(|text| named_in(text))
            .map(String::from),
    );
    let there: BTreeSet<String> = pictures
        .iter()
        .filter_map(|file| file.path.file_name()?.to_str())
        .map(MarkdownCipher::logical_name)
        .filter(|name| is_name(name))
        .collect();

    let hold = state.hold_same_vault(HeldFor::AMoment, epoch)?;
    let conn = state.conn()?;
    let mut gone = 0;
    for name in there {
        conn.execute(
            "INSERT INTO pictures(name, added_at) VALUES (?1, ?2) ON CONFLICT(name) DO NOTHING",
            params![name, now.to_rfc3339()],
        )?;
        if named.contains(&name) {
            conn.execute(
                "UPDATE pictures SET unused_since = NULL WHERE name = ?1",
                params![name],
            )?;
            continue;
        }
        // One that a save has named since the texts were read has no date any more, and is given a new one:
        // the next look finds it in that text.
        conn.execute(
            "UPDATE pictures SET unused_since = COALESCE(unused_since, ?2) WHERE name = ?1",
            params![name, now.to_rfc3339()],
        )?;
        let since: String = conn.query_row(
            "SELECT unused_since FROM pictures WHERE name = ?1",
            params![name],
            |r| r.get(0),
        )?;
        let over =
            DateTime::parse_from_rfc3339(&since).is_ok_and(|at| now - at.to_utc() > KEEP_UNUSED);
        if over && remove(&hold.vault, &name) {
            conn.execute("DELETE FROM pictures WHERE name = ?1", params![name])?;
            gone += 1;
        }
    }
    Ok(gone)
}

/// Whether nothing is left of it.
fn remove(vault: &Path, name: &str) -> bool {
    files(vault, name)
        .iter()
        .all(|file| match std::fs::remove_file(file) {
            Ok(()) => true,
            Err(e) => e.kind() == ErrorKind::NotFound,
        })
}

/// Tidy once a week while PM is open.
pub fn spawn_tidying(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(LOOK_EVERY).await;
            let worker = app.clone();
            // Nobody asked for it, and it is tried again: what goes wrong isn't worth a word.
            let _ = spawn_blocking_result("pictures", move || {
                let state = worker.state::<AppState>();
                let now = Utc::now();
                let last = crate::db::get_setting_time(&*state.conn()?, TIDIED_AT);
                if last.is_some_and(|at| at <= now && now - at < TIDY_EVERY) {
                    return Ok(());
                }
                tidy(&state, now)?;
                let conn = state.conn()?;
                crate::db::set_setting(&conn, TIDIED_AT, &now.to_rfc3339())
            })
            .await;
        }
    });
}

#[cfg(test)]
mod tests;
