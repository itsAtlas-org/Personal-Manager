// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The only code that sends a calendar write to Outlook, and how it answers the write commands.
//!
//! The commands ask for a change in Google's words ([`RequestPlan`]), checked against a fresh copy and
//! carrying its version. [`OutlookWire`] asks Graph for the same thing and answers in Google's words
//! again, so every rule about a change (what is compared, when to look again, who is asked about) is
//! the same code for both. Four things Graph does its own way are settled here, before anything goes:
//!
//! - It documents no `If-Match` for events, so a change reads the event first and stops on another
//!   version. The header goes too.
//! - It emails an event's guests about a change whatever PM says, so one asked for "without telling
//!   them" is refused.
//! - It has no way to change one occurrence's place in a series that has others changed on their own
//!   without risking those, so a series' time and repeat are left alone then.
//! - A reply, and leaving someone else's event, are requests of their own.
//!
//! Private to the write commands, and kept off every model path by the fence script (I-22).

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Days, Utc};
use serde_json::{json, Map, Value};

use super::google_io::{self, NoAnswer, Reply};
use super::{Sent, Wire};
use crate::calendar_recur::expand::last_occurrence;
use crate::calendar_recur::lines;
use crate::calendar_write::call;
use crate::calendar_write::classify::{self, Method, Verdict};
use crate::calendar_write::outlook::event::{self, Reader, PM_ID};
use crate::calendar_write::outlook::{html, Refusal};
use crate::calendar_write::plan::RequestPlan;
use crate::calendar_write::series::run::Unsent;
use crate::error::{Error, Result};
use crate::outlook_calendar::{colour_of, etag_of, zone_node, SELECT_EVENT};
use crate::{google, microsoft};

/// What a change is checked against, beside what a sync reads: the whole description, the
/// notification, and whether the event is an online meeting.
const SELECT_MORE: &str = "body,isReminderOn,reminderMinutesBeforeStart,hasAttachments,\
                           isOnlineMeeting,onlineMeetingProvider,changeKey";
/// Occurrences on a page of a listing.
const PAGE: &str = "100";
/// The longest window Graph lists at once: five years.
const LISTED_DAYS: i64 = 1_825;
/// The page token of a listing that can't be read to its end: its next page is refused unasked.
const NO_MORE: &str = "unread";

const OUTSIDE: &str =
    "Occurrences of this event were changed or removed on their own, and changing \
                       every occurrence's time or repeat could undo that. Change it in Outlook.";
const UNCHECKED: &str =
    "PM couldn't check whether occurrences of this event were changed on their \
                         own, so nothing was changed. Try again in a moment.";
const TOLD_ANYWAY: &str = "Outlook always emails the guests about a change, so PM didn't make it \
                           without asking you.";
const MEETING_TEXT: &str =
    "Outlook keeps this online meeting's joining details in its description, \
                            so PM leaves it alone. Change it in Outlook.";
const CROSSING: &str = "An occurrence can't be moved onto or past the one before or after it.";

/// One request to Graph.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Ask {
    pub method: Verb,
    pub url: String,
    pub if_match: Option<String>,
    pub body: Option<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Verb {
    Get,
    Post,
    Patch,
    Delete,
}

/// Graph's answer, unread.
pub(super) struct Told {
    pub status: u16,
    pub body: String,
    pub date: Option<DateTime<Utc>>,
}

/// Where Graph requests go: [`Account`] in the app, a pretend mailbox in the tests. An error is as
/// [`google_io::unsent`] reads one.
pub(super) trait Graph: Sync {
    fn ask(&self, ask: &Ask) -> impl std::future::Future<Output = Result<Told>> + Send;
    fn wait(&self, pause: Duration) -> impl std::future::Future<Output = ()> + Send;
}

/// Outlook itself, under the account's sign-in: the keychain key of its calendar token.
pub(super) struct Account(pub String);

impl Graph for Account {
    async fn ask(&self, ask: &Ask) -> Result<Told> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| Error::Other("PM couldn't start a connection.".into()))?;
        let resp = microsoft::calendar_request(
            &client,
            &self.0,
            google::SendPolicy::INTERACTIVE,
            &ask.url,
            |c, bearer| request(c, ask, bearer),
        )
        .await?;
        let status = resp.status().as_u16();
        let date = google::server_time_of(resp.headers());
        let body = google_io::read_capped(resp).await;
        // A change Graph answered may have been made even when PM can't read what it said.
        let body = match body {
            Ok(body) => body,
            Err(_) if ask.method != Verb::Get => String::new(),
            Err(e) => return Err(e),
        };
        Ok(Told { status, body, date })
    }

    async fn wait(&self, pause: Duration) {
        tokio::time::sleep(pause).await;
    }
}

