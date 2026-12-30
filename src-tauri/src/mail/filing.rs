// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Filing: the one place where PM changes a mailbox (INVARIANTS.md I-47). A mail goes to another folder
//! of its account, a folder is made, and a press is taken back. Each of them is a press of the person's:
//! only `commands/mail_filing.rs` calls this, and no pass, schedule, model, mod or connected app does.
//!
//! **In what order.** The server first, then PM's copy, so PM never shows a mail where it isn't. The
//! server's move is one step, so a line that goes dead halfway leaves every mail in one of the two
//! folders; PM doesn't try again by itself, it reads the account again and shows where things are.
//!
//! One press at a time. The connection is kept for a short while, so filing a whole inbox mail by mail
//! doesn't sign in for each.

use std::time::Duration;

use chrono::{DateTime, Utc};
use tauri::{AppHandle, Manager};

use super::filed::{self, Group, Item, Wanted};
use super::imap::{parse, Client, Line, MailError, Wire, MOVE_AT_ONCE};
use super::sync::Store;
use super::{announce, signed_in, store, AppStore};
use crate::error::{Error, Result};
use crate::AppState;

/// How long a connection waits for the next press.
const KEEP_FOR: i64 = 45;
/// How long one that waited gets to show that it still works.
const STILL_THERE: Duration = Duration::from_secs(5);
/// The longest name a folder can be given here.
const LONGEST_NAME: usize = 80;

type Step<T> = std::result::Result<T, MailError>;

/// A signed-in connection between two presses.
pub struct Kept {
    source_id: String,
    epoch: u64,
    line: Line,
    used: DateTime<Utc>,
}

/// What a press came to.
#[derive(Debug, Default, serde::Serialize)]
pub struct Filed {
    /// What to take back with [`undo`], when anything moved.
    pub press: Option<i64>,
    /// The mails that are in their new folder, by the ids the page asked with.
    pub moved: Vec<i64>,
    /// How many weren't in their folder any more: moved or deleted somewhere else.
    pub missing: usize,
    /// Why the rest stayed where it is.
    pub stopped: Option<String>,
}

/// Move the mails of one group. What is moved is saved as it happens, in `done`.
pub(super) async fn move_group<S: Store, W: Wire>(
    store: &S,
    client: &mut Client<W>,
    group: &Group,
    press: i64,
    done: &mut Filed,
) -> Step<()> {
    // In another life of the folder the numbers are other mails'.
    if Some(client.select(&group.from.path).await?) != group.from.validity {
        return Err(MailError::Failed(
            "iCloud renumbered this folder, so PM is reading it again. Try again in a minute.",
        ));
    }
    for items in group.items.chunks(MOVE_AT_ONCE) {
        let uids: Vec<u32> = items.iter().map(|i| i.uid).collect();
        let there = client.present(&uids).await?;
        let (here, gone): (Vec<&Item>, Vec<&Item>) =
            items.iter().partition(|i| there.contains(&i.uid));
        if !gone.is_empty() {
            done.missing += gone.len();
            store.with(|c| filed::forget(c, &gone))?;
        }
        if here.is_empty() {
            continue;
        }
        for seen in [true, false] {
            let marked: Vec<u32> = here
                .iter()
                .filter(|i| i.mark == Some(seen))
                .map(|i| i.uid)
                .collect();
            if !marked.is_empty() {
                client.mark_seen(&marked, seen).await?;
            }
        }
        let uids: Vec<u32> = here.iter().map(|i| i.uid).collect();
        let told = client.move_to(&uids, &group.to.path).await?;
        let here: Vec<Item> = here.into_iter().cloned().collect();
        done.press = Some(press);
        done.moved.extend(here.iter().filter_map(|i| i.mail));
        store.with(|c| filed::settle(c, press, group, &here, told.as_ref()))?;
    }
    Ok(())
}

/// Make a folder, and give back its row.
pub(super) async fn make<S: Store, W: Wire>(
    store: &S,
    client: &mut Client<W>,
    source_id: &str,
    name: &str,
) -> Step<i64> {
    let path = parse::folder_path(name);
    client.make_folder(&path).await?;
    let listed = client.folders().await?;
    store
        .with(|c| {
            store::put_folders(c, source_id, &listed)?;
            filed::folder_at(c, source_id, &path)
        })?
        .ok_or(MailError::Failed(
            "PM can't put mail in a folder with this name. Choose another one.",
        ))
}

// --- in the app -----------------------------------------------------------------------------------------

/// The connection for an account: the one that is kept, if it still answers, or a new one.
async fn line_for(kept: &mut Option<Kept>, account: &store::Account, epoch: u64) -> Step<Line> {
    if let Some(mut k) = kept.take() {
        if k.source_id == account.source_id && k.epoch == epoch && !waited_long(&k) {
            let answers = tokio::time::timeout(STILL_THERE, k.line.present(&[1])).await;
            if matches!(answers, Ok(Ok(_))) {
                return Ok(k.line);
            }
        }
    }
    signed_in(account).await
}

fn waited_long(kept: &Kept) -> bool {
    // Either way: a clock can be set back.
    (Utc::now() - kept.used).num_seconds().abs() > KEEP_FOR
}

