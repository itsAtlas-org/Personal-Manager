// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One iCloud event file as Google-shaped events, and a Google-shaped change written into the file.
//!
//! The file is one event: a one-off, or a series with every occurrence that was changed on its own
//! beside it. PM names the event by its UID and an occurrence by the UID and the start it has in the
//! series, as the mirror's rows are named (`ics::parse_objects`). An occurrence removed is only a date
//! the series leaves out; one that changes becomes a copy of the series' event with that one start.

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use chrono_tz::Tz;
use serde_json::{json, Map, Value};

use super::file::{escape, Component, Item};
use super::{zone, Refusal, ORIGINAL};
use crate::calendar::CalendarEvent;
use crate::calendar_write::description;
use crate::calendar_write::outlook::html;
use crate::ics;

const EVENT: &str = "VEVENT";
const ALARM: &str = "VALARM";
/// The lines that say how a series repeats, a changed occurrence having none.
const RULES: [&str; 4] = ["RRULE", "EXRULE", "RDATE", "EXDATE"];
/// Apple's pin on a map for a place typed or picked before; it isn't the new place's.
const PLACE_PINS: [&str; 2] = ["X-APPLE-STRUCTURED-LOCATION", "GEO"];
/// What PM notes on an event it splits ([`crate::calendar_write::series::PM_NOTES`]), and the line of the
/// file each is on. Google keeps them as an event's private properties.
const NOTES: [(&str, &str); 4] = [
    ("pmSplitOf", "X-PM-SPLIT-OF"),
    ("pmSplitAt", "X-PM-SPLIT-AT"),
    ("pmSplitPlan", "X-PM-SPLIT-PLAN"),
    ("pmFence", "X-PM-FENCE"),
];
/// The fields an occurrence changed on its own still takes from the series while it hasn't one of its
/// own.
const INHERITED: [&str; 5] = [
    "summary",
    "location",
    "description",
    "transparency",
    "reminders",
];

/// Whose calendar it is, and what a time with no zone is read in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reader {
    /// PM's id of the calendar.
    pub calendar_id: String,
    /// The Apple Account's address.
    pub me: String,
    /// Every address that is the user, lowercased.
    pub addresses: Vec<String>,
    pub here: Tz,
}

/// An event file and the version it was read at. No `Debug`: it is someone's event.
#[derive(Clone, PartialEq, Eq)]
pub struct Object {
    file: Component,
    pub text: String,
    pub etag: String,
    pub uid: String,
}

/// Which event of a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which<'a> {
    /// The event itself: a one-off, or the series.
    Whole,
    /// The occurrence that starts here in its series (`2026-10-12T09:00:00Z`, or a day).
    Occurrence(&'a str),
}

/// How a file writes a time.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Clock {
    Utc,
    Named(Tz),
    /// No zone: the time on the clock wherever it is read.
    Floating,
    /// A zone PM doesn't know, read as the user's.
    Unknown,
}

/// When an event is.
#[derive(Clone, Copy, PartialEq)]
enum When {
    Days {
        start: NaiveDate,
        end: NaiveDate,
    },
    Timed {
        start: DateTime<Utc>,
        end: DateTime<Utc>,
        clock: Clock,
        end_clock: Clock,
    },
}

impl Object {
    /// `text` as one event's file. `None` for one PM doesn't change: cut short, of several events, or
    /// of none.
    pub fn read(text: &str, etag: &str) -> Option<Object> {
        let file = Component::read(text)?;
        let mut uids = file
            .parts(EVENT)
            .map(|event| ics::find(&event.lines(), "UID").map(str::to_string));
        let uid = uids.next()??;
        let several = uids.any(|other| other.as_ref() != Some(&uid));
        drop(uids);
        if uid.is_empty() || several {
            return None;
        }
        let whole = file
            .parts(EVENT)
            .filter(|event| !event.has("RECURRENCE-ID"));
        if whole.count() > 1 {
            return None;
        }
        Some(Object {
            file,
            text: text.to_string(),
            etag: etag.to_string(),
            uid,
        })
    }

    /// The one-off, or the series itself.
    fn main(&self) -> Option<&Component> {
        self.file
            .parts(EVENT)
            .find(|event| !event.has("RECURRENCE-ID"))
    }

    fn overrides(&self) -> impl Iterator<Item = &Component> {
        self.file
            .parts(EVENT)
            .filter(|event| event.has("RECURRENCE-ID"))
    }
}

impl Reader {
    // --- reading ---

    /// One event of the file as Google would say it, an occurrence removed from its series as a
    /// cancelled one. `None` when the file doesn't hold it.
    pub fn read(&self, object: &Object, which: Which) -> Option<Value> {
        let place = match which {
            Which::Whole => return self.whole(object),
            Which::Occurrence(place) => place,
        };
        let own = self.override_at(object, place);
        if own.is_some_and(cancelled) {
            return self.removed(object, place);
        }
        let around = match own {
            Some(own) => self.when(own)?,
            None => {
                let main = object.main().filter(|main| main.has("RRULE"))?;
                if ics::left_out(&main.lines(), self.here)
                    .iter()
                    .any(|p| p == place)
                {
                    return self.removed(object, place);
                }
                self.when(main)?.moved_to(place)?
            }
        };
        let (from, to) = around.around();
        let id = format!("{}:{}:{place}", self.calendar_id, object.uid);
        let (rows, _) = self.rows(object, from, to);
        let row = rows.into_iter().find(|row| row.id == id)?;
        self.occurrence(object, &row)
    }

