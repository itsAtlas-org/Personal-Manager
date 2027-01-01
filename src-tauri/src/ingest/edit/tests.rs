// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The editor's backend, end to end over a real store and a real vault folder. The one thing faked is
//! the document engine ([`Engine`]): it counts words and turns them into vectors, so the same text always
//! gives the same chunks, as the real one does.
//!
//! Failures are injected where they happen in the field: SQLite triggers stop a statement or the commit
//! part-way through the transaction, by which time the vault file is already written.

use std::cell::RefCell;
use std::sync::{Arc, Mutex};

use rusqlite::types::Value;

use super::*;
use crate::registry;
use crate::retrieval::{self, Filters, RetrieveQuery, Strategy};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// Runs once, in the middle of an embedding.
type During = Box<dyn FnOnce()>;

struct Engine {
    entry: ModelEntry,
    fails: bool,
    during: RefCell<Option<During>>,
}

impl Engine {
    fn new() -> Self {
        Self {
            entry: registry::active_embedder(),
            fails: false,
            during: RefCell::new(None),
        }
    }

    fn failing() -> Self {
        Self {
            fails: true,
            ..Self::new()
        }
    }

    /// `what` runs while the text is being embedded: the moment somebody else can change the document.
    fn while_embedding(what: impl FnOnce() + 'static) -> Self {
        let engine = Self::new();
        *engine.during.borrow_mut() = Some(Box::new(what));
        engine
    }

    fn vector(&self, text: &str) -> Vec<f32> {
        let mut v = vec![0.0f32; self.entry.dimension];
        for word in text.split_whitespace() {
            let digest = Sha256::digest(word.to_lowercase().as_bytes());
            v[u16::from_le_bytes([digest[0], digest[1]]) as usize % self.entry.dimension] += 1.0;
        }
        v
    }
}

impl splitter::TokenCounter for Engine {
    fn count(&self, texts: &[&str]) -> Result<Vec<usize>> {
        // By words, and by length for a line with none: a real tokenizer cuts a long word up.
        Ok(texts
            .iter()
            .map(|t| t.split_whitespace().count().max(t.len() / 6))
            .collect())
    }
}

impl IndexEngine for Engine {
    fn embedder(&self) -> &ModelEntry {
        &self.entry
    }

    fn embed_documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        if let Some(what) = self.during.borrow_mut().take() {
            what();
        }
        if self.fails {
            return Err(Error::Other("the document engine stopped".into()));
        }
        Ok(texts.iter().map(|t| self.vector(t)).collect())
    }
}

/// A store and its vault. The state is in an `Arc` so a test can change it from inside an embedding.
struct World {
    state: Arc<AppState>,
    // After the state, so the store is closed before its folder goes.
    dir: tempfile::TempDir,
}

impl World {
    fn plain() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(AppState::for_tests(dir.path(), KEY));
        std::fs::create_dir_all(state.markdown_io_to_read().unwrap().0).unwrap();
        Self { state, dir }
    }

    fn encrypted() -> Self {
        let world = Self::plain();
        {
            let mut vault = world.state.vault.lock().unwrap();
            let runtime = vault.as_mut().unwrap();
            runtime.cipher = MarkdownCipher::for_test_encrypted(runtime.cipher.vault_id());
        }
        world
    }

    fn both() -> [(&'static str, Self); 2] {
        [("plain", Self::plain()), ("encrypted", Self::encrypted())]
    }

    fn conn(&self) -> crate::DbGuard<'_> {
        self.state.conn().unwrap()
    }

    fn folder(&self) -> PathBuf {
        self.state.markdown_io_to_read().unwrap().0
    }

    fn import(&self, title: &str, ext: &str, text: &str) -> i64 {
        import_into(&self.state, title, ext, text)
    }

    fn vault_path(&self, id: i64) -> String {
        self.conn()
            .query_row(
                "SELECT vault_path FROM documents WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap()
    }

    fn file(&self, id: i64) -> PathBuf {
        self.folder().join(self.vault_path(id))
    }

    fn bytes(&self, id: i64) -> Vec<u8> {
        std::fs::read(self.file(id)).unwrap()
    }

    /// The vault file as text, header and all.
    fn raw(&self, id: i64) -> String {
        let (_, cipher) = self.state.markdown_io_to_read().unwrap();
        cipher.read(&self.file(id)).unwrap()
    }

    fn header(&self, id: i64) -> std::collections::HashMap<String, String> {
        parse_frontmatter(&self.raw(id)).unwrap().0
    }

    /// The body as the reader shows it (`read_document_body` returns exactly this).
    fn body(&self, id: i64) -> String {
        parse_frontmatter(&self.raw(id)).unwrap().1.to_string()
    }

    fn open(&self, id: i64) -> DocumentEdit {
        document_edit_text(&self.state, id).unwrap()
    }

    fn base(&self, id: i64) -> String {
        self.open(id).base_hash.unwrap()
    }

    fn save(&self, id: i64, base: &str, text: &str) -> Result<DocumentWrite> {
        self.save_by(&Engine::new(), id, base, text)
    }

    fn save_by(&self, engine: &Engine, id: i64, base: &str, text: &str) -> Result<DocumentWrite> {
        answer(save_with(&self.state, engine, id, base, text, None))
    }

    /// Open, change to `text`, save.
    fn edit(&self, id: i64, text: &str) -> Document {
        saved(self.save(id, &self.base(id), text))
    }

    fn try_create(
        &self,
        engine: &Engine,
        title: &str,
        project: &str,
        text: &str,
        of: Option<i64>,
    ) -> Result<DocumentWrite> {
        answer(create_with(&self.state, engine, title, project, text, of))
    }

    fn create(&self, title: &str, project: &str, text: &str, of: Option<i64>) -> Document {
        saved(self.try_create(&Engine::new(), title, project, text, of))
    }

    /// Everything the store holds for a document, row ids included: what a failed save must leave as it
    /// was.
    fn rows(&self, id: i64) -> Vec<Vec<Value>> {
        let conn = self.conn();
        let mut out = dump(&conn, "SELECT * FROM documents WHERE id = ?1", id);
        out.extend(dump(
            &conn,
            "SELECT * FROM chunks WHERE document_id = ?1 ORDER BY id",
            id,
        ));
        out.extend(dump(&conn, INDEX_ROWS, id));
        out
    }

    /// What a Rebuild owes the store: every column but the row ids and the two notes PM keeps for itself
    /// (`rebuild_pass`, and `pm_refreshed_at`, which is when this computer last wrote).
    fn rebuildable(&self, id: i64) -> Vec<Vec<Value>> {
        let conn = self.conn();
        let columns: Vec<String> = {
            let mut stmt = conn.prepare("PRAGMA table_info(documents)").unwrap();
            let names = stmt.query_map([], |r| r.get::<_, String>(1)).unwrap();
            names
                .map(|name| name.unwrap())
                .filter(|name| !["id", "rebuild_pass", "pm_refreshed_at"].contains(&name.as_str()))
                .collect()
        };
        let mut out = dump(
            &conn,
            &format!("SELECT {} FROM documents WHERE id = ?1", columns.join(", ")),
            id,
        );
        out.extend(dump(
            &conn,
            "SELECT c.ordinal, c.heading, c.content, c.char_count, c.uid, c.kind, c.start_offset, \
                    c.end_offset, p.uid \
             FROM chunks c LEFT JOIN chunks p ON p.id = c.parent_id \
             WHERE c.document_id = ?1 ORDER BY c.ordinal",
            id,
        ));
        out.extend(dump(&conn, INDEX_ROWS, id));
        out.extend(dump(
            &conn,
            "SELECT t.kind, t.name FROM document_tags d JOIN tags t ON t.id = d.tag_id \
             WHERE d.document_id = ?1 ORDER BY t.kind, t.name",
            id,
        ));
        out
    }

    /// Rebuild one document from its file, as the Rebuild's own loop does.
    fn rebuild(&self, vault_path: &str, pass: &str) -> Document {
        let (vault, cipher) = self.state.markdown_io_to_read().unwrap();
        rebuild_one(
            &self.state,
            &Engine::new(),
            &cipher,
            &vault.join(vault_path),
            vault_path,
            pass,
        )
        .unwrap()
    }

    /// The documents the keyword search finds for a word.
    fn finds(&self, word: &str) -> Vec<i64> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT c.document_id FROM chunks_fts JOIN chunks c \
                 ON c.id = chunks_fts.rowid WHERE chunks_fts MATCH ?1 ORDER BY 1",
            )
            .unwrap();
        let ids = stmt.query_map([word], |r| r.get(0)).unwrap();
        ids.map(|id| id.unwrap()).collect()
    }

    fn count(&self, table: &str) -> i64 {
        self.conn()
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }

    /// When a project was last worked on outside its documents' own dates, if it ever was.
    fn touched(&self, project: &str) -> Option<String> {
        self.conn()
            .query_row(
                "SELECT last_touched FROM projects WHERE name = ?1",
                [project],
                |r| r.get(0),
            )
            .optional()
            .unwrap()
            .flatten()
    }

    fn vault_files(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.folder())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}

/// Each chunk's keyword text and vector (leaves only have them), by its place in the document.
const INDEX_ROWS: &str = "SELECT c.ordinal, \
     (SELECT content FROM chunks_fts WHERE rowid = c.id), \
     (SELECT embedding FROM chunk_vec WHERE rowid = c.id) \
     FROM chunks c WHERE c.document_id = ?1 ORDER BY c.ordinal";

fn dump(conn: &Connection, sql: &str, id: i64) -> Vec<Vec<Value>> {
    let mut stmt = conn.prepare(sql).unwrap();
    let width = stmt.column_count();
    let rows = stmt
        .query_map([id], |r| (0..width).map(|i| r.get::<_, Value>(i)).collect())
        .unwrap();
    rows.map(|r| r.unwrap()).collect()
}

/// A file somebody added to PM, from where `ingest_one` has turned it into Markdown.
fn import_into(state: &AppState, title: &str, ext: &str, text: &str) -> i64 {
    let hold = state.hold_vault(HeldFor::Import).unwrap();
    let text = text.trim();
    let now = iso_now(&state.conn().unwrap()).unwrap();
    let import = ImportedText {
        source_path: if cfg!(windows) {
            format!("C:\\Users\\ramit\\Documents\\{title}.{ext}")
        } else {
            format!("/home/ramit/Documents/{title}.{ext}")
        },
        ext: Some(ext.into()),
        title: title.into(),
        markdown: text.into(),
        content_hash: hex_digest(text.as_bytes()),
        byte_size: None,
        created_at: now.clone(),
        ingested_at: now,
        source: SourceMeta::default(),
    };
    write_and_index_import(&hold, &Engine::new(), import)
        .unwrap()
        .id
}

