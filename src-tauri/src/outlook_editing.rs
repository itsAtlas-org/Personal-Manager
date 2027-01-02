// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Calendar editing, per Outlook account: the switch of [`crate::calendar_editing`], with
//! Microsoft's permission in place of Google's. Its rules are that module's: the user's choice is the
//! gate, the permission alone never turns editing on, and connecting an account asks to read only.
//!
//! Kept under a key of its own, since one address can be both a Google and a Microsoft account.

use std::collections::BTreeMap;

use rusqlite::Connection;

use crate::calendar_editing::{self, Choice, EditingStatus};
use crate::error::Result;
use crate::microsoft;

/// `settings` key: `{ "<lowercased account email>": "on" | "paused" }`, as
/// [`calendar_editing::SETTINGS_KEY`].
pub const SETTINGS_KEY: &str = "outlook_calendar_editing";

pub fn choices(conn: &Connection) -> Result<BTreeMap<String, Choice>> {
    calendar_editing::read_account_map(conn, SETTINGS_KEY)
}

pub fn choice(conn: &Connection, email: &str) -> Result<Option<Choice>> {
    Ok(calendar_editing::lookup(&choices(conn)?, email))
}

/// Store (or with `None`, clear) one account's choice.
pub fn set_choice(conn: &Connection, email: &str, choice: Option<Choice>) -> Result<()> {
    calendar_editing::write_account_entry(conn, SETTINGS_KEY, email, choice)
}

/// Forget every account's choice (the Microsoft sign-in was cleared, so every account went).
pub fn clear_all(conn: &Connection) -> Result<()> {
    crate::db::delete_setting(conn, SETTINGS_KEY)
}

/// An account's status from the stored choice and its calendar token's granted scopes.
pub fn status(choice: Option<Choice>, token_scope: Option<&str>) -> EditingStatus {
    match choice {
        None => EditingStatus::Off,
        Some(Choice::Paused) => EditingStatus::Paused,
        Some(Choice::On) if token_scope.is_some_and(can_write) => EditingStatus::On,
        Some(Choice::On) => EditingStatus::NeedsConsent,
    }
}

/// [`status`] with the token read from the keychain, so called with no DB lock held.
pub fn status_of(choice: Option<Choice>, token_key: &str) -> EditingStatus {
    let scope = choice
        .and_then(|_| microsoft::token_scope(token_key).ok())
        .flatten();
    status(choice, scope.as_deref())
}

/// Whether a sign-in granted what editing needs. Microsoft's screen has no boxes to untick, but a
/// work account's administrator can hold a permission back.
pub fn can_write(granted: &str) -> bool {
    microsoft::scope_grants(granted, microsoft::CALENDAR_WRITE_PERMISSION)
}

/// Whether a sign-in lets PM change the calendars others share with the account too.
pub fn can_write_shared(granted: &str) -> bool {
    microsoft::scope_grants(granted, microsoft::CALENDAR_SHARED_PERMISSION)
}

/// Whether the account that signed in is the one editing is being turned on for.
pub fn same_account(expected: &str, signed_in_as: &str) -> bool {
    calendar_editing::account_key(expected) == calendar_editing::account_key(signed_in_as)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    #[test]
    fn editing_is_on_only_when_chosen_and_granted() {
        use EditingStatus::*;
        let edit = microsoft::CALENDAR_EDIT_SCOPE;
        let read = microsoft::CALENDAR_SCOPE;
        for (choice, scope, want) in [
            (None, Some(edit), Off),
            (None, None, Off),
            (Some(Choice::On), Some(edit), On),
            (Some(Choice::On), Some(read), NeedsConsent),
            (Some(Choice::On), None, NeedsConsent),
            (Some(Choice::Paused), Some(edit), Paused),
            (Some(Choice::Paused), None, Paused),
        ] {
            assert_eq!(status(choice, scope), want, "{choice:?} {scope:?}");
        }
    }

    /// The same address at Google and at Microsoft is two accounts with two switches.
    #[test]
    fn an_outlook_choice_never_touches_googles() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let me = "Me@Example.com";
        set_choice(&conn, me, Some(Choice::On)).unwrap();
        assert_eq!(choice(&conn, "me@example.com").unwrap(), Some(Choice::On));
        assert_eq!(calendar_editing::choice(&conn, me).unwrap(), None);
        calendar_editing::set_choice(&conn, me, Some(Choice::Paused)).unwrap();
        clear_all(&conn).unwrap();
        assert_eq!(choice(&conn, me).unwrap(), None);
        assert_eq!(
            calendar_editing::choice(&conn, me).unwrap(),
            Some(Choice::Paused)
        );
    }

    #[test]
    fn only_the_same_account_turns_editing_on() {
        assert!(same_account("me@example.com", " Me@Example.com "));
        assert!(!same_account("me@example.com", "other@example.com"));
    }
}
