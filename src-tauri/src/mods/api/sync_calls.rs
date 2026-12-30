// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mod's list for the person's Google Calendar (#1405, API 1.6): `calendar.sync.set`, `calendar.sync.get`,
//! `calendar.sync.keep`, `ui.openCalendarSync` and the event `calendar.syncChanged`.
//!
//! **Nothing here writes to a calendar.** A mod leaves its whole list with PM, and that is one row in PM's own
//! store. Whether the list goes to Google Calendar, and to which one, the person says in PM's window
//! (`SyncCalendarWindow.tsx`), and PM sends it on its own write path
//! (INVARIANTS.md I-22).
//!
//! **What a mod hears back** (`calendar.sync.get`): whether it is on, whether PM met a problem, and what
//! somebody changed in Google in the events of this list alone. Never which calendar or account it is, and
//! nothing of any other event. The words in a change may be anybody's who can edit that calendar, so a mod
//! shows them as text and asks before it takes them.
//!
//! First party only, like the map: `calendar.sync` is `Never` for every other tier.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::{json, Value};

use super::calls::{self, quiet, Wrote};
use super::events::{emit_with, Emitted, CALENDAR_SYNC_CHANGED};
use super::grants;
use super::handlers::{no_args, parse};
use super::overlay_calls::{id_ok, real_date};
use super::{Authorised, Host, ModError, PageAction, Reply};
use crate::calendar_recur::spec::MAX_INTERVAL;
use crate::calendar_repeats::Rhythm;
use crate::error::Result as PmResult;
use crate::milestones::ops::Aftermath;
use crate::mod_calendar_sync::{self as sync, Edit, Item, Repeats};
use crate::mods::ids::ModId;
use crate::mods::package::user_line_fault;
use crate::mods::runtime::Audience;

