// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Edits of connected documents that go both ways: kept on this computer first, then sent to where the
//! document lives, at once or when that can be reached again. Thin over [`crate::connected_edit`], whose
//! `send` and `kept` own the rules. Documents in Google Drive and in OneDrive are edited so.
//!
//! One edit is sent at a time. While a document is open in the editor only the editor sends its edits,
//! because what comes back is the page it goes on from; [`spawn_edit_sender`] sends the rest.
//!
//! As the editor's own commands, these change a person's files: only PM's main window may call them, and no
//! model path may come near (`scripts/check-document-write-fence.mjs`, INVARIANTS.md I-43).

use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::connected_edit::{find, require_the_main_window, Found, Sidecar};
use super::linked_documents::{self, LinkedTo};
use crate::blocking::spawn_blocking_result;
use crate::connected_edit::{
    self,
    drive_io::InDrive,
    join::{Clash, Side},
    kept::{self, Fresh, KeptEdit, Listed, State, What, Why},
    linked,
    onedrive_io::InOneDrive,
    page,
    send::{self, Chosen, Edit, Outcome, Place, Sent, Version},
    Answer, Because, Change, Home, Kind, No, Opened, Raw, Saved,
};
use crate::error::{Error, Result};
use crate::file_copies::source;
use crate::ingest::edit::DocumentWrite;
use crate::{db, drive, file_copies, google, ingest, paths, settings, AppState};

/// An edit was sent, or a version came or went: the document's number. The reader looks again.
pub const DOCUMENT_EDIT: &str = "document-edit";

/// `settings` key: how far the providers' clock was ahead of this computer's when PM last saved by it, in
/// ms.
pub const CLOCK_AHEAD_KEY: &str = "server_clock_ahead";

/// How long after its last word the editor is taken to be open. It sends what it kept again every minute.
const AT_HAND: Duration = Duration::from_secs(3 * 60);
/// How many versions PM remembers of what the editor opened.
const MOST_OPEN: usize = 8;
const EVERY: Duration = Duration::from_secs(60);
const TIDY_EVERY: TimeDelta = TimeDelta::hours(1);
/// How long the source has to answer before PM opens its own copy.
const SOON: Duration = Duration::from_secs(10);

/// What the editor has open, in [`AppState`]. In memory only, bound to the store epoch.
#[derive(Default)]
pub struct EditsAtHand {
    /// Held while an edit is on its way.
    pub(super) turn: tokio::sync::Mutex<()>,
    open: Mutex<Vec<AtHand>>,
}

struct AtHand {
    epoch: u64,
    doc_id: i64,
    mark: String,
    raw: Raw,
    read_at: DateTime<Utc>,
    last: Instant,
}

impl EditsAtHand {
    fn held(&self) -> std::sync::MutexGuard<'_, Vec<AtHand>> {
        self.open.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn put(&self, epoch: u64, doc_id: i64, opened: &Opened, read_at: DateTime<Utc>) {
        let mut held = self.held();
        held.retain(|one| one.epoch == epoch && (one.doc_id, &one.mark) != (doc_id, &opened.mark));
        // The editor goes on from the version before when something was typed while this one came, so that
        // one stays too. The ones used last are at the end.
        let before = held.iter().rposition(|one| one.doc_id == doc_id);
        let mut nth = 0;
        held.retain(|one| {
            nth += 1;
            one.doc_id != doc_id || Some(nth - 1) == before
        });
        if held.len() >= MOST_OPEN {
            held.remove(0);
        }
        held.push(AtHand {
            epoch,
            doc_id,
            mark: opened.mark.clone(),
            raw: opened.raw.clone(),
            read_at,
            last: Instant::now(),
        });
    }

    /// The version a mark names, if it is the one the editor has.
    fn base(&self, epoch: u64, doc_id: i64, mark: &str) -> Option<(Raw, DateTime<Utc>)> {
        let mut held = self.held();
        let at = held
            .iter()
            .position(|one| one.epoch == epoch && one.doc_id == doc_id && one.mark == mark)?;
        let mut one = held.remove(at);
        one.last = Instant::now();
        let base = (one.raw.clone(), one.read_at);
        held.push(one);
        Some(base)
    }

