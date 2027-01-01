// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Editing a connected document from the document editor. Thin over [`crate::connected_edit`], which owns
//! the rules. What lives here is what needs the app: the sign-in, the engine, and the index afterwards.
//!
//! These commands change the person's own files, so nothing but the editor in PM's main window may call
//! them, and no model path may come near (`scripts/check-document-write-fence.mjs`, INVARIANTS.md I-43).

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use super::kept_edits::{self, Delivered};
use super::shared::{store_unchanged, wrong_account};
use super::vaults::require_vault_owner;
use crate::blocking::spawn_blocking_result;
use crate::cloud_sync::stage_temp;
use crate::connected_edit::{
    self,
    disk::OnDisk,
    join::Side,
    kept::{State, Why},
    onedrive_io::InOneDrive,
    send::Sent,
    Answer, Because, Change, Elsewhere, Engine, Home, No, Opened, Saved, Target,
};
use crate::error::{Error, Result};
use crate::ingest::edit::EditPolicy;
use crate::ingest::{self, Document};
use crate::{drive, google, microsoft, onedrive, AppState};

pub(super) fn require_the_main_window(window: &tauri::Window) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(Error::Other(
            "Documents can only be edited in PM's main window.".into(),
        ))
    }
}

/// What the editor is given of a connected document.
// One is made per press of Edit; boxing the page isn't worth the churn.
#[allow(clippy::large_enum_variant)]
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ConnectedOpen {
    Open {
        title: String,
        policy: EditPolicy,
        #[serde(flatten)]
        opened: Opened,
    },
    Refused {
        because: Because,
        message: String,
    },
}

/// What a save came to. A failure part-way is an `Err` instead, and says what state it left.
#[allow(clippy::large_enum_variant)]
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ConnectedWrite {
    Saved {
        document: Document,
        /// The document as it is now where it lives: what the next save is made on.
        opened: Opened,
        changed: bool,
        came_back_different: bool,
        /// Search has the new text. Otherwise the next sync brings it.
        indexed: bool,
        /// It was changed there as well, and what came back has that in it.
        joined: bool,
        /// Whose version has something in it that isn't in the document now. PM keeps those.
        lost: Vec<Side>,
        /// The edit is a document of its own, because this one was changed there as well.
        apart: bool,
    },
    /// The edit is on this computer, and not where the document lives yet.
    Kept {
        document: Document,
        state: State,
        why: Option<Why>,
        message: Option<String>,
    },
    Refused {
        because: Because,
        message: String,
    },
}

/// The document engine, for [`crate::connected_edit`].
pub(super) struct Sidecar(pub AppHandle);

impl Engine for Sidecar {
    async fn ask(
        &self,
        method: &'static str,
        mut params: Value,
        word: Option<Vec<u8>>,
    ) -> Result<Value> {
        let app = self.0.clone();
        spawn_blocking_result("document edit", move || {
            let state = app.state::<AppState>();
            state.sidecar.ensure_installed()?;
            let Some(bytes) = word else {
                return state.sidecar.edit(method, params);
            };
            // The very bytes that were read, so what is checked, changed and written is one file.
            let staged = stage_temp("pm-edit-", "edited.docx", &bytes)?;
            params["path"] = staged.to_string_lossy().into();
            let said = state.sidecar.edit(method, params);
            let _ = std::fs::remove_file(&staged);
            said
        })
        .await
    }
}

/// A document's policy and its file, where the editor may have it.
pub(super) struct Found {
    pub title: String,
    pub policy: EditPolicy,
    pub elsewhere: Elsewhere,
    pub target: Target,
    /// Its place, as `document_locations` names it.
    pub source_id: String,
    pub epoch: u64,
}

fn refused<T>(because: Because, message: &str) -> Answer<T> {
    Err(No {
        because,
        message: message.into(),
    })
}

