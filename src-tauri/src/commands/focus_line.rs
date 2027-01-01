// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The line on top of Focus: PM's own for the day ([`crate::assistant::pick`]) while the assistant is on, else a
//! mod's ([`crate::mods::focus::strip`]), and what the person can do with it (#1272, #1514). Nothing here
//! calls a model.

use chrono::{DateTime, NaiveDate, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Window};

use crate::assistant::changes::{self, Change, Draft, From, Origin, Proposed};
use crate::assistant::cite::Target;
use crate::assistant::pick;
use crate::assistant::{Small, Switches};
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::focus_shown::{self, Away};
use crate::mods::focus::{announce_changed, strip, Line};
use crate::mods::EngineState;
use crate::{clock, AppState};

use super::assistant_bundle::require_main_window;
use super::assistant_changes::{require_on, write};
use super::assistant_report::{picks_by_itself, plan_date};
use super::shared::resolve_zone;

/// What the strip shows.
#[derive(Debug, Serialize)]
pub struct StripLine {
    /// Whose line it is; none for PM's own.
    pub from: Option<strip::From>,
    pub line: Line,
    /// What it is sent away by.
    pub key: String,
    /// What the entry says of itself, for PM's own.
    pub pick: Option<Details>,
}

/// Outside text, shown as plain text.
#[derive(Debug, Serialize)]
pub struct Details {
    pub why: String,
    pub check: String,
    pub source: String,
    /// The name of the document it stands in, and its address in PM while PM has it.
    pub place: String,
    pub document: Option<String>,
    pub link: Option<String>,
}

/// Where and when a line is looked up.
struct Today {
    now: DateTime<Utc>,
    zone: chrono_tz::Tz,
    /// PM's own changes with the plan, a mod's at midnight.
    pick: NaiveDate,
    civil: String,
    on: bool,
}

impl Today {
    fn read(conn: &Connection, device: &str) -> Result<Self> {
        let now = Utc::now();
        let zone = resolve_zone(conn);
        Ok(Self {
            now,
            zone,
            pick: plan_date(conn, now)?,
            civil: clock::today_sql_in_at(zone, now),
            on: Switches::read(conn, device)?.on,
        })
    }

    fn line(&self, conn: &Connection, engine_sealed: bool) -> Result<Option<StripLine>> {
        let picked = if self.on {
            pick::current(conn, self.now, self.pick)?
        } else {
            None
        };
        if let Some(line) = picked {
            return Ok(Some(of_pm(line)));
        }
        let shown = strip::today(conn, engine_sealed, &self.civil)?;
        Ok(shown.map(|s| StripLine {
            from: Some(s.from),
            line: s.line,
            key: s.key,
            pick: None,
        }))
    }
}

fn of_pm(line: pick::Line) -> StripLine {
    StripLine {
        from: None,
        line: Line {
            id: line.key.clone(),
            text: line.text,
            detail: Some(line.says).filter(|s| !s.is_empty()),
            site: line.link.as_deref().and_then(site_of),
            from: None,
            until: None,
        },
        key: line.key,
        pick: Some(Details {
            why: line.why,
            check: line.check,
            source: line.source,
            place: line.place,
            document: line.document.map(|id| Target::Document { id }.href()),
            link: line.link,
        }),
    }
}

fn site_of(link: &str) -> Option<String> {
    let url = reqwest::Url::parse(link).ok()?;
    Some(url.host_str()?.to_owned())
}

/// Run `work` on the open store, off the UI's thread, with whether the engine is sealed.
async fn on_the_store<T: Send + 'static>(
    window: &Window,
    work: impl FnOnce(&Connection, &Today, bool) -> Result<T> + Send + 'static,
) -> Result<T> {
    require_main_window(window)?;
    let app = window.app_handle().clone();
    spawn_blocking_result("the line of the day", move || {
        let device = crate::location::commands::this_device(&app)?;
        let sealed = app
            .try_state::<EngineState>()
            .is_some_and(|engine| engine.engine_sealed());
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let today = Today::read(&conn, &device)?;
        work(&conn, &today, sealed)
    })
    .await
}

