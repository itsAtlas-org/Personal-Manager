// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which lines were on top of Focus and which the person doesn't want there (#1514): the only code that touches
//! `focus_shown`. For PM's own lines (`assistant::pick`) as for the mods' (`mods::focus::strip`).
//!
//! **A line is known by its web address, or by its words where it has none**, so the same thing from two places
//! is one, and stays one when it is moved or read again. The table has a hash of that and no words.

use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use crate::error::Result;

/// How long a row that hides nothing is kept, in days. Longer than anyone asks about.
const KEPT_DAYS: u32 = 120;

/// The name of a line in the table.
pub fn key_of(link: Option<&str>, text: &str) -> String {
    let of = match link {
        Some(link) => format!("link\n{}", link.trim_end_matches('/')),
        None => {
            let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
            format!("words\n{}", words.to_lowercase())
        }
    };
    hex::encode(Sha256::digest(of))[..32].to_owned()
}

pub fn is_key(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// How long a line stays away.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Away {
    /// Until this day (`YYYY-MM-DD`).
    Until(chrono::NaiveDate),
    ForGood,
}

/// Note that the line was shown on `day`.
pub fn note(conn: &Connection, key: &str, day: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO focus_shown(key, shown_on) VALUES (?1, ?2) \
             ON CONFLICT(key) DO UPDATE SET shown_on = excluded.shown_on",
        params![key, day],
    )?;
    conn.execute(
        "DELETE FROM focus_shown WHERE never = 0 AND coalesce(shown_on, '') < ?1 \
            AND coalesce(again_on, '') < ?1",
        [days_before(day, KEPT_DAYS)],
    )?;
    Ok(())
}

/// Take a [`note`] back.
pub fn take_back(conn: &Connection, key: &str) -> Result<()> {
    conn.execute(
        "UPDATE focus_shown SET shown_on = NULL WHERE key = ?1",
        [key],
    )?;
    Ok(())
}

pub fn hide(conn: &Connection, key: &str, away: Away) -> Result<()> {
    let (again_on, never) = match away {
        Away::Until(day) => (Some(day.to_string()), false),
        Away::ForGood => (None, true),
    };
    conn.execute(
        "INSERT INTO focus_shown(key, again_on, never) VALUES (?1, ?2, ?3) \
             ON CONFLICT(key) DO UPDATE SET again_on = excluded.again_on, never = excluded.never",
        params![key, again_on, never],
    )?;
    Ok(())
}

/// Take a [`hide`] back.
pub fn unhide(conn: &Connection, key: &str) -> Result<()> {
    conn.execute(
        "UPDATE focus_shown SET again_on = NULL, never = 0 WHERE key = ?1",
        [key],
    )?;
    Ok(())
}

/// Whether the person sent the line away and it isn't back on `day`.
pub fn is_hidden(conn: &Connection, key: &str, day: &str) -> Result<bool> {
    let mut stmt = conn.prepare_cached(
        "SELECT never OR coalesce(again_on, '') > ?2 FROM focus_shown WHERE key = ?1",
    )?;
    let found = stmt.query_row([key, day], |r| r.get(0)).optional()?;
    Ok(found.unwrap_or(false))
}

/// Whether it was shown in the `days` before `day`, or is hidden.
pub fn is_spent(conn: &Connection, key: &str, day: &str, days: u32) -> Result<bool> {
    let mut stmt = conn.prepare_cached(
        "SELECT never OR coalesce(again_on, '') > ?2 OR coalesce(shown_on, '') > ?3 \
           FROM focus_shown WHERE key = ?1",
    )?;
    let since = days_before(day, days);
    let found = stmt
        .query_row([key, day, &since], |r| r.get(0))
        .optional()?;
    Ok(found.unwrap_or(false))
}

fn days_before(day: &str, days: u32) -> String {
    day.parse::<chrono::NaiveDate>()
        .ok()
        .and_then(|day| day.checked_sub_days(chrono::Days::new(days.into())))
        .map_or_else(String::new, |day| day.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
        (dir, conn)
    }

    #[test]
    fn a_line_is_known_by_its_address_or_its_words() {
        let link = Some("https://example.org/a");
        assert_eq!(
            key_of(link, "One"),
            key_of(Some("https://example.org/a/"), "Two")
        );
        assert_eq!(key_of(None, "Begin  now"), key_of(None, "begin now"));
        assert_ne!(key_of(None, "Begin now"), key_of(link, "Begin now"));
        assert!(is_key(&key_of(link, "")) && !is_key("' OR 1") && !is_key(""));
    }

    #[test]
    fn later_ends_by_itself_and_never_does_not() {
        let (_d, conn) = store();
        let key = key_of(None, "Begin now");
        assert!(!is_hidden(&conn, &key, "2026-12-30").unwrap());
        hide(&conn, &key, Away::Until("2027-01-06".parse().unwrap())).unwrap();
        assert!(is_hidden(&conn, &key, "2027-01-05").unwrap());
        assert!(!is_hidden(&conn, &key, "2027-01-06").unwrap());
        hide(&conn, &key, Away::ForGood).unwrap();
        assert!(is_hidden(&conn, &key, "2031-01-01").unwrap());
        unhide(&conn, &key).unwrap();
        assert!(!is_hidden(&conn, &key, "2026-12-30").unwrap());
    }

    #[test]
    fn what_was_shown_rests_for_a_while_and_is_then_forgotten() {
        let (_d, conn) = store();
        let (one, two) = (key_of(None, "one"), key_of(None, "two"));
        note(&conn, &one, "2026-12-01").unwrap();
        assert!(is_spent(&conn, &one, "2026-12-30", 30).unwrap());
        assert!(!is_spent(&conn, &one, "2026-12-31", 30).unwrap());
        assert!(!is_hidden(&conn, &one, "2026-12-02").unwrap());
        hide(&conn, &two, Away::ForGood).unwrap();
        note(&conn, "x", "2027-12-01").unwrap();
        let left: i64 = conn
            .query_row("SELECT count(*) FROM focus_shown", [], |r| r.get(0))
            .unwrap();
        // The one that hides for good stays.
        assert_eq!(left, 2);
        assert!(is_hidden(&conn, &two, "2027-12-01").unwrap());
    }
}
