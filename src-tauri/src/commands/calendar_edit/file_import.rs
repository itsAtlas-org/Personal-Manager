// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Bringing a calendar file (`.ics`) into one of the user's calendars (#1493): the sending half of
//! [`crate::calendar_write::incoming`], which reads the file.
//!
//! The file is picked in PM's own window and held here ([`Files`]): the webview is shown what is in it
//! and names it by a token, and never hands an event back. One run ([`run`]) makes each event as any new
//! event is made, one request for each, then changes the occurrences the file has changed, and takes out
//! the ones a service can't be told of with the rule.
//!
//! Nothing is made twice. Every event gets the same id each time the same file goes into the same
//! calendar ([`incoming::event_id`]), and one whose own iCal id is in the calendar already is left
//! alone, so a run that stopped half-way can simply be run again. Nobody is emailed: the events have no
//! guests, and every request says so.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::{json, Map, Value};

use super::service::Service;
use super::{
    drive, drop_hash, failure_message, get, history_behind, land_on, list_pages, not_done_outcome,
    original_of, plan, read_only_message, series_key, CalendarTarget, Fetched, Host, InFlight,
    Sent, Wire, OFFLINE, QUOTA,
};
use crate::calendar::{self, CalendarEvent};
use crate::calendar_editing::EditingStatus;
use crate::calendar_recur::Point;
use crate::calendar_write::attendees::Own;
use crate::calendar_write::classify::Verdict;
use crate::calendar_write::dto::{Notify, WriteOutcome};
use crate::calendar_write::incoming::{self, Contents, Incoming, LeftOut};
use crate::calendar_write::outlook::html;
use crate::calendar_write::plan::VersionFlags;
use crate::calendar_write::series::plan::SeriesPlan;
use crate::calendar_write::series::run::{End, Ran, Run, Why};
use crate::error::{Error, Result};

/// How long a picked file is held.
const HELD_FOR: Duration = Duration::from_secs(3600);
/// How many of the events the window is given to show.
const SHOWN: usize = 500;
/// How many of what wasn't brought in are named.
const NAMED: usize = 50;
/// Pages of a calendar's ids, 2,500 on each.
const ID_PAGES: usize = 60;
/// Pages of a series' occurrences, 250 on each.
const OCCURRENCE_PAGES: usize = 20;
/// How many deleted copies of one event are stepped over before PM gives up on it.
const TURNS: u32 = 8;
/// How many new events go into PM's copy of the calendar at once.
const LAND_EVERY: usize = 25;
/// The waits while a service says it is busy.
const PAUSES: [Duration; 3] = [
    Duration::from_secs(5),
    Duration::from_secs(20),
    Duration::from_secs(60),
];

pub(super) const FILE_GONE: &str = "PM doesn't have that file open any more. Choose it again.";
pub(super) const ALREADY_RUNNING: &str = "PM is still bringing that file in.";
const NO_CALENDAR_FILE: &str = "That isn't a calendar file PM can read.";
const TOO_LARGE: &str = "That file is larger than 10 MB, which is more than PM reads.";
const UNREADABLE: &str = "PM couldn't read that file.";
const UNCHECKED: &str =
    "PM couldn't check what is in this calendar already, so nothing was added. \
                         Try again in a moment.";
const SIGN_IN: &str = "This account needs you to sign in again, in Settings › Connectors.";
const BUSY: &str = "Google is busy right now. Wait a few minutes, then go on.";
const LOST: &str =
    "PM lost touch with Google. Go on when you're connected again: nothing is added \
                    twice.";
const USED_UP: &str = "It was deleted from this calendar too often.";
const NOT_THERE: &str =
    "One changed date of it isn't among its dates, so that change was left out.";
const PART: &str = "It was added, but not every change to its dates could be made.";

// --- the file held ---

/// The file picked last. One at a time: another pick replaces it.
#[derive(Default)]
pub(super) struct Files(Mutex<Option<Held>>);

struct Held {
    token: String,
    at: Instant,
    contents: Arc<Contents>,
    /// Said by the window's Stop, read between two events.
    stop: Arc<AtomicBool>,
    /// What became of each event, for the calendar it was last brought into.
    calendar: String,
    items: Vec<Item>,
    running: bool,
}

