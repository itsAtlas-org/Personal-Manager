// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Copies of cloud files on this computer, so that they open at once and without the internet
//! (INVARIANTS.md I-53), for Google Drive and OneDrive. [`source`] alone knows which of them it is.
//!
//! **Which.** Each account has its own [`Settings`]: the files the person opens in PM, every file the
//! account syncs, or none, and limits for both. [`allowed`] is the one place that knows them.
//!
//! **Where.** `data_dir/copies/<store id>/<name>`, outside the vault and so in no copy of it: a file here
//! can always be fetched again. Each is packed when that makes it smaller and encrypted with a key of its
//! own, in any vault, piece by piece while it arrives, so its size doesn't matter to the memory, and the key is in the store (`file_copies`). So a change of the vault's key has
//! nothing to do here, a document that is deleted makes its copy unreadable with it, and a file without a
//! row is rubbish that [`sweep`] takes away. The rows and the files leave only in a backup, and only when
//! the person wants that (`backup::strip`, `backup::pack`).
//!
//! **Which version.** A copy knows the source's word for what it was made from (`version`, as
//! `document_locations.source_content_hash`). When the sync has seen another one, [`fetch`] brings the file
//! again. While the source can be asked, the reader shows the copy only when the source says the same
//! version; when it can't, the reader says that this is PM's copy and from when.
//!
//! Nothing here fails what the person was doing: a copy that can't be read counts as none.

pub mod fetch;
pub mod source;
mod store;

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db;
use crate::error::{Error, Result};

pub use store::{bytes, clear, here, keep, read, save_as, sweep, Copy, Here, Incoming, FOLDER};
pub(crate) use store::{
    bytes_of, count_of, folder_of, folder_to_read, is_in_a_backup, names, set_aside, sweep_files,
    Aside, IN_A_BACKUP,
};

/// Which files of an account PM keeps a copy of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Keep {
    Nothing,
    /// The ones opened in PM.
    Opened,
    Everything,
}

/// How long a copy stays once the file is gone at its source.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Gone {
    AtOnce,
    AMonth,
    ForGood,
}

/// What becomes of a document that was changed both in PM and where it lives (`connected_edit::send`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BothChanged {
    /// Both changes go in. In a paragraph that both changed, the later one stands.
    Join,
    /// The later one stands, all of it.
    Latest,
    /// The source's stands, and the one made here becomes a document of PM's own.
    Apart,
    /// The person chooses, for each paragraph that both changed.
    Ask,
}

/// How long PM keeps what a document said before it was saved over.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Earlier {
    AMonth,
    ThreeMonths,
    ForGood,
}

impl Earlier {
    /// `None`: until the person deletes it.
    pub fn lasts(self) -> Option<TimeDelta> {
        match self {
            Self::AMonth => Some(A_MONTH),
            Self::ThreeMonths => Some(TimeDelta::days(90)),
            Self::ForGood => None,
        }
    }
}

/// What an account's person chose, as it is stored and as the page sends it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub keep: Keep,
    /// The largest file, in MB. 0: any.
    pub largest_mb: u32,
    /// Pictures, videos and sound too.
    pub media: bool,
    /// Files other people shared with the account too.
    pub shared: bool,
    /// The most the account's copies may take up on this computer, in MB.
    pub space_mb: u32,
    pub gone: Gone,
    pub both_changed: BothChanged,
    pub earlier: Earlier,
    /// A Google Doc or a Word file becomes a document of PM's own once the person edits it
    /// (`connected_edit::linked`).
    pub turn: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            keep: Keep::Opened,
            largest_mb: 25,
            media: false,
            shared: false,
            space_mb: 5 * 1024,
            gone: Gone::AMonth,
            both_changed: BothChanged::Join,
            earlier: Earlier::AMonth,
            turn: false,
        }
    }
}

const MB: u64 = 1 << 20;
const SPACE_MB: std::ops::RangeInclusive<u32> = 100..=10 * 1024 * 1024;
/// How long [`Gone::AMonth`] is.
const A_MONTH: TimeDelta = TimeDelta::days(30);
/// What couldn't be kept for a reason that may pass is tried again after this.
const TRY_AGAIN: TimeDelta = TimeDelta::hours(6);

impl Settings {
    fn largest(&self) -> u64 {
        match self.largest_mb {
            0 => u64::MAX,
            mb => u64::from(mb) * MB,
        }
    }

    fn space(&self) -> u64 {
        u64::from(self.space_mb) * MB
    }

