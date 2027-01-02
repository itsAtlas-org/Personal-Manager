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

fn in_focus(conn: &Connection, line: &str, draft: &DraftPreference, old: Option<i64>) -> Proposed {
    said_in_focus(conn, line, draft, Ok(old), false, &now()).unwrap()
}

/// What they type of themselves is kept there and then, shown as saved, and taken back with one press.
#[test]
fn a_line_in_the_focus_box_is_kept_at_once() {
    let (_dir, conn) = store();
    let proposed = in_focus(&conn, "I work from home", &draft("I work from home"), None);
    assert_eq!(json!(proposed.entries[0])["state"], "applied");
    assert!(!proposed.offer);
    assert_eq!(
        kept(&conn),
        json!([["I work from home", null, null, null, "user"]])
    );
    let _ = changes::undo(&conn, &[proposed.entries[0].id], false).unwrap();
    assert_eq!(kept(&conn), json!([]));
}

/// A model's wording is never kept as theirs without a question: then it is their own line.
#[test]
fn it_is_kept_in_the_persons_own_words() {
    let (_dir, conn) = store();
    let found = DraftPreference {
        condition: Some("at the office".into()),
        ends_on: Some("2027-02-01".into()),
        ..draft("Prefers brief answers")
    };
    let line = "  halt dich bitte kurz, wenn ich arbeite ";
    in_focus(&conn, line, &found, None);
    assert_eq!(
        kept(&conn),
        json!([[line.trim(), null, null, "2027-02-01", "user"]])
    );
}

#[test]
fn a_line_that_was_heard_or_could_not_be_compared_asks_first() {
    let (_dir, conn) = store();
    let found = draft("I work from home");
    let line = "I work from home";
    let heard = said_in_focus(&conn, line, &found, Ok(None), true, &now()).unwrap();
    assert_eq!(heard.entries[0].state, changes::PROPOSED);
    let failed = Err(crate::error::Error::Other("no model".into()));
    let unsure = said_in_focus(&conn, line, &found, failed, false, &now()).unwrap();
    assert_eq!(unsure.entries[0].state, changes::PROPOSED);
    assert_eq!(kept(&conn), json!([]));
}

/// "I moved to Leeds": PM asks, the old one holds until the yes, and after it stays with its dates.
#[test]
fn what_goes_against_something_kept_asks_and_the_old_one_stays_with_its_dates() {
    let (_dir, conn) = store();
    in_focus(&conn, "I live in York", &draft("I live in York"), None);
    let york = preferences::list_preferences(&conn).unwrap()[0].id;
    let used = || {
        preferences::relevant_preferences(&conn, preferences::PrefContext::global())
            .unwrap()
            .into_iter()
            .map(|p| p.value)
            .collect::<Vec<_>>()
    };
    let today = crate::clock::today_sql_in(chrono_tz::UTC);
    let now = Now {
        today: today.clone(),
        zone: chrono_tz::UTC,
    };
    let moved = draft("I moved to Leeds");
    let asked = said_in_focus(
        &conn,
        "I moved to Leeds",
        &moved,
        Ok(Some(york)),
        false,
        &now,
    )
    .unwrap();
    let entry = &asked.entries[0];
    assert_eq!(entry.state, changes::PROPOSED);
    let sides = &entry.fields[0];
    assert_eq!(
        (sides.from.as_deref(), sides.to.as_deref()),
        (Some("I live in York"), Some("I moved to Leeds"))
    );
    assert_eq!(used(), ["I live in York"]);

    let _ = changes::decide(&conn, &[entry.id], true, false, &now).unwrap();
    assert_eq!(used(), ["I moved to Leeds"]);
    let all = preferences::list_preferences(&conn).unwrap();
    let (old, new) = (
        all.iter().find(|p| p.id == york).unwrap(),
        all.iter().find(|p| p.id != york).unwrap(),
    );
    assert!(old.ended && old.ends_on.as_deref() < Some(&*today));
    assert_eq!(new.starts_on.as_deref(), Some(&*today));
    assert_eq!(new.replaces, Some(york));

    // Back to how it was, with the end it had: none.
    let _ = changes::undo(&conn, &[entry.id], false).unwrap();
    assert_eq!(used(), ["I live in York"]);
    let all = preferences::list_preferences(&conn).unwrap();
    assert_eq!((all.len(), all[0].ends_on.as_deref()), (1, None));
}

