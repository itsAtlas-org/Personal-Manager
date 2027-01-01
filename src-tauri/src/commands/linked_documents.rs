// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Files in Google Drive and OneDrive as documents of PM's own that stay in step with them. Thin over
//! [`crate::connected_edit::linked`], which owns what is carried from one to the other.
//!
//! [`step`] does one document's turn: what was written in PM goes to the original, as an edit that is kept
//! first like any other (`kept_edits`), and then what is new in the original comes into PM's text. It is
//! called a moment after a save, when somebody opens the document, and by the sender every minute, always
//! with `EditsAtHand::turn` held.
//!
//! A save of such a document changes a file of the person's, so what may save a document's text is as
//! fenced as the commands here (`scripts/check-document-write-fence.mjs`, INVARIANTS.md I-43).

use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State as Managed};

use super::archivist;
use super::connected_edit::{find_allowed, refused, require_the_main_window, Found, Sidecar};
use super::kept_edits::{self, after, At, Delivered, DOCUMENT_EDIT};
use crate::blocking::spawn_blocking_result;
use crate::connected_edit::{
    self, drive_io,
    kept::{self, KeptEdit, State, Why},
    linked::{self, crossing::OnlyHere, Album, Holds, Link, Parted, Vault},
    send::{Edit, Place},
    Because, Change, Elsewhere, Home, Kind, No, Opened,
};
use crate::error::{Error, Result};
use crate::file_copies::source::{reached_by, Source};
use crate::ingest::edit::{DocumentEdit, DocumentWrite, EditMode, EditPolicy, RefusedBecause};
use crate::vault::hold::HeldFor;
use crate::{index_only, ingest, pictures, AppState};

/// How many documents the sender looks after in a minute.
const AT_ONCE: usize = 5;
/// How often a text is joined anew with one somebody is typing in meanwhile.
const TRIES: usize = 4;
/// Several saves in a row are one edit on its way.
const SETTLE: Duration = Duration::from_secs(2);

/// The vault, for the pictures of an original.
struct OurVault(AppHandle);

impl Vault for OurVault {
    async fn keep(&self, picture: linked::Found) -> Result<Option<String>> {
        let bytes = match picture {
            linked::Found::Bytes(bytes) => bytes,
            linked::Found::At(address) => {
                let most = usize::try_from(pictures::MAX_BYTES).unwrap_or(usize::MAX);
                match drive_io::picture(&address, most).await? {
                    Some(bytes) => bytes,
                    None => return Ok(None),
                }
            }
        };
        let app = self.0.clone();
        spawn_blocking_result("keep picture", move || {
            Ok(match pictures::add(&app.state::<AppState>(), &bytes)? {
                pictures::Added::Kept { name } => Some(name),
                _ => None,
            })
        })
        .await
    }

    async fn has(&self, name: &str) -> Result<bool> {
        let (app, name) = (self.0.clone(), name.to_string());
        spawn_blocking_result("look for picture", move || {
            pictures::is_kept(&app.state::<AppState>(), &name)
        })
        .await
    }
}

// --- one document's turn -------------------------------------------------------------------------

/// A linked document and the way to its original, or why there is none now.
struct AtHand {
    link: Link,
    found: std::result::Result<Found, Why>,
    content_hash: String,
}

