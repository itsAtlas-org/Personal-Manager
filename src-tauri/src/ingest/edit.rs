// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The document editor's backend (#1135): what may be edited, the text the editor opens with, Save
//! over a document's own file, and the new documents that New document and Save as make.
//!
//! Save overwrites a person's own words, so the order is the whole design:
//!
//!   1. everything that can refuse does, before anything is spent;
//!   2. the new text is chunked and embedded off the lock, the slow part and the likeliest to fail;
//!   3. under the DB guard, with a Rebuild kept out, everything is asked AGAIN: the text may have
//!      moved while step 2 ran;
//!   4. the vault file is written (whole, through [`MarkdownCipher`]), the chunks and the hash are
//!      replaced in one transaction, and a failure from here on puts the old bytes back
//!      ([`finish_vault_transaction`]).
//!
//! **A crash between the file and the commit** leaves the new text in the vault and the old text in
//! the index. The vault is the truth, so nothing is lost: the reader and the editor show the new text
//! at once, saving again re-indexes it, and a Rebuild does too, as it does for a note or an import that
//! died at the same point. A Rebuild that was itself interrupted and is resumed skips the documents it
//! had already done, so a save takes its document's stamp off first ([`write_save`]).
//!
//! The front matter is PM's. The editor is given the body and gives back the body; a save changes the
//! header's `content_hash` and `last_activity` lines and leaves every other byte of the header alone
//! ([`with_new_text`]).
//!
//! An edit is activity (the owner's ruling): new text moves the document's `last_activity` to now and
//! touches its project, as a task or a milestone edit does. Its other dates stay.
//!
//! No text, title or path from a document is ever put in an error or a log here.

use std::sync::LazyLock;

use regex::Regex;

use super::*;
use crate::commands::vault_writes::finish_vault_transaction;
use crate::speech::minutes;
use crate::written_by::WrittenBy;
use crate::{IndexClaim, IndexHolder};

pub(crate) mod turned;

/// The most text one document can be saved with, in bytes.
pub const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;

/// The longest title a new document can be given, in characters. The title is embedded with every chunk
/// of the text, so a whole page pasted into the title box would crowd the text out of its own index.
pub const MAX_TITLE_CHARS: usize = 200;

/// The longest project name a new document can be filed under, for the same reason.
pub const MAX_PROJECT_CHARS: usize = 200;

/// What the documents written in PM are called: `documents.source_id`, and the vault file.
pub(super) const WRITTEN_PREFIX: &str = "doc:";

/// Where a document waits until it is filed. An inbox, never a project somebody works on.
const UNSORTED: &str = "Unsorted";

fn written_file_name(uuid: &str) -> String {
    format!("doc-{uuid}.md")
}

// --- what may be edited -------------------------------------------------------------------------

/// How a document can be edited.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EditMode {
    /// Save writes the document's own vault file, and Save as is offered too.
    InPlace,
    /// Save as only: the text can be opened and changed, and kept as a new document.
    CopyOnly,
    /// Not opened in the editor at all.
    None,
}

/// [`EditMode`] and the one line the page can show for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct EditPolicy {
    pub mode: EditMode,
    pub reason: &'static str,
    /// For a document that is edited where it lives (`crate::connected_edit`), which this module neither
    /// opens nor saves.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elsewhere: Option<crate::connected_edit::Elsewhere>,
}

/// What is known of the document's vault file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FileText {
    /// The file system says there is no such file.
    Missing,
    /// The row names a place outside the vault folder, or one PM never gives a file.
    OutOfPlace,
    /// The file's own header says it is another document's, or another kind of document.
    AnotherDocuments,
    /// It is there, and its text is this many bytes long.
    Bytes(usize),
}

/// Everything the policy reads. Importance is left out on purpose: an archived document is shelved, not
/// closed, so it is edited like any other and stays archived. PM keeps no trash for documents (a
/// deleted one has no row to ask about), so there is no trashed case either.
#[derive(Debug, Clone, Copy)]
pub(crate) struct EditFacts<'a> {
    pub source_type: &'a str,
    pub source_id: Option<&'a str>,
    pub ext: Option<&'a str>,
    pub file: FileText,
}

/// Whether PM may write over a document's text, may only make a new document from it, or neither.
///
/// The rule behind the table: PM writes only over a file that is PM's own and that nothing else writes.
/// A note's document is written again from the note, an extraction is not the file it came from, and
/// an indexed file is the person's (or their provider's), which this module never writes: whether it can be
/// edited where it lives is `crate::connected_edit`'s to say. A kind this code
/// doesn't know gets the narrowest answer.
pub(crate) fn edit_policy(facts: &EditFacts) -> EditPolicy {
    let of = |mode, reason| EditPolicy {
        mode,
        reason,
        elsewhere: None,
    };
    let kind = match facts.source_type {
        SOURCE_TYPE_VAULT => vault_policy(facts.source_id, facts.ext),
        SOURCE_TYPE_CHAT => of(
            EditMode::None,
            "This is a chat. Carry it on in Chats instead.",
        ),
        SOURCE_TYPE_PHOTO => of(
            EditMode::None,
            "This is a photo, so there's no text of its own to edit.",
        ),
        SOURCE_TYPE_SPREADSHEET => of(
            EditMode::None,
            "This is a spreadsheet. Edit it in a spreadsheet app and add it again.",
        ),
        SOURCE_TYPE_INDEX_ONLY => {
            let id = facts.source_id.unwrap_or_default();
            of(
                EditMode::None,
                if id.starts_with("gdrive:") {
                    "This file lives in Google Drive. Edit it there and PM picks up the change."
                } else if id.starts_with("onedrive:") {
                    "This file lives in OneDrive. Edit it there and PM picks up the change."
                } else if id.starts_with("local:") {
                    "This file lives in one of your own folders. Edit it there and PM picks up the change."
                } else {
                    "PM only has an index of this item, not its text, so it can't be edited here."
                },
            )
        }
        _ => of(EditMode::None, "PM can't edit this kind of document."),
    };
    if kind.mode == EditMode::None {
        return kind;
    }
    match facts.file {
        FileText::Missing => of(
            EditMode::None,
            "This document's file is missing from the vault, so there's nothing to edit.",
        ),
        FileText::OutOfPlace => of(
            EditMode::None,
            "This document's file isn't where PM keeps its files, so PM won't open it for editing.",
        ),
        FileText::AnotherDocuments => of(
            EditMode::None,
            "This document's file in the vault belongs to something else, so PM won't edit it. \
             Rebuilding the search index sorts this out.",
        ),
        FileText::Bytes(n) if n > MAX_TEXT_BYTES => of(
            EditMode::None,
            "This document is too long to edit in PM (the most is 2 MB of text).",
        ),
        FileText::Bytes(_) => kind,
    }
}

