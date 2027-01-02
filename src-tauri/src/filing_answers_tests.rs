// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const HOME: &str = "gdrive:someone@example.com";

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    for project in ["Boat", "Garden"] {
        entities::resolve_project(&conn, project, true).unwrap();
    }
    (dir, conn)
}

/// A file of `place`'s folder; with a project, one the person has filed there.
fn file(conn: &Connection, id: i64, place: &str, folder: &str, filed: Option<&str>) {
    conn.execute(
        "INSERT INTO documents(id, vault_path, title, content_hash, project, reviewed, source_type, \
                               source_id, source_parent_folder_id) \
         VALUES (?1, 'd' || ?1, 'Sail', 'h' || ?1, ?2, ?3, 'index_only', ?4 || ':f' || ?1, ?5)",
        params![id, filed.unwrap_or("Unsorted"), filed.is_some(), place, folder],
    )
    .unwrap();
}

fn suggested(project: &str) -> Proposal {
    Proposal {
        project: project.into(),
        tags: vec!["sails".into(), "money".into()],
        importance: Some("low".into()),
        reasoning: "It names the sail.".into(),
    }
}

/// The person's answer to `of`: the same, but in `project`.
fn answer(id: i64, of: &Proposal, project: &str) -> ReviewDecision {
    ReviewDecision {
        document_id: id,
        project: project.into(),
        // In another order, which is no change.
        tags: of.tags.iter().rev().cloned().collect(),
        importance: of.importance.clone(),
        proposed_project: of.project.clone(),
        proposed_tags: of.tags.clone(),
        proposed_importance: of.importance.clone(),
        had_proposal: true,
    }
}

/// Suggest `of` for a file with `model`, and answer with `project`.
fn run(
    conn: &Connection,
    id: i64,
    of: &Proposal,
    model: Option<&str>,
    project: &str,
    press: Press,
) {
    assert!(review::cache_proposal(conn, id, &format!("h{id}"), of, model).unwrap());
    let made = review::made_by(conn, id).unwrap();
    let waited = made.as_ref().map(|made| (of, made));
    keep(conn, &answer(id, of, project), waited, press).unwrap();
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn a_suggestion_taken_as_it_was_and_a_changed_one_are_told_apart_by_model() {
    let (_dir, conn) = store();
    let of = suggested("Boat");
    for (id, model, project) in [(1, "small", "Boat"), (2, "large", "Garden")] {
        file(&conn, id, HOME, "docs", None);
        run(
            &conn,
            id,
            &of,
            Some(model),
            project,
            Press::next(&conn, 1).unwrap(),
        );
    }
    let mut stmt = conn
        .prepare(
            "SELECT model, project_changed, tags_changed, importance_changed, pipeline_version, place, folder \
               FROM filing_answers ORDER BY id",
        )
        .unwrap();
    let rows: Vec<(String, bool, bool, bool, i64, String, String)> = stmt
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            ))
        })
        .unwrap()
        .map(|row| row.unwrap())
        .collect();
    let row = |model: &str, changed| {
        let v = FILING_PIPELINE_VERSION;
        (
            model.to_owned(),
            changed,
            false,
            false,
            v,
            HOME.to_owned(),
            "docs".to_owned(),
        )
    };
    assert_eq!(rows, [row("small", false), row("large", true)]);
}

