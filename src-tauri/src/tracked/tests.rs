// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::collections::BTreeMap;

use super::columns::{days, guess, look_followed, progress};
use super::sheets::{list_of, look, part_of};
use super::*;
use crate::spreadsheets::SheetData;
use crate::{entities, ingest, locations, tags};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const COLUMNS: &[&str] = &["Company", "Status", "Deadline", "Notes"];
const SHEET: Place = Place {
    source_type: SHEETS,
    source_id: "gfile:f1",
    part: "Jobs",
    name: "Applications",
};

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    for project in ["Career", "Boat"] {
        entities::resolve_project(&conn, project, true).unwrap();
    }
    (dir, conn)
}

fn list(columns: &[&str], rows: &[&[&str]]) -> List {
    let cells = |row: &&[&str]| row.iter().map(|c| c.to_string()).collect();
    List {
        columns: columns.iter().map(|c| c.to_string()).collect(),
        rows: rows
            .iter()
            .map(|r| ListRow {
                id: None,
                cells: cells(r),
            })
            .collect(),
        complete: true,
    }
}

fn jobs(rows: &[&[&str]]) -> List {
    list(COLUMNS, rows)
}

fn mapping() -> Mapping {
    Mapping {
        title: "Company".into(),
        status: Some("Status".into()),
        date: Some("Deadline".into()),
        ..Mapping::default()
    }
}

fn now() -> DateTime<Utc> {
    "2027-01-10T09:00:00Z".parse().unwrap()
}

fn reading() -> ReadingOf {
    ReadingOf {
        version: Some("v1".into()),
        month_first: false,
        now: now(),
    }
}

fn start(conn: &mut Connection, rows: &[&[&str]]) -> i64 {
    begin(conn, &SHEET, "Career", &mapping(), &jobs(rows), &reading())
        .unwrap()
        .0
}

fn again(conn: &mut Connection, id: i64, rows: &[&[&str]]) -> Taken {
    take(conn, id, &jobs(rows), &reading()).unwrap()
}

type Seen = (i64, String, String, Option<String>, String);

/// Every milestone: its id, project, label, day and status.
fn milestones(conn: &Connection) -> Vec<Seen> {
    conn.prepare(
        "SELECT id, project_name, label, due_date, COALESCE(status, '') \
           FROM project_milestones ORDER BY id",
    )
    .unwrap()
    .query_map([], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
    })
    .unwrap()
    .collect::<std::result::Result<_, _>>()
    .unwrap()
}

fn labels(conn: &Connection) -> Vec<String> {
    milestones(conn).into_iter().map(|m| m.2).collect()
}

fn id_of(conn: &Connection, label: &str) -> i64 {
    let all = milestones(conn);
    all.iter().find(|m| m.2 == label).expect("it is there").0
}

const ACME: &[&str] = &["Acme", "Applied", "2027-02-01", ""];
const GLOBEX: &[&str] = &["Globex", "To apply", "2027-03-01", "ask Sam"];

// --- the rows become milestones ---

#[test]
fn each_row_that_isnt_done_becomes_a_milestone_with_its_status_and_day() {
    let (_dir, mut conn) = store();
    let list = jobs(&[
        ACME,
        GLOBEX,
        &["Initech", "Rejected", "2026-12-01", ""],
        &["", "Applied", "2027-01-01", "no name"],
    ]);
    let (_, taken) = begin(&mut conn, &SHEET, "career", &mapping(), &list, &reading()).unwrap();
    assert_eq!((taken.made, taken.changed, taken.gone), (2, 0, 0));
    let seen: Vec<_> = milestones(&conn)
        .into_iter()
        .map(|(_, p, l, d, s)| (p, l, d.unwrap(), s))
        .collect();
    let row = |l: &str, d: &str, s: &str| ("Career".into(), l.into(), d.into(), s.into());
    assert_eq!(
        seen,
        [
            row("Acme", "2027-02-01", "in_progress"),
            row("Globex", "2027-03-01", "not_started"),
        ]
    );
}

#[test]
fn reading_the_same_list_again_changes_nothing() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    let before = milestones(&conn);
    assert_eq!(again(&mut conn, id, &[ACME, GLOBEX]), Taken::default());
    assert_eq!(milestones(&conn), before);
}