/// [`edit_policy`] for a `'vault'` row, told apart by who made it (`source_id`) and, for an import, by
/// what it was made from.
fn vault_policy(source_id: Option<&str>, ext: Option<&str>) -> EditPolicy {
    let of = |mode, reason| EditPolicy {
        mode,
        reason,
        elsewhere: None,
    };
    match source_id {
        Some(id) if id.starts_with(WRITTEN_PREFIX) => {
            of(EditMode::InPlace, "You wrote this in PM.")
        }
        Some(id) if id.starts_with("note:chat-") => of(
            EditMode::CopyOnly,
            "This was saved from a chat. Save as makes a new document you can edit.",
        ),
        Some(id) if id.starts_with("note:") => of(
            EditMode::CopyOnly,
            "This comes from a Pinboard note, which writes over it. Edit the note on the Pinboard, or \
             Save as a new document.",
        ),
        // Made once, when its recording ends: nothing writes over it afterwards.
        Some(id) if id.starts_with(minutes::MADE_HERE) => of(
            EditMode::InPlace,
            "PM wrote this down from your recording.",
        ),
        // A file in the cloud that was turned into a document (`connected_edit::linked`). The file is a
        // document of its own, and no sync writes over this one.
        Some(id) if id.starts_with("gdrive:") || id.starts_with("onedrive:") => of(
            EditMode::InPlace,
            "This came from a file in the cloud, and is a document of PM's own now.",
        ),
        Some(id) if id.starts_with("mod:") => of(
            EditMode::CopyOnly,
            "This was saved by a mod, which can write over it. Save as makes a new document you can edit.",
        ),
        Some(_) => of(
            EditMode::CopyOnly,
            "This came from somewhere else, so PM leaves it as it is. Save as makes a new document you \
             can edit.",
        ),
        None => match ext {
            Some("md" | "markdown" | "txt") => of(
                EditMode::InPlace,
                "Saving changes PM's copy. The file you added stays as it was.",
            ),
            _ => of(
                EditMode::CopyOnly,
                "PM took this text out of a file it can't rewrite. Save as makes a new document you \
                 can edit.",
            ),
        },
    }
}

// --- the text -----------------------------------------------------------------------------------

/// A body as the editor is given it and as a save writes it: no byte-order mark, line feeds only, and no
/// blank lines at either end.
///
/// The ends go because the vault file can't hold them: the header's reader skips the blank lines after
/// its closing fence, and every filing edit adds one more at the end of the file. Trimming both here is
/// what makes [`text_hash`] mean "the text", so filing a document while it is open in the editor doesn't
/// make the save after it look stale. Spaces are left alone: four of them open a code block.
pub(crate) fn canonical_text(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim_start_matches(['\u{feff}', '\n'])
        .trim_end_matches('\n')
        .to_string()
}

/// The hash the editor holds for the text it opened with, and sends back with a save.
fn text_hash(canonical: &str) -> String {
    hex_digest(canonical.as_bytes())
}

/// A canonical body as [`parse_frontmatter`] reads it back from the file. It is what a save chunks, so
/// the offsets are the ones a Rebuild works out from that file.
fn as_the_file_reads(canonical: &str) -> String {
    if canonical.is_empty() {
        String::new()
    } else {
        format!("{canonical}\n")
    }
}

/// `raw` (a decoded vault file) with its body replaced by `canonical` and the header lines in `set`
/// (plain scalars, by key) given their new values, every other line of the header kept as it is. `None`
/// when there is no header to keep.
///
/// The header is edited, not rebuilt as a filing write rebuilds it (INVARIANTS.md I-03), because a save
/// has nothing to say about any other line: whatever is in there, a line PM doesn't know included, is
/// there afterwards.
pub(super) fn with_new_text(raw: &str, set: &[(&str, &str)], canonical: &str) -> Option<String> {
    let rest = raw.strip_prefix("---\n")?;
    let mut lines: Vec<String> = rest[..rest.find("\n---")?]
        .split('\n')
        .map(String::from)
        .collect();
    for (key, value) in set {
        let is_it = |line: &String| line.split_once(':').is_some_and(|(k, _)| k.trim() == *key);
        // The reader takes the last line of a key, so one is left, where the first was.
        let at = lines.iter().position(is_it).unwrap_or(lines.len());
        lines.retain(|line| !is_it(line));
        lines.insert(at, format!("{key}: {value}"));
    }
    Some(format!("---\n{}\n---\n\n{canonical}\n", lines.join("\n")))
}

/// One line of plain text: a title or a project name as the front matter can hold it (it turns every
/// control character into a space), so a Rebuild reads back exactly the row it was saved with.
fn one_line(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_string()
}

// --- what a write answers -----------------------------------------------------------------------

/// Why a save or a new document was turned down. Nothing was written, and the text is still the
/// editor's to keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusedBecause {
    /// The document's text changed after the editor opened it.
    Stale,
    /// A Rebuild has the index, or something else that can't share it or the vault ([`IndexHolder`]).
    /// The message says which.
    Rebuilding,
    /// The document engine isn't set up.
    EngineNotReady,
    /// Another person or computer has the shared vault.
    AnotherWriter,
    /// Past [`MAX_TEXT_BYTES`].
    TooLong,
    /// Past [`MAX_TITLE_CHARS`].
    TitleTooLong,
    /// Past [`MAX_PROJECT_CHARS`].
    ProjectTooLong,
    /// The policy says no; the message is its reason.
    NotEditable,
    /// The document has been deleted.
    Gone,
}

