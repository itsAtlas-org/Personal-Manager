// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! "This document replaces that one" (#1452) over a real store and a real vault: the link in the
//! files, through edits, deletes and Rebuilds, and what a search and an answer make of it.

use super::*;
use crate::commands::{carry_owed_versions, delete_document_blocking, set_replaced_by};
use crate::model_gateway::ModelGateway;
use crate::versions::{self, VersionLinks};

impl World {
    fn replace(&self, old: i64, new: i64) -> Document {
        set_replaced_by(&self.state, old, Some(new)).unwrap()
    }

    /// The current version of an old one, by title.
    fn newer(&self, id: i64) -> Option<String> {
        load_document(&self.conn(), id)
            .unwrap()
            .newer_version
            .map(|newer| newer.title)
    }

    fn delete(&self, id: i64) {
        delete_document_blocking(&self.state, id, &|_| {}).unwrap();
    }

    /// Forget every link in the store, then read each file again as a Rebuild does. What is there
    /// afterwards came from the files.
    fn rebuild_from_files(&self, ids: &[i64], pass: &str) {
        self.conn()
            .execute(
                "UPDATE documents SET version_key = NULL, replaced_by = NULL",
                [],
            )
            .unwrap();
        for id in ids {
            self.rebuild(&self.vault_path(*id), pass);
        }
    }

    pub(super) fn search_for(&self, query: &str) -> Vec<retrieval::RetrievedChunk> {
        let engine = Engine::new();
        let conn = self.conn();
        retrieval::retrieve_fused(
            &conn,
            &RetrieveQuery {
                text: query,
                embedding: &engine.vector(query),
                k: 6,
                filters: Filters::default(),
                strategy: Strategy::HybridRrf,
            },
        )
        .unwrap()
    }
}

const LEASE: &str = "# Lease\n\nThe rent of the flat is 900 pounds a month.";
const LEASE_2: &str = "# Lease\n\nThe rent of the flat is 950 pounds a month.";
const LEASE_3: &str = "# Lease\n\nThe rent of the flat is 990 pounds a month.";

#[test]
fn a_mark_is_in_the_file_and_comes_back_from_it_and_goes_again() {
    for (vault, world) in World::both() {
        let old = world.import("Lease 2024", "md", LEASE);
        let new = world.import("Lease 2025", "md", LEASE_2);
        file_into(&world.state, old, "Home", &["Tax"], &["flat"], "high");
        let before = world.header(old);

        let marked = world.replace(old, new);
        assert_eq!(marked.newer_version.unwrap().title, "Lease 2025", "{vault}");
        assert_eq!(world.newer(new), None);
        assert_eq!(
            world.header(old)["replaced_by"],
            world.header(new)["version_key"]
        );
        // Its filing and its text are as they were.
        for (key, value) in &before {
            assert_eq!(&world.header(old)[key], value, "{key}");
        }
        assert_eq!(world.body(old).trim(), LEASE);

        world.rebuild_from_files(&[old, new], "pass-a");
        assert_eq!(world.newer(old).as_deref(), Some("Lease 2025"), "{vault}");

        // Neither filing it, nor an edit of either, loses it.
        file_into(&world.state, old, "Archive", &[], &[], "low");
        world.edit(new, LEASE_3);
        world.rebuild_from_files(&[old, new], "pass-b");
        assert_eq!(world.newer(old).as_deref(), Some("Lease 2025"), "{vault}");

        let unmarked = set_replaced_by(&world.state, old, None).unwrap();
        assert!(unmarked.newer_version.is_none());
        assert!(!world.header(old).contains_key("replaced_by"));
        world.rebuild_from_files(&[old, new], "pass-c");
        assert_eq!(world.newer(old), None, "{vault}");
    }
}

#[test]
fn a_document_never_marked_has_the_header_it_always_had() {
    let world = World::plain();
    let id = world.import("Plan", "md", OLD);
    assert!(!world.raw(id).contains("version_key") && !world.raw(id).contains("replaced_by"));
}

