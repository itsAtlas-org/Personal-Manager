// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The reminders on Focus that put facts together (#148): this reads the facts, `crate::adds_up` has the
//! rules. Beside `commands::mail_people` the one place where the address book and the mail meet, and like
//! there nothing of it is stored, logged, or told to a model, a mod or a connected app (INVARIANTS.md I-40,
//! I-47). The mail is read for the vault's owner alone; anybody else gets the reminders without it.

use std::collections::HashSet;

use chrono::{DateTime, Days, Duration, NaiveDate, Timelike, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;
use serde::Deserialize;
use tauri::{AppHandle, Manager, Window};

use super::shared::{require_people_main_window, resolve_zone};
use super::vaults::owns_vault;
use crate::adds_up::{self, Facts, Letter, Meeting, Reminder, Thing, Waits, AHEAD, LETTER_DAYS};
use crate::assistant::cite::Target;
use crate::blocking::spawn_blocking_result;
use crate::calendar::{self, CalendarEvent};
use crate::error::{Error, Result};
use crate::event_projects;
use crate::focus_shown::{self, Away};
use crate::mail::store::{self, Waiting};
use crate::people::for_reminders::{on_projects, Everybody};
use crate::people::on_tasks;
use crate::{clock, milestones, projects, tasks, AppState};

/// Far more than anybody has in the days it looks at.
const EVENTS_MOST: usize = 500;

/// What adds up today, the most pressing first, without what the person put away.
#[tauri::command]
pub async fn what_adds_up(window: Window, app: AppHandle) -> Result<Vec<Reminder>> {
    require_people_main_window(&window)?;
    spawn_blocking_result("what adds up", move || {
        let mail = owns_vault(&app);
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        reminders(&conn, Utc::now(), mail)
    })
    .await
}

/// For how long a reminder goes.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PutAway {
    /// "Not today".
    Today,
    /// "Got it": until it rests on something else.
    AsItIs,
    /// Undo of either.
    Back,
}

/// Put the reminder `key` away, or take that back.
#[tauri::command]
pub fn put_away_what_adds_up(
    window: Window,
    state: tauri::State<'_, AppState>,
    key: String,
    going: PutAway,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    put_away(&conn, Utc::now(), &key, going)
}

fn put_away(conn: &Connection, now: DateTime<Utc>, key: &str, going: PutAway) -> Result<()> {
    if !focus_shown::is_key(key) {
        return Err(Error::Other("PM doesn't know that reminder.".into()));
    }
    let today = clock::today_in_at(resolve_zone(conn), now);
    match going {
        PutAway::Today => focus_shown::hide(conn, key, Away::Until(today + Days::new(1))),
        PutAway::AsItIs => focus_shown::hide(conn, key, Away::ForGood),
        PutAway::Back => focus_shown::unhide(conn, key),
    }
}

/// What adds up at `now`, with the facts from the `mail` if it may be read. It needs no page that asks: what
/// speaks up by itself reads the same list, and a reminder goes by the same key wherever it was put away.
pub(crate) fn reminders(
    conn: &Connection,
    now: DateTime<Utc>,
    mail: bool,
) -> Result<Vec<Reminder>> {
    let facts = read(conn, now, mail)?;
    let today = facts.today.to_string();
    let mut out = Vec::new();
    for reminder in adds_up::reminders(&facts) {
        if !focus_shown::is_hidden(conn, &reminder.key, &today)? {
            out.push(reminder);
        }
    }
    Ok(out)
}

fn read(conn: &Connection, now: DateTime<Utc>, mail: bool) -> Result<Facts> {
    let zone = resolve_zone(conn);
    let local = now.with_timezone(&zone);
    let today = clock::today_in_at(zone, now);
    let everybody = Everybody::load(conn)?;
    let (meetings, booked) = coming(conn, &everybody, today, now, zone)?;
    Ok(Facts {
        today,
        now: local.hour() * 60 + local.minute(),
        things: things(conn, today)?,
        letters: if mail {
            letters(conn, &everybody, now, zone)?
        } else {
            Vec::new()
        },
        meetings,
        booked,
        on_projects: on_projects(conn)?,
    })
}

fn letters(
    conn: &Connection,
    everybody: &Everybody,
    now: DateTime<Utc>,
    zone: Tz,
) -> Result<Vec<Letter>> {
    let names = event_projects::offered(conn)?;
    let mut out = Vec::new();
    for mail in store::unanswered(conn, now - Duration::days(LETTER_DAYS as i64))? {
        let Some(on) = day_of(&mail.at, zone) else {
            continue;
        };
        let project = event_projects::guess(&mail.subject, &names).map(str::to_owned);
        let mut seen = HashSet::new();
        for with in mail.with.iter().filter_map(|a| everybody.by_address(a)) {
            if seen.insert(with.id) {
                out.push(Letter {
                    id: mail.id,
                    with: with.clone(),
                    waits: match mail.waits {
                        Waiting::You => Waits::You,
                        Waiting::Others => Waits::Them,
                    },
                    subject: mail.subject.trim().to_owned(),
                    on,
                    project: project.clone(),
                });
            }
        }
    }
    Ok(out)
}