impl RefusedBecause {
    fn words(self) -> &'static str {
        match self {
            Self::Stale => {
                "This document has changed since you opened it, so nothing was saved over it. Use Save \
                 as to keep your version as a new document."
            }
            Self::Rebuilding => {
                "PM is rebuilding the search index right now, so it can't save this yet. Try again once \
                 it's finished."
            }
            Self::EngineNotReady => {
                "PM's document engine isn't set up yet, so nothing was saved. Set it up, then save again."
            }
            Self::AnotherWriter => {
                "Someone else has this shared vault right now, so nothing was saved. Try again once PM \
                 has it back."
            }
            Self::TooLong => "This is too long to save (the most is 2 MB of text).",
            Self::TitleTooLong => "That title is too long (the most is 200 characters).",
            Self::ProjectTooLong => {
                "That project name is too long (the most is 200 characters)."
            }
            Self::NotEditable => "This document can't be edited.",
            Self::Gone => {
                "This document has been deleted. Use Save as to keep your text as a new document."
            }
        }
    }
}

/// What a save or a new document came to. A failure part-way is an `Err` instead, and says what state
/// it left.
// One is made per press of Save; boxing the document isn't worth the churn.
#[allow(clippy::large_enum_variant)]
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum DocumentWrite {
    Saved {
        document: Document,
        /// The base for the editor's next save.
        base_hash: String,
        /// `false` when the text was already exactly what is saved, so nothing was written.
        changed: bool,
        /// A copy whose original had been deleted by the time it was made.
        original_gone: bool,
    },
    Refused {
        because: RefusedBecause,
        message: String,
    },
}

/// The two ways a write stops short, kept apart until the end so `?` works for both.
#[derive(Debug)]
pub(super) enum Stop {
    Refused(RefusedBecause, &'static str),
    Failed(Error),
}

impl Stop {
    /// For whoever has nobody to ask again.
    pub(super) fn into_error(self) -> Error {
        match self {
            Stop::Refused(_, message) => Error::Other(message.into()),
            Stop::Failed(e) => e,
        }
    }
}

impl From<RefusedBecause> for Stop {
    fn from(because: RefusedBecause) -> Self {
        Stop::Refused(because, because.words())
    }
}

impl<E: Into<Error>> From<E> for Stop {
    fn from(e: E) -> Self {
        Stop::Failed(e.into())
    }
}

pub(super) type Step<T> = std::result::Result<T, Stop>;

fn answer(done: Step<DocumentWrite>) -> Result<DocumentWrite> {
    match done {
        Ok(write) => Ok(write),
        Err(Stop::Refused(because, message)) => Ok(DocumentWrite::Refused {
            because,
            message: message.into(),
        }),
        Err(Stop::Failed(e)) => Err(e),
    }
}

fn not_editable(policy: EditPolicy) -> Stop {
    Stop::Refused(RefusedBecause::NotEditable, policy.reason)
}

// --- reading a document -------------------------------------------------------------------------

/// The columns the editor works from.
struct Row {
    title: String,
    source_type: String,
    source_id: Option<String>,
    ext: Option<String>,
    vault_path: String,
    content_hash: String,
    project: String,
}

impl Row {
    fn policy(&self, file: FileText) -> EditPolicy {
        edit_policy(&EditFacts {
            source_type: &self.source_type,
            source_id: self.source_id.as_deref(),
            ext: self.ext.as_deref(),
            file,
        })
    }
}

fn read_row(conn: &Connection, id: i64) -> Result<Option<Row>> {
    Ok(conn
        .query_row(
            "SELECT title, source_type, source_id, ext, vault_path, content_hash, project \
             FROM documents WHERE id = ?1",
            params![id],
            |r| {
                Ok(Row {
                    title: r.get(0)?,
                    source_type: r.get(1)?,
                    source_id: r.get(2)?,
                    ext: r.get(3)?,
                    vault_path: r.get(4)?,
                    content_hash: r.get(5)?,
                    project: r.get(6)?,
                })
            },
        )
        .optional()?)
}

/// A document's vault file as it is now.
struct VaultText {
    path: PathBuf,
    /// The bytes on disk: ciphertext in an encrypted vault. What a failed save puts back.
    bytes: Vec<u8>,
    /// The same file as text, header and all.
    raw: String,
    /// The body, canonical.
    text: String,
    /// What the header says of the text it was written with, and the title it gives.
    header_hash: Option<String>,
    header_activity: Option<String>,
    /// The header has a line that says who read its file ([`READ_BY`]).
    was_read: bool,
    header_title: String,
    /// The body's hash as an import takes it. An imported file's text is stored as it came, so this, not
    /// the canonical text's, is the hash it was given.
    import_hash: String,
}

/// Whether a row's `vault_path` is a plain path under the vault folder: names only, so no `..`, no `.`,
/// no root and no drive. A store comes from a backup, a shared folder or another computer, and joining
/// what it says to the vault must not lead to somebody's other files.
pub(super) fn stays_in_the_vault(vault_path: &str) -> bool {
    use std::path::Component;
    let mut parts = Path::new(vault_path).components().peekable();
    parts.peek().is_some() && parts.all(|part| matches!(part, Component::Normal(_)))
}

/// Read a document's row, its policy and (where the policy lets the editor have it) its text. Takes the
/// caller's guard and reads the file under it, so no filing edit or other save lands between the two.
fn read_document(
    state: &AppState,
    conn: &Connection,
    id: i64,
) -> Step<(Row, EditPolicy, Option<VaultText>)> {
    let row = read_row(conn, id)?.ok_or(RefusedBecause::Gone)?;
    // By kind first: an indexed item has no file, and a photo's is not the editor's business.
    let kind = row.policy(FileText::Bytes(0));
    if kind.mode == EditMode::None {
        return Ok((row, kind, None));
    }
    let (vault, cipher) = state.markdown_io(conn)?;
    if !stays_in_the_vault(&row.vault_path) {
        let policy = row.policy(FileText::OutOfPlace);
        return Ok((row, policy, None));
    }
    let path = vault.join(&row.vault_path);
    let bytes = match cipher.read_raw(&path) {
        Ok(bytes) => bytes,
        Err(Error::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            let policy = row.policy(FileText::Missing);
            return Ok((row, policy, None));
        }
        Err(e) => return Err(e.into()),
    };
    let raw = cipher.decode(&bytes, &path)?;
    let (fields, body) = parse_frontmatter(&raw).ok_or_else(|| {
        Error::Other(
            "This document's file in the vault has lost the header PM keeps at the top, so PM can't \
             edit it."
                .into(),
        )
    })?;
    // The kind above is the row's word. A row can be wrong about its file (a store carried between
    // computers, a file moved by hand), and the file is what a Rebuild believes: PM writes `source_type`
    // only for a chat, a photo or a spreadsheet, and `source_id` only for the document it names.
    let header_id = fields.get("source_id").filter(|id| !id.is_empty());
    if fields.contains_key("source_type")
        || header_id.is_some_and(|id| row.source_id.as_ref() != Some(id))
    {
        let policy = row.policy(FileText::AnotherDocuments);
        return Ok((row, policy, None));
    }
    let text = canonical_text(body);
    let found = VaultText {
        header_hash: fields.get("content_hash").cloned(),
        was_read: fields.contains_key(READ_BY),
        header_activity: fields
            .get("last_activity")
            .filter(|v| !v.is_empty())
            .cloned(),
        // As a Rebuild reads it, so a save's chunks carry the title a Rebuild's would.
        header_title: fields
            .get("title")
            .cloned()
            .unwrap_or_else(|| "Untitled".into()),
        import_hash: hex_digest(body.trim().as_bytes()),
        text,
        path,
        bytes,
        raw,
    };
    let policy = row.policy(FileText::Bytes(found.text.len()));
    if policy.mode == EditMode::None {
        return Ok((row, policy, None));
    }
    Ok((row, policy, Some(found)))
}

/// What the editor opens with.
#[derive(Debug, Serialize)]
pub struct DocumentEdit {
    pub id: i64,
    pub title: String,
    pub policy: EditPolicy,
    /// The text, without the header PM keeps above it. `None` when the policy is [`EditMode::None`].
    pub body: Option<String>,
    /// Names the text above. A save sends it back.
    pub base_hash: Option<String>,
}

/// What the editor says of a document that stays in step with a file in the cloud.
fn reaches_the_original(source_id: Option<&str>) -> &'static str {
    if source_id.is_some_and(|id| id.starts_with("onedrive:")) {
        "This stays in step with the file in OneDrive: what you save goes there too."
    } else {
        "This stays in step with the file in Google Drive: what you save goes there too."
    }
}

