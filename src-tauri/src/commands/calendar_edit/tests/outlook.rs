// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The write commands against Outlook: the same code as for Google, with [`Mailbox`] in place of
//! Graph. It keeps events as Graph does (times in UTC, a page around each description, a version that
//! changes with every write) and answers only what was asked for.

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

use chrono::{DateTime, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use chrono_tz::Tz;

use super::super::outlook_io::{Ask, Graph, OutlookWire, Told, Verb};
use super::super::service;
use super::super::waiting;
use super::*;
use crate::calendar_write::dto::ColourDraft;
use crate::calendar_write::outlook::event::Reader;
use crate::outlook_calendar;

const ME: &str = "me@example.com";
/// Ids as Graph makes them: letters with a case, and signs a URL has to escape.
const CAL: &str = "AAMkCal/+Q==";
const EVENT: &str = "AAMkEvent/one+A==";
const SERIES: &str = "AAMkSeries+B==";

/// What the next request meets instead of an answer.
enum Fault {
    /// Made, then a server error.
    MadeThen500,
    /// This status and Graph's code, nothing done.
    Refuse(u16, &'static str),
}

#[derive(Default)]
struct Kept {
    events: Vec<Value>,
    /// Graph's names for the occurrences removed from each series.
    removed: HashMap<String, Vec<String>>,
    sent: Vec<Ask>,
    /// For the next writes, in order.
    faults: VecDeque<Fault>,
    versions: u32,
    /// The calendar's colour by Outlook's name for it, and whether Outlook names the shade too.
    colour: (String, bool),
}

#[derive(Clone, Default)]
struct Mailbox(Arc<Mutex<Kept>>);

fn told(status: u16, body: Value) -> Told {
    Told {
        status,
        body: if body.is_null() {
            String::new()
        } else {
            body.to_string()
        },
        date: None,
    }
}

fn graph_error(status: u16, code: &str) -> Told {
    told(
        status,
        json!({ "error": { "code": code, "message": "No." } }),
    )
}

/// A node as Graph gives one back: UTC, seven decimals.
fn in_utc(node: &Value) -> (Value, String) {
    let name = node["timeZone"].as_str().unwrap().to_string();
    let naive: NaiveDateTime = node["dateTime"]
        .as_str()
        .unwrap()
        .split('.')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    let zone = crate::windows_zones::zone_of(&name, Tz::Europe__London).unwrap();
    let at = zone
        .from_local_datetime(&naive)
        .earliest()
        .unwrap()
        .naive_utc();
    let text = format!("{}.0000000", at.format("%Y-%m-%dT%H:%M:%S"));
    (json!({ "dateTime": text, "timeZone": "UTC" }), name)
}

fn at_of(node: &Value) -> DateTime<Utc> {
    let text = node["dateTime"].as_str().unwrap();
    let naive: NaiveDateTime = text.split('.').next().unwrap().parse().unwrap();
    naive.and_utc()
}

impl Mailbox {
    fn holding(events: Vec<Value>) -> Mailbox {
        let mailbox = Mailbox::default();
        mailbox.0.lock().unwrap().events = events;
        mailbox
    }

    fn fail(&self, fault: Fault) {
        self.0.lock().unwrap().faults.push_back(fault);
    }

    fn event(&self, id: &str) -> Option<Value> {
        let kept = self.0.lock().unwrap();
        kept.events.iter().find(|e| e["id"] == id).cloned()
    }

    fn count(&self) -> usize {
        self.0.lock().unwrap().events.len()
    }

    /// Change an event as someone else would, in Outlook.
    fn meanwhile(&self, id: &str, fields: Value) {
        self.0.lock().unwrap().apply(id, &fields);
    }

    /// The requests sent that weren't reads, as method, last part of the path, and body.
    fn writes(&self) -> Vec<(Verb, String, Value)> {
        let kept = self.0.lock().unwrap();
        kept.sent
            .iter()
            .filter(|a| a.method != Verb::Get)
            .map(|a| {
                let last = a.url.rsplit('/').next().unwrap().to_string();
                (a.method, last, a.body.clone().unwrap_or(Value::Null))
            })
            .collect()
    }

    fn wire(&self) -> OutlookWire<Mailbox> {
        OutlookWire::new(
            self.clone(),
            Reader {
                me: ME.into(),
                here: Tz::Europe__London,
            },
        )
    }
}

impl Kept {
    fn apply(&mut self, id: &str, fields: &Value) -> Option<Value> {
        self.versions += 1;
        let version = format!("W/\"v{}\"", self.versions + 1);
        let at = format!("2026-10-17T12:00:{:02}Z", self.versions.min(59));
        let event = self.events.iter_mut().find(|e| e["id"] == id)?;
        let master = event["type"] == "seriesMaster";
        let before = event["start"].clone();
        settle(event, fields);
        event["@odata.etag"] = json!(version);
        event["lastModifiedDateTime"] = json!(at);
        if event["type"] == "occurrence" {
            event["type"] = json!("exception");
        }
        let out = event.clone();
        if let (true, Some(last)) = (master, last_day(&out["recurrence"])) {
            self.events
                .retain(|e| e["seriesMasterId"] != id || at_of(&e["start"]).date_naive() <= last);
        }
        if master {
            let moved = at_of(&out["start"]) - at_of(&before);
            for own in self.events.iter_mut() {
                if own["seriesMasterId"] != id || own["type"] != "occurrence" {
                    continue;
                }
                for key in [
                    "subject",
                    "location",
                    "body",
                    "bodyPreview",
                    "showAs",
                    "attendees",
                ] {
                    own[key] = out[key].clone();
                }
                for key in ["start", "end"] {
                    let at = at_of(&own[key]) + moved;
                    own[key]["dateTime"] = json!(at.format("%Y-%m-%dT%H:%M:%S").to_string());
                }
                let place: DateTime<Utc> = own["originalStart"].as_str().unwrap().parse().unwrap();
                own["originalStart"] =
                    json!((place + moved).to_rfc3339_opts(SecondsFormat::Secs, true));
                own["@odata.etag"] = json!(version);
                own["lastModifiedDateTime"] = json!(at);
            }
        }
        Some(out)
    }

    fn make(&mut self, body: &Value) -> Told {
        let twice = self
            .events
            .iter()
            .any(|e| e["transactionId"] == body["transactionId"]);
        if twice {
            return graph_error(409, "ErrorDuplicateTransactionId");
        }
        let n = self.events.len();
        let mut event = json!({
            "id": format!("AAMkNew/{n}+C=="),
            "iCalUId": outlook_name("00000000", n),
            "type": "singleInstance",
            "@odata.etag": "W/\"n1\"",
            "createdDateTime": "2026-10-17T12:00:00Z",
            "lastModifiedDateTime": "2026-10-17T12:00:00Z",
            "subject": "",
            "isAllDay": false,
            "isCancelled": false,
            "isOrganizer": true,
            "isOnlineMeeting": false,
            "showAs": "busy",
            "sensitivity": "normal",
            "isReminderOn": true,
            "reminderMinutesBeforeStart": 15,
            "responseStatus": { "response": "organizer" },
            "organizer": { "emailAddress": { "address": ME, "name": "Me" } },
            "attendees": [],
            "location": { "displayName": "" },
            "body": { "contentType": "html", "content": "" },
            "recurrence": null,
            "transactionId": body["transactionId"],
            "singleValueExtendedProperties": body["singleValueExtendedProperties"],
        });
        settle(&mut event, body);
        if body["recurrence"].is_object() {
            event["type"] = json!("seriesMaster");
            let most = event["recurrence"]["range"]["numberOfOccurrences"].as_i64();
            for week in 0..most.unwrap_or(3).min(3) {
                let one = occurrence_of(&event, week);
                let last = last_day(&event["recurrence"]);
                if last.is_none_or(|last| at_of(&one["start"]).date_naive() <= last) {
                    self.events.push(one);
                }
            }
        }
        self.events.push(event.clone());
        told(201, self.selected(&event, &HashMap::new()))
    }

    fn remove(&mut self, id: &str) -> Told {
        let Some(at) = self.events.iter().position(|e| e["id"] == id) else {
            return graph_error(404, "ErrorItemNotFound");
        };
        let gone = self.events.remove(at);
        if let Some(series) = gone["seriesMasterId"].as_str() {
            let day = &gone["originalStart"].as_str().unwrap()[..10];
            self.removed
                .entry(series.to_string())
                .or_default()
                .push(format!("OID.{series}.{day}"));
        }
        self.events.retain(|e| e["seriesMasterId"] != id);
        told(204, Value::Null)
    }

    /// Only what `$select` names, as Graph gives it.
    fn selected(&self, event: &Value, query: &HashMap<String, String>) -> Value {
        let mut out = event.clone();
        // A named property only for who asks for it.
        let expand = query.get("$expand").map_or("", String::as_str);
        let props = out
            .as_object_mut()
            .unwrap()
            .remove("singleValueExtendedProperties");
        let names: Vec<&str> = query
            .get("$select")
            .map_or(vec![], |s| s.split(',').collect());
        if !names.is_empty() {
            out.as_object_mut()
                .unwrap()
                .retain(|k, _| k.starts_with('@') || k == "id" || names.contains(&k.as_str()));
        }
        if names.contains(&"cancelledOccurrences") && event["type"] == "seriesMaster" {
            let id = event["id"].as_str().unwrap();
            out["cancelledOccurrences"] = json!(self.removed.get(id).cloned().unwrap_or_default());
            if expand.contains("exceptionOccurrences") {
                let own: Vec<&Value> = self
                    .events
                    .iter()
                    .filter(|e| e["seriesMasterId"] == id && e["type"] == "exception")
                    .collect();
                out["exceptionOccurrences"] = json!(own);
            }
        }
        if expand.contains("singleValueExtendedProperties") {
            let asked = |p: &&Value| expand.contains(p["id"].as_str().unwrap());
            let held = props.as_ref().and_then(Value::as_array);
            let held: Vec<&Value> = held.into_iter().flatten().filter(asked).collect();
            if !held.is_empty() {
                out["singleValueExtendedProperties"] = json!(held);
            }
        }
        out
    }

    fn answer(&mut self, ask: &Ask) -> Told {
        let url = reqwest::Url::parse(&ask.url).unwrap();
        assert_eq!(url.host_str(), Some("graph.microsoft.com"));
        // The query's own decoder, on each part of the path.
        let part = |s: &str| {
            let plus = s.replace('+', "%2B");
            reqwest::Url::parse(&format!("https://x/?q={plus}"))
                .unwrap()
                .query_pairs()
                .next()
                .unwrap()
                .1
                .into_owned()
        };
        let path: Vec<String> = url.path_segments().unwrap().map(part).collect();
        let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
        let path: Vec<&str> = path.iter().map(String::as_str).collect();
        if let ["v1.0", "me", "calendars", CAL] = path.as_slice() {
            if ask.method == Verb::Patch {
                let body = ask.body.as_ref().unwrap();
                assert_eq!(body.as_object().unwrap().len(), 1);
                self.colour.0 = body["color"].as_str().unwrap().to_string();
            }
            let shade = if self.colour.1 { "#5FBE7D" } else { "" };
            return told(200, json!({ "color": self.colour.0, "hexColor": shade }));
        }
        let ["v1.0", "me", "calendars", CAL, "events", rest @ ..] = path.as_slice() else {
            panic!("asked for {}", ask.url);
        };
        let missing = || graph_error(404, "ErrorItemNotFound");
        let held = |kept: &Kept, id: &str| kept.events.iter().find(|e| e["id"] == id).cloned();
        match (ask.method, rest) {
            (Verb::Get, []) => {
                let filter = &query["$filter"];
                let found: Vec<Value> = self
                    .events
                    .iter()
                    .filter(|e| {
                        let props = e["singleValueExtendedProperties"].as_array();
                        let made = props.into_iter().flatten().any(|p| {
                            let quoted = |key: &str| format!("'{}'", p[key].as_str().unwrap());
                            filter.contains(&quoted("id")) && filter.contains(&quoted("value"))
                        });
                        let stored = filter.starts_with("iCalUId eq")
                            && e["seriesMasterId"].is_null()
                            && filter.contains(&format!("'{}'", e["iCalUId"].as_str().unwrap()));
                        made || stored
                    })
                    .map(|e| self.selected(e, &query))
                    .collect();
                told(200, json!({ "value": found }))
            }
            (Verb::Get, [id]) => match held(self, id) {
                Some(event) => told(200, self.selected(&event, &query)),
                None => missing(),
            },
            (Verb::Get, [id, "instances"]) => {
                let edge = |key: &str| query[key].parse::<DateTime<Utc>>().unwrap();
                let (from, to) = (edge("startDateTime"), edge("endDateTime"));
                let mut found: Vec<Value> = self
                    .events
                    .iter()
                    .filter(|e| e["seriesMasterId"] == *id)
                    .filter(|e| at_of(&e["start"]) < to && at_of(&e["end"]) > from)
                    .map(|e| self.selected(e, &query))
                    .collect();
                found.sort_by_key(|e| at_of(&e["start"]));
                told(200, json!({ "value": found }))
            }
            (Verb::Post, []) => self.make(ask.body.as_ref().unwrap()),
            (Verb::Patch, [id]) => match self.apply(id, ask.body.as_ref().unwrap()) {
                Some(event) => told(200, self.selected(&event, &HashMap::new())),
                None => missing(),
            },
            (Verb::Delete, [id]) => self.remove(id),
            (Verb::Post, [id, "decline"]) => {
                self.remove(id);
                told(202, Value::Null)
            }
            (Verb::Post, [id, action]) => {
                let word = match *action {
                    "accept" => "accepted",
                    "tentativelyAccept" => "tentativelyAccepted",
                    other => panic!("{other}"),
                };
                self.apply(id, &json!({ "responseStatus": { "response": word } }));
                told(202, Value::Null)
            }
            _ => panic!("asked for {:?} {}", ask.method, ask.url),
        }
    }
}

/// `fields` onto `event` as Graph takes them.
fn settle(event: &mut Value, fields: &Value) {
    for (key, value) in fields.as_object().unwrap() {
        match key.as_str() {
            "start" | "end" => {
                let (node, zone) = in_utc(value);
                let all_day = fields["isAllDay"] == true;
                event[key] = if all_day { value.clone() } else { node };
                let name = if key == "start" {
                    "originalStartTimeZone"
                } else {
                    "originalEndTimeZone"
                };
                event[name] = json!(zone);
            }
            "body" => {
                let words = value["content"].as_str().unwrap();
                event["body"] = json!({
                    "contentType": "html",
                    "content": format!(
                        "<html><head>\r\n<meta http-equiv=\"Content-Type\" content=\"text/html; \
                         charset=utf-8\"></head><body>\r\n{words}\r\n</body></html>\r\n"
                    ),
                });
                event["bodyPreview"] = json!(words.replace("<br>", "\r\n"));
            }
            // Each by its name: the others stay.
            "singleValueExtendedProperties" => {
                let mut held = event[key].as_array().cloned().unwrap_or_default();
                for one in value.as_array().unwrap() {
                    held.retain(|p| p["id"] != one["id"]);
                    held.push(one.clone());
                }
                event[key] = json!(held);
            }
            _ => event[key] = value.clone(),
        }
    }
    // Outlook makes the call, and writes how to join below the description.
    if fields["isOnlineMeeting"] == true && event["onlineMeeting"].is_null() {
        event["onlineMeeting"] = json!({ "joinUrl": TEAMS_LINK });
        let page = event["body"]["content"].as_str().unwrap_or("");
        let words = page.replace("\r\n</body></html>\r\n", "");
        event["body"]["content"] = json!(format!(
            "{words}<br>\r\n____<br>\r\nJoin the meeting now\r\n</body></html>\r\n"
        ));
    }
}

const TEAMS_LINK: &str = "https://teams.microsoft.com/l/meetup-join/abc";

/// The last day a repeat may have an occurrence on, when it says one.
fn last_day(recurrence: &Value) -> Option<chrono::NaiveDate> {
    let range = &recurrence["range"];
    (range["type"] == "endDate").then(|| range["endDate"].as_str().unwrap().parse().unwrap())
}

impl Graph for Mailbox {
    async fn ask(&self, ask: &Ask) -> Result<Told> {
        let mut kept = self.0.lock().unwrap();
        kept.sent.push(ask.clone());
        if ask.method != Verb::Get {
            match kept.faults.pop_front() {
                Some(Fault::MadeThen500) => {
                    kept.answer(ask);
                    return Ok(graph_error(500, "ErrorInternalServerError"));
                }
                Some(Fault::Refuse(status, code)) => return Ok(graph_error(status, code)),
                None => {}
            }
        }
        Ok(kept.answer(ask))
    }

    async fn wait(&self, _pause: Duration) {}
}

// --- events ---

fn single(fields: Value) -> Value {
    let mut event = json!({
        "id": EVENT,
        "iCalUId": "ICAL-ONE",
        "type": "singleInstance",
        "@odata.etag": "W/\"v1\"",
        "createdDateTime": "2026-10-01T08:00:00Z",
        "lastModifiedDateTime": "2026-10-01T08:00:00Z",
        "subject": "Dentist",
        "bodyPreview": "",
        "body": { "contentType": "html", "content": "" },
        "location": { "displayName": "High Street" },
        "start": { "dateTime": "2026-10-19T08:00:00.0000000", "timeZone": "UTC" },
        "end": { "dateTime": "2026-10-19T09:00:00.0000000", "timeZone": "UTC" },
        "originalStartTimeZone": "GMT Standard Time",
        "originalEndTimeZone": "GMT Standard Time",
        "isAllDay": false,
        "isCancelled": false,
        "isOrganizer": true,
        "isOnlineMeeting": false,
        "onlineMeetingProvider": "unknown",
        "showAs": "busy",
        "sensitivity": "normal",
        "isReminderOn": true,
        "reminderMinutesBeforeStart": 15,
        "responseStatus": { "response": "organizer", "time": "0001-01-01T00:00:00Z" },
        "organizer": { "emailAddress": { "address": ME, "name": "Me" } },
        "attendees": [],
        "recurrence": null,
        "webLink": "https://outlook.office365.com/calendar/item/x",
    });
    for (key, value) in fields.as_object().unwrap() {
        event[key] = value.clone();
    }
    event
}

fn guest(address: &str) -> Value {
    json!({
        "type": "required",
        "status": { "response": "none", "time": "0001-01-01T00:00:00Z" },
        "emailAddress": { "address": address, "name": "Guest" },
    })
}

fn with_guest() -> Value {
    single(json!({ "attendees": [guest("sam@example.com")] }))
}

/// Someone else's event, the user invited.
fn invitation() -> Value {
    single(json!({
        "isOrganizer": false,
        "organizer": { "emailAddress": { "address": "sam@example.com", "name": "Sam" } },
        "attendees": [guest(ME), guest("kim@example.com")],
        "responseStatus": { "response": "notResponded", "time": "0001-01-01T00:00:00Z" },
    }))
}

/// Every Monday at 09:00 in London from 12 October, three times in the window.
fn weekly() -> Vec<Value> {
    let master = single(json!({
        "id": SERIES,
        "iCalUId": "ICAL-SERIES",
        "type": "seriesMaster",
        "subject": "Stand-up",
        "start": { "dateTime": "2026-10-12T08:00:00.0000000", "timeZone": "UTC" },
        "end": { "dateTime": "2026-10-12T08:30:00.0000000", "timeZone": "UTC" },
        "recurrence": {
            "pattern": {
                "type": "weekly", "interval": 1, "month": 0, "dayOfMonth": 0,
                "daysOfWeek": ["monday"], "firstDayOfWeek": "monday", "index": "first"
            },
            "range": {
                "type": "noEnd", "startDate": "2026-10-12", "endDate": "0001-01-01",
                "recurrenceTimeZone": "GMT Standard Time", "numberOfOccurrences": 0
            }
        },
    }));
    let mut all: Vec<Value> = (0..3).map(|week| occurrence_of(&master, week)).collect();
    all.push(master);
    all
}

fn occurrence_id(master: &str, week: i64) -> String {
    format!("{master}/o{week}")
}

fn occurrence_of(master: &Value, week: i64) -> Value {
    let zone = Tz::Europe__London;
    let mut event = master.clone();
    let id = master["id"].as_str().unwrap();
    // The same clock time each week, the clocks going back on the 25th.
    let moved = |node: &Value| {
        let local = at_of(node).with_timezone(&zone).naive_local() + chrono::Duration::weeks(week);
        zone.from_local_datetime(&local)
            .unwrap()
            .with_timezone(&Utc)
    };
    for key in ["start", "end"] {
        let at = moved(&master[key]);
        event[key] = json!({
            "dateTime": format!("{}.0000000", at.format("%Y-%m-%dT%H:%M:%S")),
            "timeZone": "UTC",
        });
    }
    let place = moved(&master["start"]).to_rfc3339_opts(SecondsFormat::Secs, true);
    event["id"] = json!(occurrence_id(id, week));
    // An occurrence of a series PM made has the series' name with its own day in it (`series_uid`).
    let name = master["iCalUId"].as_str().unwrap();
    event["iCalUId"] = match name.strip_prefix(OUTLOOK_NAME) {
        Some(rest) => json!(format!(
            "{OUTLOOK_NAME}07EA0A{:02X}{}",
            week + 1,
            &rest[8..]
        )),
        None => json!(format!("{name}-{week}")),
    };
    event["type"] = json!("occurrence");
    event["seriesMasterId"] = json!(id);
    event["originalStart"] = json!(place);
    event["recurrence"] = Value::Null;
    event
}

/// How the names Outlook makes begin, and one of them: `day` is an occurrence's, zeros anywhere else.
const OUTLOOK_NAME: &str = "040000008200E00074C5B7101A82E008";

fn outlook_name(day: &str, n: usize) -> String {
    format!("{OUTLOOK_NAME}{day}{n:048X}")
}

// --- the app around it ---

/// The mirror's row for a Graph event, as a sync makes it.
fn synced_row(raw: &Value) -> Option<CalendarEvent> {
    outlook_calendar::parse_translated("cal", &json!({ "event": raw, "me": ME }))
}

fn host_with(mailbox: &Mailbox) -> Arc<TestHost> {
    let host = TestHost::holding(&[]);
    let rows: Vec<CalendarEvent> = mailbox
        .0
        .lock()
        .unwrap()
        .events
        .iter()
        .filter_map(synced_row)
        .collect();
    host.with_conn(|conn| calendar::replace_events(conn, "cal", &rows, true).map(|_| ()))
        .unwrap();
    host
}

fn on(event: &str) -> Target {
    Target {
        row_id: format!("cal:{event}"),
        calendar_id: "cal".into(),
        remote_calendar: CAL.into(),
        remote_event: event.into(),
        email: ME.into(),
        token_key: "key".into(),
        service: Service::Outlook {
            here: Tz::Europe__London,
        },
        facts: CalendarFacts {
            access_role: Some("owner".into()),
            conference_types: vec!["teamsForBusiness".into()],
            ..Default::default()
        },
    }
}

/// The event opened in the editor: its session and what the editor was told.
async fn opened(
    mailbox: &Mailbox,
    host: &TestHost,
    event: &str,
) -> (String, EditSession, EditLoad) {
    let wire = mailbox.wire();
    let fresh = match get(&wire, CAL, event).await {
        Fetched::Event(fresh) => fresh,
        _ => panic!("no event"),
    };
    let load = open_editor(
        &wire,
        host.edit(),
        on(event),
        fresh,
        EditingStatus::On,
        Some(Tz::Europe__London),
    )
    .await
    .unwrap();
    let EditLoad::Ready { session, .. } = &load else {
        panic!("{load:?}")
    };
    let open = open_session(host.edit(), session).unwrap().unwrap();
    (session.clone(), open, load)
}

fn send() -> GuestAnswer {
    GuestAnswer {
        notify: Some(Notify::All),
        asked: None,
    }
}

async fn save(
    mailbox: &Mailbox,
    host: &TestHost,
    event: &str,
    draft: EventPatchDraft,
    answer: &GuestAnswer,
) -> WriteOutcome {
    let (session, open, _) = opened(mailbox, host, event).await;
    let draft = normalised(draft, &open);
    let wire = mailbox.wire();
    save_event(
        &wire,
        host,
        &session,
        &open,
        &draft,
        EditingStatus::On,
        answer,
    )
    .await
}

fn titled(title: &str) -> EventPatchDraft {
    EventPatchDraft {
        summary: Some(title.into()),
        ..Default::default()
    }
}

fn at(day: &str, from: &str, to: &str, zone: &str) -> TimeDraft {
    TimeDraft::Timed {
        start_date: day.into(),
        start_time: from.into(),
        start_zone: zone.into(),
        end_date: day.into(),
        end_time: to.into(),
        end_zone: zone.into(),
    }
}

/// Whether the mirror's row is what a sync would make of the event now.
fn as_synced(mailbox: &Mailbox, host: &TestHost, event: &str) {
    let row = synced_row(&mailbox.event(event).unwrap()).unwrap();
    assert_eq!(host.row(event), row);
}

fn asks(outcome: &WriteOutcome) -> GuestNotice {
    match outcome {
        WriteOutcome::NeedsChoice {
            guests: Some(guests),
            ..
        } => guests.clone(),
        other => panic!("not asked: {other:?}"),
    }
}

// --- one event ---

#[tokio::test]
async fn a_save_sends_only_what_changed_on_the_version_it_read() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    let draft = EventPatchDraft {
        summary: Some("Dentist, 2nd floor".into()),
        description: Some("Bring the <b>form</b>".into()),
        time: Some(at("2026-10-20", "10:00", "11:00", "Europe/London")),
        show_as: Some(ShowAs::Free),
        ..Default::default()
    };
    let outcome = save(&mailbox, &host, EVENT, draft, &GuestAnswer::default()).await;
    assert!(
        matches!(&outcome, WriteOutcome::Saved { warnings, undo: Some(_), .. } if warnings.is_empty()),
        "{outcome:?}"
    );
    let writes = mailbox.writes();
    assert_eq!(writes.len(), 1);
    let (verb, _, body) = &writes[0];
    assert_eq!(*verb, Verb::Patch);
    let mut keys: Vec<&str> = body
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        ["body", "end", "isAllDay", "showAs", "start", "subject"]
    );
    assert_eq!(
        body["start"],
        json!({ "dateTime": "2026-10-20T10:00:00", "timeZone": "GMT Standard Time" })
    );
    let sent = mailbox.0.lock().unwrap().sent.clone();
    let patch = sent.iter().find(|a| a.method == Verb::Patch).unwrap();
    assert_eq!(patch.if_match.as_deref(), Some("W/\"v1\""));
    as_synced(&mailbox, &host, EVENT);
    assert_eq!(host.row(EVENT).summary, "Dentist, 2nd floor");
}

