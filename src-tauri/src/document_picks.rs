// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's documents for PM's own list to tick from (`ui.pickDocuments`, `mods/api/document_calls.rs`),
//! with the ones that go with what they are ticked for first: a ticket that names the trip's booking
//! reference, or a document called after its town.
//!
//! PM works this out for its own window. Which document held which word is shown to the person there, and
//! told to nobody else.
//!
//! No model is asked. A word is looked for in the titles and in the index of words that search uses, so a
//! boarding pass counts by what is on it, also when it is a photo or a file that stayed in Google Drive.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use crate::error::Result;
use crate::fts_segment::fts_tokens;

/// What the documents are wanted for.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Wanted {
    /// Words that hardly stand anywhere else, such as a booking reference: one of them is enough.
    #[serde(default)]
    pub sure: Vec<String>,
    /// Words that can stand anywhere, such as a town: these count in a title, or beside a word such as "ticket".
    #[serde(default)]
    pub words: Vec<String>,
}

/// A document on PM's list. All but `key` is only for the person to know it by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ToPick {
    pub key: String,
    pub title: String,
    pub source_type: String,
    pub source_id: Option<String>,
    pub folder: Option<String>,
    /// When it was last changed, or else when PM got it: `YYYY-MM-DD`.
    pub day: String,
    /// The word of [`Wanted`] that it has, or none.
    pub has: Option<String>,
}

/// The name a mod knows a picked document by. Not its row's id: a Rebuild into another search language gives every
/// document a new one, and what a mod keeps must still open then. And not the path or the source's id either, which
/// say where it is and whose account that is.
pub fn key_of(vault_path: &str) -> String {
    hex::encode(&Sha256::digest(vault_path.as_bytes())[..16])
}

/// The row a [`key_of`] stands for now.
pub fn find(conn: &Connection, key: &str) -> Result<Option<i64>> {
    // A connected file that was brought into the vault keeps its source's id, so its old name still finds it.
    let mut stmt = conn.prepare("SELECT id, vault_path, source_id FROM documents")?;
    let mut rows = stmt.query([])?;
    let mut once = None;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        if key_of(&row.get::<_, String>(1)?) == key {
            return Ok(Some(id));
        }
        let source: Option<String> = row.get(2)?;
        if once.is_none() && source.is_some_and(|s| key_of(&format!("idx://{s}")) == key) {
            once = Some(id);
        }
    }
    Ok(once)
}

/// One word on a ticket, in English, German, French, Spanish, Italian, Portuguese, Dutch, Hindi and Chinese.
const TICKET_WORDS: &[&str] = &[
    "ticket",
    "tickets",
    "eticket",
    "booking",
    "reservation",
    "itinerary",
    "boarding",
    "buchung",
    "buchungsnummer",
    "reservierung",
    "bordkarte",
    "fahrkarte",
    "billet",
    "réservation",
    "embarquement",
    "reserva",
    "embarque",
    "billete",
    "itinerario",
    "prenotazione",
    "biglietto",
    "imbarco",
    "bilhete",
    "boeking",
    "reservering",
    "instapkaart",
    "टिकट",
    "बुकिंग",
    "机票",
    "预订",
    "行程",
    "登机",
];

/// Small letters without their accents.
fn plain(text: &str) -> String {
    text.nfkd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase()
}

/// The ways a word may be written: "XY 304" and "XY304" are one flight. Each as its tokens.
fn spellings(word: &str) -> Vec<Vec<String>> {
    let tokens = fts_tokens(&word.to_lowercase());
    let joined = tokens.concat();
    let mut all = vec![tokens];
    let letters = joined.chars().take_while(char::is_ascii_alphabetic).count();
    let (airline, number) = joined.split_at(letters);
    if (2..=3).contains(&letters)
        && !number.is_empty()
        && number.bytes().all(|b| b.is_ascii_digit())
    {
        all.push(vec![airline.to_owned(), number.to_owned()]);
        all.push(vec![joined]);
    }
    let mut seen = HashSet::new();
    all.retain(|way| !way.is_empty() && seen.insert(way.clone()));
    all
}

