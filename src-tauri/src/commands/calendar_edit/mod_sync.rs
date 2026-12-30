// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A mod's list in the person's Google Calendar (#1405): the sending half of [`crate::mod_calendar_sync`],
//! which has the rules. A mod reaches none of this. It leaves a list with PM, and PM's own window turns the
//! sync on, after showing what it will write (INVARIANTS.md I-22).
//!
//! One run ([`run`]): read the events that carry the mod's mark, compare each with the list and with what
//! PM left there last time, then send what is needed, one request for each event. Each write goes out on
//! the version PM just read, so a change made in Google in between is never lost: the next run sees it. A
//! new event's id is written down before it is sent, so one whose answer never came is found again and not
//! made twice.
//!
//! Google Calendar only. Nobody is ever emailed: PM's events have no guests, and an event with guests
//! can't be linked.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;

use super::service::Service;
use super::{
    drop_hash, failure_message, get, list_pages, read_only_message, resolve_calendar, series_key,
    CalendarTarget, Fetched, Host, InFlight, Wire, OFFLINE, QUOTA,
};
use crate::calendar;
use crate::calendar_write::classify::Verdict;
use crate::calendar_write::dto::Notify;
use crate::calendar_write::gate;
use crate::calendar_write::plan::{self, is_plain_segment, VersionFlags};
use crate::calendar_write::series::guests_on;
use crate::error::{Error, Result};
use crate::mod_calendar_sync::{self as sync, Held, Item, Link, Repeats, State, Step};

/// Pages of 250 events: twice what one mod's list can come to.
const PAGES: usize = 3;

const UNREADABLE: &str = "PM couldn't read this calendar from Google, so nothing was changed. It \
                          tries again by itself.";
const SIGN_IN: &str = "Google wants you to sign in again. Reconnect the account in Settings › \
                       Connectors › Google Calendar.";
const BUSY: &str = "Google is busy right now. PM tries again by itself.";

/// Who the run is for, and where it goes.
pub(super) struct Sync<'a, W, H> {
    pub wire: &'a W,
    pub host: &'a H,
    /// PM's id of the calendar, and Google's.
    pub calendar: &'a str,
    pub remote: &'a str,
    pub mod_id: &'a str,
    /// The mod's name, as the block in a description says it.
    pub name: &'a str,
    pub new_id: fn() -> String,
}

/// What a run did, for whoever has to be told.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct Ran {
    /// Something was sent, so the calendar has to be read again.
    pub wrote: bool,
    /// What the mod can ask about changed (a change to offer, one that is settled, a problem).
    pub news: bool,
}

/// One event with something to do.
struct Task {
    key: String,
    step: Step,
    event: Option<Value>,
    link: Option<Link>,
}

/// Bring the calendar and the list together. `yes`: the person said that many events may be deleted.
pub(super) async fn run<W: Wire, H: Host>(ctx: &Sync<'_, W, H>, yes: bool) -> Result<Ran> {
    let Some((state, items)) = ctx.host.with_conn(|conn| read(conn, ctx.mod_id))? else {
        return Ok(Ran::default());
    };
    let before = told(&state);
    let wrote = match tasks(ctx, &state, &items).await {
        Ok(tasks) => send_all(ctx, &state, &items, tasks, yes).await?,
        Err(problem) => {
            stop(ctx, problem)?;
            false
        }
    };
    if wrote {
        drop_hash(ctx.host, ctx.calendar);
    }
    let after = ctx
        .host
        .with_conn(|conn| sync::state(conn, ctx.mod_id))?
        .map(|s| told(&s));
    Ok(Ran {
        wrote,
        news: after != Some(before),
    })
}

/// What a mod is told of a state, for seeing whether it changed.
fn told(state: &State) -> (Vec<(String, sync::Edit)>, bool) {
    let edits = state
        .links
        .iter()
        .filter_map(|(key, link)| Some((key.clone(), link.edit.clone()?)))
        .collect();
    (edits, state.problem.is_some())
}