fn at_hand(app: &AppHandle, doc_id: i64) -> Result<Option<AtHand>> {
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    let Some(link) = linked::of(&conn, doc_id)? else {
        return Ok(None);
    };
    let (title, content_hash): (String, String) = conn.query_row(
        "SELECT title, content_hash FROM documents WHERE id = ?1",
        [doc_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let found = match way_to(&state, &conn, &link, title)? {
        None => Err(Why::Disconnected),
        Some(found) if !found.elsewhere.allowed => Err(Why::NotAllowed),
        Some(found) => Ok(found),
    };
    Ok(Some(AtHand {
        link,
        found,
        content_hash,
    }))
}

/// The original, and the sign-in that reaches it. `None` when its account isn't connected any more.
fn way_to(
    state: &AppState,
    conn: &rusqlite::Connection,
    link: &Link,
    title: String,
) -> Result<Option<Found>> {
    if reached_by(conn, &link.source_id)?.is_empty() {
        return Ok(None);
    }
    let Some(target) = connected_edit::target_of(conn, &link.source_id, "")? else {
        return Ok(None);
    };
    Ok(Some(Found {
        title,
        policy: EditPolicy {
            mode: EditMode::InPlace,
            reason: "",
            elsewhere: None,
        },
        elsewhere: Elsewhere {
            kind: link.kind,
            home: target.home,
            allowed: connected_edit::allowed(conn, &target)?,
            turns: false,
        },
        target,
        source_id: link.source_id.clone(),
        epoch: state.store_epoch(),
        linked: true,
    }))
}

/// The same for a document by its number, for the question whether PM may change files there.
pub(super) fn original_of(state: &AppState, doc_id: i64) -> Result<Option<Found>> {
    let conn = state.conn()?;
    match linked::of(&conn, doc_id)? {
        Some(link) => way_to(state, &conn, &link, String::new()),
        None => Ok(None),
    }
}

async fn text_of(app: &AppHandle, doc_id: i64) -> Result<(String, String)> {
    let app = app.clone();
    let DocumentEdit {
        body, base_hash, ..
    } = spawn_blocking_result("linked text", move || {
        ingest::edit::document_edit_text(&app.state::<AppState>(), doc_id)
    })
    .await?;
    body.zip(base_hash)
        .ok_or_else(|| Error::Other("PM can't read this document's text.".into()))
}

/// Carry what is new in one to the other. `look` asks the original even when nothing was written here.
/// Whether the next document is worth trying now. Call it with the turn held.
pub(super) async fn step(app: &AppHandle, doc_id: i64, look: bool) -> Result<bool> {
    let Some(AtHand {
        link,
        found,
        content_hash,
    }) = at_hand(app, doc_id)?
    else {
        return Ok(true);
    };
    let state = app.state::<AppState>();
    let waiting = kept::of(&*state.conn()?, doc_id)?;
    let found = match found {
        Ok(found) => found,
        Err(why) => {
            if let Some(kept) = &waiting {
                let now = Some(Utc::now());
                kept::stands(&*state.conn()?, &kept.id, State::Stuck, Some(why), &[], now)?;
            }
            stands(app, doc_id, &link, Some(why))?;
            return Ok(true);
        }
    };
    if content_hash != link.content_hash {
        let (text, _) = text_of(app, doc_id).await?;
        match link.unsent(&text) {
            Some(now) => return send(app, doc_id, &found, &link, waiting, text, now).await,
            None => {
                // What is new here is nothing the original can have, or was taken back again.
                let conn = state.conn()?;
                state.check_same_vault(found.epoch)?;
                linked::put(&conn, &link.in_step(&text))?;
            }
        }
    }
    if let Some(kept) = &waiting {
        kept::done(&*state.conn()?, &kept.id, kept.rev)?;
        after(app, doc_id, false);
    }
    if look {
        return look_there(app, doc_id, &found).await;
    }
    Ok(true)
}

/// Write down how the original stands, and say so where that is news.
fn stands(app: &AppHandle, doc_id: i64, link: &Link, why: Option<Why>) -> Result<()> {
    let state = app.state::<AppState>();
    linked::looked(&*state.conn()?, &link.source_id, None, why, Utc::now())?;
    if link.why != why {
        after(app, doc_id, false);
    }
    Ok(())
}

async fn send(
    app: &AppHandle,
    doc_id: i64,
    found: &Found,
    link: &Link,
    waiting: Option<KeptEdit>,
    text: String,
    now: Vec<Value>,
) -> Result<bool> {
    let state = app.state::<AppState>();
    let change = Change::Page {
        was: Value::Array(link.blocks().to_vec()),
        now: Value::Array(now.clone()),
    };
    let same = waiting.filter(|kept| kept.edit.mark == link.mark && kept.edit.change == change);
    let new = same.is_none();
    let kept = match same {
        // Nothing to send until the person has chosen.
        Some(kept) if kept.state == State::Asks => return Ok(true),
        Some(kept) => kept,
        None => {
            let conn = state.conn()?;
            state.check_same_vault(found.epoch)?;
            let typed_at: Option<String> = conn.query_row(
                "SELECT last_activity FROM documents WHERE id = ?1",
                [doc_id],
                |r| r.get(0),
            )?;
            let typed_at = typed_at.and_then(|at| at.parse().ok());
            let edit = Edit {
                kind: link.kind,
                mark: link.mark.clone(),
                base: link.raw(),
                base_at: link.base_at,
                change,
                typed_at: typed_at.unwrap_or_else(Utc::now),
                ahead: kept_edits::ahead(&conn)?,
            };
            let (id, rev) = kept::keep(&conn, doc_id, &found.title, &edit)?;
            KeptEdit {
                id,
                rev,
                document_id: Some(doc_id),
                title: found.title.clone(),
                edit,
                state: State::Waiting,
                why: None,
                clashes: Vec::new(),
                chosen: None,
            }
        }
    };
    match kept_edits::deliver(app, doc_id, found, &kept).await? {
        Delivered::There(sent) => {
            take_over(
                app,
                doc_id,
                found,
                Some(&now),
                &sent.saved.opened,
                text,
                None,
            )
            .await?;
            Ok(true)
        }
        Delivered::Kept {
            state: stands, why, ..
        } => {
            if new || (stands, why) != (kept.state, kept.why) {
                after(app, doc_id, false);
            }
            Ok(stands != State::Waiting || why.is_some())
        }
    }
}

/// Ask whether the original was changed there, and take over what was.
async fn look_there(app: &AppHandle, doc_id: i64, found: &Found) -> Result<bool> {
    let state = app.state::<AppState>();
    let Some(link) = linked::of(&*state.conn()?, doc_id)? else {
        return Ok(true);
    };
    let way = Source::of_place(&*state.conn()?, &link.source_id)?;
    let Some((source, id)) = way else {
        stands(app, doc_id, &link, Some(Why::Disconnected))?;
        return Ok(true);
    };
    let engine = Sidecar(app.clone());
    let looked = async {
        // Asked before the file is read: one changed in between is read once more the next time.
        let version = source.file(&id).await?.version();
        if link.why.is_none() && version.is_some() && version == link.seen {
            return Ok((version, None));
        }
        let opened = kept_edits::place(found, &engine).open().await?;
        Ok((version, Some(opened)))
    };
    let (version, opened) = match looked.await {
        Ok(looked) => looked,
        Err(e) => {
            return match kept_edits::said(&e) {
                (_, Some(why), _) => stands(app, doc_id, &link, Some(why)).map(|()| true),
                // It can't be reached now, and neither can the others.
                _ if kept_edits::is_away(&e) || crate::file_copies::source::asks_to_wait(&e) => {
                    Ok(false)
                }
                _ => Err(e),
            };
        }
    };
    match opened {
        None => {
            let seen = version.as_deref();
            let conn = state.conn()?;
            linked::looked(&conn, &link.source_id, seen, None, Utc::now())?;
        }
        Some(Err(No { because, .. })) => {
            let why = match because {
                Because::NotEditable => Why::NotAllowed,
                _ => Why::Refused,
            };
            stands(app, doc_id, &link, Some(why))?;
        }
        Some(Ok(opened)) => {
            let (text, _) = text_of(app, doc_id).await?;
            take_over(app, doc_id, found, None, &opened, text, version).await?;
        }
    }
    Ok(true)
}

/// Take what is new in the original into PM's text. `was`: the original with all that `text` has, when that
/// isn't the link's. `version`: what the provider calls what was read, if that is known.
async fn take_over(
    app: &AppHandle,
    doc_id: i64,
    found: &Found,
    was: Option<&[Value]>,
    opened: &Opened,
    text: String,
    version: Option<String>,
) -> Result<()> {
    let state = app.state::<AppState>();
    let read_at = Utc::now();
    let Some(link) = linked::of(&*state.conn()?, doc_id)? else {
        return Ok(());
    };
    let engine = Sidecar(app.clone());
    let album = linked::pictures_of(opened, &link.album, &engine, &OurVault(app.clone())).await?;
    for _ in 0..TRIES {
        let (now, base_hash) = text_of(app, doc_id).await?;
        let (mut next, written) =
            link.taken_over(was, opened, album.clone(), &text, &now, read_at)?;
        next.seen = version.clone();
        next.looked_at = Some(read_at);
        let (app, epoch) = (app.clone(), found.epoch);
        let done = spawn_blocking_result("linked save", move || {
            let state = app.state::<AppState>();
            state.check_same_vault(epoch)?;
            let also = |tx: &rusqlite::Connection| linked::put(tx, &next);
            let done = ingest::edit::turned::save_from_original(
                &state, doc_id, &base_hash, &written, &also,
            )?;
            if let DocumentWrite::Saved { changed: true, .. } = &done {
                crate::duplicates::forget_document(&app, doc_id);
            }
            let _ = app.emit(DOCUMENT_EDIT, doc_id);
            Ok(done)
        })
        .await?;
        match done {
            DocumentWrite::Saved { .. } => return Ok(()),
            // Somebody saved it in between.
            DocumentWrite::Refused {
                because: RefusedBecause::Stale,
                ..
            } => {}
            DocumentWrite::Refused { message, .. } => return Err(Error::Other(message)),
        }
    }
    // Nothing is lost: both are as they were, and the next turn finds what is new in each.
    Ok(())
}

/// The sender's turn for linked documents.
pub(super) async fn take_turns(app: &AppHandle, now: DateTime<Utc>) -> Result<()> {
    let state = app.state::<AppState>();
    let due = linked::due(&*state.conn()?, now, AT_ONCE)?;
    for doc_id in due {
        let _turn = state.edits_at_hand.turn.lock().await;
        if !one_step(app, doc_id, true).await? {
            break;
        }
    }
    Ok(())
}

/// [`step`], for which a failure of its own is written down, so that the document waits like one that is
/// refused and keeps none of the others.
async fn one_step(app: &AppHandle, doc_id: i64, look: bool) -> Result<bool> {
    match step(app, doc_id, look).await {
        Ok(go_on) => Ok(go_on),
        Err(e) => {
            eprintln!(
                "[documents] a linked document's turn failed: {}",
                e.technical()
            );
            let link = linked::of(&*app.state::<AppState>().conn()?, doc_id)?;
            if let Some(link) = link {
                stands(app, doc_id, &link, Some(Why::Refused))?;
            }
            Ok(true)
        }
    }
}

/// A document's turn soon, behind what the person is doing.
fn soon(app: &AppHandle, doc_id: i64, look: bool) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if !look {
            tokio::time::sleep(SETTLE).await;
        }
        let state = app.state::<AppState>();
        let _turn = state.edits_at_hand.turn.lock().await;
        let _ = one_step(&app, doc_id, look).await;
    });
}

