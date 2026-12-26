// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The vault's key and place change while something is being written to it: whatever comes first, every
//! file can be read afterwards and is where its row says (INVARIANTS I-43). Over a real store and a real
//! vault folder; only the document engine is a script ([`SidecarManager::answer_with`]).
//!
//! [`SidecarManager::answer_with`]: crate::sidecar::SidecarManager::answer_with

use std::collections::{BTreeSet, HashMap};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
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
}

const CHANGES: [Change; 3] = [Change::Key, Change::Place, Change::Files];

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
        let mut named = BTreeSet::new();
        {
            let conn = self.state.conn().unwrap();
            for table in ["documents", "chat_sessions", "photos"] {
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT vault_path FROM {table} WHERE vault_path IS NOT NULL"
                    ))
                    .unwrap();
                let paths = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
                named.extend(paths.map(|path| path.unwrap()));
            }
        }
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
        let (texts, _) = walk_vault_markdown(&folder).unwrap();
        let (photos, _) = walk_vault_photos(&folder).unwrap();
        let there: BTreeSet<String> = texts.into_iter().chain(photos).map(|f| f.rel).collect();
        assert_eq!(there, named);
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
    let gateway = gateway(state);
    let hold = state.hold_vault(HeldFor::AMoment)?;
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
            "pub async fn send_message(",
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
            "pub async fn connect_drive(",
            "google::run_consent(",
            "store_unchanged(&state, epoch",
        ),
        (
            include_str!("../commands/connectors.rs"),
            "pub async fn connect_onedrive(",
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
            "pub async fn connect_outlook_calendar(",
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
            "async fn sync_every_calendar(",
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
    let body = &source[source.find("pub async fn send_message(").unwrap()..];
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
fn a_delete_a_sweep_an_export_and_a_rename_wait_for_the_change() {
    let these = ["a delete", "a sweep", "an export", "a rename"];
    with_every_change(&these, |what, change| {
        let world = World::new();
        let chat = world.chat(true);
        let document: i64 =
            world.one("SELECT id FROM documents WHERE source_type != 'chat' ORDER BY id");
        let stray = world
            .state
            .markdown_io_to_read()
            .unwrap()
            .0
            .join("stray.md");
        if what == "a sweep" {
            std::fs::write(&stray, "Left behind.").unwrap();
            // It looks for none before that.
            let conn = world.state.conn().unwrap();
            crate::db::set_bool(&conn, crate::settings::ONBOARDING_DONE_KEY, true).unwrap();
        }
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
                "a sweep" => runtime.block_on(crate::sweep::delete_orphans(
                    &state,
                    vec!["stray.md".into()],
                )),
                "an export" => commands::export_markdown_to(&state, &to),
                _ => runtime
                    .block_on(commands::rename(&state, chat, "Walruses".into()))
                    .map(|_| 1),
            }
        });
        std::thread::sleep(Duration::from_millis(150));
        assert!(!doing.is_finished(), "it didn't wait");
        drop(apply_under(claim, &world.data_dir(), change).unwrap());
        let done = doing.join().unwrap().unwrap();
        match (what, change) {
            ("a delete", _) => {
                assert_eq!(world.one::<i64>("SELECT count(*) FROM documents"), 1);
            }
            // It has another name now than the one that was approved, so it stays for the next look.
            ("a sweep", Change::Key | Change::Files) => {
                assert_eq!(done, 0);
                std::fs::remove_file(stray.with_file_name("stray.md.pmenc")).unwrap();
            }
            ("a sweep", Change::Place) => assert_eq!(done, 1),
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

// --- a backup, which nobody is kept waiting for ----------------------------------------------------

const PASSPHRASE: &str = "a passphrase";

/// A backup of the vault to `dest`, with `meanwhile` run while it is reading the vault's files.
fn back_up(world: &World, dest: &Path, meanwhile: impl FnOnce()) -> Result<()> {
    use crate::backup::{pack, strip};
    let state = &world.state;
    let since = state.mark_vault()?;
    let root = state.rules_io()?.0;
    let resolved = vault::resolve_layout(&root, None);
    let meta = vault::load_meta(&root)?.unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let copy = tmp.path().join(vault::DB_FILENAME);
    let from = strip::Origin::of(&meta.vault_id, &resolved);
    let stripped = strip::snapshot_for_leaving(state, &from, &copy, true, 0, strip::Job::Backup)?;
    let inputs = pack::PackInputs {
        vault_root: root,
        db_snapshot: copy,
        markdown_dir: resolved.markdown_dir,
        meta,
        db_key_hex: stripped.key,
        app_version: "test".into(),
        created_at: "2026-12-24T00:00:00Z".into(),
        mods_index: None,
        mods: Some(stripped.mods),
    };
    let mut meanwhile = Some(meanwhile);
    let report = |_, _| {
        if let Some(meanwhile) = meanwhile.take() {
            meanwhile();
        }
    };
    let cancel = std::sync::atomic::AtomicBool::new(false);
    pack::pack_open_vault(state, since, inputs, dest, PASSPHRASE, report, &cancel)
}

/// It would pack, upload and restore, and then hold documents that nothing can open. So it is thrown
/// away and says why, what was at its destination stays, and the next one is good.
#[test]
fn a_backup_the_vault_changed_under_is_thrown_away() {
    with_every_change(&["finished", "stopped"], |how, change| {
        let world = World::new();
        note(&world.state, "second", "Fish.").unwrap();
        let folder = world.dir.path().join("backups");
        std::fs::create_dir(&folder).unwrap();
        let dest = folder.join("vault.pmbackup");
        std::fs::write(&dest, "an older backup").unwrap();

        // Stopped after the files had begun to change; a move has nothing to stop at.
        let stops = how == "stopped" && !matches!(change, Change::Place);
        let go_on = stops.then(|| {
            let (_, go_on) = world.stop_half_way();
            go_on.send(false).unwrap();
            go_on
        });
        let refused = back_up(&world, &dest, || {
            assert_eq!(
                apply(&world.state, &world.data_dir(), change).is_err(),
                stops
            );
        })
        .unwrap_err();
        drop(go_on);
        assert_eq!(
            refused.to_string(),
            "Your vault changed while PM was backing it up. Back up again."
        );
        assert_eq!(std::fs::read(&dest).unwrap(), b"an older backup");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);

        if stops {
            // The next launch puts the vault back, so there is nothing to back up before it.
            let refused = back_up(&world, &dest, || {}).unwrap_err().to_string();
            assert_eq!(refused, IndexHolder::VaultChangeFailed.busy_message());
            return;
        }
        back_up(&world, &dest, || {}).unwrap();
        let restored = world.dir.path().join("restored");
        let cancel = std::sync::atomic::AtomicBool::new(false);
        crate::backup::restore::restore(&dest, PASSPHRASE, &restored, |_, _| {}, &cancel).unwrap();
        let (_, cipher) = world.state.markdown_io_to_read().unwrap();
        let (files, _) = walk_vault_markdown(&restored.join("vault")).unwrap();
        assert_eq!(files.len(), 2);
        for file in files {
            cipher.read(&file.path).unwrap();
        }
    });
}

/// "Export all data" has the store from one moment and the files from another, as a backup does, and is
/// thrown away for the same reason.
#[test]
fn an_export_the_vault_changed_under_is_thrown_away() {
    with_every_change(&[()], |(), change| {
        use crate::backup::strip;
        let world = World::new();
        let state = &world.state;
        let folder = world.dir.path().join("exports");
        std::fs::create_dir(&folder).unwrap();
        let dest = folder.join("everything.zip");
        std::fs::write(&dest, "an older export").unwrap();
        let export = |meanwhile: &dyn Fn()| {
            let since = state.mark_vault()?;
            let root = state.rules_io()?.0;
            let resolved = vault::resolve_layout(&root, None);
            let id = vault::load_meta(&root)?.unwrap().vault_id;
            let tmp = tempfile::tempdir().unwrap();
            let copy = tmp.path().join(vault::DB_FILENAME);
            let from = strip::Origin::of(&id, &resolved);
            strip::snapshot_for_leaving(state, &from, &copy, true, 0, strip::Job::Export)?;
            meanwhile();
            commands::export_open_vault(state, since, &resolved, &copy, &dest)
        };
        let refused = export(&|| apply(state, &world.data_dir(), change).unwrap()).unwrap_err();
        assert_eq!(
            refused.to_string(),
            "Your vault changed while PM was exporting it. Export it again."
        );
        assert_eq!(std::fs::read(&dest).unwrap(), b"an older export");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        export(&|| {}).unwrap();
        assert!(std::fs::metadata(&dest).unwrap().len() > 1000);
    });
    // The command marks the vault before it reads anything of it. It needs the app, so by its text.
    let source = include_str!("../commands/export.rs");
    let body = &source[source.find("pub async fn export_all_data(").unwrap()..];
    let marked = body.find("state.mark_vault()?").unwrap();
    assert!(marked < body.find("vault::resolve(").unwrap());
    assert!(marked < body.find("load_meta(").unwrap());
}

/// Never started in the middle of one, when even the vault's settings could be of either side.
#[test]
fn a_backup_does_not_start_while_the_vault_changes() {
    let world = World::new();
    let _change = migrate::claim_vault_change(&world.state).unwrap();
    let dest = world.dir.path().join("vault.pmbackup");
    let refused = back_up(&world, &dest, || {}).unwrap_err().to_string();
    assert_eq!(refused, IndexHolder::VaultChange.busy_message());
    assert!(!dest.exists());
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
    let ask = |patient| {
        let ask = crate::vault::recover::Asking {
            now_at: &|| Ok(world.place()),
            look: &|root, look, other| {
                vault::whole::check(root, &[key_for(root).into()], look, other)
            },
            may_look: &|_| false,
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

/// The key that the vault's settings ask for. Encrypted files go with the new key, unless only they changed
/// and the store is still under the old one.
fn key_for(root: &Path) -> &'static str {
    let still = || crate::db::open_to_look(&root.join(vault::DB_FILENAME), KEY).is_ok();
    match vault::load_meta(root) {
        Ok(Some(meta)) if meta.markdown.encryption != MarkdownEncryption::None && !still() => {
            OTHER_KEY
        }
        _ => KEY,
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