/// What became of one event of the file.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) enum Item {
    #[default]
    Waiting,
    /// In the calendar before PM brought the file in.
    There,
    /// Made, and everything about it done.
    Made,
    /// Made under this id, its changed occurrences not all done.
    Begun(String),
    /// Left out, in words.
    Not(String),
}

/// One run's hold on the file, given back with what became of it however the run ends.
pub(super) struct Taken<'a> {
    files: &'a Files,
    token: String,
    pub contents: Arc<Contents>,
    pub stop: Arc<AtomicBool>,
    pub items: Vec<Item>,
}

impl Drop for Taken<'_> {
    fn drop(&mut self) {
        let items = std::mem::take(&mut self.items);
        self.files.held(|held| {
            if let Some(held) = held.as_mut().filter(|h| h.token == self.token) {
                held.items = items;
                held.running = false;
                held.at = Instant::now();
            }
        });
    }
}

impl Files {
    fn held<R>(&self, f: impl FnOnce(&mut Option<Held>) -> R) -> R {
        let mut held = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if held
            .as_ref()
            .is_some_and(|h| !h.running && h.at.elapsed() > HELD_FOR)
        {
            *held = None;
        }
        f(&mut held)
    }

    pub fn put(&self, token: String, contents: Arc<Contents>) -> Result<()> {
        self.held(|held| {
            if held.as_ref().is_some_and(|h| h.running) {
                return Err(Error::Other(ALREADY_RUNNING.into()));
            }
            *held = Some(Held {
                token,
                at: Instant::now(),
                contents,
                stop: Arc::default(),
                calendar: String::new(),
                items: Vec::new(),
                running: false,
            });
            Ok(())
        })
    }

    pub fn contents(&self, token: &str) -> Option<Arc<Contents>> {
        self.held(|held| {
            let held = held.as_ref().filter(|h| h.token == token)?;
            Some(held.contents.clone())
        })
    }

    /// Take the file for a run into `calendar`, going on where the last one stopped.
    pub fn take(&self, token: &str, calendar: &str) -> Result<Taken<'_>> {
        self.held(|held| {
            let held = held
                .as_mut()
                .filter(|h| h.token == token)
                .ok_or_else(|| Error::Other(FILE_GONE.into()))?;
            if held.running {
                return Err(Error::Other(ALREADY_RUNNING.into()));
            }
            if held.calendar != calendar {
                held.calendar = calendar.to_string();
                held.items = vec![Item::default(); held.contents.events.len()];
            }
            held.running = true;
            held.stop.store(false, Ordering::SeqCst);
            Ok(Taken {
                files: self,
                token: token.to_string(),
                contents: held.contents.clone(),
                stop: held.stop.clone(),
                items: held.items.clone(),
            })
        })
    }

    pub fn stop(&self, token: &str) {
        self.held(|held| {
            if let Some(held) = held.as_ref().filter(|h| h.token == token) {
                held.stop.store(true, Ordering::SeqCst);
            }
        });
    }

    /// The window was closed: the file goes, unless it is being brought in.
    pub fn drop_file(&self, token: &str) {
        self.held(|held| {
            if held
                .as_ref()
                .is_some_and(|h| h.token == token && !h.running)
            {
                *held = None;
            }
        });
    }
}

/// Read a picked file, off the async worker. Errors never name it.
pub(super) fn read_file(path: &Path, here: chrono_tz::Tz) -> Result<Contents> {
    use std::io::Read;
    let unreadable = |_| Error::Other(UNREADABLE.into());
    let file = std::fs::File::open(path).map_err(unreadable)?;
    let mut bytes = Vec::new();
    file.take(incoming::MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(unreadable)?;
    if bytes.len() as u64 > incoming::MAX_BYTES {
        return Err(Error::Other(TOO_LARGE.into()));
    }
    incoming::read(&String::from_utf8_lossy(&bytes), here)
        .ok_or_else(|| Error::Other(NO_CALENDAR_FILE.into()))
}

// --- what the window shows ---

/// One event of the file, as the window lists it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FileEvent {
    pub title: String,
    pub start: String,
    pub all_day: bool,
    pub repeats: Option<String>,
    /// How many of its occurrences were changed or taken out on their own.
    pub changed: usize,
}

