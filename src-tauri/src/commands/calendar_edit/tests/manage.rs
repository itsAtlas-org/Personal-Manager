// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Making, naming, colouring and sharing a Google calendar (#1724), against a small Google that keeps an
//! account's calendars and who sees them: what goes out, what PM holds afterwards, and that an answer that
//! never came neither makes a second calendar nor is called done.

use std::collections::BTreeMap;

use super::super::manage;
use super::*;
use crate::calendar_write::manage::Access;

const ME: &str = "me@example.com";
const SOURCE: &str = "gcal:me@example.com";
const CHOIR: &str = "choir@group.calendar.google.com";

/// How the next change goes wrong.
#[derive(Clone, Copy)]
enum Trouble {
    /// It is done, and the answer is lost.
    DoneLost,
    /// It never got there, and nobody can tell.
    Lost,
    Status(u16),
}

#[derive(Default)]
struct Google {
    /// Calendar by id, as the account's list shows it.
    calendars: Mutex<BTreeMap<String, Value>>,
    /// The sharing of [`CHOIR`], by the line's id.
    rules: Mutex<BTreeMap<String, Value>>,
    sent: Mutex<Vec<RequestPlan>>,
    trouble: Mutex<Option<Trouble>>,
}

impl Google {
    fn with_choir() -> Google {
        let google = Google::default();
        google.put(CHOIR, "Choir", "#9fe1e7");
        for (who, role) in [(ME, "owner"), ("sam@example.org", "reader")] {
            google.rule(who, role);
        }
        google
    }

    fn put(&self, id: &str, name: &str, colour: &str) {
        let item = json!({
            "id": id, "summary": name, "backgroundColor": colour, "accessRole": "owner",
            "timeZone": "Europe/London"
        });
        self.calendars.lock().unwrap().insert(id.into(), item);
    }

    fn rule(&self, who: &str, role: &str) -> Value {
        let id = format!("user:{who}");
        let rule = json!({
            "id": id, "role": role, "scope": { "type": "user", "value": who }
        });
        self.rules.lock().unwrap().insert(id, rule.clone());
        rule
    }

    fn goes_wrong(&self, how: Trouble) {
        *self.trouble.lock().unwrap() = Some(how);
    }

    /// The changes sent since this was last asked.
    fn changes(&self) -> Vec<(Method, Option<Value>)> {
        std::mem::take(&mut *self.sent.lock().unwrap())
            .into_iter()
            .filter(|p| p.method != Method::Get)
            .map(|p| (p.method, p.body))
            .collect()
    }

    fn roles(&self) -> Vec<(String, String)> {
        let text = |v: &Value| v.as_str().unwrap().to_string();
        let rules = self.rules.lock().unwrap();
        rules
            .values()
            .map(|r| (text(&r["scope"]["value"]), text(&r["role"])))
            .collect()
    }

    fn answer(&self, plan: &RequestPlan) -> (u16, Value) {
        let path = plan.url.split('?').next().unwrap();
        let (_, path) = path.split_once("/calendar/v3/").unwrap();
        let parts: Vec<&str> = path.split('/').collect();
        let body = plan.body.clone().unwrap_or_default();
        let items = |all: &Mutex<BTreeMap<String, Value>>| {
            let all: Vec<Value> = all.lock().unwrap().values().cloned().collect();
            (200, json!({ "items": all }))
        };
        match (plan.method, parts.as_slice()) {
            (Method::Insert, ["calendars"]) => {
                let id = format!("new{}@group", self.calendars.lock().unwrap().len());
                self.put(&id, body["summary"].as_str().unwrap(), "#aaaaaa");
                (200, json!({ "id": id, "summary": body["summary"] }))
            }
            (Method::Patch, ["calendars", id]) => self.patch(id, "summary", &body["summary"]),
            (Method::Patch, ["users", "me", "calendarList", id]) => {
                self.patch(id, "backgroundColor", &body["backgroundColor"])
            }
            (Method::Get, ["users", "me", "calendarList"]) => items(&self.calendars),
            (Method::Get, ["users", "me", "calendarList", id]) => {
                match self.calendars.lock().unwrap().get(*id) {
                    Some(item) => (200, item.clone()),
                    None => (404, Value::Null),
                }
            }
            (Method::Get, ["calendars", CHOIR, "acl"]) => items(&self.rules),
            (Method::Insert, ["calendars", CHOIR, "acl"]) => {
                let who = body["scope"]["value"].as_str().unwrap();
                (200, self.rule(who, body["role"].as_str().unwrap()))
            }
            (Method::Patch, ["calendars", CHOIR, "acl", rule]) => {
                let who = rule.strip_prefix("user:").unwrap();
                (200, self.rule(who, body["role"].as_str().unwrap()))
            }
            (Method::Delete, ["calendars", CHOIR, "acl", rule]) => {
                self.rules.lock().unwrap().remove(*rule);
                (204, Value::Null)
            }
            other => panic!("not asked for: {other:?}"),
        }
    }

