// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Google Health accounts a person linked, and when PM reads them: soon after a vault is opened, every
//! fifteen minutes with the calendars (`crate::connector_schedule`), and when the person asks.
//!
//! An account is a row of `connector_sources`, as every other account is, so that taking PM's access back
//! and "Remove PM data" find it. What was read of it is [`super::store`]'s, under [`Source::google`].
//!
//! One pass at a time for an account. No store guard is held while Google answers, and nothing is written
//! once the vault has changed or the account has been taken out.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager};

use super::google::{self, Google, Parts, Progress, Trouble, SERVICE};
use super::store::{self, Source};
use super::Batch;
use crate::contacts_accounts::key_of;
use crate::error::{Error, Result};
use crate::AppState;

const PROVIDER: &str = "google";
/// The id prefix of an account's row: `googlehealth:<address>`. A one-way door, like the others'.
const ID_PREFIX: &str = "googlehealth:";
/// Told to the main window when something was read, or a pass began or ended.
pub const CHANGED: &str = "health-changed";

pub fn source_id(email: &str) -> String {
    format!("{ID_PREFIX}{}", key_of(email))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Account {
    pub email: String,
    pub progress: Progress,
    /// The sign-in was refused: nothing is asked until it is reconnected.
    pub refused: bool,
    pub last_synced_at: Option<String>,
}

pub fn accounts(conn: &Connection) -> Result<Vec<Account>> {
    let mut stmt = conn.prepare(
        "SELECT account_email, cursor, state, last_synced_at FROM connector_sources \
          WHERE provider = ?1 AND service = ?2 AND account_email IS NOT NULL ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map([PROVIDER, SERVICE], |r| {
        Ok(Account {
            email: r.get(0)?,
            progress: r
                .get::<_, Option<String>>(1)?
                .and_then(|c| serde_json::from_str(&c).ok())
                .unwrap_or_default(),
            refused: r.get::<_, String>(2)? == "unreachable",
            last_synced_at: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

fn cursor(progress: &Progress) -> Result<String> {
    serde_json::to_string(progress).map_err(|e| Error::Other(e.to_string()))
}

/// Link an account, or link it anew. PM starts from the beginning when it may read something it couldn't
/// before; what is here is kept and only brought up to date.
pub fn link(conn: &Connection, email: &str, parts: Parts) -> Result<()> {
    let id = source_id(email);
    let held: Option<Progress> = conn
        .query_row(
            "SELECT cursor FROM connector_sources WHERE id = ?1",
            [&id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten()
        .and_then(|c| serde_json::from_str(&c).ok());
    let more = |now: bool, then: bool| now && !then;
    let progress = match held {
        Some(p)
            if !more(parts.activity, p.parts.activity)
                && !more(parts.sleep, p.parts.sleep)
                && !more(parts.body, p.parts.body) =>
        {
            Progress { parts, ..p }
        }
        _ => Progress {
            parts,
            ..Progress::default()
        },
    };
    conn.execute(
        "INSERT INTO connector_sources(id, provider, service, label, account_email, cursor) \
         VALUES (?1, ?2, ?3, ?4, ?4, ?5) \
         ON CONFLICT(id) DO UPDATE SET cursor = excluded.cursor, state = 'ok'",
        params![id, PROVIDER, SERVICE, key_of(email), cursor(&progress)?],
    )?;
    Ok(())
}

/// The account's row and everything PM read of it.
pub fn unlink(conn: &Connection, email: &str) -> Result<()> {
    store::forget(conn, &Source::google(&key_of(email)))?;
    conn.execute(
        "DELETE FROM connector_sources WHERE id = ?1",
        [source_id(email)],
    )?;
    Ok(())
}

/// One stretch and the place PM reached, together or not at all. False when the account is gone.
fn keep(conn: &Connection, email: &str, batch: &Batch, at: &Progress) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let rows = tx.execute(
        "UPDATE connector_sources SET cursor = ?2 WHERE id = ?1",
        params![source_id(email), cursor(at)?],
    )?;
    if rows == 0 {
        return Ok(false);
    }
    store::take_in(
        &tx,
        &Source::google(&key_of(email)),
        batch,
        Utc::now().timestamp(),
    )?;
    tx.commit()?;
    Ok(true)
}

/// What PM remembers of the accounts while it runs.
#[derive(Default)]
pub struct Runtime {
    reading: Mutex<HashSet<String>>,
    trouble: Mutex<HashMap<String, Trouble>>,
}

struct Claim<'a>(&'a Runtime, String);

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        if let Ok(mut reading) = self.0.reading.lock() {
            reading.remove(&self.1);
        }
    }
}

impl Runtime {
    fn claim(&self, email: &str) -> Option<Claim<'_>> {
        let mut reading = self.reading.lock().ok()?;
        reading
            .insert(email.to_string())
            .then(|| Claim(self, email.to_string()))
    }

    pub fn is_reading(&self, email: &str) -> bool {
        self.reading.lock().is_ok_and(|r| r.contains(email))
    }

    pub fn trouble(&self, email: &str) -> Option<Trouble> {
        self.trouble.lock().ok()?.get(email).copied()
    }

    pub fn forget(&self, email: &str) {
        self.came_to(email, None);
    }

    fn came_to(&self, email: &str, trouble: Option<Trouble>) {
        if let Ok(mut all) = self.trouble.lock() {
            match trouble {
                Some(t) => all.insert(email.to_string(), t),
                None => all.remove(email),
            };
        }
    }
}

pub fn announce(app: &AppHandle) {
    let _ = app.emit_to("main", CHANGED, ());
    crate::mods::api::events::app_health_changed(app);
}

/// Read every account, or `only` one. Best effort: what stopped a pass is said by the account it is about.
pub async fn read(app: &AppHandle, only: Option<&str>) {
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let Ok(accounts) = state.conn().and_then(|conn| accounts(&conn)) else {
        return;
    };
    for account in accounts {
        if account.refused || only.is_some_and(|only| key_of(only) != account.email) {
            continue;
        }
        read_one(app, epoch, account).await;
    }
}

async fn read_one(app: &AppHandle, epoch: u64, account: Account) {
    let state = app.state::<AppState>();
    let email = account.email;
    let Some(claim) = state.health.claim(&email) else {
        return;
    };
    announce(app);
    let ask = Google {
        token_key: google::token_key(&email),
    };
    let today = chrono::Local::now().date_naive();
    let done = google::read(&ask, account.progress, today, |batch, at| {
        let conn = state.conn().map_err(|_| Trouble::StoreChanged)?;
        if state.store_epoch() != epoch || !matches!(keep(&conn, &email, batch, at), Ok(true)) {
            return Err(Trouble::StoreChanged);
        }
        drop(conn);
        announce(app);
        Ok(())
    })
    .await;
    if state.store_epoch() == epoch {
        if let Ok(conn) = state.conn() {
            let _ = match done {
                Ok(()) => conn.execute(
                    "UPDATE connector_sources SET state = 'ok', \
                        last_synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?1",
                    [source_id(&email)],
                ),
                Err(Trouble::SignedOut) => conn.execute(
                    "UPDATE connector_sources SET state = 'unreachable' WHERE id = ?1",
                    [source_id(&email)],
                ),
                Err(_) => Ok(0),
            };
        }
        state.health.came_to(&email, done.err());
    }
    drop(claim);
    announce(app);
}

/// [`read`] in the background.
pub fn start(app: &AppHandle, only: Option<String>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { read(&app, only.as_deref()).await });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::health::store_testing::{day, empty_store, run};
    use crate::health::{DayFigure, Figure};

    const ALL: Parts = Parts {
        activity: true,
        sleep: true,
        body: true,
    };

    #[test]
    fn linking_again_keeps_the_place_unless_there_is_more_to_read() {
        let (_dir, conn) = empty_store();
        let less = Parts {
            sleep: false,
            ..ALL
        };
        link(&conn, "Mia@Example.org", less).unwrap();
        let at = Progress {
            parts: less,
            until: Some(day("2026-03-02")),
            back_to: Some(day("2025-01-01")),
            ..Progress::default()
        };
        assert!(keep(&conn, "mia@example.org", &Batch::default(), &at).unwrap());
        link(&conn, "mia@example.org", less).unwrap();
        assert_eq!(accounts(&conn).unwrap()[0].progress, at);
        link(&conn, "mia@example.org", ALL).unwrap();
        let all = accounts(&conn).unwrap();
        assert_eq!((all.len(), all[0].email.as_str()), (1, "mia@example.org"));
        let fresh = Progress {
            parts: ALL,
            ..Progress::default()
        };
        assert_eq!(all[0].progress, fresh, "the sleep of all the years is new");
    }

    #[test]
    fn an_account_that_is_taken_out_leaves_nothing_and_takes_nothing_more() {
        let (_dir, conn) = empty_store();
        link(&conn, "mia@example.org", ALL).unwrap();
        let batch = Batch {
            records: vec![run("1", "2026-03-01T08:00:00Z", 30)],
            days: vec![DayFigure {
                day: day("2026-03-01"),
                figure: Figure::Steps,
                value: Some(8_000.0),
            }],
            ..Batch::default()
        };
        assert!(keep(&conn, "mia@example.org", &batch, &Progress::default()).unwrap());
        assert!(!store::is_empty(&conn).unwrap());
        unlink(&conn, "mia@example.org").unwrap();
        assert!(store::is_empty(&conn).unwrap());
        assert!(accounts(&conn).unwrap().is_empty());
        // A pass that was still reading.
        assert!(!keep(&conn, "mia@example.org", &batch, &Progress::default()).unwrap());
        assert!(store::is_empty(&conn).unwrap());
    }

    #[test]
    fn one_pass_at_a_time_for_an_account() {
        let runtime = Runtime::default();
        let first = runtime.claim("mia@example.org");
        assert!(first.is_some() && runtime.claim("mia@example.org").is_none());
        assert!(runtime.claim("sam@example.org").is_some());
        drop(first);
        assert!(!runtime.is_reading("mia@example.org"));
    }
}
