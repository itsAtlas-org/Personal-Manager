// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! People out of a network's export in the address book: Snapchat's friends (`from_snapchat`), LinkedIn's
//! connections and Instagram's followers (`crate::network_export`).
//!
//! A network says who somebody is by a username, and at most a name beside it. So PM asks rather than guesses.
//! [`look`] says of each whether PM knows them already, or whether exactly one contact goes by the same name;
//! the window shows that, and the person ticks. [`add`] then runs the vCard import's own commit
//! ([`commit_in`]): a new person, or the link put with a contact that is there. Nothing a contact has is changed
//! or taken away.
//!
//! The username is the card's id (`snapchat:ada.example`), so the same export twice adds nobody twice.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::card::{Card, CardDetail};
use super::fold::fold_key;
use super::import::{commit_in, match_card, HeldCard, ImportOptions, ImportResult};
use super::sources::merged_ident_owners;
use super::{get_person_core, in_tx, refuse, social, KIND_EMAIL, KIND_WORK};
use crate::error::Result;
use crate::held_export::STALE;
use crate::network_export::{self, Profile};

/// A network whose people come in by their username.
pub(super) struct Network {
    /// What a card's id begins with.
    pub key: &'static str,
    /// The label its link has on a contact.
    pub label: &'static str,
    /// What every link to it holds, in lower case.
    pub site: &'static str,
    /// The username in a stored link row, in lower case, when the row is this network's.
    pub username_in: fn(label: &str, value: &str) -> Option<String>,
}

/// One person of an export.
pub(super) struct Someone {
    pub username: String,
    /// The names a contact of them could have. Empty when the export has none.
    pub names: Vec<String>,
}

/// A contact who goes by the same name.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct SameName {
    pub id: i64,
    pub name: String,
}

/// What PM knows of one of them.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "is", content = "who", rename_all = "snake_case")]
pub enum Known {
    /// In PM with this very username, or in Trash with it.
    Already,
    /// Exactly one contact has this name. Whether it is them is the person's to say.
    SameName(SameName),
    /// Several contacts have this name, or several in the export do.
    Unsure,
    New,
}

/// What PM knows of each, in their order. Reads only.
pub(super) fn look(conn: &Connection, network: &Network, all: &[Someone]) -> Result<Vec<Known>> {
    let merged = merged_ident_owners(conn)?;
    let mut usernames: HashSet<String> = HashSet::new();
    let mut stmt = conn.prepare(
        "SELECT d.label, d.value FROM person_details d WHERE d.kind = 'web' \
            AND (lower(d.label) = lower(?1) OR instr(lower(d.value), ?2))",
    )?;
    let rows = stmt.query_map([network.label, network.site], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (label, value) = row?;
        usernames.extend((network.username_in)(&label, &value));
    }
    // By name: the one contact who has it, or none when several do.
    let mut contacts: HashMap<String, Option<SameName>> = HashMap::new();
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
        contacts
            .entry(fold_key(&person.name))
            .and_modify(|one| *one = None)
            .or_insert(Some(person));
    }
    // Two of one name can't both be the one contact.
    let mut of_name: HashMap<String, usize> = HashMap::new();
    for name in all.iter().filter_map(|one| one.names.first()) {
        *of_name.entry(fold_key(name)).or_default() += 1;
    }
    all.iter()
        .map(|one| {
            if usernames.contains(&one.username)
                || match_card(conn, &merged, &ident(network, &one.username))?.is_some()
            {
                return Ok(Known::Already);
            }
            let twins = one
                .names
                .first()
                .is_some_and(|name| of_name[&fold_key(name)] > 1);
            let same = one
                .names
                .iter()
                .filter_map(|name| contacts.get(&fold_key(name)))
                .next();
            Ok(match same {
                Some(Some(who)) if !twins => Known::SameName(who.clone()),
                Some(_) => Known::Unsure,
                None => Known::New,
            })
        })
        .collect()
}

fn ident(network: &Network, username: &str) -> String {
    format!("{}:{username}", network.key)
}

/// The card of somebody: their name, their link, and what else the export has of them.
pub(super) fn card(
    network: &Network,
    username: &str,
    name: &str,
    link: String,
    more: Vec<CardDetail>,
) -> Card {
    let mut details = vec![CardDetail {
        kind: "web".into(),
        label: network.label.into(),
        value: link,
        ..CardDetail::default()
    }];
    details.extend(more);
    let mut card = Card {
        display_name: name.into(),
        details,
        ident: Some(ident(network, username)),
        ..Card::default()
    };
    // `card.finish` keeps nobody without a name.
    if fold_key(&card.display_name).is_empty() {
        card.display_name = username.into();
    }
    card
}

/// Somebody the person ticked: which one (the place in the export's list), and the contact they are, or a new
/// person.
#[derive(Clone, Deserialize)]
pub struct Pick {
    pub n: usize,
    pub onto: Option<i64>,
}

