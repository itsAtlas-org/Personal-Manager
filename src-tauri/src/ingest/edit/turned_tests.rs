// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A file in the cloud that becomes a document, over a real store and a real vault folder.

use super::super::tests::{refused, saved, Engine, World};
use super::*;

const ID: &str = "gdrive:robin@example.org:F1";
const TEXT: &str = "We meet at nine.\n\nBring the long list.";

/// A Word file PM found in Google Drive, as a sync has it, filed by hand.
fn indexed(world: &World) -> i64 {
    let conn = world.conn();
    let garden = crate::entities::resolve_project(&conn, "Garden", true).unwrap();
    conn.execute(
        "INSERT INTO documents(vault_path, title, content_hash, source_type, source_id, external_ref, \
             project, tags, reviewed, stored_summary, source_folder_path, \
             entity_id, source_account, source_modified_at, source_content_hash, source_author, \
             source_last_modified_by, source_created_at, source_size_bytes) \
         VALUES ('idx://x', 'The plan.docx', 'h', 'index_only', ?1, 'https://example.org/plan', 'Garden', \
             '[\"spring\"]', 1, 'About a plan', 'Work', ?2, 'robin@example.org', \
             '2026-10-03T08:00:00Z', 'sum', 'Robin', 'Sam', '2026-09-01T08:00:00Z', 4096)",
        params![ID, garden],
    )
    .unwrap();
    let id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO document_locations(document_id, source_id, source_state) VALUES (?1, ?2, 'ok')",
        params![id, ID],
    )
    .unwrap();
    crate::tags::set_document_projects(&conn, id, "Garden", &[]).unwrap();
    crate::tags::set_document_group_tags(&conn, id, &["spring".into()]).unwrap();
    id
}

fn turn(world: &World, id: i64, also: Also<'_>) -> Result<DocumentWrite> {
    answer(turn_with(&world.state, &Engine::new(), id, ID, TEXT, also))
}

fn link(conn: &Connection) -> Result<()> {
    conn.execute(
        "INSERT INTO document_links(source_id, kind, mark, page, base_at, body, content_hash, \
             pictures, made_at) VALUES (?1, 'word', 'm', x'', '', x'', 'h', '{}', '')",
        [ID],
    )?;
    Ok(())
}

fn connect(world: &World) {
    crate::drive::upsert_account(&world.conn(), "robin@example.org", "Robin").unwrap();
}

fn disconnect(world: &World) {
    let sql = "DELETE FROM connector_sources";
    world.conn().execute(sql, []).unwrap();
}

#[test]
fn a_file_becomes_a_document_and_stays_the_same_one() {
    for (vault, world) in World::both() {
        let id = indexed(&world);
        let document = saved(turn(&world, id, &|_| Ok(())));
        assert_eq!(
            (document.id, document.title.as_str()),
            (id, "The plan"),
            "{vault}"
        );
        assert_eq!(
            (document.project.as_str(), document.reviewed),
            ("Garden", true)
        );
        assert_eq!(document.source_type, SOURCE_TYPE_VAULT);
        assert_eq!(world.body(id).trim(), TEXT);
        assert_eq!(world.finds("list"), [id]);
        assert_eq!(world.count("document_locations"), 0);
        let open = world.open(id);
        assert_eq!(open.policy.mode, EditMode::InPlace);

        // Its hash is the one a link writes down, and so is the one of an edit.
        let hash = |id| -> String {
            let sql = "SELECT content_hash FROM documents WHERE id = ?1";
            world.conn().query_row(sql, [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(hash(id), index_only::pointer_content_hash(ID, TEXT));
        world.edit(id, "We meet at ten.");
        assert_eq!(
            hash(id),
            index_only::pointer_content_hash(ID, "We meet at ten.")
        );

        // A Rebuild makes the same document of its file, with the address of the original.
        let was = world.rebuildable(id);
        let path = world.vault_path(id);
        let again = world.rebuild(&path, "pass");
        assert_eq!(world.rebuildable(again.id), was, "{vault}");
    }
}

#[test]
fn the_editor_says_that_a_save_reaches_the_original_for_as_long_as_it_does() {
    let world = World::plain();
    let id = indexed(&world);
    connect(&world);
    saved(turn(&world, id, &link));
    let says = || world.open(id).policy.reason;
    assert!(says().contains("goes there too"), "{}", says());
    disconnect(&world);
    assert!(!says().contains("there too"), "{}", says());
    connect(&world);
    assert!(says().contains("goes there too"), "{}", says());
    world
        .conn()
        .execute("DELETE FROM document_links", [])
        .unwrap();
    assert!(!says().contains("there too"));
    assert_eq!(world.open(id).policy.mode, EditMode::InPlace);
}

/// A disconnect asks what becomes of the documents that stayed in step with files of the account.
#[test]
fn only_a_document_without_a_way_to_its_original_goes_with_the_account() {
    for (vault, world) in World::both() {
        let id = indexed(&world);
        connect(&world);
        saved(turn(&world, id, &link));
        let gone = std::cell::RefCell::new(Vec::new());
        let forget = |id| gone.borrow_mut().push(id);
        let delete = || crate::commands::delete_parted(&world.state, &[id, 999], &forget).unwrap();
        assert_eq!(delete(), 0, "{vault}: the account is still there");
        assert_eq!(world.count("documents"), 1);

        disconnect(&world);
        let files = world.vault_files().len();
        assert_eq!(delete(), 1, "{vault}");
        assert_eq!(*gone.borrow(), [id]);
        assert_eq!(world.vault_files().len(), files - 1, "{vault}");
        for table in ["documents", "document_links", "chunks"] {
            assert_eq!(world.count(table), 0, "{vault}: {table}");
        }
    }
}

#[test]
fn nothing_changes_when_its_link_cant_be_written() {
    let world = World::plain();
    let id = indexed(&world);
    let (rows, files) = (world.rows(id), world.vault_files());
    let fails = |_: &Connection| Err(Error::Other("no room".into()));
    assert!(turn(&world, id, &fails).is_err());
    assert_eq!(world.rows(id), rows);
    assert_eq!(world.vault_files(), files);
    assert_eq!(world.count("document_locations"), 1);
}

#[test]
fn only_a_file_that_isnt_a_document_yet_can_become_one() {
    let world = World::plain();
    let id = indexed(&world);
    saved(turn(&world, id, &|_| Ok(())));
    assert_eq!(refused(turn(&world, id, &|_| Ok(()))), RefusedBecause::Gone);
}

#[test]
fn what_comes_from_the_original_and_what_is_known_of_it_are_written_as_one() {
    let world = World::plain();
    let id = indexed(&world);
    saved(turn(&world, id, &|_| Ok(())));
    let base = world.base(id);
    let save = |base: &str, text: &str, also: Also<'_>| {
        answer(save_also(
            &world.state,
            &Engine::new(),
            id,
            base,
            text,
            None,
            also,
        ))
    };
    let note = |conn: &Connection| {
        conn.execute("INSERT INTO settings(key, value) VALUES ('noted', '1')", [])?;
        Ok(())
    };
    let noted = || {
        crate::db::get_setting(&world.conn(), "noted")
            .unwrap()
            .is_some()
    };

    // Saved in between: neither.
    assert_eq!(
        refused(save("other", "New words.", &note)),
        RefusedBecause::Stale
    );
    assert!(!noted() && world.body(id).trim() == TEXT);
    // The same text: only what is known.
    saved(save(&base, TEXT, &note));
    assert!(noted());
    // It fails: neither.
    assert!(save(&base, "New words.", &note).is_err());
    assert_eq!(world.body(id).trim(), TEXT);
}