/// A time picked in a zone Outlook has no name for is saved in the one it keeps, and reads as saved.
#[tokio::test]
async fn a_zone_outlook_renames_still_reads_as_saved() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    let draft = EventPatchDraft {
        time: Some(at("2026-10-20", "10:00", "11:00", "Europe/Vienna")),
        ..Default::default()
    };
    let outcome = save(&mailbox, &host, EVENT, draft, &GuestAnswer::default()).await;
    assert!(matches!(outcome, WriteOutcome::Saved { .. }), "{outcome:?}");
    let writes = mailbox.writes();
    assert_eq!(writes[0].2["start"]["timeZone"], "W. Europe Standard Time");
    assert_eq!(host.row(EVENT).start, "2026-10-20T08:00:00Z");
}

#[tokio::test]
async fn a_change_made_in_outlook_meanwhile_is_never_overwritten() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    let (session, open, _) = opened(&mailbox, &host, EVENT).await;
    mailbox.meanwhile(EVENT, json!({ "subject": "Moved to Tuesday" }));
    let wire = mailbox.wire();
    let answer = GuestAnswer::default();
    let on = EditingStatus::On;
    let same = save_event(&wire, &*host, &session, &open, &titled("Mine"), on, &answer).await;
    assert_eq!(
        same,
        WriteOutcome::Conflict {
            fields: vec!["summary".into()]
        }
    );
    assert!(mailbox.writes().is_empty());
    // Another field goes beside it, on the new version.
    let place = EventPatchDraft {
        location: Some("Low Street".into()),
        ..Default::default()
    };
    let other = save_event(&wire, &*host, &session, &open, &place, on, &answer).await;
    assert!(matches!(other, WriteOutcome::Saved { .. }), "{other:?}");
    let held = mailbox.event(EVENT).unwrap();
    assert_eq!(held["subject"], "Moved to Tuesday");
    assert_eq!(held["location"]["displayName"], "Low Street");
}

