// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The schedule's reading of documents for the assistant, before the day's plan is made: what the user's
//! other AI apps are doing ([`super::work_log`]), and what was added to the documents the user watches
//! ([`super::watch`]). Only while the assistant is on and no sync runs.

use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::connectors::read_if_changed;
use super::reader::stored_body;
use crate::assistant::source::Reading;
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::AppState;

/// The longest one document may take. The plan and the briefing wait for this.
const LONGEST: Duration = Duration::from_secs(60);

/// A document as it is now: PM's own copy where it has one, else read at its source, unless that still has
/// the version `seen`. Holds nothing while it waits for the network.
pub(super) async fn read_document(
    app: &AppHandle,
    document: i64,
    stored: bool,
    seen: Option<&str>,
) -> Result<Reading> {
    if stored {
        let app = app.clone();
        let text = spawn_blocking_result("the document", move || {
            stored_body(&app.state::<AppState>(), document)
        })
        .await?;
        return Ok(Reading::Text {
            text,
            version: None,
        });
    }
    tokio::time::timeout(LONGEST, read_if_changed(app, document, seen))
        .await
        .unwrap_or_else(|_| Err(Error::Other("The source took too long to answer.".into())))
}

/// Whether the schedule may read now. A locked vault may not, and is no news.
fn may_read(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    if state.sync_active() || state.rebuild_running() {
        return false;
    }
    let on = || -> Result<bool> {
        let device = crate::location::commands::this_device(app)?;
        let conn = state.conn()?;
        Ok(Switches::read(&conn, &device)?.on)
    };
    on().unwrap_or(false)
}

pub(crate) async fn read_sources_if_due(app: &AppHandle) {
    if !may_read(app) {
        return;
    }
    let state = app.state::<AppState>();
    let run = async {
        if let Err(e) = super::work_log::read_if_due(app).await {
            eprintln!("the other apps' work was not read: {e}");
        }
        if let Err(e) = super::watch::read_what_is_due(app).await {
            eprintln!("the watched documents were not read: {e}");
        }
    };
    state.in_one_vault(run).await;
}