    fn open_now(&self) -> Vec<i64> {
        let held = self.held();
        held.iter()
            .filter(|one| one.last.elapsed() < AT_HAND)
            .map(|one| one.doc_id)
            .collect()
    }

    pub(crate) fn forget(&self) {
        self.held().clear();
    }
}

// --- the place -----------------------------------------------------------------------------------

/// A document in the cloud.
pub(super) struct InTheCloud<'a> {
    pub at: At,
    engine: &'a Sidecar,
}

pub(super) enum At {
    GoogleDoc(InDrive),
    Drive(InDrive),
    OneDrive(InOneDrive),
}

impl Place for InTheCloud<'_> {
    fn home(&self) -> Home {
        match self.at {
            At::GoogleDoc(_) | At::Drive(_) => Home::GoogleDrive,
            At::OneDrive(_) => Home::OneDrive,
        }
    }
    async fn open(&self) -> Result<Answer<Opened>> {
        match &self.at {
            At::GoogleDoc(doc) => connected_edit::open_doc(doc, self.engine).await,
            At::Drive(file) => connected_edit::open_file(file, self.engine).await,
            At::OneDrive(file) => connected_edit::open_file(file, self.engine).await,
        }
    }
    async fn save(&self, mark: &str, change: Change) -> Result<Answer<Saved>> {
        let engine = self.engine;
        match &self.at {
            At::GoogleDoc(doc) => connected_edit::save_doc(doc, engine, mark, change).await,
            At::Drive(file) => connected_edit::save_file(file, engine, mark, change, true).await,
            At::OneDrive(file) => connected_edit::save_file(file, engine, mark, change, true).await,
        }
    }
    fn ahead(&self) -> Option<i64> {
        google::clock_ahead_ms()
    }
}

/// Whether edits of a document are kept here first.
pub(super) fn goes_both_ways(home: Home) -> bool {
    home != Home::Computer
}

/// A Google Doc as the editor needs it, for PM to keep beside the file Google writes out of it. `None` when
/// PM may not edit there, or couldn't get it: the document can then only be read offline.
pub(crate) async fn doc_to_edit(app: &AppHandle, source_id: &str) -> Option<Vec<u8>> {
    let token_key = {
        let state = app.state::<AppState>();
        let conn = state.conn().ok()?;
        let key = drive::token_key_for_source(&conn, source_id).ok()??;
        connected_edit::said_yes(&conn, &key).ok()?.then_some(key)?
    };
    if !connected_edit::granted(Home::GoogleDrive, &token_key).ok()? {
        return None;
    }
    let (_, id) = source_id.rsplit_once(':')?;
    let doc = InDrive {
        token_key,
        id: id.into(),
    };
    let said = connected_edit::Doc::read(&doc).await.ok()?;
    serde_json::to_vec(&said).ok()
}

// --- open ----------------------------------------------------------------------------------------

/// Whether an error says that the source couldn't be asked, rather than what it answered.
pub(super) fn is_away(e: &Error) -> bool {
    matches!(e, Error::Http(_)) || source::is_signed_out(e)
}

/// A document for the editor: with the edit of it that waits, or as it is where it lives, or else as PM's
/// copy has it.
pub(super) async fn open(app: &AppHandle, doc_id: i64, found: &Found) -> Result<Answer<Opened>> {
    let state = app.state::<AppState>();
    let _turn = state.edits_at_hand.turn.lock().await;
    let engine = Sidecar(app.clone());
    let waiting = kept::of(&*state.conn()?, doc_id)?;
    if let Some(waiting) = waiting {
        if waiting.state == State::Waiting {
            if let Delivered::There(sent) = deliver(app, doc_id, found, &waiting).await? {
                after(app, doc_id, sent.saved.changed);
                return Ok(Ok(sent.saved.opened));
            }
        }
        let Edit {
            kind,
            base,
            base_at,
            change,
            ..
        } = waiting.edit;
        let opened = connected_edit::opened(kind, base, None, &engine).await?;
        return Ok(opened.map(|mut opened| {
            state
                .edits_at_hand
                .put(found.epoch, doc_id, &opened, base_at);
            match change {
                Change::Text { text } => opened.body = Some(text),
                Change::Page { now, .. } => {
                    let page = opened.page.as_ref().unwrap_or(&Value::Null);
                    opened.edited = Some(send::with_edit(page, &now)["blocks"].take());
                }
            }
            opened
        }));
    }

    let place = place(found, &engine);
    let has_copy = file_copies::has(&*state.conn()?, doc_id)?;
    let read_at = Utc::now();
    let answer = if has_copy {
        match tokio::time::timeout(SOON, place.open()).await {
            Ok(Err(e)) if !is_away(&e) => return Err(e),
            Ok(Ok(answer)) => Some(answer),
            Ok(Err(_)) | Err(_) => None,
        }
    } else {
        Some(place.open().await?)
    };
    let (answer, read_at) = match answer {
        Some(answer) => (answer, read_at),
        None => from_copy(app, doc_id, found.elsewhere.kind, &engine).await?,
    };
    if let Ok(opened) = &answer {
        state
            .edits_at_hand
            .put(found.epoch, doc_id, opened, read_at);
    }
    Ok(answer)
}

