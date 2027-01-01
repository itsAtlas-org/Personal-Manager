// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The vault's key and place change while something is being written to it: whatever comes first, every
//! file can be read afterwards and is where its row says (INVARIANTS I-43). Over a real store and a real
//! vault folder; only the document engine is a script ([`SidecarManager::answer_with`]).
//!
//! [`SidecarManager::answer_with`]: crate::sidecar::SidecarManager::answer_with

use std::cell::Cell;
use std::collections::{BTreeSet, HashMap};
use std::rc::Rc;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::backup::{pack, strip, BackupPhase};
use crate::error::VaultFaultCode;
use crate::notes::{Arrival, Namespace};
use crate::vault::{self, migrate, MarkdownEncryption};
use crate::{chat, chat_index, commands, IndexHolder};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const OTHER_KEY: &str = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";

type Hook = Box<dyn FnOnce() + Send>;

struct World {
    state: Arc<AppState>,
    /// Runs once, in the middle of the next embedding.
    during: Arc<Mutex<Option<Hook>>>,
    // After the state, so the store is closed before its folder goes.
    dir: tempfile::TempDir,
}

/// What happens to the vault.
#[derive(Clone, Copy, Debug)]
enum Change {
    /// A new key, and files that were plain are encrypted, which renames them.
    Key,
    /// Another folder, under the same key.
    Place,
    /// The files of a private vault are encrypted, or no longer are, under the same key.
    Files,
    /// "Clean up now": a new key and a store written anew, its files as they were.
    CleanUp,
}

const CHANGES: [Change; 4] = [Change::Key, Change::Place, Change::Files, Change::CleanUp];

impl World {
    /// A vault with one document in it.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(AppState::for_tests(dir.path(), KEY));
        std::fs::create_dir_all(state.markdown_io_to_read().unwrap().0).unwrap();
        // The store in the vault's own folder, where a move looks for it.
        let store = state.rules_io().unwrap().0.join(vault::DB_FILENAME);
        *state.db.lock().unwrap() = Some(crate::db::open(&store, KEY).unwrap());
        let during: Arc<Mutex<Option<Hook>>> = Arc::default();
        let hook = during.clone();
        state.sidecar.answer_with(move |method, params| {
            let texts = || params["texts"].as_array().unwrap().iter();
            match method {
                "convert" => json!({ "markdown": "The walrus meets on Monday.", "title": "" }),
                "analyze_image" => json!({ "ocr_text": "", "width": 4, "height": 4 }),
                "analyze_spreadsheet" => json!({ "sheets": [{
                    "name": "Budget", "headers": ["Item"], "row_count": 1, "rows": [["Fish"]],
                }] }),
                "count_tokens" => json!({
                    "counts": texts().map(|t| t.as_str().unwrap().len() / 4 + 1).collect::<Vec<_>>(),
                }),
                "embed" => {
                    let hook = hook.lock().unwrap().take();
                    if let Some(hook) = hook {
                        hook();
                    }
                    let vector = vec![0.5; registry::active_embedder().dimension];
                    json!({ "vectors": texts().map(|_| &vector).collect::<Vec<_>>() })
                }
                _ => json!({}),
            }
        });
        let world = Self { state, during, dir };
        note(&world.state, "first", "It was here before.").unwrap();
        world
    }

    fn data_dir(&self) -> PathBuf {
        self.dir.path().join("data")
    }

    /// The change starts in the middle of the next embedding. Without anything to stop it it would be
    /// over in a moment, so it gets that long before the embedding goes on.
    fn change_during_the_next_embedding(&self, change: Change) -> Changing {
        let (state, data_dir) = (self.state.clone(), self.data_dir());
        let running: Changing = Arc::default();
        let started = running.clone();
        *self.during.lock().unwrap() = Some(Box::new(move || {
            let change = std::thread::spawn(move || apply(&state, &data_dir, change));
            let until = Instant::now() + Duration::from_millis(400);
            while !change.is_finished() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
            *started.lock().unwrap() = Some(change);
        }));
        running
    }

    /// A key change stops in the middle, its files half-converted, until it is told to `go_on`. It then
    /// finishes, or fails when told so.
    fn stop_half_way(&self) -> (Receiver<()>, Sender<bool>) {
        let ((tell, half_way), (go_on, wait)) = (channel(), channel::<bool>());
        let conn = self.state.conn().unwrap();
        conn.create_scalar_function(
            "half_way",
            0,
            rusqlite::functions::FunctionFlags::SQLITE_UTF8,
            move |_| {
                let _ = tell.send(());
                match wait.recv() {
                    Ok(false) => Err(rusqlite::Error::InvalidQuery),
                    _ => Ok(0),
                }
            },
        )
        .unwrap();
        conn.execute_batch(
            "CREATE TEMP TRIGGER half_way AFTER UPDATE OF vault_path ON main.documents \
             BEGIN SELECT half_way(); END;",
        )
        .unwrap();
        (half_way, go_on)
    }

    fn one<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        let conn = self.state.conn().unwrap();
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Every file a row names is in the vault's folder and opens, and there is no other file.
    fn is_whole(&self) {
        let (folder, cipher) = self.state.markdown_io_to_read().unwrap();
        let named = files_named_in(&self.state.conn().unwrap());
        for path in &named {
            let bytes = std::fs::read(folder.join(path)).unwrap_or_else(|e| panic!("{path}: {e}"));
            assert_eq!(
                vault::crypto::is_encrypted(&bytes),
                cipher.encryption_on(),
                "{path}"
            );
            cipher
                .read_bytes(&folder.join(path))
                .unwrap_or_else(|e| panic!("{path}: {e}"));
        }
        assert_eq!(files_there_in(&folder), named);
        // And nothing was written where the vault used to be.
        let old = self.dir.path().join("vault-root").join("vault");
        assert!(old == folder || !old.exists(), "{}", old.display());
    }

    fn header(&self, vault_path: &str) -> HashMap<String, String> {
        let (folder, cipher) = self.state.markdown_io_to_read().unwrap();
        let text = cipher.read(&folder.join(vault_path)).unwrap();
        parse_frontmatter(&text).unwrap().0
    }

    fn file(&self, name: &str) -> PathBuf {
        let path = self.dir.path().join(name);
        std::fs::write(&path, name).unwrap();
        path
    }

    /// A conversation with one exchange in it, not in the vault yet: its id and the reply's.
    fn exchange(&self, conversation: Option<i64>) -> (i64, i64) {
        let conn = self.state.conn().unwrap();
        let id = conversation.unwrap_or_else(|| {
            conn.execute("INSERT INTO conversations(title) VALUES ('Fish')", [])
                .unwrap();
            conn.last_insert_rowid()
        });
        conn.execute(
            "INSERT INTO messages(conversation_id, role, content) \
             VALUES (?1, 'user', ?2), (?1, 'assistant', ?3)",
            params![id, ASKED, ANSWERED],
        )
        .unwrap();
        (id, conn.last_insert_rowid())
    }

    /// The same, in the vault, and in the index when `indexed`.
    fn chat(&self, indexed: bool) -> i64 {
        let (id, turn) = self.exchange(None);
        record(&self.state, (id, turn)).unwrap();
        if indexed {
            chat_index::index_session(&self.state, id, false).unwrap();
        }
        id
    }

    fn transcript(&self) -> String {
        let (folder, cipher) = self.state.markdown_io_to_read().unwrap();
        let path: String = self.one("SELECT vault_path FROM chat_sessions");
        cipher.read(&folder.join(path)).unwrap()
    }
}

/// Every file of the vault a row of its store names.
fn files_named_in(store: &Connection) -> BTreeSet<String> {
    let mut named = BTreeSet::new();
    for table in ["documents", "chat_sessions", "photos"] {
        let mut stmt = store
            .prepare(&format!(
                "SELECT vault_path FROM {table} WHERE vault_path IS NOT NULL"
            ))
            .unwrap();
        let paths = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
        named.extend(paths.map(|path| path.unwrap()));
    }
    named
}

/// Every document, chat and saved photo in the vault's folder of files.
fn files_there_in(folder: &Path) -> BTreeSet<String> {
    let (texts, _) = walk_vault_markdown(folder).unwrap();
    let (photos, _) = walk_vault_photos(folder).unwrap();
    texts.into_iter().chain(photos).map(|f| f.rel).collect()
}

const ASKED: &str = "When does the walrus committee meet to talk about the budget?";
const ANSWERED: &str = "On Monday, after the pelicans have counted it.";

type Changing = Arc<Mutex<Option<JoinHandle<Result<()>>>>>;

fn finished(changing: Changing) {
    let change = changing.lock().unwrap().take().expect("it started");
    change.join().unwrap().unwrap();
}

/// What `migrate_vault` does for each kind of change, from its claim to the end.
fn apply(state: &AppState, data_dir: &Path, change: Change) -> Result<()> {
    let claim = migrate::claim_vault_change(state)?;
    apply_under(claim, data_dir, change).map(drop)
}

fn apply_under<'a>(
    claim: crate::IndexClaim<'a>,
    data_dir: &Path,
    change: Change,
) -> Result<crate::IndexClaim<'a>> {
    let (root, _) = claim.state.rules_io()?;
    let before = vault::load_meta(&root)?.unwrap();
    match change {
        Change::Key => {
            let mut after = before.clone();
            after.markdown.encryption = MarkdownEncryption::XChaCha20Poly1305;
            migrate::change_in_place(
                claim,
                data_dir,
                &vault::resolve_layout(&root, None),
                None,
                (&before, &KEY.into()),
                (&after, &OTHER_KEY.into()),
                false,
            )
        }
        Change::Files => {
            let mut after = before.clone();
            after.meta_mac = None;
            after.markdown.encryption = match before.markdown.encryption {
                MarkdownEncryption::None => MarkdownEncryption::XChaCha20Poly1305,
                MarkdownEncryption::XChaCha20Poly1305 => MarkdownEncryption::None,
            };
            migrate::change_in_place(
                claim,
                data_dir,
                &vault::resolve_layout(&root, None),
                None,
                (&before, &KEY.into()),
                (&after, &KEY.into()),
                false,
            )
        }
        Change::CleanUp => {
            let mut after = before.clone();
            after.meta_mac = None;
            migrate::change_in_place(
                claim,
                data_dir,
                &vault::resolve_layout(&root, None),
                None,
                (&before, &KEY.into()),
                (&after, &OTHER_KEY.into()),
                true,
            )
        }
        Change::Place => {
            let to = data_dir.join("moved");
            let key = KEY.into();
            migrate::relocate(
                claim.state,
                data_dir,
                &root,
                &to,
                &before,
                &key,
                false,
                &|| {},
            )?;
            Ok(claim)
        }
    }
}

/// `notes::save_as`, from where it has the engine.
fn note(state: &AppState, key: &str, text: &str) -> Result<Document> {
    let hold = state.hold_vault(HeldFor::AMoment)?;
    let gateway = gateway(state);
    let (whose, arrival) = (Namespace::Legacy, Arrival::Review);
    ingest_note_document(&hold, &gateway, &whose, arrival, key, "Note", text)
}

fn gateway(state: &AppState) -> ModelGateway<'_> {
    let conn = state.conn().unwrap();
    state.gateway_for_write(&conn).unwrap()
}

fn record(state: &AppState, (conversation, turn): (i64, i64)) -> Result<()> {
    chat::record_turn_pair(state, conversation, ASKED, ANSWERED, turn)
}

/// `run`, for one file.
fn import(state: &AppState, path: &Path) -> Result<Document> {
    let gateway = gateway(state);
    let hold = state.hold_vault(HeldFor::Import)?;
    let opts = IngestOpts {
        copy_photos_to_vault: true,
    };
    match ingest_one(&hold, &gateway, path, opts)? {
        Outcome::Indexed { document, warning } => {
            assert_eq!(warning, None);
            Ok(document)
        }
        Outcome::Skipped(why) => panic!("skipped: {why}"),
    }
}

/// `run` for each of `these` and each kind of change, every one of them tried before the test fails.
///
/// The kinds go side by side: most of the time goes to PM's own flushes and to deriving a backup's key. Each
/// has a vault of its own, and what a test sets for a moment (`EACH_MOMENT`) is kept by thread.
fn with_every_change<T: Copy + std::fmt::Debug + Sync>(
    these: &[T],
    run: impl Fn(T, Change) + Sync,
) {
    let run = &run;
    let went_wrong: Vec<_> = std::thread::scope(|scope| {
        let kinds = CHANGES.map(|change| {
            scope.spawn(move || {
                let failed = |this: &&T| {
                    let one = std::panic::AssertUnwindSafe(|| run(**this, change));
                    std::panic::catch_unwind(one).is_err()
                };
                let failed: Vec<_> = these.iter().filter(failed).collect();
                failed
                    .into_iter()
                    .map(|this| format!("{this:?} {change:?}"))
                    .collect::<Vec<_>>()
            })
        });
        kinds
            .into_iter()
            .flat_map(|kind| kind.join().unwrap())
            .collect()
    });
    assert!(went_wrong.is_empty(), "{went_wrong:?}");
}

// --- a change that starts while something is being written ----------------------------------------

#[test]
fn an_import_is_finished_before_the_vault_changes() {
    with_every_change(&["plan.txt", "walrus.png", "budget.csv"], |name, change| {
        let world = World::new();
        let changing = world.change_during_the_next_embedding(change);
        import(&world.state, &world.file(name)).unwrap();
        finished(changing);
        world.is_whole();
        assert_eq!(world.one::<i64>("SELECT count(*) FROM documents"), 2);
        let photos: i64 = world.one("SELECT count(*) FROM photos WHERE saved_to_vault = 1");
        assert_eq!(photos, i64::from(name == "walrus.png"));
    });
}