/// A document's text was saved in the editor. If it is a linked one, the original hears of it.
pub(super) fn written(app: &AppHandle, doc_id: i64) {
    let state = app.state::<AppState>();
    let is = state
        .conn()
        .is_ok_and(|conn| linked::is_linked(&conn, doc_id).unwrap_or(false));
    if is {
        soon(app, doc_id, false);
    }
}

// --- the edit that waits -------------------------------------------------------------------------

/// The person throws away what the original doesn't have: PM's text is again what both had. Call it with
/// the turn held.
pub(super) async fn undo(app: &AppHandle, doc_id: i64) -> Result<()> {
    let Some(link) = linked::of(&*app.state::<AppState>().conn()?, doc_id)? else {
        return Ok(());
    };
    let (_, base_hash) = text_of(app, doc_id).await?;
    let app = app.clone();
    let done = spawn_blocking_result("linked undo", move || {
        let state = app.state::<AppState>();
        ingest::edit::turned::save_from_original(
            &state,
            doc_id,
            &base_hash,
            &link.body,
            &|_| Ok(()),
        )
    });
    match done.await? {
        DocumentWrite::Saved { .. } => Ok(()),
        DocumentWrite::Refused { message, .. } => Err(Error::Other(message)),
    }
}

/// PM's text of a linked document as a document of its own. `None` when `doc_id` isn't linked.
pub(super) async fn as_its_own(
    app: &AppHandle,
    doc_id: i64,
    title: &str,
    project: &str,
) -> Result<Option<DocumentWrite>> {
    if !linked::is_linked(&*app.state::<AppState>().conn()?, doc_id)? {
        return Ok(None);
    }
    let (text, _) = text_of(app, doc_id).await?;
    kept_edits::create(app, title, project, text)
        .await
        .map(Some)
}

