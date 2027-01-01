// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! `focus.panel.set` (#1309): the lines of a mod's panel on Focus. PM keeps them and draws them itself
//! (`mod_focus_lines`, read by `mods::focus`), so they stay when the mod's tab is closed.
//!
//! It is built as `calendar.overlay.set` is ([`super::overlay_calls`]): the lines sent are the whole panel,
//! replaced in one transaction; the row is `storage` and the gate is the installed manifest declaring
//! `contributions['focus.panel']`; and it **refuses bad input and never repairs it**. At most
//! [`limits::FOCUS_MAX_LINES`] lines ([`limits::FOCUS_STRIP_MAX_LINES`] for a strip), each with an id of its own, a `text` of 1 to
//! [`limits::FOCUS_TEXT_MAX_CHARS`] characters, a `detail` of 1 to [`limits::FOCUS_DETAIL_MAX_CHARS`] or
//! none, both one plain line, and a `url` or none.
//!
//! A `url` is for a mod whose manifest asks for `links`, and passes `shell.openLink`'s rules here and again
//! when the person presses the line. Whether `links` is on is asked only then: somebody who turned it off
//! still gets the lines, and they open the mod's tab.
//!
//! **A line can be there for a while only** (API 1.20): `from` and `until` are instants, either or both, and PM draws the
//! line between them without asking the mod. A line about a meeting is gone when the meeting is. A strip shows each of
//! its lines on a day PM picks, so its lines have none.
//!
//! **PM says when a mod last sent its lines**, so sending the same ones again is news too: "still these, as
//! of now". A mod that sends them in a loop is kept from filling the disk and the page with it: the same
//! lines are written again only once the stored ones are [`STALE_SECS`] old.

use std::collections::HashSet;

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, types::ValueRef, Connection};
use serde::Deserialize;
use serde_json::{json, Value};

use super::calls::{self, focus_changed, quiet};
use super::handlers::parse;
use super::link_calls::check_link;
use super::overlay_calls::id_ok;
use super::{limits, Authorised, Code, Host, ModError, Reply};
use crate::mods::focus::is_strip;
use crate::mods::package::user_line_fault;

/// How old the stored lines are before the same ones, sent again, move the time PM shows.
const STALE_SECS: i64 = 60;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetArgs {
    items: Vec<ItemArgs>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ItemArgs {
    id: String,
    text: String,
    detail: Option<String>,
    url: Option<String>,
    from: Option<String>,
    until: Option<String>,
}

/// One line, checked. `url` is the parsed address, which is the only one PM ever opens.
struct Item {
    id: String,
    text: String,
    detail: Option<String>,
    url: Option<String>,
    /// Instants, in UTC and as long as each other, so that what is stored is what is compared.
    from: Option<String>,
    until: Option<String>,
}

/// An instant as PM stores it.
fn instant(raw: &str, what: &str) -> Result<String, ModError> {
    DateTime::parse_from_rfc3339(raw)
        .map(|at| at.to_utc().to_rfc3339_opts(SecondsFormat::Secs, true))
        .ok()
        // A year with more or fewer digits than four would sort in the wrong place.
        .filter(|at| at.len() == "2026-12-01T09:00:00Z".len())
        .ok_or_else(|| refused(what))
}

fn refused(what: &str) -> ModError {
    ModError::bad_args(format!("A Focus line's {what} is not allowed."))
}

fn line(raw: &str, max: usize, what: &str) -> Result<String, ModError> {
    user_line_fault(raw, max, false).map_err(|_| refused(what))?;
    Ok(raw.to_owned())
}

fn check_count(lines: usize, most: usize) -> Result<(), ModError> {
    if lines <= most {
        return Ok(());
    }
    Err(ModError::bad_args(format!(
        "This mod may put at most {most} lines on Focus."
    )))
}

/// The whole panel, or the first thing wrong with it.
fn check_items(raw: Vec<ItemArgs>) -> Result<Vec<Item>, ModError> {
    // What no mod may send; a panel's own limit waits for its manifest ([`set`]).
    check_count(raw.len(), limits::FOCUS_STRIP_MAX_LINES)?;
    let mut seen = HashSet::new();
    raw.into_iter()
        .map(|i| {
            // The overlay's ids: one plain line of at most 200 characters.
            if !id_ok(&i.id) {
                return Err(refused("id"));
            }
            if !seen.insert(i.id.clone()) {
                return Err(ModError::bad_args(
                    "A Focus line's id may be used only once.",
                ));
            }
            let from = i.from.map(|at| instant(&at, "from")).transpose()?;
            let until = i.until.map(|at| instant(&at, "until")).transpose()?;
            if from.is_some() && until.is_some() && from >= until {
                return Err(refused("until"));
            }
            Ok(Item {
                from,
                until,
                text: line(&i.text, limits::FOCUS_TEXT_MAX_CHARS, "text")?,
                detail: i
                    .detail
                    .map(|d| line(&d, limits::FOCUS_DETAIL_MAX_CHARS, "detail"))
                    .transpose()?,
                url: i
                    .url
                    // Asked again of the parsed form, which can be the longer one.
                    .map(|u| check_link(check_link(&u)?.as_str()).map(|u| u.to_string()))
                    .transpose()?,
                id: i.id,
            })
        })
        .collect()
}

/// Whether what is stored for `mod_id` is `items` already, in this order, sent within [`STALE_SECS`] of
/// `now`. A row written past the call, whatever its cells hold, is a difference, so a set heals it.
fn stored_is(
    conn: &Connection,
    mod_id: &str,
    items: &[Item],
    now: DateTime<Utc>,
) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(
        "SELECT id, text, detail, url, updated_at, shows_from, shows_until FROM mod_focus_lines \
          WHERE mod_id = ?1 ORDER BY rowid",
    )?;
    let mut rows = stmt.query([mod_id])?;
    let text = |s: &str, v: ValueRef<'_>| v == ValueRef::Text(s.as_bytes());
    for i in items {
        let Some(row) = rows.next()? else {
            return Ok(false);
        };
        let may = |s: &Option<String>, v: ValueRef<'_>| match s {
            Some(s) => text(s, v),
            None => v == ValueRef::Null,
        };
        let fresh = match row.get_ref(4)? {
            ValueRef::Text(at) => std::str::from_utf8(at)
                .ok()
                .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
                .is_some_and(|at| (0..STALE_SECS).contains(&(now - at.to_utc()).num_seconds())),
            _ => false,
        };
        if !(fresh
            && text(&i.id, row.get_ref(0)?)
            && text(&i.text, row.get_ref(1)?)
            && may(&i.detail, row.get_ref(2)?)
            && may(&i.url, row.get_ref(3)?)
            && may(&i.from, row.get_ref(5)?)
            && may(&i.until, row.get_ref(6)?))
        {
            return Ok(false);
        }
    }
    Ok(rows.next()?.is_none())
}