/// `ask` as the request that goes out, under `bearer`.
pub(super) fn request(c: &reqwest::Client, ask: &Ask, bearer: &str) -> reqwest::RequestBuilder {
    let rb = match ask.method {
        Verb::Get => c.get(&ask.url),
        Verb::Post => c.post(&ask.url),
        Verb::Patch => c.patch(&ask.url),
        Verb::Delete => c.delete(&ask.url),
    }
    .bearer_auth(bearer);
    let rb = match &ask.if_match {
        Some(etag) => rb.header(reqwest::header::IF_MATCH, etag),
        None => rb,
    };
    match &ask.body {
        Some(body) => rb.json(body),
        None => rb,
    }
}

/// What the commands' request is for, read off its address ([`crate::calendar_write::plan`]).
#[derive(Debug, PartialEq)]
pub(super) enum Asked {
    Event(String),
    /// The events stored under an iCal id: a series and its exceptions.
    Stored {
        ical: String,
        page: Option<String>,
    },
    /// The parts PM split off the series `of`, by its note on each.
    Parts {
        of: String,
        page: Option<String>,
    },
    /// What PM made for a mod: nothing, since a mod's calendar is a Google one.
    OfAMod,
    Instances {
        id: String,
        window: Option<(String, String)>,
        whole: bool,
        page: Option<String>,
    },
    New,
    /// To the calendar `to`.
    Move {
        id: String,
        to: String,
    },
}

impl Asked {
    /// The calendar and what is asked of it.
    pub(super) fn of(plan: &RequestPlan) -> Option<(String, Asked)> {
        let url = reqwest::Url::parse(&plan.url).ok()?;
        let path: Vec<String> = url.path_segments()?.map(decoded).collect::<Option<_>>()?;
        let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
        let page = query.get("pageToken").cloned();
        let path: Vec<&str> = path.iter().map(String::as_str).collect();
        let ["calendar", "v3", "calendars", calendar, "events", rest @ ..] = path.as_slice() else {
            return None;
        };
        let asked = match (rest, plan.method) {
            ([id], Method::Get | Method::Patch | Method::Delete) => Asked::Event((*id).to_string()),
            ([id, "instances"], Method::Get) => Asked::Instances {
                id: (*id).to_string(),
                window: query
                    .get("timeMin")
                    .cloned()
                    .zip(query.get("timeMax").cloned()),
                whole: !query.contains_key("fields"),
                page,
            },
            ([], Method::Get) if query.contains_key("privateExtendedProperty") => {
                match query["privateExtendedProperty"].strip_prefix("pmSplitOf=") {
                    Some(of) => Asked::Parts {
                        of: of.to_string(),
                        page,
                    },
                    None => Asked::OfAMod,
                }
            }
            ([], Method::Get) => Asked::Stored {
                ical: query.get("iCalUID")?.clone(),
                page,
            },
            ([], Method::Insert) => Asked::New,
            ([id, "move"], Method::Transfer) => Asked::Move {
                id: (*id).to_string(),
                to: query.get("destination")?.clone(),
            },
            _ => return None,
        };
        Some(((*calendar).to_string(), asked))
    }
}

/// A path segment's percent escapes read. `None` for one that isn't whole UTF-8.
fn decoded(segment: &str) -> Option<String> {
    let mut out = Vec::with_capacity(segment.len());
    let mut bytes = segment.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let hex = [bytes.next()?, bytes.next()?];
            out.push(u8::from_str_radix(std::str::from_utf8(&hex).ok()?, 16).ok()?);
        } else {
            out.push(b);
        }
    }
    String::from_utf8(out).ok()
}

/// An id PM chose for a new event ([`crate::calendar_write::plan::client_event_id`]). Graph's own are
/// far longer.
pub(super) fn is_pm_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// What one command has learned, for its next request.
#[derive(Default)]
struct Memory {
    /// PM's id for an event it made, to Graph's.
    made: HashMap<String, String>,
    /// An event's iCal id to Graph's id, occurrences left out (Graph gives each its own).
    stored: HashMap<String, String>,
    /// Replies sent, by event: Graph takes one without saying it's done, and never shows a note back.
    replies: HashMap<String, SentReply>,
}

#[derive(Clone)]
struct SentReply {
    /// Graph's word for it.
    response: &'static str,
    note: Option<String>,
}

pub(super) struct OutlookWire<G> {
    graph: G,
    reader: Reader,
    memory: Mutex<Memory>,
}

/// Why there is nothing more to do for a request: its answer, already known.
type Early = Box<Sent>;