    /// The occurrences changed or removed on their own, as Google lists them.
    pub fn changed(&self, object: &Object) -> Vec<Value> {
        let own = object
            .overrides()
            .filter_map(|event| self.place(event))
            .collect::<Vec<_>>();
        let removed = object
            .main()
            .map(|main| ics::left_out(&main.lines(), self.here))
            .unwrap_or_default();
        let mut out: Vec<Value> = own
            .iter()
            .filter_map(|place| self.read(object, Which::Occurrence(place)))
            .collect();
        out.extend(
            removed
                .iter()
                .filter(|place| !own.contains(place))
                .filter_map(|place| self.removed(object, place)),
        );
        out
    }

    /// The occurrences between `from` and `to`, removed ones as cancelled, and whether that is all of
    /// them.
    pub fn instances(
        &self,
        object: &Object,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> (Vec<Value>, bool) {
        let (rows, complete) = self.rows(object, from, to);
        let mut out: Vec<Value> = rows
            .iter()
            .filter(|row| row.series_id.is_some())
            .filter_map(|row| self.occurrence(object, row))
            .collect();
        let read = out.len() == rows.len();
        out.extend(
            self.changed(object)
                .into_iter()
                .filter(|e| e.get("status").and_then(Value::as_str) == Some("cancelled")),
        );
        (out, complete && read)
    }

    /// The first day of the series and how far a rule that ends reaches: everything a count holds.
    pub fn reach(&self, object: &Object) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
        let main = object.main()?;
        let lines = main.lines();
        let ends = ics::find(&lines, "RRULE").is_some_and(|rule| {
            let rule = rule.to_ascii_uppercase();
            rule.contains("COUNT=") || rule.contains("UNTIL=")
        });
        let (from, _) = self.when(main)?.around();
        ends.then(|| (from, from + Duration::days(200 * 366)))
    }