/// What #1693 will ask: for each folder, how many presses, and how many of them corrected something, under
/// one filing version. Three files approved at once are one answer.
#[test]
fn how_often_pm_is_right_in_a_folder_is_one_query() {
    let (_dir, conn) = store();
    let of = suggested("Boat");
    let at_once = Press::next(&conn, 3).unwrap();
    for id in 1..=3 {
        file(&conn, id, HOME, "docs", None);
        run(&conn, id, &of, Some("small"), "Boat", at_once);
    }
    for (id, folder) in [(4, "docs"), (5, "docs"), (6, "other")] {
        file(&conn, id, HOME, folder, None);
        run(
            &conn,
            id,
            &of,
            Some("small"),
            "Garden",
            Press::next(&conn, 1).unwrap(),
        );
    }
    // One of an older way of filing.
    conn.execute(
        "UPDATE filing_answers SET pipeline_version = 1 WHERE document_id = 5",
        [],
    )
    .unwrap();
    let rate = |folder: &str| -> (i64, i64) {
        conn.query_row(
            "SELECT count(*), COALESCE(sum(changed), 0) FROM \
               (SELECT max(project_changed OR tags_changed OR importance_changed) AS changed \
                  FROM filing_answers WHERE place = ?1 AND folder = ?2 AND pipeline_version = ?3 \
                 GROUP BY press)",
            params![HOME, folder, FILING_PIPELINE_VERSION],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    };
    assert_eq!(rate("docs"), (2, 1));
    assert_eq!(rate("other"), (1, 1));
    assert_eq!(
        count(&conn, "SELECT max(press_files) FROM filing_answers"),
        3
    );
}

#[test]
fn only_an_answer_to_a_suggestion_pm_can_name_counts() {
    let (_dir, conn) = store();
    file(&conn, 1, HOME, "docs", None);
    let press = Press::next(&conn, 1).unwrap();
    let of = suggested("Boat");

    // A reply nobody could read: the page shows Unsorted, which no model said.
    run(
        &conn,
        1,
        &Proposal::fallback("unreadable"),
        None,
        "Boat",
        press,
    );
    // One from before this was kept, which has a model and nothing else.
    conn.execute(
        "UPDATE document_proposals SET model = 'old', pipeline_version = NULL",
        [],
    )
    .unwrap();
    assert_eq!(review::made_by(&conn, 1).unwrap(), None);

    assert!(review::cache_proposal(&conn, 1, "h1", &of, Some("small")).unwrap());
    let made = review::made_by(&conn, 1).unwrap().unwrap();
    // Suggestions off, and a page that still shows another suggestion.
    let off = ReviewDecision {
        had_proposal: false,
        ..answer(1, &of, "Boat")
    };
    assert_eq!(keep(&conn, &off, Some((&of, &made)), press).unwrap(), None);
    let stale = answer(1, &suggested("Garden"), "Garden");
    assert_eq!(
        keep(&conn, &stale, Some((&of, &made)), press).unwrap(),
        None
    );
    // And a file that is gone.
    let gone = answer(99, &of, "Boat");
    assert_eq!(keep(&conn, &gone, Some((&of, &made)), press).unwrap(), None);
    assert_eq!(count(&conn, "SELECT count(*) FROM filing_answers"), 0);
}

#[test]
fn pm_is_sure_only_where_the_persons_own_filing_says_the_same() {
    let (_dir, conn) = store();
    file(&conn, 1, HOME, "docs", None);
    let signs = |project: &str| Signs::read(&conn, 1, project).unwrap();
    assert!(
        signs("Boat").known && !signs("Boat").sure(),
        "an empty folder says nothing"
    );

    // Not the person's filing in this folder: the same folder id elsewhere, another folder, one that waits.
    file(&conn, 20, "gdrive:other@example.com", "docs", Some("Boat"));
    file(&conn, 21, HOME, "other", Some("Boat"));
    file(&conn, 22, HOME, "docs", None);
    assert_eq!(signs("Boat").filed, 0);

    for id in 2..=4 {
        file(&conn, id, HOME, "docs", Some("Boat"));
    }
    assert_eq!(
        signs("Boat"),
        Signs {
            known: true,
            filed: 3,
            same: 3
        }
    );
    assert!(signs("Boat").sure());
    assert!(!signs("Garden").sure());
    // Four of five is enough, three of five isn't.
    file(&conn, 5, HOME, "docs", Some("Garden"));
    assert!(!signs("Boat").sure());
    file(&conn, 6, HOME, "docs", Some("Boat"));
    assert!(signs("Boat").sure());

    // A project PM hasn't got, and the inbox, whatever is filed there.
    for id in 30..=49 {
        file(&conn, id, HOME, "docs", Some("Unsorted"));
    }
    assert!(!signs("Somewhere new").known);
    assert!(signs("Unsorted").same == 20 && !signs("Unsorted").sure());
}

#[test]
fn a_document_takes_its_answers_with_it_and_they_hold_none_of_its_words() {
    let (_dir, conn) = store();
    file(&conn, 1, HOME, "docs", None);
    let of = suggested("Boat");
    run(
        &conn,
        1,
        &of,
        Some("small"),
        "Garden",
        Press::next(&conn, 1).unwrap(),
    );
    let columns: String = conn
        .query_row(
            "SELECT group_concat(name) FROM pragma_table_info('filing_answers')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    for column in columns.split(',') {
        let words = [
            "title",
            "project",
            "tags",
            "reasoning",
            "before_val",
            "after_val",
        ];
        assert!(!words.contains(&column), "{column}");
    }
    conn.execute("DELETE FROM documents WHERE id = 1", [])
        .unwrap();
    assert_eq!(count(&conn, "SELECT count(*) FROM filing_answers"), 0);
}

#[test]
fn a_place_is_all_of_a_source_id_but_the_file() {
    for (id, place) in [
        (
            "gdrive:someone@example.com:f1",
            Some("gdrive:someone@example.com"),
        ),
        ("gdrive:sd:drive1:f1", Some("gdrive:sd:drive1")),
        ("gdrive:swm:root1:f1", Some("gdrive:swm:root1")),
        (
            "onedrive:someone@example.com:f!1",
            Some("onedrive:someone@example.com"),
        ),
        ("local:key:a:b.md", Some("local:key")),
        ("odd", None),
        ("gdrive:sd:f1", None),
    ] {
        assert_eq!(place_of(id), place, "{id}");
    }
}
