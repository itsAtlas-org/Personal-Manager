// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A calendar file (`.ics`) someone wants in one of their own calendars (#1493), as the events to make
//! there. Where a feed is shown ([`crate::ics`]), a file's events become the user's own, so they are
//! read whole: a series stays one event with its rule, the occurrences changed on their own come after
//! it, and the ones taken out are named.
//!
//! What is made is in the words every calendar write is asked for in (Google's), and nothing here sends
//! anything. Left out on purpose, as Google's own import does: guests, so that nobody is invited, and
//! the notifications, which are the calendar's own as for any new event.
//!
//! A file is somebody else's text. Every bound of a feed applies, and a rule that couldn't be walked
//! safely leaves its event out with the reason.

use std::collections::HashMap;

use chrono::{DateTime, Duration, NaiveDate, SecondsFormat, Utc};
use chrono_tz::Tz;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::description;
use super::outlook::html::as_lines;
use crate::calendar_recur::spec::describe_lines;
use crate::ics::{
    self, find, find_prop, find_props, is_day, is_prop, param, parse_any, parse_duration, place_of,
    rule_dates, rule_is_walkable, rule_set, series_start, series_zone, unescape, unfold, until_of,
    value_colon, vevents, MAX_RULE_LINES, MAX_VEVENTS,
};
use crate::windows_zones;

/// The largest file PM reads: what a feed may send.
pub const MAX_BYTES: u64 = 10 * 1024 * 1024;
/// The most text Google keeps in a description.
const MAX_DESCRIPTION: usize = 8192;
/// The details an occurrence changed on its own may have of its own, beside its time.
const DETAILS: [&str; 5] = [
    "summary",
    "location",
    "description",
    "transparency",
    "visibility",
];

/// One event to make, a repeating one with everything that was changed in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Incoming {
    /// The file's own id for it, or one worked out from its text when it has none. Never shown.
    pub uid: String,
    pub title: String,
    /// The new event in Google's words, without an id.
    pub body: Map<String, Value>,
    /// A day, or an instant in UTC, as PM's rows write one.
    pub start: String,
    pub all_day: bool,
    /// How it repeats, in words.
    pub repeats: Option<String>,
    /// The occurrences taken out, each by the start it has in the series.
    pub taken_out: Vec<String>,
    /// The same as the one line a service that takes them with the rule wants.
    pub taken_out_line: Option<String>,
    pub changed: Vec<Changed>,
}

/// An occurrence changed on its own.
#[derive(Debug, Clone, PartialEq)]
pub struct Changed {
    /// The start it has in the series.
    pub place: String,
    /// What is different about it.
    pub body: Map<String, Value>,
}

/// Why an event of the file isn't brought in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// It has no start PM can read.
    Time,
    /// It repeats in a way PM can't write.
    Repeat,
    /// The file says it was called off.
    Cancelled,
    /// A change to one occurrence "and all that follow", kept in the series' own entry.
    FromThenOn,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct LeftOut {
    pub title: String,
    pub why: Why,
}

/// What is in a file.
#[derive(Debug, Default, PartialEq)]
pub struct Contents {
    pub events: Vec<Incoming>,
    pub left_out: Vec<LeftOut>,
    /// How many events have guests, who aren't brought along.
    pub with_guests: usize,
    /// How many events name a time zone PM doesn't know, and are read in the user's.
    pub unknown_zones: usize,
    /// The file ends in the middle of an event, or has more than PM reads.
    pub cut_short: bool,
}

/// A time as the file has it: a day, or an instant with the zone it is kept in.
#[derive(Clone, Copy, PartialEq)]
enum At {
    Day(NaiveDate),
    Time(DateTime<Utc>, Tz),
}

impl At {
    fn node(self) -> Value {
        match self {
            At::Day(day) => json!({ "date": day.format("%Y-%m-%d").to_string() }),
            At::Time(at, zone) => json!({
                "dateTime": at.with_timezone(&zone).to_rfc3339_opts(SecondsFormat::Secs, false),
                "timeZone": zone.name(),
            }),
        }
    }

    fn place(self) -> String {
        match self {
            At::Day(day) => day.format("%Y-%m-%d").to_string(),
            At::Time(at, _) => at.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        }
    }
}

