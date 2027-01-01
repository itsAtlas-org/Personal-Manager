// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing a calendar file in (#1493), against a small Google that keeps events: that nobody is invited,
//! that what the file changed in a series is changed in the calendar, and that the same file, a run that
//! stopped or an answer that never came makes nothing twice. Every event here is invented.

use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;

use super::super::file_import::{self, Files, Import, Item};
use super::*;
use crate::calendar_write::incoming::{self, Contents};

const HERE: chrono_tz::Tz = chrono_tz::Europe::London;

/// How a new event is answered instead of being made right.
#[derive(Clone, Copy, PartialEq)]
enum Trouble {
    /// Made, and the answer is lost.
    Lost,
    /// Refused with this status.
    Status(u16),
}

#[derive(Default)]
struct Google {
    events: Mutex<BTreeMap<String, Value>>,
    /// The occurrences changed on their own, by id.
    own: Mutex<BTreeMap<String, Value>>,
    version: AtomicUsize,
    changes: Mutex<Vec<RequestPlan>>,
    /// For the new event with this title.
    trouble: Mutex<Option<(&'static str, Trouble)>>,
}

impl Google {
    fn etag(&self) -> Value {
        json!(format!(
            "\"{}\"",
            self.version.fetch_add(1, Ordering::SeqCst)
        ))
    }

    fn put(&self, id: &str, mut event: Value) {
        event["id"] = json!(id);
        if event.get("iCalUID").is_none() {
            event["iCalUID"] = json!(format!("{id}@google.com"));
        }
        event["etag"] = self.etag();
        event["status"] = json!(event["status"].as_str().unwrap_or("confirmed"));
        event["organizer"] = json!({ "self": true });
        self.events.lock().unwrap().insert(id.into(), event);
    }

    fn titles(&self) -> Vec<String> {
        let all = self.events.lock().unwrap();
        let live = all.values().filter(|e| e["status"] != "cancelled");
        let mut titles: Vec<String> = live
            .map(|e| e["summary"].as_str().unwrap_or("").to_string())
            .collect();
        titles.sort();
        titles
    }

    fn delete_all(&self) {
        for event in self.events.lock().unwrap().values_mut() {
            event["status"] = json!("cancelled");
        }
    }

    fn sent(&self) -> usize {
        std::mem::take(&mut *self.changes.lock().unwrap()).len()
    }

    /// The occurrences of a weekly series of five.
    fn occurrences(&self, id: &str) -> Vec<Value> {
        let series = self.events.lock().unwrap()[id].clone();
        let start: chrono::DateTime<chrono::FixedOffset> = series["start"]["dateTime"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();
        let out = series["recurrence"].to_string();
        let mut list = Vec::new();
        for week in 0..5 {
            let at = (start + chrono::Duration::weeks(week)).with_timezone(&chrono::Utc);
            if out.contains(&at.with_timezone(&HERE).format("%Y%m%dT%H%M%S").to_string()) {
                continue;
            }
            let name = format!("{id}_{}", at.format("%Y%m%dT%H%M%SZ"));
            let when = json!({ "dateTime": at.to_rfc3339() });
            let plain = json!({
                "id": name, "etag": "\"first\"", "status": "confirmed", "recurringEventId": id,
                "summary": series["summary"], "start": when, "originalStartTime": when,
            });
            let own = self.own.lock().unwrap().get(&name).cloned();
            list.push(own.unwrap_or(plain));
        }
        list
    }

    fn answer(&self, plan: &RequestPlan) -> (u16, Value, bool) {
        let path = plan.url.split('?').next().unwrap();
        let id = path.split_once("/events/").map(|(_, id)| id.to_string());
        if plan.method == Method::Get {
            return match id
                .as_deref()
                .map(|id| id.strip_suffix("/instances").ok_or(id))
            {
                None => {
                    let all: Vec<Value> = self.events.lock().unwrap().values().cloned().collect();
                    (200, json!({ "items": all }), false)
                }
                Some(Ok(series)) => (200, json!({ "items": self.occurrences(series) }), false),
                Some(Err(id)) => match self.events.lock().unwrap().get(id) {
                    Some(event) => (200, event.clone(), false),
                    None => (404, Value::Null, false),
                },
            };
        }
        // Nobody is ever invited or told.
        assert!(plan.url.contains("sendUpdates=none"), "{}", plan.url);
        self.changes.lock().unwrap().push(plan.clone());
        let body = plan.body.clone().unwrap_or_default();
        if plan.method == Method::Insert {
            assert!(body.get("attendees").is_none());
            let id = body["id"].as_str().unwrap().to_string();
            let trouble = *self.trouble.lock().unwrap();
            let trouble = trouble.filter(|(title, _)| body["summary"] == *title);
            if let Some((_, Trouble::Status(status))) = trouble {
                return (status, Value::Null, false);
            }
            if self.events.lock().unwrap().contains_key(&id) {
                return (409, Value::Null, false);
            }
            self.put(&id, body);
            let made = self.events.lock().unwrap()[&id].clone();
            return (200, made, trouble.is_some());
        }
        let id = id.unwrap();
        let series = id.split('_').next().unwrap();
        let listed = self.occurrences(series);
        let mut now = listed.into_iter().find(|o| o["id"] == *id).unwrap();
        if plan.if_match.as_deref() != now["etag"].as_str() {
            return (412, Value::Null, false);
        }
        for (key, value) in body.as_object().into_iter().flatten() {
            now[key] = value.clone();
        }
        now["etag"] = self.etag();
        self.own.lock().unwrap().insert(id, now.clone());
        (200, now, false)
    }
}

impl Wire for Google {
    fn send(&self, plan: &RequestPlan) -> impl std::future::Future<Output = Sent> + Send {
        let (status, body, lost) = self.answer(plan);
        std::future::ready(if lost {
            Err(google_io::NoAnswer::Lost {
                error: Error::Other("no answer".into()),
                retried: false,
            })
        } else {
            let body = body.to_string();
            Ok(google_io::Reply {
                verdict: classify::classify(status, &body),
                body,
                maybe_applied: false,
                date: None,
            })
        })
    }

