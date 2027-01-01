// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own record (`own_record`) for the page: what the page noticed itself, and Settings › Data & Security ›
//! What PM records, where the person looks at it, makes a report, turns it off or deletes it. The assistant's log
//! ([`own_record::asked`]) is switched and read in the Developer tab.

use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::own_record::asked::{self, Step};
use crate::own_record::{self, report, store, Kind};
use crate::AppState;

use super::assistant_changes::require_changes_window;
use super::shared::main_window_ok;

fn require_main_window(window: &tauri::Window) -> Result<()> {
    if main_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "PM's own record can only be seen in PM's main window.".into(),
        ))
    }
}

/// The most entries one call may bring, and the longest a thing can have taken: more is a computer that slept.
const AT_ONCE: usize = 50;
const MS_MOST: i64 = 10 * 60 * 1000;
/// The days a report can go back.
const DAYS: [i64; 4] = [1, 7, 30, 90];

#[derive(Deserialize)]
pub struct PageNote {
    kind: String,
    what: String,
    #[serde(default)]
    place: String,
    #[serde(default)]
    screen: String,
    #[serde(default)]
    words: String,
    #[serde(default)]
    ms: i64,
}

/// Whether `text` can only be a name out of PM's code. The page is trusted, but this half of an entry goes
/// into reports without a further look, so it is held to what such a name can be made of.
fn is_name(text: &str, most: usize) -> bool {
    text.len() <= most
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

/// The frames of a stack: a function's name, a file of the page's own bundle, a line and a column.
fn is_place(text: &str) -> bool {
    text.split(' ').all(|frame| {
        frame.len() <= 160
            && frame.chars().all(|c| {
                c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '$' | '@' | ':')
            })
    })
}

fn take(note: &PageNote) -> bool {
    let kind = match note.kind.as_str() {
        "failed" => Kind::Failed,
        "slow" => Kind::Slow,
        "froze" => Kind::Froze,
        "page" => Kind::Page,
        "did" => Kind::Did,
        "time" => Kind::Time,
        _ => return false,
    };
    if note.what.is_empty()
        || !is_name(&note.what, 80)
        || !is_name(&note.screen, 40)
        || !is_place(&note.place)
        || !(0..=MS_MOST).contains(&note.ms)
    {
        return false;
    }
    own_record::note(
        kind,
        &note.what,
        &note.place,
        &note.screen,
        &note.words,
        note.ms,
    );
    true
}

/// What a window noticed: calls that failed or took long, errors nobody caught, and that it stood still. Any
/// window of PM's may. It only fills a queue in memory, so it is never in the way.
#[tauri::command]
pub fn record_from_page(notes: Vec<PageNote>) {
    for note in notes.iter().take(AT_ONCE) {
        take(note);
    }
}

/// The main window has its page.
#[tauri::command]
pub fn record_window_ready(window: tauri::Window) {
    if main_window_ok(window.label()) {
        own_record::window_is_ready();
    }
}

#[derive(Serialize)]
pub struct OwnRecord {
    on: bool,
    /// Whether what the person does is recorded too. `null` until they were asked.
    actions: Option<bool>,
    /// How many lines the assistant's log holds.
    asked: i64,
    #[serde(flatten)]
    sums: store::Sums,
}

async fn on_store<T: Send + 'static>(
    window: tauri::Window,
    work: impl FnOnce(&rusqlite::Connection) -> Result<T> + Send + 'static,
) -> Result<T> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    spawn_blocking_result("reading PM's own record", move || {
        let state = app.state::<AppState>();
        own_record::catch_up(&state);
        let conn = state.conn()?;
        work(&conn)
    })
    .await
}

#[tauri::command]
pub async fn own_record_state(window: tauri::Window) -> Result<OwnRecord> {
    let (sums, asked) = on_store(window, |conn| {
        let install = own_record::install();
        Ok((store::sums(conn, install)?, asked::count(conn, install)?))
    })
    .await?;
    Ok(OwnRecord {
        on: own_record::is_on(),
        actions: own_record::actions_answer(),
        asked,
        sums,
    })
}

#[tauri::command]
pub async fn set_own_record(window: tauri::Window, on: bool) -> Result<()> {
    require_main_window(&window)?;
    spawn_blocking_result("switching PM's own record", move || own_record::turn(on)).await
}

/// The person's yes or no to recording what they do in PM.
#[tauri::command]
pub async fn set_own_record_actions(window: tauri::Window, on: bool) -> Result<()> {
    require_main_window(&window)?;
    spawn_blocking_result("switching PM's own record", move || {
        own_record::turn_actions(on)
    })
    .await
}

#[tauri::command]
pub async fn delete_own_record(window: tauri::Window) -> Result<()> {
    on_store(window, own_record::delete).await?;
    *made() = None;
    Ok(())
}

/// The most lines of the assistant's log one read gives.
const LINES_MOST: i64 = 200;

#[derive(Serialize)]
pub struct AskedLog {
    on: bool,
    /// All there are. The page gets the newest [`LINES_MOST`].
    count: i64,
    lines: Vec<asked::Line>,
}

