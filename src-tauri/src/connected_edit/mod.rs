// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Editing a connected document: a file in a watched folder, in Google Drive or in OneDrive. The file is
//! the person's own, and nothing but an edit they saved ever goes into it.
//!
//! What can be edited is Word files, Google Docs and plain text ([`Kind`]). A save reads the file again
//! first. If it isn't, to the letter, the one that was opened, nothing is written and the newer one stands
//! ([`Because::Stale`]). Otherwise the change alone goes in: the document engine rewrites the paragraphs
//! that were edited and leaves the rest of a Word file as it was (`sidecar/pm_edit_word.py`), a Google Doc
//! is sent only the requests for the difference (`pm_edit_google.py`), and a text file keeps its encoding
//! and its line ends ([`text`]). The provider is told which version the change was made on, so an edit that
//! lands in between is refused by it too, where it can do that.
//!
//! An edit of a document in Google Drive or OneDrive is kept on this computer first ([`kept`]) and then brought
//! there ([`send`]), joined with what somebody else changed meanwhile ([`join`]): INVARIANTS.md I-55. A file on
//! this computer is only saved while it is as it was opened.
//!
//! Each account is asked for once, on the first Edit: the sign-in a sync uses can only read. Holding the
//! permission isn't enough ([`allowed`]): a grant can outlive a disconnect, so PM keeps the person's own
//! yes beside it.
//!
//! Nothing a model says gets here: `scripts/check-document-write-fence.mjs` keeps every model path away
//! (INVARIANTS.md I-43). No text, title or path of a document goes into an error or a log.

pub mod disk;
pub mod drive_io;
pub mod join;
pub mod kept;
pub mod linked;
pub mod onedrive_io;
pub mod page;
pub mod send;
mod text;

#[cfg(test)]
mod tests;

use std::future::Future;

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::index_only::SourceState;
use crate::ingest::edit::{EditMode, EditPolicy};
use crate::ingest::hex_digest;

/// How a connected document is read and written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Word,
    GoogleDoc,
    /// A Markdown file: the editor has its text, as it has a vault document's.
    Markdown,
    /// A plain text file: the same, but what looks like Markdown in it is only text.
    Text,
}

/// Where it lives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Home {
    Computer,
    GoogleDrive,
    OneDrive,
}

/// What the policy says of a document that can be edited where it lives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Elsewhere {
    pub kind: Kind,
    pub home: Home,
    /// PM may change files there. Without it, the first Edit asks ([`allowed`]).
    pub allowed: bool,
    /// The person wants it to become a document of PM's own when they edit it ([`linked::turns`]).
    pub turns: bool,
}

// --- what may be edited -------------------------------------------------------------------------

const WORD: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const GOOGLE_DOC: &str = "application/vnd.google-apps.document";

/// The kind of a file that is only text, by its extension.
fn text_kind(ext: &str) -> Option<Kind> {
    match ext {
        "md" | "markdown" => Some(Kind::Markdown),
        "txt" => Some(Kind::Text),
        _ => None,
    }
}

/// The kind of a file the provider has just described.
fn kind_of(name: &str, mime: &str) -> Option<Kind> {
    if mime == GOOGLE_DOC {
        return Some(Kind::GoogleDoc);
    }
    match crate::commands::ext_of(name).as_deref() {
        Some("docx") => Some(Kind::Word),
        _ if mime == WORD => Some(Kind::Word),
        ext => ext.and_then(text_kind),
    }
}

