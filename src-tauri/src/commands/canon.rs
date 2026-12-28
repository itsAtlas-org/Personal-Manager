// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Canonical names: entities and their aliases, projects, and the merge/delete passes that
//! re-file everything pointing at one.

use rusqlite::{params, Connection, OptionalExtension};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::error::{Error, Result};
use crate::ingest;
use crate::llm_gateway::{self, Role};
use crate::mods::api::events::{self, ProjectChange};
use crate::projects::{self, ProjectOverview, ProjectProposalEvent};
use crate::{
    chat, clock, db, entities, event_projects, index_only, openrouter, tags, vault, AppState,
};

use super::shared::resolve_zone;
use super::spend::log_background_usage;
use super::vault_writes::rewrite_documents;
use super::vault_writes::rewrite_entity_documents;
use super::vault_writes::spawn_entity_mutation;

// --- canonical-entity management (the Teach-tab backend; §1.3) ---

/// Every project entity with its aliases — the Teach tab's list (PR 2). Read-only.
#[tauri::command]
pub fn list_entities(
    state: State<'_, AppState>,
    kind: Option<String>,
) -> Result<Vec<entities::Entity>> {
    let conn = state.conn()?;
    entities::list_entities(&conn, kind.as_deref().unwrap_or(entities::TYPE_PROJECT))
}

/// Record a forward-going alias for a project entity. Rejected (not silently folded) if the alias
/// already belongs to another project — that's a merge.
#[tauri::command]
pub async fn add_entity_alias(app: AppHandle, entity_id: i64, alias: String) -> Result<()> {
    spawn_entity_mutation(
        app,
        move |tx, _vault, _cipher, _vault_root, _manifest_cipher, _files| match entities::add_alias(
            tx, entity_id, &alias,
        )? {
            entities::AddAlias::Conflict(_) => Err(Error::Other(format!(
                "\"{}\" already belongs to another project; merge them instead",
                alias.trim()
            ))),
            _ => Ok(()),
        },
    )
    .await
}

/// Remove an alias from a project entity — undo a name/merge decision from the Teach tab. Wrapped in
/// the entity-mutation write path so `entities.pmrules` is persisted (and rolls back on failure). Any
/// documents still literally filed under the removed name are re-homed to a fresh standalone entity by
/// `entities::remove_alias`; the documents' name is unchanged (only the backing entity moves), so no
/// vault frontmatter rewrite is needed.
#[tauri::command]
pub async fn remove_entity_alias(app: AppHandle, entity_id: i64, alias: String) -> Result<()> {
    spawn_entity_mutation(
        app,
        move |tx, _vault, _cipher, _vault_root, _manifest_cipher, _files| {
            entities::remove_alias(tx, entity_id, &alias)?;
            Ok(())
        },
    )
    .await
}

/// Rewrite every vault file the rename/merge of a project touched — its own documents AND the ones
/// that merely LINKED to it (#275).
///
/// The second population is the one that is easy to miss: those documents are homed in some other
/// project, so no `entity_id` query in the rename/merge path reaches them. Their front-matter still
/// names the old project in `linked_projects:`, and the next Rebuild would read that back and
/// re-mint the project that was just renamed away or folded in.
///
/// `members` must be captured BEFORE `rename_project_satellites` re-keys the tag, since that is what
/// moves the join rows. They are rewritten with `None` — keep each where it is — because only their
/// membership changed, not their home.
#[allow(clippy::too_many_arguments)]
fn rewrite_after_project_rekey(
    tx: &Connection,
    vault: &std::path::Path,
    cipher: &vault::MarkdownCipher,
    vault_root: &std::path::Path,
    manifest_cipher: &index_only::ManifestCipher,
    entity_id: i64,
    canonical: &str,
    members: &[i64],
    out: &mut Vec<(std::path::PathBuf, Vec<u8>)>,
) -> Result<()> {
    rewrite_entity_documents(
        tx,
        vault,
        cipher,
        vault_root,
        manifest_cipher,
        entity_id,
        canonical,
        out,
    )?;
    let elsewhere: Vec<i64> = {
        let mut stmt = tx.prepare("SELECT 1 FROM documents WHERE id = ?1 AND entity_id IS ?2")?;
        let mut ids = Vec::new();
        for id in members {
            let homed_here = stmt
                .query_row(params![id, entity_id], |_| Ok(()))
                .optional()?
                .is_some();
            if !homed_here {
                ids.push(*id);
            }
        }
        ids
    };
    rewrite_documents(
        tx,
        vault,
        cipher,
        vault_root,
        manifest_cipher,
        &elsewhere,
        None,
        out,
    )
}

/// Rename a canonical project — a one-row identity update plus a frontmatter/cache rewrite of its
/// documents to the new canonical name (the payoff of identity-not-name).
#[tauri::command]
pub async fn rename_entity(app: AppHandle, entity_id: i64, new_name: String) -> Result<()> {
    let notify = app.clone();
    let change = spawn_entity_mutation(
        app,
        move |tx, vault, cipher, vault_root, manifest_cipher, files| {
            // Capture the old canonical BEFORE the rename so we can re-key the name-keyed project
            // satellites (triage, milestones, activity, chats) onto the new name — otherwise the
            // renamed project silently loses all of them (F-05). Runs before the document rewrite,
            // whose truth-writer would otherwise lazily upsert a bare new-name projects row.
            let rekey = rename_rekey(tx, entity_id, &new_name)?;
            rewrite_after_project_rekey(
                tx,
                vault,
                cipher,
                vault_root,
                manifest_cipher,
                entity_id,
                &rekey.canonical,
                &rekey.members,
                &mut files.written,
            )?;
            Ok(rekey.change)
        },
    )
    .await?;
    project_changed(&notify, change);
    Ok(())
}

/// A rename, merge or delete re-keys or unlinks the project's tasks, so the open task views
/// re-read. Called once the mutation has committed and released the guard.
fn tasks_changed(app: &AppHandle) {
    crate::tasks::announce_changed(app);
}

/// What a rename or a fold did to a project's name, before its documents are rewritten.
struct Rekey {
    /// What the mods are told, captured from the names the mutation acted on.
    change: Option<ProjectChange>,
    /// The name the project's documents are now filed under.
    canonical: String,
    /// The documents tagged with the project, read before the satellites (and the tag) were re-keyed.
    members: Vec<i64>,
}

/// The database half of renaming entity `entity_id`: capture the old canonical BEFORE the rename,
/// rename, and re-key the name-keyed satellites (including the mods' `projectRefs`) onto the new name.
fn rename_rekey(tx: &Connection, entity_id: i64, new_name: &str) -> Result<Rekey> {
    let old = entities::canonical_name(tx, entity_id)?;
    // Captured before the satellites (and with them the project tag) are re-keyed.
    let members = crate::tags::documents_tagged(tx, &old)?;
    let canonical = entities::rename_entity(tx, entity_id, new_name)?;
    projects::carry_triage_on_rename(tx, &old, &canonical)?;
    projects::rename_project_satellites(tx, &old, &canonical)?;
    Ok(Rekey {
        change: renamed(&old, &canonical),
        canonical,
        members,
    })
}

/// [`rename_rekey`] for folding `from_id` into `into_id`: the folded name is captured BEFORE the
/// merge deletes its entity, and its satellites are folded onto the survivor's name.
fn fold_rekey(tx: &Connection, from_id: i64, into_id: i64) -> Result<Rekey> {
    let old = entities::canonical_name(tx, from_id)?;
    // Captured before the satellites (and with them the project tag) are folded.
    let members = crate::tags::documents_tagged(tx, &old)?;
    entities::merge_entities(tx, from_id, into_id)?;
    let canonical = entities::canonical_name(tx, into_id)?;
    projects::rename_project_satellites(tx, &old, &canonical)?;
    Ok(Rekey {
        change: merged(&old, &canonical),
        canonical,
        members,
    })
}

/// What the mods are told of a project's name (`projects.renamed`, `.merged`, `.deleted`), captured
/// inside the mutation's closure from the names it acted on: nothing when the name didn't change.
fn renamed(old: &str, canonical: &str) -> Option<ProjectChange> {
    let (from, to) = (old.trim(), canonical.trim());
    (!from.is_empty() && !to.is_empty() && from != to).then(|| ProjectChange::Renamed {
        from: from.to_owned(),
        to: to.to_owned(),
    })
}

/// [`renamed`] for a fold: `old` became part of `canonical`.
fn merged(old: &str, canonical: &str) -> Option<ProjectChange> {
    let (from, into) = (old.trim(), canonical.trim());
    (!from.is_empty() && !into.is_empty() && from != into).then(|| ProjectChange::Merged {
        from: from.to_owned(),
        into: into.to_owned(),
    })
}