/// A document's text and what may be done with it.
pub fn document_edit_text(state: &AppState, id: i64) -> Result<DocumentEdit> {
    let conn = state.conn()?;
    match read_document(state, &conn, id) {
        Ok((row, mut policy, found)) => {
            if policy.mode == EditMode::InPlace
                && crate::connected_edit::linked::goes_on(&conn, id)?
            {
                policy.reason = reaches_the_original(row.source_id.as_deref());
            }
            let text = found.map(|f| f.text);
            Ok(DocumentEdit {
                id,
                title: row.title,
                policy,
                base_hash: text.as_deref().map(text_hash),
                body: text,
            })
        }
        Err(Stop::Failed(e)) => Err(e),
        Err(Stop::Refused(..)) => Err(Error::Other("That document no longer exists.".into())),
    }
}

/// Only the policy, for a page deciding whether to offer Edit. It reads the file too, since a missing
/// or over-long one changes the answer.
pub fn document_edit_policy(state: &AppState, id: i64) -> Result<EditPolicy> {
    // A file that lives elsewhere is edited there, by code of its own.
    if let Some((policy, _)) = crate::connected_edit::look(&*state.conn()?, id)? {
        return Ok(policy);
    }
    document_edit_text(state, id).map(|d| d.policy)
}

// --- the gates ----------------------------------------------------------------------------------

/// Take the flag a Rebuild holds, so none can start while a file and its rows are being changed: one
/// that had read the old text would put it back in the index after the save. A vault change holds it
/// too, and a save under the key it is leaving could never be read again. The Documents list holds it for
/// a moment each time it loads (its look for deleted files), which is no reason to refuse a save, so this
/// waits a little. Never call it with the DB guard held: the other holders take the flag first.
pub(super) fn claim_index(state: &AppState) -> Step<IndexClaim<'_>> {
    state
        .wait_to_claim_index(IndexHolder::Saving)
        .map_err(|holder| match holder {
            IndexHolder::Rebuild => RefusedBecause::Rebuilding.into(),
            other => Stop::Refused(RefusedBecause::Rebuilding, other.busy_message()),
        })
}

/// The refusals that need nothing read, asked before the text is embedded. Both are asked again before
/// the write.
fn check_vault_is_ours(state: &AppState) -> Step<()> {
    if !crate::lock_session::holds_the_vault_now(state) {
        return Err(RefusedBecause::AnotherWriter.into());
    }
    drop(claim_index(state)?);
    Ok(())
}

/// The last look before anything is written, under the guard the write is made with: this is still the
/// store the text was read from, still PM's to write, and still indexed by the model the vectors came
/// from.
pub(super) fn check_still_the_same_vault(
    state: &AppState,
    conn: &Connection,
    engine: &impl IndexEngine,
    epoch: u64,
) -> Step<()> {
    if !crate::lock_session::holds_the_vault_now(state) {
        return Err(RefusedBecause::AnotherWriter.into());
    }
    if state.store_epoch() != epoch {
        return Err(Error::Other(
            "PM's vault was closed or switched while this was being saved, so nothing was saved."
                .into(),
        )
        .into());
    }
    if crate::db::selected_embedder(conn)?.id != engine.embedder().id {
        return Err(Error::Other(
            "The search language was changed while this was being saved, so nothing was saved. Try \
             again."
                .into(),
        )
        .into());
    }
    guard_dimension(conn, engine.embedder())?;
    Ok(())
}

/// The gateway a write embeds with, or a refusal when the document engine isn't set up. It never sets
/// the engine up itself: that is a long download, and nobody pressing Save asked for one.
fn engine(state: &AppState) -> Step<ModelGateway<'_>> {
    if !state.sidecar.is_ready() {
        return Err(RefusedBecause::EngineNotReady.into());
    }
    let conn = state.conn()?;
    Ok(state
        .gateway_for_write(&conn)?
        .with_embed_batch(crate::db::indexing_embed_batch(&conn)))
}