#[test]
fn a_row_keeps_its_milestone_when_it_moves_is_edited_or_renamed() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    let (acme, globex) = (id_of(&conn, "Acme"), id_of(&conn, "Globex"));
    // Sorted the other way, with a new row between them, and one of them edited.
    let taken = again(
        &mut conn,
        id,
        &[
            GLOBEX,
            &["Hooli", "To apply", "", ""],
            &["Acme", "Offer", "2027-02-20", ""],
        ],
    );
    assert_eq!((taken.made, taken.changed, taken.gone), (1, 1, 0));
    assert_eq!(
        (id_of(&conn, "Acme"), id_of(&conn, "Globex")),
        (acme, globex)
    );
    let now = &milestones(&conn)[0];
    assert_eq!(now.3.as_deref(), Some("2027-02-20"));
    assert_eq!(now.4, "almost_done");
    // Renamed where it stands.
    let taken = again(
        &mut conn,
        id,
        &[
            &["Globex Ltd", "To apply", "2027-03-01", "ask Sam"],
            &["Hooli", "To apply", "", ""],
            &["Acme", "Offer", "2027-02-20", ""],
        ],
    );
    assert_eq!((taken.made, taken.changed, taken.gone), (0, 1, 0));
    assert_eq!(id_of(&conn, "Globex Ltd"), globex);
}

#[test]
fn two_rows_with_one_name_stay_two_milestones() {
    let (_dir, mut conn) = store();
    let a: &[&str] = &["Acme", "Applied", "2027-02-01", "designer"];
    let b: &[&str] = &["Acme", "To apply", "2027-05-01", "writer"];
    let id = start(&mut conn, &[a, b]);
    let before = milestones(&conn);
    assert_eq!(before.len(), 2);
    let taken = again(
        &mut conn,
        id,
        &[&["Acme", "To apply", "2027-05-09", "writer"], a],
    );
    assert_eq!((taken.made, taken.changed, taken.gone), (0, 1, 0));
    let after = milestones(&conn);
    assert_eq!(after[0], before[0], "the designer's row only moved");
    assert_eq!(after[1].3.as_deref(), Some("2027-05-09"));
}

#[test]
fn a_milestone_of_the_same_name_that_isnt_the_lists_is_never_taken_for_a_row() {
    let (_dir, mut conn) = store();
    let own = milestones::add(&conn, "Career", "Acme", None, None).unwrap();
    start(&mut conn, &[ACME]);
    let all = milestones(&conn);
    assert_eq!(all.len(), 2);
    let untouched = all.iter().find(|m| m.0 == own).unwrap();
    assert_eq!(untouched.3, None);
}

#[test]
fn a_column_more_or_less_leaves_the_rows_what_they_are() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    let before = milestones(&conn);
    let wider = list(
        &["Link", "Company", "Status", "Deadline"],
        &[
            &["x", "Globex", "To apply", "2027-03-01"],
            &["y", "Acme", "Applied", "2027-02-01"],
        ],
    );
    assert_eq!(
        take(&mut conn, id, &wider, &reading()).unwrap(),
        Taken::default()
    );
    assert_eq!(milestones(&conn), before);
}

#[test]
fn a_source_with_ids_of_its_own_is_known_by_them() {
    let (_dir, mut conn) = store();
    let with_ids = |rows: &[(&str, &[&str])]| {
        let mut list = jobs(&rows.iter().map(|r| r.1).collect::<Vec<_>>());
        for (row, (id, _)) in list.rows.iter_mut().zip(rows) {
            row.id = Some(id.to_string());
        }
        list
    };
    let place = Place {
        source_type: "notion",
        source_id: "db1",
        part: "",
        name: "Jobs",
    };
    let first = with_ids(&[("p1", ACME), ("p2", GLOBEX)]);
    let (id, _) = begin(&mut conn, &place, "Career", &mapping(), &first, &reading()).unwrap();
    let acme = id_of(&conn, "Acme");
    // Everything in the row is another thing now, and it is the same row.
    let then = with_ids(&[
        ("p2", GLOBEX),
        ("p1", &["Umbrella", "Offer", "2027-09-09", "all new"]),
    ]);
    let taken = take(&mut conn, id, &then, &reading()).unwrap();
    assert_eq!((taken.made, taken.changed, taken.gone), (0, 1, 0));
    assert_eq!(id_of(&conn, "Umbrella"), acme);
    assert_eq!(
        milestones::external(&conn, "notion", "p1").unwrap(),
        Some(acme)
    );
}