/// The state and the list, or `None` when there is nothing to do: it is off, or the list can't be read, and
/// a list PM can't read is no reason to delete anything.
fn read(conn: &Connection, mod_id: &str) -> Result<Option<(State, BTreeMap<String, Item>)>> {
    let Some(state) = sync::state(conn, mod_id)? else {
        return Ok(None);
    };
    let items = match sync::items(conn, mod_id)? {
        _ if state.leaving => Vec::new(),
        Some(items) => items,
        None => return Ok(None),
    };
    let items = items.into_iter().map(|i| (i.key.clone(), i)).collect();
    Ok(Some((state, items)))
}

/// What each item and each event needs, from what Google holds now. `Err`: why PM can't tell.
async fn tasks<W: Wire, H: Host>(
    ctx: &Sync<'_, W, H>,
    state: &State,
    items: &BTreeMap<String, Item>,
) -> std::result::Result<Vec<Task>, String> {
    let page = |token: Option<&str>| plan::events_of_mod(ctx.remote, ctx.mod_id, token);
    let listed = list_pages(ctx.wire, page, PAGES).await;
    if !listed.complete {
        return Err(UNREADABLE.into());
    }
    let events: Vec<Value> = listed
        .items
        .into_iter()
        .filter(|e| !sync::is_gone(e) && e.get("recurringEventId").is_none())
        .collect();
    let keys: BTreeSet<&String> = state.links.keys().chain(items.keys()).collect();
    let mut out = Vec::new();
    for key in keys {
        let marked: Vec<&Value> = events
            .iter()
            .filter(|e| sync::key_on(e, ctx.mod_id) == Some(key))
            .collect();
        let (link, event) = match state.links.get(key) {
            Some(link) => holding(ctx, link, &marked).await?,
            // The mark of a sync that was on before: that event is this item's.
            None => match latest(&marked) {
                Some(event) => (Some(adopted(event, items.get(key))), Some(event.clone())),
                None => (None, None),
            },
        };
        let held = event.as_ref().map_or(Held::Gone, Held::Event);
        out.push(Task {
            step: sync::decide(items.get(key), link.as_ref(), held),
            key: key.clone(),
            event,
            link,
        });
    }
    Ok(out)
}

/// `link` with the event it stands for now. "This and following", changed in Google, ends the event PM
/// knows and starts another with the same marks: that one goes on, so PM follows it.
async fn holding<W: Wire, H: Host>(
    ctx: &Sync<'_, W, H>,
    link: &Link,
    marked: &[&Value],
) -> std::result::Result<(Option<Link>, Option<Value>), String> {
    let known = marked.iter().find(|e| id_of(e) == link.event);
    let event = match known {
        Some(event) => (*event).clone(),
        // Not listed: gone, or its marks are. Asked for by itself before PM believes it is gone.
        None => match get(ctx.wire, ctx.remote, &link.event).await {
            Fetched::Event(event) if !sync::is_gone(&event) => event,
            Fetched::Event(_) => {
                // Its id is used up, so one that is made again needs a new one.
                let link = Link {
                    sending: false,
                    ..link.clone()
                };
                return Ok((Some(link), None));
            }
            Fetched::Gone => return Ok((Some(link.clone()), None)),
            Fetched::Reauth => return Err(SIGN_IN.into()),
            Fetched::Busy => return Err(BUSY.into()),
            Fetched::Failed(why) => return Err(why),
        },
    };
    let goes_on = |e: &Value| sync::seen(e).repeats != Repeats::Ends;
    if !goes_on(&event) {
        if let Some(next) = latest(marked).filter(|e| goes_on(e)) {
            let link = Link {
                event: id_of(next).to_string(),
                ..link.clone()
            };
            return Ok((Some(link), Some(next.clone())));
        }
    }
    Ok((Some(link.clone()), Some(event)))
}