/// The kind of a file by what PM has stored of it: its name, and its place or its web address. Asked
/// before anything is fetched, so it says what the reader offers; opening asks the provider.
fn kind_by_row(home: Home, title: &str, place: &str) -> std::result::Result<Kind, &'static str> {
    const SHEET: &str =
        "This is a spreadsheet, and PM can't edit those yet. Edit it where it lives \
                         and PM picks up the change.";
    const SLIDES: &str =
        "These are slides, and PM can't edit those yet. Edit them where they live \
                          and PM picks up the change.";
    // An Office file has the address of a Google Doc, with this in it.
    let office = place.contains("rtpof=true");
    if home == Home::GoogleDrive && !office {
        if place.contains("docs.google.com/document/") {
            return Ok(Kind::GoogleDoc);
        }
        if place.contains("docs.google.com/spreadsheets/") {
            return Err(SHEET);
        }
        if place.contains("docs.google.com/presentation/") {
            return Err(SLIDES);
        }
    }
    let name = if home == Home::Computer { place } else { title };
    match crate::commands::ext_of(name).as_deref() {
        Some("docx") => Ok(Kind::Word),
        Some("md" | "markdown") => Ok(Kind::Markdown),
        Some("txt") => Ok(Kind::Text),
        Some("xlsx" | "xlsm" | "xls" | "ods" | "csv" | "tsv") => Err(SHEET),
        Some("pptx" | "ppt" | "odp") => Err(SLIDES),
        Some("doc" | "odt" | "rtf") => Err(
            "PM can edit Word's newer files (.docx), not this older kind. Save it as .docx to edit \
             it here.",
        ),
        Some("pdf") => Err("This is a PDF, which is made to be read and not changed."),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "heif" | "tif" | "tiff" | "bmp") => {
            Err("This is a picture, so there's no text to edit.")
        }
        _ if office && place.contains("docs.google.com/document/") => Ok(Kind::Word),
        _ => Err("PM can't edit this kind of file. Edit it where it lives and PM picks up the change."),
    }
}

/// The document's file, as PM knows it before anything is fetched.
#[derive(Debug, Clone)]
pub(crate) struct Target {
    pub home: Home,
    /// Its place on this computer, or its id at the provider.
    pub at: String,
    /// The keychain key of the sign-in that reaches it. `None` for a file on this computer.
    pub token_key: Option<String>,
}

/// The policy of an index-only document, and its file when PM knows where it is. `None` for a document that
/// isn't one: the vault's own are `ingest::edit`'s.
pub(crate) fn look(conn: &Connection, id: i64) -> Result<Option<(EditPolicy, Option<Target>)>> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT source_type, title FROM documents WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((_, title)) = row.filter(|(kind, _)| kind == crate::ingest::SOURCE_TYPE_INDEX_ONLY)
    else {
        return Ok(None);
    };
    let no = |reason| {
        Ok(Some((
            EditPolicy {
                mode: EditMode::None,
                reason,
                elsewhere: None,
            },
            None,
        )))
    };
    let location =
        crate::locations::fetchable(conn, id)?.filter(|at| at.state != SourceState::SourceMissing);
    let Some(location) = location else {
        return no("The file isn't there any more, so there's nothing to edit.");
    };
    let place = location.external_ref.unwrap_or_default();
    let Some(target) = target_of(conn, &location.source_id, &place)? else {
        return no(NOT_TEXT);
    };
    let kind = match kind_by_row(target.home, &title, &place) {
        Ok(kind) => kind,
        Err(reason) => return no(reason),
    };
    if target.home == Home::Computer && disk::is_read_only(&target.at) {
        return no("This file can only be read on this computer, so PM can't change it.");
    }
    let policy = EditPolicy {
        mode: EditMode::InPlace,
        reason: match target.home {
            Home::Computer => "Saving changes the file on this computer.",
            Home::GoogleDrive => "Saving changes the file in Google Drive.",
            Home::OneDrive => "Saving changes the file in OneDrive.",
        },
        elsewhere: Some(Elsewhere {
            kind,
            home: target.home,
            allowed: allowed(conn, &target)?,
            turns: linked::turns(conn, &location.source_id, target.home, kind)?,
        }),
    };
    Ok(Some((policy, Some(target))))
}

/// The file a source id names, with the sign-in that reaches it. `place` is where one on this computer is.
/// `None` when PM has no account that reads it.
pub(crate) fn target_of(conn: &Connection, source_id: &str, place: &str) -> Result<Option<Target>> {
    if source_id.starts_with("local:") {
        return Ok(Some(Target {
            home: Home::Computer,
            at: place.to_string(),
            token_key: None,
        }));
    }
    let Some((_, item)) = source_id.rsplit_once(':') else {
        return Ok(None);
    };
    let (home, token_key) = if let Some(key) = crate::drive::token_key_for_source(conn, source_id)?
    {
        (Home::GoogleDrive, key)
    } else if let Some(email) = crate::onedrive::account_of(source_id) {
        (Home::OneDrive, crate::onedrive::account_token_key(&email))
    } else {
        return Ok(None);
    };
    Ok(Some(Target {
        home,
        at: item.to_string(),
        token_key: Some(token_key),
    }))
}

const NOT_TEXT: &str =
    "PM only has an index of this item, not its text, so it can't be edited here.";

// --- the permission -----------------------------------------------------------------------------

