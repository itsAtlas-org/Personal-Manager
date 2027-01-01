// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Friends from Snapchat's data export (`crate::snapchat`) in the address book.
//!
//! A friend is a username and the name the person sees, nothing more: no phone number, no email. So PM asks
//! rather than guesses. [`look`] says of each friend whether PM knows them already, or whether exactly one
//! contact goes by the same name; the window shows that, and the person ticks. [`add`] then runs the vCard
//! import's own commit ([`import::commit_in`]): a new person, or the Snapchat name put with a contact that is
//! there. Nothing a contact has is changed or taken away.
//!
//! The username is the card's id (`snapchat:ada.example`), so the same export twice adds nobody twice.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::card::{Card, CardDetail};
use super::fold::fold_key;
use super::import::{commit_in, match_card, HeldCard, ImportOptions, ImportResult};
use super::sources::merged_ident_owners;
use super::{get_person_core, in_tx, refuse};
use crate::error::Result;
use crate::snapchat::{Friend, STALE};

/// The label a Snapchat row has.
const LABEL: &str = "Snapchat";
const ADD: &str = "https://www.snapchat.com/add/";

/// What a contact's Snapchat row holds: the link that opens them there, or the username alone when it isn't
/// one Snapchat gives out now. `src/lib/social.ts` reads the same names.
pub fn row_value(username: &str) -> String {
    let ok = (3..=15).contains(&username.len())
        && username.starts_with(|c: char| c.is_ascii_alphanumeric())
        && username.ends_with(|c: char| c.is_ascii_alphanumeric())
        && username
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    match ok {
        true => format!("{ADD}{username}"),
        false => username.to_string(),
    }
}

/// The username in a stored link row, when it is a Snapchat one.
fn username_in(label: &str, value: &str) -> Option<String> {
    let lower = value.trim().to_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or(lower.strip_prefix("http://"));
    let rest = rest.unwrap_or(&lower);
    let rest = rest.strip_prefix("www.").unwrap_or(rest);
    let name = match rest.strip_prefix("snapchat.com/") {
        Some(path) => path.strip_prefix("add/").unwrap_or(path),
        None if label == LABEL && !lower.contains('/') => &lower,
        None => return None,
    };
    let name = name.split(['?', '/', '#']).next()?.trim_start_matches('@');
    (!name.is_empty()).then(|| name.to_string())
}

fn ident(username: &str) -> String {
    format!("snapchat:{username}")
}

fn card(friend: &Friend) -> Option<Card> {
    let mut card = Card {
        display_name: friend.name.clone(),
        details: vec![CardDetail {
            kind: "web".into(),
            label: LABEL.into(),
            value: row_value(&friend.username),
            ..CardDetail::default()
        }],
        ident: Some(ident(&friend.username)),
        ..Card::default()
    };
    // `card.finish` keeps nobody without a name.
    if fold_key(&card.display_name).is_empty() {
        card.display_name.clone_from(&friend.username);
    }
    card.finish()?;
    Some(card)
}

/// A contact who goes by a friend's name.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct SameName {
    pub id: i64,
    pub name: String,
}

/// What PM knows of one friend.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "is", content = "who", rename_all = "snake_case")]
pub enum Known {
    /// In PM with this very username, or in Trash with it.
    Already,
    /// Exactly one contact has this name. Whether it is them is the person's to say.
    SameName(SameName),
    New,
}

/// What PM knows of each friend, in their order. Reads only.
pub fn look(conn: &Connection, friends: &[Friend]) -> Result<Vec<Known>> {
    let merged = merged_ident_owners(conn)?;
    let mut usernames: HashSet<String> = HashSet::new();
    let mut stmt = conn.prepare(
        "SELECT d.label, d.value FROM person_details d WHERE d.kind = 'web' \
            AND (d.label = ?1 OR instr(lower(d.value), 'snapchat.com/'))",
    )?;
    let rows = stmt.query_map([LABEL], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (label, value) = row?;
        usernames.extend(username_in(&label, &value));
    }
    // By name: the one contact who has it, or none when several do.
    let mut names: HashMap<String, Option<SameName>> = HashMap::new();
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
            .and_modify(|one| *one = None)
            .or_insert(Some(person));
    }
    // Two friends of one name can't both be the one contact.
    let mut friends_of_name: HashMap<String, usize> = HashMap::new();
    for friend in friends {
        *friends_of_name.entry(fold_key(&friend.name)).or_default() += 1;
    }
    friends
        .iter()
        .map(|friend| {
            if usernames.contains(&friend.username)
                || match_card(conn, &merged, &ident(&friend.username))?.is_some()
            {
                return Ok(Known::Already);
            }
            let name = fold_key(&friend.name);
            Ok(match names.get(&name) {
                Some(Some(one)) if friends_of_name[&name] == 1 => Known::SameName(one.clone()),
                _ => Known::New,
            })
        })
        .collect()
}

/// A friend the person ticked: which one (its place in the export's list), and the contact they are, or a new
/// person.
#[derive(Clone, Deserialize)]
pub struct Pick {
    pub n: usize,
    pub onto: Option<i64>,
}

/// Bring in the ticked friends, all of them or none.
pub fn add(
    conn: &Connection,
    friends: &[Friend],
    picks: &[Pick],
    options: &ImportOptions,
) -> Result<ImportResult> {
    let mut cards = Vec::with_capacity(picks.len());
    let mut seen = HashSet::new();
    for pick in picks {
        let friend = friends.get(pick.n).ok_or_else(|| refuse(STALE))?;
        if !seen.insert(pick.n) {
            continue;
        }
        let Some(mut card) = card(friend) else {
            continue;
        };
        if pick.onto.is_some() {
            // Which contact it is was settled by their name: it has nothing more to say.
            card.display_name = String::new();
        }
        cards.push(HeldCard {
            photo: None,
            card,
            repeated: false,
            onto: pick.onto,
        });
    }
    in_tx(conn, |tx| {
        for id in cards.iter().filter_map(|c| c.onto) {
            get_person_core(tx, id)?;
            let gone: bool = tx.query_row(
                "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
                [id],
                |r| r.get(0),
            )?;
            if gone {
                return Err(refuse(STALE));
            }
        }
        commit_in(tx, &cards, options)
    })
}
