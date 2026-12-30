// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a mod's list of repeating things comes to in the person's Google Calendar (#1405): the rules, and
//! what PM remembers. Nothing here sends anything. `commands/calendar_edit/mod_sync.rs` does, on the one
//! path a calendar write has (INVARIANTS.md I-22).
//!
//! **A mod never writes.** It hands PM a list ([`Item`]) with `calendar.sync.set`, and that is all it can do.
//! Whether anything is synced, and to which calendar, is the person's answer in PM's own window.
//!
//! **One repeating event for each item**, all day long, free and not busy. PM's lines stand in its description between
//! two marks ([`block`]), so a person can read them and PM can read them back; whatever else the
//! description says is left as it is.
//!
//! **PM touches only events it made or the person linked**: the ones in [`State::links`]. An event PM made
//! also carries the mod and the item in its private properties, which is how one is found again after an
//! answer that never came, or by the same list turned on a second time.
//!
//! **What somebody changed in Google is never written over** ([`decide`]): it is kept as an [`Edit`], the mod
//! offers it to the person, and until they answer PM leaves that event alone.

use std::collections::BTreeMap;

use chrono::{Datelike, Days, NaiveDate};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::calendar_recur::lines::{self, weekday_code};
use crate::calendar_recur::SeriesStart;
use crate::calendar_repeats::{Rhythm, Unit};
use crate::db;
use crate::error::{Error, Result};

/// The most items one mod may hand over.
pub const ITEMS_MAX: usize = 300;
pub const KEY_MAX_CHARS: usize = 64;
pub const TITLE_MAX_CHARS: usize = 200;
pub const LINES_MAX: usize = 12;
pub const LINE_MAX_CHARS: usize = 400;

/// More deletes than this in one go wait for the person's yes, unless they are few beside what stays: a mod
/// that lost its list must not empty a calendar.
const DELETES_UNASKED: usize = 3;

/// The private properties PM puts on an event: which mod's it is, and which of its items.
pub const MOD_PROPERTY: &str = "pmMod";
pub const KEY_PROPERTY: &str = "pmKey";
/// On an event PM made, and never on one the person linked.
pub const MADE_PROPERTY: &str = "pmMade";

/// How PM's part of a description begins (after the mod's name) and ends.
const HEAD_END: &str = ", kept up to date by PM]";
const TAIL: &str = "[end of the part PM writes]";

/// One thing a mod wants to see in the calendar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    /// The mod's own name for it.
    pub key: String,
    pub title: String,
    /// The day it is counted from (`YYYY-MM-DD`): from the 31st, a shorter month has it on its last day.
    pub start: String,
    pub repeat: Rhythm,
    /// What the description says, a line each.
    #[serde(default)]
    pub lines: Vec<String>,
    /// The calendar's own id of the event it came from (`calendar.picked`), so the person can link that one.
    #[serde(default)]
    pub uid: Option<String>,
}

/// How an event in Google repeats, as far as an [`Item`] can say it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Repeats {
    Every(Rhythm),
    /// It has a last occurrence.
    Ends,
    /// Some other way.
    Other,
}

/// What an event in Google says, as far as PM writes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Seen {
    pub title: String,
    pub start: String,
    pub repeats: Repeats,
    /// PM's lines, or `None` when they aren't there.
    pub lines: Option<Vec<String>>,
}

/// What somebody changed in Google: only what differs both from what was there before and from what the mod
/// says now.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Edit {
    /// It isn't there any more.
    pub gone: bool,
    pub title: Option<String>,
    pub start: Option<String>,
    pub repeats: Option<Repeats>,
    pub lines: Option<Vec<String>>,
}

impl Edit {
    fn gone() -> Self {
        Edit {
            gone: true,
            ..Edit::default()
        }
    }
}

/// One event PM made or the person linked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Link {
    /// Google's id of the repeating event.
    pub event: String,
    /// PM made it, so PM may delete it. One the person linked only loses PM's lines.
    pub made: bool,
    /// PM sent it and has not seen it in Google yet.
    #[serde(default)]
    pub sending: bool,
    /// The item as it was last written.
    #[serde(default)]
    pub item: Option<Item>,
    /// The event as PM last left it.
    #[serde(default)]
    pub seen: Option<Seen>,
    /// What was changed in Google and waits for an answer.
    #[serde(default)]
    pub edit: Option<Edit>,
    /// The person chose the mod's version over the change.
    #[serde(default)]
    pub keep: bool,
}