#[test]
fn a_google_sheet_is_imported_before_the_vault_changes() {
    with_every_change(&[()], |(), change| {
        let world = World::new();
        let id = {
            let conn = world.state.conn().unwrap();
            conn.execute(
                "INSERT INTO documents(source_type, source_id, title, project, tags, vault_path, \
                     content_hash, stored_summary) \
                 VALUES ('index_only', 'gdrive:a:sheet', 'Budget', 'Unsorted', '[]', \
                     'idx://gdrive:a:sheet', 'h', 's')",
                [],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        let changing = world.change_during_the_next_embedding(change);
        let path = world.file("sheet.xlsx");
        {
            let gateway = gateway(&world.state);
            let hold = world.state.hold_vault(HeldFor::Import).unwrap();
            promote_spreadsheet(&hold, &gateway, id, &path, Some("xlsx")).unwrap();
        }
        finished(changing);
        world.is_whole();
    });
}

#[test]
fn a_note_is_saved_before_the_vault_changes() {
    with_every_change(&[()], |(), change| {
        let world = World::new();
        let changing = world.change_during_the_next_embedding(change);
        note(&world.state, "second", "The pelican meets on Friday.").unwrap();
        finished(changing);
        world.is_whole();
        // An edit of it takes the name it has now.
        note(&world.state, "second", "It meets on Sunday.").unwrap();
        world.is_whole();
        assert_eq!(world.one::<i64>("SELECT count(*) FROM documents"), 2);
    });
}

/// The door the app uses. On an interpreter that is a shell script.
#[cfg(unix)]
#[test]
fn a_note_saved_through_the_app_is_saved_before_the_vault_changes() {
    with_every_change(&[()], |(), change| {
        let world = World::new();
        world.state.sidecar.seem_installed();
        let changing = world.change_during_the_next_embedding(change);
        crate::notes::save(&world.state, &Namespace::Legacy, "second", "Note", "Fish.").unwrap();
        finished(changing);
        world.is_whole();
    });
}

/// "Save as note" under an answer (#1712). The mark comes from the note's id, which PM's page makes, and a
/// second save keeps it.
#[test]
fn a_saved_answer_says_that_an_ai_wrote_it() {
    use crate::written_by::WrittenBy;
    let world = World::new();
    let saved = note(&world.state, "chat-12", "Bread wants a day.").unwrap();
    assert_eq!(saved.written_by, WrittenBy::Ai);
    let again = note(&world.state, "chat-12", "Bread wants two days.").unwrap();
    assert_eq!((again.id, again.written_by), (saved.id, WrittenBy::Ai));
    // A note of the Pinboard: typed or pasted, nobody knows.
    let own = note(&world.state, "w-12", "Buy rye.").unwrap();
    assert_eq!(own.written_by, WrittenBy::NotKnown);
}

/// A chat's first turn is put in its file and its document made. A later one also changes what the file
/// says of its filing, after the document's rows are in.
#[test]
fn a_chat_is_indexed_before_the_vault_changes() {
    with_every_change(&["the first", "a later one"], |turn, change| {
        let world = World::new();
        let again = turn == "a later one";
        let id = world.chat(again);
        if again {
            let path: String = world.one("SELECT vault_path FROM chat_sessions");
            let (folder, cipher) = world.state.markdown_io_to_read().unwrap();
            chat::rewrite_chat_classification(&cipher, &folder.join(path), None, None, true)
                .unwrap();
            let conn = world.state.conn().unwrap();
            conn.execute("UPDATE documents SET reviewed = 1", [])
                .unwrap();
        }
        // One the vault file doesn't have, as after an append that failed.
        world.exchange(Some(id));
        let changing = world.change_during_the_next_embedding(change);
        chat_index::index_session(&world.state, id, false).unwrap();
        finished(changing);
        world.is_whole();
        assert_eq!(world.transcript().matches(ANSWERED).count(), 2);
        let path: String = world.one("SELECT vault_path FROM chat_sessions");
        assert_eq!(world.header(&path)["reviewed"], "false");
    });
}

// --- something that wants to write while the vault changes ----------------------------------------

/// The short writers, over a vault with a chat in it: each waits for the change, then writes under the
/// new key, by the new name, in the new place. None is refused, and none writes before.
#[test]
fn what_somebody_wrote_waits_for_the_change_and_is_kept() {
    let writers = ["a turn", "a title", "the index", "a note"];
    with_every_change(&writers, |what, change| {
        let world = World::new();
        let id = world.chat(true);
        let turn = world.exchange(Some(id));
        let claim = migrate::claim_vault_change(&world.state).unwrap();
        let state = world.state.clone();
        let writing = std::thread::spawn(move || match what {
            "a turn" => record(&state, turn),
            "a title" => chat_index::mirror_title(&state, id, "Walruses"),
            "the index" => chat_index::index_session(&state, id, false).map(drop),
            _ => note(&state, "second", "Fish.").map(drop),
        });
        std::thread::sleep(Duration::from_millis(150));
        assert!(!writing.is_finished(), "it didn't wait");
        drop(apply_under(claim, &world.data_dir(), change).unwrap());
        writing.join().unwrap().unwrap();
        world.is_whole();
        match what {
            "a turn" => assert_eq!(world.transcript().matches(ANSWERED).count(), 2),
            "a title" => {
                let path: String = world.one("SELECT vault_path FROM chat_sessions");
                assert_eq!(world.header(&path)["title"], "Walruses");
            }
            _ => {}
        }
    });
}

/// One that asks while the files are half-converted, when the folder and cipher of before are still what
/// the session has.
#[test]
fn a_turn_that_comes_half_way_through_is_written_under_the_new_key() {
    let world = World::new();
    let id = world.chat(true);
    let turn = world.exchange(Some(id));
    let (half_way, go_on) = world.stop_half_way();
    let (state, data_dir) = (world.state.clone(), world.data_dir());
    let changing = std::thread::spawn(move || apply(&state, &data_dir, Change::Key));
    half_way.recv().unwrap();
    let state = world.state.clone();
    let writing = std::thread::spawn(move || record(&state, turn));
    std::thread::sleep(Duration::from_millis(150));
    drop(go_on);
    changing.join().unwrap().unwrap();
    writing.join().unwrap().unwrap();
    world.is_whole();
    assert_eq!(world.transcript().matches(ANSWERED).count(), 2);
}

/// An import could be hours of work, so it is told to come back rather than left hanging.
#[test]
fn an_import_is_turned_away_while_the_vault_changes() {
    let world = World::new();
    let path = world.file("plan.txt");
    let _change = migrate::claim_vault_change(&world.state).unwrap();
    let refused = import(&world.state, &path).map(drop).unwrap_err();
    assert_eq!(refused.to_string(), IndexHolder::VaultChange.busy_message());
}

/// The vault has gone to another account half-way through a run: the files that are left aren't converted
/// one after the other to find that out, or that account couldn't have it back until the last of them.
#[test]
fn the_rest_of_an_import_is_not_begun_once_the_vault_is_closed() {
    let world = World::new();
    let gateway = gateway(&world.state);
    let hold = world.state.hold_vault(HeldFor::Import).unwrap();
    drop(world.state.take_conn().unwrap());
    let asked = Arc::new(Mutex::new(0));
    let count = asked.clone();
    world.state.sidecar.answer_with(move |_, _| {
        *count.lock().unwrap() += 1;
        json!({ "markdown": "Fish.", "title": "" })
    });
    let opts = IngestOpts {
        copy_photos_to_vault: true,
    };
    for name in ["plan.txt", "walrus.png", "budget.csv"] {
        let refused = ingest_one(&hold, &gateway, &world.file(name), opts);
        assert!(refused
            .map(drop)
            .unwrap_err()
            .to_string()
            .contains("closed"));
    }
    assert_eq!(*asked.lock().unwrap(), 0);
}

/// Conversations and documents are known by number, and every vault has the same numbers. What waited for
/// a model or a download goes into the vault it was begun in, whatever its key is by then, or nowhere.
#[test]
fn what_was_begun_in_one_vault_does_not_end_in_another() {
    let world = World::new();
    let state = &world.state;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let begun = state.store_epoch();
    apply(state, &world.data_dir(), Change::Key).unwrap();
    drop(state.hold_same_vault(HeldFor::Import, begun).unwrap());
    drop(
        runtime
            .block_on(state.hold_same_vault_async(begun))
            .unwrap(),
    );

    let key = state.vault.lock().unwrap().take().unwrap();
    let conn = state.take_conn().unwrap().unwrap();
    state.open_session(conn, key).unwrap();
    for refused in [
        state.hold_same_vault(HeldFor::Import, begun).map(drop),
        runtime
            .block_on(state.hold_same_vault_async(begun))
            .map(drop),
        state.check_same_vault(begun),
    ] {
        assert!(refused.unwrap_err().to_string().contains("closed"));
    }
    assert!(!state.vault_in_use());

    // Who has to ask. They need a model or an account, so by their text: the epoch is read before the
    // wait, and asked about after it.
    for (source, function, waits, asks) in [
        (
            include_str!("../commands/conversations.rs"),
            "pub(super) async fn send(",
            "llm_gateway::stream_chat(",
            "hold_same_vault_async(epoch)",
        ),
        (
            include_str!("../chat_title.rs"),
            "async fn generate_title(",
            "llm_gateway::complete(",
            "hold_same_vault_async(epoch)",
        ),
        (
            include_str!("../chat_summary.rs"),
            "async fn extend_summary(",
            "llm_gateway::complete(",
            "check_same_vault(epoch)",
        ),
        (
            include_str!("../chat_summary.rs"),
            "async fn compress_now(",
            "llm_gateway::complete(",
            "check_same_vault(epoch)",
        ),
        (
            include_str!("../chat_prefs.rs"),
            "async fn extract_for_session(",
            "llm_gateway::complete(",
            "check_same_vault(epoch)",
        ),
        (
            include_str!("../commands/connectors.rs"),
            "pub async fn promote_index_only(",
            "drive::export_sheet_xlsx(",
            "hold_same_vault(HeldFor::Import, epoch)",
        ),
        (
            include_str!("../commands/connectors.rs"),
            "async fn reindex_index_only_core(",
            "fetch_index_only_text(",
            "hold_same_vault(HeldFor::AMoment, epoch)",
        ),
        (
            include_str!("../commands/connectors.rs"),
            "async fn do_connect_drive(",
            "google::run_consent(",
            "store_unchanged(&state, epoch",
        ),
        (
            include_str!("../commands/connectors.rs"),
            "async fn do_connect_onedrive(",
            "microsoft::run_consent(",
            "store_unchanged(&state, epoch",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "async fn do_connect_google_calendar(",
            "google::run_consent(",
            "store_unchanged(&state, epoch",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "async fn do_connect_outlook_calendar(",
            "microsoft::run_consent(",
            "store_unchanged(&state, epoch",
        ),
        (
            include_str!("../commands/connectors.rs"),
            "pub async fn disconnect_drive(",
            "refresh_lock(",
            "check_same_vault(epoch)",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "pub async fn disconnect_google_calendar_account(",
            "refresh_lock(",
            "check_same_vault(epoch)",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "pub async fn enable_calendar_editing(",
            "google::run_consent_for_key(",
            "store_unchanged(&state, epoch",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "pub async fn enable_outlook_editing(",
            "microsoft::run_consent(",
            "store_unchanged(&state, epoch",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "pub async fn disconnect_outlook_calendar(",
            "refresh_lock(",
            "check_same_vault(epoch)",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "pub async fn add_ics_feed(",
            "calendar::sync_feed(",
            "check_same_vault(epoch)",
        ),
        (
            include_str!("../commands/backups.rs"),
            "pub async fn backup_gdrive_connect(",
            "google::run_consent(",
            "store_unchanged(&state, epoch",
        ),
    ] {
        let body = &source[source.find(function).unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let at = |text: &str| {
            body.find(text)
                .unwrap_or_else(|| panic!("{function} {text}"))
        };
        assert!(at("store_epoch();") < at(waits), "{function}");
        assert!(at(waits) < at(asks), "{function}");
    }
    // Or it is all done in the one vault, as a sync is.
    for (source, function) in [
        (
            include_str!("../connector_sync.rs"),
            "async fn run_detached_sync<",
        ),
        (
            include_str!("../localfolder.rs"),
            "pub fn spawn_local_watcher(",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "async fn sync_calendar(",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "fn bring_histories_up_to_date(",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "async fn check_google_calendars(",
        ),
        (
            include_str!("../commands/calendars.rs"),
            "async fn load_calendar_months(",
        ),
        (
            include_str!("../commands/assistant.rs"),
            "async fn run_briefing_refresh(",
        ),
        (
            include_str!("../commands/organise.rs"),
            "async fn propose_metadata(",
        ),
        (
            include_str!("../commands/organise.rs"),
            "async fn apply_retag_vocabulary(",
        ),
        (
            include_str!("../commands/organise.rs"),
            "async fn propose_retag_vocabulary(",
        ),
        (
            include_str!("../commands/canon.rs"),
            "async fn propose_project_metadata(",
        ),
        (
            include_str!("../commands/prefs.rs"),
            "async fn import_ai_memory(",
        ),
        (
            include_str!("../commands/prefs.rs"),
            "fn spawn_preferences_migration(",
        ),
        (
            include_str!("../local_measure.rs"),
            "async fn measure_local_speed(",
        ),
    ] {
        let body = &source[source.find(function).unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("in_one_vault("), "{function}");
    }
    // What a sync hands to another thread is part of it.
    for source in [
        include_str!("../cloud_sync.rs"),
        include_str!("../localfolder.rs"),
    ] {
        for (at, _) in source.match_indices("tokio::task::spawn_blocking(") {
            let given = &source[at..at + 120];
            let harmless = ["ensure_installed()", "std::fs::read(", "let state = app2"];
            assert!(harmless.iter().any(|h| given.contains(h)), "{given}");
        }
    }
}

/// A sync waits for the network with nothing held, so the vault can be switched under it. A pass whose vault
/// has gone writes nothing into the next one, not a row, a cursor or a file, from whichever thread, and
/// nobody is told. One that was asked for since is of the vault that is open now.
#[test]
fn a_pass_does_not_go_on_in_another_vault() {
    use crate::connector_sync::{run_detached_sync, PassRequest, StartedBy};
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    const MARKER: &str = "a_sync_pending";
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    for asked_since in [false, true] {
        let world = World::new();
        let state = &world.state;
        let elsewhere = tempfile::tempdir().unwrap();
        let (passes, finished) = (AtomicUsize::new(0), AtomicUsize::new(0));
        let switch = || {
            let theirs = AppState::for_tests(elsewhere.path(), KEY);
            let conn = theirs.take_conn().unwrap().unwrap();
            crate::db::set_setting(&conn, MARKER, "\"theirs\"").unwrap();
            let runtime = theirs.vault.lock().unwrap().take().unwrap();
            state.open_session(conn, runtime).unwrap();
        };
        let pass = |req: PassRequest| async {
            let pass = passes.fetch_add(1, SeqCst);
            let cursor = req.target.unwrap();
            crate::db::set_setting(&*state.conn()?, "cursor", &cursor)?;
            if pass > 0 {
                return Ok(7);
            }
            switch();
            if asked_since {
                let slot = (&state.local_sync, &state.local_sync_cancel);
                let asked = run_detached_sync(
                    state,
                    slot.0,
                    slot.1,
                    MARKER,
                    Some("since".into()),
                    StartedBy::Person,
                    |_| async { panic!("one at a time") },
                    || panic!("one at a time"),
                );
                assert_eq!(asked.await.unwrap(), 0);
            }
            let (one, two) = (state.clone(), state.clone());
            let on_a_thread = move || one.conn().map(drop);
            for refused in [
                state.conn().map(drop),
                state.hold_vault(HeldFor::AMoment).map(drop),
                state.manifest_io().map(drop),
                vault::hold::spawn_blocking(on_a_thread).await.unwrap(),
                crate::blocking::spawn_blocking_result("test", move || two.conn().map(drop)).await,
                // A part of it that says so again doesn't begin anew.
                state.in_one_vault(async { state.conn().map(drop) }).await,
            ] {
                assert!(refused.unwrap_err().to_string().contains("closed"));
            }
            Err(Error::Other("and so it ends".into()))
        };
        let sync = run_detached_sync(
            state,
            &state.local_sync,
            &state.local_sync_cancel,
            MARKER,
            Some("before".into()),
            StartedBy::Person,
            pass,
            || {
                finished.fetch_add(1, SeqCst);
            },
        );
        let done = runtime.block_on(sync).unwrap();
        assert_eq!(done, if asked_since { 7 } else { 0 });
        assert_eq!(finished.load(SeqCst), 1);
        let now = |key: &str| crate::db::get_setting(&state.conn().unwrap(), key).unwrap();
        assert_eq!(now("cursor").as_deref(), asked_since.then_some("since"));
        let marker = now(MARKER);
        assert_eq!(marker.as_deref(), (!asked_since).then_some("\"theirs\""));
    }
}

/// After a change that stopped half-way the next launch puts the whole vault back, so whoever wants to
/// write is told so instead: whoever was waiting, whoever comes after, and whoever only takes the DB
/// guard. Nothing is written.
#[test]
fn nothing_is_written_after_a_change_that_stopped_half_way() {
    let world = World::new();
    let id = world.chat(true);
    let turn = world.exchange(Some(id));
    let (half_way, go_on) = world.stop_half_way();
    let (state, data_dir) = (world.state.clone(), world.data_dir());
    let changing = std::thread::spawn(move || apply(&state, &data_dir, Change::Key));
    half_way.recv().unwrap();

    let state = world.state.clone();
    let waited = std::thread::spawn(move || record(&state, turn));
    let state = world.state.clone();
    let filing = std::thread::spawn(move || {
        // The first moment the guard is free, as in the editor's tests.
        loop {
            if state.db.try_lock().is_ok() {
                let conn = state.conn().unwrap();
                break state.markdown_io(&conn).map(drop);
            }
            std::hint::spin_loop();
        }
    });
    go_on.send(false).unwrap();
    changing.join().unwrap().unwrap_err();
    let files = |folder: &Path| -> Vec<_> {
        let (files, _) = walk_vault_markdown(folder).unwrap();
        let read = |f: VaultFile| (std::fs::read(&f.path).unwrap(), f.rel);
        files.into_iter().map(read).collect()
    };
    let folder = world.state.markdown_io_to_read().unwrap().0;
    let left = files(&folder);

    let words = IndexHolder::VaultChangeFailed.busy_message();
    for (who, done) in [
        ("the turn that waited", waited.join().unwrap()),
        ("a filing that waited", filing.join().unwrap()),
        ("a turn", record(&world.state, turn)),
        (
            "a title",
            chat_index::mirror_title(&world.state, id, "Walruses"),
        ),
        (
            "a chat",
            chat_index::index_session(&world.state, id, false).map(drop),
        ),
        ("a note", note(&world.state, "second", "Fish.").map(drop)),
        (
            "an import",
            import(&world.state, &world.file("plan.txt")).map(drop),
        ),
    ] {
        let refused = done.expect_err(who).to_string();
        assert_eq!(refused, words, "{who}");
    }
    assert_eq!(files(&folder), left);
}

/// Sending a message needs a model and a window, so no test here runs it: this holds the two rows it
/// writes to a hold taken before each, the second one shared with the vault file. The message's row is
/// written in `gather_turn`, so sending has to be the only thing that calls it.
#[test]
fn a_message_and_its_reply_are_each_saved_under_a_hold() {
    let source = include_str!("../commands/conversations.rs");
    let source = source.split("#[cfg(test)]\nmod tests").next().unwrap();
    let gather = &source[source.find("fn gather_turn(").unwrap()..];
    let gather = &gather[..gather.find("\n}\n").unwrap()];
    let message = "VALUES (?1, 'user', ?2)";
    assert!(gather.contains(message));
    assert_eq!(source.matches(message).count(), 1);
    assert_eq!(source.matches("gather_turn(&").count(), 1);
    let body = &source[source.find("pub(super) async fn send(").unwrap()..];
    let body = &body[..body.find("\n}\n").unwrap()];
    let at = |text: &str| body.find(text).unwrap_or_else(|| panic!("{text}"));
    let asking = at("state.hold_vault_async().await");
    let answering = at("state.hold_same_vault_async(epoch).await");
    assert!(asking < at("let epoch = state.store_epoch();"));
    assert!(asking < at("gather_turn(&conn,"));
    assert!(at("llm_gateway::stream_chat(") < answering);
    assert!(answering < at("VALUES (?1, 'assistant', ?2, ?3, ?4)"));
    assert!(at("PM couldn't keep this reply.") < at("chat::record_turn_pair("));
}

/// What reads the vault, or takes something out of it, waits as well, and then finds everything by the
/// name it has afterwards.
#[test]
fn a_delete_an_export_and_a_rename_wait_for_the_change() {
    let these = ["a delete", "an export", "a rename"];
    with_every_change(&these, |what, change| {
        let world = World::new();
        let chat = world.chat(true);
        let document: i64 =
            world.one("SELECT id FROM documents WHERE source_type != 'chat' ORDER BY id");
        let exported = world.dir.path().join("exported");
        std::fs::create_dir(&exported).unwrap();

        let claim = migrate::claim_vault_change(&world.state).unwrap();
        let (state, to) = (world.state.clone(), exported.clone());
        let doing = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_time()
                .build()
                .unwrap();
            match what {
                "a delete" => {
                    commands::delete_document_blocking(&state, document, &|_| {}).map(|()| 1)
                }
                "an export" => export_plain(&state, &to),
                _ => runtime
                    .block_on(commands::rename(&state, chat, "Walruses".into()))
                    .map(|_| 1),
            }
        });
        std::thread::sleep(Duration::from_millis(150));
        assert!(!doing.is_finished(), "it didn't wait");
        // An export waits with the slot of a backup in its hand. A change never asks for that one, so it
        // can't be waiting for the export.
        let slot = world.state.claim_backup_slot().map(drop);
        assert_eq!(slot.is_err(), what == "an export");
        drop(apply_under(claim, &world.data_dir(), change).unwrap());
        let done = doing.join().unwrap().unwrap();
        match (what, change) {
            ("a delete", _) => {
                assert_eq!(world.one::<i64>("SELECT count(*) FROM documents"), 1);
            }
            ("an export", _) => {
                assert_eq!(done, 2, "the note and the chat");
                let (files, _) = walk_vault_markdown(&exported).unwrap();
                let texts: Vec<String> = files
                    .iter()
                    .map(|f| std::fs::read_to_string(&f.path).unwrap())
                    .collect();
                assert!(texts.iter().any(|t| t.contains("It was here before.")));
                assert!(texts.iter().any(|t| t.contains(ANSWERED)));
            }
            _ => {
                let path: String = world.one("SELECT vault_path FROM chat_sessions");
                assert_eq!(world.header(&path)["title"], "Walruses");
            }
        }
        world.is_whole();
    });
}

// --- a backup and an export, which keep the vault as it is while they copy it ----------------------

const PASSPHRASE: &str = "a passphrase";

/// What a backup or an export is at.
#[derive(Clone, Copy, Debug, PartialEq)]
enum At {
    /// It copies the store, in the middle of its pages. It has the files.
    Store,
    /// It has its copy of the vault, and strips the store in it.
    Strip,
    /// It makes the archive.
    Pack,
}

/// `meanwhile`, once, when it is at `at`.
fn during(at: At, meanwhile: impl FnOnce()) -> impl FnMut(BackupPhase, f32) {
    let mut meanwhile = Some(meanwhile);
    move |phase, done| {
        let is_there = match at {
            At::Store => {
                assert!(
                    meanwhile.is_none() || done < 0.5,
                    "the store was copied in one go"
                );
                true
            }
            At::Strip => phase == BackupPhase::Strip,
            At::Pack => phase == BackupPhase::Pack,
        };
        if let Some(meanwhile) = meanwhile.take_if(|_| is_there) {
            meanwhile();
        }
    }
}

/// `meanwhile`, once, at the `n`th of the points on this thread that a copy of the files says it is at, from
/// 0: before each file, and before and after it fixes the moment of the store and looks at the files again.
/// Whether it has come to that.
fn at_moment(n: usize, meanwhile: impl FnOnce() + 'static) -> Rc<Cell<bool>> {
    let (mut moment, mut meanwhile) = (0, Some(meanwhile));
    let came = Rc::new(Cell::new(false));
    let it_came = came.clone();
    vault::EACH_MOMENT.set(Some(Box::new(move || {
        if let Some(meanwhile) = meanwhile.take_if(|_| moment == n) {
            it_came.set(true);
            meanwhile();
        }
        moment += 1;
    })));
    came
}

/// A backup of the vault as the commands have one made, to `dest` or for the cloud.
fn archive(
    world: &World,
    dest: Option<&Path>,
    report: impl FnMut(BackupPhase, f32),
) -> Result<pack::Archive> {
    let state = &world.state;
    std::fs::create_dir_all(world.data_dir()).unwrap();
    state.mark_vault()?;
    let _slot = state.claim_backup_slot()?;
    let order = pack::Order {
        data_dir: world.data_dir(),
        dest: dest.map(Path::to_path_buf),
        passphrase: PASSPHRASE.to_string().into(),
        app_version: "test".into(),
        created_at: chrono::Utc::now(),
        mods_index: None,
    };
    pack::back_up_open_vault(state, order, report)
}

fn back_up_while(
    world: &World,
    dest: Option<&Path>,
    at: At,
    meanwhile: impl FnOnce(),
) -> Result<pack::Archive> {
    archive(world, dest, during(at, meanwhile))
}

/// A backup, with `meanwhile` run while it makes the archive.
fn back_up(world: &World, dest: &Path, meanwhile: impl FnOnce()) -> Result<()> {
    back_up_while(world, Some(dest), At::Pack, meanwhile).map(drop)
}

/// "Export all data", as its command does it.
fn export(world: &World, dest: &Path, report: impl FnMut(BackupPhase, f32)) -> Result<()> {
    std::fs::create_dir_all(world.data_dir()).unwrap();
    world.state.mark_vault()?;
    let _slot = world.state.claim_backup_slot()?;
    commands::export_open_vault(&world.state, &world.data_dir(), dest, report)
}

/// The export of readable documents, as its command does it.
fn export_plain(state: &AppState, dest: &Path) -> Result<usize> {
    let _slot = state.claim_backup_slot()?;
    commands::export_markdown_to(state, dest, |_, _| ())
}

fn export_while(world: &World, dest: &Path, at: At, meanwhile: impl FnOnce()) -> Result<()> {
    export(world, dest, during(at, meanwhile))
}

/// An export, with `meanwhile` run once it has its copy of the vault.
fn export_all(world: &World, dest: &Path, meanwhile: impl FnOnce()) -> Result<()> {
    export_while(world, dest, At::Strip, meanwhile)
}

/// The vault in the backup or the export at `from`, unpacked. Every file of it opens with [`KEY`], and none
/// is missing.
fn unpacked(world: &World, from: &Path) -> PathBuf {
    unpacked_with(world, from, KEY)
}

fn unpacked_with(world: &World, from: &Path, key: &str) -> PathBuf {
    let to = world
        .dir
        .path()
        .join(format!("{}-unpacked", from.file_name().unwrap().display()));
    if let Ok(mut zip) = zip::ZipArchive::new(std::fs::File::open(from).unwrap()) {
        zip.extract(&to).unwrap();
    } else {
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let restored =
            crate::backup::restore::restore(from, PASSPHRASE, &to, |_, _| {}, &cancel).unwrap();
        assert_eq!(restored.db_key_hex.expose(), key);
    }
    let whole = vault::whole::check(&to, &[key.into()], vault::whole::Look::Everything, None);
    assert_eq!(whole, vault::whole::Verdict::Whole);
    to
}

const COPYING_FOR_A_BACKUP: &str = "PM is copying your vault for a backup right now, and nothing about the \
     vault can change until that is done. It takes seconds in most vaults, and longer in a very big one. \
     Try again then, or stop the backup in Settings → Backup.";
const COPYING_FOR_AN_EXPORT: &str = "PM is copying your vault for an export right now, and nothing about the \
     vault can change until that is done. It takes seconds in most vaults, and longer in a very big one. \
     Try again then, or stop the export in Settings → Backup.";
const ONE_AT_A_TIME: &str =
    "PM is making or restoring a backup, exporting your data, or switching or removing a vault right now. \
     Wait for that to finish, then try again. You can stop a backup or an export in Settings → Backup.";

/// A new key, another place, encrypted files and another vault are all refused while the vault is copied,
/// with a word about what is going on. Nothing is left claimed by that, and the same works right after.
#[test]
fn nothing_about_the_vault_changes_while_it_is_copied() {
    let these = [
        ("a backup", COPYING_FOR_A_BACKUP),
        ("an export", COPYING_FOR_AN_EXPORT),
    ];
    with_every_change(&these, |(what, words), change| {
        let world = World::new();
        let (state, data_dir) = (&world.state, world.data_dir());
        std::fs::create_dir_all(&data_dir).unwrap();
        let dest = world.dir.path().join("the copy");
        let mut tried = false;
        let meanwhile = || {
            tried = true;
            let refused = apply(state, &data_dir, change).unwrap_err().to_string();
            assert_eq!(refused, words);
            if matches!(change, Change::Place) {
                let switch = migrate::claim_vault_switch(state, &data_dir).map(drop);
                assert_eq!(switch.unwrap_err().to_string(), words);
            }
            assert!(state.index_holder().is_none(), "left half-claimed");
        };
        let at = At::Store;
        match what {
            "a backup" => drop(back_up_while(&world, Some(&dest), at, meanwhile).unwrap()),
            _ => export_while(&world, &dest, at, meanwhile).unwrap(),
        }
        assert!(tried);
        unpacked(&world, &dest);
        assert!(!state.vault_in_use());
        drop(migrate::claim_vault_switch(state, &data_dir).unwrap());
        apply(state, &data_dir, change).unwrap();
        world.is_whole();
    });
}

/// Once it has its copy a backup needs nothing of the vault, and what is still to be done to the copy can take
/// an hour. So the vault may be given a new key meanwhile, moved, or have its files encrypted: the archive is
/// of the vault as it was, whole, with the key that opens it. The next copy is of the vault as it is then.
#[test]
fn the_vault_may_change_once_it_is_copied() {
    let these = [
        ("a backup", At::Strip),
        ("a backup", At::Pack),
        ("an export", At::Strip),
    ];
    with_every_change(&these, |(what, at), change| {
        let world = at_work();
        let dest = world.dir.path().join("the copy");
        let meanwhile = || {
            assert!(!world.state.vault_is_held());
            apply(&world.state, &world.data_dir(), change).unwrap();
        };
        match what {
            "a backup" => drop(back_up_while(&world, Some(&dest), at, meanwhile).unwrap()),
            _ => export_while(&world, &dest, at, meanwhile).unwrap(),
        }
        world.is_whole();
        let copy = unpacked(&world, &dest);
        fits_together(&copy, KEY);
        let encrypted = |root: &Path| {
            vault::load_meta(root).unwrap().unwrap().markdown.encryption != MarkdownEncryption::None
        };
        assert!(!encrypted(&copy));

        let next = world.dir.path().join("the next");
        export_all(&world, &next, || ()).unwrap();
        let key = world.state.session_db_key().unwrap();
        let another = matches!(change, Change::Key | Change::CleanUp);
        assert_eq!(key.expose() != KEY, another);
        let next = unpacked_with(&world, &next, key.expose());
        let hidden = matches!(change, Change::Key | Change::Files);
        assert_eq!(encrypted(&next), hidden);
        fits_together(&next, key.expose());
    });
}

/// The window's commands take the DB guard on the main thread, so whoever keeps it for long stops the window.
/// Every time a backup or an export says how far it is, anybody else can have it and write. What is written
/// from the first of those times on is in the vault and not in the copy.
#[test]
fn nobody_waits_for_a_backup_or_an_export() {
    for what in ["a backup", "an export"] {
        let world = World::new();
        let state = &world.state;
        let mut told: Vec<(BackupPhase, f32)> = Vec::new();
        let report = |phase, done| {
            // Beginning again at every write is as good as never being done.
            let went_back = |last: &(BackupPhase, f32)| last.0 == phase && last.1 > done;
            assert!(!told.last().is_some_and(went_back), "{told:?}, {done}");
            let open = state.db.try_lock().expect("the store was kept from us");
            let n = told.len().to_string();
            crate::db::set_setting(open.as_ref().unwrap(), "said", &n).unwrap();
            told.push((phase, done));
        };
        let dest = world.dir.path().join(what);
        match what {
            "a backup" => drop(archive(&world, Some(&dest), report).unwrap()),
            _ => export(&world, &dest, report).unwrap(),
        }
        // It goes up all the time while the store is copied, and is done with that once.
        let store = |(phase, done): &&(BackupPhase, f32)| {
            assert!((0.0..=1.0).contains(done));
            *phase == BackupPhase::Snapshot
        };
        let store: Vec<f32> = told.iter().filter(store).map(|told| told.1).collect();
        assert!(store.len() > 4, "{told:?}");
        assert!(store.windows(2).all(|two| two[0] < two[1]), "{told:?}");
        assert_eq!(store.last(), Some(&1.0));

        let said = |conn: &Connection| crate::db::get_setting(conn, "said").unwrap();
        let last = (told.len() - 1).to_string();
        assert_eq!(said(&state.conn().unwrap()), Some(last));
        let copy = unpacked(&world, &dest).join(vault::DB_FILENAME);
        assert_eq!(said(&crate::db::open_to_look(&copy, KEY).unwrap()), None);
    }
}

/// What somebody does in the vault while it is copied, in all the ways a file and its row come, change and go.
const WORK: [&str; 8] = [
    "an import",
    "a note",
    "a note again",
    "a new chat",
    "more of a chat",
    "a save",
    "a delete",
    "a chat's delete",
];

/// A vault with something in it for each of [`WORK`].
fn at_work() -> World {
    let world = World::new();
    import(&world.state, &world.file("plan.txt")).unwrap();
    world.chat(true);
    world
}

fn go_on_with(world: &World, what: &str) {
    let state = &world.state;
    let the =
        |document: &str| world.one::<i64>(&format!("SELECT id FROM documents WHERE {document}"));
    let delete = |id| commands::delete_document_blocking(state, id, &|_| {}).unwrap();
    match what {
        "an import" => drop(import(state, &world.file("walrus.png")).unwrap()),
        "a note" => drop(note(state, "second", "It came later.").unwrap()),
        "a note again" => drop(note(state, "first", "It says something else now.").unwrap()),
        "a new chat" => drop(world.chat(true)),
        "more of a chat" => {
            let chat = world.one("SELECT conversation_id FROM chat_sessions");
            record(state, world.exchange(Some(chat))).unwrap();
        }
        "a save" => {
            let id = the("ext = 'txt'");
            let base = edit::document_edit_text(state, id).unwrap().base_hash;
            let text = "The walrus is late.";
            let saved =
                edit::save_with_engine(state, &gateway(state), id, &base.unwrap(), text).unwrap();
            assert!(matches!(
                saved,
                edit::DocumentWrite::Saved { changed: true, .. }
            ));
        }
        "a delete" => delete(the("title = 'Note'")),
        "a chat's delete" => delete(the("source_type = 'chat'")),
        _ => unreachable!("{what}"),
    }
}

/// The vault unpacked at `copy`, under `key`, is all of one moment: every row has its file, every file its row,
/// and a file says what its row says it does.
fn fits_together(copy: &Path, key: &str) {
    let store = crate::db::open_to_look(&copy.join(vault::DB_FILENAME), key).unwrap();
    let settings = vault::load_meta(copy).unwrap().unwrap();
    let master = vault::master_from_db_key_hex(key).unwrap();
    let cipher = MarkdownCipher::from_meta(&settings, &master);
    let folder = copy.join("vault");
    let there = files_there_in(&folder);
    assert_eq!(there, files_named_in(&store));
    let mut stmt = store
        .prepare("SELECT vault_path, content_hash FROM documents WHERE source_type != 'chat'")
        .unwrap();
    let documents = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .unwrap();
    for (path, hash) in documents.map(|document| document.unwrap()) {
        let text = cipher.read(&folder.join(&path)).unwrap();
        let (header, _) = parse_frontmatter(&text).unwrap();
        assert_eq!(
            header["content_hash"], hash,
            "{path} is not what its row is of"
        );
    }
    let chats = there.iter().filter(|file| file.starts_with(CHATS_SUBDIR));
    let answers: usize = chats
        .map(|file| cipher.read(&folder.join(file)).unwrap())
        .map(|text| text.matches(ANSWERED).count())
        .sum();
    let said = "SELECT count(*) FROM messages WHERE role = 'assistant'";
    let said: i64 = store.query_row(said, [], |r| r.get(0)).unwrap();
    assert_eq!(
        answers as i64, said,
        "the chats' files are not what was said in them"
    );
}

/// `run` for each of `these` on a thread of its own, every one of them tried before the test fails.
fn side_by_side<T: Copy + std::fmt::Debug + Sync>(these: &[T], run: impl Fn(T) + Sync) {
    let run = &run;
    let went_wrong: Vec<&T> = std::thread::scope(|threads| {
        let started = these
            .iter()
            .map(|this| (this, threads.spawn(move || run(*this))));
        let running: Vec<_> = started.collect();
        let running = running.into_iter();
        running
            .filter_map(|(this, it)| it.join().is_err().then_some(this))
            .collect()
    });
    assert!(went_wrong.is_empty(), "{went_wrong:?}");
}

/// How many files a copy of the vault has besides the store, and so how many of the points of [`at_moment`]
/// come before the three around the store's moment.
fn files_to_copy(world: &World) -> usize {
    let (root, _) = world.state.rules_io().unwrap();
    let files = vault::copy::files::durable(&root, strip::Job::Export, &|| Ok(()));
    files.unwrap().len()
}

/// Somebody goes on working while the vault is copied, and deletes a document that was to be copied next: the
/// copy is finished, and what it holds fits together, whenever that was.
#[test]
fn what_is_done_while_the_vault_is_copied_leaves_the_copy_whole() {
    side_by_side(&WORK, |what| {
        for (copy, at) in [
            ("a backup", At::Store),
            ("a backup", At::Pack),
            ("an export", At::Strip),
        ] {
            let world = at_work();
            let dest = world.dir.path().join(copy);
            let meanwhile = || go_on_with(&world, what);
            match copy {
                "a backup" => drop(back_up_while(&world, Some(&dest), at, meanwhile).unwrap()),
                _ => export_while(&world, &dest, at, meanwhile).unwrap(),
            }
            fits_together(&unpacked(&world, &dest), KEY);
            world.is_whole();
        }
        // And at every step before the store.
        for n in 0.. {
            let world = Rc::new(at_work());
            let (files, working) = (files_to_copy(&world), world.clone());
            let came = at_moment(n, move || go_on_with(&working, what));
            let dest = world.dir.path().join("an export");
            export(&world, &dest, |_, _| ()).unwrap();
            vault::EACH_MOMENT.set(None);
            fits_together(&unpacked(&world, &dest), KEY);
            if !came.get() {
                assert_eq!(n, files + 3);
                break;
            }
        }
    });
}

/// Somebody is between a file and its row at the very moment the store's is fixed: a save whose row is still
/// to come, a delete whose file is still to go. It isn't copied like that.
#[test]
fn nobody_is_caught_between_a_file_and_its_row() {
    let moments = ["right before it", "right after it"];
    let these = ["a note", "a delete"].map(|what| moments.map(|when| (what, when)));
    side_by_side(these.as_flattened(), |(what, when)| {
        let world = Rc::new(at_work());
        let (tell, half_way) = channel();
        let state = world.state.clone();
        let stay_here_a_while = move || {
            tell.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(100));
        };
        let working = move || {
            if what == "a note" {
                // Its file is there.
                let mut once = Some(stay_here_a_while);
                let its_file_is_there = move || once.take().map_or((), |stay| stay());
                vault::EACH_MOMENT.set(Some(Box::new(its_file_is_there)));
                note(&state, "second", "It came later.").unwrap();
                vault::EACH_MOMENT.set(None);
            } else {
                let id = "SELECT id FROM documents WHERE title = 'Note'";
                let id = state.conn().unwrap().query_row(id, [], |r| r.get(0));
                let its_row_has_gone = |_| stay_here_a_while();
                let deleted =
                    commands::delete_document_blocking(&state, id.unwrap(), &its_row_has_gone);
                deleted.unwrap();
            }
        };
        let writer = Rc::new(Cell::new(None));
        let started = writer.clone();
        let n = files_to_copy(&world) + usize::from(when == "right after it");
        let came = at_moment(n, move || {
            started.set(Some(std::thread::spawn(working)));
            half_way.recv().unwrap();
        });
        let dest = world.dir.path().join("an export");
        export(&world, &dest, |_, _| ()).unwrap();
        vault::EACH_MOMENT.set(None);
        assert!(came.get());
        writer.take().unwrap().join().unwrap();
        fits_together(&unpacked(&world, &dest), KEY);
        world.is_whole();
    });
}

