// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A person's own order of their record: its sections, and the groups inside some of them. One
//! `settings` row per person, `people_order:<uid>`, so it needs no column and travels with a backup.
//! No row is the usual order, and the row is never one for the usual order.
//!
//! It is a way of looking, not a fact about them: the details' `position` (0 is the main email)
//! is untouched by it, and Google and iCloud are never told. Keyed by uid, so a merge keeps the
//! survivor's order and an undone merge finds the other's still there; deleting for good removes
//! the rows of the person and of everyone merged into them.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{
    create_person_in, update_person_in, PersonDraft, PersonSaved, KIND_ADDRESS, KIND_EMAIL,
    KIND_FORMER_NAME, KIND_NICKNAME, KIND_PHONE, KIND_SCHOOL, KIND_WEB, KIND_WORK,
};
use crate::db::{delete_setting, get_setting, set_setting};
use crate::error::Result;

const KEY_PREFIX: &str = "people_order:";

/// The sections that can move, in the usual order. Names and Relation to you stay in the name
/// block; Projects, Timeline and Sources stay at the bottom. The frontend's list is
/// `DEFAULT_SECTIONS` in `personRecord.ts`.
const SECTIONS: &[&str] = &[
    "contact",
    "social",
    "work",
    "dates",
    "met",
    "now",
    "relations",
    "custom",
    "notes",
];

/// The groups inside Names, Contact, and Work and school, each in the usual order.
const NAME: &[&str] = &[KIND_NICKNAME, KIND_FORMER_NAME];
const CONTACT: &[&str] = &[KIND_EMAIL, KIND_PHONE, KIND_ADDRESS, KIND_WEB];
const WORK: &[&str] = &[KIND_WORK, KIND_SCHOOL];

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersonOrder {
    #[serde(default)]
    pub sections: Vec<String>,
    #[serde(default)]
    pub name: Vec<String>,
    #[serde(default)]
    pub contact: Vec<String>,
    #[serde(default)]
    pub work: Vec<String>,
}

/// `given` with anything unknown or repeated left out and anything missing put at the end.
fn whole(given: &[String], all: &[&str]) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(all.len());
    for id in given.iter().map(String::as_str).chain(all.iter().copied()) {
        if all.contains(&id) && !out.iter().any(|o| o == id) {
            out.push(id.to_owned());
        }
    }
    out
}

impl PersonOrder {
    fn tidied(&self) -> PersonOrder {
        PersonOrder {
            sections: whole(&self.sections, SECTIONS),
            name: whole(&self.name, NAME),
            contact: whole(&self.contact, CONTACT),
            work: whole(&self.work, WORK),
        }
    }
}

fn key(ident: &str) -> String {
    format!("{KEY_PREFIX}{ident}")
}

/// Their own order, or `None` for the usual one. A row that can't be read is the usual one too.
pub(crate) fn of(conn: &Connection, ident: &str) -> Result<Option<PersonOrder>> {
    Ok(get_setting(conn, &key(ident))?
        .and_then(|text| serde_json::from_str::<PersonOrder>(&text).ok())
        .map(|order| order.tidied()))
}

fn write(tx: &Connection, id: i64, order: &PersonOrder) -> Result<()> {
    let ident: Option<String> = tx
        .query_row("SELECT uid FROM people WHERE id = ?1", params![id], |r| {
            r.get(0)
        })
        .optional()?;
    let Some(ident) = ident else {
        return Ok(());
    };
    let order = order.tidied();
    if order == PersonOrder::default().tidied() {
        return delete_setting(tx, &key(&ident));
    }
    let text = serde_json::json!(order).to_string();
    set_setting(tx, &key(&ident), &text)
}

/// Remove the row of a uid whose person is being deleted for good.
pub(crate) fn forget(tx: &Connection, ident: &str) -> Result<()> {
    delete_setting(tx, &key(ident))
}

/// Add a person, with their order if one was set in the editor, in one transaction.
pub fn create(conn: &Connection, draft: &PersonDraft, order: Option<&PersonOrder>) -> Result<i64> {
    let tx = conn.unchecked_transaction()?;
    let id = create_person_in(&tx, draft)?;
    if let Some(order) = order {
        write(&tx, id, order)?;
    }
    tx.commit()?;
    Ok(id)
}

/// Save a person ([`update_person_in`]) and, when it changed, their order: one save, one
/// transaction. `None` leaves the order as it is.
pub fn update(
    conn: &Connection,
    id: i64,
    draft: &PersonDraft,
    base_updated_at: &str,
    order: Option<&PersonOrder>,
) -> Result<PersonSaved> {
    let tx = conn.unchecked_transaction()?;
    let saved = update_person_in(&tx, id, draft, base_updated_at)?;
    if let Some(order) = order {
        write(&tx, id, order)?;
    }
    tx.commit()?;
    Ok(saved)
}