pub(super) fn find(app: &AppHandle, doc_id: i64) -> Result<Answer<Found>> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let Some((policy, target)) = connected_edit::look(&conn, doc_id)? else {
        return Ok(refused(
            Because::Gone,
            "This document isn't in PM any more, so nothing was saved.",
        ));
    };
    let (Some(elsewhere), Some(target)) = (policy.elsewhere, target) else {
        return Ok(refused(Because::NotEditable, policy.reason));
    };
    let source_id = crate::locations::fetchable(&conn, doc_id)?.map(|at| at.source_id);
    Ok(Ok(Found {
        source_id: source_id.unwrap_or_default(),
        title: conn.query_row("SELECT title FROM documents WHERE id = ?1", [doc_id], |r| {
            r.get(0)
        })?,
        policy,
        elsewhere,
        target,
        epoch: state.store_epoch(),
    }))
}

/// The same, once PM may change files there.
fn find_allowed(app: &AppHandle, doc_id: i64) -> Result<Answer<Found>> {
    Ok(match find(app, doc_id)? {
        Ok(found) if !found.elsewhere.allowed => refused(
            Because::NeedsPermission,
            match found.elsewhere.home {
                Home::OneDrive => "Microsoft has to let PM change your files first.",
                _ => "Google has to let PM change your files first.",
            },
        ),
        found => found,
    })
}

/// Ask Google or Microsoft to let PM change the files in the account this document is in: the first Edit
/// there. Answers with the document's policy as it is afterwards. A sign-in that can already write (kept
/// from before by a backup, say) isn't asked again: the press on the page's own question is the yes.
#[tauri::command]
pub async fn allow_connected_editing(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
) -> Result<EditPolicy> {
    require_the_main_window(&window)?;
    let found = match find(&app, doc_id)? {
        Ok(found) => found,
        Err(no) => return Err(Error::Other(no.message)),
    };
    let Some(token_key) = found.target.token_key.clone() else {
        return Ok(found.policy);
    };
    require_vault_owner(&app)?;
    let state = app.state::<AppState>();
    let home = found.target.home;
    let account = |conn: &rusqlite::Connection| -> Result<Option<String>> {
        Ok(match home {
            Home::OneDrive => onedrive::list_accounts(conn)?
                .into_iter()
                .map(|a| a.email)
                .find(|email| onedrive::account_token_key(email) == token_key),
            _ => drive::list_accounts(conn)?
                .into_iter()
                .map(|a| a.email)
                .find(|email| drive::account_token_key(email) == token_key),
        })
    };
    let email = account(&*state.conn()?)?
        .ok_or_else(|| Error::Other("Connect this account again first.".into()))?;

    if !connected_edit::granted(home, &token_key)? {
        ask_for_it(&app, home, &token_key, &email, found.epoch, &account).await?;
    }
    let conn = state.conn()?;
    store_unchanged(&state, found.epoch, "PM")?;
    connected_edit::set_allowed(&conn, &token_key, true)?;
    match connected_edit::look(&conn, doc_id)? {
        Some((policy, _)) => Ok(policy),
        None => Err(Error::Other("This document isn't in PM any more.".into())),
    }
}

/// The yes to a page that asked for everything (`commands::everything`) is the yes to this as well: PM may
/// change files there if the sign-in just saved can. For the connect that keeps it, under its guard.
pub(super) fn drive_allowed_with_everything(
    conn: &rusqlite::Connection,
    token_key: &str,
) -> Result<()> {
    allowed_with_everything(conn, Home::GoogleDrive, token_key)
}

/// The same for OneDrive.
pub(super) fn onedrive_allowed_with_everything(
    conn: &rusqlite::Connection,
    token_key: &str,
) -> Result<()> {
    allowed_with_everything(conn, Home::OneDrive, token_key)
}

/// Whether the person let PM change the files that a sign-in reaches.
pub(super) fn files_may_change(conn: &rusqlite::Connection, token_key: &str) -> Result<bool> {
    connected_edit::said_yes(conn, token_key)
}

