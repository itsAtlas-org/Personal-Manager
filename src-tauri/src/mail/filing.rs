// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Filing: the one place where PM changes a mailbox (INVARIANTS.md I-47). A mail goes to another folder
//! of its account, or to its bin ([`bin`]), a folder is made, and a press is taken back. Each of them is a
//! press of the person's (`commands/mail_filing.rs`). A move to a folder can also be of a pile of a large
//! inbox they said yes to ([`tidy`](super::tidy)), or by a rule they made and said yes to
//! ([`rules`](super::rules)), which can move a mail and mark it read and no more. What the person read in PM is told from here too
//! ([`read_marks`](super::read_marks)). No model, mod or connected
//! app calls this.
//!
//! **In what order.** The server first, then PM's copy, so PM never shows a mail where it isn't. The
//! server's move is one step, so a line that goes dead halfway leaves every mail in one of the two
//! folders; PM doesn't try again by itself, it reads the account again and shows where things are.
//! Gmail's folders are labels: there a move is one question that puts one on and takes one off. Outlook is
//! asked where a mail lies before it is moved.
//!
//! One press at a time. The connection is kept for a short while, so filing a whole inbox mail by mail
//! doesn't sign in for each.

use std::time::Duration;

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use tauri::{AppHandle, Manager};

use super::filed::{self, Group, Item, Wanted};
use super::gmail;
use super::gmail::change::{self, Bin, Change, NOT_ALLOWED, NO_LABEL};
use super::imap::{parse, Client, Line, MailError, Wire, MOVE_AT_ONCE, NO_FOLDER};
use super::store::{Provider, Role};
use super::sync::Store;
use super::{announce, gmail_client, later, outlook, outlook_client, signed_in, store, AppStore};
use crate::error::{Error, Result};
use crate::AppState;

/// How long a connection waits for the next press.
const KEEP_FOR: i64 = 45;
/// How long one that waited gets to show that it still works.
const STILL_THERE: Duration = Duration::from_secs(5);
/// The longest name a folder can be given here.
const LONGEST_NAME: usize = 80;
/// The most presses on one mail that are told one after the other in one go.
const MOST_ROUNDS: usize = 20;

const NOT_A_NAME_HERE: MailError =
    MailError::Failed("PM can't put mail in a folder with this name. Choose another one.");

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
    /// How many of the moved the mailbox isn't told of yet, for want of a connection
    /// ([`later`](super::later)).
    pub waits: usize,
    /// Why the rest stayed where it is.
    pub stopped: Option<String>,
}

/// Who has mail moved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum By {
    Person,
    /// A rule, in the pass that just read the account: nothing else reads it now, and the next pass tries
    /// again what failed.
    Rule,
    /// The person, some time ago ([`tell_later`]), which comes after a pass.
    Later,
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
            "The mail server renumbered this folder, so PM is reading it again. Try again in a minute.",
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

/// The same in a Gmail account, by changing labels.
pub(super) async fn relabel_group<S: Store, A: Change>(
    store: &S,
    client: &mut gmail::Client<A>,
    group: &Group,
    press: i64,
    done: &mut Filed,
) -> Step<()> {
    // What is asked of all mails of one question has to be the same.
    for mark in [None, Some(true), Some(false)] {
        for leaves in [true, false] {
            let same: Vec<Item> = group
                .items
                .iter()
                .filter(|i| i.mark == mark && i.leaves(group) == leaves)
                .cloned()
                .collect();
            let mut labels = change::Labels::default();
            if group.to.path == change::BIN {
                labels.bin = Some(Bin::Into);
            } else if !group.to.path.is_empty() {
                labels.on.push(&group.to.path);
            }
            if group.from.path == change::BIN {
                labels.bin = Some(Bin::OutOf);
            } else if leaves {
                labels.off.push(&group.from.path);
            }
            match mark {
                Some(true) => labels.off.push("UNREAD"),
                Some(false) => labels.on.push("UNREAD"),
                None => {}
            }
            for items in same.chunks(change::MANY) {
                relabel(store, client, group, items, &labels, press, done).await?;
            }
        }
    }
    Ok(())
}