/// Graph documents no `If-Match` for events: a change planned on another version stops here.
#[tokio::test]
async fn a_change_on_an_old_version_is_a_conflict_before_it_is_sent() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let wire = mailbox.wire();
    for plan in [
        plan::patch_event(
            CAL,
            EVENT,
            "W/\"v0\"",
            json!({ "summary": "x" }),
            Notify::All,
            plan::VersionFlags::default(),
        ),
        plan::delete_event(CAL, EVENT, "W/\"v0\"", Notify::All),
    ] {
        let reply = wire.send(&plan).await.ok().unwrap();
        assert_eq!(reply.verdict, Verdict::Conflict);
    }
    assert!(mailbox.writes().is_empty());
}

#[tokio::test]
async fn any_change_to_an_event_with_guests_asks_first() {
    for draft in [
        titled("Lunch"),
        // Google never emails about these; what Outlook does isn't documented.
        EventPatchDraft {
            show_as: Some(ShowAs::Free),
            ..Default::default()
        },
    ] {
        let mailbox = Mailbox::holding(vec![with_guest()]);
        let host = host_with(&mailbox);
        let asked = save(
            &mailbox,
            &host,
            EVENT,
            draft.clone(),
            &GuestAnswer::default(),
        )
        .await;
        let guests = asks(&asked);
        assert!(mailbox.writes().is_empty());
        let answer = GuestAnswer {
            notify: Some(Notify::All),
            asked: Some(guests),
        };
        let saved = save(&mailbox, &host, EVENT, draft, &answer).await;
        assert!(matches!(saved, WriteOutcome::Saved { .. }), "{saved:?}");
        assert_eq!(mailbox.writes().len(), 1);
    }
}

