// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The items a server lists and doesn't give, a card or an event file, and when PM goes on without
//! one: the one rule both iCloud passes keep, so a single item that never reads can't hold a whole
//! account up for ever.
//!
//! Each pass an item fails in counts, at the version it failed at; after [`GIVE_UP_AFTER`] in a row
//! PM goes on without it. A failure counts only when it is the item's own trouble: at most
//! [`super::items::FEW`] failed and the server gave PM another item of the collection in the same
//! pass (one PM holds is asked for when nothing else was, [`others`]), so an outage never counts. A
//! new version starts again from nothing, and a full listing asks for an item PM gave up on once
//! more.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::href;

/// Passes in a row an item may fail to read, at one version, before PM goes on without it.
pub const GIVE_UP_AFTER: u32 = 5;

/// An item the server lists and doesn't give. A path can name an address, so no `Debug`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unread {
    pub path: String,
    /// The version that failed. A new one is counted from the start.
    #[serde(default)]
    pub etag: Option<String>,
    /// How many passes in a row it failed in.
    pub tries: u32,
}

impl Unread {
    /// Whether PM goes on without it.
    pub fn given_up(&self) -> bool {
        self.tries >= GIVE_UP_AFTER
    }
}

pub fn unread_of<'a>(unread: &'a [Unread], path: &str) -> Option<&'a Unread> {
    let key = href::comparable(path);
    unread.iter().find(|u| href::comparable(&u.path) == key)
}

/// Whether PM goes on without this item.
pub fn gave_up(unread: &[Unread], path: &str) -> bool {
    unread_of(unread, path).is_some_and(Unread::given_up)
}

/// The items PM holds, wasn't going to read and has had no trouble with, to ask one or a few of when a
/// pass read none of those it wanted (often one changed item, on its own): without that, an outage
/// would look like the trouble of one item. `held` leaves out what the listing says went, which would
/// answer 404.
pub fn others<'a>(
    held: impl IntoIterator<Item = String> + 'a,
    wanted: &'a HashSet<String>,
    unread: &'a [Unread],
) -> impl Iterator<Item = String> + 'a {
    held.into_iter()
        .filter(|p| !wanted.contains(&href::comparable(p)) && unread_of(unread, p).is_none())
}

/// A collection's unread items after a pass in which `failed` didn't read, each with the version it
/// failed at. `counts` says the failures are the items' own (see the module docs); when they aren't,
/// an item keeps the count it had at that version. `not_asked` says which of the others this pass
/// learned nothing of: they stay, and the rest were read or are gone.
pub fn unread_after(
    before: &[Unread],
    failed: Vec<(String, Option<String>)>,
    counts: bool,
    not_asked: impl Fn(&str) -> bool,
) -> Vec<Unread> {
    let mut after: Vec<Unread> = before
        .iter()
        .filter(|u| not_asked(&u.path))
        .cloned()
        .collect();
    for (path, etag) in failed {
        let tries = unread_of(before, &path)
            .filter(|u| u.etag.as_deref().map(etag_key) == etag.as_deref().map(etag_key))
            .map_or(0, |u| u.tries)
            + u32::from(counts);
        if tries > 0 {
            after.push(Unread { path, etag, tries });
        }
    }
    after
}

/// The version of an item as a server may write it: the quotes and a weak mark don't matter.
pub fn etag_key(etag: &str) -> &str {
    etag.trim().trim_start_matches("W/").trim_matches('"')
}

/// Whether both versions are known and the same.
pub fn same_etag(held: Option<&str>, listed: Option<&str>) -> bool {
    matches!((held, listed), (Some(a), Some(b)) if etag_key(a) == etag_key(b))
}