// --- the person's own changes ---

#[test]
fn what_the_person_changed_in_pm_stays_until_the_row_changes_it() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    let acme = id_of(&conn, "Acme");
    conn.execute(
        "UPDATE project_milestones SET due_date = '2027-01-20', label = 'Acme, London' WHERE id = ?1",
        [acme],
    )
    .unwrap();
    assert_eq!(again(&mut conn, id, &[ACME, GLOBEX]), Taken::default());
    // Only the status changed in the list.
    let offer: &[&str] = &["Acme", "Offer", "2027-02-01", ""];
    again(&mut conn, id, &[offer, GLOBEX]);
    let now = milestones(&conn).remove(0);
    assert_eq!(now.2, "Acme, London");
    assert_eq!(now.3.as_deref(), Some("2027-01-20"));
    assert_eq!(now.4, "almost_done");
    let shown = shown(&conn, "Career").unwrap().remove(0);
    assert_eq!(shown.rows[0].due.as_deref(), Some("2027-02-01"));
    assert_eq!(shown.rows[0].status, None);
    // And now its day did.
    again(
        &mut conn,
        id,
        &[&["Acme", "Offer", "2027-02-05", ""], GLOBEX],
    );
    assert_eq!(milestones(&conn)[0].3.as_deref(), Some("2027-02-05"));
}

#[test]
fn a_milestone_the_person_removed_doesnt_come_back() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    milestones::remove_in(&conn, id_of(&conn, "Acme")).unwrap_err();
    let tx = conn.transaction().unwrap();
    let acme = id_of(&tx, "Acme");
    milestones::remove_in(&tx, acme).unwrap();
    tx.commit().unwrap();
    let edited: &[&str] = &["Acme", "Offer", "2027-02-01", "called"];
    let taken = again(&mut conn, id, &[GLOBEX, edited]);
    assert_eq!(taken, Taken::default());
    // Nor after a reading that saw only the beginning of the list.
    let mut part = jobs(&[GLOBEX]);
    part.complete = false;
    take(&mut conn, id, &part, &reading()).unwrap();
    assert_eq!(again(&mut conn, id, &[GLOBEX, edited]), Taken::default());
    assert_eq!(labels(&conn), ["Globex"]);
}

#[test]
fn a_row_that_was_done_becomes_a_milestone_once_it_is_open_again() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[&["Initech", "Rejected", "", ""]]);
    assert!(milestones(&conn).is_empty());
    let taken = again(&mut conn, id, &[&["Initech", "Applied", "", ""]]);
    assert_eq!(taken.made, 1);
    // And done again, it is done, not gone.
    again(&mut conn, id, &[&["Initech", "Rejected", "", ""]]);
    assert_eq!(milestones(&conn)[0].4, "done");
}

// --- rows that went ---

#[test]
fn a_row_that_went_keeps_its_milestone_until_the_person_answers() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    let globex = id_of(&conn, "Globex");
    assert_eq!(again(&mut conn, id, &[ACME]).gone, 1);
    assert_eq!(again(&mut conn, id, &[ACME]).gone, 1);
    assert_eq!(labels(&conn), ["Acme", "Globex"]);
    let gone: Vec<bool> = shown(&conn, "Career").unwrap()[0]
        .rows
        .iter()
        .map(|r| r.gone)
        .collect();
    assert_eq!(gone.iter().filter(|g| **g).count(), 1);
    // Back in the list, it is the same one.
    let taken = again(&mut conn, id, &[GLOBEX, ACME]);
    assert_eq!(taken, Taken::default());
    assert_eq!(id_of(&conn, "Globex"), globex);
    // Gone for good, and kept: it is the person's own then.
    again(&mut conn, id, &[ACME]);
    assert_eq!(settle_gone(&mut conn, id, true).unwrap(), 1);
    assert_eq!(labels(&conn), ["Acme", "Globex"]);
    assert_eq!(again(&mut conn, id, &[ACME]), Taken::default());
    // And the other one, removed.
    again(&mut conn, id, &[]);
    assert_eq!(settle_gone(&mut conn, id, false).unwrap(), 1);
    assert_eq!(labels(&conn), ["Globex"]);
}