/// What PM remembers of one mod's sync. There is none until the person turns it on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    /// PM's id of the calendar the person chose.
    pub calendar: String,
    pub links: BTreeMap<String, Link>,
    /// The person turned it off and wants PM's events gone: until they are, the list counts as empty.
    pub leaving: bool,
    /// How many deletes wait for a yes.
    pub asks: usize,
    /// Why the last run stopped, in words for the person.
    pub problem: Option<String>,
    /// When a run last ended well (RFC 3339).
    pub last: Option<String>,
}

fn items_setting(mod_id: &str) -> String {
    format!("mod_calendar_items:{mod_id}")
}

fn state_setting(mod_id: &str) -> String {
    format!("mod_calendar_sync:{mod_id}")
}

/// The list `mod_id` handed over last. One PM can't read is no list, which changes nothing in Google
/// (`None`, not an empty one).
pub fn items(conn: &Connection, mod_id: &str) -> Result<Option<Vec<Item>>> {
    Ok(db::get_setting(conn, &items_setting(mod_id))?
        .and_then(|text| serde_json::from_str(&text).ok()))
}

/// Keep `items` as `mod_id`'s list. Answers whether that changed anything.
pub fn set_items(conn: &Connection, mod_id: &str, items: &[Item]) -> Result<bool> {
    let key = items_setting(mod_id);
    let text = written(items)?;
    if db::get_setting(conn, &key)?.as_deref() == Some(text.as_str()) {
        return Ok(false);
    }
    db::set_setting(conn, &key, &text)?;
    Ok(true)
}

/// `mod_id`'s sync, or `None` while it is off.
pub fn state(conn: &Connection, mod_id: &str) -> Result<Option<State>> {
    Ok(db::get_setting(conn, &state_setting(mod_id))?
        .and_then(|text| serde_json::from_str(&text).ok()))
}

pub fn set_state(conn: &Connection, mod_id: &str, state: &State) -> Result<()> {
    db::set_setting(conn, &state_setting(mod_id), &written(state)?)
}

fn written<T: Serialize + ?Sized>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|e| Error::Other(e.to_string()))
}

/// The mods whose sync is on.
pub fn all_on(conn: &Connection) -> Result<Vec<String>> {
    let first = state_setting("");
    let mut stmt =
        conn.prepare("SELECT substr(key, length(?1) + 1) FROM settings WHERE substr(key, 1, length(?1)) = ?1 ORDER BY key")?;
    let ids = stmt.query_map([&first], |r| r.get(0))?;
    Ok(ids.collect::<rusqlite::Result<_>>()?)
}

/// Turn it off: PM forgets the events and leaves them where they are.
pub fn forget_state(conn: &Connection, mod_id: &str) -> rusqlite::Result<()> {
    remove(conn, &state_setting(mod_id))
}

fn remove(conn: &Connection, setting: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM settings WHERE key = ?1", [setting])
        .map(drop)
}

/// The mod is gone: nothing of its sync is kept. Its events stay in the person's calendar.
pub fn forget(conn: &Connection, mod_id: &str) -> rusqlite::Result<()> {
    remove(conn, &items_setting(mod_id))?;
    forget_state(conn, mod_id)
}

/// The settings that hold any mod's list or sync: for a backup that leaves out what mods keep.
pub const ANY_SETTING: &str =
    "substr(key, 1, 19) = 'mod_calendar_items:' OR substr(key, 1, 18) = 'mod_calendar_sync:'";

/// A fingerprint of a list, so that what the person said yes to is what they were shown.
pub fn digest(items: &[Item]) -> String {
    use sha2::{Digest, Sha256};
    let text = serde_json::to_string(items).unwrap_or_default();
    hex::encode(Sha256::digest(text.as_bytes()))
}

// --- the description ---

