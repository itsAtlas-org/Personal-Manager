// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The safety check in Settings ([`crate::guard::checkup`]): gathers what it is about from the computer, the
//! store and the keychain. It changes nothing and sends nothing.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::backup::schedule::{LAST_BACKUP_AT_KEY, SAVED_BACKUP_AT_KEY};
use crate::error::Result;
use crate::guard::checkup::{self, Facts, Line, Lock, Mark, Seen};
use crate::guard::disk;
use crate::mods::devmode;
use crate::mods::mcp::{clients, device};
use crate::{
    applock, autolock, blocking, db, direct_providers, linked, secrets, settings, AppState,
};

/// An account PM is signed in to, with what it reads there.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SignIn {
    /// As `connector_sources` has them: `google`, `microsoft`, `icloud`, `mail_server`.
    provider: String,
    account: String,
    services: Vec<String>,
}

#[derive(Serialize)]
pub struct SafetyCheck {
    lines: Vec<Line>,
    sign_ins: Vec<SignIn>,
}

/// Look at all of it now.
#[tauri::command]
pub async fn safety_check(app: AppHandle) -> Result<SafetyCheck> {
    blocking::spawn_blocking_result("safety check", move || look(&app)).await
}

/// "That's fine for me" to a line, or taking it back.
#[tauri::command(async)]
pub fn safety_answer(state: State<'_, AppState>, mark: Mark, fine: bool) -> Result<()> {
    checkup::answer(&*state.conn()?, mark, fine)
}

fn look(app: &AppHandle) -> Result<SafetyCheck> {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    // What asks the system comes first, as it takes longest and needs no store.
    let can_ask = applock::available();
    let needs_setup = !can_ask && applock::why_not() == Some(applock::WhyNot::NeedsSetup);
    let folder = super::backup_folder::chosen(app, &state)?;
    let here = state.active_vault_place().and_then(|(vault, root)| {
        let data_dir = crate::paths::data_dir(app).ok()?;
        devmode::Here::open(&data_dir, &vault, &root).ok()
    });
    let disk = state
        .active_vault_place()
        .map_or(disk::Disk::Unknown, |(_, root)| disk::of(&root));
    // The keychain can take a moment too, and is never asked with the store in hand.
    let held: Vec<_> = direct_providers::PROVIDERS
        .iter()
        .filter(|p| matches!((p.get_key)(), Ok(Some(_))))
        .collect();
    let brave = super::web_search::has_a_key();
    let files_encrypted = state.markdown_io_to_read()?.1.encryption_on();

    let conn = state.conn()?;
    if state.store_epoch() != epoch {
        return Err(crate::error::Error::Other(
            "The vault this belongs to was closed in the meantime.".into(),
        ));
    }
    let lock = if settings::app_lock_wanted(&conn)? && can_ask {
        let rules = autolock::Rules::read(&conn)?;
        Lock::On {
            by_itself: rules.after_minutes > 0 || rules.with_computer,
        }
    } else if can_ask || needs_setup {
        Lock::Off
    } else {
        Lock::Unavailable
    };
    let last_backup = [LAST_BACKUP_AT_KEY, SAVED_BACKUP_AT_KEY]
        .into_iter()
        .filter_map(|key| db::get_setting_time(&conn, key))
        .chain(
            folder
                .and_then(|folder| folder.last_backup_at)
                .map(|at| at.0),
        )
        .max();
    let mut idle_keys = Vec::new();
    for provider in held {
        if !direct_providers::opted_in(&conn, provider.provider)? {
            idle_keys.push(provider.name);
        }
    }
    if brave && !super::web_search::web_switches(&conn, None)?.0 {
        idle_keys.push("Brave Search");
    }
    let facts = Facts {
        disk,
        files_encrypted,
        lock,
        last_backup,
        apps: here
            .as_ref()
            .map_or_else(Vec::new, |here| apps(&conn, here)),
        devices: devices(&conn)?,
        idle_keys,
        developer_mode: match &here {
            Some(here) => devmode::is_on(&conn, here)?,
            None => false,
        },
    };
    let mut lines = checkup::judge(&facts, chrono::Utc::now());
    checkup::with_answers(&conn, &mut lines)?;
    Ok(SafetyCheck {
        lines,
        sign_ins: sign_ins(&conn)?,
    })
}

/// The apps that can read PM on this computer now.
fn apps(conn: &Connection, here: &devmode::Here) -> Vec<Seen> {
    if !device::device_state(here).on {
        return Vec::new();
    }
    clients::list(conn, here)
        .into_iter()
        .filter(|app| app.paired)
        .map(|app| Seen {
            id: app.id.to_string(),
            name: app.name,
            last: app.last_used_at.unwrap_or(app.created_at),
        })
        .collect()
}

fn devices(conn: &Connection) -> Result<Vec<Seen>> {
    Ok(linked::keep::rows(conn)?
        .into_iter()
        .filter(|row| row.kept.is_on())
        .map(|row| Seen {
            id: row.link,
            name: row.name,
            last: row.met_at.unwrap_or(row.paired_at),
        })
        .collect())
}

/// The accounts with a sign-in of their own in the keychain. A calendar behind a link and a folder have none.
fn sign_ins(conn: &Connection) -> Result<Vec<SignIn>> {
    let mut found: BTreeMap<(String, String), BTreeSet<String>> = BTreeMap::new();
    let mut read = conn.prepare(
        "SELECT provider, service, account_email FROM connector_sources \
         WHERE account_email IS NOT NULL AND account_email <> ''",
    )?;
    let rows = read.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        let (provider, service, account) = row?;
        if secrets::token_key_for(&provider, &service, &account).is_some() {
            found
                .entry((provider, account.to_lowercase()))
                .or_default()
                .insert(service);
        }
    }
    Ok(found
        .into_iter()
        .map(|((provider, account), services)| SignIn {
            provider,
            account,
            services: services.into_iter().collect(),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_account_is_listed_once_with_what_pm_reads_there() {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), &"ab".repeat(32)).unwrap();
        for (id, provider, service, account) in [
            ("a", "google", "drive", Some("mia@example.com")),
            ("b", "google", "mail", Some("Mia@example.com")),
            ("c", "microsoft", "calendar", Some("mia@example.org")),
            ("d", "local", "folder", None),
            ("e", "apple", "calendar", Some("a link")),
        ] {
            conn.execute(
                "INSERT INTO connector_sources (id, provider, service, label, account_email) \
                 VALUES (?1, ?2, ?3, 'x', ?4)",
                rusqlite::params![id, provider, service, account],
            )
            .unwrap();
        }
        assert_eq!(
            sign_ins(&conn).unwrap(),
            [
                SignIn {
                    provider: "google".into(),
                    account: "mia@example.com".into(),
                    services: vec!["drive".into(), "mail".into()],
                },
                SignIn {
                    provider: "microsoft".into(),
                    account: "mia@example.org".into(),
                    services: vec!["calendar".into()],
                },
            ]
        );
    }
}