    fn patch(&self, id: &str, key: &str, value: &Value) -> (u16, Value) {
        match self.calendars.lock().unwrap().get_mut(id) {
            Some(item) => {
                item[key] = value.clone();
                (200, item.clone())
            }
            None => (404, Value::Null),
        }
    }
}

impl Wire for Google {
    fn send(&self, plan: &RequestPlan) -> impl std::future::Future<Output = Sent> + Send {
        self.sent.lock().unwrap().push(plan.clone());
        let trouble = match plan.method {
            Method::Get => None,
            _ => self.trouble.lock().unwrap().take(),
        };
        let lost = || {
            Err(google_io::NoAnswer::Lost {
                error: Error::Other("no answer".into()),
                retried: false,
            })
        };
        let reply = |(status, body): (u16, Value)| {
            let body = match body {
                Value::Null => String::new(),
                body => body.to_string(),
            };
            Ok(google_io::Reply {
                verdict: classify::classify(status, &body),
                body,
                maybe_applied: false,
                date: None,
            })
        };
        std::future::ready(match trouble {
            None => reply(self.answer(plan)),
            Some(Trouble::Lost) => lost(),
            Some(Trouble::DoneLost) => {
                self.answer(plan);
                lost()
            }
            Some(Trouble::Status(status)) => reply((status, Value::Null)),
        })
    }

    fn wait(&self, _: Duration) -> impl std::future::Future<Output = ()> + Send {
        std::future::ready(())
    }
}

/// PM's calendars of the account beside the one every test host has, as name and colour.
fn held(host: &TestHost) -> Vec<(String, Option<String>)> {
    let all = host.with_conn(calendar::list_calendars).unwrap();
    all.into_iter()
        .filter(|c| c.id != "cal")
        .map(|c| (c.name, c.color))
        .collect()
}

fn said<T>(result: Result<T>) -> String {
    match result {
        Ok(_) => panic!("it went through"),
        Err(e) => e.to_string(),
    }
}

async fn make(google: &Google, host: &TestHost, colour: Option<&str>) -> Result<String> {
    manage::create(
        google,
        host,
        SOURCE,
        " Book  club ",
        colour,
        "Europe/London",
    )
    .await
}

#[tokio::test]
async fn a_new_calendar_is_in_pm_at_once() {
    let (google, host) = (Google::default(), TestHost::holding(&[]));
    let id = make(&google, &host, Some("#0B8043")).await.unwrap();
    assert_eq!(id, format!("{SOURCE}:new0@group"));
    assert_eq!(held(&host), [("Book club".into(), Some("#0b8043".into()))]);
    let made = host.with_conn(|conn| calendar::calendar_by_id(conn, &id));
    let made = made.unwrap().unwrap();
    assert!(made.selected);
    assert_eq!(made.facts.access_role.as_deref(), Some("owner"));
    assert_eq!(google.changes().len(), 2);
}

#[tokio::test]
async fn a_lost_answer_never_makes_a_second_calendar() {
    // It was made: PM finds it in the account's list.
    let (google, host) = (Google::default(), TestHost::holding(&[]));
    google.goes_wrong(Trouble::DoneLost);
    make(&google, &host, None).await.unwrap();
    assert_eq!(google.changes().len(), 1);
    assert_eq!(held(&host).len(), 1);
    // It may not have been: the person is told to look, and nothing goes out again.
    let (google, host) = (Google::default(), TestHost::holding(&[]));
    google.goes_wrong(Trouble::Lost);
    let why = said(make(&google, &host, None).await);
    assert!(
        why.contains("doesn't know if the calendar was made"),
        "{why}"
    );
    assert_eq!(google.changes().len(), 1);
    assert!(held(&host).is_empty());
}

#[tokio::test]
async fn what_google_refuses_or_cant_be_sent_changes_nothing() {
    let (google, host) = (Google::with_choir(), TestHost::holding(&[]));
    for (name, colour) in [("  ", None), ("Choir", Some("red"))] {
        let made = manage::create(&google, &*host, SOURCE, name, colour, "UTC").await;
        assert!(made.is_err());
    }
    assert!(google.changes().is_empty());
    google.goes_wrong(Trouble::Status(403));
    assert!(make(&google, &host, None).await.is_err());
    assert!(held(&host).is_empty());
}

