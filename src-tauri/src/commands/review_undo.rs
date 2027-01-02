// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Taking an approval back. `commit_review` hands out one [`Filed`] for each document it filed, and
//! [`undo_review`] puts the document back in the review queue with it: its filing, its suggestion, and
//! without what PM learned from it. A document that was filed again since is left alone. A project the
//! approval made stays, empty.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::blocking::spawn_blocking_result;
use crate::error::Result;
use crate::filing_answers::{self, Made};
use crate::index_only::ManifestCipher;
use crate::ingest;
use crate::review::{self, Proposal};
use crate::vault::MarkdownCipher;
use crate::{entities, AppState};

use super::organise::resolve_canonical;
use super::vault_writes::finish_vault_transaction;

/// A document's filing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Filing {
    pub project: String,
    pub linked_projects: Vec<String>,
    pub tags: Vec<String>,
    pub importance: Option<String>,
}

/// What approving one document changed.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Filed {
    pub document_id: i64,
    pub before: Filing,
    pub after: Filing,
    last_activity: String,
    /// The suggestion it was approved from, and the hash of the text that is about.
    proposal: Option<(String, Proposal)>,
    /// Who made that suggestion.
    #[serde(default)]
    made: Option<Made>,
    /// The `corrections` rows it logged.
    corrections: Vec<i64>,
    /// The `filing_answers` row it left.
    #[serde(default)]
    answer: Option<i64>,
    /// The other name it taught the project.
    alias: Option<String>,
}

/// A document as it waits, read before it is filed.
pub(super) struct Waiting {
    filing: Filing,
    last_activity: String,
    proposal: Option<(String, Proposal)>,
    pub(super) made: Option<Made>,
    last_correction: i64,
}

fn filing_of(conn: &Connection, id: i64) -> Result<Option<(Filing, String, bool)>> {
    let row = conn
        .query_row(
            "SELECT project, tags, importance, COALESCE(last_activity, ingested_at), reviewed \
             FROM documents WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, bool>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((project, tags, importance, last_activity, reviewed)) = row else {
        return Ok(None);
    };
    let filing = Filing {
        linked_projects: crate::tags::linked_projects(conn, id, &project)?,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        project,
        importance,
    };
    Ok(Some((filing, last_activity, reviewed)))
}

impl Waiting {
    /// None for a document that isn't there any more.
    pub(super) fn read(conn: &Connection, id: i64) -> Result<Option<Waiting>> {
        let Some((filing, last_activity, _)) = filing_of(conn, id)? else {
            return Ok(None);
        };
        Ok(Some(Waiting {
            filing,
            last_activity,
            proposal: review::cached_proposal(conn, id)?,
            made: review::made_by(conn, id)?,
            last_correction: conn.query_row(
                "SELECT COALESCE(MAX(id), 0) FROM corrections",
                [],
                |r| r.get(0),
            )?,
        }))
    }

    /// The suggestion it waits with, where PM knows who made it.
    pub(super) fn suggested(&self) -> Option<(&Proposal, &Made)> {
        let (_, proposal) = self.proposal.as_ref()?;
        Some((proposal, self.made.as_ref()?))
    }