fn project_deleted(canonical: &str) -> Option<ProjectChange> {
    let name = canonical.trim();
    (!name.is_empty()).then(|| ProjectChange::Deleted {
        name: name.to_owned(),
    })
}

/// The one helper the four commands that re-key or drop a project's name call once their mutation
/// has committed and released the guard: the task views re-read ([`tasks_changed`]), so does whatever
/// shows a calendar event's project, and the mods that hold `projects.read` are told what was done to
/// the name.
fn project_changed(app: &AppHandle, change: Option<ProjectChange>) {
    tasks_changed(app);
    crate::event_projects::announce_changed(app);
    if let Some(change) = change {
        events::announce_project_change(app, change);
    }
}

/// What a project merge will move — the honest, computed preview behind the type-to-confirm
/// ceremony (#279). The counts are cheap because they are exactly the predicates the merge
/// itself runs: documents move by `entity_id`, milestones and chats by project *name*.
///
/// `files` deliberately EXCLUDES chat documents. A chat is a `documents` row too, so counting
/// the table raw would report every chat twice — once as a file and once as a chat — in the
/// one sentence the user reads before an irreversible action.
#[derive(serde::Serialize)]
pub struct MergePreview {
    pub files: i64,
    pub milestones: i64,
    pub chats: i64,
    /// Tasks linked to the project; they move with it.
    pub tasks: i64,
    /// The target's canonical name, resolved through the alias table. This is what the source's
    /// documents end up filed under, so it is also the string the user must type to confirm —
    /// typing the alias they happened to click would confirm a name that never appears again.
    pub into_canonical: String,
}

// --- which project a card's name means ------------------------------------------------------

/// What a project name stands for, for Merge and Delete.
enum Named {
    /// A project with an identity record: its id and canonical name.
    Project(i64, String),
    /// A listed name that is another name for `owner` (Unsorted's included) with no files filed
    /// under it. Only its row, and what is keyed by that exact name, is its own.
    Leftover { owner: String },
}

/// The project `name` means. A project's own name wins over an alias, and a listed name (a row, a
/// tag or a file goes by it) never reaches another project's contents through one.
///
/// **It writes.** A listed name with no record is given one, and another casing of a project is
/// folded into it, so the merge and delete machinery works on either unchanged. A preview or a check
/// calls this inside a transaction it drops.
fn resolve_named(conn: &Connection, name: &str) -> Result<Named> {
    if let Some(id) = canonical_id(conn, name)? {
        return Ok(Named::Project(id, name.to_string()));
    }
    let row = projects::has_row(conn, name)?;
    let filed = projects::has_members(conn, name)?;
    let owner = entities::resolve_project(conn, name, false)?;
    if !row && !filed {
        let id = owner.ok_or_else(|| Error::Other(format!("no project named \"{name}\"")))?;
        return Ok(Named::Project(id, entities::canonical_name(conn, id)?));
    }
    for other in entities::canonical_project_names(conn)? {
        // With a row each and no file under either, the two spellings are two cards too.
        if !projects::same_card(conn, name, &other)?
            || (row && !filed && projects::has_row(conn, &other)?)
        {
            continue;
        }
        if let Some(id) = canonical_id(conn, &other)? {
            // The card shows the row of its own casing, so its triage is what stays.
            projects::carry_triage_on_rename(conn, name, &other)?;
            projects::rename_project_satellites(conn, name, &other)?;
            claim(conn, id, &other)?;
            // An accented capital gives the clicked name another tag key, so its files are apart.
            claim(conn, id, name)?;
            return Ok(Named::Project(id, other));
        }
    }
    let Some(owner) = owner else {
        let id = entities::resolve_project(conn, name, true)?
            .ok_or_else(|| Error::Other(format!("no project named \"{name}\"")))?;
        claim(conn, id, name)?;
        return Ok(Named::Project(id, name.to_string()));
    };
    let has_files: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM documents WHERE project = ?1)",
        params![name],
        |r| r.get(0),
    )?;
    let owner_name = entities::canonical_name(conn, owner)?;
    Ok(if has_files {
        Named::Project(owner, owner_name)
    } else {
        Named::Leftover { owner: owner_name }
    })
}

/// The project whose own name is exactly `name`.
fn canonical_id(conn: &Connection, name: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM entities WHERE type = 'project' AND canonical_name = ?1",
            params![name],
            |r| r.get(0),
        )
        .optional()?)
}

/// Point the files and the row of `name` that have no record yet at `id`.
fn claim(conn: &Connection, id: i64, name: &str) -> Result<()> {
    conn.execute(
        "UPDATE documents SET entity_id = ?1 WHERE entity_id IS NULL AND lower(trim(project)) = ?2",
        params![id, tags::normalize(name)],
    )?;
    conn.execute(
        "UPDATE projects SET entity_id = ?1 WHERE entity_id IS NULL AND name = ?2",
        params![id, name],
    )?;
    Ok(())
}

/// Resolve the two project names a merge names, applying the same guards `merge_projects` will,
/// so the UI can refuse an impossible merge before the ceremony rather than after it. It writes
/// what [`resolve_named`] writes.
fn resolve_merge_pair(conn: &Connection, from: &str, into: &str) -> Result<(i64, i64, String)> {
    let (from, into) = (from.trim(), into.trim());
    if from.is_empty() || into.is_empty() {
        return Err(Error::Other("both projects must be named".into()));
    }
    let side = |name: &str| match resolve_named(conn, name)? {
        Named::Project(id, canonical) => Ok((id, canonical)),
        Named::Leftover { owner } => Err(Error::Other(format!(
            "\"{name}\" is another name for \"{owner}\", so it can't be merged on its own. \
             Delete it instead."
        ))),
    };
    let (from_id, _) = side(from)?;
    let (into_id, into_canonical) = side(into)?;
    if from_id == into_id {
        return Err(Error::Other(
            "that is the same project — pick a different one to merge into".into(),
        ));
    }
    // Mirror `entities::merge_entities`' guard here rather than letting the merge fail after the
    // user has typed the confirmation: Unsorted is the inbox, and merging FROM it would sweep
    // every unreviewed document into another project.
    if entities::resolve_project(conn, "Unsorted", false)? == Some(from_id) {
        return Err(Error::Other(
            "Unsorted is PM's inbox and can't be merged into another project".into(),
        ));
    }
    Ok((from_id, into_id, into_canonical))
}

/// What a project holds, counted from the rows an operation will actually touch: documents by
/// `entity_id`, milestones, chats and tasks by project *name*. Shared by the merge and delete
/// previews so the two can never quote different numbers for the same project. Returns
/// `(files, chats, milestones, tasks)`.
///
/// `files` EXCLUDES chat documents — a chat is a `documents` row too, so a raw count would report
/// every chat twice in the one sentence a user reads before an irreversible action.
fn project_content_counts(
    conn: &Connection,
    entity_id: i64,
    canonical: &str,
) -> Result<(i64, i64, i64, i64)> {
    let files: i64 = conn.query_row(
        "SELECT COUNT(*) FROM documents \
         WHERE entity_id = ?1 AND COALESCE(source_type,'') <> 'chat'",
        params![entity_id],
        |r| r.get(0),
    )?;
    let chats: i64 = conn.query_row(
        "SELECT COUNT(*) FROM conversations WHERE project = ?1",
        params![canonical],
        |r| r.get(0),
    )?;
    let milestones: i64 = conn.query_row(
        "SELECT COUNT(*) FROM project_milestones WHERE project_name = ?1",
        params![canonical],
        |r| r.get(0),
    )?;
    let tasks = crate::tasks::count_for_project(conn, canonical)?;
    Ok((files, chats, milestones, tasks))
}

/// Count what merging `from` into `into` would move. Read-only; safe to call on every keystroke
/// of the target picker.
#[tauri::command]
pub fn merge_project_preview(
    state: State<'_, AppState>,
    from: String,
    into: String,
) -> Result<MergePreview> {
    let conn = state.conn()?;
    preview_merge(&conn, &from, &into)
}

/// [`merge_project_preview`] on a connection.
fn preview_merge(conn: &Connection, from: &str, into: &str) -> Result<MergePreview> {
    // Never committed: it is dropped with what the resolving wrote.
    let tx = conn.unchecked_transaction()?;
    let (from_id, _, into_canonical) = resolve_merge_pair(&tx, from, into)?;
    let from_canonical = entities::canonical_name(&tx, from_id)?;
    let (files, chats, milestones, tasks) = project_content_counts(&tx, from_id, &from_canonical)?;
    Ok(MergePreview {
        files,
        milestones,
        chats,
        tasks,
        into_canonical,
    })
}