/// Whether `line` may stand in the block: nothing that could be taken for one of its marks.
pub fn line_ok(line: &str) -> bool {
    !line.contains(HEAD_END) && !line.contains(TAIL)
}

/// PM's part of a description, as plain text.
pub fn block(name: &str, lines: &[String]) -> String {
    let name = name.replace(['[', ']'], "");
    let mut out = format!("[{name}{HEAD_END}");
    for line in lines {
        out.push('\n');
        out.push_str(line);
    }
    out.push('\n');
    out.push_str(TAIL);
    out
}

/// Where PM's part stands in `description`, marks included.
fn block_span(description: &str) -> Option<(usize, usize)> {
    let head = description.find(HEAD_END)?;
    let from = description[..head].rfind('[')?;
    let end = head + description[head..].find(TAIL)? + TAIL.len();
    Some((from, end))
}

/// PM's lines out of `description`, whether Google keeps it as text or as HTML (it turns into HTML when
/// somebody edits it there).
pub fn read_block(description: &str) -> Option<Vec<String>> {
    let text = if is_html(description) {
        plain(description)
    } else {
        description.to_string()
    };
    let (from, end) = block_span(&text)?;
    let inside = &text[from..end - TAIL.len()];
    Some(
        inside
            .lines()
            .skip(1)
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect(),
    )
}

/// `description` with PM's part replaced by `block`, or taken out (`None`). Everything else stays byte for
/// byte, but for the empty lines around the part when it goes.
pub fn with_block(description: &str, block: Option<&str>) -> String {
    let html = is_html(description);
    let new = block.map(|b| if html { to_html(b) } else { b.to_string() });
    let span = block_span(description);
    let gap = if html { "<br><br>" } else { "\n\n" };
    match (span, new) {
        (Some((from, end)), Some(new)) => {
            format!("{}{new}{}", &description[..from], &description[end..])
        }
        (Some((from, end)), None) => {
            let before = trim_gap(&description[..from], html);
            let after = description[end..].trim_start_matches(['\n', '\r', ' ']);
            match (before.is_empty(), after.is_empty()) {
                (true, _) => after.to_string(),
                (_, true) => before.to_string(),
                _ => format!("{before}{gap}{after}"),
            }
        }
        (None, Some(new)) if description.trim().is_empty() => new,
        (None, Some(new)) => format!("{description}{gap}{new}"),
        (None, None) => description.to_string(),
    }
}

fn trim_gap(text: &str, html: bool) -> &str {
    let mut text = text.trim_end();
    while html {
        match text.strip_suffix("<br>") {
            Some(rest) => text = rest.trim_end(),
            None => break,
        }
    }
    text
}

/// Whether a description is formatted: a tag, or a character written as a reference.
fn is_html(text: &str) -> bool {
    let tag = text.match_indices('<').any(|(at, _)| {
        let name = text[at + 1..].trim_start_matches('/');
        name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.contains('>')
    });
    tag || ["&nbsp;", "&amp;", "&lt;", "&gt;", "&quot;", "&#39;"]
        .iter()
        .any(|reference| text.contains(reference))
}

fn to_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\n', "<br>")
}

/// The words of a formatted description, a line for each break or paragraph.
fn plain(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        let Some(end) = rest[at..].find('>') else {
            rest = &rest[at..];
            break;
        };
        let tag = rest[at + 1..at + end].to_ascii_lowercase();
        let name = tag
            .trim_start_matches('/')
            .split(|c: char| !c.is_ascii_alphanumeric())
            .next()
            .unwrap_or("");
        if matches!(name, "br" | "p" | "div" | "li" | "ul" | "ol") {
            out.push('\n');
        }
        rest = &rest[at + end + 1..];
    }
    out.push_str(rest);
    // `&amp;` last, so a reference somebody wrote out stays as they wrote it.
    [
        ("&nbsp;", " "),
        ("\u{a0}", " "),
        ("&#39;", "'"),
        ("&#x27;", "'"),
        ("&apos;", "'"),
        ("&quot;", "\""),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&amp;", "&"),
    ]
    .iter()
    .fold(out, |text, (from, to)| text.replace(from, to))
}

// --- the event ---