    fn check(&self) -> Result<()> {
        if SPACE_MB.contains(&self.space_mb) {
            return Ok(());
        }
        Err(Error::Other("PM can't keep copies of that size.".into()))
    }
}

/// Why a file has no copy, or an old one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    TooLarge,
    Media,
    Shared,
    NoRoom,
    /// The source won't give it out: no right to download it, or too large to be written out.
    Refused,
    /// Anything that may be over the next time.
    Failed,
}

impl Why {
    fn as_str(self) -> &'static str {
        match self {
            Self::TooLarge => "too_large",
            Self::Media => "media",
            Self::Shared => "shared",
            Self::NoRoom => "no_room",
            Self::Refused => "refused",
            Self::Failed => "failed",
        }
    }

    fn from_db(s: &str) -> Self {
        match s {
            "too_large" => Self::TooLarge,
            "media" => Self::Media,
            "shared" => Self::Shared,
            "no_room" => Self::NoRoom,
            "refused" => Self::Refused,
            _ => Self::Failed,
        }
    }

    /// Whether only another version or other settings change it.
    fn is_settled(self) -> bool {
        !matches!(self, Self::NoRoom | Self::Failed)
    }
}

/// What [`allowed`] asks of a file.
struct About<'a> {
    source_id: &'a str,
    name: &'a str,
    /// Empty when only the name is known.
    mime: &'a str,
    size: Option<u64>,
}

/// Whether an account's settings let PM keep this file. Whether there is room is asked apart.
fn allowed(settings: &Settings, file: &About<'_>) -> std::result::Result<(), Why> {
    if !settings.shared && source::is_shared(file.source_id) {
        return Err(Why::Shared);
    }
    if !settings.media && is_media(file.name, file.mime) {
        return Err(Why::Media);
    }
    if file.size.is_some_and(|size| size > settings.largest()) {
        return Err(Why::TooLarge);
    }
    Ok(())
}

fn is_media(name: &str, mime: &str) -> bool {
    const MEDIA: &[&str] = &[
        "png", "jpg", "jpeg", "gif", "bmp", "tif", "tiff", "webp", "heic", "heif", "avif", "raw",
        "dng", "cr2", "nef", "arw", "psd", "mp4", "mov", "m4v", "avi", "mkv", "webm", "mpg",
        "mpeg", "3gp", "mp3", "m4a", "wav", "flac", "ogg", "aac", "aiff",
    ];
    ["image/", "video/", "audio/"]
        .iter()
        .any(|kind| mime.starts_with(kind))
        || crate::commands::ext_of(name).is_some_and(|ext| MEDIA.contains(&ext.as_str()))
}

fn settings_key(account_id: &str) -> String {
    format!("file_copies:{account_id}")
}

/// An account's settings: what was chosen, or the standard.
pub fn settings_of(conn: &Connection, account_id: &str) -> Result<Settings> {
    let stored = db::get_setting(conn, &settings_key(account_id))?;
    Ok(stored
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

/// The settings of the account a place is read with. The standard for a place no account reads.
pub fn settings_for(conn: &Connection, source_id: &str) -> Result<Settings> {
    match account_of(conn, source_id)? {
        Some(account_id) => settings_of(conn, &account_id),
        None => Ok(Settings::default()),
    }
}

/// Save an account's settings, and bring its rows in line with them. The files of the copies that go are
/// for [`sweep`].
pub fn save_settings(conn: &Connection, account_id: &str, settings: &Settings) -> Result<()> {
    settings.check()?;
    let text = serde_json::to_string(settings).map_err(|e| Error::Other(e.to_string()))?;
    let tx = conn.unchecked_transaction()?;
    db::set_setting(&tx, &settings_key(account_id), &text)?;
    if settings.keep == Keep::Nothing {
        forget_copies(&tx, account_id)?;
    }
    // What didn't fit yesterday's limits is looked at again.
    tx.execute(
        "UPDATE file_copies SET missed_version = NULL, missed_why = NULL, missed_at = NULL \
         WHERE account_id = ?1",
        [account_id],
    )?;
    keep_within(&tx, account_id, settings)?;
    tx.commit()?;
    Ok(())
}

/// Let go of every copy of an account, the files for [`sweep`].
pub fn forget_copies(conn: &Connection, account_id: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM file_copies WHERE account_id = ?1",
        [account_id],
    )?;
    Ok(())
}

/// What an account leaves here when it is disconnected. Its rows go with its own.
pub fn forget_account(conn: &Connection, account_id: &str) -> Result<()> {
    forget_copies(conn, account_id)?;
    conn.execute(
        "DELETE FROM settings WHERE key = ?1",
        [settings_key(account_id)],
    )?;
    Ok(())
}

/// Let go of the copies an account's settings no longer allow, and of those over its room: the files that
/// were changed longest ago first.
fn keep_within(conn: &Connection, account_id: &str, settings: &Settings) -> Result<()> {
    type Row = (i64, Option<String>, String, String, u64, u64);
    let rows: Vec<Row> = {
        let mut stmt = conn.prepare(
            "SELECT c.document_id, d.source_id, d.title, COALESCE(c.mime, ''), c.size, c.stored \
             FROM file_copies c JOIN documents d ON d.id = c.document_id \
             WHERE c.account_id = ?1 AND c.file IS NOT NULL \
             ORDER BY d.source_modified_at DESC, d.id DESC",
        )?;
        let rows = stmt.query_map([account_id], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get::<_, i64>(4)?.unsigned_abs(),
                r.get::<_, i64>(5)?.unsigned_abs(),
            ))
        })?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    let mut taken = 0;
    for (id, source_id, name, mime, size, stored) in rows {
        let about = About {
            source_id: source_id.as_deref().unwrap_or_default(),
            name: &name,
            mime: &mime,
            size: Some(size),
        };
        if allowed(settings, &about).is_ok() && taken + stored <= settings.space() {
            taken += stored;
        } else {
            conn.execute("DELETE FROM file_copies WHERE document_id = ?1", [id])?;
        }
    }
    Ok(())
}

