// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the assistant suggests, the person's yes or no, and the log with its undo (#1445): thin commands
//! over [`crate::assistant::changes`], which says why each step is safe. For the main window and the small
//! briefing window, where the Focus box is too. Nothing here calls a model.
//!
//! Suggesting and saying yes need the assistant to be on, but for two things PM does without it: what the person
//! typed in the Focus box, and what PM may remember about them ([`changes::without_the_assistant`]). The log and
//! undo never need it: what it did stays the person's to take back after they switch it off.

use chrono::NaiveDate;
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

use crate::assistant::changes::{self, Change, Draft, Entry, From, Now, Origin, Outcome, Proposed};
use crate::assistant::Switches;
use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::milestones::ops::Aftermath;
use crate::own_record::asked::{self, Step};
use crate::{clock, flags, milestones, tasks, AppState};

use super::shared::{main_window_ok, resolve_zone};

/// Emitted (with `()`) after anything here changed what waits or what the log says.
pub(crate) const ASSISTANT_CHANGED: &str = "assistant://changed";

/// Tell every window that what waits or what the log says may be another thing now.
pub(crate) fn announce_assistant_changed(app: &AppHandle) {
    let _ = app.emit(ASSISTANT_CHANGED, ());
}

/// The most rows of the log one read gives.
const LOG_MOST: i64 = 100;

fn changes_window_ok(label: &str) -> bool {
    main_window_ok(label) || label == crate::tray::BRIEFING_LABEL
}

pub(super) fn require_changes_window(window: &tauri::Window) -> Result<()> {
    if changes_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "The assistant's changes can't be used from this window.".into(),
        ))
    }
}

fn require_main(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "Only PM's own window can note a change to the calendar.".into(),
        ))
    }
}

/// Run `work` on the open store, off the UI's thread.
async fn read<T: Send + 'static>(
    window: tauri::Window,
    work: impl FnOnce(&Connection, Switches) -> Result<T> + Send + 'static,
) -> Result<T> {
    require_changes_window(&window)?;
    let app: AppHandle = window.app_handle().clone();
    spawn_blocking_result("the assistant", move || {
        let device = crate::location::commands::this_device(&app)?;
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let switches = Switches::read(&conn, &device)?;
        work(&conn, switches)
    })
    .await
}

/// [`read`] for work that changes something: once the store is let go, every window hears of it.
pub(super) async fn write<T: Send + 'static>(
    window: tauri::Window,
    work: impl FnOnce(&Connection, Switches, &Now) -> Result<(T, Aftermath)> + Send + 'static,
) -> Result<T> {
    let app: AppHandle = window.app_handle().clone();
    let (answer, after) = read(window, move |conn, switches| {
        let zone = resolve_zone(conn);
        let now = Now {
            today: clock::today_sql_in(zone),
            zone,
        };
        work(conn, switches, &now)
    })
    .await?;
    after.finish(&app.state::<AppState>(), &app);
    announce_assistant_changed(&app);
    Ok(answer)
}

pub(super) fn require_on(switches: Switches) -> Result<()> {
    if switches.on {
        Ok(())
    } else {
        Err(Error::Other(
            "The assistant is off on this computer. Turn it on in Settings, under Assistant."
                .into(),
        ))
    }
}

fn may_answer(conn: &Connection, ids: &[i64], switches: Switches) -> Result<()> {
    if changes::without_the_assistant(conn, ids)? {
        return Ok(());
    }
    require_on(switches)
}

/// What came of changes that a line in the Focus box asked for, for the assistant's log (`own_record::asked`).
fn log_outcomes(conn: &Connection, outcomes: &[Outcome], done: Step) {
    for outcome in outcomes {
        match outcome {
            Outcome::Done { id } => log_ids(conn, &[*id], done, ""),
            Outcome::Changed { id, .. } => {
                log_ids(conn, &[*id], Step::Held, "it isn't as it was any more");
            }
            Outcome::Refused { id, why } => log_ids(conn, &[*id], Step::Held, why),
            // The Calendar tab tells how that went (`set_event_undone`).
            Outcome::InCalendar { .. } => {}
        }
    }
}

fn log_ids(conn: &Connection, ids: &[i64], what: Step, more: &str) {
    if !crate::own_record::keeps_asked() {
        return;
    }
    for entry in changes::entries(conn, ids).unwrap_or_default() {
        let said = [entry.about.as_str(), more].map(str::trim);
        let said = said.into_iter().filter(|s| !s.is_empty());
        log_entry(conn, &entry, what, &said.collect::<Vec<_>>().join(": "));
    }
}

fn log_entry(conn: &Connection, entry: &Entry, what: Step, said: &str) {
    if entry.origin.from == From::Focus {
        asked::step(conn, &entry.said, what, said);
    }
}

/// What waits for a yes; while the assistant is off, only what PM may remember. With it what PM saved without asking,
/// until the person has put that away ([`saw_assistant_change`]).
#[tauri::command]
pub async fn assistant_waiting(window: tauri::Window) -> Result<Vec<Entry>> {
    read(window, |conn, switches| {
        let mut waits = changes::waiting(conn)?;
        waits.retain(|entry| switches.on || entry.is_memory());
        waits.extend(changes::unseen(conn)?);
        Ok(waits)
    })
    .await
}

