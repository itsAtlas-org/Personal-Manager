// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which of a mail's sites are written to be taken for another: a thin command over [`crate::lookalike`]. As
//! with every mail command, only PM's main window and the vault's owner. Nothing leaves the computer, and
//! no site is named in an error or a log (INVARIANTS.md I-47).
//!
//! All that PM shows of it comes from this one answer, in the mail, under it and in a link's menu: where it is
//! empty, there is no warning. So a switch for it belongs here and nowhere else.

use std::collections::BTreeMap;

use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::lookalike::looks_like;
use crate::AppState;

use super::mail::require_own_mail;

/// A mail has a few dozen sites at most. One made to keep PM busy gets no more looked at.
const MOST: usize = 300;
/// The longest a host can be.
const LONGEST: usize = 253;

/// The hosts of `hosts` that look like a site they aren't, each with that site.
#[tauri::command(async)]
pub fn mail_lookalikes(
    window: tauri::Window,
    app: AppHandle,
    hosts: Vec<String>,
) -> Result<BTreeMap<String, String>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let own = state.mail.sites.get(epoch, |read, after| {
        let conn = state.conn()?;
        if state.store_epoch() != epoch {
            return Err(Error::Other(
                "The vault this belongs to was closed in the meantime.".into(),
            ));
        }
        read.part(&conn, after)
    })?;
    Ok(hosts
        .into_iter()
        .take(MOST)
        .filter(|host| host.len() <= LONGEST)
        .filter_map(|host| looks_like(&host, &own).map(|like| (host, like)))
        .collect())
}

#[cfg(test)]
mod tests {
    /// As in `mail.rs`: the one guard first.
    #[test]
    fn the_command_is_the_main_windows_and_the_owners() {
        let source = include_str!("mail_lookalikes.rs");
        let shipped = source.split("#[cfg(test)]\nmod tests {").next().unwrap();
        let chunks: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(chunks.len(), 1);
        let body = chunks[0].split_once("{\n").expect("a body").1;
        let guard = "require_own_mail(&window, &app)?;";
        assert!(body.trim_start().starts_with(guard));
    }
}
