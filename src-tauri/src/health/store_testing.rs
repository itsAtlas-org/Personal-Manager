// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the tests of [`super`] share.

use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::Connection;

use super::{Record, What, Workout};

pub fn empty_store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(
        &dir.path().join("pm.sqlite"),
        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    )
    .unwrap();
    (dir, conn)
}

pub fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

pub fn at(s: &str) -> i64 {
    s.parse::<DateTime<Utc>>().unwrap().timestamp()
}

/// A run on a UTC clock.
pub fn run(id: &str, start: &str, minutes: i64) -> Record {
    Record {
        id: id.into(),
        start: at(start),
        end: at(start) + minutes * 60,
        offset: 0,
        app: None,
        changed: None,
        what: What::Workout(Workout {
            activity: "running".into(),
            ..Workout::default()
        }),
    }
}