/// Chunk and embed a canonical body. No guard is held.
pub(super) fn chunk_and_embed(
    engine: &impl IndexEngine,
    canonical: &str,
    title: &str,
    content_hash: &str,
) -> Result<(Vec<splitter::Chunk>, Vec<Vec<f32>>)> {
    let chunks = split_document(engine, &as_the_file_reads(canonical), title, content_hash)?;
    let texts = leaf_embed_texts(&chunks);
    let embeddings = engine.embed_documents(&texts)?;
    check_embeddings(&embeddings, texts.len(), engine.embedder().dimension)?;
    Ok((chunks, embeddings))
}

// --- save ---------------------------------------------------------------------------------------

/// Save `text` over the document `id`, whose text hashed to `base_hash` when the editor opened it.
/// `title` is a new title for it, or `None` to leave it the one it has; an empty one is none.
/// Blocking, and called with no DB guard held.
pub fn save_document_text(
    state: &AppState,
    id: i64,
    base_hash: &str,
    text: &str,
    title: Option<&str>,
) -> Result<DocumentWrite> {
    answer((|| {
        // Before the engine is asked for: "someone else has the vault" is the truer answer of the two,
        // and the store is shut then.
        check_vault_is_ours(state)?;
        save_with(state, &engine(state)?, id, base_hash, text, title)
    })())
}

/// [`save_document_text`] by an engine that is given, for tests outside this module: none is set up there.
#[cfg(test)]
pub(super) fn save_with_engine(
    state: &AppState,
    engine: &impl IndexEngine,
    id: i64,
    base_hash: &str,
    text: &str,
) -> Result<DocumentWrite> {
    answer(save_with(state, engine, id, base_hash, text, None))
}

/// What a save would do, worked out from the document as it is at that moment.
struct SavePlan {
    /// The hash the document's row and header are given with the new text.
    content_hash: String,
    /// The title its chunks carry: the new one, when it is given one.
    title: String,
    /// It is given another title than the one it has.
    renamed: bool,
    /// The project it is filed in.
    project: String,
    found: VaultText,
    /// The file already holds this text, whatever the index has.
    same_text: bool,
    /// The text, the header and the row already agree on exactly this.
    nothing_to_do: bool,
}

/// Everything a save asks of the document itself. Run twice: before the text is embedded, and again
/// under the guard it is written with.
fn plan_save(
    state: &AppState,
    conn: &Connection,
    id: i64,
    base_hash: &str,
    text: &str,
    title: Option<&str>,
) -> Step<SavePlan> {
    let (row, policy, found) = read_document(state, conn, id)?;
    let found = match (policy.mode, found) {
        (EditMode::InPlace, Some(found)) => found,
        _ => return Err(not_editable(policy)),
    };
    let same_text = found.text == text;
    // Already the text being saved is never stale. That is a second press of Save, or a save that died
    // after writing the file: the second try has to be able to finish the first.
    if !same_text && text_hash(&found.text) != base_hash {
        return Err(RefusedBecause::Stale.into());
    }
    let content_hash = content_hash_for(conn, id, &row, text)?;
    let title = title.unwrap_or(&found.header_title).to_string();
    // The row and the header say the same title, but for a file changed by hand.
    let renamed = title != found.header_title;
    let nothing_to_do = same_text
        && !renamed
        && found.header_hash.as_deref() == Some(row.content_hash.as_str())
        && [&content_hash, &found.import_hash].contains(&&row.content_hash);
    Ok(SavePlan {
        content_hash,
        title,
        renamed,
        project: row.project,
        found,
        same_text,
        nothing_to_do,
    })
}

/// The `content_hash` a document takes with this text.
///
/// One written in PM folds its `source_id` in, as a note does, so it can never meet another document's.
/// An import keeps the plain hash of its text, which is how adding a file PM already has the text of is
/// skipped. The column is unique, so when another document has exactly this text the edited one folds in
/// its own file's name rather than being unable to say what somebody else already says.
fn content_hash_for(conn: &Connection, id: i64, row: &Row, text: &str) -> Result<String> {
    if let Some(source_id) = &row.source_id {
        return Ok(crate::index_only::pointer_content_hash(source_id, text));
    }
    let plain = text_hash(text);
    let taken = conn
        .query_row(
            "SELECT 1 FROM documents WHERE content_hash = ?1 AND id != ?2",
            params![plain, id],
            |_| Ok(()),
        )
        .optional_exists()?;
    Ok(if taken {
        let name = MarkdownCipher::logical_name(&row.vault_path);
        crate::index_only::pointer_content_hash(&format!("vault:{name}"), text)
    } else {
        plain
    })
}

fn save_with(
    state: &AppState,
    engine: &impl IndexEngine,
    id: i64,
    base_hash: &str,
    text: &str,
    title: Option<&str>,
) -> Step<DocumentWrite> {
    save_also(state, engine, id, base_hash, text, title, &|_| Ok(()))
}

/// [`save_with`], with something more that is written in the same step. `also` runs under the DB guard, also
/// when the document already is as it shall be.
fn save_also(
    state: &AppState,
    engine: &impl IndexEngine,
    id: i64,
    base_hash: &str,
    text: &str,
    title: Option<&str>,
    also: &dyn Fn(&Connection) -> Result<()>,
) -> Step<DocumentWrite> {
    let text = canonical_text(text);
    if text.len() > MAX_TEXT_BYTES {
        return Err(RefusedBecause::TooLong.into());
    }
    let title = title.map(one_line).filter(|t| !t.is_empty());
    if title
        .as_ref()
        .is_some_and(|t| t.chars().count() > MAX_TITLE_CHARS)
    {
        return Err(RefusedBecause::TitleTooLong.into());
    }
    // Saving is active use: hold the idle chat-indexer off, as an ingest does.
    state.mark_user_activity();
    check_vault_is_ours(state)?;
    let unchanged = |document| DocumentWrite::Saved {
        document,
        base_hash: text_hash(&text),
        changed: false,
        original_gone: false,
    };

    let (epoch, plan) = {
        let conn = state.conn()?;
        let plan = plan_save(state, &conn, id, base_hash, &text, title.as_deref())?;
        if plan.nothing_to_do {
            also(&conn)?;
            return Ok(unchanged(load_document(&conn, id)?));
        }
        (state.store_epoch(), plan)
    };

    let (chunks, embeddings) = chunk_and_embed(engine, &text, &plan.title, &plan.content_hash)?;

    let _index = claim_index(state)?;
    let mut conn = state.conn()?;
    check_still_the_same_vault(state, &conn, engine, epoch)?;
    let now = plan_save(state, &conn, id, base_hash, &text, title.as_deref())?;
    if now.nothing_to_do {
        also(&conn)?;
        return Ok(unchanged(load_document(&conn, id)?));
    }
    // The chunks were cut for this title and this hash. Either can have moved while they were being
    // embedded (the title by hand, the hash because another document has just taken the same text).
    if now.title != plan.title || now.content_hash != plan.content_hash {
        return Err(Error::Other(
            "Something else changed while this was being saved, so nothing was saved. Try again."
                .into(),
        )
        .into());
    }
    let index = (chunks.as_slice(), embeddings.as_slice());
    let document = write_save(state, &mut conn, id, &now, &text, index, also)?;
    // Only once it is committed. The edited document is announced as a note's edit is: a mod keys by id,
    // so it reads the text's new vectors.
    crate::mods::api::events::note_landed(&[id]);
    Ok(DocumentWrite::Saved {
        document,
        base_hash: text_hash(&text),
        changed: true,
        original_gone: false,
    })
}