/// Fold one project into another **by name** — the project-level *Merge into* (#279), and the
/// replacement for the `parent` field #278 retired.
///
/// This is deliberately a thin resolver over [`merge_entities`] rather than a second merge
/// implementation. A project's identity IS its entity, so "merge Landing Page Redesign into
/// Marketing" and "merge these two name variants" are the same operation reached from two
/// surfaces; duplicating the engine would mean two places to keep the satellite re-keying,
/// the alias fold and the vault rewrite correct.
#[tauri::command]
pub async fn merge_projects(app: AppHandle, from: String, into: String) -> Result<()> {
    // Resolve OUTSIDE the mutation so a bad pair fails fast with a clear message, then re-resolve
    // inside the transaction (below) — ids can't be trusted across the lock boundary.
    {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        // Never committed: the check keeps nothing the resolving wrote.
        let tx = conn.unchecked_transaction()?;
        resolve_merge_pair(&tx, &from, &into)?;
    }
    let notify = app.clone();
    let change = spawn_entity_mutation(
        app,
        move |tx, vault, cipher, vault_root, manifest_cipher, files| {
            let (from_id, into_id, _) = resolve_merge_pair(tx, &from, &into)?;
            // Identical ordering to `merge_entities`: capture the folded name BEFORE the entity
            // row dies, fold the entity, then re-key the name-keyed satellites onto the survivor.
            let rekey = fold_rekey(tx, from_id, into_id)?;
            rewrite_after_project_rekey(
                tx,
                vault,
                cipher,
                vault_root,
                manifest_cipher,
                into_id,
                &rekey.canonical,
                &rekey.members,
                &mut files.written,
            )?;
            Ok(rekey.change)
        },
    )
    .await?;
    project_changed(&notify, change);
    Ok(())
}

// --- deleting a project (#573) --------------------------------------------------------------
//
// Deliberately built on the merge machinery rather than beside it: a delete IS a disposal of a
// project's contents, and a merge is the special case where every disposition points at one target.
// `resolve_*`, `project_content_counts`, `rename_project_satellites`, `rewrite_documents` and
// `spawn_entity_mutation` are all shared, so the FK ordering, the rules-file durability and the
// delete-after-commit rule are each defined exactly once.

/// The always-present inbox. Documents re-homed by a delete land here, and it can never itself be
/// the project being deleted.
const UNSORTED: &str = "Unsorted";

/// Where a deleted project's non-chat documents go.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileDisposition {
    /// Re-file to `Unsorted`, keeping the files and their index.
    Unsorted,
    /// Destroy them: index rows AND the vault Markdown. For an index-only (cloud) document there is
    /// no vault file and the remote is never touched — only PM's pointer + manifest entry go.
    Delete,
}

/// Where a deleted project's chats go.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatDisposition {
    /// Un-scope them: the conversation survives as a general chat.
    Global,
    /// Destroy them, through the same cascade the per-chat delete uses.
    Delete,
}

/// What happens to the project's NAME once its contents are dealt with.
#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NameDisposition {
    /// The entity and all its aliases die, so the name is free to use again — a future document
    /// naming it mints a fresh project. Matches what removing an alias chip in Teach does.
    Free,
    /// The name lives on as an alias of `Unsorted`, so anything later referring to it files to the
    /// inbox instead of silently recreating the project. This is literally "merge into Unsorted".
    Unsorted,
}

/// What deleting `project` would affect. Same counts as the merge preview (one shared query), plus
/// the canonical name the user must type to confirm.
#[derive(serde::Serialize)]
pub struct DeletePreview {
    pub files: i64,
    pub chats: i64,
    pub milestones: i64,
    /// Tasks linked to the project. They are kept, without a project (the FK's ON DELETE SET NULL).
    pub tasks: i64,
    pub canonical: String,
    pub name_fate: NameFate,
}

/// What a delete will do with the project's name, so the dialog offers a choice only where
/// there is one.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NameFate {
    /// The user's [`NameDisposition`] decides.
    Choice,
    /// It is another name for `owner`, and stays one.
    Kept { owner: String },
    /// Another casing of it is another project, so it is only freed.
    Freed,
}

/// Resolve a project that is allowed to be deleted, applying the guards up front so an impossible
/// delete fails before the confirmation ceremony rather than during it. `None` for the id is a
/// leftover name ([`Named::Leftover`]): only what is keyed by that exact name goes. It writes what
/// [`resolve_named`] writes.
fn resolve_deletable_project(conn: &Connection, project: &str) -> Result<(Option<i64>, String)> {
    let project = project.trim();
    if project.is_empty() {
        return Err(Error::Other("no project named".into()));
    }
    // Same reasoning as the merge guard: Unsorted is the inbox every unfiled document lands in.
    // Deleting it would destroy or strand the entire unreviewed queue.
    let inbox = || Error::Other("Unsorted is PM's inbox and can't be deleted".into());
    if event_projects::is_inbox(project) {
        return Err(inbox());
    }
    match resolve_named(conn, project)? {
        Named::Project(id, canonical) => {
            if entities::resolve_project(conn, UNSORTED, false)? == Some(id) {
                return Err(inbox());
            }
            Ok((Some(id), canonical))
        }
        Named::Leftover { .. } => Ok((None, project.to_string())),
    }
}

/// Count what deleting `project` would affect. Read-only.
#[tauri::command]
pub fn delete_project_preview(
    state: State<'_, AppState>,
    project: String,
) -> Result<DeletePreview> {
    let conn = state.conn()?;
    preview_delete(&conn, &project)
}

/// [`delete_project_preview`] on a connection.
fn preview_delete(conn: &Connection, project: &str) -> Result<DeletePreview> {
    // Never committed: it is dropped with what the resolving wrote.
    let tx = conn.unchecked_transaction()?;
    let (id, canonical) = resolve_deletable_project(&tx, project)?;
    // Entity ids start at 1, so 0 matches no file.
    let (files, chats, milestones, tasks) =
        project_content_counts(&tx, id.unwrap_or(0), &canonical)?;
    let name_fate = match id {
        None => {
            let owner = entities::resolve_project(&tx, &canonical, false)?
                .ok_or_else(|| Error::Other(format!("no project named \"{canonical}\"")))?;
            NameFate::Kept {
                owner: entities::canonical_name(&tx, owner)?,
            }
        }
        Some(_) if has_case_twin(&tx, &canonical)? => NameFate::Freed,
        Some(_) => NameFate::Choice,
    };
    Ok(DeletePreview {
        files,
        chats,
        milestones,
        tasks,
        canonical,
        name_fate,
    })
}

/// Whether another project's name differs from `canonical` only in letter case.
fn has_case_twin(conn: &Connection, canonical: &str) -> Result<bool> {
    let folded = canonical.to_lowercase();
    Ok(entities::canonical_project_names(conn)?
        .iter()
        .any(|n| n != canonical && n.to_lowercase() == folded))
}

/// The chats a delete is about to destroy, checked before the mutation starts. Read-only.
fn chats_going(conn: &Connection, project: &str, chats: ChatDisposition) -> Result<Vec<i64>> {
    // Never committed: it is dropped with what the resolving wrote.
    let tx = conn.unchecked_transaction()?;
    let (id, canonical) = resolve_deletable_project(&tx, project)?;
    match chats {
        ChatDisposition::Delete => chat::conversations_in_project(&tx, &canonical, id.unwrap_or(0)),
        ChatDisposition::Global => Ok(Vec::new()),
    }
}