/// Somebody who is at it all the time, whenever the files are looked at: the copy is finished all the same,
/// and there is no row in it without its file.
#[test]
fn a_vault_that_is_never_still_is_copied_all_the_same() {
    side_by_side(&["at every step", "all along"], |when| {
        let world = Rc::new(at_work());
        for n in 0..40 {
            note(&world.state, &format!("n{n}"), "Fish.").unwrap();
        }
        let files = files_to_copy(&world);
        let steps = Rc::new(Cell::new(0));
        // An import that has a hold for longer than the copy takes.
        let importing = (when == "all along").then(|| {
            let ((tell, is_in), (go_on, wait)) = (channel(), channel::<()>());
            let state = world.state.clone();
            let import = std::thread::spawn(move || {
                let _hold = state.hold_vault(HeldFor::Import).unwrap();
                tell.send(()).unwrap();
                let _ = wait.recv();
            });
            is_in.recv().unwrap();
            (import, go_on)
        });
        if importing.is_none() {
            let (working, step) = (world.clone(), steps.clone());
            vault::EACH_MOMENT.set(Some(Box::new(move || {
                let n = step.get();
                step.set(n + 1);
                if n < files {
                    return;
                }
                // The oldest document goes, another is written again and now and then a new one comes.
                let state = &working.state;
                let oldest = working.one("SELECT min(id) FROM documents WHERE title = 'Note'");
                commands::delete_document_blocking(state, oldest, &|_| {}).unwrap();
                note(state, "n39", &format!("The walrus says {n}.")).unwrap();
                if n % 4 == 0 {
                    note(state, &format!("later{n}"), "Fish.").unwrap();
                }
            })));
        }
        let dest = world.dir.path().join("an export");
        export(&world, &dest, |_, _| ()).unwrap();
        vault::EACH_MOMENT.set(None);
        let copy = unpacked(&world, &dest);
        let store = crate::db::open_to_look(&copy.join(vault::DB_FILENAME), KEY).unwrap();
        let (named, there) = (files_named_in(&store), files_there_in(&copy.join("vault")));
        assert!(named.is_subset(&there), "a row without its file");
        if let Some((import, go_on)) = importing {
            drop(go_on);
            import.join().unwrap();
            assert_eq!(named, there);
        } else {
            assert!(steps.get() >= files + 5 * 3, "{}", steps.get());
            // At most what came after the last moment of the store.
            assert!(there.len() - named.len() <= 2, "{there:?}, {named:?}");
        }
        world.is_whole();
    });
}