fn allowed_with_everything(conn: &rusqlite::Connection, home: Home, token_key: &str) -> Result<()> {
    if connected_edit::granted(home, token_key)? {
        connected_edit::set_allowed(conn, token_key, true)?;
    }
    Ok(())
}

const NOT_GIVEN: &str =
    "PM wasn't allowed to change your files, so nothing changed and it can still \
                         read them. Try again and leave every box ticked.";
const DISCONNECTED: &str =
    "This account was disconnected while PM was asking, so PM didn't keep the sign-in.";

/// The sign-in in the browser, kept only when it is this account's and can both read and write.
async fn ask_for_it(
    app: &AppHandle,
    home: Home,
    token_key: &str,
    email: &str,
    epoch: u64,
    account: &(impl Fn(&rusqlite::Connection) -> Result<Option<String>> + Sync),
) -> Result<()> {
    let state = app.state::<AppState>();
    // Check and save as one step, as `enable_calendar_editing` does: the key's refresh lock, so that a
    // refresh in flight can't save the old token over this one, then the DB guard, which a disconnect holds
    // across its own delete.
    if home == Home::OneDrive {
        let token =
            microsoft::run_consent(app, microsoft::ONEDRIVE_EDIT_SCOPE, "OneDrive editing").await?;
        let (signed_in_as, _) = onedrive::me_account(&token).await?;
        if !signed_in_as.eq_ignore_ascii_case(email) {
            return Err(Error::Other(format!(
                "This file is in {email}'s OneDrive, but you signed in as {signed_in_as}. PM didn't keep \
                 that sign-in. Try again and pick {email}."
            )));
        }
        let scopes = token.scope.clone().unwrap_or_default();
        if !microsoft::scope_grants(&scopes, microsoft::ONEDRIVE_WRITE_PERMISSION) {
            return Err(Error::Other(NOT_GIVEN.into()));
        }
        let _refresh = crate::oauth_loopback::refresh_lock(token_key).await;
        let conn = state.conn()?;
        store_unchanged(&state, epoch, "Microsoft")?;
        if account(&conn)?.is_none() {
            return Err(Error::Other(DISCONNECTED.into()));
        }
        return microsoft::save_token(token_key, &token);
    }
    let scopes = google::drive_editing_scopes();
    let token =
        google::run_consent_for_key(app, token_key, email, &scopes, "Google Drive editing").await?;
    let granted = token.scope.clone().unwrap_or_default();
    // Editing reads too, so it is enough to know whose account this is.
    if !google::scope_set_has(&granted, google::DRIVE_EDIT_SCOPE)
        || !google::scope_set_has(&granted, google::DRIVE_SCOPE)
    {
        return Err(Error::Other(NOT_GIVEN.into()));
    }
    let (signed_in_as, _) = drive::about_user(&token).await?;
    if !signed_in_as.eq_ignore_ascii_case(email) {
        return Err(wrong_account(email, &signed_in_as));
    }
    let _refresh = crate::oauth_loopback::refresh_lock(token_key).await;
    let conn = state.conn()?;
    store_unchanged(&state, epoch, "Google")?;
    if account(&conn)?.is_none() {
        return Err(Error::Other(DISCONNECTED.into()));
    }
    google::save_token(token_key, &token)
}