    /// The rows a sync makes of the file.
    fn rows(
        &self,
        object: &Object,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> (Vec<CalendarEvent>, bool) {
        ics::parse_objects(
            [(object.text.as_str(), object.etag.as_str())],
            &self.calendar_id,
            from,
            to,
            self.here,
            &self.addresses,
        )
    }

    fn whole(&self, object: &Object) -> Option<Value> {
        let main = object.main()?;
        if cancelled(main) {
            return None;
        }
        let when = self.when(main)?;
        let repeats = main.has("RRULE");
        let row = if repeats {
            None
        } else {
            let (from, to) = when.around();
            self.rows(object, from, to).0.into_iter().next()
        };
        let mut out = self.value(object, main, when, repeats, row.as_ref());
        out["id"] = json!(object.uid);
        if repeats {
            // The dates left out are listed as the occurrences they were ([`Reader::changed`]).
            let rules: Vec<String> = main
                .lines()
                .into_iter()
                .filter(|l| RULES[..3].iter().any(|name| ics::is_prop(l, name)))
                .collect();
            out["recurrence"] = json!(rules);
        }
        Some(out)
    }

    /// One occurrence, from the row a sync makes of it: its own copy, or the series' at its time.
    fn occurrence(&self, object: &Object, row: &CalendarEvent) -> Option<Value> {
        let place = row.original_start.as_deref()?;
        let own = self.override_at(object, place);
        let event = own.or_else(|| object.main())?;
        let when = match own {
            Some(own) => self.when(own)?,
            None => self.when(event)?.moved_to(&row.start)?,
        };
        let mut out = self.value(object, event, when, true, Some(row));
        out["id"] = json!(format!("{}:{place}", object.uid));
        out["recurringEventId"] = json!(object.uid);
        out["originalStartTime"] = self.place_node(object, place)?;
        Some(out)
    }

    fn removed(&self, object: &Object, place: &str) -> Option<Value> {
        Some(json!({
            "id": format!("{}:{place}", object.uid),
            "etag": object.etag,
            "status": "cancelled",
            "recurringEventId": object.uid,
            "originalStartTime": self.place_node(object, place)?,
            ORIGINAL: {},
        }))
    }

    fn value(
        &self,
        object: &Object,
        event: &Component,
        when: When,
        repeats: bool,
        row: Option<&CalendarEvent>,
    ) -> Value {
        let lines = event.lines();
        let words = |name: &str| {
            ics::find(&lines, name)
                .map(ics::unescape)
                .filter(|s| !s.is_empty())
        };
        let (start, end) = when.nodes(self.here, repeats);
        let mut out = json!({
            "etag": object.etag,
            "eventType": "default",
            "status": "confirmed",
            "iCalUID": object.uid,
            "start": start,
            "end": end,
            "transparency": if ics::find(&lines, "TRANSP")
                .is_some_and(|t| t.trim().eq_ignore_ascii_case("TRANSPARENT"))
            {
                "transparent"
            } else {
                "opaque"
            },
            "reminders": reminders(event),
            "organizer": self.organizer(&lines),
            ORIGINAL: { "row": row, "etag": object.etag },
        });
        let mut put = |key: &str, value: Option<String>| {
            if let Some(value) = value {
                out[key] = json!(value);
            }
        };
        put("summary", words("SUMMARY"));
        put("location", words("LOCATION"));
        put(
            "description",
            words("DESCRIPTION")
                .map(html::as_lines)
                .filter(|s| !s.is_empty()),
        );
        put(
            "visibility",
            match ics::find(&lines, "CLASS").map(|c| c.trim().to_ascii_uppercase()) {
                Some(c) if c == "PRIVATE" || c == "CONFIDENTIAL" => Some(c.to_ascii_lowercase()),
                _ => None,
            },
        );
        put(
            "created",
            ics::find(&lines, "CREATED").and_then(ics::stamp_of),
        );
        put(
            "updated",
            ics::find(&lines, "LAST-MODIFIED")
                .or_else(|| ics::find(&lines, "DTSTAMP"))
                .and_then(ics::stamp_of),
        );
        let notes: Map<String, Value> = NOTES
            .iter()
            .filter_map(|(key, line)| Some(((*key).to_string(), json!(words(line)?))))
            .collect();
        if !notes.is_empty() {
            out["extendedProperties"] = json!({ "private": notes });
        }
        let guests = self.attendees(&lines);
        if !guests.is_empty() {
            out["attendees"] = json!(guests);
        }
        out
    }

    fn organizer(&self, lines: &[String]) -> Value {
        let mine = ics::organised_by(lines, &self.addresses);
        let mut out = match ics::find_prop(lines, "ORGANIZER") {
            Some((params, value)) => {
                let mut host = json!({ "email": ics::bare_address(
                    ics::param(params, "EMAIL").unwrap_or(value)) });
                if let Some(name) = ics::param(params, "CN") {
                    host["displayName"] = json!(ics::unescape(name));
                }
                host
            }
            None => json!({ "email": self.me }),
        };
        if mine {
            out["self"] = json!(true);
        }
        out
    }

    fn attendees(&self, lines: &[String]) -> Vec<Value> {
        let lines = ics::mailto_attendees(lines.to_vec());
        ics::find_props(&lines, "ATTENDEE")
            .into_iter()
            .map(|(params, value)| {
                let address = ics::bare_address(value);
                let mut guest = json!({
                    "email": address,
                    "responseStatus": ics::param(params, "PARTSTAT")
                        .map_or_else(|| "needsAction".to_string(), ics::partstat),
                });
                if self.addresses.contains(&address) {
                    guest["self"] = json!(true);
                }
                if let Some(name) = ics::param(params, "CN") {
                    guest["displayName"] = json!(ics::unescape(name));
                }
                guest
            })
            .collect()
    }

    /// The start an occurrence with a copy of its own has in its series.
    fn place(&self, event: &Component) -> Option<String> {
        let lines = event.lines();
        let (params, value) = ics::find_prop(&lines, "RECURRENCE-ID")?;
        ics::place_of(params, value, self.here)
    }

    fn override_at<'a>(&self, object: &'a Object, place: &str) -> Option<&'a Component> {
        object
            .overrides()
            .find(|event| self.place(event).as_deref() == Some(place))
    }

    /// `place` as Google gives an occurrence's `originalStartTime`, in the zone the series repeats in.
    fn place_node(&self, object: &Object, place: &str) -> Option<Value> {
        let event = object.main().or_else(|| self.override_at(object, place))?;
        let (start, _) = self.when(event)?.moved_to(place)?.nodes(self.here, true);
        Some(start)
    }

    fn when(&self, event: &Component) -> Option<When> {
        let lines = event.lines();
        let (params, value) = ics::find_prop(&lines, "DTSTART")?;
        let end = ics::find_prop(&lines, "DTEND");
        let length = ics::find(&lines, "DURATION").and_then(ics::parse_duration);
        if ics::is_day(params, value) {
            let day = |v: &str| NaiveDate::parse_from_str(v.trim().get(..8)?, "%Y%m%d").ok();
            let start = day(value)?;
            let end = end
                .and_then(|(_, v)| day(v))
                .or_else(|| start.checked_add_signed(length?))
                .filter(|end| *end > start)
                .or_else(|| start.succ_opt())?;
            return Some(When::Days { start, end });
        }
        let at =
            |params: &str, v: &str| ics::parse_any(v, ics::param(params, "TZID"), false, self.here);
        let start = at(params, value)?;
        let clock = clock_of(params, value);
        let (end, end_clock) = match end {
            Some((params, v)) => (at(params, v)?, clock_of(params, v)),
            None => (start.checked_add_signed(length.unwrap_or_default())?, clock),
        };
        Some(When::Timed {
            start,
            end,
            clock,
            end_clock,
        })
    }

    // --- changing ---

    /// The file with `body`, a change in Google's words, made to `which` at `now`.
    pub fn change(
        &self,
        object: &Object,
        which: Which,
        body: &Map<String, Value>,
        now: DateTime<Utc>,
    ) -> Result<String, Refusal> {
        let main = object.main().ok_or(Refusal::NoSeries)?;
        if self.has_guests(object) {
            return Err(Refusal::Guests);
        }
        if object.file.parts(EVENT).any(names_unknown_zone) {
            return Err(Refusal::Time);
        }
        let mut file = object.file.clone();
        match which {
            Which::Whole => {
                let places = ["start", "end", "recurrence"];
                let own = object.overrides().next().is_some() || main.has("EXDATE");
                if own
                    && places.iter().any(|key| body.contains_key(*key))
                    && !self.only_ends_elsewhere(object, main, body)
                {
                    return Err(Refusal::OwnChanges);
                }
                self.inherit(object, body, now, &mut file)?;
                let changed = self.applied(main, body, now)?;
                put_event(&mut file, main, Some(changed));
            }
            Which::Occurrence(place) => {
                let changed = match self.override_at(object, place) {
                    Some(own) => {
                        let changed = self.applied(own, body, now)?;
                        put_event(&mut file, own, Some(changed.clone()));
                        changed
                    }
                    None => {
                        let copy = self.copy_at(main, place)?;
                        let changed = self.applied(&copy, body, now)?;
                        file.items.push(Item::Part(changed.clone()));
                        changed
                    }
                };
                describe_zones(&mut file, &changed);
            }
        }
        for event in file.parts(EVENT).cloned().collect::<Vec<_>>() {
            describe_zones(&mut file, &event);
        }
        Ok(file.write())
    }

    /// Whether `body` leaves the series as it repeats but for where it ends, with every occurrence
    /// changed or removed on its own still one of it: then each keeps the start it is tied to.
    fn only_ends_elsewhere(
        &self,
        object: &Object,
        main: &Component,
        body: &Map<String, Value>,
    ) -> bool {
        let rules = body.get("recurrence").and_then(Value::as_array);
        let Some(rules) =
            rules.filter(|_| !body.contains_key("start") && !body.contains_key("end"))
        else {
            return false;
        };
        let new: Vec<String> = rules
            .iter()
            .filter_map(|rule| rule.as_str().map(str::to_string))
            .collect();
        let old = main.lines();
        let old = old
            .iter()
            .filter(|l| RULES[..3].iter().any(|name| ics::is_prop(l, name)));
        if endless(old) != endless(new.iter()) {
            return false;
        }
        let mut places = ics::left_out(&main.lines(), self.here);
        for own in object.overrides() {
            let Some(place) = self.place(own) else {
                return false;
            };
            places.push(place);
        }
        let Some((first, last)) = places.iter().min().zip(places.iter().max()) else {
            return true;
        };
        let Some(((from, _), (_, to))) = self.when(main).and_then(|when| {
            Some((
                when.moved_to(first)?.around(),
                when.moved_to(last)?.around(),
            ))
        }) else {
            return false;
        };
        // The series alone, with its new end.
        let mut bare = main.clone();
        for name in RULES {
            bare.set(name, None);
        }
        for rule in new {
            bare.add(rule);
        }
        let mut file = object.file.clone();
        file.items
            .retain(|item| !matches!(item, Item::Part(part) if part.is(EVENT)));
        file.items.push(Item::Part(bare));
        let Some(alone) = Object::read(&file.write(), &object.etag) else {
            return false;
        };
        let (rows, complete) = self.rows(&alone, from, to);
        complete
            && places.iter().all(|place| {
                rows.iter()
                    .any(|row| row.original_start.as_ref() == Some(place))
            })
    }

    /// The file without the occurrence at `place`.
    pub fn remove(
        &self,
        object: &Object,
        place: &str,
        now: DateTime<Utc>,
    ) -> Result<String, Refusal> {
        let main = object
            .main()
            .filter(|main| main.has("RRULE"))
            .ok_or(Refusal::NoSeries)?;
        if self.has_guests(object) {
            return Err(Refusal::Guests);
        }
        let mut file = object.file.clone();
        if let Some(own) = self.override_at(object, place) {
            put_event(&mut file, own, None);
        }
        let start = line_at("DTSTART", main, place, self.here)?;
        let mut changed = main.clone();
        changed.add(start.replacen("DTSTART", "EXDATE", 1));
        stamp(&mut changed, now);
        put_event(&mut file, main, Some(changed));
        Ok(file.write())
    }

    /// A new event's file. Its UID is the id PM chose for it. One that is the rest of `series`, cut in
    /// two, starts as the series' own event, so that what Apple keeps in it and PM doesn't read goes
    /// along.
    pub fn create(
        &self,
        body: &Map<String, Value>,
        series: Option<&Object>,
        now: DateTime<Utc>,
    ) -> Result<String, Refusal> {
        let uid = body
            .get("id")
            .and_then(Value::as_str)
            .ok_or(Refusal::GoogleOnly)?;
        let (mut event, mut fields) = match series {
            Some(series) => self.rest_of(series, body)?,
            None => (Component::new(EVENT), body.clone()),
        };
        event.set("UID", Some(format!("UID:{}", escape(uid))));
        event.set("CREATED", Some(format!("CREATED:{}", utc(now))));
        event.set("SEQUENCE", Some("SEQUENCE:0".into()));
        fields.remove("id");
        // Each Apple device adds its own.
        let default = fields
            .get("reminders")
            .and_then(|r| r.get("useDefault"))
            .and_then(Value::as_bool);
        if default == Some(true) {
            fields.remove("reminders");
        }
        let event = self.applied(&event, &fields, now)?;
        let mut file = Component::new("VCALENDAR");
        file.add("VERSION:2.0".into());
        file.add("PRODID:-//PM//PM//EN".into());
        file.add("CALSCALE:GREGORIAN".into());
        file.items.push(Item::Part(event.clone()));
        describe_zones(&mut file, &event);
        Ok(file.write())
    }

    /// The event the rest of `series` starts as, and what `body` changes in it.
    fn rest_of(
        &self,
        series: &Object,
        body: &Map<String, Value>,
    ) -> Result<(Component, Map<String, Value>), Refusal> {
        if self.has_guests(series) {
            return Err(Refusal::Guests);
        }
        let main = series.main().ok_or(Refusal::NoSeries)?;
        if names_unknown_zone(main) {
            return Err(Refusal::Time);
        }
        let held = self.whole(series).ok_or(Refusal::NoSeries)?;
        let mut fields: Map<String, Value> = body
            .iter()
            .filter(|(key, value)| held.get(*key) != Some(*value))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        // Its times in the series' own words where they are the series' times on another day.
        let at = body.get("start").and_then(place_in);
        let same = at.and_then(|at| {
            let copy = self.copy_at(main, &at).ok()?;
            let (start, end) = self.when(&copy)?.nodes(self.here, true);
            let same = |key: &str, node: &Value| body.get(key).is_some_and(|b| same_time(b, node));
            (same("start", &start) && same("end", &end)).then_some(copy)
        });
        let mut event = match same {
            Some(copy) => {
                fields.remove("start");
                fields.remove("end");
                copy
            }
            None => {
                for key in ["start", "end", "recurrence"] {
                    if let Some(value) = body.get(key) {
                        fields.insert(key.into(), value.clone());
                    }
                }
                main.clone()
            }
        };
        if let Some(rules) = body.get("recurrence") {
            fields.insert("recurrence".into(), rules.clone());
        }
        for name in RULES {
            event.set(name, None);
        }
        event.set("RECURRENCE-ID", None);
        Ok((event, fields))
    }

    /// Whether anyone but the user is on the event, or it is someone else's.
    pub fn has_guests(&self, object: &Object) -> bool {
        object.file.parts(EVENT).any(|event| {
            let lines = event.lines();
            !ics::organised_by(&lines, &self.addresses)
                || self
                    .attendees(&lines)
                    .iter()
                    .any(|g| g.get("self").is_none())
        })
    }

    /// Give the occurrences changed on their own what changes for every occurrence, where they still
    /// say what the series says: each has a whole copy of its own in the file, and Google keeps in it
    /// only what is different.
    fn inherit(
        &self,
        object: &Object,
        body: &Map<String, Value>,
        now: DateTime<Utc>,
        file: &mut Component,
    ) -> Result<(), Refusal> {
        let Some(series) = self.whole(object) else {
            return Ok(());
        };
        for own in object.overrides().filter(|own| !cancelled(own)) {
            let Some(when) = self.when(own) else {
                continue;
            };
            let held = self.value(object, own, when, true, None);
            let fields: Map<String, Value> = body
                .iter()
                .filter(|(key, _)| INHERITED.contains(&key.as_str()))
                .filter(|(key, _)| held.get(*key) == series.get(*key))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            if !fields.is_empty() {
                let changed = self.applied(own, &fields, now)?;
                put_event(file, own, Some(changed));
            }
        }
        Ok(())
    }

    /// `series` as the occurrence at `place` alone.
    fn copy_at(&self, series: &Component, place: &str) -> Result<Component, Refusal> {
        let start = line_at("DTSTART", series, place, self.here)?;
        let mut copy = series.clone();
        for name in RULES {
            copy.set(name, None);
        }
        copy.set(
            "RECURRENCE-ID",
            Some(start.replacen("DTSTART", "RECURRENCE-ID", 1)),
        );
        if series.has("DTEND") {
            let when = self
                .when(series)
                .and_then(|when| when.moved_to(place))
                .ok_or(Refusal::Time)?;
            let lines = series.lines();
            let (params, _) = ics::find_prop(&lines, "DTEND").ok_or(Refusal::Time)?;
            copy.set("DTEND", Some(end_line(params, when, self.here)));
        }
        copy.set("DTSTART", Some(start));
        Ok(copy)
    }

    /// `event` with the fields of `body`, stamped as changed at `now`.
    fn applied(
        &self,
        event: &Component,
        body: &Map<String, Value>,
        now: DateTime<Utc>,
    ) -> Result<Component, Refusal> {
        let mut out = event.clone();
        for (key, value) in body {
            let words = value.as_str().unwrap_or("");
            match key.as_str() {
                "summary" => out.set("SUMMARY", line_of("SUMMARY", words)),
                "location" => {
                    out.set("LOCATION", line_of("LOCATION", words));
                    for pin in PLACE_PINS {
                        out.set(pin, None);
                    }
                }
                "description" => {
                    let words = plain_words(words).ok_or(Refusal::Formatting)?;
                    out.set("DESCRIPTION", line_of("DESCRIPTION", &words));
                    out.set("X-ALT-DESC", None);
                }
                "transparency" => {
                    let free = words == "transparent";
                    let word = if free { "TRANSPARENT" } else { "OPAQUE" };
                    out.set("TRANSP", Some(format!("TRANSP:{word}")));
                }
                "reminders" => write_reminders(value, &mut out)?,
                // Both together, below.
                "start" | "end" => {}
                "recurrence" => {
                    for name in &RULES[..3] {
                        out.set(name, None);
                    }
                    for rule in value.as_array().into_iter().flatten() {
                        let rule = rule.as_str().ok_or(Refusal::GoogleOnly)?;
                        let known = RULES[..3].iter().any(|name| ics::is_prop(rule, name));
                        if !known || rule.chars().any(char::is_control) {
                            return Err(Refusal::GoogleOnly);
                        }
                        out.add(rule.to_string());
                    }
                }
                "extendedProperties" => {
                    let private = value.get("private").and_then(Value::as_object);
                    for (key, value) in private.into_iter().flatten() {
                        let (_, name) = NOTES
                            .iter()
                            .find(|(note, _)| note == key)
                            .ok_or(Refusal::GoogleOnly)?;
                        out.set(name, line_of(name, value.as_str().unwrap_or("")));
                    }
                }
                "attendees"
                | "guestsCanModify"
                | "guestsCanInviteOthers"
                | "guestsCanSeeOtherGuests" => return Err(Refusal::Guests),
                _ => return Err(Refusal::GoogleOnly),
            }
        }
        match (body.get("start"), body.get("end")) {
            (None, None) => {}
            (Some(start), Some(end)) => {
                out.set("DTSTART", Some(time_line("DTSTART", start)?));
                out.set("DTEND", Some(time_line("DTEND", end)?));
                out.set("DURATION", None);
                out.set("X-MICROSOFT-CDO-ALLDAYEVENT", None);
            }
            _ => return Err(Refusal::Time),
        }
        stamp(&mut out, now);
        Ok(out)
    }
}

