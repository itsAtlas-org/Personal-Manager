// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One Outlook event as a Google-shaped one, and a Google-shaped change as Graph's.
//!
//! The translated copy carries Graph's own under [`ORIGINAL`], and each guest theirs, for three
//! reasons: a change sends back what PM doesn't read about a guest exactly as Outlook holds it, a
//! repeat rule PM didn't touch goes back unread, and the mirror's row is made from the very event a
//! sync would read (`outlook_calendar::parse_event`), so a saved event never flickers at the next one.

use chrono::{DateTime, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use chrono_tz::Tz;
use serde_json::{json, Map, Value};

use super::{html, repeat, Refusal};
use crate::calendar_recur::SeriesStart;
use crate::calendar_write::call::TEAMS;
use crate::outlook_calendar::{same_address, zone_node, ORIGINAL};
use crate::{outlook_categories, windows_zones};

/// The named property PM keeps its own id for a new event under, so an answer that never arrived can
/// be looked for. In the namespace Microsoft gives apps for names of their own.
pub const PM_ID: &str = "String {00020329-0000-0000-C000-000000000046} Name PMEventId";

/// What PM notes on an event it splits ([`crate::calendar_write::series::PM_NOTES`]), each a named
/// property of its own. Google keeps them as an event's private properties.
const NOTES: [&str; 4] = ["pmSplitOf", "pmSplitAt", "pmSplitPlan", "pmFence"];

/// The named property Graph keeps PM's note `key` under.
pub fn note_id(key: &str) -> String {
    format!("String {{00020329-0000-0000-C000-000000000046}} Name {key}")
}

/// What a read asks for to get PM's notes with an event: Graph leaves every named property out of an
/// answer that wasn't asked for it.
pub fn notes_asked() -> String {
    let each: Vec<String> = NOTES
        .iter()
        .map(|key| format!("id eq '{}'", note_id(key)))
        .collect();
    format!(
        "singleValueExtendedProperties($filter={})",
        each.join(" or ")
    )
}

/// PM's notes on `raw`, as Google would hold them.
fn notes(raw: &Value) -> Option<Value> {
    let held = raw.get("singleValueExtendedProperties")?.as_array()?;
    let private: Map<String, Value> = NOTES
        .iter()
        .filter_map(|key| {
            let id = note_id(key);
            let same = |p: &&Value| {
                let held = p.get("id").and_then(Value::as_str);
                held.is_some_and(|held| held.eq_ignore_ascii_case(&id))
            };
            let value = held.iter().find(same)?.get("value")?;
            Some(((*key).to_string(), value.clone()))
        })
        .collect();
    (!private.is_empty()).then(|| json!({ "private": private }))
}

/// Whose copy of an event it is, and where this computer is: which Windows zone name reads as what.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reader {
    /// The account's address.
    pub me: String,
    pub here: Tz,
}