// --- commands ------------------------------------------------------------------------------------

/// What a file has that a document of PM's can't hold.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum BeforeTurning {
    Looked { home: Home, holds: Holds },
    Refused { because: Because, message: String },
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
// One is made per press of the button; boxing the document isn't worth the churn.
#[allow(clippy::large_enum_variant)]
pub enum Turned {
    Done { document: ingest::Document },
    Refused { because: Because, message: String },
}

const NOT_THIS_KIND: &str =
    "PM can turn Google Docs and Word files in Google Drive or OneDrive into documents of its own, \
     and this is neither.";

fn to_turn(app: &AppHandle, doc_id: i64) -> Result<connected_edit::Answer<Found>> {
    Ok(match find_allowed(app, doc_id)? {
        Ok(found) if !linked::can_turn(found.target.home, found.elsewhere.kind) => {
            refused(Because::NotEditable, NOT_THIS_KIND)
        }
        found => found,
    })
}

/// Look through a file for what would stay behind if it became a document of PM's.
#[tauri::command]
pub async fn look_before_turning(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
) -> Result<BeforeTurning> {
    require_the_main_window(&window)?;
    let no = |No { because, message }| Ok(BeforeTurning::Refused { because, message });
    let found = match to_turn(&app, doc_id)? {
        Ok(found) => found,
        Err(refusal) => return no(refusal),
    };
    let engine = Sidecar(app.clone());
    let place = kept_edits::place(&found, &engine);
    let opened = match place.open().await? {
        Ok(opened) => opened,
        Err(refusal) => return no(refusal),
    };
    let mut holds = match linked::holds(&opened, &engine).await? {
        Ok(holds) => holds,
        Err(refusal) => return no(refusal),
    };
    if let At::GoogleDoc(doc) = &place.at {
        // Google's own description of a document doesn't say. Without an answer, that is what PM says.
        match doc.comments().await {
            Ok(0) => {}
            Ok(comments) => {
                holds.insert("comments".into(), comments);
            }
            Err(_) => {
                holds.insert("maybe_comments".into(), 1);
            }
        }
    }
    Ok(BeforeTurning::Looked {
        home: found.target.home,
        holds,
    })
}