/// The drive the vault is on is pulled out, or the share it is on drops, while it is copied: that is not
/// somebody who deleted all their notes. Either the copy was made by then or there is none, and what was at
/// its place is still there.
#[test]
fn a_vault_that_is_not_there_any_more_is_not_an_empty_one() {
    side_by_side(&["", "vault", vault::META_FILENAME], |gone| {
        for n in 0.. {
            let world = Rc::new(at_work());
            let last_look = files_to_copy(&world) + 1;
            let notes = files_there_in(&world.state.markdown_io_to_read().unwrap().0);
            let dest = world.dir.path().join("the copy");
            std::fs::write(&dest, "an older one").unwrap();
            let at = world.dir.path().join("vault-root").join(gone);
            let aside = world.dir.path().join("aside");
            let came = at_moment(n, move || std::fs::rename(&at, &aside).unwrap());
            let copied = export(&world, &dest, |_, _| ());
            vault::EACH_MOMENT.set(None);
            assert_eq!(copied.is_ok(), n > last_look, "{n}");
            if let Err(why) = copied {
                let why = why.to_string();
                assert!(why.contains("can't find your vault's files"), "{why}");
                assert_eq!(std::fs::read(&dest).unwrap(), b"an older one");
            } else {
                let copy = unpacked(&world, &dest);
                fits_together(&copy, KEY);
                assert_eq!(files_there_in(&copy.join("vault")), notes);
            }
            if !came.get() {
                break;
            }
        }
    });
    // The folder is there, and nothing that is in the store is in it: another drive has its place, say.
    let world = at_work();
    let notes = world.state.markdown_io_to_read().unwrap().0;
    std::fs::rename(&notes, world.dir.path().join("aside")).unwrap();
    std::fs::create_dir(&notes).unwrap();
    let dest = world.dir.path().join("the copy");
    let why = back_up(&world, &dest, || ()).unwrap_err().to_string();
    assert!(why.contains("can't find your vault's files"), "{why}");
    assert!(why.contains("If you deleted them yourself"), "{why}");
    assert!(!dest.exists());
}

/// `world`'s vault made one that is shared, under `passphrase`: the key it is under now.
fn share(world: &World, passphrase: &str) -> crate::secret::Secret {
    let (state, data_dir) = (&world.state, world.data_dir());
    let root = state.rules_io().unwrap().0;
    let before = vault::load_meta(&root).unwrap().unwrap();
    let (mut after, master) = vault::new_passphrase(passphrase, 1).unwrap();
    after.vault_id.clone_from(&before.vault_id);
    let key = vault::db_key_hex(&master);
    let claim = migrate::claim_vault_change(state).unwrap();
    let place = vault::resolve_layout(&root, None);
    let (from, to) = ((&before, &KEY.into()), (&after, &key));
    drop(migrate::change_in_place(claim, &data_dir, &place, None, from, to, false).unwrap());
    key
}

/// Whatever kind of vault it is, the key that goes along with a copy opens the store in it, and is the one
/// that the settings in it ask for.
#[test]
fn a_copy_opens_with_the_key_that_goes_with_it() {
    let copies_open = |kind: &str| {
        let world = World::new();
        let key = match kind {
            "private" => KEY.into(),
            "shared" => share(&world, "the walrus knows"),
            _ => {
                apply(&world.state, &world.data_dir(), Change::Files).unwrap();
                KEY.into()
            }
        };
        assert_eq!(key.expose() == KEY, kind != "shared");
        for what in ["a backup", "an export"] {
            let dest = world.dir.path().join(what);
            match what {
                "a backup" => back_up(&world, &dest, || ()).unwrap(),
                _ => export_all(&world, &dest, || ()).unwrap(),
            }
            let copy = unpacked_with(&world, &dest, key.expose());
            let settings = vault::load_meta(&copy).unwrap().unwrap();
            assert_eq!(settings.verifier.is_some(), kind == "shared", "{kind}");
            if let Some(verifier) = &settings.verifier {
                let master = vault::master_from_db_key_hex(key.expose()).unwrap();
                assert!(vault::verifier::check(verifier, &master).unwrap());
            }
        }
    };
    // Side by side: most of the time goes to deriving the backups' keys.
    let copies_open = &copies_open;
    std::thread::scope(|threads| {
        for kind in ["private", "private, its files encrypted", "shared"] {
            threads.spawn(move || copies_open(kind));
        }
    });
}

/// The settings of a shared vault were put back from before its passphrase was changed, say by a program that
/// syncs the folder, while PM has it open. Nobody could open that copy with the passphrase there is.
#[test]
fn a_shared_vault_is_not_copied_with_settings_that_ask_for_another_key() {
    let world = World::new();
    share(&world, "the walrus knows");
    let root = world.state.rules_io().unwrap().0;
    let mut settings = vault::load_meta(&root).unwrap().unwrap();
    let (before, _) = vault::new_passphrase("the pelican knew", 1).unwrap();
    (settings.verifier, settings.kdf) = (before.verifier, before.kdf);
    vault::store_meta(&root, &settings).unwrap();
    let dest = world.dir.path().join("the copy");
    for (lead, copied) in [
        ("nothing was saved: ", back_up(&world, &dest, || ())),
        (
            "the export wasn't finished: ",
            export_all(&world, &dest, || ()),
        ),
    ] {
        let refused = copied.unwrap_err().to_string();
        let why = "the vault is open with another key than its settings";
        assert!(refused.starts_with(&format!("{lead}{why}")), "{refused}");
        assert!(!dest.exists());
        let work = std::fs::read_dir(world.data_dir().join(strip::WORK_DIR)).unwrap();
        assert_eq!(work.count(), 0);
    }
}