/// "Don't send" is no answer Outlook can keep: it is asked again, and the sender refuses it too.
#[tokio::test]
async fn guests_are_never_emailed_against_the_users_word() {
    let service = on(EVENT).service;
    assert_eq!(service.answer(Some(Notify::None)), None);
    assert_eq!(service.answer(Some(Notify::All)), Some(Notify::All));
    assert_eq!(
        Service::Google.answer(Some(Notify::None)),
        Some(Notify::None)
    );

    let mailbox = Mailbox::holding(vec![with_guest()]);
    let wire = mailbox.wire();
    let flags = plan::VersionFlags::default();
    let guests = json!([{ "email": "sam@example.com" }]);
    let when = json!({ "dateTime": "2026-10-19T09:00:00+01:00", "timeZone": "Europe/London" });
    let new = json!({ "summary": "x", "start": when, "end": when, "attendees": guests });
    for plan in [
        plan::patch_event(
            CAL,
            EVENT,
            "W/\"v1\"",
            json!({ "summary": "x" }),
            Notify::None,
            flags,
        ),
        plan::delete_event(CAL, EVENT, "W/\"v1\"", Notify::None),
        plan::insert_event(CAL, &plan::client_event_id(), new, Notify::None, flags),
    ] {
        let reply = wire.send(&plan).await.ok().unwrap();
        assert!(matches!(reply.verdict, Verdict::HeldBack(_)));
    }
    assert!(mailbox.writes().is_empty());
}

#[tokio::test]
async fn a_guest_list_change_keeps_everyone_elses_entry_as_outlook_has_it() {
    let mut sam = guest("sam@example.com");
    sam["status"] = json!({ "response": "accepted", "time": "2026-10-02T00:00:00Z" });
    let mailbox = Mailbox::holding(vec![single(json!({ "attendees": [sam.clone()] }))]);
    let host = host_with(&mailbox);
    let draft = EventPatchDraft {
        guests: Some(vec![GuestOp {
            email: "kim@example.com".into(),
            to: GuestState::Required,
        }]),
        ..Default::default()
    };
    let asked = save(
        &mailbox,
        &host,
        EVENT,
        draft.clone(),
        &GuestAnswer::default(),
    )
    .await;
    let answer = GuestAnswer {
        notify: Some(Notify::All),
        asked: Some(asks(&asked)),
    };
    let saved = save(&mailbox, &host, EVENT, draft, &answer).await;
    assert!(matches!(saved, WriteOutcome::Saved { .. }), "{saved:?}");
    let list = mailbox.writes()[0].2["attendees"].clone();
    assert_eq!(list[0], sam);
    assert_eq!(list[1]["emailAddress"]["address"], "kim@example.com");
    assert_eq!(list.as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_drag_moves_it_and_undo_puts_it_back() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    let row = host.row(EVENT);
    let request = MoveRequest {
        event_id: row.id.clone(),
        seen: SeenTimes {
            start: row.start.clone(),
            end: row.end.clone(),
            all_day: false,
        },
        to: MoveTo::Timed {
            start_date: "2026-10-21".into(),
            start_time: "14:00".into(),
            end_date: "2026-10-21".into(),
            end_time: "15:00".into(),
        },
        device_zone: Some("Europe/London".into()),
    };
    let (wire, answer) = (mailbox.wire(), GuestAnswer::default());
    let moved = move_event(
        &wire,
        &*host,
        &on(EVENT),
        &request,
        EditingStatus::On,
        &answer,
    )
    .await;
    let WriteOutcome::Saved {
        undo: Some(undo), ..
    } = moved
    else {
        panic!("{moved:?}")
    };
    assert_eq!(host.row(EVENT).start, "2026-10-21T13:00:00Z");
    let undone = undo_change(&mailbox.wire(), &*host, &undo.undo_token).await;
    assert!(matches!(undone, WriteOutcome::Saved { .. }), "{undone:?}");
    assert_eq!(host.row(EVENT).start, row.start);
    as_synced(&mailbox, &host, EVENT);
}

/// A server error that may have hidden a save is looked into, never sent twice.
#[tokio::test]
async fn a_save_outlook_made_before_failing_is_found() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    mailbox.fail(Fault::MadeThen500);
    let saved = save(
        &mailbox,
        &host,
        EVENT,
        titled("Kept"),
        &GuestAnswer::default(),
    )
    .await;
    assert!(matches!(saved, WriteOutcome::Saved { .. }), "{saved:?}");
    assert_eq!(mailbox.writes().len(), 1);
    assert_eq!(host.row(EVENT).summary, "Kept");
}

#[tokio::test]
async fn graphs_refusals_say_what_they_mean() {
    for (status, code, want) in [
        (403, "ErrorAccessDenied", Verdict::ReadOnly),
        (404, "ErrorItemNotFound", Verdict::Gone),
        (409, "ErrorIrresolvableConflict", Verdict::Conflict),
        (412, "ErrorIrresolvableConflict", Verdict::Conflict),
        (429, "ApplicationThrottled", Verdict::RateLimited),
        (
            400,
            "ErrorInvalidRequest",
            Verdict::BadRequest("No.".into()),
        ),
        (503, "ServiceUnavailable", Verdict::ServerError),
    ] {
        let mailbox = Mailbox::holding(vec![single(json!({}))]);
        mailbox.fail(Fault::Refuse(status, code));
        let body = json!({ "summary": "x" });
        let flags = plan::VersionFlags::default();
        let request = plan::patch_event(CAL, EVENT, "W/\"v1\"", body, Notify::None, flags);
        let reply = mailbox.wire().send(&request).await.ok().unwrap();
        assert_eq!(reply.verdict, want, "{status} {code}");
        assert_eq!(reply.maybe_applied, want == Verdict::ServerError);
        // Never sent again by itself: no `If-Match` is documented to make a second copy harmless.
        assert_eq!(mailbox.writes().len(), 1);
    }
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    mailbox.fail(Fault::Refuse(400, "ErrorOccurrenceCrossingBoundary"));
    let refused = save(&mailbox, &host, EVENT, titled("x"), &GuestAnswer::default()).await;
    let WriteOutcome::Failed { message } = refused else {
        panic!("{refused:?}")
    };
    assert!(
        message.starts_with("An occurrence can't be moved"),
        "{message}"
    );
}

#[tokio::test]
async fn what_outlook_cannot_hold_is_refused_in_plain_words() {
    let two = RemindersDraft {
        use_default: false,
        overrides: vec![
            crate::calendar::Reminder {
                method: "popup".into(),
                minutes: 10,
            },
            crate::calendar::Reminder {
                method: "popup".into(),
                minutes: 60,
            },
        ],
    };
    for draft in [
        EventPatchDraft {
            reminders: Some(two),
            ..Default::default()
        },
        EventPatchDraft {
            visibility: Some(Visibility::Public),
            ..Default::default()
        },
        EventPatchDraft {
            guests_can_modify: Some(true),
            ..Default::default()
        },
    ] {
        let mailbox = Mailbox::holding(vec![single(json!({}))]);
        let host = host_with(&mailbox);
        let refused = save(&mailbox, &host, EVENT, draft, &send()).await;
        let WriteOutcome::Failed { message } = service::Service::say(on(EVENT).service, refused)
        else {
            panic!("not refused")
        };
        assert!(message.starts_with("Outlook "), "{message}");
        assert!(mailbox.writes().is_empty());
    }
}

