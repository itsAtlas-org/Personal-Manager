// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for the formatting of notes. Every person is invented.

use rusqlite::Connection;

use super::{fit, set_words, NoteBlock};
use crate::people::merge::{self, MergeChoices, NotesChoice};
use crate::people::tests::{person, store};
use crate::people::*;

fn block(text: &str, md: Option<&str>) -> NoteBlock {
    NoteBlock {
        text: text.into(),
        md: md.map(str::to_string),
    }
}

/// Each block as "text" or "text => md".
fn seen(blocks: &[NoteBlock]) -> Vec<String> {
    let one = |b: &NoteBlock| match &b.md {
        Some(md) => format!("{} => {md}", b.text),
        None => b.text.clone(),
    };
    blocks.iter().map(one).collect()
}

fn of(conn: &Connection, id: i64) -> (String, Vec<String>) {
    let p = get_person(conn, id).unwrap();
    (p.notes.clone(), seen(&p.note_blocks))
}

/// A person whose notes are these blocks.
fn noted(conn: &Connection, name: &str, blocks: &[NoteBlock]) -> i64 {
    let id = person(conn, name, "Park");
    write(conn, id, blocks);
    id
}

fn write(conn: &Connection, id: i64, blocks: &[NoteBlock]) {
    let p = get_person(conn, id).unwrap();
    let words: Vec<&str> = blocks.iter().map(|b| b.text.as_str()).collect();
    let draft = PersonDraft {
        given_name: p.given_name.clone(),
        family_name: p.family_name.clone(),
        notes: words.join("\n"),
        note_blocks: blocks.to_vec(),
        ..PersonDraft::default()
    };
    update_person(conn, id, &draft, &p.updated_at).unwrap();
}

fn likes() -> Vec<NoteBlock> {
    vec![
        block("Likes", Some("## Likes")),
        block("- tea\n- rain", Some("- tea\n- **rain**")),
        block("Met at the harbour.", None),
    ]
}

#[test]
fn blocks_say_the_notes_and_nothing_else() {
    let kept = fit(&likes(), "Likes\n- tea\n- rain\nMet at the harbour.");
    assert_eq!(
        seen(&kept),
        [
            "Likes => ## Likes",
            "- tea\n- rain => - tea\n- **rain**",
            "Met at the harbour."
        ]
    );

    // A block that was changed elsewhere is plain, and what came new between two is too.
    let kept = fit(&likes(), "New first\nLikes\n\n- tea\n- snow\nEnd");
    assert_eq!(
        seen(&kept),
        ["New first", "Likes => ## Likes", "\n- tea\n- snow\nEnd"]
    );
    for notes in [
        "",
        "Likes many things",
        "He Likes\nthis",
        "- tea",
        "- tea\n- rain too",
    ] {
        assert_eq!(seen(&fit(&likes(), notes)), Vec::<String>::new(), "{notes}");
    }
    // The same words twice: each block takes its own.
    let twice = [block("Yes", None), block("Yes", Some("**Yes**"))];
    assert_eq!(seen(&fit(&twice, "Yes")), ["Yes => **Yes**"]);
    // A stored note has no spaces at its ends.
    let wide = [block(" Yes", Some("Yes")), block("No ", Some("*No*"))];
    assert_eq!(seen(&fit(&wide, "Yes\nNo")), ["Yes => Yes", "No => *No*"]);
    // Where nothing has formatting there are no blocks.
    assert_eq!(
        seen(&fit(&[block("Yes", None)], "Yes")),
        Vec::<String>::new()
    );
}

#[test]
fn joined_again_they_are_the_notes() {
    for notes in [
        "Likes\n- tea\n- rain\nMet at the harbour.",
        "a\n\n\n\nLikes\n\nb",
        "Grüße 👋\n\nLikes",
        "Likes\n\n\nLikes\n\nLikes",
    ] {
        let kept = fit(&likes(), notes);
        let words: Vec<&str> = kept.iter().map(|b| b.text.as_str()).collect();
        assert_eq!(words.join("\n"), notes);
    }
}

#[test]
fn a_note_keeps_its_formatting_and_one_without_any_stores_nothing() {
    let (_d, conn) = store();
    let id = noted(&conn, "Ada", &likes());
    let (notes, blocks) = of(&conn, id);
    assert_eq!(notes, "Likes\n- tea\n- rain\nMet at the harbour.");
    assert_eq!(blocks.len(), 3);

    write(&conn, id, &[block("Plain", None)]);
    assert_eq!(of(&conn, id), ("Plain".into(), vec![]));
    let empty: bool = conn
        .query_row("SELECT note_blocks IS NULL FROM people", [], |r| r.get(0))
        .unwrap();
    assert!(empty);
}

