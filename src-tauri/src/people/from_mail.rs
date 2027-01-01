// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! People the person writes to, saved as contacts when they say so (#1725). [`look`] sorts out who is in People
//! already and who might be; [`add`] saves the ones who were ticked, as if they had been typed in. Nobody is
//! added without that, and nothing is kept of the others, not even that they were shown.
//!
//! The mailbox isn't named here: `commands/mail_people.rs` brings a name and an address (INVARIANTS.md I-47).

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::card::{Card, CardDetail};
use super::fold::{email_key, fold_key};
use super::from_snapchat::SameName;
use super::import::{apply_card, ImportResult};
use super::meet::{match_address, my_addresses};
use super::{create_person_in, in_tx, refuse, KIND_EMAIL};
use crate::error::Result;

const GONE: &str = "One of those contacts isn't there any more. Look again.";

/// What PM knows of somebody who isn't in People with this address.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "is", content = "who", rename_all = "snake_case")]
pub enum Known {
    /// Exactly one contact goes by this name. Whether it is them is the person's to say.
    SameName(SameName),
    /// Several do.
    Unsure,
    New,
}

/// For each name and address what PM knows of them, or `None` where they aren't to be shown: who is in People
/// with that address, or in Trash with it, and the person themselves. Reads only.
pub fn look(conn: &Connection, people: &[(&str, &str)]) -> Result<Vec<Option<Known>>> {
    let mut known: HashSet<String> = my_addresses(conn)?;
    let mut stmt =
        conn.prepare("SELECT DISTINCT value_key FROM person_details WHERE kind = 'email'")?;
    for key in stmt.query_map([], |r| r.get(0))? {
        known.insert(key?);
    }
    let mut names: HashMap<String, Known> = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT id, display_name FROM people WHERE trashed_at IS NULL ORDER BY id")?;
    let rows = stmt.query_map([], |r| {
        Ok(SameName {
            id: r.get(0)?,
            name: r.get(1)?,
        })
    })?;
    for row in rows {
        let person = row?;
        names
            .entry(fold_key(&person.name))
            .and_modify(|one| *one = Known::Unsure)
            .or_insert(Known::SameName(person));
    }
    Ok(people
        .iter()
        .map(|(name, address)| {
            if known.contains(&email_key(address)) {
                return None;
            }
            let name = fold_key(name);
            Some(match names.get(&name) {
                Some(found) if !name.is_empty() => found.clone(),
                _ => Known::New,
            })
        })
        .collect())
}

/// Somebody the person ticked, and the contact they are, or a new one.
#[derive(Clone, Deserialize)]
pub struct Pick {
    pub name: String,
    pub address: String,
    pub onto: Option<i64>,
}

fn card(pick: &Pick) -> Option<Card> {
    let mut card = Card {
        // Which contact it is was settled by the person: the name has nothing more to say.
        display_name: match pick.onto {
            Some(_) => String::new(),
            None => pick.name.clone(),
        },
        details: vec![CardDetail {
            kind: KIND_EMAIL.into(),
            value: pick.address.clone(),
            ..CardDetail::default()
        }],
        ..Card::default()
    };
    card.finish()?;
    Some(card)
}

/// Save the ticked ones, all of them or none.
pub fn add(conn: &Connection, picks: &[Pick]) -> Result<ImportResult> {
    in_tx(conn, |tx| {
        let mut done = ImportResult::default();
        for pick in picks {
            let Some(card) = card(pick) else {
                continue;
            };
            // Somebody who got in since it was shown, by hand or from an account, isn't made twice.
            let now = match_address(tx, &email_key(&pick.address))?;
            if now.live.is_some() {
                done.unchanged += 1;
                continue;
            }
            let Some(onto) = pick.onto else {
                let id = create_person_in(tx, &card.to_draft())?;
                done.added += 1;
                done.touched.push(id);
                continue;
            };
            let trashed: Option<bool> = tx
                .query_row(
                    "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
                    [onto],
                    |r| r.get(0),
                )
                .optional()?;
            if trashed != Some(false) {
                return Err(refuse(GONE));
            }
            match apply_card(tx, onto, &card)?.changed {
                true => done.updated += 1,
                false => done.unchanged += 1,
            }
            done.touched.push(onto);
        }
        Ok(done)
    })
}

#[cfg(test)]
#[path = "from_mail_tests.rs"]
mod tests;
