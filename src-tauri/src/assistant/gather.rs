// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The reads behind the assistant's bundle (#1441): one pass over the open store, each section's rows
//! turned into lines in the words the briefing uses (`crate::briefing`), so a task or an event reads the
//! same to every model. It takes a connection and gives back plain lines: nothing is written, the flags are
//! read as the last check left them, and no lock outlives the call.
//!
//! **What stays out:** archived projects with all that is in them, quiet calendars, what the user
//! declined, the raw turns of a chat and paused mods. Of mail there is only who has waited longest for an
//! answer (`super::mail_today`, #1709); the rest is looked up for a question (#1499).
//!
//! This file cuts text for a model (`openrouter::`), so the contacts fence counts it as a model path. It
//! may name one function of People and nothing else of it (`who_matters` in `people/for_assistant.rs`, I-40).

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Days, NaiveDate, NaiveDateTime, SecondsFormat, Utc};
use chrono_tz::Tz;
use rusqlite::{params, Connection};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use super::bundle::{self, Gathered, Item, Kind, Part, Room};
use super::cite::{self, Target};
use super::mail_found;
use super::mail_today;
use super::mod_data;
use super::sources::{self, Place};
use super::work_log;
use crate::app_language::{self, AppLanguage};
use crate::briefing::{self, SnapshotFacts};
use crate::calendar::{self, CalendarEvent};
use crate::clock;
use crate::document_shapes::{self, Shape};
use crate::error::Result;
use crate::flags;
use crate::milestones::{self, Milestone};
use crate::mods::things;
use crate::openrouter::clip_prompt_line;
use crate::pinboard_legacy::{pinboard_notes, stored_board, PINBOARD_MOD_ID};
use crate::preferences::{preferences_preamble, PrefContext};
use crate::project_activity::heat;
use crate::projects::{self, ProjectOverview, ProjectStatus};
use crate::retag::PROMPT_TITLE_CHARS;
use crate::tasks::{self, Task};
use crate::written_by::WrittenBy;

/// How far the calendar looks: every event this near, and beyond it only what is new or moved.
const NEAR_DAYS: u64 = 14;
const FAR_DAYS: i64 = 90;
const EVENTS_MOST: usize = 600;
/// The guests and titles of the events up to this many days ahead decide who matters.
const PEOPLE_DAYS: u64 = 2;
/// The dates of mods up to this many days ahead.
const MOD_DAYS: u64 = 30;
/// The most things of one mod that the picture tells of, the nearest first.
const THINGS_MOST: usize = 30;
/// The most chats and documents read. What is beyond is counted.
const CHATS_MOST: usize = 60;
const DOCUMENTS_MOST: usize = 300;
/// A heading with fewer characters under it than this has barely been started.
const BARELY_CHARS: i64 = 120;
/// The most headings named for what was written since the last look.
const GREW_MOST: usize = 2;
/// A word and the space after it, on average.
const CHARS_PER_WORD: i64 = 6;

/// Which bundle is wanted.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// The standing picture and what is new since the last look, as one text.
    WhatChanged,
    /// Everything, one text for each project.
    Everything,
}

pub struct Ask {
    pub mode: Mode,
    pub now: DateTime<Utc>,
    pub zone: Tz,
    /// The last look. `None` marks nothing as new.
    pub since: Option<DateTime<Utc>>,
    /// The person lets the assistant read their contacts.
    pub contacts: bool,
    pub room: Room,
}

/// Everything as it was read, each line with its id, before it is cut to size.
pub struct Gathering {
    /// PM's own words above the data.
    pub opening: String,
    /// The projects, in the order [`Gathering::parts`] gives them.
    pub projects: Vec<String>,
    pub sections: Vec<Gathered>,
}

impl Gathering {
    pub fn parts(&self, mode: Mode, room: Room) -> Vec<Part> {
        match mode {
            Mode::WhatChanged => vec![self.whole(room)],
            Mode::Everything => {
                bundle::everything(&self.opening, &self.projects, self.for_the_plan(), room)
            }
        }
    }

    /// All of it as one text.
    pub fn whole(&self, room: Room) -> Part {
        bundle::what_changed(&self.opening, &self.for_the_plan(), room)
    }

    fn for_the_plan(&self) -> Vec<Gathered> {
        sources::only(Place::Plan, self.sections.clone())
    }
}

/// Read everything and cut it to size.
pub fn gather(conn: &Connection, ask: &Ask) -> Result<Vec<Part>> {
    Ok(read(conn, ask)?.parts(ask.mode, ask.room))
}

/// A short word for the facts as they stand, for the `models` that would read them and for PM's language: the same word, and
/// there is nothing new to say. The facts are read as of the start of the day and with nothing marked as
/// new, so that neither the hour nor the last look makes a difference.
pub fn fingerprint(conn: &Connection, ask: &Ask, models: &[String]) -> Result<String> {
    let midnight = clock::day_start_utc_in_at(ask.zone, ask.now);
    let now = NaiveDateTime::parse_from_str(&midnight, "%Y-%m-%d %H:%M:%S")
        .map_or(ask.now, |at| at.and_utc());
    let standing = Ask {
        mode: Mode::Everything,
        now,
        since: None,
        ..*ask
    };
    let mut hash = Sha256::new();
    for model in models {
        hash.update(model);
        hash.update([0]);
    }
    // A plan written in the language PM had before is no plan for the one it has now.
    match app_language::current() {
        AppLanguage::English => {}
        other => hash.update(other.code()),
    }
    for section in read(conn, &standing)?.sections {
        for item in section.items {
            hash.update(item.text);
            hash.update([0]);
        }
    }
    Ok(hex::encode(hash.finalize()))
}