/// An online meeting's joining details live in its description, so PM offers no change to it, and a
/// change that got past the editor is stopped too.
#[tokio::test]
async fn an_online_meetings_description_is_left_alone() {
    let meeting = single(json!({
        "isOnlineMeeting": true,
        "onlineMeetingProvider": "teamsForBusiness",
        "onlineMeeting": { "joinUrl": "https://teams.microsoft.com/l/meetup-join/x" },
        "body": { "contentType": "html", "content": "<div>Join</div><table></table>" },
    }));
    let mailbox = Mailbox::holding(vec![meeting]);
    let host = host_with(&mailbox);
    let (.., load) = opened(&mailbox, &host, EVENT).await;
    let EditLoad::Ready { permissions, .. } = load else {
        panic!()
    };
    assert!(permissions.summary && permissions.time && !permissions.description);
    assert!(!permissions.clone().replacing_formatting().description);
    let draft = EventPatchDraft {
        description: Some("Mine".into()),
        replace_formatting: true,
        ..Default::default()
    };
    let refused = save(&mailbox, &host, EVENT, draft, &GuestAnswer::default()).await;
    assert_eq!(
        refused,
        WriteOutcome::ReadOnly {
            reason: ReadOnlyReason::MeetingText
        }
    );
    let body = json!({ "description": "Mine" });
    let flags = plan::VersionFlags::default();
    let request = plan::patch_event(CAL, EVENT, "W/\"v1\"", body, Notify::None, flags);
    let reply = mailbox.wire().send(&request).await.ok().unwrap();
    assert!(matches!(reply.verdict, Verdict::HeldBack(_)));
    // The rest of the event changes as any other.
    let saved = save(
        &mailbox,
        &host,
        EVENT,
        titled("Call"),
        &GuestAnswer::default(),
    )
    .await;
    assert!(matches!(saved, WriteOutcome::Saved { .. }), "{saved:?}");
}

// --- Teams calls ---

#[tokio::test]
async fn a_teams_call_is_added_and_never_taken_off() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    let (.., load) = opened(&mailbox, &host, EVENT).await;
    let EditLoad::Ready { permissions, .. } = load else {
        panic!()
    };
    assert!(permissions.meet);
    let draft = EventPatchDraft {
        meet: Some(MeetChange::Add),
        description: Some("Agenda".into()),
        ..Default::default()
    };
    let outcome = save(&mailbox, &host, EVENT, draft, &GuestAnswer::default()).await;
    assert!(
        matches!(&outcome, WriteOutcome::Saved { warnings, .. } if warnings.is_empty()),
        "{outcome:?}"
    );
    let body = mailbox.writes()[0].2.clone();
    assert_eq!(body["isOnlineMeeting"], true);
    assert_eq!(body["onlineMeetingProvider"], "teamsForBusiness");
    as_synced(&mailbox, &host, EVENT);
    assert_eq!(host.row(EVENT).conference_url.as_deref(), Some(TEAMS_LINK));

    let (.., load) = opened(&mailbox, &host, EVENT).await;
    let EditLoad::Ready {
        permissions, event, ..
    } = load
    else {
        panic!()
    };
    let call = event.call.unwrap();
    assert_eq!(
        (call.kind, call.name.as_str(), call.state),
        (CallKind::Other, "Microsoft Teams", CallState::Ready)
    );
    assert!(!permissions.meet && !permissions.description);
    let draft = EventPatchDraft {
        meet: Some(MeetChange::Remove),
        ..Default::default()
    };
    assert_eq!(
        save(&mailbox, &host, EVENT, draft, &GuestAnswer::default()).await,
        WriteOutcome::ReadOnly {
            reason: ReadOnlyReason::OtherCall
        }
    );
}

#[tokio::test]
async fn a_new_event_gets_a_teams_call() {
    let mailbox = Mailbox::default();
    let host = host_with(&mailbox);
    let mut draft = new_event("Lunch");
    draft.meet = true;
    let made = create(&mailbox, &host, draft, None, &GuestAnswer::default()).await;
    assert_eq!(made, saved());
    assert_eq!(mailbox.writes()[0].2["isOnlineMeeting"], true);
    let row = host.row("AAMkNew/0+C==");
    assert_eq!(row.conference_url.as_deref(), Some(TEAMS_LINK));
}

/// The new part would say how to join a call it hasn't got.
#[tokio::test]
async fn a_series_with_a_teams_call_is_not_cut_in_two_by_a_change() {
    let mut events = weekly();
    for event in &mut events {
        settle(
            event,
            &json!({ "isOnlineMeeting": true, "onlineMeetingProvider": "teamsForBusiness" }),
        );
    }
    let mailbox = Mailbox::holding(events);
    let host = host_with(&mailbox);
    let (_, following, _) = rows_for(&mailbox, &host, &second(), titled("Sync")).await;
    assert_eq!(
        refused(&following),
        SeriesRefusal::MeetingOnOutlook.to_string()
    );
}

// --- categories ---

fn in_categories(names: &[&str]) -> EventPatchDraft {
    EventPatchDraft {
        colour: Some(ColourDraft::Categories {
            names: names.iter().map(|n| n.to_string()).collect(),
        }),
        ..Default::default()
    }
}

#[tokio::test]
async fn an_events_categories_are_changed_whole() {
    let mailbox = Mailbox::holding(vec![single(json!({ "categories": ["Garden", "Work"] }))]);
    let host = host_with(&mailbox);
    let (.., load) = opened(&mailbox, &host, EVENT).await;
    let EditLoad::Ready {
        permissions, event, ..
    } = load
    else {
        panic!()
    };
    assert!(permissions.colour);
    assert_eq!(event.categories, ["Garden", "Work"]);

    let none = GuestAnswer::default();
    let same = save(
        &mailbox,
        &host,
        EVENT,
        in_categories(&["Work", "Garden"]),
        &none,
    )
    .await;
    assert!(mailbox.writes().is_empty(), "{same:?}");
    let more = in_categories(&["Garden", "Work", "A, \"B\""]);
    let outcome = save(&mailbox, &host, EVENT, more, &none).await;
    assert!(matches!(outcome, WriteOutcome::Saved { .. }), "{outcome:?}");
    let writes = mailbox.writes();
    assert_eq!(
        writes[0].2,
        json!({ "categories": ["Garden", "Work", "A, \"B\""] })
    );
    as_synced(&mailbox, &host, EVENT);

    let off = EventPatchDraft {
        colour: Some(ColourDraft::Calendar),
        ..Default::default()
    };
    let outcome = save(&mailbox, &host, EVENT, off, &none).await;
    assert!(matches!(outcome, WriteOutcome::Saved { .. }), "{outcome:?}");
    assert_eq!(mailbox.writes()[1].2, json!({ "categories": [] }));
    assert_eq!(host.row(EVENT).event_label_id, None);
}

/// Google's colours are numbers, which would become a category's name.
#[tokio::test]
async fn an_outlook_event_takes_none_of_googles_colours() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    let draft = EventPatchDraft {
        colour: Some(ColourDraft::Colour { id: "5".into() }),
        ..Default::default()
    };
    let outcome = save(&mailbox, &host, EVENT, draft, &GuestAnswer::default()).await;
    assert!(
        matches!(outcome, WriteOutcome::Failed { .. }),
        "{outcome:?}"
    );
    let mut new = new_event("Lunch");
    new.colour = Some(ColourDraft::Colour { id: "5".into() });
    create(&mailbox, &host, new, None, &GuestAnswer::default()).await;
    assert!(mailbox.writes().is_empty());
}

// --- a new event ---

fn new_event(title: &str) -> NewEventDraft {
    serde_json::from_value(json!({
        "summary": title,
        "description": "One<br>two",
        "time": {
            "kind": "timed",
            "start_date": "2026-10-19", "start_time": "09:00", "start_zone": "Europe/London",
            "end_date": "2026-10-19", "end_time": "10:00", "end_zone": "Europe/London",
        },
    }))
    .unwrap()
}

fn new_on() -> CalendarTarget {
    let at = on("x");
    CalendarTarget {
        calendar_id: at.calendar_id,
        remote_calendar: at.remote_calendar,
        email: at.email,
        token_key: at.token_key,
        service: at.service,
        facts: at.facts,
        selected: true,
        name: "Calendar".into(),
    }
}

async fn create(
    mailbox: &Mailbox,
    host: &TestHost,
    draft: NewEventDraft,
    retry: Option<&str>,
    answer: &GuestAnswer,
) -> WriteOutcome {
    let target = new_on();
    let ctx = CreateWrite {
        wire: &mailbox.wire(),
        host,
        target: &target,
        editing: EditingStatus::On,
        new_id: plan::client_event_id,
        new_ref: new_create_ref,
        new_request: new_meet_request,
        made: Default::default(),
    };
    let outcome = create_event(&ctx, draft, retry, answer).await;
    names_its_row(host, &outcome, ctx.made.get());
    outcome
}

