// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which item of a provider's contact each of PM's details is (`person_details.src_key`): the
//! `value_key` the item had when the two last agreed. A detail edited in PM keeps it until the edit has
//! reached the provider, so the merge reads one item edited in place, not one removed and another added
//! (which would drop whatever PM doesn't model of it, and ask nothing when the provider changed it too).
//!
//! **Each link has its own.** Someone in Google and in iCloud agrees with the two at different moments:
//! once Google has taken an edit, the detail is the new item to Google and still an edit of the old one
//! to iCloud. So the column holds one key per link, as a JSON object by `person_sources.id`. A detail
//! with no key for a link is one that link has never had.
//!
//! A column written before there were several is a bare key, and it holds for every link the person had;
//! it is given its links the next time one of them agrees. Holds contact values: no `Debug`.

use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection};

use super::{require_transaction, PROVIDER_VCARD, STATE_IGNORED};
use crate::error::Result;
use crate::people_google::map::MAPPED_KINDS;

enum Pairs {
    /// One key, for every link the person had when it was written.
    Every(String),
    ByLink(BTreeMap<i64, String>),
}

impl Pairs {
    fn read(text: Option<String>) -> Pairs {
        let Some(text) = text else {
            return Pairs::ByLink(BTreeMap::new());
        };
        match serde_json::from_str(&text) {
            Ok(by_link) => Pairs::ByLink(by_link),
            Err(_) => Pairs::Every(text),
        }
    }

    fn of(&self, link: i64) -> Option<&String> {
        match self {
            Pairs::Every(key) => Some(key),
            Pairs::ByLink(keys) => keys.get(&link),
        }
    }

    fn by_link(self, links: &[Link]) -> BTreeMap<i64, String> {
        match self {
            // Written before a file's card had keys: never about one.
            Pairs::Every(key) => links
                .iter()
                .filter(|link| !link.file)
                .map(|link| (link.id, key.clone()))
                .collect(),
            Pairs::ByLink(keys) => keys,
        }
    }
}

/// One detail, as this module reads it.
struct Row {
    id: i64,
    kind: String,
    /// The key its own value makes now.
    own: String,
    stored: Option<String>,
}