pub const PERMISSION: &str = "calendar.sync";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetArgs {
    items: Vec<ItemArgs>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ItemArgs {
    key: String,
    title: String,
    start: String,
    repeat: Rhythm,
    #[serde(default)]
    lines: Vec<String>,
    #[serde(default)]
    uid: Option<String>,
}

fn refused(what: &str) -> ModError {
    ModError::bad_args(format!("A calendar item's {what} is not allowed."))
}

/// The whole list, or the first thing wrong with it. The sentences name the rule, never what was sent.
fn check_items(raw: Vec<ItemArgs>) -> Result<Vec<Item>, ModError> {
    if raw.len() > sync::ITEMS_MAX {
        return Err(ModError::bad_args(format!(
            "A mod may hand over at most {} calendar items.",
            sync::ITEMS_MAX
        )));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(raw.len());
    for i in raw {
        if !id_ok(&i.key) || i.key.chars().count() > sync::KEY_MAX_CHARS {
            return Err(refused("key"));
        }
        let title = i.title.trim_matches(' ');
        if user_line_fault(title, sync::TITLE_MAX_CHARS, false).is_err() {
            return Err(refused("title"));
        }
        if !real_date(&i.start) {
            return Err(refused("start"));
        }
        if i.repeat.every == 0 || i64::from(i.repeat.every) > i64::from(MAX_INTERVAL) {
            return Err(refused("repeat"));
        }
        let line_ok = |l: &String| {
            user_line_fault(l, sync::LINE_MAX_CHARS, false).is_ok() && sync::line_ok(l)
        };
        if i.lines.len() > sync::LINES_MAX || !i.lines.iter().all(line_ok) {
            return Err(refused("lines"));
        }
        let uid_ok = |u: &String| {
            !u.is_empty()
                && u.chars().count() <= super::calendar_calls::UID_MAX_CHARS
                && !u.chars().any(char::is_control)
        };
        if !i.uid.iter().all(uid_ok) {
            return Err(refused("uid"));
        }
        if !seen.insert(i.key.clone()) {
            return Err(ModError::bad_args(
                "A calendar item's key may be used only once.",
            ));
        }
        out.push(Item {
            key: i.key,
            title: title.to_owned(),
            start: i.start,
            repeat: i.repeat,
            lines: i.lines,
            uid: i.uid,
        });
    }
    Ok(out)
}

/// A write after which the main window looks whether there is something to send.
fn sync_due(value: Value) -> Wrote<Value> {
    Wrote {
        value,
        aftermath: Aftermath {
            calendar_sync: true,
            ..Aftermath::default()
        },
    }
}

/// `calendar.sync.set({items: [{key, title, start, repeat, lines?, uid?}]})` → `{count}`: the whole list,
/// in place of the one before. The same list again writes nothing.
pub(super) async fn set<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let SetArgs { items } = parse(args)?;
    let items = check_items(items)?;
    let value = calls::write(host, auth, move |cx| {
        let mod_id = cx.auth.ticket.mod_id.as_str();
        let count = json!({ "count": items.len() });
        let changed = sync::set_items(cx.conn, mod_id, &items).map_err(calls::internal)?;
        Ok(if changed {
            sync_due(count)
        } else {
            quiet(count)
        })
    })
    .await?;
    Ok(Reply::value(value))
}

/// One change, as the mod is told it.
fn change(key: &str, edit: &Edit) -> Value {
    let repeat = edit.repeats.map(|r| match r {
        Repeats::Every(rhythm) => json!(rhythm),
        Repeats::Ends => json!("ends"),
        Repeats::Other => json!("other"),
    });
    json!({
        "key": key,
        "gone": edit.gone,
        "title": edit.title.as_deref().map(|t| one_line(t, sync::TITLE_MAX_CHARS)),
        "start": edit.start,
        "repeat": repeat,
        "lines": edit.lines.as_ref().map(|all| {
            all.iter()
                .take(sync::LINES_MAX)
                .map(|l| one_line(l, sync::LINE_MAX_CHARS))
                .collect::<Vec<_>>()
        }),
    })
}

fn one_line(text: &str, max: usize) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// `calendar.sync.get()` → `{on, problem, changes}`.
pub(super) async fn get<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    no_args(args)?;
    let value = calls::read(host, auth, |cx| {
        let mod_id = cx.auth.ticket.mod_id.as_str();
        let state = sync::state(cx.conn, mod_id).map_err(calls::internal)?;
        let on = state.as_ref().is_some_and(|s| !s.leaving);
        let state = state.unwrap_or_default();
        let changes: Vec<Value> = state
            .links
            .iter()
            .filter_map(|(key, link)| Some(change(key, link.edit.as_ref()?)))
            .collect();
        Ok(json!({
            "on": on,
            "problem": state.problem.is_some() || state.asks > 0,
            "changes": changes,
        }))
    })
    .await?;
    Ok(Reply::value(value))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeepArgs {
    key: String,
}

/// `calendar.sync.keep({key})` → `{kept}`: the person chose what the mod says over the change made in Google.
/// PM writes the item over it at the next run. `false` when there is no change to answer.
pub(super) async fn keep<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let KeepArgs { key } = parse(args)?;
    let value = calls::write(host, auth, move |cx| {
        let mod_id = cx.auth.ticket.mod_id.as_str();
        let state = sync::state(cx.conn, mod_id).map_err(calls::internal)?;
        let Some(mut state) = state else {
            return Ok(quiet(json!({ "kept": false })));
        };
        match state.links.get_mut(&key).filter(|l| l.edit.is_some()) {
            Some(link) => {
                link.edit = None;
                link.keep = true;
            }
            None => return Ok(quiet(json!({ "kept": false }))),
        }
        sync::set_state(cx.conn, mod_id, &state).map_err(calls::internal)?;
        Ok(sync_due(json!({ "kept": true })))
    })
    .await?;
    Ok(Reply::value(value))
}

/// `ui.openCalendarSync()`: PM's own window, where the person turns it on or off.
pub(super) fn open(args: &Value) -> Result<Reply, ModError> {
    no_args(args)?;
    Ok(Reply::Page {
        action: PageAction::UiOpenCalendarSync,
        args: json!({}),
    })
}

/// Tell `mod_id`'s frames that `calendar.sync.get` answers something else now.
pub fn calendar_sync_changed<H: Host>(host: &H, mod_id: ModId) -> Emitted {
    emit_with(host, CALENDAR_SYNC_CHANGED, &Audience::Mod(mod_id), |_| {
        Ok(vec![json!({})])
    })
}

/// The name of the mod `mod_id` while its list may go to a calendar: installed, running and still allowed.
pub fn may_sync_calendar(
    conn: &rusqlite::Connection,
    mod_id: &str,
    engine_sealed: bool,
) -> PmResult<Option<String>> {
    let Ok(id) = ModId::parse(mod_id) else {
        return Ok(None);
    };
    let Some(facts) = grants::read_mod(conn, &id)? else {
        return Ok(None);
    };
    if facts.running().is_err() || grants::check(conn, &facts, PERMISSION, engine_sealed).is_err() {
        return Ok(None);
    }
    let name = conn.query_row("SELECT name FROM mods WHERE id = ?1", [mod_id], |r| {
        r.get(0)
    })?;
    Ok(Some(name))
}