/// The one that starts last.
fn latest<'a>(events: &[&'a Value]) -> Option<&'a Value> {
    events
        .iter()
        .filter(|e| is_plain_segment(id_of(e)))
        .max_by_key(|e| sync::seen(e).start)
        .copied()
}

fn adopted(event: &Value, item: Option<&Item>) -> Link {
    let made = sync::made(event);
    Link {
        event: id_of(event).to_string(),
        made,
        sending: false,
        // Of an event of the person's own, only PM's lines are PM's to write.
        item: item.filter(|_| !made).map(without_lines),
        seen: Some(sync::seen(event)),
        edit: None,
        keep: false,
    }
}

fn without_lines(item: &Item) -> Item {
    Item {
        lines: Vec::new(),
        ..item.clone()
    }
}

fn id_of(event: &Value) -> &str {
    event.get("id").and_then(Value::as_str).unwrap_or_default()
}

/// Change what PM remembers, over what it holds now: the mod may have answered an offer meanwhile. Nothing
/// is written once the sync is off.
fn remember<W, H: Host>(ctx: &Sync<'_, W, H>, change: impl FnOnce(&mut State)) -> Result<()> {
    ctx.host.with_conn(|conn| {
        if let Some(mut state) = sync::state(conn, ctx.mod_id)? {
            change(&mut state);
            sync::set_state(conn, ctx.mod_id, &state)?;
        }
        Ok(())
    })
}

fn stop<W, H: Host>(ctx: &Sync<'_, W, H>, problem: String) -> Result<()> {
    remember(ctx, |s| s.problem = Some(problem))
}

/// Send what `tasks` need. Answers whether anything went out.
async fn send_all<W: Wire, H: Host>(
    ctx: &Sync<'_, W, H>,
    state: &State,
    items: &BTreeMap<String, Item>,
    tasks: Vec<Task>,
    yes: bool,
) -> Result<bool> {
    let removes = |t: &Task| matches!(t.step, Step::Delete | Step::Unlink);
    let removed = tasks.iter().filter(|t| removes(t)).count();
    let ask = !yes && !state.leaving && !sync::may_delete(removed, state.links.len());
    let mut wrote = false;
    for task in tasks {
        if ask && removes(&task) {
            continue;
        }
        match one(ctx, items.get(&task.key), task).await? {
            Did::Nothing => {}
            Did::Wrote => wrote = true,
            Did::Stop(why) => {
                stop(ctx, why)?;
                return Ok(wrote);
            }
        }
    }
    remember(ctx, |s| {
        s.asks = if ask { removed } else { 0 };
        s.problem = None;
        s.last = Some(chrono::Utc::now().to_rfc3339());
    })?;
    Ok(wrote)
}

enum Did {
    Nothing,
    Wrote,
    /// The rest would meet the same.
    Stop(String),
}