/// Write the file, then the rows, or put both back.
fn write_save(
    state: &AppState,
    conn: &mut Connection,
    id: i64,
    plan: &SavePlan,
    text: &str,
    (chunks, embeddings): (&[splitter::Chunk], &[Vec<f32>]),
    also: &dyn Fn(&Connection) -> Result<()>,
) -> Result<Document> {
    let (_, cipher) = state.markdown_io(conn)?;
    let now = iso_now(conn)?;
    // New text, or a new title, is activity now. The same text again only puts right an index an earlier
    // save (or a hand edit) left behind, so the row takes the date the file already gives.
    let activity = if plan.same_text && !plan.renamed {
        plan.found.header_activity.as_deref()
    } else {
        Some(now.as_str())
    };
    let title = crate::ingest::yaml_quote(&plan.title);
    let mut lines = vec![("content_hash", plan.content_hash.as_str())];
    if plan.renamed {
        lines.push(("title", title.as_str()));
    }
    lines.extend(activity.map(|at| ("last_activity", at)));
    // The text is the person's from here on, and no reader's to make again.
    let written = !plan.same_text && plan.found.was_read;
    if written {
        lines.push((READ_BY, ""));
    }
    let new_file = with_new_text(&plan.found.raw, &lines, text)
        .ok_or_else(|| Error::Other("vault file missing front-matter".into()))?;
    // Committed on its own, before the file: if PM dies between the file and the rows, a Rebuild that is
    // still to be resumed must not take this document for one it has already done.
    conn.execute(
        "UPDATE documents SET rebuild_pass = NULL WHERE id = ?1 AND rebuild_pass IS NOT NULL",
        params![id],
    )?;
    let tx = conn.transaction()?;
    let result = (|| -> Result<Document> {
        cipher.write_to(&plan.found.path, &new_file)?;
        crate::document_shapes::keep(&tx, id, &plan.content_hash)?;
        replace_chunks(&tx, id, chunks, embeddings, false, None)?;
        crate::pictures::used(&tx, text)?;
        // `pm_refreshed_at` is when PM last had something new to write down about the document. When it
        // was created and added are not a save's to say.
        let title = plan.renamed.then_some(plan.title.as_str());
        // Only of a document written here: an import's size is the file's it came from.
        tx.execute(
            "UPDATE documents SET content_hash = ?2, pm_refreshed_at = ?3, \
                    last_activity = COALESCE(?4, last_activity), title = COALESCE(?5, title), \
                    read_by = CASE WHEN ?7 THEN read_by END, \
                    byte_size = CASE WHEN source_id IS NULL THEN byte_size ELSE ?6 END \
             WHERE id = ?1",
            params![
                id,
                plan.content_hash,
                now,
                activity,
                title,
                text.len() as i64,
                plan.same_text
            ],
        )?;
        // The home project only, as every other touch. Unsorted is the inbox, not a project. The activity
        // LOG gets no row: its kinds are a chat, a filing and a milestone, and an edit is none of them
        // (a task edit, which touches and doesn't log, is the precedent).
        if (!plan.same_text || plan.renamed) && plan.project != UNSORTED {
            crate::projects::touch(&tx, &plan.project)?;
        }
        // A filing suggested from the old text. The document is still in the queue, so Review asks again.
        crate::review::drop_cached_proposal(&tx, id)?;
        also(&tx)?;
        load_document(&tx, id)
    })();
    let undo = vec![(plan.found.path.clone(), plan.found.bytes.clone())];
    finish_vault_transaction(tx, undo, None, result)
        .map_err(|e| save_failure(&cipher, &plan.found, text, e))
}

/// What a save that failed at the write says: nothing changed, or, when the old bytes could not be put
/// back, what is in the vault now. Found out by looking at the file rather than by trusting the undo.
fn save_failure(cipher: &MarkdownCipher, was: &VaultText, text: &str, e: Error) -> Error {
    let now = cipher.read_raw(&was.path);
    if now.as_ref().is_ok_and(|bytes| *bytes == was.bytes) {
        return Error::Other(format!(
            "PM couldn't save this document, and nothing was changed ({e})."
        ));
    }
    let holds_the_new_text = now
        .and_then(|bytes| cipher.decode(&bytes, &was.path))
        .is_ok_and(|raw| {
            parse_frontmatter(&raw).is_some_and(|(_, body)| canonical_text(body) == text)
        });
    Error::Other(if holds_the_new_text {
        format!(
            "PM couldn't finish saving this document ({e}). Your new text is in the vault, but search \
             still has the old text. Save again to finish, or rebuild the search index."
        )
    } else {
        format!(
            "PM couldn't save this document ({e}), and couldn't put its file in the vault back as it \
             was. Copy your text somewhere safe, then use Save as."
        )
    })
}

// --- new documents ------------------------------------------------------------------------------

