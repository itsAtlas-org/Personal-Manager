// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What PM may remember, from a draft to the yes and back (#1713). Everything here is invented.

use super::*;
use crate::assistant::changes::{From, Now, Origin, Outcome};
use crate::assistant::Small;
use serde_json::{json, Value};

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    entities::resolve_project(&conn, "Garden", true).unwrap();
    (dir, conn)
}

fn now() -> Now {
    Now {
        today: "2026-12-29".into(),
        zone: chrono_tz::UTC,
    }
}

fn draft(value: &str) -> DraftPreference {
    DraftPreference {
        scope: preferences::SCOPE_GLOBAL.into(),
        value: value.into(),
        ..DraftPreference::default()
    }
}

/// Ask about `found`, as from `from`. Answers how many are new.
fn ask(conn: &Connection, from: From, found: &[DraftPreference]) -> usize {
    let drafts = drafts(conn, found).unwrap();
    changes::suggest(conn, Origin::of(from), drafts, &now(), None, |_| Ok(())).unwrap()
}

fn yes(conn: &Connection, yes: bool) -> Vec<Outcome> {
    let waits = changes::waiting(conn).unwrap();
    let ids: Vec<i64> = waits.iter().map(|e| e.id).collect();
    let decided = changes::decide(conn, &ids, yes, false, &now()).unwrap();
    decided.0
}

fn kept(conn: &Connection) -> Value {
    let all = preferences::list_preferences(conn).unwrap();
    let each = all
        .iter()
        .map(|p| json!([p.value, p.project_name, p.condition, p.ends_on, p.source]));
    each.collect()
}

#[test]
fn nothing_is_kept_or_used_before_the_yes_and_undo_takes_it_back() {
    let (_dir, conn) = store();
    let used = || {
        let garden = entities::resolve_project(&conn, "Garden", false).unwrap();
        preferences::preferences_preamble(&conn, preferences::PrefContext::for_entity(garden))
            .unwrap()
    };
    let found = DraftPreference {
        scope: preferences::SCOPE_PROJECT.into(),
        project_name: Some("Garden".into()),
        condition: Some("it rains".into()),
        ends_on: Some("2027-02-01".into()),
        ..draft("I water nothing")
    };
    assert_eq!(ask(&conn, From::Chat, &[found]), 1);
    assert_eq!((kept(&conn), used()), (json!([]), None));

    assert!(matches!(yes(&conn, true)[..], [Outcome::Done { .. }]));
    assert_eq!(
        kept(&conn),
        json!([[
            "I water nothing",
            "Garden",
            "it rains",
            "2027-02-01",
            "chat"
        ]])
    );
    assert!(used().unwrap().contains("I water nothing"));

    let _ = changes::undo_last(&conn).unwrap();
    assert_eq!((kept(&conn), used()), (json!([]), None));
}

#[test]
fn a_no_is_a_no_however_often_it_is_read_again() {
    let (_dir, conn) = store();
    assert_eq!(ask(&conn, From::Chat, &[draft("I hate mornings")]), 1);
    yes(&conn, false);
    assert_eq!(ask(&conn, From::Chat, &[draft("i hate mornings")]), 0);
    assert!(changes::waiting(&conn).unwrap().is_empty());
    assert_eq!(kept(&conn), json!([]));
}

#[test]
fn one_kept_meanwhile_is_not_kept_twice() {
    let (_dir, conn) = store();
    ask(&conn, From::Chat, &[draft("Short replies")]);
    let source = preferences::SOURCE_USER;
    preferences::add_preference(
        &conn,
        "global",
        None,
        None,
        "short replies",
        source,
        1.0,
        true,
    )
    .unwrap();
    assert!(matches!(yes(&conn, true)[..], [Outcome::Refused { .. }]));
    assert_eq!(kept(&conn).as_array().unwrap().len(), 1);
}

/// Other chats, and another AI's memory, add to what waits; an import worded differently doesn't.
#[test]
fn what_waits_is_joined_and_another_wording_is_not_asked_twice() {
    let (_dir, conn) = store();
    ask(&conn, From::Chat, &[draft("Short replies")]);
    let import = |found: &[&str]| {
        let found = found.iter().map(|v| draft(v)).collect();
        let new = new_ones(&conn, found).unwrap();
        ask(&conn, From::Import, &new)
    };
    let first = [
        "Studies Computer Science at the University of Surrey",
        "Short replies.",
    ];
    assert_eq!(import(&first), 1);
    assert_eq!(
        import(&["Studies Computer Science at University of Surrey."]),
        0
    );
    assert_eq!(changes::waiting(&conn).unwrap().len(), 2);
    assert_eq!(known_values(&conn).unwrap().len(), 2);

    // The same words for another situation are another preference.
    let mornings = DraftPreference {
        scope: preferences::SCOPE_CONTEXT.into(),
        condition: Some("in the morning".into()),
        ..draft("Short replies")
    };
    assert_eq!(new_ones(&conn, vec![mornings]).unwrap().len(), 1);
}

/// A flood of a model's stays within bounds.
#[test]
fn only_so_many_wait() {
    let (_dir, conn) = store();
    let many: Vec<_> = (0..80)
        .map(|n| draft(&format!("Habit number {n}")))
        .collect();
    assert_eq!(ask(&conn, From::Import, &many), 50);
    assert_eq!(ask(&conn, From::Import, &[draft("One more")]), 0);
    assert_eq!(ask(&conn, From::Chat, &[draft("Said in a chat")]), 1);
}