impl When {
    /// The same event, starting at `start` (a row's: a day, or an instant).
    fn moved_to(self, start: &str) -> Option<When> {
        Some(match self {
            When::Days { start: was, end } => {
                let start: NaiveDate = start.parse().ok()?;
                When::Days {
                    start,
                    end: start.checked_add_signed(end - was)?,
                }
            }
            When::Timed {
                start: was,
                end,
                clock,
                end_clock,
            } => {
                let start = DateTime::parse_from_rfc3339(start)
                    .ok()?
                    .with_timezone(&Utc);
                When::Timed {
                    start,
                    end: start.checked_add_signed(end - was)?,
                    clock,
                    end_clock,
                }
            }
        })
    }

    /// A stretch of time that surely holds it, whatever zone its days are read in.
    fn around(self) -> (DateTime<Utc>, DateTime<Utc>) {
        let (start, end) = match self {
            When::Days { start, end } => (
                start.and_time(chrono::NaiveTime::MIN).and_utc(),
                end.and_time(chrono::NaiveTime::MIN).and_utc(),
            ),
            When::Timed { start, end, .. } => (start, end.max(start)),
        };
        (start - Duration::days(2), end + Duration::days(2))
    }

    /// Its start and end as Google writes them. A time kept in UTC or with no zone names none, unless
    /// the event repeats, which needs one to repeat in.
    fn nodes(self, here: Tz, repeats: bool) -> (Value, Value) {
        match self {
            When::Days { start, end } => (
                json!({ "date": start.format("%Y-%m-%d").to_string() }),
                json!({ "date": end.format("%Y-%m-%d").to_string() }),
            ),
            When::Timed {
                start,
                end,
                clock,
                end_clock,
            } => {
                let node = |at: DateTime<Utc>, clock: Clock| {
                    let zone = clock.zone(here);
                    let at = at
                        .with_timezone(&zone)
                        .to_rfc3339_opts(SecondsFormat::Secs, true);
                    if repeats || matches!(clock, Clock::Named(_)) {
                        json!({ "dateTime": at, "timeZone": zone.name() })
                    } else {
                        json!({ "dateTime": at })
                    }
                };
                (node(start, clock), node(end, end_clock))
            }
        }
    }
}