#[test]
fn of_three_versions_the_newest_is_the_current_one_of_both_others() {
    let world = World::plain();
    let a = world.import("Lease 2023", "md", LEASE);
    let b = world.import("Lease 2024", "md", LEASE_2);
    let c = world.import("Lease 2025", "md", LEASE_3);
    world.replace(a, b);
    world.replace(b, c);
    let all_as_marked = || {
        assert_eq!(world.newer(a).as_deref(), Some("Lease 2025"));
        assert_eq!(world.newer(b).as_deref(), Some("Lease 2025"));
        assert_eq!(world.newer(c), None);
    };
    all_as_marked();
    world.rebuild_from_files(&[a, b, c], "pass-a");
    all_as_marked();

    // Round in a circle would leave no current one: refused, and nothing is changed.
    let before = (world.raw(c), world.rows(c));
    assert!(set_replaced_by(&world.state, c, Some(a)).is_err());
    assert_eq!((world.raw(c), world.rows(c)), before);
    all_as_marked();
    assert!(set_replaced_by(&world.state, a, Some(a)).is_err());
    assert!(set_replaced_by(&world.state, a, Some(9999)).is_err());
}

#[test]
fn with_the_newest_deleted_the_one_before_it_is_current_again() {
    let world = World::plain();
    let a = world.import("Lease 2023", "md", LEASE);
    let b = world.import("Lease 2024", "md", LEASE_2);
    let c = world.import("Lease 2025", "md", LEASE_3);
    world.replace(a, b);
    world.replace(b, c);

    world.delete(c);
    assert_eq!(world.newer(b), None);
    assert_eq!(world.newer(a).as_deref(), Some("Lease 2024"));
    assert!(!world.header(b).contains_key("replaced_by"));
    world.rebuild_from_files(&[a, b], "pass-a");
    assert_eq!(world.newer(b), None);
    assert_eq!(world.newer(a).as_deref(), Some("Lease 2024"));
}

#[test]
fn with_the_middle_one_deleted_the_oldest_is_still_an_old_version() {
    let world = World::plain();
    let a = world.import("Lease 2023", "md", LEASE);
    let b = world.import("Lease 2024", "md", LEASE_2);
    let c = world.import("Lease 2025", "md", LEASE_3);
    world.replace(a, b);
    world.replace(b, c);

    world.delete(b);
    assert_eq!(world.newer(a).as_deref(), Some("Lease 2025"));
    assert!(versions::owed(&world.conn()).unwrap().is_empty());
    world.rebuild_from_files(&[a, c], "pass-a");
    assert_eq!(
        world.newer(a).as_deref(),
        Some("Lease 2025"),
        "its file too"
    );
}

#[test]
fn a_file_deleted_outside_pm_closes_the_gap_as_well() {
    let world = World::plain();
    let a = world.import("Lease 2023", "md", LEASE);
    let b = world.import("Lease 2024", "md", LEASE_2);
    let c = world.import("Lease 2025", "md", LEASE_3);
    world.replace(a, b);
    world.replace(b, c);

    std::fs::remove_file(world.file(b)).unwrap();
    assert_eq!(
        sweep_deleted_vault_files(&world.conn(), &world.folder()).unwrap(),
        [b]
    );
    // The sweep has no hand on the other files: that is owed until the next chance.
    assert_eq!(versions::owed(&world.conn()).unwrap(), [a]);
    carry_owed_versions(&world.state);
    assert!(versions::owed(&world.conn()).unwrap().is_empty());
    world.rebuild_from_files(&[a, c], "pass-a");
    assert_eq!(world.newer(a).as_deref(), Some("Lease 2025"));
}

#[test]
fn links_edited_by_hand_can_not_make_a_document_vanish() {
    let world = World::plain();
    let a = world.import("Lease 2023", "md", LEASE);
    let b = world.import("Lease 2024", "md", LEASE_2);
    world.replace(a, b);
    let links = |id, key: Option<&str>, replaced_by: Option<&str>| {
        let owned = |s: Option<&str>| s.map(str::to_string);
        VersionLinks {
            key: owned(key),
            replaced_by: owned(replaced_by),
        }
        .write(&world.conn(), id)
        .unwrap()
    };
    // Each replaced by the other: neither is the current one, so neither is called old.
    links(a, Some("ka"), Some("kb"));
    links(b, Some("kb"), Some("ka"));
    assert_eq!((world.newer(a), world.newer(b)), (None, None));
    // By a document PM doesn't have.
    links(a, None, Some("gone"));
    assert_eq!(world.newer(a), None);

    let read = |line: &str| {
        let raw = format!("---\ntitle: \"x\"\n{line}\n---\n\nbody\n");
        VersionLinks::from_fields(&parse_frontmatter(&raw).unwrap().0)
    };
    assert_eq!(read("replaced_by: k-1").replaced_by.as_deref(), Some("k-1"));
    assert!(read("replaced_by: \"a b\"").is_empty());
    assert!(read("replaced_by:").is_empty());
}