/// `settings` key: the sign-ins whose files the person let PM change, by keychain key, as a JSON list.
pub const ALLOWED_KEY: &str = "document_editing_allowed";

/// Whether PM may change the files a sign-in reaches: the person said so here, and the provider granted it.
pub(crate) fn allowed(conn: &Connection, target: &Target) -> Result<bool> {
    let Some(key) = &target.token_key else {
        return Ok(true);
    };
    Ok(said_yes(conn, key)? && granted(target.home, key)?)
}

/// The person's own half of it: they let PM change the files this sign-in reaches.
pub(crate) fn said_yes(conn: &Connection, token_key: &str) -> Result<bool> {
    Ok(
        crate::calendar_editing::read_account_set(conn, ALLOWED_KEY)?
            .contains(&token_key.to_lowercase()),
    )
}

/// Whether the saved sign-in can write.
pub(crate) fn granted(home: Home, token_key: &str) -> Result<bool> {
    match home {
        Home::Computer => Ok(true),
        Home::GoogleDrive => {
            crate::google::token_has_scope(token_key, crate::google::DRIVE_EDIT_SCOPE)
        }
        Home::OneDrive => Ok(
            crate::microsoft::token_scope(token_key)?.is_some_and(|scopes| {
                crate::microsoft::scope_grants(&scopes, crate::microsoft::ONEDRIVE_WRITE_PERMISSION)
            }),
        ),
    }
}

/// The person's yes for one sign-in, or its end: a disconnect takes it back.
pub(crate) fn set_allowed(conn: &Connection, token_key: &str, yes: bool) -> Result<()> {
    let mut all = crate::calendar_editing::read_account_set(conn, ALLOWED_KEY)?;
    let key = token_key.to_lowercase();
    let changed = if yes {
        all.insert(key)
    } else {
        all.remove(&key)
    };
    if !changed {
        return Ok(());
    }
    crate::calendar_editing::write_account_set(conn, ALLOWED_KEY, &all)
}

// --- what a save answers ------------------------------------------------------------------------

/// Why nothing was opened or saved. The text is still the editor's to keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Because {
    /// The file changed where it lives after it was opened.
    Stale,
    /// It can't be edited, or this edit can't be made in it. The message says why.
    NotEditable,
    /// Google or Microsoft hasn't been asked for write access yet.
    NeedsPermission,
    /// Another app on this computer has the file open.
    OpenElsewhere,
    /// Some of it would look different from what the editor shows. Saving again with `anyway` does it.
    LooksDifferent,
    TooLong,
    /// The document isn't in PM any more.
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct No {
    pub because: Because,
    pub message: String,
}

fn no(because: Because, message: impl Into<String>) -> No {
    No {
        because,
        message: message.into(),
    }
}

/// An answer, or a refusal the page can show.
pub(crate) type Answer<T> = std::result::Result<T, No>;

pub(crate) fn stale(home: Home) -> No {
    let place = match home {
        Home::Computer => "on this computer",
        Home::GoogleDrive => "in Google Drive",
        Home::OneDrive => "in OneDrive",
    };
    no(
        Because::Stale,
        format!(
            "This file has changed {place} since you opened it, so nothing was saved over it. Reload \
             it to go on from the newer one."
        ),
    )
}

/// A document as the editor gets it.
#[derive(Debug, Clone, Serialize)]
pub struct Opened {
    pub kind: Kind,
    /// Names exactly what was opened. A save sends it back.
    pub mark: String,
    /// The text of a [`Kind::Markdown`] or [`Kind::Text`] file.
    pub body: Option<String>,
    /// The engine's answer for the others: `{blocks, pictures, notes, tracked}`.
    pub page: Option<Value>,
    /// The blocks the page shall show instead of its own: an edit made on it that isn't where the document
    /// lives yet ([`kept`]). A text has it in `body` already.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edited: Option<Value>,
    /// What was read.
    #[serde(skip)]
    pub raw: Raw,
    /// When it was last changed where it lives, by the clock there.
    #[serde(skip)]
    pub changed_at: Option<DateTime<Utc>>,
}

/// A document as it was read from where it lives.
#[derive(Debug, Clone, PartialEq)]
pub enum Raw {
    File(Vec<u8>),
    /// A Google Doc, as Google's own API describes it.
    Doc(Value),
    /// Either, by its page alone: `{blocks, notes}`. Nothing can be written into that; what it was is in
    /// what was read from it ([`linked`]).
    Page(Value),
}

