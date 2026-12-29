// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "This is me" (#1307): at most one person in the address book is the user. It is one `settings`
//! row holding their `people.id` (ids are never reused), so it needs no column and travels with a
//! backup. A second row remembers that the line offering it was dismissed.
//!
//! The row can point at someone in Trash: it is kept, and counts as nobody until they are restored.
//! A merge moves it to the survivor ([`follow_merge`]) and deleting for good clears it
//! ([`forget`]). Google and iCloud are never told, and like the rest of `people` it is for no
//! model path but the assistant's one read (I-40).

use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::meet::account_addresses;
use super::{no_such_person, KIND_EMAIL};
use crate::db::{delete_setting, get_setting, set_setting};
use crate::error::Result;

const ME_KEY: &str = "people_me";
const PROMPT_OFF_KEY: &str = "people_me_prompt_off";

/// The person who is you: set, still there and not in Trash. Anything else is nobody.
pub(crate) fn me(conn: &Connection) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT p.id FROM settings s JOIN people p ON p.id = CAST(s.value AS INTEGER) \
              WHERE s.key = ?1 AND p.trashed_at IS NULL",
            params![ME_KEY],
            |r| r.get(0),
        )
        .optional()?)
}

/// Say who you are (`Some`), or that nobody is (`None`). Only someone live can be.
pub fn set_me(conn: &Connection, id: Option<i64>) -> Result<()> {
    let Some(id) = id else {
        return delete_setting(conn, ME_KEY);
    };
    let live: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM people WHERE id = ?1 AND trashed_at IS NULL)",
        params![id],
        |r| r.get(0),
    )?;
    if !live {
        return Err(no_such_person());
    }
    set_setting(conn, ME_KEY, &id.to_string())
}

/// Your own email addresses, as matching keys: wherever PM works out who else was in a meeting,
/// these are you, whether or not an account of that address is connected.
pub(crate) fn my_emails(conn: &Connection) -> Result<HashSet<String>> {
    let Some(id) = me(conn)? else {
        return Ok(HashSet::new());
    };
    let mut stmt = conn.prepare(
        "SELECT value_key FROM person_details \
          WHERE person_id = ?1 AND kind = ?2 AND value_key <> ''",
    )?;
    let rows = stmt
        .query_map(params![id, KIND_EMAIL], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// The one contact an account linked in PM points at.
#[derive(Clone, Serialize)]
pub struct MeSuggestion {
    pub id: i64,
    pub name: String,
}

/// Whether People should offer "This is me", and who the picker starts on.
#[derive(Clone, Serialize)]
pub struct MePrompt {
    /// Nobody is you and the line hasn't been dismissed.
    pub offer: bool,
    /// Set only when exactly one person holds the email of a linked account.
    pub suggested: Option<MeSuggestion>,
}

pub fn prompt(conn: &Connection) -> Result<MePrompt> {
    let offer = me(conn)?.is_none() && get_setting(conn, PROMPT_OFF_KEY)?.is_none();
    Ok(MePrompt {
        offer,
        suggested: if offer { suggestion(conn)? } else { None },
    })
}

fn suggestion(conn: &Connection) -> Result<Option<MeSuggestion>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT p.id, p.display_name FROM person_details d \
           JOIN people p ON p.id = d.person_id \
          WHERE d.kind = ?1 AND d.value_key = ?2 AND p.trashed_at IS NULL",
    )?;
    let mut found: Option<MeSuggestion> = None;
    for address in account_addresses(conn)? {
        let mut rows = stmt.query(params![KIND_EMAIL, address])?;
        while let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            match &found {
                Some(one) if one.id != id => return Ok(None),
                Some(_) => {}
                None => {
                    found = Some(MeSuggestion {
                        id,
                        name: r.get(1)?,
                    })
                }
            }
        }
    }
    Ok(found)
}

/// Dismiss the line for good.
pub fn dismiss_prompt(conn: &Connection) -> Result<()> {
    set_setting(conn, PROMPT_OFF_KEY, "true")
}

/// Move the mark from `from` to `into`, if `from` carries it (a merge, or its Undo, in the caller's
/// transaction). Says whether it did.
pub(crate) fn follow_merge(tx: &Connection, from: i64, into: i64) -> Result<bool> {
    let moved = tx.execute(
        "UPDATE settings SET value = ?3 WHERE key = ?1 AND value = ?2",
        params![ME_KEY, from.to_string(), into.to_string()],
    )?;
    Ok(moved > 0)
}

/// Clear the mark if it points at someone about to be deleted for good.
pub(crate) fn forget(tx: &Connection, id: i64) -> Result<()> {
    tx.execute(
        "DELETE FROM settings WHERE key = ?1 AND value = ?2",
        params![ME_KEY, id.to_string()],
    )?;
    Ok(())
}