async fn relabel<S: Store, A: Change>(
    store: &S,
    client: &mut gmail::Client<A>,
    group: &Group,
    items: &[Item],
    labels: &change::Labels<'_>,
    press: i64,
    done: &mut Filed,
) -> Step<()> {
    // Out of the bin each is asked for by itself: PM kept no labels of a mail that lay there, and only that
    // answer names them.
    if items.len() > 1 && labels.bin != Some(Bin::OutOf) {
        let ids: Vec<&str> = items
            .iter()
            .filter_map(|i| i.remote_id.as_deref())
            .collect();
        match client.relabel_many(&ids, labels).await {
            Ok(()) => return note_moved(store, group, items, press, done, &[]),
            // One of them may be gone, which mustn't keep the others here.
            Err(MailError::Gone | MailError::Odd(_) | NO_LABEL) => {}
            Err(e) => return Err(e),
        }
    }
    for item in items {
        let Some(id) = &item.remote_id else { continue };
        match client.relabel(id, labels).await {
            Ok(now) => {
                note_moved(store, group, std::slice::from_ref(item), press, done, &now)?;
            }
            Err(MailError::Gone) => {
                done.missing += 1;
                store.with(|c| filed::forget(c, &[item]))?;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn note_moved<S: Store>(
    store: &S,
    group: &Group,
    items: &[Item],
    press: i64,
    done: &mut Filed,
    now: &[String],
) -> Step<()> {
    done.press = Some(press);
    done.moved.extend(items.iter().filter_map(|i| i.mail));
    store.with(|c| filed::relabelled(c, press, group, items, now))
}

/// The same in an Outlook account. A mail is moved from where it lies, whatever PM's copy says, so one that
/// went to another folder meanwhile is left there.
pub(super) async fn carry_group<S: Store, A: outlook::change::Change>(
    store: &S,
    client: &outlook::Client<A>,
    group: &Group,
    press: i64,
    done: &mut Filed,
) -> Step<()> {
    let folders = store.with(|c| store::folders(c, &group.source_id))?;
    let another = |path: &str| path != group.from.path && folders.iter().any(|f| f.path == path);
    for items in group.items.chunks(outlook::change::MANY) {
        let named = with_ids(items.iter());
        let lie = client.lies_in(&ids_of(&named)).await?;
        let (here, gone): (Vec<_>, Vec<_>) = named
            .into_iter()
            .zip(lie)
            .partition(|(_, lies)| lies.as_deref().is_some_and(|path| !another(path)));
        if !gone.is_empty() {
            done.missing += gone.len();
            let gone: Vec<&Item> = gone.iter().map(|((item, _), _)| *item).collect();
            store.with(|c| filed::forget(c, &gone))?;
        }
        let here: Vec<(&Item, &str)> = here.into_iter().map(|(named, _)| named).collect();
        if here.is_empty() {
            continue;
        }
        for seen in [true, false] {
            let marked: Vec<&str> = here
                .iter()
                .filter(|(item, _)| item.mark == Some(seen))
                .map(|(_, id)| *id)
                .collect();
            if !marked.is_empty() {
                let ends = client.mark_seen(&marked, seen).await?;
                ends.into_iter().collect::<Step<Vec<()>>>()?;
            }
        }
        let ends = client.move_to(&ids_of(&here), &group.to.path).await?;
        let mut stopped = Ok(());
        let mut there = Vec::new();
        for ((item, _), end) in here.iter().zip(ends) {
            match end {
                Ok(now) => there.push((*item, now)),
                // It was there a moment ago, so it is the folder that is gone.
                Err(MailError::Gone) => stopped = stopped.and(Err(NO_FOLDER)),
                Err(e) => stopped = stopped.and(Err(e)),
            }
        }
        if !there.is_empty() {
            done.press = Some(press);
            done.moved.extend(there.iter().filter_map(|(i, _)| i.mail));
            store.with(|c| filed::carried(c, press, group, &there))?;
        }
        stopped?;
    }
    Ok(())
}

/// The mails with the provider's own id of each.
fn with_ids<'a>(items: impl Iterator<Item = &'a Item>) -> Vec<(&'a Item, &'a str)> {
    items
        .filter_map(|i| Some((i, i.remote_id.as_deref()?)))
        .collect()
}

fn ids_of<'a>(named: &[(&Item, &'a str)]) -> Vec<&'a str> {
    named.iter().map(|(_, id)| *id).collect()
}

