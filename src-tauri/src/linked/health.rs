// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The phone's Health Connect, to the person's other devices (INVARIANTS.md I-51). It goes one way: only the
//! phone reads it, and what PM has of it elsewhere is a copy. So there are no marks and nothing to decide. The
//! phone says what each month comes to, the other device asks for those that differ.

use std::collections::BTreeMap;

use rusqlite::{Connection, Transaction};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::health::by_month::{self, Month};
use crate::health::store::{Source, SourceKind};

/// What `Hello::takes` calls it.
pub(super) const KIND: &str = "health";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Have {
    pub source: String,
    /// A month's mark, by `2027-01`.
    pub months: BTreeMap<String, String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Want {
    pub source: String,
    pub months: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct TheMonth {
    pub source: String,
    pub month: String,
    #[serde(flatten)]
    pub all: Month,
}

/// What was said of it on this connection.
#[derive(Debug, Default)]
pub(super) struct Said {
    /// When it was last read here, as of the last look.
    read_at: Option<i64>,
    /// What the other device was told of.
    have: Option<BTreeMap<String, String>>,
    /// The months this device asked for, as they were then. One that stays different is asked for once.
    asked: BTreeMap<String, String>,
}

fn source() -> Source {
    Source::only(SourceKind::HealthConnect)
}

/// What there is, if that is new since the last time.
pub(super) fn have(conn: &Connection, said: &mut Said) -> Result<Option<Have>> {
    let source = source();
    let read_at = by_month::read_at(conn, &source)?;
    if read_at.is_none() || read_at == said.read_at {
        return Ok(None);
    }
    said.read_at = read_at;
    let months = by_month::marks(conn, &source)?;
    if said.have.as_ref() == Some(&months) {
        return Ok(None);
    }
    said.have = Some(months.clone());
    Ok(Some(Have {
        source: source.id,
        months,
    }))
}

/// What of it isn't the same here. A month that the phone no longer has anything of goes at once.
pub(super) fn want(
    tx: &Transaction<'_>,
    said: &mut Said,
    have: Have,
    now: i64,
) -> Result<(Option<Want>, bool)> {
    let source = source();
    if have.source != source.id {
        return Ok((None, false));
    }
    let here = by_month::marks(tx, &source)?;
    let mut less = false;
    for month in here.keys().filter(|m| !have.months.contains_key(*m)) {
        less |= !by_month::take(tx, &source, month, Month::default(), now)?.is_nothing();
    }
    let months: Vec<String> = have
        .months
        .into_iter()
        .filter(|(month, mark)| {
            here.get(month) != Some(mark)
                && said.asked.insert(month.clone(), mark.clone()).as_ref() != Some(mark)
        })
        .map(|(month, _)| month)
        .collect();
    let want = (!months.is_empty()).then_some(Want {
        source: source.id,
        months,
    });
    Ok((want, less))
}

pub(super) fn months(conn: &Connection, want: &Want) -> Result<Vec<TheMonth>> {
    let source = source();
    if want.source != source.id {
        return Ok(Vec::new());
    }
    let mut all = Vec::new();
    // The newest first: that is what somebody looks at.
    for month in want.months.iter().rev() {
        all.push(TheMonth {
            source: source.id.clone(),
            month: month.clone(),
            all: by_month::read(conn, &source, month)?,
        });
    }
    Ok(all)
}

pub(super) fn take(tx: &Transaction<'_>, month: TheMonth, now: i64) -> Result<bool> {
    let source = source();
    if month.source != source.id {
        return Ok(false);
    }
    Ok(!by_month::take(tx, &source, &month.month, month.all, now)?.is_nothing())
}
