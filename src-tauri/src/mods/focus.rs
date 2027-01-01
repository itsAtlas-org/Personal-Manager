// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Focus draws for the installed mods (#1309): one panel for each that declares `focus.panel`, from
//! the lines it published (`focus.panel.set`), never by running its code. So a mod's lines are there
//! before its tab was opened, and what is drawn is PM's text, not a mod's markup.
//!
//! **Only a mod that runs has a panel.** A pause, by whoever, leaves its lines in the table and out of
//! sight, so they are back with the mod.
//!
//! What a shared vault's member can write past the call is bounded as [`super::overlay`] bounds it: the
//! read is limited in SQL, by rows and by the length of each cell, and what doesn't hold to the call's
//! rules draws nothing. It never fails Focus.
//!
//! **An address is opened from here**, by the mod's id and the line's: the page is told only which site it
//! is, and never sends an address back but to say which one the person agreed to. It goes through
//! `shell.openLink`'s own rules (`check_link`, the `links` permission as it stands at that moment, and
//! PM's question for a mod that isn't first party).

pub mod strip;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Webview};

use super::api::limits::{
    FOCUS_DETAIL_MAX_CHARS, FOCUS_ID_MAX_CHARS, FOCUS_MAX_LINES, FOCUS_TEXT_MAX_CHARS,
    LINK_MAX_BYTES,
};
use super::api::permissions::{confirm_each_time, ConfirmKind};
use super::api::{check_link, grants, link_question, overlay_id_ok, Host};
use super::ids::ModId;
use super::overlay::{declaring, Declaring, Which};
use super::package::user_line_fault;
use super::refs::is_wrong_type;
use super::tab::commands::blocking;
use super::tab::error::{Code, ModsError, Result as ModsResult};
use crate::error::Result;

/// Sent to the main window when what [`panels`] answers may have changed: a mod published, or was
/// installed, removed, paused or resumed. Carries nothing; the page's answer is to read again.
pub const PANELS_CHANGED: &str = "focus://panels-changed";

/// The most rows read of one mod, in times its cap: room for a planted run of rows that draw nothing.
const READ_TIMES: usize = 5;

/// One mod's panel, as `focus_panels` answers it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Panel {
    pub mod_id: String,
    /// The mod's words for its panel.
    pub label: String,
    /// Its tab's name, when it has one to open.
    pub tab: Option<String>,
    /// When the mod last sent its lines, UTC. None while there are none.
    pub updated_at: Option<String>,
    pub lines: Vec<Line>,
    /// A press on a line without an address opens the mod's page here, in the panel, and not its tab: the shape
    /// `page`. Nothing of the mod runs before that press.
    pub opens_here: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Line {
    pub id: String,
    pub text: String,
    pub detail: Option<String>,
    /// The site a press on it opens, or none when it opens no address.
    pub site: Option<String>,
    /// From when until when it stands there. The page keeps to it, by its own clock: a line comes and goes while
    /// Focus is open.
    pub from: Option<String>,
    pub until: Option<String>,
}

/// Whether the lines of `mod_id` are for the strip along the top ([`strip`]) and not a panel: what its
/// installed manifest says.
pub(super) fn is_strip(conn: &Connection, mod_id: &str) -> rusqlite::Result<bool> {
    is_shaped(conn, mod_id, "strip")
}

fn is_shaped(conn: &Connection, mod_id: &str, shape: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT CASE WHEN json_valid(manifest) \
                     THEN json_extract(manifest, '$.contributions.\"focus.panel\".shape') IS ?2 \
                     ELSE 0 END \
           FROM mods WHERE id = ?1",
        [mod_id, shape],
        |r| r.get(0),
    )
    .optional()
    .map(|found| found.unwrap_or(false))
}

/// Tell the main window to read [`panels`] and the strip again. Call it with no DB guard held.
pub fn announce_changed(app: &AppHandle) {
    let _ = app.emit_to(super::MAIN_LABEL, PANELS_CHANGED, ());
}

/// Every panel, by mod id, with or without lines. A strip isn't one.
pub fn panels(conn: &Connection, engine_sealed: bool) -> Result<Vec<Panel>> {
    drawing(conn, false)?
        .into_iter()
        .map(|m| {
            let (updated_at, lines) = lines_of(conn, &m.id, engine_sealed, FOCUS_MAX_LINES)?;
            Ok(Panel {
                opens_here: is_shaped(conn, m.id.as_str(), "page")?,
                mod_id: m.id.as_str().to_owned(),
                label: m.label,
                tab: m.tab,
                updated_at,
                lines,
            })
        })
        .collect()
}

/// The running mods with a panel, or those with a strip.
fn drawing(conn: &Connection, strips: bool) -> Result<Vec<Declaring>> {
    let mut mods = declaring(conn, "focus.panel", Which::Running)?;
    let mut fault = None;
    mods.retain(|m| match is_strip(conn, m.id.as_str()) {
        Ok(strip) => strip == strips,
        Err(e) => {
            fault.get_or_insert(e);
            false
        }
    });
    fault.map_or(Ok(mods), |e| Err(e.into()))
}