/// What the editor asks to have saved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Change {
    Text {
        text: String,
    },
    /// The document's blocks as they were opened, and as they shall be.
    Page {
        was: Value,
        now: Value,
    },
}

/// A save that was made.
#[derive(Debug)]
pub(crate) struct Saved {
    /// The document as it is now, read again from where it lives.
    pub opened: Opened,
    /// `false` when it already was exactly this.
    pub changed: bool,
    /// What came back isn't quite what was sent, so the editor should show it.
    pub came_back_different: bool,
}

// --- the engine and the places ------------------------------------------------------------------

/// The document engine, as a save uses it.
pub(crate) trait Engine: Sync {
    /// `method` is one of `edit_open`, `edit_save`, `edit_check`, `edit_holds`. A Word file goes beside `params`.
    fn ask(
        &self,
        method: &'static str,
        params: Value,
        word: Option<Vec<u8>>,
    ) -> impl Future<Output = Result<Value>> + Send;
}

/// A file as it is where it lives.
#[derive(Debug, Clone)]
pub(crate) struct Held {
    pub kind: Option<Kind>,
    pub mime: String,
    pub bytes: Vec<u8>,
    /// What the provider calls this version, for a write that must not go over another one.
    pub version: String,
    /// `None`: it can be changed. Else why it can't.
    pub locked: Option<&'static str>,
    /// When it was last changed, if the provider said.
    pub changed_at: Option<DateTime<Utc>>,
}

/// How a write came out, when it came out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Wrote {
    Done,
    /// Somebody else changed it in between, so nothing was written.
    Changed,
    /// An app has it open.
    InUse(&'static str),
}

/// A place files live in.
pub(crate) trait Files: Sync {
    fn home(&self) -> Home;
    fn read(&self) -> impl Future<Output = Result<Held>> + Send;
    /// Puts `bytes` in place of what was `held`, or doesn't.
    fn write(&self, held: &Held, bytes: Vec<u8>) -> impl Future<Output = Result<Wrote>> + Send;
}

/// What is known of a Google Doc before it is read.
pub(crate) struct DocAbout {
    pub locked: Option<&'static str>,
    pub changed_at: Option<DateTime<Utc>>,
}

/// One Google Doc.
pub(crate) trait Doc: Sync {
    /// Why it can't be changed, if it can't, and when it last was.
    fn about(&self) -> impl Future<Output = Result<DocAbout>> + Send;
    /// The document as Google's own API describes it.
    fn read(&self) -> impl Future<Output = Result<Value>> + Send;
    /// Carries out `requests`, all or none, if the document is still at `revision`.
    fn change(
        &self,
        requests: &Value,
        revision: &str,
    ) -> impl Future<Output = Result<Wrote>> + Send;
}

// --- open ---------------------------------------------------------------------------------------

const NOT_THIS_KIND: &str =
    "PM can't edit this kind of file. Edit it where it lives and PM picks up the change.";

/// The engine's own refusal, if its answer is one.
fn refusal(said: &Value) -> Option<No> {
    said["refused"]
        .as_str()
        .map(|message| no(Because::NotEditable, message))
}

/// The page out of the engine's answer, with the mark the answer carries.
fn page_of(
    kind: Kind,
    mut said: Value,
    raw: Raw,
    changed_at: Option<DateTime<Utc>>,
) -> Result<Opened> {
    let mark = said
        .as_object_mut()
        .and_then(|answer| answer.remove("mark"))
        .and_then(|mark| mark.as_str().map(String::from))
        .ok_or_else(|| Error::Other("the document engine gave no answer PM can use".into()))?;
    Ok(Opened {
        kind,
        mark,
        body: None,
        page: Some(said),
        edited: None,
        raw,
        changed_at,
    })
}

/// A file for the editor.
pub(crate) async fn open_file(files: &impl Files, engine: &impl Engine) -> Result<Answer<Opened>> {
    let held = files.read().await?;
    if let Some(why) = held.locked {
        return Ok(Err(no(Because::NotEditable, why)));
    }
    opened_from(held, engine).await
}

async fn opened_from(held: Held, engine: &impl Engine) -> Result<Answer<Opened>> {
    match held.kind {
        Some(kind) => opened(kind, Raw::File(held.bytes), held.changed_at, engine).await,
        None => Ok(Err(no(Because::NotEditable, NOT_THIS_KIND))),
    }
}