impl Clock {
    fn zone(self, here: Tz) -> Tz {
        match self {
            Clock::Utc => Tz::UTC,
            Clock::Named(zone) => zone,
            Clock::Floating | Clock::Unknown => here,
        }
    }
}

fn clock_of(params: &str, value: &str) -> Clock {
    if value.trim().ends_with('Z') {
        return Clock::Utc;
    }
    match ics::param(params, "TZID") {
        None => Clock::Floating,
        Some(name) => name.parse().map_or(Clock::Unknown, Clock::Named),
    }
}

fn names_unknown_zone(event: &Component) -> bool {
    let lines = event.lines();
    ["DTSTART", "DTEND", "RECURRENCE-ID"].iter().any(|name| {
        ics::find_prop(&lines, name).is_some_and(|(params, value)| {
            !ics::is_day(params, value) && clock_of(params, value) == Clock::Unknown
        })
    })
}

/// The property `name` saying `words`, none for no words.
fn line_of(name: &str, words: &str) -> Option<String> {
    (!words.is_empty()).then(|| format!("{name}:{}", escape(words)))
}

/// Rules without where they end, in one order.
fn endless<'a>(rules: impl Iterator<Item = &'a String>) -> Vec<String> {
    let mut out: Vec<String> = rules
        .map(|rule| {
            let rule = rule.trim().to_ascii_uppercase();
            let (name, parts) = rule.split_once(':').unwrap_or((&rule, ""));
            let mut parts: Vec<&str> = parts
                .split(';')
                .filter(|p| !p.is_empty() && !p.starts_with("UNTIL=") && !p.starts_with("COUNT="))
                .collect();
            parts.sort_unstable();
            format!("{name}:{}", parts.join(";"))
        })
        .collect();
    out.sort_unstable();
    out
}

