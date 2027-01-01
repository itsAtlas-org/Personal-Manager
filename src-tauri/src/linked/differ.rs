// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What was changed on two devices before they met, for the person to read: what stayed, and what it stayed
//! instead of (`sync_clashes`).

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use super::{cards, store};
use crate::error::Result;
use crate::marks::{self, CARD, PROJECT};

/// The most a page is given, the newest first.
const MOST: u32 = 100;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Difference {
    pub id: String,
    /// `task`, `stack`, `project`, `milestone` or `card`.
    pub kind: String,
    /// What the thing is called now, if it is still there.
    pub name: Option<String>,
    /// The part of it that both had changed (`title`, `deadline`).
    pub field: String,
    pub kept: Option<String>,
    pub lost: Option<String>,
    /// The device on which the other version was written, and when.
    pub lost_by: String,
    pub at: String,
}

pub(crate) fn all(conn: &Connection) -> Result<Vec<Difference>> {
    type Row = (
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        String,
        String,
    );
    let rows: Vec<Row> = conn
        .prepare(
            "SELECT id, kind, uid, field, kept, lost, lost_by, at FROM sync_clashes \
             ORDER BY at DESC, id LIMIT ?1",
        )?
        .query_map([MOST], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let board = match rows.iter().any(|r| r.1 == CARD) {
        true => cards::Board::load(conn)?,
        false => None,
    };
    rows.into_iter()
        .map(|(id, kind, uid, field, kept, lost, lost_by, at)| {
            let value = |json: Option<String>| read(conn, &board, &kind, &field, json);
            Ok(Difference {
                name: name_of(conn, &board, &kind, &uid)?,
                kept: value(kept)?,
                lost: value(lost)?,
                id,
                kind: kind.clone(),
                field: field.clone(),
                lost_by,
                at,
            })
        })
        .collect()
}

/// A value as somebody would read it. One that names another thing is stored as that one's id.
fn read(
    conn: &Connection,
    board: &Option<cards::Board>,
    kind: &str,
    field: &str,
    json: Option<String>,
) -> Result<Option<String>> {
    let value = json.and_then(|json| serde_json::from_str(&json).ok());
    let names = marks::kind(kind).map(|k| k.names).unwrap_or_default();
    Ok(match value {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => match names.iter().find(|(f, _)| *f == field) {
            Some((_, other)) => name_of(conn, board, other, &text)?,
            None => Some(text),
        },
        Some(other) => Some(other.to_string()),
    })
}

fn name_of(
    conn: &Connection,
    board: &Option<cards::Board>,
    kind: &str,
    uid: &str,
) -> Result<Option<String>> {
    if kind == CARD {
        let fields = match board {
            Some(board) => board.fields(conn, uid)?.unwrap_or_default(),
            None => return Ok(None),
        };
        let words = |field: &str| match fields.get(field) {
            Some(Some(Value::String(text))) => first_line(text),
            _ => None,
        };
        return Ok(words("title").or_else(|| words("text")));
    }
    let Some(key) = store::key_of(conn, kind, uid)? else {
        return Ok(None);
    };
    if kind == PROJECT {
        return Ok(Some(key));
    }
    let column = match kind {
        marks::MILESTONE => "label",
        _ => "title",
    };
    let Some(table) = marks::kind(kind) else {
        return Ok(None);
    };
    Ok(conn
        .query_row(
            &format!("SELECT {column} FROM {} WHERE id = ?1", table.table),
            [key],
            |r| r.get(0),
        )
        .optional()?)
}

fn first_line(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(line.chars().take(80).collect())
}