/// Make a folder in an Outlook account, with those it is to be in, and give back its row.
pub(super) async fn make_in_outlook<S: Store, A: outlook::change::Change>(
    store: &S,
    client: &outlook::Client<A>,
    source_id: &str,
    name: &str,
) -> Step<i64> {
    let listed = client.folders().await?;
    let (mut inside, mut path): (Option<String>, String) = (None, String::new());
    for part in name.split('/').map(str::trim) {
        if !path.is_empty() {
            path.push('/');
        }
        path.push_str(part);
        let wanted = path.to_lowercase();
        match listed.iter().find(|l| l.name.to_lowercase() == wanted) {
            Some(l) if matches!(l.role, Role::Inbox | Role::Archive | Role::Other) => {
                inside = Some(l.id.clone());
            }
            Some(_) => return Err(NOT_A_NAME_HERE),
            None => inside = Some(client.make_folder(inside.as_deref(), part).await?),
        }
    }
    let made = inside.ok_or(NOT_A_NAME_HERE)?;
    let listed = client.folders().await?;
    store
        .with(|c| {
            store::put_outlook_folders(c, source_id, &listed)?;
            filed::folder_at(c, source_id, &made)
        })?
        .ok_or(NOT_A_NAME_HERE)
}

/// Make a label, and give back its row.
pub(super) async fn make_label<S: Store, A: Change>(
    store: &S,
    client: &mut gmail::Client<A>,
    source_id: &str,
    name: &str,
) -> Step<i64> {
    client.make_label(name).await?;
    let listed = client.labels().await?;
    store
        .with(|c| {
            store::put_labels(c, source_id, &listed)?;
            filed::folder_called(c, source_id, name)
        })?
        .ok_or(change::NOT_A_NAME)
}

/// Make a folder, and give back its row.
pub(super) async fn make<S: Store, W: Wire>(
    store: &S,
    client: &mut Client<W>,
    source_id: &str,
    name: &str,
) -> Step<i64> {
    let elsewhere = source_id.starts_with(store::SERVER_ID_PREFIX);
    let path = match elsewhere {
        true => store::path_for(&client.folders().await?, name).ok_or(NOT_A_NAME_HERE)?,
        false => parse::folder_path(name),
    };
    client.make_folder(&path).await?;
    if elsewhere {
        client.show_folder(&path).await?;
    }
    let listed = client.folders().await?;
    store
        .with(|c| {
            store::put_folders(c, source_id, &listed)?;
            filed::folder_at(c, source_id, &path)
        })?
        .ok_or(NOT_A_NAME_HERE)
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
    let still = |moved: &[i64]| -> Vec<Wanted> {
        let left = wanted.iter().filter(|w| !moved.contains(&w.id));
        left.copied().collect()
    };
    let asks = |conn: &Connection, moved: &[i64]| filed::groups(conn, &still(moved));
    pressed(app, wanted.len(), asks).await
}

/// Move mails to the bin of their account, where the provider keeps them for a while. [`undo`] takes it back.
pub async fn bin(app: &AppHandle, mails: &[i64]) -> Result<Filed> {
    let still = |moved: &[i64]| -> Vec<i64> {
        let left = mails.iter().filter(|m| !moved.contains(m));
        left.copied().collect()
    };
    let asks = |conn: &Connection, moved: &[i64]| filed::to_bin(conn, &still(moved));
    pressed(app, mails.len(), asks).await
}