/// [`projects::delete_project_satellites`], then the tag back for another spelling with a row of its
/// own: the two share one tag key, so dropping one's drops the other's.
fn delete_satellites(conn: &Connection, name: &str) -> Result<()> {
    projects::delete_project_satellites(conn, name)?;
    let survivor: Option<String> = conn
        .query_row(
            "SELECT name FROM projects WHERE lower(trim(name)) = ?1 ORDER BY name LIMIT 1",
            params![tags::normalize(name)],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(survivor) = survivor {
        tags::intern(conn, tags::KIND_PROJECT, &survivor)?;
    }
    Ok(())
}

/// What becomes of the deleted project's name.
fn dispose_of_name(
    conn: &Connection,
    entity_id: i64,
    canonical: &str,
    unsorted_id: i64,
    name: NameDisposition,
) -> Result<()> {
    // Another casing of the name is another project's own: Unsorted must not catch what is typed
    // for it, so the name is only freed.
    let twin = has_case_twin(conn, canonical)?;
    match if twin { NameDisposition::Free } else { name } {
        NameDisposition::Unsorted => {
            // Literally a merge into the inbox: the aliases (including this project's own
            // canonical) fold onto Unsorted, so the old name keeps resolving there forever.
            entities::merge_entities(conn, entity_id, unsorted_id)?;
        }
        NameDisposition::Free => {
            // Free the name. `documents.entity_id` REFERENCES entities(id) with NO ON DELETE
            // action and `PRAGMA foreign_keys = ON`, so this DELETE fails outright while any row
            // still points at the entity — which is exactly why it comes after the document and
            // preference steps of [`delete_project`] rather than before them.
            conn.execute(
                "DELETE FROM entity_aliases WHERE entity_id = ?1",
                params![entity_id],
            )?;
            conn.execute("DELETE FROM entities WHERE id = ?1", params![entity_id])?;
        }
    }
    Ok(())
}

/// Delete a project, disposing of its contents as the user chose (#573).
///
/// **Milestones are always destroyed** — there is nowhere sensible to move a dated milestone whose
/// project no longer exists, so the UI warns instead of offering a choice. **Tasks are always
/// kept**, without a project: they are the user's to-dos, and `tasks.project_name`'s ON DELETE SET
/// NULL unlinks them when the triage row goes (a task linked to one of the milestones loses that
/// link the same way).
///
/// Ordering is load-bearing throughout, and each step exists because of a specific way this goes
/// wrong; see the inline notes. The whole thing runs inside `spawn_entity_mutation`, which is not
/// optional: `reconcile_on_open` rebuilds the entity mirror from `entities.pmrules` whenever the two
/// disagree, so a delete that skipped the rules-file write would be **resurrected at the next
/// launch**.
#[tauri::command]
pub async fn delete_project(
    app: AppHandle,
    project: String,
    files: FileDisposition,
    chats: ChatDisposition,
    name: NameDisposition,
) -> Result<()> {
    // The chats about to go, for the links PM holds in memory for their answers.
    let going = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        chats_going(&conn, &project, chats)?
    };
    let notify = app.clone();
    let change = spawn_entity_mutation(
        app,
        move |tx, vault, cipher, vault_root, manifest_cipher, out| {
            let (record, canonical) = resolve_deletable_project(tx, &project)?;
            // A leftover name has no record, and entity ids start at 1, so 0 matches no file.
            let entity_id = record.unwrap_or(0);
            let unsorted_id = entities::resolve_project(tx, UNSORTED, true)?
                .ok_or_else(|| Error::Other("could not resolve the Unsorted inbox".into()))?;
            // Documents that survive and move; rewritten to their new name after the moves, so the
            // vault frontmatter and the DB never disagree about where a file is filed.
            let mut moved: Vec<i64> = Vec::new();
            // Documents deleted outright, so the rewrite pass below can skip them.
            let mut deleted: Vec<i64> = Vec::new();
            // Every document carrying this project as a tag — home OR merely linked — captured NOW,
            // because step 3 drops the tag and takes the join rows with it. The linked-elsewhere
            // ones are invisible to every `entity_id` query in this function (their entity is their
            // own home project), and they are exactly the files that would otherwise keep the
            // deleted name in their front-matter.
            let linked_members = crate::tags::documents_tagged(tx, &canonical)?;

            // --- 1. CHATS ------------------------------------------------------------------
            //
            // A chat belongs to this project by EITHER of two independent identities, and reaching
            // it by only one strands it. `conversations.project` is the chat's SCOPE, set when the
            // chat is started inside a project. `documents.entity_id` is where its transcript is
            // FILED, which is what Review writes — a general chat is born unscoped and reviewable
            // (chat_index.rs), so filing it into a project moves the document and leaves the
            // conversation scope NULL, by design. Selecting on scope alone missed exactly those:
            // the transcript survived step 3, step 4 rewrote it under its own (just-deleted) home
            // and re-interned the tag, so the project came back — or, with the name freed, the
            // surviving `documents.entity_id` tripped the FK at the end and the whole delete
            // aborted with an opaque error.
            let conv_ids = chat::conversations_in_project(tx, &canonical, entity_id)?;
            match chats {
                ChatDisposition::Delete => {
                    for id in conv_ids {
                        // The same cascade the per-chat delete uses, minus its transaction. It
                        // deletes the chat's `documents` row too, so the rewrite pass below skips
                        // it — `rewrite_documents` looks each id up with `.optional()`.
                        if let Some(rel) = chat::delete_conversation_rows(tx, id)? {
                            out.unlink.push(vault.join(rel));
                        }
                    }
                }
                ChatDisposition::Global => {
                    // A general chat is one with no project (`chat.rs` derives scope from exactly
                    // this), so un-scoping is the whole move. By id, not by project name, so a chat
                    // reached only through its filed transcript is un-scoped too.
                    for id in &conv_ids {
                        tx.execute(
                            "UPDATE conversations SET project = NULL WHERE id = ?1",
                            params![id],
                        )?;
                    }
                    // A chat is also a `documents` row; it follows its conversation to the inbox.
                    let mut stmt = tx.prepare(
                        "SELECT id FROM documents WHERE entity_id = ?1 AND source_type = 'chat'",
                    )?;
                    let ids: Vec<i64> = stmt
                        .query_map(params![entity_id], |r| r.get(0))?
                        .collect::<std::result::Result<_, _>>()?;
                    drop(stmt);
                    for id in &ids {
                        tx.execute(
                            "UPDATE documents SET entity_id = ?2, project = ?3 WHERE id = ?1",
                            params![id, unsorted_id, UNSORTED],
                        )?;
                    }
                    moved.extend(ids);
                }
            }

            // --- 2. FILES (everything that isn't a chat) -----------------------------------
            type FileRow = (i64, Option<String>, Option<String>, Option<String>);
            let file_rows: Vec<FileRow> = {
                let mut stmt = tx.prepare(
                    "SELECT id, vault_path, source_type, source_id FROM documents \
                     WHERE entity_id = ?1 AND COALESCE(source_type,'') <> 'chat'",
                )?;
                let rows = stmt
                    .query_map(params![entity_id], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                    })?
                    .collect::<std::result::Result<Vec<FileRow>, _>>()?;
                rows
            };
            match files {
                FileDisposition::Unsorted => {
                    for (id, ..) in &file_rows {
                        tx.execute(
                            "UPDATE documents SET entity_id = ?2, project = ?3 WHERE id = ?1",
                            params![id, unsorted_id, UNSORTED],
                        )?;
                        moved.push(*id);
                    }
                }
                FileDisposition::Delete => {
                    for (id, vault_path, source_type, source_id) in &file_rows {
                        // An index-only document is a POINTER at someone else's file. Deleting it
                        // must remove PM's row + its manifest entry and nothing else — PM never
                        // deletes from Drive/OneDrive or a watched folder, and there is no vault
                        // file to unlink. Everything else PM holds the file for, including the
                        // saved original behind a photo — looked up per document (before the
                        // delete below cascades the `photos` row away) rather than joined into the
                        // query above, so the rule lives in one tested place. The extra indexed
                        // lookup is nothing beside the statements `delete_document` already runs
                        // for each of these.
                        if ingest::owns_a_vault_file(source_type.as_deref()) {
                            let photo_original = ingest::saved_photo_original(tx, *id)?;
                            for rel in [vault_path.clone(), photo_original].into_iter().flatten() {
                                if !rel.trim().is_empty() {
                                    out.unlink.push(vault.join(rel));
                                }
                            }
                        } else if let Some(sid) = source_id.as_deref().filter(|s| !s.is_empty()) {
                            // Queued, not applied here — the manifest must not lose an entry
                            // for a document whose row survives a failed commit.
                            out.forget_sources.push(sid.to_string());
                        }
                        ingest::delete_document(tx, *id)?;
                        deleted.push(*id);
                    }
                }
            }

            // --- 3. Satellites: milestones (+ their flags), activity, pinboard, triage row,
            //        and the project's own tag (which cascades every membership of it) ---------
            //
            // Ahead of the vault rewrites below, not after them as it used to be: the rewrites
            // re-derive each document's `linked_projects:` line FROM the membership join, so the
            // dying project's tag has to be gone by then or every rewritten file would name it
            // again — and the next Rebuild would read it back and re-mint the project just deleted.
            delete_satellites(tx, &canonical)?;

            // --- 4. Rewrite the vault truth of everything the deletion touched ---------------
            //
            // Two populations, and they move differently. `moved` are documents HOMED here, re-homed
            // to Unsorted. `linked_elsewhere` are documents homed in another project that merely
            // carried this one as an extra membership: they stay where they are (hence `None`), but
            // their files still name the dead project and must be rewritten too.
            rewrite_documents(
                tx,
                vault,
                cipher,
                vault_root,
                manifest_cipher,
                &moved,
                Some(UNSORTED),
                &mut out.written,
            )?;
            let linked_elsewhere: Vec<i64> = linked_members
                .into_iter()
                .filter(|id| !moved.contains(id) && !deleted.contains(id))
                .collect();
            rewrite_documents(
                tx,
                vault,
                cipher,
                vault_root,
                manifest_cipher,
                &linked_elsewhere,
                None,
                &mut out.written,
            )?;

            // --- 5. Project-scoped preferences ---------------------------------------------
            // `preferences.entity_id` REFERENCES entities(id) ON DELETE CASCADE, and those records
            // live ONLY in the database — no vault copy, nothing to re-derive them from. Dropping
            // the entity below would silently destroy everything the user taught PM about this
            // project. Go dormant instead (the same move `rebuild_mirror_from_rules` makes), so
            // they stay listed in Teach.
            tx.execute(
                "UPDATE preferences SET entity_id = NULL WHERE entity_id = ?1",
                params![entity_id],
            )?;
            // `calendar_events.entity_id` is the third FK into `entities` and the only one with no
            // ON DELETE action left unhandled. Nothing writes it yet (v18 added it as the
            // correspondence slot), so this clears nothing today — but the `Free` arm below deletes
            // the entity row, and the day that column gains a writer it would abort the whole
            // delete with an opaque FK error. That is the exact failure the chat pointer above just
            // caused; one line closes it in advance rather than after a user hits it.
            tx.execute(
                "UPDATE calendar_events SET entity_id = NULL WHERE entity_id = ?1",
                params![entity_id],
            )?;

            // --- 6. The name ----------------------------------------------------------------
            // A leftover name is its owner's alias, and stays where it is.
            if let Some(record) = record {
                dispose_of_name(tx, record, &canonical, unsorted_id, name)?;
            }
            Ok(project_deleted(&canonical))
        },
    )
    .await?;
    for id in going {
        notify.state::<AppState>().web_links.forget(id);
    }
    project_changed(&notify, change);
    Ok(())
}

