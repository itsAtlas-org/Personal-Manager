// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The export files themselves, for whoever ticked that PM keeps them (INVARIANTS.md I-51). Off at first.
//!
//! A file lies beside the copies of cloud files and is encrypted as they are, in every vault: with a random
//! key of its own that is in the store and nowhere else (`file_copies`, I-53). It may be the only one left of
//! its kind, so every backup has it, and only the person deletes it. An export of the vault has none.

use std::fs::File;
use std::ops::Deref;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::store::SourceKind;
use crate::error::{Error, Result};
use crate::file_copies::{self as copies, Aside};

/// A kept file, as Settings shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct KeptFile {
    pub id: String,
    pub name: String,
    pub size: i64,
    /// Unix seconds.
    pub kept_at: i64,
    /// Whose data it holds.
    pub kinds: Vec<SourceKind>,
}

/// Keep the file at `path`, which holds something of `kinds`. The same one again is kept once. `conn` is asked
/// for twice, and never while the file is read.
pub fn keep<G: Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    path: &Path,
    kinds: &[SourceKind],
    now: i64,
) -> Result<()> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let kinds: Vec<&str> = kinds.iter().map(|k| k.key()).collect();
    copies::set_aside(conn, data_dir, File::open(path)?, |conn, aside| {
        let written = conn.execute(
            "INSERT INTO health_files(file, name, kinds, kept_at, mark, key, packed, size) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(mark) DO NOTHING",
            params![
                aside.file,
                name,
                kinds.join(","),
                now,
                aside.mark,
                aside.key.as_slice(),
                aside.packed,
                aside.size,
            ],
        )?;
        Ok(written > 0)
    })
}

/// The newest first.
pub fn list(conn: &Connection) -> Result<Vec<KeptFile>> {
    let mut stmt = conn.prepare(
        "SELECT file, name, size, kept_at, kinds FROM health_files ORDER BY kept_at DESC, name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(KeptFile {
            id: r.get(0)?,
            name: r.get(1)?,
            size: r.get(2)?,
            kept_at: r.get(3)?,
            kinds: kinds_of(&r.get::<_, String>(4)?),
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn kinds_of(kept: &str) -> Vec<SourceKind> {
    kept.split(',').filter_map(SourceKind::from_key).collect()
}

/// Delete one.
pub fn forget(conn: &Connection, data_dir: &Path, id: &str) -> Result<()> {
    conn.execute("DELETE FROM health_files WHERE file = ?1", [id])?;
    copies::sweep_files(conn, data_dir)
}

/// Delete every one that holds something of `kind`.
pub fn forget_all_of(conn: &Connection, data_dir: &Path, kind: SourceKind) -> Result<()> {
    for file in list(conn)?.iter().filter(|f| f.kinds.contains(&kind)) {
        conn.execute("DELETE FROM health_files WHERE file = ?1", [&file.id])?;
    }
    copies::sweep_files(conn, data_dir)
}

/// What opens a file, and the folder it is in.
fn find(
    conn: &Connection,
    data_dir: &Path,
    id: &str,
) -> Result<(String, Aside, std::path::PathBuf)> {
    let found = conn
        .query_row(
            "SELECT name, key, packed, size, mark FROM health_files WHERE file = ?1",
            [id],
            |r| {
                let aside = Aside {
                    file: id.to_string(),
                    key: zeroize::Zeroizing::new(r.get(1)?),
                    packed: r.get(2)?,
                    size: r.get(3)?,
                    mark: r.get(4)?,
                };
                Ok((r.get::<_, String>(0)?, aside))
            },
        )
        .optional()?;
    let (name, aside) = found.ok_or_else(gone)?;
    let folder = copies::folder_to_read(conn, data_dir)?.ok_or_else(gone)?;
    Ok((name, aside, folder))
}

fn gone() -> Error {
    Error::Other("PM doesn't have this file any more.".into())
}

/// A kept file's name and what is in it, for reading it once more. In memory, and never on the disk.
pub fn read<G: Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    id: &str,
) -> Result<(String, Vec<u8>)> {
    let (name, aside, folder) = find(&*conn()?, data_dir, id)?;
    if aside.is_too_large_to_read() {
        return Err(Error::Other(
            "This file is too large to read in PM's memory. Save it as a file, then choose that one.".into(),
        ));
    }
    let bytes = aside.read(&folder).ok_or_else(gone)?;
    Ok((name, bytes))
}

/// Save it as the ordinary file `dest`, which the person chose.
pub fn save_as<G: Deref<Target = Connection>>(
    conn: impl Fn() -> Result<G>,
    data_dir: &Path,
    id: &str,
    dest: &Path,
) -> Result<()> {
    let (_, aside, folder) = find(&*conn()?, data_dir, id)?;
    aside.save_as(&folder, dest)
}

#[cfg(test)]
#[path = "kept_tests.rs"]
mod tests;