/// A backup, an export, a restore and the erase each keep the others out, from start to end.
#[test]
fn only_one_carries_the_vault_away_at_a_time() {
    let world = World::new();
    std::fs::create_dir_all(world.data_dir()).unwrap();
    let at = |name: &str| world.dir.path().join(name);
    let plain = |to: &str| export_plain(&world.state, &at(to)).map(drop);
    let refused = |what: &str, done: Result<()>| match done {
        Ok(()) => panic!("{what} went through"),
        Err(e) => assert_eq!(e.to_string(), ONE_AT_A_TIME, "{what}"),
    };
    back_up(&world, &at("a backup"), || {
        refused("an export", export_all(&world, &at("1"), || ()));
        refused("a plain export", plain("2"));
        refused("another backup", back_up(&world, &at("3"), || ()));
    })
    .unwrap();
    export_all(&world, &at("an export"), || {
        refused("a backup", back_up(&world, &at("4"), || ()));
        refused("a plain export", plain("5"));
        refused("another export", export_all(&world, &at("6"), || ()));
    })
    .unwrap();
    for left in 1..=6 {
        assert!(!at(&left.to_string()).exists(), "{left}");
    }
    // One after the other they all work.
    back_up(&world, &at("3"), || ()).unwrap();
    export_all(&world, &at("6"), || ()).unwrap();
    plain("5").unwrap();
}

/// The one for the cloud is packed in PM's own folder, under the name it has there, and goes from here once
/// it has been sent.
#[test]
fn an_archive_for_the_cloud_is_kept_until_it_is_sent() {
    let world = World::new();
    let made = archive(&world, None, |_, _| ()).unwrap();
    let copies = world.data_dir().join(strip::WORK_DIR);
    assert!(made.path.starts_with(&copies));
    let name = made.path.file_name().unwrap().to_str().unwrap();
    assert!(crate::backup::naming::valid_archive_name(name));
    let prefix = crate::backup::naming::archive_prefix(&made.vault_id);
    assert!(name.starts_with(&prefix), "{name}");
    assert_eq!(world.state.active_vault_id(), Some(made.vault_id.clone()));
    // Nothing is held for as long as the upload takes, and nothing that can be read lies about.
    assert!(!world.state.vault_in_use());
    let in_it = |folder: &Path| -> Vec<PathBuf> {
        let entries = std::fs::read_dir(folder).unwrap();
        entries.map(|entry| entry.unwrap().path()).collect()
    };
    let runs = in_it(&copies);
    assert_eq!(runs.len(), 1);
    assert_eq!(in_it(&runs[0]), std::slice::from_ref(&made.path));
    unpacked(&world, &made.path);
    drop(made);
    assert_eq!(std::fs::read_dir(&copies).unwrap().count(), 0);
}

/// Once the archive is made the copy goes, and if it can't, that is said: before anything of it is sent, or
/// with the archive in the place the person chose, where it is good.
#[cfg(unix)]
#[test]
fn a_copy_that_cannot_be_deleted_is_not_kept_quiet() {
    use std::os::unix::fs::PermissionsExt;
    let words = "PM couldn't delete the copy of your vault that it worked on";
    for (what, lead) in [
        ("for the cloud", "nothing was saved: "),
        ("a backup", "your backup was saved, but "),
        ("an export", "your data was exported, but "),
    ] {
        let world = World::new();
        let dest = world.dir.path().join(what);
        let copies = world.data_dir().join(strip::WORK_DIR);
        let shut = |mode: u32| {
            for run in std::fs::read_dir(&copies).unwrap() {
                let notes = run.unwrap().path().join("vault");
                std::fs::set_permissions(notes, std::fs::Permissions::from_mode(mode)).unwrap();
            }
        };
        let meanwhile = || shut(0o500);
        let ended = match what {
            "for the cloud" => back_up_while(&world, None, At::Pack, meanwhile).map(drop),
            "a backup" => back_up(&world, &dest, meanwhile),
            _ => export_while(&world, &dest, At::Pack, meanwhile),
        };
        let said = ended.unwrap_err().to_string();
        assert!(said.starts_with(&format!("{lead}{words}")), "{said}");
        shut(0o700);
        assert_eq!(dest.exists(), what != "for the cloud");
        if dest.exists() {
            fits_together(&unpacked(&world, &dest), KEY);
        }
        // The next start does it.
        assert_eq!(strip::sweep_work_dir(&world.data_dir()), (1, 0));
    }
}

/// PM ends beside a run that can't be stopped: its copy goes, and what a system keeps of it because it is in
/// use can't be read.
#[test]
fn an_exit_takes_an_unfinished_copy_away() {
    let world = at_work();
    let dest = world.dir.path().join("the copy");
    let copies = world.data_dir().join(strip::WORK_DIR);
    let readable = || {
        let files = walkdir_files(&copies);
        let holds = |path: &Path, text: &str| {
            let bytes = std::fs::read(path).unwrap();
            bytes.windows(text.len()).any(|at| at == text.as_bytes())
        };
        let of_notes = ["walrus", "It was here before"];
        let there = |path: &PathBuf| of_notes.iter().any(|text| holds(path, text));
        let notes = files.iter().filter(|path| there(path)).count();
        (notes, files.len() - notes)
    };
    let mut left = None;
    let exits = || {
        let before = readable();
        strip::clear_at_exit(&world.data_dir());
        left = Some((before, readable()));
        let stop = &world.state.backup_cancel;
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
    };
    back_up_while(&world, Some(&dest), At::Strip, exits).unwrap_err();
    let ((notes, others), after) = left.unwrap();
    assert!(notes == 3 && others > 0);
    assert_eq!(after.0, 0);
    // Windows keeps a store that is in use.
    assert!(cfg!(windows) || after.1 == 0, "{after:?}");
}

/// A Rebuild that changes the search model takes every row out and puts them back one by one, with nothing
/// held. A copy waits a little for it, and isn't made of what is there meanwhile.
#[test]
fn a_vault_is_not_copied_in_the_middle_of_a_rebuild() {
    let world = Rc::new(at_work());
    let dest = world.dir.path().join("the copy");
    let rebuild = world.state.claim_index(IndexHolder::Rebuild).unwrap();
    for (copied, words) in [
        (
            back_up(&world, &dest, || ()),
            "nothing was saved: PM is rebuilding its index. Back up when that has finished.",
        ),
        (
            export(&world, &dest, |_, _| ()),
            "the export wasn't finished: PM is rebuilding its index. Export your data when that has finished.",
        ),
    ] {
        assert_eq!(copied.unwrap_err().to_string(), words);
        assert!(!dest.exists());
    }
    drop(rebuild);
    // One that is over in time is sat out, and somebody who only saves is as well.
    for holder in [IndexHolder::Rebuild, IndexHolder::Saving] {
        let state = world.state.clone();
        let (tell, is_in) = channel();
        let short = std::thread::spawn(move || {
            let _claim = state.claim_index(holder).unwrap();
            tell.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(400));
        });
        is_in.recv().unwrap();
        export(&world, &dest, |_, _| ()).unwrap();
        short.join().unwrap();
        fits_together(&unpacked(&world, &dest), KEY);
        std::fs::remove_dir_all(world.dir.path().join("the copy-unpacked")).unwrap();
    }
}

/// Somebody deletes everything they had outside PM. What they are told to do then works, whatever it was,
/// and a chat of theirs goes on.
#[test]
fn a_vault_whose_files_were_all_deleted_can_be_copied_after_a_rebuild() {
    let world = at_work();
    import(&world.state, &world.file("walrus.png")).unwrap();
    let chat = world.one::<i64>("SELECT conversation_id FROM chat_sessions");
    let folder = world.state.markdown_io_to_read().unwrap().0;
    for file in walkdir_files(&folder) {
        std::fs::remove_file(file).unwrap();
    }
    let dest = world.dir.path().join("the copy");
    let refused = export(&world, &dest, |_, _| ()).unwrap_err().to_string();
    let step = "If you deleted them yourself, rebuild the search index in the Documents tab, then try again.";
    assert!(refused.ends_with(step), "{refused}");
    // What a Rebuild does about files that have gone. (The Documents list's own look does nothing here:
    // it found no Markdown.)
    sweep_after_rebuild(&world.state.conn().unwrap(), &folder).unwrap();
    assert!(files_named_in(&world.state.conn().unwrap()).is_empty());
    export(&world, &dest, |_, _| ()).unwrap();
    record(&world.state, world.exchange(Some(chat))).unwrap();
    assert!(world.transcript().contains(ANSWERED));
    world.is_whole();
}

/// With the folder itself gone a Rebuild stops at once, so that isn't what they are told to do first.
#[test]
fn a_vault_without_its_folder_of_notes_says_what_works() {
    let world = at_work();
    let folder = world.state.markdown_io_to_read().unwrap().0;
    let aside = world.dir.path().join("aside");
    std::fs::rename(&folder, &aside).unwrap();
    assert!(walk_vault_markdown(&folder).is_err());
    let dest = world.dir.path().join("the copy");
    let refused = back_up(&world, &dest, || ()).unwrap_err().to_string();
    let says = format!(
        "nothing was saved: PM can't find the folder your notes are in, which should be {}. If you moved it \
         or gave it another name, put it back and try again. If you deleted it yourself, restart PM, which \
         makes a new one, rebuild the search index in the Documents tab, then try again.",
        folder.display()
    );
    assert_eq!(refused, says);
    // Put back.
    std::fs::rename(&aside, &folder).unwrap();
    export(&world, &dest, |_, _| ()).unwrap();
    // Deleted: what a start does, and then a Rebuild.
    std::fs::remove_dir_all(&folder).unwrap();
    std::fs::create_dir_all(&folder).unwrap();
    assert!(walk_vault_markdown(&folder).unwrap().0.is_empty());
    sweep_after_rebuild(&world.state.conn().unwrap(), &folder).unwrap();
    export(&world, &dest, |_, _| ()).unwrap();
}

/// A chat's file goes away and comes back: the chat is what it was, after a Rebuild with the file away as well.
#[test]
fn a_chat_whose_file_comes_back_has_it_again() {
    let world = at_work();
    let chat = world.one::<i64>("SELECT conversation_id FROM chat_sessions");
    let path: String = world.one("SELECT vault_path FROM chat_sessions");
    let (folder, cipher) = world.state.markdown_io_to_read().unwrap();
    let (file, aside) = (folder.join(&path), world.dir.path().join("aside.md"));
    let named = || world.one::<Option<String>>("SELECT vault_path FROM chat_sessions");
    let documents =
        || world.one::<i64>("SELECT count(*) FROM documents WHERE source_type = 'chat'");
    let rebuilt =
        |file: &Path, rel: &str| rebuild_chat(&world.state, &cipher, file, rel, "a pass").unwrap();

    std::fs::rename(&file, &aside).unwrap();
    // The Documents list's own look, which nobody asked for, leaves the chat its path.
    sweep_deleted_vault_files(&world.state.conn().unwrap(), &folder).unwrap();
    assert_eq!((named(), documents()), (Some(path.clone()), 0));
    sweep_after_rebuild(&world.state.conn().unwrap(), &folder).unwrap();
    assert_eq!(named(), None);

    // Under another name it may be anybody's copy.
    let copy = folder.join("chats/a copy.md");
    std::fs::copy(&aside, &copy).unwrap();
    assert!(rebuilt(&copy, "chats/a copy.md").is_none());
    assert_eq!(named(), None);
    std::fs::remove_file(&copy).unwrap();

    std::fs::rename(&aside, &file).unwrap();
    rebuilt(&file, &path).expect("it has a document again");
    assert_eq!((named(), documents()), (Some(path.clone()), 1));
    // Once it has one, no other takes its place.
    rebuilt(&file, "chats/elsewhere.md");
    assert_eq!(named(), Some(path));
    world.is_whole();

    chat::delete_conversation_inner(&world.state.conn().unwrap(), &folder, chat).unwrap();
    assert!(!file.exists());
    world.is_whole();
}

/// The export of readable documents says how many of them are done, and when it is stopped, that some are in
/// the folder.
#[test]
fn a_plain_export_says_how_far_it_is() {
    use std::sync::atomic::Ordering::SeqCst;
    let world = at_work();
    let _slot = world.state.claim_backup_slot().unwrap();
    let mut told = Vec::new();
    let to = world.dir.path().join("plain");
    let report = |phase, done| {
        assert_eq!(phase, BackupPhase::Snapshot);
        told.push(done);
    };
    let files = commands::export_markdown_to(&world.state, &to, report).unwrap();
    assert_eq!(files, 3);
    assert_eq!(told, [0.33, 0.66]);
    for (at, words) in [
        (0.33, "Export cancelled. The files that were exported by then are still in the folder you chose."),
        (0.0, "Export cancelled."),
    ] {
        world.state.backup_cancel.store(at == 0.0, SeqCst);
        let stop = |_, done| world.state.backup_cancel.store(done >= at, SeqCst);
        let ended = commands::export_markdown_to(&world.state, &to, stop);
        assert_eq!(ended.unwrap_err().to_string(), words);
    }
}