/// File a document as the Documents list does, through the one writer.
fn file_into(state: &AppState, id: i64, project: &str, links: &[&str], tags: &[&str], level: &str) {
    let owned = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
    let mut conn = state.conn().unwrap();
    let (vault, cipher) = state.markdown_io_to_read().unwrap();
    let (root, manifest) = state.manifest_io().unwrap();
    let tx = conn.transaction().unwrap();
    let entity = crate::entities::resolve_project(&tx, project, true)
        .unwrap()
        .unwrap();
    write_document_truth(
        &tx,
        &vault,
        &cipher,
        id,
        project,
        &owned(links),
        &owned(tags),
        Some(level),
        true,
        "2026-12-01T09:00:00.000Z",
        &root,
        &manifest,
        FilingActivity::Suppress,
        ManifestWrite::PerDocument,
    )
    .unwrap();
    crate::entities::reassign_document(&tx, id, entity).unwrap();
    tx.commit().unwrap();
}

fn saved(done: Result<DocumentWrite>) -> Document {
    match done.unwrap() {
        DocumentWrite::Saved { document, .. } => document,
        DocumentWrite::Refused { because, message } => panic!("refused, {because:?}: {message}"),
    }
}

fn changed(done: Result<DocumentWrite>) -> bool {
    match done.unwrap() {
        DocumentWrite::Saved { changed, .. } => changed,
        DocumentWrite::Refused { because, .. } => panic!("refused, {because:?}"),
    }
}

fn refused(done: Result<DocumentWrite>) -> RefusedBecause {
    match done.unwrap() {
        DocumentWrite::Refused { because, message } => {
            assert!(!message.is_empty());
            because
        }
        DocumentWrite::Saved { .. } => panic!("it was saved"),
    }
}

fn failure(done: Result<DocumentWrite>) -> String {
    match done {
        Err(e) => e.to_string(),
        Ok(_) => panic!("it did not fail"),
    }
}

const OLD: &str =
    "# Plan\n\nThe walrus meets on Monday.\n\n## Budget\n\nNobody has counted it yet.";
const NEW: &str =
    "# Plan\n\nThe pelican meets on Friday.\n\n## Budget\n\nIt comes to forty pounds.";

// --- the policy -----------------------------------------------------------------------------------

/// Every kind of document: `(source_type, source_id, ext, what the editor may do)`.
#[rustfmt::skip]
const POLICY: &[(&str, Option<&str>, Option<&str>, EditMode)] = &[
    // Written in PM.
    ("vault", Some("doc:0b6f"), Some("md"), EditMode::InPlace),
    // Imports: the file is text, or the text was taken out of it.
    ("vault", None, Some("md"), EditMode::InPlace),
    ("vault", None, Some("markdown"), EditMode::InPlace),
    ("vault", None, Some("txt"), EditMode::InPlace),
    ("vault", None, Some("pdf"), EditMode::CopyOnly),
    ("vault", None, Some("docx"), EditMode::CopyOnly),
    ("vault", None, Some("doc"), EditMode::CopyOnly),
    ("vault", None, Some("pptx"), EditMode::CopyOnly),
    ("vault", None, Some("ppt"), EditMode::CopyOnly),
    ("vault", None, Some("html"), EditMode::CopyOnly),
    ("vault", None, Some("htm"), EditMode::CopyOnly),
    ("vault", None, Some("json"), EditMode::CopyOnly),
    ("vault", None, Some("xml"), EditMode::CopyOnly),
    ("vault", None, Some("rtf"), EditMode::CopyOnly),
    ("vault", None, Some("epub"), EditMode::CopyOnly),
    ("vault", None, Some("png"), EditMode::CopyOnly),
    ("vault", None, Some("jpg"), EditMode::CopyOnly),
    ("vault", None, Some("jpeg"), EditMode::CopyOnly),
    ("vault", None, Some("gif"), EditMode::CopyOnly),
    ("vault", None, Some("bmp"), EditMode::CopyOnly),
    ("vault", None, Some("tiff"), EditMode::CopyOnly),
    ("vault", None, Some("tif"), EditMode::CopyOnly),
    ("vault", None, Some("webp"), EditMode::CopyOnly),
    ("vault", None, None, EditMode::CopyOnly),
    // Notes: the Pinboard's, a chat's saved answer, a mod's. Their makers write over them.
    ("vault", Some("note:w-1"), Some("md"), EditMode::CopyOnly),
    ("vault", Some("note:chat-7"), Some("md"), EditMode::CopyOnly),
    ("vault", Some("mod:atlas.pinboard:w-1"), Some("md"), EditMode::CopyOnly),
    // A meeting PM wrote down: it writes it once.
    ("vault", Some("mod:atlas.meetings:20261230-100000"), Some("md"), EditMode::InPlace),
    ("vault", Some("mod:atlas.meetings2:w-1"), Some("md"), EditMode::CopyOnly),
    // A stored document with a claim this code has never heard of.
    ("vault", Some("later:1"), Some("md"), EditMode::CopyOnly),
    ("chat", Some("chat:4"), None, EditMode::None),
    ("photo", None, Some("png"), EditMode::None),
    ("spreadsheet", None, Some("xlsx"), EditMode::None),
    ("spreadsheet", Some("gdrive:a@example.org:F1"), Some("xlsx"), EditMode::None),
    ("index_only", Some("gdrive:a@example.org:F1"), Some("md"), EditMode::None),
    ("index_only", Some("onedrive:a@example.org:F1"), Some("md"), EditMode::None),
    ("index_only", Some("local:k:f1"), Some("md"), EditMode::None),
    // A note from before notes were documents is a pointer too.
    ("index_only", Some("note:w-2"), Some("md"), EditMode::None),
    ("index_only", None, None, EditMode::None),
];

fn policy_for(source_type: &str, source_id: Option<&str>, ext: Option<&str>) -> EditPolicy {
    edit_policy(&EditFacts {
        source_type,
        source_id,
        ext,
        file: FileText::Bytes(10),
    })
}

#[test]
fn the_policy_table() {
    for (source_type, source_id, ext, mode) in POLICY {
        let policy = policy_for(source_type, *source_id, *ext);
        assert_eq!(policy.mode, *mode, "{source_type} {source_id:?} {ext:?}");
        assert!(!policy.reason.is_empty() && !policy.reason.contains("  "));
    }
    // A kind the code has not been taught is never written over.
    assert_eq!(policy_for("email", None, Some("md")).mode, EditMode::None);
}

/// A new kind of document can't be added without saying what the editor may do with it: the table above
/// has to name every `source_type` the store accepts, every one `ingest.rs` declares, and every file
/// type an import takes.
#[test]
fn the_policy_table_forgets_no_kind_of_document() {
    use std::collections::BTreeSet;
    let decided: BTreeSet<&str> = POLICY.iter().map(|row| row.0).collect();

    let world = World::plain();
    let ddl: String = world
        .conn()
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'documents'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let allowed = ddl.split("source_type IN (").nth(1).unwrap();
    let stored: BTreeSet<&str> = allowed[..allowed.find(')').unwrap()]
        .split(',')
        .map(|t| t.trim().trim_matches('\''))
        .collect();
    assert_eq!(decided, stored, "the kinds the documents table accepts");

    let declared: BTreeSet<&str> = include_str!("../../ingest.rs")
        .lines()
        .filter(|l| l.starts_with("pub(crate) const SOURCE_TYPE_"))
        .map(|l| l.split('"').nth(1).unwrap())
        .collect();
    assert_eq!(decided, declared, "the kinds the code names");

    let extensions: BTreeSet<&str> = POLICY
        .iter()
        .filter(|row| row.0 == "vault" && row.1.is_none())
        .filter_map(|row| row.2)
        .collect();
    let taken: BTreeSet<&str> = SUPPORTED.iter().copied().collect();
    assert_eq!(extensions, taken, "the file types an import takes");
}

#[test]
fn a_missing_or_over_long_file_can_not_be_edited_whatever_it_is() {
    let mode = |ext, file| {
        edit_policy(&EditFacts {
            source_type: SOURCE_TYPE_VAULT,
            source_id: None,
            ext: Some(ext),
            file,
        })
        .mode
    };
    for ext in ["md", "pdf"] {
        assert_eq!(mode(ext, FileText::Missing), EditMode::None);
        assert_eq!(
            mode(ext, FileText::Bytes(MAX_TEXT_BYTES + 1)),
            EditMode::None
        );
    }
    assert_eq!(
        mode("md", FileText::Bytes(MAX_TEXT_BYTES)),
        EditMode::InPlace
    );
}

#[test]
fn an_archived_document_is_edited_and_stays_archived() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    file_into(&world.state, id, "Atlas", &[], &[], "archive");
    assert_eq!(world.open(id).policy.mode, EditMode::InPlace);
    let document = world.edit(id, NEW);
    assert_eq!(document.importance.as_deref(), Some("archive"));
    assert_eq!(world.header(id)["importance"], "archive");
}

// --- what the editor opens with -------------------------------------------------------------------

#[test]
fn the_editor_opens_with_the_body_and_never_the_header() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let open = world.open(id);
        assert_eq!(open.title, "Plan", "{vault}");
        assert_eq!(open.policy.mode, EditMode::InPlace);
        assert_eq!(open.body.as_deref(), Some(OLD));
        assert_eq!(open.base_hash.as_deref(), Some(text_hash(OLD).as_str()));
        assert_eq!(document_edit_policy(&world.state, id).unwrap(), open.policy);
    }
}

#[test]
fn a_document_that_can_not_be_edited_opens_with_its_reason_and_no_text() {
    let world = World::plain();
    world
        .conn()
        .execute(
            "INSERT INTO documents(id, vault_path, title, content_hash, source_type, source_id) \
             VALUES (70, 'idx://local:k:f', 'Theirs', 'h70', 'index_only', 'local:k:f')",
            [],
        )
        .unwrap();
    let open = world.open(70);
    assert_eq!(open.policy.mode, EditMode::None);
    assert!(open.body.is_none() && open.base_hash.is_none());

    // The file went while the editor was open: said, and nothing is made in its place.
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    std::fs::remove_file(world.file(id)).unwrap();
    let open = world.open(id);
    assert_eq!(open.policy.mode, EditMode::None);
    assert!(open.policy.reason.contains("missing"));
    assert_eq!(
        refused(world.save(id, &base, NEW)),
        RefusedBecause::NotEditable
    );
    assert!(!world.file(id).exists());

    assert!(document_edit_text(&world.state, 9999).is_err());
    assert_eq!(refused(world.save(9999, "h", NEW)), RefusedBecause::Gone);
}

/// A row can say anything (a store comes from a backup or a shared folder), so its path is followed only
/// while it stays under the vault folder.
#[test]
fn a_row_that_points_out_of_the_vault_opens_nothing() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let outside = world.folder().parent().unwrap().join("mine.md");
    std::fs::rename(world.file(id), &outside).unwrap();
    let was = std::fs::read(&outside).unwrap();
    let absolute = outside.to_string_lossy().into_owned();
    for path in ["../mine.md", "chats/../../mine.md", &absolute, ""] {
        world
            .conn()
            .execute(
                "UPDATE documents SET vault_path = ?2 WHERE id = ?1",
                params![id, path],
            )
            .unwrap();
        let open = world.open(id);
        assert_eq!(open.policy.mode, EditMode::None, "{path}");
        assert!(open.policy.reason.contains("where PM keeps"), "{path}");
        assert!(open.body.is_none(), "{path}");
        assert_eq!(
            refused(world.save(id, &base, NEW)),
            RefusedBecause::NotEditable
        );
        assert_eq!(std::fs::read(&outside).unwrap(), was, "{path}");
    }
    assert!(stays_in_the_vault("chats/chat-1.md") && stays_in_the_vault("plan.md.pmenc"));
}

