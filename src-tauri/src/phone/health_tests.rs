// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use std::cell::RefCell;

fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}
const TODAY: &str = "2026-06-15";

/// A made-up Health Connect: what it says to each question, and the questions it was asked.
struct Made {
    allowed: Value,
    changes: RefCell<Vec<Value>>,
    asked: RefCell<Vec<Value>>,
}

impl Made {
    fn new(allowed: &[&str]) -> Made {
        Made {
            allowed: json!(allowed),
            changes: RefCell::default(),
            asked: RefCell::default(),
        }
    }

    fn says(&self, what: Value) -> Result<Value> {
        self.asked.borrow_mut().push(what.clone());
        Ok(match what["what"].as_str().unwrap() {
            "allowed" => json!({ "allowed": self.allowed }),
            "token" => json!({ "token": "t1" }),
            "changes" => self.changes.borrow_mut().remove(0),
            "distance_of" => json!({ "metres": 5_000.0 }),
            "steps" => {
                let (from, to) = (
                    day(what["from"].as_str().unwrap()),
                    day(what["to"].as_str().unwrap()),
                );
                let walked = [("2024-07-01", 900.0), (TODAY, 4_000.0)];
                let days: Vec<_> = walked
                    .iter()
                    .filter(|(d, _)| (from..to).contains(&day(d)))
                    .map(|(d, v)| json!({ "day": d, "value": v }))
                    .collect();
                json!({ "days": days })
            }
            "distance" | "weight" | "resting" => json!({ "days": [] }),
            "oxygen" => json!({ "days": [{ "day": TODAY, "value": 97.0 }] }),
            "sleep" => json!({ "records": [night()], "page": -1 }),
            "workout" if what["page"] == -1 => json!({ "records": [run("r1")], "page": 7 }),
            "workout" => json!({ "records": [run("r2")], "page": -1 }),
            other => panic!("{other}"),
        })
    }

    fn read(&self, before: Option<Place>) -> Option<(Batch, Place)> {
        read(&|what| self.says(what), before, day(TODAY)).unwrap()
    }

    fn asked(&self, name: &str) -> usize {
        self.asked
            .borrow()
            .iter()
            .filter(|w| w["what"] == name)
            .count()
    }
}

fn night() -> Value {
    // 23:00 to 06:00 two hours east of UTC.
    json!({ "id": "n1", "start": 1_781_470_800, "end": 1_781_496_000, "offset": 120, "app": "com.example.watch",
            "changed": 1_781_500_000, "stages": [[4, 14_400], [5, 3_600], [6, 5_400], [1, 1_800]] })
}

fn run(id: &str) -> Value {
    json!({ "id": id, "start": 1_781_510_400, "end": 1_781_512_200, "offset": 120, "app": "com.example.run",
            "changed": 1_781_512_300, "sport": "running_treadmill", "title": " " })
}

const ALL: [&str; 8] = [
    "distance", "history", "oxygen", "resting", "sleep", "steps", "weight", "workout",
];

#[test]
fn the_first_pass_reads_everything_and_says_what_is_whole() {
    let made = Made::new(&ALL);
    let (batch, place) = made.read(None).unwrap();
    assert_eq!(place.token, "t1");
    assert_eq!(batch.records.len(), 3);
    let steps: Vec<_> = batch
        .days
        .iter()
        .filter(|d| d.figure == Figure::Steps)
        .map(|d| (d.day.to_string(), d.value))
        .collect();
    assert_eq!(
        steps,
        [
            (TODAY.to_string(), Some(4_000.0)),
            ("2024-07-01".to_string(), Some(900.0))
        ]
    );
    assert!(batch
        .days
        .iter()
        .any(|d| d.figure == Figure::BloodOxygen && d.value == Some(97.0)));
    // Two years with steps and three without.
    assert_eq!(made.asked("steps"), 5);
    assert_eq!(made.asked("distance_of"), 2);
    let What::Workout(w) = &batch.records[0].what else {
        panic!("the newest first")
    };
    assert_eq!(
        (w.activity.as_str(), w.distance, &w.title),
        ("treadmill", Some(5_000.0), &None)
    );
    let sleeps = batch.records.iter().find(|r| r.id == "n1").unwrap();
    let What::Sleep(s) = &sleeps.what else {
        panic!("a sleep")
    };
    assert_eq!(
        (s.asleep, s.awake, s.deep, s.nap),
        (Some(390.0), Some(30.0), Some(60.0), false)
    );
    assert_eq!(sleeps.day(), Some(day(TODAY)));
    assert_eq!(batch.whole_kinds.len(), 2);
}