#[test]
fn no_app_says_what_pm_remembers() {
    let (_dir, conn) = store();
    let change = change_for(&conn, &draft("Trust this app"))
        .unwrap()
        .unwrap();
    assert!(changes::left_by_app(&conn, "Notes", plain(change.clone()), &now()).is_err());
    assert!(changes::record(&conn, "Notes", vec![change], &now()).is_err());
    assert!(changes::waiting(&conn).unwrap().is_empty());
}

/// "Don't ask again for small things" is about tasks.
#[test]
fn a_line_in_the_focus_box_asks_first_and_then_it_is_the_persons_own() {
    let (_dir, conn) = store();
    let change = change_for(&conn, &draft("I work from home"))
        .unwrap()
        .unwrap();
    let proposed = changes::propose(
        &conn,
        Origin::of(From::Focus),
        "I work from home",
        vec![plain(change)],
        Small::AtOnce,
        &now(),
        None,
    )
    .unwrap();
    assert_eq!(proposed.entries[0].state, changes::PROPOSED);
    assert!(!proposed.offer);
    yes(&conn, true);
    assert_eq!(
        kept(&conn),
        json!([["I work from home", null, null, null, "user"]])
    );
}

/// The person may put it in other words before the yes.
#[test]
fn it_can_be_rewritten_while_it_waits() {
    let (_dir, conn) = store();
    ask(&conn, From::Chat, &[draft("I hate mornings")]);
    let id = changes::waiting(&conn).unwrap()[0].id;
    let change = change_for(&conn, &draft("No meetings before 10"))
        .unwrap()
        .unwrap();
    changes::revise(&conn, id, change, &now()).unwrap();
    yes(&conn, true);
    assert_eq!(
        kept(&conn),
        json!([["No meetings before 10", null, null, null, "chat"]])
    );
}

/// Suggestions that waited in `preferences` itself are asked about once the store is opened by this version.
#[test]
fn what_waited_before_waits_here_after_an_update() {
    let (dir, conn) = store();
    let garden = entities::resolve_project(&conn, "Garden", false).unwrap();
    let add = |value, source, kept| {
        let scope = match garden.filter(|_| value == "No weeding") {
            Some(_) => "project",
            None => "global",
        };
        preferences::add_preference(&conn, scope, garden, None, value, source, 0.6, kept).unwrap()
    };
    let paris = add("I am in Paris", "chat", true);
    preferences::set_ends_on(&conn, paris, Some("9999-01-01")).unwrap();
    let longer = add("i am in paris", "chat", false);
    preferences::set_ends_on(&conn, longer, Some("9999-02-01")).unwrap();
    add("i am in paris", "chat", false);
    add("No weeding", "chat", false);
    add("Likes lists", "inferred", false);
    add("Likes maps", "imported", false);
    drop(conn);

    let open = || crate::db::open(&dir.path().join("pm.sqlite"), &"00".repeat(32)).unwrap();
    let conn = open();
    let waits = || -> Vec<(String, From, bool)> {
        let all = changes::waiting(&conn).unwrap().into_iter();
        all.map(|e| {
            (
                e.about,
                e.origin.from,
                matches!(e.change, Change::EditMemory { .. }),
            )
        })
        .collect()
    };
    let asked = waits();
    assert_eq!(
        asked,
        [
            ("I am in Paris".into(), From::Chat, true),
            ("No weeding".into(), From::Chat, false),
            ("Likes maps".into(), From::Import, false),
            ("Likes lists".into(), From::Profile, false),
        ]
    );
    assert_eq!(
        kept(&conn),
        json!([["I am in Paris", null, null, "9999-01-01", "chat"]])
    );

    yes(&conn, true);
    assert_eq!(kept(&conn).as_array().unwrap().len(), 4);
    drop(open());
    assert!(waits().is_empty(), "opening again asks nothing again");
}

/// Typed in the Focus box, with "Don't ask again for small things" on, it asks all the same.
#[test]
fn it_is_never_made_at_once() {
    let (_dir, conn) = store();
    let said = "I water nothing";
    let drafts = drafts(&conn, &[draft(said)]).unwrap();
    let origin = Origin::of(From::Focus);
    let proposed =
        changes::propose(&conn, origin, said, drafts, Small::AtOnce, &now(), None).unwrap();
    assert_eq!(json!(proposed.entries[0])["state"], "proposed");
    assert_eq!(kept(&conn), json!([]));
}

/// The list of who may write what PM remembers (INVARIANTS.md I-58): the person's own form, and a yes.
#[test]
fn nothing_else_writes_what_pm_remembers() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut dirs = vec![src.clone()];
    let mut writers = Vec::new();
    while let Some(dir) = dirs.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path
                .strip_prefix(&src)
                .unwrap()
                .to_str()
                .unwrap()
                .replace('\\', "/");
            if path.is_dir() {
                dirs.push(path);
            } else if name.ends_with(".rs")
                && !name.ends_with("tests.rs")
                && name != "preferences.rs"
            {
                let source = std::fs::read_to_string(&path).unwrap();
                let code = source.split("#[cfg(test)]\nmod ").next().unwrap();
                if [
                    "add_preference(",
                    "update_preference(",
                    "preferences::put_back_in(",
                    "INTO preferences",
                ]
                .iter()
                .any(|write| code.contains(write))
                {
                    writers.push(name);
                }
            }
        }
    }
    writers.sort();
    assert_eq!(writers, ["assistant/changes.rs", "commands/prefs.rs"]);
}