#[test]
fn words_that_come_from_an_account_leave_nothing_of_the_old_ones() {
    let (_d, conn) = store();
    let id = noted(&conn, "Ada", &likes());
    set_words(&conn, id, "Likes\n- tea\n- snow").unwrap();
    assert_eq!(
        of(&conn, id),
        (
            "Likes\n- tea\n- snow".into(),
            vec!["Likes => ## Likes".into(), "- tea\n- snow".into()]
        )
    );
    let held: String = conn
        .query_row("SELECT note_blocks FROM people", [], |r| r.get(0))
        .unwrap();
    assert!(!held.contains("rain"));
    set_words(&conn, id, "").unwrap();
    assert_eq!(of(&conn, id), (String::new(), vec![]));
}

#[test]
fn a_merge_keeps_the_formatting_of_the_notes_it_keeps() {
    for (choice, expected) in [
        (NotesChoice::Survivor, vec!["Warm => **Warm**"]),
        (NotesChoice::Folded, vec!["Cold => *Cold*", "Likes rain"]),
        // With the blank line that is put between them.
        (
            NotesChoice::Both,
            vec!["Warm => **Warm**", "", "Cold => *Cold*", "Likes rain"],
        ),
    ] {
        let (_d, conn) = store();
        let a = noted(&conn, "Ada", &[block("Warm", Some("**Warm**"))]);
        let b = noted(
            &conn,
            "Ada",
            &[block("Cold", Some("*Cold*")), block("Likes rain", None)],
        );
        let (was_a, was_b) = (of(&conn, a), of(&conn, b));
        let choices = MergeChoices {
            notes: Some(choice),
            ..MergeChoices::default()
        };
        let (_, step) = merge::merge_people(&conn, a, b, &choices).unwrap();
        assert_eq!(of(&conn, a).1, expected);
        // Undo, and the same later with "Separate".
        merge::undo_steps(&conn, &[step]).unwrap();
        assert_eq!((of(&conn, a), of(&conn, b)), (was_a.clone(), was_b.clone()));
        merge::merge_people(&conn, a, b, &choices).unwrap();
        let merged = get_person(&conn, a).unwrap().merged[0].id;
        merge::apart::separate(&conn, a, merged).unwrap();
        assert_eq!((of(&conn, a), of(&conn, b)), (was_a, was_b));
    }
}

#[test]
fn the_same_words_take_their_formatting_from_whoever_has_it() {
    let (_d, conn) = store();
    let a = noted(&conn, "Ada", &[block("Warm", None)]);
    let b = noted(&conn, "Ada", &[block("Warm", Some("**Warm**"))]);
    merge::merge_people(&conn, a, b, &MergeChoices::default()).unwrap();
    assert_eq!(of(&conn, a).1, ["Warm => **Warm**"]);
}

#[test]
fn formatting_travels_in_pms_own_file_and_other_apps_read_the_words() {
    let (_d, conn) = store();
    let marks = "- tea, black; \"hot\"\n- **rain**";
    let id = noted(
        &conn,
        "Ada",
        &[block("- tea, black; \"hot\"\n- rain", Some(marks))],
    );
    let was = of(&conn, id);
    let card = card::Card {
        note_blocks: get_person(&conn, id).unwrap().note_blocks,
        ..card::Card::from_person(&get_person(&conn, id).unwrap())
    };
    let mut file = String::new();
    export::write_card(&mut file, &card, None);
    assert!(file.contains("\r\nNOTE:- tea\\, black\\; \"hot\"\\n- rain\r\n"));

    let bring_in = |conn: &Connection| {
        let parsed = import::prepare(vcard::parse_vcf(file.as_bytes()));
        let options = import::ImportOptions::default();
        in_tx(conn, |tx| {
            import::commit_file_in(tx, &parsed.cards, &options)
        })
        .unwrap()
        .touched
    };
    let (_d, other) = store();
    let there = bring_in(&other)[0];
    assert_eq!(of(&other, there), was);

    // Into a PM that has the words without the formatting: it comes along.
    write(&conn, id, &[block(&was.0, None)]);
    bring_in(&conn);
    assert_eq!(of(&conn, id), was);
}