/// Plant a connected file, as a sync leaves it: a row, one chunk, and its item in the manifest.
fn plant_connected(world: &World, id: i64, title: &str, summary: &str) {
    let source = format!("gdrive:ramit@example.org:F{id}");
    let conn = world.conn();
    conn.execute(
        "INSERT INTO documents(id, vault_path, title, content_hash, source_type, source_state, \
                               source_id, stored_summary, project, ingested_at) \
         VALUES (?1, 'idx://' || ?2, ?3, 'h' || ?1, 'index_only', 'ok', ?2, ?4, 'Home', \
                 '2026-12-01T09:00:00.000Z')",
        params![id, source, title, summary],
    )
    .unwrap();
}

#[test]
fn a_connected_file_keeps_its_place_in_the_manifest() {
    let world = World::plain();
    world.state.sidecar.answer_with(|method, params| {
        let texts = params["texts"].as_array().cloned().unwrap_or_default();
        match method {
            "count_tokens" => serde_json::json!({ "counts": vec![5; texts.len()] }),
            "embed" => {
                let dim = registry::active_embedder().dimension;
                serde_json::json!({ "vectors": vec![vec![0.1f32; dim]; texts.len()] })
            }
            _ => serde_json::json!({}),
        }
    });
    plant_connected(&world, 40, "Lease 2024", "The old lease.");
    plant_connected(&world, 41, "Lease 2025", "The new lease.");
    let paper = world.import("Lease 2023", "md", LEASE);
    world.replace(paper, 40);
    world.replace(40, 41);

    let (root, cipher) = world.state.manifest_io().unwrap();
    let manifest = crate::index_only::read_manifest(&root, &cipher)
        .unwrap()
        .unwrap();
    assert_eq!(manifest.items.len(), 2);

    // Both rows lost, as when a store is made again from the vault: the manifest brings them back.
    world
        .conn()
        .execute("DELETE FROM documents WHERE id IN (40, 41)", [])
        .unwrap();
    assert_eq!(world.newer(paper), None);
    let embedder = registry::active_embedder();
    let gateway = ModelGateway::new(
        &world.state.sidecar,
        embedder.clone(),
        registry::reranker_for(&embedder),
    );
    for item in &manifest.items {
        assert!(
            crate::index_only::restore_item(&world.state, &gateway, &root, &cipher, item).unwrap()
        );
    }
    assert_eq!(world.newer(paper).as_deref(), Some("Lease 2025"));

    // An account whose ids move (#1211) takes nothing with it: the link names no id.
    crate::index_only::rekey_document(
        &world.conn(),
        "gdrive:ramit@example.org:F41",
        "gdrive:sd:D:F41",
    )
    .unwrap();
    assert_eq!(world.newer(paper).as_deref(), Some("Lease 2025"));

    // At the next open the manifest is read as the truth, links included.
    crate::index_only::write_synced(&world.conn(), &root, &cipher).unwrap();
    world
        .conn()
        .execute(
            "UPDATE documents SET replaced_by = NULL WHERE source_type = 'index_only'",
            [],
        )
        .unwrap();
    assert_eq!(world.newer(paper).as_deref(), Some("Lease 2024"));
    crate::index_only::reconcile_on_open(&world.conn(), &root, &cipher).unwrap();
    assert_eq!(world.newer(paper).as_deref(), Some("Lease 2025"));
}