const NOT_HERE: &str =
    "PM can't reach this document right now, and doesn't have what it needs to edit it offline yet.";

async fn from_copy(
    app: &AppHandle,
    doc_id: i64,
    kind: Kind,
    engine: &Sidecar,
) -> Result<(Answer<Opened>, DateTime<Utc>)> {
    let nothing = || Error::Other(NOT_HERE.into());
    let copy = file_copies::fetch::read(app, doc_id)
        .await
        .ok_or_else(nothing)?;
    let raw = match (kind, copy.exported, copy.beside) {
        (Kind::GoogleDoc, _, Some(doc)) => {
            Raw::Doc(serde_json::from_slice(&doc).map_err(|_| nothing())?)
        }
        (Kind::GoogleDoc, _, None) | (_, true, _) => return Err(nothing()),
        (_, false, _) => Raw::File(copy.bytes),
    };
    let kept_at = copy.kept_at.parse().map_err(|_| nothing())?;
    let opened = connected_edit::opened(kind, raw, None, engine).await?;
    Ok((opened, kept_at))
}

pub(super) fn place<'a>(found: &Found, engine: &'a Sidecar) -> InTheCloud<'a> {
    let token_key = found.target.token_key.clone().unwrap_or_default();
    let id = found.target.at.clone();
    let at = match (found.target.home, found.elsewhere.kind) {
        (Home::OneDrive, _) => At::OneDrive(InOneDrive { token_key, id }),
        (_, Kind::GoogleDoc) => At::GoogleDoc(InDrive { token_key, id }),
        _ => At::Drive(InDrive { token_key, id }),
    };
    InTheCloud { at, engine }
}

// --- save ----------------------------------------------------------------------------------------

/// What became of a save: where it belongs, or kept.
pub(super) enum Delivered {
    There(Box<Sent>),
    Kept {
        state: State,
        why: Option<Why>,
        /// What the source said, when a person can do something with it.
        message: Option<String>,
    },
}

/// Save an edit. `idle` is how long ago the last word of it was typed. `Err` of the answer: nothing was
/// kept, and the text is the editor's still.
pub(super) async fn save(
    app: &AppHandle,
    doc_id: i64,
    found: &Found,
    mark: &str,
    change: Change,
    anyway: bool,
    idle: Duration,
) -> Result<Answer<Delivered>> {
    let state = app.state::<AppState>();
    let _turn = state.edits_at_hand.turn.lock().await;
    let waiting = kept::of(&*state.conn()?, doc_id)?.filter(|kept| kept.edit.mark == mark);
    let base = state
        .edits_at_hand
        .base(found.epoch, doc_id, mark)
        .or_else(|| waiting.map(|kept| (kept.edit.base, kept.edit.base_at)));
    let Some((base, base_at)) = base else {
        // PM was started again since, or the editor went on from a version long gone.
        return Ok(Err(connected_edit::stale(found.target.home)));
    };
    let ahead = ahead(&*state.conn()?)?;
    let edit = Edit {
        kind: found.elsewhere.kind,
        mark: mark.into(),
        base,
        base_at,
        change,
        typed_at: Utc::now() - TimeDelta::from_std(idle).unwrap_or_default(),
        ahead,
    };
    // What can't be written into the document is said now, and not when it is sent one day.
    if let Err(no) = send::mine(&edit, found.target.home, anyway, &Sidecar(app.clone())).await? {
        return Ok(Err(no));
    }
    let (id, rev) = {
        let conn = state.conn()?;
        state.check_same_vault(found.epoch)?;
        kept::keep(&conn, doc_id, &found.title, &edit)?
    };
    let kept = KeptEdit {
        id,
        rev,
        document_id: Some(doc_id),
        title: found.title.clone(),
        edit,
        state: State::Waiting,
        why: None,
        clashes: Vec::new(),
        chosen: None,
    };
    deliver(app, doc_id, found, &kept).await.map(Ok)
}