impl Reader {
    /// `raw`, Graph's event, as Google would say it.
    pub fn read(&self, raw: &Value) -> Value {
        let text = |key: &str| {
            raw.get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
        };
        let flag = |key: &str| raw.get(key).and_then(Value::as_bool).unwrap_or(false);
        let mut out = Map::new();
        let mut put = |key: &str, value: Option<Value>| {
            if let Some(value) = value.filter(|v| !v.is_null()) {
                out.insert(key.to_string(), value);
            }
        };
        put("id", text("id").map(Value::from));
        put(
            "etag",
            crate::outlook_calendar::etag_of(raw).map(Value::from),
        );
        put("eventType", Some(json!("default")));
        put(
            "status",
            Some(json!(if flag("isCancelled") {
                "cancelled"
            } else {
                "confirmed"
            })),
        );
        put("htmlLink", text("webLink").map(Value::from));
        put("created", text("createdDateTime").map(Value::from));
        put("updated", text("lastModifiedDateTime").map(Value::from));
        // One name for a series and its occurrences, as Google gives them.
        put(
            "iCalUID",
            crate::outlook_calendar::series_uid(raw).map(Value::from),
        );
        put("summary", text("subject").map(Value::from));
        put(
            "location",
            raw.pointer("/location/displayName")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(Value::from),
        );
        put(
            "description",
            Some(html::read(raw.get("body")))
                .filter(|d| !d.is_empty())
                .map(Value::from),
        );
        let start = zone_node(raw, "start", self.here);
        put("start", start.clone());
        put("end", zone_node(raw, "end", self.here));
        put(
            "transparency",
            Some(json!(if text("showAs") == Some("free") {
                "transparent"
            } else {
                "opaque"
            })),
        );
        put(
            "visibility",
            match text("sensitivity") {
                Some("private" | "personal") => Some(json!("private")),
                Some("confidential") => Some(json!("confidential")),
                _ => None,
            },
        );
        put("reminders", Some(reminders(raw)));
        put("organizer", self.organizer(raw));
        put("attendees", self.attendees(raw));
        put("recurringEventId", text("seriesMasterId").map(Value::from));
        put(
            "originalStartTime",
            crate::outlook_calendar::original_start_node(raw, self.here),
        );
        if let Some(rule) = raw.get("recurrence").filter(|r| r.is_object()) {
            let line = start
                .as_ref()
                .and_then(|node| series_start(node, self.here))
                .and_then(|start| repeat::line_of(rule, &start));
            // A rule PM can't read still says the event repeats, and is never written.
            let line = line.unwrap_or_else(|| "RRULE:FREQ=UNKNOWN".to_string());
            put("recurrence", Some(json!([line])));
        }
        put(
            "colorId",
            outlook_categories::key_of(&outlook_categories::on_event(raw)).map(Value::from),
        );
        put("conferenceData", call(raw));
        put("extendedProperties", notes(raw));
        out.insert(
            ORIGINAL.into(),
            json!({ "event": raw, "me": self.me, "here": self.here.name() }),
        );
        Value::Object(out)
    }

    fn organizer(&self, raw: &Value) -> Option<Value> {
        let host = raw.pointer("/organizer/emailAddress")?;
        let mut out = Map::new();
        if let Some(address) = filled(host.get("address")) {
            out.insert("email".into(), json!(address));
        }
        if let Some(name) = filled(host.get("name")) {
            out.insert("displayName".into(), json!(name));
        }
        if organised_by_me(raw) {
            out.insert("self".into(), json!(true));
        }
        Some(Value::Object(out))
    }

    /// The guests, with the organiser and the user among them as Google lists both. Outlook leaves the
    /// organiser out, and the user too when the invitation reached them through another address of
    /// theirs or a group; the event itself says what they answered.
    fn attendees(&self, raw: &Value) -> Option<Value> {
        let guests = raw
            .get("attendees")
            .and_then(Value::as_array)
            .filter(|list| !list.is_empty())?;
        let mine = organised_by_me(raw);
        let host = raw.pointer("/organizer/emailAddress");
        let host_address = host.and_then(|h| filled(h.get("address")));
        let answer = google_answer(raw.pointer("/responseStatus/response"));
        let mut me_listed = false;
        let mut host_listed = false;
        let mut out: Vec<Value> = guests
            .iter()
            .map(|guest| {
                let address = filled(guest.pointer("/emailAddress/address")).unwrap_or("");
                let kind = guest.get("type").and_then(Value::as_str).unwrap_or("");
                let mut entry = json!({
                    "email": address,
                    "responseStatus": google_answer(guest.pointer("/status/response")),
                    ORIGINAL: guest,
                });
                if let Some(name) = filled(guest.pointer("/emailAddress/name")) {
                    entry["displayName"] = json!(name);
                }
                if kind == "optional" {
                    entry["optional"] = json!(true);
                }
                if kind == "resource" {
                    entry["resource"] = json!(true);
                }
                if host_address.is_some_and(|h| same_address(h, address)) {
                    host_listed = true;
                    entry["organizer"] = json!(true);
                    entry["responseStatus"] = json!("accepted");
                    if mine {
                        entry["self"] = json!(true);
                    }
                } else if !mine && !me_listed && same_address(address, &self.me) {
                    me_listed = true;
                    entry["self"] = json!(true);
                    entry["responseStatus"] = json!(answer);
                }
                entry
            })
            .collect();
        if let (false, Some(address)) = (host_listed, host_address) {
            let mut entry = json!({
                "email": address,
                "organizer": true,
                "responseStatus": "accepted",
            });
            if let Some(name) = host.and_then(|h| filled(h.get("name"))) {
                entry["displayName"] = json!(name);
            }
            if mine {
                entry["self"] = json!(true);
            }
            out.push(entry);
        }
        if !mine && !me_listed {
            out.push(json!({ "email": self.me, "self": true, "responseStatus": answer }));
        }
        Some(Value::Array(out))
    }

