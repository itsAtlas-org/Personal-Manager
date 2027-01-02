// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

fn fields(lines: &[(&str, &str)]) -> HashMap<String, String> {
    let each = lines.iter();
    each.map(|(k, v)| ((*k).into(), (*v).into())).collect()
}

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), &"00".repeat(32)).unwrap();
    (dir, conn)
}

fn document(conn: &Connection, id: i64, source_id: Option<&str>) {
    conn.execute(
        "INSERT INTO documents(id, vault_path, title, content_hash, source_id) \
         VALUES (?1, 'p' || ?1, 'Bread', 'h' || ?1, ?2)",
        params![id, source_id],
    )
    .unwrap();
}

#[test]
fn the_note_of_a_saved_answer_is_told_by_its_id() {
    assert_eq!(WrittenBy::of_source("note:chat-7"), WrittenBy::Ai);
    for other in [
        "",
        "note:chat-",
        "note:chat-7b",
        "note:chat-seven",
        "note:0b7e1a52-3c4d",
        "note:w-chat-7",
        "chat:7",
        "mod:atlas.pinboard:chat-7",
        "mod:note:chat-7",
    ] {
        assert_eq!(WrittenBy::of_source(other), WrittenBy::NotKnown, "{other}");
    }
}

#[test]
fn a_file_can_say_that_a_text_is_not_the_persons_and_never_that_it_is() {
    let of = |word: &str| WrittenBy::from_fields(&fields(&[("written_by", word)]));
    assert_eq!(of("ai"), WrittenBy::Ai);
    assert_eq!(of("other"), WrittenBy::SomebodyElse);
    for no_word in ["user", "USER", "me", "", "ai ai", "null"] {
        assert_eq!(of(no_word), WrittenBy::NotKnown, "{no_word:?}");
    }
    // Nor can it take the mark off the note of a saved answer.
    for word in ["user", "", "nobody"] {
        let note = fields(&[("source_id", "note:chat-7"), ("written_by", word)]);
        assert_eq!(WrittenBy::from_fields(&note), WrittenBy::Ai, "{word:?}");
    }
    assert_eq!(WrittenBy::from_fields(&fields(&[])), WrittenBy::NotKnown);
}

#[test]
fn the_header_line_is_read_back() {
    for who in [WrittenBy::Ai, WrittenBy::SomebodyElse] {
        let line = who.header_line();
        let (key, word) = line.trim_end().split_once(": ").unwrap();
        assert_eq!(WrittenBy::from_fields(&fields(&[(key, word)])), who);
    }
    assert_eq!(WrittenBy::NotKnown.header_line(), "");
    assert_eq!(
        WrittenBy::User.header_line(),
        "",
        "a file is no place to say it: nobody would believe it"
    );
}

#[test]
fn whatever_stands_in_the_row_is_read_and_a_doubt_is_not_known() {
    let (_d, conn) = store();
    document(&conn, 1, None);
    assert_eq!(WrittenBy::of(&conn, 1).unwrap(), WrittenBy::NotKnown);
    assert_eq!(WrittenBy::of(&conn, 99).unwrap(), WrittenBy::NotKnown);
    for who in [
        WrittenBy::User,
        WrittenBy::Ai,
        WrittenBy::SomebodyElse,
        WrittenBy::NotKnown,
    ] {
        who.write(&conn, 1).unwrap();
        assert_eq!(WrittenBy::of(&conn, 1).unwrap(), who);
    }
    for odd in ["'User'", "'me'", "''", "1", "x'00ff'"] {
        conn.execute(
            &format!("UPDATE documents SET written_by = {odd} WHERE id = 1"),
            [],
        )
        .unwrap();
        assert_eq!(
            WrittenBy::of(&conn, 1).unwrap(),
            WrittenBy::NotKnown,
            "{odd}"
        );
    }
}

/// The rule in the database step is the one in the code.
#[test]
fn the_notes_from_before_the_mark_get_it() {
    let (_d, conn) = store();
    let ids = [
        "note:chat-7",
        "note:chat-120",
        "note:chat-",
        "note:chat-7b",
        "note:chatty-7",
        "note:w-1",
        "mod:atlas.pinboard:chat-7",
    ];
    for (n, id) in ids.iter().enumerate() {
        document(&conn, i64::try_from(n).unwrap() + 1, Some(id));
    }
    document(&conn, 50, None);
    let step = include_str!("db/migrations.rs");
    let from = step.find("UPDATE documents SET written_by = 'ai'").unwrap();
    let step = &step[from..];
    conn.execute_batch(&step[..=step.find(';').unwrap()])
        .unwrap();
    for (n, id) in ids.iter().enumerate() {
        let got = WrittenBy::of(&conn, i64::try_from(n).unwrap() + 1).unwrap();
        assert_eq!(got, WrittenBy::of_source(id), "{id}");
    }
    assert_eq!(WrittenBy::of(&conn, 50).unwrap(), WrittenBy::NotKnown);
}

#[test]
fn a_fold_keeps_what_is_known_of_either() {
    use WrittenBy::{Ai, NotKnown, SomebodyElse, User};
    let (_d, conn) = store();
    document(&conn, 1, None);
    document(&conn, 2, None);
    for (kept, doomed, after) in [
        (NotKnown, Ai, Ai),
        (NotKnown, NotKnown, NotKnown),
        (NotKnown, User, NotKnown),
        (User, Ai, Ai),
        (User, NotKnown, User),
        (Ai, User, Ai),
        (SomebodyElse, Ai, SomebodyElse),
    ] {
        kept.write(&conn, 1).unwrap();
        doomed.write(&conn, 2).unwrap();
        let changed = absorb(&conn, 1, 2).unwrap();
        assert_eq!(
            WrittenBy::of(&conn, 1).unwrap(),
            after,
            "{kept:?} {doomed:?}"
        );
        assert_eq!(changed, after != kept);
    }
}

#[test]
fn a_model_is_told_when_it_was_not_the_person_and_nothing_else() {
    assert!(WrittenBy::Ai.says().unwrap().contains("an AI"));
    assert!(WrittenBy::SomebodyElse.says().is_some());
    assert_eq!(WrittenBy::NotKnown.says(), None);
    assert_eq!(
        WrittenBy::User.says(),
        None,
        "nobody claims that a text is the person's own"
    );
}
