// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Files in mail: saving one that came with a mail, and taking files along with one that is being written.
//! Thin commands over [`crate::mail::files`] and [`crate::mail::outbox`]. As with every mail command, only
//! PM's main window and the vault's owner.
//!
//! The window names a mail and a file's place in its list, or a draft. Which file on this computer is read or
//! written, the person says in the system's own window, which is opened here: a path never comes from the
//! page. PM saves a file and never opens one.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;

use crate::blocking::spawn_blocking_result;
use crate::error::{Error, Result};
use crate::mail::letter::Along;
use crate::mail::outbox::{self, Draft};
use crate::mail::shape::MailFile;
use crate::mail::store::{self, AtServer, Provider};
use crate::mail::{announce, files};
use crate::AppState;

use super::mail::require_own_mail;

fn said(words: &str) -> Error {
    Error::Other(words.into())
}

/// The files of a mail and where it is.
fn files_of(app: &AppHandle, mail: i64) -> Result<(Vec<MailFile>, AtServer)> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let (mail, at) =
        store::mail(&conn, mail)?.ok_or_else(|| said("This mail isn't in PM any more."))?;
    let at = at.ok_or_else(|| said("This mail isn't in the mailbox any more."))?;
    Ok((mail.files, at))
}

/// Save a file that came with a mail where the person says. The name it was saved under, or `None` when they
/// changed their mind.
#[tauri::command]
pub async fn save_mail_file(
    window: tauri::Window,
    app: AppHandle,
    mail: i64,
    file: usize,
) -> Result<Option<String>> {
    require_own_mail(&window, &app)?;
    let (known, at) = files_of(&app, mail)?;
    let wanted = known
        .get(file)
        .ok_or_else(|| said("This mail has no such file."))?;
    let name = crate::pathguard::plain_file_name(&wanted.name);
    #[cfg(mobile)]
    return crate::phone::files::save(&app, &at, &known, file, name)
        .await
        .map(Some);
    #[cfg(desktop)]
    save_where_said(&app, &at, &known, file, name).await
}

#[cfg(desktop)]
async fn save_where_said(
    app: &AppHandle,
    at: &AtServer,
    known: &[MailFile],
    file: usize,
    name: String,
) -> Result<Option<String>> {
    let app2 = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title(crate::app_language::say("Save this file"))
            .set_file_name(name)
            .blocking_save_file()
    })
    .await
    .map_err(|_| said("The file dialog didn't open."))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let to = path_of(picked)?;
    let bytes = files::fetch(app, at, known, &[file])
        .await?
        .pop()
        .unwrap_or_default();
    let name = to
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    spawn_blocking_result("mail file", move || {
        files::write(&to, &bytes).map_err(|_| {
            said("PM couldn't write the file there. Check that there is room, or pick another folder.")
        })
    })
    .await?;
    Ok(Some(name))
}

/// Let the person pick files, and take a copy of each along with a draft. `None` when they changed their
/// mind.
#[tauri::command]
pub async fn attach_to_mail_draft(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
) -> Result<Option<Draft>> {
    require_own_mail(&window, &app)?;
    let epoch = app.state::<AppState>().store_epoch();
    let Some(paths) = ask_for_files(&app).await? else {
        return Ok(None);
    };
    let app2 = app.clone();
    let draft = spawn_blocking_result("mail files", move || {
        let (most, _) = outbox::most_of_files(Provider::Gmail);
        let new = read_all(&paths, most);
        #[cfg(mobile)]
        crate::phone::files::done_with(&paths);
        let new = new?;
        let state = app2.state::<AppState>();
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        outbox::add_files(&conn, id, &new, true)
    })
    .await?;
    announce(&app);
    Ok(Some(draft))
}

#[cfg(mobile)]
use crate::phone::files::ask_for_files;

#[cfg(desktop)]
async fn ask_for_files(app: &AppHandle) -> Result<Option<Vec<PathBuf>>> {
    let app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Attach files")
            .blocking_pick_files()
    })
    .await
    .map_err(|_| said("The file dialog didn't open."))?;
    picked
        .map(|all| all.into_iter().map(path_of).collect())
        .transpose()
}

#[cfg(desktop)]
fn path_of(picked: tauri_plugin_dialog::FilePath) -> Result<PathBuf> {
    picked
        .into_path()
        .map_err(|_| said("PM couldn't read the chosen file's place."))
}

