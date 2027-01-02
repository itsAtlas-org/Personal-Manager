// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Taking a merge apart later (#1725): for [`APART_DAYS`] days the record of whoever stayed says who was
//! merged into them, and "Separate" makes two people of them again.
//!
//! Unlike the Undo beside a merge, this has to work after either was changed. The one rule:
//!
//! - **The person who was folded in comes back as they were**, with their own id and uid.
//! - **Whoever stayed keeps everything that was changed or added since.** What the merge itself had given
//!   them, and nobody touched since, goes back to what it was: a value the other had filled in, a detail,
//!   a label, a timeline entry. So nothing is lost; something changed since may stand on both.
//!
//! What was "changed since" is read off the survivor as the merge left them, kept in the same step
//! ([`UndoStep`]). Name parts are one thing, as in the merge, and so are a birthday and its 29 February
//! answer, and where and when they met.
//!
//! Every link goes back to the person it came with and is marked, so that a contact at Google or Apple that
//! was sent the merged record is sent its own again. The two are then marked as not the same person.
//!
//! **The copy** is a row of `person_merges`, in PM's encrypted database like the people themselves. It goes
//! with the survivor when they are deleted for good, and after [`APART_DAYS`] days ([`purge`]). When the
//! survivor is folded into somebody in turn, their copies go along in that step and come back with them.

use std::collections::{HashMap, HashSet};

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::{close_ranks, details_image, hand_back, images, int, RowImage, UndoStep};
use crate::contacts_accounts::Acct;
use crate::error::Result;
use crate::people::sources::parse_ident_list;
use crate::people::{
    dupes, in_tx, links, me, no_such_person, note_former_name, now, outbox, pairs, refuse,
    rekey_person, require_transaction, touch_people,
};

/// How long two merged people can be taken apart.
pub const APART_DAYS: i64 = 30;

/// The words for two people who can't be separated any more.
const TOO_LATE: &str = "These two can no longer be separated.";

/// Columns of a detail that change without the user changing the detail: its place in the list, its keys
/// and times, and its pin on the map.
const NOT_A_CHANGE: [&str; 7] = [
    "person_id",
    "position",
    "value_key",
    "src_key",
    "place",
    "created_at",
    "updated_at",
];

/// Columns of a person that are one thing: a change of one keeps them all.
const TOGETHER: [&[&str]; 5] = [
    &[
        "display_name",
        "name_prefix",
        "given_name",
        "middle_name",
        "family_name",
        "name_suffix",
    ],
    &["birthday", "leap_day"],
    &["met_where", "met_on"],
    &["notes", "note_blocks"],
    &["touch_every", "touch_since", "touch_snoozed"],
];

/// Columns of a person that stand alone.
const ALONE: [&str; 2] = ["starred", "created_at"];

// --- the copy --------------------------------------------------------------------------------------

/// A merge that is kept, as it goes along when its survivor is merged into somebody.
#[derive(Serialize, Deserialize)]
pub(super) struct Kept {
    /// Its row, which it has again once it is back: an Undo of both merges goes by it.
    id: i64,
    merged_at: String,
    step: UndoStep,
}

/// One value of a row as JSON.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Cell {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