/// Do what a press on `count` mails `asks` for, but for the mails that are moved already. In an account
/// without a connection, or where something waits already, it is kept and told [`later`].
async fn pressed(
    app: &AppHandle,
    count: usize,
    asks: impl Fn(&Connection, &[i64]) -> Result<Vec<Group>>,
) -> Result<Filed> {
    let state = app.state::<AppState>();
    let press = now();
    let (mut done, known, epoch, at_once) = {
        let conn = state.conn()?;
        let epoch = state.store_epoch();
        let groups = asks(&conn, &[])?;
        let known = known(&groups);
        let (waiting, at_once) = can_wait(app, &conn, epoch, groups)?;
        let mut done = Filed::default();
        keep_for_later(&conn, press, &waiting, &mut done)?;
        (done, known, epoch, !at_once.is_empty())
    };
    let kept_now = done.waits > 0;
    if at_once {
        let mut kept = state.mail.filing.lock().await;
        let groups = {
            let conn = state.conn()?;
            state.check_same_vault(epoch)?;
            asks(&conn, &done.moved)?
        };
        let (moved, unreached) = move_all(app, &mut kept, &groups, By::Person, press).await;
        done.press = done.press.or(moved.press);
        done.moved.extend(moved.moved);
        done.missing += moved.missing;
        done.stopped = moved.stopped;
        if !unreached.is_empty() {
            let conn = state.conn()?;
            state.check_same_vault(epoch)?;
            let mut left = asks(&conn, &done.moved)?;
            left.retain(|g| unreached.contains(&g.source_id));
            keep_for_later(&conn, press, &left, &mut done)?;
        }
    }
    done.missing += count.saturating_sub(known);
    if done.waits > 0 {
        announce(app);
    }
    if kept_now {
        try_later(app);
    }
    Ok(done)
}

fn known(groups: &[Group]) -> usize {
    groups.iter().map(|g| g.items.len()).sum()
}

/// The groups of the accounts that can't be told now, and those of the others.
fn can_wait(
    app: &AppHandle,
    conn: &Connection,
    epoch: u64,
    groups: Vec<Group>,
) -> Result<(Vec<Group>, Vec<Group>)> {
    let runtime = &app.state::<AppState>().mail;
    let (mut waiting, mut at_once) = (Vec::new(), Vec::new());
    for group in groups {
        let behind = later::waits(conn, &group.source_id)?;
        match behind || runtime.is_offline(&group.source_id, epoch) {
            true => waiting.push(group),
            false => at_once.push(group),
        }
    }
    Ok((waiting, at_once))
}

fn keep_for_later(conn: &Connection, press: i64, groups: &[Group], done: &mut Filed) -> Result<()> {
    if groups.is_empty() {
        return Ok(());
    }
    let kept = later::keep(conn, press, groups)?;
    done.press = Some(press);
    done.waits += kept.len();
    done.moved.extend(kept);
    Ok(())
}

/// The person says what becomes of a change that stands still ([`later::decide`]).
pub fn decide(app: &AppHandle, conn: &Connection, id: i64, mine: bool) -> Result<()> {
    let source_id = later::decide(conn, id, mine)?;
    announce(app);
    if let (Some(source_id), true) = (source_id, mine) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { tell_later(&app, &source_id).await });
    }
    Ok(())
}

/// Tell the mailboxes what waits, without waiting for it.
fn try_later(app: &AppHandle) {
    let state = app.state::<AppState>();
    let accounts = {
        let Ok(conn) = state.conn() else { return };
        store::accounts(&conn).unwrap_or_default()
    };
    for account in accounts {
        // A pass that is on does it at its end.
        if !state.mail.is_reading(&account.source_id) {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { tell_later(&app, &account.source_id).await });
        }
    }
}

/// Tell an account's mailbox what the person did while there was no connection.
pub(super) async fn tell_later(app: &AppHandle, source_id: &str) {
    match tell_what_waits(app, source_id).await {
        Ok(false) => {}
        // Something came out otherwise than PM thought, or a pass may have asked before it.
        Ok(true) => super::start(app, Some(source_id.to_string())),
        // Fixed words, no address.
        Err(e) => eprintln!("mail: telling what was filed stopped: {}", e.words()),
    }
    announce(app);
}