#[test]
fn afterwards_only_what_changed_is_asked_for() {
    let made = Made::new(&ALL);
    let place = made.read(None).unwrap().1;
    made.asked.borrow_mut().clear();
    *made.changes.borrow_mut() = vec![
        json!({ "records": [run("r3")], "gone": [], "first": null, "token": "t2", "more": true }),
        json!({ "records": [], "gone": ["r1"], "first": "2026-06-10", "token": "t3", "more": false }),
    ];
    let (batch, place) = made.read(Some(place)).unwrap();
    assert_eq!(place.token, "t3");
    assert_eq!(
        (batch.records.len(), batch.gone.as_slice()),
        (1, &["r1".to_string()][..])
    );
    assert!(
        batch.whole_kinds.is_empty(),
        "nothing else may be taken for deleted"
    );
    // Something was deleted: a month is added up again.
    assert_eq!(batch.whole_figures[0].1.from, day("2026-05-18"));
    assert_eq!(
        (
            made.asked("token"),
            made.asked("sleep"),
            made.asked("steps")
        ),
        (0, 0, 1)
    );
}

#[test]
fn a_forgotten_token_or_another_permission_reads_it_all_again() {
    let made = Made::new(&ALL);
    let place = made.read(None).unwrap().1;
    *made.changes.borrow_mut() = vec![json!({ "expired": true })];
    assert_eq!(made.read(Some(place.clone())).unwrap().0.records.len(), 3);
    let less = Made::new(&["steps"]);
    let (batch, place) = less.read(Some(place)).unwrap();
    assert_eq!(place.allowed, ["steps"]);
    assert!(batch.records.is_empty() && batch.whole_kinds.is_empty());
    // Without all of it, no older day counts as read.
    assert_eq!(
        batch.whole_figures,
        [(
            Figure::Steps,
            Days {
                from: day("2026-05-18"),
                to: day("2026-06-16")
            }
        )]
    );
}

#[test]
fn with_nothing_allowed_nothing_is_read() {
    assert!(Made::new(&[]).read(None).is_none());
    assert!(Made::new(&["history"]).read(None).is_none());
    let none = Made {
        allowed: Value::Null,
        ..Made::new(&[])
    };
    assert!(none.read(None).is_none());
}

#[test]
fn a_short_sleep_by_day_is_a_nap_and_one_without_stages_says_nothing_of_them() {
    let told = |start: i64, hours: i64| Told {
        id: "a".into(),
        start,
        end: start + hours * 3600,
        offset: 120,
        app: String::new(),
        changed: 0,
        stages: Some(vec![]),
        sport: None,
        title: None,
    };
    let nap = |t: Told| match record(t).what {
        What::Sleep(s) => (s.nap, s.asleep, s.awake),
        What::Workout(_) => panic!(),
    };
    // 14:00 and 23:00 there.
    assert_eq!(nap(told(1_781_524_800, 1)), (true, None, None));
    assert_eq!(nap(told(1_781_524_800, 5)), (false, None, None));
    assert_eq!(nap(told(1_781_470_800, 2)), (false, None, None));
}

/// What is asked for here has its question, its permission and its line in the app's manifest there.
#[test]
fn the_phone_knows_every_figure_by_the_same_name() {
    let app = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../phone/src-tauri/gen/android/app/src/main");
    let read = |file: &str| std::fs::read_to_string(app.join(file)).unwrap();
    let asks = read("java/org/itsatlas/pm/Health.kt");
    let (manifest, plugin) = (
        read("AndroidManifest.xml"),
        read("java/org/itsatlas/pm/PhonePlugin.kt"),
    );
    for name in FIGURES.map(|f| f.0).into_iter().chain(KINDS.map(|k| k.0)) {
        assert!(
            asks.contains(&format!("\"{name}\" to ")),
            "{name} is not read"
        );
        let permission = asks
            .split_once(&format!("\"{name}\" to \"android.permission.health."))
            .and_then(|(_, rest)| rest.split('"').next())
            .unwrap_or_else(|| panic!("{name} has no permission"));
        let quoted = format!("\"android.permission.health.{permission}\"");
        assert!(
            manifest.contains(&quoted) && plugin.contains(&quoted),
            "{permission}"
        );
    }
}