/// What is in the calendar file `text`, `None` for a file that is no calendar. `here` is the user's
/// zone, which a time without one is read in unless the file names its own.
pub fn read(text: &str, here: Tz) -> Option<Contents> {
    let lines = unfold(text.trim_start_matches('\u{feff}'));
    if !lines
        .iter()
        .any(|l| l.trim().eq_ignore_ascii_case("BEGIN:VCALENDAR"))
    {
        return None;
    }
    let here = find(&lines, "X-WR-TIMEZONE")
        .and_then(|name| zone_named(name, here))
        .unwrap_or(here);
    // Google keeps a description's formatting in its files; any other app's are words.
    let formatted = find(&lines, "PRODID").is_some_and(|id| id.contains("Google Inc"));
    let (blocks, whole) = vevents(&lines);
    let mut out = Contents {
        cut_short: !whole || blocks.len() > MAX_VEVENTS,
        ..Contents::default()
    };

    // By the file's ids, in the file's order.
    let mut order: Vec<String> = Vec::new();
    let mut by_id: HashMap<String, Vec<Vec<String>>> = HashMap::new();
    for block in blocks.into_iter().take(MAX_VEVENTS) {
        let (block, unknown) = with_known_zones(block, here);
        out.unknown_zones += usize::from(unknown);
        out.with_guests += usize::from(find(&block, "ATTENDEE").is_some());
        let uid = match find(&block, "UID").map(str::trim) {
            Some(uid) if !uid.is_empty() => uid.to_string(),
            _ => format!("text-{}", hash(&block.join("\n"))),
        };
        let group = by_id.entry(uid.clone()).or_default();
        if group.is_empty() {
            order.push(uid);
        }
        group.push(block);
    }
    for uid in order {
        let group = by_id.remove(&uid).unwrap_or_default();
        take(&uid, group, here, formatted, &mut out);
    }
    Some(out)
}

/// The entries the file has under one id: an event, and for a series its changed occurrences.
fn take(uid: &str, group: Vec<Vec<String>>, here: Tz, formatted: bool, out: &mut Contents) {
    let (own, main): (Vec<_>, Vec<_>) = group
        .into_iter()
        .partition(|block| find(block, "RECURRENCE-ID").is_some());
    // A file with an event twice means its latest version.
    let version = |block: &[String]| {
        find(block, "SEQUENCE")
            .and_then(|n| n.trim().parse::<u32>().ok())
            .unwrap_or(0)
    };
    let Some(main) = main.into_iter().max_by_key(|block| version(block)) else {
        // Occurrences without their series, as an invitation to a single one is: events of their own.
        for block in own {
            if called_off(&block) {
                continue;
            }
            let place = place_in_series(&block, here).unwrap_or_default();
            match event(&format!("{uid}\n{place}"), &block, here, formatted) {
                Ok(event) => out.events.push(event),
                Err(why) => out.left_out.push(left_out(&block, why)),
            }
        }
        return;
    };
    if called_off(&main) {
        out.left_out.push(left_out(&main, Why::Cancelled));
        return;
    }
    let mut event = match event(uid, &main, here, formatted) {
        Ok(event) => event,
        Err(why) => return out.left_out.push(left_out(&main, why)),
    };
    for block in own {
        let (params, _) = find_prop(&block, "RECURRENCE-ID").unwrap_or_default();
        if param(params, "RANGE").is_some() {
            out.left_out.push(left_out(&block, Why::FromThenOn));
            continue;
        }
        let Some(place) = place_in_series(&block, here) else {
            out.left_out.push(left_out(&block, Why::Time));
            continue;
        };
        if called_off(&block) {
            event.taken_out.push(place);
            continue;
        }
        match changes(&event, &main, &block, &place, here, formatted) {
            Some(body) if body.is_empty() => {}
            Some(body) => event.changed.push(Changed { place, body }),
            None => out.left_out.push(left_out(&block, Why::Time)),
        }
    }
    event.taken_out.sort();
    event.taken_out.dedup();
    // One taken out after it was changed is out.
    let gone = std::mem::take(&mut event.changed)
        .into_iter()
        .filter(|changed| event.taken_out.binary_search(&changed.place).is_err())
        .collect();
    event.changed = gone;
    event.taken_out_line = dates_line("EXDATE", &event.taken_out, &main, here);
    out.events.push(event);
}