async fn one<W: Wire, H: Host>(
    ctx: &Sync<'_, W, H>,
    item: Option<&Item>,
    task: Task,
) -> Result<Did> {
    let Task {
        key,
        step,
        event,
        link,
    } = task;
    let settle = |event: &Value| {
        let link = Link {
            event: id_of(event).to_string(),
            made: link.as_ref().is_some_and(|l| l.made),
            sending: false,
            item: item.cloned(),
            seen: Some(sync::seen(event)),
            edit: None,
            keep: false,
        };
        remember(ctx, |s| {
            s.links.insert(key.clone(), link);
        })
    };
    let etag = |event: &Value| {
        event
            .get("etag")
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    match (step, item, event) {
        (Step::Settle, _, Some(event)) => settle(&event).map(|()| Did::Nothing),
        (Step::Offer(edit), _, _) => {
            let link = link.map(|l| Link {
                edit: Some(edit),
                ..l
            });
            remember(ctx, |s| {
                if let Some(link) = link {
                    s.links.insert(key, link);
                }
            })?;
            Ok(Did::Nothing)
        }
        (Step::Drop, _, _) => {
            remember(ctx, |s| {
                s.links.remove(&key);
            })?;
            Ok(Did::Nothing)
        }
        (Step::Create, Some(item), _) => {
            // One that was sent and never seen keeps its id, so it can't be there twice.
            let id = link
                .filter(|l| l.sending)
                .map_or_else(ctx.new_id, |l| l.event);
            create(ctx, item, id).await
        }
        (Step::Patch(fields), Some(item), Some(event)) => {
            let body = sync::patch(ctx.mod_id, ctx.name, item, &event, fields);
            let (Some(body), Some(etag)) = (body, etag(&event)) else {
                return Ok(Did::Nothing);
            };
            let id = id_of(&event);
            let Some(_claim) = InFlight::claim(ctx.host.edit(), &series_key(ctx.remote, id)) else {
                return Ok(Did::Nothing);
            };
            let request = plan::patch_event(
                ctx.remote,
                id,
                &etag,
                body,
                Notify::None,
                VersionFlags::default(),
            );
            match answer(ctx, &request).await {
                Answer::Ok(now) => {
                    settle(&now)?;
                    Ok(Did::Wrote)
                }
                Answer::Moved | Answer::Gone => Ok(Did::Nothing),
                Answer::Stop(why) => Ok(Did::Stop(why)),
            }
        }
        (step @ (Step::Delete | Step::Unlink), _, Some(event)) => {
            let Some(etag) = etag(&event) else {
                return Ok(Did::Nothing);
            };
            let id = id_of(&event);
            let Some(_claim) = InFlight::claim(ctx.host.edit(), &series_key(ctx.remote, id)) else {
                return Ok(Did::Nothing);
            };
            let request = if step == Step::Delete {
                plan::delete_event(ctx.remote, id, &etag, Notify::None)
            } else {
                let body = sync::unlinked(&event);
                let flags = VersionFlags::default();
                plan::patch_event(ctx.remote, id, &etag, body, Notify::None, flags)
            };
            match answer(ctx, &request).await {
                Answer::Ok(_) | Answer::Gone => {
                    remember(ctx, |s| {
                        s.links.remove(&key);
                    })?;
                    Ok(Did::Wrote)
                }
                Answer::Moved => Ok(Did::Nothing),
                Answer::Stop(why) => Ok(Did::Stop(why)),
            }
        }
        _ => Ok(Did::Nothing),
    }
}

/// Make the event for `item` under `id`, written down first.
async fn create<W: Wire, H: Host>(ctx: &Sync<'_, W, H>, item: &Item, id: String) -> Result<Did> {
    let Some(body) = sync::new_event(ctx.mod_id, ctx.name, item) else {
        return Ok(Did::Nothing);
    };
    let sending = Link {
        event: id.clone(),
        made: true,
        sending: true,
        item: None,
        seen: None,
        edit: None,
        keep: false,
    };
    let mut on = false;
    remember(ctx, |s| {
        s.links.insert(item.key.clone(), sending.clone());
        on = !s.leaving;
    })?;
    // Turned off while this run was on its way.
    if !on {
        return Ok(Did::Nothing);
    }
    // Version 1 of the call fields: Google then adds no Meet call of its own (`VersionFlags`).
    let flags = VersionFlags {
        conference: true,
        ..VersionFlags::default()
    };
    let request = plan::insert_event(ctx.remote, &id, body, Notify::None, flags);
    match answer(ctx, &request).await {
        Answer::Ok(event) => {
            let link = Link {
                sending: false,
                item: Some(item.clone()),
                seen: Some(sync::seen(&event)),
                ..sending
            };
            remember(ctx, |s| {
                s.links.insert(item.key.clone(), link);
            })?;
            Ok(Did::Wrote)
        }
        // It is there already, from a time PM didn't hear back: the next run finds it.
        Answer::Moved => Ok(Did::Wrote),
        Answer::Gone => Ok(Did::Stop(
            "Google couldn't find this calendar for this account.".into(),
        )),
        Answer::Stop(why) => Ok(Did::Stop(why)),
    }
}

enum Answer {
    /// Google took it. Its copy, or null for a delete.
    Ok(Value),
    /// Changed in Google since PM read it, or there already: the next run looks again.
    Moved,
    Gone,
    Stop(String),
}

async fn answer<W: Wire, H: Host>(ctx: &Sync<'_, W, H>, request: &plan::RequestPlan) -> Answer {
    let reply = match ctx.wire.send(request).await {
        Ok(reply) => reply,
        Err(none) => {
            return Answer::Stop(match none.into_error() {
                Error::Reauth(_) => SIGN_IN.into(),
                Error::Http(_) => OFFLINE.into(),
                other => other.to_string(),
            })
        }
    };
    match reply.verdict {
        Verdict::Ok => Answer::Ok(serde_json::from_str(&reply.body).unwrap_or_default()),
        Verdict::Conflict | Verdict::Duplicate => Answer::Moved,
        Verdict::Gone => Answer::Gone,
        Verdict::Reauth => Answer::Stop(SIGN_IN.into()),
        Verdict::RateLimited => Answer::Stop(BUSY.into()),
        Verdict::QuotaExceeded => Answer::Stop(QUOTA.into()),
        Verdict::ReadOnly | Verdict::InsufficientScope | Verdict::NotOrganizer => {
            Answer::Stop("Google doesn't let this account change this calendar.".into())
        }
        other => Answer::Stop(failure_message(&other)),
    }
}

// --- turning it on ---

/// Turn the sync on for `calendar`. The items in `own` go into the events the person has already; the first
/// run then writes. An event that can't be linked after all gets one of PM's beside it, which is what the
/// window showed for it.
pub(super) async fn turn_on<W: Wire, H: Host>(
    ctx: &Sync<'_, W, H>,
    own: &BTreeSet<String>,
    today: &str,
) -> Result<()> {
    let items = ctx
        .host
        .with_conn(|conn| sync::items(conn, ctx.mod_id))?
        .unwrap_or_default();
    let mut links = BTreeMap::new();
    for item in items.into_iter().filter(|i| own.contains(&i.key)) {
        let theirs = ctx
            .host
            .with_conn(|conn| own_event(conn, ctx.calendar, &item, today))?;
        let Some((id, _)) = theirs else { continue };
        let Fetched::Event(event) = get(ctx.wire, ctx.remote, &id).await else {
            continue;
        };
        if !linkable(&event) {
            continue;
        }
        links.insert(
            item.key.clone(),
            Link {
                event: id,
                made: false,
                sending: false,
                seen: Some(sync::seen(&event)),
                // Only PM's lines are new to it: the title and the days are the person's own.
                item: Some(without_lines(&item)),
                edit: None,
                keep: false,
            },
        );
    }
    let state = State {
        calendar: ctx.calendar.to_string(),
        links,
        ..State::default()
    };
    ctx.host
        .with_conn(|conn| sync::set_state(conn, ctx.mod_id, &state))
}

/// Whether PM may write its lines into `event`: a repeating one of the person's own, without guests, that
/// isn't there for a mod already.
fn linkable(event: &Value) -> bool {
    let organised = event.pointer("/organizer/self").and_then(Value::as_bool);
    !sync::is_gone(event)
        && event.get("recurrence").is_some()
        && organised != Some(false)
        && !guests_on(event)
        && event
            .pointer("/extendedProperties/private")
            .and_then(|p| p.get(sync::MOD_PROPERTY))
            .is_none()
}

/// The person's own repeating event `item` came from, when it is in `calendar` and goes on: Google's id
/// of it, and its title.
fn own_event(
    conn: &Connection,
    calendar: &str,
    item: &Item,
    today: &str,
) -> Result<Option<(String, String)>> {
    let Some(uid) = &item.uid else {
        return Ok(None);
    };
    let mut found = conn.prepare(
        "SELECT series_id, summary FROM calendar_events \
         WHERE calendar_id = ?1 AND uid = ?2 AND recurring = 1 AND organizer_self = 1 \
           AND series_id IS NOT NULL AND substr(start, 1, 10) >= ?3 \
           AND COALESCE(attendees, '[]') = '[]' \
         ORDER BY start LIMIT 1",
    )?;
    let mut rows = found.query(params![calendar, uid, today])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let id: String = row.get(0)?;
    Ok(is_plain_segment(&id).then_some((id, row.get(1)?)))
}

// --- PM's window ---

/// A Google calendar the person can choose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SyncCalendar {
    pub id: String,
    pub name: String,
    pub account: String,
    /// Why PM can't write in it, in words.
    pub blocked: Option<String>,
}