/// Hang up when no press came for a while.
pub async fn let_go(app: &AppHandle) {
    let state = app.state::<AppState>();
    let Ok(mut kept) = state.mail.filing.try_lock() else {
        return;
    };
    let over = kept.take_if(|k| waited_long(k) || k.epoch != state.store_epoch());
    drop(kept);
    if let Some(k) = over {
        k.line.logout().await;
    }
}

fn account_of(app: &AppHandle, source_id: &str) -> Step<(u64, store::Account)> {
    let state = app.state::<AppState>();
    let conn = state.conn().map_err(|_| MailError::StoreChanged)?;
    let account = store::account(&conn, source_id)
        .ok()
        .flatten()
        .ok_or(MailError::Gone)?;
    if account.refused {
        return Err(MailError::SignedOut);
    }
    Ok((state.store_epoch(), account))
}

/// File mails, each in its folder.
pub async fn file(app: &AppHandle, wanted: &[Wanted]) -> Result<Filed> {
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    let groups = {
        let conn = state.conn()?;
        filed::groups(&conn, wanted)?
    };
    let mut done = move_all(app, &mut kept, &groups).await;
    let known: usize = groups.iter().map(|g| g.items.len()).sum();
    done.missing += wanted.len().saturating_sub(known);
    Ok(done)
}

/// Take a press back: what it moved goes where it was.
pub async fn undo(app: &AppHandle, press: i64) -> Result<Filed> {
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    let (groups, stuck) = {
        let conn = state.conn()?;
        filed::groups_back(&conn, press)?
    };
    let mut done = move_all(app, &mut kept, &groups).await;
    done.press = None;
    if stuck > 0 && done.stopped.is_none() {
        done.stopped = Some(
            "PM couldn't find all of them again. They are in the folder you moved them to.".into(),
        );
    }
    Ok(done)
}

async fn move_all(app: &AppHandle, kept: &mut Option<Kept>, groups: &[Group]) -> Filed {
    let press = Utc::now().timestamp_millis();
    let mut done = Filed::default();
    let mut accounts: Vec<&str> = groups.iter().map(|g| g.source_id.as_str()).collect();
    accounts.sort_unstable();
    accounts.dedup();
    for source_id in accounts {
        let of_it = || groups.iter().filter(|g| g.source_id == source_id);
        match move_in(app, kept, source_id, of_it(), press, &mut done).await {
            Ok(()) => {}
            Err(e) => {
                // Fixed words, no address.
                eprintln!("mail: filing stopped: {}", e.words());
                done.stopped = Some(e.words().to_string());
                // The server has the last word on what is where.
                if !matches!(e, MailError::SignedOut | MailError::StoreChanged) {
                    super::start(app, Some(source_id.to_string()));
                }
            }
        }
    }
    announce(app);
    done
}

async fn move_in<'g>(
    app: &AppHandle,
    kept: &mut Option<Kept>,
    source_id: &str,
    groups: impl Iterator<Item = &'g Group>,
    press: i64,
    done: &mut Filed,
) -> Step<()> {
    let (epoch, account) = account_of(app, source_id)?;
    let mut line = line_for(kept, &account, epoch).await?;
    let store = AppStore {
        app,
        epoch,
        account: &account,
    };
    for group in groups {
        move_group(&store, &mut line, group, press, done).await?;
    }
    keep(kept, source_id, epoch, line);
    Ok(())
}

fn keep(kept: &mut Option<Kept>, source_id: &str, epoch: u64, line: Line) {
    *kept = Some(Kept {
        source_id: source_id.to_string(),
        epoch,
        line,
        used: Utc::now(),
    });
}

/// The name of a new folder as the person means it, or why it can't be one.
fn folder_name(typed: &str) -> Result<String> {
    let refuse = |why: &str| Err(Error::Other(why.into()));
    let name = super::text::clean_line(typed);
    if name.is_empty() {
        return refuse("Give the folder a name.");
    }
    if name.chars().count() > LONGEST_NAME {
        return refuse("That name is too long for a folder.");
    }
    if name.split('/').any(|part| part.trim().is_empty()) || name.contains(['*', '%', '"', '\\']) {
        return refuse("A folder's name can't have * % \" or \\ in it, or begin or end with /.");
    }
    if name.to_lowercase() == "inbox" {
        return refuse("The inbox already has this name.");
    }
    Ok(name)
}

/// Make a folder in an account, or find the one that is called that already.
pub async fn make_folder(app: &AppHandle, source_id: &str, typed: &str) -> Result<i64> {
    filed::must_file(source_id)?;
    let name = folder_name(typed)?;
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    {
        let conn = state.conn()?;
        if let Some(id) = filed::folder_called(&conn, source_id, &name)? {
            return Ok(id);
        }
    }
    let (epoch, account) = account_of(app, source_id)?;
    let mut line = line_for(&mut kept, &account, epoch).await?;
    let store = AppStore {
        app,
        epoch,
        account: &account,
    };
    let id = make(&store, &mut line, source_id, &name).await?;
    keep(&mut kept, source_id, epoch, line);
    announce(app);
    Ok(id)
}

#[cfg(test)]
#[path = "filing_tests.rs"]
mod tests;