fn left_out(block: &[String], why: Why) -> LeftOut {
    LeftOut {
        title: words(block, "SUMMARY"),
        why,
    }
}

fn called_off(block: &[String]) -> bool {
    find(block, "STATUS").is_some_and(|s| s.trim().eq_ignore_ascii_case("CANCELLED"))
}

fn words(block: &[String], name: &str) -> String {
    find(block, name).map(unescape).unwrap_or_default()
}

/// One entry as a new event.
fn event(uid: &str, block: &[String], here: Tz, formatted: bool) -> Result<Incoming, Why> {
    let (start, end) = when(block, here).ok_or(Why::Time)?;
    let title = words(block, "SUMMARY");
    let mut body: Map<String, Value> = details(block, formatted)
        .into_iter()
        .filter_map(|(key, value)| Some((key.to_string(), json!(value?))))
        .collect();
    body.insert("start".into(), start.node());
    body.insert("end".into(), end.node());
    let mut taken_out = Vec::new();
    let mut repeats = None;
    let repeating = find(block, "RECURRENCE-ID").is_none()
        && ["RRULE", "RDATE"].iter().any(|p| find(block, p).is_some());
    if repeating {
        let lines = repeat_lines(block, start, here).ok_or(Why::Repeat)?;
        let (params, value) = find_prop(block, "DTSTART").ok_or(Why::Time)?;
        repeats = series_start(params, value, is_day(params, value), here)
            .map(|start| describe_lines(&lines, &start));
        body.insert("recurrence".into(), json!(lines));
        taken_out = ics::left_out(block, here);
    }
    Ok(Incoming {
        uid: uid.to_string(),
        title,
        body,
        start: start.place(),
        all_day: matches!(start, At::Day(_)),
        repeats,
        taken_out,
        taken_out_line: None,
        changed: Vec::new(),
    })
}

/// When an entry starts and ends. One with no end is a day, or a moment (RFC 5545 section 3.6.1).
fn when(block: &[String], here: Tz) -> Option<(At, At)> {
    let (params, value) = find_prop(block, "DTSTART")?;
    let end = find_prop(block, "DTEND");
    let length = find(block, "DURATION").and_then(parse_duration);
    if is_day(params, value) {
        let day = |v: &str| NaiveDate::parse_from_str(v.trim().get(..8)?, "%Y%m%d").ok();
        let start = day(value)?;
        let end = end
            .and_then(|(_, v)| day(v))
            .or_else(|| start.checked_add_signed(length?))
            .filter(|end| *end > start)
            .or_else(|| start.succ_opt())?;
        return Some((At::Day(start), At::Day(end)));
    }
    // A time in UTC is shown in the user's zone, unless the event repeats: it then repeats in UTC.
    let repeats = find(block, "RRULE").is_some() || find(block, "RECURRENCE-ID").is_some();
    let zone_of = |params: &str, v: &str| match series_zone(params, v, false, here) {
        Tz::UTC if !repeats => here,
        zone => zone,
    };
    let at = |params: &str, v: &str| parse_any(v, param(params, "TZID"), false, here);
    let start = at(params, value)?;
    let zone = zone_of(params, value);
    let (end, end_zone) = match end.and_then(|(p, v)| Some((at(p, v)?, zone_of(p, v)))) {
        Some(end) => end,
        None => (
            start.checked_add_signed(length.unwrap_or_else(Duration::zero))?,
            zone,
        ),
    };
    Some((
        At::Time(start, zone),
        At::Time(end.max(start), if end < start { zone } else { end_zone }),
    ))
}

/// Where a changed occurrence stood in its series.
fn place_in_series(block: &[String], here: Tz) -> Option<String> {
    let (params, value) = find_prop(block, "RECURRENCE-ID")?;
    place_of(params, value, here)
}