/// `focus.panel.set({items: [{id, text, detail?, url?, from?, until?}]})` → `{count}`.
pub(super) async fn set<H: Host>(
    host: &H,
    auth: &Authorised,
    args: &Value,
) -> Result<Reply, ModError> {
    let SetArgs { items } = parse(args)?;
    let items = check_items(items)?;
    let value = calls::write(host, auth, move |cx| {
        if !cx.facts.contributions.contains("focus.panel") {
            return Err(ModError::new(
                Code::NotGranted,
                "This mod hasn't declared a panel on Focus.",
            ));
        }
        if items.iter().any(|i| i.url.is_some()) && !cx.facts.declared.contains("links") {
            return Err(ModError::new(
                Code::NotGranted,
                "This mod didn't ask for the permission to open links.",
            ));
        }
        let mod_id = cx.auth.ticket.mod_id.as_str();
        if !is_strip(cx.conn, mod_id).map_err(ModError::internal)? {
            check_count(items.len(), limits::FOCUS_MAX_LINES)?;
        } else if items.iter().any(|i| i.from.is_some() || i.until.is_some()) {
            return Err(ModError::bad_args(
                "A line of the strip can't say from when until when it is shown.",
            ));
        }
        let count = json!({"count": items.len()});
        let now = Utc::now();
        if stored_is(cx.conn, mod_id, &items, now).map_err(ModError::internal)? {
            return Ok(quiet(count));
        }
        cx.conn
            .execute(
                "DELETE FROM mod_focus_lines WHERE mod_id = ?1",
                params![mod_id],
            )
            .map_err(ModError::internal)?;
        let mut insert = cx
            .conn
            .prepare(
                "INSERT INTO mod_focus_lines(mod_id, id, text, detail, url, updated_at, shows_from, shows_until) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .map_err(ModError::internal)?;
        let at = now.to_rfc3339_opts(SecondsFormat::Secs, true);
        for i in &items {
            insert
                .execute(params![
                    mod_id, i.id, i.text, i.detail, i.url, at, i.from, i.until
                ])
                .map_err(ModError::internal)?;
        }
        Ok(focus_changed(count))
    })
    .await?;
    Ok(Reply::value(value))
}
