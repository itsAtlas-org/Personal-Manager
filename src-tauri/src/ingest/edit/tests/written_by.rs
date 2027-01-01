// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who wrote a document (#1712) over a real store and a real vault: the mark in the file, through filing,
//! edits, copies and Rebuilds, and what a model is sent of it.

use super::*;
use crate::assistant::focus;
use crate::written_by::WrittenBy;

const ANSWER: &str = "# Bread\n\nA loaf wants eleven hours of rest.";
const TOLD: &str = "written by an AI, not by the user";

impl World {
    /// A document an AI wrote, filed, so that its file has been written with the mark.
    fn by_an_ai(&self, title: &str) -> i64 {
        let id = self.import(title, "md", ANSWER);
        WrittenBy::Ai.write(&self.conn(), id).unwrap();
        file_into(&self.state, id, "Home", &[], &["food"], "high");
        id
    }

    fn writer(&self, id: i64) -> WrittenBy {
        load_document(&self.conn(), id).unwrap().written_by
    }
}

#[test]
fn the_mark_is_in_the_file_and_comes_back_from_it() {
    for (vault, world) in World::both() {
        let id = world.by_an_ai("Bread");
        assert_eq!(world.header(id)["written_by"], "ai", "{vault}");

        world.edit(id, "# Bread\n\nMy own words now, or so I say.");
        assert_eq!(
            world.header(id)["written_by"],
            "ai",
            "an edit doesn't take it off"
        );
        assert_eq!(world.writer(id), WrittenBy::Ai);

        WrittenBy::NotKnown.write(&world.conn(), id).unwrap();
        let again = world.rebuild(&world.vault_path(id), "pass");
        assert_eq!(again.written_by, WrittenBy::Ai, "{vault}");
    }
}

#[test]
fn most_documents_say_nothing_and_their_files_grow_no_line() {
    let world = World::plain();
    let id = world.import("Plan", "md", ANSWER);
    file_into(&world.state, id, "Home", &[], &["food"], "high");
    assert_eq!(world.writer(id), WrittenBy::NotKnown);
    assert!(!world.header(id).contains_key("written_by"));
    let made = world.create("Mine", "", "Typed, or pasted: PM can't say.", None);
    assert_eq!(made.written_by, WrittenBy::NotKnown);
}

#[test]
fn a_copy_takes_the_mark_along() {
    let world = World::plain();
    let id = world.by_an_ai("Bread");
    let copy = world.create("Bread, mine", "", "# Bread\n\nChanged a little.", Some(id));
    assert_eq!(copy.written_by, WrittenBy::Ai);
    assert_eq!(world.header(copy.id)["written_by"], "ai");

    WrittenBy::User.write(&world.conn(), id).unwrap();
    let copy = world.create("Bread, again", "", "# Bread\n\nChanged more.", Some(id));
    assert_eq!(
        copy.written_by,
        WrittenBy::NotKnown,
        "nobody can say who wrote the change"
    );
}

#[test]
fn a_file_that_claims_to_be_the_persons_own_words_is_not_believed() {
    let world = World::plain();
    let id = world.import("Plan", "md", ANSWER);
    let claims = world
        .raw(id)
        .replacen("---\n", "---\nwritten_by: user\n", 1);
    std::fs::write(world.file(id), claims).unwrap();
    let again = world.rebuild(&world.vault_path(id), "pass");
    assert_eq!(again.written_by, WrittenBy::NotKnown);
}

#[test]
fn a_model_is_told_who_wrote_what_it_found() {
    let world = World::plain();
    let ai = world.by_an_ai("Bread");
    let other = world.import("Rye", "md", "# Rye\n\nRye wants a warmer oven than wheat.");
    let found = |word: &str, id: i64| {
        let chunks = world.search_for(word);
        let of: Vec<_> = chunks.into_iter().filter(|c| c.document_id == id).collect();
        assert!(!of.is_empty(), "nothing found for {word}");
        of
    };
    let (marked, plain) = (found("eleven", ai), found("warmer", other));

    // A chat's numbered sources, and the assistant's lines in Focus.
    let as_sources = retrieval::grounding_sources(&marked);
    assert!(as_sources.contains(TOLD), "{as_sources}");
    assert!(!retrieval::grounding_sources(&plain).contains("written by"));
    let line = |chunks: &[retrieval::RetrievedChunk]| {
        focus::passages(chunks).unwrap().items.remove(0).text
    };
    assert!(line(&marked).contains(TOLD));
    assert!(!line(&plain).contains("written by"));
}