/// An entry's details, `None` for one it has nothing for.
fn details(block: &[String], formatted: bool) -> [(&'static str, Option<String>); 5] {
    let filled = |name: &str| Some(words(block, name)).filter(|w| !w.trim().is_empty());
    let free = find(block, "TRANSP").is_some_and(|t| t.trim().eq_ignore_ascii_case("TRANSPARENT"));
    let class = find(block, "CLASS").unwrap_or("").trim();
    let private = ["PRIVATE", "CONFIDENTIAL"]
        .iter()
        .any(|c| class.eq_ignore_ascii_case(c));
    let [summary, location, text, transparency, visibility] = DETAILS;
    [
        (summary, filled("SUMMARY")),
        (location, filled("LOCATION")),
        (text, about(block, formatted)),
        (transparency, free.then(|| "transparent".into())),
        (visibility, private.then(|| "private".into())),
    ]
}

/// An entry's description, with the link and the video call it names beside it where the text doesn't.
fn about(block: &[String], formatted: bool) -> Option<String> {
    let text = words(block, "DESCRIPTION");
    let formatted = formatted && description::is_html(&text);
    let mut text = if formatted { text } else { as_lines(text) };
    let html = description::is_html(&text);
    for name in ["URL", "X-GOOGLE-CONFERENCE"] {
        let link = find(block, name).unwrap_or("").trim();
        let web = ["https://", "http://"].iter().any(|s| link.starts_with(s));
        let plain = !link
            .chars()
            .any(|c| c.is_whitespace() || "<>\"&".contains(c));
        if web && plain && !text.contains(link) {
            if !text.is_empty() {
                text.push_str(if html { "<br>" } else { "\n" });
            }
            text.push_str(link);
        }
    }
    let text: String = text.chars().take(MAX_DESCRIPTION).collect();
    (!text.trim().is_empty()).then_some(text)
}

/// What the changed occurrence `block` has that the one the series `main` makes at `place` hasn't.
/// `None` when its time can't be read.
fn changes(
    event: &Incoming,
    main: &[String],
    block: &[String],
    place: &str,
    here: Tz,
    formatted: bool,
) -> Option<Map<String, Value>> {
    let mut body = Map::new();
    for (key, value) in details(block, formatted) {
        let value = value.map_or(Value::Null, Value::from);
        if event.body.get(key).unwrap_or(&Value::Null) != &value {
            // What a series says for every occurrence is taken off this one in so many words.
            let back = match key {
                "transparency" => json!("opaque"),
                "visibility" => json!("default"),
                _ => json!(""),
            };
            body.insert(key.into(), if value.is_null() { back } else { value });
        }
    }
    let (start, end) = when(block, here)?;
    let (first, last) = when(main, here)?;
    let length = |from: At, to: At| match (from, to) {
        (At::Day(a), At::Day(b)) => Some(b - a),
        (At::Time(a, _), At::Time(b, _)) => Some(b - a),
        _ => None,
    };
    let as_the_series = start.place() == place && length(start, end) == length(first, last);
    if !as_the_series {
        body.insert("start".into(), start.node());
        body.insert("end".into(), end.node());
    }
    Some(body)
}

/// A series' rule lines, with every date in them written the way its start is. `None` for a repeat
/// that can't be walked, or that PM couldn't read back.
fn repeat_lines(block: &[String], start: At, here: Tz) -> Option<Vec<String>> {
    let rules: Vec<&String> = block.iter().filter(|l| is_prop(l, "RRULE")).collect();
    if rules.len() > MAX_RULE_LINES
        || !rules.iter().all(|l| rule_is_walkable(l))
        || find(block, "EXRULE").is_some()
    {
        return None;
    }
    let (params, value) = find_prop(block, "DTSTART")?;
    let all_day = is_day(params, value);
    let zone = series_zone(params, value, all_day, here);
    if !rules.is_empty() && rule_set(block, here, all_day).is_none() {
        return None;
    }
    let mut lines: Vec<String> = find_props(block, "RRULE")
        .into_iter()
        .map(|(_, rule)| {
            let parts: Vec<String> = rule
                .trim()
                .split(';')
                .filter(|part| !part.trim().is_empty())
                .map(|part| match until_of(part, all_day, zone) {
                    Some(until) if all_day => {
                        format!("UNTIL={}", until.with_timezone(&zone).format("%Y%m%d"))
                    }
                    Some(until) => format!("UNTIL={}", until.format("%Y%m%dT%H%M%SZ")),
                    None => part.trim().to_string(),
                })
                .collect();
            format!("RRULE:{}", parts.join(";"))
        })
        .collect();
    if lines.iter().any(|l| l.chars().any(char::is_control)) {
        return None;
    }
    let more: Vec<String> = rule_dates(block, "RDATE", all_day, zone)
        .into_iter()
        .map(|at| match start {
            At::Day(_) => At::Day(at.with_timezone(&zone).date_naive()).place(),
            At::Time(..) => At::Time(at, zone).place(),
        })
        .collect();
    lines.extend(dates_line("RDATE", &more, block, here));
    (!lines.is_empty()).then_some(lines)
}

/// `places` in the series `main` as one `RDATE` or `EXDATE` line, in the series' own zone as Google
/// writes one.
fn dates_line(name: &str, places: &[String], main: &[String], here: Tz) -> Option<String> {
    if places.is_empty() {
        return None;
    }
    let (params, value) = find_prop(main, "DTSTART")?;
    if is_day(params, value) {
        let days: Vec<String> = places.iter().map(|p| p.replace('-', "")).collect();
        return Some(format!("{name};VALUE=DATE:{}", days.join(",")));
    }
    let zone = series_zone(params, value, false, here);
    let utc = zone == Tz::UTC;
    let times: Vec<String> = places
        .iter()
        .filter_map(|p| DateTime::parse_from_rfc3339(p).ok())
        .map(|at| {
            let at = at.with_timezone(&zone);
            let form = if utc {
                "%Y%m%dT%H%M%SZ"
            } else {
                "%Y%m%dT%H%M%S"
            };
            at.format(form).to_string()
        })
        .collect();
    let head = if utc {
        name.to_string()
    } else {
        format!("{name};TZID={}", zone.name())
    };
    Some(format!("{head}:{}", times.join(",")))
}

// --- zones ---

/// The zone a file means by `name`: its own name, Windows' (Outlook writes those), or one with a
/// path in front, as older apps do (`/mozilla.org/20050126_1/Europe/London`).
fn zone_named(name: &str, here: Tz) -> Option<Tz> {
    let name = name.trim().trim_matches('"');
    windows_zones::zone_of(name, here).or_else(|| {
        let parts: Vec<&str> = name.split('/').collect();
        [3, 2]
            .into_iter()
            .filter(|n| parts.len() > *n)
            .find_map(|n| parts[parts.len() - n..].join("/").parse().ok())
    })
}

/// `block` with every zone in it named as PM knows it, and whether one was left that PM doesn't: its
/// times are read in the user's zone.
fn with_known_zones(block: Vec<String>, here: Tz) -> (Vec<String>, bool) {
    const TIMES: [&str; 5] = ["DTSTART", "DTEND", "RECURRENCE-ID", "EXDATE", "RDATE"];
    let mut unknown = false;
    let block = block
        .into_iter()
        .map(|line| {
            let Some(name) = TIMES.iter().find(|name| is_prop(&line, name)) else {
                return line;
            };
            let Some(at) = value_colon(&line) else {
                return line;
            };
            let (head, value) = (&line[..at], &line[at + 1..]);
            let params = head.split_once(';').map_or("", |(_, p)| p);
            let Some(named) = param(params, "TZID").map(str::to_string) else {
                return line;
            };
            // The rest of a time's parameters say what PM reads anyway, all but a day's.
            let day = param(params, "VALUE").map(|v| format!(";VALUE={v}"));
            let range = param(params, "RANGE").map(|v| format!(";RANGE={v}"));
            let rest = format!("{}{}", day.unwrap_or_default(), range.unwrap_or_default());
            match zone_named(&named, here) {
                Some(zone) => format!("{name};TZID={}{rest}:{value}", zone.name()),
                None => {
                    unknown = true;
                    format!("{name}{rest}:{value}")
                }
            }
        })
        .collect();
    (block, unknown)
}

// --- ids ---

fn hash(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))[..32].to_string()
}

