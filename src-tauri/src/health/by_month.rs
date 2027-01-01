// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A source's health data month by month, for another device of the person's (`linked::health`). A mark says
//! what is in a month, so that only months that differ are sent.

use std::collections::BTreeMap;

use chrono::{Months, NaiveDate};
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::store::{self, Source, Taken};
use super::{Batch, DayFigure, Days, Figure, Kind, Record};
use crate::error::{Error, Result};

/// What a source has of one month, in the order of its days. A newer PM may send something in it that this one
/// doesn't know, which is left out.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Month {
    pub records: Vec<Value>,
    pub days: Vec<Value>,
}

impl Month {
    fn mark(&self) -> Result<String> {
        let all = serde_json::to_vec(self).map_err(|e| Error::Other(e.to_string()))?;
        Ok(hex::encode(&Sha256::digest(all)[..16]))
    }
}

/// The days of `2027-01`.
fn days_of(month: &str) -> Result<Days> {
    let from: NaiveDate = format!("{month}-01")
        .parse()
        .map_err(|_| Error::Other("not a month".into()))?;
    let to = from
        .checked_add_months(Months::new(1))
        .ok_or_else(|| Error::Other("not a month".into()))?;
    Ok(Days { from, to })
}

/// When something was last read from this source, or none if it is no source of this store.
pub fn read_at(conn: &Connection, source: &Source) -> Result<Option<i64>> {
    use rusqlite::OptionalExtension;
    Ok(conn
        .query_row(
            "SELECT COALESCE(read_at, 0) FROM health_sources WHERE id = ?1",
            [&source.id],
            |r| r.get(0),
        )
        .optional()?)
}

/// The mark of every month that this source has something of.
pub fn marks(conn: &Connection, source: &Source) -> Result<BTreeMap<String, String>> {
    let months: Vec<String> = conn
        .prepare(
            "SELECT substr(day, 1, 7) FROM health_days WHERE source = ?1 \
             UNION SELECT substr(day, 1, 7) FROM health_records WHERE source = ?1",
        )?
        .query_map([&source.id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    months
        .into_iter()
        .map(|month| {
            let mark = read(conn, source, &month)?.mark()?;
            Ok((month, mark))
        })
        .collect()
}

pub fn read(conn: &Connection, source: &Source, month: &str) -> Result<Month> {
    let days = days_of(month)?;
    let (from, to) = (days.from.to_string(), days.to.to_string());
    let value = |it: serde_json::Result<Value>| it.map_err(|e| Error::Other(e.to_string()));
    let mut all = Month::default();
    let mut rows = conn.prepare_cached(
        "SELECT ref, starts, ends, offset, app, changed, what FROM health_records \
         WHERE source = ?1 AND day >= ?2 AND day < ?3 ORDER BY ref",
    )?;
    let mut rows = rows.query(params![source.id, from, to])?;
    while let Some(r) = rows.next()? {
        // A kind that a newer PM kept here.
        let Ok(what) = serde_json::from_str(&r.get::<_, String>(6)?) else {
            continue;
        };
        all.records.push(value(serde_json::to_value(Record {
            id: r.get(0)?,
            start: r.get(1)?,
            end: r.get(2)?,
            offset: r.get(3)?,
            app: r.get(4)?,
            changed: r.get(5)?,
            what,
        }))?);
    }
    let mut rows = conn.prepare_cached(
        "SELECT day, figure, value FROM health_days \
         WHERE source = ?1 AND day >= ?2 AND day < ?3 ORDER BY day, figure",
    )?;
    let mut rows = rows.query(params![source.id, from, to])?;
    while let Some(r) = rows.next()? {
        let (Ok(day), Some(figure)) = (
            r.get::<_, String>(0)?.parse(),
            Figure::from_key(&r.get::<_, String>(1)?),
        ) else {
            continue;
        };
        let value_then = Some(r.get(2)?);
        all.days.push(value(serde_json::to_value(DayFigure {
            day,
            figure,
            value: value_then,
        }))?);
    }
    Ok(all)
}

/// Make this month of the source what `month` says. What isn't in it was taken away on the other device.
pub fn take(
    tx: &Transaction<'_>,
    source: &Source,
    named: &str,
    month: Month,
    now: i64,
) -> Result<Taken> {
    let days = days_of(named)?;
    let inside = |day: Option<NaiveDate>| day.is_some_and(|d| days.from <= d && d < days.to);
    let batch = Batch {
        records: month
            .records
            .into_iter()
            .filter_map(|r| serde_json::from_value::<Record>(r).ok())
            .filter(|r| inside(r.day()))
            .collect(),
        days: month
            .days
            .into_iter()
            .filter_map(|d| serde_json::from_value::<DayFigure>(d).ok())
            .filter(|d| inside(Some(d.day)))
            .collect(),
        gone: Vec::new(),
        whole_kinds: [Kind::Sleep, Kind::Workout].map(|k| (k, days)).to_vec(),
        whole_figures: Figure::ALL.map(|f| (f, days)).to_vec(),
    };
    store::take_in(tx, source, &batch, now)
}
