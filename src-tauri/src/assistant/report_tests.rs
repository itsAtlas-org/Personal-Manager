// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is asked, and what is made of every kind of reply. Everything here is invented.

use super::*;
use crate::assistant::bundle::Room;
use crate::context_budget::est_tokens_upper;
use crate::reply_shape::check::{assert_fits, assert_follows_the_prompt};

fn cited(id: &str, target: Target, label: &str) -> Cited {
    Cited {
        id: id.into(),
        target,
        label: label.into(),
    }
}

fn refs() -> Vec<Cited> {
    vec![
        cited("T1", Target::Task { id: 7 }, "Send the budget"),
        cited("E1", Target::Event { id: "c:1".into() }, "Dentist"),
        cited("E2", Target::Event { id: "c:2".into() }, "Site visit"),
    ]
}

fn today() -> NaiveDate {
    "2026-12-29".parse().unwrap()
}

fn plan(reply: &str) -> Lists {
    read(reply, &refs(), today()).unwrap().0
}

const GOOD: &str = r#"{"focus":[{"about":["T1"],"action":"Send the budget","why":"It was due yesterday."}],
"findings":[{"about":["E1","E2"],"kind":"clash","text":"The dentist and the site visit are at the same time.","check":"no"}],
"changes":[{"about":["T1","E1"],"kind":"plan","title":"","date":"2026-12-30","why":"The dentist is today."}],
"questions":[{"about":[],"text":"Is the trip still on?"}]}"#;

#[test]
fn the_shapes_say_what_the_prompts_say() {
    assert_fits(&day_shape(false), GOOD);
    assert_follows_the_prompt(&day_shape(false), &ask_for_the_day("x", None));
    let with_pick = GOOD.replace("}]}", "}],\"pick\":\"L2\"}");
    assert_fits(&day_shape(true), &with_pick);
    assert_follows_the_prompt(&day_shape(true), &ask_for_the_day("x", Some("[L1] y")));
    assert_fits(
        &project_shape(),
        r#"{"notes":[{"about":["T1"],"text":"Late."}]}"#,
    );
    assert_follows_the_prompt(&project_shape(), &ask_for_a_project("x"));
}

/// The room a bundle is given leaves this much for PM's own words, in the smallest window too.
#[test]
fn what_pm_asks_fits_beside_the_largest_bundle() {
    for window in [4_096, 8_192, 32_768] {
        let ceiling = crate::context_budget::prompt_ceiling(Some(window)).unwrap();
        for ask in [ask_for_the_day("", None), ask_for_a_project("")] {
            let own: i64 = ask.iter().map(|m| est_tokens_upper(&m.content)).sum();
            let room = Room::for_window(Some(window)).tokens();
            assert!(own + room <= ceiling, "{own} + {room} > {ceiling}");
        }
    }
}

/// The lines to pick from take their room from the bundle's, and a small window has none for them.
#[test]
fn the_lines_to_pick_from_fit_beside_the_bundle() {
    let lines =
        "[L1] A line that is as long as such a line is on most days, give or take.\n".repeat(11);
    let more =
        |ask: Vec<ChatMessage>| -> i64 { ask.iter().map(|m| est_tokens_upper(&m.content)).sum() };
    let with = more(ask_for_the_day("x", Some(&lines))) - more(ask_for_the_day("x", None));
    assert!(with <= pick_tokens(&lines) + 1, "{with}");
    let room = |window| Room::for_window(Some(window)).beside(pick_tokens(&lines));
    assert!(room(4_096).is_none());
    let left = room(32_768).unwrap().tokens();
    assert_eq!(
        left + pick_tokens(&lines),
        Room::for_window(Some(32_768)).tokens()
    );
}