#[test]
fn of_two_rows_for_one_file_the_one_kept_takes_the_place() {
    let world = World::plain();
    let old = world.import("Lease 2023", "md", LEASE);
    for (id, title) in [(40, "Lease"), (41, "Lease copy"), (42, "Lease 2026")] {
        plant_connected(&world, id, title, "A lease.");
    }
    world.replace(old, 41);
    world.replace(41, 42);
    {
        let conn = world.conn();
        versions::absorb(&conn, 40, 41).unwrap();
        delete_document(&conn, 41).unwrap();
    }
    carry_owed_versions(&world.state);
    assert_eq!(world.newer(40).as_deref(), Some("Lease 2026"));
    assert_eq!(world.newer(old).as_deref(), Some("Lease 2026"));
    world.replace(42, world.import("Lease 2027", "md", LEASE_3));
    assert_eq!(world.newer(old).as_deref(), Some("Lease 2027"));

    // Marked against its own copy: once they are one there is nothing left to say.
    plant_connected(&world, 50, "Plan", "A plan.");
    plant_connected(&world, 51, "Plan copy", "A plan.");
    world.replace(50, 51);
    versions::absorb(&world.conn(), 50, 51).unwrap();
    assert_eq!(world.newer(50), None);
}

/// Scores a passage by the words it shares with the question. One word more is worth less than an old
/// version loses, as a wording that fits slightly better is on the real reranker.
struct ByWords;

impl retrieval::Reranker for ByWords {
    fn scores(&self, query: &str, passages: &[&str]) -> Result<Option<Vec<f32>>> {
        let words = |s: &str| {
            crate::fts_segment::fts_tokens(&s.to_lowercase())
                .into_iter()
                .collect::<std::collections::HashSet<_>>()
        };
        let asked = words(query);
        Ok(Some(
            passages
                .iter()
                .map(|p| words(p).intersection(&asked).count() as f32 * 1.5 - 2.5)
                .collect(),
        ))
    }
}

#[test]
fn an_old_version_ranks_below_the_newer_one_and_says_what_it_is() {
    let world = World::plain();
    let old = world.import(
        "Lease 2024",
        "md",
        "# Lease\n\nThe rent of the flat is 900 pounds a month. Bicycles go in the cellar.",
    );
    let new = world.import("Lease 2025", "md", LEASE_2);
    let docs = |chunks: &[retrieval::RetrievedChunk]| {
        chunks.iter().map(|c| c.document_id).collect::<Vec<_>>()
    };
    let answer = |query: &str| {
        retrieval::rerank_and_select(Some(&ByWords), query, world.search_for(query), 6).unwrap()
    };
    let rent = "rent of the flat in pounds a month";
    assert_eq!(docs(&answer(rent).0), [old, new], "before the mark");

    world.replace(old, new);
    assert_eq!(docs(&answer(rent).0), [new, old]);
    assert_eq!(
        docs(&world.search_for(rent)),
        [new, old],
        "without a reranker"
    );

    // What only the old one says is still found, and first, and as good a match as it was.
    let (chunks, top) = answer("where do bicycles go, in the cellar?");
    assert_eq!(chunks[0].document_id, old);
    assert_eq!(top, Some(5.0));

    // And the model and the person are both told.
    assert_eq!(chunks[0].replaced_by.as_deref(), Some("Lease 2025"));
    let prompt = retrieval::grounding_sources(&chunks);
    assert!(prompt.contains("[1] Old version, replaced by \"Lease 2025\": Lease 2024"));
    let cited = serde_json::to_value(retrieval::citations_from(&chunks)).unwrap();
    assert_eq!(cited[0]["replaced_by"], "Lease 2025");
    assert!(cited[1].get("replaced_by").is_none());
}

/// Who read its file (`readers.rs`, #1703) is in the file, and only for as long as the text is theirs.
#[test]
fn who_read_a_file_stays_with_its_text_until_a_person_changes_that() {
    for (vault, world) in World::both() {
        let id = world.import("Lease 2024", "md", LEASE);
        let read_by = || {
            let of = "SELECT read_by FROM documents WHERE id = ?1";
            world
                .conn()
                .query_row(of, [id], |r| r.get::<_, Option<String>>(0))
                .unwrap()
        };
        assert_eq!(world.header(id)["read_by"], "convert 1", "{vault}");
        file_into(&world.state, id, "Home", &["Tax"], &["flat"], "high");
        world
            .conn()
            .execute("UPDATE documents SET read_by = NULL", [])
            .unwrap();
        world.rebuild_from_files(&[id], "pass-a");
        assert_eq!(read_by().as_deref(), Some("convert 1"), "{vault}");

        world.edit(id, LEASE_2);
        assert_eq!(read_by(), None);
        file_into(&world.state, id, "Archive", &[], &[], "low");
        world.rebuild_from_files(&[id], "pass-b");
        assert_eq!(read_by(), None, "{vault}");
    }
}
