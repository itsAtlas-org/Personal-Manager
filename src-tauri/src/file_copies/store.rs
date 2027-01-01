// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The copies as files: written, read and taken away.

use std::collections::HashSet;
use std::fs;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chacha20poly1305::{Key, KeyInit, XChaCha20Poly1305};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use zeroize::Zeroizing;

use super::{
    allowed, missed, settings_of, stamp, taken, About, Accounts, Gone, Keep, Settings, Why, A_MONTH,
};
use crate::backup::format::{
    ChunkedAeadReader, ChunkedAeadWriter, DEFAULT_CHUNK_SIZE, NONCE_PREFIX_LEN,
};
use crate::error::{Error, Result};
use crate::mods::ledger::{self, Mint};
use crate::paths;

/// The folder under PM's data folder that holds every store's copies.
pub const FOLDER: &str = "copies";
/// The folder they are in inside a backup, and so in a vault that was restored from one until
/// [`take_in`]. Not [`FOLDER`]: a vault can be PM's own folder.
pub const IN_A_BACKUP: &str = "cloud-copies";
/// What a file is called until its row is written.
const UNFINISHED: &str = "new";
/// One that is older than this was left by a PM that closed on the way.
const LEFT_AFTER: Duration = Duration::from_secs(60 * 60);
/// Higher levels pack a whole file hardly better and take many times as long.
const PACK_LEVEL: i32 = 3;
/// As much of a file's start is packed to see whether packing pays.
const TRIED: u64 = 8 << 20;
/// What is read is held in memory. A larger copy can only be [`save_as`]d.
const HELD: u64 = 500 << 20;

/// A copy, read.
pub struct Copy {
    pub bytes: Vec<u8>,
    /// What goes with the file: of an exported one the document as its own API describes it, which the
    /// editor needs, and of any other one the PDF the provider makes of it, which the reader shows.
    pub beside: Option<Vec<u8>>,
    pub ext: String,
    /// The type the source gave it.
    pub mime: String,
    /// The provider made the file from a document of its own.
    pub exported: bool,
    pub version: String,
    pub kept_at: String,
}

impl Copy {
    /// What the reader shows, and its extension.
    pub fn shown(self) -> (Vec<u8>, String) {
        match self.beside {
            Some(pdf) if !self.exported => (pdf, "pdf".into()),
            _ => (self.bytes, self.ext),
        }
    }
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
    /// Read once, and written away as it is read.
    pub bytes: Box<dyn Read + Send>,
    /// How long that is, when the source said.
    pub size: Option<u64>,
    /// As [`Copy::beside`].
    pub beside: Option<Vec<u8>>,
}

/// What became of one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    Yes,
    /// The account's settings are against it, or nobody asks for it any more.
    No,
}

/// A file written packed and encrypted, under a name for the meantime. It goes unless it [`Sealed::stays`].
struct Sealed {
    name: String,
    key: Zeroizing<[u8; 32]>,
    packed: bool,
    /// What was written, and what it takes up.
    size: u64,
    stored: u64,
    /// Names what was written: the same file has the same.
    mark: String,
    unfinished: PathBuf,
}

impl Sealed {
    fn stays(&self, folder: &Path) -> io::Result<()> {
        fs::rename(&self.unfinished, folder.join(&self.name))
    }
}

impl Drop for Sealed {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.unfinished);
    }
}

fn random<const N: usize>() -> Result<Zeroizing<[u8; N]>> {
    let mut fresh = Zeroizing::new([0u8; N]);
    getrandom::fill(fresh.as_mut_slice()).map_err(|e| Error::Other(format!("rng failure: {e}")))?;
    Ok(fresh)
}

/// What every piece of a file is bound to: its name, so that one file can't pass for another.
fn bound_to(name: &str) -> [u8; 32] {
    let mut hash = blake3::Hasher::new();
    hash.update(FOLDER.as_bytes());
    hash.update(b"\0");
    hash.update(name.as_bytes());
    *hash.finalize().as_bytes()
}

fn cipher(key: &[u8; 32]) -> XChaCha20Poly1305 {
    XChaCha20Poly1305::new(Key::from_slice(key))
}

/// Reads on, and knows at the end what it has read.
struct Marked<R> {
    from: R,
    hash: blake3::Hasher,
}

impl<R: Read> Read for Marked<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.from.read(buf)?;
        self.hash.update(&buf[..n]);
        Ok(n)
    }
}