/// However a copy ends early, nothing is left of it, what was at its destination is still there, and
/// nothing is claimed any more. It says why.
#[test]
fn a_copy_that_is_ended_leaves_nothing_behind() {
    use std::sync::atomic::Ordering::SeqCst;

    use crate::lock_session as session;
    use crate::vault::lock;
    let gone = |copied: &str, again: &str| {
        format!(
            "Your vault went to PM in another account while it was being {copied}, so nothing was saved. \
             {again} when you have it back."
        )
    };
    let backup = || ("Backup cancelled.", gone("backed up", "Back up again"));
    let export = || ("Export cancelled.", gone("exported", "Export it again"));
    let copies = [
        ("a backup", At::Store, backup()),
        ("a backup", At::Pack, backup()),
        ("a backup for the cloud", At::Strip, backup()),
        ("an export", At::Store, export()),
        ("an export", At::Strip, export()),
    ];
    let end_each_way = |(what, at, (cancelled, gone)): &(&str, At, (&str, String))| {
        for how in ["stopped", "panicked", "handed over", "lost"] {
            let world = World::new();
            for n in 0..5 {
                note(&world.state, &n.to_string(), "Fish.").unwrap();
            }
            let (state, data_dir) = (&world.state, world.data_dir());
            let root = state.rules_io().unwrap().0;
            session::take_the_lock_for_tests(state, &root);
            let folder = world.dir.path().join("copies of mine");
            std::fs::create_dir(&folder).unwrap();
            let dest = folder.join("the last one");
            std::fs::write(&dest, "an older one").unwrap();

            let mut handing_over = None;
            let meanwhile = || match how {
                "stopped" => state.backup_cancel.store(true, SeqCst),
                "panicked" => panic!("on purpose"),
                "handed over" => {
                    let (state, root) = (state.clone(), root.clone());
                    let ticking = move || session::hands_over_for_tests(&state, &root);
                    let ticking = std::thread::spawn(ticking);
                    let begins = || world.state.index_holder() == Some(IndexHolder::HandOff);
                    while !begins() && !ticking.is_finished() {
                        std::thread::sleep(Duration::from_millis(1));
                    }
                    handing_over = Some(ticking);
                }
                _ => {
                    session::sleep_for_tests(state, 3600);
                    lock::acquire(&root, "other", "Ramit").unwrap();
                    assert!(session::finds_it_lost_for_tests(state, &root));
                }
            };
            let copying = std::panic::AssertUnwindSafe(|| match *what {
                "a backup" => back_up_while(&world, Some(&dest), *at, meanwhile).map(drop),
                "an export" => export_while(&world, &dest, *at, meanwhile),
                _ => back_up_while(&world, None, *at, meanwhile).map(drop),
            });
            let ended = std::panic::catch_unwind(copying);
            // Once it has its copy it needs nothing of the vault, so somebody else may have that.
            let goes_on = *at != At::Store && matches!(how, "handed over" | "lost");
            let is_new = goes_on && *what != "a backup for the cloud";
            let what = format!("{what}, {how} at {at:?}");
            match (how, ended) {
                ("panicked", Err(_)) => {}
                ("stopped", Ok(Err(e))) => assert_eq!(e.to_string(), *cancelled),
                (_, Ok(Ok(()))) if goes_on => {}
                (_, Ok(Err(e))) if !goes_on => assert_eq!(&e.to_string(), gone, "{what}"),
                (_, ended) => panic!("{what}: {ended:?}"),
            }
            // It went by itself, and not when nobody waited for it any longer.
            if let Some(handing_over) = handing_over {
                assert_eq!(handing_over.join().unwrap(), Some(true), "{what}");
            }

            if is_new {
                fits_together(&unpacked(&world, &dest), KEY);
            } else {
                assert_eq!(std::fs::read(&dest).unwrap(), b"an older one");
            }
            assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1, "{what}");
            let work = std::fs::read_dir(data_dir.join(strip::WORK_DIR)).unwrap();
            assert_eq!(work.count(), 0, "{what}");
            assert!(!state.vault_in_use());
            drop(state.claim_backup_slot().unwrap());
            if matches!(how, "stopped" | "panicked") {
                back_up(&world, &dest, || ()).unwrap();
                unpacked(&world, &dest);
                apply(state, &data_dir, Change::Key).unwrap();
                world.is_whole();
            } else {
                assert!(!state.is_unlocked());
                drop(migrate::claim_vault_change(state).unwrap());
            }
        }
    };
    // Side by side: each has a vault of its own, and most of the time goes to PM's own flushes.
    let end_each_way = &end_each_way;
    std::thread::scope(|threads| {
        for copy in &copies {
            threads.spawn(move || end_each_way(copy));
        }
    });
}

/// Nor does it keep anybody waiting while it copies the files, or while it waits for somebody else to be done
/// with theirs.
#[test]
fn a_copy_of_the_files_is_ended_as_well() {
    use std::sync::atomic::Ordering::SeqCst;

    use crate::lock_session as session;
    side_by_side(&["stopped", "handed over"], |how| {
        for n in 0..files_to_copy(&at_work()) + 3 {
            let world = Rc::new(at_work());
            let (state, root) = (world.state.clone(), world.state.rules_io().unwrap().0);
            session::take_the_lock_for_tests(&state, &root);
            let handing_over = Rc::new(Cell::new(None));
            let started = handing_over.clone();
            let came = at_moment(n, move || {
                if how == "stopped" {
                    return state.backup_cancel.store(true, SeqCst);
                }
                let ticks = state.clone();
                started.set(Some(std::thread::spawn(move || {
                    session::hands_over_for_tests(&ticks, &root)
                })));
                while state.index_holder() != Some(IndexHolder::HandOff) {
                    std::thread::sleep(Duration::from_millis(1));
                }
            });
            let dest = world.dir.path().join("the copy");
            let ended = export(&world, &dest, |_, _| ()).unwrap_err().to_string();
            vault::EACH_MOMENT.set(None);
            assert!(came.get());
            let handing_over = handing_over.take().map(|it| it.join().unwrap());
            assert_eq!(handing_over, (how != "stopped").then_some(Some(true)));
            if how == "stopped" {
                assert_eq!(ended, "Export cancelled.");
            } else {
                assert!(ended.contains("another account while it was being exported"));
            }
            assert!(!dest.exists());
            let work = std::fs::read_dir(world.data_dir().join(strip::WORK_DIR)).unwrap();
            assert_eq!(work.count(), 0);
        }
    });
}

/// Never started in the middle of one, when even the vault's settings could be of either side, nor after
/// one that stopped: the next launch puts the vault back, so there is nothing to back up before it.
#[test]
fn a_backup_does_not_start_while_the_vault_changes() {
    let world = World::new();
    let dest = world.dir.path().join("vault.pmbackup");
    let refused = |because: IndexHolder| {
        for copy in [
            back_up(&world, &dest, || ()),
            export_all(&world, &dest, || ()),
        ] {
            assert_eq!(copy.unwrap_err().to_string(), because.busy_message());
        }
        assert!(!dest.exists());
        drop(world.state.claim_backup_slot().unwrap());
    };
    let change = migrate::claim_vault_change(&world.state).unwrap();
    refused(IndexHolder::VaultChange);
    drop(change);

    let (_, go_on) = world.stop_half_way();
    go_on.send(false).unwrap();
    apply(&world.state, &world.data_dir(), Change::Key).unwrap_err();
    refused(IndexHolder::VaultChangeFailed);
}

// --- what a change leaves for the next launch ------------------------------------------------------

/// The backup is on disk before the journal says that it is there, and the converted files' folders
/// before the journal says that they are converted: each once, however many files it has.
#[cfg(unix)]
#[test]
fn a_change_flushes_what_its_journal_speaks_of_first() {
    use crate::vault::SYNCED;
    let world = World::new();
    for n in 0..3 {
        note(&world.state, &n.to_string(), "Fish.").unwrap();
    }
    world.chat(true);
    let folder = world.state.markdown_io_to_read().unwrap().0;
    let (data_dir, backup) = (world.data_dir(), migrate::backup_dir(&world.data_dir()));
    SYNCED.with_borrow_mut(Vec::clear);
    apply(&world.state, &data_dir, Change::Key).unwrap();
    SYNCED.with_borrow(|seen| {
        let at = |path: &Path| {
            let found = seen.iter().position(|p| p == path);
            found.unwrap_or_else(|| panic!("{} was not flushed", path.display()))
        };
        // The journal is written with `write_atomic`, which flushes its folder.
        let journal: Vec<usize> = (0..seen.len()).filter(|i| seen[*i] == data_dir).collect();
        // The first names no backup yet, and the fifth names it no more. Then it goes, and then the journal.
        let [rekeying, named, converting, finalizing, done, gone, cleared] = journal[..] else {
            panic!("{journal:?}");
        };
        assert!(rekeying < named && named < converting);
        assert!(finalizing < done && done < gone && gone < cleared);
        let in_the_backup = seen.iter().filter(|p| p.starts_with(&backup)).count();
        // The store, the settings, five documents, and the folders.
        assert!(in_the_backup >= 7 + 3, "{in_the_backup}");
        assert!(at(&backup.join(vault::DB_FILENAME)) < rekeying && at(&backup) < rekeying);
        for converted in [folder.clone(), folder.join(CHATS_SUBDIR)] {
            assert_eq!(seen.iter().filter(|p| **p == converted).count(), 1);
            let at = at(&converted);
            assert!(converting < at && at < finalizing);
        }
    });
}

/// What the next launch does: before it opens a store, then in its window if there is more to do, and once
/// the vault is open.
fn next_launch(world: &World) -> Result<Option<String>> {
    next_launch_if(world, &|_| true)
}

/// The same with only the places that this says answering.
fn next_launch_if(world: &World, answers: &dyn Fn(&Path) -> bool) -> Result<Option<String>> {
    let ask = |patient| {
        let ask = crate::vault::recover::Asking {
            now_at: &|| Ok(world.place()),
            look: &|root, look, other| {
                vault::whole::check(root, &[key_for(root).into()], look, other)
            },
            may_look: &|_| false,
            answers,
            patient,
        };
        crate::vault::recover::recover_in(&world.data_dir(), &ask)
    };
    let told = match ask(false) {
        Err(Error::Vault(fault)) if fault.code == VaultFaultCode::PuttingRight => ask(true),
        done => done,
    }?;
    let root = world.place();
    let conn = crate::db::open(&root.join(vault::DB_FILENAME), key_for(&root))?;
    assert_eq!(vault::kept::settle(&world.data_dir(), &root, &conn)?, None);
    Ok(told)
}

/// The one of the two keys that opens the store there, as PM finds it out.
fn key_for(root: &Path) -> &'static str {
    let opens = |key| crate::db::open_to_look(&root.join(vault::DB_FILENAME), key).is_ok();
    if !opens(KEY) && opens(OTHER_KEY) {
        OTHER_KEY
    } else {
        KEY
    }
}

/// The texts of the vault at `root`, or of a copy of one, by name. None if it isn't whole.
fn texts_at(root: &Path) -> Option<HashMap<String, String>> {
    let key = key_for(root);
    let everything = vault::whole::Look::Everything;
    if vault::whole::check(root, &[key.into()], everything, None) != vault::whole::Verdict::Whole {
        return None;
    }
    let meta = vault::load_meta(root).unwrap().unwrap();
    let master = vault::master_from_db_key_hex(key).unwrap();
    let cipher = MarkdownCipher::from_meta(&meta, &master);
    let conn = crate::db::open_to_look(&root.join(vault::DB_FILENAME), key).unwrap();
    let mut stmt = conn
        .prepare("SELECT vault_path FROM documents ORDER BY id")
        .unwrap();
    let named = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
    let texts = named.map(|name| {
        let name = name.unwrap();
        let bytes = cipher.read_bytes(&root.join("vault").join(&name)).unwrap();
        let text = String::from_utf8(bytes).unwrap();
        (MarkdownCipher::logical_name(&name), text)
    });
    Some(texts.collect())
}

impl World {
    /// The folder this profile's vault is in, by what is on disk.
    fn place(&self) -> PathBuf {
        let pointer = vault::pointer::load(&self.data_dir()).unwrap();
        pointer.map_or(self.dir.path().join("vault-root"), |p| p.vault_root)
    }

    /// Run `this`, and keep what is on disk at every point where a crash could stop it.
    fn at_each_moment(&self, this: impl FnOnce()) -> Vec<tempfile::TempDir> {
        let moments = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let (seen, from) = (moments.clone(), self.dir.path().to_path_buf());
        vault::EACH_MOMENT.set(Some(Box::new(move || {
            let moment = tempfile::tempdir().unwrap();
            for part in ["vault-root", "data"] {
                migrate::copy_tree_verified(&from.join(part), &moment.path().join(part)).unwrap();
            }
            seen.borrow_mut().push(moment);
        })));
        this();
        vault::EACH_MOMENT.set(None);
        moments.take()
    }

    /// The disk as it was at `moment`.
    fn go_back_to(&self, moment: &tempfile::TempDir) {
        for part in ["vault-root", "data"] {
            let _ = std::fs::remove_dir_all(self.dir.path().join(part));
            migrate::copy_tree_verified(&moment.path().join(part), &self.dir.path().join(part))
                .unwrap();
        }
    }

    /// The vault on disk is in one place and one key, with everything in it that there was, open to
    /// everybody, and nothing is left of the change. Its texts, by name.
    fn is_put_right(&self) -> HashMap<String, String> {
        let root = self.place();
        for place in [
            self.dir.path().join("vault-root"),
            self.data_dir().join("moved"),
        ] {
            assert_eq!(place.join(vault::DB_FILENAME).exists(), place == root);
            vault::lock::refuse_half_changed(&place).unwrap();
        }
        assert!(migrate::read_journal(&self.data_dir()).unwrap().is_none());
        assert!(!migrate::backup_dir(&self.data_dir()).exists());
        assert_eq!(vault::kept::all_kept(&self.data_dir()), [] as [PathBuf; 0]);
        texts_at(&root).unwrap()
    }

    /// Whether there is a whole vault on this disk, or a whole copy of one, with all of `texts`.
    fn has_a_whole_one(&self, texts: &HashMap<String, String>) -> bool {
        let data = self.data_dir();
        [
            self.dir.path().join("vault-root"),
            data.join("moved"),
            migrate::backup_dir(&data),
        ]
        .iter()
        .any(|place| texts_at(place).as_ref() == Some(texts))
    }
}

/// A change can be stopped between any two of its writes and in the middle of each file it copies, and so
/// can the launch that puts it right. There is a whole vault on the disk at every one of those moments, or a
/// whole copy of one, and the launch after that always ends with the old one or the new one.
#[test]
fn wherever_a_change_stops_the_vault_can_be_put_right() {
    with_every_change(&["shared", "nobody else's"], |whose, change| {
        let world = World::new();
        import(&world.state, &world.file("walrus.png")).unwrap();
        world.chat(true);
        if whose == "shared" {
            let root = world.state.rules_io().unwrap().0;
            crate::lock_session::take_the_lock_for_tests(&world.state, &root);
        }
        let moments = world.at_each_moment(|| {
            apply(&world.state, &world.data_dir(), change).unwrap();
        });
        drop(world.state.take_conn().unwrap());
        assert!(moments.len() > 5, "{}", moments.len());

        let texts = {
            next_launch(&world).unwrap();
            // A move leaves its lock at the old place to the session, which goes over next.
            world.is_put_right()
        };
        assert_eq!(texts.len(), 3);
        let mut kept = BTreeSet::new();
        for moment in &moments {
            world.go_back_to(moment);
            assert!(world.has_a_whole_one(&texts));
            let again = world.at_each_moment(|| {
                next_launch(&world).unwrap();
            });
            assert_eq!(world.is_put_right(), texts);
            let now = vault::load_meta(&world.place()).unwrap().unwrap();
            kept.insert((
                now.markdown.encryption == MarkdownEncryption::None,
                world.place(),
                key_for(&world.place()),
            ));
            for stopped_again in &again {
                world.go_back_to(stopped_again);
                assert!(world.has_a_whole_one(&texts));
                next_launch(&world).unwrap();
                assert_eq!(world.is_put_right(), texts);
            }
        }
        assert_eq!(kept.len(), 2, "some were undone and some were done");
    });
}

/// "Close PM's data" over a real box, and the keychain as this account has it. PM can stop at any moment of
/// turning it on, of a clean-up or a move of a vault that it closes, and of the launch after that. What comes
/// next asks for no more than the password, loses nothing, and leaves no key of a closed vault in the keychain.
#[cfg(not(windows))]
mod closed {
    use super::*;
    use crate::secrets;
    use crate::vault::lock_box::{cheap_params, LockBox, Opener, RecoveryCode};
    use crate::vault::recover::{recover_in, with_the_kept_keys, with_what_was_typed, Asking};
    use crate::vault::{clean_up, held, kept, old, VaultMeta};

    const TYPED: &str = "four blue pelicans";

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Doing {
        TurningOn,
        CleaningUp,
        Moving,
    }

    /// The vault with its settings, whose key only the box has, if it `is_closed` already. Otherwise it is in
    /// the keychain.
    fn world(is_closed: bool) -> (World, VaultMeta, RecoveryCode) {
        secrets::pretend_keychain();
        let world = World::new();
        world.chat(true);
        let root = world.place();
        let code = RecoveryCode::random().unwrap();
        std::fs::create_dir_all(world.data_dir()).unwrap();
        // Or a launch would let go of the device key that every test of this run has.
        std::fs::write(
            world
                .data_dir()
                .join(vault::pointer::RETIRED_POINTER_FILENAME),
            "not to be read",
        )
        .unwrap();
        if is_closed {
            let master = vault::master_from_db_key_hex(KEY).unwrap();
            vault::change_meta(&root, &master, |meta| {
                let id = meta.vault_id.clone();
                let (made, own) = LockBox::new(&id, &master, TYPED, &code, &cheap_params())?;
                meta.lock_box = Some(made);
                held::hold_box_key(&id, own);
                Ok(())
            })
            .unwrap();
        }
        let meta = vault::load_meta(&root).unwrap().unwrap();
        (world, meta, code)
    }

