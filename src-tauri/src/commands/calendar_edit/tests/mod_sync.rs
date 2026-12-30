// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mod's list in Google Calendar (#1405), against a small Google that keeps events: what goes out, that
//! nothing of the person's is touched, and that an answer that never came doesn't make two of anything. Every
//! subscription here is invented.

use std::collections::{BTreeMap, BTreeSet};

use super::super::mod_sync::{self, Ran, Sync as ModSync};
use super::*;
use crate::calendar_repeats::{Rhythm, Unit};
use crate::mod_calendar_sync::{self as sync, Item, Repeats, State};

const MOD: &str = "atlas.finances";
const NAME: &str = "Finances";

/// How the next change is answered instead of being done right.
#[derive(Clone, Copy)]
enum Trouble {
    /// Done, and the answer is lost.
    Lost,
    /// Refused with this status.
    Status(u16),
}

#[derive(Default)]
struct Google {
    events: Mutex<BTreeMap<String, Value>>,
    version: AtomicUsize,
    changes: Mutex<Vec<RequestPlan>>,
    trouble: Mutex<Option<Trouble>>,
}

impl Google {
    fn put(&self, id: &str, mut event: Value) {
        let version = self.version.fetch_add(1, Ordering::SeqCst);
        event["id"] = json!(id);
        event["etag"] = json!(format!("\"{version}\""));
        event["organizer"] = json!({ "self": true });
        self.events.lock().unwrap().insert(id.into(), event);
    }

    /// Somebody changes `id` in Google Calendar.
    fn edit(&self, id: &str, change: Value) {
        let mut event = self.event(id);
        merge(&mut event, &change);
        self.put(id, event);
    }

    fn event(&self, id: &str) -> Value {
        self.events.lock().unwrap()[id].clone()
    }

    fn live(&self) -> Vec<Value> {
        let all = self.events.lock().unwrap();
        let live = all.values().filter(|e| e["status"] != "cancelled");
        live.cloned().collect()
    }

    /// The changes sent since this was last asked, as method and id.
    fn sent(&self) -> Vec<(Method, String)> {
        std::mem::take(&mut *self.changes.lock().unwrap())
            .iter()
            .map(|p| (p.method, id_in(&p.url).unwrap_or_default()))
            .collect()
    }

    fn change(&self, plan: &RequestPlan) -> (u16, Value) {
        // Nobody is ever emailed about these.
        assert!(plan.url.contains("sendUpdates=none"), "{}", plan.url);
        self.changes.lock().unwrap().push(plan.clone());
        let trouble = *self.trouble.lock().unwrap();
        if let Some(Trouble::Status(status)) = trouble {
            return (status, Value::Null);
        }
        if plan.method == Method::Insert {
            let body = plan.body.clone().unwrap();
            let id = body["id"].as_str().unwrap().to_string();
            if self.events.lock().unwrap().contains_key(&id) {
                return (409, Value::Null);
            }
            self.put(&id, body);
            return (200, self.event(&id));
        }
        let id = id_in(&plan.url).unwrap();
        let mut event = self.event(&id);
        if event["status"] == "cancelled" {
            return (410, Value::Null);
        }
        if plan.if_match.as_deref() != event["etag"].as_str() {
            return (412, Value::Null);
        }
        match &plan.body {
            Some(body) => merge(&mut event, body),
            None => event["status"] = json!("cancelled"),
        }
        self.put(&id, event);
        (200, self.event(&id))
    }
}

/// The event an address names, without its query.
fn id_in(url: &str) -> Option<String> {
    let path = url.split('?').next()?;
    let (_, id) = path.split_once("/events/")?;
    Some(id.to_string())
}

/// A PATCH as Google does it: objects are merged, a null takes a key away.
fn merge(into: &mut Value, change: &Value) {
    let Some(change) = change.as_object() else {
        *into = change.clone();
        return;
    };
    if !into.is_object() {
        *into = json!({});
    }
    for (key, value) in change {
        if value.is_null() {
            into.as_object_mut().unwrap().remove(key);
        } else {
            merge(&mut into[key.as_str()], value);
        }
    }
}