/// The row says an import, the file says something else: a chat, or another document's file.
#[test]
fn a_file_that_says_it_is_something_else_is_left_alone() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let base = world.base(id);
        let made = world.create("Mine", "", OLD, None);
        let (_, cipher) = world.state.markdown_io_to_read().unwrap();
        for (id, base, line) in [
            (id, base.clone(), "source_type: chat"),
            (id, base, "source_id: \"note:w-1\""),
            (made.id, world.base(made.id), "source_id: \"doc:another\""),
        ] {
            let good = world.raw(id);
            let bad = good.replacen("\n---\n", &format!("\n{line}\n---\n"), 1);
            cipher.write_to(&world.file(id), &bad).unwrap();
            let bytes = world.bytes(id);
            let open = world.open(id);
            assert_eq!(open.policy.mode, EditMode::None, "{vault}: {line}");
            assert!(open.body.is_none());
            assert_eq!(
                refused(world.save(id, &base, NEW)),
                RefusedBecause::NotEditable,
                "{vault}: {line}"
            );
            assert_eq!(world.bytes(id), bytes, "{vault}: {line}");
            cipher.write_to(&world.file(id), &good).unwrap();
            assert_eq!(world.open(id).policy.mode, EditMode::InPlace);
        }
    }
}

// --- save -----------------------------------------------------------------------------------------

/// Everything that reads a document's text afterwards reads the new one.
#[test]
fn a_save_is_what_everything_reads_afterwards() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let other = world.import("Other", "md", "Nothing here about either of the birds.");
        assert_eq!(world.finds("walrus"), [id]);

        let document = world.edit(id, NEW);
        assert_eq!(document.id, id, "{vault}: the same document");

        // Search, by words and through the retrieval a chat is grounded on.
        assert_eq!(world.finds("pelican"), [id]);
        assert!(world.finds("walrus").is_empty());
        let embedding = Engine::new().vector("when does the pelican meet");
        let query = RetrieveQuery {
            text: "pelican walrus",
            embedding: &embedding,
            k: 8,
            filters: Filters::default(),
            strategy: Strategy::HybridRrf,
        };
        let found = retrieval::retrieve_fused(&world.conn(), &query).unwrap();
        assert!(found.iter().any(|c| c.content.contains("pelican")));
        assert!(found.iter().all(|c| !c.content.contains("walrus")));
        // A chat's citation names the document, which is still this one.
        let cited = retrieval::citations_from(&found);
        assert!(cited.iter().any(
            |c| matches!(c, retrieval::Citation::Document { document_id, .. } if *document_id == id)
        ));

        // The reader, and the plain-text export.
        assert_eq!(world.body(id).trim_end(), NEW);
        let (folder, cipher) = world.state.markdown_io_to_read().unwrap();
        let out = tempfile::tempdir().unwrap();
        export_plaintext(&folder, &cipher, out.path(), &|| Ok(())).unwrap();
        let name = MarkdownCipher::logical_name(&world.vault_path(id));
        let exported = std::fs::read_to_string(out.path().join(name)).unwrap();
        assert!(exported.contains("pelican") && !exported.contains("walrus"));

        // On disk an encrypted vault has neither text in the clear.
        if vault == "encrypted" {
            let bytes = world.bytes(id);
            assert!(!String::from_utf8_lossy(&bytes).contains("pelican"));
        }
        assert_eq!(world.finds("birds"), [other], "and nothing else moved");
    }
}

/// What the document looked like is kept when its text changes, and only then (#1441).
#[test]
fn a_save_keeps_the_shape_the_document_had() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let before = crate::document_shapes::now(&world.conn(), id).unwrap();
    assert!(before.is_some());
    let kept = || crate::document_shapes::at(&world.conn(), id, "2020-01-01").unwrap();
    world.edit(id, OLD);
    assert_eq!(kept(), None);
    world.edit(id, NEW);
    assert_eq!(kept(), before);
    assert_ne!(
        crate::document_shapes::now(&world.conn(), id).unwrap(),
        before
    );
}

/// Two documents made to say the same thing are found by the duplicate check, on the new text.
#[test]
fn an_edit_into_another_documents_words_is_found_as_a_duplicate() {
    let world = World::plain();
    let shared = "The same long opening, word for word, so that the check has enough of it to go \
                  on: a list of birds, the days on which they meet, what each of them brings along, \
                  and who is asked to write it all down.";
    let a = world.import("One", "md", shared);
    let b = world.import("Two", "md", OLD);
    let pairs = || {
        crate::duplicates::scan(&world.conn(), None)
            .unwrap()
            .pairs
            .iter()
            .map(|p| (p.a.id, p.b.id))
            .collect::<Vec<_>>()
    };
    assert!(pairs().is_empty());
    // Word for word, so the plain hash is taken: the save still goes through, under a hash of its own.
    world.edit(b, shared);
    assert_eq!(world.body(b), world.body(a));
    assert_ne!(world.header(b)["content_hash"], text_hash(shared));
    assert_eq!(pairs(), [(a, b)]);
    // And back again: the store takes every step.
    world.edit(b, OLD);
    assert_eq!(world.header(b)["content_hash"], text_hash(OLD));
    assert!(pairs().is_empty());
}

/// The header is PM's. A save changes its hash and its last activity and nothing else, and the row's
/// filing is as it was.
#[test]
fn a_save_leaves_the_filing_and_the_other_dates_alone() {
    for (vault, world) in World::both() {
        let id = world.import("Plan --- \"v2\"", "md", OLD);
        file_into(
            &world.state,
            id,
            "Atlas, Inc.",
            &["Sales"],
            &["urgent", "a, b"],
            "high",
        );
        // A line PM has never heard of, added by hand, and facts only the row knows.
        let (_, cipher) = world.state.markdown_io_to_read().unwrap();
        let by_hand =
            world
                .raw(id)
                .replacen("reviewed: true\n", "reviewed: true\nmine: keep: this\n", 1);
        cipher.write_to(&world.file(id), &by_hand).unwrap();
        world
            .conn()
            .execute(
                "UPDATE documents SET source_author = 'Ramit', byte_size = 77 WHERE id = ?1",
                [id],
            )
            .unwrap();
        let filing = || {
            dump(
                &world.conn(),
                "SELECT title, project, tags, importance, reviewed, created_at, ingested_at, \
                        entity_id, source_path, ext, source_id, external_ref, \
                        source_author, byte_size, vault_path, source_type, source_state \
                 FROM documents WHERE id = ?1",
                id,
            )
        };
        let header = || {
            let raw = world.raw(id);
            let header = raw.split("\n---").next().unwrap().to_string();
            header
                .lines()
                .filter(|l| !l.starts_with("content_hash:") && !l.starts_with("last_activity:"))
                .map(String::from)
                .collect::<Vec<_>>()
        };
        let before = (filing(), header());

        let document = world.edit(id, NEW);
        assert_eq!((filing(), header()), before, "{vault}");
        assert_eq!(document.linked_projects, ["Sales"]);
        assert!(header().contains(&"mine: keep: this".to_string()));
        assert_eq!(world.header(id)["content_hash"], text_hash(NEW));
    }
}

/// New text is activity: the document's date moves in the row and the header alike, so a Rebuild agrees,
/// and its project counts as worked on. Saving what is already saved moves neither.
#[test]
fn an_edit_is_activity_and_an_unchanged_save_is_not() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        file_into(&world.state, id, "Atlas", &["Sales"], &[], "high");
        let row = || {
            let conn = world.conn();
            load_document(&conn, id).unwrap().last_activity.unwrap()
        };
        let filed = row();
        assert!(!changed(world.save(id, &world.base(id), OLD)), "{vault}");
        assert_eq!((row(), world.touched("Atlas")), (filed.clone(), None));
        assert_eq!(world.header(id)["last_activity"], filed);

        let before = iso_now(&world.conn()).unwrap();
        let document = world.edit(id, NEW);
        let edited = row();
        assert!(edited >= before && edited > filed, "{vault}: {edited}");
        assert_eq!(document.last_activity.as_deref(), Some(edited.as_str()));
        assert_eq!(world.header(id)["last_activity"], edited);
        let touched = world.touched("Atlas");
        assert!(touched.as_deref() >= Some(before.as_str()), "{vault}");
        assert_eq!(world.touched("Sales"), None, "only the home project");
        assert_eq!(world.count("project_activity"), 0, "an edit isn't a filing");

        // The same text again.
        assert!(!changed(world.save(id, &world.base(id), NEW)));
        assert_eq!((row(), world.touched("Atlas")), (edited.clone(), touched));
        let path = world.vault_path(id);
        world.rebuild(&path, "pass-1");
        assert_eq!(row(), edited, "{vault}: rebuilt in place");

        // Putting right an index left behind is not an edit: the date is the file's.
        world
            .conn()
            .execute(
                "UPDATE documents SET content_hash = 'behind', last_activity = ?2 WHERE id = ?1",
                params![id, filed],
            )
            .unwrap();
        let touched = world.touched("Atlas");
        assert!(changed(world.save(id, &world.base(id), NEW)));
        assert_eq!((row(), world.touched("Atlas")), (edited.clone(), touched));
        assert_eq!(world.header(id)["last_activity"], edited);
    }
    // The inbox is not a project, so an edit there makes no row for one.
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    world.edit(id, NEW);
    assert_eq!(world.count("projects"), 0);
}

/// The file somebody added is theirs: PM only ever writes its own copy.
#[test]
fn a_save_never_touches_the_file_that_was_added() {
    let world = World::plain();
    let theirs = world.dir.path().join("theirs.md");
    std::fs::write(&theirs, OLD).unwrap();
    let id = world.import("theirs", "md", OLD);
    world
        .conn()
        .execute(
            "UPDATE documents SET source_path = ?2 WHERE id = ?1",
            params![id, theirs.to_string_lossy()],
        )
        .unwrap();
    world.edit(id, NEW);
    assert_eq!(std::fs::read_to_string(&theirs).unwrap(), OLD);
}

#[test]
fn a_filing_suggested_from_the_old_text_is_dropped() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    suggest_filing(&world, id);
    world.edit(id, NEW);
    assert_eq!(world.count("document_proposals"), 0);
}