    /// What `migrate_vault` does for it, all but the keychain, which is left to the next launch.
    fn change(world: &World, before: &VaultMeta, code: &RecoveryCode, doing: Doing) {
        if doing == Doing::Moving {
            return apply(&world.state, &world.data_dir(), Change::Place).unwrap();
        }
        let id = &before.vault_id;
        let next = vault::master_from_db_key_hex(OTHER_KEY).unwrap();
        let the_box = match &before.lock_box {
            None => {
                LockBox::new(id, &next, TYPED, code, &cheap_params())
                    .unwrap()
                    .0
            }
            Some(there) => {
                let own = held::box_key(id).unwrap();
                there.with_vault_key(id, &own, &next).unwrap()
            }
        };
        let mut after = before.clone();
        after.meta_mac = None;
        after.lock_box = Some(the_box);
        let claim = migrate::claim_vault_change(&world.state).unwrap();
        let changed = migrate::change_in_place(
            claim,
            &world.data_dir(),
            &vault::resolve_layout(&world.place(), None),
            None,
            (before, &KEY.into()),
            (&after, &OTHER_KEY.into()),
            true,
        );
        drop(changed.unwrap());
    }

    fn put_right(world: &World, typed: Option<&str>) -> Result<Option<String>> {
        let ask = |patient| {
            let ask = Asking {
                now_at: &|| Ok(world.place()),
                look: &|root, look, other| match typed {
                    None => with_the_kept_keys(root, look, other),
                    Some(typed) => with_what_was_typed(root, look, other, typed),
                },
                may_look: &|_| false,
                answers: &|_| true,
                patient,
            };
            recover_in(&world.data_dir(), &ask)
        };
        match ask(false) {
            Err(Error::Vault(fault)) if fault.code == VaultFaultCode::PuttingRight => ask(true),
            done => done,
        }
    }

    /// PM starts, and somebody opens it. Whether that needed the password.
    fn launch(world: &World, id: &str) -> bool {
        held::let_go(id);
        let before = put_right(world, None);
        let meta = vault::load_meta(&world.place()).unwrap().unwrap();
        let needs_it = before.is_err() || vault::current_db_key(&meta).unwrap().is_none();
        if needs_it {
            if before.is_err() {
                put_right(world, Some(TYPED)).unwrap();
            }
            let meta = vault::load_meta(&world.place()).unwrap().unwrap();
            assert!(!held::open_with(&meta, "four blue pelican").unwrap());
            assert!(held::open_with(&meta, TYPED).unwrap());
            // As `open_again` does, for what had to wait for it.
            put_right(world, None).unwrap();
        }
        let (root, data) = (world.place(), world.data_dir());
        let meta = vault::load_meta(&root).unwrap().unwrap();
        let (conn, _, _) = vault::open_at_boot(&vault::resolve_layout(&root, None), &meta)
            .unwrap()
            .expect("it opens");
        assert_eq!(kept::settle(&data, &root, &conn).unwrap(), None);
        clean_up::settle(&data, &root).unwrap();
        old::keep_their_keys(&data, &secrets::keep_vault_key_for);
        needs_it
    }

    #[test]
    fn wherever_it_stops_the_password_opens_the_vault_and_nothing_else_does() {
        side_by_side(
            &[Doing::TurningOn, Doing::CleaningUp, Doing::Moving],
            |doing| {
                let (world, before, code) = world(doing != Doing::TurningOn);
                let id = before.vault_id.clone();
                let keychain_as_it_was = || {
                    secrets::clear_cached_vault_key(&id).unwrap();
                    if doing == Doing::TurningOn {
                        secrets::set_cached_vault_key(&id, KEY).unwrap();
                    }
                };
                keychain_as_it_was();
                let moments = world.at_each_moment(|| change(&world, &before, &code, doing));
                drop(world.state.take_conn().unwrap());
                assert!(moments.len() > 5, "{}", moments.len());
                launch(&world, &id);
                let texts = world.is_put_right();
                assert_eq!(texts.len(), 2);

                let is_settled = || {
                    assert_eq!(world.is_put_right(), texts);
                    let meta = vault::load_meta(&world.place()).unwrap().unwrap();
                    held::let_go(&id);
                    let Some(the_box) = &meta.lock_box else {
                        assert_eq!(doing, Doing::TurningOn);
                        let key = vault::current_db_key(&meta).unwrap().unwrap();
                        assert_eq!(key.expose(), KEY);
                        return false;
                    };
                    assert!(secrets::get_cached_vault_key(&id).unwrap().is_none());
                    assert!(secrets::next_vault_key(&id).unwrap().is_none());
                    assert!(secrets::kept_vault_keys(&id).is_empty());
                    assert!(vault::current_db_key(&meta).unwrap().is_none());
                    let written = code.groups().join(" ");
                    let own = the_box.open(&id, Opener::RecoveryCode, &written).unwrap();
                    let key = the_box.vault_key(&id, &own.unwrap()).unwrap();
                    assert_eq!(vault::db_key_hex(&key).expose(), key_for(&world.place()));
                    true
                };
                let mut ends = BTreeSet::new();
                for moment in &moments {
                    world.go_back_to(moment);
                    keychain_as_it_was();
                    let mut needed = false;
                    let again = world.at_each_moment(|| needed = launch(&world, &id));
                    let closes = is_settled();
                    assert_eq!(
                        needed, closes,
                        "asked for what it didn't need, or the other way"
                    );
                    ends.insert((closes, key_for(&world.place()), world.place()));
                    for stopped_again in &again {
                        world.go_back_to(stopped_again);
                        keychain_as_it_was();
                        launch(&world, &id);
                        is_settled();
                    }
                }
                assert_eq!(ends.len(), 2, "some were undone and some were done");
            },
        );
    }

    /// Whoever has the backup and what opens that needs no more, as they may have lost the other.
    #[test]
    fn a_backup_of_it_opens_without_the_password() {
        let (world, before, _) = world(true);
        let dest = world.dir.path().join("a backup");
        back_up(&world, &dest, || ()).unwrap();
        let copy = unpacked(&world, &dest);
        let meta = vault::load_meta(&copy).unwrap().unwrap();
        assert!(before.lock_box.is_some() && meta.lock_box.is_none());
        let master = vault::master_from_db_key_hex(KEY).unwrap();
        let report = vault::authenticate_meta(&copy, &meta, &master).unwrap();
        assert!(!report.needs_warning(), "{report:?}");
        held::let_go(&before.vault_id);
    }
}

/// Encrypting a private vault's files leaves no plain copy of them behind, and going back gives the same
/// files, saved photos too.
#[test]
fn the_files_of_a_private_vault_are_encrypted_and_plain_again() {
    let world = World::new();
    import(&world.state, &world.file("walrus.png")).unwrap();
    world.chat(true);
    let (root, data) = (world.place(), world.data_dir());
    let plain = texts_at(&root).unwrap();
    // One that another tool put there in another encoding doesn't stop the change, and comes out the same.
    let odd = root.join("vault").join("odd.md");
    std::fs::write(&odd, b"caf\xe9").unwrap();
    let words = "It was here before.";
    let says_it = |folder: &Path| {
        let files = walkdir_files(folder);
        files
            .iter()
            .filter(|f| {
                let bytes = std::fs::read(f).unwrap();
                bytes.windows(words.len()).any(|w| w == words.as_bytes())
            })
            .count()
    };
    assert_eq!(says_it(&root), 1);

    apply(&world.state, &data, Change::Files).unwrap();
    let (_, cipher) = world.state.markdown_io_to_read().unwrap();
    assert!(cipher.encryption_on() && !odd.exists());
    let hidden = odd.with_file_name("odd.md.pmenc");
    assert_eq!(cipher.read_bytes(&hidden).unwrap(), b"caf\xe9");
    std::fs::remove_file(&hidden).unwrap();
    world.is_whole();
    assert_eq!(texts_at(&root).unwrap(), plain);
    assert_eq!((says_it(&root), says_it(&data)), (0, 0));
    // What is written from now on is encrypted as well.
    note(&world.state, "second", "It came later.").unwrap();
    world.is_whole();

    apply(&world.state, &data, Change::Files).unwrap();
    assert!(!world.state.markdown_io_to_read().unwrap().1.encryption_on());
    world.is_whole();
    let after = texts_at(&root).unwrap();
    assert_eq!(after.len(), plain.len() + 1);
    assert!(plain
        .iter()
        .all(|(name, text)| after.get(name) == Some(text)));
}

/// A clean-up leaves nothing of what was deleted in the store, whether or not PM wipes what it deletes: no row,
/// no word and no unused page. What there is stays, and the old key opens nothing any more.
#[test]
fn a_clean_up_leaves_only_what_there_is() {
    let world = World::new();
    world.chat(true);
    let (root, data) = (world.place(), world.data_dir());
    let store = root.join(vault::DB_FILENAME);
    let word = {
        let conn = world.state.conn().unwrap();
        crate::db::apply_wipe_on_delete(&conn, false).unwrap();
        let word = crate::db::plant_a_word_a_merge_keeps(&conn);
        for n in 0..400 {
            let text = format!("The pelican's secret {n} {}", "x".repeat(4000));
            conn.execute("INSERT INTO conversations(title) VALUES (?1)", [text])
                .unwrap();
        }
        conn.execute("DELETE FROM conversations WHERE title LIKE '%pelican%'", [])
            .unwrap();
        crate::db::empty_wal(&conn, true).unwrap();
        word
    };
    let texts = texts_at(&root).unwrap();
    let version: i64 = world.one("PRAGMA user_version");
    let before = std::fs::metadata(&store).unwrap().len();
    let unused = || world.one::<i64>("PRAGMA freelist_count");
    assert!(unused() > 300, "{}", unused());
    let kept_word = |conn: &Connection| {
        let mut stmt = conn.prepare("SELECT block FROM chunks_fts_data").unwrap();
        let blocks = stmt.query_map([], |r| r.get::<_, Vec<u8>>(0)).unwrap();
        let word = word.as_bytes();
        let found = blocks
            .map(|block| block.unwrap())
            .any(|block| block.windows(word.len()).any(|there| there == word));
        found
    };
    assert!(kept_word(&world.state.conn().unwrap()));

    apply(&world.state, &data, Change::CleanUp).unwrap();

    let after = std::fs::metadata(&store).unwrap().len();
    // An empty store is some MB long as well.
    assert!(before - after > 1_500_000, "{before} to {after}");
    {
        let conn = world.state.conn().unwrap();
        assert!(!kept_word(&conn));
        let sound: String = conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sound, "ok");
    }
    assert_eq!(unused(), 0);
    assert_eq!(world.one::<i64>("PRAGMA user_version"), version);
    assert_eq!(world.one::<String>("PRAGMA journal_mode"), "wal");
    assert!(crate::db::open_to_look(&store, KEY).is_err());
    assert_eq!(texts_at(&root).unwrap(), texts);
    assert!(!world.state.markdown_io_to_read().unwrap().1.encryption_on());
    assert!(!migrate::backup_dir(&data).exists());
    // And it goes on being PM's store.
    note(&world.state, "second", "It came later.").unwrap();
    world.is_whole();
}

fn walkdir_files(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .flat_map(|e| match e.unwrap().path() {
            dir if dir.is_dir() => walkdir_files(&dir),
            file => vec![file],
        })
        .collect()
}

/// The computer can sleep anywhere in a move, for longer than anybody waits. From before the first file is
/// copied until the old place is empty, the lock there says that nobody may take the vault.
#[test]
fn a_vault_on_the_move_is_nobody_elses() {
    let world = World::new();
    let root = world.state.rules_io().unwrap().0;
    crate::lock_session::take_the_lock_for_tests(&world.state, &root);
    let moments = world.at_each_moment(|| {
        apply(&world.state, &world.data_dir(), Change::Place).unwrap();
    });
    let mut before_the_copy = 0;
    for moment in &moments {
        let old = moment.path().join("vault-root");
        let begun = moment.path().join("data").join("moved").exists();
        let refused = vault::lock::refuse_half_changed(&old).is_err();
        before_the_copy += usize::from(refused && !begun);
        assert!(refused || !begun || !old.join(vault::DB_FILENAME).exists());
    }
    assert!(before_the_copy > 0);
}

/// A panic in the middle leaves the vault as half-changed as an error does, and is no more over.
#[test]
fn a_change_that_panics_half_way_is_not_let_go_of() {
    let world = World::new();
    let changing = std::panic::AssertUnwindSafe(|| {
        let data_dir = world.data_dir();
        vault::EACH_MOMENT.set(Some(Box::new(move || {
            assert!(!migrate::rollback_is_owed(&data_dir), "on purpose");
        })));
        let _ = apply(&world.state, &world.data_dir(), Change::Key);
    });
    std::panic::catch_unwind(changing).unwrap_err();
    assert_eq!(
        world.state.index_holder(),
        Some(IndexHolder::VaultChangeFailed)
    );
    assert!(migrate::rollback_is_owed(&world.data_dir()));
    next_launch(&world).unwrap();
    world.is_put_right();
}

/// A change that couldn't begin leaves no copy of the vault behind, and lets go.
#[test]
fn a_change_that_does_not_begin_leaves_nothing() {
    let world = World::new();
    let root = world.state.rules_io().unwrap().0;
    crate::lock_session::take_the_lock_for_tests(&world.state, &root);
    // The backup is made, and then its journal can't be written.
    std::fs::create_dir_all(world.data_dir().join(migrate::JOURNAL_FILENAME)).unwrap();
    apply(&world.state, &world.data_dir(), Change::Key).unwrap_err();
    assert!(!migrate::backup_dir(&world.data_dir()).exists());
    assert_eq!(world.state.index_holder(), None);
    vault::lock::refuse_half_changed(&root).unwrap();
    std::fs::remove_dir(world.data_dir().join(migrate::JOURNAL_FILENAME)).unwrap();
    apply(&world.state, &world.data_dir(), Change::Key).unwrap();
    world.is_whole();
}

/// A failure says to restart when there is something to undo, and only then.
#[test]
fn a_change_that_stops_says_whether_to_restart() {
    let restart = "Restart PM now. Anything you do before then will be undone.";
    let world = World::new();
    // Nowhere to write the journal: nothing has changed.
    let in_the_way = world.data_dir().join(migrate::JOURNAL_FILENAME);
    std::fs::create_dir_all(&in_the_way).unwrap();
    let e = apply(&world.state, &world.data_dir(), Change::Key).unwrap_err();
    assert!(!e.to_string().contains(restart), "{e}");
    assert_eq!(world.state.index_holder(), None);

    std::fs::remove_dir(&in_the_way).unwrap();
    let (_half_way, go_on) = world.stop_half_way();
    go_on.send(false).unwrap();
    let e = apply(&world.state, &world.data_dir(), Change::Key).unwrap_err();
    assert!(e.to_string().ends_with(restart), "{e}");
    assert_eq!(
        world.state.index_holder(),
        Some(IndexHolder::VaultChangeFailed)
    );
}