#[test]
fn a_finished_row_that_went_asks_nothing() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    again(
        &mut conn,
        id,
        &[&["Acme", "Rejected", "2027-02-01", ""], GLOBEX],
    );
    assert_eq!(again(&mut conn, id, &[GLOBEX]), Taken::default());
    assert_eq!(labels(&conn), ["Acme", "Globex"]);
    let kind: Option<String> = conn
        .query_row(
            "SELECT source_type FROM project_milestones WHERE label = 'Acme'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kind, None, "it is PM's own now");
}

#[test]
fn a_list_pm_read_only_a_part_of_says_nothing_about_the_rest() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    let before = milestones(&conn);
    let mut part = jobs(&[ACME]);
    part.complete = false;
    assert_eq!(
        take(&mut conn, id, &part, &reading()).unwrap(),
        Taken::default()
    );
    assert_eq!(again(&mut conn, id, &[ACME, GLOBEX]), Taken::default());
    assert_eq!(milestones(&conn), before);
}

// --- choosing ---

#[test]
fn a_rows_own_project_counts_only_if_there_is_one_of_that_name() {
    let (_dir, mut conn) = store();
    let columns = &["Task", "Status", "Project"];
    let with = Mapping {
        title: "Task".into(),
        status: Some("Status".into()),
        project: Some("Project".into()),
        ..Mapping::default()
    };
    let first = list(
        columns,
        &[
            &["Paint", "Open", "boat"],
            &["Write", "Open", "Nowhere"],
            &["Call", "Open", "Unsorted"],
        ],
    );
    let (id, _) = begin(&mut conn, &SHEET, "Career", &with, &first, &reading()).unwrap();
    let places: Vec<String> = milestones(&conn).into_iter().map(|m| m.1).collect();
    assert_eq!(places, ["Boat", "Career", "Career"]);
    assert!(!tags::project_names(&conn)
        .unwrap()
        .contains(&"Nowhere".to_string()));
    // It shows on both pages, each with its own rows.
    assert_eq!(shown(&conn, "Boat").unwrap()[0].rows.len(), 1);
    assert_eq!(shown(&conn, "Career").unwrap()[0].rows.len(), 2);
    let then = list(
        columns,
        &[
            &["Paint", "Open", ""],
            &["Write", "Open", "Boat"],
            &["Call", "Open", "Unsorted"],
        ],
    );
    take(&mut conn, id, &then, &reading()).unwrap();
    let places: Vec<String> = milestones(&conn).into_iter().map(|m| m.1).collect();
    assert_eq!(places, ["Career", "Boat", "Career"]);
}

#[test]
fn choosing_again_moves_the_rows_and_keeps_their_milestones() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    let ids: Vec<i64> = milestones(&conn).iter().map(|m| m.0).collect();
    let mut other = mapping();
    other.statuses = BTreeMap::from([("Applied".to_string(), "almost_done".to_string())]);
    let list = jobs(&[ACME, GLOBEX]);
    let (same, _) = begin(&mut conn, &SHEET, "Boat", &other, &list, &reading()).unwrap();
    assert_eq!(same, id);
    let now = milestones(&conn);
    assert_eq!(now.iter().map(|m| m.0).collect::<Vec<_>>(), ids);
    assert!(now.iter().all(|m| m.1 == "Boat"));
    assert_eq!(now[0].4, "almost_done");
    let chosen = chosen(&conn, &SHEET).unwrap().unwrap();
    assert_eq!((chosen.id, chosen.project.as_str()), (id, "Boat"));
    assert_eq!(chosen.mapping, other);
}