/// The same, and whether the account is to be read again.
async fn tell_what_waits(app: &AppHandle, source_id: &str) -> Step<bool> {
    let state = app.state::<AppState>();
    let changed = |_| MailError::StoreChanged;
    let waits = {
        let conn = state.conn().map_err(changed)?;
        later::waits(&conn, source_id).map_err(changed)?
    };
    if !waits {
        return Ok(false);
    }
    let mut kept = state.mail.filing.lock().await;
    let (epoch, account) = account_of(app, source_id)?;
    if !filed::can_file(&account) {
        return Ok(false);
    }
    let mut again = false;
    // Where mail has labels, a mail that was filed twice takes two rounds.
    for _ in 0..MOST_ROUNDS {
        let due = {
            let conn = state.conn().map_err(changed)?;
            state.check_same_vault(epoch).map_err(changed)?;
            later::due(&conn, source_id).map_err(changed)?
        };
        if due.is_empty() {
            break;
        }
        let mut refused = false;
        for one in &due {
            let mut done = Filed::default();
            let of_it = std::iter::once(&one.group);
            let end = move_in(
                app,
                &mut kept,
                source_id,
                of_it,
                one.press,
                &mut done,
                By::Later,
            )
            .await;
            again |= done.missing > 0 || state.mail.is_reading(source_id);
            let conn = state.conn().map_err(changed)?;
            state.check_same_vault(epoch).map_err(changed)?;
            later::told(&conn, one, &done.moved).map_err(changed)?;
            if let Err(e) = end {
                later::refused(&conn, one, e).map_err(changed)?;
                if matches!(
                    e,
                    MailError::Offline
                        | MailError::Busy
                        | MailError::SignedOut
                        | MailError::StoreChanged
                        | NOT_ALLOWED
                        | outlook::change::NOT_ALLOWED
                ) {
                    return Err(e);
                }
                refused = true;
            }
        }
        if refused {
            break;
        }
    }
    Ok(again)
}

/// A pile and a rule have their own way of going on later: to them a dead line is one more reason to stop.
fn all_or_stopped((mut done, unreached): (Filed, Vec<String>)) -> Filed {
    if !unreached.is_empty() && done.stopped.is_none() {
        done.stopped = Some(MailError::Offline.words().to_string());
    }
    done
}

/// File a part of a pile the person said yes to ([`tidy`](super::tidy)). All parts are one `press`.
pub(super) async fn file_part(
    app: &AppHandle,
    epoch: u64,
    wanted: &[Wanted],
    press: i64,
) -> Result<Filed> {
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    let groups = {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        let mut groups = filed::groups(&conn, wanted)?;
        later::leave_out(&conn, &mut groups)?;
        groups
    };
    Ok(all_or_stopped(
        move_all(app, &mut kept, &groups, By::Person, press).await,
    ))
}

/// Take a part of a press back, and say whether there is more of it. What isn't found counts as missing, and
/// isn't asked for again.
pub(super) async fn undo_part(
    app: &AppHandle,
    epoch: u64,
    press: i64,
    most: usize,
) -> Result<(Filed, bool)> {
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    let mut back = {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        let mut back = later::in_truth_everywhere(&conn, |c| filed::groups_back(c, press))?;
        later::leave_out(&conn, &mut back.groups)?;
        back
    };
    let more = back.only(most);
    let mut done = all_or_stopped(move_all(app, &mut kept, &back.groups, By::Person, press).await);
    if done.stopped.is_none() {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        filed::over(&conn, &back)?;
    }
    if !more {
        done.missing += back.gone + back.stuck;
    }
    Ok((done, more))
}

/// File mails because a rule says so. PM doesn't learn from it where the person puts such mail: it lies there,
/// and counts as that.
pub(super) async fn file_by_rule(app: &AppHandle, wanted: &[Wanted], by: By) -> Result<Filed> {
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    let groups = {
        let conn = state.conn()?;
        let mut groups = filed::groups(&conn, wanted)?;
        later::leave_out(&conn, &mut groups)?;
        groups
    };
    let done = all_or_stopped(move_all(app, &mut kept, &groups, by, now()).await);
    if let Some(press) = done.press {
        let conn = state.conn()?;
        filed::was_a_rule(&conn, press)?;
    }
    Ok(done)
}