/// The first `most` of `id`'s stored lines in the order it sent them, and when that was.
fn lines_of(
    conn: &Connection,
    id: &ModId,
    engine_sealed: bool,
    most: usize,
) -> Result<(Option<String>, Vec<Line>)> {
    let mut stmt = conn.prepare(
        "SELECT substr(id, 1, ?2), substr(text, 1, ?3), substr(detail, 1, ?4), \
                substr(url, 1, ?5), substr(updated_at, 1, 40), substr(shows_from, 1, 40), \
                substr(shows_until, 1, 40) \
           FROM mod_focus_lines WHERE mod_id = ?1 ORDER BY rowid LIMIT ?6",
    )?;
    // One more than each may hold, so a longer one still fails its rule.
    let rows = stmt.query_map(
        params![
            id.as_str(),
            (FOCUS_ID_MAX_CHARS + 1) as i64,
            (FOCUS_TEXT_MAX_CHARS + 1) as i64,
            (FOCUS_DETAIL_MAX_CHARS + 1) as i64,
            (LINK_MAX_BYTES + 1) as i64,
            (most * READ_TIMES) as i64
        ],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                (
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ),
            ))
        },
    )?;
    let links = links_allowed(conn, id, engine_sealed)?.is_some();
    let mut updated: Option<String> = None;
    let mut lines = Vec::new();
    for row in rows {
        // A cell that isn't text draws nothing; a database that fails is an error.
        let (line, text, detail, url, at, (from, until)) = match row {
            Ok(row) => row,
            Err(e) if is_wrong_type(&e) => continue,
            Err(e) => return Err(e.into()),
        };
        if lines.len() == most
            || !overlay_id_ok(&line)
            || user_line_fault(&text, FOCUS_TEXT_MAX_CHARS, false).is_err()
            || ![&from, &until]
                .into_iter()
                .flatten()
                .all(|at| is_instant(at))
        {
            continue;
        }
        if is_instant(&at) && updated.as_ref() < Some(&at) {
            updated = Some(at);
        }
        lines.push(Line {
            id: line,
            text,
            detail: detail.filter(|d| user_line_fault(d, FOCUS_DETAIL_MAX_CHARS, false).is_ok()),
            site: url
                .filter(|_| links)
                .and_then(|u| check_link(&u).ok()?.host_str().map(str::to_owned)),
            from,
            until,
        });
    }
    Ok((updated, lines))
}

fn is_instant(text: &str) -> bool {
    chrono::DateTime::parse_from_rfc3339(text).is_ok()
}

/// The mod, when it runs, has a panel and may open links as things stand now.
fn links_allowed(
    conn: &Connection,
    id: &ModId,
    engine_sealed: bool,
) -> Result<Option<grants::ModFacts>> {
    Ok(grants::read_mod(conn, id)?.filter(|facts| {
        facts.running().is_ok()
            && facts.contributions.contains("focus.panel")
            && grants::check(conn, facts, "links", engine_sealed).is_ok()
    }))
}

/// What a press on a line comes to.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Press {
    Open(String),
    /// PM asks first, about this address: a mod that isn't first party (`shell.openLink`'s rule).
    Ask(String),
    /// There is no such line any more, or nothing for it to open.
    Nothing,
}

/// `agreed` is the address the person said yes to, if they were asked: the mod may have put another one
/// under the same line since, and then they are asked about that.
fn press(
    conn: &Connection,
    id: &ModId,
    line: &str,
    agreed: Option<&str>,
    engine_sealed: bool,
) -> Result<Press> {
    let Some(facts) = links_allowed(conn, id, engine_sealed)? else {
        return Ok(Press::Nothing);
    };
    let stored: Option<Option<String>> = conn
        .query_row(
            "SELECT CASE WHEN typeof(url) = 'text' AND length(url) <= ?3 THEN url END \
               FROM mod_focus_lines WHERE mod_id = ?1 AND id = ?2",
            params![id.as_str(), line, LINK_MAX_BYTES as i64],
            |r| r.get(0),
        )
        .optional()?;
    let Some(address) = stored.flatten().and_then(|u| check_link(&u).ok()) else {
        return Ok(Press::Nothing);
    };
    let address = address.to_string();
    Ok(
        if confirm_each_time(facts.tier, ConfirmKind::Link) && agreed != Some(address.as_str()) {
            Press::Ask(address)
        } else {
            Press::Open(address)
        },
    )
}

/// What `open_focus_line` answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Opened {
    /// The browser was started.
    pub opened: bool,
    /// PM's question, when it asks first.
    pub ask: Option<Ask>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Ask {
    /// Sent back with a yes.
    pub address: String,
    /// The question and the address as `ModConfirmDialog` draws them.
    pub summary: String,
}

/// The mods' panels on Focus.
#[tauri::command]
pub async fn focus_panels(webview: Webview) -> ModsResult<Vec<Panel>> {
    blocking(&webview, |app| {
        let conn = app.store().conn().map_err(ModsError::internal)?;
        panels(&conn, app.engine_sealed()).map_err(ModsError::internal)
    })
    .await
}

/// Open the address a line of a mod's panel stands for.
#[tauri::command]
pub async fn open_focus_line(
    webview: Webview,
    mod_id: String,
    line_id: String,
    agreed: Option<String>,
) -> ModsResult<Opened> {
    blocking(&webview, move |app| {
        let id = ModId::parse(&mod_id).map_err(|e| ModsError::bad_request(e.to_string()))?;
        // The guard is held to the end, so no uninstall lands between the check and the browser (which is
        // only started, never waited for).
        let conn = app.store().conn().map_err(ModsError::internal)?;
        match press(&conn, &id, &line_id, agreed.as_deref(), app.engine_sealed())
            .map_err(ModsError::internal)?
        {
            Press::Open(address) => Ok(Opened {
                opened: app.open_link(&address),
                ask: None,
            }),
            Press::Ask(address) => Ok(Opened {
                opened: false,
                ask: Some(Ask {
                    summary: link_question(&address),
                    address,
                }),
            }),
            Press::Nothing => Err(ModsError::new(
                Code::Changed,
                "That line has nothing to open any more.",
            )),
        }
    })
    .await
}

#[cfg(test)]
mod tests;