/// What is in a picked file.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CalendarFile {
    pub token: String,
    pub name: String,
    /// The first of them, by when they start.
    pub events: Vec<FileEvent>,
    pub total: usize,
    pub left_out: Vec<LeftOut>,
    pub left_out_total: usize,
    pub with_guests: usize,
    pub unknown_zones: usize,
    pub cut_short: bool,
}

pub(super) fn view(token: String, name: String, contents: &Contents) -> CalendarFile {
    let mut events: Vec<FileEvent> = contents
        .events
        .iter()
        .map(|event| FileEvent {
            title: event.title.clone(),
            start: event.start.clone(),
            all_day: event.all_day,
            repeats: event.repeats.clone(),
            changed: event.changed.len() + event.taken_out.len(),
        })
        .collect();
    events.sort_by(|a, b| a.start.cmp(&b.start));
    events.truncate(SHOWN);
    CalendarFile {
        token,
        name,
        events,
        total: contents.events.len(),
        left_out: contents.left_out.iter().take(NAMED).cloned().collect(),
        left_out_total: contents.left_out.len(),
        with_guests: contents.with_guests,
        unknown_zones: contents.unknown_zones,
        cut_short: contents.cut_short,
    }
}

/// How many of the file's events PM's copy of `target` has already.
pub(super) fn there(
    conn: &Connection,
    target: &CalendarTarget,
    contents: &Contents,
) -> Result<usize> {
    let held = mirrored(conn, &target.calendar_id)?;
    let found = contents.events.iter().filter(|event| {
        let id = incoming::event_id(&target.remote_calendar, &event.uid, 0);
        held.contains(&event.uid)
            || held.contains(&id)
            || held.contains(&format!("{id}@google.com"))
    });
    Ok(found.count())
}

/// The iCal ids of the events in PM's copy of a calendar.
fn mirrored(conn: &Connection, calendar: &str) -> Result<HashSet<String>> {
    let mut found = conn.prepare(
        "SELECT DISTINCT uid FROM calendar_events WHERE calendar_id = ?1 AND uid IS NOT NULL",
    )?;
    let ids = found
        .query_map([calendar], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(ids)
}

/// An event that wasn't brought in, or not whole, and why.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NotAdded {
    pub title: String,
    pub why: String,
}

/// What came of bringing a file in, all its runs into this calendar together.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct FileBroughtIn {
    pub added: usize,
    /// In the calendar already.
    pub there: usize,
    pub not_added: Vec<NotAdded>,
    pub not_added_total: usize,
    /// How many are still to do: the run was stopped, or stopped by itself.
    pub waiting: usize,
    /// Why it stopped by itself.
    pub problem: Option<String>,
}

pub(super) fn summed(
    events: &[Incoming],
    items: &[Item],
    problem: Option<String>,
) -> FileBroughtIn {
    let mut out = FileBroughtIn {
        problem,
        ..FileBroughtIn::default()
    };
    for (event, item) in events.iter().zip(items) {
        match item {
            Item::Made => out.added += 1,
            Item::There => out.there += 1,
            Item::Waiting | Item::Begun(_) => out.waiting += 1,
            Item::Not(why) => {
                out.not_added_total += 1;
                if out.not_added.len() < NAMED {
                    out.not_added.push(NotAdded {
                        title: event.title.clone(),
                        why: why.clone(),
                    });
                }
            }
        }
    }
    out
}

// --- bringing it in ---

/// What one run works with.
pub(super) struct Import<'a, W, H> {
    pub wire: &'a W,
    pub host: &'a H,
    pub target: &'a CalendarTarget,
    pub editing: EditingStatus,
    pub stop: &'a AtomicBool,
}

/// What the calendar holds already.
struct Known {
    /// The iCal ids in it.
    icals: HashSet<String>,
    /// The ids in use, and whether the event under each is still there.
    ids: HashMap<String, bool>,
    /// An id that isn't in `ids` is free; otherwise it has to be asked for.
    whole: bool,
}