/// The id PM gives the file's event `uid` in the calendar `calendar`: always the same one, so the same
/// file twice makes nothing twice. `turn` counts on past ids whose event was deleted since, which a
/// calendar never gives out again.
pub fn event_id(calendar: &str, uid: &str, turn: u32) -> String {
    hash(&format!("pm-ics\n{calendar}\n{uid}\n{turn}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HERE: Tz = Tz::Europe__London;

    fn file(events: &str) -> String {
        format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Other//EN\r\n{events}END:VCALENDAR\r\n"
        )
    }

    fn entry(lines: &[&str]) -> String {
        format!("BEGIN:VEVENT\r\n{}\r\nEND:VEVENT\r\n", lines.join("\r\n"))
    }

    fn only(events: &str) -> Incoming {
        let read = read(&file(events), HERE).unwrap();
        assert!(read.left_out.is_empty() && !read.cut_short, "{read:?}");
        assert_eq!(read.events.len(), 1, "{read:?}");
        read.events.into_iter().next().unwrap()
    }

    #[test]
    fn an_event_keeps_its_time_and_zone_and_loses_its_guests_and_alarms() {
        let text = file(&entry(&[
            "UID:one@example.com",
            "SUMMARY:Lunch\\, outside",
            "LOCATION:The park",
            "DESCRIPTION:Bring a <blanket>\\nand tea",
            "URL:https://example.com/lunch",
            "DTSTART;TZID=America/New_York:20260703T120000",
            "DTEND;TZID=America/New_York:20260703T130000",
            "TRANSP:TRANSPARENT",
            "CLASS:CONFIDENTIAL",
            "ORGANIZER:mailto:ana@example.com",
            "ATTENDEE:mailto:ben@example.com",
            "BEGIN:VALARM",
            "TRIGGER:-PT5M",
            "DESCRIPTION:Alarm",
            "END:VALARM",
        ]));
        let read = read(&text, HERE).unwrap();
        assert_eq!(read.with_guests, 1);
        let event = &read.events[0];
        assert_eq!(
            Value::Object(event.body.clone()),
            json!({
                "summary": "Lunch, outside",
                "location": "The park",
                // Another app's words stay words: a "<" in them is no formatting.
                "description": "Bring a &lt;blanket&gt;<br>and tea<br>https://example.com/lunch",
                "start": { "dateTime": "2026-07-03T12:00:00-04:00", "timeZone": "America/New_York" },
                "end": { "dateTime": "2026-07-03T13:00:00-04:00", "timeZone": "America/New_York" },
                "transparency": "transparent",
                "visibility": "private",
            })
        );
        assert_eq!(
            (event.start.as_str(), event.all_day),
            ("2026-07-03T16:00:00Z", false)
        );
    }

    #[test]
    fn a_day_a_moment_and_a_length_are_read() {
        let day = only(&entry(&["UID:a", "DTSTART;VALUE=DATE:20260703"]));
        assert_eq!(day.body["start"], json!({ "date": "2026-07-03" }));
        assert_eq!(day.body["end"], json!({ "date": "2026-07-04" }));
        assert!(day.all_day && day.title.is_empty());
        let moment = only(&entry(&["UID:a", "DTSTART:20260703T110000Z"]));
        // A time in UTC is shown in the user's zone.
        assert_eq!(
            moment.body["start"]["dateTime"],
            "2026-07-03T12:00:00+01:00"
        );
        assert_eq!(moment.body["start"], moment.body["end"]);
        let long = only(&entry(&[
            "UID:a",
            "DTSTART:20260703T090000",
            "DURATION:PT90M",
        ]));
        assert_eq!(long.body["end"]["dateTime"], "2026-07-03T10:30:00+01:00");
    }

    #[test]
    fn a_series_keeps_its_rule_and_everything_changed_in_it() {
        let series = [
            entry(&[
                "UID:s",
                "SUMMARY:Choir",
                "LOCATION:Hall",
                "DTSTART;TZID=Europe/London:20261020T190000",
                "DTEND;TZID=Europe/London:20261020T200000",
                "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261231",
                "EXDATE;TZID=Europe/London:20261027T190000",
            ]),
            // Moved, renamed, and its place taken away.
            entry(&[
                "UID:s",
                "RECURRENCE-ID;TZID=Europe/London:20261103T190000",
                "SUMMARY:Choir, concert",
                "DTSTART;TZID=Europe/London:20261104T190000",
                "DTEND;TZID=Europe/London:20261104T210000",
            ]),
            entry(&[
                "UID:s",
                "RECURRENCE-ID:20261110T190000Z",
                "STATUS:CANCELLED",
                "DTSTART:20261110T190000Z",
            ]),
            // The same as the series in everything PM keeps.
            entry(&[
                "UID:s",
                "RECURRENCE-ID:20261117T190000Z",
                "SUMMARY:Choir",
                "LOCATION:Hall",
                "DTSTART:20261117T190000Z",
                "DTEND:20261117T200000Z",
            ]),
        ]
        .concat();
        let event = only(&series);
        assert_eq!(
            event.body["recurrence"],
            json!(["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261231T235959Z"])
        );
        assert!(event.repeats.is_some());
        assert_eq!(
            event.taken_out,
            ["2026-10-27T19:00:00Z", "2026-11-10T19:00:00Z"]
        );
        assert_eq!(
            event.taken_out_line.as_deref(),
            Some("EXDATE;TZID=Europe/London:20261027T190000,20261110T190000")
        );
        assert_eq!(event.changed.len(), 1, "{:?}", event.changed);
        assert_eq!(event.changed[0].place, "2026-11-03T19:00:00Z");
        assert_eq!(
            Value::Object(event.changed[0].body.clone()),
            json!({
                "summary": "Choir, concert",
                "location": "",
                "start": { "dateTime": "2026-11-04T19:00:00+00:00", "timeZone": "Europe/London" },
                "end": { "dateTime": "2026-11-04T21:00:00+00:00", "timeZone": "Europe/London" },
            })
        );
    }

    #[test]
    fn a_series_of_days_has_its_dates_written_as_days() {
        let event = only(&entry(&[
            "UID:d",
            "DTSTART;VALUE=DATE:20260101",
            "RRULE:FREQ=MONTHLY;UNTIL=20260601",
            "RDATE;VALUE=DATE:20260115",
            "EXDATE;VALUE=DATE:20260301,20260401",
        ]));
        assert_eq!(
            event.body["recurrence"],
            json!([
                "RRULE:FREQ=MONTHLY;UNTIL=20260601",
                "RDATE;VALUE=DATE:20260115"
            ])
        );
        assert_eq!(
            event.taken_out_line.as_deref(),
            Some("EXDATE;VALUE=DATE:20260301,20260401")
        );
        assert_eq!(event.taken_out, ["2026-03-01", "2026-04-01"]);
    }

    #[test]
    fn zones_are_known_by_every_name_files_use() {
        for (name, offset) in [
            ("W. Europe Standard Time", "+02:00"),
            ("\"Europe/Berlin\"", "+02:00"),
            ("/mozilla.org/20050126_1/Europe/Berlin", "+02:00"),
            (
                "/freeassociation.sourceforge.net/America/Argentina/Salta",
                "-03:00",
            ),
        ] {
            let event = only(&entry(&[
                "UID:z",
                &format!("DTSTART;TZID={name}:20260703T090000"),
            ]));
            let at = event.body["start"]["dateTime"]
                .as_str()
                .unwrap()
                .to_string();
            assert_eq!(at, format!("2026-07-03T09:00:00{offset}"), "{name}");
        }
        let odd = file(&entry(&[
            "UID:z",
            "DTSTART;TZID=Ship's clock:20260703T090000",
        ]));
        let read = read(&odd, HERE).unwrap();
        assert_eq!(read.unknown_zones, 1);
        assert_eq!(read.events[0].body["start"]["timeZone"], "Europe/London");
    }

    /// A time with no zone is in the file's, when the file says one.
    #[test]
    fn a_files_own_zone_holds_for_times_without_one() {
        let text = file(&entry(&["UID:f", "DTSTART:20260703T090000"]))
            .replace("VERSION:2.0", "VERSION:2.0\r\nX-WR-TIMEZONE:Asia/Tokyo");
        let read = read(&text, HERE).unwrap();
        assert_eq!(read.events[0].start, "2026-07-03T00:00:00Z");
    }

    #[test]
    fn what_cant_be_brought_in_is_named_with_its_reason() {
        let text = file(
            &[
                entry(&["UID:1", "SUMMARY:No time"]),
                entry(&[
                    "UID:2",
                    "SUMMARY:Every second",
                    "DTSTART:20260101T000000Z",
                    "RRULE:FREQ=SECONDLY",
                ]),
                entry(&[
                    "UID:3",
                    "SUMMARY:Off",
                    "DTSTART:20260101T000000Z",
                    "STATUS:CANCELLED",
                ]),
                entry(&[
                    "UID:4",
                    "SUMMARY:Kept",
                    "DTSTART:20260101T000000Z",
                    "RRULE:FREQ=DAILY;COUNT=5",
                ]),
                entry(&[
                    "UID:4",
                    "SUMMARY:Later ones",
                    "RECURRENCE-ID;RANGE=THISANDFUTURE:20260103T000000Z",
                    "DTSTART:20260103T010000Z",
                ]),
            ]
            .concat(),
        );
        let read = read(&text, HERE).unwrap();
        let why: Vec<(&str, Why)> = read
            .left_out
            .iter()
            .map(|l| (l.title.as_str(), l.why))
            .collect();
        assert_eq!(
            why,
            [
                ("No time", Why::Time),
                ("Every second", Why::Repeat),
                ("Off", Why::Cancelled),
                ("Later ones", Why::FromThenOn),
            ]
        );
        assert_eq!(read.events.len(), 1);
    }

    /// An entry with no id has the same one each time, and an occurrence without its series is an event
    /// of its own.
    #[test]
    fn every_entry_has_an_id_that_stays() {
        let text = file(
            &[
                entry(&["SUMMARY:Nameless", "DTSTART:20260101T000000Z"]),
                entry(&[
                    "UID:s",
                    "RECURRENCE-ID:20260103T000000Z",
                    "DTSTART:20260103T010000Z",
                ]),
                entry(&[
                    "UID:s",
                    "RECURRENCE-ID:20260104T000000Z",
                    "DTSTART:20260104T010000Z",
                ]),
            ]
            .concat(),
        );
        let ids = |text: &str| -> Vec<String> {
            let events = read(text, HERE).unwrap().events;
            events.into_iter().map(|e| e.uid).collect()
        };
        let first = ids(&text);
        assert_eq!(first.len(), 3);
        assert_eq!(first, ids(&text));
        assert_eq!(first[1], "s\n2026-01-03T00:00:00Z");
        let id = event_id("c", "s", 0);
        assert!(id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(id, event_id("c", "s", 0));
        for other in [
            event_id("c", "s", 1),
            event_id("d", "s", 0),
            event_id("c", "t", 0),
        ] {
            assert_ne!(id, other);
        }
    }

    #[test]
    fn a_file_cut_off_says_so_and_another_kind_of_file_is_no_calendar() {
        let whole = file(&entry(&["UID:a", "DTSTART:20260101T000000Z"]));
        let cut = format!(
            "{}BEGIN:VEVENT\r\nUID:b",
            whole.replace("END:VCALENDAR\r\n", "")
        );
        let read_cut = read(&cut, HERE).unwrap();
        assert!(read_cut.cut_short && read_cut.events.len() == 1);
        assert!(read("BEGIN:VCARD\r\nEND:VCARD\r\n", HERE).is_none());
        // With the mark some apps put in front of a text file.
        assert!(read(&format!("\u{feff}{whole}"), HERE).is_some());
    }

    /// Google's own files keep a description's formatting.
    #[test]
    fn googles_formatting_stays_formatting() {
        let text = file(&entry(&[
            "UID:g",
            "DTSTART:20260101T000000Z",
            "DESCRIPTION:<b>Bold</b>",
        ]));
        let plain = read(&text, HERE).unwrap();
        assert_eq!(
            plain.events[0].body["description"],
            "&lt;b&gt;Bold&lt;/b&gt;"
        );
        let google = text.replace("-//Other//EN", "-//Google Inc//Google Calendar 70.9054//EN");
        let kept = read(&google, HERE).unwrap();
        assert_eq!(kept.events[0].body["description"], "<b>Bold</b>");
    }
}