#[tokio::test]
async fn a_new_event_is_made_once_and_shows_as_a_sync_would() {
    let mailbox = Mailbox::default();
    let host = host_with(&mailbox);
    let made = create(
        &mailbox,
        &host,
        new_event("Lunch"),
        None,
        &GuestAnswer::default(),
    )
    .await;
    assert_eq!(made, saved());
    let id = "AAMkNew/0+C==";
    as_synced(&mailbox, &host, id);
    assert_eq!(host.row(id).summary, "Lunch");
    let body = mailbox.writes()[0].2.clone();
    let mine = body["transactionId"].as_str().unwrap();
    assert_eq!(mine.len(), 32);
    assert_eq!(body["singleValueExtendedProperties"][0]["value"], mine);
}

/// The answer never came: the event is found by the id PM put on it, and nothing is sent twice.
#[tokio::test]
async fn a_new_event_whose_answer_was_lost_is_found_by_pms_id() {
    let mailbox = Mailbox::default();
    let host = host_with(&mailbox);
    mailbox.fail(Fault::MadeThen500);
    let made = create(
        &mailbox,
        &host,
        new_event("Lunch"),
        None,
        &GuestAnswer::default(),
    )
    .await;
    assert_eq!(made, saved());
    assert_eq!(mailbox.count(), 1);
    assert_eq!(host.row("AAMkNew/0+C==").summary, "Lunch");
}

#[tokio::test]
async fn a_new_events_guests_are_asked_about() {
    let mailbox = Mailbox::default();
    let host = host_with(&mailbox);
    let mut draft = new_event("Lunch");
    draft.guests = vec![crate::calendar_write::dto::NewGuest {
        email: "sam@example.com".into(),
        optional: true,
    }];
    let asked = create(
        &mailbox,
        &host,
        draft.clone(),
        None,
        &GuestAnswer::default(),
    )
    .await;
    let answer = GuestAnswer {
        notify: Some(Notify::All),
        asked: Some(asks(&asked)),
    };
    assert!(mailbox.writes().is_empty());
    assert_eq!(create(&mailbox, &host, draft, None, &answer).await, saved());
    let list = mailbox.writes()[0].2["attendees"].clone();
    assert_eq!(list[0]["type"], "optional");
}

#[tokio::test]
async fn a_new_repeating_event_lands_its_occurrences() {
    let mailbox = Mailbox::default();
    let host = host_with(&mailbox);
    let mut draft = new_event("Stand-up");
    draft.recurrence = Some(
        serde_json::from_value(json!({
            "pattern": { "kind": "weekly", "days": ["mon"] }, "interval": 1, "ends": { "kind": "never" }
        }))
        .unwrap(),
    );
    let made = create(&mailbox, &host, draft, None, &GuestAnswer::default()).await;
    assert_eq!(made, saved());
    let body = mailbox.writes()[0].2.clone();
    assert_eq!(
        body["recurrence"]["pattern"]["daysOfWeek"],
        json!(["monday"])
    );
    let series = "AAMkNew/0+C==";
    for week in 0..3 {
        as_synced(&mailbox, &host, &occurrence_id(series, week));
    }
}

// --- deleting ---

/// Everything that waits, sent to Outlook a few minutes after it was made without a connection.
async fn sent_later(mailbox: &Mailbox, host: &TestHost) {
    for w in host.with_conn(waiting::kept::all).unwrap() {
        let event = w.event_id.strip_prefix("cal:").unwrap().to_string();
        let to = waiting::To {
            wire: &mailbox.wire(),
            host,
            target: &on(&event),
            calendar: &new_on(),
            editing: EditingStatus::On,
            now: Utc::now() + chrono::Duration::minutes(5),
        };
        let came = waiting::deliver(&to, w).await.unwrap();
        assert_eq!(came, waiting::Came::Done);
    }
    assert!(host.with_conn(waiting::kept::all).unwrap().is_empty());
}

/// Without a connection (#1723) a change, a new event and a delete are kept, and each reaches Outlook
/// once, as the person made it.
#[tokio::test]
async fn changes_made_offline_reach_outlook_once() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    // Outlook's own calendar, where the other tests' host has one of Google's.
    host.with_conn(|conn| {
        let source = format!("outlook:{ME}");
        calendar::upsert_source(conn, &source, "microsoft", Some(ME), ME)?;
        let named = "UPDATE calendars SET source_id = ?1, provider = 'microsoft' WHERE id = 'cal'";
        conn.execute(named, [source])?;
        Ok(())
    })
    .unwrap();
    let load = host
        .with_conn(|conn| {
            waiting::open_from_row(conn, &host.edit, &on(EVENT), Some(Tz::Europe__London))
        })
        .unwrap();
    let Some(EditLoad::Ready {
        session,
        permissions,
        ..
    }) = load
    else {
        panic!("it opens on PM's own copy")
    };
    // PM's copy holds only the start of Outlook's description.
    assert!(permissions.summary && permissions.time && !permissions.description);
    let open = open_session(&host.edit, &session).unwrap().unwrap();
    let draft = EventPatchDraft {
        summary: Some("Dentist, 2nd floor".into()),
        time: Some(at("2026-10-20", "10:00", "11:00", "Europe/London")),
        ..Default::default()
    };
    let kept = waiting::keep_edit(&*host, &open, &draft, Utc::now()).unwrap();
    assert!(matches!(kept, Some(WriteOutcome::Kept { .. })), "{kept:?}");
    assert_eq!(host.row(EVENT).summary, "Dentist, 2nd floor");
    sent_later(&mailbox, &host).await;
    let writes = mailbox.writes();
    assert_eq!(writes.len(), 1);
    let mut keys: Vec<&String> = writes[0].2.as_object().unwrap().keys().collect();
    keys.sort_unstable();
    assert_eq!(keys, ["end", "isAllDay", "start", "subject"]);
    as_synced(&mailbox, &host, EVENT);

    let id = plan::client_event_id();
    let body = patch::insert_body(&new_event("Lunch")).unwrap();
    waiting::keep_new(&*host, "cal", &id, body, false, Utc::now()).unwrap();
    assert_eq!(host.row(&id).summary, "Lunch");
    sent_later(&mailbox, &host).await;
    assert_eq!(mailbox.count(), 2);
    // The row goes by Outlook's own id now, and the one that waited is gone.
    as_synced(&mailbox, &host, "AAMkNew/1+C==");
    let waited = |conn: &Connection| calendar::event_by_id(conn, &format!("cal:{id}"));
    assert!(host.with_conn(waited).unwrap().is_none());

    let now = Utc::now();
    let kept = waiting::keep_delete(&*host, &on(EVENT).row_id, &seen(&host, EVENT), now).unwrap();
    assert!(matches!(kept, Some(WriteOutcome::Kept { .. })), "{kept:?}");
    sent_later(&mailbox, &host).await;
    assert_eq!(mailbox.count(), 1);
}

fn seen(host: &TestHost, event: &str) -> SeenSummary {
    let row = host.row(event);
    SeenSummary {
        summary: row.summary,
        start: row.start,
        end: row.end,
        all_day: row.all_day,
        location: row.location,
        removal: !row.organizer_self,
    }
}

#[tokio::test]
async fn your_own_event_is_deleted_and_someone_elses_is_declined() {
    let mailbox = Mailbox::holding(vec![single(json!({}))]);
    let host = host_with(&mailbox);
    let (target, answer) = (on(EVENT), GuestAnswer::default());
    let wire = mailbox.wire();
    let gone = send_delete(&wire, &*host, &target, &seen(&host, EVENT), &answer).await;
    assert_eq!(gone, saved());
    let writes = mailbox.writes();
    assert_eq!(
        writes.iter().map(|w| w.0).collect::<Vec<_>>(),
        [Verb::Delete]
    );
    assert!(host
        .with_conn(|conn| calendar::event_by_id(conn, &target.row_id))
        .unwrap()
        .is_none());

    let mailbox = Mailbox::holding(vec![invitation()]);
    let host = host_with(&mailbox);
    let wire = mailbox.wire();
    let gone = send_delete(&wire, &*host, &target, &seen(&host, EVENT), &answer).await;
    assert_eq!(gone, saved());
    let writes = mailbox.writes();
    assert_eq!(writes[0].1, "decline");
    assert_eq!(writes[0].2, json!({ "comment": "", "sendResponse": true }));
    assert_eq!(mailbox.count(), 0);
}

// --- replying ---

async fn answer(
    mailbox: &Mailbox,
    host: &TestHost,
    response: Rsvp,
    note: Option<&str>,
) -> WriteOutcome {
    let choice = ReplyChoice {
        response,
        note,
        scope: None,
    };
    let wire = mailbox.wire();
    reply(&wire, host, &on(EVENT), None, choice, EditingStatus::On).await
}

#[tokio::test]
async fn a_reply_goes_as_outlooks_own_and_a_decline_takes_the_event_away() {
    let mailbox = Mailbox::holding(vec![invitation()]);
    let host = host_with(&mailbox);
    let yes = answer(&mailbox, &host, Rsvp::Yes, Some("See you there")).await;
    assert_eq!(yes, saved());
    let writes = mailbox.writes();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0].1, "accept");
    assert_eq!(
        writes[0].2,
        json!({ "comment": "See you there", "sendResponse": true })
    );
    as_synced(&mailbox, &host, EVENT);

    let no = answer(&mailbox, &host, Rsvp::No, None).await;
    assert_eq!(no, saved());
    assert_eq!(mailbox.writes().last().unwrap().1, "decline");
    assert!(host
        .with_conn(|conn| calendar::event_by_id(conn, &format!("cal:{EVENT}")))
        .unwrap()
        .is_none());
}