fn rows_of(conn: &Connection, person_id: i64) -> Result<Vec<Row>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, kind, value_key, src_key FROM person_details WHERE person_id = ?1",
    )?;
    let rows = stmt
        .query_map(params![person_id], |r| {
            Ok(Row {
                id: r.get(0)?,
                kind: r.get(1)?,
                own: r.get(2)?,
                stored: r.get(3)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// A link of the person's, and whether it is a contact file's card.
struct Link {
    id: i64,
    file: bool,
}

/// The person's links that agree on anything: a provider's contact, or the card of a file brought in
/// (`contacts_sync::from_file`). Not a tombstone.
fn links_of(conn: &Connection, person_id: i64) -> Result<Vec<Link>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, provider = ?2 FROM person_sources WHERE person_id = ?1 AND state <> ?3",
    )?;
    let links = stmt
        .query_map(params![person_id, PROVIDER_VCARD, STATE_IGNORED], |r| {
            Ok(Link {
                id: r.get(0)?,
                file: r.get(1)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(links)
}

fn write(tx: &Connection, row: &Row, keys: &BTreeMap<i64, String>) -> Result<()> {
    let text = (!keys.is_empty()).then(|| serde_json::to_string(keys).unwrap_or_default());
    if text != row.stored {
        tx.execute(
            "UPDATE person_details SET src_key = ?2 WHERE id = ?1",
            params![row.id, text],
        )?;
    }
    Ok(())
}

/// The key each of the person's details has for one link, by the detail's id.
pub fn keys_of(conn: &Connection, person_id: i64, link: i64) -> Result<HashMap<i64, String>> {
    let rows = rows_of(conn, person_id)?.into_iter();
    Ok(rows
        .filter_map(|row| Some((row.id, Pairs::read(row.stored).of(link)?.clone())))
        .collect())
}

/// The link and PM agree: each detail is the item its value says, but for those in `keep` (an open
/// question, or a change still to be sent). The person's other links are not touched.
pub fn agree(tx: &Connection, person_id: i64, link: i64, keep: &[i64]) -> Result<()> {
    require_transaction(tx)?;
    let links = links_of(tx, person_id)?;
    for row in rows_of(tx, person_id)? {
        if !MAPPED_KINDS.contains(&row.kind.as_str()) {
            continue;
        }
        let mut keys = Pairs::read(row.stored.clone()).by_link(&links);
        keys.retain(|id, _| links.iter().any(|link| link.id == *id));
        if !keep.contains(&row.id) {
            keys.insert(link, row.own.clone());
        }
        write(tx, &row, &keys)?;
    }
    Ok(())
}

/// Say which item of the link's one detail is; `None` for none of them.
pub fn set(
    tx: &Connection,
    person_id: i64,
    detail: i64,
    link: i64,
    key: Option<&str>,
) -> Result<()> {
    set_all(tx, person_id, link, &[(detail, key.map(str::to_string))])
}

/// A link's copy now has items under other keys (`moves`, old to new): the details that were those
/// items to the link still are. The person's other links keep theirs.
pub fn rekeyed(
    tx: &Connection,
    person_id: i64,
    link: i64,
    moves: &[(String, String)],
) -> Result<()> {
    require_transaction(tx)?;
    let links = links_of(tx, person_id)?;
    for row in rows_of(tx, person_id)? {
        let mut keys = Pairs::read(row.stored.clone()).by_link(&links);
        let moved = keys
            .get(&link)
            .and_then(|was| moves.iter().find(|(old, _)| old == was));
        if let Some((_, new)) = moved {
            keys.insert(link, new.clone());
            write(tx, &row, &keys)?;
        }
    }
    Ok(())
}

/// The provider has taken these details as the items with these keys: that is what they are from now on,
/// whatever PM has made of them since, and whatever else of the person wasn't sent.
pub fn went(tx: &Connection, person_id: i64, link: i64, items: Vec<(i64, String)>) -> Result<()> {
    let items: Vec<_> = items.into_iter().map(|(id, key)| (id, Some(key))).collect();
    set_all(tx, person_id, link, &items)
}

fn set_all(
    tx: &Connection,
    person_id: i64,
    link: i64,
    items: &[(i64, Option<String>)],
) -> Result<()> {
    require_transaction(tx)?;
    if items.is_empty() {
        return Ok(());
    }
    let links = links_of(tx, person_id)?;
    for row in rows_of(tx, person_id)? {
        let Some((_, key)) = items.iter().find(|(id, _)| *id == row.id) else {
            continue;
        };
        let mut keys = Pairs::read(row.stored.clone()).by_link(&links);
        match key {
            Some(key) => keys.insert(link, key.clone()),
            None => keys.remove(&link),
        };
        write(tx, &row, &keys)?;
    }
    Ok(())
}

/// Two people are about to become one, and this detail of the one that goes (`from`) with it, because
/// the survivor (`into`) has the same (`kept`): to each link that comes over, `kept` is now the item
/// `dropped` was.
pub fn hand_over(tx: &Connection, from: i64, dropped: i64, into: i64, kept: i64) -> Result<()> {
    for link in links_of(tx, from)? {
        if let Some(key) = keys_of(tx, from, link.id)?.get(&dropped) {
            set(tx, into, kept, link.id, Some(key))?;
        }
    }
    Ok(())
}

/// Give a bare key its links while they are still this person's own: called before a merge brings
/// another person's to them.
pub fn name_links(tx: &Connection, person_id: i64) -> Result<()> {
    let links = links_of(tx, person_id)?;
    for row in rows_of(tx, person_id)? {
        if let bare @ Pairs::Every(_) = Pairs::read(row.stored.clone()) {
            write(tx, &row, &bare.by_link(&links))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::people::PROVIDER_GOOGLE;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    /// Ramit with one email, `old`, and two links.
    fn someone() -> (tempfile::TempDir, Connection, i64, i64, [i64; 2]) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
        conn.execute_batch("INSERT INTO people(id, uid, display_name) VALUES (1, 'u1', 'Ramit')")
            .unwrap();
        conn.execute_batch(
            "INSERT INTO person_details(id, person_id, kind, value, value_key) \
             VALUES (5, 1, 'email', 'old@example.org', 'old@example.org'), \
                    (6, 1, 'location', 'Leeds', 'leeds')",
        )
        .unwrap();
        for (id, provider) in [(7, PROVIDER_GOOGLE), (8, super::super::PROVIDER_ICLOUD)] {
            conn.execute(
                "INSERT INTO person_sources(id, person_id, provider, account) VALUES (?1, 1, ?2, 'a')",
                params![id, provider],
            )
            .unwrap();
        }
        (dir, conn, 1, 5, [7, 8])
    }

    fn edit(conn: &Connection, detail: i64, value: &str) {
        conn.execute(
            "UPDATE person_details SET value = ?2, value_key = ?2 WHERE id = ?1",
            params![detail, value],
        )
        .unwrap();
    }

    fn key(conn: &Connection, detail: i64, link: i64) -> Option<String> {
        keys_of(conn, 1, link).unwrap().remove(&detail)
    }

    #[test]
    fn one_links_agreement_says_nothing_of_the_other() {
        let (_dir, conn, person, mail, [google, apple]) = someone();
        let tx = conn.unchecked_transaction().unwrap();
        agree(&tx, person, google, &[]).unwrap();
        assert_eq!(key(&tx, mail, apple), None, "never agreed with that one");
        agree(&tx, person, apple, &[]).unwrap();
        edit(&tx, mail, "new@example.org");
        agree(&tx, person, google, &[]).unwrap();
        assert_eq!(key(&tx, mail, google).unwrap(), "new@example.org");
        assert_eq!(key(&tx, mail, apple).unwrap(), "old@example.org");
        // One still to be sent keeps what it was.
        agree(&tx, person, apple, &[mail]).unwrap();
        assert_eq!(key(&tx, mail, apple).unwrap(), "old@example.org");
        set(&tx, person, mail, apple, None).unwrap();
        assert_eq!(key(&tx, mail, apple), None);
        assert_eq!(key(&tx, mail, google).unwrap(), "new@example.org");
        // What no provider has a place for is no item of theirs.
        assert_eq!(key(&tx, 6, google), None);
    }

    /// What an earlier PM wrote: one key, which was every link's.
    #[test]
    fn a_bare_key_is_every_links_until_one_of_them_agrees() {
        let (_dir, conn, person, mail, [google, apple]) = someone();
        let tx = conn.unchecked_transaction().unwrap();
        tx.execute(
            "UPDATE person_details SET src_key = 'was@example.org' WHERE id = 5",
            [],
        )
        .unwrap();
        for link in [google, apple] {
            assert_eq!(key(&tx, mail, link).unwrap(), "was@example.org");
        }
        agree(&tx, person, google, &[]).unwrap();
        assert_eq!(key(&tx, mail, google).unwrap(), "old@example.org");
        assert_eq!(key(&tx, mail, apple).unwrap(), "was@example.org");
        // A link that went takes its key with it, the next time one agrees.
        tx.execute("DELETE FROM person_sources WHERE id = ?1", [apple])
            .unwrap();
        agree(&tx, person, google, &[]).unwrap();
        assert_eq!(key(&tx, mail, apple), None);
    }
}