/// The person put away what PM saved without asking: it isn't shown as new any more.
#[tauri::command]
pub async fn saw_assistant_change(window: tauri::Window, id: i64) -> Result<()> {
    write(window, move |conn, _, _| {
        changes::saw(conn, id)?;
        Ok(((), Aftermath::default()))
    })
    .await
}

/// A page of the log, and how many changes in all of it can be undone.
#[derive(serde::Serialize)]
pub struct Log {
    pub entries: Vec<Entry>,
    pub standing: i64,
}

/// What the assistant changed, the newest first.
#[tauri::command]
pub async fn assistant_log(window: tauri::Window, skip: i64, most: i64) -> Result<Log> {
    read(window, move |conn, _| {
        Ok(Log {
            entries: changes::log(conn, skip.max(0), most.clamp(1, LOG_MOST))?,
            standing: changes::standing(conn)?,
        })
    })
    .await
}

/// Yes or no to these. `anyway` goes ahead with one that has moved on, after the person saw how.
#[tauri::command]
pub async fn decide_assistant_changes(
    window: tauri::Window,
    ids: Vec<i64>,
    yes: bool,
    anyway: bool,
) -> Result<Vec<Outcome>> {
    write(window, move |conn, switches, now| {
        may_answer(conn, &ids, switches)?;
        let decided = changes::decide(conn, &ids, yes, anyway, now)?;
        log_outcomes(conn, &decided.0, if yes { Step::Yes } else { Step::No });
        Ok(decided)
    })
    .await
}

/// The person's own version of a change that waits.
#[tauri::command]
pub async fn revise_assistant_change(
    window: tauri::Window,
    id: i64,
    change: Change,
) -> Result<Entry> {
    write(window, move |conn, switches, now| {
        may_answer(conn, &[id], switches)?;
        let entry = changes::revise(conn, id, change, now)?;
        log_entry(conn, &entry, Step::Edited, &asked::as_data(&entry.change));
        Ok((entry, Aftermath::default()))
    })
    .await
}

/// Undo these, the newest first.
#[tauri::command]
pub async fn undo_assistant_changes(
    window: tauri::Window,
    ids: Vec<i64>,
    anyway: bool,
) -> Result<Vec<Outcome>> {
    write(window, move |conn, _, _| {
        let undone = changes::undo(conn, &ids, anyway)?;
        log_outcomes(conn, &undone.0, Step::Undone);
        Ok(undone)
    })
    .await
}

/// "That isn't about me" on something PM saved about the person: it goes, and PM doesn't come with it again.
#[tauri::command]
pub async fn not_about_me(window: tauri::Window, id: i64) -> Result<Vec<Outcome>> {
    write(window, move |conn, _, _| {
        let gone = changes::not_about_me(conn, id)?;
        log_outcomes(conn, &gone.0, Step::Undone);
        Ok(gone)
    })
    .await
}

/// Undo the newest change that stands; pressed again, the one before it. None left is an empty answer.
#[tauri::command]
pub async fn undo_last_assistant_change(window: tauri::Window) -> Result<Vec<Outcome>> {
    write(window, |conn, _, _| {
        let undone = changes::undo_last(conn)?;
        log_outcomes(conn, &undone.0, Step::Undone);
        Ok(undone)
    })
    .await
}

/// The Calendar tab changed an event because a line in the Focus box asked it to (#1447): `change` says what,
/// for the log. Only written down; no calendar is touched from here (I-22). For PM's own window, which alone
/// takes such a line. Answers the row, for [`set_event_undone`].
#[tauri::command]
pub async fn note_event_change(
    window: tauri::Window,
    said: String,
    title: String,
    change: Change,
) -> Result<i64> {
    require_main(&window)?;
    write(window, move |conn, _, _| {
        let id = changes::note_event(conn, &said, &title, &change)?;
        let what = format!("\"{title}\": {}", asked::as_data(&change));
        asked::step(conn, &said, Step::Saved, &what);
        Ok((id, Aftermath::default()))
    })
    .await
}

/// The Calendar tab took such a change back, or put it on again.
#[tauri::command]
pub async fn set_event_undone(window: tauri::Window, id: i64, undone: bool) -> Result<()> {
    require_main(&window)?;
    write(window, move |conn, _, _| {
        changes::event_undone(conn, id, undone)?;
        let what = if undone { Step::Undone } else { Step::Saved };
        log_ids(conn, &[id], what, "");
        Ok(((), Aftermath::default()))
    })
    .await
}

