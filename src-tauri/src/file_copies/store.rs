// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The copies as files: written, read and taken away.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use zeroize::Zeroizing;

use super::{
    allowed, missed, settings_of, stamp, taken, About, Accounts, Gone, Keep, Settings, Why, A_MONTH,
};
use crate::error::{Error, Result};
use crate::mods::ledger::{self, Mint};
use crate::paths;
use crate::vault::crypto;

/// The folder under PM's data folder that holds every store's copies.
pub const FOLDER: &str = "copies";
/// What a file is called until its row is written.
const UNFINISHED: &str = "new";
/// One that is older than this was left by a PM that closed on the way.
const LEFT_AFTER: Duration = Duration::from_secs(60 * 60);
/// Higher levels pack a whole file hardly better and take many times as long.
const PACK_LEVEL: i32 = 3;

/// A copy, read.
pub struct Copy {
    pub bytes: Vec<u8>,
    pub ext: String,
    /// The type the source gave it.
    pub mime: String,
    /// The provider made the file from a document of its own.
    pub exported: bool,
    pub version: String,
    pub kept_at: String,
}

/// A file just fetched, to be kept.
pub struct Incoming {
    pub document_id: i64,
    pub source_id: String,
    pub name: String,
    pub mime: String,
    /// The source's word for it, asked before the bytes were.
    pub version: String,
    pub ext: String,
    pub exported: bool,
    pub bytes: Vec<u8>,
}

/// What became of one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    Yes,
    /// The account's settings are against it, or nobody asks for it any more.
    No,
}

/// A copy packed and encrypted, before it has a name on disk.
struct Sealed {
    name: String,
    key: Zeroizing<[u8; 32]>,
    packed: bool,
    size: u64,
    bytes: Vec<u8>,
}

fn random<const N: usize>() -> Result<Zeroizing<[u8; N]>> {
    let mut fresh = Zeroizing::new([0u8; N]);
    getrandom::fill(fresh.as_mut_slice()).map_err(|e| Error::Other(format!("rng failure: {e}")))?;
    Ok(fresh)
}

/// The name is part of what is encrypted, so that one file can't pass for another.
fn seal(bytes: Vec<u8>) -> Result<Sealed> {
    let name = hex::encode(random::<16>()?.as_slice());
    let key = random::<32>()?;
    let size = bytes.len() as u64;
    let smaller = zstd::bulk::compress(&bytes, PACK_LEVEL)
        .ok()
        .filter(|packed| packed.len() as u64 <= size / 20 * 19);
    let packed = smaller.is_some();
    let plain = match smaller {
        Some(smaller) => {
            drop(bytes);
            smaller
        }
        None => bytes,
    };
    let bytes = crypto::encrypt(&plain, &key, FOLDER, &name)?;
    Ok(Sealed {
        name,
        key,
        packed,
        size,
        bytes,
    })
}

fn open(path: &Path, name: &str, key: &[u8; 32], packed: bool, size: usize) -> Option<Vec<u8>> {
    let plain = crypto::decrypt(&fs::read(path).ok()?, key, FOLDER, name).ok()?;
    let bytes = if packed {
        zstd::bulk::decompress(&plain, size).ok()?
    } else {
        plain
    };
    (bytes.len() == size).then_some(bytes)
}

/// The open store's folder. Not made here.
fn folder_of(conn: &Connection, data_dir: &Path) -> Result<Option<PathBuf>> {
    let store = ledger::read_store_id(conn).map_err(|e| Error::Other(e.to_string()))?;
    Ok(store.map(|store| data_dir.join(FOLDER).join(store)))
}

/// The open store's folder, made when it isn't there. Never PM's own folder: after "remove PM completely"
/// that one is gone on purpose.
fn make_folder(conn: &Connection, data_dir: &Path) -> Result<PathBuf> {
    let store = ledger::store_id_for(conn, Mint::Always)
        .map_err(|e| Error::Other(e.to_string()))?
        .ok_or_else(|| Error::Other("this vault has no id".into()))?;
    let all = data_dir.join(FOLDER);
    let folder = all.join(store);
    for dir in [&all, &folder] {
        match fs::create_dir(dir) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e.into()),
            _ => {}
        }
    }
    Ok(folder)
}