/// Merge `from_id` into `into_id`: fold aliases, repoint every document, rewrite their frontmatter
/// + cache to the target canonical, and delete the empty source — the headline action that fixes
/// the variant pain in one move and stops it recurring.
#[tauri::command]
pub async fn merge_entities(app: AppHandle, from_id: i64, into_id: i64) -> Result<()> {
    let notify = app.clone();
    let change = spawn_entity_mutation(
        app,
        move |tx, vault, cipher, vault_root, manifest_cipher, files| {
            // Capture the folded project's name BEFORE the merge deletes the source entity, then fold
            // its name-keyed satellites into the survivor's name (F-05). `rename_project_satellites`
            // keeps the survivor's own triage (INSERT OR IGNORE) and sums the daily rollup on collision.
            let rekey = fold_rekey(tx, from_id, into_id)?;
            rewrite_after_project_rekey(
                tx,
                vault,
                cipher,
                vault_root,
                manifest_cipher,
                into_id,
                &rekey.canonical,
                &rekey.members,
                &mut files.written,
            )?;
            Ok(rekey.change)
        },
    )
    .await?;
    project_changed(&notify, change);
    Ok(())
}

// --- personal assistant: projects & focus view (Step 5) ---

/// Every project with its triage metadata and one derived status — the focus view's data
/// (spec §4.1). Archived projects are included, flagged, for Focus's Archive folder.
#[tauri::command]
pub fn list_project_overviews(state: State<'_, AppState>) -> Result<Vec<ProjectOverview>> {
    let conn = state.conn()?;
    let today = clock::today_sql_in(resolve_zone(&conn));
    projects::list_overviews(&conn, &today)
}

/// Archive or unarchive a project (#1018). Reversible and non-destructive: only `archived_at`
/// changes. The caller refreshes the briefing, whose flag reconcile then clears (or restores) the
/// project's deadline flags.
#[tauri::command]
pub fn set_project_archived(
    state: State<'_, AppState>,
    name: String,
    archived: bool,
) -> Result<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::Other("project name is empty".into()));
    }
    let conn = state.conn()?;
    projects::set_archived(&conn, name, archived)
}

/// The names of the archived projects — the Chats sidebar and the Documents filter read this.
#[tauri::command]
pub fn list_archived_projects(state: State<'_, AppState>) -> Result<Vec<String>> {
    let conn = state.conn()?;
    projects::archived_names(&conn)
}

/// Set (or update) a project's triage metadata — the user confirming/correcting an
/// AI proposal, or editing by hand in the focus/project view. Creates the row on
/// first set; blanks clear a field.
#[tauri::command]
pub fn set_project_metadata(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    deadline: Option<String>,
    size: Option<String>,
    blocked_by: Option<String>,
    // Manual priority override ("high"/"medium"/"low"); None / "auto" / blank = Auto (no tag).
    // Optional on the wire so an older caller that omits it still deserializes (serde → None).
    importance: Option<String>,
) -> Result<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::Other("project name is empty".into()));
    }
    let conn = state.conn()?;
    projects::set_metadata(&conn, name, deadline, size, blocked_by, importance)?;
    drop(conn);
    // A deadline moves the project's 'deadline' milestone (`set_primary_deadline`), and a task can
    // take its deadline from that milestone, so the open task views re-read (as `update_milestone`
    // has them do).
    tasks_changed(&app);
    Ok(())
}

/// Propose triage metadata (size/blocked-by/deadline) for projects, on
/// demand — the AI-proposes-you-confirm half of the focus view, mirroring
/// `propose_metadata`. `names` limits it to specific projects (default: all).
/// Proposals stream over `on_event`; the user confirms via `set_project_metadata`.
/// Runs on the background API key; never holds the DB lock across a model call.
#[tauri::command]
pub async fn propose_project_metadata(
    app: AppHandle,
    names: Option<Vec<String>>,
    on_event: Channel<ProjectProposalEvent>,
) -> Result<()> {
    let propose = propose_for_projects(app.clone(), names, on_event);
    app.state::<AppState>().in_one_vault(propose).await
}

async fn propose_for_projects(
    app: AppHandle,
    names: Option<Vec<String>>,
    on_event: Channel<ProjectProposalEvent>,
) -> Result<()> {
    let Some(mut plan) = llm_gateway::resolve_plan(&app, Role::Background)? else {
        return Err(Error::Other(llm_gateway::no_provider_message_for(
            &app,
            Role::Background,
        )));
    };

    // Bound the (untrusted webview) name list — one model call per name, so this
    // also caps runaway spend. Far above any real project count.
    const MAX_PROPOSE_NAMES: usize = 2_000;
    if names.as_ref().is_some_and(|n| n.len() > MAX_PROPOSE_NAMES) {
        return Err(Error::Other("too many projects selected at once".into()));
    }

    struct Target {
        name: String,
        samples: Vec<String>,
    }

    // Gather targets + their document samples + the full project list (for picking
    // a real parent/blocker) + models under a short lock, then drop it (rule #4).
    let (targets, all_projects) = {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let all_projects: Vec<String> = db::distinct_projects(&conn)?;
        let target_names = match names {
            Some(n) if !n.is_empty() => n,
            _ => all_projects.clone(),
        };
        let mut targets = Vec::new();
        for name in target_names {
            let samples = projects::document_samples(&conn, &name)?;
            targets.push(Target { name, samples });
        }
        (targets, all_projects)
    };

    let mut proposed = 0;
    let mut usage_rows: Vec<(Option<String>, openrouter::Usage, llm_gateway::CallMeta)> =
        Vec::new();
    for (i, t) in targets.into_iter().enumerate() {
        // One model call per project, so a long list re-resolves between them (#432): a run started
        // on mains follows the user onto battery at the next project.
        if i > 0 {
            llm_gateway::refresh_plan(&app, Role::Background, &mut plan);
        }
        let others: Vec<String> = all_projects
            .iter()
            .filter(|p| **p != t.name)
            .cloned()
            .collect();
        let (proposal, usage_info) =
            projects::propose(&app, &plan, &t.name, &t.samples, &others).await;
        if let Some((usage, served, meta)) = usage_info {
            // Attributed now: the plan the run ends on may not be the one that billed this call.
            usage_rows.push((
                served.or_else(|| Some(plan.primary_model_id().to_string())),
                usage,
                meta,
            ));
        }
        let _ = on_event.send(ProjectProposalEvent::Proposed {
            project: t.name,
            proposal,
        });
        proposed += 1;
    }
    log_background_usage(&app, plan.models(), &usage_rows);
    let _ = on_event.send(ProjectProposalEvent::Finished { proposed });
    Ok(())
}

/// The guards on the project-level *Merge into* (#279). Every one of these refuses BEFORE the
/// user types a confirmation, which is the point: a merge that fails halfway through the
/// ceremony reads as a bug, and one of these cases (merging out of Unsorted) would sweep the
/// whole inbox into another project if it ever got through.
#[cfg(test)]
mod merge_project_tests {
    use super::resolve_merge_pair;
    use crate::commands::shared::temp_db;
    use crate::entities;
    use rusqlite::Connection;