/// Mark mails read where they are, and say why when that stopped.
pub(super) async fn mark_read(
    app: &AppHandle,
    source_id: &str,
    mails: &[i64],
) -> Result<Option<String>> {
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    let groups = {
        let conn = state.conn()?;
        filed::must_file(&conn, source_id)?;
        filed::unread_of(&conn, source_id, mails)?
    };
    if groups.is_empty() {
        return Ok(None);
    }
    let end = mark_in(app, &mut kept, source_id, &groups).await;
    Ok(end.err().map(|e| {
        // Fixed words, no address.
        eprintln!("mail: marking read stopped: {}", e.words());
        e.words().to_string()
    }))
}

async fn mark_in(
    app: &AppHandle,
    kept: &mut Option<Kept>,
    source_id: &str,
    groups: &[(filed::Place, Vec<Item>)],
) -> Step<()> {
    let (epoch, account) = account_of(app, source_id)?;
    let store = AppStore {
        app,
        epoch,
        account: &account,
    };
    if account.provider == Provider::Gmail {
        let mut client = gmail_client(&account);
        for (_, items) in groups {
            let end = label_unread(&store, &mut client, items).await;
            refused_there(&store, end)?;
        }
        return Ok(());
    }
    if account.provider == Provider::Outlook {
        let client = outlook_client(&account);
        for (_, items) in groups {
            let end = mark_in_outlook(&store, &client, items).await;
            refused_there(&store, end)?;
        }
        return Ok(());
    }
    let mut line = line_for(kept, &account, epoch).await?;
    for (folder, items) in groups {
        mark_group(&store, &mut line, folder, items).await?;
    }
    keep(kept, source_id, epoch, line);
    Ok(())
}

/// Tell an account's mailbox what the person read in PM or marked unread again, as far as it wasn't told yet
/// ([`read_marks`](super::read_marks)): of all its mail, or `among` these. Answers how many mails it was told of.
pub(super) async fn tell_marks(
    app: &AppHandle,
    epoch: u64,
    source_id: &str,
    among: Option<&[i64]>,
) -> Step<usize> {
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    let owed = {
        let changed = |_| MailError::StoreChanged;
        let conn = state.conn().map_err(changed)?;
        state.check_same_vault(epoch).map_err(changed)?;
        filed::owed(&conn, source_id, among).map_err(changed)?
    };
    if owed.is_empty() {
        return Ok(0);
    }
    mark_in(app, &mut kept, source_id, &owed).await?;
    Ok(owed.iter().map(|(_, items)| items.len()).sum())
}

/// Mark mails of one folder read or unread, as each says, at the server and then here.
pub(super) async fn mark_group<S: Store, W: Wire>(
    store: &S,
    client: &mut Client<W>,
    folder: &filed::Place,
    items: &[Item],
) -> Step<()> {
    // In another life of the folder the numbers are other mails': the next pass reads it again.
    if Some(client.select(&folder.path).await?) != folder.validity {
        return Ok(());
    }
    for seen in [true, false] {
        for items in marked(items, seen).chunks(MOVE_AT_ONCE) {
            let uids: Vec<u32> = items.iter().map(|i| i.uid).collect();
            let there = client.present(&uids).await?;
            if there.is_empty() {
                continue;
            }
            client.mark_seen(&there, seen).await?;
            store.with(|c| filed::are_marked(c, items))?;
        }
    }
    Ok(())
}

/// The same in a Gmail account, where unread is a label.
pub(super) async fn label_unread<S: Store, A: Change>(
    store: &S,
    client: &mut gmail::Client<A>,
    items: &[Item],
) -> Step<()> {
    for seen in [true, false] {
        let mut labels = change::Labels::default();
        match seen {
            true => labels.off.push("UNREAD"),
            false => labels.on.push("UNREAD"),
        }
        for items in marked(items, seen).chunks(change::MANY) {
            let ids: Vec<&str> = items
                .iter()
                .filter_map(|i| i.remote_id.as_deref())
                .collect();
            if ids.len() > 1 {
                match client.relabel_many(&ids, &labels).await {
                    Ok(()) => {
                        store.with(|c| filed::are_marked(c, items))?;
                        continue;
                    }
                    // One of them may be gone, which mustn't keep the others from being told.
                    Err(MailError::Gone | MailError::Odd(_) | NO_LABEL) => {}
                    Err(e) => return Err(e),
                }
            }
            for item in items {
                let Some(id) = &item.remote_id else { continue };
                match client.relabel(id, &labels).await {
                    Ok(_) | Err(MailError::Gone) => {
                        store.with(|c| filed::are_marked(c, &[item]))?
                    }
                    Err(e) => return Err(e),
                }
            }
        }
    }
    Ok(())
}