/// A Google-shaped start as PM names an occurrence by it: a day, or an instant in UTC.
fn place_in(node: &Value) -> Option<String> {
    if let Some(day) = node.get("date").and_then(Value::as_str) {
        return Some(day.to_string());
    }
    let at = node.get("dateTime").and_then(Value::as_str)?;
    let at = DateTime::parse_from_rfc3339(at).ok()?.with_timezone(&Utc);
    Some(at.to_rfc3339_opts(SecondsFormat::Secs, true))
}

/// Two Google-shaped times that are the same moment, in the same zone.
fn same_time(a: &Value, b: &Value) -> bool {
    place_in(a).is_some() && place_in(a) == place_in(b) && a.get("timeZone") == b.get("timeZone")
}

fn cancelled(event: &Component) -> bool {
    ics::find(&event.lines(), "STATUS").is_some_and(|s| s.trim().eq_ignore_ascii_case("CANCELLED"))
}

fn utc(at: DateTime<Utc>) -> String {
    at.format("%Y%m%dT%H%M%SZ").to_string()
}

/// Say the event changed at `now`, as every program that shares the file expects.
fn stamp(event: &mut Component, now: DateTime<Utc>) {
    for name in ["DTSTAMP", "LAST-MODIFIED"] {
        event.set(name, Some(format!("{name}:{}", utc(now))));
    }
    let turn = ics::find(&event.lines(), "SEQUENCE")
        .and_then(|n| n.trim().parse::<u32>().ok())
        .map_or(0, |n| n.saturating_add(1));
    event.set("SEQUENCE", Some(format!("SEQUENCE:{turn}")));
}

