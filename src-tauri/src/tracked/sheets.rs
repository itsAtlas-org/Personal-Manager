// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A spreadsheet as a [`List`]: which of its tabs it is, and what the person is shown of a tab before they
//! choose.

use serde::Serialize;

use super::columns::{self, Mapping};
use super::List;
use crate::error::{Error, Result};
use crate::spreadsheets::SheetData;

/// A tab as a list. Its rows have no ids of their own.
pub fn list_of(sheet: &SheetData) -> List {
    List {
        columns: sheet.headers.clone(),
        rows: sheet
            .rows
            .iter()
            .map(|cells| super::ListRow {
                id: None,
                cells: cells.clone(),
            })
            .collect(),
        complete: !sheet.truncated,
    }
}

/// The tab PM follows: by its name, and a renamed one by being the only tab, or the only one with the same
/// columns.
pub fn part_of<'a>(
    sheets: &'a [SheetData],
    part: &str,
    columns: &[String],
) -> Result<&'a SheetData> {
    if let Some(named) = sheets.iter().find(|s| s.name == part) {
        return Ok(named);
    }
    if let [only] = sheets {
        return Ok(only);
    }
    let mut same = sheets
        .iter()
        .filter(|s| !columns.is_empty() && s.headers == columns);
    match (same.next(), same.next()) {
        (Some(one), None) => Ok(one),
        _ => Err(Error::Other(format!(
            "The tab “{part}” isn't in the spreadsheet any more. Choose it again."
        ))),
    }
}

/// A tab, for choosing what its columns are.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PartLook {
    pub part: String,
    pub rows: usize,
    /// PM couldn't read all of it.
    pub cut: bool,
    pub columns: Vec<ColumnLook>,
    /// What PM takes the columns for. `None` for a tab without named columns.
    pub guess: Option<Mapping>,
    /// PM follows it already, with these choices.
    pub tracked: Option<Chosen>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Chosen {
    pub id: i64,
    pub project: String,
    pub mapping: Mapping,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ColumnLook {
    pub name: String,
    /// The first few things in it.
    pub examples: Vec<String>,
    /// How many of its cells say something, and how many of them name a day.
    pub filled: usize,
    pub dates: usize,
    /// Its different values, if there are few enough for a status.
    pub values: Vec<ValueLook>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ValueLook {
    pub value: String,
    pub rows: usize,
    /// PM's word for it, as a guess.
    pub progress: String,
}

const EXAMPLES: usize = 3;

/// What the person sees of a tab. A column without a name can't be chosen, nor the second of two that share
/// one.
pub fn look(sheet: &SheetData, month_first: bool) -> PartLook {
    let list = list_of(sheet);
    let named = |at: usize| {
        let name = list.columns[at].trim();
        !name.is_empty() && !list.columns[..at].iter().any(|c| c.trim() == name)
    };
    let columns = (0..list.columns.len()).filter(|&at| named(at)).map(|at| {
        let cells = || list.rows.iter().map(move |r| r.cell(at));
        let filled: Vec<&str> = cells().filter(|c| !c.is_empty()).collect();
        let values = columns::distinct(cells());
        let few = values.len() <= columns::STATUSES_MOST;
        ColumnLook {
            name: list.columns[at].trim().to_string(),
            examples: columns::distinct(filled.iter().copied())
                .iter()
                .take(EXAMPLES)
                .map(|(v, _)| crate::assistant::entries::plain(v, 60))
                .collect(),
            filled: filled.len(),
            dates: columns::days(filled.iter().copied(), month_first)
                .iter()
                .flatten()
                .count(),
            values: if few {
                let look = |(value, rows): &(&str, usize)| ValueLook {
                    value: (*value).to_string(),
                    rows: *rows,
                    progress: columns::progress(value).to_string(),
                };
                values.iter().map(look).collect()
            } else {
                Vec::new()
            },
        }
    });
    PartLook {
        part: sheet.name.clone(),
        rows: list.rows.len(),
        cut: !list.complete,
        columns: columns.collect(),
        guess: columns::guess(&list, month_first),
        tracked: None,
    }
}