#[test]
fn a_reply_names_a_line_or_none() {
    let named = |reply: &str| read_pick(reply);
    assert_eq!(named(r#"{"focus":[],"pick":"L2"}"#).as_deref(), Some("L2"));
    assert_eq!(named(r#"Here: {"pick":""}"#).as_deref(), Some(""));
    assert_eq!(named(r#"{"pick":["L2"]}"#), None);
    assert_eq!(named(GOOD), None);
}

#[test]
fn a_good_reply_becomes_rows_about_things_pm_has() {
    for dressed in [
        GOOD.to_owned(),
        format!("Here it is:\n```json\n{GOOD}\n```"),
    ] {
        let lists = plan(&dressed);
        let first = &lists.focus[0];
        assert_eq!(first.text, "Send the budget");
        assert_eq!(first.why.as_deref(), Some("It was due yesterday."));
        assert_eq!(first.about[0].target, Target::Task { id: 7 });
        assert_eq!(first.finding, None);
        let clash = &lists.findings[0];
        assert_eq!(clash.finding, Some(Finding::Clash));
        assert_eq!(clash.about.len(), 2);
        assert!(!clash.check && clash.why.is_none());
        assert!(lists.questions[0].about.is_empty());
    }
}

/// What it would change comes beside the plan, and an odd one takes nothing with it. Changes alone are no plan.
#[test]
fn the_changes_come_beside_the_plan() {
    let changes = |reply: &str| read(reply, &refs(), today()).map(|(_, c)| c.len());
    assert_eq!(changes(GOOD).unwrap(), 1);
    let odd = GOOD.replace(r#""changes":["#, r#""changes":["plan it",7,null,"#);
    assert_eq!(changes(&odd).unwrap(), 1);
    assert_eq!(changes(&GOOD.replace("changes", "more")).unwrap(), 0);
    let alone = r#"{"focus":[],"changes":[{"about":["T1"],"kind":"done"}]}"#;
    assert!(changes(alone).is_err());
}

/// A small model often writes the names and leaves the ids out. A whole name counts, part of a word doesn't.
#[test]
fn a_row_without_ids_is_about_what_it_names() {
    let reply = r#"{"focus":[{"about":[],"action":"Send the budgets","why":""}],"findings":[
        {"about":["T99"],"kind":"clash","text":"Your site visit is on during Dentist.","check":"no"}]}"#;
    let lists = plan(reply);
    assert!(lists.focus.is_empty());
    let named: Vec<&str> = lists.findings[0].about.iter().map(|a| &*a.label).collect();
    assert_eq!(named, ["Site visit", "Dentist"]);
}

/// A point that rests on nothing PM gave is dropped, and so is an id that PM never gave.
#[test]
fn a_made_up_id_is_nothing() {
    let reply = r#"{"focus":[{"about":["T9"],"action":"Pay a stranger","why":"x"},
        {"about":["T9","[t1]"],"action":"Send the budget","why":""}],
        "findings":[{"about":[],"kind":"gap","text":"Something","check":"no"}],"questions":[]}"#;
    let lists = plan(reply);
    assert_eq!(lists.focus.len(), 1);
    assert_eq!(lists.focus[0].about.len(), 1);
    assert_eq!(lists.focus[0].why, None);
    assert!(lists.findings.is_empty());
}

#[test]
fn a_reply_that_is_not_a_whole_plan_is_refused() {
    let cut = &GOOD[..GOOD.len() / 2];
    for bad in [
        "",
        "I can't help with that.",
        cut,
        "{}",
        "[]",
        r#"{"focus":"none"}"#,
        r#"{"focus":[],"findings":[],"questions":[]}"#,
        r#"{"focus":[{"about":["T9"],"action":"x","why":"y"}]}"#,
    ] {
        assert!(read(bad, &refs(), today()).is_err(), "{bad}");
    }
}

#[test]
fn ids_in_the_words_become_names_or_go() {
    let reply = r#"{"focus":[{"about":["T1"],"action":"Finish T1 [T1] before E2","why":"[E1] is at 2"}],
        "findings":[],"questions":[]}"#;
    let lists = plan(reply);
    // `E2` isn't one of this row's own, so it may be a word of the user's.
    assert_eq!(lists.focus[0].text, "Finish Send the budget before E2");
    assert_eq!(lists.focus[0].why.as_deref(), Some("is at 2"));
}

#[test]
fn odd_values_are_left_out_and_not_fatal() {
    let reply = r#"{"focus":[{"about":"T1, E1","action":"Go","why":null}],
        "findings":[{"about":["E1"],"kind":"surprise","text":"Odd","check":true},
                    {"about":["E1"],"kind":"gap","text":"Odd again","check":"no"},
                    {"about":[3],"text":4}]}"#;
    let lists = plan(reply);
    assert_eq!(lists.focus[0].about.len(), 2);
    // The second is the same kind of point about the same thing.
    assert_eq!(lists.findings.len(), 1);
    assert_eq!(lists.findings[0].finding, Some(Finding::Gap));
    assert!(lists.findings[0].check);
}

#[test]
fn a_row_is_one_short_line_whatever_was_written() {
    let long = "word ".repeat(200);
    let reply = serde_json::json!({"focus": [
        {"about": ["T1"], "action": format!("one\ntwo\u{1f} {long}"), "why": ""}
    ]})
    .to_string();
    let text = plan(&reply).focus.remove(0).text;
    assert!(text.starts_with("one two"));
    assert!(text.chars().count() <= TEXT_CHARS);
    assert!(!text.chars().any(char::is_control));
}

/// The key is what the row is about, not how it was put, so tomorrow's row about the same has the same.
#[test]
fn a_key_outlives_the_words() {
    let of = |ids: &str, text: &str| {
        let reply = format!(
            r#"{{"focus":[],"findings":[{{"about":[{ids}],"kind":"clash","text":"{text}"}}]}}"#
        );
        plan(&reply).findings.remove(0).key
    };
    let first = of(r#""E1","E2""#, "They overlap.");
    assert_eq!(first.len(), 10);
    assert_eq!(of(r#""E2","E1""#, "Two things at once."), first);
    assert_ne!(of(r#""E1""#, "They overlap."), first);
}

#[test]
fn notes_on_a_project_are_lines_with_ids_of_the_next_request() {
    let reply = r#"{"notes":[{"about":["T1"],"text":"The budget is late [T1]."},
        {"about":["T9"],"text":"Nothing"},{"about":["E1"],"text":""}]}"#;
    let notes = read_notes(reply, "Harbour", &refs());
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].text, "Harbour: The budget is late.");
    assert_eq!(notes[0].about.as_ref().unwrap().id, "T1");
    assert!(read_notes("no", "Harbour", &refs()).is_empty());

    let part = super::super::bundle::what_changed(
        "Today.",
        &[notes_section(notes)],
        Room::for_window(None),
    );
    assert!(part
        .text
        .contains("## Your notes on each project\n- [T1] Harbour: The budget is late.\n"));
}

#[test]
fn a_thing_is_over_when_pm_can_tell() {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), &"00".repeat(32)).unwrap();
    conn.execute_batch(
        "INSERT INTO tasks(id, title, status) VALUES (1, 'open', 'todo'), (2, 'done', 'done');
         INSERT INTO projects(name) VALUES ('P');
         INSERT INTO project_milestones(id, project_name, label, state)
              VALUES (1, 'P', 'open', 'unmet'), (2, 'P', 'met', 'met');
         INSERT INTO calendar_events(id, calendar_id, summary, start, end) VALUES
              ('past', 'c', 's', '2026-12-29T09:00:00Z', '2026-12-29T10:00:00Z'),
              ('next', 'c', 's', '2026-12-29T11:00:00Z', '2026-12-29T13:00:00Z'),
              ('day', 'c', 's', '2026-12-29', '2026-12-30');",
    )
    .unwrap();
    let now = "2026-12-29T12:00:00Z".parse().unwrap();
    let over = |t: Target| is_over(&conn, &t, now).unwrap();
    let milestone = |id| Target::Milestone {
        id,
        project: "P".into(),
    };
    let event = |id: &str| Target::Event { id: id.into() };
    assert!(!over(Target::Task { id: 1 }) && !over(milestone(1)));
    assert!(!over(event("next")) && !over(event("day")));
    assert!(!over(Target::Project { name: "P".into() }));
    assert!(over(Target::Task { id: 2 }) && over(milestone(2)) && over(event("past")));
    // Deleted since.
    assert!(over(Target::Task { id: 9 }) && over(milestone(9)) && !over(event("gone")));
}