/// What was read, for the editor.
pub(crate) async fn opened(
    kind: Kind,
    raw: Raw,
    changed_at: Option<DateTime<Utc>>,
    engine: &impl Engine,
) -> Result<Answer<Opened>> {
    let said = match (kind, &raw) {
        (Kind::Markdown | Kind::Text, Raw::File(bytes)) => {
            let mark = hex_digest(bytes);
            return Ok(text::shown(bytes).map(|body| Opened {
                kind,
                mark,
                body: Some(body),
                page: None,
                edited: None,
                raw,
                changed_at,
            }));
        }
        (Kind::Word, Raw::File(bytes)) => {
            engine
                .ask("edit_open", json!({}), Some(bytes.clone()))
                .await?
        }
        (Kind::GoogleDoc, Raw::Doc(doc)) => {
            engine
                .ask("edit_open", json!({ "google": doc }), None)
                .await?
        }
        (_, Raw::Page(page)) => {
            return Ok(Ok(Opened {
                kind,
                mark: String::new(),
                body: None,
                page: Some(page.clone()),
                edited: None,
                raw,
                changed_at,
            }))
        }
        _ => return Ok(Err(no(Because::NotEditable, NOT_THIS_KIND))),
    };
    Ok(match refusal(&said) {
        Some(no) => Err(no),
        None => Ok(page_of(kind, said, raw, changed_at)?),
    })
}

/// A Google Doc for the editor.
pub(crate) async fn open_doc(doc: &impl Doc, engine: &impl Engine) -> Result<Answer<Opened>> {
    let about = doc.about().await?;
    if let Some(why) = about.locked {
        return Ok(Err(no(Because::NotEditable, why)));
    }
    let raw = Raw::Doc(doc.read().await?);
    opened(Kind::GoogleDoc, raw, about.changed_at, engine).await
}

// --- save ---------------------------------------------------------------------------------------

const CANT_TELL: &str =
    "The connection broke while PM was saving, so PM can't say whether your edit is in the file. Your \
     text is still here. Look at the file where it lives before you save again.";

/// Save an edit into a file. `mark` names the one that was opened; `anyway` is the person's yes to one that
/// will look different in places.
pub(crate) async fn save_file(
    files: &impl Files,
    engine: &impl Engine,
    mark: &str,
    change: Change,
    anyway: bool,
) -> Result<Answer<Saved>> {
    let held = files.read().await?;
    if let Some(why) = held.locked {
        return Ok(Err(no(Because::NotEditable, why)));
    }
    if hex_digest(&held.bytes) != mark {
        return Ok(Err(stale(files.home())));
    }
    let changed = changed_file(
        held.kind,
        &held.bytes,
        mark,
        &change,
        anyway,
        files.home(),
        engine,
    );
    let bytes = match changed.await? {
        Ok(bytes) => bytes,
        Err(no) => return Ok(Err(no)),
    };
    if bytes == held.bytes {
        return Ok(opened_from(held, engine).await?.map(|opened| Saved {
            opened,
            changed: false,
            came_back_different: false,
        }));
    }

    match files.write(&held, bytes.clone()).await {
        Ok(Wrote::Done) => {}
        Ok(Wrote::Changed) => return Ok(Err(stale(files.home()))),
        Ok(Wrote::InUse(why)) => return Ok(Err(no(Because::OpenElsewhere, why))),
        // It may have arrived although the answer didn't.
        Err(Error::Http(e)) => match files.read().await {
            Ok(now) if now.bytes == bytes => {}
            Ok(now) if now.bytes == held.bytes => return Err(Error::Http(e)),
            _ => return Err(Error::Other(CANT_TELL.into())),
        },
        Err(e) => return Err(e),
    }

    // What the next save has to find is what the provider says is there now: OneDrive for work writes its
    // own notes into a Word file it is given. A provider that is a moment behind still has the old one, and
    // one that can't be asked has nothing: what was sent stands then.
    let sent = Held {
        bytes,
        ..held.clone()
    };
    let now = match files.read().await {
        Ok(now) if now.bytes != held.bytes => now,
        _ => sent.clone(),
    };
    let opened = match opened_from(now, engine).await? {
        Ok(opened) => opened,
        Err(_) => match opened_from(sent, engine).await? {
            Ok(opened) => opened,
            Err(no) => return Err(Error::Other(no.message)),
        },
    };
    Ok(Ok(Saved {
        opened,
        changed: true,
        came_back_different: false,
    }))
}