/// Read everything.
pub fn read(conn: &Connection, ask: &Ask) -> Result<Gathering> {
    let mut reading = Reading::new(ask);
    reading.by_mail = true;
    let mut projects = projects::list_active_overviews(conn, &reading.today)?;
    // The inbox is not a project: nothing in it is on track or late, and its documents say they are in none.
    projects.retain(|p| !is_inbox(&p.name));
    let names: Vec<String> = projects.iter().map(|p| p.name.clone()).collect();
    let all_tasks = tasks::list(conn, None, &reading.today)?;
    let events = reading.events(conn)?;
    let mut documents = reading.documents(conn)?;
    let work = work_log::section(conn, reading.now)?;
    if let Some((ids, _)) = &work {
        // Their lines have a section of their own.
        let is_log = |t: &Target| matches!(t, Target::Document { id } if ids.contains(id));
        documents
            .items
            .retain(|i| i.about.as_ref().is_none_or(|a| !is_log(&a.target)));
    }
    let mut kinds: Vec<Kind> = sources::EVERY.into();
    kinds.retain(|kind| sources::is_for(*kind, Place::Plan));
    kinds.sort_unstable();
    let (mut documents, mut work) = (Some(documents), work.map(|(_, work)| work));
    let mut sections = Vec::new();
    for kind in kinds {
        sections.extend(match kind {
            Kind::Flags => Some(reading.flags(conn, &projects, true)?),
            Kind::Calendar => Some(reading.calendar(&events)),
            Kind::Tasks => Some(reading.tasks(&all_tasks, &reading.on_tasks(conn, Place::Plan)?)),
            Kind::Milestones => Some(reading.milestones(conn, &projects)?),
            Kind::Projects => Some(reading.projects(conn, &projects)?),
            Kind::Chats => Some(reading.chats(conn)?),
            Kind::Documents => documents.take(),
            Kind::Work => work.take(),
            Kind::People => {
                Some(reading.people(conn, &events, &names, &open_titles(&all_tasks))?)
            }
            Kind::Pinboard => Some(pinboard(conn)?),
            Kind::Mods => Some(reading.mods(conn, mod_data::LINES_MOST)?),
            Kind::Preferences => Some(preferences(conn)?),
            Kind::Mail => Some(mail_today::section(conn, reading.now, reading.zone)?),
            // The assistant's own, which the plan's two calls add themselves.
            Kind::Notes | Kind::PutAway => None,
            // Not in this picture. Whoever puts one on the list for the plan reads it here.
            Kind::Plan | Kind::Passages | Kind::Watched | Kind::Health | Kind::Mood => None,
            Kind::Guide | Kind::Here | Kind::Troubles | Kind::Public | Kind::Maker => None,
        });
    }
    cite::number(&mut sections);
    Ok(Gathering {
        opening: reading.opening(),
        projects: names,
        sections,
    })
}

/// What a line says of itself when it is newer than the last look.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Fresh {
    New,
    Changed,
    No,
}

impl Fresh {
    fn note(self) -> Option<String> {
        match self {
            Fresh::New => Some("new".into()),
            Fresh::Changed => Some("changed".into()),
            Fresh::No => None,
        }
    }
}

/// A calendar row the bundle tells of.
pub(super) struct Event {
    id: String,
    line: String,
    title: String,
    day: String,
    fresh: Fresh,
    guests: Vec<String>,
    /// From when to when, for one that takes up the user's time and isn't over.
    span: Option<(DateTime<Utc>, DateTime<Utc>)>,
}

/// Say on each event what else is on at the same time, two names at most. The same event on two calendars
/// is one event. A small model doesn't work this out from the hours, so PM does.
fn mark_clashes(events: &mut [Event]) {
    let clashes: Vec<Vec<String>> = events
        .iter()
        .map(|e| {
            let Some((from, to)) = e.span else {
                return Vec::new();
            };
            let mut with: Vec<String> = events
                .iter()
                .filter(|o| o.id != e.id && title(&o.title) != title(&e.title))
                .filter(|o| o.span.is_some_and(|(start, end)| start < to && from < end))
                .map(|o| title(&o.title))
                .collect();
            with.dedup();
            with.truncate(2);
            with
        })
        .collect();
    for (e, with) in events.iter_mut().zip(clashes) {
        if !with.is_empty() {
            e.line
                .push_str(&format!(" (at the same time as {})", with.join(" and ")));
        }
    }
}

/// One pass: the clock and the last look, in every form the reads need. Chat's look-up
/// (`super::for_chat`) reads its sections through this too, so that a thing is told of in the same words.
pub(super) struct Reading {
    mode: Mode,
    contacts: bool,
    /// A mail counts as being in touch, out of the accounts the assistant may read. Off, unless whoever made
    /// this knows that mail may be seen.
    pub(super) by_mail: bool,
    pub(super) zone: Tz,
    now: DateTime<Utc>,
    pub(super) date: NaiveDate,
    pub(super) today: String,
    since: Option<DateTime<Utc>>,
    /// `since` as PM's tables write an instant, which compares as text.
    since_text: Option<String>,
}

pub(super) fn title(text: &str) -> String {
    clip_prompt_line(&briefing::one_line(text), PROMPT_TITLE_CHARS)
}

pub(super) fn is_inbox(project: &str) -> bool {
    project.eq_ignore_ascii_case(projects::UNSORTED)
}

