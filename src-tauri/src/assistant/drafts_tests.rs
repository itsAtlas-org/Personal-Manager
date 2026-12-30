// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What is made of a change a model wrote, good or odd. Everything here is invented.

use super::*;

fn refs() -> Vec<Cited> {
    let cited = |id: &str, target: Target, label: &str| Cited {
        id: id.into(),
        target,
        label: label.into(),
    };
    let garden = || "Garden".to_owned();
    vec![
        cited("T1", Target::Task { id: 7 }, "Order seeds"),
        cited("E1", Target::Event { id: "c:1".into() }, "Dentist"),
        cited("P1", Target::Project { name: garden() }, "Garden"),
        cited(
            "M1",
            Target::Milestone {
                id: 3,
                project: garden(),
            },
            "First harvest",
        ),
        cited(
            "W1",
            Target::Work {
                document: 5,
                line: "0123456789".into(),
            },
            "Garden: seeds ordered.",
        ),
    ]
}

fn made(reply: &Value) -> Vec<Value> {
    let written: Vec<Written> = serde_json::from_value(reply.clone()).unwrap();
    let all = drafts(&written, &refs(), "2026-12-29".parse().unwrap());
    let set = |v: Value| match v {
        Value::Object(all) => Value::Object(
            all.into_iter()
                .filter(|(_, v)| !v.is_null() && *v != json!([]))
                .collect(),
        ),
        other => other,
    };
    let each = all.into_iter();
    each.map(|d| set(serde_json::to_value(d.change).unwrap()))
        .collect()
}

#[test]
fn each_kind_becomes_a_change_of_the_thing_it_names() {
    let day = "2026-12-31";
    let changes = made(&json!([
        {"about": ["E1", "T1"], "kind": "plan", "date": day},
        {"about": ["T1"], "kind": "due", "date": day},
        {"about": ["M1"], "kind": "due", "date": day},
        {"about": ["T1", "E1"], "kind": " Done ", "date": ""},

        {"about": ["M1"], "kind": "done"},
        {"about": ["M1"], "kind": "add", "title": "Buy pots", "date": day},
    ]));
    let of_garden = json!({"kind": "add_task", "title": "Buy pots", "project": "Garden",
                           "milestone_id": 3, "do_start": day});
    assert_eq!(
        changes,
        [
            json!({"kind": "edit_task", "id": 7, "do_start": day}),
            json!({"kind": "edit_task", "id": 7, "deadline": day}),
            json!({"kind": "milestone_date", "id": 3, "date": day}),
            json!({"kind": "task_status", "id": 7, "status": "done"}),
            json!({"kind": "milestone_status", "id": 3, "status": "done"}),
            of_garden,
        ]
    );
}

#[test]
fn adding_what_is_there_already_means_doing_it_that_day() {
    let day = "2026-12-31";
    let add = |title: &str| {
        made(&json!([{"about": ["P1"], "kind": "add", "title": title, "date": day}])).remove(0)
    };
    let planned = json!({"kind": "edit_task", "id": 7, "do_start": day});
    assert_eq!(add("order SEEDS"), planned);
    assert_eq!(add("Order seeds for Garden"), planned);
    assert_eq!(add("Order seeds and pots")["kind"], "add_task");
}

/// Whatever is odd is no change: an id PM never gave, a day that has passed or isn't one, a kind that isn't
/// asked for (deleting above all), a thing that can't be changed that way, a task that is there already, a
/// task called done with nothing that shows it.
#[test]
fn what_is_odd_is_no_change() {
    let day = "2026-12-31";
    let changes = made(&json!([
        {"about": ["T9"], "kind": "done"},
        {"about": ["T1", "T9"], "kind": "done", "why": "It is due today."},
        {"about": [], "kind": "done", "title": "Order seeds"},
        {"about": ["T1"], "kind": "delete"},
        {"about": ["T1"], "kind": "plan", "date": "2026-12-28"},
        {"about": ["T1"], "kind": "plan", "date": "tomorrow"},
        {"about": ["T1"], "kind": "due", "date": 20261231},
        {"about": ["E1"], "kind": "plan", "date": day},
        {"about": ["M1"], "kind": "plan", "date": day},
        {"about": ["P1"], "kind": "add", "title": "order SEEDS"},
        {"about": ["P1"], "kind": "add", "title": "", "date": day},
        {"about": ["T1"], "kind": null},
        {},
    ]));
    assert!(changes.is_empty(), "{changes:?}");
}

#[test]
fn a_draft_says_why_and_what_else_it_rests_on() {
    let written = json!([{"about": ["T1", "E1"], "kind": "plan", "date": "2026-12-30",
                          "why": "[E1] takes the\nmorning, so T1 can't be today."}]);
    let written: Vec<Written> = serde_json::from_value(written).unwrap();
    let draft = drafts(&written, &refs(), "2026-12-29".parse().unwrap()).remove(0);
    assert_eq!(draft.based_on, ["Dentist"]);
    assert_eq!(
        draft.reason,
        "takes the morning, so Order seeds can't be today."
    );
}

/// A line of the log another AI app keeps can be what a change rests on, and is never what is changed.
#[test]
fn a_line_of_the_work_log_can_lead_to_a_change() {
    let written = json!([
        {"about": ["T1", "W1"], "kind": "done"},
        {"about": ["W1"], "kind": "add", "title": "Buy pots"},
        {"about": ["W1"], "kind": "done"},
        {"about": ["W1"], "kind": "due", "date": "2026-12-31"},
    ]);
    assert_eq!(
        made(&written),
        [
            json!({"kind": "task_status", "id": 7, "status": "done"}),
            json!({"kind": "add_task", "title": "Buy pots"}),
        ]
    );
    let written: Vec<Written> = serde_json::from_value(written).unwrap();
    for draft in drafts(&written, &refs(), "2026-12-29".parse().unwrap()) {
        assert_eq!(draft.based_on, ["Garden: seeds ordered."]);
    }
}
