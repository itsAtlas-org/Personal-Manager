// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Calendar's guest field asks People who matches what was typed (#1224), the way Google offers a
//! contact's email when you type their name. One read, one row per email address, nothing written.
//!
//! The match is [`super::search_people`]'s: the folded words of the query ANDed over `search_key`,
//! which already holds names, nicknames, former names, emails and companies. What differs is the
//! answer: a person with three addresses is three rows (primary first), because the guest field
//! picks an address, not a person. People in Trash and people with no email never come back, and a
//! query shorter than two folded characters returns nothing (one letter would offer half the book).
//!
//! Not model-path code (E13). No name or address reaches a log or an error string; the type holding
//! them does not derive `Debug`.

use std::collections::HashSet;

use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection};
use serde::Serialize;

use super::fold::{clean_text, fold_key};
use super::{search_clause, KIND_EMAIL, VALUE_MAX};
use crate::error::Result;

/// The most people one lookup returns.
pub const PEOPLE_MAX: usize = 20;
/// The most address rows one lookup reads.
const ROWS_MAX: usize = 40;
/// A query needs at least this many characters once folded.
const QUERY_MIN: usize = 2;

/// One address of one person who matched.
#[derive(Clone, Serialize)]
pub struct GuestMatch {
    pub id: i64,
    /// The person's display name.
    pub name: String,
    pub email: String,
    /// The address's label ("work", "home"), when it has one.
    pub label: Option<String>,
    /// The person's first address.
    pub primary: bool,
}

/// The people whose name, nickname, former name, email or company holds every word of `query`,
/// one row per email address, in the address book's name order. A person's primary address comes
/// first, unless the query matches only some of their addresses, which then lead. At most `limit`
/// people (clamped to 1..=[`PEOPLE_MAX`]).
pub fn guest_matches(conn: &Connection, query: &str, limit: usize) -> Result<Vec<GuestMatch>> {
    let folded = fold_key(query);
    if folded.chars().filter(|c| *c != ' ').count() < QUERY_MIN {
        return Ok(Vec::new());
    }
    let mut values: Vec<SqlValue> = Vec::new();
    let clause = search_clause(query, &mut values);
    if clause.is_empty() {
        return Ok(Vec::new());
    }
    values.push(SqlValue::Text(KIND_EMAIL.into()));
    let sql = format!(
        "SELECT p.id, p.display_name, d.value, d.label, d.value_key \
           FROM people p JOIN person_details d ON d.person_id = p.id \
          WHERE p.trashed_at IS NULL AND {clause} AND d.kind = ? \
          ORDER BY p.sort_key, p.id, d.position, d.id LIMIT {ROWS_MAX}"
    );
    let words: Vec<&str> = folded.split(' ').filter(|w| !w.is_empty()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(values.iter()))?;

    // (address matched the query's words, the row), grouped by person in the order read.
    let mut people: Vec<(i64, Vec<(bool, GuestMatch)>)> = Vec::new();
    let mut seen: HashSet<(i64, String)> = HashSet::new();
    while let Some(r) = rows.next()? {
        let id: i64 = r.get(0)?;
        let email = clean_text(&r.get::<_, String>(2)?);
        let key: String = r.get(4)?;
        // A blank or malformed detail can't be a guest; one address held twice is one row.
        if email.is_empty()
            || email.chars().count() > VALUE_MAX
            || !email.contains('@')
            || !seen.insert((id, key.clone()))
        {
            continue;
        }
        if people.last().map(|p| p.0) != Some(id) {
            if people.len() == limit.clamp(1, PEOPLE_MAX) {
                break;
            }
            people.push((id, Vec::new()));
        }
        let label = clean_text(&r.get::<_, String>(3)?);
        let hit = words.iter().all(|w| fold_key(&email).contains(w));
        let rows_of_person = &mut people.last_mut().expect("just pushed").1;
        let primary = rows_of_person.is_empty();
        rows_of_person.push((
            hit,
            GuestMatch {
                id,
                name: r.get(1)?,
                email,
                label: (!label.is_empty()).then_some(label),
                primary,
            },
        ));
    }
    let mut out = Vec::new();
    for (_, mut list) in people {
        // Stable: addresses the query hit lead; with no hit (a name was typed) the order stays.
        list.sort_by_key(|(hit, _)| !*hit);
        out.extend(list.into_iter().map(|(_, m)| m));
    }
    Ok(out)
}
