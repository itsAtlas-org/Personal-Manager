// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The lists PM follows as milestones ([`crate::tracked`]): looking at a spreadsheet and choosing what its
//! columns are, what a project's page shows of them, and reading them again after a sync found a change.
//! No model has a part in any of it, and it works with the assistant off.

use chrono::Utc;
use tauri::{AppHandle, Emitter, Manager, Window};

use crate::assistant::source;
use crate::blocking::spawn_blocking_result;
use crate::db;
use crate::error::{Error, Result};
use crate::milestones::ops::Aftermath;
use crate::spreadsheets::columns_in;
use crate::tracked::sheets::{self, PartLook};
use crate::tracked::{self, columns, Mapping, Place, ReadingOf, Shown, Taken, Wanted, SHEETS};
use crate::AppState;

use super::document_view::tabs_of;
use super::shared::main_window_ok;

/// Emitted (with `()`) after a list PM follows was read, chosen or let go of.
const TRACKED_CHANGED: &str = "tracked://changed";

/// The most lists one turn of the schedule reads.
const A_TURN: usize = 5;
/// The most documents one question about offers is about.
const OFFERS_MOST: usize = 500;

fn require_main_window(window: &Window) -> Result<()> {
    if main_window_ok(window.label()) {
        Ok(())
    } else {
        Err(Error::Other(
            "Lists can only be tracked from PM's main window.".into(),
        ))
    }
}

/// Run `work` on the open store, off the UI's thread.
async fn on_the_store<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce(&mut rusqlite::Connection) -> Result<T> + Send + 'static,
) -> Result<T> {
    let app = app.clone();
    spawn_blocking_result("the tracked lists", move || {
        let state = app.state::<AppState>();
        let mut conn = state.conn()?;
        work(&mut conn)
    })
    .await
}

fn announce(app: &AppHandle, milestones_too: bool) {
    if milestones_too {
        let after = Aftermath {
            briefing: true,
            tasks: true,
            ..Aftermath::default()
        };
        after.finish(&app.state::<AppState>(), app);
    }
    let _ = app.emit(TRACKED_CHANGED, ());
}

fn month_first(conn: &rusqlite::Connection) -> bool {
    let chosen = db::get_setting(conn, "region_format").ok().flatten();
    crate::region_format::month_first(chosen.as_deref())
}

/// A connected spreadsheet: the name it is followed by, its title, and what the last sync said of it.
struct Sheet {
    key: String,
    title: String,
    version: Option<String>,
}

fn sheet(conn: &rusqlite::Connection, document: i64) -> Result<Sheet> {
    let key = source::key_of(conn, document)?;
    let row = key.as_deref().map(|k| source::row(conn, k)).transpose()?;
    match (key, row.flatten()) {
        (Some(key), Some(row)) if !row.stored => Ok(Sheet {
            key,
            title: row.title,
            version: row.pointer,
        }),
        _ => Err(Error::Other(
            "PM can only track a spreadsheet that it reads where it lives, in a connected account or folder."
                .into(),
        )),
    }
}

/// The tabs of a connected spreadsheet, with what PM takes their columns for. Nothing is followed yet.
#[tauri::command]
pub async fn tracked_look(window: Window, document: i64) -> Result<Vec<PartLook>> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let run = async {
        let of = on_the_store(&app, move |conn| sheet(conn, document)).await?;
        let tabs = tabs_of(&app, document).await?;
        on_the_store(&app, move |conn| {
            let month_first = month_first(conn);
            let mut parts = Vec::new();
            for sheet in tabs.iter().filter(|s| !s.headers.is_empty()) {
                let mut part = sheets::look(sheet, month_first);
                part.tracked = tracked::chosen(
                    conn,
                    &Place {
                        source_type: SHEETS,
                        source_id: &of.key,
                        part: &sheet.name,
                        name: &of.title,
                    },
                )?;
                parts.push(part);
            }
            Ok(parts)
        })
        .await
    };
    state.in_one_vault(run).await
}