/// The model was still answering about the old text as the document was saved.
#[test]
fn a_filing_that_arrives_after_the_text_was_edited_is_dropped() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let asked_about = indexed_hash(&world, id);
    world.edit(id, NEW);
    let late = crate::review::Proposal::fallback("from the old text");
    let keep =
        |hash: &str| crate::review::cache_proposal(&world.conn(), id, hash, &late, None).unwrap();
    assert!(!keep(&asked_about));
    assert_eq!(world.count("document_proposals"), 0, "Review asks again");
    // One about the text as it is now is kept, and so is what replaces it.
    let now = indexed_hash(&world, id);
    assert!(keep(&now) && keep(&now));
    assert_eq!(world.count("document_proposals"), 1);
    // A document deleted meanwhile ends nobody's run.
    assert!(!crate::review::cache_proposal(&world.conn(), 9999, &now, &late, None).unwrap());
}

/// `documents.content_hash`, which is what a suggestion is made from.
fn indexed_hash(world: &World, id: i64) -> String {
    let sql = "SELECT content_hash FROM documents WHERE id = ?1";
    world.conn().query_row(sql, [id], |r| r.get(0)).unwrap()
}

fn suggest_filing(world: &World, id: i64) {
    let proposal = crate::review::Proposal::fallback("from the old text");
    let hash = indexed_hash(world, id);
    assert!(crate::review::cache_proposal(&world.conn(), id, &hash, &proposal, None).unwrap());
}

#[test]
fn a_stale_save_is_refused_and_writes_nothing() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let base = world.base(id);
        world.edit(id, NEW);
        let (bytes, rows) = (world.bytes(id), world.rows(id));
        assert_eq!(
            refused(world.save(id, &base, "Written over the top.")),
            RefusedBecause::Stale,
            "{vault}"
        );
        assert_eq!((world.bytes(id), world.rows(id)), (bytes, rows));

        // The hash the save answered with is the base for the next one.
        let done = world.save(id, &world.base(id), "Third.").unwrap();
        let DocumentWrite::Saved { base_hash, .. } = done else {
            panic!("refused");
        };
        assert!(changed(world.save(id, &base_hash, "Fourth.")));
    }
}

/// Another save, a filing edit, a hand edit and a delete, each landing while the text was being embedded.
#[test]
fn what_changes_during_the_embedding_is_seen_before_the_write() {
    // Another save of the same document: this one is stale now.
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let (state, other_base) = (world.state.clone(), base.clone());
    let engine = Engine::while_embedding(move || {
        // It takes the DB guard, so this also shows no guard is held while the engine works.
        let words = "The other window's words.";
        saved(answer(save_with(
            &state,
            &Engine::new(),
            id,
            &other_base,
            words,
            None,
        )));
    });
    assert_eq!(
        refused(world.save_by(&engine, id, &base, NEW)),
        RefusedBecause::Stale
    );
    assert_eq!(world.finds("window"), [id]);
    assert!(world.finds("pelican").is_empty());

    // Filed meanwhile: not a change to the text, so the save goes on, and the filing stands.
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let state = world.state.clone();
    let engine = Engine::while_embedding(move || {
        file_into(&state, id, "Atlas", &[], &["urgent"], "high");
    });
    let document = saved(world.save_by(&engine, id, &world.base(id), NEW));
    assert_eq!(document.project, "Atlas");
    assert_eq!(world.header(id)["project"], "Atlas");
    assert_eq!(world.body(id).trim_end(), NEW);

    // Changed by hand in the vault folder.
    let file = world.file(id);
    let (_, cipher) = world.state.markdown_io_to_read().unwrap();
    let by_hand = world.raw(id).replace("pelican", "heron");
    let engine = Engine::while_embedding(move || cipher.write_to(&file, &by_hand).unwrap());
    assert_eq!(
        refused(world.save_by(&engine, id, &world.base(id), OLD)),
        RefusedBecause::Stale
    );
    assert!(world.body(id).contains("heron"));

    // Deleted.
    let state = world.state.clone();
    let engine = Engine::while_embedding(move || {
        delete_document(&state.conn().unwrap(), id).unwrap();
    });
    assert_eq!(
        refused(world.save_by(&engine, id, &world.base(id), OLD)),
        RefusedBecause::Gone
    );
}

/// Filing a document while it is open in the editor adds a line at the end of its file each time. That
/// is not a change to the text.
#[test]
fn filing_a_document_never_makes_the_editor_stale() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    for project in ["Atlas", "Sales", "Atlas"] {
        file_into(&world.state, id, project, &[], &[], "low");
    }
    assert_eq!(world.base(id), base);
    assert_eq!(world.open(id).body.as_deref(), Some(OLD));
    assert!(changed(world.save(id, &base, NEW)));
}

#[test]
fn saving_the_same_text_writes_nothing() {
    for (vault, world) in World::both() {
        let dos = OLD.replace('\n', "\r\n");
        for (n, text) in [OLD, dos.as_str()].iter().enumerate() {
            let id = world.import(&format!("Plan {n}"), "md", &format!("{text} {n}"));
            let (bytes, rows) = (world.bytes(id), world.rows(id));
            let open = world.open(id);
            let same = world.save(id, &open.base_hash.unwrap(), &open.body.unwrap());
            assert!(!changed(same), "{vault} {n}");
            assert_eq!((world.bytes(id), world.rows(id)), (bytes, rows));
        }
    }
}

// --- the awkward bodies, and the Rebuild ----------------------------------------------------------

/// `(what, as typed, as it is kept)`.
fn bodies() -> Vec<(&'static str, String, String)> {
    let long = format!("{} end", "walrus ".repeat(6000));
    let word = "x".repeat(40_000);
    let own_header = "---\ntitle: forged\ncontent_hash: 0\nreviewed: true\n---\n\nText.";
    let mut out: Vec<(&'static str, String, String)> = [
        ("plain", NEW, NEW),
        (
            "CRLF",
            "# Plan\r\n\r\nOne.\r\nTwo.\r\n\r\n```\r\ncode\r\n```\r\n",
            "# Plan\n\nOne.\nTwo.\n\n```\ncode\n```",
        ),
        ("old Mac line ends", "One.\rTwo.", "One.\nTwo."),
        ("a BOM", "\u{feff}# Plan\n\nText.", "# Plan\n\nText."),
        ("a header of its own", own_header, own_header),
        ("a rule first", "---\n\n---\n", "---\n\n---"),
        ("empty", "", ""),
        ("only blank lines", "\r\n\n\n", ""),
        (
            "an indented first line and blank ends",
            "\n\n    code\n\ntext  \n\n\n",
            "    code\n\ntext  ",
        ),
        (
            "a fence left open",
            "Before.\n\n```\nfn main() {}\n",
            "Before.\n\n```\nfn main() {}",
        ),
        (
            "other scripts",
            "# 计划\n\nمرحبا, naïve 🦤\n",
            "# 计划\n\nمرحبا, naïve 🦤",
        ),
    ]
    .map(|(what, typed, kept)| (what, typed.to_string(), kept.to_string()))
    .into();
    out.push(("a very long line", long.clone(), long));
    out.push(("a very long word", word.clone(), word));
    out
}

/// The text comes back as it was typed (bar what `canonical_text` says it drops), and a Rebuild makes
/// the same rows from the file: in place, and from the file alone.
#[test]
fn a_rebuild_reproduces_an_edited_document_exactly() {
    for (vault, world) in World::both() {
        for (n, (what, typed, kept)) in bodies().into_iter().enumerate() {
            let what = format!("{vault}, {what}");
            let id = world.import(&format!("Plan {n}"), "md", &format!("{OLD} {n}"));
            file_into(&world.state, id, "Atlas", &["Sales"], &["urgent"], "high");
            world.edit(id, &typed);
            assert_eq!(
                world.open(id).body.as_deref(),
                Some(kept.as_str()),
                "{what}"
            );
            let again = world.save(id, &world.base(id), &typed);
            assert!(!changed(again), "{what}: nothing left to save");

            let (path, rows) = (world.vault_path(id), world.rebuildable(id));
            assert_eq!(world.rebuild(&path, "pass-1").id, id, "{what}: in place");
            assert_eq!(world.rebuildable(id), rows, "{what}: in place");
            delete_document(&world.conn(), id).unwrap();
            let fresh = world.rebuild(&path, "pass-2").id;
            assert_eq!(world.rebuildable(fresh), rows, "{what}: from the file");
            assert_eq!(world.open(fresh).body.as_deref(), Some(kept.as_str()));
        }
    }
}

#[test]
fn a_rebuild_reproduces_a_created_document_exactly() {
    for (vault, world) in World::both() {
        let original = world.import("Plan", "md", OLD);
        let tags = ["urgent", "a, b"];
        file_into(&world.state, original, "Atlas", &[], &tags, "high");
        for (n, (what, typed, kept)) in bodies().into_iter().enumerate() {
            let what = format!("{vault}, {what}");
            let project = if n % 2 == 0 { "" } else { "Atlas" };
            let title = "  A \"new\" one\\ \u{7}--- 计划 ";
            let made = world.create(title, project, &typed, Some(original));
            assert_eq!(made.title, "A \"new\" one\\  --- 计划");
            let open = world.open(made.id);
            assert_eq!(open.body.as_deref(), Some(kept.as_str()), "{what}");
            assert_eq!(open.policy.mode, EditMode::InPlace);

            let (path, rows) = (world.vault_path(made.id), world.rebuildable(made.id));
            assert_eq!(world.rebuild(&path, "pass-1").id, made.id);
            assert_eq!(world.rebuildable(made.id), rows, "{what}: in place");
            delete_document(&world.conn(), made.id).unwrap();
            let fresh = world.rebuild(&path, "pass-2").id;
            assert_eq!(world.rebuildable(fresh), rows, "{what}: from the file");

            // And once it has been edited in turn.
            world.edit(fresh, &format!("{typed}\n\nOne more line."));
            let rows = world.rebuildable(fresh);
            world.rebuild(&path, "pass-3");
            assert_eq!(world.rebuildable(fresh), rows, "{what}: edited");
        }
    }
}

// --- every way a save can fail --------------------------------------------------------------------

/// What happens to the vault at the moment of the failure.
#[derive(Clone, Copy, PartialEq)]
enum Sabotage {
    Nothing,
    /// A folder with something in it has the file's name, so nothing can be renamed over it.
    FileBecomesFolder,
    /// The vault folder takes no more files.
    #[cfg(unix)]
    FolderReadOnly,
}

/// Make the next `event` on `table` fail, once the file has been written. Returns what `file` held then.
fn fail_at(
    world: &World,
    event: &str,
    table: &str,
    file: Option<PathBuf>,
    sabotage: Sabotage,
) -> Arc<Mutex<Option<Vec<u8>>>> {
    let seen: Arc<Mutex<Option<Vec<u8>>>> = Arc::default();
    let out = seen.clone();
    let conn = world.conn();
    conn.create_scalar_function(
        "stop_here",
        0,
        rusqlite::functions::FunctionFlags::SQLITE_UTF8,
        move |_| -> rusqlite::Result<i64> {
            if let Some(file) = &file {
                *out.lock().unwrap() = std::fs::read(file).ok();
                match sabotage {
                    Sabotage::Nothing => {}
                    Sabotage::FileBecomesFolder => {
                        std::fs::remove_file(file).unwrap();
                        std::fs::create_dir(file).unwrap();
                        std::fs::write(file.join("in the way"), b"x").unwrap();
                    }
                    #[cfg(unix)]
                    Sabotage::FolderReadOnly => set_mode(file.parent().unwrap(), 0o555),
                }
            }
            Err(rusqlite::Error::UserFunctionError("disk I/O error".into()))
        },
    )
    .unwrap();
    conn.execute_batch(&format!(
        "CREATE TEMP TRIGGER stop AFTER {event} ON main.{table} BEGIN SELECT stop_here(); END;"
    ))
    .unwrap();
    seen
}