impl<G: Graph> Wire for OutlookWire<G> {
    async fn send(&self, plan: &RequestPlan) -> Sent {
        // Dev builds: never a write to a calendar PM_CALENDAR_WRITE_ALLOW doesn't name.
        #[cfg(debug_assertions)]
        if plan.method != Method::Get && !super::dev_allow::sends_to(&plan.url) {
            return Err(NoAnswer::Unsent {
                error: Error::Other(super::dev_allow::REFUSED.into()),
                why: Unsent::Local,
            });
        }
        let Some((calendar, asked)) = Asked::of(plan) else {
            return refused(Refusal::GoogleOnly);
        };
        let answered = match (plan.method, asked) {
            (Method::Get, Asked::Event(id)) => self.get_event(&calendar, &id).await,
            (Method::Get, Asked::Stored { ical, page }) => {
                self.stored(&calendar, &ical, page.as_deref()).await
            }
            (Method::Get, Asked::Parts { of, page }) => {
                self.parts(&calendar, &of, page.as_deref()).await
            }
            (Method::Get, Asked::OfAMod) => Ok(done(json!({ "items": [] }), None)),
            (
                Method::Get,
                Asked::Instances {
                    id,
                    window,
                    whole,
                    page,
                },
            ) => {
                self.instances(&calendar, &id, window, whole, page.as_deref())
                    .await
            }
            (Method::Patch, Asked::Event(id)) => self.change(&calendar, &id, plan).await,
            (Method::Delete, Asked::Event(id)) => self.delete(&calendar, &id, plan).await,
            (Method::Insert, Asked::New) => self.create(&calendar, plan).await,
            _ => Ok(refused(Refusal::GoogleOnly)),
        };
        answered.unwrap_or_else(|early| *early)
    }

    fn wait(&self, pause: Duration) -> impl std::future::Future<Output = ()> + Send {
        self.graph.wait(pause)
    }
}

impl<G: Graph> OutlookWire<G> {
    pub(super) fn new(graph: G, reader: Reader) -> Self {
        OutlookWire {
            graph,
            reader,
            memory: Mutex::default(),
        }
    }