/// The notes behind a line: " (new, over)", or nothing.
pub(super) fn in_brackets(notes: &[String]) -> String {
    if notes.is_empty() {
        String::new()
    } else {
        format!(" ({})", notes.join(", "))
    }
}

/// Who a task is for or about, by the task's id.
pub(super) type OnTasks = HashMap<i64, String>;

/// What a task's line says of them.
pub(super) fn for_whom(on: &OnTasks, task: i64) -> Option<String> {
    on.get(&task).map(|names| format!("for or about {names}"))
}

/// The open tasks that may stand on somebody's line, by id and title.
pub(super) fn open_titles(all: &[Task]) -> Vec<(i64, String)> {
    all.iter()
        .filter(|t| t.status != tasks::STATUS_DONE && !t.project_archived)
        .map(|t| (t.id, t.title.clone()))
        .collect()
}

/// "1 note", "3 notes".
pub(super) fn count(n: i64, of: &str) -> String {
    format!("{n} {of}{}", if n == 1 { "" } else { "s" })
}

impl Reading {
    pub(super) fn new(ask: &Ask) -> Self {
        Self {
            mode: ask.mode,
            contacts: ask.contacts,
            by_mail: false,
            zone: ask.zone,
            now: ask.now,
            date: clock::today_in_at(ask.zone, ask.now),
            today: clock::today_sql_in_at(ask.zone, ask.now),
            since: ask.since,
            since_text: ask
                .since
                .map(|at| at.to_rfc3339_opts(SecondsFormat::Millis, true)),
        }
    }

    /// When there was last a mail with each of these addresses, where that may be seen.
    pub(super) fn last_mail(
        &self,
        conn: &Connection,
        who: &[&str],
    ) -> Result<HashMap<String, String>> {
        if self.by_mail {
            mail_found::last_with(conn, who)
        } else {
            Ok(HashMap::new())
        }
    }

    /// PM's own words above the data.
    pub(super) fn opening(&self) -> String {
        let now = clock::now_local_iso_at(self.zone, self.now);
        let mut text = format!("Today is {now} ({}).", self.zone);
        if let Some(since) = &self.since_text {
            let at = clock::to_zone_display(since, self.zone);
            text.push_str(&format!(
                " The last look was at {at}: \"new\", \"changed\" and \"done\" in brackets mean since then."
            ));
        }
        text
    }

    /// Whether something made at `created` and last touched at `updated` is newer than the last look. The
    /// instants may come from a calendar's provider, so they are compared as instants.
    fn fresh(&self, created: Option<&str>, updated: Option<&str>) -> Fresh {
        let Some(since) = self.since else {
            return Fresh::No;
        };
        let after = |at: Option<&str>| {
            at.and_then(|at| DateTime::parse_from_rfc3339(at).ok())
                .is_some_and(|at| at >= since)
        };
        if after(created) {
            Fresh::New
        } else if after(updated) {
            Fresh::Changed
        } else {
            Fresh::No
        }
    }

    /// Whether the instant `at` is before this look's.
    fn is_past(&self, at: &str) -> bool {
        DateTime::parse_from_rfc3339(at).is_ok_and(|at| at < self.now)
    }

    fn days_ahead(&self, days: u64) -> String {
        self.date
            .checked_add_days(Days::new(days))
            .unwrap_or(self.date)
            .to_string()
    }

