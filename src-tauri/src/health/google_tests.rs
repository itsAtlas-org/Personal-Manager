// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A made-up person's Google Health, which answers as Google's own description of the API says
//! (health.googleapis.com/$discovery, revision 20261217).

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

use super::*;
use crate::health::store::{self, Source};
use crate::health::store_testing::{day, empty_store};

const ALL: Parts = Parts {
    activity: true,
    sleep: true,
    body: true,
};

#[derive(Default)]
struct Person {
    steps: BTreeMap<NaiveDate, i64>,
    /// Google reckons these for every day, worn or not.
    rests: bool,
    /// The day it counts for, the type, and the point.
    points: Vec<(NaiveDate, &'static str, Value)>,
    asked: RefCell<Vec<String>>,
    /// Refuse from this question on.
    breaks_at: Cell<Option<usize>>,
    refusal: Option<(u16, &'static str)>,
}

impl Person {
    fn may_answer(&self, question: String) -> Answer<Option<(u16, String)>> {
        self.asked.borrow_mut().push(question);
        if let Some((status, body)) = self.refusal {
            return Ok(Some((status, body.to_string())));
        }
        match self.breaks_at.get() {
            Some(n) if self.asked.borrow().len() > n => Err(Trouble::Offline),
            _ => Ok(None),
        }
    }

    fn run(&mut self, id: &str, on: &str) {
        let point = json!({
            "dataPointName": format!("users/123456/dataTypes/exercise/dataPoints/{id}"),
            "exercise": {
                "interval": {
                    "startTime": format!("{on}T07:00:00Z"), "endTime": format!("{on}T07:45:30Z"),
                    "startUtcOffset": "3600s", "endUtcOffset": "3600s",
                    "civilStartTime": { "date": parts(day(on)) },
                },
                "exerciseType": "RUNNING", "displayName": "Run", "activeDuration": "2640s",
                "updateTime": format!("{on}T09:00:00Z"),
                "notes": "felt ill",
                "metricsSummary": {
                    "distanceMillimeters": 8_250_000.0, "caloriesKcal": 520.5, "steps": "7100",
                    "averageHeartRateBeatsPerMinute": "149", "elevationGainMillimeters": 38_000.0,
                },
            },
        });
        self.points.push((day(on), "exercise", point));
    }
}

fn parts(day: NaiveDate) -> Value {
    json!({ "year": day.year(), "month": day.month(), "day": day.day() })
}

/// The two dates of `x >= "…" AND x < "…"`.
fn asked_days(filter: &str) -> (NaiveDate, NaiveDate) {
    let all: Vec<&str> = filter.split('"').collect();
    assert!(
        all[0].ends_with(" >= ") && all[2].ends_with(" < "),
        "{filter}"
    );
    (day(all[1]), day(all[3]))
}

impl Ask for Person {
    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Answer<(u16, String)> {
        let of = |name: &str| query.iter().find(|(n, _)| *n == name).map(|(_, v)| *v);
        let filter = of("filter").unwrap_or_default();
        if let Some(refused) = self.may_answer(format!("{path} {filter}"))? {
            return Ok(refused);
        }
        let name = path
            .strip_prefix("dataTypes/")
            .and_then(|p| p.strip_suffix("/dataPoints:reconcile"))
            .expect("a list");
        let (from, to) = asked_days(filter);
        let within = |d: &NaiveDate| (from..to).contains(d);
        let mut found: Vec<(NaiveDate, Value)> = match name {
            "steps" => self
                .steps
                .keys()
                .map(|d| {
                    let start = json!({ "date": parts(*d) });
                    (
                        *d,
                        json!({ "steps": { "interval": { "civilStartTime": start } } }),
                    )
                })
                .collect(),
            _ => self
                .points
                .iter()
                .filter(|(_, n, _)| *n == name)
                .map(|(d, _, p)| (*d, p.clone()))
                .collect(),
        };
        found.retain(|(d, _)| within(d));
        found.sort_by_key(|(d, _)| std::cmp::Reverse(*d));
        // Two to a page, so that every list here is read on.
        let size = of("pageSize").map_or(2, |s| s.parse().unwrap());
        let at: usize = of("pageToken").map_or(0, |t| t.parse().unwrap());
        let more = found.len() > at + size;
        let page: Vec<Value> = found
            .into_iter()
            .skip(at)
            .take(size)
            .map(|(_, p)| p)
            .collect();
        let mut said = json!({ "dataPoints": page });
        if more {
            said["nextPageToken"] = json!((at + size).to_string());
        }
        Ok((200, said.to_string()))
    }

    async fn total(&self, path: &str, body: &Value) -> Answer<(u16, String)> {
        let end = |name: &str| date(&body["range"][name]["date"]).unwrap();
        let (from, to) = (end("start"), end("end"));
        if let Some(refused) = self.may_answer(format!("{path} {from} {to}"))? {
            return Ok(refused);
        }
        let most = match path {
            "dataTypes/active-minutes/dataPoints" | "dataTypes/total-calories/dataPoints" => 14,
            _ => 90,
        };
        assert!(
            (to - from).num_days() <= most && from < to,
            "{path} {from} {to}"
        );
        let start = |d: NaiveDate| json!({ "date": parts(d) });
        let points: Vec<Value> = match path {
            "dataTypes/steps/dataPoints" => self
                .steps
                .range(from..to)
                .map(|(d, n)| {
                    json!({ "civilStartTime": start(*d), "steps": { "countSum": n.to_string() } })
                })
                .collect(),
            "dataTypes/total-calories/dataPoints" if self.rests => from
                .iter_days()
                .take_while(|d| *d < to)
                .map(|d| json!({ "civilStartTime": start(d), "totalCalories": { "kcalSum": 1700.5 } }))
                .collect(),
            _ => vec![],
        };
        Ok((200, json!({ "rollupDataPoints": points }).to_string()))
    }
}

/// The passes of an account, over a real store.
struct Copy {
    _dir: tempfile::TempDir,
    conn: rusqlite::Connection,
    at: Progress,
}

impl Copy {
    fn new(parts: Parts) -> Copy {
        let (_dir, conn) = empty_store();
        let at = Progress {
            parts,
            ..Progress::default()
        };
        Copy { _dir, conn, at }
    }

    async fn pass(&mut self, person: &Person, today: &str) -> Answer<()> {
        person.asked.borrow_mut().clear();
        let (conn, mut reached) = (&self.conn, self.at.clone());
        let done = read(person, self.at.clone(), day(today), |batch, at| {
            store::take(conn, &Source::google("mia@example.org"), batch, 1).unwrap();
            reached = at.clone();
            Ok(())
        })
        .await;
        self.at = reached;
        done
    }

    fn stepped(&self) -> Vec<String> {
        let all = Days {
            from: FIRST,
            to: day("2100-01-01"),
        };
        store::days(&self.conn, all)
            .unwrap()
            .iter()
            .map(|d| d.day.to_string())
            .collect()
    }

    fn sessions(&self) -> usize {
        let all = Days {
            from: FIRST,
            to: day("2100-01-01"),
        };
        store::sessions(&self.conn, all, None).unwrap().len()
    }
}

#[tokio::test]
async fn the_first_pass_reads_all_the_years_and_jumps_over_the_empty_ones() {
    let mut person = Person {
        rests: true,
        ..Person::default()
    };
    for d in ["2026-12-31", "2026-12-30", "2026-06-01", "2016-02-29"] {
        person.steps.insert(day(d), 5_000);
    }
    for (id, d) in [
        ("1", "2026-12-30"),
        ("2", "2026-12-29"),
        ("3", "2026-12-28"),
    ] {
        person.run(id, d);
    }
    person.run("4", "2014-05-04");
    let mut copy = Copy::new(ALL);
    copy.pass(&person, "2026-12-31").await.unwrap();
    assert_eq!(
        copy.stepped(),
        ["2016-02-29", "2026-06-01", "2026-12-30", "2026-12-31"],
        "and no day that has nothing but what a body needs at rest"
    );
    assert_eq!(copy.sessions(), 4);
    assert!(copy.at.whole);
    let asked = person.asked.borrow().len();
    assert!(asked < 240, "ten empty years are jumped over: {asked}");

    // From then on only the last days, and a month back once a day.
    copy.pass(&person, "2026-12-31").await.unwrap();
    assert!(person.asked.borrow().len() < 17);
    assert!(person.asked.borrow()[0].ends_with("2026-12-29 2027-01-01"));
    copy.pass(&person, "2027-01-01").await.unwrap();
    assert!(person.asked.borrow()[0].ends_with("2026-12-01 2027-01-02"));
}

#[tokio::test]
async fn a_pass_that_is_cut_off_goes_on_where_it_was() {
    let mut person = Person::default();
    let mut d = day("2025-01-15");
    while d < day("2026-12-31") {
        person.steps.insert(d, 4_000);
        d = later(d, 30);
    }
    let mut copy = Copy::new(ALL);
    person.breaks_at.set(Some(50));
    assert_eq!(
        copy.pass(&person, "2026-12-31").await,
        Err(Trouble::Offline)
    );
    let (some, reached) = (copy.stepped().len(), copy.at.back_to.unwrap());
    assert!(some > 0 && some < person.steps.len() && !copy.at.whole);
    person.breaks_at.set(None);
    copy.pass(&person, "2026-12-31").await.unwrap();
    assert_eq!(copy.stepped().len(), person.steps.len());
    let steps = |q: &&String| q.starts_with("dataTypes/steps/dataPoints 2");
    let asked = person.asked.borrow();
    let second = asked.iter().filter(steps).nth(1).unwrap();
    assert!(second.ends_with(&reached.to_string()), "{second}");
}

#[tokio::test]
async fn what_was_deleted_at_google_goes_here_too() {
    let mut person = Person::default();
    person.run("1", "2026-12-30");
    person.run("2", "2026-12-31");
    let mut copy = Copy::new(ALL);
    copy.pass(&person, "2026-12-31").await.unwrap();
    assert_eq!(copy.sessions(), 2);
    person.points.remove(0);
    copy.pass(&person, "2026-12-31").await.unwrap();
    assert_eq!(copy.sessions(), 1);
}

#[tokio::test]
async fn only_what_the_person_ticked_is_asked_for() {
    let person = Person::default();
    let only_sleep = Parts {
        activity: false,
        body: false,
        ..ALL
    };
    Copy::new(only_sleep)
        .pass(&person, "2026-12-31")
        .await
        .unwrap();
    let asked = person.asked.borrow();
    assert!(!asked.is_empty() && asked.iter().all(|q| q.starts_with("dataTypes/sleep/")));
}

#[tokio::test]
async fn a_refusal_is_told_apart_and_never_repeated() {
    let off = r#"{"error":{"code":403,"status":"PERMISSION_DENIED","details":[{"reason":"SERVICE_DISABLED"}]}}"#;
    for (status, body, is) in [
        (
            400,
            r#"{"error":{"details":[{"reason":"ACCOUNT_NOT_LINKED"}]}}"#,
            Trouble::NoProfile,
        ),
        (400, "weight 81.4 of mia@example.org", Trouble::Odd(400)),
        (401, "", Trouble::SignedOut),
        (403, off, Trouble::ApiOff),
        (403, "", Trouble::SignedOut),
        (429, "", Trouble::Busy),
        (503, "", Trouble::Busy),
        (200, "<html>", Trouble::Odd(200)),
    ] {
        let person = Person {
            refusal: Some((status, body)),
            ..Person::default()
        };
        let came = Copy::new(ALL).pass(&person, "2026-12-31").await;
        assert_eq!(came, Err(is), "{status} {body}");
        assert!(!is.words().contains("mia") && !is.words().contains("81"));
        assert!(has_profile(&person).await.is_err());
    }
    assert!(Trouble::ApiOff.words().contains("isn't turned on"));
}

#[test]
fn a_workout_is_read_with_its_id_and_without_the_persons_number_or_notes() {
    let mut person = Person::default();
    person.run("987", "2026-07-01");
    let r = workout(&person.points[0].2).unwrap();
    assert_eq!(
        (r.id.as_str(), r.offset, r.end - r.start),
        ("987", 60, 2730)
    );
    assert!(r.changed.is_some());
    let What::Workout(w) = &r.what else {
        panic!("a workout")
    };
    assert_eq!((w.activity.as_str(), &w.title), ("running", &None));
    assert_eq!((w.distance, w.climbed), (Some(8_250.0), Some(38.0)));
    assert_eq!((w.moving, w.steps), (Some(2_640.0), Some(7_100.0)));
    assert_eq!((w.average_heart_rate, w.energy), (Some(149.0), Some(520.5)));
    let kept = serde_json::to_string(&r).unwrap();
    assert!(!kept.contains("ill") && !kept.contains("123456"));
}

#[test]
fn a_night_is_read_from_its_summary_or_else_from_its_stages() {
    let mut point = json!({ "sleep": {
        "interval": {
            "startTime": "2026-03-01T22:30:00Z", "endTime": "2026-03-02T06:30:00Z",
            "startUtcOffset": "0s", "endUtcOffset": "-18000s",
        },
        "metadata": { "nap": false },
        "stages": [
            { "type": "LIGHT", "startTime": "2026-03-01T22:30:00Z", "endTime": "2026-03-02T02:30:00Z" },
            { "type": "DEEP", "startTime": "2026-03-02T02:30:00Z", "endTime": "2026-03-02T04:00:00Z" },
            { "type": "AWAKE", "startTime": "2026-03-02T04:00:00Z", "endTime": "2026-03-02T04:10:00Z" },
            { "type": "REM", "startTime": "2026-03-02T04:10:00Z", "endTime": "2026-03-02T06:30:00Z" },
        ],
    } });
    let slept = |p: &Value| match sleep(p).unwrap().what {
        What::Sleep(s) => (s.asleep, s.awake, s.light, s.deep, s.rem),
        _ => panic!("a sleep"),
    };
    let some = |v: f64| Some(v);
    assert_eq!(
        slept(&point),
        (
            some(470.0),
            some(10.0),
            some(240.0),
            some(90.0),
            some(140.0)
        )
    );
    point["sleep"]["summary"] = json!({
        "minutesAsleep": "455", "minutesAwake": "25",
        "stagesSummary": [{ "type": "DEEP", "minutes": "80", "count": "3" }],
    });
    let (asleep, awake, light, deep, _) = slept(&point);
    assert_eq!(
        (asleep, awake, light, deep),
        (some(455.0), some(25.0), some(240.0), some(80.0))
    );
    let r = sleep(&point).unwrap();
    assert_eq!(r.day(), Some(day("2026-03-02")));
    assert_eq!(
        (r.offset, r.id.starts_with("sleep:")),
        (-300, true),
        "no name, so one of PM's"
    );
    assert!(sleep(&json!({ "sleep": {} })).is_none());
}

/// In the words of Google's own description of the API.
#[test]
fn the_figures_google_keeps_one_of_for_each_day() {
    let on = parts(day("2026-03-02"));
    for (figure, point, is) in [
        (
            Figure::RestingHeartRate,
            json!({ "dailyRestingHeartRate": { "date": on, "beatsPerMinute": "57" } }),
            57.0,
        ),
        (
            Figure::HeartRateVariability,
            json!({ "dailyHeartRateVariability": {
                "date": on, "averageHeartRateVariabilityMilliseconds": 48.5 } }),
            48.5,
        ),
        (
            Figure::BreathingRate,
            json!({ "dailyRespiratoryRate": { "date": on, "breathsPerMinute": 14.2 } }),
            14.2,
        ),
        (
            Figure::BloodOxygen,
            json!({ "dailyOxygenSaturation": {
                "date": on, "averagePercentage": 96.1, "lowerBoundPercentage": 92.0 } }),
            96.1,
        ),
        (
            Figure::SkinTemperature,
            json!({ "dailySleepTemperatureDerivations": {
                "date": on, "nightlyTemperatureCelsius": 33.8, "baselineTemperatureCelsius": 34.0 } }),
            33.8,
        ),
        (
            Figure::Vo2Max,
            json!({ "dailyVo2Max": { "date": on, "vo2Max": 44.3, "estimated": true } }),
            44.3,
        ),
    ] {
        assert_eq!(daily(figure, &point), Some((day("2026-03-02"), is)));
    }
    assert_eq!(daily(Figure::Vo2Max, &json!({ "dailyVo2Max": {} })), None);
    let fat = json!({ "bodyFat": { "bodyFatPercentageAvg": 21.5 } });
    assert_eq!(total_of(Figure::BodyFat, &fat), Some(21.5));
}

#[tokio::test]
async fn a_night_s_figures_are_asked_for_and_kept() {
    let mut person = Person::default();
    let on = day("2026-12-30");
    let point = json!({ "dailyRespiratoryRate": { "date": parts(on), "breathsPerMinute": 14.2 } });
    person.points.push((on, "daily-respiratory-rate", point));
    let mut copy = Copy::new(ALL);
    copy.pass(&person, "2026-12-31").await.unwrap();
    let all = Days {
        from: FIRST,
        to: day("2100-01-01"),
    };
    let kept = store::days(&copy.conn, all).unwrap();
    assert_eq!(kept[0].figures[&Figure::BreathingRate], 14.2);
    let asked = person.asked.borrow();
    for name in [
        "daily-oxygen-saturation",
        "daily-sleep-temperature-derivations",
        "daily-vo2-max",
        "body-fat",
    ] {
        assert!(
            asked.iter().any(|q| q.contains(&format!("/{name}/"))),
            "{name}"
        );
    }
}

#[test]
fn active_minutes_leave_out_the_light_ones() {
    let point = json!({ "activeMinutes": { "activeMinutesRollupByActivityLevel": [
        { "activityLevel": "LIGHT", "activeMinutesSum": "180" },
        { "activityLevel": "MODERATE", "activeMinutesSum": "22" },
        { "activityLevel": "VIGOROUS", "activeMinutesSum": "9" },
    ] } });
    assert_eq!(total_of(Figure::ActiveMinutes, &point), Some(31.0));
    assert_eq!(
        total_of(Figure::Steps, &json!({ "steps": { "countSum": "0" } })),
        None
    );
}

/// Every permission PM asks for reads, and none is for a route, a heart trace, a cycle or a symptom.
#[test]
fn pm_asks_only_to_read_and_never_for_the_most_private_parts() {
    let asked = google::health_scopes();
    let health: Vec<&str> = asked
        .split(' ')
        .filter_map(|s| s.strip_prefix("https://www.googleapis.com/auth/googlehealth."))
        .collect();
    assert_eq!(
        health,
        [
            "activity_and_fitness.readonly",
            "sleep.readonly",
            "health_metrics_and_measurements.readonly"
        ]
    );
    assert_eq!(Parts::of(&asked), ALL);
    assert!(Parts::of("openid").is_nothing());
}