/// Make a file in the cloud a document of PM's own that stays in step with it.
#[tauri::command]
pub async fn turn_into_document(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
) -> Result<Turned> {
    require_the_main_window(&window)?;
    let no = |No { because, message }| Ok(Turned::Refused { because, message });
    let state = app.state::<AppState>();
    let _turn = state.edits_at_hand.turn.lock().await;
    let found = match to_turn(&app, doc_id)? {
        Ok(found) => found,
        Err(refusal) => return no(refusal),
    };
    let waiting = kept::of(&*state.conn()?, doc_id)?;
    if let Some(waiting) = waiting {
        let sent = waiting.state == State::Waiting
            && matches!(
                kept_edits::deliver(&app, doc_id, &found, &waiting).await?,
                Delivered::There(_)
            );
        if !sent {
            return no(No {
                because: Because::NotEditable,
                message:
                    "An edit of this document hasn't arrived where the document lives yet. Send it \
                          or throw it away first."
                        .into(),
            });
        }
    }
    let way = Source::of_place(&*state.conn()?, &found.source_id)?;
    // Without it the first look reads the original once more.
    let seen = match way {
        Some((source, id)) => source.file(&id).await?.version(),
        None => None,
    };
    let engine = Sidecar(app.clone());
    let read_at = Utc::now();
    let opened = match kept_edits::place(&found, &engine).open().await? {
        Ok(opened) => opened,
        Err(refusal) => return no(refusal),
    };
    let vault = OurVault(app.clone());
    let album = linked::pictures_of(&opened, &Album::default(), &engine, &vault).await?;
    let link = Link {
        seen,
        looked_at: Some(read_at),
        ..linked::begun(&found.source_id, &opened, album, read_at)?
    };
    let worker = app.clone();
    let done = spawn_blocking_result("turn into document", move || {
        let state = worker.state::<AppState>();
        state.check_same_vault(found.epoch)?;
        let also = |tx: &rusqlite::Connection| linked::put(tx, &link);
        let done = ingest::edit::turned::document_of_file(
            &state,
            doc_id,
            &link.source_id,
            &link.body,
            &also,
        )?;
        crate::duplicates::forget_document(&worker, doc_id);
        Ok(done)
    });
    match done.await? {
        DocumentWrite::Saved { document, .. } => {
            let _ = app.emit(DOCUMENT_EDIT, doc_id);
            Ok(Turned::Done { document })
        }
        DocumentWrite::Refused { because, message } => no(No {
            because: match because {
                RefusedBecause::Gone => Because::Gone,
                RefusedBecause::TooLong => Because::TooLong,
                _ => Because::NotEditable,
            },
            message,
        }),
    }
}