/// "That isn't about me" takes it back, and PM doesn't come with it again.
#[test]
fn what_is_not_about_them_goes_and_stays_away() {
    let (_dir, conn) = store();
    let line = "I am the king of France";
    let saved = in_focus(&conn, line, &draft(line), None);
    let _ = changes::not_about_me(&conn, saved.entries[0].id).unwrap();
    assert_eq!(kept(&conn), json!([]));
    assert_eq!(ask(&conn, From::Chat, &[draft(line)]), 0);
    assert!(changes::log(&conn, 0, 10).unwrap().is_empty());
}

/// Deleted in Teach is gone: from the prompts, from the log, and from what waits to change it.
#[test]
fn a_deleted_one_is_gone_from_the_log_too() {
    let (_dir, conn) = store();
    let found = draft("I am in Paris");
    in_focus(&conn, "I am in Paris", &found, None);
    let id = preferences::list_preferences(&conn).unwrap()[0].id;
    let longer = DraftPreference {
        ends_on: Some("9999-02-01".into()),
        ..found
    };
    assert_eq!(ask(&conn, From::Chat, &[longer]), 1);
    delete(&conn, id).unwrap();
    assert_eq!(kept(&conn), json!([]));
    assert!(changes::waiting(&conn).unwrap().is_empty());
    let left: i64 = conn
        .query_row("SELECT COUNT(*) FROM assistant_batches", [], |r| r.get(0))
        .unwrap();
    assert_eq!(left, 0);
}

/// A chat with one message of the person's, and something PM remembers from it.
fn said_in_a_chat(conn: &Connection, text: &str) -> (i64, i64) {
    conn.execute_batch("INSERT INTO conversations(title) VALUES ('A chat')")
        .unwrap();
    let chat = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO messages(conversation_id, role, content) VALUES (?1, 'user', ?2)",
        rusqlite::params![chat, text],
    )
    .unwrap();
    let message = conn.last_insert_rowid();
    let change = change_for(conn, &draft(text)).unwrap().unwrap();
    let said = Said {
        chat,
        message: Some(message),
    };
    let origin = Origin {
        conversation: Some(chat),
        ..Origin::of(From::Chat)
    };
    let drafts = vec![plain(placed(change, None, Some(said)))];
    changes::suggest(conn, origin, drafts, &now(), None, |_| Ok(())).unwrap();
    (chat, message)
}

#[test]
fn a_memory_knows_its_line_and_outlives_the_chat() {
    let (_dir, conn) = store();
    let (chat, message) = said_in_a_chat(&conn, "I hate mornings");
    yes(&conn, true);
    let one = || preferences::list_preferences(&conn).unwrap().remove(0);
    assert_eq!(
        (one().conversation_id, one().message_id),
        (Some(chat), Some(message))
    );
    assert_eq!(from_chat(&conn, chat).unwrap(), 1);
    conn.execute("DELETE FROM conversations WHERE id = ?1", [chat])
        .unwrap();
    assert_eq!((one().conversation_id, one().message_id), (None, None));
    assert_eq!(one().value, "I hate mornings");
}