/// Writes `plain` into `folder`, packed when that makes it smaller, and encrypted in pieces as a backup is:
/// whatever its size, little of it is in memory at a time. On disk: the start of the nonces, then the pieces.
fn seal(folder: &Path, plain: impl Read) -> Result<Sealed> {
    let mut plain = Marked {
        from: plain,
        hash: blake3::Hasher::new(),
    };
    let name = hex::encode(random::<16>()?.as_slice());
    let nonces = random::<NONCE_PREFIX_LEN>()?;
    let mut start = Vec::new();
    plain.by_ref().take(TRIED).read_to_end(&mut start)?;
    let packed = zstd::bulk::compress(&start, PACK_LEVEL)
        .is_ok_and(|smaller| smaller.len() <= start.len() / 20 * 19);
    let mut sealed = Sealed {
        unfinished: folder.join(format!("{name}.{UNFINISHED}")),
        key: random::<32>()?,
        name,
        packed,
        size: 0,
        stored: 0,
        mark: String::new(),
    };
    let mut file = BufWriter::new(fs::File::create(&sealed.unfinished)?);
    file.write_all(nonces.as_slice())?;
    let mut pieces = ChunkedAeadWriter::new(
        file,
        cipher(&sealed.key),
        nonces.as_slice(),
        bound_to(&sealed.name),
        DEFAULT_CHUNK_SIZE,
    )?;
    let mut whole = start.as_slice().chain(&mut plain);
    let file = if packed {
        let mut packing = zstd::stream::write::Encoder::new(pieces, PACK_LEVEL)?;
        sealed.size = io::copy(&mut whole, &mut packing)?;
        packing.finish()?.finish()?
    } else {
        sealed.size = io::copy(&mut whole, &mut pieces)?;
        pieces.finish()?
    };
    sealed.stored = file.get_ref().metadata()?.len();
    sealed.mark = plain.hash.finalize().to_hex().to_string();
    Ok(sealed)
}

/// Where a copy lies and what opens it.
struct Locked<'a> {
    path: &'a Path,
    name: &'a str,
    key: &'a [u8],
    packed: bool,
    size: u64,
}

impl Locked<'_> {
    /// Hands all of it to `to`. An error when it isn't whole: `to` may have a part of it by then.
    fn open(&self, to: &mut impl Write) -> io::Result<()> {
        let damaged = || io::Error::from(io::ErrorKind::InvalidData);
        let key = <&[u8; 32]>::try_from(self.key).map_err(|_| damaged())?;
        let mut file = BufReader::new(fs::File::open(self.path)?);
        let mut nonces = [0u8; NONCE_PREFIX_LEN];
        file.read_exact(&mut nonces)?;
        let pieces = ChunkedAeadReader::new(
            file,
            cipher(key),
            &nonces,
            bound_to(self.name),
            DEFAULT_CHUNK_SIZE,
        )
        .map_err(|_| damaged())?;
        // One byte more than there may be, so that the end is reached and proven.
        let most = self.size.saturating_add(1);
        let written = if self.packed {
            let unpacked = zstd::stream::read::Decoder::new(pieces)?;
            io::copy(&mut unpacked.take(most), to)?
        } else {
            io::copy(&mut pieces.take(most), to)?
        };
        if written == self.size {
            Ok(())
        } else {
            Err(damaged())
        }
    }

    /// Writes the first `of_it` bytes to `dest`, which is only replaced by all of them.
    fn save_as(&self, of_it: u64, dest: &Path) -> Result<()> {
        let folder = dest
            .parent()
            .ok_or_else(|| Error::Other("PM can't save a file there.".into()))?;
        let unfinished = folder.join(format!(".{}.{UNFINISHED}", self.name));
        let write = || -> io::Result<()> {
            let mut to = First {
                to: BufWriter::new(fs::File::create(&unfinished)?),
                left: of_it,
            };
            self.open(&mut to)?;
            to.flush()?;
            fs::rename(&unfinished, dest)
        };
        let written = write();
        if written.is_err() {
            let _ = fs::remove_file(&unfinished);
        }
        written.map_err(|e| match e.kind() {
            io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof => no_copy(),
            _ => e.into(),
        })
    }

    fn held(&self) -> Option<Vec<u8>> {
        let mut bytes = Vec::with_capacity(usize::try_from(self.size).ok()?);
        self.open(&mut bytes).ok()?;
        Some(bytes)
    }
}