/// Why a run ends before the file does.
struct Stop(String);

/// How one event, or one change to an occurrence, came out.
enum Did<T> {
    Done(T),
    /// The service won't have this one. The rest may be fine.
    Not(String),
    Stop(Stop),
}

/// Bring `events` in, going on from `items`, which says afterwards what became of each. `tell` is given
/// how many are behind. Answers why it stopped before the end, unless the user stopped it.
pub(super) async fn run<W: Wire, H: Host>(
    ctx: &Import<'_, W, H>,
    events: &[Incoming],
    items: &mut [Item],
    tell: impl Fn(usize),
) -> Option<String> {
    let known = match known(ctx).await {
        Ok(known) => known,
        Err(Stop(why)) => return Some(why),
    };
    let mut made = Landing::default();
    let mut problem = None;
    for (at, (event, item)) in events.iter().zip(items.iter_mut()).enumerate() {
        tell(at);
        if ctx.stop.load(Ordering::SeqCst) {
            break;
        }
        if !matches!(item, Item::Waiting | Item::Begun(_)) {
            continue;
        }
        if let Err(Stop(why)) = one(ctx, &known, event, item, &mut made).await {
            problem = Some(why);
            break;
        }
        if made.rows.len() >= LAND_EVERY {
            made.land(ctx);
        }
    }
    made.land(ctx);
    if made.series {
        // Its occurrences come with the next sync, which has to read the calendar whole for them.
        drop_hash(ctx.host, &ctx.target.calendar_id);
    }
    problem
}

/// The new events on their way into PM's copy of the calendar.
#[derive(Default)]
struct Landing {
    rows: Vec<CalendarEvent>,
    series: bool,
}

impl Landing {
    fn land<W, H: Host>(&mut self, ctx: &Import<'_, W, H>) {
        let rows = std::mem::take(&mut self.rows);
        if rows.is_empty() {
            return;
        }
        let ids: Vec<String> = rows.iter().map(|row| row.id.clone()).collect();
        if land_on(ctx.host, &ctx.target.calendar_id, rows, &ids, Vec::new()).is_err() {
            drop_hash(ctx.host, &ctx.target.calendar_id);
        }
    }
}

/// What is in the calendar now. Google says so itself, deleted events with it; of the others PM's copy
/// says which iCal ids are there, and each id PM would use is asked for.
async fn known<W: Wire, H: Host>(ctx: &Import<'_, W, H>) -> std::result::Result<Known, Stop> {
    let mut known = Known {
        icals: ctx
            .host
            .with_conn(|conn| mirrored(conn, &ctx.target.calendar_id))
            .map_err(|_| Stop(UNCHECKED.into()))?,
        ids: HashMap::new(),
        whole: false,
    };
    if ctx.target.service != Service::Google {
        return Ok(known);
    }
    let page = |token: Option<&str>| plan::ids_on(&ctx.target.remote_calendar, token);
    let listed = list_pages(ctx.wire, page, ID_PAGES).await;
    if !listed.complete {
        return Err(Stop(UNCHECKED.into()));
    }
    // What PM's copy holds may have been deleted since: Google's list says.
    known.icals.clear();
    for event in &listed.items {
        let text = |key: &str| event.get(key).and_then(Value::as_str);
        let live = text("status") != Some("cancelled");
        if let Some(id) = text("id") {
            known.ids.insert(id.to_string(), live);
        }
        if let Some(ical) = text("iCalUID").filter(|_| live) {
            known.icals.insert(ical.to_string());
        }
    }
    known.whole = true;
    Ok(known)
}