/// The copy of a document, if PM has one and it can be read. `conn` is asked for twice, and never while the
/// file is read.
pub fn read<G: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    document_id: i64,
) -> Option<Copy> {
    type Row = (
        String,
        Vec<u8>,
        bool,
        i64,
        String,
        String,
        String,
        bool,
        String,
    );
    let (path, row) = {
        let conn = conn().ok()?;
        let row: Row = conn
            .query_row(
                "SELECT file, key, packed, size, version, ext, COALESCE(mime, ''), exported, kept_at \
                 FROM file_copies WHERE document_id = ?1 AND file IS NOT NULL",
                [document_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                    ))
                },
            )
            .optional()
            .ok()??;
        (folder_of(&conn, data_dir).ok()??.join(&row.0), row)
    };
    let (name, key, packed, size, version, ext, mime, exported, kept_at) = row;
    let key = Zeroizing::new(key);
    let size = usize::try_from(size).ok()?;
    let bytes = <&[u8; 32]>::try_from(key.as_slice())
        .ok()
        .and_then(|key| open(&path, &name, key, packed, size));
    let Some(bytes) = bytes else {
        // Lost or damaged, or this store was last open on another computer: it is fetched again.
        if let Ok(conn) = conn() {
            let _ = let_go_of_file(&conn, document_id, &name);
        }
        return None;
    };
    Some(Copy {
        bytes,
        ext,
        mime,
        exported,
        version,
        kept_at,
    })
}

fn let_go_of_file(conn: &Connection, document_id: i64, name: &str) -> Result<()> {
    conn.execute(
        "UPDATE file_copies SET file = NULL, key = NULL, version = NULL, stored = 0, size = 0 \
         WHERE document_id = ?1 AND file = ?2",
        params![document_id, name],
    )?;
    Ok(())
}