/// Your own event has no reply to give in Outlook, though Google's has.
#[tokio::test]
async fn an_organiser_has_no_reply_to_give() {
    let mailbox = Mailbox::holding(vec![with_guest()]);
    let host = host_with(&mailbox);
    assert_eq!(
        answer(&mailbox, &host, Rsvp::Yes, None).await,
        WriteOutcome::ReadOnly {
            reason: ReadOnlyReason::NotInvited
        }
    );
    let (.., load) = opened(&mailbox, &host, EVENT).await;
    assert!(matches!(load, EditLoad::Ready { permissions, .. } if !permissions.respond));
}

#[tokio::test]
async fn an_invitation_opens_only_what_is_the_users_own() {
    let mailbox = Mailbox::holding(vec![invitation()]);
    let host = host_with(&mailbox);
    let (.., load) = opened(&mailbox, &host, EVENT).await;
    let EditLoad::Ready { permissions: p, .. } = load else {
        panic!()
    };
    // Their own copy's categories are theirs too.
    assert!(p.show_as && p.reminders && p.colour && p.delete && p.respond);
    assert!(!(p.summary || p.time || p.repeat || p.guests || p.location || p.description));
    assert!(!(p.meet || p.calendar));
}

// --- repeating events ---

fn first() -> String {
    occurrence_id(SERIES, 0)
}

fn second() -> String {
    occurrence_id(SERIES, 1)
}

async fn rows_for(
    mailbox: &Mailbox,
    host: &TestHost,
    event: &str,
    draft: EventPatchDraft,
) -> (ScopeRow, ScopeRow, ScopeRow) {
    let (session, open, _) = opened(mailbox, host, event).await;
    let request = ChoiceRequest::Edit {
        session,
        draft: Box::new(normalised(draft, &open)),
    };
    let mirror = host.mirror("cal").unwrap();
    let offered = choices(
        &mailbox.wire(),
        host,
        &on(event),
        EditingStatus::On,
        &mirror,
        &request,
        Some(open.opened()),
        None,
    )
    .await;
    match offered {
        SeriesChoices::Ready {
            this,
            following,
            all,
            ..
        } => (this, following, all),
        other => panic!("{other:?}"),
    }
}

async fn save_scope(
    mailbox: &Mailbox,
    host: &TestHost,
    event: &str,
    draft: EventPatchDraft,
    scope: Scope,
) -> WriteOutcome {
    let (session, open, _) = opened(mailbox, host, event).await;
    let draft = normalised(draft, &open);
    let (wire, target) = (mailbox.wire(), on(event));
    let ctx = SeriesWrite {
        wire: &wire,
        host,
        target: &target,
        editing: EditingStatus::On,
        missing_ok: true,
        new_series_id: plan::client_event_id,
        dest: None,
    };
    save_series(&ctx, &session, open, draft, scope, None, Some(Notify::All)).await
}

fn offered(row: &ScopeRow) -> bool {
    matches!(row, ScopeRow::Offered { .. } | ScopeRow::AsAll { .. })
}

fn refused(row: &ScopeRow) -> &str {
    match row {
        ScopeRow::Refused { message } => message,
        other => panic!("{other:?}"),
    }
}

fn at_ten(day: &str) -> EventPatchDraft {
    EventPatchDraft {
        time: Some(at(day, "10:00", "10:30", "Europe/London")),
        ..Default::default()
    }
}

#[tokio::test]
async fn a_repeating_event_offers_one_from_here_on_or_all() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let (this, following, all) = rows_for(&mailbox, &host, &second(), titled("Daily")).await;
    assert!(offered(&this) && offered(&following) && offered(&all));
    // From the first one on is all of them.
    let (_, following, _) = rows_for(&mailbox, &host, &first(), titled("Daily")).await;
    assert!(matches!(following, ScopeRow::AsAll { .. }), "{following:?}");
}

#[tokio::test]
async fn one_occurrence_changes_alone() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let saved = save_scope(
        &mailbox,
        &host,
        &second(),
        at_ten("2026-10-19"),
        Scope::This,
    )
    .await;
    assert!(matches!(saved, WriteOutcome::Saved { .. }), "{saved:?}");
    as_synced(&mailbox, &host, &second());
    assert_eq!(host.row(&second()).start, "2026-10-19T09:00:00Z");
    assert_eq!(host.row(&first()).start, "2026-10-12T08:00:00Z");
}

#[tokio::test]
async fn every_occurrence_changes_together() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let done = save_scope(&mailbox, &host, &second(), titled("Daily"), Scope::All).await;
    assert!(matches!(done, WriteOutcome::Saved { .. }), "{done:?}");
    let done = save_scope(&mailbox, &host, &second(), at_ten("2026-10-19"), Scope::All).await;
    assert!(matches!(done, WriteOutcome::Saved { .. }), "{done:?}");
    let writes = mailbox.writes();
    assert_eq!(writes.len(), 2);
    // A series' new time goes with its rule, so the two agree.
    assert_eq!(
        writes[1].2["recurrence"]["range"]["startDate"],
        "2026-10-12"
    );
    for week in 0..3 {
        as_synced(&mailbox, &host, &occurrence_id(SERIES, week));
        assert_eq!(host.row(&occurrence_id(SERIES, week)).summary, "Daily");
    }
    assert_eq!(host.row(&second()).start, "2026-10-19T09:00:00Z");
}

/// What Outlook does to occurrences changed or removed on their own when a series moves isn't
/// documented, so PM doesn't move it then: not in the choices, and not in the sender.
#[tokio::test]
async fn a_series_with_changes_of_its_own_is_never_moved() {
    let changed = Mailbox::holding(weekly());
    changed.meanwhile(&second(), json!({ "subject": "Retro" }));
    let removed = Mailbox::holding(weekly());
    removed.0.lock().unwrap().remove(&second());
    for mailbox in [changed, removed] {
        let host = host_with(&mailbox);
        let third = occurrence_id(SERIES, 2);
        let (_, following, _) = rows_for(&mailbox, &host, &third, titled("Daily")).await;
        assert!(refused(&following).contains("changed or removed on their own"));
        let (this, _, all) = rows_for(&mailbox, &host, &first(), at_ten("2026-10-12")).await;
        assert!(offered(&this));
        assert!(refused(&all).contains("changed or removed on their own"));
        // Its title is no risk to them.
        let (_, _, all) = rows_for(&mailbox, &host, &first(), titled("Daily")).await;
        assert!(offered(&all), "{all:?}");
        let etag = mailbox.event(SERIES).unwrap()["@odata.etag"].clone();
        let when = |t: &str| json!({ "dateTime": t, "timeZone": "Europe/London" });
        let request = plan::patch_event(
            CAL,
            SERIES,
            etag.as_str().unwrap(),
            json!({
                "start": when("2026-10-12T10:00:00+01:00"),
                "end": when("2026-10-12T10:30:00+01:00"),
            }),
            Notify::All,
            plan::VersionFlags::default(),
        );
        let reply = mailbox.wire().send(&request).await.ok().unwrap();
        assert!(matches!(reply.verdict, Verdict::HeldBack(_)));
        assert!(mailbox.writes().is_empty());
    }
}

async fn delete_scope(
    mailbox: &Mailbox,
    host: &TestHost,
    event: &str,
    scope: Scope,
) -> WriteOutcome {
    let (wire, target) = (mailbox.wire(), on(event));
    let ctx = SeriesWrite {
        wire: &wire,
        host,
        target: &target,
        editing: EditingStatus::On,
        missing_ok: true,
        new_series_id: plan::client_event_id,
        dest: None,
    };
    let seen = seen(host, event);
    let row = target.row_id.clone();
    let (_flight, held) = match plan_held_delete(&ctx, &row, &seen, scope, None, None).await {
        Ok(planned) => planned,
        Err(refused) => return refused,
    };
    send_held_series_delete(&ctx, &row, &seen, scope, &held).await
}

#[tokio::test]
async fn a_series_is_deleted_from_one_occurrence_on() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let done = delete_scope(&mailbox, &host, &second(), Scope::Following).await;
    assert!(matches!(done, WriteOutcome::Saved { .. }), "{done:?}");
    let writes = mailbox.writes();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0].2["recurrence"]["range"]["endDate"], "2026-10-18");
    let left = host.with_conn(|conn| calendar::series_rows(conn, "cal", &[SERIES]));
    assert_eq!(ids_of(left.unwrap()), [format!("cal:{}", first())]);
}

/// The ids of the series `title` belongs to, in the mailbox: the series itself and its occurrences.
fn series_titled(mailbox: &Mailbox, title: &str) -> (Value, Vec<Value>) {
    let kept = mailbox.0.lock().unwrap();
    let of = |kind: &str| {
        let same = |e: &&Value| e["subject"] == title && e["type"] == kind;
        kept.events.iter().filter(same).cloned().collect::<Vec<_>>()
    };
    let masters = of("seriesMaster");
    assert_eq!(masters.len(), 1, "one series called {title}");
    (masters[0].clone(), of("occurrence"))
}