async fn one<W: Wire, H: Host>(
    ctx: &Import<'_, W, H>,
    known: &Known,
    event: &Incoming,
    item: &mut Item,
    made: &mut Landing,
) -> std::result::Result<(), Stop> {
    let id = match item {
        Item::Begun(id) => id.clone(),
        _ => {
            if known.icals.contains(&event.uid) {
                *item = Item::There;
                return Ok(());
            }
            match make(ctx, known, event).await {
                Did::Done(Some((id, copy))) => {
                    if calendar::is_master(&copy) {
                        made.series = true;
                        let calendar = &ctx.target.calendar_id;
                        history_behind(ctx.host, calendar, &[], Some(&copy));
                    } else {
                        let row = calendar::parse_event(&ctx.target.calendar_id, &copy);
                        made.series |= row.is_none();
                        made.rows.extend(row);
                    }
                    *item = Item::Begun(id.clone());
                    id
                }
                Did::Done(None) => {
                    *item = Item::There;
                    return Ok(());
                }
                Did::Not(why) => {
                    *item = Item::Not(why);
                    return Ok(());
                }
                Did::Stop(why) => return Err(why),
            }
        }
    };
    *item = match occurrences(ctx, event, &id).await {
        Did::Done(()) => Item::Made,
        Did::Not(why) => Item::Not(why),
        Did::Stop(why) => return Err(why),
    };
    Ok(())
}

/// Make the event under its own id. `None`: it is there already.
async fn make<W: Wire, H: Host>(
    ctx: &Import<'_, W, H>,
    known: &Known,
    event: &Incoming,
) -> Did<Option<(String, Value)>> {
    let body = body_for(ctx.target.service, event);
    let mut pauses = PAUSES.iter();
    let mut turn = 0;
    while turn < TURNS {
        let id = incoming::event_id(&ctx.target.remote_calendar, &event.uid, turn);
        match known.ids.get(&id) {
            Some(true) => return Did::Done(None),
            Some(false) => {
                turn += 1;
                continue;
            }
            None => {}
        }
        if !known.whole {
            match get(ctx.wire, &ctx.target.remote_calendar, &id).await {
                Fetched::Gone => {}
                Fetched::Event(held) if held["status"] == "cancelled" => {
                    turn += 1;
                    continue;
                }
                Fetched::Event(_) => return Did::Done(None),
                Fetched::Reauth => return Did::Stop(Stop(SIGN_IN.into())),
                Fetched::Busy => return Did::Stop(Stop(BUSY.into())),
                Fetched::Failed(_) => return Did::Stop(Stop(LOST.into())),
            }
        }
        let remote = &ctx.target.remote_calendar;
        let nobody = Own::default();
        let plan = SeriesPlan::create(remote, &id, body.clone(), &nobody, Some(Notify::None))
            // Nobody is invited, whatever the file says.
            .filter(|plan| plan.guests.is_none());
        let Some(mut run) = plan.and_then(|plan| Run::new(plan).ok()) else {
            return Did::Not(super::UNFIT.into());
        };
        return match drive(ctx.wire, &mut run).await {
            Ran::Done { ends } => match ends.into_iter().next() {
                Some(End::Done {
                    reply: Some(copy), ..
                }) => Did::Done(Some((id, copy))),
                _ => Did::Done(Some((id, Value::Null))),
            },
            // Its id was used before, and that event was deleted.
            Ran::NotDone { why: Why::Gone, .. } => {
                turn += 1;
                continue;
            }
            Ran::NotDone {
                why: Why::Refused(Verdict::RateLimited),
                ..
            } => match pauses.next() {
                Some(pause) => {
                    ctx.wire.wait(*pause).await;
                    continue;
                }
                None => Did::Stop(Stop(BUSY.into())),
            },
            Ran::NotDone {
                why: Why::Refused(verdict),
                ..
            } => refused(verdict),
            Ran::NotDone { why, .. } => {
                Did::Stop(Stop(said(not_done_outcome(why, ctx.editing, false))))
            }
            // It may be there. Its id says so when the file is brought in again.
            Ran::Unknown { .. } => Did::Stop(Stop(LOST.into())),
        };
    }
    Did::Not(USED_UP.into())
}

