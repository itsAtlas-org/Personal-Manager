// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Uninstalling from the Mods tab (Mods spec §1.3 "Uninstall dialog", §6, INVARIANTS.md I-16): first
//! [`preview`], which says what leaves and what stays, then [`run`], which uninstalls through the
//! ledger and, only when asked, deletes what the mod made.
//!
//! **What leaves** with the row (v60's cascade): the mod's private storage (the content the user
//! may value included, which is why the dialog shows its size), its grants, secrets, calendar
//! overlay entries and AI reservations, its files, and its tab. **What stays:** the tasks and
//! milestones it made (`mod_ledger`, outside the cascade, so "made by X" survives and a reinstall
//! can edit its own again) and the documents whose `source_id` begins `mod:<id>:`. Those are the
//! user's own, and I-16 says nothing the user made is deleted without their say-so: the dialog's
//! "also delete the N things it made?" is that say-so, one flag, answered per uninstall.
//!
//! **Deleting what it made goes through PM's own delete paths**, never raw SQL on user tables: a
//! task through `tasks::remove` (and the project touch the delete command does), a milestone through
//! `milestones::remove` (its flags and links go with it), a document through
//! `ingest::delete_document` (chunks, tags, mod events), each in its own step. The uninstall
//! itself comes first and is the one that matters; a gift that couldn't be deleted is reported, not
//! retried silently, and the rest still go.
//!
//! The answer also names what the page prunes from `localStorage` ([`Prune`]), and the caller
//! announces `prefs://stored` for the calendar's blob, which the ledger already pruned.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::error::Result;
use super::listing;
use crate::error::Error as AppError;
use crate::mods::ids::ModId;
use crate::mods::ledger::{Ledger, LedgerError, LedgerStore};
use crate::mods::policy::{self, Maker};
use crate::mods::store;

/// Entries a folder walk looks at before it stops counting: a size for a dialog, never a hang.
const WALK_LIMIT: usize = 200_000;

/// What the dialog shows before anything happens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallPreview {
    pub id: String,
    pub name: String,
    pub leaves: Leaves,
    pub stays: Stays,
    /// The safety list removed it: the dialog says why it is being uninstalled.
    pub removed_by_safety_list: bool,
    /// The Pinboard's notes, when this is the first-party Pinboard: the dialog offers to keep them
    /// first (D9, [`super::uninstall_notes`]). Filled by the command, which holds the app state the
    /// plan needs; `None` for every other mod.
    pub notes: Option<super::uninstall_notes::NotesPlan>,
    /// What PM kept of the map for this mod, which can go with it. Filled by the command
    /// ([`draws_the_map_alone`]); `None` for a mod that draws none, and when there is nothing to undo.
    pub map: Option<MapKept>,
}

/// PM's own, on this computer (`map_data`): the mod only drew it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapKept {
    /// What the squares PM kept take up.
    pub bytes: u64,
    /// How many areas the person downloaded, and what those take up, wherever they are kept, with what is
    /// left of ones that PM doesn't list any more.
    pub areas: usize,
    pub area_bytes: u64,
    /// What the lists that place an address take up.
    pub list_bytes: u64,
    /// Whether one of those is on its way, which deleting them stops.
    pub list_coming: bool,
    /// Whether PM still asks the map's site for more.
    pub streaming: bool,
    /// There is a list of areas PM couldn't read, which goes as well.
    pub list_unread: bool,
}