    /// A throwaway store holding these projects. The caller holds the folder, so it is removed
    /// when the test ends.
    fn conn_with_projects(names: &[&str]) -> (tempfile::TempDir, rusqlite::Connection) {
        let (dir, conn) = temp_db();
        for n in names {
            entities::resolve_project(&conn, n, true).unwrap();
        }
        (dir, conn)
    }

    #[test]
    fn resolves_a_real_pair_and_reports_the_target_canonical() {
        let (_dir, conn) = conn_with_projects(&["Landing Page Redesign", "Marketing"]);
        let (from, into, canonical) =
            resolve_merge_pair(&conn, "Landing Page Redesign", "Marketing").unwrap();
        assert_ne!(from, into);
        // The canonical is what the documents end up filed under — and so what the user types.
        assert_eq!(canonical, "Marketing");
    }

    #[test]
    fn refuses_merging_a_project_into_itself() {
        let (_dir, conn) = conn_with_projects(&["Atlas"]);
        let err = resolve_merge_pair(&conn, "Atlas", "Atlas").unwrap_err();
        assert!(
            err.to_string().contains("same project"),
            "unexpected error: {err}"
        );
    }

    /// An ALIAS of the target resolves to the same entity, so this is the self-merge case wearing
    /// a different name — and the one a user is most likely to reach by accident.
    #[test]
    fn refuses_a_self_merge_reached_through_an_alias() {
        let (_dir, conn) = conn_with_projects(&["Personal Manager"]);
        let id = entities::resolve_project(&conn, "Personal Manager", false)
            .unwrap()
            .unwrap();
        entities::add_alias(&conn, id, "PM").unwrap();
        let err = resolve_merge_pair(&conn, "PM", "Personal Manager").unwrap_err();
        assert!(
            err.to_string().contains("same project"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn refuses_merging_out_of_the_unsorted_inbox() {
        let (_dir, conn) = conn_with_projects(&["Unsorted", "Marketing"]);
        let err = resolve_merge_pair(&conn, "Unsorted", "Marketing").unwrap_err();
        assert!(err.to_string().contains("inbox"), "unexpected error: {err}");
        // Merging INTO Unsorted stays allowed — a deliberate "these belong back in the inbox".
        assert!(resolve_merge_pair(&conn, "Marketing", "Unsorted").is_ok());
    }

    #[test]
    fn refuses_an_unknown_or_blank_project() {
        let (_dir, conn) = conn_with_projects(&["Marketing"]);
        assert!(resolve_merge_pair(&conn, "Ghost", "Marketing").is_err());
        assert!(resolve_merge_pair(&conn, "Marketing", "Ghost").is_err());
        assert!(resolve_merge_pair(&conn, "   ", "Marketing").is_err());
    }

    // --- delete guards (#573) ---------------------------------------------------

    #[test]
    fn delete_resolves_a_real_project_to_its_canonical() {
        let (_dir, conn) = conn_with_projects(&["Marketing"]);
        let (id, canonical) = super::resolve_deletable_project(&conn, "Marketing").unwrap();
        assert!(id.is_some_and(|id| id > 0));
        assert_eq!(canonical, "Marketing");
    }

    /// Reached through an alias, the canonical is what comes back — which is what the dialog asks
    /// the user to type, so confirming against the clicked label would be confirming the wrong name.
    #[test]
    fn delete_through_an_alias_reports_the_canonical_name() {
        let (_dir, conn) = conn_with_projects(&["Personal Manager"]);
        let id = entities::resolve_project(&conn, "Personal Manager", false)
            .unwrap()
            .unwrap();
        entities::add_alias(&conn, id, "PM").unwrap();
        let (resolved, canonical) = super::resolve_deletable_project(&conn, "PM").unwrap();
        assert_eq!(resolved, Some(id));
        assert_eq!(canonical, "Personal Manager");
    }

    /// Deleting the inbox would destroy or strand every unreviewed document in it.
    #[test]
    fn refuses_to_delete_the_unsorted_inbox() {
        let (_dir, conn) = conn_with_projects(&["Unsorted", "Marketing"]);
        let err = super::resolve_deletable_project(&conn, "Unsorted").unwrap_err();
        assert!(err.to_string().contains("inbox"), "unexpected error: {err}");
        assert!(super::resolve_deletable_project(&conn, "Marketing").is_ok());
    }

    #[test]
    fn refuses_to_delete_an_unknown_or_blank_project() {
        let (_dir, conn) = conn_with_projects(&["Marketing"]);
        assert!(super::resolve_deletable_project(&conn, "Ghost").is_err());
        assert!(super::resolve_deletable_project(&conn, "   ").is_err());
    }

    // --- cards with no record, and names that are another project's ------------------

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    fn id_of(conn: &Connection, name: &str) -> Option<i64> {
        entities::resolve_project(conn, name, false).unwrap()
    }

    fn rows(conn: &Connection) -> Vec<String> {
        conn.prepare("SELECT name FROM projects ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap()
    }

    /// What the command does with a resolved name, without the files and chats.
    fn delete(conn: &Connection, project: &str) {
        let (id, canonical) = super::resolve_deletable_project(conn, project).unwrap();
        super::delete_satellites(conn, &canonical).unwrap();
        if let Some(id) = id {
            let inbox = entities::resolve_project(conn, "Unsorted", true)
                .unwrap()
                .unwrap();
            super::dispose_of_name(
                conn,
                id,
                &canonical,
                inbox,
                super::NameDisposition::Unsorted,
            )
            .unwrap();
        }
    }

    #[test]
    fn a_project_with_only_its_row_and_an_event_is_previewed_and_deleted() {
        let (_dir, conn) = conn_with_projects(&["Atlas 2"]);
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Atlas 2'), ('atlas');
             INSERT INTO tags(kind, name, norm) VALUES ('project', 'atlas', 'atlas');",
        )
        .unwrap();
        // Written directly: linking through `event_projects::set` would make the record too.
        conn.execute(
            "INSERT INTO event_projects(event_uid, project_name) VALUES ('kickoff', 'atlas')",
            [],
        )
        .unwrap();

        let preview = super::preview_delete(&conn, "atlas").unwrap();
        assert_eq!((preview.files, preview.chats), (0, 0));
        assert_eq!(preview.canonical, "atlas");
        assert_eq!(preview.name_fate, super::NameFate::Choice);
        assert_eq!(id_of(&conn, "atlas"), None, "the preview keeps nothing");

        delete(&conn, "atlas");

        assert_eq!(rows(&conn), ["Atlas 2"]);
        assert_eq!(count(&conn, "SELECT count(*) FROM event_projects"), 0);
        assert_eq!(
            count(&conn, "SELECT count(*) FROM tags WHERE norm = 'atlas'"),
            0
        );
        assert!(id_of(&conn, "Atlas 2").is_some());
    }

    #[test]
    fn a_card_in_another_casing_takes_its_milestones_and_chats_with_it() {
        let (_dir, conn) = conn_with_projects(&["Atlas"]);
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('atlas');
             INSERT INTO project_milestones(project_name, label) VALUES ('atlas', 'pitch');
             INSERT INTO conversations(project) VALUES ('atlas');
             INSERT INTO documents(vault_path, content_hash, project) VALUES ('a.md', 'a', 'atlas');",
        )
        .unwrap();

        let preview = super::preview_delete(&conn, "atlas").unwrap();
        assert_eq!(preview.canonical, "Atlas");
        assert_eq!(
            (preview.files, preview.chats, preview.milestones),
            (1, 1, 1)
        );
        assert_eq!(rows(&conn), ["atlas"], "the preview keeps nothing");

        let (id, canonical) = super::resolve_deletable_project(&conn, "atlas").unwrap();
        assert_eq!(id, id_of(&conn, "Atlas"));
        assert_eq!(
            crate::chat::conversations_in_project(&conn, &canonical, id.unwrap())
                .unwrap()
                .len(),
            1
        );
        // The command moves or deletes the file before the name goes.
        conn.execute("DELETE FROM documents", []).unwrap();
        delete(&conn, "Atlas");
        assert!(rows(&conn).is_empty());
        assert_eq!(count(&conn, "SELECT count(*) FROM project_milestones"), 0);
    }

    #[test]
    fn of_two_cards_that_differ_in_case_only_the_clicked_one_goes() {
        let (_dir, conn) = conn_with_projects(&["Atlas"]);
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Atlas'), ('atlas');
             INSERT INTO tags(kind, name, norm) VALUES ('project', 'Atlas', 'atlas');",
        )
        .unwrap();

        let preview = super::preview_delete(&conn, "atlas").unwrap();
        assert_eq!(preview.name_fate, super::NameFate::Freed);

        delete(&conn, "atlas");

        assert_eq!(rows(&conn), ["Atlas"]);
        assert!(id_of(&conn, "Atlas").is_some());
        assert_eq!(id_of(&conn, "atlas"), None, "not an alias of Unsorted");
        assert_eq!(crate::tags::project_names(&conn).unwrap(), ["Atlas"]);
    }

    /// The tag key folds only A to Z, so these two are two cards.
    #[test]
    fn a_card_is_not_reached_through_another_accented_casing() {
        let (_dir, conn) = conn_with_projects(&["Café"]);
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash, project, entity_id) \
             VALUES ('a.md', 'a', 'Café', ?1)",
            [id_of(&conn, "Café")],
        )
        .unwrap();
        conn.execute("INSERT INTO projects(name) VALUES ('CAFÉ')", [])
            .unwrap();

