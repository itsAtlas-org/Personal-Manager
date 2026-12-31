// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The other thing of the address book a mod may read (`people.relations`, #1406): who is related to whom,
//! for a map of Atlas's own. Of each person with a relation: their name, what they are to the user, their
//! labels, and their relations, each a word and one of the user's people or a name that is only typed.
//! Only a mod of Atlas's own may ask, and one that does can hold nothing that would take it any further
//! (`mods::package::BESIDE_PEOPLE_RELATIONS`).
//!
//! As in [`super::for_mods`]: every field is written out here, nobody in Trash is told of, and
//! `scripts/check-contacts-write-fence.mjs` (rule 9) holds this file to reading, and to these kinds of
//! detail. Only `mods/api/relation_calls.rs` may name it. It holds people's names, so nothing here has a
//! `Debug`.

use rusqlite::{params, Connection, OptionalExtension};

use super::me::me;
use super::{named_by_a_way_to_reach_them, Result, KIND_RELATION, KIND_TO_YOU};

/// The most people one page has, and after how many of their rows it ends sooner: together with the
/// longest texts below, a page stays far under what one answer may be.
pub const PER_PAGE: usize = 500;
const ROWS_PER_PAGE: usize = 3000;
const NAME_MAX: usize = 200;
const WORD_MAX: usize = 60;
/// For somebody PM knows by nothing but a way to reach them, which isn't told.
const NO_NAME: &str = "No name";

/// One relation written on somebody's record.
pub struct Relation {
    /// What the other one is to them: "Sister". Empty when nobody gave a word for it.
    pub word: String,
    pub to: To,
}

/// Who a relation is.
pub enum To {
    /// One of the user's people, by `people.uid`. They have a row of their own on one of the pages.
    Person(String),
    /// A name that is only typed, or that of somebody who is in Trash.
    Name(String),
}

pub struct Person {
    /// `people.uid`, which means nothing outside this vault.
    pub person: String,
    /// What PM calls them, or [`NO_NAME`].
    pub name: String,
    /// The user's own record.
    pub is_me: bool,
    /// What they are to the user, as it is stored ("friend").
    pub to_you: Vec<String>,
    /// Their labels, each by its whole path.
    pub labels: Vec<String>,
    pub relations: Vec<Relation>,
}

pub struct Page {
    pub people: Vec<Person>,
    /// The last person of this page, when there are more.
    pub next: Option<Cursor>,
    /// How many people outside Trash are on no page, because nothing says who they are to anybody.
    pub others: usize,
}

/// Whom the page before this one ended with.
pub struct Cursor(String);

impl Cursor {
    /// One that [`Cursor::text`] wrote: 32 hex characters.
    pub fn read(text: &str) -> Option<Self> {
        let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
        (text.len() == 32 && text.bytes().all(hex)).then(|| Self(text.to_owned()))
    }

    pub fn text(&self) -> &str {
        &self.0
    }
}

fn cut(text: &str, most: usize) -> String {
    text.trim().chars().take(most).collect()
}

/// Whoever is on the map, a condition on `people p`: outside Trash, and the user (?1), somebody with a
/// relation of either kind (?2, ?3), or somebody a relation is linked to by a person outside Trash.
const ON_IT: &str = "p.trashed_at IS NULL AND (p.id IS ?1 \
     OR EXISTS (SELECT 1 FROM person_details d WHERE d.person_id = p.id AND d.kind IN (?2, ?3)) \
     OR EXISTS (SELECT 1 FROM person_details d JOIN people o ON o.id = d.person_id \
                 WHERE d.linked_person = p.id AND o.trashed_at IS NULL))";

/// Everybody who has a relation or is one, a page at a time, in the order of their uids.
pub fn relations(conn: &Connection, after: Option<&Cursor>) -> Result<Page> {
    page_of(conn, after, PER_PAGE, ROWS_PER_PAGE)
}