/// One event as it will be written.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SyncItem {
    pub key: String,
    pub title: String,
    pub start: String,
    pub repeat: crate::calendar_repeats::Rhythm,
    /// What its description will say.
    pub text: String,
    /// The title of the event the person has already, in the calendar asked about.
    pub own: Option<String>,
}

/// What PM's window shows of a mod's sync.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SyncView {
    /// The calendar it goes to, while it is on.
    pub on: Option<String>,
    /// It is being taken out of the calendar, and isn't all gone yet.
    pub leaving: bool,
    pub calendars: Vec<SyncCalendar>,
    pub items: Vec<SyncItem>,
    /// What the list was when this was read ([`sync::digest`]).
    pub digest: String,
    /// How many events PM keeps in the calendar.
    pub events: usize,
    /// How many of them were changed in Google and wait for an answer.
    pub changed: usize,
    /// How many deletes wait for a yes.
    pub asks: usize,
    pub problem: Option<String>,
    pub last: Option<String>,
}

/// The Google calendars PM shows, and what is needed to tell whether PM can write in each. The caller asks
/// the keychain with the store let go.
pub(super) fn targets(conn: &Connection) -> Result<Vec<(CalendarTarget, String)>> {
    let accounts = calendar::list_sources(conn, Some("google"))?;
    let mut out = Vec::new();
    for cal in calendar::list_calendars(conn)? {
        if !cal.selected {
            continue;
        }
        let Some(account) = accounts.iter().find(|a| a.id == cal.source_id) else {
            continue;
        };
        if let Ok(target) = resolve_calendar(conn, &cal.id, "")? {
            if target.service == Service::Google {
                out.push((target, account.label.clone()));
            }
        }
    }
    Ok(out)
}

