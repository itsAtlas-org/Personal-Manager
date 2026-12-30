// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Calendar editing, per Apple account: the switch of [`crate::calendar_editing`] where there is no
//! permission to ask for. An app-specific password opens the calendar whole, to read and to change, so
//! the user's choice is the only gate: linking an account stores none, and nothing else turns it on.

use std::collections::BTreeMap;

use rusqlite::Connection;

use crate::calendar_editing::{self, Choice, EditingStatus};
use crate::error::Result;

/// `settings` key: `{ "<apple id>": "on" | "paused" }`, as [`calendar_editing::SETTINGS_KEY`].
pub const SETTINGS_KEY: &str = "icloud_calendar_editing";

pub fn choices(conn: &Connection) -> Result<BTreeMap<String, Choice>> {
    calendar_editing::read_account_map(conn, SETTINGS_KEY)
}

pub fn choice(conn: &Connection, apple_id: &str) -> Result<Option<Choice>> {
    Ok(calendar_editing::lookup(&choices(conn)?, apple_id))
}

/// Store (or with `None`, clear) one account's choice.
pub fn set_choice(conn: &Connection, apple_id: &str, choice: Option<Choice>) -> Result<()> {
    calendar_editing::write_account_entry(conn, SETTINGS_KEY, apple_id, choice)
}

pub fn status(choice: Option<Choice>) -> EditingStatus {
    match choice {
        None => EditingStatus::Off,
        Some(Choice::On) => EditingStatus::On,
        Some(Choice::Paused) => EditingStatus::Paused,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    #[test]
    fn editing_is_the_users_choice_alone() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let me = "Me@Example.com";
        assert_eq!(status(choice(&conn, me).unwrap()), EditingStatus::Off);
        set_choice(&conn, me, Some(Choice::On)).unwrap();
        assert_eq!(
            status(choice(&conn, "me@example.com").unwrap()),
            EditingStatus::On
        );
        // The same address at Google is another account.
        assert_eq!(calendar_editing::choice(&conn, me).unwrap(), None);
        set_choice(&conn, me, Some(Choice::Paused)).unwrap();
        assert_eq!(status(choice(&conn, me).unwrap()), EditingStatus::Paused);
        set_choice(&conn, me, None).unwrap();
        assert_eq!(status(choice(&conn, me).unwrap()), EditingStatus::Off);
    }
}
