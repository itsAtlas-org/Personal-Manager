// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where an account's sync has got to (spec 7.3, "Cursor"): `connector_sources.cursor`, JSON
//! `{ v: 1, params, token, full_at, groups_token }`. The cursor is device class, because a sync
//! token belongs to the machine whose listing issued it. Pure over a connection and a clock that
//! comes in, so every rule about when a full sync is owed is a table test.
//!
//! - `params` is the hash of the list call's pinned parameters
//!   ([`crate::people_google::plan::list_params_hash`]): Google needs every parameter of a sync to
//!   match the call that issued its token, so a changed hash is a full sync.
//! - `token` is the contact listing's sync token. It is written only after every page has been
//!   applied, in the same transaction as the last page's changes; a listing that ends early writes
//!   none.
//! - `full_at` is when the last full sync finished. Google expires a token 7 days after the full
//!   sync that made it, so PM runs the next full sync before day 6.
//! - `groups_token` is the contact groups' own sync token.

use std::collections::HashSet;

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::contacts_accounts::{self, Acct};
use crate::error::Result;
use crate::people_google::plan::list_params_hash;

/// The cursor's format. A reader that finds another version starts over with a full sync.
const VERSION: u32 = 1;

/// A full sync is owed once the last one is this old (Google's token lives 7 days).
pub const FULL_AFTER_DAYS: i64 = 6;
/// The incremental token is gone by now whatever PM thinks.
pub const TOKEN_LIFE_DAYS: i64 = 7;

/// An account's place in Google's change feed. Opaque tokens, no contact value; no `Debug` all the
/// same, so a token can't reach a log by accident.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cursor {
    #[serde(default)]
    pub v: u32,
    #[serde(default)]
    pub params: String,
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub full_at: Option<String>,
    #[serde(default)]
    pub groups_token: Option<String>,
    /// When PM last listed everything to look for a contact it created and never heard back about
    /// (spec 7.5, Create): at most one such listing an hour.
    #[serde(default)]
    pub lost_full_at: Option<String>,
    /// The labels this pass has made or given another name so far ([`super::groups::apply_groups`]), which
    /// may read the groups more than once. The pass's own: never stored.
    #[serde(skip)]
    pub arrived: HashSet<i64>,
}

/// Why a full sync is run now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FullReason {
    /// The user asked (a link, Copy again), or a sync that must read everything.
    Requested,
    /// No sync token yet (a first sync, a listing that ended early, a restore without one).
    NoToken,
    /// The pinned parameters changed since the token was issued.
    ParamsChanged,
    /// The last full sync is past day 6: the token is about to expire.
    Aged,
    /// A contact PM created was sent 15 minutes ago and no listing has shown it: one full listing,
    /// to find it by its `pm.uid`.
    LostCreate,
    // A token Google says has expired (HTTP 410 or the `EXPIRED_SYNC_TOKEN` reason) is not a reason
    // the cursor can know: the listing finds it out, and the pass answers with a full sync.
}

impl Cursor {
    /// The cursor to start from: this build's parameters, no token.
    pub fn empty() -> Cursor {
        Cursor {
            v: VERSION,
            params: list_params_hash(),
            ..Default::default()
        }
    }

    /// When the last full sync finished.
    fn full_at_time(&self) -> Option<DateTime<Utc>> {
        self.full_at
            .as_deref()
            .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
            .map(|t| t.with_timezone(&Utc))
    }

    /// How old the last full sync is; `None` when there never was one (or its time can't be read).
    pub fn full_age(&self, now: DateTime<Utc>) -> Option<Duration> {
        self.full_at_time().map(|at| now - at)
    }

    /// Whether the incremental token can still be used: there is one, it was issued by this build's
    /// call, and the full sync that made it is under 7 days old.
    pub fn token_usable(&self, now: DateTime<Utc>) -> bool {
        self.token.is_some()
            && self.v == VERSION
            && self.params == list_params_hash()
            && self
                .full_age(now)
                .is_some_and(|age| age < Duration::days(TOKEN_LIFE_DAYS))
    }

    /// Why a full sync is owed, or `None` when the token will do. `requested` is the user's (or the
    /// first link's) ask; it wins over everything.
    pub fn full_reason(&self, now: DateTime<Utc>, requested: bool) -> Option<FullReason> {
        if requested {
            return Some(FullReason::Requested);
        }
        if self.token.is_none() || self.v != VERSION {
            return Some(FullReason::NoToken);
        }
        if self.params != list_params_hash() {
            return Some(FullReason::ParamsChanged);
        }
        match self.full_age(now) {
            Some(age) if age < Duration::days(FULL_AFTER_DAYS) => None,
            // Never recorded (a cursor from outside), or past day 6.
            _ => Some(FullReason::Aged),
        }
    }
}