    fn wait(&self, _: Duration) -> impl std::future::Future<Output = ()> + Send {
        std::future::ready(())
    }
}

fn entry(lines: &[&str]) -> String {
    format!("BEGIN:VEVENT\r\n{}\r\nEND:VEVENT\r\n", lines.join("\r\n"))
}

fn contents(events: &[String]) -> Contents {
    let text = format!("BEGIN:VCALENDAR\r\n{}END:VCALENDAR\r\n", events.concat());
    incoming::read(&text, HERE).unwrap()
}

fn lunch() -> String {
    entry(&[
        "UID:lunch@example.com",
        "SUMMARY:Lunch",
        "DTSTART:20261015T120000Z",
        "DTEND:20261015T130000Z",
        "ATTENDEE:mailto:ana@example.com",
    ])
}

fn choir() -> Vec<String> {
    vec![
        entry(&[
            "UID:choir@example.com",
            "SUMMARY:Choir",
            "DTSTART;TZID=Europe/London:20261103T190000",
            "DTEND;TZID=Europe/London:20261103T200000",
            "RRULE:FREQ=WEEKLY;COUNT=5",
            "EXDATE;TZID=Europe/London:20261110T190000",
        ]),
        entry(&[
            "UID:choir@example.com",
            "RECURRENCE-ID;TZID=Europe/London:20261117T190000",
            "SUMMARY:Choir outside",
            "DTSTART;TZID=Europe/London:20261117T180000",
            "DTEND;TZID=Europe/London:20261117T190000",
        ]),
    ]
}

struct World {
    google: Google,
    host: Arc<TestHost>,
    target: CalendarTarget,
    stop: AtomicBool,
}

impl World {
    fn new() -> World {
        World {
            google: Google::default(),
            host: TestHost::holding(&[]),
            target: CalendarTarget {
                calendar_id: "cal".into(),
                remote_calendar: CALENDAR.into(),
                email: "me@example.com".into(),
                token_key: "key".into(),
                service: Service::Google,
                facts: CalendarFacts::default(),
                selected: true,
                name: "Mine".into(),
            },
            stop: AtomicBool::new(false),
        }
    }

    async fn bring(&self, contents: &Contents, items: &mut [Item]) -> Option<String> {
        let ctx = Import {
            wire: &self.google,
            host: &*self.host,
            target: &self.target,
            editing: EditingStatus::On,
            stop: &self.stop,
        };
        file_import::run(&ctx, &contents.events, items, |_| {}).await
    }

