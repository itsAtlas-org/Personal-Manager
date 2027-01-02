// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Friends from Snapchat's data export (`crate::snapchat`) in the address book: a username and the name the person
//! sees, nothing more. How they are matched and brought in is `from_network`'s.

use rusqlite::Connection;

use super::from_network::{self, Network, Someone};
use super::import::{ImportOptions, ImportResult};
use crate::error::Result;
use crate::snapchat::Friend;

pub use super::from_network::{Known, Pick};

const SNAPCHAT: Network = Network {
    key: "snapchat",
    label: LABEL,
    site: "snapchat.com/",
    username_in,
};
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

/// What PM knows of each friend, in their order. Reads only. A name that several have says nothing here: such a
/// friend is offered as a new contact.
pub fn look(conn: &Connection, friends: &[Friend]) -> Result<Vec<Known>> {
    let all: Vec<Someone> = friends
        .iter()
        .map(|f| Someone {
            username: f.username.clone(),
            names: vec![f.name.clone()],
        })
        .collect();
    let known = from_network::look(conn, &SNAPCHAT, &all)?;
    Ok(known
        .into_iter()
        .map(|k| match k {
            Known::Unsure => Known::New,
            known => known,
        })
        .collect())
}

/// Bring in the ticked friends, all of them or none.
pub fn add(
    conn: &Connection,
    friends: &[Friend],
    picks: &[Pick],
    options: &ImportOptions,
) -> Result<ImportResult> {
    let card_of = |n: usize| {
        let f = friends.get(n)?;
        let link = row_value(&f.username);
        Some(from_network::card(
            &SNAPCHAT,
            &f.username,
            &f.name,
            link,
            Vec::new(),
        ))
    };
    from_network::add(conn, card_of, picks, options)
}