/// The open store's folder. Not made here.
pub(crate) fn folder_of(conn: &Connection, data_dir: &Path) -> Result<Option<PathBuf>> {
    let store = ledger::read_store_id(conn).map_err(|e| Error::Other(e.to_string()))?;
    Ok(store.map(|store| data_dir.join(FOLDER).join(store)))
}

/// The open store's folder, with what a restored vault brought along in it.
pub(crate) fn folder_to_read(conn: &Connection, data_dir: &Path) -> Result<Option<PathBuf>> {
    take_in(conn, data_dir)?;
    folder_of(conn, data_dir)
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

/// What a copy's row says of it.
struct Row {
    file: String,
    key: Zeroizing<Vec<u8>>,
    packed: bool,
    size: u64,
    version: String,
    ext: String,
    mime: String,
    exported: bool,
    kept_at: String,
    beside: u64,
}

fn row_of(conn: &Connection, document_id: i64) -> Result<Option<Row>> {
    let row = conn.query_row(
        "SELECT file, key, packed, size, version, ext, COALESCE(mime, ''), exported, kept_at, beside \
         FROM file_copies WHERE document_id = ?1 AND file IS NOT NULL",
        [document_id],
        |r| {
            Ok(Row {
                file: r.get(0)?,
                key: Zeroizing::new(r.get(1)?),
                packed: r.get(2)?,
                size: r.get::<_, i64>(3)?.unsigned_abs(),
                version: r.get(4)?,
                ext: r.get(5)?,
                mime: r.get(6)?,
                exported: r.get(7)?,
                kept_at: r.get(8)?,
                beside: r.get::<_, i64>(9)?.unsigned_abs(),
            })
        },
    );
    Ok(row.optional()?)
}

impl Row {
    fn at<'a>(&'a self, path: &'a Path) -> Locked<'a> {
        Locked {
            path,
            name: &self.file,
            key: &self.key,
            packed: self.packed,
            size: self.size,
        }
    }

    /// How long the file itself is, without what lies beside it.
    fn of_the_file(&self) -> u64 {
        self.size.saturating_sub(self.beside)
    }
}

/// A document's copy and where its file is.
fn find(conn: &Connection, data_dir: &Path, document_id: i64) -> Result<Option<(PathBuf, Row)>> {
    let Some(row) = row_of(conn, document_id)? else {
        return Ok(None);
    };
    let there = || Ok::<_, Error>(folder_of(conn, data_dir)?.map(|folder| folder.join(&row.file)));
    let mut path = there()?;
    if path.as_ref().is_none_or(|path| !path.exists()) {
        take_in(conn, data_dir)?;
        path = there()?;
    }
    Ok(path.map(|path| (path, row)))
}

/// The copy of a document, if PM has one and it can be read. `conn` is asked for twice, and never while the
/// file is read.
pub fn read<G: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    document_id: i64,
) -> Option<Copy> {
    let (path, row) = find(&*conn().ok()?, data_dir, document_id).ok()??;
    if row.size > HELD {
        return None;
    }
    let Some(mut bytes) = row.at(&path).held() else {
        // Lost or damaged, or this store was last open on another computer: it is fetched again.
        if let Ok(conn) = conn() {
            let _ = let_go_of_file(&conn, document_id, &row.file);
        }
        return None;
    };
    let beside = usize::try_from(row.of_the_file())
        .ok()
        .filter(|file| row.beside > 0 && *file < bytes.len())
        .map(|file| bytes.split_off(file));
    Some(Copy {
        bytes,
        beside,
        ext: row.ext,
        mime: row.mime,
        exported: row.exported,
        version: row.version,
        kept_at: row.kept_at,
    })
}

/// What PM can say of a copy without reading it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Here {
    pub kept_at: String,
    pub size: u64,
    /// The extension of the file, which an exported one has from its export.
    pub ext: String,
}

pub fn here(conn: &Connection, document_id: i64) -> Result<Option<Here>> {
    Ok(row_of(conn, document_id)?.map(|row| Here {
        size: row.of_the_file(),
        kept_at: row.kept_at,
        ext: row.ext,
    }))
}

/// Passes on what comes first and drops the rest.
struct First<W> {
    to: W,
    left: u64,
}

impl<W: Write> Write for First<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let wanted = usize::try_from(self.left)
            .unwrap_or(usize::MAX)
            .min(buf.len());
        self.to.write_all(&buf[..wanted])?;
        self.left -= wanted as u64;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.to.flush()
    }
}