    /// A change (or a new event) in Google's shape as Graph's. `held` is Graph's own copy of the event
    /// changed, `None` for a new one.
    pub fn write(&self, body: &Map<String, Value>, held: Option<&Value>) -> Result<Value, Refusal> {
        let mut out = Map::new();
        let mut named: Vec<Value> = Vec::new();
        for (key, value) in body {
            let text = || value.as_str().unwrap_or("").to_string();
            match key.as_str() {
                "summary" => {
                    out.insert("subject".into(), json!(text()));
                }
                "location" => {
                    out.insert("location".into(), json!({ "displayName": text() }));
                }
                "description" => {
                    out.insert("body".into(), html::write(&text()));
                }
                "transparency" => {
                    let free = value.as_str() == Some("transparent");
                    out.insert("showAs".into(), json!(if free { "free" } else { "busy" }));
                }
                "visibility" => {
                    let word = match value.as_str() {
                        None | Some("default") => "normal",
                        Some("private") => "private",
                        Some("confidential") => "confidential",
                        Some(_) => return Err(Refusal::Public),
                    };
                    out.insert("sensitivity".into(), json!(word));
                }
                "reminders" => self.write_reminders(value, held.is_none(), &mut out)?,
                "attendees" => {
                    let list = value.as_array().ok_or(Refusal::GoogleOnly)?;
                    out.insert(
                        "attendees".into(),
                        list.iter().filter_map(guest_of).collect(),
                    );
                }
                "colorId" => {
                    let key = value.as_str().filter(|key| !key.is_empty());
                    let names = match key {
                        Some(key) => {
                            outlook_categories::names_in(key).ok_or(Refusal::GoogleOnly)?
                        }
                        None => Vec::new(),
                    };
                    out.insert("categories".into(), json!(names));
                }
                "start" | "end" => {
                    let (node, all_day) = self.write_time(value)?;
                    out.insert(key.clone(), node);
                    out.insert("isAllDay".into(), json!(all_day));
                }
                // With the start it goes with, below.
                "recurrence" => {}
                "id" => {
                    let id = value.as_str().ok_or(Refusal::GoogleOnly)?;
                    out.insert("transactionId".into(), json!(id));
                    named.push(json!({ "id": PM_ID, "value": id }));
                }
                "extendedProperties" => {
                    let private = value.get("private").and_then(Value::as_object);
                    for (key, value) in private.into_iter().flatten() {
                        if !NOTES.contains(&key.as_str()) {
                            return Err(Refusal::GoogleOnly);
                        }
                        named.push(json!({ "id": note_id(key), "value": value }));
                    }
                }
                // The one call Outlook makes for an app. It is never taken off again.
                "conferenceData" if value.get("createRequest").is_some() => {
                    out.insert("isOnlineMeeting".into(), json!(true));
                    out.insert("onlineMeetingProvider".into(), json!(TEAMS));
                }
                _ => return Err(Refusal::GoogleOnly),
            }
        }
        if !named.is_empty() {
            out.insert("singleValueExtendedProperties".into(), named.into());
        }
        self.write_repeat(body, held, &mut out)?;
        Ok(Value::Object(out))
    }