/// Make a new document from `text`: New document, and Save as when `copy_of` names the original.
/// Blocking, and called with no DB guard held.
///
/// `project` is where the person filed it, so the document starts reviewed. Empty (or Unsorted) leaves
/// it Unsorted and in the review queue, where a filing is proposed as for any arrival. A copy takes the
/// original's tags and importance (never its archiving), and the pair is written down as one the person
/// is keeping.
pub fn create_document(
    state: &AppState,
    title: &str,
    project: &str,
    text: &str,
    copy_of: Option<i64>,
) -> Result<DocumentWrite> {
    answer((|| {
        check_vault_is_ours(state)?;
        let by = WrittenBy::NotKnown;
        create_with(state, &engine(state)?, title, project, text, by, copy_of)
    })())
}

/// A new document in Unsorted whose text PM knows to be by `by`.
pub fn create_document_by(
    state: &AppState,
    title: &str,
    text: &str,
    by: WrittenBy,
) -> Result<DocumentWrite> {
    answer((|| {
        check_vault_is_ours(state)?;
        create_with(state, &engine(state)?, title, "", text, by, None)
    })())
}

/// A document that was somewhere else before (`crate::notion`), and comes with a name that other documents may
/// have a link to already, and with its own dates where they are known: a page from years ago isn't today's work.
pub struct Arrival<'a> {
    /// Kept for it beforehand. The lasting name is [`written_source_id`] of it.
    pub uuid: uuid::Uuid,
    pub title: &'a str,
    pub text: &'a str,
    pub created_at: Option<chrono::DateTime<chrono::Utc>>,
    pub last_activity: Option<chrono::DateTime<chrono::Utc>>,
}

/// The lasting name (`documents.source_id`) of the document that was written in PM under this id.
pub fn written_source_id(uuid: &uuid::Uuid) -> String {
    format!("{WRITTEN_PREFIX}{uuid}")
}

/// How one document written in PM names another in a link. It is the name of its file in the vault and in an
/// export, so a link works there as well (`src/lib/documentLinks.ts` opens it in PM).
pub fn link_to_written(uuid: &uuid::Uuid) -> String {
    format!("./{}", written_file_name(&uuid.to_string()))
}

/// [`create_document`] for an [`Arrival`]. It is Unsorted, and waits under To review.
pub fn create_arrived(state: &AppState, arrival: &Arrival) -> Result<DocumentWrite> {
    answer((|| {
        check_vault_is_ours(state)?;
        create_arrived_with(state, &engine(state)?, arrival)
    })())
}

fn create_arrived_with(
    state: &AppState,
    engine: &impl IndexEngine,
    arrival: &Arrival,
) -> Step<DocumentWrite> {
    let iso = |at: chrono::DateTime<chrono::Utc>| at.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    let was = Was {
        uuid: arrival.uuid,
        by: WrittenBy::NotKnown,
        created_at: arrival.created_at.map(iso),
        last_activity: arrival.last_activity.map(iso),
    };
    create_as(state, engine, arrival.title, "", arrival.text, None, was)
}

/// What a new document is called, who its text is by, and when it was made and changed. Without the dates, now.
struct Was {
    uuid: uuid::Uuid,
    by: WrittenBy,
    created_at: Option<String>,
    last_activity: Option<String>,
}

/// The title a new document is given: the one typed, else its first line of text without the heading
/// marks and the tags of the editor's formatting, else "Untitled document".
fn title_for(typed: &str, text: &str) -> String {
    let typed = one_line(typed);
    if !typed.is_empty() {
        return typed;
    }
    let first = text
        .lines()
        .map(|line| {
            let line = crate::pictures::as_words(line);
            one_line(without_tags(&line).trim_start_matches(['#', ' ']))
        })
        .find(|line| !line.is_empty());
    match first {
        Some(line) => crate::commands::derive_title(&line),
        None => "Untitled document".into(),
    }
}

/// A line without the tags the editor writes for what Markdown has no marks for
/// (`src/lib/markdownTags.ts`): the words are the title, not their colour.
fn without_tags(line: &str) -> std::borrow::Cow<'_, str> {
    static TAG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)</?(?:u|mark|sub|sup|span|div)(?: (?:style|align)="[^"<>]*")?>"#)
            .expect("a valid pattern")
    });
    TAG.replace_all(line, "")
}

/// The filing a copy takes from its original, and who wrote that.
struct Copied {
    id: i64,
    tags: Vec<String>,
    importance: Option<String>,
    written_by: WrittenBy,
}

/// The original a copy is made from, or `None` when it has been deleted since it was opened: its text is
/// still in the editor, and keeping it matters more than the tags. An original the editor never opens (a
/// chat, a photo, an indexed file) is refused. A missing or over-long file is not looked for: Save as is
/// the way out of both.
fn copied_from(conn: &Connection, id: i64) -> Step<Option<Copied>> {
    let Some(row) = read_row(conn, id)? else {
        return Ok(None);
    };
    let kind = row.policy(FileText::Bytes(0));
    if kind.mode == EditMode::None {
        return Err(not_editable(kind));
    }
    let (tags, importance): (String, Option<String>) = conn.query_row(
        "SELECT tags, importance FROM documents WHERE id = ?1",
        params![id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Some(Copied {
        id,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        // Archiving is held as an importance, and it is the original that was shelved. The copy is a new
        // document somebody has just made, so it starts live, with no importance of its own.
        importance: importance.filter(|level| level != "archive"),
        written_by: WrittenBy::of(conn, id)?.that_a_copy_keeps(),
    }))
}

fn create_with(
    state: &AppState,
    engine: &impl IndexEngine,
    title: &str,
    project: &str,
    text: &str,
    by: WrittenBy,
    copy_of: Option<i64>,
) -> Step<DocumentWrite> {
    let was = Was {
        uuid: uuid::Uuid::new_v4(),
        by,
        created_at: None,
        last_activity: None,
    };
    create_as(state, engine, title, project, text, copy_of, was)
}

fn create_as(
    state: &AppState,
    engine: &impl IndexEngine,
    title: &str,
    project: &str,
    text: &str,
    copy_of: Option<i64>,
    was: Was,
) -> Step<DocumentWrite> {
    let text = canonical_text(text);
    if text.len() > MAX_TEXT_BYTES {
        return Err(RefusedBecause::TooLong.into());
    }
    let title = title_for(title, &text);
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(RefusedBecause::TitleTooLong.into());
    }
    let project = one_line(project);
    if project.chars().count() > MAX_PROJECT_CHARS {
        return Err(RefusedBecause::ProjectTooLong.into());
    }
    state.mark_user_activity();
    check_vault_is_ours(state)?;
    let epoch = {
        let conn = state.conn()?;
        if let Some(id) = copy_of {
            copied_from(&conn, id)?;
        }
        state.store_epoch()
    };

    let source_id = written_source_id(&was.uuid);
    let content_hash = crate::index_only::pointer_content_hash(&source_id, &text);
    let (chunks, embeddings) = chunk_and_embed(engine, &text, &title, &content_hash)?;

    let _index = claim_index(state)?;
    let mut conn = state.conn()?;
    check_still_the_same_vault(state, &conn, engine, epoch)?;
    // Read again under the guard it is written with: the original may have been re-filed, or deleted.
    let copied = match copy_of {
        Some(id) => copied_from(&conn, id)?,
        None => None,
    };
    let new = NewDocument {
        title,
        project,
        source_id,
        file_name: written_file_name(&was.uuid.to_string()),
        content_hash,
        by: was.by,
        copied,
        was,
    };
    let document = write_new(state, &mut conn, &new, &text, &chunks, &embeddings)?;
    crate::mods::api::events::note_landed(&[document.id]);
    Ok(DocumentWrite::Saved {
        document,
        base_hash: text_hash(&text),
        changed: true,
        original_gone: copy_of.is_some() && new.copied.is_none(),
    })
}

