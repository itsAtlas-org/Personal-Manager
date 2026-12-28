// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An account whose sending PM has paused by itself: iCloud took a change and lost something else of the card
//! (a photo, say), which PM can't put back. One contact has lost it by then, and no other should. The user is
//! told whose it was for as long as sending stays paused, and turning it on again is theirs to do.

use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;

use crate::calendar_editing::Choice;
use crate::contacts_accounts::{self, Acct};
use crate::db;
use crate::error::Result;
use crate::people::PROVIDER_ICLOUD;

/// `settings` key: by address, the person whose card it was and what it lost, in fixed words.
const KEY: &str = "icloud_sending_stopped";

fn all(conn: &Connection) -> Result<BTreeMap<String, (i64, String)>> {
    Ok(db::get_setting(conn, KEY)?
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default())
}

/// Pause the account's sending because `person`'s card lost `what`.
pub(super) fn stop(conn: &Connection, acct: Acct, person: i64, what: &str) -> Result<()> {
    // Paused by the user since the write went, it still has to be told before it is turned on again.
    if contacts_accounts::writing_choice_for(conn, acct)?.is_none() {
        return Ok(());
    }
    let mut noted = all(conn)?;
    noted.insert(acct.email.to_string(), (person, what.to_string()));
    db::set_setting(conn, KEY, &json!(noted).to_string())?;
    contacts_accounts::set_writing_choice_for(conn, acct, Some(Choice::Paused))
}

/// The user has turned sending on again, or let the account go. (Google's never stops this way, and an
/// Apple ID can be a Google address.)
pub fn forget(conn: &Connection, acct: Acct) -> Result<()> {
    if acct.provider != PROVIDER_ICLOUD {
        return Ok(());
    }
    let mut noted = all(conn)?;
    match noted.remove(acct.email) {
        None => Ok(()),
        Some(_) if noted.is_empty() => db::delete_setting(conn, KEY),
        Some(_) => db::set_setting(conn, KEY, &json!(noted).to_string()),
    }
}

/// What the account says of it while its sending is paused.
pub(super) fn sentence(conn: &Connection, acct: Acct) -> Result<Option<String>> {
    if acct.provider != PROVIDER_ICLOUD
        || contacts_accounts::writing_choice_for(conn, acct)? != Some(Choice::Paused)
    {
        return Ok(None);
    }
    let Some((person, what)) = all(conn)?.remove(acct.email) else {
        return Ok(None);
    };
    let name: Option<String> = conn
        .query_row(
            "SELECT display_name FROM people WHERE id = ?1",
            params![person],
            |r| r.get(0),
        )
        .optional()?;
    let who = name.unwrap_or_else(|| "a contact".into());
    Ok(Some(format!(
        "Since PM last changed {who} in iCloud, {what} is missing there. PM has stopped sending changes to \
         iCloud in case more is lost. Look at them on your iPhone. If you took it off yourself, turn \
         sending on again."
    )))
}

#[cfg(test)]
mod tests {
    use super::super::test_support::store;
    use super::*;

    #[test]
    fn a_pause_of_pms_own_is_told_until_the_choice_is_made_again() {
        let (_dir, conn) = store();
        let apple = Acct::new(PROVIDER_ICLOUD, "me@example.com");
        let google = Acct::google("me@example.com");
        for next in [Some(Choice::On), None] {
            // Not of an account that sends nothing.
            stop(&conn, apple, 7, "a photo").unwrap();
            assert_eq!(db::get_setting(&conn, KEY).unwrap(), None);
            // (Paused by the user since, it is told all the same.)
            let before = next.unwrap_or(Choice::Paused);
            contacts_accounts::set_writing_choice_for(&conn, apple, Some(before)).unwrap();
            stop(&conn, apple, 7, "a photo").unwrap();
            // (Nobody by that number: they have gone from PM since.)
            let said = sentence(&conn, apple).unwrap().unwrap();
            assert!(
                said.contains("a contact in iCloud, a photo is missing"),
                "{said}"
            );
            // The Google account at that address is another account.
            contacts_accounts::set_writing_choice_for(&conn, google, Some(Choice::On)).unwrap();
            contacts_accounts::set_writing_choice_for(&conn, google, Some(Choice::Paused)).unwrap();
            assert_eq!(sentence(&conn, google).unwrap(), None);
            // Pausing what is paused says nothing new.
            contacts_accounts::set_writing_choice_for(&conn, apple, Some(Choice::Paused)).unwrap();
            assert_eq!(sentence(&conn, apple).unwrap(), Some(said));
            contacts_accounts::set_writing_choice_for(&conn, apple, next).unwrap();
            assert_eq!(sentence(&conn, apple).unwrap(), None);
            assert_eq!(db::get_setting(&conn, KEY).unwrap(), None);
            contacts_accounts::set_writing_choice_for(&conn, apple, None).unwrap();
        }
    }
}