/// Why PM can't write new events in `target`, or `None`.
pub(super) fn blocked(
    target: &CalendarTarget,
    editing: crate::calendar_editing::EditingStatus,
) -> Option<&'static str> {
    if target.service != Service::Google || !target.selected {
        return Some("PM can only do this in a Google calendar that it shows.");
    }
    gate::create_block(editing, target.facts.access_role.as_deref(), None).map(read_only_message)
}

/// The view of `mod_id`'s sync, with what is in `calendar` already for the items that came from there.
pub(super) fn view(
    conn: &Connection,
    mod_id: &str,
    name: &str,
    calendar: Option<&str>,
    today: &str,
) -> Result<SyncView> {
    let items = sync::items(conn, mod_id)?.unwrap_or_default();
    let state = sync::state(conn, mod_id)?;
    let on = state.is_some();
    let state = state.unwrap_or_default();
    let digest = sync::digest(&items);
    let mut shown = Vec::with_capacity(items.len());
    for item in items {
        let own = match calendar {
            Some(calendar) => own_event(conn, calendar, &item, today)?.map(|(_, title)| title),
            None => None,
        };
        shown.push(SyncItem {
            own,
            text: sync::block(name, &item.lines),
            key: item.key,
            title: item.title,
            start: item.start,
            repeat: item.repeat,
        });
    }
    Ok(SyncView {
        on: on.then_some(state.calendar),
        leaving: state.leaving,
        calendars: Vec::new(),
        items: shown,
        digest,
        events: state.links.len(),
        changed: state.links.values().filter(|l| l.edit.is_some()).count(),
        asks: state.asks,
        problem: state.problem,
        last: state.last,
    })
}