#[test]
fn a_chat_can_take_its_memories_along_and_only_those() {
    let (_dir, conn) = store();
    let (first, _) = said_in_a_chat(&conn, "I hate mornings");
    yes(&conn, true);
    let (second, _) = said_in_a_chat(&conn, "I like tea");
    assert_eq!(
        from_chat(&conn, second).unwrap(),
        1,
        "one that waits counts"
    );
    delete_from_chat(&conn, second).unwrap();
    assert!(changes::waiting(&conn).unwrap().is_empty());
    assert_eq!(kept(&conn).as_array().unwrap().len(), 1);
    delete_from_chat(&conn, first).unwrap();
    assert_eq!(kept(&conn), json!([]));
}

fn contact(conn: &Connection, name: &str, work: &str) -> i64 {
    let (given, family) = name.split_once(' ').unwrap();
    conn.execute(
        "INSERT INTO people(uid, display_name, given_name, family_name, sort_key) \
         VALUES (?1, ?1, ?2, ?3, ?1)",
        [name, given, family],
    )
    .unwrap();
    let id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO person_details(person_id, kind, value) VALUES (?1, 'work', ?2)",
        rusqlite::params![id, work],
    )
    .unwrap();
    id
}

/// It points to the one person the name is; of two with one name the person says which, before the yes.
#[test]
fn of_two_people_with_one_name_the_person_says_which() {
    let (_dir, conn) = store();
    let ann = contact(&conn, "Ann Lee", "Bakery");
    let line = "Ann prefers calls";
    let saved = in_focus(&conn, line, &draft(line), None);
    assert_eq!(json!(saved.entries[0])["state"], "applied");
    assert_eq!(
        preferences::list_preferences(&conn).unwrap()[0].person_id,
        Some(ann)
    );

    let (reed, okoro) = (
        contact(&conn, "Sam Reed", "Garage"),
        contact(&conn, "Sam Okoro", "School"),
    );
    let line = "Sam hates calls";
    let asked = in_focus(&conn, line, &draft(line), None);
    let entry = &asked.entries[0];
    assert_eq!(entry.state, changes::PROPOSED);
    let mut which: Vec<_> = entry.which.iter().map(|p| (p.id, p.hint.clone())).collect();
    which.sort();
    assert_eq!(
        which,
        [
            (reed, Some("Garage".to_owned())),
            (okoro, Some("School".to_owned()))
        ]
    );
    assert!(matches!(yes(&conn, true)[..], [Outcome::Refused { .. }]));

    let Change::AddMemory(mut m) = entry.change.clone() else {
        panic!("something new")
    };
    m.person = Some(okoro);
    changes::revise(&conn, entry.id, Change::AddMemory(m), &now()).unwrap();
    yes(&conn, true);
    let all = preferences::list_preferences(&conn).unwrap();
    let sam = all.iter().find(|p| p.value == line).unwrap();
    assert_eq!(sam.person_id, Some(okoro));
    // By the whole name there is nothing to ask.
    let line = "Sam Reed likes tea";
    in_focus(&conn, line, &draft(line), None);
    let all = preferences::list_preferences(&conn).unwrap();
    assert_eq!(
        all.iter().find(|p| p.value == line).unwrap().person_id,
        Some(reed)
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

/// Whatever a model read somewhere waits, with "Don't ask again for small things" on too.
#[test]
fn nothing_a_model_read_elsewhere_is_made_at_once() {
    let (_dir, conn) = store();
    let said = "I water nothing";
    for from in [From::Chat, From::Import, From::Profile, From::Focus] {
        let drafts = drafts(&conn, &[draft(said)]).unwrap();
        let origin = Origin::of(from);
        let proposed =
            changes::propose(&conn, origin, said, drafts, Small::AtOnce, &now(), None).unwrap();
        assert_eq!(json!(proposed.entries[0])["state"], "proposed");
    }
    assert_eq!(kept(&conn), json!([]));
}

/// The list of who may write what PM remembers (INVARIANTS.md I-61): the person's own form, and
/// [`changes`], with a yes or for a line of theirs in the Focus box.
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
                    "preferences::set_details(",
                    "preferences::describe(",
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