#[test]
fn a_list_that_cant_be_followed_leaves_no_trace() {
    let (_dir, mut conn) = store();
    let rows: Vec<Vec<String>> = (0..=ROWS_MOST)
        .map(|n| vec![format!("Book {n}"), "To read".into()])
        .collect();
    let rows: Vec<Vec<&str>> = rows
        .iter()
        .map(|r| r.iter().map(String::as_str).collect())
        .collect();
    let rows: Vec<&[&str]> = rows.iter().map(Vec::as_slice).collect();
    let refused = |conn: &mut Connection, project: &str, list: &List| {
        let error = begin(conn, &SHEET, project, &mapping(), list, &reading());
        error.unwrap_err().to_string()
    };
    assert!(refused(&mut conn, "New one", &jobs(&rows)).contains("301 rows"));
    let missing = list(&["Firm", "Status", "Deadline"], &[&["Acme", "", ""]]);
    assert!(refused(&mut conn, "New one", &missing).contains("“Company”"));
    assert!(refused(&mut conn, "Unsorted", &jobs(&[ACME])).contains("Choose the project"));
    assert!(refused(&mut conn, "  ", &jobs(&[ACME])).contains("Choose the project"));
    assert!(milestones(&conn).is_empty());
    assert!(!follows(&conn, SHEETS, "gfile:f1").unwrap());
    assert!(!tags::project_names(&conn)
        .unwrap()
        .contains(&"New one".to_string()));
}

#[test]
fn a_followed_list_that_grew_too_long_says_so_and_goes_on() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME]);
    let names: Vec<String> = (0..ROWS_MOST + 4).map(|n| format!("Job {n}")).collect();
    let mut rows: Vec<Vec<&str>> = vec![ACME.to_vec()];
    rows.extend(names.iter().map(|n| vec![n.as_str(), "To apply"]));
    let rows: Vec<&[&str]> = rows.iter().map(Vec::as_slice).collect();
    again(&mut conn, id, &rows);
    assert_eq!(milestones(&conn).len(), ROWS_MOST);
    let error = shown(&conn, "Career").unwrap()[0].error.clone();
    assert!(error.unwrap().contains("at most 300 rows"));
    assert_eq!(again(&mut conn, id, &rows), Taken::default());
}

#[test]
fn stopping_keeps_the_milestones_or_removes_them() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME, GLOBEX]);
    assert_eq!(stop(&mut conn, id, true).unwrap(), 2);
    assert_eq!(labels(&conn), ["Acme", "Globex"]);
    assert!(shown(&conn, "Career").unwrap().is_empty());
    // Followed again, the rows are new ones: the kept ones are the person's own.
    let id = start(&mut conn, &[ACME]);
    assert_eq!(milestones(&conn).len(), 3);
    assert_eq!(stop(&mut conn, id, false).unwrap(), 1);
    assert_eq!(labels(&conn), ["Acme", "Globex"]);
    // A reading that was under way when it was stopped does nothing.
    assert_eq!(again(&mut conn, id, &[GLOBEX]), Taken::default());
}

#[test]
fn a_renamed_project_keeps_its_lists_and_a_deleted_one_takes_them_along() {
    let (_dir, mut conn) = store();
    let id = start(&mut conn, &[ACME]);
    crate::projects::rename_project_satellites(&conn, "Career", "Work").unwrap();
    assert_eq!(shown(&conn, "Work").unwrap()[0].id, id);
    assert_eq!(again(&mut conn, id, &[ACME]), Taken::default());
    crate::projects::delete_project_satellites(&conn, "Work").unwrap();
    assert!(!follows(&conn, SHEETS, "gfile:f1").unwrap());
    let left: i64 = conn
        .query_row("SELECT count(*) FROM tracked_rows", [], |r| r.get(0))
        .unwrap();
    assert_eq!(left, 0);
}

// --- when it is read ---