/// "This and following" is two events there: the new one first, so a failure never loses one.
#[tokio::test]
async fn a_change_from_one_occurrence_on_makes_a_new_series() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let done = save_scope(
        &mailbox,
        &host,
        &second(),
        titled("Daily"),
        Scope::Following,
    )
    .await;
    assert!(matches!(done, WriteOutcome::Saved { .. }), "{done:?}");
    let writes = mailbox.writes();
    let sent: Vec<Verb> = writes.iter().map(|w| w.0).collect();
    assert_eq!(sent, [Verb::Post, Verb::Patch]);
    assert_eq!(
        writes[0].2["recurrence"]["range"]["startDate"],
        "2026-10-19"
    );
    // It ends the day before, whatever the hour the cut was made at.
    assert_eq!(writes[1].2["recurrence"]["range"]["endDate"], "2026-10-18");

    let (_, before) = series_titled(&mailbox, "Stand-up");
    let (rest, after) = series_titled(&mailbox, "Daily");
    assert_eq!((before.len(), after.len()), (1, 3));
    for one in before.iter().chain(&after) {
        as_synced(&mailbox, &host, one["id"].as_str().unwrap());
    }
    let gone = |conn: &Connection| calendar::event_by_id(conn, &format!("cal:{}", second()));
    assert!(host.with_conn(gone).unwrap().is_none());

    // The new one says where it came from, and both can be changed on.
    let fresh = match get(&mailbox.wire(), CAL, rest["id"].as_str().unwrap()).await {
        Fetched::Event(fresh) => fresh,
        _ => panic!("no event"),
    };
    assert_eq!(fresh["extendedProperties"]["private"]["pmSplitOf"], SERIES);
    let next = after[1]["id"].as_str().unwrap().to_string();
    let (_, following, all) = rows_for(&mailbox, &host, &next, titled("Weekly")).await;
    assert!(
        offered(&following) && offered(&all),
        "{following:?} {all:?}"
    );
}

/// A series that ends after so many: PM counts what came before, and the two parts add up.
#[tokio::test]
async fn a_counted_series_keeps_its_number() {
    let mut events = weekly();
    for event in &mut events {
        if event["type"] == "seriesMaster" {
            event["recurrence"]["range"] = json!({
                "type": "numbered", "startDate": "2026-10-12", "numberOfOccurrences": 3
            });
        }
    }
    let mailbox = Mailbox::holding(events);
    let host = host_with(&mailbox);
    let done = save_scope(
        &mailbox,
        &host,
        &second(),
        at_ten("2026-10-19"),
        Scope::Following,
    )
    .await;
    assert!(matches!(done, WriteOutcome::Saved { .. }), "{done:?}");
    let writes = mailbox.writes();
    assert_eq!(writes[0].2["recurrence"]["range"]["numberOfOccurrences"], 2);
    assert_eq!(writes[1].2["recurrence"]["range"]["type"], "endDate");
}

/// The second half refused: the first is taken back, and the series is as it was.
#[tokio::test]
async fn a_cut_that_fails_takes_the_new_series_back() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let (session, open, _) = opened(&mailbox, &host, &second()).await;
    let draft = normalised(titled("Daily"), &open);
    let refusing = Refusing(mailbox.clone());
    let wire = OutlookWire::new(
        refusing,
        Reader {
            me: ME.into(),
            here: Tz::Europe__London,
        },
    );
    let target = on(&second());
    let ctx = SeriesWrite {
        wire: &wire,
        host: &*host,
        target: &target,
        editing: EditingStatus::On,
        missing_ok: true,
        new_series_id: plan::client_event_id,
        dest: None,
    };
    let scope = Scope::Following;
    let done = save_series(&ctx, &session, open, draft, scope, None, Some(Notify::All)).await;
    assert!(!matches!(done, WriteOutcome::Saved { .. }), "{done:?}");
    let sent: Vec<Verb> = mailbox.writes().iter().map(|w| w.0).collect();
    assert_eq!(sent, [Verb::Post, Verb::Delete]);
    assert_eq!(mailbox.count(), 4);
}

/// The mailbox, refusing every change to what is there and taking everything else.
struct Refusing(Mailbox);

impl Graph for Refusing {
    async fn ask(&self, ask: &Ask) -> Result<Told> {
        if ask.method == Verb::Patch {
            return Ok(graph_error(400, "ErrorInvalidRequest"));
        }
        self.0.ask(ask).await
    }

    async fn wait(&self, _pause: Duration) {}
}

#[tokio::test]
async fn one_occurrence_or_the_whole_series_is_deleted() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let one = delete_scope(&mailbox, &host, &second(), Scope::This).await;
    assert!(matches!(one, WriteOutcome::Saved { .. }), "{one:?}");
    let left = |host: &TestHost| {
        let ids = |conn: &Connection| calendar::series_rows(conn, "cal", &[SERIES]);
        ids_of(host.with_conn(ids).unwrap())
    };
    assert_eq!(left(&host).len(), 2);
    let all = delete_scope(&mailbox, &host, &first(), Scope::All).await;
    assert!(matches!(all, WriteOutcome::Saved { .. }), "{all:?}");
    assert!(left(&host).is_empty());
    assert_eq!(mailbox.count(), 0);
}

#[tokio::test]
async fn a_repeating_events_words_come_from_its_own_rule() {
    let mailbox = Mailbox::holding(weekly());
    let host = host_with(&mailbox);
    let ask = host
        .with_conn(|conn| Ok(calendar::event_by_id(conn, &format!("cal:{}", second()))?.unwrap()));
    let row = ask.unwrap();
    let ask = SummaryAsk {
        remote_calendar: CAL.into(),
        series: row.series_id.unwrap(),
        etag: row.etag,
        service: on(EVENT).service,
        email: ME.into(),
        token_key: "key".into(),
    };
    let words = series_summary(&mailbox.wire(), host.edit(), &ask).await;
    assert_eq!(words.as_deref(), Some("Weekly on Monday"));
}

// --- whose event it is ---

#[test]
fn an_outlook_row_resolves_to_its_account_and_its_own_switch() {
    let (_dir, conn) = store();
    add_calendar(
        &conn,
        "outlook:me@example.com",
        "microsoft",
        "cal",
        Some(CAL),
    );
    calendar::replace_events(
        &conn,
        "cal",
        &[synced_row(&single(json!({}))).unwrap()],
        true,
    )
    .unwrap();
    let target = resolve_target(&conn, &format!("cal:{EVENT}"))
        .unwrap()
        .unwrap();
    assert!(matches!(target.service, Service::Outlook { .. }));
    assert_eq!(
        (target.email.as_str(), target.remote_calendar.as_str()),
        (ME, CAL)
    );
    // Google's switch for the same address is no word on it.
    calendar_editing::set_choice(&conn, ME, Some(calendar_editing::Choice::On)).unwrap();
    assert_eq!(target.choice(&conn).unwrap(), None);
    crate::outlook_editing::set_choice(&conn, ME, Some(calendar_editing::Choice::On)).unwrap();
    assert_eq!(
        target.choice(&conn).unwrap(),
        Some(calendar_editing::Choice::On)
    );
}

#[test]
fn outlooks_answers_never_say_google() {
    let service = on(EVENT).service;
    for (text, want) in [
        (
            read_only_message(ReadOnlyReason::EditingOff),
            "Editing isn't on for this Outlook account. Turn it on in Settings › Connectors › \
             Outlook Calendar.",
        ),
        (
            OFFLINE,
            "PM couldn't reach Outlook. Nothing was changed; try again when you're back online.",
        ),
    ] {
        let said = service.say(WriteOutcome::Failed {
            message: text.into(),
        });
        assert_eq!(
            said,
            WriteOutcome::Failed {
                message: want.into()
            }
        );
    }
    let google = WriteOutcome::Failed {
        message: OFFLINE.into(),
    };
    assert_eq!(Service::Google.say(google.clone()), google);
}

// --- the calendar's colour ---

async fn recolour(mailbox: &Mailbox, host: &TestHost, name: &str) -> Result<()> {
    colour::change(&mailbox.wire(), host, "cal", CAL, name).await
}

fn shown(host: &TestHost) -> Option<String> {
    let cal = host.with_conn(|conn| calendar::calendar_by_id(conn, "cal"));
    cal.unwrap().unwrap().color
}

#[tokio::test]
async fn a_new_colour_is_shown_as_outlook_says_it_is() {
    let mailbox = Mailbox::holding(vec![]);
    let host = host_with(&mailbox);
    recolour(&mailbox, &host, "lightGreen").await.unwrap();
    assert_eq!(shown(&host).as_deref(), Some("#87d28e"), "near the name's");
    mailbox.0.lock().unwrap().colour.1 = true;
    recolour(&mailbox, &host, "lightTeal").await.unwrap();
    assert_eq!(shown(&host).as_deref(), Some("#5fbe7d"), "Outlook's own");
    // Only what Outlook has a name for goes out.
    let sent = mailbox.0.lock().unwrap().sent.len();
    for odd in ["#039be5", "auto", "teal"] {
        assert!(recolour(&mailbox, &host, odd).await.is_err());
    }
    assert_eq!(mailbox.0.lock().unwrap().sent.len(), sent);
}

#[tokio::test]
async fn a_colour_whose_answer_was_lost_or_a_no_is_settled_by_a_look() {
    let mailbox = Mailbox::holding(vec![]);
    let host = host_with(&mailbox);
    mailbox.fail(Fault::MadeThen500);
    recolour(&mailbox, &host, "lightPink").await.unwrap();
    assert_eq!(shown(&host).as_deref(), Some("#f08cc0"));
    mailbox.fail(Fault::Refuse(403, "ErrorAccessDenied"));
    assert!(recolour(&mailbox, &host, "lightBlue").await.is_err());
    assert_eq!(shown(&host).as_deref(), Some("#f08cc0"));
}