/// Bring in the ticked ones, all of them or none.
pub(super) fn add(
    conn: &Connection,
    card_of: impl Fn(usize) -> Option<Card>,
    picks: &[Pick],
    options: &ImportOptions,
) -> Result<ImportResult> {
    let mut cards = Vec::with_capacity(picks.len());
    let mut seen = HashSet::new();
    for pick in picks {
        let mut card = card_of(pick.n).ok_or_else(|| refuse(STALE))?;
        if !seen.insert(pick.n) || card.finish().is_none() {
            continue;
        }
        if pick.onto.is_some() {
            // Which contact it is was settled by the person: their name has nothing more to say.
            card.display_name = String::new();
            card.given_name = String::new();
            card.family_name = String::new();
        }
        cards.push(HeldCard {
            photo: None,
            card,
            repeated: false,
            onto: pick.onto,
        });
    }
    in_tx(conn, |tx| {
        for held in &mut cards {
            let Some(id) = held.onto else {
                continue;
            };
            let person = get_person_core(tx, id)?;
            let gone: bool = tx.query_row(
                "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
                [id],
                |r| r.get(0),
            )?;
            if gone {
                return Err(refuse(STALE));
            }
            // A job in an export is as old as the connection's last look at their profile: it fills a gap, and
            // never stands beside a job the person wrote down.
            if person.details.iter().any(|d| d.kind == KIND_WORK) {
                held.card.details.retain(|d| d.kind != KIND_WORK);
            }
        }
        commit_in(tx, &cards, options)
    })
}

// --- LinkedIn and Instagram -------------------------------------------------------------------------------

const LINKEDIN: Network = Network {
    key: "linkedin",
    label: "LinkedIn",
    site: "linkedin.com/",
    username_in: |label, value| {
        at("linkedin", value).or_else(|| bare("linkedin", "LinkedIn", label, value))
    },
};

const INSTAGRAM: Network = Network {
    key: "instagram",
    label: "Instagram",
    site: "instagr",
    username_in: |label, value| {
        at("instagram", value).or_else(|| bare("instagram", "Instagram", label, value))
    },
};

fn at(key: &str, value: &str) -> Option<String> {
    Some(social::profile_at(key, value)?.0)
}

/// A username written by itself on a row with the network's label.
fn bare(key: &str, wanted: &str, label: &str, value: &str) -> Option<String> {
    let name = value.trim().trim_start_matches('@').to_lowercase();
    (label.trim().eq_ignore_ascii_case(wanted) && social::link(key, &name).is_some())
        .then_some(name)
}

fn network(of: network_export::Network) -> &'static Network {
    match of {
        network_export::Network::Linkedin => &LINKEDIN,
        network_export::Network::Instagram => &INSTAGRAM,
    }
}

/// The names a contact could have: as the file writes it, without what follows a comma (`Example, PhD`), and
/// the way round a name is written in Chinese, with a space or none.
fn names_of(profile: &Profile) -> Vec<String> {
    let cut = |part: &str| part.split(',').next().unwrap_or("").trim().to_string();
    let (given, family) = (cut(&profile.given), cut(&profile.family));
    let mut names = vec![format!("{given} {family}").trim().to_string()];
    if !given.is_empty() && !family.is_empty() && !given.is_ascii() && !family.is_ascii() {
        names.push(format!("{family} {given}"));
        names.push(format!("{family}{given}"));
    }
    names.retain(|name| !fold_key(name).is_empty());
    names
}

/// What PM knows of each of an export's people.
pub fn look_at(conn: &Connection, export: &network_export::Export) -> Result<Vec<Known>> {
    let all: Vec<Someone> = export
        .profiles
        .iter()
        .map(|p| Someone {
            username: p.username.clone(),
            // A username is no name, even where it looks like one.
            names: names_of(p),
        })
        .collect();
    look(conn, network(export.network), &all)
}

fn card_of(export: &network_export::Export, n: usize) -> Option<Card> {
    let p = export.profiles.get(n)?;
    let mut more = Vec::new();
    if !p.email.is_empty() {
        more.push(CardDetail {
            kind: KIND_EMAIL.into(),
            value: p.email.clone(),
            ..CardDetail::default()
        });
    }
    if !p.company.is_empty() {
        more.push(CardDetail {
            kind: KIND_WORK.into(),
            value: p.company.clone(),
            parts: (!p.title.is_empty()).then(|| serde_json::json!({ "title": p.title })),
            is_current: true,
            ..CardDetail::default()
        });
    }
    let card = card(
        network(export.network),
        &p.username,
        &p.name(),
        p.link.clone(),
        more,
    );
    Some(Card {
        given_name: p.given.clone(),
        family_name: p.family.clone(),
        ..card
    })
}

/// Bring in the ticked ones of LinkedIn's or Instagram's export. Instagram's file has no names, so nobody new
/// comes out of it: each goes with a contact the person chose.
pub fn add_from(
    conn: &Connection,
    export: &network_export::Export,
    picks: &[Pick],
    options: &ImportOptions,
) -> Result<ImportResult> {
    let nameless = export.network == network_export::Network::Instagram;
    if nameless && picks.iter().any(|p| p.onto.is_none()) {
        return Err(refuse(STALE));
    }
    add(conn, |n| card_of(export, n), picks, options)
}
