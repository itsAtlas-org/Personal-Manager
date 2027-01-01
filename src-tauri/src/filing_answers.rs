// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What became of each filing suggestion (#1711): which model made it, whether the person took it as it was,
//! and what PM's own code could tell about it beforehand. None of it can be worked out afterwards, and a later
//! offer to ask less (#1693) has to rest on it. This only counts: nothing here is shown, offered or changed.
//!
//! **What counts.** An answer to a suggestion that was on the page, made by a model PM can name, under a filing
//! version PM knows. A reply that couldn't be read suggested nothing, and neither did a row with suggestions off.
//!
//! **No words of a document are in it**, and a row goes with its document. The owner of `filing_answers`; the
//! same facts wait beside the suggestion in `document_proposals` until it is answered (`review.rs`).
//!
//! **How many answers that is.** Files approved with one press share a `press`, because nobody looked at each
//! of them: count the presses.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::entities;
use crate::error::Result;
use crate::event_projects::is_inbox;
use crate::review::{self, Proposal, ReviewDecision, FILING_PIPELINE_VERSION};

/// Files of a folder the person must have filed before the folder says anything.
const FILED_LEAST: i64 = 3;

/// What PM's code can check about a suggested project. What a model says of its own certainty isn't here: a
/// small one is sure of everything.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Signs {
    /// It is a project PM has, and not the inbox.
    pub known: bool,
    /// How many files of the same folder the person has filed, and how many of those in this project.
    pub filed: i64,
    pub same: i64,
}

impl Signs {
    pub fn read(conn: &Connection, document: i64, project: &str) -> Result<Signs> {
        let known =
            !is_inbox(project) && entities::resolve_project(conn, project, false)?.is_some();
        let (place, folder) = place(conn, document)?.unwrap_or_default();
        let (filed, same) = match folder {
            // A folder's id is only its connector's own, so the place has to be the same too.
            Some(folder) => conn.query_row(
                "SELECT count(*), COALESCE(sum(project = ?1), 0) FROM documents \
                  WHERE id <> ?2 AND reviewed = 1 AND source_parent_folder_id = ?3 \
                    AND substr(source_id, 1, length(?4) + 1) = ?4 || ':'",
                params![project, document, folder, place],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?,
            None => (0, 0),
        };
        Ok(Signs { known, filed, same })
    }

    /// "Sure" or "needs input". Sure only where the person's own filing says the same: PM would rather say that
    /// it doesn't know. The signs are kept too, so this line can move and old answers be read by the new one.
    pub fn sure(&self) -> bool {
        self.known && self.filed >= FILED_LEAST && self.same * 5 >= self.filed * 4
    }
}

/// Who made a suggestion, and what PM knew when it came.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Made {
    /// The model that answered, which isn't always the first one asked.
    pub model: String,
    pub pipeline_version: i64,
    pub signs: Signs,
}

impl Made {
    pub fn now(conn: &Connection, document: i64, project: &str, model: &str) -> Result<Made> {
        Ok(Made {
            model: model.to_owned(),
            pipeline_version: FILING_PIPELINE_VERSION,
            signs: Signs::read(conn, document, project)?,
        })
    }
}

/// The files approved together.
#[derive(Clone, Copy, Debug)]
pub struct Press {
    id: i64,
    files: i64,
}

impl Press {
    /// Read in the transaction that files them, so that no other press gets the same number.
    pub fn next(conn: &Connection, files: usize) -> Result<Press> {
        let id = conn.query_row(
            "SELECT COALESCE(max(press), 0) + 1 FROM filing_answers",
            [],
            |r| r.get(0),
        )?;
        let files = i64::try_from(files).unwrap_or(i64::MAX);
        Ok(Press { id, files })
    }
}

/// Whether the person had this suggestion before them, and not none or an earlier one.
pub fn answers(d: &ReviewDecision, shown: &Proposal) -> bool {
    d.had_proposal
        && shown.project == d.proposed_project
        && shown.importance == d.proposed_importance
        && review::same_tags(&shown.tags, &d.proposed_tags)
}

/// Keep the person's answer to what `waited`. The new row's id, for the Undo; `None` where there was no
/// suggestion to answer, or the page showed another one than PM has (asked again meanwhile), so that nobody
/// can say whose it was.
pub fn keep(
    conn: &Connection,
    d: &ReviewDecision,
    waited: Option<(&Proposal, &Made)>,
    press: Press,
) -> Result<Option<i64>> {
    let Some((shown, made)) = waited else {
        return Ok(None);
    };
    if !answers(d, shown) {
        return Ok(None);
    }
    let Some((place, folder)) = place(conn, d.document_id)? else {
        return Ok(None);
    };
    conn.execute(
        "INSERT INTO filing_answers(document_id, place, folder, model, pipeline_version, \
                known_project, folder_filed, folder_same, sure, \
                project_changed, tags_changed, importance_changed, press, press_files) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            d.document_id,
            place,
            folder,
            made.model,
            made.pipeline_version,
            made.signs.known,
            made.signs.filed,
            made.signs.same,
            made.signs.sure(),
            d.project != d.proposed_project,
            !review::same_tags(&d.tags, &d.proposed_tags),
            d.importance != d.proposed_importance,
            press.id,
            press.files,
        ],
    )?;
    Ok(Some(conn.last_insert_rowid()))
}

/// The approval was taken back, so nothing was answered.
pub fn forget(conn: &Connection, document: i64, answer: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM filing_answers WHERE id = ?1 AND document_id = ?2",
        params![answer, document],
    )?;
    Ok(())
}

/// Where a document comes from, and its folder there. `None` when it is gone.
fn place(conn: &Connection, document: i64) -> Result<Option<(String, Option<String>)>> {
    let found = conn
        .query_row(
            "SELECT source_type, source_id, source_parent_folder_id FROM documents WHERE id = ?1",
            [document],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get(2)?,
                ))
            },
        )
        .optional()?;
    Ok(found.map(|(kind, id, folder)| {
        let place = id.as_deref().and_then(place_of).map(str::to_owned);
        (place.unwrap_or(kind), folder)
    }))
}

/// The account, shared drive or watched folder in a source id: all of it but the file. An account's address and
/// a drive's id have no colon.
fn place_of(source_id: &str) -> Option<&str> {
    let (connector, rest) = source_id.split_once(':')?;
    let (first, after) = rest.split_once(':')?;
    let mut end = connector.len() + 1 + first.len();
    if matches!(first, "sd" | "swm") {
        end += 1 + after.split_once(':')?.0.len();
    }
    Some(&source_id[..end])
}

#[cfg(test)]
#[path = "filing_answers_tests.rs"]
mod tests;