/// `#[serde(with)]` for a row's values.
pub(super) mod cells {
    use super::{Cell, SqlValue};
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer>(vals: &[SqlValue], out: S) -> Result<S::Ok, S::Error> {
        let cells: Vec<Cell> = vals
            .iter()
            .map(|v| match v {
                SqlValue::Null => Cell::Null,
                SqlValue::Integer(n) => Cell::Integer(*n),
                SqlValue::Real(n) => Cell::Real(*n),
                SqlValue::Text(t) => Cell::Text(t.clone()),
                SqlValue::Blob(b) => Cell::Blob(b.clone()),
            })
            .collect();
        cells.serialize(out)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<SqlValue>, D::Error> {
        let cells = Vec::<Cell>::deserialize(from)?;
        Ok(cells
            .into_iter()
            .map(|c| match c {
                Cell::Null => SqlValue::Null,
                Cell::Integer(n) => SqlValue::Integer(n),
                Cell::Real(n) => SqlValue::Real(n),
                Cell::Text(t) => SqlValue::Text(t),
                Cell::Blob(b) => SqlValue::Blob(b),
            })
            .collect())
    }
}

/// Write a merge under `id`, or as a new one.
fn store(tx: &Connection, id: Option<i64>, merged_at: &str, step: &UndoStep) -> Result<i64> {
    // The error names no value: serde's own says only what kind of thing didn't fit.
    let text = serde_json::to_string(step).map_err(|_| refuse("internal error"))?;
    tx.execute(
        "INSERT INTO person_merges(id, survivor_id, merged_at, step) VALUES (?1, ?2, ?3, ?4)",
        params![id, step.survivor, merged_at, text],
    )?;
    Ok(tx.last_insert_rowid())
}

/// Keep a merge that was just made. Returns its row, for the Undo.
pub(super) fn keep(tx: &Connection, step: &UndoStep) -> Result<i64> {
    store(tx, None, &now(tx)?, step)
}

/// The kept merges of a person, or of everybody, oldest first. One that can't be read is left out: it can't
/// be taken apart, and goes with its time.
fn read(conn: &Connection, survivor: Option<i64>) -> Result<Vec<Kept>> {
    let mut stmt = conn.prepare(
        "SELECT id, merged_at, step FROM person_merges WHERE ?1 IS NULL OR survivor_id = ?1 \
          ORDER BY id",
    )?;
    let rows = stmt
        .query_map(params![survivor], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?))
        })?
        .collect::<std::result::Result<Vec<(i64, String, String)>, _>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, merged_at, text)| {
            let mut step: UndoStep = serde_json::from_str(&text).ok()?;
            step.kept = id;
            Some(Kept {
                id,
                merged_at,
                step,
            })
        })
        .collect())
}

pub(super) fn kept_of(conn: &Connection, survivor: i64) -> Result<Vec<Kept>> {
    read(conn, Some(survivor))
}

/// The merge was taken back or apart: its own copy goes, and the folded person has theirs again.
pub(super) fn put_back(tx: &Connection, s: &UndoStep) -> Result<()> {
    tx.execute("DELETE FROM person_merges WHERE id = ?1", params![s.kept])?;
    for kept in &s.inner {
        store(tx, Some(kept.id), &kept.merged_at, &kept.step)?;
    }
    Ok(())
}

/// Whether a merge of `merged_at` can still be taken apart at `at`, both ISO UTC instants of PM's own.
fn in_time(conn: &Connection, merged_at: &str, at: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT ?1 >= strftime('%Y-%m-%dT%H:%M:%fZ', ?2, ?3)",
        params![merged_at, at, format!("-{APART_DAYS} days")],
        |r| r.get(0),
    )?)
}

/// Rewrite the kept merges by `change`, which says whether it changed anything of one.
fn rewrite(
    tx: &Connection,
    mut change: impl FnMut(&mut UndoStep, Option<i64>) -> Result<bool>,
) -> Result<()> {
    for mut kept in read(tx, None)? {
        let survivor = kept.step.survivor;
        if change(&mut kept.step, Some(survivor))? {
            let text = serde_json::to_string(&kept.step).map_err(|_| refuse("internal error"))?;
            tx.execute(
                "UPDATE person_merges SET step = ?2 WHERE id = ?1",
                params![kept.id, text],
            )?;
        }
    }
    Ok(())
}

/// Forget the merges whose time is up at `at`, those inside another's too. Returns how many went.
pub fn purge(tx: &Connection, at: &str) -> Result<usize> {
    let mut gone = tx.execute(
        "DELETE FROM person_merges WHERE merged_at < strftime('%Y-%m-%dT%H:%M:%fZ', ?1, ?2)",
        params![at, format!("-{APART_DAYS} days")],
    )?;
    fn prune(tx: &Connection, step: &mut UndoStep, at: &str) -> Result<usize> {
        let mut gone = 0;
        for mut kept in std::mem::take(&mut step.inner) {
            if in_time(tx, &kept.merged_at, at)? {
                gone += prune(tx, &mut kept.step, at)?;
                step.inner.push(kept);
            } else {
                gone += 1;
            }
        }
        Ok(gone)
    }
    rewrite(tx, |step, _| {
        let n = prune(tx, step, at)?;
        gone += n;
        Ok(n > 0)
    })?;
    Ok(gone)
}