/// How far the providers' clock is ahead of this computer's, or was when PM last heard of it.
pub(super) fn ahead(conn: &Connection) -> Result<Option<i64>> {
    Ok(match google::clock_ahead_ms() {
        Some(ahead) => Some(ahead),
        None => db::get_setting(conn, CLOCK_AHEAD_KEY)?.and_then(|ahead| ahead.parse().ok()),
    })
}

/// What an error on the way says of an edit, and whether it is worth trying again at once.
pub(super) fn said(e: &Error) -> (State, Option<Why>, bool) {
    match e {
        Error::Http(_) => (State::Waiting, None, true),
        e if source::is_signed_out(e) => (State::Stuck, Some(Why::SignedOut), false),
        e if source::asks_to_wait(e) => (State::Waiting, None, false),
        e if source::is_gone(e) => (State::Stuck, Some(Why::Gone), false),
        e if source::is_refused(e) => (State::Stuck, Some(Why::NotAllowed), false),
        _ => (State::Waiting, None, false),
    }
}

/// Send a kept edit, and write down what came of it. Call it with the turn held.
pub(super) async fn deliver(
    app: &AppHandle,
    doc_id: i64,
    found: &Found,
    kept: &KeptEdit,
) -> Result<Delivered> {
    let state = app.state::<AppState>();
    let engine = Sidecar(app.clone());
    let rule = file_copies::settings_for(&*state.conn()?, &found.source_id)?.both_changed;
    let conn = || {
        let conn = state.conn()?;
        state.check_same_vault(found.epoch)?;
        Ok(conn)
    };
    let place = place(found, &engine);
    let sent = send::deliver(&place, &engine, &kept.edit, rule, kept.chosen.as_ref()).await;
    let (stands, why, message, clashes, soon) = match sent {
        Ok(Ok(Outcome::Sent(sent))) => {
            finish(app, doc_id, found, kept, &sent, conn).await?;
            return Ok(Delivered::There(sent));
        }
        Ok(Ok(Outcome::Ask(clashes))) => (State::Asks, None, None, clashes, false),
        Ok(Err(No {
            because: Because::OpenElsewhere,
            ..
        })) => (State::Waiting, Some(Why::InUse), None, Vec::new(), false),
        Ok(Err(No { message, .. })) => (
            State::Stuck,
            Some(Why::Refused),
            Some(message),
            Vec::new(),
            false,
        ),
        Err(e) => {
            let (stands, why, soon) = said(&e);
            let message = (!is_away(&e)).then(|| e.to_string());
            (stands, why, message, Vec::new(), soon)
        }
    };
    let tried = (!soon).then(Utc::now);
    kept::stands(&*conn()?, &kept.id, stands, why, &clashes, tried)?;
    Ok(Delivered::Kept {
        state: stands,
        why,
        message,
    })
}

