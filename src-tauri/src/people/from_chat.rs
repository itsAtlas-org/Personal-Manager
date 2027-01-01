// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who wrote in an exported chat (`crate::whatsapp`), as far as the address book knows.
//!
//! The phone writes a name, or a number where it has none. [`look`] says which one contact has that number or
//! goes by that name; where two do, it says nothing. Whether it is them is the person's to say, in the import's
//! window. Only then [`on_timelines`] puts the chat on their timeline. Nobody is ever added because of a chat.

use std::collections::HashMap;

use rusqlite::{params, Connection};
use serde::Serialize;

use super::dupes::{phone_group, phone_keys, phones_match};
use super::fold::{digits_key, fold_key};
use super::timeline::{add_interaction, InteractionDraft};
use super::{me, INTERACTION_KINDS, KIND_NICKNAME};
use crate::error::Result;

/// The one contact somebody in a chat may be.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct Maybe {
    pub id: i64,
    pub name: String,
}

/// The digits of a name that is a phone number.
fn number(name: &str) -> Option<String> {
    let key = digits_key(name);
    (key.len() >= 7 && !name.contains(char::is_alphabetic)).then_some(key)
}

/// Whom each name may be, in their order. The user's own contact is nobody's.
pub fn look(conn: &Connection, names: &[String]) -> Result<Vec<Option<Maybe>>> {
    let mine = me::me(conn)?;
    let mut people: HashMap<i64, String> = HashMap::new();
    let mut by_name: HashMap<String, Vec<i64>> = HashMap::new();
    let mut by_nickname: HashMap<String, Vec<i64>> = HashMap::new();
    let mut by_phone: HashMap<String, Vec<(String, i64)>> = HashMap::new();
    let mut stmt = conn.prepare("SELECT id, display_name FROM people WHERE trashed_at IS NULL")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
        let (id, name) = row?;
        if Some(id) != mine {
            by_name.entry(fold_key(&name)).or_default().push(id);
            people.insert(id, name);
        }
    }
    let mut stmt = conn.prepare(
        "SELECT person_id, kind, value, value_key FROM person_details \
         WHERE kind IN ('phone', ?1) OR (kind = 'web' AND instr(value, 'wa.me/'))",
    )?;
    let rows = stmt.query_map(params![KIND_NICKNAME], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    for row in rows {
        let (id, kind, value, key) = row?;
        if !people.contains_key(&id) {
            continue;
        }
        let keys = match kind.as_str() {
            "phone" => phone_keys(&value, &key),
            "web" => {
                let digits = value.rsplit('/').next().and_then(number);
                digits.map(|d| format!("+{d}")).into_iter().collect()
            }
            _ => {
                by_nickname.entry(fold_key(&value)).or_default().push(id);
                continue;
            }
        };
        for key in keys.into_iter().filter(|k| !k.is_empty()) {
            by_phone
                .entry(phone_group(&key))
                .or_default()
                .push((key, id));
        }
    }
    let one = |mut ids: Vec<i64>| {
        ids.sort_unstable();
        ids.dedup();
        match ids[..] {
            [id] => Some(Maybe {
                id,
                name: people[&id].clone(),
            }),
            _ => None,
        }
    };
    Ok(names
        .iter()
        .map(|name| {
            if let Some(key) = number(name) {
                let same = by_phone.get(&phone_group(&key)).into_iter().flatten();
                return one(same
                    .filter(|(k, _)| phones_match(k, &key))
                    .map(|(_, id)| *id)
                    .collect());
            }
            let key = fold_key(name);
            let found = by_name.get(&key).or_else(|| by_nickname.get(&key));
            one(found.cloned().unwrap_or_default())
        })
        .collect())
}

/// Put a chat on the timelines of the contacts the person said yes to: one entry, on the day of its last message.
pub fn on_timelines(conn: &Connection, people: &[i64], day: &str, note: String) -> Result<()> {
    let mut people = people.to_vec();
    people.sort_unstable();
    people.dedup();
    if people.is_empty() {
        return Ok(());
    }
    add_interaction(
        conn,
        &InteractionDraft {
            kind: INTERACTION_KINDS[2].into(),
            on_date: day.into(),
            note,
            people,
            ..InteractionDraft::default()
        },
    )?;
    Ok(())
}