    /// What PM flags. Without `calendar` only what hangs on a milestone, and nothing of an event.
    pub(super) fn flags(
        &self,
        conn: &Connection,
        projects: &[ProjectOverview],
        calendar: bool,
    ) -> Result<Gathered> {
        let of = (!calendar).then_some(flags::ANCHOR_MILESTONE);
        let active = flags::list_active(conn, of)?;
        let resolved_prep = flags::list_resolved(conn, flags::TYPE_PREPARE_AHEAD)?;
        let events = if calendar {
            calendar::list_upcoming_going(conn, briefing::BRIEFING_AGENDA_DAYS, &self.today)?
        } else {
            Vec::new()
        };
        let facts = SnapshotFacts {
            flags: &active,
            resolved_prep: &resolved_prep,
            projects,
            events: &events,
            ..Default::default()
        };
        let lines = briefing::flag_lines(&facts, &self.today, self.zone);
        let as_items = |rank: u8, word: &'static str, lines: Vec<briefing::Fact>| {
            lines.into_iter().map(move |l| {
                Item::new(rank, format!("{word}: {}", l.text)).about(l.about, title(&l.label))
            })
        };
        let items = as_items(0, "overdue", lines.overdue)
            .chain(as_items(0, "happening today", lines.today))
            .chain(as_items(1, "deadline near", lines.due_soon))
            .chain(as_items(2, "coming up", lines.prepare))
            .chain(as_items(2, "may be stuck", lines.in_progress))
            .collect();
        Ok(Gathered::new(Kind::Flags, items))
    }

    /// Yesterday's events, the next two weeks', and further ahead those that are new or moved.
    pub(super) fn events(&self, conn: &Connection) -> Result<Vec<Event>> {
        let from = self.date.pred_opt().unwrap_or(self.date);
        let agenda = calendar::agenda_from(conn, from, FAR_DAYS, EVENTS_MOST, self.zone)?;
        let mut stamps = conn.prepare(
            "SELECT created, updated, attendees, show_as IS 'free' FROM calendar_events WHERE id = ?1",
        )?;
        let near = self.days_ahead(NEAR_DAYS);
        let guests_until = self.days_ahead(PEOPLE_DAYS);
        // A series that was moved is one piece of news, not one for each time it happens.
        let mut told: HashSet<String> = HashSet::new();
        let mut out = Vec::new();
        for a in agenda.into_iter().filter(|a| !a.declined) {
            let e = &a.event;
            let (created, updated, guests, leaves_free) = stamps.query_row([&e.id], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    // Packed away for an old event, and then not text.
                    r.get::<_, Option<String>>(2).unwrap_or_default(),
                    r.get::<_, bool>(3)?,
                ))
            })?;
            let began = clock::zone_date_of(&e.start, self.zone);
            let fresh = self.fresh(created.as_deref(), updated.as_deref());
            if began > near {
                let series = e.series_id.clone().or_else(|| e.uid.clone());
                let first = series.is_none_or(|s| told.insert(s));
                if fresh == Fresh::No || !first {
                    continue;
                }
            }
            let (line, day) = self.event_line(e, fresh);
            let instant = |at: &str| {
                let at = DateTime::parse_from_rfc3339(at).ok()?;
                Some(at.with_timezone(&Utc))
            };
            let span = instant(&e.start).zip(e.end.as_deref().and_then(instant));
            out.push(Event {
                id: e.id.clone(),
                span: span
                    .filter(|(from, to)| !e.all_day && !leaves_free && from < to && *to > self.now),
                line,
                title: e.summary.clone(),
                guests: if day.as_str() >= self.today.as_str() && day <= guests_until {
                    addresses(guests.as_deref())
                } else {
                    Vec::new()
                },
                day,
                fresh,
            });
        }
        mark_clashes(&mut out);
        Ok(out)
    }

    /// The last day `e` is on. An all-day event ends on the day before its end, as calendars store it, and one
    /// until midnight has none of the next day.
    pub(super) fn last_day(&self, e: &CalendarEvent, began: &str) -> String {
        let Some(end) = e.end.as_deref() else {
            return began.to_owned();
        };
        if !e.all_day {
            let just_before = DateTime::parse_from_rfc3339(end)
                .ok()
                .and_then(|at| at.checked_sub_signed(chrono::Duration::seconds(1)))
                .map_or(end.to_owned(), |at| at.to_rfc3339());
            return clock::zone_date_of(&just_before, self.zone).max(began.to_owned());
        }
        let end = clock::zone_date_of(end, self.zone);
        NaiveDate::parse_from_str(&end, "%Y-%m-%d")
            .ok()
            .and_then(|d| d.pred_opt())
            .map_or(end, |d| d.to_string())
            .max(began.to_owned())
    }

    /// Whether `e` has ended. An all-day one of today is on until the day ends.
    pub(super) fn is_over(&self, e: &CalendarEvent) -> bool {
        if e.all_day {
            let began = clock::zone_date_of(&e.start, self.zone);
            return self.last_day(e, &began) < self.today;
        }
        self.is_past(e.end.as_deref().unwrap_or(&e.start))
    }

    /// One event as the bundle writes it, and the day it is on: its own, or today for one that began
    /// before and still runs.
    pub(super) fn event_line(&self, e: &CalendarEvent, fresh: Fresh) -> (String, String) {
        let began = clock::zone_date_of(&e.start, self.zone);
        let last = self.last_day(e, &began);
        let over = self.is_over(e);
        let day = if over {
            began
        } else {
            began.max(self.today.clone())
        };
        let weekday = NaiveDate::parse_from_str(&day, "%Y-%m-%d")
            .map(|d| format!("{} ", d.format("%a")))
            .unwrap_or_default();
        let mut line = format!(
            "{weekday}{day} {} {}",
            briefing::times_on(e, &day, self.zone),
            title(&e.summary)
        );
        if let Some(place) = e.location.as_deref().filter(|l| !l.trim().is_empty()) {
            line.push_str(&format!(" @ {}", title(place)));
        }
        let mut notes: Vec<String> = fresh.note().into_iter().collect();
        if last > day {
            notes.push(format!("until {last}"));
        }
        if over {
            notes.push("over".into());
        }
        line.push_str(&in_brackets(&notes));
        (line, day)
    }

    pub(super) fn calendar(&self, events: &[Event]) -> Gathered {
        let tomorrow = self.days_ahead(1);
        let week = self.days_ahead(7);
        let rank = |e: &Event| match e.day.as_str() {
            day if day == self.today || day == tomorrow => 0,
            _ if e.fresh != Fresh::No => 1,
            day if day < self.today.as_str() => 4,
            day if day <= week.as_str() => 2,
            _ => 3,
        };
        let items = events.iter().map(|e| {
            let target = Target::Event { id: e.id.clone() };
            Item::new(rank(e), e.line.clone()).about(target, title(&e.title))
        });
        Gathered::new(Kind::Calendar, items.collect())
    }

    /// Who each task is for or about, by name (#1506). Nobody where contacts may not be read: whoever may read
    /// the tasks alone isn't told that there is somebody.
    pub(super) fn on_tasks(&self, conn: &Connection, place: Place) -> Result<OnTasks> {
        if !(self.contacts && sources::is_for(Kind::People, place)) {
            return Ok(OnTasks::new());
        }
        crate::people::for_assistant::named_on_tasks(conn)
    }

    /// Every open task, and what was ticked since the last look, each with whom `on` names for it.
    pub(super) fn tasks(&self, all: &[Task], on: &OnTasks) -> Gathered {
        let soon = self.days_ahead(7);
        let mut lines: Vec<(u8, String, i64, Item)> = Vec::new();
        for t in all.iter().filter(|t| !t.project_archived) {
            let done = t.status == tasks::STATUS_DONE;
            let ticked = done && self.fresh(t.completed_at.as_deref(), None) == Fresh::New;
            if done && !ticked {
                continue;
            }
            let due = briefing::day_of(t.effective_deadline.as_deref());
            let planned = briefing::day_of(t.do_start.as_deref());
            let fresh = self.fresh(Some(&t.created_at), Some(&t.updated_at));
            let mut notes: Vec<String> = Vec::new();
            if ticked {
                notes.push("done".into());
            } else {
                notes.extend(fresh.note());
                // With its last day, or work that is going on reads as overdue.
                let until = briefing::day_of(t.do_end.as_deref());
                notes.extend(planned.map(|d| match until.filter(|until| *until > d) {
                    Some(until) => format!("planned for {d} to {until}"),
                    None => format!("planned for {d}"),
                }));
                if planned.zip(due).is_some_and(|(planned, due)| planned > due) {
                    notes.push("planned after its own deadline".into());
                }
                notes.extend(
                    due.map(|d| briefing::due_words(d, &self.today, t.deadline_kind == "soft")),
                );
                if t.status == "doing" {
                    notes.push("in progress".into());
                }
                if t.parked {
                    notes.push("parked".into());
                }
            }
            let day = [due, planned].into_iter().flatten().min().unwrap_or("9999");
            let rank = match day {
                _ if ticked => 1,
                _ if t.parked => 5,
                day if day <= self.today.as_str() => 0,
                _ if fresh != Fresh::No || t.status == "doing" => 1,
                day if day <= soon.as_str() => 2,
                "9999" => 4,
                _ => 3,
            };
            notes.extend(for_whom(on, t.id));
            let mut line = briefing::task_line(t, &[]);
            line.push_str(&in_brackets(&notes));
            let why = t.why.as_deref().filter(|w| !w.trim().is_empty());
            if let Some(why) = why.filter(|_| self.mode == Mode::Everything) {
                line.push_str(&format!(". Why: {}", title(why)));
            }
            let item = Item::new(rank, line)
                .of(t.project_name.as_deref())
                .about(Target::Task { id: t.id }, title(&t.title));
            lines.push((rank, day.to_owned(), t.ordinal, item));
        }
        lines.sort_by(|a, b| (a.0, &a.1, a.2).cmp(&(b.0, &b.1, b.2)));
        let items = lines.into_iter().map(|(_, _, _, item)| item);
        Gathered::new(Kind::Tasks, items.collect())
    }

    /// The milestones that aren't met, those met since the last look, and all of them for a first look.
    pub(super) fn milestones(
        &self,
        conn: &Connection,
        projects: &[ProjectOverview],
    ) -> Result<Gathered> {
        let mut stmt = conn.prepare("SELECT id, created_at, updated_at FROM project_milestones")?;
        let stamps: HashMap<i64, (String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?
            .collect::<std::result::Result<_, _>>()?;
        let mut items = Vec::new();
        for p in projects {
            for m in &p.milestones {
                let met = m.state.as_deref() == Some("met");
                let stamp = stamps.get(&m.id);
                let fresh = stamp.map_or(Fresh::No, |(c, u)| self.fresh(Some(c), Some(u)));
                if met && fresh == Fresh::No && self.mode == Mode::WhatChanged {
                    continue;
                }
                items.push(self.milestone(&p.name, m, met, fresh));
            }
        }
        Ok(Gathered::new(Kind::Milestones, items))
    }

    fn milestone(&self, project: &str, m: &Milestone, met: bool, fresh: Fresh) -> Item {
        let late = briefing::day_of(m.due_date.as_deref()).is_some_and(|d| d < self.today.as_str());
        let plain = || format!("{} for {project}, no date", m.label);
        let mut line = if met {
            format!("{} for {project}", m.label)
        } else {
            briefing::dated_milestone(project, m, &self.today, late).unwrap_or_else(plain)
        };
        let mut notes: Vec<String> = Vec::new();
        match (met, fresh) {
            (true, Fresh::No) => notes.push("met earlier".into()),
            (true, _) => notes.push("done".into()),
            (false, _) => {
                notes.extend(fresh.note());
                notes.extend(match m.status.as_deref() {
                    Some("in_progress") => Some("in progress".to_owned()),
                    Some("almost_done") => Some("almost done".to_owned()),
                    _ => None,
                });
            }
        }
        line.push_str(&in_brackets(&notes));
        let days = m
            .due_date
            .as_deref()
            .and_then(|d| milestones::days_until(&self.today, d));
        let rank = match (met, fresh, days) {
            (true, Fresh::No, _) => 4,
            (true, _, _) => 1,
            (_, _, Some(days)) if days <= 7.0 => 0,
            (_, Fresh::New | Fresh::Changed, _) => 1,
            (_, _, Some(_)) => 2,
            (_, _, None) => 3,
        };
        let target = Target::Milestone {
            id: m.id,
            project: project.to_owned(),
        };
        Item::new(rank, line)
            .of(Some(project))
            .about(target, title(&m.label))
    }

    pub(super) fn projects(
        &self,
        conn: &Connection,
        projects: &[ProjectOverview],
    ) -> Result<Gathered> {
        let activity = self.activity(conn)?;
        let heat = heat::of_all(conn, self.now)?;
        let items = projects.iter().map(|p| {
            let mut said = vec![match (p.status, p.blocked_by.as_deref()) {
                (ProjectStatus::DueSoon, _) => "due soon".to_owned(),
                (ProjectStatus::Blocked, Some(by)) if !by.trim().is_empty() => {
                    format!("blocked by {}", title(by))
                }
                (ProjectStatus::Blocked, _) => "blocked".to_owned(),
                (ProjectStatus::QuickWin, _) => "a quick win".to_owned(),
                (ProjectStatus::TakeALook, _) => "gone quiet".to_owned(),
                (ProjectStatus::OnTrack, _) => "on track".to_owned(),
            }];
            let importance = p.importance.as_deref().or(p.auto_importance.as_deref());
            said.extend(importance.map(|i| format!("{i} importance")));
            if p.doc_count > 0 {
                said.push(count(p.doc_count, "document"));
            }
            let last = briefing::day_of(p.last_activity.as_deref());
            said.extend(last.map(|d| format!("last active {d}")));
            let busy = heat.get(&p.name).filter(|h| h.active);
            said.extend(
                busy.and_then(|h| h.since)
                    .map(|d| format!("busy since {d}")),
            );
            said.extend(
                p.standing_still
                    .map(|days| format!("nothing has moved for {}", count(days, "day"))),
            );
            let recent = activity.get(&p.name);
            said.extend(recent.map(|words| format!("since the last look: {words}")));
            let rank = match (recent, p.status, importance) {
                (Some(_), _, _) | (_, ProjectStatus::DueSoon | ProjectStatus::Blocked, _) => 0,
                (_, _, Some("high")) | (_, ProjectStatus::TakeALook, _) => 1,
                _ => 2,
            };
            let target = Target::Project {
                name: p.name.clone(),
            };
            Item::new(rank, format!("{}: {}", title(&p.name), said.join(", ")))
                .of(Some(&p.name))
                .about(target, title(&p.name))
        });
        Ok(Gathered::new(Kind::Projects, items.collect()))
    }

    /// What happened in each project since the last look, from the activity log.
    fn activity(&self, conn: &Connection) -> Result<HashMap<String, String>> {
        let Some(since) = self.since else {
            return Ok(HashMap::new());
        };
        let mut stmt = conn.prepare(
            "SELECT project, SUM(kind = 'chat'), SUM(kind = 'ingest'), SUM(kind = 'milestone') \
               FROM project_activity WHERE occurred_at >= ?1 GROUP BY project",
        )?;
        let rows = stmt.query_map([since.timestamp()], |r| {
            let said: Vec<String> = [
                (r.get::<_, i64>(1)?, "chat message"),
                (r.get(2)?, "document filed"),
                (r.get(3)?, "milestone change"),
            ]
            .into_iter()
            .filter(|(n, _)| *n > 0)
            .map(|(n, of)| match of {
                "document filed" => format!("{} filed", count(n, "document")),
                of => count(n, of),
            })
            .collect();
            Ok((r.get(0)?, said.join(", ")))
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The rolling summaries, newest first. A chat with none is only counted, and so is its name: until PM
    /// has named a chat it is called by the first words the person typed, which are a raw turn. A chat that
    /// looked something up for Focus is left out: its words are the web's (`lookup.rs`).
    pub(super) fn chats(&self, conn: &Connection) -> Result<Gathered> {
        let since = self
            .since_text
            .as_deref()
            .filter(|_| self.mode == Mode::WhatChanged);
        let mut stmt = conn.prepare(
            "SELECT CASE WHEN s.title_state = 'pending' THEN NULL ELSE c.title END, c.project, \
                    s.summary, substr(s.last_active_at, 1, 10), c.id \
               FROM chat_sessions s JOIN conversations c ON c.id = s.conversation_id \
              WHERE s.last_active_at IS NOT NULL AND (?1 IS NULL OR s.last_active_at >= ?1) \
                AND NOT EXISTS (SELECT 1 FROM projects p \
                                 WHERE p.name = c.project AND p.archived_at IS NOT NULL) \
              ORDER BY s.last_active_at DESC, s.conversation_id DESC",
        )?;
        let for_focus = super::lookup::all(conn)?;
        let mut rows = stmt.query([since])?;
        let mut items: Vec<Item> = Vec::new();
        let (mut unread, mut without) = (0, false);
        while let Some(row) = rows.next()? {
            if for_focus.contains(&row.get(4)?) {
                continue;
            }
            let summary: Option<String> = row.get(2)?;
            let Some(summary) = summary.filter(|s| !s.trim().is_empty()) else {
                without = true;
                continue;
            };
            if items.len() == CHATS_MOST {
                unread += 1;
                continue;
            }
            let (name, project): (Option<String>, Option<String>) = (row.get(0)?, row.get(1)?);
            let day: String = row.get(3)?;
            let name = name.map_or_else(|| "A chat".to_owned(), |n| title(&n));
            let about = project
                .as_deref()
                .map(|p| format!(" for {}", title(p)))
                .unwrap_or_default();
            let rank = u8::try_from(items.len() / 5).unwrap_or(u8::MAX);
            items.push(
                Item::new(rank, format!("{name}{about}, {day}: {summary}"))
                    .of(project.as_deref())
                    .about(Target::Chat { id: row.get(4)? }, name),
            );
        }
        Ok(Gathered {
            unread,
            note: without.then_some("some recent chats have no summary yet, so they aren't here"),
            ..Gathered::new(Kind::Chats, items)
        })
    }

    /// What was added or changed, and how far along it is: a list of bare headings and a written report
    /// look different. One that changed is compared with what it was at the last look (`document_shapes`),
    /// where PM knows it. A document that a newer one replaced (#1452) is left out: only the newer one
    /// still counts.
    pub(super) fn documents(&self, conn: &Connection) -> Result<Gathered> {
        let since = self
            .since_text
            .as_deref()
            .filter(|_| self.mode == Mode::WhatChanged);
        let mut stmt = conn.prepare(
            "WITH d AS (SELECT id, title, project, ext, source_type, stored_summary, ingested_at, written_by, \
                               max(ingested_at, COALESCE(pm_refreshed_at, ''), \
                                   COALESCE(last_activity, '')) AS moved \
                          FROM documents \
                         WHERE source_type <> 'chat' AND importance IS NOT 'archive' \
                           AND project NOT IN (SELECT name FROM projects \
                                                WHERE archived_at IS NOT NULL)) \
             SELECT id, title, project, ext, source_type, stored_summary, ingested_at, moved, written_by FROM d \
              WHERE ?1 IS NULL OR moved >= ?1 ORDER BY moved DESC, id DESC",
        )?;
        let mut rows = stmt.query([since])?;
        let mut items: Vec<Item> = Vec::new();
        let old_versions = crate::versions::replaced(conn)?;
        let mut unread = 0;
        while let Some(row) = rows.next()? {
            if old_versions.contains_key(&row.get(0)?) {
                continue;
            }
            if items.len() == DOCUMENTS_MOST {
                unread += 1;
                continue;
            }
            let (id, name, project): (i64, String, String) =
                (row.get(0)?, row.get(1)?, row.get(2)?);
            let ext: Option<String> = row.get(3)?;
            let kept_elsewhere = row.get::<_, String>(4)? == "index_only";
            let summary: Option<String> = row.get(5)?;
            let (added, moved): (String, String) = (row.get(6)?, row.get(7)?);
            let mut line = title(&name);
            if let Some(ext) = ext.filter(|e| !e.trim().is_empty()) {
                line.push_str(&format!(
                    " ({})",
                    clip_prompt_line(ext.trim_start_matches('.'), 12)
                ));
            }
            if is_inbox(&project) {
                line.push_str(", not in a project");
            } else {
                line.push_str(&format!(" for {}", title(&project)));
            }
            let fresh = self.fresh(Some(&added), Some(&moved));
            let mut said = vec![match fresh {
                Fresh::New => "new".to_owned(),
                Fresh::Changed => "changed".to_owned(),
                Fresh::No => format!("last changed {}", moved.get(..10).unwrap_or(&moved)),
            }];
            said.extend(row.get::<_, WrittenBy>(8)?.says().map(str::to_owned));
            if kept_elsewhere {
                said.push("the text stays where the file is".into());
            }
            if let Some(shape) = document_shapes::now(conn, id)? {
                said.push(progress(&shape));
                let then = self
                    .since_text
                    .as_deref()
                    .filter(|_| fresh == Fresh::Changed);
                let was = match then {
                    Some(then) => document_shapes::at(conn, id, then)?,
                    None => None,
                };
                said.extend(was.iter().flat_map(|was| moved_on(was, &shape)));
            }
            line.push_str(&in_brackets(&said));
            if let Some(summary) = summary.filter(|s| !s.trim().is_empty()) {
                line.push_str(&format!(": {summary}"));
            }
            let rank = u8::try_from(items.len() / 10).unwrap_or(u8::MAX);
            items.push(
                Item::new(rank, line)
                    .of(Some(&project))
                    .about(Target::Document { id }, title(&name)),
            );
        }
        Ok(Gathered {
            unread,
            ..Gathered::new(Kind::Documents, items)
        })
    }

    pub(super) fn people(
        &self,
        conn: &Connection,
        events: &[Event],
        projects: &[String],
        tasks: &[(i64, String)],
    ) -> Result<Gathered> {
        if !self.contacts {
            return Ok(Gathered {
                note: Some("the user hasn't let the assistant read their contacts"),
                ..Gathered::new(Kind::People, Vec::new())
            });
        }
        let until = self.days_ahead(PEOPLE_DAYS);
        let next: Vec<&Event> = events
            .iter()
            .filter(|e| e.day >= self.today && e.day <= until)
            .collect();
        let guests: Vec<String> = next.iter().flat_map(|e| e.guests.clone()).collect();
        let titles: Vec<String> = next.iter().map(|e| e.title.clone()).collect();
        let who = crate::people::for_assistant::who_matters(
            conn,
            &crate::people::for_assistant::Now {
                today: self.date,
                guests: &guests,
                titles: &titles,
                projects,
                tasks,
                since: self.since_text.as_deref(),
                last_mail: &|who| self.last_mail(conn, who),
            },
        )?;
        let items = who.known.into_iter().map(|k| {
            Item::new(k.rank, k.line)
                .of(k.project.as_deref())
                .about(Target::Person { uid: k.uid }, title(&k.name))
        });
        Ok(Gathered {
            unread: who.others,
            ..Gathered::new(Kind::People, items.collect())
        })
    }

    pub(super) fn mods(&self, conn: &Connection, lines: usize) -> Result<Gathered> {
        let until = self.days_ahead(MOD_DAYS);
        let mut items = Vec::new();
        for of in mod_data::dates(conn)? {
            let mut entries: Vec<_> = of
                .entries
                .iter()
                .filter(|e| e.date >= self.today && e.date <= until)
                .collect();
            entries.sort_by(|a, b| a.date.cmp(&b.date));
            items.extend(
                entries
                    .into_iter()
                    .map(|e| Item::new(0, format!("{}: {} {}", of.label, e.date, title(&e.label)))),
            );
        }
        items.extend(
            mod_data::stored(conn, lines)?
                .into_iter()
                .map(|s| Item::new(if s.own { 1 } else { 2 }, s.text)),
        );
        for group in things::groups(conn)? {
            let mut soon: Vec<&things::Line> = group
                .things
                .iter()
                .filter(|t| t.day.as_ref().is_some_and(|d| self.is_near(d, &until)))
                .collect();
            soon.sort_by(|a, b| {
                a.day
                    .as_ref()
                    .map(|d| &d.date)
                    .cmp(&b.day.as_ref().map(|d| &d.date))
            });
            soon.truncate(THINGS_MOST);
            items.extend(soon.into_iter().map(|t| thing(&group, t)));
        }
        Ok(Gathered::new(Kind::Mods, items))
    }

    /// What comes up next and should have already is still to come.
    fn is_near(&self, day: &things::Day, until: &str) -> bool {
        (day.next || day.date >= self.today) && day.date.as_str() <= until
    }
}

/// A thing of a mod's, in one line that says what can be changed about it: its day, and that it is on hold.
pub(super) fn thing(group: &things::Group, t: &things::Line) -> Item {
    let name = title(&t.title);
    let mut notes = vec![title(&group.label)];
    notes.extend(t.day.as_ref().map(|d| match d.next {
        true => format!("comes up next on {}", d.date),
        false => format!("on {}", d.date),
    }));
    if t.paused == Some(true) {
        notes.push("on hold".into());
    }
    let target = Target::Thing {
        id: t.id,
        r#mod: group.mod_id.clone(),
    };
    Item::new(
        0,
        format!("{}: {name}{}", title(&group.name), in_brackets(&notes)),
    )
    .about(target, name)
}

/// The addresses on a stored guest list. One that can't be read has none.
fn addresses(stored: Option<&str>) -> Vec<String> {
    let guests: Vec<calendar::Attendee> = stored
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    guests
        .into_iter()
        .filter(|g| !g.is_self)
        .filter_map(|g| g.email)
        .collect()
}

/// "about 900 words under 6 headings".
fn size(shape: &Shape) -> String {
    let mut said = format!("about {}", count(shape.chars / CHARS_PER_WORD, "word"));
    if !shape.under.is_empty() {
        let all = i64::try_from(shape.under.len()).unwrap_or(i64::MAX);
        said.push_str(&format!(" under {}", count(all, "heading")));
    }
    said
}

/// How far along a document is: "about 900 words under 6 headings, 2 of them barely started".
fn progress(shape: &Shape) -> String {
    let mut said = size(shape);
    let bare = shape.under.iter().filter(|u| u.1 < BARELY_CHARS).count();
    if bare > 0 {
        said.push_str(&format!(", {bare} of them barely started"));
    }
    said
}

/// What became of it since: "was about 300 words under 4 headings at the last look", and where the most was
/// written.
fn moved_on(was: &Shape, is: &Shape) -> Vec<String> {
    let mut said = vec![format!("was {} at the last look", size(was))];
    let before: HashMap<&str, i64> = was.under.iter().map(|(h, n)| (h.as_str(), *n)).collect();
    let mut grew: Vec<(&str, i64)> = is
        .under
        .iter()
        .map(|(h, n)| (h.as_str(), n - before.get(h.as_str()).copied().unwrap_or(0)))
        .filter(|(_, more)| *more >= BARELY_CHARS)
        .collect();
    // The most first; a stable sort, so equals stay in the document's order.
    grew.sort_by_key(|(_, more)| -more);
    let named: Vec<String> = grew
        .iter()
        .take(GREW_MOST)
        .map(|(h, more)| {
            format!(
                "{} (about {})",
                title(h),
                count(more / CHARS_PER_WORD, "word")
            )
        })
        .collect();
    if !named.is_empty() {
        said.push(format!("most written since under {}", named.join(" and ")));
    }
    said
}

/// The notes on the board, read only. None while the mod is switched off, or was never there.
pub(super) fn pinboard(conn: &Connection) -> Result<Gathered> {
    let off: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM mods WHERE id = ?1 AND state = ?2)",
        params![PINBOARD_MOD_ID, crate::mods::store::STATE_PAUSED],
        |r| r.get(0),
    )?;
    let board = if off { None } else { stored_board(conn)? };
    let notes = board.map(|b| pinboard_notes(&b.text())).unwrap_or_default();
    let items = notes
        .iter()
        .filter(|n| !n.text.trim().is_empty() || !n.title.is_empty())
        .map(|n| match (n.title.is_empty(), n.text.trim()) {
            (true, text) => Item::new(0, text),
            (false, "") => Item::new(0, title(&n.title)),
            (false, text) => Item::new(0, format!("{}: {text}", title(&n.title))),
        });
    Ok(Gathered::new(Kind::Pinboard, items.collect()))
}

/// The learned profile as chat has it, a line for each thing.
fn preferences(conn: &Connection) -> Result<Gathered> {
    let profile = preferences_preamble(conn, PrefContext::global())?.unwrap_or_default();
    let items = profile
        .lines()
        .filter_map(|l| l.strip_prefix("- "))
        .map(|l| Item::new(0, l));
    Ok(Gathered::new(Kind::Preferences, items.collect()))
}

#[cfg(test)]
#[path = "gather_tests.rs"]
mod tests;