/// An edit is where it belongs: keep what lost to it and what it was saved over, and forget it here.
async fn finish<'a>(
    app: &AppHandle,
    doc_id: i64,
    found: &Found,
    kept: &KeptEdit,
    sent: &Sent,
    conn: impl Fn() -> Result<crate::DbGuard<'a>>,
) -> Result<()> {
    if sent.apart {
        let project: String = conn()?.query_row(
            "SELECT project FROM documents WHERE id = ?1",
            [doc_id],
            |r| r.get(0),
        )?;
        edit_as_its_own(app, doc_id, kept, &own_title(&kept.title), &project).await?;
    }
    let now = Utc::now();
    let fresh = |what, side, version| Fresh {
        document_id: doc_id,
        kind: kept.edit.kind,
        what,
        side,
        came_from: &kept.edit.mark,
        clashes: &sent.clashes,
        version,
    };
    {
        let conn = conn()?;
        let tx = conn.unchecked_transaction()?;
        for (side, version) in &sent.lost {
            kept::keep_lost(&tx, &fresh(What::Lost, *side, version), now)?;
        }
        kept::done(&tx, &kept.id, kept.rev)?;
        if let Some(ahead) = google::clock_ahead_ms() {
            db::set_setting(&tx, CLOCK_AHEAD_KEY, &ahead.to_string())?;
        }
        tx.commit()?;
    }
    let has_it = sent.lost.iter().any(|(side, _)| *side == Side::There);
    if let Some(before) = sent.before.as_ref().filter(|_| !has_it) {
        // The edit is saved. That PM couldn't keep what was there before doesn't undo it.
        let data = paths::data_dir(app)?;
        let _ = kept::keep_before(&conn, &data, &fresh(What::Before, Side::There, before), now);
    }
    if !found.linked {
        // The editor has PM's own text of a linked one.
        app.state::<AppState>()
            .edits_at_hand
            .put(found.epoch, doc_id, &sent.saved.opened, now);
    }
    Ok(())
}

/// What follows an edit that was sent, behind what the person is waiting for: the copy is the document as it
/// is now.
pub(super) fn after(app: &AppHandle, doc_id: i64, changed: bool) {
    let _ = app.emit(DOCUMENT_EDIT, doc_id);
    if changed {
        copy_again(app, doc_id);
    }
}

/// The same after a save of the editor, which tells the page itself.
pub(super) fn copy_again(app: &AppHandle, doc_id: i64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = file_copies::fetch::again(&app, doc_id).await;
    });
}

// --- the sender ----------------------------------------------------------------------------------

/// Sends the edits that wait, one after the other, for as long as PM runs.
pub fn spawn_edit_sender(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut tidied: Option<DateTime<Utc>> = None;
        loop {
            tokio::time::sleep(EVERY).await;
            let worker = app.clone();
            // A task of its own: one that panics ends itself and not the loop.
            let turn = tauri::async_runtime::spawn(async move { take_turn(&worker, tidied).await });
            if let Ok(Ok(at)) = turn.await {
                tidied = at;
            }
        }
    });
}

async fn take_turn(
    app: &AppHandle,
    tidied: Option<DateTime<Utc>>,
) -> Result<Option<DateTime<Utc>>> {
    if paths::data_dir_is_purged() || !settings::is_set_up(app) {
        return Ok(tidied);
    }
    let state = app.state::<AppState>();
    let now = Utc::now();
    let due = tidied.is_none_or(|at| now - at >= TIDY_EVERY || now < at);
    if due {
        kept::tidy(&*state.conn()?, now)?;
    }
    let left = kept::left_behind(&*state.conn()?)?;
    if let Some(left) = left {
        let version = mine(app, &left.edit).await?;
        own_document(app, left.edit.kind, &version, &own_title(&left.title), "").await?;
        kept::done(&*state.conn()?, &left.id, left.rev)?;
    }
    // A handful a minute: each is a request or two, and another window's edit may be waiting for the turn.
    for _ in 0..5 {
        let _turn = state.edits_at_hand.turn.lock().await;
        let next = kept::next(&*state.conn()?, now, &state.edits_at_hand.open_now())?;
        let Some((kept, doc_id)) = next.and_then(|kept| kept.document_id.map(|id| (kept, id)))
        else {
            break;
        };
        if !try_to_send(app, doc_id, &kept).await? {
            break;
        }
    }
    linked_documents::take_turns(app, now).await?;
    Ok(if due { Some(now) } else { tidied })
}