fn no_copy() -> Error {
    Error::Other("PM doesn't have a copy of this file any more.".into())
}

/// Save a document's copy as an ordinary file, of any size. `dest` is only replaced by all of it.
pub fn save_as<G: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    document_id: i64,
    dest: &Path,
) -> Result<()> {
    let (path, row) = find(&*conn()?, data_dir, document_id)?.ok_or_else(no_copy)?;
    row.at(&path).save_as(row.of_the_file(), dest)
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
        size,
        beside,
    } = file;
    let may = |conn: &Connection, size| -> Result<Option<(String, Settings)>> {
        let about = About {
            source_id: &source_id,
            name: &name,
            mime: &mime,
            size,
        };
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
        if may(&conn, size)?.is_none() {
            return Ok(Kept::No);
        }
        make_folder(&conn, data_dir)?
    };
    // One file for both: they come and go together.
    let beside = beside.unwrap_or_default();
    let sealed = seal(&folder, bytes.chain(beside.as_slice()))?;
    let beside = beside.len() as u64;
    let conn = conn()?;
    // Asked again: the settings, the account or the document may have changed meanwhile.
    let Some((account_id, settings)) = may(&conn, Some(sealed.size - beside))? else {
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
    let others = taken(&tx, &account_id)?.saturating_sub(freed.unsigned_abs());
    if others + sealed.stored > settings.space() {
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
                 packed, size, stored, kept_at, seen, beside) \
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14 \
             WHERE EXISTS(SELECT 1 FROM documents WHERE id = ?1) \
             ON CONFLICT(document_id) DO UPDATE SET account_id = excluded.account_id, \
                 file = excluded.file, key = excluded.key, version = excluded.version, \
                 ext = excluded.ext, mime = excluded.mime, exported = excluded.exported, \
                 packed = excluded.packed, size = excluded.size, stored = excluded.stored, \
                 kept_at = excluded.kept_at, seen = excluded.seen, \
                 beside = excluded.beside, gone_at = NULL, missed_version = NULL, \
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
                i64::try_from(sealed.stored).unwrap_or(i64::MAX),
                stamp(now),
                seen,
                i64::try_from(beside).unwrap_or(0),
            ],
        )?;
    if written == 0 {
        return Ok(Kept::No);
    }
    // Under the guard, so that `sweep` never finds a file by its name that has no row yet.
    sealed.stays(&folder)?;
    tx.commit()?;
    if let Some(old) = old {
        let _ = fs::remove_file(folder.join(old));
    }
    Ok(Kept::Yes)
}

/// A file beside the copies that another table names: what a document said before PM saved over it, or an
/// export file of the person's (`health::kept`).
pub(crate) struct Aside {
    pub file: String,
    pub key: Zeroizing<Vec<u8>>,
    pub packed: bool,
    pub size: i64,
    /// Names what is in it: the same file has the same. Empty where nobody asks.
    pub mark: String,
}

impl Aside {
    fn at<'a>(&'a self, path: &'a Path) -> Locked<'a> {
        Locked {
            path,
            name: &self.file,
            key: &self.key,
            packed: self.packed,
            size: self.size.unsigned_abs(),
        }
    }

    /// Whether it can only be [`Aside::save_as`]d.
    pub(crate) fn is_too_large_to_read(&self) -> bool {
        self.size.unsigned_abs() > HELD
    }

    /// The file again, or `None` when it is gone or damaged.
    pub(crate) fn read(&self, folder: &Path) -> Option<Vec<u8>> {
        self.at(&folder.join(&self.file)).held()
    }

    /// Save it as an ordinary file, of any size. `dest` is only replaced by all of it.
    pub(crate) fn save_as(&self, folder: &Path, dest: &Path) -> Result<()> {
        self.at(&folder.join(&self.file))
            .save_as(self.size.unsigned_abs(), dest)
    }
}