        let preview = super::preview_delete(&conn, "CAFÉ").unwrap();
        assert_eq!((preview.canonical.as_str(), preview.files), ("CAFÉ", 0));
        assert_eq!(preview.name_fate, super::NameFate::Freed);

        // With a file of its own, only that one is counted and moved.
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash, project) VALUES ('b.md', 'b', 'CAFÉ')",
            [],
        )
        .unwrap();
        let preview = super::preview_delete(&conn, "CAFÉ").unwrap();
        assert_eq!((preview.canonical.as_str(), preview.files), ("CAFÉ", 1));
        let merge = super::preview_merge(&conn, "CAFÉ", "Café").unwrap();
        assert_eq!((merge.into_canonical.as_str(), merge.files), ("Café", 1));
    }

    /// With nothing listed under the project's own spelling, the two are one card.
    #[test]
    fn a_lone_card_in_another_accented_casing_takes_its_files_with_it() {
        let (_dir, conn) = conn_with_projects(&["CAFÉ"]);
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash, project) VALUES ('a.md', 'a', 'Café')",
            [],
        )
        .unwrap();

        let preview = super::preview_delete(&conn, "Café").unwrap();

        assert_eq!((preview.canonical.as_str(), preview.files), ("CAFÉ", 1));
    }

    /// "PM" is another name for "Personal Manager", and also an old row of its own.
    fn with_a_leftover_row() -> (tempfile::TempDir, Connection) {
        let (dir, conn) = conn_with_projects(&["Personal Manager", "Marketing"]);
        let id = id_of(&conn, "Personal Manager").unwrap();
        entities::add_alias(&conn, id, "PM").unwrap();
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Personal Manager'), ('PM');
             INSERT INTO project_milestones(project_name, label) VALUES ('PM', 'pitch');",
        )
        .unwrap();
        (dir, conn)
    }

    #[test]
    fn a_leftover_row_deletes_only_itself() {
        let (_dir, conn) = with_a_leftover_row();
        let owner = id_of(&conn, "Personal Manager");
        let preview = super::preview_delete(&conn, "PM").unwrap();
        assert_eq!(preview.canonical, "PM");
        let owner_name = "Personal Manager".to_string();
        assert_eq!(
            preview.name_fate,
            super::NameFate::Kept { owner: owner_name }
        );
        assert_eq!((preview.files, preview.milestones), (0, 1));

        delete(&conn, "PM");

        assert_eq!(rows(&conn), ["Personal Manager"]);
        assert_eq!(id_of(&conn, "PM"), owner);
    }

    #[test]
    fn a_leftover_row_is_not_merged_from_or_into() {
        let (_dir, conn) = with_a_leftover_row();
        for (from, into) in [("PM", "Marketing"), ("Marketing", "PM")] {
            let err = resolve_merge_pair(&conn, from, into).unwrap_err();
            assert!(
                err.to_string().contains("Delete it instead"),
                "unexpected error: {err}"
            );
        }
        assert_eq!(rows(&conn), ["PM", "Personal Manager"]);
    }

    /// Files filed under the other name are the owner's, so the card means the owner.
    #[test]
    fn a_listed_other_name_with_files_still_means_its_owner() {
        let (_dir, conn) = with_a_leftover_row();
        conn.execute(
            "INSERT INTO documents(vault_path, content_hash, project, entity_id) \
             VALUES ('a.md', 'a', 'PM', ?1)",
            [id_of(&conn, "PM")],
        )
        .unwrap();
        let (_, canonical) = super::resolve_deletable_project(&conn, "PM").unwrap();
        assert_eq!(canonical, "Personal Manager");
    }

    /// The damaged state an older rename could leave: "Y" is a project's own name and another
    /// project's alias.
    #[test]
    fn a_projects_own_name_wins_over_another_projects_alias() {
        let (_dir, conn) = conn_with_projects(&["Y", "Z"]);
        let (y, z) = (id_of(&conn, "Y").unwrap(), id_of(&conn, "Z").unwrap());
        conn.execute(
            "UPDATE entity_aliases SET entity_id = ?1 WHERE alias = 'Y'",
            [z],
        )
        .unwrap();

        let deletable = super::resolve_deletable_project(&conn, "Y").unwrap();
        assert_eq!(deletable, (Some(y), "Y".to_string()));
        let (from, into, _) = resolve_merge_pair(&conn, "Y", "Z").unwrap();
        assert_eq!((from, into), (y, z));
        let (from, into, canonical) = resolve_merge_pair(&conn, "Z", "Y").unwrap();
        assert_eq!((from, into), (z, y));
        assert_eq!(canonical, "Y");
    }

    /// The card shows the row of its own casing, so that is the triage the survivor keeps.
    #[test]
    fn a_merge_into_a_card_of_another_casing_keeps_the_cards_triage() {
        let (_dir, conn) = conn_with_projects(&["Atlas", "Marketing"]);
        conn.execute_batch(
            "INSERT INTO projects(name, deadline, size, importance) \
                 VALUES ('Atlas', NULL, 'quick', 'low'), ('atlas', '2026-11-05', 'large', 'high');
             INSERT INTO documents(vault_path, content_hash, project) \
                 VALUES ('a.md', 'a', 'atlas');",
        )
        .unwrap();

        resolve_merge_pair(&conn, "Marketing", "atlas").unwrap();

        let row: (String, String, String) = conn
            .query_row(
                "SELECT deadline, size, importance FROM projects WHERE name = 'Atlas'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, ("2026-11-05".into(), "large".into(), "high".into()));
    }

    #[test]
    fn a_merge_takes_a_row_with_no_record_and_its_preview_keeps_nothing() {
        let (_dir, conn) = conn_with_projects(&["Marketing"]);
        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Old');
             INSERT INTO project_milestones(project_name, label) VALUES ('Old', 'pitch');",
        )
        .unwrap();
        let preview = super::preview_merge(&conn, "Old", "Marketing").unwrap();
        assert_eq!(preview.milestones, 1);
        assert_eq!(id_of(&conn, "Old"), None);
        assert!(resolve_merge_pair(&conn, "Old", "Marketing").is_ok());
    }
}

/// What the mods are told when a project is renamed, folded in or deleted (`projects.renamed`,
/// `.merged`, `.deleted`): captured inside each command's mutation, from the names it acted on.
#[cfg(test)]
mod project_change_tests {
    use super::*;
    use crate::commands::shared::temp_db;
    use crate::mods::api::test_support::{insert_mod, ModRow};

    fn project(conn: &Connection, name: &str) -> i64 {
        entities::resolve_project(conn, name, true)
            .unwrap()
            .expect("created")
    }

    #[test]
    fn the_three_helpers_trim_and_say_nothing_when_the_name_did_not_change() {
        assert_eq!(
            renamed(" Atlas ", " Atlas 2"),
            Some(ProjectChange::Renamed {
                from: "Atlas".into(),
                to: "Atlas 2".into()
            })
        );
        assert_eq!(
            renamed("Atlas", " Atlas "),
            None,
            "the same name once trimmed"
        );
        assert_eq!(renamed("", "Atlas"), None);
        assert_eq!(renamed("Atlas", "  "), None);
        assert_eq!(
            merged("Old", " Keeper"),
            Some(ProjectChange::Merged {
                from: "Old".into(),
                into: "Keeper".into()
            })
        );
        assert_eq!(merged("Same", "Same"), None);
        assert_eq!(merged(" ", "Keeper"), None);
        assert_eq!(
            project_deleted(" Gone "),
            Some(ProjectChange::Deleted {
                name: "Gone".into()
            })
        );
        assert_eq!(project_deleted("  "), None);
    }