/// Keep this one the file it is, although its account's files become documents when they are edited.
#[tauri::command]
pub async fn leave_as_file(app: AppHandle, window: tauri::Window, doc_id: i64) -> Result<()> {
    require_the_main_window(&window)?;
    let state = app.state::<AppState>();
    let conn = state.conn()?;
    if let Some(at) = crate::locations::fetchable(&conn, doc_id)? {
        linked::stays_a_file(&conn, &at.source_id)?;
    }
    Ok(())
}

/// How a linked document and its original stand.
#[derive(Debug, Serialize)]
pub struct LinkedTo {
    pub kind: Kind,
    /// When PM last looked there.
    pub looked_at: Option<String>,
    pub why: Option<Why>,
    /// Only the person's yes is missing for PM to change it: a new sign-in begins without one.
    pub asks: bool,
    pub only_here: OnlyHere,
}

/// For [`kept_edits`]'s answer to the reader. Blocking.
pub(super) fn standing(state: &AppState, doc_id: i64) -> Result<Option<LinkedTo>> {
    let Some(link) = linked::of(&*state.conn()?, doc_id)? else {
        return Ok(None);
    };
    // Asked now and not only when PM looked last: the person may just have come from Settings.
    let (why, asks) = match original_of(state, doc_id)? {
        None => (Some(Why::Disconnected), false),
        Some(found) if !found.elsewhere.allowed => (Some(Why::NotAllowed), true),
        Some(_) => (link.why.filter(|why| *why != Why::Disconnected), false),
    };
    let text = ingest::edit::document_edit_text(state, doc_id)?.body;
    Ok(Some(LinkedTo {
        kind: link.kind,
        looked_at: link.looked_at.map(crate::file_copies::stamp),
        why,
        asks,
        only_here: link.only_here(&text.unwrap_or_default()),
    }))
}