impl Cursor {
    /// Whether a listing for a lost create may run now: the last one was over an hour ago.
    pub fn lost_listing_allowed(&self, now: DateTime<Utc>) -> bool {
        self.lost_full_at
            .as_deref()
            .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
            .is_none_or(|at| now - at.with_timezone(&Utc) >= Duration::hours(1))
    }
}

/// The account's cursor: a missing row, an empty or damaged value, or another version reads as the
/// empty cursor (a full sync).
pub fn load(conn: &Connection, acct: Acct) -> Result<Cursor> {
    let text: Option<Option<String>> = conn
        .query_row(
            "SELECT cursor FROM connector_sources WHERE id = ?1",
            params![contacts_accounts::source_id_for(acct)],
            |r| r.get(0),
        )
        .optional()?;
    let parsed = text
        .flatten()
        .and_then(|t| serde_json::from_str::<Cursor>(&t).ok())
        .filter(|c| c.v == VERSION);
    Ok(parsed.unwrap_or_else(Cursor::empty))
}

/// Store the account's cursor. A row that isn't there (the account was stopped meanwhile) is left
/// alone: the next link starts from nothing.
pub fn store(conn: &Connection, acct: Acct, cursor: &Cursor) -> Result<()> {
    let text = serde_json::to_string(cursor).unwrap_or_default();
    conn.execute(
        "UPDATE connector_sources SET cursor = ?2 WHERE id = ?1",
        params![contacts_accounts::source_id_for(acct), text],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: u32) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(&format!("2026-11-{day:02}T09:00:00Z"))
            .unwrap()
            .with_timezone(&Utc)
    }

    fn cursor(token: Option<&str>, full_day: Option<u32>) -> Cursor {
        Cursor {
            v: VERSION,
            params: list_params_hash(),
            token: token.map(str::to_string),
            full_at: full_day.map(|d| at(d).to_rfc3339()),
            ..Cursor::default()
        }
    }

    #[test]
    fn a_full_sync_is_owed_for_each_reason_in_the_spec() {
        let now = at(20);
        // Nothing yet, or a listing that ended early and stored no token.
        assert_eq!(
            Cursor::empty().full_reason(now, false),
            Some(FullReason::NoToken)
        );
        assert_eq!(
            cursor(None, Some(19)).full_reason(now, false),
            Some(FullReason::NoToken)
        );
        // A token made with other parameters.
        let mut other = cursor(Some("t"), Some(19));
        other.params = "something else".into();
        assert_eq!(
            other.full_reason(now, false),
            Some(FullReason::ParamsChanged)
        );
        // Before day 6 nothing is owed; at day 6 it is.
        assert_eq!(cursor(Some("t"), Some(15)).full_reason(now, false), None);
        assert_eq!(
            cursor(Some("t"), Some(14)).full_reason(now, false),
            Some(FullReason::Aged)
        );
        // A token with no recorded full sync is treated as aged, never trusted.
        assert_eq!(
            cursor(Some("t"), None).full_reason(now, false),
            Some(FullReason::Aged)
        );
        // The user's ask wins over a healthy cursor.
        assert_eq!(
            cursor(Some("t"), Some(19)).full_reason(now, true),
            Some(FullReason::Requested)
        );
    }

    #[test]
    fn the_token_is_usable_until_day_seven_even_when_a_full_sync_is_due() {
        let now = at(20);
        // Day 6.5: a full sync is due, but the token still works (a 429 on the full sync falls back).
        let aged = cursor(Some("t"), Some(14));
        assert!(aged.token_usable(now));
        // Day 8: it is gone.
        assert!(!cursor(Some("t"), Some(12)).token_usable(now));
        assert!(!cursor(None, Some(19)).token_usable(now));
    }

    #[test]
    fn a_damaged_or_foreign_cursor_reads_as_empty() {
        let (_dir, conn) = crate::contacts_sync::test_support::store();
        contacts_accounts::upsert_source(&conn, "me@example.com").unwrap();
        for bad in ["not json", "{\"v\":99,\"token\":\"x\"}", "[]"] {
            conn.execute("UPDATE connector_sources SET cursor = ?1", params![bad])
                .unwrap();
            let read = load(&conn, Acct::google("me@example.com")).unwrap();
            assert!(read.token.is_none(), "{bad}");
        }
    }

    #[test]
    fn a_stored_cursor_reads_back() {
        let (_dir, conn) = crate::contacts_sync::test_support::store();
        contacts_accounts::upsert_source(&conn, "me@example.com").unwrap();
        let mut c = Cursor::empty();
        c.token = Some("tok".into());
        c.full_at = Some(at(3).to_rfc3339());
        c.groups_token = Some("g".into());
        store(&conn, Acct::google("me@example.com"), &c).unwrap();
        assert!(load(&conn, Acct::google("me@example.com")).unwrap() == c);
        // A stopped account has no row: storing is a no-op, not an error.
        store(&conn, Acct::google("gone@example.com"), &c).unwrap();
    }
}