/// The line along the top of Focus today, if there is one.
#[tauri::command]
pub async fn focus_strip(window: Window) -> Result<Option<StripLine>> {
    on_the_store(&window, |conn, today, sealed| today.line(conn, sealed)).await
}

/// For how long a line goes.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Going {
    /// "Later": a week.
    Later,
    /// "Don't show again".
    ForGood,
    /// Undo of either.
    Back,
}

/// Send the line `key` away, or bring it back. The page hears that there may be another.
#[tauri::command]
pub async fn send_focus_line_away(window: Window, key: String, going: Going) -> Result<()> {
    on_the_store(&window, move |conn, today, _| go(conn, today, &key, going)).await?;
    announce_changed(window.app_handle());
    Ok(())
}

fn go(conn: &Connection, today: &Today, key: &str, going: Going) -> Result<()> {
    if !focus_shown::is_key(key) {
        return Err(Error::Other("PM doesn't know that line.".into()));
    }
    let away = match going {
        Going::Later => Away::Until(pick::later(today.pick)),
        Going::ForGood => Away::ForGood,
        Going::Back => {
            focus_shown::unhide(conn, key)?;
            if !(today.on && pick::put_back(conn, today.now, today.pick, key)?) {
                strip::put_back(conn, &today.civil, key)?;
            }
            return Ok(());
        }
    };
    focus_shown::hide(conn, key, away)?;
    if today.on {
        pick::replace(conn, today.now, today.zone, today.pick, key)?;
    }
    Ok(())
}

/// "Make it a task": PM's line as a suggestion the person says yes to, like all of the assistant's (I-46).
#[tauri::command]
pub async fn focus_pick_task(window: Window, key: String) -> Result<Proposed> {
    require_main_window(&window)?;
    write(window, move |conn, switches, now| {
        require_on(switches)?;
        let at = Utc::now();
        let line = pick::current(conn, at, plan_date(conn, at)?)?
            .filter(|l| l.key == key)
            .ok_or_else(|| Error::Other("That line isn't there any more.".into()))?;
        let origin = Origin::of(From::Pick);
        let drafts = vec![task_of(line)];
        // The words are the entry's, not the person's, so this asks whatever they chose for small things.
        let mut proposed = changes::propose(
            conn,
            origin,
            "The line of the day",
            drafts,
            Small::Ask,
            now,
            None,
        )?;
        let after = std::mem::take(&mut proposed.after);
        Ok((proposed, after))
    })
    .await
}

fn task_of(line: pick::Line) -> Draft {
    let words = if line.why.is_empty() {
        line.says
    } else {
        line.why
    };
    let why: Vec<String> = [Some(words), line.link]
        .into_iter()
        .flatten()
        .filter(|w| !w.is_empty())
        .collect();
    Draft {
        change: Change::AddTask {
            title: line.text,
            why: (!why.is_empty()).then(|| why.join(" ")),
            project: None,
            milestone_id: None,
            do_start: None,
            do_end: None,
            deadline: None,
        },
        reason: String::new(),
        based_on: vec![line.place],
    }
}

/// The schedule's, after the plan's turn: a line for today where no plan picks one.
pub(crate) async fn pick_the_line_if_due(app: &AppHandle) {
    let of = app.clone();
    let picked = spawn_blocking_result("the line of the day", move || {
        let state = of.state::<AppState>();
        if state.sync_active() {
            return Ok(false);
        }
        let device = crate::location::commands::this_device(&of)?;
        let conn = state.conn()?;
        let today = Today::read(&conn, &device)?;
        if !today.on || !picks_by_itself(&conn, today.now)? {
            return Ok(false);
        }
        pick::by_itself(&conn, today.now, today.zone, today.pick)
    })
    .await;
    // A vault that is locked or closing has nothing to pick from; the next turn tries again.
    if picked.unwrap_or(false) {
        announce_changed(app);
    }
}

#[cfg(test)]
#[path = "focus_line_tests.rs"]
mod tests;