#[tokio::test]
async fn a_name_and_a_colour_go_out_on_their_own() {
    let (google, host) = (Google::with_choir(), TestHost::holding(&[]));
    let change = |name, colour| manage::change(&google, &*host, SOURCE, CHOIR, name, colour);
    change(Some("Band"), None).await.unwrap();
    assert_eq!(
        google.changes(),
        [(Method::Patch, Some(json!({ "summary": "Band" })))]
    );
    change(None, Some("#d50000")).await.unwrap();
    assert_eq!(google.changes().len(), 1);
    assert_eq!(held(&host), [("Band".into(), Some("#d50000".into()))]);
    // One of Google's old shades comes back as Google Calendar draws it.
    change(None, Some("#9fe1e7")).await.unwrap();
    assert_eq!(held(&host)[0].1.as_deref(), Some("#039be5"));
    // An answer that never came is settled by what Google holds.
    google.goes_wrong(Trouble::DoneLost);
    change(Some("Choir"), None).await.unwrap();
    google.goes_wrong(Trouble::Lost);
    let why = said(change(Some("Opera"), None).await);
    assert!(why.contains("nothing was changed"), "{why}");
    assert_eq!(held(&host)[0].0, "Choir");
}

#[tokio::test]
async fn somebody_sees_it_only_as_the_person_said_yes_to() {
    let google = Google::with_choir();
    let share = |who, access, seen| manage::share(&google, ME, CHOIR, who, access, seen);
    let now = share("mia@example.org", Access::Busy, None).await.unwrap();
    assert!(now
        .iter()
        .any(|s| s.who == "mia@example.org" && s.role == "freeBusyReader"));
    share("Mia@example.org", Access::Change, Some("freeBusyReader"))
        .await
        .unwrap();
    assert_eq!(google.changes().len(), 2);
    // Shown as nobody, or as something else, it isn't what was agreed to any more.
    for seen in [None, Some("writer")] {
        let why = said(share("sam@example.org", Access::Change, seen).await);
        assert!(why.contains("somewhere else meanwhile"), "{why}");
    }
    // As it is already: nobody is emailed about nothing.
    share("sam@example.org", Access::See, Some("reader"))
        .await
        .unwrap();
    // The account itself, and what is no address.
    assert!(share(ME, Access::See, Some("owner")).await.is_err());
    assert!(share("everybody", Access::See, None).await.is_err());
    assert!(google.changes().is_empty());
}

#[tokio::test]
async fn a_share_without_an_answer_is_looked_up_not_repeated() {
    let google = Google::with_choir();
    let share = |who| manage::share(&google, ME, CHOIR, who, Access::See, None);
    google.goes_wrong(Trouble::DoneLost);
    assert_eq!(share("mia@example.org").await.unwrap().len(), 3);
    google.goes_wrong(Trouble::Lost);
    let why = said(share("kim@example.org").await);
    assert!(why.contains("doesn't know if that was changed"), "{why}");
    assert_eq!(google.changes().len(), 2);
}

#[tokio::test]
async fn sharing_stops_for_the_line_that_was_shown() {
    let google = Google::with_choir();
    let stop = |rule, seen| manage::stop(&google, ME, CHOIR, rule, seen);
    assert!(stop("user:me@example.com", "owner").await.is_err());
    let why = said(stop("user:sam@example.org", "writer").await);
    assert!(why.contains("somewhere else meanwhile"), "{why}");
    assert!(google.changes().is_empty());
    google.goes_wrong(Trouble::Lost);
    assert!(stop("user:sam@example.org", "reader").await.is_err());
    let now = stop("user:sam@example.org", "reader").await.unwrap();
    assert_eq!(now.len(), 1);
    assert_eq!(google.roles(), [(ME.into(), "owner".into())]);
    // Gone already is what was asked for.
    assert!(stop("user:sam@example.org", "reader").await.is_ok());
}

#[test]
fn only_an_owner_with_googles_yes_gets_in() {
    let (_d, conn) = store();
    add_calendar(&conn, SOURCE, "google", "cal", Some(CHOIR));
    let mut target = resolve_calendar(&conn, "cal", "gone").unwrap().unwrap();
    assert_eq!(manage::refused(&target, true, false), None);
    assert_eq!(
        manage::refused(&target, false, false),
        Some(manage::NOT_ALLOWED)
    );
    target.facts.access_role = Some("writer".into());
    assert!(manage::refused(&target, true, false).is_some());
    // The colour is the account's own, whoever the calendar belongs to.
    assert_eq!(manage::refused(&target, true, true), None);
    assert_eq!(
        manage::refused(&target, false, true),
        Some(manage::NOT_ALLOWED)
    );
    target.facts.access_role = Some("owner".into());
    target.service = Service::Outlook {
        here: chrono_tz::UTC,
    };
    assert!(manage::refused(&target, true, false).is_some());
}