/// Follow a tab from now on, or change how it is followed, with the choices the person made.
#[tauri::command]
pub async fn tracked_save(
    window: Window,
    document: i64,
    part: String,
    project: String,
    mapping: Mapping,
) -> Result<Taken> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    let run = async {
        let of = on_the_store(&app, move |conn| sheet(conn, document)).await?;
        let tabs = tabs_of(&app, document).await?;
        let taken = on_the_store(&app, move |conn| {
            let reading = ReadingOf {
                version: of.version,
                month_first: month_first(conn),
                now: Utc::now(),
            };
            let list = sheets::list_of(sheets::part_of(&tabs, &part, &[])?);
            let place = Place {
                source_type: SHEETS,
                source_id: &of.key,
                part: &part,
                name: &of.title,
            };
            let (_, taken) = tracked::begin(conn, &place, &project, &mapping, &list, &reading)?;
            Ok(taken)
        })
        .await?;
        announce(&app, true);
        Ok(taken)
    };
    state.in_one_vault(run).await
}

/// The lists whose rows are milestones of a project.
#[tauri::command]
pub async fn tracked_in(window: Window, project: String) -> Result<Vec<Shown>> {
    require_main_window(&window)?;
    on_the_store(window.app_handle(), move |conn| {
        tracked::shown(conn, &project)
    })
    .await
}

/// Which of these documents look like a list to follow, by the names of their columns, and aren't followed
/// yet. From the text PM has: nothing is fetched.
#[tauri::command]
pub async fn tracked_offers(window: Window, documents: Vec<i64>) -> Result<Vec<i64>> {
    require_main_window(&window)?;
    on_the_store(window.app_handle(), move |conn| {
        let mut offers = Vec::new();
        for document in documents.into_iter().take(OFFERS_MOST) {
            if looks_followed(conn, document)? {
                offers.push(document);
            }
        }
        Ok(offers)
    })
    .await
}

fn looks_followed(conn: &rusqlite::Connection, document: i64) -> Result<bool> {
    use rusqlite::OptionalExtension;
    let summary: Option<Option<String>> = conn
        .query_row(
            "SELECT stored_summary FROM documents WHERE id = ?1 AND source_type = ?2 \
                AND source_state = 'ok' AND (external_ref LIKE 'https://docs.google.com/spreadsheets/%' \
                 OR title LIKE '%.xlsx' OR title LIKE '%.xlsm' OR title LIKE '%.csv')",
            rusqlite::params![document, crate::ingest::SOURCE_TYPE_INDEX_ONLY],
            |r| r.get(0),
        )
        .optional()?;
    let Some(summary) = summary else {
        return Ok(false);
    };
    let text = match crate::kept_text::text_of(conn, document)? {
        Some(text) => text,
        None => summary.unwrap_or_default(),
    };
    if !columns_in(&text).iter().any(|c| columns::look_followed(c)) {
        return Ok(false);
    }
    let key = source::key_of(conn, document)?;
    Ok(match key {
        Some(key) => !tracked::follows(conn, SHEETS, &key)?,
        None => false,
    })
}