/// Ask for a copy of a file the person opened, when its account keeps those. [`fetch`] brings it.
pub fn want(conn: &Connection, document_id: i64, source_id: &str) -> Result<bool> {
    let Some(account_id) = account_of(conn, source_id)? else {
        return Ok(false);
    };
    if settings_of(conn, &account_id)?.keep == Keep::Nothing {
        return Ok(false);
    }
    conn.execute(
        "INSERT OR IGNORE INTO file_copies(document_id, account_id) VALUES (?1, ?2)",
        params![document_id, account_id],
    )?;
    Ok(true)
}

/// Whether PM has a copy of a document.
pub fn has(conn: &Connection, document_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM file_copies WHERE document_id = ?1 AND file IS NOT NULL)",
        [document_id],
        |r| r.get(0),
    )?)
}

/// A document that has a copy, as a file to fetch.
fn kept_one(conn: &Connection, document_id: i64) -> Result<Option<Next>> {
    if !has(conn, document_id)? {
        return Ok(None);
    }
    let Some(at) = crate::locations::fetchable(conn, document_id)? else {
        return Ok(None);
    };
    let Some(account_id) = account_of(conn, &at.source_id)? else {
        return Ok(None);
    };
    Ok(Some(Next {
        document_id,
        source_id: at.source_id,
        settings: settings_of(conn, &account_id)?,
        account_id,
    }))
}

/// The account a place is read with, by its id. `None` for a place no account can read.
fn account_of(conn: &Connection, source_id: &str) -> Result<Option<String>> {
    let Some(id) = source::account_id_of(conn, source_id)? else {
        return Ok(None);
    };
    Ok(conn
        .query_row(
            "SELECT id FROM connector_sources WHERE id = ?1",
            [&id],
            |r| r.get(0),
        )
        .optional()?)
}

/// What an account's copies take up.
fn taken(conn: &Connection, account_id: &str) -> Result<u64> {
    Ok(conn
        .query_row(
            "SELECT COALESCE(SUM(stored), 0) FROM file_copies WHERE account_id = ?1",
            [account_id],
            |r| r.get::<_, i64>(0),
        )?
        .unsigned_abs())
}

/// Write down that a file couldn't be kept as the sync saw it. A copy of an older version stays as it is.
fn missed(
    conn: &Connection,
    document_id: i64,
    account_id: &str,
    version: Option<&str>,
    why: Why,
    now: DateTime<Utc>,
) -> Result<()> {
    conn.execute(
        "INSERT INTO file_copies(document_id, account_id, missed_version, missed_why, missed_at) \
         SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS(SELECT 1 FROM documents WHERE id = ?1) \
         ON CONFLICT(document_id) DO UPDATE SET missed_version = excluded.missed_version, \
             missed_why = excluded.missed_why, missed_at = excluded.missed_at",
        params![document_id, account_id, version, why.as_str(), stamp(now)],
    )?;
    Ok(())
}