/// A refusal that is about this event, or one the rest would meet too.
fn refused<T>(verdict: Verdict) -> Did<T> {
    match verdict {
        Verdict::BadRequest(_) | Verdict::HeldBack(_) | Verdict::Other(..) => {
            Did::Not(failure_message(&verdict))
        }
        Verdict::QuotaExceeded => Did::Stop(Stop(QUOTA.into())),
        Verdict::Reauth => Did::Stop(Stop(SIGN_IN.into())),
        Verdict::RateLimited => Did::Stop(Stop(BUSY.into())),
        other => Did::Stop(Stop(said(not_done_outcome(
            Why::Refused(other),
            EditingStatus::On,
            false,
        )))),
    }
}

/// An outcome's words, for one that ends the run.
fn said(outcome: WriteOutcome) -> String {
    match outcome {
        WriteOutcome::Failed { message } => message,
        WriteOutcome::ReadOnly { reason } => read_only_message(reason).into(),
        WriteOutcome::Reauth => SIGN_IN.into(),
        _ => LOST.into(),
    }
}

/// The new event as the service can take it.
fn body_for(service: Service, event: &Incoming) -> Map<String, Value> {
    let mut body = fitted(service, event.body.clone());
    // Outlook is told of each occurrence by itself, afterwards.
    let with_rule = !matches!(service, Service::Outlook { .. });
    if let Some(line) = event.taken_out_line.as_ref().filter(|_| with_rule) {
        if let Some(lines) = body.get_mut("recurrence").and_then(Value::as_array_mut) {
            lines.push(json!(line));
        }
    }
    body
}

/// What a service keeps of a new event, or of a change to an occurrence.
fn fitted(service: Service, mut body: Map<String, Value>) -> Map<String, Value> {
    if matches!(service, Service::Icloud { .. }) {
        // Apple has neither.
        body.remove("visibility");
        if let Some(Value::String(words)) = body.get_mut("description") {
            *words = html::as_lines(words_of(words));
        }
    }
    for key in ["start", "end"] {
        let zone = body.get_mut(key).and_then(|node| node.get_mut("timeZone"));
        if let Some(Value::String(zone)) = zone {
            *zone = service.zone(zone);
        }
    }
    body
}

/// A description without its formatting.
fn words_of(text: &str) -> String {
    if !crate::calendar_write::description::is_html(text) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        let Some(end) = rest[at..].find('>') else {
            rest = &rest[at..];
            break;
        };
        let tag = rest[at + 1..at + end].trim_end_matches('/').trim();
        let ends_line = ["br", "/p", "/li", "/ul", "/ol", "/div"]
            .iter()
            .any(|t| tag.eq_ignore_ascii_case(t));
        if ends_line && !out.ends_with("\n\n") {
            out.push('\n');
        }
        rest = &rest[at + end + 1..];
    }
    out.push_str(rest);
    html::decode(&out).0
}

/// What the file changed in the series `id`, one occurrence at a time.
async fn occurrences<W: Wire, H: Host>(
    ctx: &Import<'_, W, H>,
    event: &Incoming,
    id: &str,
) -> Did<()> {
    let outlook = matches!(ctx.target.service, Service::Outlook { .. });
    let out: &[String] = if outlook { &event.taken_out } else { &[] };
    let places: Vec<&str> = event
        .changed
        .iter()
        .map(|c| c.place.as_str())
        .chain(out.iter().map(String::as_str))
        .collect();
    let (Some(first), Some(last)) = (places.iter().min(), places.iter().max()) else {
        return Did::Done(());
    };
    let Some(window) = around(first, last) else {
        return Did::Not(PART.into());
    };
    let remote = &ctx.target.remote_calendar;
    let Some(_claim) = InFlight::claim(ctx.host.edit(), &series_key(remote, id)) else {
        return Did::Stop(Stop(LOST.into()));
    };
    let page = |token: Option<&str>| {
        let mut query = vec![
            ("timeMin", window.0.as_str()),
            ("timeMax", window.1.as_str()),
            ("maxResults", "250"),
        ];
        query.extend(token.map(|t| ("pageToken", t)));
        plan::instances(remote, id, &query)
    };
    let listed = list_pages(ctx.wire, page, OCCURRENCE_PAGES).await;
    if !listed.complete {
        return Did::Stop(Stop(LOST.into()));
    }
    let by_place: HashMap<String, &Value> = listed
        .items
        .iter()
        .filter_map(|item| Some((place_of(item)?, item)))
        .collect();
    let mut trouble = None;
    let wanted = event
        .changed
        .iter()
        .map(|c| (&c.place, Some(fitted(ctx.target.service, c.body.clone()))))
        .chain(out.iter().map(|place| (place, None)));
    for (place, body) in wanted {
        let Some(held) = by_place.get(place) else {
            // One the rule doesn't make: taken out is what it is already.
            if body.is_some() {
                trouble = Some(NOT_THERE);
            }
            continue;
        };
        if held["status"] == "cancelled" {
            continue;
        }
        match change(ctx, held, body).await {
            Did::Done(()) => {}
            Did::Not(_) => trouble = Some(PART),
            Did::Stop(why) => return Did::Stop(why),
        }
    }
    trouble.map_or(Did::Done(()), |why| Did::Not(why.into()))
}