fn day(text: &str) -> Option<NaiveDate> {
    crate::calendar_recur::wire::parse_date(text)
}

/// The rule that has an item on the days its mod counts: every so many weeks, months or years from its
/// first day, and on a shorter month's last day where that day isn't in it.
pub fn rule(start: NaiveDate, repeat: Rhythm) -> String {
    let every = repeat.every.max(1);
    let interval = if every == 1 {
        String::new()
    } else {
        format!(";INTERVAL={every}")
    };
    // The last of the days up to this one that the month has.
    let clamped = |to: u32| {
        let days: Vec<String> = (28..=to).map(|d| d.to_string()).collect();
        format!(";BYMONTHDAY={};BYSETPOS=-1", days.join(","))
    };
    let on = start.day();
    match repeat.unit {
        Unit::Week => format!(
            "RRULE:FREQ=WEEKLY{interval};BYDAY={}",
            weekday_code(start.weekday())
        ),
        Unit::Month if on > 28 => format!("RRULE:FREQ=MONTHLY{interval}{}", clamped(on)),
        Unit::Month => format!("RRULE:FREQ=MONTHLY{interval};BYMONTHDAY={on}"),
        Unit::Year if (start.month(), on) == (2, 29) => {
            format!("RRULE:FREQ=YEARLY{interval};BYMONTH=2{}", clamped(29))
        }
        Unit::Year => format!("RRULE:FREQ=YEARLY{interval}"),
    }
}

/// How `recurrence` repeats, from `start` on.
fn repeats(recurrence: &[String], start: NaiveDate) -> Repeats {
    let rules: Vec<&String> = recurrence
        .iter()
        .filter(|l| l.to_ascii_uppercase().starts_with("RRULE"))
        .collect();
    let [only] = rules.as_slice() else {
        return Repeats::Other;
    };
    let upper = only.to_ascii_uppercase();
    let parts: BTreeMap<&str, &str> = upper
        .split_once(':')
        .map(|(_, rule)| rule.split(';').filter_map(|p| p.split_once('=')).collect())
        .unwrap_or_default();
    if parts.contains_key("UNTIL") || parts.contains_key("COUNT") {
        return Repeats::Ends;
    }
    let every = parts
        .get("INTERVAL")
        .map_or(Some(1), |n| n.parse().ok())
        .filter(|n| *n >= 1);
    let unit = match parts.get("FREQ").copied() {
        Some("WEEKLY") => Some(Unit::Week),
        Some("MONTHLY") => Some(Unit::Month),
        Some("YEARLY") => Some(Unit::Year),
        _ => None,
    };
    let (Some(every), Some(unit)) = (every, unit) else {
        return Repeats::Other;
    };
    let rhythm = Rhythm { every, unit };
    // The same days said in another way: PM's own rule, or the plain one Google writes.
    let plain = {
        let mut bare = parts.clone();
        bare.remove("WKST");
        bare.remove("FREQ");
        bare.remove("INTERVAL");
        let said = |name: &str, value: String| bare.get(name).is_none_or(|v| *v == value);
        bare.keys()
            .all(|k| matches!(*k, "BYDAY" | "BYMONTHDAY" | "BYMONTH"))
            && said("BYDAY", weekday_code(start.weekday()).to_string())
            && (unit == Unit::Week || !bare.contains_key("BYDAY"))
            && said("BYMONTHDAY", start.day().to_string())
            && said("BYMONTH", start.month().to_string())
    };
    let same = || {
        let ours = rule(start, rhythm);
        lines::same_recurrence(&[only], &[&ours], &SeriesStart::AllDay(start))
    };
    if plain || same() {
        Repeats::Every(rhythm)
    } else {
        Repeats::Other
    }
}

/// The day a start or an end names, whichever way it is written.
fn day_of(node: Option<&Value>) -> Option<&str> {
    let node = node?;
    node.get("date")
        .or_else(|| node.get("dateTime"))
        .and_then(Value::as_str)
        .and_then(|s| s.get(..10))
}