/// The assistant's log, for the Developer tab.
#[tauri::command]
pub async fn asked_log(window: tauri::Window) -> Result<AskedLog> {
    let (count, lines) = on_store(window, |conn| {
        let install = own_record::install();
        Ok((
            asked::count(conn, install)?,
            asked::lines(conn, install, 0, LINES_MOST)?,
        ))
    })
    .await?;
    Ok(AskedLog {
        on: own_record::keeps_asked(),
        count,
        lines,
    })
}

#[tauri::command]
pub async fn set_asked_log(window: tauri::Window, on: bool) -> Result<()> {
    require_main_window(&window)?;
    spawn_blocking_result("switching the assistant's log", move || {
        own_record::turn_asked(on)
    })
    .await
}

/// Forget the line `id`, or with none all of them.
#[tauri::command]
pub async fn forget_asked(window: tauri::Window, id: Option<i64>) -> Result<()> {
    on_store(window, move |conn| {
        asked::forget(conn, own_record::install(), id)
    })
    .await?;
    // It may hold what was just forgotten.
    *made() = None;
    Ok(())
}

/// A press in the Focus box that leads to no command of the assistant's. Either window with that box may tell.
/// What the log doesn't take is dropped: it is never in the way.
#[tauri::command]
pub async fn note_asked(
    window: tauri::Window,
    line: String,
    what: String,
    said: String,
) -> Result<()> {
    require_changes_window(&window)?;
    let Some(what) = Step::from_page(&what).filter(|_| own_record::keeps_asked()) else {
        return Ok(());
    };
    let app = window.app_handle().clone();
    spawn_blocking_result("the assistant's log", move || {
        asked::step_in(&app, &line, what, &said);
        Ok(())
    })
    .await
}

/// The report the person is looking at, so that what is saved is what was read.
static MADE: Mutex<Option<Made>> = Mutex::new(None);

struct Made {
    text: String,
    to_send: bool,
}

fn made() -> std::sync::MutexGuard<'static, Option<Made>> {
    MADE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A report on the last `days`, for the person to read. With nothing else it is the one to send. `full` puts in what errors said, which can name files,
/// projects and accounts, `actions` what the person did, and `asked` what they asked the assistant.
#[tauri::command]
pub async fn own_record_report(
    window: tauri::Window,
    days: i64,
    full: bool,
    actions: bool,
    asked: bool,
) -> Result<String> {
    if !DAYS.contains(&days) {
        return Err(Error::Other("A report can't go back that far.".into()));
    }
    let with = report::With {
        full,
        actions,
        asked,
    };
    let text = on_store(window, move |conn| {
        let now = chrono::Utc::now().timestamp();
        report::text(conn, own_record::install(), days, with, now)
    })
    .await?;
    *made() = Some(Made {
        text: text.clone(),
        to_send: with.is_to_send(),
    });
    Ok(text)
}

/// Save the report that was made last where the person says. `false` when they changed their mind.
#[tauri::command]
pub async fn save_own_record_report(window: tauri::Window, app: AppHandle) -> Result<bool> {
    use tauri_plugin_dialog::DialogExt;
    require_main_window(&window)?;
    let (text, to_send) = made()
        .as_ref()
        .map(|m| (m.text.clone(), m.to_send))
        .ok_or_else(|| Error::Other("There is no report to save. Make one first.".into()))?;
    // Told apart in a folder too, so that the wrong one isn't sent.
    let name = format!(
        "pm-report-{}{}.txt",
        if to_send { "" } else { "for-myself-" },
        chrono::Local::now().format("%d-%m-%Y")
    );
    spawn_blocking_result("saving a report", move || {
        let picked = app
            .dialog()
            .file()
            .set_title(crate::app_language::say("Save the report"))
            .set_file_name(name)
            .add_filter("Text", &["txt"])
            .blocking_save_file();
        let Some(picked) = picked else {
            return Ok(false);
        };
        let to = picked
            .into_path()
            .map_err(|_| Error::Other("PM couldn't read the chosen file's place.".into()))?;
        std::fs::write(to, text)?;
        Ok(true)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(what: &str, place: &str, screen: &str) -> PageNote {
        PageNote {
            kind: "failed".into(),
            what: what.into(),
            place: place.into(),
            screen: screen.into(),
            words: "anything at all".into(),
            ms: 0,
        }
    }

    /// What goes into a report unseen can only be a name out of the code.
    #[test]
    fn a_note_from_the_page_names_only_code() {
        assert!(take(&note("list_mail", "", "mail")));
        assert!(take(&note(
            "TypeError",
            "render@index-Ab1.js:1:204 $e@App-9.js:3:7",
            "atlas.travel"
        )));
        for bad in [
            note("", "", ""),
            note("Letter to my landlord", "", ""),
            note("list_mail", "/home/me/letter.txt:1", ""),
            note("list_mail", "", "my project"),
        ] {
            assert!(!take(&bad), "{} {} {}", bad.what, bad.place, bad.screen);
        }
        let mut long = note("list_mail", "", "");
        long.ms = MS_MOST + 1;
        assert!(!take(&long), "a computer that slept isn't a slow answer");
        let mut other = note("list_mail", "", "");
        other.kind = "line".into();
        assert!(!take(&other), "only PM's own code writes its log");
    }
}