#[test]
fn a_list_is_read_when_a_sync_found_it_changed_and_a_failed_one_later() {
    let (_dir, mut conn) = store();
    conn.execute(
        "INSERT INTO documents(id, vault_path, title, content_hash, project, source_type, source_id, \
                               source_content_hash) \
         VALUES (7, 'd7', 'Applications', 'h', 'Career', ?1, 'gdrive:someone@example.com:f1', 'v1')",
        [ingest::SOURCE_TYPE_INDEX_ONLY],
    )
    .unwrap();
    let key = source::key_of(&conn, 7).unwrap().unwrap();
    conn.execute(
        "INSERT INTO document_locations(document_id, source_id, source_state, provenance_key) \
         VALUES (7, 'gdrive:someone@example.com:f1', 'ok', ?1)",
        [&key],
    )
    .unwrap();
    assert!(key.starts_with(locations::GOOGLE_FILE));
    let place = Place {
        source_id: &key,
        ..SHEET
    };
    let begun = begin(
        &mut conn,
        &place,
        "Career",
        &mapping(),
        &jobs(&[ACME]),
        &reading(),
    );
    let id = begun.unwrap().0;
    let at = |minutes: i64| now() + chrono::TimeDelta::minutes(minutes);
    assert!(due(&conn, at(600), None).unwrap().is_empty());
    assert_eq!(due(&conn, at(0), Some(id)).unwrap().len(), 1);
    conn.execute(
        "UPDATE documents SET source_content_hash = 'v2' WHERE id = 7",
        [],
    )
    .unwrap();
    let wanted = due(&conn, at(1), None).unwrap().remove(0);
    assert_eq!((wanted.id, wanted.document), (id, 7));
    assert_eq!(wanted.version.as_deref(), Some("v2"));
    assert_eq!(wanted.columns, COLUMNS);
    trying(&conn, id, at(1)).unwrap();
    assert!(due(&conn, at(3), None).unwrap().is_empty());
    failed(&conn, id, "No network.").unwrap();
    assert!(due(&conn, at(30), None).unwrap().is_empty());
    assert_eq!(due(&conn, at(62), None).unwrap().len(), 1);
    let shown_error = shown(&conn, "Career").unwrap()[0].error.clone();
    assert_eq!(shown_error.as_deref(), Some("No network."));
    let read = ReadingOf {
        version: Some("v2".into()),
        now: at(62),
        ..reading()
    };
    take(&mut conn, id, &jobs(&[ACME]), &read).unwrap();
    assert!(due(&conn, at(600), None).unwrap().is_empty());
    // It left PM: nothing to read, and its milestones stay.
    conn.execute("DELETE FROM documents WHERE id = 7", [])
        .unwrap();
    assert!(due(&conn, at(600), Some(id)).unwrap().is_empty());
    assert_eq!(labels(&conn), ["Acme"]);
}

// --- what the columns look like ---

#[test]
fn a_date_is_read_the_way_the_column_says_it_is_written() {
    let read = |values: &[&str], month_first| days(values.iter().copied(), month_first);
    let some = |d: &str| Some(d.to_string());
    for (said, day) in [
        ("2027-03-01", "2027-03-01"),
        ("2027-03-01 00:00:00", "2027-03-01"),
        ("2027-03-01T09:30", "2027-03-01"),
        ("2027/3/1", "2027-03-01"),
        ("1 March 2027", "2027-03-01"),
        ("1 Mar 2027", "2027-03-01"),
        ("March 1, 2027", "2027-03-01"),
        ("Mon, 1 March 2027", "2027-03-01"),
        ("1.3.2027", "2027-03-01"),
        ("01/03/27", "2027-03-01"),
        ("2027年3月1日", "2027-03-01"),
    ] {
        assert_eq!(read(&[said], false), [some(day)], "{said}");
    }
    assert_eq!(read(&["3/1/2027"], true), [some("2027-03-01")]);
    // Another row can only be the day first, whatever the person's region.
    assert_eq!(
        read(&["3/1/2027", "25/1/2027"], true),
        [some("2027-01-03"), some("2027-01-25")]
    );
    assert_eq!(
        read(&["3/1/2027", "1/25/2027"], false),
        [some("2027-03-01"), some("2027-01-25")]
    );
    for none in ["", "soon", "31/2/2027", "12", "1/2", "99999", "0001-01-01"] {
        assert_eq!(read(&[none], false), [None], "{none}");
    }
}