fn stop_failing(world: &World) {
    world
        .conn()
        .execute_batch("DROP TRIGGER temp.stop;")
        .unwrap();
}

/// A foreign key only looked at when the transaction commits, broken by `event` on `table`.
fn fail_the_commit(world: &World, event: &str, table: &str) {
    world
        .conn()
        .execute_batch(&format!(
            "CREATE TABLE owes(doc INTEGER REFERENCES documents(id) DEFERRABLE INITIALLY DEFERRED);
             CREATE TRIGGER broken AFTER {event} ON {table} BEGIN INSERT INTO owes VALUES (-1); END;"
        ))
        .unwrap();
}

#[cfg(unix)]
fn set_mode(folder: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode)).unwrap();
}

/// Whether a read-only folder stops this process at all. It doesn't stop root.
#[cfg(unix)]
fn read_only_means_nothing(folder: &Path) -> bool {
    let probe = folder.join("probe");
    std::fs::write(&probe, b"").is_ok() && std::fs::remove_file(&probe).is_ok()
}

/// No failure repeats anything of the document.
fn says_nothing_of_the_text(message: &str) {
    for word in ["pelican", "walrus", "Friday", "Plan", ".md"] {
        assert!(!message.contains(word), "{message}");
    }
}

#[test]
fn a_save_that_fails_at_any_statement_puts_the_file_and_the_rows_back() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        file_into(&world.state, id, "Atlas", &[], &[], "high");
        suggest_filing(&world, id);
        let (base, bytes, rows) = (world.base(id), world.bytes(id), world.rows(id));
        let touched = world.touched("Atlas");
        for (event, table) in [
            ("DELETE", "chunks"),
            ("INSERT", "chunks"),
            ("UPDATE", "documents"),
            ("INSERT", "projects"),
            ("DELETE", "document_proposals"),
        ] {
            let what = format!("{vault}: {event} {table}");
            let file = Some(world.file(id));
            let seen = fail_at(&world, event, table, file, Sabotage::Nothing);
            let message = failure(world.save(id, &base, NEW));
            assert!(message.contains("nothing was changed"), "{what}: {message}");
            says_nothing_of_the_text(&message);
            let at_the_time = seen.lock().unwrap().clone().expect("it got that far");
            assert_ne!(at_the_time, bytes, "{what}: the file had been written");
            assert_eq!(world.bytes(id), bytes, "{what}: the very same bytes");
            assert_eq!(world.rows(id), rows, "{what}");
            assert_eq!(world.touched("Atlas"), touched, "{what}");
            assert_eq!(world.finds("walrus"), [id], "{what}");
            stop_failing(&world);
        }
        assert_eq!(world.vault_files().len(), 1, "no temp file left behind");
        // And the same save goes through once nothing is in its way.
        assert!(changed(world.save(id, &base, NEW)));
    }
}

#[test]
fn a_save_whose_commit_fails_puts_the_file_and_the_rows_back() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let (base, bytes, rows) = (world.base(id), world.bytes(id), world.rows(id));
        fail_the_commit(&world, "UPDATE OF content_hash", "documents");
        let message = failure(world.save(id, &base, NEW));
        assert!(
            message.contains("nothing was changed"),
            "{vault}: {message}"
        );
        says_nothing_of_the_text(&message);
        assert_eq!(world.bytes(id), bytes, "{vault}");
        assert_eq!(world.rows(id), rows, "{vault}");
    }
}

#[test]
fn a_save_that_fails_before_the_file_leaves_everything() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let was = (world.bytes(id), world.rows(id));
    failure(world.save_by(&Engine::failing(), id, &base, NEW));
    assert_eq!((world.bytes(id), world.rows(id)), was);

    // The search language changed under it, to one whose vectors don't fit.
    let state = world.state.clone();
    let engine = Engine::while_embedding(move || {
        let conn = state.conn().unwrap();
        crate::db::set_selected_embedder(&conn, "intfloat/multilingual-e5-large").unwrap();
    });
    let message = failure(world.save_by(&engine, id, &base, NEW));
    assert!(message.contains("search language"), "{message}");
    assert_eq!((world.bytes(id), world.rows(id)), was);
}

/// The index was made for another width of vector meanwhile, the language still the same.
fn widen_the_index(state: &AppState) {
    let conn = state.conn().unwrap();
    let other = registry::active_embedder().dimension + 128;
    conn.execute_batch(&format!(
        "DROP TABLE chunk_vec; CREATE VIRTUAL TABLE chunk_vec USING vec0(embedding float[{other}]);"
    ))
    .unwrap();
}

#[test]
fn a_save_whose_vectors_no_longer_fit_says_to_re_index() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let (base, bytes) = (world.base(id), world.bytes(id));
    let state = world.state.clone();
    let engine = Engine::while_embedding(move || widen_the_index(&state));
    let message = failure(world.save_by(&engine, id, &base, NEW));
    assert!(message.contains("re-index the vault"), "{message}");
    assert_eq!(world.bytes(id), bytes);
}

/// Everything a save looks at again before it writes, a new document looks at too.
#[test]
fn what_changes_while_a_new_document_is_embedded_is_seen_before_the_write() {
    use crate::vault::lock;
    type Meanwhile = fn(&AppState);
    let refusals: [(Meanwhile, RefusedBecause); 2] = [
        (
            |state| state.pretend_to_rebuild(true),
            RefusedBecause::Rebuilding,
        ),
        (
            |state| {
                let (root, _) = state.rules_io().unwrap();
                lock::acquire(&root, "another-instance", "Ramit").unwrap();
            },
            RefusedBecause::AnotherWriter,
        ),
    ];
    for (meanwhile, because) in refusals {
        let world = World::encrypted();
        let (root, _) = world.state.rules_io().unwrap();
        crate::lock_session::engage_for_tests(&world.state, &root);
        lock::acquire(&root, &world.state.instance_id, "Me").unwrap();
        let state = world.state.clone();
        let engine = Engine::while_embedding(move || meanwhile(&state));
        let done = world.try_create(&engine, "New", "Atlas", NEW, None);
        assert_eq!(refused(done), because);
        assert_eq!(world.count("documents"), 0);
        assert!(world.vault_files().is_empty());
    }

    let failures: [(Meanwhile, &str); 3] = [
        (
            |state| {
                let conn = state.take_conn().unwrap();
                *state.db.lock().unwrap() = conn;
            },
            "closed or switched",
        ),
        (
            |state| {
                let conn = state.conn().unwrap();
                crate::db::set_selected_embedder(&conn, "intfloat/multilingual-e5-large").unwrap();
            },
            "search language",
        ),
        (widen_the_index, "re-index the vault"),
    ];
    for (meanwhile, words) in failures {
        let world = World::plain();
        let state = world.state.clone();
        let engine = Engine::while_embedding(move || meanwhile(&state));
        let message = failure(world.try_create(&engine, "New", "Atlas", NEW, None));
        assert!(message.contains(words), "{message}");
        assert_eq!(world.count("documents"), 0);
        assert!(world.vault_files().is_empty(), "{words}");
    }
}

/// The vault folder stops taking files (a full or read-only disk) just before the write.
#[cfg(unix)]
#[test]
fn a_file_that_can_not_be_written_leaves_everything() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let was = (world.bytes(id), world.rows(id));
    let folder = world.folder();
    set_mode(&folder, 0o555);
    if read_only_means_nothing(&folder) {
        set_mode(&folder, 0o755);
        return;
    }
    let save = failure(world.save(id, &base, NEW));
    let new = failure(world.try_create(&Engine::new(), "New", "", NEW, None));
    set_mode(&folder, 0o755);
    assert!(save.contains("nothing was changed"), "{save}");
    assert!(new.contains("nothing was saved"), "{new}");
    assert_eq!((world.bytes(id), world.rows(id)), was);
    assert_eq!(world.count("documents"), 1);
}

/// The old bytes can't be put back. The error says so, and what is left.
#[test]
fn a_save_that_can_not_be_undone_says_what_is_left() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let (base, rows) = (world.base(id), world.rows(id));
        fail_at(
            &world,
            "UPDATE OF content_hash",
            "documents",
            Some(world.file(id)),
            Sabotage::FileBecomesFolder,
        );
        let message = failure(world.save(id, &base, NEW));
        assert!(
            message.contains("couldn't put its file in the vault back"),
            "{vault}: {message}"
        );
        says_nothing_of_the_text(&message);
        assert_eq!(world.rows(id), rows, "{vault}: the rows still rolled back");
    }
}

/// Or the file keeps the new text, because the folder went read-only between the write and the undo.
/// Pressing Save again finishes the job, though the document is no longer what the editor opened.
#[cfg(unix)]
#[test]
fn a_save_left_half_done_is_finished_by_saving_again() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let (base, rows) = (world.base(id), world.rows(id));
    let folder = world.folder();
    fail_at(
        &world,
        "UPDATE OF content_hash",
        "documents",
        Some(world.file(id)),
        Sabotage::FolderReadOnly,
    );
    let message = failure(world.save(id, &base, NEW));
    let as_root = read_only_means_nothing(&folder);
    set_mode(&folder, 0o755);
    if as_root {
        return; // the undo could write after all
    }
    assert!(
        message.contains("Your new text is in the vault"),
        "{message}"
    );
    says_nothing_of_the_text(&message);
    assert_eq!(world.rows(id), rows);
    assert_eq!(world.finds("walrus"), [id], "search has the old text");
    stop_failing(&world);

    assert!(changed(world.save(id, &base, NEW)), "the same base, again");
    assert_eq!(world.finds("pelican"), [id]);
    assert!(world.finds("walrus").is_empty());
}