/// What the repeating event `event` says.
pub fn seen(event: &Value) -> Seen {
    let text = |key: &str| event.get(key).and_then(Value::as_str).unwrap_or_default();
    let start = day_of(event.get("start")).unwrap_or_default().to_string();
    let recurrence: Vec<String> = event
        .get("recurrence")
        .and_then(Value::as_array)
        .map(|all| {
            all.iter()
                .filter_map(|l| l.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    Seen {
        title: text("summary").to_string(),
        repeats: day(&start).map_or(Repeats::Other, |d| repeats(&recurrence, d)),
        start,
        lines: read_block(text("description")),
    }
}

/// What an event holds once `item` is written in it whole.
fn meant(item: &Item) -> Seen {
    Seen {
        title: item.title.clone(),
        start: item.start.clone(),
        repeats: Repeats::Every(item.repeat),
        lines: Some(item.lines.clone()),
    }
}

pub fn is_gone(event: &Value) -> bool {
    event.get("status").and_then(Value::as_str) == Some("cancelled")
}

/// The item an event of `mod_id` stands for, by PM's own mark on it.
pub fn key_on<'a>(event: &'a Value, mod_id: &str) -> Option<&'a str> {
    let private = event.pointer("/extendedProperties/private")?;
    (private.get(MOD_PROPERTY).and_then(Value::as_str) == Some(mod_id))
        .then(|| private.get(KEY_PROPERTY).and_then(Value::as_str))
        .flatten()
}

/// Whether PM made `event`, by its own mark.
pub fn made(event: &Value) -> bool {
    event
        .pointer("/extendedProperties/private")
        .and_then(|p| p.get(MADE_PROPERTY))
        .and_then(Value::as_str)
        == Some("1")
}

fn all_day(start: NaiveDate) -> [(&'static str, Value); 2] {
    let end = start.checked_add_days(Days::new(1)).unwrap_or(start);
    [
        ("start", json!({ "date": start.to_string() })),
        ("end", json!({ "date": end.to_string() })),
    ]
}

fn marks(mod_id: &str, key: &str) -> Value {
    json!({ "private": { MOD_PROPERTY: mod_id, KEY_PROPERTY: key } })
}

/// The new event for `item`. It asks for no reminder of its own: the calendar's own apply.
pub fn new_event(mod_id: &str, name: &str, item: &Item) -> Option<Value> {
    let start = day(&item.start)?;
    let mut body = Map::new();
    body.insert("summary".into(), json!(item.title));
    for (key, value) in all_day(start) {
        body.insert(key.into(), value);
    }
    body.insert("recurrence".into(), json!([rule(start, item.repeat)]));
    body.insert("transparency".into(), json!("transparent"));
    body.insert("description".into(), json!(block(name, &item.lines)));
    let mut own = marks(mod_id, &item.key);
    own["private"][MADE_PROPERTY] = json!("1");
    body.insert("extendedProperties".into(), own);
    Some(Value::Object(body))
}

/// The start and end that put `event` on `to`, at the time of day it has.
fn moved(event: &Value, to: NaiveDate) -> Option<[(&'static str, Value); 2]> {
    let (start, end) = (event.get("start")?, event.get("end")?);
    if start.get("date").is_some() {
        return Some(all_day(to));
    }
    let from = day(day_of(Some(start))?)?;
    let until = day(day_of(Some(end))?)?;
    let last = to + until.signed_duration_since(from);
    let at = |node: &Value, on: NaiveDate| {
        let time = node.get("dateTime")?.as_str()?.get(10..19)?.to_string();
        let zone = node.get("timeZone")?.as_str()?;
        Some(json!({ "dateTime": format!("{on}{time}"), "timeZone": zone }))
    };
    Some([("start", at(start, to)?), ("end", at(end, last)?)])
}

/// Which of the four things PM writes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Fields {
    pub title: bool,
    pub when: bool,
    pub lines: bool,
}

impl Fields {
    fn any(self) -> bool {
        self.title || self.when || self.lines
    }
}

/// The change that brings `fields` of `event` to `item`, or `None` for an event PM can't move.
pub fn patch(
    mod_id: &str,
    name: &str,
    item: &Item,
    event: &Value,
    fields: Fields,
) -> Option<Value> {
    let mut body = Map::new();
    if fields.title {
        body.insert("summary".into(), json!(item.title));
    }
    if fields.when {
        let start = day(&item.start)?;
        for (key, value) in moved(event, start)? {
            body.insert(key.into(), value);
        }
        body.insert("recurrence".into(), json!([rule(start, item.repeat)]));
    }
    if fields.lines {
        let now = event.get("description").and_then(Value::as_str);
        let text = with_block(now.unwrap_or_default(), Some(&block(name, &item.lines)));
        body.insert("description".into(), json!(text));
    }
    body.insert("extendedProperties".into(), marks(mod_id, &item.key));
    Some(Value::Object(body))
}

/// The change that takes PM's lines and marks off an event the person linked.
pub fn unlinked(event: &Value) -> Value {
    let now = event.get("description").and_then(Value::as_str);
    json!({
        "description": with_block(now.unwrap_or_default(), None),
        "extendedProperties": { "private": { MOD_PROPERTY: null, KEY_PROPERTY: null } },
    })
}

// --- what to do ---

/// What Google holds under a link.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Held<'a> {
    Event(&'a Value),
    Gone,
}

/// What one item, or one event whose item went, needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    /// Make a new event.
    Create,
    Patch(Fields),
    /// Nothing to send. The link moves on to what Google holds.
    Settle,
    /// It was changed in Google: leave it and offer the change.
    Offer(Edit),
    Delete,
    Unlink,
    /// Nothing to send, and nothing left to remember.
    Drop,
}

/// What `item` needs, given what PM remembers (`link`) and what Google holds.
pub fn decide(item: Option<&Item>, link: Option<&Link>, held: Held<'_>) -> Step {
    let Some(link) = link else {
        return if item.is_some() {
            Step::Create
        } else {
            Step::Drop
        };
    };
    let Some(item) = item else {
        return match held {
            Held::Gone => Step::Drop,
            Held::Event(_) if link.made => Step::Delete,
            Held::Event(_) => Step::Unlink,
        };
    };
    let event = match held {
        Held::Event(event) => event,
        // Sent, and it never got there; or deleted, and the person wants it back.
        Held::Gone if link.sending || link.keep => return Step::Create,
        Held::Gone => return Step::Offer(Edit::gone()),
    };
    let now = seen(event);
    let want = meant(item);
    if let (Some(was), false) = (&link.seen, link.keep) {
        let edit = Edit {
            gone: false,
            title: (now.title != was.title && now.title != want.title).then(|| now.title.clone()),
            start: (now.start != was.start && now.start != want.start).then(|| now.start.clone()),
            repeats: (now.repeats != was.repeats && now.repeats != want.repeats)
                .then_some(now.repeats),
            lines: (now.lines != was.lines && now.lines != want.lines)
                .then(|| now.lines.clone().unwrap_or_default()),
        };
        if edit != Edit::default() {
            return Step::Offer(edit);
        }
    }
    // What the mod changed since, and what was changed in Google when the person chose the mod's version of
    // it. An event the person linked keeps its own words where neither changed anything.
    let was = link.item.as_ref();
    let changed = |same: fn(&Item, &Item) -> bool| was.is_none_or(|w| !same(w, item));
    let over = |same: fn(&Seen, &Seen) -> bool| {
        link.keep && link.seen.as_ref().is_none_or(|s| !same(s, &now))
    };
    let fields = Fields {
        title: now.title != want.title
            && (changed(|a, b| a.title == b.title) || over(|a, b| a.title == b.title)),
        when: (now.start != want.start || now.repeats != want.repeats)
            && (changed(|a, b| a.start == b.start && a.repeat == b.repeat)
                || over(|a, b| a.start == b.start && a.repeats == b.repeats)),
        lines: now.lines != want.lines
            && (changed(|a, b| a.lines == b.lines) || over(|a, b| a.lines == b.lines)),
    };
    if fields.any() {
        Step::Patch(fields)
    } else {
        Step::Settle
    }
}

/// Whether `deletes` of `events` events may go without asking.
pub fn may_delete(deletes: usize, events: usize) -> bool {
    deletes <= DELETES_UNASKED || deletes * 2 <= events
}

#[cfg(test)]
mod tests;