    /// A mod that holds `projects.read` and keeps a project's name in its `board` value.
    fn board_mod(conn: &Connection, project: &str) {
        insert_mod(
            conn,
            &ModRow {
                keys: vec![("board", "content")],
                consented: false,
                ..ModRow::signed("acme.board", "second", &["storage", "projects.read"])
            },
        );
        conn.execute(
            "UPDATE mods SET project_refs = ?1 WHERE id = 'acme.board'",
            [r#"[{"key":"board","path":"$.cards[*].project"}]"#],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO mod_kv(mod_id, key, class, value) VALUES ('acme.board', 'board', 'content', ?1)",
            [format!(r#"{{"cards":[{{"project":"{project}"}}]}}"#)],
        )
        .unwrap();
    }

    fn board_project(conn: &Connection) -> String {
        let v: String = conn
            .query_row(
                "SELECT value FROM mod_kv WHERE mod_id = 'acme.board'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str::<serde_json::Value>(&v).unwrap()["cards"][0]["project"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    /// The tag's match key ignores case, so this rename has one key on both sides and still has to
    /// change the name shown: left as it was, the project page asks for a name no link is under.
    #[test]
    fn a_rename_of_letter_case_alone_is_found_under_the_new_spelling() {
        let (_dir, conn) = temp_db();
        let id = project(&conn, "atlas");
        conn.execute(
            "INSERT INTO documents(id, vault_path, content_hash, project, entity_id) \
             VALUES (1, 'v1', 'h1', 'atlas', ?1)",
            [id],
        )
        .unwrap();
        crate::tags::set_document_projects(&conn, 1, "atlas", &[]).unwrap();
        crate::milestones::add(&conn, "atlas", "pitch", None, None).unwrap();
        let ev = crate::calendar::CalendarEvent {
            uid: Some("kickoff@example.org".into()),
            start: "2026-11-03T09:00:00Z".into(),
            ..Default::default()
        };
        crate::event_projects::set(
            &conn,
            &ev,
            Some("atlas"),
            crate::event_projects::Reach::Every,
        )
        .unwrap();

        rename_rekey(&conn, id, "Atlas").unwrap();
        // The command's rewrite of the documents, which follows the re-key.
        conn.execute("UPDATE documents SET project = 'Atlas'", [])
            .unwrap();

        assert_eq!(crate::tags::project_names(&conn).unwrap(), ["Atlas"]);
        let names: Vec<String> = projects::list_overviews(&conn, "2026-11-01")
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(names, ["Atlas"]);
        assert_eq!(
            crate::milestones::list_for_project(&conn, "Atlas", "2026-11-01")
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            crate::event_projects::Links::load(&conn)
                .unwrap()
                .answer(&ev),
            crate::event_projects::Answer::Project {
                name: "Atlas",
                only_this: false
            }
        );
    }

    #[test]
    fn a_rename_onto_a_name_with_its_own_row_keeps_the_renamed_projects_triage() {
        for archived in [true, false] {
            let (_dir, conn) = temp_db();
            let id = project(&conn, "Personal Manager");
            entities::add_alias(&conn, id, "PM").unwrap();
            conn.execute_batch(
                "INSERT INTO projects(name, size, importance, last_touched) \
                     VALUES ('Personal Manager', 'quick', 'high', '2026-10-02T00:00:00.000Z'); \
                 INSERT INTO projects(name, size, importance, blocked_by) \
                     VALUES ('PM', 'large', 'low', 'Beacon');",
            )
            .unwrap();
            projects::set_archived(&conn, "Personal Manager", archived).unwrap();
            projects::set_archived(&conn, "PM", !archived).unwrap();
            crate::milestones::add(&conn, "PM", "pitch", None, None).unwrap();

            rename_rekey(&conn, id, "PM").unwrap();

            let row: (String, String, String, String, bool) = conn
                .query_row(
                    "SELECT size, importance, blocked_by, last_touched, archived_at IS NOT NULL \
                       FROM projects WHERE name = 'PM'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .unwrap();
            assert_eq!(
                row,
                (
                    "quick".into(),
                    "high".into(),
                    "Beacon".into(),
                    "2026-10-02T00:00:00.000Z".into(),
                    archived
                )
            );
            assert!(!projects::has_row(&conn, "Personal Manager").unwrap());
            let milestones = crate::milestones::list_for_project(&conn, "PM", "2026-11-01");
            assert_eq!(milestones.unwrap().len(), 1);
        }
    }

    #[test]
    fn a_rename_onto_an_archived_card_leaves_it_archived_unless_the_project_showed_its_own() {
        // Where the renamed project's one file is listed, and whether the card stays archived.
        for (files, archived) in [(None, true), (Some("atlas"), true), (Some("Atlas"), false)] {
            let (_dir, conn) = temp_db();
            let id = project(&conn, "Atlas");
            projects::set_archived(&conn, "atlas", true).unwrap();
            if let Some(name) = files {
                conn.execute(
                    "INSERT INTO documents(id, vault_path, content_hash, project, entity_id) \
                     VALUES (1, 'v1', 'h1', ?1, ?2)",
                    rusqlite::params![name, id],
                )
                .unwrap();
                crate::tags::set_document_projects(&conn, 1, name, &[]).unwrap();
            }

            rename_rekey(&conn, id, "atlas").unwrap();

            let names = projects::archived_names(&conn).unwrap();
            assert_eq!(names == ["atlas"], archived, "files under {files:?}");
        }
    }

    /// Files under another name are a second card: its being archived is not the renamed one's.
    #[test]
    fn a_rename_onto_an_archived_other_name_with_files_leaves_the_project_active() {
        let (_dir, conn) = temp_db();
        let id = project(&conn, "Personal Manager");
        entities::add_alias(&conn, id, "PM").unwrap();
        for (doc, name) in [(1, "Personal Manager"), (2, "PM")] {
            conn.execute(
                "INSERT INTO documents(id, vault_path, content_hash, project, entity_id) \
                 VALUES (?1, ?2, ?2, ?2, ?3)",
                rusqlite::params![doc, name, id],
            )
            .unwrap();
            crate::tags::set_document_projects(&conn, doc, name, &[]).unwrap();
        }
        projects::set_archived(&conn, "PM", true).unwrap();

        rename_rekey(&conn, id, "PM").unwrap();

        assert!(projects::archived_names(&conn).unwrap().is_empty());
    }

    #[test]
    fn a_rename_captures_the_old_name_before_it_moves_and_re_keys_the_mods_data() {
        let (_dir, conn) = temp_db();
        let id = project(&conn, "Atlas");
        board_mod(&conn, "Atlas");
        let rekey = rename_rekey(&conn, id, "Atlas Two").unwrap();
        assert_eq!(rekey.canonical, "Atlas Two");
        assert_eq!(
            rekey.change,
            Some(ProjectChange::Renamed {
                from: "Atlas".into(),
                to: "Atlas Two".into()
            })
        );
        assert_eq!(board_project(&conn), "Atlas Two");
    }

    #[test]
    fn a_fold_captures_the_folded_name_before_its_entity_is_gone() {
        let (_dir, conn) = temp_db();
        let from = project(&conn, "Old Name");
        let into = project(&conn, "Keeper");
        board_mod(&conn, "Old Name");
        let rekey = fold_rekey(&conn, from, into).unwrap();
        assert_eq!(rekey.canonical, "Keeper");
        assert_eq!(
            rekey.change,
            Some(ProjectChange::Merged {
                from: "Old Name".into(),
                into: "Keeper".into()
            }),
            "a merge is told as a merge, with the folded project's name"
        );
        assert_eq!(board_project(&conn), "Keeper");
    }

    /// The four commands (`rename_entity`, `merge_entities`, `merge_projects`, `delete_project`) need
    /// the running app (vault, cipher, the guard), which no test here builds. What each must do is one
    /// line: hand back the change its helper made from the names it acted on, and announce it
    /// through `project_changed` once committed. Read the source for exactly that.
    #[test]
    fn each_of_the_four_commands_returns_its_own_change_and_announces_it_once_committed() {
        let src = include_str!("canon.rs");
        let body = |name: &str| -> &str {
            let start = src
                .find(&format!("pub async fn {name}("))
                .unwrap_or_else(|| panic!("{name} exists"));
            let rest = &src[start..];
            // A top-level function ends at the first closing brace in the first column.
            &rest[..rest.find("\n}\n").expect("the function ends")]
        };
        let announces = |b: &str| b.contains("project_changed(&notify, change);");
        for (name, returns) in [
            ("rename_entity", "Ok(rekey.change)"),
            ("merge_entities", "Ok(rekey.change)"),
            ("merge_projects", "Ok(rekey.change)"),
            ("delete_project", "Ok(project_deleted(&canonical))"),
        ] {
            let b = body(name);
            assert!(b.contains(returns), "{name} returns {returns}");
            assert!(announces(b), "{name} announces after the commit");
        }
        assert!(body("rename_entity").contains("rename_rekey("));
        for name in ["merge_entities", "merge_projects"] {
            assert!(body(name).contains("fold_rekey("), "{name}");
        }
        // Only a delete says `deleted`, and only a fold says `merged`.
        assert!(!body("rename_entity").contains("project_deleted"));
        assert!(!body("delete_project").contains("rekey"));
    }
}