    async fn afresh(&self, contents: &Contents) -> Vec<Item> {
        let mut items = vec![Item::default(); contents.events.len()];
        assert_eq!(self.bring(contents, &mut items).await, None);
        items
    }
}

#[tokio::test]
async fn a_file_comes_in_once_however_often_it_is_brought() {
    let world = World::new();
    let file = contents(&[vec![lunch()], choir()].concat());
    assert_eq!(world.afresh(&file).await, [Item::Made, Item::Made]);
    assert_eq!(world.google.titles(), ["Choir", "Lunch"]);
    // Two events and one changed occurrence; the one taken out went with the rule.
    assert_eq!(world.google.sent(), 3);
    let own = world
        .google
        .own
        .lock()
        .unwrap()
        .values()
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(own.len(), 1);
    assert_eq!(own[0]["summary"], "Choir outside");
    assert_eq!(own[0]["start"]["dateTime"], "2026-11-17T18:00:00+00:00");
    // The one that doesn't repeat is on the calendar at once.
    let id = incoming::event_id(CALENDAR, "lunch@example.com", 0);
    assert_eq!(world.host.row(&id).summary, "Lunch");

    assert_eq!(world.afresh(&file).await, [Item::There, Item::There]);
    assert_eq!(world.google.sent(), 0);
}

/// Exported from this very calendar: the event is there under Google's own id.
#[tokio::test]
async fn an_event_that_is_there_under_its_own_id_is_left_alone() {
    let world = World::new();
    let theirs = json!({ "summary": "Lunch", "iCalUID": "lunch@example.com" });
    world.google.put("theirs", theirs);
    assert_eq!(world.afresh(&contents(&[lunch()])).await, [Item::There]);
    assert_eq!(world.google.sent(), 0);
}

#[tokio::test]
async fn what_was_deleted_since_can_be_brought_in_again() {
    let world = World::new();
    let file = contents(&[lunch()]);
    for _ in 0..3 {
        assert_eq!(world.afresh(&file).await, [Item::Made]);
        assert_eq!(world.google.titles(), ["Lunch"]);
        world.google.delete_all();
    }
}

#[tokio::test]
async fn an_answer_that_never_came_makes_nothing_twice() {
    let world = World::new();
    let file = contents(&[vec![lunch()], choir()].concat());
    *world.google.trouble.lock().unwrap() = Some(("Lunch", Trouble::Lost));
    // Looked for under its id, and found.
    assert_eq!(world.afresh(&file).await, [Item::Made, Item::Made]);
    assert_eq!(world.google.titles(), ["Choir", "Lunch"]);
}

#[tokio::test]
async fn one_that_is_refused_is_named_and_the_rest_come_in() {
    let world = World::new();
    let file = contents(&[vec![lunch()], choir()].concat());
    *world.google.trouble.lock().unwrap() = Some(("Lunch", Trouble::Status(400)));
    let items = world.afresh(&file).await;
    assert!(
        matches!(&items[0], Item::Not(_)) && items[1] == Item::Made,
        "{items:?}"
    );
    let sum = file_import::summed(&file.events, &items, None);
    assert_eq!(
        (sum.added, sum.there, sum.waiting, sum.not_added_total),
        (1, 0, 0, 1)
    );
    assert_eq!(sum.not_added[0].title, "Lunch");
}

/// A sign-in that ended stops the run, which goes on from there.
#[tokio::test]
async fn a_run_that_stops_goes_on_where_it_was() {
    let world = World::new();
    let file = contents(&[vec![lunch()], choir()].concat());
    *world.google.trouble.lock().unwrap() = Some(("Choir", Trouble::Status(401)));
    let mut items = vec![Item::default(); 2];
    assert!(world.bring(&file, &mut items).await.is_some());
    assert_eq!(items, [Item::Made, Item::Waiting]);
    world.stop.store(true, Ordering::SeqCst);
    *world.google.trouble.lock().unwrap() = None;
    assert_eq!(world.bring(&file, &mut items).await, None);
    assert_eq!(items[1], Item::Waiting, "stopped by the user");
    world.stop.store(false, Ordering::SeqCst);
    assert_eq!(world.bring(&file, &mut items).await, None);
    assert_eq!(items, [Item::Made, Item::Made]);
    assert_eq!(world.google.titles(), ["Choir", "Lunch"]);
}

#[test]
fn a_picked_file_is_held_for_one_run_at_a_time() {
    let files = Files::default();
    let file = Arc::new(contents(&[lunch()]));
    files.put("a".into(), file.clone()).unwrap();
    assert!(files.take("b", "cal").is_err());
    {
        let mut taken = files.take("a", "cal").unwrap();
        assert!(files.take("a", "cal").is_err());
        // Neither another pick nor a closed window takes it from under the run.
        assert!(files.put("c".into(), file.clone()).is_err());
        files.drop_file("a");
        taken.items[0] = Item::Made;
    }
    assert_eq!(files.take("a", "cal").unwrap().items, [Item::Made]);
    // Another calendar starts afresh.
    assert_eq!(files.take("a", "other").unwrap().items, [Item::Waiting]);
    files.drop_file("a");
    assert!(files.contents("a").is_none());
}