/// Somebody has a linked document in front of them: PM looks at its original now.
#[tauri::command]
pub async fn follow_original(app: AppHandle, window: tauri::Window, doc_id: i64) -> Result<()> {
    require_the_main_window(&window)?;
    if linked::is_linked(&*app.state::<AppState>().conn()?, doc_id)? {
        soon(&app, doc_id, true);
    }
    Ok(())
}

/// End the link of one document. Its text stays in PM, the original where it is, and neither hears of the
/// other again.
#[tauri::command]
pub async fn end_document_link(app: AppHandle, window: tauri::Window, doc_id: i64) -> Result<()> {
    require_the_main_window(&window)?;
    let state = app.state::<AppState>();
    let _turn = state.edits_at_hand.turn.lock().await;
    {
        let conn = state.conn()?;
        let tx = conn.unchecked_transaction()?;
        linked::forget(&tx, doc_id)?;
        tx.commit()?;
    }
    after(&app, doc_id, false);
    Ok(())
}

/// The documents that would lose their originals when an account is disconnected, for the question what
/// becomes of them. `account` as `connector_sources` names it, or only its beginning (`gdrive:`) for every
/// account of a provider.
#[tauri::command]
pub fn documents_parted_by(state: Managed<'_, AppState>, account: String) -> Result<Vec<Parted>> {
    let every = account.ends_with(':');
    linked::parted_by(&*state.conn()?, |leaving| {
        leaving == account || (every && leaving.starts_with(&account))
    })
}

/// The answer "delete them too", once the account is out: those of the documents the person was shown that
/// have no way to their original now. How many went. Never a file in the cloud.
#[tauri::command]
pub async fn delete_parted_documents(
    app: AppHandle,
    window: tauri::Window,
    document_ids: Vec<i64>,
) -> Result<usize> {
    require_the_main_window(&window)?;
    let state = app.state::<AppState>();
    let _turn = state.edits_at_hand.turn.lock().await;
    let worker = app.clone();
    spawn_blocking_result("parted documents delete", move || {
        let forget = |id| crate::duplicates::forget_document(&worker, id);
        delete_parted(&worker.state::<AppState>(), &document_ids, &forget)
    })
    .await
}

/// [`delete_parted_documents`], with nothing else going on.
pub(crate) fn delete_parted(state: &AppState, ids: &[i64], forget: &dyn Fn(i64)) -> Result<usize> {
    let hold = state.hold_vault(HeldFor::AMoment)?;
    let conn = state.conn()?;
    state.manifest_io()?;
    let tx = conn.unchecked_transaction()?;
    let chains = index_only::RekeyChains::read(&tx)?;
    let mut leftovers = Vec::new();
    for id in linked::parted_now(&tx, ids)? {
        leftovers.extend(archivist::delete_rows(&tx, id, &chains)?);
    }
    tx.commit()?;
    drop(conn);
    let deleted = leftovers.len();
    archivist::tidy_after_delete(forget, &hold, leftovers);
    Ok(deleted)
}

/// What an editor goes on from when a linked document was changed there meanwhile.
#[derive(Debug, Serialize)]
pub struct JoinedText {
    pub text: String,
    /// What is saved, and its hash for the next save.
    pub saved: String,
    pub base_hash: String,
}

/// The editor's text with what came from the original since the editor had `was`. Nothing is saved.
#[tauri::command]
pub async fn join_document_text(
    app: AppHandle,
    doc_id: i64,
    was: String,
    mine: String,
) -> Result<Option<JoinedText>> {
    if !linked::is_linked(&*app.state::<AppState>().conn()?, doc_id)? {
        return Ok(None);
    }
    let (saved, base_hash) = text_of(&app, doc_id).await?;
    spawn_blocking_result("join text", move || {
        Ok(Some(JoinedText {
            text: linked::joined(&was, &saved, &mine),
            saved,
            base_hash,
        }))
    })
    .await
}