/// A file's bytes with an edit in them.
async fn changed_file(
    kind: Option<Kind>,
    held: &[u8],
    mark: &str,
    change: &Change,
    anyway: bool,
    home: Home,
    engine: &impl Engine,
) -> Result<Answer<Vec<u8>>> {
    Ok(match (kind, change) {
        (Some(Kind::Markdown | Kind::Text), Change::Text { text }) => text::rewritten(held, text),
        (Some(Kind::Word), Change::Page { was, now }) => {
            let asked = json!({ "mark": mark, "was": was, "now": now });
            let said = engine.ask("edit_save", asked, Some(held.to_vec())).await?;
            if said["stale"] == true {
                return Ok(Err(stale(home)));
            }
            if let Some(no) = refusal(&said) {
                return Ok(Err(no));
            }
            if !anyway && said["differs"].as_u64().is_some_and(|places| places > 0) {
                return Ok(Err(no(
                    Because::LooksDifferent,
                    "Word can't show some of this exactly as it looks here. Nothing has been saved \
                     yet.",
                )));
            }
            Ok(file_in(&said)?)
        }
        _ => Err(no(Because::NotEditable, NOT_THIS_KIND)),
    })
}

fn file_in(said: &Value) -> Result<Vec<u8>> {
    use base64::Engine;
    said["file"]
        .as_str()
        .and_then(|file| base64::engine::general_purpose::STANDARD.decode(file).ok())
        .ok_or_else(|| Error::Other("the document engine gave no answer PM can use".into()))
}

/// Save an edit into a Google Doc.
pub(crate) async fn save_doc(
    doc: &impl Doc,
    engine: &impl Engine,
    mark: &str,
    change: Change,
) -> Result<Answer<Saved>> {
    let Change::Page { was, now } = change else {
        return Ok(Err(no(Because::NotEditable, NOT_THIS_KIND)));
    };
    let held = doc.read().await?;
    let asked = json!({ "google": held, "mark": mark, "was": was, "now": now });
    let said = engine.ask("edit_save", asked, None).await?;
    if said["stale"] == true {
        return Ok(Err(stale(Home::GoogleDrive)));
    }
    if let Some(no) = refusal(&said) {
        return Ok(Err(no));
    }
    let requests = &said["requests"];
    let Some(asks) = requests.as_array() else {
        return Err(Error::Other(
            "the document engine gave no answer PM can use".into(),
        ));
    };
    if asks.is_empty() {
        let said = engine
            .ask("edit_open", json!({ "google": held }), None)
            .await?;
        return Ok(Ok(Saved {
            opened: page_of(Kind::GoogleDoc, said, Raw::Doc(held), None)?,
            changed: false,
            came_back_different: false,
        }));
    }
    // Without it Google would write over whatever is there.
    let revision = held["revisionId"].as_str().ok_or_else(|| {
        Error::Other(
            "Google didn't say which version of this document it is, so PM can't change it safely. \
             You may only be allowed to read it."
                .into(),
        )
    })?;
    let lost = match doc.change(requests, revision).await {
        Ok(Wrote::Done) => None,
        Ok(Wrote::Changed) => return Ok(Err(stale(Home::GoogleDrive))),
        Ok(Wrote::InUse(why)) => return Ok(Err(no(Because::OpenElsewhere, why))),
        Err(Error::Http(e)) => Some(e),
        Err(e) => return Err(e),
    };
    let after = match (doc.read().await, &lost) {
        (Ok(after), _) => after,
        (Err(_), Some(_)) => return Err(Error::Other(CANT_TELL.into())),
        (Err(_), None) => return Err(Error::Other(
            "Your edit is saved in Google Docs, but PM couldn't read the document again. Close \
                 it and open it once more before you go on."
                .into(),
        )),
    };
    let checked = engine
        .ask("edit_check", json!({ "google": after, "now": now }), None)
        .await?;
    let same = checked["same"] == true;
    let said = engine
        .ask("edit_open", json!({ "google": after }), None)
        .await?;
    let opened = page_of(Kind::GoogleDoc, said, Raw::Doc(after), None)?;
    if let Some(e) = lost {
        if opened.mark == mark {
            return Err(Error::Http(e));
        }
        if !same {
            return Err(Error::Other(CANT_TELL.into()));
        }
    }
    Ok(Ok(Saved {
        opened,
        changed: true,
        came_back_different: !same,
    }))
}