struct NewDocument {
    title: String,
    /// As typed; empty for Unsorted.
    project: String,
    source_id: String,
    file_name: String,
    content_hash: String,
    /// A copy is by who wrote the original.
    by: WrittenBy,
    copied: Option<Copied>,
    was: Was,
}

/// Write a new document's file and rows, or leave neither.
fn write_new(
    state: &AppState,
    conn: &mut Connection,
    new: &NewDocument,
    text: &str,
    chunks: &[splitter::Chunk],
    embeddings: &[Vec<f32>],
) -> Result<Document> {
    let (vault, cipher) = state.markdown_io(conn)?;
    let (vault_root, rules_cipher) = state.rules_io()?;
    let vault_path = cipher.on_disk_name(&new.file_name);
    let vault_file = vault.join(&vault_path);
    // A fresh UUID, so there is never one. But a failure below removes the file, and that may only ever
    // be a file this call wrote.
    if std::fs::symlink_metadata(&vault_file).is_ok() {
        return Err(Error::Other(
            "PM couldn't make a new file in the vault, so nothing was saved. Try again.".into(),
        ));
    }
    let now = iso_now(conn)?;
    let created_at = new.was.created_at.as_deref().unwrap_or(&now);
    let last_activity = new.was.last_activity.as_deref().unwrap_or(&now);
    let tx = conn.transaction()?;
    let result = (|| -> Result<Document> {
        // The canonical name, as every filing surface writes it (never a variant), made if it is new.
        let typed = match crate::tags::normalize(&new.project) {
            p if p.is_empty() || p == crate::tags::normalize(UNSORTED) => UNSORTED,
            _ => new.project.as_str(),
        };
        let (project, entity) = crate::commands::resolve_canonical(&tx, typed)?;
        let filed = project != UNSORTED;
        let (tags, importance, written_by) = match &new.copied {
            Some(c) => (c.tags.clone(), c.importance.clone(), c.written_by),
            None => (Vec::new(), None, new.by),
        };
        let front = Frontmatter {
            title: &new.title,
            source_path: "",
            ext: Some("md"),
            content_hash: &new.content_hash,
            created_at,
            ingested_at: &now,
            project: &project,
            linked_projects: &[],
            tags: &tags,
            importance: importance.as_deref(),
            last_activity,
            reviewed: filed,
            photo: None,
            spreadsheet: None,
            chat: None,
            source_id: Some(&new.source_id),
            external_ref: None,
            versions: crate::versions::VersionLinks::default(),
            written_by,
            read_by: None,
        };
        cipher.write_to(&vault_file, &render_markdown(&front, text))?;
        let doc_id = insert_document_row(
            &tx,
            &DocMeta {
                source_path: None,
                vault_path,
                title: new.title.clone(),
                content_hash: new.content_hash.clone(),
                ext: Some("md".into()),
                byte_size: Some(text.len() as i64),
                created_at: Some(created_at.to_string()),
                ingested_at: now.clone(),
                project: project.clone(),
                linked_projects: Vec::new(),
                tags,
                importance,
                reviewed: filed,
                last_activity: Some(last_activity.to_string()),
                read_by: None,
                source: SourceMeta {
                    source_id: Some(new.source_id.clone()),
                    written_by,
                    ..SourceMeta::default()
                },
            },
        )?;
        insert_chunks(&tx, doc_id, chunks, embeddings, false, None)?;
        crate::pictures::used(&tx, text)?;
        if let Some(original) = &new.copied {
            crate::duplicates::keep_both(&tx, original.id, doc_id)?;
        }
        if filed {
            // The person chose this project, which is what these two record at every other surface that
            // files a document by hand (`write_document_truth`, `set_document_metadata`).
            crate::entities::set_confirmed(&tx, entity)?;
            crate::project_activity::record(
                &tx,
                &project,
                crate::project_activity::Kind::Ingest,
                Some(doc_id),
            );
        }
        load_document(&tx, doc_id)
    })();
    // No bytes to put back means "remove it": the file did not exist (`restore_vault_files`).
    let undo = vec![(vault_file.clone(), Vec::new())];
    finish_vault_transaction(tx, undo, Some((&vault_root, &rules_cipher)), result).map_err(|e| {
        Error::Other(match std::fs::symlink_metadata(&vault_file) {
            Err(gone) if gone.kind() == std::io::ErrorKind::NotFound => {
                format!("PM couldn't make this document, and nothing was saved ({e}).")
            }
            _ => format!(
                "PM couldn't make this document ({e}), and couldn't remove the file it had started. The \
                 document may turn up after the search index is rebuilt; you can delete it then."
            ),
        })
    })
}

#[cfg(test)]
mod tests;
