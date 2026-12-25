// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "Relation to you" (#1308): what someone is to the user ("mum", "colleague", or their own word),
//! as `person_details` rows of kind `to_you` with no label. A `relation` row is the other thing: who
//! that person is related to, by name, which the accounts keep.
//!
//! It is PM's alone. Google and Apple have no place for it, so a sync never sends, changes or
//! removes it, a vCard export leaves it out, and like the rest of `people` it is not for any model
//! path (I-40). Whoever is you ([`super::me`]) has no relation to you: theirs is hidden, not deleted.

use std::collections::HashMap;

use rusqlite::{params, Connection};

use super::fold::{clean_text, fold_key};
use super::{
    check_len, existing_ids, me, now, refuse, rekey_person, touch_people, DETAILS_MAX, KIND_TO_YOU,
};
use crate::error::Result;

/// Everyone's relations to you, in their own order, those in Trash included (their list shows them).
pub(super) fn by_person(conn: &Connection) -> Result<HashMap<i64, Vec<String>>> {
    let you = me::me(conn)?;
    let mut stmt = conn.prepare(
        "SELECT person_id, value FROM person_details WHERE kind = ?1 \
          ORDER BY person_id, position, id",
    )?;
    let rows = stmt.query_map(params![KIND_TO_YOU], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out: HashMap<i64, Vec<String>> = HashMap::new();
    for row in rows {
        let (person, value) = row?;
        if Some(person) != you {
            out.entry(person).or_default().push(value);
        }
    }
    Ok(out)
}

/// The relations of everyone outside Trash who has one, a list per person and nothing else of them:
/// what the side panel counts its filters from.
pub fn in_use(conn: &Connection) -> Result<Vec<Vec<String>>> {
    let mut theirs = by_person(conn)?;
    let mut stmt = conn.prepare("SELECT id FROM people WHERE trashed_at IS NULL ORDER BY id")?;
    let live = stmt
        .query_map([], |r| r.get::<_, i64>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(live.iter().filter_map(|id| theirs.remove(id)).collect())
}

/// Give people a relation to you, or take it off them (the tick boxes' bar). You are passed over.
/// Returns how many changed.
pub fn set(conn: &Connection, ids: &[i64], value: &str, on: bool) -> Result<usize> {
    let value = clean_text(value);
    check_len("relation", &value)?;
    if value.is_empty() {
        return Err(refuse("A relation needs a word."));
    }
    let key = fold_key(&value);
    let tx = conn.unchecked_transaction()?;
    let you = me::me(&tx)?;
    let stamp = now(&tx)?;
    let mut changed = Vec::new();
    for id in existing_ids(&tx, ids)? {
        if Some(id) == you {
            continue;
        }
        let has: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM person_details \
              WHERE person_id = ?1 AND kind = ?2 AND value_key = ?3)",
            params![id, KIND_TO_YOU, key],
            |r| r.get(0),
        )?;
        if has == on {
            continue;
        }
        if on {
            let held: i64 = tx.query_row(
                "SELECT COUNT(*) FROM person_details WHERE person_id = ?1",
                params![id],
                |r| r.get(0),
            )?;
            if held >= DETAILS_MAX as i64 {
                return Err(refuse(format!(
                    "A person can hold up to {DETAILS_MAX} details."
                )));
            }
            tx.execute(
                "INSERT INTO person_details(person_id, kind, label, value, position, value_key, \
                                            created_at, updated_at) \
                 SELECT ?1, ?2, '', ?3, COALESCE(MAX(position) + 1, 0), ?4, ?5, ?5 \
                   FROM person_details WHERE person_id = ?1 AND kind = ?2",
                params![id, KIND_TO_YOU, value, key, stamp],
            )?;
        } else {
            tx.execute(
                "DELETE FROM person_details \
                  WHERE person_id = ?1 AND kind = ?2 AND value_key = ?3",
                params![id, KIND_TO_YOU, key],
            )?;
        }
        rekey_person(&tx, id)?;
        changed.push(id);
    }
    touch_people(&tx, &changed)?;
    tx.commit()?;
    Ok(changed.len())
}