/// A connected document for the editor, read where it lives.
#[tauri::command]
pub async fn open_connected_document(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
) -> Result<ConnectedOpen> {
    require_the_main_window(&window)?;
    let answer = match find_allowed(&app, doc_id)? {
        Err(no) => Err(no),
        Ok(found) => {
            let engine = Sidecar(app.clone());
            let at = found.target.at.clone();
            let key = found.target.token_key.clone().unwrap_or_default();
            let opened = match found.target.home {
                home if kept_edits::goes_both_ways(home) => {
                    kept_edits::open(&app, doc_id, &found).await?
                }
                Home::Computer => connected_edit::open_file(&OnDisk(at), &engine).await?,
                Home::GoogleDrive => unreachable!("it goes both ways"),
                Home::OneDrive => {
                    let file = InOneDrive {
                        token_key: key,
                        id: at,
                    };
                    connected_edit::open_file(&file, &engine).await?
                }
            };
            opened.map(|opened| (found, opened))
        }
    };
    Ok(match answer {
        Ok((found, opened)) => ConnectedOpen::Open {
            title: found.title,
            policy: found.policy,
            opened,
        },
        Err(No { because, message }) => ConnectedOpen::Refused { because, message },
    })
}

/// Save an edit into a connected document, where it lives. `mark` names the document that was opened;
/// anything else that is there now stands, and nothing is written. `anyway` is the person's yes to a Word
/// file that will look different from the editor in places. `idle_ms` is how long ago the last word was typed.
///
/// An edit of a document that goes both ways (`kept_edits`) is kept here first, and nothing that is there
/// now makes it fail.
#[tauri::command]
pub async fn save_connected_document(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
    mark: String,
    change: Change,
    anyway: bool,
    idle_ms: Option<u64>,
) -> Result<ConnectedWrite> {
    require_the_main_window(&window)?;
    let state = app.state::<AppState>();
    state.mark_user_activity();
    let answer = match find_allowed(&app, doc_id)? {
        Err(no) => Err(no),
        Ok(found) if kept_edits::goes_both_ways(found.target.home) => {
            let idle = std::time::Duration::from_millis(idle_ms.unwrap_or(0));
            let delivered =
                kept_edits::save(&app, doc_id, &found, &mark, change, anyway, idle).await?;
            delivered.map(|delivered| match delivered {
                Delivered::There(sent) => Ok(*sent),
                Delivered::Kept {
                    state,
                    why,
                    message,
                } => Err((state, why, message)),
            })
        }
        Ok(found) => save_to(&app, found, &mark, change, anyway)
            .await?
            .map(|saved| Ok(Sent::alone(saved, None))),
    };
    let Sent {
        saved,
        joined,
        lost,
        apart,
        ..
    } = match answer {
        Ok(Ok(sent)) => sent,
        Ok(Err((stands, why, message))) => {
            return Ok(ConnectedWrite::Kept {
                document: ingest::load_document(&*state.conn()?, doc_id)?,
                state: stands,
                why,
                message,
            });
        }
        Err(No { because, message }) => return Ok(ConnectedWrite::Refused { because, message }),
    };
    // The edit is where it belongs now. Search follows here, and when it can't (a Rebuild has the index),
    // the next sync sees a changed file and brings it.
    let indexed = !saved.changed
        || super::connectors::reindex_index_only_core(&app, doc_id)
            .await
            .is_ok();
    if saved.changed {
        kept_edits::copy_again(&app, doc_id);
    }
    let document = ingest::load_document(&*state.conn()?, doc_id)?;
    Ok(ConnectedWrite::Saved {
        document,
        opened: saved.opened,
        changed: saved.changed,
        came_back_different: saved.came_back_different,
        indexed,
        joined,
        lost: lost.into_iter().map(|(side, _)| side).collect(),
        apart,
    })
}

async fn save_to(
    app: &AppHandle,
    found: Found,
    mark: &str,
    change: Change,
    anyway: bool,
) -> Result<Answer<Saved>> {
    let engine = Sidecar(app.clone());
    let id = found.target.at;
    let token_key = found.target.token_key.unwrap_or_default();
    match found.target.home {
        Home::Computer => {
            connected_edit::save_file(&OnDisk(id), &engine, mark, change, anyway).await
        }
        Home::GoogleDrive => unreachable!("it goes both ways"),
        Home::OneDrive => {
            let file = InOneDrive { token_key, id };
            connected_edit::save_file(&file, &engine, mark, change, anyway).await
        }
    }
}
