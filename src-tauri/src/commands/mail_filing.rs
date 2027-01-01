// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Filing mail in folders: thin commands over [`crate::mail::filing`], the one part of PM that changes a
//! mailbox (INVARIANTS.md I-47). Each one that does is a press of the person's in PM's main window, and
//! only the vault's owner's, as with every mail command.

use std::collections::HashMap;

use tauri::{AppHandle, Manager};

use crate::error::{Error, Result};
use crate::mail::filed::{self, Expected, Ready, Wanted};
use crate::mail::filing::{self, Filed};
use crate::mail::later::{self, Change};
use crate::AppState;

use super::mail::require_own_mail;

/// The most mails one press may name.
const AT_ONCE: usize = 500;

pub(super) fn not_too_many(count: usize) -> Result<()> {
    if count > AT_ONCE {
        return Err(Error::Other("That is too many mails at once.".into()));
    }
    Ok(())
}

/// Move mails to folders of their account, and say what was moved. A mail that was read in PM is marked
/// read on the way.
#[tauri::command]
pub async fn file_mail(window: tauri::Window, app: AppHandle, mails: Vec<Wanted>) -> Result<Filed> {
    require_own_mail(&window, &app)?;
    not_too_many(mails.len())?;
    filing::file(&app, &mails).await
}

/// Put back what one press moved.
#[tauri::command]
pub async fn undo_mail_filing(window: tauri::Window, app: AppHandle, press: i64) -> Result<Filed> {
    require_own_mail(&window, &app)?;
    filing::undo(&app, press).await
}

/// Move mails to their account's bin. [`undo_mail_filing`] takes it back. The provider empties the bin in its
/// own time, and PM never does.
#[tauri::command]
pub async fn bin_mail(window: tauri::Window, app: AppHandle, mails: Vec<i64>) -> Result<Filed> {
    require_own_mail(&window, &app)?;
    not_too_many(mails.len())?;
    filing::bin(&app, &mails).await
}

/// What the person did with their mail that its mailbox doesn't know of yet, and what of it they have to decide,
/// as something else happened there meanwhile.
#[tauri::command(async)]
pub fn mail_changes(window: tauri::Window, app: AppHandle) -> Result<Vec<Change>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    later::changes(&conn)
}

/// Say what becomes of one of [`mail_changes`]: it goes out after all (`mine`), or the mailbox keeps what it
/// has. One that only waits is taken back with that.
#[tauri::command(async)]
pub fn decide_mail_change(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    mine: bool,
) -> Result<()> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    filing::decide(&app, &conn, id, mine)
}

/// Make a folder in an account, or find the one that is called this. Gives back its id.
#[tauri::command]
pub async fn make_mail_folder(
    window: tauri::Window,
    app: AppHandle,
    source_id: String,
    name: String,
) -> Result<i64> {
    require_own_mail(&window, &app)?;
    filing::make_folder(&app, &source_id, &name).await
}

/// The folder PM expects each of these mails in. Worked out on this computer, by counting.
#[tauri::command(async)]
pub fn expected_mail_folders(
    window: tauri::Window,
    app: AppHandle,
    ids: Vec<i64>,
) -> Result<HashMap<i64, Expected>> {
    require_own_mail(&window, &app)?;
    not_too_many(ids.len())?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    filed::expected(&conn, &ids)
}

/// The mail in the inboxes that was read and has a folder PM expects.
#[tauri::command(async)]
pub fn mail_ready_to_file(window: tauri::Window, app: AppHandle) -> Result<Vec<Ready>> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    filed::ready(&conn)
}

#[cfg(test)]
mod tests {
    /// Every command opens with mail's one guard, and nothing else in PM can file a mail: the only
    /// callers of `mail::filing` are the presses above, the piles they said yes to, the rules they made, and
    /// the scheduler's hanging up. A rule can move mail and mark it read, and no more.
    #[test]
    fn only_the_persons_press_changes_a_mailbox() {
        let source = include_str!("mail_filing.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(commands.len(), 8);
        for chunk in commands {
            let body = chunk.split_once("{\n").expect("a body").1;
            assert!(
                body.trim_start()
                    .starts_with("require_own_mail(&window, &app)?;"),
                "{chunk}"
            );
        }
        let changes = regex::Regex::new(
            r"\bfiling::(file|bin|undo|decide|make_folder|make|make_label|make_in_outlook|move_group|relabel_group|carry_group)\b",
        )
        .unwrap();
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let mut files = Vec::new();
        walk(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut files,
        );
        let callers: Vec<String> = files
            .iter()
            .filter(|p| changes.is_match(&std::fs::read_to_string(p).unwrap()))
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(callers, ["mail_filing.rs"]);
        let by_rule =
            regex::Regex::new(r"\bfiling::(file_by_rule|mark_read|mark_group)\b").unwrap();
        let callers: Vec<String> = files
            .iter()
            .filter(|p| by_rule.is_match(&std::fs::read_to_string(p).unwrap()))
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(callers, ["rules.rs"]);
        let by_part = regex::Regex::new(r"\bfiling::(file_part|undo_part)\b").unwrap();
        let callers: Vec<String> = files
            .iter()
            .filter(|p| by_part.is_match(&std::fs::read_to_string(p).unwrap()))
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(callers, ["tidy.rs"]);
        // What was read in PM: told by one file, which two commands of the Mail tab and a pass start.
        for (what, by) in [
            (r"\bfiling::tell_marks\b", ["read_marks.rs"]),
            // What they did without a connection: told after a pass.
            (r"\bfiling::tell_later\b", ["mod.rs"]),
            (r"\blater::keep\b", ["filing.rs"]),
            (r"\bread_marks::pressed\b", ["mail.rs"]),
            (r"\bread_marks::tell\b", ["mod.rs"]),
        ] {
            let what = regex::Regex::new(what).unwrap();
            let callers: Vec<String> = files
                .iter()
                .filter(|p| what.is_match(&std::fs::read_to_string(p).unwrap()))
                .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
                .collect();
            assert_eq!(callers, by);
        }
    }
}