/// PM is killed between writing the file and committing the rows. The file is the real one of that
/// moment, taken from inside a save's transaction; the rows are what it had not yet replaced.
#[test]
fn a_crash_between_the_file_and_the_commit_heals() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        file_into(&world.state, id, "Atlas", &[], &["urgent"], "high");
        let path = world.vault_path(id);
        // A Rebuild that was interrupted after doing this document, and is still to be resumed.
        stamp_rebuild_pass(&world.conn(), id, "pass-a").unwrap();
        let seen = fail_at(
            &world,
            "UPDATE OF content_hash",
            "documents",
            Some(world.file(id)),
            Sabotage::Nothing,
        );
        failure(world.save(id, &world.base(id), NEW));
        stop_failing(&world);
        let mid_save = seen.lock().unwrap().clone().unwrap();
        let crash = || {
            std::fs::write(world.file(id), &mid_save).unwrap();
            assert_eq!(world.finds("walrus"), [id], "{vault}: the old index");
        };

        // The reader and the editor have the new text straight away.
        crash();
        assert_eq!(world.open(id).body.as_deref(), Some(NEW));

        // The resumed Rebuild doesn't take it for one it has done, and puts the index right.
        let stamp = stored_pass(&world.conn(), &path).unwrap().unwrap();
        assert_eq!(
            plan_rebuild_one(stamp.as_deref(), "pass-a"),
            RebuildPlan::Rebuild
        );
        assert_eq!(world.rebuild(&path, "pass-a").id, id);
        assert_eq!(world.finds("pelican"), [id]);
        assert!(world.finds("walrus").is_empty());
        let healed = world.rebuildable(id);
        // It is exactly what the save would have left: there is nothing left to save.
        assert!(!changed(world.save(id, &world.base(id), NEW)));

        // Without a Rebuild, saving the open document again heals it too.
        world.edit(id, OLD);
        crash();
        assert!(changed(world.save(id, &world.base(id), NEW)));
        assert_eq!(world.rebuildable(id), healed);
    }
}

// --- who may write, and when ----------------------------------------------------------------------

#[test]
fn nothing_is_written_while_a_rebuild_runs() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let was = (world.bytes(id), world.rows(id));
    {
        let _rebuild = world.state.claim_index(IndexHolder::Rebuild).unwrap();
        assert_eq!(
            refused(world.save(id, &base, NEW)),
            RefusedBecause::Rebuilding
        );
        assert_eq!(
            refused(world.try_create(&Engine::new(), "New", "", NEW, None)),
            RefusedBecause::Rebuilding
        );
        assert_eq!(world.open(id).body.as_deref(), Some(OLD), "reading is fine");
    }
    // One that starts while the text is being embedded is caught before the write.
    let state = world.state.clone();
    let engine = Engine::while_embedding(move || state.pretend_to_rebuild(true));
    assert_eq!(
        refused(world.save_by(&engine, id, &base, NEW)),
        RefusedBecause::Rebuilding
    );
    world.state.pretend_to_rebuild(false);
    assert_eq!((world.bytes(id), world.rows(id)), was);
    assert_eq!(world.count("documents"), 1);

    // The Documents list holds the same flag for a moment as it loads: waited for, not refused.
    let state = world.state.clone();
    let (held, is_held) = std::sync::mpsc::channel();
    let list = std::thread::spawn(move || {
        let _busy = state.claim_index(IndexHolder::VaultCheck).unwrap();
        held.send(()).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(150));
    });
    is_held.recv().unwrap();
    assert!(changed(world.save(id, &base, NEW)));
    list.join().unwrap();
    assert!(!world.state.rebuild_running(), "and the save let go of it");
}

/// Whoever has the index is named for what it is. A save that says "rebuilding" while the vault's key
/// changes sends somebody to look for a Rebuild that isn't there.
#[test]
fn a_save_turned_away_says_what_is_really_going_on() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    for (holder, words) in [
        (IndexHolder::Rebuild, "rebuilding the search index"),
        (IndexHolder::VaultChange, "changing your vault"),
    ] {
        let _held = world.state.claim_index(holder).unwrap();
        let DocumentWrite::Refused { because, message } = world.save(id, &base, NEW).unwrap()
        else {
            panic!("saved while {holder:?} had the index");
        };
        assert_eq!(because, RefusedBecause::Rebuilding);
        assert!(message.contains(words), "{holder:?}: {message}");
    }
    // And a save is named for what it is to everybody else, while it writes and no longer.
    let state = world.state.clone();
    assert!(state.index_holder().is_none());
    let seen: Arc<Mutex<Option<IndexHolder>>> = Arc::default();
    let out = seen.clone();
    world
        .conn()
        .create_scalar_function(
            "who_has_it",
            0,
            rusqlite::functions::FunctionFlags::SQLITE_UTF8,
            move |_| -> rusqlite::Result<i64> {
                *out.lock().unwrap() = state.index_holder();
                Ok(0)
            },
        )
        .unwrap();
    world
        .conn()
        .execute_batch(
            "CREATE TEMP TRIGGER look AFTER UPDATE OF content_hash ON main.documents \
             BEGIN SELECT who_has_it(); END;",
        )
        .unwrap();
    world.edit(id, NEW);
    assert_eq!(*seen.lock().unwrap(), Some(IndexHolder::Saving));
    assert!(world.state.index_holder().is_none());
    // The function holds the state, which holds the connection the function is on.
    world.conn().remove_function("who_has_it", 0).unwrap();
}

// --- while the vault changes key ------------------------------------------------------------------

const OTHER_KEY: &str = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";

/// Take the vault to another key, its files encrypted or not: what `migrate_vault` does in place, for a
/// vault being shared, made private or given a new passphrase.
fn change_key(
    state: &AppState,
    data_dir: &Path,
    (old, new): (&str, &str),
    encrypt: bool,
) -> Result<()> {
    use crate::vault::{self, MarkdownEncryption};
    let (root, _) = state.rules_io()?;
    let resolved = vault::resolve_layout(&root, None);
    let before = vault::load_meta(&root)?.unwrap();
    let mut after = before.clone();
    after.markdown.encryption = if encrypt {
        MarkdownEncryption::XChaCha20Poly1305
    } else {
        MarkdownEncryption::None
    };
    let claim = vault::migrate::claim_vault_change(state)?;
    vault::migrate::change_in_place(
        claim,
        data_dir,
        &resolved,
        None,
        (&before, &old.into()),
        (&after, &new.into()),
    )
    .map(drop)
}

/// Sends once, when the next vault file is converted: its rows are being changed and nothing is
/// committed yet.
fn when_files_are_converted(world: &World) -> std::sync::mpsc::Receiver<()> {
    let (tell, told) = std::sync::mpsc::channel();
    let conn = world.conn();
    conn.create_scalar_function(
        "converting",
        0,
        rusqlite::functions::FunctionFlags::SQLITE_UTF8,
        move |_| -> rusqlite::Result<i64> {
            let _ = tell.send(());
            Ok(0)
        },
    )
    .unwrap();
    conn.execute_batch(
        "DROP TRIGGER IF EXISTS temp.converting;
         CREATE TEMP TRIGGER converting AFTER UPDATE OF vault_path ON main.documents
         BEGIN SELECT converting(); END;",
    )
    .unwrap();
    told
}

/// The file is in the form the vault is in now, and says `text`.
fn holds(world: &World, id: i64, text: &str, encrypted: bool) {
    let bytes = world.bytes(id);
    assert_eq!(crate::vault::crypto::is_encrypted(&bytes), encrypted);
    assert_eq!(world.body(id).trim_end(), text);
}

/// There and back: `(the keys, whether the files are encrypted afterwards)`.
const CHANGES: [((&str, &str), bool); 2] = [((KEY, OTHER_KEY), true), ((OTHER_KEY, KEY), false)];

/// A save ready to write while the files are being converted waits, and is written under the new key. Under
/// the old one nothing could read it again, with "Saved" already said.
#[test]
fn a_save_during_a_key_change_is_written_under_the_new_key() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    for (n, (keys, encrypted)) in CHANGES.into_iter().enumerate() {
        let converting = when_files_are_converted(&world);
        let (state, data_dir) = (world.state.clone(), world.dir.path().join("data"));
        let change: Arc<Mutex<Option<std::thread::JoinHandle<()>>>> = Arc::default();
        let started = change.clone();
        let engine = Engine::while_embedding(move || {
            *started.lock().unwrap() = Some(std::thread::spawn(move || {
                change_key(&state, &data_dir, keys, encrypted).unwrap();
            }));
            converting.recv().unwrap();
        });
        let text = format!("{NEW}\n\nTake {n}.");
        assert!(changed(world.save_by(&engine, id, &world.base(id), &text)));
        change.lock().unwrap().take().unwrap().join().unwrap();
        holds(&world, id, &text, encrypted);

        // And a new document afterwards.
        let made = world.create("New", "", &text, None);
        holds(&world, made.id, &text, encrypted);
    }
}

/// Filing a document writes its file too, and asks for the DB guard and nothing else.
#[test]
fn a_filing_during_a_key_change_is_written_under_the_new_key() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    for ((keys, encrypted), project) in CHANGES.into_iter().zip(["Atlas", "Sales"]) {
        let converting = when_files_are_converted(&world);
        let state = world.state.clone();
        let filing = std::thread::spawn(move || {
            converting.recv().unwrap();
            // The first moment the guard is free. Looked for, not waited for: a thread the lock has to
            // wake can sleep through a gap this short.
            loop {
                if let Ok(_guard) = state.db.try_lock() {
                    let (_, cipher) = state.markdown_io_to_read().unwrap();
                    assert_eq!(cipher.encryption_on(), encrypted, "the ciphers of before");
                    break;
                }
                std::hint::spin_loop();
            }
            file_into(&state, id, project, &[], &["urgent"], "high");
        });
        let data_dir = world.dir.path().join("data");
        change_key(&world.state, &data_dir, keys, encrypted).unwrap();
        filing.join().expect("it could read the file it files");
        holds(&world, id, OLD, encrypted);
        assert_eq!(world.header(id)["project"], project);
    }
}

/// Asked for the vault in the moment before the change, or asleep while somebody took it: nothing is
/// changed in a vault that is another PM's to write.
#[test]
fn a_key_change_does_not_start_in_a_vault_somebody_else_has() {
    use crate::vault::lock;
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let (root, _) = world.state.rules_io().unwrap();
    let data_dir = world.dir.path().join("data");
    crate::lock_session::engage_for_tests(&world.state, &root);
    lock::acquire(&root, "another-instance", "Ramit").unwrap();
    let e = change_key(&world.state, &data_dir, (KEY, OTHER_KEY), true).unwrap_err();
    assert!(e.to_string().contains("Someone else has"), "{e}");
    assert!(!crate::vault::migrate::backup_dir(&data_dir).exists());
    holds(&world, id, OLD, false);
    assert!(world.state.index_holder().is_none(), "and nothing is owed");

    // Another shared vault that somebody has is no reason to leave this one as it is.
    let elsewhere = tempfile::tempdir().unwrap();
    crate::lock_session::engage_for_tests(&world.state, elsewhere.path());
    change_key(&world.state, &data_dir, (KEY, OTHER_KEY), true).unwrap();
    holds(&world, id, OLD, true);
}

