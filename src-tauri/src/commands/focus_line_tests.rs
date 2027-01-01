// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

fn line() -> pick::Line {
    pick::Line {
        which: pick::Which::Entry { id: 1 },
        key: focus_shown::key_of(Some("https://example.org/a"), "One"),
        text: "One".into(),
        says: "What it is.".into(),
        kind: "Idea".into(),
        why: String::new(),
        check: "By hand.".into(),
        source: "A list.".into(),
        link: Some("https://example.org/a".into()),
        document: Some(3),
        place: "Ideas".into(),
        fresh: true,
    }
}

fn store(on: bool) -> (tempfile::TempDir, Connection, Today) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    conn.execute_batch(
        "INSERT INTO watches(id, kind, key, name, created_at) VALUES (1, 'document', 'k', 'Ideas', 'x'); \
         INSERT INTO watched_documents(id, watch_id, key, name, layout) VALUES (1, 1, 'k', 'Ideas', 'entries'); \
         INSERT INTO watched_entries(document_id, key, place, title, kind, says, why, checks, source) \
             VALUES (1, 'a', 0, 'One', 'Idea', '', '', '', ''), (1, 'b', 1, 'Two', 'Idea', '', '', '', '');",
    )
    .unwrap();
    let today = Today {
        now: "2026-12-30T08:00:00Z".parse().unwrap(),
        zone: chrono_tz::UTC,
        pick: "2026-12-30".parse().unwrap(),
        civil: "2026-12-30".into(),
        on,
    };
    (dir, conn, today)
}

#[test]
fn pms_line_says_what_the_entry_says() {
    let shown = of_pm(line());
    assert!(shown.from.is_none());
    assert_eq!(shown.line.site.as_deref(), Some("example.org"));
    let pick = shown.pick.unwrap();
    assert_eq!(
        (pick.check.as_str(), pick.source.as_str(), pick.document),
        ("By hand.", "A list.", Some("#pm-open/document/3".into()))
    );
}

#[test]
fn a_line_is_there_only_while_the_assistant_is_on() {
    let (_d, conn, mut today) = store(true);
    assert!(pick::by_itself(&conn, today.now, today.zone, today.pick).unwrap());
    assert!(today.line(&conn, true).unwrap().unwrap().pick.is_some());
    today.on = false;
    assert!(today.line(&conn, true).unwrap().is_none());
}

#[test]
fn a_line_that_is_sent_away_comes_back_with_undo() {
    let (_d, conn, today) = store(true);
    pick::by_itself(&conn, today.now, today.zone, today.pick).unwrap();
    let there = || today.line(&conn, true).unwrap().unwrap();
    let first = there();
    for going in [Going::Later, Going::ForGood] {
        go(&conn, &today, &first.key, going).unwrap();
        assert_ne!(there().key, first.key, "{going:?}");
        go(&conn, &today, &first.key, Going::Back).unwrap();
        assert_eq!(there().key, first.key, "{going:?}");
    }
    assert!(go(&conn, &today, "' OR 1", Going::Later).is_err());
}

#[test]
fn a_task_of_it_waits_for_a_yes() {
    let (_d, conn, _) = store(true);
    let now = changes::Now {
        today: "2026-12-30".into(),
        zone: chrono_tz::UTC,
    };
    let told = changes::propose(
        &conn,
        Origin::of(From::Pick),
        "The line of the day",
        vec![task_of(line())],
        Small::AtOnce,
        &now,
        None,
    )
    .unwrap();
    assert_eq!(told.entries.len(), 1);
    assert_eq!(told.entries[0].state, "proposed");
    let Change::AddTask { title, why, .. } = &told.entries[0].change else {
        panic!("it is a task to add");
    };
    assert_eq!(title, "One");
    assert_eq!(why.as_deref(), Some("What it is. https://example.org/a"));
}