/// "Permission denied" alone says nothing to somebody who has to do something about it.
#[cfg(unix)]
#[test]
fn a_change_that_stops_says_at_which_file() {
    use std::os::unix::fs::PermissionsExt;
    let world = World::new();
    let folder = world.state.rules_io().unwrap().0.join("vault");
    let let_write = |mode| {
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    let_write(0o500);
    let e = apply(&world.state, &world.data_dir(), Change::Key);
    let_write(0o700);
    let e = e.unwrap_err().to_string();
    assert!(e.contains("couldn't write a document at"), "{e}");
    assert!(e.contains(folder.to_str().unwrap()), "{e}");
    assert!(e.contains("Restart PM now"), "{e}");
}

/// An older PM doesn't know what the lock says, and can have taken it while this computer slept: then the
/// change isn't finished under it, and what happens next is for the next launch.
#[test]
fn a_change_does_not_finish_in_a_vault_somebody_else_has() {
    use crate::vault::lock;
    let world = World::new();
    let root = world.state.rules_io().unwrap().0;
    crate::lock_session::take_the_lock_for_tests(&world.state, &root);
    let settings = std::fs::read(vault::meta_path(&root)).unwrap();
    let (half_way, go_on) = world.stop_half_way();
    let (state, data_dir) = (world.state.clone(), world.data_dir());
    let changing = std::thread::spawn(move || apply(&state, &data_dir, Change::Key));
    half_way.recv().unwrap();
    let theirs = lock::acquire(&root, "other", "Ramit").unwrap();
    go_on.send(true).unwrap();
    let stopped = changing.join().unwrap().unwrap_err().to_string();
    assert!(stopped.contains("Somebody else took"), "{stopped}");
    assert!(stopped.contains("Restart PM"), "{stopped}");
    assert_eq!(std::fs::read(vault::meta_path(&root)).unwrap(), settings);
    assert_eq!(lock::read_lock(&root).unwrap(), Some(theirs));
    assert!(migrate::rollback_is_owed(&world.data_dir()));
}

/// What another account can have done to a shared vault while this computer slept, before it closed its PM
/// and took its lock file with it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Visit {
    Moved,
    ChangedTheKey,
    Wrote,
}

fn a_visit(root: &Path, what: Visit) {
    use crate::vault::lock;
    lock::acquire(root, "other", "Ramit").unwrap();
    let store = || crate::db::open(&root.join(vault::DB_FILENAME), KEY).unwrap();
    match what {
        Visit::Moved => migrate::delete_vault_artifacts(root),
        Visit::ChangedTheKey => crate::db::rekey(&store(), OTHER_KEY).unwrap(),
        Visit::Wrote => {
            let sql = "INSERT INTO conversations(title) VALUES ('Ramit was here')";
            store().execute(sql, []).unwrap();
        }
    }
    lock::release(root, "other").unwrap();
}

/// A PM that wakes up after such a visit finds no lock file, and its open store is one that has been left:
/// in a folder that was emptied, under a key that has gone, or without what they wrote. It isn't the writer
/// any more, leaves the folder as it is, and saves nothing that would be lost.
#[test]
fn a_pm_that_slept_through_a_visit_is_not_the_writer_any_more() {
    // Not what SQLite keeps beside an open store.
    let files = |root: &Path| -> BTreeSet<PathBuf> {
        let mut folders = vec![root.to_path_buf()];
        let mut found = BTreeSet::new();
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                let name = path.to_string_lossy();
                if path.is_dir() {
                    folders.push(path);
                } else if !name.ends_with("-wal") && !name.ends_with("-shm") {
                    found.insert(path);
                }
            }
        }
        found
    };
    for visit in [Visit::Moved, Visit::ChangedTheKey, Visit::Wrote] {
        if cfg!(windows) && visit == Visit::Moved {
            // The store that is open here can't be deleted there.
            continue;
        }
        let world = World::new();
        let exchange = world.exchange(None);
        let root = world.state.rules_io().unwrap().0;
        crate::lock_session::take_the_lock_for_tests(&world.state, &root);
        crate::lock_session::sleep_for_tests(&world.state, 3600);
        a_visit(&root, visit);
        let left = files(&root);
        let lost = crate::lock_session::finds_it_lost_for_tests(&world.state, &root);
        assert!(lost, "{visit:?}");
        assert!(record(&world.state, exchange).is_err(), "{visit:?}");
        assert_eq!(files(&root), left, "{visit:?}");
    }
}

/// The same in the middle of a change of its own, while it copies the vault before it touches anything: the
/// change doesn't begin, and neither it nor the next launch puts the copy back over what they wrote.
#[test]
fn a_change_does_not_begin_after_somebody_elses_visit() {
    let world = World::new();
    let root = world.state.rules_io().unwrap().0;
    let data_dir = world.data_dir();
    crate::lock_session::take_the_lock_for_tests(&world.state, &root);
    let (state, there, backup) = (
        world.state.clone(),
        root.clone(),
        migrate::backup_dir(&data_dir),
    );
    let been = std::rc::Rc::new(std::cell::Cell::new(false));
    let visited = been.clone();
    vault::EACH_MOMENT.set(Some(Box::new(move || {
        if backup.exists() && !visited.replace(true) {
            crate::lock_session::sleep_for_tests(&state, 3600);
            a_visit(&there, Visit::Wrote);
        }
    })));
    let refused = apply(&world.state, &data_dir, Change::Key);
    vault::EACH_MOMENT.set(None);
    let refused = refused.unwrap_err().to_string();
    assert!(
        been.get() && refused.contains("nothing was changed"),
        "{refused}"
    );
    assert!(crate::lock_session::finds_it_lost_for_tests(
        &world.state,
        &root
    ));
    next_launch(&world).unwrap();
    let conn = crate::db::open(&root.join(vault::DB_FILENAME), KEY).unwrap();
    let sql = "SELECT count(*) FROM conversations WHERE title = 'Ramit was here'";
    let there: i64 = conn.query_row(sql, [], |r| r.get(0)).unwrap();
    assert_eq!(there, 1, "it was undone");
}

/// The journal of a change that stopped is all that says the vault has to be put back. Neither another
/// change nor a move writes its own over it, if one is asked for before that is done.
#[test]
fn a_rollback_that_is_owed_is_not_forgotten_for_another_change() {
    with_every_change(&[()], |(), change| {
        let world = World::new();
        let data_dir = world.data_dir();
        let journal = migrate::MigrationJournal {
            stage: migrate::MigrationStage::Markdown,
            started_at: "2026-12-24T00:00:00Z".into(),
            from_root: world.place(),
            backup_dir: Some(migrate::backup_dir(&data_dir)),
            target_location: None,
            instance: None,
            about: None,
        };
        std::fs::create_dir_all(migrate::backup_dir(&data_dir)).unwrap();
        migrate::write_journal(&data_dir, &journal).unwrap();
        let file = data_dir.join(migrate::JOURNAL_FILENAME);
        let before = std::fs::read(&file).unwrap();
        let refused = apply(&world.state, &data_dir, change).unwrap_err();
        assert!(refused.to_string().contains("Restart PM"), "{refused}");
        assert_eq!(std::fs::read(&file).unwrap(), before);
        assert!(migrate::backup_dir(&data_dir).exists());
    });
}

/// `world`'s vault, moved to `to`.
fn move_to(world: &World, to: &Path) -> Result<()> {
    let (root, key) = (world.place(), KEY.into());
    let meta = vault::load_meta(&root)?.unwrap();
    let data_dir = world.data_dir();
    migrate::relocate(
        &world.state,
        &data_dir,
        &root,
        to,
        &meta,
        &key,
        false,
        &|| {},
    )
}

/// The next run of PM opens the vault at its first place.
fn open_again(world: &mut World) {
    let state = AppState::for_tests(world.dir.path(), KEY);
    let store = world.place().join(vault::DB_FILENAME);
    *state.db.lock().unwrap() = Some(crate::db::open(&store, KEY).unwrap());
    world.state = Arc::new(state);
}

/// PM stopped in a move of `world`'s vault to `to`, when everything was there, the settings too, and the pointer
/// didn't lead there yet.
fn stop_a_move(world: &World, to: &Path) {
    let moment = tempfile::tempdir().unwrap();
    let (from, at) = (world.dir.path().to_path_buf(), moment.path().join("all"));
    let (there, pointer) = (vault::meta_path(to), world.data_dir());
    let copy = at.clone();
    vault::EACH_MOMENT.set(Some(Box::new(move || {
        let moved = vault::pointer::load(&pointer).unwrap().is_some();
        if there.exists() && !moved && !copy.exists() {
            // PM renews its lock meanwhile, through a file that can be gone between the listing and the copy.
            let mut tries = 0;
            while let Err(e) = migrate::copy_tree_verified(&from, &copy) {
                tries += 1;
                assert!(tries < 20, "{e}");
                std::fs::remove_dir_all(&copy).unwrap();
            }
        }
    })));
    move_to(world, to).unwrap();
    vault::EACH_MOMENT.set(None);
    drop(world.state.take_conn().unwrap());
    for part in std::fs::read_dir(world.dir.path()).unwrap() {
        let part = part.unwrap().path();
        if part.is_dir() {
            std::fs::remove_dir_all(part).unwrap();
        } else {
            std::fs::remove_file(part).unwrap();
        }
    }
    migrate::copy_tree_verified(&at, world.dir.path()).unwrap();
    assert!(migrate::read_journal(&world.data_dir()).unwrap().is_some());
}

/// The settings come almost last, so what a move that stopped there left is the whole vault, and somebody can
/// find it, join it by hand and work in it. The same move is asked for again, before the next launch and after
/// it: what they wrote stays. If nobody has been there the copy goes at that launch, and the move works.
#[test]
fn a_move_that_is_tried_again_never_writes_over_a_vault_somebody_works_in() {
    for (joined, launched) in [(true, false), (true, true), (false, true)] {
        let what = format!("joined {joined}, launched {launched}");
        let mut world = World::new();
        let root = world.place();
        let mut meta = vault::load_meta(&root).unwrap().unwrap();
        meta.key_mode = vault::KeyMode::Passphrase;
        vault::store_meta(&root, &meta).unwrap();
        crate::lock_session::take_the_lock_for_tests(&world.state, &root);
        let to = world.dir.path().join("drive");
        stop_a_move(&world, &to);
        // The drive is silent, and the vault opens where it was.
        assert_eq!(next_launch_if(&world, &|at| at != to).unwrap(), None);
        vault::lock::refuse_half_changed(&root).unwrap();
        if joined {
            a_visit(&to, Visit::Wrote);
        }
        if launched {
            assert_eq!(next_launch(&world).unwrap(), None);
        }
        open_again(&mut world);
        let moved = move_to(&world, &to);
        assert_eq!(moved.is_err(), joined, "{what}");
        drop(world.state.take_conn());
        let sql = "SELECT count(*) FROM conversations WHERE title = 'Ramit was here'";
        let conn = crate::db::open(&to.join(vault::DB_FILENAME), KEY).unwrap();
        let theirs: i64 = conn.query_row(sql, [], |r| r.get(0)).unwrap();
        assert_eq!(theirs, i64::from(joined), "{what}");
        assert_eq!(root.join(vault::DB_FILENAME).exists(), joined, "{what}");
    }
}

/// A move stopped, its drive doesn't answer, and the vault is moved somewhere else or gets another key instead.
/// Nothing would speak of the half copy any more, so the person hears where it is.
#[test]
fn a_change_that_takes_the_place_of_a_stopped_move_says_what_that_left() {
    for moves in [false, true] {
        let mut world = World::new();
        let to = world.dir.path().join("drive");
        stop_a_move(&world, &to);
        // It is in a folder of its own, which the pointer names outside these tests.
        let pointer = vault::pointer::VaultPointer::new(world.place());
        vault::pointer::store(&world.data_dir(), &pointer).unwrap();
        assert_eq!(next_launch_if(&world, &|at| at != to).unwrap(), None);
        open_again(&mut world);
        if moves {
            move_to(&world, &world.dir.path().join("elsewhere")).unwrap();
        } else {
            let claim = migrate::claim_vault_change(&world.state).unwrap();
            drop(apply_under(claim, &world.data_dir(), Change::Key).unwrap());
        }
        let told = world.state.vault_notice().unwrap();
        assert!(told.contains(&*to.to_string_lossy()), "{told}");
        assert!(to.join(vault::DB_FILENAME).exists());
    }
}

/// The same stop, and then the store at the old place is lost and a new empty one begun there. The copy is the
/// only whole vault, and moving the empty one doesn't take its place.
#[test]
fn an_empty_store_never_takes_the_place_of_the_whole_one() {
    for silent in [false, true] {
        let mut world = World::new();
        let root = world.place();
        let texts = texts_at(&root).unwrap();
        assert!(!texts.is_empty());
        let to = world.dir.path().join("drive");
        stop_a_move(&world, &to);
        std::fs::remove_file(root.join(vault::DB_FILENAME)).unwrap();
        // The launch, which then finds no store and says so. Here opening it begins the empty one, after the
        // two steps that "Start a new empty store" has before that.
        let data_dir = world.data_dir();
        let ask = crate::vault::recover::Asking {
            now_at: &|| Ok(root.clone()),
            look: &|_, _, _| panic!("there is nothing to look at"),
            may_look: &|_| false,
            answers: &|at| !silent || at != to,
            patient: false,
        };
        crate::vault::recover::recover_in(&data_dir, &ask).unwrap();
        migrate::forget_a_move(&data_dir).unwrap();
        assert_eq!(vault::kept::set_aside(&data_dir).unwrap(), None);
        open_again(&mut world);
        assert!(move_to(&world, &to).is_err(), "silent {silent}");
        drop(world.state.take_conn());
        next_launch(&world).unwrap();
        assert_eq!(texts_at(&to).unwrap(), texts, "silent {silent}");
    }
}

/// The mark of a rollback can outlive it: an older build finishes one and doesn't know the mark. A change
/// that goes well is not taken for one that stopped because of it, wherever it is stopped itself.
#[test]
fn an_old_mark_says_nothing_about_this_change() {
    let world = World::new();
    let mark = world.place().join(vault::whole::BEING_PUT_BACK);
    std::fs::write(&mark, "").unwrap();
    let moments = world.at_each_moment(|| {
        apply(&world.state, &world.data_dir(), Change::Key).unwrap();
    });
    assert!(!mark.exists());
    assert_eq!(world.state.vault_notice(), None);
    world.is_put_right();
    drop(world.state.take_conn().unwrap());
    for moment in &moments {
        world.go_back_to(moment);
        next_launch(&world).unwrap();
        world.is_put_right();
    }
}

/// The lock file of a shared vault keeps every other account out from the first file to the last, and
/// after a change that stopped, until the next launch has put the vault back.
#[test]
fn a_shared_vault_is_nobody_elses_until_it_is_whole() {
    use crate::vault::lock;
    for finishes in [true, false] {
        let world = World::new();
        let root = world.state.rules_io().unwrap().0;
        crate::lock_session::take_the_lock_for_tests(&world.state, &root);
        let (half_way, go_on) = world.stop_half_way();
        let (state, data_dir) = (world.state.clone(), world.data_dir());
        let changing = std::thread::spawn(move || apply(&state, &data_dir, Change::Key));
        half_way.recv().unwrap();
        assert!(lock::refuse_half_changed(&root).is_err());
        go_on.send(finishes).unwrap();
        assert_eq!(changing.join().unwrap().is_ok(), finishes);
        assert_eq!(lock::refuse_half_changed(&root).is_ok(), finishes);
        if finishes {
            continue;
        }
        // PM is closed, and opened again long after.
        drop(world.state.take_conn().unwrap());
        next_launch(&world).unwrap();
        lock::refuse_half_changed(&root).unwrap();
        assert_eq!(
            lock::standing(&root, "other").unwrap(),
            lock::Standing::Free
        );
        assert!(crate::db::open(&root.join(vault::DB_FILENAME), KEY).is_ok());
        let (files, _) = walk_vault_markdown(&root.join("vault")).unwrap();
        let text = std::fs::read_to_string(&files[0].path).unwrap();
        assert!(text.contains("It was here before."), "{text}");
    }
}