/// The open tasks and milestones of what is going on.
fn things(conn: &Connection, today: NaiveDate) -> Result<Vec<Thing>> {
    let day = |text: Option<&str>| text?.get(..10)?.parse::<NaiveDate>().ok();
    let today = today.to_string();
    let mut people = on_tasks::by_task(conn, None)?;
    let mut out = Vec::new();
    // A milestone whose work stands in tasks is told by those.
    let mut in_tasks = HashSet::new();
    let milestones = milestones::list_all(conn, &today)?;
    let linked: HashSet<i64> = milestones
        .iter()
        .filter(|m| m.calendar_linked)
        .map(|m| m.id)
        .collect();
    for task in tasks::list(conn, None, &today)? {
        if task.status == tasks::STATUS_DONE || task.parked || task.project_archived {
            continue;
        }
        in_tasks.extend(task.milestone_id);
        out.push(Thing {
            target: Target::Task { id: task.id },
            due: day(task.effective_deadline.as_deref()),
            until_event: task.deadline_from == tasks::FROM_EVENT
                || (task.deadline_from == tasks::FROM_MILESTONE
                    && task.milestone_id.is_some_and(|id| linked.contains(&id))),
            begun: task.status != tasks::STATUS_TODO,
            people: people
                .remove(&task.id)
                .unwrap_or_default()
                .iter()
                .map(|p| p.id)
                .collect(),
            title: task.title,
            project: task.project_name,
        });
    }
    let archived: HashSet<String> = projects::archived_names(conn)?.into_iter().collect();
    for milestone in milestones {
        if milestone.is_met()
            || in_tasks.contains(&milestone.id)
            || archived.contains(&milestone.project_name)
        {
            continue;
        }
        out.push(Thing {
            target: Target::Milestone {
                id: milestone.id,
                project: milestone.project_name.clone(),
            },
            due: day(milestone.due_date.as_deref()),
            until_event: milestone.calendar_linked,
            // One nobody gave a status says nothing of whether it is begun.
            begun: milestone.status.as_deref() != Some("not_started"),
            people: Vec::new(),
            // One nobody named stands for its project, as at the top of Focus.
            title: if milestone.label == "deadline" {
                milestone.project_name.clone()
            } else {
                milestone.label
            },
            project: Some(milestone.project_name),
        });
    }
    Ok(out)
}

type Booked = Vec<(NaiveDate, u32, u32)>;

/// The next days' events: those still to begin with somebody in People on them, and what takes time.
fn coming(
    conn: &Connection,
    everybody: &Everybody,
    today: NaiveDate,
    now: DateTime<Utc>,
    zone: Tz,
) -> Result<(Vec<Meeting>, Booked)> {
    let (mut meetings, mut booked) = (Vec::new(), Vec::new());
    // The day after the last counts too: an agenda ends at midnight UTC, and not every day does.
    for row in calendar::agenda_from(conn, today, AHEAD as i64 + 1, EVENTS_MOST, zone)? {
        if row.declined {
            continue;
        }
        let ev = row.event;
        let Some(day) = day_of(&ev.start, zone) else {
            continue;
        };
        if !ev.all_day && ev.show_as.as_deref() != Some("free") {
            booked.extend(minutes_of(&ev, zone));
        }
        let to_come = match instant(&ev.start) {
            Some(at) if !ev.all_day => at > now,
            _ => day >= today,
        };
        if !to_come {
            continue;
        }
        // The agenda leaves the guests out.
        let Some(whole) = calendar::event_by_id(conn, &ev.id)? else {
            continue;
        };
        let with = everybody.at(conn, &whole)?;
        if !with.is_empty() {
            meetings.push(Meeting {
                id: ev.id,
                title: ev.summary,
                start: ev.start,
                all_day: ev.all_day,
                day,
                with,
            });
        }
    }
    Ok((meetings, booked))
}

/// When a timed event stands in each of its days, in minutes.
fn minutes_of(ev: &CalendarEvent, zone: Tz) -> Booked {
    let Some((from, to)) = instant(&ev.start).zip(ev.end.as_deref().and_then(instant)) else {
        return Vec::new();
    };
    let (from, to) = (from.with_timezone(&zone), to.with_timezone(&zone));
    let minute = |t: DateTime<Tz>| t.hour() * 60 + t.minute();
    from.date_naive()
        .iter_days()
        .take_while(|day| *day <= to.date_naive())
        .take(AHEAD as usize + 1)
        .map(|day| {
            let began = if day == from.date_naive() {
                minute(from)
            } else {
                0
            };
            let ended = if day == to.date_naive() {
                minute(to)
            } else {
                24 * 60
            };
            (day, began, ended)
        })
        .collect()
}

fn instant(text: &str) -> Option<DateTime<Utc>> {
    let at = DateTime::parse_from_rfc3339(text).ok()?;
    Some(at.with_timezone(&Utc))
}

fn day_of(text: &str, zone: Tz) -> Option<NaiveDate> {
    clock::zone_date_of(text, zone).parse().ok()
}

#[cfg(test)]
#[path = "adds_up_tests.rs"]
mod tests;