/// Put what `plain` holds beside the copies, packed and encrypted as they are. `name_it` writes down its name
/// and key, and says whether it did. `conn` is asked for twice, and never while the file is written.
pub(crate) fn set_aside<G: std::ops::Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    plain: impl Read,
    name_it: impl FnOnce(&Connection, &Aside) -> Result<bool>,
) -> Result<()> {
    if paths::data_dir_is_purged() {
        return Ok(());
    }
    let folder = make_folder(&*conn()?, data_dir)?;
    let sealed = seal(&folder, plain)?;
    let aside = Aside {
        file: sealed.name.clone(),
        key: Zeroizing::new(sealed.key.to_vec()),
        packed: sealed.packed,
        size: i64::try_from(sealed.size).unwrap_or(i64::MAX),
        mark: sealed.mark.clone(),
    };
    let conn = conn()?;
    let tx = conn.unchecked_transaction()?;
    if name_it(&tx, &aside)? {
        sealed.stays(&folder)?;
        tx.commit()?;
    }
    Ok(())
}

/// The names of the files `conn` has that a backup takes along, when it has their rows: the copies, and the
/// person's own export files.
pub(crate) fn names(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT file FROM file_copies WHERE file IS NOT NULL UNION ALL SELECT file FROM health_files",
    )?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// Whether that is what a copy is called in a backup.
pub(crate) fn is_in_a_backup(path: &str) -> bool {
    path.split_once('/')
        .is_some_and(|(folder, _)| folder == IN_A_BACKUP)
}

/// The copies a vault brought along from a backup go where this computer has them. Does nothing when there
/// are none.
fn take_in(conn: &Connection, data_dir: &Path) -> Result<()> {
    let brought = conn
        .path()
        .and_then(|store| Some(Path::new(store).parent()?.join(IN_A_BACKUP)))
        .filter(|folder| folder.is_dir());
    let Some(brought) = brought else {
        return Ok(());
    };
    if paths::data_dir_is_purged() {
        return Ok(());
    }
    let folder = make_folder(conn, data_dir)?;
    for name in names(conn)? {
        let (from, to) = (brought.join(&name), folder.join(&name));
        if to.exists() || fs::rename(&from, &to).is_ok() {
            continue;
        }
        // On another disk. Under its name only once all of it is there.
        let unfinished = folder.join(format!("{name}.{UNFINISHED}"));
        match fs::copy(&from, &unfinished).and_then(|_| fs::rename(&unfinished, &to)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => {
                let _ = fs::remove_file(&unfinished);
                return Err(e.into());
            }
            _ => {}
        }
    }
    fs::remove_dir_all(&brought)?;
    Ok(())
}

/// Bring the copies in line with their documents: what is gone at its source for as long as the account's
/// settings say, what no account reads any more, and every file nothing names any more, go.
pub fn sweep(conn: &Connection, data_dir: &Path, now: DateTime<Utc>) -> Result<()> {
    take_in(conn, data_dir)?;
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
        let mut stmt = conn.prepare(&format!(
            "SELECT c.document_id, l.source_id FROM file_copies c \
             JOIN document_locations l ON l.document_id = c.document_id WHERE {}",
            super::source::IN_THE_CLOUD,
        ))?;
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

/// Delete the files no row names any more.
pub(crate) fn sweep_files(conn: &Connection, data_dir: &Path) -> Result<()> {
    let Some(folder) = folder_of(conn, data_dir)? else {
        return Ok(());
    };
    let Ok(entries) = fs::read_dir(&folder) else {
        return Ok(());
    };
    let named: HashSet<String> = {
        let mut stmt = conn.prepare(
            "SELECT file FROM file_copies WHERE file IS NOT NULL \
             UNION ALL SELECT file FROM document_versions WHERE file IS NOT NULL \
             UNION ALL SELECT file FROM health_files",
        )?;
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

/// How many copies the open store has, and what they take up.
pub(crate) fn count_of(conn: &Connection) -> Result<(u64, u64)> {
    let (files, bytes): (i64, i64) = conn.query_row(
        "SELECT count(*), COALESCE(sum(stored), 0) FROM file_copies WHERE file IS NOT NULL",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok((files.unsigned_abs(), bytes.unsigned_abs()))
}

/// What a backup's files take up in it: the copies when it has those, and the person's export files when it has
/// those, which count as they were before they were packed.
pub(crate) fn bytes_of(conn: &Connection, copies: bool, exports: bool) -> Result<u64> {
    let mut all = if copies { count_of(conn)?.1 } else { 0 };
    if exports {
        let bytes: i64 =
            conn.query_row("SELECT COALESCE(sum(size), 0) FROM health_files", [], |r| {
                r.get(0)
            })?;
        all = all.saturating_add(bytes.unsigned_abs());
    }
    Ok(all)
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