/// Keep a fetched file in place of the copy there was. `conn` is asked for twice, and gives an error when
/// another vault was opened meanwhile.
pub fn keep<G: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    file: Incoming,
    now: DateTime<Utc>,
) -> Result<Kept> {
    if paths::data_dir_is_purged() {
        return Ok(Kept::No);
    }
    let Incoming {
        document_id,
        source_id,
        name,
        mime,
        version,
        ext,
        exported,
        bytes,
    } = file;
    let about = About {
        source_id: &source_id,
        name: &name,
        mime: &mime,
        size: Some(bytes.len() as u64),
    };
    let may = |conn: &Connection| -> Result<Option<(String, Settings)>> {
        let Some(account_id) = super::account_of(conn, &source_id)? else {
            return Ok(None);
        };
        let settings = settings_of(conn, &account_id)?;
        if settings.keep == Keep::Nothing {
            return Ok(None);
        }
        if let Err(why) = allowed(&settings, &about) {
            let seen = super::seen(conn, &source_id)?;
            missed(conn, document_id, &account_id, seen.as_deref(), why, now)?;
            return Ok(None);
        }
        Ok(Some((account_id, settings)))
    };
    let folder = {
        let conn = conn()?;
        if may(&conn)?.is_none() {
            return Ok(Kept::No);
        }
        make_folder(&conn, data_dir)?
    };
    let sealed = seal(bytes)?;
    let unfinished = folder.join(format!("{}.{UNFINISHED}", sealed.name));
    let finish = || -> Result<Kept> {
        fs::write(&unfinished, &sealed.bytes)?;
        let conn = conn()?;
        // Asked again: the settings, the account or the document may have changed meanwhile.
        let Some((account_id, settings)) = may(&conn)? else {
            return Ok(Kept::No);
        };
        let tx = conn.unchecked_transaction()?;
        let old: Option<(Option<String>, i64)> = tx
            .query_row(
                "SELECT file, stored FROM file_copies WHERE document_id = ?1",
                [document_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (old, freed) = old.unwrap_or_default();
        let seen = super::seen(&tx, &source_id)?;
        let stored = sealed.bytes.len() as u64;
        let others = taken(&tx, &account_id)?.saturating_sub(freed.unsigned_abs());
        if others + stored > settings.space() {
            missed(
                &tx,
                document_id,
                &account_id,
                seen.as_deref(),
                Why::NoRoom,
                now,
            )?;
            tx.commit()?;
            return Ok(Kept::No);
        }
        let written = tx.execute(
            "INSERT INTO file_copies(document_id, account_id, file, key, version, ext, mime, exported, \
                 packed, size, stored, kept_at, seen) \
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 \
             WHERE EXISTS(SELECT 1 FROM documents WHERE id = ?1) \
             ON CONFLICT(document_id) DO UPDATE SET account_id = excluded.account_id, \
                 file = excluded.file, key = excluded.key, version = excluded.version, \
                 ext = excluded.ext, mime = excluded.mime, exported = excluded.exported, \
                 packed = excluded.packed, size = excluded.size, stored = excluded.stored, \
                 kept_at = excluded.kept_at, seen = excluded.seen, gone_at = NULL, missed_version = NULL, \
                 missed_why = NULL, missed_at = NULL",
            params![
                document_id,
                account_id,
                sealed.name,
                sealed.key.as_slice(),
                version,
                ext,
                mime,
                exported,
                sealed.packed,
                i64::try_from(sealed.size).unwrap_or(i64::MAX),
                i64::try_from(stored).unwrap_or(i64::MAX),
                stamp(now),
                seen,
            ],
        )?;
        if written == 0 {
            return Ok(Kept::No);
        }
        // Under the guard, so that `sweep` never finds a file by its name that has no row yet.
        fs::rename(&unfinished, folder.join(&sealed.name))?;
        tx.commit()?;
        if let Some(old) = old {
            let _ = fs::remove_file(folder.join(old));
        }
        Ok(Kept::Yes)
    };
    let kept = finish();
    if !matches!(kept, Ok(Kept::Yes)) {
        let _ = fs::remove_file(&unfinished);
    }
    kept
}

/// Bring the copies in line with their documents: what is gone at its source for as long as the account's
/// settings say, what no account reads any more, and every file nothing names any more, go.
pub fn sweep(conn: &Connection, data_dir: &Path, now: DateTime<Utc>) -> Result<()> {
    // A place that can't be reached now isn't gone.
    const THERE: &str = "EXISTS(SELECT 1 FROM document_locations l \
         WHERE l.document_id = file_copies.document_id AND l.source_state <> 'source_missing')";
    conn.execute(
        &format!("UPDATE file_copies SET gone_at = NULL WHERE gone_at IS NOT NULL AND {THERE}"),
        [],
    )?;
    conn.execute(
        &format!("UPDATE file_copies SET gone_at = ?1 WHERE gone_at IS NULL AND NOT {THERE}"),
        [stamp(now)],
    )?;
    // Imported in full since: the vault has it.
    conn.execute(
        "DELETE FROM file_copies WHERE document_id IN \
         (SELECT id FROM documents WHERE source_type IS NOT 'index_only')",
        [],
    )?;
    let gone: Vec<(i64, String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT document_id, account_id, gone_at FROM file_copies WHERE gone_at IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    for (id, account_id, since) in gone {
        let over = match settings_of(conn, &account_id)?.gone {
            Gone::AtOnce => true,
            Gone::ForGood => false,
            Gone::AMonth => super::read_stamp(&since).is_none_or(|since| now - since >= A_MONTH),
        };
        if over {
            conn.execute("DELETE FROM file_copies WHERE document_id = ?1", [id])?;
        }
    }
    let_go_of_unread(conn)?;
    sweep_files(conn, data_dir)
}

/// The copies of what no account reads any more, such as a shared drive that was unticked.
fn let_go_of_unread(conn: &Connection) -> Result<()> {
    let places: Vec<(i64, String)> = {
        let mut stmt = conn.prepare(
            "SELECT c.document_id, l.source_id FROM file_copies c \
             JOIN document_locations l ON l.document_id = c.document_id \
             WHERE l.source_id LIKE 'gdrive:%'",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    let mut accounts = Accounts::default();
    let (mut all, mut read) = (HashSet::new(), HashSet::new());
    for (id, source_id) in places {
        all.insert(id);
        if accounts.of(conn, &source_id)?.is_some() {
            read.insert(id);
        }
    }
    for id in all.difference(&read) {
        conn.execute("DELETE FROM file_copies WHERE document_id = ?1", [id])?;
    }
    Ok(())
}

fn sweep_files(conn: &Connection, data_dir: &Path) -> Result<()> {
    let Some(folder) = folder_of(conn, data_dir)? else {
        return Ok(());
    };
    let Ok(entries) = fs::read_dir(&folder) else {
        return Ok(());
    };
    let named: HashSet<String> = {
        let mut stmt = conn.prepare("SELECT file FROM file_copies WHERE file IS NOT NULL")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let being_written = name.ends_with(&format!(".{UNFINISHED}"))
            && entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|at| SystemTime::now().duration_since(at).ok())
                .is_none_or(|age| age < LEFT_AFTER);
        if !named.contains(&name) && !being_written {
            let _ = fs::remove_file(entry.path());
        }
    }
    // Only when nothing is in it.
    let _ = fs::remove_dir(&folder);
    Ok(())
}

/// What every store's copies take up on this computer.
pub fn bytes(data_dir: &Path) -> u64 {
    files(data_dir)
        .iter()
        .filter_map(|path| fs::metadata(path).ok())
        .map(|m| m.len())
        .sum()
}

/// Delete every copy on this computer, whichever store's: for "Remove PM data".
pub fn clear(data_dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(data_dir.join(FOLDER)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn files(data_dir: &Path) -> Vec<PathBuf> {
    let inside = |dir: &Path| -> Vec<PathBuf> {
        fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .collect()
    };
    inside(&data_dir.join(FOLDER))
        .iter()
        .flat_map(|store| inside(store))
        .collect()
}