    /// What `f` reads or notes in the memory. A poisoned lock is as good as an empty one: everything
    /// in it can be asked for again.
    fn memory<R>(&self, f: impl FnOnce(&mut Memory) -> R) -> R {
        f(&mut self
            .memory
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner))
    }

    // --- asking ---

    /// Ask Graph once, or twice for a read it had trouble with. `Ok` only for a 2xx.
    async fn ask(&self, ask: &Ask) -> std::result::Result<Told, Early> {
        let mut again = ask.method == Verb::Get;
        loop {
            let told = match self.graph.ask(ask).await {
                Ok(told) => told,
                Err(error) if ask.method == Verb::Get => {
                    // Nothing was asked to change, so nothing can have.
                    let why = google_io::unsent(&error).unwrap_or(Unsent::Offline);
                    return Err(Box::new(Err(NoAnswer::Unsent { error, why })));
                }
                Err(error) => return Err(Box::new(Err(google_io::no_answer(error, false)))),
            };
            let verdict = verdict_of(told.status, &told.body);
            match verdict {
                Verdict::Ok => return Ok(told),
                Verdict::ServerError if again => {
                    again = false;
                    self.graph.wait(Duration::from_secs(1)).await;
                }
                verdict => {
                    return Err(Box::new(Ok(Reply {
                        maybe_applied: verdict == Verdict::ServerError && ask.method != Verb::Get,
                        verdict,
                        body: told.body,
                        date: told.date,
                    })))
                }
            }
        }
    }

    async fn read(&self, url: String) -> std::result::Result<(Value, Told), Early> {
        let told = self
            .ask(&Ask {
                method: Verb::Get,
                url,
                if_match: None,
                body: None,
            })
            .await?;
        match serde_json::from_str(&told.body) {
            Ok(value) => Ok((value, told)),
            Err(_) => Err(Box::new(Err(NoAnswer::Unsent {
                error: Error::Other("Outlook sent an answer PM couldn't read.".into()),
                why: Unsent::Local,
            }))),
        }
    }

    // --- a calendar's colour ---

    /// Give `calendar` one of Outlook's colours by name. It is the account's own, like a Google
    /// calendar's.
    pub(super) async fn put_colour(&self, calendar: &str, name: &str) -> Sent {
        let asked = Ask {
            method: Verb::Patch,
            url: address(&[calendar], &[]),
            if_match: None,
            body: Some(json!({ "color": name })),
        };
        match self.ask(&asked).await {
            Ok(_) => Ok(answer(Verdict::Ok, String::new(), None)),
            Err(early) => *early,
        }
    }

    /// The colour `calendar` has: Outlook's name for it, and the shade it is shown in.
    pub(super) async fn get_colour(&self, calendar: &str) -> Sent {
        let url = address(&[calendar], &[("$select", "id,color,hexColor")]);
        match self.read(url).await {
            Ok((is, _)) => {
                let name = is.get("color").and_then(Value::as_str);
                super::colour::now(name, colour_of(&is))
            }
            Err(early) => *early,
        }
    }

    /// Graph's own id for `id`: itself, or the event PM made under an id of its own.
    async fn graph_id(&self, calendar: &str, id: &str) -> std::result::Result<String, Early> {
        if !is_pm_id(id) {
            return Ok(id.to_string());
        }
        if let Some(known) = self.memory(|m| m.made.get(id).cloned()) {
            return Ok(known);
        }
        let filter = format!(
            "singleValueExtendedProperties/Any(ep: ep/id eq '{PM_ID}' and ep/value eq '{id}')"
        );
        let url = address(
            &[calendar, "events"],
            &[("$filter", filter.as_str()), ("$select", "id")],
        );
        let (found, told) = self.read(url).await?;
        let id_of = found.pointer("/value/0/id").and_then(Value::as_str);
        match id_of {
            Some(graph) => {
                self.memory(|m| m.made.insert(id.to_string(), graph.to_string()));
                Ok(graph.to_string())
            }
            None => Err(Box::new(Ok(answer(
                Verdict::Gone,
                String::new(),
                told.date,
            )))),
        }
    }

    /// Graph's copy of one event now, with a reply this command sent on it.
    async fn event(
        &self,
        calendar: &str,
        id: &str,
    ) -> std::result::Result<(Value, Option<DateTime<Utc>>), Early> {
        let id = self.graph_id(calendar, id).await?;
        let select = format!("{SELECT_EVENT},{SELECT_MORE}");
        let notes = event::notes_asked();
        let url = address(
            &[calendar, "events", &id],
            &[("$select", select.as_str()), ("$expand", notes.as_str())],
        );
        let (mut raw, told) = self.read(url).await?;
        if let Some(reply) = self.memory(|m| m.replies.get(&id).cloned()) {
            raw["responseStatus"]["response"] = json!(reply.response);
        }
        Ok((raw, told.date))
    }

    /// `raw` in Google's words, remembered for what may be asked next.
    fn told(&self, raw: &Value) -> Value {
        let mut out = self.reader.read(raw);
        let id = raw.get("id").and_then(Value::as_str).unwrap_or("");
        let occurrence = raw.get("seriesMasterId").and_then(Value::as_str).is_some();
        if let (Some(ical), false) = (raw.get("iCalUId").and_then(Value::as_str), occurrence) {
            self.memory(|m| m.stored.insert(ical.to_string(), id.to_string()));
        }
        if let Some(note) = self.memory(|m| m.replies.get(id).and_then(|r| r.note.clone())) {
            let mine = out
                .get_mut("attendees")
                .and_then(Value::as_array_mut)
                .into_iter()
                .flatten()
                .find(|a| a.get("self").and_then(Value::as_bool) == Some(true));
            if let Some(mine) = mine {
                mine["comment"] = json!(note);
            }
        }
        out
    }

    // --- reading ---

    async fn get_event(&self, calendar: &str, id: &str) -> std::result::Result<Sent, Early> {
        let (raw, date) = self.event(calendar, id).await?;
        Ok(done(self.told(&raw), date))
    }

    /// The event stored under `ical`, and for a series every occurrence changed or removed on its own,
    /// as Google lists them.
    async fn stored(
        &self,
        calendar: &str,
        ical: &str,
        page: Option<&str>,
    ) -> std::result::Result<Sent, Early> {
        if let Some(page) = page {
            return self.next_page(page).await;
        }
        let id = match self.memory(|m| m.stored.get(ical).cloned()) {
            Some(id) => id,
            None => {
                let filter = format!("iCalUId eq '{}'", ical.replace('\'', "''"));
                let url = address(
                    &[calendar, "events"],
                    &[("$filter", filter.as_str()), ("$select", "id")],
                );
                let (found, told) = self.read(url).await?;
                match found.pointer("/value/0/id").and_then(Value::as_str) {
                    Some(id) => id.to_string(),
                    None => return Ok(done(json!({ "items": [] }), told.date)),
                }
            }
        };
        let (raw, changed) = self.series(calendar, &id).await?;
        let mut items = vec![self.told(&raw)];
        items.extend(changed.items.iter().map(|e| self.told(e)));
        items.extend(
            changed
                .removed
                .iter()
                .filter_map(|occurrence| self.removed(&raw, occurrence)),
        );
        Ok(done(listing(items, changed.next), None))
    }

    /// The series PM split off the series `of`, each with its notes.
    async fn parts(
        &self,
        calendar: &str,
        of: &str,
        page: Option<&str>,
    ) -> std::result::Result<Sent, Early> {
        if let Some(page) = page {
            return self.next_page(page).await;
        }
        let of = self.graph_id(calendar, of).await?;
        let filter = format!(
            "singleValueExtendedProperties/Any(ep: ep/id eq '{}' and ep/value eq '{}')",
            event::note_id("pmSplitOf"),
            of.replace('\'', "''")
        );
        let notes = event::notes_asked();
        let url = address(
            &[calendar, "events"],
            &[
                ("$filter", filter.as_str()),
                ("$select", SELECT_EVENT),
                ("$expand", notes.as_str()),
                ("$top", PAGE),
            ],
        );
        self.page_at(url).await
    }

    /// The series `id` and what was changed in it one occurrence at a time.
    async fn series(
        &self,
        calendar: &str,
        id: &str,
    ) -> std::result::Result<(Value, Changed), Early> {
        let fields = format!("{SELECT_EVENT},{SELECT_MORE}");
        let select = format!("{fields},cancelledOccurrences,exceptionOccurrences");
        let expand = format!(
            "exceptionOccurrences($select={fields}),{}",
            event::notes_asked()
        );
        let url = address(
            &[calendar, "events", id],
            &[("$select", select.as_str()), ("$expand", expand.as_str())],
        );
        let (mut raw, _) = self.read(url).await?;
        let mut take = |key: &str| raw.as_object_mut().and_then(|o| o.remove(key));
        let link = take("exceptionOccurrences@odata.nextLink");
        let items = take("exceptionOccurrences");
        let removed = take("cancelledOccurrences");
        let repeats = raw.get("recurrence").is_some_and(Value::is_object);
        let list = |value: Option<Value>| match value {
            Some(Value::Array(list)) => Some(list),
            _ => None,
        };
        let (items, removed) = (list(items), list(removed));
        // Graph gives both lists for a series, empty ones included: one it left out wasn't read.
        let unread = repeats && (items.is_none() || removed.is_none());
        let next = link
            .and_then(|l| l.as_str().map(str::to_string))
            .or_else(|| unread.then(|| NO_MORE.to_string()));
        let changed = Changed {
            items: items.unwrap_or_default(),
            removed: removed
                .unwrap_or_default()
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect(),
            next,
        };
        Ok((raw, changed))
    }

    /// An occurrence removed from `series`, as Google lists one: its place, and that it's cancelled.
    /// Graph names it by the series and its day.
    fn removed(&self, series: &Value, occurrence: &str) -> Option<Value> {
        let day = occurrence.rsplit('.').next()?;
        let day: chrono::NaiveDate = day.parse().ok()?;
        let start = zone_node(series, "start", self.reader.here)?;
        let place = if start.get("date").is_some() {
            json!({ "date": day.format("%Y-%m-%d").to_string() })
        } else {
            let zone: chrono_tz::Tz = start.get("timeZone")?.as_str()?.parse().ok()?;
            let at = DateTime::parse_from_rfc3339(start.get("dateTime")?.as_str()?).ok()?;
            let time = at.with_timezone(&zone).time();
            let at = crate::calendar_recur::SeriesStart::Timed {
                local: day.and_time(time),
                zone,
            };
            json!({ "dateTime": instant_text(&at)?, "timeZone": zone.name() })
        };
        Some(json!({
            "id": occurrence,
            "status": "cancelled",
            "recurringEventId": series.get("id"),
            "originalStartTime": place,
        }))
    }

    /// The occurrences of `id` in a window. Graph lists no others, and none that were removed; without
    /// a window PM doesn't ask, and the listing reads as unread rather than empty.
    async fn instances(
        &self,
        calendar: &str,
        id: &str,
        window: Option<(String, String)>,
        whole: bool,
        page: Option<&str>,
    ) -> std::result::Result<Sent, Early> {
        if let Some(page) = page {
            return self.next_page(page).await;
        }
        let edges = match window {
            Some((from, to)) => event::graph_instant(&from).zip(event::graph_instant(&to)),
            None => self.whole_of(calendar, id).await?,
        };
        let Some((from, to)) = edges else {
            return Ok(unread());
        };
        let id = self.graph_id(calendar, id).await?;
        let more = format!("{SELECT_EVENT},{SELECT_MORE}");
        let url = address(
            &[calendar, "events", &id, "instances"],
            &[
                ("startDateTime", from.as_str()),
                ("endDateTime", to.as_str()),
                ("$top", PAGE),
                ("$select", if whole { more.as_str() } else { SELECT_EVENT }),
            ],
        );
        self.page_at(url).await
    }

    /// A window that holds every occurrence of a series that ends after so many, which is when PM has
    /// to count them. `None` for any other series, or one longer than Graph lists at once.
    async fn whole_of(
        &self,
        calendar: &str,
        id: &str,
    ) -> std::result::Result<Option<(String, String)>, Early> {
        let (raw, _) = self.event(calendar, id).await?;
        let edges = |event: &Value| {
            let start = event::series_start(event.get("start")?, self.reader.here)?;
            let lines = event.get("recurrence")?.get(0)?.as_str()?.to_string();
            let parsed = lines::parse(&[lines]);
            let (_, facts) = lines::series_rule(&parsed).ok()?;
            facts.count?;
            let last = last_occurrence(&facts, &start).ok()??;
            let (from, to) = (
                start.date() - Days::new(2),
                last.day_in(start.zone()) + Days::new(2),
            );
            let edge = |day: chrono::NaiveDate| format!("{}T00:00:00Z", day.format("%Y-%m-%d"));
            ((to - from).num_days() <= LISTED_DAYS).then(|| (edge(from), edge(to)))
        };
        Ok(edges(&self.reader.read(&raw)))
    }

    async fn next_page(&self, link: &str) -> std::result::Result<Sent, Early> {
        // Only a link Graph gave: the sender refuses any other address too.
        if link == NO_MORE || !microsoft::is_graph_url(link) {
            return Ok(unread());
        }
        self.page_at(link.to_string()).await
    }

    async fn page_at(&self, url: String) -> std::result::Result<Sent, Early> {
        let (page, told) = self.read(url).await?;
        let Some(events) = page.get("value").and_then(Value::as_array) else {
            return Ok(unread());
        };
        let items = events.iter().map(|e| self.told(e)).collect();
        let next = page
            .get("@odata.nextLink")
            .and_then(Value::as_str)
            .map(str::to_string);
        Ok(done(listing(items, next), told.date))
    }

    // --- changing ---

    /// The event a change is for, at the version it was planned on.
    async fn at_version(
        &self,
        calendar: &str,
        id: &str,
        plan: &RequestPlan,
    ) -> std::result::Result<Value, Early> {
        let (raw, date) = self.event(calendar, id).await?;
        if plan.if_match.is_some() && etag_of(&raw) != plan.if_match {
            return Err(Box::new(Ok(answer(Verdict::Conflict, String::new(), date))));
        }
        Ok(raw)
    }

    async fn change(
        &self,
        calendar: &str,
        id: &str,
        plan: &RequestPlan,
    ) -> std::result::Result<Sent, Early> {
        let raw = self.at_version(calendar, id, plan).await?;
        let empty = Map::new();
        let body = plan.body.as_ref().and_then(Value::as_object);
        let body = body.unwrap_or(&empty);
        let id = text(&raw, "id").to_string();
        if body.get("status").and_then(Value::as_str) == Some("cancelled") {
            self.remove(calendar, &id, &raw, tells(plan)).await?;
            let mut gone = self.told(&raw);
            gone["status"] = json!("cancelled");
            return Ok(done(gone, None));
        }
        if body.get("attendeesOmitted").and_then(Value::as_bool) == Some(true) {
            return self.answer_invitation(calendar, &id, &raw, body).await;
        }
        if !tells(plan) && emails_guests(&raw, &self.reader.me) {
            return Ok(held_back(TOLD_ANYWAY));
        }
        if body.contains_key("description") && flag(&raw, "isOnlineMeeting") {
            return Ok(held_back(MEETING_TEXT));
        }
        let places = ["start", "end", "recurrence"];
        if text(&raw, "type") == "seriesMaster" && places.iter().any(|k| body.contains_key(*k)) {
            let (_, changed) = self.series(calendar, &id).await?;
            if !changed.items.is_empty() || !changed.removed.is_empty() {
                return Ok(held_back(OUTSIDE));
            }
            if changed.next.is_some() {
                return Ok(held_back(UNCHECKED));
            }
        }
        let graph = match self.reader.write(body, Some(&raw)) {
            Ok(graph) => graph,
            Err(refusal) => return Ok(refused(refusal)),
        };
        let told = self
            .ask(&Ask {
                method: Verb::Patch,
                url: address(&[calendar, "events", &id], &[]),
                if_match: plan.if_match.clone(),
                body: Some(graph),
            })
            .await?;
        Ok(self.changed(told, body))
    }

    /// The answer to a change that was made: Graph's copy, or none PM can read (the caller looks).
    fn changed(&self, told: Told, sent: &Map<String, Value>) -> Sent {
        let raw: Option<Value> = serde_json::from_str(&told.body).ok();
        let Some(raw) = raw.filter(|raw| raw.get("id").is_some_and(Value::is_string)) else {
            return Ok(answer(Verdict::Ok, String::new(), told.date));
        };
        let mut out = self.told(&raw);
        // Outlook writes a description its own way. One that reads as the same text and formatting is
        // the one that was sent.
        if let Some(words) = sent.get("description").and_then(Value::as_str) {
            let as_sent = html::read(Some(&html::write(words)));
            let held = out.get("description").and_then(Value::as_str).unwrap_or("");
            // A Teams call asked for with it puts its joining details below.
            let with_call = call::asks_for_meet(sent) && held.starts_with(&as_sent);
            if as_sent == held || with_call {
                out["description"] = json!(words);
            }
        }
        // Graph shows a named property only to a read that asks for it.
        if let Some(notes) = sent.get("extendedProperties") {
            out["extendedProperties"] = notes.clone();
        }
        done(out, told.date)
    }

    /// Reply to an invitation: the user's own entry is all `body` changes.
    async fn answer_invitation(
        &self,
        calendar: &str,
        id: &str,
        raw: &Value,
        body: &Map<String, Value>,
    ) -> std::result::Result<Sent, Early> {
        let mine = body.get("attendees").and_then(|list| list.get(0));
        let word = mine
            .and_then(|m| m.get("responseStatus"))
            .and_then(Value::as_str);
        let (action, response) = match word {
            Some("accepted") => ("accept", "accepted"),
            Some("tentative") => ("tentativelyAccept", "tentativelyAccepted"),
            Some("declined") => ("decline", "declined"),
            _ => return Ok(refused(Refusal::GoogleOnly)),
        };
        // An unsent note is an empty one; Google's shape says which by leaving it out.
        let note = mine
            .and_then(|m| m.get("comment"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let mut out = raw.clone();
        self.respond(calendar, id, action, note.as_deref(), true)
            .await?;
        self.memory(|m| {
            m.replies
                .insert(id.to_string(), SentReply { response, note })
        });
        out["responseStatus"]["response"] = json!(response);
        Ok(done(self.told(&out), None))
    }

    async fn respond(
        &self,
        calendar: &str,
        id: &str,
        action: &str,
        note: Option<&str>,
        tell: bool,
    ) -> std::result::Result<(), Early> {
        self.ask(&Ask {
            method: Verb::Post,
            url: address(&[calendar, "events", id, action], &[]),
            if_match: None,
            body: Some(json!({ "comment": note.unwrap_or(""), "sendResponse": tell })),
        })
        .await
        .map(|_| ())
    }

    async fn delete(
        &self,
        calendar: &str,
        id: &str,
        plan: &RequestPlan,
    ) -> std::result::Result<Sent, Early> {
        let raw = self.at_version(calendar, id, plan).await?;
        let id = text(&raw, "id").to_string();
        let date = self.remove(calendar, &id, &raw, tells(plan)).await?;
        Ok(Ok(answer(Verdict::Ok, String::new(), date)))
    }

    /// Take an event (or one occurrence) off the calendar. Someone else's is declined first, which is
    /// how its organiser hears of it, as Google tells them; Outlook usually takes a declined one off
    /// the calendar itself.
    async fn remove(
        &self,
        calendar: &str,
        id: &str,
        raw: &Value,
        tell: bool,
    ) -> std::result::Result<Option<DateTime<Utc>>, Early> {
        if !tell && emails_guests(raw, &self.reader.me) {
            return Err(Box::new(held_back(TOLD_ANYWAY)));
        }
        let invited = !flag(raw, "isOrganizer")
            && raw
                .get("attendees")
                .and_then(Value::as_array)
                .is_some_and(|list| !list.is_empty());
        let declined = raw
            .pointer("/responseStatus/response")
            .and_then(Value::as_str)
            == Some("declined");
        let decline = invited && !declined && tell;
        if decline {
            self.respond(calendar, id, "decline", None, true).await?;
        }
        let told = self
            .ask(&Ask {
                method: Verb::Delete,
                url: address(&[calendar, "events", id], &[]),
                // The decline itself makes a new version.
                if_match: if decline { None } else { etag_of(raw) },
                body: None,
            })
            .await;
        match told {
            Ok(told) => Ok(told.date),
            Err(early) => match *early {
                Ok(reply) if decline && reply.verdict == Verdict::Gone => Ok(reply.date),
                // The decline went, whatever became of the rest: the caller looks.
                Ok(reply) if decline => Err(Box::new(Ok(Reply {
                    maybe_applied: true,
                    ..reply
                }))),
                Err(no_answer) if decline => Err(Box::new(Err(NoAnswer::Lost {
                    error: no_answer.into_error(),
                    retried: false,
                }))),
                other => Err(Box::new(other)),
            },
        }
    }

    async fn create(&self, calendar: &str, plan: &RequestPlan) -> std::result::Result<Sent, Early> {
        let Some(body) = plan.body.as_ref().and_then(Value::as_object) else {
            return Ok(refused(Refusal::GoogleOnly));
        };
        let guests = body.get("attendees").and_then(Value::as_array);
        if !tells(plan) && guests.is_some_and(|list| !list.is_empty()) {
            return Ok(held_back(TOLD_ANYWAY));
        }
        let graph = match self.reader.write(body, None) {
            Ok(graph) => graph,
            Err(refusal) => return Ok(refused(refusal)),
        };
        let told = self
            .ask(&Ask {
                method: Verb::Post,
                url: address(&[calendar, "events"], &[]),
                if_match: None,
                body: Some(graph),
            })
            .await?;
        let made: Option<Value> = serde_json::from_str(&told.body).ok();
        if let (Some(mine), Some(theirs)) = (
            body.get("id").and_then(Value::as_str),
            made.as_ref()
                .and_then(|m| m.get("id"))
                .and_then(Value::as_str),
        ) {
            self.memory(|m| m.made.insert(mine.to_string(), theirs.to_string()));
        }
        Ok(self.changed(told, body))
    }
}

/// What was changed in a series one occurrence at a time, and where the rest is, if there's more.
struct Changed {
    items: Vec<Value>,
    /// The occurrences removed, by Graph's name for each.
    removed: Vec<String>,
    next: Option<String>,
}

/// A calendar's address in Graph, `path` below it.
fn address(path: &[&str], query: &[(&str, &str)]) -> String {
    let mut url =
        reqwest::Url::parse(microsoft::GRAPH_API).expect("the Graph API base is a valid URL");
    url.path_segments_mut()
        .expect("the Graph API base can take path segments")
        .extend(["me", "calendars"])
        .extend(path);
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    url.to_string()
}

/// A series' occurrence as an instant with its offset. The later side of a gap, the first of two.
fn instant_text(start: &crate::calendar_recur::SeriesStart) -> Option<String> {
    use chrono::TimeZone;
    let crate::calendar_recur::SeriesStart::Timed { local, zone } = start else {
        return None;
    };
    let at = zone.from_local_datetime(local).earliest().or_else(|| {
        zone.from_local_datetime(&(*local + chrono::Duration::hours(1)))
            .earliest()
    })?;
    Some(at.to_rfc3339_opts(chrono::SecondsFormat::Secs, false))
}

fn text<'a>(raw: &'a Value, key: &str) -> &'a str {
    raw.get(key).and_then(Value::as_str).unwrap_or("")
}