/// A project was renamed, or merged into another: the copies name projects, so they follow. Called while
/// the people still have their links under the old name.
pub(crate) fn rename_project(tx: &Connection, old: &str, new: &str) -> Result<()> {
    fn follow(
        tx: &Connection,
        step: &mut UndoStep,
        survivor: Option<i64>,
        (old, new): (&str, &str),
    ) -> Result<bool> {
        let mut changed = false;
        for (project, _) in step.folded_projects.iter_mut().filter(|(p, _)| p == old) {
            *project = new.to_string();
            changed = true;
        }
        if let Some(at) = step.added_projects.iter().position(|p| p == old) {
            changed = true;
            // Already on the other project by themselves, whoever stayed is left on it.
            let theirs = survivor.is_some_and(|_| !step.added_projects.iter().any(|p| p == new))
                && tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM person_projects \
                      WHERE person_id = ?1 AND project_name = ?2)",
                    params![survivor, new],
                    |r| r.get::<_, bool>(0),
                )?;
            if theirs {
                step.added_projects.remove(at);
            } else {
                step.added_projects[at] = new.to_string();
            }
        }
        for kept in &mut step.inner {
            changed |= follow(tx, &mut kept.step, None, (old, new))?;
        }
        Ok(changed)
    }
    rewrite(tx, |step, survivor| follow(tx, step, survivor, (old, new)))
}

// --- what the record shows -----------------------------------------------------------------------------

/// Somebody who was merged into a person and can be taken apart from them.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct MergedIn {
    /// The merge, for [`separate`].
    pub id: i64,
    pub name: String,
    pub merged_at: String,
}

/// Who can be taken apart from this person, the newest merge first.
pub fn of(conn: &Connection, person: i64) -> Result<Vec<MergedIn>> {
    let at = now(conn)?;
    let mut all = Vec::new();
    for kept in read(conn, Some(person))?.into_iter().rev() {
        if in_time(conn, &kept.merged_at, &at)? {
            all.push(MergedIn {
                id: kept.id,
                name: text_of(&kept.step.folded_row, "display_name").unwrap_or_default(),
                merged_at: kept.merged_at,
            });
        }
    }
    Ok(all)
}

// --- taking it apart -----------------------------------------------------------------------------------

impl RowImage {
    fn get(&self, col: &str) -> Option<&SqlValue> {
        let at = self.cols.iter().position(|c| c == col)?;
        self.vals.get(at)
    }

    fn set(&mut self, col: &str, val: SqlValue) {
        if let Some(at) = self.cols.iter().position(|c| c == col) {
            self.vals[at] = val;
        }
    }

    fn row_id(&self, col: &str) -> Option<i64> {
        match self.get(col) {
            Some(SqlValue::Integer(id)) => Some(*id),
            _ => None,
        }
    }

    /// The image without some of its columns, for one that is to get an id of its own.
    fn without(&self, gone: &[&str]) -> RowImage {
        let kept = self.cols.iter().zip(&self.vals);
        let (cols, vals) = kept
            .filter(|(c, _)| !gone.contains(&c.as_str()))
            .map(|(c, v)| (c.clone(), v.clone()))
            .unzip();
        RowImage { cols, vals }
    }

    /// The two say the same, but for columns only one of them has (an older PM's) and those in `but`.
    fn says(&self, other: &RowImage, but: &[&str]) -> bool {
        self.cols
            .iter()
            .filter(|c| !but.contains(&c.as_str()))
            .all(|c| match (self.get(c), other.get(c)) {
                (Some(a), Some(b)) => a == b,
                _ => true,
            })
    }
}

fn text_of(row: &RowImage, col: &str) -> Option<String> {
    match row.get(col) {
        Some(SqlValue::Text(t)) => Some(t.clone()),
        _ => None,
    }
}

fn exists(tx: &Connection, sql: &str, args: impl rusqlite::Params) -> Result<bool> {
    Ok(tx.query_row(sql, args, |r| r.get(0))?)
}

/// Make two people of `person` and the one merged into them by the merge `id`. Returns the id of the
/// person who is there again.
pub fn separate(conn: &Connection, person: i64, id: i64) -> Result<i64> {
    in_tx(conn, |tx| separate_in(tx, person, id))
}