    /// The repeat a change needs to carry: its own, or, when a repeating event's start changes, the
    /// one Outlook has with the new first day, since Graph wants the two to agree.
    fn write_repeat(
        &self,
        body: &Map<String, Value>,
        held: Option<&Value>,
        out: &mut Map<String, Value>,
    ) -> Result<(), Refusal> {
        let now = held.map(|raw| self.read(raw));
        let start_in = |event: &Value| {
            event
                .get("start")
                .and_then(|node| series_start(node, self.here))
        };
        let was = now.as_ref().and_then(start_in);
        let held_rule = held
            .and_then(|raw| raw.get("recurrence"))
            .filter(|r| r.is_object());
        let lines_in = |value: &Value| -> Vec<String> {
            value
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|l| l.as_str().map(str::to_string))
                .collect()
        };
        let lines = match body.get("recurrence") {
            Some(value) => lines_in(value),
            None if held_rule.is_some() && body.contains_key("start") => now
                .as_ref()
                .and_then(|event| event.get("recurrence"))
                .map(lines_in)
                .unwrap_or_default(),
            None => return Ok(()),
        };
        if lines.is_empty() {
            out.insert("recurrence".into(), Value::Null);
            return Ok(());
        }
        let start = match body.get("start") {
            Some(node) => series_start(node, self.here),
            None => was,
        }
        .ok_or(Refusal::Time)?;
        let rule = repeat::graph_of(&lines, &start, held_rule.zip(was.as_ref()))?;
        out.insert("recurrence".into(), rule);
        Ok(())
    }

    fn write_reminders(
        &self,
        value: &Value,
        new: bool,
        out: &mut Map<String, Value>,
    ) -> Result<(), Refusal> {
        if value.is_null() || value.get("useDefault").and_then(Value::as_bool) == Some(true) {
            // A new event gets Outlook's default by saying nothing.
            return if new {
                Ok(())
            } else {
                Err(Refusal::DefaultReminders)
            };
        }
        let list = value
            .get("overrides")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        match list {
            [] => {
                out.insert("isReminderOn".into(), json!(false));
            }
            [one] if one.get("method").and_then(Value::as_str) == Some("popup") => {
                let minutes = one
                    .get("minutes")
                    .and_then(Value::as_i64)
                    .ok_or(Refusal::Reminders)?;
                out.insert("isReminderOn".into(), json!(true));
                out.insert("reminderMinutesBeforeStart".into(), json!(minutes));
            }
            _ => return Err(Refusal::Reminders),
        }
        Ok(())
    }

    /// A start or end as Graph takes one, and whether it is a whole day: a clock time and the zone it
    /// is read in, by its Windows name where there is one (Graph takes only some IANA names).
    fn write_time(&self, node: &Value) -> Result<(Value, bool), Refusal> {
        let zone_name = |zone: Tz| windows_zones::windows_for(zone.name()).unwrap_or(zone.name());
        if let Some(day) = node.get("date").and_then(Value::as_str) {
            let node = json!({
                "dateTime": format!("{day}T00:00:00"),
                "timeZone": zone_name(self.here),
            });
            return Ok((node, true));
        }
        let (at, zone) = instant_of(node, self.here).ok_or(Refusal::Time)?;
        let local = at.with_timezone(&zone).naive_local();
        if zone.from_local_datetime(&local).earliest() != Some(at.with_timezone(&zone)) {
            return Err(Refusal::RepeatedHour);
        }
        let node = json!({
            "dateTime": local.format("%Y-%m-%dT%H:%M:%S").to_string(),
            "timeZone": zone_name(zone),
        });
        Ok((node, false))
    }
}

/// A Google-shaped timed node's instant and zone; `here` for one that names none.
fn instant_of(node: &Value, here: Tz) -> Option<(DateTime<Utc>, Tz)> {
    let at = DateTime::parse_from_rfc3339(node.get("dateTime")?.as_str()?.trim()).ok()?;
    let zone = match node.get("timeZone").and_then(Value::as_str) {
        Some(name) => name.parse().ok()?,
        None => here,
    };
    Some((at.with_timezone(&Utc), zone))
}

/// Where a series whose Google-shaped start is `node` starts.
pub fn series_start(node: &Value, here: Tz) -> Option<SeriesStart> {
    if let Some(day) = node.get("date").and_then(Value::as_str) {
        return day.parse().ok().map(SeriesStart::AllDay);
    }
    let (at, zone) = instant_of(node, here)?;
    Some(SeriesStart::Timed {
        local: at.with_timezone(&zone).naive_local(),
        zone,
    })
}

fn filled(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn organised_by_me(raw: &Value) -> bool {
    raw.get("isOrganizer").and_then(Value::as_bool) == Some(true)
}

/// Graph's word for a reply as Google's.
fn google_answer(value: Option<&Value>) -> &'static str {
    match value.and_then(Value::as_str) {
        Some("accepted" | "organizer") => "accepted",
        Some("tentativelyAccepted") => "tentative",
        Some("declined") => "declined",
        _ => "needsAction",
    }
}

fn reminders(raw: &Value) -> Value {
    let on = raw.get("isReminderOn").and_then(Value::as_bool) == Some(true);
    let minutes = raw
        .get("reminderMinutesBeforeStart")
        .and_then(Value::as_i64)
        .filter(|_| on);
    let list: Vec<Value> = minutes
        .into_iter()
        .map(|m| json!({ "method": "popup", "minutes": m }))
        .collect();
    json!({ "useDefault": false, "overrides": list })
}