/// Send one kept edit, with what follows. Whether the next one is worth trying now. Call it with the turn
/// held.
async fn try_to_send(app: &AppHandle, doc_id: i64, kept: &KeptEdit) -> Result<bool> {
    let state = app.state::<AppState>();
    if linked::is_linked(&*state.conn()?, doc_id)? {
        linked_documents::step(app, doc_id, false).await?;
        return Ok(true);
    }
    let why = match find(app, doc_id)? {
        Ok(found) if found.elsewhere.allowed => {
            return Ok(match deliver(app, doc_id, &found, kept).await? {
                Delivered::There(sent) => {
                    if sent.saved.changed {
                        // The next sync brings it when this can't.
                        let _ = super::connectors::reindex_index_only_core(app, doc_id).await;
                    }
                    after(app, doc_id, sent.saved.changed);
                    true
                }
                Delivered::Kept {
                    state: stands, why, ..
                } => {
                    if (stands, why) != (kept.state, kept.why) {
                        after(app, doc_id, false);
                    }
                    // One that is in use says nothing of the others.
                    stands != State::Waiting || why.is_some()
                }
            });
        }
        Ok(_) => Why::NotAllowed,
        Err(_) => Why::Gone,
    };
    let now = Some(Utc::now());
    kept::stands(&*state.conn()?, &kept.id, State::Stuck, Some(why), &[], now)?;
    if kept.why != Some(why) {
        after(app, doc_id, false);
    }
    Ok(true)
}

// --- versions as documents -----------------------------------------------------------------------

pub(super) async fn mine(app: &AppHandle, edit: &Edit) -> Result<Version> {
    send::mine(edit, Home::GoogleDrive, true, &Sidecar(app.clone()))
        .await?
        .map_err(|no| Error::Other(no.message))
}

/// What an edit is called that became a document without anybody there to name it.
fn own_title(title: &str) -> String {
    let title: String = title.chars().take(180).collect();
    format!("{title} (edited in PM)")
}

/// The edit of a document that waits, as a document of its own.
async fn edit_as_its_own(
    app: &AppHandle,
    doc_id: i64,
    kept: &KeptEdit,
    title: &str,
    project: &str,
) -> Result<DocumentWrite> {
    // PM has the text of a linked one, with its pictures.
    if let Some(made) = linked_documents::as_its_own(app, doc_id, title, project).await? {
        return Ok(made);
    }
    let held = mine(app, &kept.edit).await?;
    own_document(app, kept.edit.kind, &held, title, project).await
}

/// Make a document of PM's own out of a version.
pub(super) async fn own_document(
    app: &AppHandle,
    kind: Kind,
    version: &Version,
    title: &str,
    project: &str,
) -> Result<DocumentWrite> {
    let text = match version {
        Version::Page(held) => page::markdown(blocks(held)),
        Version::File(bytes) => {
            let raw = Raw::File(bytes.clone());
            let opened = connected_edit::opened(kind, raw, None, &Sidecar(app.clone())).await?;
            let opened = opened.map_err(|no| Error::Other(no.message))?;
            match (opened.body, opened.page) {
                (Some(text), _) => text,
                (None, held) => page::markdown(blocks(&held.unwrap_or_default())),
            }
        }
    };
    create(app, title, project, text).await
}

/// A new document of PM's own, which the lists hear of.
pub(super) async fn create(
    app: &AppHandle,
    title: &str,
    project: &str,
    text: String,
) -> Result<DocumentWrite> {
    let (title, project) = (title.to_string(), project.to_string());
    let app = app.clone();
    spawn_blocking_result("keep version", move || {
        let state = app.state::<AppState>();
        let made = ingest::edit::create_document(&state, &title, &project, &text, None)?;
        match &made {
            DocumentWrite::Saved { document, .. } => {
                let _ = app.emit(ingest::DOCUMENT_LANDED, document);
                Ok(made)
            }
            DocumentWrite::Refused { message, .. } => Err(Error::Other(message.clone())),
        }
    })
    .await
}

pub(super) fn blocks(page: &Value) -> &[Value] {
    page["blocks"].as_array().map_or(&[], Vec::as_slice)
}

/// A version as the reader shows it: with its formatting, or its text.
#[derive(Debug, Default, Serialize)]
pub struct VersionView {
    pub view: Option<Value>,
    pub text: Option<String>,
}