fn separate_in(tx: &Connection, person: i64, id: i64) -> Result<i64> {
    require_transaction(tx)?;
    let current = images(tx, "people", "id = ?1", &[int(person)])?
        .pop()
        .ok_or_else(no_such_person)?;
    if !matches!(current.get("trashed_at"), Some(SqlValue::Null)) {
        return Err(refuse("Restore them from Trash before separating them."));
    }
    let found = read(tx, Some(person))?.into_iter().find(|m| m.id == id);
    let Some(Kept {
        merged_at, step: s, ..
    }) = found
    else {
        return Err(refuse(TOO_LATE));
    };
    let taken = exists(
        tx,
        "SELECT EXISTS(SELECT 1 FROM people WHERE id = ?1 OR uid = ?2)",
        params![s.folded, s.folded_ident],
    )?;
    if taken || !in_time(tx, &merged_at, &now(tx)?)? {
        return Err(refuse(TOO_LATE));
    }
    let called = text_of(&current, "display_name").unwrap_or_default();

    pairs::name_links(tx, person)?;
    s.folded_row.insert(tx, "people", false)?;
    survivor_row_back(tx, &s, &current)?;
    for source in &s.moved_sources {
        tx.execute(
            "UPDATE person_sources SET person_id = ?1 WHERE id = ?2 AND person_id = ?3",
            params![s.folded, source, person],
        )?;
    }
    details_apart(tx, &s)?;
    links::unfollow_merge(tx, s.folded, person, &s.relinked)?;
    hand_back(tx, &s)?;
    creates_back(tx, &s)?;
    distinct_back(tx, &s)?;
    if s.moved_me {
        me::follow_merge(tx, person, s.folded)?;
    }
    put_back(tx, &s)?;

    let both = [person, s.folded];
    for one in both {
        rekey_person(tx, one)?;
    }
    touch_people(tx, &both)?;
    for one in both {
        note_former_name(tx, one, &called, None)?;
    }
    outbox::mark_dirty(tx, &both)?;
    Ok(s.folded)
}

/// The survivor's own row: each part nobody changed since the merge is what it was before it.
fn survivor_row_back(tx: &Connection, s: &UndoStep, current: &RowImage) -> Result<()> {
    let untouched = |cols: &[&str]| {
        cols.iter()
            .all(|c| match (current.get(c), s.survivor_after.get(c)) {
                (Some(a), Some(b)) => a == b,
                // A column PM has had only since the merge, and nothing in it.
                (Some(SqlValue::Null), None) => true,
                _ => false,
            })
    };
    let alone = ALONE.iter().map(std::slice::from_ref);
    let mut back = RowImage {
        cols: Vec::new(),
        vals: Vec::new(),
    };
    for cols in TOGETHER.into_iter().chain(alone) {
        if !untouched(cols) {
            continue;
        }
        for col in cols {
            if let Some(was) = s.survivor_row.get(col) {
                back.cols.push(col.to_string());
                back.vals.push(was.clone());
            }
        }
    }
    // The uids that came with the folded person are theirs again. One folded in since stays.
    let list = |row: &RowImage| parse_ident_list(text_of(row, "merged_uids").as_deref());
    let own = list(&s.survivor_row);
    let theirs = list(&s.folded_row);
    let mut idents = list(current);
    idents.retain(|i| own.contains(i) || (*i != s.folded_ident && !theirs.contains(i)));
    back.cols.push("merged_uids".into());
    back.vals.push(if idents.is_empty() {
        SqlValue::Null
    } else {
        SqlValue::Text(serde_json::to_string(&idents).map_err(|_| refuse("internal error"))?)
    });
    back.restore_onto(tx, "people", s.survivor)
}