impl Wire for Google {
    fn send(&self, plan: &RequestPlan) -> impl std::future::Future<Output = Sent> + Send {
        let (status, body) = match (plan.method, id_in(&plan.url)) {
            (Method::Get, Some(id)) => match self.events.lock().unwrap().get(&id) {
                Some(event) => (200, event.clone()),
                None => (404, Value::Null),
            },
            (Method::Get, None) => {
                assert!(plan
                    .url
                    .contains("privateExtendedProperty=pmMod%3Datlas.finances"));
                let mut marked = self.live();
                marked.retain(|e| e["extendedProperties"]["private"]["pmMod"] == MOD);
                (200, json!({ "items": marked }))
            }
            _ => self.change(plan),
        };
        let lost = plan.method != Method::Get
            && matches!(*self.trouble.lock().unwrap(), Some(Trouble::Lost));
        std::future::ready(if lost {
            Err(google_io::NoAnswer::Lost {
                error: Error::Http(
                    reqwest::Client::new()
                        .get("no address")
                        .build()
                        .unwrap_err(),
                ),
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

fn new_id() -> String {
    static NEXT: AtomicUsize = AtomicUsize::new(1);
    format!("pmnew{}", NEXT.fetch_add(1, Ordering::SeqCst))
}

fn item(key: &str, title: &str) -> Item {
    Item {
        key: key.into(),
        title: title.into(),
        start: "2026-11-15".into(),
        repeat: Rhythm {
            every: 1,
            unit: Unit::Month,
        },
        lines: vec!["Amount: 10.99 GBP".into()],
        uid: None,
    }
}

struct World {
    google: Google,
    host: Arc<TestHost>,
}

impl World {
    fn new(items: &[Item]) -> World {
        let world = World {
            google: Google::default(),
            host: TestHost::holding(&[]),
        };
        world.list(items);
        world
    }

    fn list(&self, items: &[Item]) {
        self.host
            .with_conn(|c| sync::set_items(c, MOD, items))
            .unwrap();
    }

    fn state(&self) -> State {
        let state = self.host.with_conn(|c| sync::state(c, MOD)).unwrap();
        state.expect("it is on")
    }

    fn change_state(&self, change: impl FnOnce(&mut State)) {
        let mut state = self.state();
        change(&mut state);
        self.host
            .with_conn(|c| sync::set_state(c, MOD, &state))
            .unwrap();
    }

    fn ctx(&self) -> ModSync<'_, Google, TestHost> {
        ModSync {
            wire: &self.google,
            host: &self.host,
            calendar: "cal",
            remote: CALENDAR,
            mod_id: MOD,
            name: NAME,
            new_id,
        }
    }

    async fn on(&self, own: &[&str]) {
        let own: BTreeSet<String> = own.iter().map(|k| k.to_string()).collect();
        mod_sync::turn_on(&self.ctx(), &own, "2026-10-12")
            .await
            .unwrap();
    }

    async fn run(&self, yes: bool) -> Ran {
        mod_sync::run(&self.ctx(), yes).await.unwrap()
    }

    /// The id of `key`'s event.
    fn id(&self, key: &str) -> String {
        self.state().links[key].event.clone()
    }
}

#[tokio::test]
async fn nothing_is_asked_or_sent_until_it_is_on() {
    let w = World::new(&[item("a", "Example Music")]);
    assert_eq!(w.run(false).await, Ran::default());
    assert!(w.google.sent().is_empty() && w.google.live().is_empty());
}

#[tokio::test]
async fn each_item_becomes_one_repeating_event_and_a_second_run_sends_nothing() {
    let w = World::new(&[item("a", "Example Music"), item("b", "Example Gym")]);
    w.on(&[]).await;
    assert!(w.run(false).await.wrote);
    let live = w.google.live();
    assert_eq!(live.len(), 2);
    let music = w.google.event(&w.id("a"));
    assert_eq!(music["summary"], "Example Music");
    assert_eq!(
        music["recurrence"],
        json!(["RRULE:FREQ=MONTHLY;BYMONTHDAY=15"])
    );
    assert_eq!(music["extendedProperties"]["private"]["pmMade"], "1");
    // Google reads PM's calendar again, whole.
    assert!(w.host.hash_dropped());
    w.google.sent();
    let ran = w.run(false).await;
    assert_eq!(ran, Ran::default());
    assert!(w.google.sent().is_empty());
    assert!(w.state().last.is_some());
}

#[tokio::test]
async fn an_event_whose_answer_never_came_is_not_made_twice() {
    let w = World::new(&[item("a", "Example Music")]);
    w.on(&[]).await;
    *w.google.trouble.lock().unwrap() = Some(Trouble::Lost);
    let ran = w.run(false).await;
    assert!(!ran.wrote && ran.news);
    assert_eq!(w.state().problem.as_deref(), Some(OFFLINE));
    assert!(w.state().links["a"].sending);
    // It did get there. The next run finds it by its mark.
    *w.google.trouble.lock().unwrap() = None;
    w.run(false).await;
    assert_eq!(w.google.live().len(), 1);
    assert!(!w.state().links["a"].sending);
    assert_eq!(w.state().problem, None);

    // Refused outright: the same id goes out again, so even a late arrival can't make two.
    let w = World::new(&[item("a", "Example Music")]);
    w.on(&[]).await;
    *w.google.trouble.lock().unwrap() = Some(Trouble::Status(503));
    w.run(false).await;
    let first = w.id("a");
    assert!(w.google.live().is_empty());
    *w.google.trouble.lock().unwrap() = None;
    w.run(false).await;
    assert_eq!(w.id("a"), first);
    assert_eq!(w.google.live().len(), 1);
}

#[tokio::test]
async fn a_change_in_the_mod_goes_out_and_a_change_in_google_waits_for_an_answer() {
    let mut music = item("a", "Example Music");
    let w = World::new(&[music.clone()]);
    w.on(&[]).await;
    w.run(false).await;
    let id = w.id("a");
    music.lines = vec!["Amount: 12.99 GBP".into()];
    w.list(&[music.clone()]);
    w.google.sent();
    assert!(w.run(false).await.wrote);
    assert_eq!(w.google.sent(), [(Method::Patch, id.clone())]);
    let text = w.google.event(&id)["description"].to_string();
    assert!(text.contains("12.99"), "{text}");

    // Somebody renames it there and moves it.
    w.google.edit(
        &id,
        json!({ "summary": "Music for all", "recurrence": ["RRULE:FREQ=YEARLY"] }),
    );
    let ran = w.run(false).await;
    assert_eq!((ran.wrote, ran.news), (false, true));
    let edit = w.state().links["a"].edit.clone().unwrap();
    assert_eq!(edit.title.as_deref(), Some("Music for all"));
    assert_eq!(
        edit.repeats,
        Some(Repeats::Every(Rhythm {
            every: 1,
            unit: Unit::Year
        }))
    );
    // Nothing is written over it, however often PM looks, and not even when the mod changes too.
    w.google.sent();
    music.lines = vec!["Amount: 13.99 GBP".into()];
    w.list(&[music.clone()]);
    assert_eq!(w.run(false).await, Ran::default());
    assert!(w.google.sent().is_empty());

    // The person takes it: the mod says so now, and what the mod changed meanwhile goes out.
    let mut taken = music.clone();
    taken.title = "Music for all".into();
    taken.repeat.unit = Unit::Year;
    w.list(&[taken]);
    let ran = w.run(false).await;
    assert!(ran.wrote && ran.news);
    assert_eq!(w.state().links["a"].edit, None);
    let now = w.google.event(&id);
    assert_eq!(now["summary"], "Music for all");
    assert!(now["description"].to_string().contains("13.99"));

    // And another time, they keep what the mod says.
    w.google.edit(&id, json!({ "summary": "Something else" }));
    w.run(false).await;
    w.change_state(|s| {
        let link = s.links.get_mut("a").unwrap();
        link.edit = None;
        link.keep = true;
    });
    assert!(w.run(false).await.wrote);
    assert_eq!(w.google.event(&id)["summary"], "Music for all");
    assert!(!w.state().links["a"].keep);
}

#[tokio::test]
async fn one_that_was_deleted_in_google_comes_back_only_on_the_persons_word() {
    let w = World::new(&[item("a", "Example Music")]);
    w.on(&[]).await;
    w.run(false).await;
    let id = w.id("a");
    w.google.edit(&id, json!({ "status": "cancelled" }));
    assert!(w.run(false).await.news);
    assert!(w.state().links["a"].edit.as_ref().unwrap().gone);
    assert_eq!(w.run(false).await, Ran::default());
    assert!(w.google.live().is_empty());
    w.change_state(|s| s.links.get_mut("a").unwrap().keep = true);
    w.run(false).await;
    assert_eq!(w.google.live().len(), 1);
    assert_ne!(w.id("a"), id, "a deleted event's id can't be used again");
    // Or the mod gives it up: nothing is left to do.
    let id = w.id("a");
    w.google.edit(&id, json!({ "status": "cancelled" }));
    w.run(false).await;
    w.list(&[]);
    w.google.sent();
    w.run(false).await;
    assert!(w.state().links.is_empty() && w.google.sent().is_empty());
}

#[tokio::test]
async fn an_item_that_went_takes_its_event_and_many_at_once_are_asked_about() {
    let all: Vec<Item> = (0..10)
        .map(|i| item(&format!("k{i}"), &format!("Example {i}")))
        .collect();
    let w = World::new(&all);
    w.on(&[]).await;
    w.run(false).await;
    // The person's own, which has nothing to do with it.
    w.google.put("mine", json!({ "summary": "Birthday" }));
    w.list(&all[..8]);
    w.run(false).await;
    assert_eq!(w.google.live().len(), 9);
    // Nearly all of them: maybe the mod lost its list.
    w.list(&all[..1]);
    w.google.sent();
    assert!(!w.run(false).await.wrote);
    assert_eq!(w.state().asks, 7);
    assert_eq!(w.google.live().len(), 9);
    assert!(w.run(true).await.wrote);
    assert_eq!(w.state().asks, 0);
    let left: Vec<Value> = w
        .google
        .live()
        .iter()
        .map(|e| e["summary"].clone())
        .collect();
    assert_eq!(left.len(), 2);
    assert!(left.contains(&json!("Birthday")) && left.contains(&json!("Example 0")));
}

#[tokio::test]
async fn a_list_pm_cant_read_changes_nothing() {
    let w = World::new(&[item("a", "Example Music")]);
    w.on(&[]).await;
    w.run(false).await;
    w.host
        .with_conn(|c| {
            c.execute(
                "UPDATE settings SET value = '[{' WHERE key LIKE 'mod_calendar_items:%'",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    w.google.sent();
    assert_eq!(w.run(true).await, Ran::default());
    assert!(w.google.sent().is_empty());
}

#[tokio::test]
async fn turned_off_with_removal_takes_only_pms_events() {
    let w = World::new(&[item("a", "Example Music"), item("b", "Example Gym")]);
    w.on(&[]).await;
    w.run(false).await;
    w.google.put("mine", json!({ "summary": "Birthday" }));
    w.change_state(|s| s.leaving = true);
    assert!(w.run(false).await.wrote);
    assert!(w.state().links.is_empty());
    assert_eq!(w.google.live().len(), 1);
}

#[tokio::test]
async fn turned_on_again_it_finds_its_events_and_makes_no_second_ones() {
    let w = World::new(&[item("a", "Example Music")]);
    w.on(&[]).await;
    w.run(false).await;
    let id = w.id("a");
    // Off, and the events stay. Then on again, the list as it was.
    w.on(&[]).await;
    assert!(w.state().links.is_empty());
    w.google.sent();
    w.run(false).await;
    assert_eq!(w.id("a"), id);
    assert!(w.state().links["a"].made);
    assert!(w.google.sent().is_empty());
}

#[tokio::test]
async fn a_linked_event_gets_pms_lines_only_and_loses_only_those() {
    let mut music = item("a", "Example Music");
    music.uid = Some("own@example.com".into());
    let w = World::new(&[music.clone()]);
    let own = json!({
        "summary": "Music (card)",
        "description": "Ask about the student price",
        "start": { "date": "2026-11-14" },
        "end": { "date": "2026-11-15" },
        "recurrence": ["RRULE:FREQ=MONTHLY"],
    });
    w.google.put("own", own.clone());
    w.host
        .with_conn(|c| {
            c.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, uid, series_id, \
                     recurring, organizer_self) \
                 VALUES ('cal:own_1', 'cal', 'Music (card)', '2026-11-14', 'own@example.com', 'own', 1, 1)",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    let view = w
        .host
        .with_conn(|c| mod_sync::view(c, MOD, NAME, Some("cal"), "2026-10-12"))
        .unwrap();
    assert_eq!(view.items[0].own.as_deref(), Some("Music (card)"));
    assert!(view.items[0].text.contains("10.99"));
    w.on(&["a"]).await;
    w.run(false).await;
    let now = w.google.event("own");
    assert_eq!(w.google.live().len(), 1);
    for key in ["summary", "start", "recurrence"] {
        assert_eq!(now[key], own[key], "{key}");
    }
    let text = now["description"].as_str().unwrap();
    assert!(text.starts_with("Ask about the student price"), "{text}");
    assert!(text.contains("Amount: 10.99 GBP"), "{text}");
    assert!(!w.state().links["a"].made);
    // Off and on again, with its marks still there: the person's own words stay theirs.
    w.on(&[]).await;
    w.run(false).await;
    assert_eq!(w.google.event("own")["summary"], own["summary"]);
    assert!(!w.state().links["a"].made);
    // Somebody spoils PM's lines, and the person has them put back: nothing but them.
    w.google.edit(
        "own",
        json!({ "description": "Ask about the student price" }),
    );
    w.run(false).await;
    assert!(w.state().links["a"].edit.is_some());
    w.change_state(|s| {
        let link = s.links.get_mut("a").unwrap();
        link.edit = None;
        link.keep = true;
    });
    w.run(false).await;
    let now = w.google.event("own");
    assert_eq!(now["summary"], own["summary"]);
    assert_eq!(now["start"], own["start"]);
    assert!(now["description"].as_str().unwrap().contains("10.99"));
    // The item goes: the event stays, as it was.
    w.list(&[]);
    w.run(false).await;
    let now = w.google.event("own");
    assert_eq!(now["description"], own["description"]);
    assert_eq!(now["extendedProperties"]["private"], json!({}));
    assert!(w.state().links.is_empty());
}

#[tokio::test]
async fn an_event_with_guests_or_somebody_elses_is_never_linked() {
    let mut music = item("a", "Example Music");
    music.uid = Some("own@example.com".into());
    let w = World::new(&[music]);
    w.google.put(
        "own",
        json!({
            "summary": "Shared",
            "start": { "date": "2026-11-14" },
            "end": { "date": "2026-11-15" },
            "recurrence": ["RRULE:FREQ=MONTHLY"],
            "attendees": [{ "email": "friend@example.com" }],
        }),
    );
    w.host
        .with_conn(|c| {
            c.execute(
                "INSERT INTO calendar_events(id, calendar_id, summary, start, uid, series_id, \
                     recurring, organizer_self) \
                 VALUES ('cal:own_1', 'cal', 'Shared', '2026-11-14', 'own@example.com', 'own', 1, 1)",
                [],
            )?;
            Ok(())
        })
        .unwrap();
    w.on(&["a"]).await;
    w.run(false).await;
    assert_eq!(w.google.live().len(), 2, "one of PM's own beside it");
    assert_eq!(w.google.event("own")["description"], Value::Null);
}

#[tokio::test]
async fn this_and_following_in_google_is_followed_to_its_later_part() {
    let w = World::new(&[item("a", "Example Music")]);
    w.on(&[]).await;
    w.run(false).await;
    let id = w.id("a");
    let mut later = w.google.event(&id);
    w.google.edit(
        &id,
        json!({ "recurrence": ["RRULE:FREQ=MONTHLY;UNTIL=20270414;BYMONTHDAY=15"] }),
    );
    later["start"] = json!({ "date": "2027-04-20" });
    later["end"] = json!({ "date": "2027-04-21" });
    later["recurrence"] = json!(["RRULE:FREQ=MONTHLY;BYMONTHDAY=20"]);
    w.google.put("later", later);
    w.google.sent();
    assert!(w.run(false).await.news);
    assert!(w.google.sent().is_empty());
    let edit = w.state().links["a"].edit.clone().unwrap();
    assert_eq!(edit.start.as_deref(), Some("2027-04-20"));
}

#[tokio::test]
async fn it_stops_at_the_first_refusal_and_says_why() {
    let w = World::new(&[item("a", "Example Music"), item("b", "Example Gym")]);
    w.on(&[]).await;
    *w.google.trouble.lock().unwrap() = Some(Trouble::Status(401));
    let ran = w.run(false).await;
    assert!(ran.news && !ran.wrote);
    assert_eq!(w.google.sent().len(), 1);
    assert!(w.state().problem.unwrap().contains("sign in again"));
}