impl MapKept {
    /// Nothing when there is nothing here and nothing is asked for.
    pub fn of(
        bytes: u64,
        (areas, area_bytes): (usize, u64),
        (list_bytes, list_coming): (u64, bool),
        streaming: bool,
        list_unread: bool,
    ) -> Option<Self> {
        let lists = list_bytes > 0 || list_coming || list_unread;
        (bytes > 0 || areas > 0 || area_bytes > 0 || lists || streaming).then_some(Self {
            bytes,
            areas,
            area_bytes,
            list_bytes,
            list_coming,
            streaming,
            list_unread,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leaves {
    /// Its private storage in the database: content the user may value, and cache.
    pub content_bytes: u64,
    pub cache_bytes: u64,
    /// Per-document data (always rebuildable cache).
    pub document_data_bytes: u64,
    /// Its files on disk.
    pub files_bytes: u64,
    /// Its tab, by label.
    pub nav_tab: Option<String>,
    pub calendar_overlay: Option<String>,
    pub focus_panel: Option<String>,
    pub assistant_things: Option<String>,
    /// PM's voice input goes off with it.
    pub voice_input: bool,
    /// PM's meeting recorder goes off with it.
    pub voice_meetings: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stays {
    pub tasks: u64,
    pub milestones: u64,
    /// Documents whose `source_id` begins `mod:<id>:`.
    pub documents: u64,
    /// Documents the mod's namespace never held but that are its own notes by an older name (the
    /// Pinboard's `note:<widget>`, [`LEGACY_NOTE_PREFIXES`]). Listed as kept and NEVER offered for
    /// deletion: they predate the mod, and a document's deletion cannot be undone (D-4).
    pub kept_documents: u64,
}

/// Documents a first-party mod owns by a name older than the mod (PR C, K5, D-4): the Pinboard saved
/// notes as `note:<widget id>` long before it was a mod, so the `mod:<id>:` prefix never matches
/// them. Per mod id: the prefix and the one family excluded from it. The same constant that keeps
/// the legacy `source_id` mapping in the mod API (`note_calls`) in core for good, and like
/// [`crate::mods::ledger`]'s `LEGACY_OVERLAY_SOURCES` it is a map of two named things, never a
/// decision made from a name alone: it applies only to a signed first-party install of that id.
const LEGACY_NOTE_PREFIXES: [(&str, &str, &str); 1] = [("atlas.pinboard", "note:", "note:chat-")];

/// The folder's size in bytes: regular files only, links not followed, at most [`WALK_LIMIT`]
/// entries looked at. A folder that isn't there is 0. Blocking.
pub fn folder_bytes(root: &Path) -> u64 {
    let mut total = 0u64;
    let mut seen = 0usize;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(read) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in read.flatten() {
            seen += 1;
            if seen > WALK_LIMIT {
                return total;
            }
            let Ok(meta) = entry.file_type().and_then(|t| {
                if t.is_dir() {
                    Ok(None)
                } else if t.is_file() {
                    entry.metadata().map(|m| Some(m.len()))
                } else {
                    Ok(Some(0)) // a link or special file: not followed, not counted
                }
            }) else {
                continue;
            };
            match meta {
                None => stack.push(entry.path()),
                Some(len) => total += len,
            }
        }
    }
    total
}

/// The `source_id` prefix of the documents a mod made.
pub fn document_prefix(id: &ModId) -> String {
    format!("mod:{id}:")
}

fn bytes(conn: &Connection, sql: &str, args: impl rusqlite::Params) -> rusqlite::Result<u64> {
    conn.query_row(sql, args, |r| r.get::<_, i64>(0))
        .map(|n| n.max(0) as u64)
}

/// The database half of the preview, for an installed `id`.
struct Stored {
    name: String,
    reason: Option<String>,
    /// Without the files' size, which is read off the disk.
    leaves: Leaves,
    stays: Stays,
}

fn read(conn: &Connection, id: &ModId) -> rusqlite::Result<Option<Stored>> {
    let row: Option<(String, String, Option<String>)> = {
        let mut stmt =
            conn.prepare("SELECT name, manifest, state_reason FROM mods WHERE id = ?1")?;
        let mut rows = stmt.query_map([id.as_str()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.next().transpose()?
    };
    let Some((name, manifest, reason)) = row else {
        return Ok(None);
    };
    let kv = |class: &str| {
        bytes(
            conn,
            "SELECT COALESCE(SUM(length(CAST(value AS BLOB))), 0) FROM mod_kv \
             WHERE mod_id = ?1 AND class = ?2",
            params![id.as_str(), class],
        )
    };
    let view = listing::read_manifest(&manifest);
    let leaves = Leaves {
        content_bytes: kv(store::KV_CONTENT)?,
        cache_bytes: kv(store::KV_CACHE)?,
        document_data_bytes: bytes(
            conn,
            "SELECT COALESCE(SUM(length(CAST(value AS BLOB))), 0) FROM mod_doc_data WHERE mod_id = ?1",
            [id.as_str()],
        )?,
        files_bytes: 0,
        nav_tab: view.nav_tab,
        calendar_overlay: view.calendar_overlay,
        focus_panel: view.focus_panel,
        assistant_things: view.assistant_things,
        voice_input: view.voice_input,
        voice_meetings: view.voice_meetings,
    };
    // The same selection the deletion makes, so the dialog's count is what "also delete" removes.
    let gifts = match read_current(conn, id)? {
        Some(current) => read_gifts(conn, id, &current)?,
        None => Gifts::default(),
    };
    let kept_documents = match read_current(conn, id)? {
        Some(current) => read_kept(conn, id, &current)?,
        None => 0,
    };
    let stays = Stays {
        tasks: gifts.tasks.len() as u64,
        milestones: gifts.milestones.len() as u64,
        documents: gifts.documents.len() as u64,
        kept_documents,
    };
    Ok(Some(Stored {
        name,
        reason,
        leaves,
        stays,
    }))
}

/// What uninstalling `id` would take and leave. Blocking: a folder walk, then one store read (the
/// walk first, so the DB lock isn't held across file I/O).
pub fn preview<S: LedgerStore>(ledger: &Ledger<'_, S>, id: &ModId) -> Result<UninstallPreview> {
    let files_bytes = folder_bytes(&ledger.layout().mod_dir(id));
    let mut stored = ledger
        .with_conn(|c| Ok(read(c, id)?))?
        .ok_or_else(super::error::ModsError::not_installed)?;
    stored.leaves.files_bytes = files_bytes;
    Ok(UninstallPreview {
        id: id.as_str().to_owned(),
        name: stored.name,
        leaves: stored.leaves,
        stays: stored.stays,
        removed_by_safety_list: stored.reason.as_deref() == Some(store::REASON_BLACKLIST_REMOVED),
        notes: None,
        map: None,
    })
}

/// Whether `id` is an installed mod that draws the map and no other installed mod does: what PM kept of
/// the map is then no use to anyone once it goes.
pub fn draws_the_map_alone(conn: &Connection, id: &ModId) -> rusqlite::Result<bool> {
    Ok(listing::installed_asking_for(conn, "map.tiles")? == [id.as_str()])
}

/// What the page removes from this device's `localStorage` after an uninstall (Mods spec §1.3: the
/// mod's id in sidebar placement and fold prefs). The calendar's blob is the store's, pruned by the
/// ledger, and announced by the caller.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prune {
    /// The tab id to drop from `pm.nav.placement`'s `hidden`, `pinned` and `order` lists.
    pub tab: String,
    /// Every `pm.fold.` key (from `foldPrefs`) that, after that prefix, is exactly this or begins
    /// with this and a `:` came from the mod's rows in the Mods tab and should go. The Mods tab
    /// keys a mod's folds `mods.mod.<id>` and `mods.mod.<id>:<section>`: ids never hold a `:`, so
    /// `acme.notes` can't be mistaken for `acme.notes.extra`.
    pub fold_prefix: String,
}

pub fn prune_of(id: &ModId) -> Prune {
    Prune {
        tab: format!("mod:{id}"),
        fold_prefix: format!("mods.mod.{id}"),
    }
}

/// What the mod made, deleted at the user's word.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GiftsDeleted {
    pub tasks: u64,
    pub milestones: u64,
    pub documents: u64,
    /// The first thing that couldn't be deleted, in words; the rest went regardless.
    pub problem: Option<String>,
}

/// What an uninstall did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Uninstalled {
    pub id: String,
    /// False when the folder couldn't be removed; the next launch's sweep quarantines it.
    pub files_removed: bool,
    /// `None` unless the user asked for the gifts to go.
    pub gifts_deleted: Option<GiftsDeleted>,
    /// Whether what PM kept of the map went too, filled by the command; `None` when it wasn't asked for
    /// or there was none.
    pub map_deleted: Option<bool>,
    /// What of the map had to stay, when anything did. Filled by the command too.
    pub map_left: Option<MapLeft>,
    pub prune: Prune,
}

/// What PM had to leave of the map, by name: an area's file isn't encrypted, and can be on a drive of the
/// person's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapLeft {
    /// Something of what PM keeps by itself, in its own folder.
    pub kept: bool,
    /// Areas whose file couldn't be reached or deleted. PM still lists them.
    pub areas: Vec<String>,
    /// Files in an area's place that aren't PM's.
    pub strangers: Vec<String>,
    /// PM couldn't read all of a list of areas, so files of theirs may be in folders the person chose.
    pub list_unread: bool,
}

impl MapLeft {
    /// Nothing when nothing stayed.
    pub fn of(left: &crate::map_data::Left) -> Option<Self> {
        let names = |files: &[std::path::PathBuf]| {
            files
                .iter()
                .map(|file| file.display().to_string())
                .collect()
        };
        (!left.is_nothing()).then(|| Self {
            kept: left.kept,
            areas: names(&left.areas),
            strangers: names(&left.strangers),
            list_unread: left.list_unread,
        })
    }
}

/// The ids of what the installed `id` made, from the ledger that outlives its row.
#[derive(Default)]
struct Gifts {
    tasks: Vec<i64>,
    milestones: Vec<i64>,
    documents: Vec<i64>,
}

/// What a first-party mod made under an older name, to list and to leave alone.
fn read_kept(conn: &Connection, id: &ModId, current: &Current) -> rusqlite::Result<u64> {
    // A dev-folder or unsigned `atlas.pinboard` is a stranger using the name: nothing is its own.
    if current.maker.tier != "first" || !current.maker.signed {
        return Ok(0);
    }
    let Some((_, prefix, except)) = LEGACY_NOTE_PREFIXES
        .iter()
        .find(|(m, _, _)| *m == id.as_str())
    else {
        return Ok(0);
    };
    // No install-time bound (the notes all predate the install), and plain prefix compares, so a
    // `%` or `_` in a source id is never a wildcard.
    bytes(
        conn,
        "SELECT COUNT(*) FROM documents \
         WHERE substr(source_id, 1, length(?1)) = ?1 AND substr(source_id, 1, length(?2)) <> ?2",
        params![prefix, except],
    )
}

/// The installed row as gifts are judged against it: who it is, and when the row was made.
struct Current {
    maker: Maker,
    installed_at: String,
}

fn read_current(conn: &Connection, id: &ModId) -> rusqlite::Result<Option<Current>> {
    conn.query_row(
        "SELECT signed, tier, author, source_repo, install_id, installed_at FROM mods WHERE id = ?1",
        [id.as_str()],
        |r| {
            Ok(Current {
                maker: Maker {
                    mod_id: id.as_str().to_owned(),
                    signed: r.get(0)?,
                    tier: r.get(1)?,
                    author: r.get(2)?,
                    source_repo: r.get(3)?,
                    install_id: r.get(4)?,
                },
                installed_at: r.get(5)?,
            })
        },
    )
    .optional()
}

/// What `current` made, and not what an earlier, different mod that held the same id made and the
/// user kept (I-16: "also delete what it made" is the say-so for THIS mod's things, not for
/// everything that ever carried the id).
/// - Tasks and milestones: the ledger rows `policy::made_it` says this install made (it names a
///   maker by tier, author and repository for a signed mod, by install id for an unsigned one).
/// - Documents carry no maker, only the `mod:<id>:` prefix, so they are bounded by when this row was
///   made: a document ingested before it belongs to an earlier install of the id and stays. (A mod
///   uninstalled and installed again therefore leaves its first life's documents for the user to
///   delete by hand, the safe side of the doubt.)
fn read_gifts(conn: &Connection, id: &ModId, current: &Current) -> rusqlite::Result<Gifts> {
    let mut gifts = Gifts::default();
    let mut stmt = conn.prepare(
        "SELECT task_id, milestone_id, signed, tier, author, source_repo, install_id \
         FROM mod_ledger WHERE mod_id = ?1 ORDER BY id",
    )?;
    let rows = stmt.query_map([id.as_str()], |r| {
        Ok((
            r.get::<_, Option<i64>>(0)?,
            r.get::<_, Option<i64>>(1)?,
            Maker {
                mod_id: id.as_str().to_owned(),
                signed: r.get(2)?,
                tier: r.get(3)?,
                author: r.get(4)?,
                source_repo: r.get(5)?,
                install_id: r.get(6)?,
            },
        ))
    })?;
    for row in rows {
        let (task, milestone, maker) = row?;
        if !policy::made_it(&maker, &current.maker) {
            continue;
        }
        gifts.tasks.extend(task);
        gifts.milestones.extend(milestone);
    }
    let mut stmt = conn.prepare(
        "SELECT id FROM documents \
         WHERE substr(source_id, 1, length(?1)) = ?1 AND ingested_at >= ?2 ORDER BY id",
    )?;
    let docs = stmt.query_map(params![document_prefix(id), current.installed_at], |r| {
        r.get::<_, i64>(0)
    })?;
    gifts.documents = docs.collect::<rusqlite::Result<_>>()?;
    Ok(gifts)
}

/// Delete one task the way the delete command does: the row, then a touch of its project.
fn delete_task(conn: &Connection, task: i64) -> crate::error::Result<()> {
    let project = crate::tasks::project_of(conn, task)?;
    crate::tasks::remove(conn, task)?;
    if let Some(project) = project {
        crate::projects::touch(conn, &project)?;
    }
    Ok(())
}

/// Delete one milestone the way the delete command does (its flags go inside `remove`), then touch
/// its project and record the observation.
fn delete_milestone(conn: &Connection, milestone: i64) -> crate::error::Result<()> {
    let project = crate::milestones::project_of(conn, milestone)?;
    crate::milestones::remove(conn, milestone)?;
    if let Some(project) = project {
        crate::projects::touch(conn, &project)?;
        crate::project_activity::record(
            conn,
            &project,
            crate::project_activity::Kind::Milestone,
            Some(milestone),
        );
    }
    Ok(())
}

/// Delete the gifts read before the uninstall through PM's delete paths, one at a time, collecting
/// how many went and the first failure. Blocking, on the store through the ledger's binding.
fn delete_gifts<S: LedgerStore>(
    ledger: &Ledger<'_, S>,
    gifts: std::result::Result<Gifts, LedgerError>,
) -> GiftsDeleted {
    let mut out = GiftsDeleted::default();
    let gifts = match gifts {
        Ok(g) => g,
        Err(e) => {
            out.problem = Some(e.to_string());
            return out;
        }
    };
    let fail = |out: &mut GiftsDeleted, e: String| {
        out.problem.get_or_insert(e);
    };
    for task in gifts.tasks {
        match ledger.with_conn(|c| delete_task(c, task).map_err(into_ledger)) {
            Ok(()) => out.tasks += 1,
            Err(e) => fail(&mut out, e.to_string()),
        }
    }
    for milestone in gifts.milestones {
        match ledger.with_conn(|c| delete_milestone(c, milestone).map_err(into_ledger)) {
            Ok(()) => out.milestones += 1,
            Err(e) => fail(&mut out, e.to_string()),
        }
    }
    for doc in gifts.documents {
        let deleted = ledger.with_conn(|c| {
            let tx = c.transaction()?;
            crate::ingest::delete_document(&tx, doc).map_err(into_ledger)?;
            tx.commit()?;
            Ok(())
        });
        match deleted {
            Ok(()) => out.documents += 1,
            Err(e) => fail(&mut out, e.to_string()),
        }
    }
    out
}

fn into_ledger(e: AppError) -> LedgerError {
    LedgerError::Store(e.to_string())
}

/// Uninstall `id`, and delete what it made when `also_delete_gifts`. The uninstall goes first: if
/// it fails nothing was deleted, and if a gift then can't be deleted the mod is still gone.
/// Blocking.
pub fn run<S: LedgerStore>(
    ledger: &Ledger<'_, S>,
    id: &ModId,
    also_delete_gifts: bool,
) -> Result<Uninstalled> {
    // Read first: the row says whose gifts these are, and it is gone after the uninstall. A failed
    // read is reported after the uninstall, which still goes ahead.
    let gifts = also_delete_gifts.then(|| {
        ledger.with_conn(|c| {
            Ok(match read_current(c, id)? {
                Some(current) => read_gifts(c, id, &current)?,
                None => Gifts::default(),
            })
        })
    });
    let done = ledger.uninstall(id)?;
    let gifts_deleted = gifts.map(|g| delete_gifts(ledger, g));
    Ok(Uninstalled {
        id: id.as_str().to_owned(),
        files_removed: done.files_removed,
        gifts_deleted,
        map_deleted: None,
        map_left: None,
        prune: prune_of(id),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_folders_size_counts_files_only_and_a_missing_folder_is_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(folder_bytes(&dir.path().join("gone")), 0);
        fs::create_dir_all(dir.path().join("a/b")).unwrap();
        fs::write(dir.path().join("a/x"), [0u8; 10]).unwrap();
        fs::write(dir.path().join("a/b/y"), [0u8; 25]).unwrap();
        fs::write(dir.path().join("z"), [0u8; 5]).unwrap();
        assert_eq!(folder_bytes(dir.path()), 40);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_neither_followed_nor_counted() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("big"), vec![0u8; 4096]).unwrap();
        fs::create_dir(dir.path().join("mod")).unwrap();
        fs::write(dir.path().join("mod/own"), [0u8; 7]).unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("mod/dir-link")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("big"), dir.path().join("mod/file-link"))
            .unwrap();
        assert_eq!(folder_bytes(&dir.path().join("mod")), 7);
    }

    #[test]
    fn the_map_goes_with_the_last_mod_that_draws_it_and_only_where_there_is_something_of_it() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE mods(id TEXT, manifest TEXT);")
            .unwrap();
        let add = |id: &str, asks: &str| {
            let manifest = serde_json::json!({"permissions": [
                {"id": "storage", "why": "Keeps its settings."},
                {"id": asks, "why": "Draws the map."},
            ]});
            conn.execute(
                "INSERT INTO mods VALUES (?1, ?2)",
                params![id, manifest.to_string()],
            )
            .unwrap();
        };
        let alone = |id: &str| draws_the_map_alone(&conn, &ModId::parse(id).unwrap()).unwrap();
        add("atlas.world-map", "map.tiles");
        add("acme.notes", "tasks.read");
        assert!(alone("atlas.world-map"));
        assert!(!alone("acme.notes"), "it draws no map");
        assert!(!alone("acme.gone"), "it isn't installed");
        add("atlas.other-map", "map.tiles");
        assert!(!alone("atlas.world-map"), "another still needs it");
        assert_eq!(MapKept::of(0, (0, 0), (0, false), false, false), None);
        let unread = MapKept::of(0, (0, 0), (0, false), false, true).unwrap();
        assert!(unread.list_unread);
        for (bytes, areas, lists, streaming) in [
            (1, (0, 0), (0, false), false),
            (0, (0, 0), (0, false), true),
            (0, (0, 0), (1, false), false),
            // The first list, still on its way.
            (0, (0, 0), (0, true), false),
            // On a drive that isn't there now.
            (0, (1, 0), (0, false), false),
            // What is left of one that no list has any more.
            (0, (0, 1), (0, false), false),
        ] {
            assert!(MapKept::of(bytes, areas, lists, streaming, false).is_some());
        }
    }