/// Read one list again now.
#[tauri::command]
pub async fn tracked_read(window: Window, list: i64) -> Result<()> {
    require_main_window(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<AppState>();
    if state.rebuild_running() {
        return Err(Error::Other(
            "PM is working on your documents. Try again when it is done.".into(),
        ));
    }
    let run = async {
        let wanted =
            on_the_store(&app, move |conn| tracked::due(conn, Utc::now(), Some(list))).await?;
        if wanted.is_empty() {
            return Err(Error::Other(
                "The spreadsheet isn't in PM any more, so PM can't read it.".into(),
            ));
        }
        read(&app, wanted).await
    };
    state.in_one_vault(run).await
}

/// Stop following a list. Its milestones stay as the person's own, or go.
#[tauri::command]
pub async fn tracked_stop(window: Window, list: i64, keep: bool) -> Result<()> {
    require_main_window(&window)?;
    let app = window.app_handle();
    on_the_store(app, move |conn| tracked::stop(conn, list, keep)).await?;
    announce(app, true);
    Ok(())
}

/// The answer about the rows that aren't in a list any more: keep their milestones, or remove them.
#[tauri::command]
pub async fn tracked_settle(window: Window, list: i64, keep: bool) -> Result<()> {
    require_main_window(&window)?;
    let app = window.app_handle();
    on_the_store(app, move |conn| tracked::settle_gone(conn, list, keep)).await?;
    announce(app, true);
    Ok(())
}

/// Read each of `wanted`, one after another. One that fails keeps its error and doesn't stop the others.
async fn read(app: &AppHandle, wanted: Vec<Wanted>) -> Result<()> {
    let mut any = false;
    let mut milestones_too = false;
    for one in wanted {
        let id = one.id;
        on_the_store(app, move |conn| tracked::trying(conn, id, Utc::now())).await?;
        let tabs = tabs_of(app, one.document).await;
        let taken = on_the_store(app, move |conn| {
            let taken = tabs.and_then(|tabs| {
                let list = sheets::list_of(sheets::part_of(&tabs, &one.part, &one.columns)?);
                let reading = ReadingOf {
                    version: one.version.clone(),
                    month_first: month_first(conn),
                    now: Utc::now(),
                };
                tracked::take(conn, id, &list, &reading)
            });
            if let Err(e) = &taken {
                tracked::failed(conn, id, &e.to_string())?;
            }
            Ok(taken.unwrap_or_default())
        })
        .await?;
        any = true;
        milestones_too |= taken.made + taken.changed > 0;
    }
    if any {
        announce(app, milestones_too);
    }
    Ok(())
}

/// The schedule's turn: the lists a sync found changed. Nothing is asked of a source that isn't.
pub(crate) async fn read_lists_if_due(app: &AppHandle) {
    let state = app.state::<AppState>();
    // A locked vault has nothing to read, and is no news.
    if state.sync_active() || state.rebuild_running() || state.conn().is_err() {
        return;
    }
    let run = async {
        let mut wanted = on_the_store(app, |conn| tracked::due(conn, Utc::now(), None)).await?;
        wanted.truncate(A_TURN);
        read(app, wanted).await
    };
    if let Err(e) = state.in_one_vault(run).await {
        eprintln!("the tracked lists were not read: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tracked::{List, ListRow};

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn store() -> (tempfile::TempDir, rusqlite::Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        (dir, conn)
    }

    fn file(conn: &rusqlite::Connection, id: i64, kind: &str, title: &str, summary: &str) {
        let source = format!("gdrive:someone@example.com:f{id}");
        conn.execute(
            "INSERT INTO documents(id, vault_path, title, content_hash, project, source_type, \
                                   source_id, stored_summary) \
             VALUES (?1, 'd' || ?1, ?2, 'h' || ?1, 'Unsorted', ?3, ?4, ?5)",
            rusqlite::params![id, title, kind, source, summary],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO document_locations(document_id, source_id, source_state, provenance_key) \
             VALUES (?1, ?2, 'ok', ?3)",
            rusqlite::params![id, source, crate::locations::provenance_key(&source)],
        )
        .unwrap();
    }

    #[test]
    fn only_a_connected_spreadsheet_with_a_status_or_a_deadline_is_offered() {
        let (_dir, mut conn) = store();
        let jobs = "Sheet \"Jobs\": 2 columns (Company [string], Status [string]); 3 rows.";
        file(&conn, 1, "index_only", "Jobs.xlsx", jobs);
        let spent = "Sheet \"Spent\": 2 columns (Date [date], Amount [number]); 9 rows.";
        file(&conn, 2, "index_only", "Spent.csv", spent);
        file(&conn, 3, "index_only", "A letter about a sheet.docx", jobs);
        file(&conn, 4, "spreadsheet", "Jobs.xlsx", jobs);
        let offered = |conn: &rusqlite::Connection| -> Vec<i64> {
            (1..=5)
                .filter(|id| looks_followed(conn, *id).unwrap())
                .collect()
        };
        assert_eq!(offered(&conn), [1]);

        // Once it is tracked, there is nothing left to offer.
        let of = sheet(&conn, 1).unwrap();
        let place = Place {
            source_type: SHEETS,
            source_id: &of.key,
            part: "Jobs",
            name: &of.title,
        };
        let list = List {
            columns: vec!["Company".into(), "Status".into()],
            rows: vec![ListRow {
                id: None,
                cells: vec!["Acme".into(), "Applied".into()],
            }],
            complete: true,
        };
        let mapping = columns::guess(&list, false).unwrap();
        let reading = ReadingOf {
            version: of.version,
            month_first: false,
            now: Utc::now(),
        };
        let begun = tracked::begin(&mut conn, &place, "Career", &mapping, &list, &reading);
        assert_eq!(begun.unwrap().1.made, 1);
        assert!(offered(&conn).is_empty());
    }

    #[test]
    fn a_file_pm_only_has_a_copy_of_cant_be_tracked() {
        let (_dir, conn) = store();
        file(&conn, 1, "vault", "Jobs.xlsx", "");
        assert!(sheet(&conn, 1).is_err());
        assert!(sheet(&conn, 2).is_err());
    }
}