fn flag(raw: &Value, key: &str) -> bool {
    raw.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// The user said yes to telling the guests, or there are none.
fn tells(plan: &RequestPlan) -> bool {
    !plan.url.contains("sendUpdates=none")
}

/// Whether Outlook would email anyone about a change to `raw`: the user organises it and someone else,
/// not a room, is on it.
fn emails_guests(raw: &Value, me: &str) -> bool {
    flag(raw, "isOrganizer")
        && raw
            .get("attendees")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|a| text(a, "type") != "resource")
            .filter_map(|a| a.pointer("/emailAddress/address").and_then(Value::as_str))
            .any(|address| !crate::outlook_calendar::same_address(address, me))
}

pub(super) fn listing(items: Vec<Value>, next: Option<String>) -> Value {
    let mut out = json!({ "items": items });
    if let Some(next) = next {
        out["nextPageToken"] = json!(next);
    }
    out
}

pub(super) fn answer(verdict: Verdict, body: String, date: Option<DateTime<Utc>>) -> Reply {
    Reply {
        verdict,
        body,
        maybe_applied: false,
        date,
    }
}

pub(super) fn done(body: Value, date: Option<DateTime<Utc>>) -> Sent {
    Ok(answer(Verdict::Ok, body.to_string(), date))
}

/// A page PM can't have: the listing it ends reads as cut short.
pub(super) fn unread() -> Sent {
    held_back("")
}

/// Not sent, and why in words for the user.
pub(super) fn held_back(why: &str) -> Sent {
    Ok(answer(Verdict::HeldBack(why.into()), String::new(), None))
}

fn refused(why: Refusal) -> Sent {
    held_back(&why.to_string())
}

/// Graph's answer read as Google's would be. Graph says which by a code of its own in the body.
fn verdict_of(status: u16, body: &str) -> Verdict {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let code = parsed
        .as_ref()
        .and_then(|v| v.pointer("/error/code"))
        .and_then(Value::as_str)
        .unwrap_or("");
    match (status, code) {
        (200..=299, _) => Verdict::Ok,
        (_, "ErrorItemNotFound") => Verdict::Gone,
        (_, "ErrorDuplicateTransactionId") => Verdict::Duplicate,
        (_, "ErrorIrresolvableConflict" | "ErrorStaleObject") => Verdict::Conflict,
        (_, "ErrorOccurrenceCrossingBoundary") => Verdict::HeldBack(CROSSING.into()),
        (_, "ApplicationThrottled") => Verdict::RateLimited,
        _ => classify::classify(status, body),
    }
}