/// The version the sync last saw at a place.
fn seen(conn: &Connection, source_id: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT source_content_hash FROM document_locations WHERE source_id = ?1",
            [source_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten())
}

pub(crate) fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn read_stamp(at: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(at)
        .ok()
        .map(|at| at.with_timezone(&Utc))
}

/// One cloud file PM has a document of, with what is known of its copy.
struct Listed {
    document_id: i64,
    source_id: String,
    account_id: String,
    name: String,
    size: Option<u64>,
    /// What the sync last saw there.
    version: Option<String>,
    /// There is a row: the file was opened, or PM tried to keep it.
    known: bool,
    /// There is a copy, and it is of `version`.
    kept: bool,
    current: bool,
    stored: u64,
    missed: Option<(Option<String>, Why, Option<DateTime<Utc>>)>,
}

impl Listed {
    fn about(&self) -> About<'_> {
        About {
            source_id: &self.source_id,
            name: &self.name,
            mime: "",
            size: self.size,
        }
    }

    /// Why PM doesn't try this file now, if it did before.
    fn held_back(&self, now: DateTime<Utc>) -> Option<Why> {
        let (version, why, at) = self.missed.as_ref()?;
        let lately = at.is_some_and(|at| at <= now && now - at < TRY_AGAIN);
        (*version == self.version && (why.is_settled() || lately)).then_some(*why)
    }
}

/// The cloud files that can be read now, the one changed last first. A file that is in several places is
/// listed once, for the place PM knew first.
fn list(conn: &Connection) -> Result<Vec<Listed>> {
    let mut accounts = Accounts::default();
    let mut stmt = conn.prepare(&format!(
        "SELECT d.id, l.source_id, d.title, d.source_size_bytes, l.source_content_hash, \
                c.document_id IS NOT NULL, c.file IS NOT NULL, c.version, COALESCE(c.stored, 0), \
                c.missed_version, c.missed_why, c.missed_at, c.seen \
         FROM document_locations l \
         JOIN documents d ON d.id = l.document_id \
         LEFT JOIN file_copies c ON c.document_id = d.id \
         WHERE d.source_type = 'index_only' AND {} AND l.source_state = 'ok' \
         ORDER BY d.source_modified_at DESC, d.id DESC, l.id",
        source::IN_THE_CLOUD,
    ))?;
    let mut rows = stmt.query([])?;
    let mut all: Vec<Listed> = Vec::new();
    while let Some(r) = rows.next()? {
        let (document_id, source_id): (i64, String) = (r.get(0)?, r.get(1)?);
        let (version, copied): (Option<String>, Option<String>) = (r.get(4)?, r.get(7)?);
        let kept: bool = r.get(6)?;
        // The file can be newer than what the sync saw: then it isn't fetched again until the sync catches up.
        let seen: Option<String> = r.get(12)?;
        let current = kept && (version == copied || version == seen);
        if let Some(last) = all.last_mut().filter(|l| l.document_id == document_id) {
            last.current |= current;
            continue;
        }
        let Some(account_id) = accounts.of(conn, &source_id)? else {
            continue;
        };
        let why: Option<String> = r.get(10)?;
        let at: Option<String> = r.get(11)?;
        let missed_version: Option<String> = r.get(9)?;
        all.push(Listed {
            document_id,
            source_id,
            account_id,
            name: r.get(2)?,
            size: r.get::<_, Option<i64>>(3)?.map(i64::unsigned_abs),
            version,
            known: r.get(5)?,
            kept,
            current,
            stored: r.get::<_, i64>(8)?.unsigned_abs(),
            missed: why.map(|why| {
                let at = at.as_deref().and_then(read_stamp);
                (missed_version, Why::from_db(&why), at)
            }),
        });
    }
    Ok(all)
}

/// [`account_of`] for many places: a shared drive or folder is looked up once.
#[derive(Default)]
struct Accounts(HashMap<String, Option<String>>);

impl Accounts {
    fn of(&mut self, conn: &Connection, source_id: &str) -> Result<Option<String>> {
        let root = source_id.rsplit_once(':').map_or(source_id, |(r, _)| r);
        if let Some(known) = self.0.get(root) {
            return Ok(known.clone());
        }
        let found = account_of(conn, source_id)?;
        self.0.insert(root.to_string(), found.clone());
        Ok(found)
    }
}

/// That what is shown is PM's copy and not what the source has now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Instead {
    pub kept_at: String,
    /// The source doesn't have the file any more. Otherwise it couldn't be reached.
    pub gone: bool,
}