/// The same in an Outlook account.
pub(super) async fn mark_in_outlook<S: Store, A: outlook::change::Change>(
    store: &S,
    client: &outlook::Client<A>,
    items: &[Item],
) -> Step<()> {
    for seen in [true, false] {
        for items in marked(items, seen).chunks(outlook::change::MANY) {
            let named = with_ids(items.iter().copied());
            let ends = client.mark_seen(&ids_of(&named), seen).await?;
            let (mut told, mut stopped) = (Vec::new(), Ok(()));
            for ((item, _), end) in named.iter().zip(ends) {
                match end {
                    // One that is gone is as good: there is nobody left to tell.
                    Ok(()) | Err(MailError::Gone) => told.push(*item),
                    Err(e) => stopped = stopped.and(Err(e)),
                }
            }
            store.with(|c| filed::are_marked(c, &told))?;
            stopped?;
        }
    }
    Ok(())
}

fn marked(items: &[Item], seen: bool) -> Vec<&Item> {
    items.iter().filter(|i| i.mark == Some(seen)).collect()
}

/// Take a press back: what it moved goes where it was. What the mailbox wasn't told of yet it never is.
pub async fn undo(app: &AppHandle, press: i64) -> Result<Filed> {
    let state = app.state::<AppState>();
    let way_back =
        |conn: &Connection| later::in_truth_everywhere(conn, |c| filed::groups_back(c, press));
    let mut done = Filed::default();
    let (epoch, at_once) = {
        let conn = state.conn()?;
        let epoch = state.store_epoch();
        let taken = later::take_back(&conn, press)?;
        let back = way_back(&conn)?;
        let (waiting, at_once) = can_wait(app, &conn, epoch, back.groups)?;
        keep_for_later(&conn, now(), &waiting, &mut done)?;
        // Nothing of it ever left PM.
        if taken > 0 && at_once.is_empty() && back.stuck + back.gone == 0 {
            announce(app);
            if done.waits > 0 {
                try_later(app);
            }
            done.press = None;
            return Ok(done);
        }
        (epoch, at_once)
    };
    let kept_now = done.waits > 0;
    let accounts: Vec<String> = at_once.into_iter().map(|g| g.source_id).collect();
    let mut kept = state.mail.filing.lock().await;
    let back = {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        let mut back = way_back(&conn)?;
        back.groups.retain(|g| accounts.contains(&g.source_id));
        back
    };
    let (moved, unreached) = move_all(app, &mut kept, &back.groups, By::Person, now()).await;
    done.moved.extend(moved.moved);
    done.missing += moved.missing + back.gone;
    done.stopped = moved.stopped;
    if !unreached.is_empty() {
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        let mut left = way_back(&conn)?.groups;
        left.retain(|g| unreached.contains(&g.source_id));
        keep_for_later(&conn, now(), &left, &mut done)?;
        announce(app);
    }
    done.press = None;
    if back.stuck > 0 && done.stopped.is_none() {
        done.stopped = Some(
            "PM couldn't find all of them again. They are in the folder you moved them to.".into(),
        );
    }
    if kept_now {
        try_later(app);
    }
    Ok(done)
}

/// The number of a new press.
fn now() -> i64 {
    Utc::now().timestamp_millis()
}