async fn shown(app: &AppHandle, kind: Kind, version: Version) -> Result<VersionView> {
    let bytes = match version {
        Version::Page(held) => {
            return Ok(VersionView {
                view: Some(page::page_to_read(&held, blocks(&held))),
                text: None,
            })
        }
        Version::File(bytes) => bytes,
    };
    if kind == Kind::Word {
        let app = app.clone();
        let view = spawn_blocking_result("view version", move || {
            super::document_view::view_bytes(&app, bytes, "docx")
        });
        return Ok(VersionView {
            view: Some(view.await?),
            text: None,
        });
    }
    let raw = Raw::File(bytes);
    let opened = connected_edit::opened(kind, raw, None, &Sidecar(app.clone())).await?;
    Ok(VersionView {
        view: None,
        text: opened.ok().and_then(|opened| opened.body),
    })
}

/// The document with the edit of it that isn't where it lives yet, for the reader.
pub(super) async fn edit_to_show(app: &AppHandle, doc_id: i64) -> Result<Option<VersionView>> {
    let kept = kept::of(&*app.state::<AppState>().conn()?, doc_id)?;
    // PM has the text of a linked document itself.
    Ok(
        match kept.filter(|kept| !matches!(kept.edit.base, Raw::Page(_))) {
            Some(kept) => Some(shown(app, kept.edit.kind, mine(app, &kept.edit).await?).await?),
            None => None,
        },
    )
}

// --- commands ------------------------------------------------------------------------------------

/// The edit of a document that waits, for the reader.
#[derive(Debug, Serialize)]
pub struct WaitingEdit {
    pub state: State,
    pub why: Option<Why>,
    pub typed_at: String,
    /// What the person is asked, when it `asks`.
    pub clashes: Vec<Clash>,
}

/// What PM keeps of a document's edits.
#[derive(Debug, Serialize)]
pub struct DocumentVersions {
    /// Where it lives, or lived.
    pub home: Home,
    pub edit: Option<WaitingEdit>,
    pub versions: Vec<Listed>,
    /// For a document of PM's own that stays in step with the one there.
    pub linked: Option<LinkedTo>,
}

/// Where a document lives, also when it is gone there.
fn home_of(conn: &Connection, doc_id: i64) -> Result<Home> {
    let place = match linked::of(conn, doc_id)? {
        Some(link) => Some(link.source_id),
        None => crate::locations::fetchable(conn, doc_id)?.map(|at| at.source_id),
    };
    Ok(match place.as_deref().unwrap_or_default() {
        at if at.starts_with("onedrive:") => Home::OneDrive,
        at if at.starts_with("local:") => Home::Computer,
        _ => Home::GoogleDrive,
    })
}

/// Blocking, and called with no DB guard held.
fn versions(state: &AppState, doc_id: i64) -> Result<DocumentVersions> {
    let linked = linked_documents::standing(state, doc_id)?;
    let conn = &*state.conn()?;
    Ok(DocumentVersions {
        linked,
        home: home_of(conn, doc_id)?,
        edit: kept::of(conn, doc_id)?.map(|kept| WaitingEdit {
            state: kept.state,
            why: kept.why,
            typed_at: file_copies::stamp(kept.edit.typed_at),
            clashes: kept.clashes,
        }),
        versions: kept::list(conn, doc_id)?,
    })
}

#[tauri::command]
pub async fn list_document_versions(app: AppHandle, doc_id: i64) -> Result<DocumentVersions> {
    spawn_blocking_result("versions", move || {
        versions(&app.state::<AppState>(), doc_id)
    })
    .await
}

/// A version in full, with its document's number and when it is from.
async fn version(app: &AppHandle, id: String) -> Result<(i64, Kind, Version, String)> {
    let app = app.clone();
    spawn_blocking_result("version", move || {
        let state = app.state::<AppState>();
        kept::read(|| state.conn(), &paths::data_dir(&app)?, &id)
    })
    .await?
    .ok_or_else(|| Error::Other("PM doesn't have this version any more.".into()))
}

#[tauri::command]
pub async fn view_document_version(app: AppHandle, id: String) -> Result<VersionView> {
    let (_, kind, held, _) = version(&app, id).await?;
    shown(&app, kind, held).await
}