/// Give the occurrence `held` what the file has for it, or take it out when that is `None`.
async fn change<W: Wire, H: Host>(
    ctx: &Import<'_, W, H>,
    held: &Value,
    body: Option<Map<String, Value>>,
) -> Did<()> {
    let remote = &ctx.target.remote_calendar;
    let text =
        |event: &Value, key: &str| event.get(key).and_then(Value::as_str).map(str::to_string);
    let (Some(id), Some(mut etag)) = (text(held, "id"), text(held, "etag")) else {
        return Did::Not(PART.into());
    };
    if !plan::is_plain_segment(&id) {
        return Did::Not(PART.into());
    }
    let mut pauses = PAUSES.iter();
    let mut looked = false;
    loop {
        let request = match &body {
            Some(body) => plan::patch_event(
                remote,
                &id,
                &etag,
                Value::Object(body.clone()),
                Notify::None,
                VersionFlags::default(),
            ),
            None => plan::delete_event(remote, &id, &etag, Notify::None),
        };
        let sent: Sent = ctx.wire.send(&request).await;
        let verdict = match sent {
            Ok(reply) => reply.verdict,
            Err(none) => {
                return Did::Stop(Stop(match none.into_error() {
                    Error::Reauth(_) => SIGN_IN.into(),
                    Error::Http(e) if e.is_connect() => OFFLINE.into(),
                    _ => LOST.into(),
                }))
            }
        };
        match verdict {
            Verdict::Ok => return Did::Done(()),
            Verdict::Gone if body.is_none() => return Did::Done(()),
            // PM's own change just before may have given every occurrence a new version.
            Verdict::Conflict if !looked => {
                looked = true;
                match get(ctx.wire, remote, &id).await {
                    Fetched::Event(now) => match text(&now, "etag") {
                        Some(now) => etag = now,
                        None => return Did::Not(PART.into()),
                    },
                    Fetched::Gone => return Did::Not(PART.into()),
                    _ => return Did::Stop(Stop(LOST.into())),
                }
            }
            Verdict::Conflict | Verdict::Gone => return Did::Not(PART.into()),
            Verdict::ServerError => return Did::Stop(Stop(LOST.into())),
            Verdict::RateLimited => match pauses.next() {
                Some(pause) => ctx.wire.wait(*pause).await,
                None => return Did::Stop(Stop(BUSY.into())),
            },
            other => return refused(other),
        }
    }
}

/// Where an occurrence stands in its series, as the file's are written.
fn place_of(occurrence: &Value) -> Option<String> {
    Some(match original_of(occurrence)? {
        Point::Day(day) => day.format("%Y-%m-%d").to_string(),
        Point::At(at) => at.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
    })
}

/// A stretch that surely holds the occurrences from `first` to `last`, in any zone.
fn around(first: &str, last: &str) -> Option<(String, String)> {
    let day = |place: &str| place.get(..10)?.parse::<chrono::NaiveDate>().ok();
    let form = "%Y-%m-%dT00:00:00Z";
    Some((
        (day(first)? - chrono::Duration::days(2))
            .format(form)
            .to_string(),
        (day(last)? + chrono::Duration::days(3))
            .format(form)
            .to_string(),
    ))
}