/// Whether a word is particular enough to be looked for by itself: "7" or "2026" is on every other page.
fn is_particular(word: &str) -> bool {
    let of: Vec<char> = word.chars().filter(|c| c.is_alphanumeric()).collect();
    let mixed = of.iter().any(char::is_ascii_digit) && of.iter().any(|c| c.is_alphabetic());
    of.len() >= 6 || (mixed && of.len() >= 4)
}

fn phrase(tokens: &[String]) -> String {
    // Tokens are letters and digits alone, so nothing in one can end the quotes.
    format!("\"{}\"", tokens.join(" "))
}

fn any_of(ways: &[Vec<String>]) -> String {
    let ways: Vec<String> = ways.iter().map(|way| phrase(way)).collect();
    format!("({})", ways.join(" OR "))
}

/// The documents whose text matches, by the index of words.
fn with_text(conn: &Connection, query: &str) -> Result<Vec<i64>> {
    let found = conn
        .prepare_cached(
            "SELECT document_id FROM chunks WHERE id IN ( \
               SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ?1 \
               UNION ALL SELECT rowid FROM chunk_words WHERE chunk_words MATCH ?1) \
             GROUP BY document_id",
        )?
        .query_map([query], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(found)
}

struct Row {
    id: i64,
    title: Vec<String>,
    doc: ToPick,
}

/// All of the person's documents but chats and archived ones: those that go with what is `wanted` first, and of
/// each the newest first.
pub fn to_pick(conn: &Connection, wanted: &Wanted) -> Result<Vec<ToPick>> {
    let mut rows: Vec<Row> = conn
        .prepare(
            "SELECT id, vault_path, title, source_type, source_id, source_parent_folder_name, \
                    substr(coalesce(source_modified_at, created_at, ingested_at), 1, 10) \
               FROM documents WHERE source_type != 'chat' AND importance IS NOT 'archive' \
              ORDER BY 7 DESC, id DESC",
        )?
        .query_map([], |r| {
            let title: String = r.get(2)?;
            Ok(Row {
                id: r.get(0)?,
                title: fts_tokens(&plain(&title)),
                doc: ToPick {
                    key: key_of(&r.get::<_, String>(1)?),
                    title,
                    source_type: r.get(3)?,
                    source_id: r.get(4)?,
                    folder: r.get(5)?,
                    day: r.get(6)?,
                    has: None,
                },
            })
        })?
        .collect::<std::result::Result<_, _>>()?;

    // The first word a document is found by is the one that is shown, so the surest are looked for first.
    let mut found: HashMap<i64, (usize, String)> = HashMap::new();
    let mut note = |ids: Vec<i64>, sureness: usize, word: &str| {
        for id in ids {
            found
                .entry(id)
                .or_insert_with(|| (sureness, word.to_owned()));
        }
    };
    let titled = |word: &str| -> Vec<i64> {
        let ways = spellings(&plain(word));
        rows.iter()
            .filter(|row| {
                ways.iter()
                    .any(|way| row.title.windows(way.len()).any(|at| at == way.as_slice()))
            })
            .map(|row| row.id)
            .collect()
    };
    for word in wanted.sure.iter().filter(|w| is_particular(w)) {
        note(titled(word), 0, word);
        note(with_text(conn, &any_of(&spellings(word)))?, 0, word);
    }
    for word in &wanted.words {
        note(titled(word), 1, word);
    }
    let tickets: Vec<Vec<String>> = TICKET_WORDS.iter().map(|w| fts_tokens(w)).collect();
    let tickets = any_of(&tickets);
    for word in &wanted.words {
        let ways = spellings(word);
        if !ways.is_empty() {
            let query = format!("{} AND {tickets}", any_of(&ways));
            note(with_text(conn, &query)?, 2, word);
        }
    }

    // The sort leaves the ones that are alike in their order, the newest first.
    rows.sort_by_key(|row| {
        found
            .get(&row.id)
            .map_or(usize::MAX, |(sureness, _)| *sureness)
    });
    Ok(rows
        .into_iter()
        .map(|row| ToPick {
            has: found.remove(&row.id).map(|(_, word)| word),
            ..row.doc
        })
        .collect())
}

#[cfg(test)]
mod tests;