    /// The same document once it is filed.
    pub(super) fn filed(
        self,
        conn: &Connection,
        id: i64,
        alias: Option<String>,
        answer: Option<i64>,
    ) -> Result<Filed> {
        let after = filing_of(conn, id)?.map_or_else(|| self.filing.clone(), |(now, ..)| now);
        let mut logged =
            conn.prepare_cached("SELECT id FROM corrections WHERE document_id = ?1 AND id > ?2")?;
        let corrections = logged
            .query_map(params![id, self.last_correction], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        Ok(Filed {
            document_id: id,
            before: self.filing,
            after,
            last_activity: self.last_activity,
            proposal: self.proposal,
            made: self.made,
            corrections,
            answer,
            alias,
        })
    }
}

/// Put one document back. False, and nothing done, when it isn't as the approval left it. What was
/// written goes to `out` for a rollback; `batched` is set when the shared manifest has to follow.
#[allow(clippy::too_many_arguments)]
fn undo_one(
    tx: &Connection,
    vault: &std::path::Path,
    cipher: &MarkdownCipher,
    vault_root: &std::path::Path,
    manifest_cipher: &ManifestCipher,
    filed: &Filed,
    out: &mut Vec<(std::path::PathBuf, Vec<u8>)>,
    batched: &mut bool,
) -> Result<bool> {
    let id = filed.document_id;
    match filing_of(tx, id)? {
        Some((now, _, true)) if now == filed.after => {}
        _ => return Ok(false),
    }
    if let Some(alias) = &filed.alias {
        if let Some(entity) = entities::resolve_project(tx, &filed.after.project, false)? {
            entities::remove_alias(tx, entity, alias)?;
        }
    }
    for correction in &filed.corrections {
        tx.execute(
            "DELETE FROM corrections WHERE id = ?1 AND document_id = ?2",
            params![correction, id],
        )?;
    }
    if let Some(answer) = filed.answer {
        filing_answers::forget(tx, id, answer)?;
    }
    let (project, entity) = resolve_canonical(tx, &filed.before.project)?;
    let written = ingest::write_document_truth(
        tx,
        vault,
        cipher,
        id,
        &project,
        &filed.before.linked_projects,
        &filed.before.tags,
        filed.before.importance.as_deref(),
        false,
        &filed.last_activity,
        vault_root,
        manifest_cipher,
        ingest::FilingActivity::Suppress,
        ingest::ManifestWrite::Batched,
    )?;
    *batched |= written.is_none();
    out.extend(written);
    entities::reassign_document(tx, id, entity)?;
    if let Some((hash, proposal)) = &filed.proposal {
        review::put_proposal(tx, id, hash, proposal, filed.made.as_ref())?;
    }
    Ok(true)
}

/// Take an approval back: the documents wait again as they did. All of them or, when a file can't be
/// written, none. Answers with the ones that wait again.
#[tauri::command]
pub async fn undo_review(app: AppHandle, filed: Vec<Filed>) -> Result<Vec<i64>> {
    spawn_blocking_result("undo review", move || -> Result<Vec<i64>> {
        let state = app.state::<AppState>();
        // The guard first, then the vault's files under it, as `open_session` takes them.
        let mut conn = state.conn()?;
        let (vault, cipher) = state.markdown_io(&conn)?;
        let (vault_root, rules_cipher) = state.rules_io()?;
        let (_, manifest_cipher) = state.manifest_io()?;
        let tx = conn.transaction()?;
        let mut written = Vec::new();
        let result = (|| {
            let _folders = crate::vault::FolderSync::once_at_the_end();
            let mut batched = false;
            let mut back = Vec::new();
            for one in &filed {
                if undo_one(
                    &tx,
                    &vault,
                    &cipher,
                    &vault_root,
                    &manifest_cipher,
                    one,
                    &mut written,
                    &mut batched,
                )? {
                    back.push(one.document_id);
                }
            }
            if batched {
                written.push(ingest::flush_manifest_batch(
                    &tx,
                    &vault_root,
                    &manifest_cipher,
                )?);
            }
            Ok(back)
        })();
        finish_vault_transaction(tx, written, Some((&vault_root, &rules_cipher)), result)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::filing_answers::Press;
    use crate::review::ReviewDecision;

    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    struct World {
        dir: tempfile::TempDir,
        conn: Connection,
        cipher: MarkdownCipher,
        manifest: ManifestCipher,
    }

    /// One waiting note, with a suggestion.
    fn world() -> World {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
        std::fs::create_dir_all(dir.path().join("vault")).unwrap();
        let cipher = MarkdownCipher::plaintext("test-vault");
        let born = "---\ntitle: Receipt\nsource_path: \next: pdf\ncontent_hash: h\n\
                    created_at: 2026-01-01\ningested_at: 2026-01-01\nproject: \"Unsorted\"\n\
                    tags: []\nimportance: null\nlast_activity: 2026-01-01\nreviewed: false\n\
                    ---\n\nBody.\n";
        cipher
            .write_to(&dir.path().join("vault/r.md"), born)
            .unwrap();
        conn.execute(
            "INSERT INTO documents(id, vault_path, title, content_hash, project, tags, reviewed, \
                                   last_activity) \
             VALUES (1, 'r.md', 'Receipt', 'h', 'Unsorted', '[]', 0, '2026-01-01')",
            [],
        )
        .unwrap();
        let (_, unsorted) = resolve_canonical(&conn, "Unsorted").unwrap();
        entities::reassign_document(&conn, 1, unsorted).unwrap();
        let suggested = Proposal {
            project: "The fair".into(),
            tags: vec!["money".into()],
            importance: Some("low".into()),
            reasoning: "It names the stalls.".into(),
        };
        assert!(review::cache_proposal(&conn, 1, "h", &suggested, Some("made-up")).unwrap());
        World {
            manifest: ManifestCipher::from_master("test-vault", &[7u8; 32]),
            dir,
            conn,
            cipher,
        }
    }

    impl World {
        fn approve(&self) -> Filed {
            let decision = ReviewDecision {
                document_id: 1,
                project: "Spring fair".into(),
                tags: vec!["receipts".into()],
                importance: Some("high".into()),
                proposed_project: "The fair".into(),
                proposed_tags: vec!["money".into()],
                proposed_importance: Some("low".into()),
                had_proposal: true,
            };
            let mut written = Vec::new();
            crate::commands::organise::file_one(
                &self.conn,
                &self.dir.path().join("vault"),
                &self.cipher,
                self.dir.path(),
                &self.manifest,
                &decision,
                "2026-06-20",
                Press::next(&self.conn, 1).unwrap(),
                &mut written,
            )
            .unwrap()
            .0
            .unwrap()
        }

        fn undo(&self, filed: &Filed) -> bool {
            undo_one(
                &self.conn,
                &self.dir.path().join("vault"),
                &self.cipher,
                self.dir.path(),
                &self.manifest,
                filed,
                &mut Vec::new(),
                &mut false,
            )
            .unwrap()
        }

        fn file(&self) -> String {
            self.cipher
                .read(&self.dir.path().join("vault/r.md"))
                .unwrap()
        }

        fn count(&self, sql: &str) -> i64 {
            self.conn.query_row(sql, [], |r| r.get(0)).unwrap()
        }
    }

    #[test]
    fn a_document_waits_again_as_it_did_and_nothing_was_learned() {
        let w = world();
        let born = w.file();
        let filed = w.approve();
        assert_eq!(filed.after.project, "Spring fair");
        assert_eq!(filed.corrections.len(), 3);
        let of_the_model = "SELECT count(*) FROM corrections WHERE model = 'made-up'";
        assert_eq!(w.count(of_the_model), 3);
        assert_eq!(w.count("SELECT count(*) FROM filing_answers"), 1);
        assert_eq!(filed.alias.as_deref(), Some("The fair"));
        assert_eq!(ingest::review_queue_count(&w.conn).unwrap(), 0);
        assert!(w.file().contains("reviewed: true"));

        // It crosses to the page and back.
        let filed: Filed = serde_json::from_str(&serde_json::to_string(&filed).unwrap()).unwrap();
        assert!(w.undo(&filed));
        let (now, last_activity, reviewed) = filing_of(&w.conn, 1).unwrap().unwrap();
        assert_eq!((now, reviewed), (filed.before.clone(), false));
        assert_eq!(last_activity, "2026-01-01");
        // The vault's file is what a Rebuild believes.
        for line in [
            "project: \"Unsorted\"",
            "reviewed: false",
            "importance: null",
        ] {
            assert!(born.contains(line) && w.file().contains(line), "{line}");
        }
        assert_eq!(w.count("SELECT count(*) FROM corrections"), 0);
        // Nobody answered, and it is still known who suggested it.
        assert_eq!(w.count("SELECT count(*) FROM filing_answers"), 0);
        assert_eq!(review::made_by(&w.conn, 1).unwrap(), filed.made);
        assert_eq!(filed.made.unwrap().model, "made-up");
        assert_eq!(
            entities::resolve_project(&w.conn, "The fair", false).unwrap(),
            None
        );
        let (_, suggested) = review::cached_proposals(&w.conn).unwrap().remove(0);
        assert_eq!(suggested.reasoning, "It names the stalls.");
        // The inbox isn't a second project of it, and neither is the one it left.
        assert!(crate::tags::linked_projects(&w.conn, 1, "Unsorted")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_document_filed_again_since_is_left_alone() {
        let w = world();
        let filed = w.approve();
        w.conn
            .execute("UPDATE documents SET importance = 'medium'", [])
            .unwrap();
        assert!(!w.undo(&filed));
        assert_eq!(ingest::review_queue_count(&w.conn).unwrap(), 0);
        assert_eq!(w.count("SELECT count(*) FROM corrections"), 3);
        // And one that is waiting already, or gone.
        w.conn
            .execute("UPDATE documents SET importance = 'high', reviewed = 0", [])
            .unwrap();
        assert!(!w.undo(&filed));
        w.conn.execute("DELETE FROM documents", []).unwrap();
        assert!(!w.undo(&filed));
    }

    #[test]
    fn what_was_learned_before_stays() {
        let w = world();
        let (_, fair) = resolve_canonical(&w.conn, "Spring fair").unwrap();
        entities::add_alias(&w.conn, fair, "The fair").unwrap();
        w.conn
            .execute(
                "INSERT INTO corrections(document_id, field, before_val, after_val) \
                 VALUES (1, 'project', '\"A\"', '\"B\"')",
                [],
            )
            .unwrap();
        let filed = w.approve();
        assert_eq!(filed.alias, None);
        assert!(w.undo(&filed));
        assert_eq!(w.count("SELECT count(*) FROM corrections"), 1);
        assert_eq!(
            entities::resolve_project(&w.conn, "The fair", false).unwrap(),
            Some(fair)
        );
    }
}