/// One guest as Graph takes one: as Outlook holds them, or new. The organiser and the user's own entry
/// aren't guests to Outlook.
fn guest_of(entry: &Value) -> Option<Value> {
    let flag = |key: &str| entry.get(key).and_then(Value::as_bool).unwrap_or(false);
    if flag("organizer") || flag("self") {
        return None;
    }
    let mut guest = entry.get(ORIGINAL).cloned().unwrap_or_else(|| {
        let address = filled(entry.get("email")).unwrap_or("");
        let name = filled(entry.get("displayName")).unwrap_or(address);
        json!({ "emailAddress": { "address": address, "name": name } })
    });
    guest["type"] = json!(if flag("resource") {
        "resource"
    } else if flag("optional") {
        "optional"
    } else {
        "required"
    });
    Some(guest)
}

/// An online meeting as a call: a Teams one is the kind PM asks for ([`TEAMS`]), still in the making
/// while it has no link. None of them is one PM takes off.
fn call(raw: &Value) -> Option<Value> {
    let link = crate::outlook_calendar::graph_conference(raw);
    let meeting = raw.get("isOnlineMeeting").and_then(Value::as_bool) == Some(true);
    if link.is_none() && !meeting {
        return None;
    }
    let provider = raw.get("onlineMeetingProvider").and_then(Value::as_str);
    let teams = provider == Some(TEAMS);
    let kind = if teams { TEAMS } else { "outlook" };
    let name = match provider {
        Some(TEAMS) => "Microsoft Teams",
        Some("skypeForBusiness" | "skypeForConsumer") => "Skype",
        _ => "Online meeting",
    };
    let mut out = json!({
        "conferenceSolution": { "key": { "type": kind }, "name": name },
    });
    if let Some(link) = link {
        out["conferenceId"] = json!(link);
        out["entryPoints"] = json!([{ "entryPointType": "video", "uri": link }]);
    } else if teams {
        out["createRequest"] = json!({ "status": { "statusCode": "pending" } });
    }
    Some(out)
}

/// The Google-shaped `node` with its zone as Outlook will say it back ([`windows_zones::settled`]).
pub fn settled_zone(name: &str, here: Tz) -> String {
    name.trim().parse().map_or_else(
        |_| name.to_string(),
        |zone| windows_zones::settled(zone, here).name().to_string(),
    )
}