fn page_of(
    conn: &Connection,
    after: Option<&Cursor>,
    most: usize,
    most_rows: usize,
) -> Result<Page> {
    let you = me(conn)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT p.id, p.uid, p.display_name FROM people p \
          WHERE {ON_IT} AND p.uid > ?4 ORDER BY p.uid LIMIT ?5"
    ))?;
    let from = after.map_or("", Cursor::text);
    // One more than fits says whether there is a next page.
    let found = stmt
        .query_map(
            params![you, KIND_TO_YOU, KIND_RELATION, from, most as i64 + 1],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?
        .collect::<std::result::Result<Vec<(i64, String, String)>, _>>()?;
    let all = found.len();
    let (mut people, mut rows) = (Vec::new(), 0);
    for (id, uid, name) in found.into_iter().take(most) {
        if rows >= most_rows {
            break;
        }
        let person = person(conn, id, uid, &name, you == Some(id))?;
        rows += 1 + person.to_you.len() + person.labels.len() + person.relations.len();
        people.push(person);
    }
    let next = (people.len() < all)
        .then(|| people.last().map(|last| Cursor(last.person.clone())))
        .flatten();
    let others = conn.query_row(
        &format!("SELECT COUNT(*) FROM people p WHERE p.trashed_at IS NULL AND NOT ({ON_IT})"),
        params![you, KIND_TO_YOU, KIND_RELATION],
        |r| r.get::<_, i64>(0),
    )?;
    Ok(Page {
        people,
        next,
        others: usize::try_from(others).unwrap_or_default(),
    })
}

fn person(conn: &Connection, id: i64, uid: String, name: &str, is_me: bool) -> Result<Person> {
    let mut stmt = conn.prepare_cached(
        "SELECT l.name FROM person_labels pl JOIN contact_labels l ON l.id = pl.label_id \
          WHERE pl.person_id = ?1 ORDER BY l.name_key",
    )?;
    let labels = stmt
        .query_map(params![id], |r| r.get::<_, String>(0))?
        .map(|name| Ok(cut(&name?, NAME_MAX)))
        .collect::<Result<Vec<_>>>()?;
    let mut stmt = conn.prepare_cached(
        "SELECT kind, label, value, linked_person FROM person_details \
          WHERE person_id = ?1 AND kind IN (?2, ?3) ORDER BY kind, position, id",
    )?;
    let mut details = stmt.query(params![id, KIND_TO_YOU, KIND_RELATION])?;
    let (mut to_you, mut relations) = (Vec::new(), Vec::new());
    while let Some(row) = details.next()? {
        let (kind, value): (String, String) = (row.get(0)?, row.get(2)?);
        if kind == KIND_TO_YOU {
            // You are nothing to yourself.
            if !is_me {
                to_you.push(cut(&value, WORD_MAX));
            }
            continue;
        }
        relations.push(Relation {
            word: cut(&row.get::<_, String>(1)?, WORD_MAX),
            to: whom(conn, row.get(3)?, &value)?,
        });
    }
    Ok(Person {
        name: told(conn, &uid, name)?,
        person: uid,
        is_me,
        to_you,
        labels,
        relations,
    })
}

/// Who a relation with this `value` is, linked to `linked` or to nobody.
fn whom(conn: &Connection, linked: Option<i64>, value: &str) -> Result<To> {
    let found: Option<(String, bool)> = conn
        .prepare_cached("SELECT uid, trashed_at IS NOT NULL FROM people WHERE id = ?1")?
        .query_row(params![linked], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    Ok(match found {
        Some((uid, false)) => To::Person(uid),
        // Shown as a plain name, as on the record it is written in.
        Some((uid, true)) => To::Name(told(conn, &uid, value)?),
        None => To::Name(cut(value, NAME_MAX)),
    })
}

/// What a mod is told somebody is called.
fn told(conn: &Connection, uid: &str, name: &str) -> Result<String> {
    Ok(match named_by_a_way_to_reach_them(conn, uid, name)? {
        true => NO_NAME.to_owned(),
        false => cut(name, NAME_MAX),
    })
}

#[cfg(test)]
#[path = "relations_for_mods_tests.rs"]
mod tests;