/// Put `new` where `old` is in the file, or take `old` out.
fn put_event(file: &mut Component, old: &Component, new: Option<Component>) {
    let at = file
        .items
        .iter()
        .position(|item| matches!(item, Item::Part(part) if part == old));
    match (at, new) {
        (Some(at), Some(new)) => file.items[at] = Item::Part(new),
        (Some(at), None) => {
            file.items.remove(at);
        }
        (None, _) => {}
    }
}

/// Describe every zone `event`'s times are in that the file doesn't describe yet, before its events.
fn describe_zones(file: &mut Component, event: &Component) {
    let lines = event.lines();
    for name in ["DTSTART", "DTEND", "RECURRENCE-ID"] {
        let Some((params, value)) = ics::find_prop(&lines, name) else {
            continue;
        };
        let (Clock::Named(zone), Some(tzid)) =
            (clock_of(params, value), ics::param(params, "TZID"))
        else {
            continue;
        };
        let known = file
            .parts("VTIMEZONE")
            .any(|z| ics::find(&z.lines(), "TZID") == Some(tzid));
        let Some(day) = value
            .get(..8)
            .and_then(|d| NaiveDate::parse_from_str(d, "%Y%m%d").ok())
            .filter(|_| !known)
        else {
            continue;
        };
        let at = file
            .items
            .iter()
            .position(|item| matches!(item, Item::Part(part) if part.is(EVENT)))
            .unwrap_or(file.items.len());
        file.items.insert(at, Item::Part(zone::describe(zone, day)));
    }
}

/// `name` for the occurrence of `series` at `place`, written the way the series writes its own start.
fn line_at(name: &str, series: &Component, place: &str, here: Tz) -> Result<String, Refusal> {
    let lines = series.lines();
    let (params, value) = ics::find_prop(&lines, "DTSTART").ok_or(Refusal::Time)?;
    if ics::is_day(params, value) {
        let day: NaiveDate = place.parse().map_err(|_| Refusal::Time)?;
        return Ok(format!("{name};VALUE=DATE:{}", day.format("%Y%m%d")));
    }
    let at = DateTime::parse_from_rfc3339(place)
        .map_err(|_| Refusal::Time)?
        .with_timezone(&Utc);
    let clock = clock_of(params, value);
    let local = at.with_timezone(&clock.zone(here)).naive_local();
    let own: NaiveDateTime =
        NaiveDateTime::parse_from_str(value.trim().trim_end_matches('Z'), "%Y%m%dT%H%M%S")
            .map_err(|_| Refusal::Time)?;
    // An occurrence whose time the clocks skipped is shown an hour on, and is named by the time that
    // never was. A rule can also have times of its own, which PM can't tell from that.
    if local.time() != own.time() {
        return Err(Refusal::SkippedHour);
    }
    let local = local.format("%Y%m%dT%H%M%S");
    match clock {
        Clock::Utc => Ok(format!("{name}:{local}Z")),
        Clock::Floating => Ok(format!("{name}:{local}")),
        Clock::Named(_) => {
            let tzid = ics::param(params, "TZID").unwrap_or_default();
            Ok(format!("{name};TZID={tzid}:{local}"))
        }
        Clock::Unknown => Err(Refusal::Time),
    }
}

/// The `DTEND` of an occurrence that is `when`, written the way the series' (`params`) is.
fn end_line(params: &str, when: When, here: Tz) -> String {
    match when {
        When::Days { end, .. } => format!("DTEND;VALUE=DATE:{}", end.format("%Y%m%d")),
        When::Timed { end, end_clock, .. } => {
            let local = end
                .with_timezone(&end_clock.zone(here))
                .format("%Y%m%dT%H%M%S");
            match (end_clock, ics::param(params, "TZID")) {
                (Clock::Named(_), Some(tzid)) => format!("DTEND;TZID={tzid}:{local}"),
                (Clock::Utc, _) => format!("DTEND:{local}Z"),
                _ => format!("DTEND:{local}"),
            }
        }
    }
}

/// A Google-shaped time as the property `name`: a day, the time on its zone's clock, or UTC for one
/// that names no zone.
fn time_line(name: &str, node: &Value) -> Result<String, Refusal> {
    if let Some(day) = node.get("date").and_then(Value::as_str) {
        let day: NaiveDate = day.parse().map_err(|_| Refusal::Time)?;
        return Ok(format!("{name};VALUE=DATE:{}", day.format("%Y%m%d")));
    }
    let at = node
        .get("dateTime")
        .and_then(Value::as_str)
        .and_then(|at| DateTime::parse_from_rfc3339(at.trim()).ok())
        .ok_or(Refusal::Time)?
        .with_timezone(&Utc);
    let zone = match node.get("timeZone").and_then(Value::as_str) {
        None => Tz::UTC,
        Some(name) => name.parse().map_err(|_| Refusal::Time)?,
    };
    if is_utc(zone) {
        return Ok(format!("{name}:{}", utc(at)));
    }
    let local = at.with_timezone(&zone).naive_local();
    if zone.from_local_datetime(&local).earliest() != Some(at.with_timezone(&zone)) {
        return Err(Refusal::RepeatedHour);
    }
    Ok(format!(
        "{name};TZID={}:{}",
        zone.name(),
        local.format("%Y%m%dT%H%M%S")
    ))
}