    #[test]
    fn what_stays_of_the_map_is_named_a_file_that_isnt_pms_too() {
        use crate::map_data::Left;
        assert_eq!(MapLeft::of(&Left::default()), None);
        let stranger = Left {
            strangers: vec!["maps/b.mbtiles".into()],
            ..Left::default()
        };
        assert_eq!(
            serde_json::to_value(MapLeft::of(&stranger)).unwrap(),
            serde_json::json!({
                "kept": false, "areas": [], "strangers": ["maps/b.mbtiles"], "listUnread": false,
            })
        );
        let unread = Left {
            list_unread: true,
            ..Left::default()
        };
        assert!(MapLeft::of(&unread).unwrap().list_unread);
        let area = Left {
            areas: vec!["drive/a.mbtiles".into()],
            ..Left::default()
        };
        assert_eq!(MapLeft::of(&area).unwrap().areas, ["drive/a.mbtiles"]);
    }

    #[test]
    fn what_the_page_prunes_names_the_tab_and_the_fold_prefix_of_exactly_this_mod() {
        let p = prune_of(&ModId::parse("acme.notes").unwrap());
        assert_eq!(p.tab, "mod:acme.notes");
        assert_eq!(p.fold_prefix, "mods.mod.acme.notes");
        // The page matches the prefix exactly or followed by `:`, and an id never holds a `:`.
        assert_eq!(
            document_prefix(&ModId::parse("acme.notes").unwrap()),
            "mod:acme.notes:"
        );
    }
}
