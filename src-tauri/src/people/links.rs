// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A relation that is one of the user's people (#1406): `person_details.linked_person` on a `relation`
//! row. Only the user links one, in the editor. The other person's record shows it ("Sister of ...") by
//! reading it from here: nothing is ever written on theirs.
//!
//! The row's `value` stays the name, and is always the linked person's own `display_name`, so the list,
//! the search, a vCard file and a send to Google read a relation as they always did, and none of them
//! learns of the link. [`settle`] keeps the two the same, inside every write that can change a name:
//!
//! - the linked person got another name: the row takes it;
//! - the row got another name (its address book changed it, or the user took its answer): it isn't that
//!   person any more, so the link goes and the name stays.
//!
//! In Trash a person keeps the relations that name them. Deleted for good, the column's foreign key
//! empties the link and leaves the name.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::fold::value_key;
use super::{now, outbox, CleanDetail, KIND_RELATION};
use crate::error::Result;

/// Who a relation is, on the record it is written in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Linked {
    pub id: i64,
    pub in_trash: bool,
}

/// Someone whose record has this person as a relation.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct RelatedTo {
    pub id: i64,
    pub name: String,
    /// What this person is to them: "Sister". Empty when they gave no word for it.
    pub label: String,
    /// The user's own record.
    pub is_me: bool,
}

impl std::fmt::Debug for RelatedTo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelatedTo")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// Check the links a save asks for, on `owner`'s details (`None`: a new person). A linked row takes the
/// person's name as it is now. A link to nobody (deleted since the editor opened), to the person
/// themselves, or on another kind of detail is dropped, and the row keeps the name it came with.
pub(super) fn check(
    tx: &Connection,
    owner: Option<i64>,
    details: &mut [CleanDetail],
) -> Result<()> {
    for d in details {
        let Some(id) = d.linked else { continue };
        let name: Option<String> = if d.kind == KIND_RELATION && owner != Some(id) {
            tx.query_row(
                "SELECT display_name FROM people WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
        } else {
            None
        };
        match name {
            Some(name) => d.value = name,
            None => d.linked = None,
        }
    }
    Ok(())
}

/// Make this person's links and names agree again, after a write that could change either. See the
/// module's own words. Whoever is linked to someone renamed is owed a send of the new name, like any
/// change of theirs; their `updated_at` stays, so an editor open on them still saves.
pub(super) fn settle(tx: &Connection, person_id: i64) -> Result<()> {
    tx.prepare_cached(
        "UPDATE person_details SET linked_person = NULL \
          WHERE person_id = ?1 AND linked_person IS NOT NULL \
            AND value <> (SELECT display_name FROM people WHERE id = linked_person)",
    )?
    .execute(params![person_id])?;
    let stale: Vec<(i64, i64)> = tx
        .prepare_cached(
            "SELECT d.id, d.person_id FROM person_details d JOIN people p ON p.id = d.linked_person \
              WHERE d.linked_person = ?1 AND d.value <> p.display_name",
        )?
        .query_map(params![person_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    if stale.is_empty() {
        return Ok(());
    }
    let name: String = tx.query_row(
        "SELECT display_name FROM people WHERE id = ?1",
        params![person_id],
        |r| r.get(0),
    )?;
    let (key, stamp) = (value_key(KIND_RELATION, &name, None), now(tx)?);
    let mut owners = Vec::new();
    for (row, owner) in stale {
        tx.execute(
            "UPDATE person_details SET value = ?2, value_key = ?3, updated_at = ?4 WHERE id = ?1",
            params![row, name, key, stamp],
        )?;
        owners.push(owner);
    }
    owners.sort_unstable();
    owners.dedup();
    outbox::mark_dirty(tx, &owners)?;
    Ok(())
}

/// Whose record has `id` as a relation, by name; nobody in Trash.
pub fn related_to(conn: &Connection, id: i64) -> Result<Vec<RelatedTo>> {
    let me = super::me::me(conn)?;
    let mut stmt = conn.prepare(
        "SELECT DISTINCT p.id, p.display_name, d.label, p.sort_key \
           FROM person_details d JOIN people p ON p.id = d.person_id \
          WHERE d.linked_person = ?1 AND p.trashed_at IS NULL \
          ORDER BY p.sort_key, p.id, d.label",
    )?;
    let rows = stmt
        .query_map(params![id], |r| {
            let owner: i64 = r.get(0)?;
            Ok(RelatedTo {
                id: owner,
                name: r.get(1)?,
                label: r.get(2)?,
                is_me: me == Some(owner),
            })
        })?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// `from` is being folded into `into`: whoever was linked to `from` is linked to `into`, and neither is
/// a relation of themselves. Called once their details are on `into` and before its name is settled.
/// Returns the rows of other people it moved, for [`unfollow_merge`].
pub(super) fn follow_merge(tx: &Connection, from: i64, into: i64) -> Result<Vec<i64>> {
    let moved = tx
        .prepare(
            "SELECT id FROM person_details WHERE linked_person = ?1 AND person_id NOT IN (?1, ?2)",
        )?
        .query_map(params![from, into], |r| r.get(0))?
        .collect::<std::result::Result<Vec<i64>, _>>()?;
    tx.execute(
        "UPDATE person_details SET linked_person = ?2 WHERE linked_person = ?1",
        params![from, into],
    )?;
    tx.execute(
        "UPDATE person_details SET linked_person = NULL WHERE linked_person = ?1 AND person_id = ?1",
        params![into],
    )?;
    Ok(moved)
}

/// The merge is taken back and both are there again with their own details: the rows [`follow_merge`]
/// moved are `from`'s again, unless one was changed since, and everybody has the name they are linked to.
pub(super) fn unfollow_merge(tx: &Connection, from: i64, into: i64, moved: &[i64]) -> Result<()> {
    for row in moved {
        // `from`'s name with it: `settle` reads another name as another person.
        tx.execute(
            "UPDATE person_details SET linked_person = ?2 WHERE id = ?1 AND linked_person = ?3",
            params![row, from, into],
        )?;
    }
    settle(tx, from)?;
    settle(tx, into)
}

#[cfg(test)]
#[path = "links_tests.rs"]
mod tests;