/// Move mails, and name the accounts that couldn't be reached.
async fn move_all(
    app: &AppHandle,
    kept: &mut Option<Kept>,
    groups: &[Group],
    by: By,
    press: i64,
) -> (Filed, Vec<String>) {
    let mut done = Filed::default();
    let mut unreached = Vec::new();
    let mut accounts: Vec<&str> = groups.iter().map(|g| g.source_id.as_str()).collect();
    accounts.sort_unstable();
    accounts.dedup();
    for source_id in accounts {
        let of_it = || groups.iter().filter(|g| g.source_id == source_id);
        match move_in(app, kept, source_id, of_it(), press, &mut done, by).await {
            Ok(()) => {}
            // What the person pressed waits, and the next press needn't find that out again.
            Err(e @ (MailError::Offline | MailError::Busy)) if by == By::Person => {
                if e == MailError::Offline {
                    let state = app.state::<AppState>();
                    state.mail.went_offline(source_id, state.store_epoch());
                }
                unreached.push(source_id.to_string());
            }
            Err(e) => {
                // Fixed words, no address.
                eprintln!("mail: filing stopped: {}", e.words());
                done.stopped = Some(e.words().to_string());
                // The server has the last word on what is where.
                if by == By::Person && !matches!(e, MailError::SignedOut | MailError::StoreChanged)
                {
                    super::start(app, Some(source_id.to_string()));
                }
            }
        }
    }
    announce(app);
    (done, unreached)
}

async fn move_in<'g>(
    app: &AppHandle,
    kept: &mut Option<Kept>,
    source_id: &str,
    groups: impl Iterator<Item = &'g Group>,
    press: i64,
    done: &mut Filed,
    by: By,
) -> Step<()> {
    let (epoch, account) = account_of(app, source_id)?;
    let store = AppStore {
        app,
        epoch,
        account: &account,
    };
    if matches!(account.provider, Provider::Gmail | Provider::Outlook) {
        let mut gmail = gmail_client(&account);
        let outlook = outlook_client(&account);
        let mut end = Ok(());
        for group in groups {
            end = match account.provider {
                Provider::Outlook => carry_group(&store, &outlook, group, press, done).await,
                _ => relabel_group(&store, &mut gmail, group, press, done).await,
            };
            if end.is_err() {
                break;
            }
        }
        // A pass that is running may have asked before this press and still save after it.
        if by == By::Person && app.state::<AppState>().mail.is_running() {
            super::start(app, Some(source_id.to_string()));
        }
        return refused_there(&store, end);
    }
    let mut line = line_for(kept, &account, epoch).await?;
    for group in groups {
        move_group(&store, &mut line, group, press, done).await?;
    }
    keep(kept, source_id, epoch, line);
    Ok(())
}

/// When Google or Microsoft doesn't let PM move mail any more, filing is off, and the page offers to turn it on.
fn refused_there<T>(store: &AppStore<'_>, end: Step<T>) -> Step<T> {
    if matches!(end, Err(NOT_ALLOWED | outlook::change::NOT_ALLOWED)) {
        store.with(|c| store::stop_filing(c, &store.account.source_id))?;
    }
    end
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
    let name = folder_name(typed)?;
    let state = app.state::<AppState>();
    let mut kept = state.mail.filing.lock().await;
    {
        let conn = state.conn()?;
        filed::must_file(&conn, source_id)?;
        if let Some(id) = filed::folder_called(&conn, source_id, &name)? {
            return Ok(id);
        }
    }
    let (epoch, account) = account_of(app, source_id)?;
    let store = AppStore {
        app,
        epoch,
        account: &account,
    };
    if account.provider == Provider::Gmail {
        let made = make_label(&store, &mut gmail_client(&account), source_id, &name).await;
        let id = refused_there(&store, made)?;
        announce(app);
        return Ok(id);
    }
    if account.provider == Provider::Outlook {
        let client = outlook_client(&account);
        let made = make_in_outlook(&store, &client, source_id, &name).await;
        let id = refused_there(&store, made)?;
        announce(app);
        return Ok(id);
    }
    let mut line = line_for(&mut kept, &account, epoch).await?;
    let id = make(&store, &mut line, source_id, &name).await?;
    keep(&mut kept, source_id, epoch, line);
    announce(app);
    Ok(id)
}

#[cfg(test)]
#[path = "filing_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "filing_gmail_tests.rs"]
mod gmail_tests;

#[cfg(test)]
#[path = "filing_outlook_tests.rs"]
mod outlook_tests;