/// Developer mode's way to see all this work before the Focus box suggests anything: a
/// `task` as if the person had asked for it, or, with none, changes to what is really in PM as if a run had
/// thought of them. Both go the way everything goes, so nothing happens without the usual yes.
#[tauri::command]
pub async fn assistant_try(window: tauri::Window, task: Option<String>) -> Result<Proposed> {
    write(window, move |conn, switches, now| {
        require_on(switches)?;
        let (origin, said, drafts) = match task {
            Some(title) => (
                Origin::of(From::Focus),
                title.clone(),
                vec![new_task(title)],
            ),
            None => (
                Origin::of(From::Report),
                "Suggestions to try".to_owned(),
                from_what_is_there(conn, now)?,
            ),
        };
        let mut proposed =
            changes::propose(conn, origin, &said, drafts, switches.small, now, None)?;
        let after = std::mem::take(&mut proposed.after);
        Ok((proposed, after))
    })
    .await
}

fn new_task(title: String) -> Draft {
    Draft {
        change: Change::AddTask {
            title,
            why: None,
            project: None,
            milestone_id: None,
            do_start: None,
            do_end: None,
            deadline: None,
        },
        reason: String::new(),
        based_on: Vec::new(),
    }
}

/// Up to three late tasks to today, a milestone that is close to start, the task finished longest ago to
/// delete, a snooze where there is something to snooze, and a new task, so there is always one.
fn from_what_is_there(conn: &Connection, now: &Now) -> Result<Vec<Draft>> {
    let draft = |change: Change, reason: &str, based_on: &str| Draft {
        change,
        reason: reason.into(),
        based_on: vec![based_on.into()],
    };
    let all = tasks::list(conn, None, &now.today)?;
    let mut drafts: Vec<Draft> = all
        .iter()
        .filter(|t| t.status != tasks::STATUS_DONE && !t.project_archived)
        .filter(|t| {
            t.do_start
                .as_deref()
                .is_some_and(|d| d < now.today.as_str())
        })
        .take(3)
        .map(|t| {
            draft(
                Change::EditTask {
                    id: t.id,
                    title: None,
                    why: None,
                    project: None,
                    do_start: Some(now.today.clone()),
                    do_end: None,
                    deadline: None,
                    clear: Vec::new(),
                },
                "It was planned for a day that has passed.",
                &t.title,
            )
        })
        .collect();

    let soon = |due: &str| {
        let day = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok();
        day(due)
            .zip(day(&now.today))
            .is_some_and(|(due, today)| (0..=14).contains(&(due - today).num_days()))
    };
    let not_begun = milestones::list_all(conn, &now.today)?
        .into_iter()
        .find(|m| {
            !m.is_met()
                && matches!(m.status.as_deref(), None | Some("not_started"))
                && m.due_date.as_deref().is_some_and(soon)
        });
    if let Some(m) = not_begun {
        drafts.push(draft(
            Change::MilestoneStatus {
                id: m.id,
                status: "in_progress".into(),
            },
            "It is due within two weeks and hasn't been started.",
            &m.project_name,
        ));
    }
    if let Some(flag) = flags::list_active(conn, Some(flags::ANCHOR_MILESTONE))?
        .into_iter()
        .find(|f| f.r#type == flags::TYPE_LONG_IN_PROGRESS)
    {
        drafts.push(draft(
            Change::QuietFlag { id: flag.id },
            "PM has reminded you of this one for a while.",
            "Reminders",
        ));
    }
    if let Some(done) = all
        .iter()
        .filter(|t| t.completed_at.is_some())
        .min_by(|a, b| a.completed_at.cmp(&b.completed_at))
    {
        drafts.push(draft(
            Change::DeleteTask { id: done.id },
            "Of your finished tasks, this one was finished longest ago.",
            &done.title,
        ));
    }
    let mut task = new_task("Look through what the assistant changed".into());
    task.reason = "So there is always one suggestion to try.".into();
    drafts.push(task);
    Ok(drafts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::Small;

    #[test]
    fn only_the_windows_with_a_focus_box_may_change_things() {
        assert!(changes_window_ok("main"));
        assert!(changes_window_ok(crate::tray::BRIEFING_LABEL));
        for label in [crate::popout::CALENDAR_LABEL, "Briefing", "mod", ""] {
            assert!(!changes_window_ok(label), "{label:?}");
        }
    }

    #[test]
    fn what_there_is_to_try_all_goes_through() {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
        let now = Now {
            today: "2026-12-29".into(),
            zone: chrono_tz::UTC,
        };
        let count = |conn: &Connection| {
            let drafts = from_what_is_there(conn, &now).unwrap();
            let given = drafts.len();
            let told = changes::propose(
                conn,
                Origin::of(From::Report),
                "",
                drafts,
                Small::Ask,
                &now,
                None,
            )
            .unwrap();
            assert_eq!(told.dropped, 0);
            assert_eq!(told.entries.len(), given);
            given
        };
        assert_eq!(count(&conn), 1);

        conn.execute_batch(
            "INSERT INTO projects(name) VALUES ('Garden');
             INSERT INTO project_milestones(project_name, label, due_date)
                  VALUES ('Garden', 'Plan', '2027-01-04');
             INSERT INTO tasks(title, do_start) VALUES ('Order seeds', '2026-12-20');
             INSERT INTO tasks(title, status, completed_at)
                  VALUES ('Sharpen tools', 'done', '2026-12-01T10:00:00.000Z');",
        )
        .unwrap();
        assert_eq!(count(&conn), 4);
    }
}