/// A day and time with an offset, from an instant: how a request says a window's edge.
pub fn graph_instant(at: &str) -> Option<String> {
    let at = DateTime::parse_from_rfc3339(at.trim()).ok()?;
    let naive: NaiveDateTime = at.naive_utc();
    Some(
        Utc.from_utc_datetime(&naive)
            .to_rfc3339_opts(SecondsFormat::Secs, true),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar_write::{call, dto, patch, rsvp};

    fn reader() -> Reader {
        Reader {
            me: "me@example.com".into(),
            here: chrono_tz::Europe::Amsterdam,
        }
    }

    /// A one-off the user organises with one guest, as Graph answers for it.
    fn meeting() -> Value {
        json!({
            "@odata.etag": "W/\"v1\"",
            "id": "AAMk=1",
            "type": "singleInstance",
            "subject": "Review",
            "body": { "contentType": "html", "content":
                "<html><head></head><body><div>Bring notes</div></body></html>" },
            "location": { "displayName": "Room 1" },
            "start": { "dateTime": "2026-10-13T07:00:00.0000000", "timeZone": "UTC" },
            "end": { "dateTime": "2026-10-13T08:00:00.0000000", "timeZone": "UTC" },
            "originalStartTimeZone": "W. Europe Standard Time",
            "originalEndTimeZone": "W. Europe Standard Time",
            "isAllDay": false,
            "isCancelled": false,
            "showAs": "tentative",
            "sensitivity": "normal",
            "isReminderOn": true,
            "reminderMinutesBeforeStart": 15,
            "iCalUId": "0400",
            "webLink": "https://outlook.example/1",
            "isOrganizer": true,
            "organizer": { "emailAddress": { "name": "Me", "address": "me@example.com" } },
            "responseStatus": { "response": "organizer" },
            "attendees": [{
                "type": "required",
                "status": { "response": "tentativelyAccepted", "time": "2026-10-01T00:00:00Z" },
                "emailAddress": { "name": "Ann", "address": "ann@example.com" }
            }]
        })
    }

    fn body(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    #[test]
    fn an_event_reads_as_google_would_say_it() {
        let it = reader().read(&meeting());
        let want = json!({
            "id": "AAMk=1",
            "etag": "W/\"v1\"",
            "eventType": "default",
            "status": "confirmed",
            "htmlLink": "https://outlook.example/1",
            "iCalUID": "0400",
            "summary": "Review",
            "location": "Room 1",
            "description": "Bring notes",
            "start": { "dateTime": "2026-10-13T09:00:00+02:00", "timeZone": "Europe/Amsterdam" },
            "end": { "dateTime": "2026-10-13T10:00:00+02:00", "timeZone": "Europe/Amsterdam" },
            "transparency": "opaque",
            "reminders": { "useDefault": false,
                "overrides": [{ "method": "popup", "minutes": 15 }] },
            "organizer": { "email": "me@example.com", "displayName": "Me", "self": true },
        });
        for (key, value) in want.as_object().unwrap() {
            assert_eq!(it.get(key), Some(value), "{key}");
        }
        assert_eq!(it.get("visibility"), None);
        assert_eq!(it.get("recurrence"), None);
        assert_eq!(it["attendees"][0]["responseStatus"], "tentative");
        assert_eq!(it["attendees"][1]["organizer"], true);
        assert_eq!(it["attendees"][1]["self"], true);
    }

    /// The row a saved event becomes is the one a sync makes of the same event.
    #[test]
    fn a_saved_event_and_a_synced_one_are_the_same_row() {
        let raw = meeting();
        let calendar = "outlook:me@example.com:CAL";
        let saved = crate::calendar::parse_event(calendar, &reader().read(&raw)).unwrap();
        let synced = crate::outlook_calendar::parse_translated(
            calendar,
            &json!({ "event": raw, "me": "me@example.com" }),
        )
        .unwrap();
        assert_eq!(saved, synced);
        assert_eq!(saved.id, "outlook:me@example.com:CAL:AAMk=1");
        assert_eq!(saved.etag.as_deref(), Some("W/\"v1\""));
        assert_eq!(saved.start, "2026-10-13T07:00:00Z");
        assert!(saved.organizer_self);
        // Outlook's own word for the time is kept on the row; only the editor says free or busy.
        assert_eq!(saved.show_as.as_deref(), Some("tentative"));
    }

    /// An invitation: the user's answer is the event's own, and they are on the list even when it
    /// reached them under another address.
    #[test]
    fn an_invitation_always_has_the_users_own_entry() {
        let mut raw = meeting();
        raw["isOrganizer"] = json!(false);
        raw["organizer"] = json!({ "emailAddress": { "name": "Bo", "address": "bo@example.com" } });
        raw["responseStatus"] = json!({ "response": "notResponded" });
        let it = reader().read(&raw);
        assert!(rsvp::invited(&it));
        assert_eq!(rsvp::own_response(&it, ""), Some("needsAction"));
        assert_eq!(it.pointer("/organizer/self"), None);
        let own = it["attendees"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|a| a["self"] == json!(true))
            .count();
        assert_eq!(own, 1);

        raw["attendees"].as_array_mut().unwrap().push(json!({
            "type": "optional",
            "status": { "response": "none" },
            "emailAddress": { "name": "Me", "address": "ME@example.com" }
        }));
        raw["responseStatus"] = json!({ "response": "accepted" });
        let it = reader().read(&raw);
        assert_eq!(rsvp::own_response(&it, ""), Some("accepted"));
        let row = crate::calendar::parse_event("outlook:me@example.com:CAL", &it).unwrap();
        let mine: Vec<_> = row.attendees.iter().filter(|a| a.is_self).collect();
        assert_eq!(mine.len(), 1);
        assert_eq!(mine[0].response.as_deref(), Some("accepted"));
    }

    #[test]
    fn a_change_goes_out_in_graphs_words() {
        let r = reader();
        let raw = meeting();
        let out = r
            .write(
                &body(json!({
                    "summary": "New",
                    "location": "",
                    "description": null,
                    "start": { "dateTime": "2026-10-13T11:00:00+01:00",
                        "timeZone": "Europe/London", "date": null },
                    "end": { "dateTime": "2026-10-13T12:00:00+01:00",
                        "timeZone": "Europe/London", "date": null },
                    "transparency": "transparent",
                    "visibility": "private",
                    "reminders": { "useDefault": false, "overrides": [] }
                })),
                Some(&raw),
            )
            .unwrap();
        assert_eq!(
            out,
            json!({
                "subject": "New",
                "location": { "displayName": "" },
                "body": { "contentType": "text", "content": "" },
                "start": { "dateTime": "2026-10-13T11:00:00", "timeZone": "GMT Standard Time" },
                "end": { "dateTime": "2026-10-13T12:00:00", "timeZone": "GMT Standard Time" },
                "isAllDay": false,
                "showAs": "free",
                "sensitivity": "private",
                "isReminderOn": false
            })
        );
        let day = r
            .write(
                &body(
                    json!({ "start": { "date": "2026-10-13" }, "end": { "date": "2026-10-14" } }),
                ),
                Some(&raw),
            )
            .unwrap();
        assert_eq!(day["isAllDay"], true);
        assert_eq!(
            day["end"],
            json!({ "dateTime": "2026-10-14T00:00:00", "timeZone": "W. Europe Standard Time" })
        );
    }

    /// A guest already there goes back as Outlook holds them; the organiser never goes as a guest.
    #[test]
    fn guests_go_back_as_outlook_holds_them() {
        let r = reader();
        let raw = meeting();
        let now = r.read(&raw);
        let draft = dto::EventPatchDraft {
            guests: Some(vec![dto::GuestOp {
                email: "cas@example.com".into(),
                to: dto::GuestState::Optional,
            }]),
            ..Default::default()
        };
        let change = patch::build_patch(&now, &draft).unwrap();
        let out = r.write(&change, Some(&raw)).unwrap();
        let guests = out["attendees"].as_array().unwrap();
        assert_eq!(guests.len(), 2);
        assert_eq!(guests[0], raw["attendees"][0]);
        assert_eq!(guests[1]["type"], "optional");
        assert_eq!(guests[1]["emailAddress"]["address"], "cas@example.com");
    }

    /// Opening an event and saving it untouched sends nothing.
    #[test]
    fn an_untouched_event_is_an_empty_change() {
        let now = reader().read(&meeting());
        let draft = dto::EventPatchDraft {
            summary: Some("Review".into()),
            location: Some("Room 1".into()),
            description: Some("Bring notes".into()),
            show_as: Some(dto::ShowAs::Busy),
            visibility: Some(dto::Visibility::Default),
            time: crate::calendar_write::time::time_draft_of(&now, "Europe/London"),
            reminders: patch::reminders_of(&now),
            ..Default::default()
        };
        assert!(patch::build_patch(&now, &draft).unwrap().is_empty());
    }

    #[test]
    fn what_outlook_cannot_hold_is_refused() {
        let r = reader();
        let raw = meeting();
        let rows = [
            (json!({ "colorId": "3" }), Refusal::GoogleOnly),
            (json!({ "conferenceData": null }), Refusal::GoogleOnly),
            (json!({ "guestsCanModify": true }), Refusal::GoogleOnly),
            (json!({ "somethingNew": 1 }), Refusal::GoogleOnly),
            (json!({ "visibility": "public" }), Refusal::Public),
            (
                json!({ "reminders": { "useDefault": true } }),
                Refusal::DefaultReminders,
            ),
            (
                json!({ "reminders": { "useDefault": false,
                    "overrides": [{ "method": "email", "minutes": 10 }] } }),
                Refusal::Reminders,
            ),
            (
                json!({ "reminders": { "useDefault": false, "overrides": [
                    { "method": "popup", "minutes": 10 }, { "method": "popup", "minutes": 5 }] } }),
                Refusal::Reminders,
            ),
            // 02:30 the second time, on the night Amsterdam's clocks go back.
            (
                json!({ "start": { "dateTime": "2026-10-25T02:30:00+01:00",
                    "timeZone": "Europe/Amsterdam" } }),
                Refusal::RepeatedHour,
            ),
            (json!({ "start": { "dateTime": "soon" } }), Refusal::Time),
        ];
        for (change, want) in rows {
            assert_eq!(
                r.write(&body(change.clone()), Some(&raw)),
                Err(want),
                "{change}"
            );
        }
    }

    #[test]
    fn a_new_event_carries_pms_id_twice() {
        let out = reader()
            .write(
                &body(json!({
                    "id": "0123456789abcdef0123456789abcdef",
                    "summary": "New",
                    "reminders": { "useDefault": true },
                    "start": { "dateTime": "2026-10-13T09:00:00+02:00",
                        "timeZone": "Europe/Amsterdam" },
                    "end": { "dateTime": "2026-10-13T10:00:00+02:00",
                        "timeZone": "Europe/Amsterdam" },
                    "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU"]
                })),
                None,
            )
            .unwrap();
        assert_eq!(out["transactionId"], "0123456789abcdef0123456789abcdef");
        assert_eq!(
            out["singleValueExtendedProperties"][0]["value"],
            "0123456789abcdef0123456789abcdef"
        );
        assert_eq!(out.get("isReminderOn"), None);
        assert_eq!(out["recurrence"]["range"]["startDate"], "2026-10-13");
    }

    /// Graph wants a series' first day to agree with its start, so a new time takes the rule along.
    #[test]
    fn a_series_new_time_takes_its_rule_along() {
        let mut raw = meeting();
        raw["type"] = json!("seriesMaster");
        raw["recurrence"] = json!({
            "pattern": { "type": "weekly", "interval": 1, "daysOfWeek": ["tuesday"],
                "firstDayOfWeek": "sunday" },
            "range": { "type": "noEnd", "startDate": "2026-10-13" }
        });
        let r = reader();
        assert_eq!(
            r.read(&raw)["recurrence"],
            json!(["RRULE:FREQ=WEEKLY;BYDAY=TU"])
        );
        let later = json!({
            "start": { "dateTime": "2026-10-13T10:00:00+02:00", "timeZone": "Europe/Amsterdam" },
            "end": { "dateTime": "2026-10-13T11:00:00+02:00", "timeZone": "Europe/Amsterdam" }
        });
        let out = r.write(&body(later), Some(&raw)).unwrap();
        assert_eq!(out["recurrence"], raw["recurrence"]);
        let title = r
            .write(&body(json!({ "summary": "x" })), Some(&raw))
            .unwrap();
        assert_eq!(title, json!({ "subject": "x" }));
    }

    #[test]
    fn an_occurrence_knows_its_place() {
        let mut raw = meeting();
        raw["type"] = json!("exception");
        raw["seriesMasterId"] = json!("M");
        raw["originalStart"] = json!("2026-10-12T07:00:00Z");
        let it = reader().read(&raw);
        assert_eq!(it["recurringEventId"], "M");
        assert_eq!(
            it["originalStartTime"],
            json!({ "dateTime": "2026-10-12T09:00:00+02:00", "timeZone": "Europe/Amsterdam" })
        );
        let row = crate::calendar::parse_event("outlook:me@example.com:CAL", &it).unwrap();
        assert_eq!(row.original_start.as_deref(), Some("2026-10-12T07:00:00Z"));
        assert_eq!(row.series_id.as_deref(), Some("M"));

        // An all-day one's place is a day, whichever midnight Graph gives.
        raw["isAllDay"] = json!(true);
        for at in ["2026-10-11T22:00:00Z", "2026-10-12T00:00:00Z"] {
            raw["originalStart"] = json!(at);
            assert_eq!(
                reader().read(&raw)["originalStartTime"],
                json!({ "date": "2026-10-12" }),
                "{at}"
            );
        }
    }

    #[test]
    fn an_online_meeting_is_a_call_pm_leaves_alone() {
        let mut raw = meeting();
        raw["isOnlineMeeting"] = json!(true);
        raw["onlineMeetingProvider"] = json!("teamsForBusiness");
        raw["onlineMeeting"] = json!({ "joinUrl": "https://teams.example/j/1" });
        let call = call::call_of(&reader().read(&raw)).unwrap();
        assert_eq!(call.kind, dto::CallKind::Other);
        assert_eq!(call.name, "Microsoft Teams");
        assert_eq!(call.join.as_deref(), Some("https://teams.example/j/1"));
    }

    #[test]
    fn zones_settle_on_what_outlook_says_back() {
        let here = chrono_tz::Europe::Amsterdam;
        assert_eq!(settled_zone("Europe/Vienna", here), "Europe/Amsterdam");
        assert_eq!(settled_zone("America/New_York", here), "America/New_York");
        assert_eq!(settled_zone("nowhere", here), "nowhere");
    }
}