/// A key change that stops half-way is undone at the next launch, from the copy it made first. What was
/// saved in between would be undone with it, so nothing is saved until then.
#[test]
fn nothing_is_saved_into_a_vault_that_is_about_to_be_put_back() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let data_dir = world.dir.path().join("data");
    // One that stops before anything is at stake (the copy can't be made) leaves the vault as it was, and
    // open for business.
    let copy = crate::vault::migrate::backup_dir(&data_dir);
    let (root, _) = world.state.rules_io().unwrap();
    let not_a_file = root.join(crate::vault::access::ACCESS_FILENAME);
    std::fs::create_dir(&not_a_file).unwrap();
    change_key(&world.state, &data_dir, (KEY, OTHER_KEY), true).unwrap_err();
    assert!(!copy.exists() && world.state.index_holder().is_none());
    assert!(changed(world.save(id, &base, NEW)));
    std::fs::remove_dir(&not_a_file).unwrap();

    fail_at(
        &world,
        "UPDATE OF vault_path",
        "documents",
        None,
        Sabotage::Nothing,
    );
    change_key(&world.state, &data_dir, (KEY, OTHER_KEY), true).unwrap_err();
    stop_failing(&world);
    assert!(copy.join(crate::vault::DB_FILENAME).exists());
    for done in [
        world.save(id, "whatever", OLD),
        world.try_create(&Engine::new(), "New", "", NEW, None),
    ] {
        let DocumentWrite::Refused { message, .. } = done.unwrap() else {
            panic!("saved into a vault about to be put back");
        };
        assert!(message.contains("Restart PM"), "{message}");
    }
    assert_eq!(world.count("documents"), 1);
}

#[test]
fn nothing_is_written_to_a_shared_vault_somebody_else_has() {
    use crate::vault::lock;
    let world = World::encrypted();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let was = (world.bytes(id), world.rows(id));
    let (root, _) = world.state.rules_io().unwrap();
    let mine = world.state.instance_id.clone();
    crate::lock_session::engage_for_tests(&world.state, &root);
    let turned_down = |what: &str| {
        assert_eq!(
            refused(world.save(id, &base, NEW)),
            RefusedBecause::AnotherWriter,
            "{what}"
        );
        assert_eq!(
            refused(create_document(&world.state, "New", "", NEW, None)),
            RefusedBecause::AnotherWriter,
            "{what}"
        );
    };
    turned_down("the lock file has just been released");
    lock::acquire(&root, "another-instance", "Ramit").unwrap();
    turned_down("another profile took it while this one slept");

    // Taken while the text was being embedded.
    lock::acquire(&root, &mine, "Me").unwrap();
    let theirs = root.clone();
    let engine = Engine::while_embedding(move || {
        lock::acquire(&theirs, "another-instance", "Ramit").unwrap();
    });
    assert_eq!(
        refused(world.save_by(&engine, id, &base, NEW)),
        RefusedBecause::AnotherWriter
    );
    assert_eq!((world.bytes(id), world.rows(id)), was);
    assert_eq!(world.count("documents"), 1);

    lock::acquire(&root, &mine, "Me").unwrap();
    assert!(changed(world.save(id, &base, NEW)));
}

/// A store swapped in while the text was being embedded may have another document under the same number.
#[test]
fn nothing_is_written_to_a_vault_opened_since() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let state = world.state.clone();
    let engine = Engine::while_embedding(move || {
        let conn = state.take_conn().unwrap();
        *state.db.lock().unwrap() = conn;
    });
    let message = failure(world.save_by(&engine, id, &base, NEW));
    assert!(message.contains("nothing was saved"), "{message}");
    assert_eq!(world.body(id).trim_end(), OLD);
}

#[test]
fn a_write_never_sets_the_document_engine_up() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    // The app's own way in, over a state whose engine has never been installed.
    assert_eq!(
        refused(save_document_text(&world.state, id, &base, NEW, None)),
        RefusedBecause::EngineNotReady
    );
    assert_eq!(
        refused(create_document(&world.state, "New", "", NEW, None)),
        RefusedBecause::EngineNotReady
    );
    assert_eq!(world.body(id).trim_end(), OLD);
}

#[test]
fn a_text_past_the_cap_is_refused_and_one_at_it_is_not() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    let base = world.base(id);
    let line = "walrus and pelican\n";
    let most = line.repeat(MAX_TEXT_BYTES / line.len());
    let past = format!("{most}{line}");
    assert_eq!(
        refused(world.save(id, &base, &past)),
        RefusedBecause::TooLong
    );
    assert_eq!(
        refused(world.try_create(&Engine::new(), "", "", &past, None)),
        RefusedBecause::TooLong
    );
    assert!(changed(world.save(id, &base, &most)));
}

#[test]
fn only_a_document_edited_in_place_is_saved_over() {
    let world = World::plain();
    let id = world.import("Report", "pdf", OLD);
    let open = world.open(id);
    assert_eq!(open.policy.mode, EditMode::CopyOnly);
    assert_eq!(open.body.as_deref(), Some(OLD), "it opens, for Save as");
    let bytes = world.bytes(id);
    let done = world.save(id, &world.base(id), NEW).unwrap();
    let DocumentWrite::Refused { because, message } = done else {
        panic!("saved over an extraction");
    };
    assert_eq!(because, RefusedBecause::NotEditable);
    assert_eq!(message, open.policy.reason);
    assert_eq!(world.bytes(id), bytes);
}

// --- new documents --------------------------------------------------------------------------------

#[test]
fn a_new_document_with_no_project_waits_in_review() {
    for (vault, world) in World::both() {
        for project in ["", "   ", "Unsorted", "unsorted"] {
            let made = world.create("Notes", project, NEW, None);
            assert_eq!(made.project, "Unsorted", "{vault}");
            assert!(!made.reviewed);
            assert_eq!(made.source_type, "vault");
            assert_eq!(made.ext.as_deref(), Some("md"));
            let uuid = made.source_id.as_deref().unwrap();
            let uuid = uuid.strip_prefix("doc:").unwrap();
            assert!(uuid::Uuid::parse_str(uuid).is_ok());
            // A name every system takes, wherever the vault is carried.
            let (_, cipher) = world.state.markdown_io_to_read().unwrap();
            assert_eq!(
                world.vault_path(made.id),
                cipher.on_disk_name(&format!("doc-{uuid}.md"))
            );
            assert!(world.file(made.id).exists());
        }
        assert_eq!(review_queue_count(&world.conn()).unwrap(), 4);
        assert_eq!(world.finds("pelican").len(), 4, "four with the same text");
        assert_eq!(world.count("entities"), 1, "no second Unsorted");
    }
}