#[test]
fn a_status_is_taken_for_what_it_most_likely_means() {
    for (said, means) in [
        ("", "not_started"),
        ("To apply", "not_started"),
        ("FALSE", "not_started"),
        ("Interview", "in_progress"),
        ("Offer", "almost_done"),
        ("Rejected", "done"),
        ("True", "done"),
        ("Erledigt", "done"),
        ("पूरा", "done"),
        ("已完成", "done"),
    ] {
        assert_eq!(progress(said), means, "{said}");
    }
    let statuses = BTreeMap::from([("Offer".to_string(), "done".to_string())]);
    let chosen = Mapping {
        statuses,
        ..Mapping::default()
    };
    assert_eq!(chosen.progress_of(" Offer "), "done");
    assert_eq!(chosen.progress_of("Interview"), "in_progress");
}

#[test]
fn only_a_list_with_a_status_or_a_deadline_is_offered() {
    assert!(look_followed(&["Company", "Status"]));
    assert!(look_followed(&["Buch", "Fällig am"]));
    assert!(!look_followed(&["Date", "Amount", "Shop"]));
    assert!(!look_followed(&["Status"]));
}

#[test]
fn the_columns_are_guessed_by_their_names_and_what_is_in_them() {
    let guessed = guess(&jobs(&[ACME, GLOBEX]), false).unwrap();
    assert_eq!(guessed, mapping());
    let other = list(
        &["#", "Thing", "Due", "Project"],
        &[&["1", "Paint the hull", "soon", "Boat"]],
    );
    let guessed = guess(&other, false).unwrap();
    assert_eq!(guessed.title, "Thing");
    assert_eq!(guessed.date, None, "nothing in it names a day");
    assert_eq!(guessed.project.as_deref(), Some("Project"));
    assert_eq!(guess(&list(&["", ""], &[]), false), None);
}

fn tab(name: &str, headers: &[&str], rows: &[&[&str]]) -> SheetData {
    let text = |cells: &[&str]| cells.iter().map(|c| c.to_string()).collect::<Vec<_>>();
    SheetData {
        name: name.into(),
        headers: text(headers),
        col_count: headers.len() as i64,
        cols_truncated: false,
        row_count: rows.len() as i64,
        inferred_types: Vec::new(),
        date_range: None,
        rows: rows.iter().map(|r| text(r)).collect(),
        truncated: false,
    }
}

#[test]
fn a_renamed_tab_is_found_by_its_columns_and_never_guessed() {
    let (jobs, notes) = (tab("Jobs 2027", COLUMNS, &[]), tab("Notes", &["Text"], &[]));
    let columns: Vec<String> = COLUMNS.iter().map(|c| c.to_string()).collect();
    let both = [notes.clone(), jobs.clone()];
    let name = |sheets: &[SheetData], part: &str, columns: &[String]| {
        part_of(sheets, part, columns).map(|s| s.name.clone()).ok()
    };
    assert_eq!(name(&both, "Notes", &columns).as_deref(), Some("Notes"));
    assert_eq!(name(&both, "Jobs", &columns).as_deref(), Some("Jobs 2027"));
    assert_eq!(name(&both, "Jobs", &[]), None);
    let twice = [jobs.clone(), tab("Copy", COLUMNS, &[]), notes];
    assert_eq!(name(&twice, "Jobs", &columns), None);
    assert_eq!(name(&[jobs], "Jobs", &[]).as_deref(), Some("Jobs 2027"));
}

#[test]
fn the_person_sees_what_is_in_each_column() {
    let sheet = tab(
        "Jobs",
        &["Company", "Status", "Deadline", "", "Status"],
        &[
            &["Acme", "Applied", "2027-02-01 00:00:00", "x", "a"],
            &["Globex", "Applied", "", "", "b"],
            &["Hooli", "", "later", "", "c"],
        ],
    );
    let part = look(&sheet, false);
    assert_eq!((part.rows, part.cut), (3, false));
    let names: Vec<&str> = part.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Company", "Status", "Deadline"]);
    let status: Vec<_> = part.columns[1]
        .values
        .iter()
        .map(|v| (v.value.as_str(), v.rows, v.progress.as_str()))
        .collect();
    assert_eq!(
        status,
        [("Applied", 2, "in_progress"), ("", 1, "not_started")]
    );
    assert_eq!((part.columns[2].filled, part.columns[2].dates), (2, 1));
    let mut cut = sheet;
    cut.truncated = true;
    assert!(!list_of(&cut).complete);
}