/// The files, as long as all of them together are no larger than a mail takes: asked before one is read.
fn read_all(paths: &[PathBuf], most: u64) -> Result<Vec<Along>> {
    let unread = |_| said("PM couldn't read one of these files. Is it still there?");
    let mut all = 0;
    for path in paths {
        let about = std::fs::metadata(path).map_err(unread)?;
        if !about.is_file() {
            return Err(said("PM can attach files, not folders."));
        }
        all += about.len();
    }
    if all > most {
        return Err(said(
            "These files are too large for a mail. 25 MB together is the most.",
        ));
    }
    let named = |path: &Path| {
        path.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    paths
        .iter()
        .map(|path| {
            Ok(Along {
                name: named(path),
                bytes: std::fs::read(path).map_err(unread)?,
            })
        })
        .collect()
}

/// Fetch the files of the mail that a draft hands on, so that they go along.
#[tauri::command]
pub async fn bring_mail_files(window: tauri::Window, app: AppHandle, id: i64) -> Result<Draft> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let epoch = state.store_epoch();
    let draft = outbox::draft(&*state.conn()?, id)?;
    if draft.files_left == 0 {
        return Ok(draft);
    }
    let about = draft
        .about
        .ok_or_else(|| said("This mail isn't in PM any more."))?;
    let (known, at) = files_of(&app, about)?;
    let (most, _) = outbox::most_of_files(Provider::Gmail);
    if known.iter().map(|f| f.size).sum::<u64>() > most {
        return Err(said(
            "These files are too large to go along. 25 MB together is the most.",
        ));
    }
    let all: Vec<usize> = (0..known.len()).collect();
    let got = files::fetch(&app, &at, &known, &all).await?;
    let new: Vec<Along> = known
        .into_iter()
        .zip(got)
        .map(|(file, bytes)| Along {
            name: file.name,
            bytes,
        })
        .collect();
    let app2 = app.clone();
    let draft = spawn_blocking_result("mail files", move || {
        let state = app2.state::<AppState>();
        let conn = state.conn()?;
        state.check_same_vault(epoch)?;
        outbox::add_files(&conn, id, &new, false)
    })
    .await?;
    announce(&app);
    Ok(draft)
}

/// Leave a file out of a draft again. The file itself stays where it is.
#[tauri::command(async)]
pub fn drop_mail_draft_file(
    window: tauri::Window,
    app: AppHandle,
    id: i64,
    file: i64,
) -> Result<Draft> {
    require_own_mail(&window, &app)?;
    let state = app.state::<AppState>();
    let draft = outbox::drop_file(&*state.conn()?, id, file)?;
    announce(&app);
    Ok(draft)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every command opens with mail's one guard, no path comes from the page, and nothing here opens a file
    /// that somebody sent.
    #[test]
    fn a_file_is_saved_where_the_person_says_and_never_opened() {
        let source = include_str!("mail_files.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        let commands: Vec<&str> = shipped.split("#[tauri::command").skip(1).collect();
        assert_eq!(commands.len(), 4);
        for chunk in commands {
            let (takes, body) = chunk.split_once("{\n").expect("a body");
            assert!(
                body.trim_start()
                    .starts_with("require_own_mail(&window, &app)?;"),
                "{chunk}"
            );
            let takes = takes.split("->").next().unwrap();
            assert!(!takes.contains("String") && !takes.contains("Path"));
        }
        for other in ["opener", "open_path", "Command::new", "reveal"] {
            assert!(!shipped.contains(other), "it names {other}");
        }
    }

    #[test]
    fn files_are_read_whole_unless_they_are_too_large_together() {
        let dir = tempfile::tempdir().unwrap();
        let put = |name: &str, bytes: &[u8]| {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        };
        let paths = [put("plan.pdf", b"four"), put("n\u{f6}tes.txt", b"")];
        let got = read_all(&paths, 4).unwrap();
        assert_eq!(
            (got[0].name.as_str(), &got[0].bytes[..]),
            ("plan.pdf", &b"four"[..])
        );
        assert_eq!(
            (got[1].name.as_str(), got[1].bytes.len()),
            ("n\u{f6}tes.txt", 0)
        );
        assert!(read_all(&paths, 3).is_err());
        assert!(read_all(&[dir.path().to_path_buf()], 9_999_999).is_err());
        assert!(read_all(&[dir.path().join("gone")], 9).is_err());
    }
}