/// A file to fetch next.
#[derive(Clone, Debug)]
pub struct Next {
    pub document_id: i64,
    pub source_id: String,
    pub account_id: String,
    pub settings: Settings,
}

/// The next file to fetch, the one changed last first, or `None` when everything that fits is here. What
/// doesn't fit is written down on the way. `only_opened`: only what the person opened and has no copy yet.
/// `away` are the accounts that couldn't be reached a moment ago.
pub fn next(
    conn: &Connection,
    now: DateTime<Utc>,
    only_opened: bool,
    away: &[String],
) -> Result<Option<Next>> {
    let mut chosen: BTreeMap<String, (Settings, u64)> = BTreeMap::new();
    for file in list(conn)? {
        if away.contains(&file.account_id) {
            continue;
        }
        let (settings, taken) = match chosen.get(&file.account_id) {
            Some(known) => *known,
            None => {
                let it = (
                    settings_of(conn, &file.account_id)?,
                    taken(conn, &file.account_id)?,
                );
                chosen.insert(file.account_id.clone(), it);
                it
            }
        };
        let wanted = match settings.keep {
            Keep::Nothing => false,
            Keep::Opened => file.known,
            Keep::Everything => true,
        };
        let skip = only_opened && (file.kept || !file.known);
        if !wanted || skip || file.current || file.held_back(now).is_some() {
            continue;
        }
        let why = match allowed(&settings, &file.about()) {
            Err(why) => why,
            // The one it has makes room for the new one.
            Ok(())
                if taken - file.stored.min(taken) + file.size.unwrap_or(0) > settings.space() =>
            {
                Why::NoRoom
            }
            Ok(()) => {
                return Ok(Some(Next {
                    document_id: file.document_id,
                    source_id: file.source_id,
                    account_id: file.account_id,
                    settings,
                }))
            }
        };
        let version = file.version.as_deref();
        missed(conn, file.document_id, &file.account_id, version, why, now)?;
    }
    Ok(None)
}

/// A number of files and their size.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Count {
    pub files: u64,
    pub bytes: u64,
}

impl Count {
    fn add(&mut self, bytes: u64) {
        self.files += 1;
        self.bytes += bytes;
    }
}

/// What an account's settings come to, for the page that changes them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Sizes {
    /// What is here now, as large as it is here.
    pub kept: Count,
    /// Every file that [`Keep::Everything`] would keep under these limits, at the size the source gives.
    pub everything: Count,
    /// Files among them whose size the source didn't say.
    pub unknown: u64,
    pub too_large: u64,
    pub media: u64,
    pub shared: u64,
    /// Files PM hasn't fetched yet.
    pub waiting: u64,
    pub no_room: u64,
    pub refused: u64,
}

/// What `settings` come to for an account, whether or not they are saved.
pub fn sizes(
    conn: &Connection,
    account_id: &str,
    settings: &Settings,
    now: DateTime<Utc>,
) -> Result<Sizes> {
    let mut all = Sizes::default();
    (all.kept.files, all.kept.bytes) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(stored), 0) FROM file_copies \
         WHERE account_id = ?1 AND file IS NOT NULL",
        [account_id],
        |r| {
            Ok((
                r.get::<_, i64>(0)?.unsigned_abs(),
                r.get::<_, i64>(1)?.unsigned_abs(),
            ))
        },
    )?;
    for file in list(conn)?
        .iter()
        .filter(|file| file.account_id == account_id)
    {
        match allowed(settings, &file.about()) {
            Err(Why::TooLarge) => all.too_large += 1,
            Err(Why::Media) => all.media += 1,
            Err(_) => all.shared += 1,
            Ok(()) => {
                all.everything.add(file.size.unwrap_or(0));
                all.unknown += u64::from(file.size.is_none());
                let wanted = match settings.keep {
                    Keep::Nothing => false,
                    Keep::Opened => file.known,
                    Keep::Everything => true,
                };
                if wanted && !file.current {
                    match file.held_back(now) {
                        Some(Why::NoRoom) => all.no_room += 1,
                        Some(Why::TooLarge) => all.too_large += 1,
                        Some(Why::Media) => all.media += 1,
                        Some(Why::Refused | Why::Shared) => all.refused += 1,
                        Some(Why::Failed) | None => all.waiting += 1,
                    }
                }
            }
        }
    }
    Ok(all)
}

#[cfg(test)]
mod tests;