/// The details: see the module's rule. Each of the folded person's is the item of their contacts that it was
/// while it stood on the survivor, or that the one it was the same as was.
fn details_apart(tx: &Connection, s: &UndoStep) -> Result<()> {
    let by_id = |rows: &[RowImage]| -> HashMap<i64, RowImage> {
        rows.iter()
            .filter_map(|r| Some((r.row_id("id")?, r.clone())))
            .collect()
    };
    let now_there = by_id(&details_image(tx, [s.survivor, s.survivor])?);
    let after = by_id(&s.details_after);
    let (theirs, own): (Vec<RowImage>, Vec<RowImage>) = s
        .details
        .iter()
        .cloned()
        .partition(|r| r.row_id("person_id") == Some(s.folded));
    let own = by_id(&own);

    let mut kinds: HashSet<String> = HashSet::new();
    for (id, row) in &now_there {
        kinds.extend(text_of(row, "kind"));
        let Some(left) = after.get(id) else { continue };
        if !row.says(left, &NOT_A_CHANGE) {
            continue;
        }
        match own.get(id) {
            Some(was) if was.says(row, &NOT_A_CHANGE) => {}
            Some(was) => was
                .without(&NOT_A_CHANGE)
                .without_a_lost_link(tx)?
                .restore_onto(tx, "person_details", *id)?,
            None => {
                tx.execute("DELETE FROM person_details WHERE id = ?1", params![id])?;
            }
        }
    }
    for kind in &kinds {
        close_ranks(tx, s.survivor, kind)?;
    }

    let same_as: HashMap<i64, i64> = s.same_as.iter().copied().collect();
    for was in &theirs {
        let id = was.row_id("id").unwrap_or_default();
        let mut back = was.without_a_lost_link(tx)?;
        if let Some(stood) = now_there.get(same_as.get(&id).unwrap_or(&id)) {
            back.set(
                "src_key",
                stood.get("src_key").cloned().unwrap_or(SqlValue::Null),
            );
        }
        // Changed since, it stays where it is, and the folded person's own is another row.
        let there = exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM person_details WHERE id = ?1)",
            params![id],
        )?;
        let gone: &[&str] = if there { &["id"] } else { &[] };
        back.without(gone).insert(tx, "person_details", false)?;
    }
    // Somebody a relation is linked to may have another name by now.
    tx.execute(
        "UPDATE person_details SET value = (SELECT display_name FROM people WHERE id = linked_person) \
          WHERE person_id IN (?1, ?2) AND linked_person IS NOT NULL",
        params![s.survivor, s.folded],
    )?;
    Ok(())
}

/// A create that was waiting and that the merge dropped is waiting again, on an account PM still has, for
/// somebody who has no contact there by now.
fn creates_back(tx: &Connection, s: &UndoStep) -> Result<()> {
    for create in &s.dropped_creates {
        let (Some(id), Some(provider), Some(email)) = (
            create.row_id("id"),
            text_of(create, "provider"),
            text_of(create, "account"),
        ) else {
            continue;
        };
        let whose = if s.moved_sources.contains(&id) {
            s.folded
        } else {
            s.survivor
        };
        let known = exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM person_sources WHERE provider = ?1 AND account = ?2)",
            params![provider, email],
        )?;
        let waits = exists(
            tx,
            "SELECT EXISTS(SELECT 1 FROM person_sources \
              WHERE person_id = ?1 AND provider = ?2 AND account = ?3 AND state = ?4)",
            params![whose, provider, email, crate::people::STATE_PENDING_CREATE],
        )?;
        let has = outbox::has_contact_on(tx, whose, Acct::new(&provider, &email), None)?;
        if known && !waits && !has {
            let mut back = create.clone();
            back.set("person_id", int(whose));
            back.insert(tx, "person_sources", true)?;
        }
    }
    Ok(())
}

/// The "not the same person" answers each had, where the other person is still there. And one more: these two.
fn distinct_back(tx: &Connection, s: &UndoStep) -> Result<()> {
    for (low, high) in &s.pairs_created {
        tx.execute(
            "DELETE FROM person_distinct_pairs WHERE low_uid = ?1 AND high_uid = ?2",
            params![low, high],
        )?;
    }
    for pair in &s.pairs_before {
        let here = |col: &str| -> Result<bool> {
            exists(
                tx,
                "SELECT EXISTS(SELECT 1 FROM people WHERE uid = ?1)",
                params![text_of(pair, col)],
            )
        };
        if here("low_uid")? && here("high_uid")? {
            pair.insert(tx, "person_distinct_pairs", true)?;
        }
    }
    dupes::mark_distinct_in(tx, s.survivor, s.folded)?;
    Ok(())
}

#[cfg(test)]
#[path = "apart_tests.rs"]
mod tests;