fn is_utc(zone: Tz) -> bool {
    matches!(
        zone,
        Tz::UTC | Tz::Etc__UTC | Tz::Etc__UCT | Tz::Etc__Universal | Tz::Etc__Zulu | Tz::Zulu
    )
}

/// A description from the editor as plain words, `None` when it has formatting in it.
fn plain_words(text: &str) -> Option<String> {
    if !description::is_html(text) {
        return Some(text.to_string());
    }
    let mut lines = text.to_string();
    for br in ["<br>", "<br/>", "<br />"] {
        lines = lines.replace(br, "\n");
    }
    let bytes = lines.as_bytes();
    let tag = bytes.iter().enumerate().any(|(at, c)| {
        *c == b'<'
            && bytes
                .get(at + 1)
                .is_some_and(|c| c.is_ascii_alphabetic() || matches!(c, b'/' | b'!'))
    });
    let (words, known) = html::decode(&lines);
    (!tag && known).then_some(words)
}

// --- notifications ---

/// One alarm as Google says a notification. `Err` for one PM can't: at a fixed time (a snoozed one),
/// after the start, or counted from the end. `None` for Apple's note that an event has none.
fn alarm(part: &Component) -> Result<Option<(String, i64)>, ()> {
    let lines = part.lines();
    let action = ics::find(&lines, "ACTION").unwrap_or("").trim();
    if action.eq_ignore_ascii_case("NONE") {
        return Ok(None);
    }
    let (params, value) = ics::find_prop(&lines, "TRIGGER").ok_or(())?;
    let from_end =
        ics::param(params, "RELATED").is_some_and(|related| related.eq_ignore_ascii_case("END"));
    let seconds = ics::parse_duration(value)
        .filter(|_| !from_end)
        .map(|d| d.num_seconds())
        .filter(|s| *s <= 0 && s % 60 == 0)
        .ok_or(())?;
    let method = if action.eq_ignore_ascii_case("EMAIL") {
        "email"
    } else {
        "popup"
    };
    Ok(Some((method.to_string(), -seconds / 60)))
}

fn reminders(event: &Component) -> Value {
    let read: Result<Vec<_>, ()> = event.parts(ALARM).map(alarm).collect();
    let Ok(read) = read else {
        // One the gate reads as "PM can't change these".
        return json!({ "useDefault": false, "overrides": [{}] });
    };
    let mut list: Vec<Value> = Vec::new();
    for (method, minutes) in read.into_iter().flatten() {
        let one = json!({ "method": method, "minutes": minutes });
        if !list.contains(&one) {
            list.push(one);
        }
    }
    json!({ "useDefault": false, "overrides": list })
}

/// Make the event's alarms the ones in `value`: those it has already stay as Apple wrote them.
fn write_reminders(value: &Value, event: &mut Component) -> Result<(), Refusal> {
    if value.is_null() || value.get("useDefault").and_then(Value::as_bool) == Some(true) {
        return Err(Refusal::DefaultReminders);
    }
    let mut wanted = Vec::new();
    for one in value
        .get("overrides")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let method = one.get("method").and_then(Value::as_str);
        let minutes = one
            .get("minutes")
            .and_then(Value::as_i64)
            .ok_or(Refusal::GoogleOnly)?;
        let one = (method.unwrap_or("").to_string(), minutes);
        if !wanted.contains(&one) {
            wanted.push(one);
        }
    }
    let mut held = Vec::new();
    event.items.retain(|item| match item {
        Item::Part(part) if part.is(ALARM) => match alarm(part) {
            Ok(Some(one)) => {
                let keep = wanted.contains(&one);
                held.push(one);
                keep
            }
            Ok(None) | Err(()) => true,
        },
        _ => true,
    });
    for (method, minutes) in wanted.iter().filter(|one| !held.contains(one)) {
        if method != "popup" {
            return Err(Refusal::EmailReminder);
        }
        let mut part = Component::new(ALARM);
        part.add("ACTION:DISPLAY".into());
        part.add("DESCRIPTION:Reminder".into());
        part.add(if *minutes == 0 {
            "TRIGGER:PT0S".into()
        } else {
            format!("TRIGGER:-PT{minutes}M")
        });
        event.items.push(Item::Part(part));
    }
    Ok(())
}

// --- after a change ---

/// `held`, an event read back from iCloud after a change, with what was `sent` said the way it was
/// sent where it means the same: iCloud keeps plain words and writes UTC without naming it.
pub fn as_sent(held: &mut Value, sent: &Map<String, Value>) {
    if let Some(words) = sent.get("description").and_then(Value::as_str) {
        let now = held
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("");
        if plain_words(words).is_some_and(|plain| html::as_lines(plain) == now) {
            held["description"] = json!(words);
        }
    }
    // PM's notes on a part it just made, should iCloud leave lines it doesn't know out of its file.
    if held.get("extendedProperties").is_none() {
        if let Some(notes) = sent.get("extendedProperties") {
            held["extendedProperties"] = notes.clone();
        }
    }
    for key in ["start", "end"] {
        let Some(zone) = sent.get(key).and_then(|node| node.get("timeZone")) else {
            continue;
        };
        let utc = zone
            .as_str()
            .and_then(|z| z.parse().ok())
            .is_some_and(is_utc);
        if utc && held[key].get("dateTime").is_some() {
            held[key]["timeZone"] = zone.clone();
        }
    }
}

#[cfg(test)]
#[path = "event_tests.rs"]
mod tests;