#[test]
fn a_new_document_in_a_project_is_filed_there_for_good() {
    let world = World::plain();
    let made = world.create("Notes", " Atlas ", NEW, None);
    assert_eq!(made.project, "Atlas");
    assert!(made.reviewed, "the person chose where it goes");
    assert!(made.tags.is_empty() && made.importance.is_none());
    assert_eq!(world.count("project_activity"), 1);
    // The next open reads the projects back from the rules file, so a new one has to be in it.
    world.state.reconcile_entity_rules();
    let conn = world.conn();
    let entity = crate::entities::resolve_project(&conn, "Atlas", false).unwrap();
    assert!(entity.is_some());
    let filed_under: Option<i64> = conn
        .query_row(
            "SELECT entity_id FROM documents WHERE id = ?1",
            [made.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(filed_under, entity);
    // They typed it themselves, so it is not a project PM guessed at.
    let confirmed: bool = conn
        .query_row(
            "SELECT user_confirmed FROM entities WHERE id = ?1",
            [entity],
            |r| r.get(0),
        )
        .unwrap();
    assert!(confirmed);
}

#[test]
fn a_project_typed_in_another_casing_is_the_same_project() {
    let world = World::plain();
    world.create("Notes", "École Atlas", NEW, None);
    let entities = world.count("entities");
    let made = world.create("More", "école ATLAS", OLD, None);
    assert_eq!(made.project, "École Atlas");
    assert_eq!(world.header(made.id)["project"], "École Atlas");
    assert_eq!(world.count("entities"), entities, "no second project");
}

/// A save can give the document another title: its row, its header, and the search index, which holds the
/// title with each part of the text. A Rebuild reads the same back.
#[test]
fn a_save_can_rename() {
    for (vault, world) in World::both() {
        let made = world.create("Plan", "Atlas", OLD, None);
        assert_eq!(made.byte_size, Some(OLD.len() as i64));
        let rename = |text: &str, title: &str| {
            let base = world.base(made.id);
            let engine = Engine::new();
            answer(save_with(
                &world.state,
                &engine,
                made.id,
                &base,
                text,
                Some(title),
            ))
        };
        let renamed = saved(rename(OLD, " A \"new\"\nplan "));
        assert_eq!(renamed.title, "A \"new\" plan", "{vault}");
        assert_eq!(world.header(made.id)["title"], "A \"new\" plan");
        assert_eq!(world.body(made.id).trim_end(), OLD);
        assert!(renamed.last_activity >= made.last_activity);
        // Its own title again, or none, is no change.
        assert!(!changed(rename(OLD, "A \"new\" plan")));
        assert!(!changed(rename(OLD, "  ")));
        assert_eq!(
            refused(rename(OLD, &"x".repeat(MAX_TITLE_CHARS + 1))),
            RefusedBecause::TitleTooLong
        );
        let both = saved(rename(NEW, "Third"));
        assert_eq!(
            (both.title.as_str(), both.byte_size),
            ("Third", Some(NEW.len() as i64))
        );
        let before = world.rebuildable(made.id);
        world.rebuild(&world.vault_path(made.id), "pass-1");
        assert_eq!(world.rebuildable(made.id), before, "{vault}");
    }
}

#[test]
fn a_project_name_has_a_cap_as_a_title_has() {
    let world = World::plain();
    let most = "é".repeat(MAX_PROJECT_CHARS);
    assert_eq!(world.create("Notes", &most, NEW, None).project, most);
    let past = "x".repeat(MAX_PROJECT_CHARS + 1);
    assert_eq!(
        refused(world.try_create(&Engine::new(), "Notes", &past, NEW, None)),
        RefusedBecause::ProjectTooLong
    );
    assert_eq!(world.count("documents"), 1);
}

#[test]
fn another_name_for_a_project_files_under_its_real_one() {
    let world = World::plain();
    {
        let conn = world.conn();
        let id = crate::entities::resolve_project(&conn, "Atlas", true).unwrap();
        crate::entities::add_alias(&conn, id.unwrap(), "The Atlas job").unwrap();
    }
    let made = world.create("Notes", "The Atlas job", NEW, None);
    assert_eq!(made.project, "Atlas");
    assert_eq!(world.header(made.id)["project"], "Atlas");
}

#[test]
fn a_copy_takes_the_tags_and_importance_and_is_not_called_a_duplicate() {
    for (vault, world) in World::both() {
        // Long before its first heading: the check has nothing to say about a short opening.
        let long = format!(
            "{}\n\n{OLD}",
            "And some more to say about it. ".repeat(12).trim()
        );
        let original = world.import("Plan", "pdf", &long);
        file_into(
            &world.state,
            original,
            "Atlas",
            &["Sales"],
            &["urgent", "bird, large"],
            "high",
        );
        let was = (world.bytes(original), world.rows(original));
        let copy = world.create("Plan, mine", "", &long, Some(original));
        assert_eq!(copy.tags, ["urgent", "bird, large"]);
        assert_eq!(copy.importance.as_deref(), Some("high"));
        assert_eq!(copy.project, "Unsorted");
        assert!(copy.linked_projects.is_empty());
        assert_eq!(world.header(copy.id)["importance"], "high");
        assert_eq!(
            (world.bytes(original), world.rows(original)),
            was,
            "{vault}: the original is as it was"
        );

        let report = crate::duplicates::scan(&world.conn(), None).unwrap();
        assert!(report.pairs.is_empty(), "{vault}");
        assert_eq!(report.dismissed, 1, "{vault}: it is a pair, and a kept one");
        // And the copy is its own document from here on.
        world.edit(copy.id, NEW);
        assert_eq!(world.finds("walrus"), [original]);
        assert_eq!(world.finds("pelican"), [copy.id]);
    }
}

/// Archiving is held as an importance, so copying the importance would put the new document away the
/// moment it was made.
#[test]
fn a_copy_of_an_archived_document_is_live() {
    for (vault, world) in World::both() {
        let original = world.import("Plan", "md", OLD);
        let tags = ["urgent"];
        file_into(&world.state, original, "Atlas", &[], &tags, "archive");
        for project in ["", "Atlas"] {
            let copy = world.create("Mine", project, NEW, Some(original));
            assert_eq!(copy.importance, None, "{vault}");
            assert_eq!(copy.tags, tags, "{vault}: the tags still come across");
            assert_eq!(world.header(copy.id)["importance"], "null");
            let path = world.vault_path(copy.id);
            assert_eq!(world.rebuild(&path, "pass-1").importance, None);
        }
        assert_eq!(world.header(original)["importance"], "archive");
    }
}

#[test]
fn a_copy_is_made_of_what_the_editor_opens_and_nothing_else() {
    let world = World::plain();
    world
        .conn()
        .execute(
            "INSERT INTO documents(id, vault_path, title, content_hash, source_type, source_id) \
             VALUES (70, 'chats/chat-1.md', 'Chat', 'h70', 'chat', 'chat:1')",
            [],
        )
        .unwrap();
    let copy = |of| world.try_create(&Engine::new(), "Mine", "", NEW, Some(of));
    assert_eq!(refused(copy(70)), RefusedBecause::NotEditable);
    assert_eq!(world.count("documents"), 1);

    // The original was deleted while it was open, or its file has gone: the text is kept all the same.
    // And the answer says which it was, so nobody is told an original that is gone is unchanged.
    let gone = |done: Result<DocumentWrite>| match done.unwrap() {
        DocumentWrite::Saved { original_gone, .. } => original_gone,
        DocumentWrite::Refused { because, .. } => panic!("refused, {because:?}"),
    };
    assert!(saved(copy(9999)).tags.is_empty());
    assert!(gone(copy(9999)));
    let id = world.import("Plan", "md", OLD);
    file_into(&world.state, id, "Atlas", &[], &["urgent"], "low");
    assert!(!gone(copy(id)));
    std::fs::remove_file(world.file(id)).unwrap();
    assert_eq!(saved(copy(id)).tags, ["urgent"]);
}

#[test]
fn a_new_document_always_has_a_title() {
    let world = World::plain();
    let titled = |title: &str, text: &str| world.create(title, "", text, None).title;
    assert_eq!(titled(" Mine\n too ", ""), "Mine  too");
    assert_eq!(titled("", "\n\n## The plan\n\nText"), "The plan");
    assert_eq!(titled(" ", "#\n\n  \n"), "Untitled document");
    // Its words, not how they look.
    let centred = "<div align=\"center\">\n\n# The <span style=\"color:#c5221f\">red</span> <u>plan</u>\n\n</div>";
    assert_eq!(titled("", centred), "The red plan");
    assert_eq!(
        titled("", "a <b> is no tag of ours"),
        "a <b> is no tag of ours"
    );
    assert_eq!(titled("", ""), "Untitled document");
    assert_eq!(titled("", &"x".repeat(500)).chars().count(), 81);
    let most = "é".repeat(MAX_TITLE_CHARS);
    assert_eq!(titled(&most, ""), most);
    let past = "x".repeat(MAX_TITLE_CHARS + 1);
    assert_eq!(
        refused(world.try_create(&Engine::new(), &past, "", "", None)),
        RefusedBecause::TitleTooLong
    );
}

#[test]
fn a_new_document_that_fails_leaves_nothing() {
    for (vault, world) in World::both() {
        let original = world.import("Plan", "md", OLD);
        world.state.sync_entity_rules();
        let (root, _) = world.state.rules_io().unwrap();
        let rules = crate::entities::rules_path(&root);
        let state_of_things = || {
            let counts = [
                "documents",
                "chunks",
                "entities",
                "duplicate_dismissals",
                "project_activity",
                "tags",
            ]
            .map(|table| world.count(table));
            (counts, world.vault_files(), std::fs::read(&rules).unwrap())
        };
        let was = state_of_things();
        let make = |engine: &Engine| {
            let done = world.try_create(engine, "New", "Brand new", NEW, Some(original));
            let message = failure(done);
            says_nothing_of_the_text(&message);
            message
        };
        make(&Engine::failing());
        assert_eq!(state_of_things(), was, "{vault}: the engine");
        for table in ["documents", "chunks", "duplicate_dismissals"] {
            fail_at(&world, "INSERT", table, None, Sabotage::Nothing);
            let message = make(&Engine::new());
            assert!(message.contains("nothing was saved"), "{table}: {message}");
            assert_eq!(state_of_things(), was, "{vault}: {table}");
            stop_failing(&world);
        }
        fail_the_commit(&world, "INSERT", "documents");
        make(&Engine::new());
        assert_eq!(state_of_things(), was, "{vault}: the commit");
    }
}

// --- an import after an edit ----------------------------------------------------------------------

/// The trap an edit opens: the document keeps the file name its first text gave it, so adding the
/// original file again asks for that very name.
#[test]
fn adding_the_original_file_again_never_lands_on_the_edited_document() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let edited = world.file(id);
        world.edit(id, NEW);
        let bytes = world.bytes(id);

        let again = world.import("Plan", "md", OLD);
        let second = world.file(again);
        assert_ne!(second, edited, "{vault}");
        assert_eq!(world.bytes(id), bytes, "{vault}: the edit is untouched");
        assert_eq!(world.finds("pelican"), [id]);
        assert_eq!(world.finds("walrus"), [again]);

        // With its row lost, the edited file is still nobody else's to write.
        delete_document(&world.conn(), id).unwrap();
        delete_document(&world.conn(), again).unwrap();
        std::fs::remove_file(&second).unwrap();
        let third = world.import("Plan", "md", OLD);
        assert_ne!(world.file(third), edited, "{vault}");
        assert_eq!(std::fs::read(&edited).unwrap(), bytes, "{vault}");
    }
}

/// An import that died before its row leaves its own file, which the next try takes over as it always
/// did: one file, not one more on every try.
#[test]
fn an_imports_own_leftover_is_still_replaced() {
    for (vault, world) in World::both() {
        let id = world.import("Plan", "md", OLD);
        let first = world.vault_path(id);
        delete_document(&world.conn(), id).unwrap();
        let again = world.import("Plan", "md", OLD);
        assert_eq!(world.vault_path(again), first, "{vault}");
        assert_eq!(world.vault_files().len(), 1, "{vault}");
    }
}

// --- the header -----------------------------------------------------------------------------------

#[test]
fn the_header_keeps_every_line_but_its_hash() {
    let raw = "---\ntitle: \"T\"\n content_hash : old\nodd line\ncontent_hash: older\nx: 1\n---\n\nBody\n\n\n";
    assert_eq!(
        with_new_text(raw, &[("content_hash", "new")], "---\nText").unwrap(),
        "---\ntitle: \"T\"\ncontent_hash: new\nodd line\nx: 1\n---\n\n---\nText\n"
    );
    // One that never had a line gets it.
    let set = [("content_hash", "new"), ("last_activity", "today")];
    assert_eq!(
        with_new_text(
            "---\nlast_activity: then\ntitle: T\n---\n\nBody\n",
            &set,
            ""
        )
        .unwrap(),
        "---\nlast_activity: today\ntitle: T\ncontent_hash: new\n---\n\n\n"
    );
    assert!(with_new_text("no header", &set, "Text").is_none());
}

mod versions;
mod written_by;

/// A document that was somewhere else before brings its name and its dates, waits under To review, and is
/// nobody's words PM could vouch for.
#[test]
fn a_document_that_arrives_keeps_its_name_and_its_dates() {
    let at = |s: &str| {
        let at = chrono::DateTime::parse_from_rfc3339(s).unwrap();
        Some(at.with_timezone(&chrono::Utc))
    };
    for (vault, world) in World::both() {
        let uuid = uuid::Uuid::from_u128(7);
        let arrival = Arrival {
            uuid,
            title: "Boat list",
            text: OLD,
            created_at: at("2021-03-04T05:06:07.000Z"),
            last_activity: at("2022-08-09T10:11:12.000Z"),
        };
        let arrived = || answer(create_arrived_with(&world.state, &Engine::new(), &arrival));
        let document = saved(arrived());
        let id = document.id;
        assert_eq!(
            document.source_id,
            Some(written_source_id(&uuid)),
            "{vault}"
        );
        assert!(world
            .vault_path(id)
            .starts_with(&link_to_written(&uuid)[2..]));
        assert!(!document.reviewed, "{vault}");
        assert_eq!(
            WrittenBy::of(&world.conn(), id).unwrap(),
            WrittenBy::NotKnown
        );
        let dates = || {
            let document = load_document(&world.conn(), id).unwrap();
            (
                document.created_at.unwrap(),
                document.last_activity.unwrap(),
            )
        };
        let (made, worked) = ("2021-03-04T05:06:07.000Z", "2022-08-09T10:11:12.000Z");
        assert_eq!(dates(), (made.into(), worked.into()), "{vault}");

        // A link in it leads somewhere else now: nobody worked on it.
        let save = |text: &str, when| {
            let at = Some(Changed(when));
            let base = world.base(id);
            answer(save_as_of(
                &world.state,
                &Engine::new(),
                id,
                &base,
                text,
                None,
                at,
            ))
        };
        assert!(changed(save(NEW, None)));
        assert_eq!(dates(), (made.into(), worked.into()), "{vault}");
        // It was changed where it comes from.
        let later = "2023-01-02T03:04:05.000Z";
        assert!(changed(save(OLD, Some(later.into()))));
        assert_eq!(dates(), (made.into(), later.into()), "{vault}");
        assert_eq!(world.header(id)["last_activity"], later);
        let path = world.vault_path(id);
        world.rebuild(&path, "pass-1");
        assert_eq!(dates(), (made.into(), later.into()), "{vault}: rebuilt");

        // The same name again makes no second one.
        failure(arrived());
        assert_eq!(world.count("documents"), 1, "{vault}");
    }
}