/// Make a document of PM's own out of a version, or out of the edit that waits, which is done with then.
#[tauri::command]
pub async fn keep_document_version(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
    id: Option<String>,
    title: String,
) -> Result<DocumentWrite> {
    require_the_main_window(&window)?;
    let state = app.state::<AppState>();
    let project: String = state.conn()?.query_row(
        "SELECT project FROM documents WHERE id = ?1",
        [doc_id],
        |r| r.get(0),
    )?;
    if let Some(id) = id {
        let (_, kind, held, _) = version(&app, id).await?;
        return own_document(&app, kind, &held, &title, &project).await;
    }
    let _turn = state.edits_at_hand.turn.lock().await;
    let Some(kept) = kept::of(&*state.conn()?, doc_id)? else {
        return Err(Error::Other("This edit has been sent meanwhile.".into()));
    };
    let made = edit_as_its_own(&app, doc_id, &kept, &title, &project).await?;
    linked_documents::undo(&app, doc_id).await?;
    kept::done(&*state.conn()?, &kept.id, kept.rev)?;
    after(&app, doc_id, false);
    Ok(made)
}

/// Delete a version, or throw the edit that waits away.
#[tauri::command]
pub async fn delete_document_version(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
    id: Option<String>,
) -> Result<DocumentVersions> {
    require_the_main_window(&window)?;
    let state = app.state::<AppState>();
    let _turn = state.edits_at_hand.turn.lock().await;
    if id.is_none() {
        linked_documents::undo(&app, doc_id).await?;
    }
    let conn = state.conn()?;
    match id {
        Some(id) => {
            kept::delete(&conn, &id)?;
            file_copies::sweep(&conn, &paths::data_dir(&app)?, Utc::now())?;
        }
        None => {
            if let Some(kept) = kept::of(&conn, doc_id)? {
                kept::done(&conn, &kept.id, kept.rev)?;
            }
        }
    }
    drop(conn);
    let left = versions(&state, doc_id)?;
    after(&app, doc_id, false);
    Ok(left)
}

/// Send the edit that waits now: because the person asked, or with their answer to each clash.
#[tauri::command]
pub async fn send_document_edit(
    app: AppHandle,
    window: tauri::Window,
    doc_id: i64,
    chosen: Option<Chosen>,
) -> Result<DocumentVersions> {
    require_the_main_window(&window)?;
    let state = app.state::<AppState>();
    let _turn = state.edits_at_hand.turn.lock().await;
    if let Some(chosen) = &chosen {
        kept::choose(&*state.conn()?, doc_id, chosen)?;
    }
    let kept = kept::of(&*state.conn()?, doc_id)?;
    if let Some(kept) = kept {
        try_to_send(&app, doc_id, &kept).await?;
    }
    versions(&state, doc_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(mark: &str) -> Opened {
        Opened {
            kind: Kind::Text,
            mark: mark.into(),
            body: Some(mark.into()),
            page: None,
            edited: None,
            raw: Raw::File(mark.as_bytes().to_vec()),
            changed_at: None,
        }
    }

    #[test]
    fn the_editor_can_go_on_from_the_version_it_last_saved_on() {
        let at_hand = EditsAtHand::default();
        let now = Utc::now();
        let has = |mark| at_hand.base(1, 7, mark).is_some();
        at_hand.put(1, 7, &text("a"), now);
        at_hand.put(1, 7, &text("b"), now);
        // Typed while "b" was on its way: the next save is made on "a" again, and brings "c".
        assert!(has("a"));
        at_hand.put(1, 7, &text("c"), now);
        assert!(has("a") && has("c") && !has("b"));
        // Saved on "c", it is what "d" comes after.
        at_hand.put(1, 7, &text("d"), now);
        assert!(has("c") && has("d") && !has("a"));
        assert_eq!(at_hand.open_now(), [7, 7]);
    }

    #[test]
    fn what_the_editor_opened_is_bounded_and_goes_with_the_store() {
        let at_hand = EditsAtHand::default();
        for id in 0..20 {
            at_hand.put(1, id, &text("a"), Utc::now());
        }
        assert_eq!(at_hand.open_now().len(), MOST_OPEN);
        assert!(at_hand.base(2, 19, "a").is_none());
        at_hand.put(2, 3, &text("a"), Utc::now());
        assert_eq!(at_hand.open_now(), [3]);
    }
}
