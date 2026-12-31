// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which project a calendar event belongs to (#1333): the user's own answer, kept in PM and never
//! written to Google or iCloud, and the guess PM offers until they give one.
//!
//! **The key** is the event's iCal UID (INVARIANTS.md I-04), never the row id or the calendar, so a
//! link survives a new title, a new date and the mirror losing the event for a while (its calendar
//! unticked, its account unlinked), and one meeting seen through two accounts is one link. An event
//! whose feed gives it no UID can't be linked. A link covers the whole event, every time it repeats,
//! or one occurrence, keyed by its slot in the series as flags key one
//! ([`crate::flags::occurrence_of`]). "It belongs to no project" is an answer like any other, and
//! stops the guessing.
//!
//! **Who wins** is [`Links::answer`] and nothing else: the occurrence's own row; the event's; for a
//! part split off a series in Google itself, the row of the series it came from. Only then may PM
//! guess ([`guess`]), and never for an event a milestone is linked to.
//!
//! **What moves a link.** A project's rename or merge re-keys it (`projects::rename_project_satellites`)
//! and its delete takes it (the foreign key's cascade). An event's UID changes only when Google gives it
//! a new one: a "this and following" change, or a move to another calendar. PM carries the link over in
//! its own writes ([`carry`]), a copy, so the part that keeps the old UID keeps its link.
//!
//! Known limits of that. A part that Google's own app splits twice goes by the base series, not by the
//! part it was cut from. A split PM was still holding when it closed never gets the project. Apple
//! gives the new part of an "all future events" change a UID of its own, so it starts without one.
//!
//! **What a one-occurrence link can't follow.** It holds when that occurrence is moved in Google, or in
//! an iCal calendar (`RECURRENCE-ID`), either of which says where it sat. When the whole series moves,
//! and for an Outlook occurrence, which carries no slot of its own, the slot is the start: a new start
//! leaves the link behind, and the occurrence goes by the series' link again. A row whose event is
//! gone is harmless and is left, so an event that comes back (an undone delete, a calendar ticked
//! again) has its project.
//!
//! No model reads any of this, and titles are only compared as words. A title, a UID or a project's
//! name never reaches a log or an error string.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::calendar::{self, AgendaEvent, CalendarEvent};
use crate::error::{Error, Result};
use crate::flags::occurrence_of;
use crate::{milestones, projects, tags, tasks};

/// Told to every window when an event's project may read differently: re-read what shows one.
const CHANGED: &str = "calendar://projects-changed";

pub(crate) const NO_UID: &str =
    "This event can't be linked, because its calendar gives it no permanent ID.";
pub(crate) const EVENT_GONE: &str = "That event isn't in PM's calendar any more.";

/// What the user said an event belongs to.
#[derive(Debug, PartialEq, Eq)]
pub enum Answer<'a> {
    /// `only_this`: said for this occurrence alone, not for every time it repeats.
    Project {
        name: &'a str,
        only_this: bool,
    },
    NoProject {
        only_this: bool,
    },
    /// Nothing said, so PM may guess.
    Unasked,
}

/// Which occurrences a choice is for. A one-off has one, so both mean the same there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reach {
    Every,
    OnlyThis,
}

/// Every answer in the store, read once and asked per event.
pub struct Links {
    /// UID, then the slot (`''`: the whole event), then the project, `None` for "no project".
    by_event: HashMap<String, HashMap<String, Option<String>>>,
}

impl Links {
    pub fn load(conn: &Connection) -> Result<Links> {
        let mut stmt =
            conn.prepare("SELECT event_uid, event_start, project_name FROM event_projects")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?;
        let mut by_event: HashMap<String, HashMap<String, Option<String>>> = HashMap::new();
        for row in rows {
            let (uid, start, project) = row?;
            by_event.entry(uid).or_default().insert(start, project);
        }
        Ok(Links { by_event })
    }

    /// What was said of `ev`: its own occurrence, else all of it, else (for a part split off in
    /// Google) the series it was split from. The one place this order is written.
    pub fn answer(&self, ev: &CalendarEvent) -> Answer<'_> {
        let Some(uid) = uid_of(ev) else {
            return Answer::Unasked;
        };
        let (slot, repeats) = occurrence_of(ev);
        let of = |uid: &str, slot: &str| self.by_event.get(uid)?.get(slot);
        // Read for a one-off too: an occurrence answered on its own keeps that answer when the event
        // stops repeating.
        let (said, only_this) = match of(uid, slot) {
            Some(own) => (Some(own), repeats),
            None => {
                let from = || split_from(ev.series_id.as_deref()?);
                (of(uid, "").or_else(|| of(&from()?, "")), false)
            }
        };
        match said {
            Some(Some(name)) => Answer::Project { name, only_this },
            Some(None) => Answer::NoProject { only_this },
            None => Answer::Unasked,
        }
    }
}

/// The event's iCal UID, when it has one.
pub(crate) fn uid_of(ev: &CalendarEvent) -> Option<&str> {
    ev.uid.as_deref().filter(|uid| !uid.trim().is_empty())
}

/// The iCal UID of the series that `series_id`, a part split off in Google itself, came from; `None`
/// for any other series. Google names such a part `<the series' id>_R<where it starts>`, and gives a
/// series of its own the UID `<id>@google.com`. Whether the part shares that UID isn't documented; when
/// it does the direct lookup has found the link already, and when the series' UID is another (an
/// invitation from elsewhere) this finds nothing.
pub(crate) fn split_from(series_id: &str) -> Option<String> {
    let (series, _) = series_id.split_once("_R")?;
    (!series.is_empty()).then(|| format!("{series}@google.com"))
}

/// The one of `projects` an event's title names, if any: whole words in a row, never part of one, so
/// "3pm" isn't "PM". Of several, the name with the most words ("Atlas Roadmap" over "Atlas"), then the
/// one that comes first in the title, then by name. Pure; the caller passes the projects PM may guess.
pub fn guess<'a>(title: &str, projects: &'a [String]) -> Option<&'a str> {
    let title = tokenize(title);
    projects
        .iter()
        .filter(|name| is_matchable(name))
        .filter_map(|name| {
            let words = tokenize(name);
            let at = find_subslice(&title, &words)?;
            Some((Reverse(words.len()), at, name.as_str()))
        })
        .min()
        .map(|(_, _, name)| name)
}

/// Skip the default bucket and 1-char-only names, which would match noisily.
fn is_matchable(project: &str) -> bool {
    let p = project.trim();
    if p.is_empty() || is_inbox(p) {
        return false;
    }
    tokenize(p).iter().any(|t| t.len() >= 2)
}

/// Lowercased alphanumeric tokens — so "3pm" stays one token (and never matches a
/// "PM" project) while "PM sync" yields ["pm", "sync"].
fn tokenize(s: &str) -> Vec<String> {
    s.split(|c: char| !crate::lang::is_word_char(c))
        .filter(|t| !t.is_empty())
        .map(|t| t.to_lowercase())
        .collect()
}

/// Where `needle` first appears as a contiguous run of tokens in `hay`, if it does.
fn find_subslice(hay: &[String], needle: &[String]) -> Option<usize> {
    if needle.is_empty() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

/// An upcoming event that counts for a project, as Focus reads them.
pub struct Counted<'a> {
    pub event: &'a CalendarEvent,
    /// The user's own link, not PM's guess.
    pub linked: bool,
    pub repeats: bool,
}

/// Which of `events` count for each project, in the order given: those the user linked to it and,
/// where nothing was said and no milestone uses the event (`milestone_uids`), those whose titles
/// name it ([`guess`] over `guessable`). An event counts for one project at most, and one said to
/// be in none counts for none.
pub fn counted_by_project<'a>(
    links: &'a Links,
    events: &'a [CalendarEvent],
    guessable: &'a [String],
    milestone_uids: &HashSet<String>,
) -> HashMap<&'a str, Vec<Counted<'a>>> {
    let mut by_project: HashMap<&str, Vec<Counted>> = HashMap::new();
    for event in events {
        let (project, linked) = match links.answer(event) {
            Answer::Project { name, .. } => (name, true),
            Answer::NoProject { .. } => continue,
            Answer::Unasked => {
                // Only an event that could be turned down, which takes an ID, and that no
                // milestone already speaks for.
                let free = uid_of(event).is_some_and(|uid| !milestone_uids.contains(uid));
                match guess(&event.summary, guessable).filter(|_| free) {
                    Some(name) => (name, false),
                    None => continue,
                }
            }
        };
        by_project.entry(project).or_default().push(Counted {
            event,
            linked,
            repeats: occurrence_of(event).1,
        });
    }
    by_project
}

/// The projects an event may be put in, and PM may guess: every one but the inbox and the archived.
pub fn offered(conn: &Connection) -> Result<Vec<String>> {
    let archived: Vec<String> = projects::archived_names(conn)?
        .iter()
        .map(|name| tags::normalize(name))
        .collect();
    Ok(tags::project_names(conn)?
        .into_iter()
        .filter(|name| !is_inbox(name) && !archived.contains(&tags::normalize(name)))
        .collect())
}

pub(crate) fn is_inbox(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("Unsorted")
}

/// Say which project `ev` belongs to, `None` for none. `Every`, and any choice for a one-off, also
/// clears this occurrence's own answer, or the choice just made wouldn't show on it; the other
/// occurrences keep theirs.
pub fn set(
    conn: &Connection,
    ev: &CalendarEvent,
    project: Option<&str>,
    reach: Reach,
) -> Result<()> {
    let uid = uid_of(ev).ok_or_else(|| Error::Other(NO_UID.into()))?;
    let (slot, repeats) = occurrence_of(ev);
    let tx = conn.unchecked_transaction()?;
    let project = project.map(|name| existing(&tx, name)).transpose()?;
    let own = repeats && reach == Reach::OnlyThis;
    tx.execute(
        "INSERT INTO event_projects(event_uid, event_start, project_name) VALUES (?1, ?2, ?3) \
         ON CONFLICT(event_uid, event_start) DO UPDATE SET \
            project_name = excluded.project_name, \
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')",
        params![uid, if own { slot } else { "" }, project],
    )?;
    // With no slot (an event with no start) there is only the row just written.
    if !own && !slot.is_empty() {
        tx.execute(
            "DELETE FROM event_projects WHERE event_uid = ?1 AND event_start = ?2",
            params![uid, slot],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// The name the project a page chose goes by, its `projects` row made sure of for the foreign key. A
/// project deleted or merged away while the page was open is refused, never brought back, and so is
/// the inbox, which a deleted project's name can mean from then on.
fn existing(conn: &Connection, chosen: &str) -> Result<String> {
    let name = match tasks::find_existing_project(conn, chosen)? {
        Some(name) => Some(name),
        // Listed, and with neither a row nor an entity yet: a project so far only on a document.
        None => tags::project_names(conn)?
            .into_iter()
            .find(|name| name == chosen.trim()),
    };
    let name = name
        .filter(|name| !is_inbox(name))
        .ok_or_else(|| Error::Other(tasks::NO_SUCH_PROJECT.into()))?;
    projects::ensure_named(conn, &name)?;
    Ok(name)
}

/// The rows that say anything of the event whose UID is `?1`, [`Links::answer`]'s order for all of its
/// occurrences at once: its own, and, with nothing said of the whole of it, what was said of the whole
/// series it was split from (`?2`, [`split_from`]; NULL for none).
const SAID_OF: &str = "(event_uid = ?1 OR (event_uid = ?2 AND event_start = '' AND NOT EXISTS (\
     SELECT 1 FROM event_projects own WHERE own.event_uid = ?1 AND own.event_start = '')))";

/// Copy what was said of the event `uid` to the one Google made of it, `to_uid`, whatever is already
/// said there kept. Whether anything was copied. The old rows stay: after a split the earlier part is
/// still that event. `series_id`: Google's id of the series, when `to_uid` is a new one under another
/// id, which no longer says what it was split from.
pub fn carry(conn: &Connection, uid: &str, series_id: Option<&str>, to_uid: &str) -> Result<bool> {
    let copied = conn.execute(
        &format!(
            "INSERT OR IGNORE INTO event_projects(event_uid, event_start, project_name) \
             SELECT ?3, event_start, project_name FROM event_projects WHERE {SAID_OF}"
        ),
        params![uid, series_id.and_then(split_from), to_uid],
    )?;
    Ok(copied > 0)
}

/// Whether the event `uid` (Google's series `series_id`), or an occurrence of it, belongs to a project.
pub fn any_linked_to(conn: &Connection, uid: &str, series_id: Option<&str>) -> Result<bool> {
    Ok(conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM event_projects \
                            WHERE project_name IS NOT NULL AND {SAID_OF})"
        ),
        params![uid, series_id.and_then(split_from)],
        |r| r.get(0),
    )?)
}

/// The milestone linked to an event, as its panel names it.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct EventMilestone {
    pub project_name: String,
    pub label: String,
}

/// What an event's panel shows of its project, and what it may offer.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct EventProject {
    /// Its calendar gives it a UID. Without one the rest is empty.
    pub linkable: bool,
    pub repeats: bool,
    pub project: Option<String>,
    /// The answer (a project, or none) is for this occurrence alone.
    pub only_this: bool,
    /// The user said it belongs to no project.
    pub dismissed: bool,
    /// The project PM guesses, when nothing was said.
    pub suggestion: Option<String>,
    /// What the user may choose from: [`offered`], and the project it's in if that one is archived.
    pub projects: Vec<String>,
    /// The milestone that uses this event, whatever was said of its project.
    pub milestone: Option<EventMilestone>,
}

/// The mirrored event `event_id`'s project, for its panel.
pub fn describe(conn: &Connection, event_id: &str) -> Result<EventProject> {
    state_of(conn, &mirrored(conn, event_id)?)
}

/// [`set`] for the mirrored event `event_id`, and how it reads after.
pub fn choose(
    conn: &Connection,
    event_id: &str,
    project: Option<&str>,
    reach: Reach,
) -> Result<EventProject> {
    let ev = mirrored(conn, event_id)?;
    set(conn, &ev, project, reach)?;
    state_of(conn, &ev)
}

/// The row a page names, read here so the page never says a UID or a slot itself.
fn mirrored(conn: &Connection, event_id: &str) -> Result<CalendarEvent> {
    calendar::event_by_id(conn, event_id)?.ok_or_else(|| Error::Other(EVENT_GONE.into()))
}

fn state_of(conn: &Connection, ev: &CalendarEvent) -> Result<EventProject> {
    let (_, repeats) = occurrence_of(ev);
    let Some(uid) = uid_of(ev) else {
        return Ok(EventProject {
            repeats,
            ..Default::default()
        });
    };
    let mut state = EventProject {
        linkable: true,
        repeats,
        projects: offered(conn)?,
        milestone: milestones::first_linked_to(conn, uid)?.map(|(project_name, label)| {
            EventMilestone {
                project_name,
                label,
            }
        }),
        ..Default::default()
    };
    match Links::load(conn)?.answer(ev) {
        Answer::Project { name, only_this } => {
            state.project = Some(name.to_string());
            state.only_this = only_this;
            // Archived, so not offered: listed all the same, or the choice couldn't show it.
            if !state.projects.iter().any(|p| p == name) {
                state.projects.push(name.to_string());
                state.projects.sort_by_key(|p| p.to_lowercase());
            }
        }
        Answer::NoProject { only_this } => {
            state.dismissed = true;
            state.only_this = only_this;
        }
        // A milestone already says what the event is for, and a quiet calendar is one the user asked
        // PM to leave be.
        Answer::Unasked => {
            if state.milestone.is_none() && !on_quiet_calendar(conn, ev)? {
                state.suggestion = guess(&ev.summary, &state.projects).map(str::to_string);
            }
        }
    }
    Ok(state)
}

fn on_quiet_calendar(conn: &Connection, ev: &CalendarEvent) -> Result<bool> {
    Ok(calendar::calendar_by_id(conn, &ev.calendar_id)?.is_some_and(|c| c.quiet))
}

/// How far ahead a project's page lists its meetings: a year and a month, so a yearly one shows.
const UPCOMING_DAYS: i64 = 395;
/// Far above what one project has in that time: the read is only of what may be its own.
const UPCOMING_LIMIT: usize = 5000;
/// A page that fills with guesses is asking to be tidied, not helping.
const MAX_SUGGESTED: usize = 3;

/// One row of a project page's meetings.
#[derive(Serialize)]
pub struct ProjectMeeting {
    #[serde(flatten)]
    pub event: AgendaEvent,
    pub repeats: bool,
}

/// What a project's page shows of its calendar.
#[derive(Default, Serialize)]
pub struct ProjectMeetings {
    /// Linked to it and not over, soonest first: a series once, at its next date, but an occurrence
    /// linked on its own as its own row.
    pub upcoming: Vec<ProjectMeeting>,
    /// Coming soon, nothing said of them, and their titles name it: at most [`MAX_SUGGESTED`].
    pub suggested: Vec<ProjectMeeting>,
}

/// The meetings `project`'s page lists. `today` is the user's civil date
/// ([`crate::clock::today_sql_in`]). One the user declined is in neither list.
pub fn meetings(conn: &Connection, project: &str, today: &str) -> Result<ProjectMeetings> {
    let zone = crate::commands::resolve_zone(conn);
    // A meeting on a day one of its milestones takes from it is on the page already, as that.
    let milestone_days: HashSet<(String, String)> =
        milestones::list_for_project(conn, project, today)?
            .into_iter()
            .filter_map(|m| Some((m.event_uid?, m.due_date?.get(..10)?.to_string())))
            .collect();
    let links = Links::load(conn)?;

    let mut series = HashSet::new();
    let mut upcoming = Vec::new();
    for a in calendar::agenda_of_project(conn, project, UPCOMING_DAYS, UPCOMING_LIMIT, today)? {
        let only_this = match links.answer(&a.event) {
            Answer::Project { name, only_this } if name == project => only_this,
            _ => continue,
        };
        let Some(uid) = uid_of(&a.event).map(str::to_string) else {
            continue;
        };
        let day = crate::clock::zone_date_of(&a.event.start, zone);
        if a.declined || milestone_days.contains(&(uid.clone(), day)) {
            continue;
        }
        let (_, repeats) = occurrence_of(&a.event);
        // After the rows left out, so a series shows the next date the page can show.
        if repeats && !only_this && !series.insert(uid) {
            continue;
        }
        upcoming.push(ProjectMeeting { event: a, repeats });
    }

    let roster = offered(conn)?;
    let mut seen = HashSet::new();
    let mut suggested = Vec::new();
    for a in calendar::agenda_now(conn, calendar::AGENDA_DAYS, 250, today)? {
        if suggested.len() == MAX_SUGGESTED {
            break;
        }
        if a.declined
            || links.answer(&a.event) != Answer::Unasked
            || guess(&a.event.summary, &roster) != Some(project)
        {
            continue;
        }
        let Some(uid) = uid_of(&a.event).map(str::to_string) else {
            continue;
        };
        if milestones::any_linked_to(conn, &uid)? || !seen.insert(uid) {
            continue;
        }
        let (_, repeats) = occurrence_of(&a.event);
        suggested.push(ProjectMeeting { event: a, repeats });
    }
    Ok(ProjectMeetings {
        upcoming,
        suggested,
    })
}

/// Tell every window that an event's project may read differently, and have the briefing look again: a
/// project's status can turn on it. The one place [`CHANGED`] is emitted. Call it once the DB guard
/// is dropped.
pub fn announce_changed(app: &tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    let _ = app.emit(CHANGED, ());
    if let Some(state) = app.try_state::<crate::AppState>() {
        crate::briefing::nudge(&state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::{Band, Calendar, CalendarFacts};

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    /// One address, connected twice: as a Google account and as an Apple one.
    const ADDRESS: &str = "ramit@example.org";
    const GOOGLE: &str = "google-home";
    const APPLE: &str = "icloud-home";

    /// A store with a calendar of each account, and the projects named.
    fn store(names: &[&str]) -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        for (provider, id) in [("google", GOOGLE), ("icloud", APPLE)] {
            calendar::upsert_source(&conn, provider, provider, Some(ADDRESS), ADDRESS).unwrap();
            calendar::upsert_calendar(
                &conn,
                &Calendar {
                    id: id.into(),
                    source_id: provider.into(),
                    provider: provider.into(),
                    remote_id: None,
                    name: "Home".into(),
                    color: None,
                    selected: true,
                    is_primary: false,
                    quiet: false,
                    kind: None,
                    facts: CalendarFacts::default(),
                },
            )
            .unwrap();
        }
        for name in names {
            projects::ensure_named(&conn, name).unwrap();
        }
        (dir, conn)
    }

    fn one_off(id: &str, uid: &str, title: &str, start: &str) -> CalendarEvent {
        CalendarEvent {
            id: format!("{GOOGLE}:{id}"),
            calendar_id: GOOGLE.into(),
            summary: title.into(),
            start: start.into(),
            uid: Some(uid.into()),
            ..Default::default()
        }
    }

    /// The occurrence of Google's series `series` whose place in it is `slot`, showing at `start`.
    fn occurrence(series: &str, uid: &str, slot: &str, start: &str) -> CalendarEvent {
        CalendarEvent {
            recurring: true,
            series_id: Some(series.into()),
            original_start: Some(slot.into()),
            ..one_off(&format!("{series}_{slot}"), uid, "Weekly", start)
        }
    }

    /// The weekly series' occurrence on `day` of November 2026.
    fn weekly(day: u32) -> CalendarEvent {
        let at = format!("2026-11-{day:02}T09:00:00Z");
        occurrence("wk", "wk@google.com", &at, &at)
    }

    fn mirror(conn: &Connection, cal: &str, events: &[CalendarEvent]) {
        calendar::replace_band(conn, cal, &Band::everything(), events, true).unwrap();
    }

    /// What was said of `ev`: its project, `Some(None)` for "no project", and whether for it alone.
    fn said(conn: &Connection, ev: &CalendarEvent) -> Option<(Option<String>, bool)> {
        match Links::load(conn).unwrap().answer(ev) {
            Answer::Project { name, only_this } => Some((Some(name.to_string()), only_this)),
            Answer::NoProject { only_this } => Some((None, only_this)),
            Answer::Unasked => None,
        }
    }

    fn in_project(name: &str) -> Option<(Option<String>, bool)> {
        Some((Some(name.into()), false))
    }

    fn only_this_in(name: &str) -> Option<(Option<String>, bool)> {
        Some((Some(name.into()), true))
    }

    fn rows(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM event_projects", [], |r| r.get(0))
            .unwrap()
    }

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    // --- who wins ---

    #[test]
    fn an_occurrences_own_answer_beats_the_series_and_none_is_an_answer_too() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        set(&conn, &weekly(3), Some("Atlas"), Reach::Every).unwrap();
        set(&conn, &weekly(10), Some("Beacon"), Reach::OnlyThis).unwrap();
        set(&conn, &weekly(17), None, Reach::OnlyThis).unwrap();
        assert_eq!(said(&conn, &weekly(3)), in_project("Atlas"));
        assert_eq!(said(&conn, &weekly(10)), only_this_in("Beacon"));
        assert_eq!(said(&conn, &weekly(17)), Some((None, true)));
        assert_eq!(said(&conn, &weekly(24)), in_project("Atlas"), "the rest");

        // And the other way round: the series belongs to none, one of them to a project.
        set(&conn, &weekly(3), None, Reach::Every).unwrap();
        assert_eq!(said(&conn, &weekly(24)), Some((None, false)));
        assert_eq!(said(&conn, &weekly(10)), only_this_in("Beacon"));
    }

    /// A one-off is linked by its UID alone, so a new time or title changes nothing, and "only this
    /// one" is the same choice as "every time".
    #[test]
    fn a_one_off_keeps_its_project_at_a_new_time() {
        for reach in [Reach::Every, Reach::OnlyThis] {
            let (_d, conn) = store(&["Atlas"]);
            let ev = one_off("a", "a@google.com", "Kick-off", "2026-11-03T09:00:00Z");
            set(&conn, &ev, Some("Atlas"), reach).unwrap();
            let moved = one_off("a", "a@google.com", "Start", "2027-01-20");
            assert_eq!(said(&conn, &moved), in_project("Atlas"), "{reach:?}");
            assert_eq!(rows(&conn), 1);
        }
    }

    /// An occurrence moved on its own in Google still says where it sat, so its link holds; the one
    /// that now shows at its old time is another occurrence.
    #[test]
    fn a_moved_google_occurrence_keeps_its_own_answer() {
        let (_d, conn) = store(&["Atlas"]);
        set(&conn, &weekly(10), Some("Atlas"), Reach::OnlyThis).unwrap();
        let slot = "2026-11-10T09:00:00Z";
        let moved = occurrence("wk", "wk@google.com", slot, "2026-11-12T14:00:00Z");
        assert_eq!(said(&conn, &moved), only_this_in("Atlas"));
        let into_its_place = occurrence("wk", "wk@google.com", "2026-11-17T09:00:00Z", slot);
        assert_eq!(said(&conn, &into_its_place), None);
    }

    /// An occurrence that carries no slot goes by its start, and by the series' answer once it moves.
    #[test]
    fn an_occurrence_with_no_slot_goes_by_its_start() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let plain = |start: &str| CalendarEvent {
            series_id: None,
            original_start: None,
            ..occurrence("wk", "wk@example.org", start, start)
        };
        let ev = plain("2026-11-10T09:00:00Z");
        set(&conn, &ev, Some("Atlas"), Reach::Every).unwrap();
        set(&conn, &ev, Some("Beacon"), Reach::OnlyThis).unwrap();
        assert_eq!(said(&conn, &ev), only_this_in("Beacon"));
        assert_eq!(
            said(&conn, &plain("2026-11-11T09:00:00Z")),
            in_project("Atlas")
        );
    }

    /// A part split off in Google's own app, which gives it an id naming the series it came from:
    /// that series' answer, until it has one of its own. Never the base's one-occurrence answers.
    #[test]
    fn a_part_split_in_google_goes_by_the_series_it_came_from() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let at = "2026-11-24T09:00:00Z";
        let part = occurrence("wk_R20261124T090000", "part@google.com", at, at);
        assert_eq!(said(&conn, &part), None);
        set(&conn, &weekly(24), Some("Beacon"), Reach::OnlyThis).unwrap();
        assert_eq!(said(&conn, &part), None, "one occurrence isn't the series");
        set(&conn, &weekly(3), Some("Atlas"), Reach::Every).unwrap();
        assert_eq!(said(&conn, &part), in_project("Atlas"));
        set(&conn, &weekly(3), None, Reach::Every).unwrap();
        assert_eq!(said(&conn, &part), Some((None, false)), "nor guessed");
        set(&conn, &part, Some("Beacon"), Reach::Every).unwrap();
        assert_eq!(said(&conn, &part), in_project("Beacon"), "its own first");
        // Not a part, whatever its id looks like: an "_R" with nothing before it names no series.
        let odd = occurrence("_R20261124T090000", "odd@google.com", at, at);
        assert_eq!(said(&conn, &odd), None);
    }

    #[test]
    fn an_event_with_no_uid_cant_be_linked() {
        let (_d, conn) = store(&["Atlas"]);
        for uid in [None, Some(String::new()), Some("  ".into())] {
            let ev = CalendarEvent {
                uid,
                ..one_off("a", "", "Atlas review", "2026-11-03T09:00:00Z")
            };
            mirror(&conn, GOOGLE, std::slice::from_ref(&ev));
            for project in [Some("Atlas"), None] {
                let refused = set(&conn, &ev, project, Reach::Every).unwrap_err();
                assert_eq!(refused.to_string(), NO_UID);
            }
            assert_eq!(said(&conn, &ev), None);
            assert_eq!(rows(&conn), 0);
            let state = describe(&conn, &ev.id).unwrap();
            assert_eq!(state, EventProject::default(), "and nothing is guessed");
        }
    }

    // --- what a link outlives ---

    /// The calendar unticked takes its rows; the event comes back under a new title, at a new time,
    /// and is still linked.
    #[test]
    fn a_link_outlives_the_mirrors_row() {
        let (_d, conn) = store(&["Atlas"]);
        let ev = one_off("a", "a@google.com", "Kick-off", "2026-11-03T09:00:00Z");
        mirror(&conn, GOOGLE, std::slice::from_ref(&ev));
        choose(&conn, &ev.id, Some("Atlas"), Reach::Every).unwrap();
        calendar::prune_unselected(&conn, &[]).unwrap();
        assert!(calendar::event_by_id(&conn, &ev.id).unwrap().is_none());
        let back = one_off("a", "a@google.com", "Renamed", "2026-12-08T15:00:00Z");
        mirror(&conn, GOOGLE, &[back]);
        let state = describe(&conn, &ev.id).unwrap();
        assert_eq!(state.project.as_deref(), Some("Atlas"));
    }

    /// One invitation seen through a Google and an Apple account at the same address is one event: one
    /// row, read and changed from either. An event of the same name with its own UID is another.
    #[test]
    fn one_event_on_two_accounts_is_one_link() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let at = "2026-11-03T09:00:00Z";
        let google = one_off("a", "shared@example.org", "Kick-off", at);
        let apple = CalendarEvent {
            id: format!("{APPLE}:a"),
            calendar_id: APPLE.into(),
            ..google.clone()
        };
        let namesake = one_off("b", "other@example.org", "Kick-off", at);
        mirror(&conn, GOOGLE, &[google.clone(), namesake.clone()]);
        mirror(&conn, APPLE, std::slice::from_ref(&apple));
        choose(&conn, &google.id, Some("Atlas"), Reach::Every).unwrap();
        let on = |id: &str| describe(&conn, id).unwrap().project;
        assert_eq!(on(&apple.id).as_deref(), Some("Atlas"));
        choose(&conn, &apple.id, Some("Beacon"), Reach::Every).unwrap();
        assert_eq!(on(&google.id).as_deref(), Some("Beacon"));
        assert_eq!(rows(&conn), 1);
        assert_eq!(on(&namesake.id), None);
    }

    /// "Every time" said from an occurrence with its own answer clears that one, or the choice wouldn't
    /// show where it was made. The others keep theirs.
    #[test]
    fn every_time_clears_the_occurrences_own_answer_and_no_others() {
        let (_d, conn) = store(&["Atlas", "Beacon", "Comet"]);
        set(&conn, &weekly(10), Some("Atlas"), Reach::OnlyThis).unwrap();
        set(&conn, &weekly(17), Some("Beacon"), Reach::OnlyThis).unwrap();
        set(&conn, &weekly(10), Some("Comet"), Reach::Every).unwrap();
        assert_eq!(said(&conn, &weekly(10)), in_project("Comet"));
        assert_eq!(said(&conn, &weekly(17)), only_this_in("Beacon"));
        assert_eq!(rows(&conn), 2);
    }

    /// A series cut off at an occurrence linked on its own leaves that one as a single event, still
    /// with its answer, which the next choice replaces.
    #[test]
    fn an_occurrences_answer_is_still_read_once_the_event_stops_repeating() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        set(&conn, &weekly(10), Some("Atlas"), Reach::OnlyThis).unwrap();
        let alone = CalendarEvent {
            recurring: false,
            series_id: None,
            original_start: None,
            ..weekly(10)
        };
        assert_eq!(said(&conn, &alone), in_project("Atlas"));
        set(&conn, &alone, Some("Beacon"), Reach::Every).unwrap();
        assert_eq!(said(&conn, &alone), in_project("Beacon"));
        assert_eq!(rows(&conn), 1);
    }

    // --- what happens to the project ---

    /// The inbox is nobody's project, so folding one into it frees the events as deleting it would.
    #[test]
    fn a_project_merged_into_the_inbox_lets_its_events_go() {
        let (_d, conn) = store(&["Atlas"]);
        set(&conn, &weekly(3), Some("Atlas"), Reach::Every).unwrap();
        set(&conn, &weekly(10), Some("Atlas"), Reach::OnlyThis).unwrap();
        projects::rename_project_satellites(&conn, "Atlas", "Unsorted").unwrap();
        assert_eq!(said(&conn, &weekly(3)), None);
        assert_eq!(said(&conn, &weekly(10)), None);
        assert_eq!(rows(&conn), 0);
    }

    /// A rename re-keys the links: the foreign key has no ON UPDATE, so without the step the old row's
    /// delete would take them.
    #[test]
    fn a_renamed_project_keeps_its_events() {
        let (_d, conn) = store(&["Atlas"]);
        set(&conn, &weekly(3), Some("Atlas"), Reach::Every).unwrap();
        set(&conn, &weekly(10), Some("Atlas"), Reach::OnlyThis).unwrap();
        projects::rename_project_satellites(&conn, "Atlas", "Atlas 2").unwrap();
        assert_eq!(said(&conn, &weekly(3)), in_project("Atlas 2"));
        assert_eq!(said(&conn, &weekly(10)), only_this_in("Atlas 2"));
    }

    /// A merge brings both projects' events together, one event's two answers included.
    #[test]
    fn merged_projects_keep_the_events_of_both() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let theirs = one_off("a", "a@google.com", "Kick-off", "2026-11-03T09:00:00Z");
        set(&conn, &theirs, Some("Beacon"), Reach::Every).unwrap();
        set(&conn, &weekly(3), Some("Beacon"), Reach::Every).unwrap();
        set(&conn, &weekly(10), Some("Atlas"), Reach::OnlyThis).unwrap();
        projects::rename_project_satellites(&conn, "Atlas", "Beacon").unwrap();
        assert_eq!(said(&conn, &theirs), in_project("Beacon"));
        assert_eq!(said(&conn, &weekly(3)), in_project("Beacon"));
        assert_eq!(said(&conn, &weekly(10)), only_this_in("Beacon"));
        assert_eq!(rows(&conn), 3);
    }

    /// A deleted project's links go, none turning into a "no project": the events stay on the calendar
    /// and may be guessed again. Another project's stay, and so does what the user said belongs to none.
    #[test]
    fn a_deleted_projects_events_are_free_again() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let ev = one_off("a", "a@google.com", "Kick-off", "2026-11-03T09:00:00Z");
        let none = one_off("b", "b@google.com", "Dentist", "2026-11-03T09:00:00Z");
        set(&conn, &ev, Some("Atlas"), Reach::Every).unwrap();
        set(&conn, &weekly(3), Some("Beacon"), Reach::Every).unwrap();
        set(&conn, &none, None, Reach::Every).unwrap();
        projects::delete_project_satellites(&conn, "Atlas").unwrap();
        assert_eq!(said(&conn, &ev), None);
        assert_eq!(said(&conn, &weekly(3)), in_project("Beacon"));
        assert_eq!(said(&conn, &none), Some((None, false)));
        assert_eq!(rows(&conn), 2);
    }

    /// A page left open can name a project that has gone since. It is never brought back by linking an
    /// event to it, nor is the event filed in the inbox, which such a name can mean from then on.
    #[test]
    fn a_project_that_has_gone_isnt_brought_back() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        set(&conn, &weekly(3), Some("Beacon"), Reach::Every).unwrap();
        // "Its name now files to the inbox", one of the two ways to delete a project.
        projects::delete_project_satellites(&conn, "Atlas").unwrap();
        let id = |name: &str| {
            crate::entities::resolve_project(&conn, name, true)
                .unwrap()
                .unwrap()
        };
        crate::entities::merge_entities(&conn, id("Atlas"), id("Unsorted")).unwrap();
        for name in ["Atlas", "Nowhere", "Unsorted", "unsorted", "", "  "] {
            let refused = set(&conn, &weekly(3), Some(name), Reach::Every).unwrap_err();
            assert_eq!(refused.to_string(), tasks::NO_SUCH_PROJECT, "{name:?}");
        }
        assert_eq!(
            said(&conn, &weekly(3)),
            in_project("Beacon"),
            "still as it was"
        );
        let there: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM projects WHERE name <> 'Beacon'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(there, 0);
    }

    // --- carrying a link to a new UID ---

    #[test]
    fn a_carried_link_is_a_copy_and_never_replaces_an_answer() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        set(&conn, &weekly(3), Some("Atlas"), Reach::Every).unwrap();
        set(&conn, &weekly(24), None, Reach::OnlyThis).unwrap();
        let at = |day: u32| {
            let at = format!("2026-11-{day:02}T09:00:00Z");
            occurrence("tail", "tail@google.com", &at, &at)
        };
        let carry = |uid: &str| carry(&conn, uid, None, "tail@google.com").unwrap();
        assert!(carry("wk@google.com"));
        for day in [3, 24] {
            assert_eq!(said(&conn, &weekly(day)), said(&conn, &at(day)), "{day}");
        }
        assert_eq!(said(&conn, &at(3)), in_project("Atlas"));
        assert_eq!(said(&conn, &at(24)), Some((None, true)));
        // Said on the new one since: a second carry leaves it be, and copies nothing.
        set(&conn, &at(3), Some("Beacon"), Reach::Every).unwrap();
        assert!(!carry("wk@google.com"));
        assert_eq!(said(&conn, &at(3)), in_project("Beacon"));
        assert!(!carry("nobody@google.com"));
    }

    /// A part split off in Google, split again in PM: the new part has an id of PM's own, which doesn't
    /// say where it came from, so what the part went by goes along. Its own answers first, and none of
    /// the first series' one-occurrence ones.
    #[test]
    fn a_carried_link_brings_what_a_part_split_in_google_went_by() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let part = Some("wk_R20261110T090000");
        let at = |series: &str, uid: &str, day: u32| {
            let at = format!("2026-11-{day:02}T09:00:00Z");
            occurrence(series, uid, &at, &at)
        };
        let of_part = |day: u32| at("wk_R20261110T090000", "part@google.com", day);
        let of_new = |uid: &str, day: u32| at("tail", uid, day);
        let linked = || any_linked_to(&conn, "part@google.com", part).unwrap();
        assert!(!linked());
        set(&conn, &weekly(3), Some("Beacon"), Reach::OnlyThis).unwrap();
        assert!(!linked(), "one occurrence of the first series");
        set(&conn, &weekly(3), Some("Atlas"), Reach::Every).unwrap();
        set(&conn, &weekly(17), Some("Beacon"), Reach::OnlyThis).unwrap();
        set(&conn, &of_part(24), Some("Beacon"), Reach::OnlyThis).unwrap();
        assert!(linked());
        assert!(carry(&conn, "part@google.com", part, "one@google.com").unwrap());
        for day in [17, 24] {
            let was = said(&conn, &of_part(day));
            assert!(was.is_some());
            assert_eq!(said(&conn, &of_new("one@google.com", day)), was, "{day}");
        }

        set(&conn, &of_part(10), None, Reach::Every).unwrap();
        assert!(carry(&conn, "part@google.com", part, "two@google.com").unwrap());
        let new = said(&conn, &of_new("two@google.com", 17));
        assert_eq!(new, Some((None, false)), "the part's own answer");
        // The same UIDs, with no word of where the part came from.
        assert!(!any_linked_to(&conn, "wk2@google.com", None).unwrap());
    }

    #[test]
    fn only_a_project_counts_as_linked() {
        let (_d, conn) = store(&["Atlas"]);
        let linked = |uid: &str| any_linked_to(&conn, uid, None).unwrap();
        assert!(!linked("wk@google.com"));
        set(&conn, &weekly(3), None, Reach::Every).unwrap();
        assert!(!linked("wk@google.com"), "\"no project\" is no link");
        set(&conn, &weekly(10), Some("Atlas"), Reach::OnlyThis).unwrap();
        assert!(linked("wk@google.com"), "one occurrence is enough");
        assert!(!linked("other@google.com"));
    }

    // --- the guess ---

    #[test]
    fn the_guess_takes_the_longest_name_then_the_first_then_the_alphabet() {
        let all = names(&["Atlas", "Atlas Roadmap", "PM", "Beacon", "Unsorted", "a"]);
        for (title, guessed) in [
            ("Atlas Roadmap review", Some("Atlas Roadmap")),
            ("Roadmap for Atlas", Some("Atlas")),
            ("ATLAS/roadmap", Some("Atlas Roadmap")),
            ("Beacon and Atlas", Some("Beacon")),
            ("Atlas and Beacon", Some("Atlas")),
            // Two shorter names earlier on don't beat the longer one.
            ("PM, Beacon: atlas roadmap", Some("Atlas Roadmap")),
            // Whole words: "3pm" isn't "PM", "Atlases" isn't "Atlas".
            ("Dentist at 3pm", None),
            ("Atlases", None),
            // The inbox and a one-letter name are never guessed.
            ("Unsorted things", None),
            ("a quick note", None),
            ("", None),
        ] {
            assert_eq!(guess(title, &all), guessed, "{title:?}");
        }
        // The same words twice: by name, so the answer is the same every time.
        let twice = names(&["atlas", "Atlas"]);
        assert_eq!(guess("Atlas sync", &twice), Some("Atlas"));
        assert_eq!(guess("Atlas sync", &[]), None);
    }

    /// Only an event nobody has said anything about is guessed, against the projects on offer: not the
    /// inbox, not an archived one, not for a milestone's event, not on a quiet calendar.
    #[test]
    fn the_panel_guesses_only_where_it_may() {
        let (_d, conn) = store(&["Atlas", "Beacon", "Shelved"]);
        projects::set_archived(&conn, "Shelved", true).unwrap();
        let at = "2026-11-03T09:00:00Z";
        let ev = |id: &str, title: &str| one_off(id, &format!("{id}@google.com"), title, at);
        mirror(
            &conn,
            GOOGLE,
            &[
                ev("a", "Atlas kick-off"),
                ev("s", "Shelved review"),
                ev("m", "Beacon pitch"),
            ],
        );
        milestones::add(&conn, "Atlas", "pitch", None, Some("m@google.com".into())).unwrap();
        let of = |id: &str| describe(&conn, &format!("{GOOGLE}:{id}")).unwrap();
        assert_eq!(
            of("a"),
            EventProject {
                linkable: true,
                suggestion: Some("Atlas".into()),
                projects: names(&["Atlas", "Beacon"]),
                ..Default::default()
            }
        );
        assert_eq!(of("s").suggestion, None, "archived");
        assert_eq!(of("m").suggestion, None, "a milestone's");
        // The milestone the event is named by: the first by project, however many use it. Said
        // whatever was said of the event's project.
        milestones::add(&conn, "Beacon", "demo", None, Some("m@google.com".into())).unwrap();
        let pitch = || {
            Some(EventMilestone {
                project_name: "Atlas".into(),
                label: "pitch".into(),
            })
        };
        assert_eq!(of("m").milestone, pitch());
        assert_eq!(of("a").milestone, None);
        let m = format!("{GOOGLE}:m");
        let linked = choose(&conn, &m, Some("Beacon"), Reach::Every).unwrap();
        assert_eq!(linked.milestone, pitch());

        calendar::set_calendar_quiet(&conn, GOOGLE, true).unwrap();
        assert_eq!(of("a").suggestion, None, "quiet");
        calendar::set_calendar_quiet(&conn, GOOGLE, false).unwrap();

        let id = format!("{GOOGLE}:a");
        let state = choose(&conn, &id, None, Reach::Every).unwrap();
        assert!(state.dismissed && state.suggestion.is_none() && state.project.is_none());
        let state = choose(&conn, &id, Some("Beacon"), Reach::Every).unwrap();
        assert!(!state.dismissed && state.suggestion.is_none());
        assert_eq!(state.project.as_deref(), Some("Beacon"));

        // Archived since: it keeps the event, and is listed on this one only.
        projects::set_archived(&conn, "Beacon", true).unwrap();
        assert_eq!(of("a").project.as_deref(), Some("Beacon"));
        assert_eq!(of("a").projects, names(&["Atlas", "Beacon"]));
        assert_eq!(of("s").projects, names(&["Atlas"]));
    }

    #[test]
    fn a_repeating_event_says_which_occurrences_its_answer_is_for() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        mirror(&conn, GOOGLE, &[weekly(3), weekly(10)]);
        let state = choose(&conn, &weekly(3).id, Some("Atlas"), Reach::Every).unwrap();
        assert!(state.repeats && !state.only_this);
        let state = choose(&conn, &weekly(3).id, Some("Beacon"), Reach::OnlyThis).unwrap();
        assert!(state.only_this && state.project.as_deref() == Some("Beacon"));
        let state = choose(&conn, &weekly(3).id, None, Reach::OnlyThis).unwrap();
        assert!(state.only_this && state.dismissed);
        let other = describe(&conn, &weekly(10).id).unwrap();
        assert!(!other.only_this && other.project.as_deref() == Some("Atlas"));
    }

    /// Whole words in a row, and no name too slight to mean anything.
    #[test]
    fn a_name_counts_only_as_whole_words_in_a_row() {
        let all = names(&["PM", "PM v1", "Roadmap"]);
        for (title, guessed) in [
            ("PM sync with Alex", Some("PM")),
            ("Plan the Roadmap review", Some("Roadmap")),
            ("Ship PM v1 today", Some("PM v1")),
            ("PM meeting about v1 later", Some("PM")),
        ] {
            assert_eq!(guess(title, &all), guessed, "{title:?}");
        }
        for name in ["Unsorted", "", "a"] {
            let title = format!("{name} things to do");
            assert_eq!(guess(&title, &names(&[name])), None, "{name:?}");
        }
    }

    // --- a project page's meetings ---

    /// Noon UTC, `days` from today: the page's list is of what isn't over by the real clock.
    fn from_today(days: i64) -> String {
        let day = chrono::Utc::now().date_naive() + chrono::Duration::days(days);
        format!("{day}T12:00:00Z")
    }

    /// A one-off of the Google calendar `days` from today, with a UID of its own.
    fn soon(id: &str, title: &str, days: i64) -> CalendarEvent {
        one_off(id, &format!("{id}@google.com"), title, &from_today(days))
    }

    /// The occurrence of the weekly series `days` from today.
    fn coming(days: i64) -> CalendarEvent {
        let at = from_today(days);
        occurrence("wk", "wk@google.com", &at, &at)
    }

    fn declined(ev: CalendarEvent) -> CalendarEvent {
        CalendarEvent {
            attendees: vec![crate::calendar::Attendee {
                email: Some(ADDRESS.into()),
                response: Some("declined".into()),
                is_self: true,
                ..Default::default()
            }],
            ..ev
        }
    }

    fn meetings_of(conn: &Connection, project: &str) -> ProjectMeetings {
        let today = crate::clock::today_sql_in(chrono_tz::UTC);
        meetings(conn, project, &today).unwrap()
    }

    fn titles(rows: &[ProjectMeeting]) -> Vec<&str> {
        rows.iter()
            .map(|m| m.event.event.summary.as_str())
            .collect()
    }

    fn starts(rows: &[ProjectMeeting]) -> Vec<String> {
        rows.iter().map(|m| m.event.event.start.clone()).collect()
    }

    fn link(conn: &Connection, ev: &CalendarEvent, project: Option<&str>) {
        set(conn, ev, project, Reach::Every).unwrap();
    }

    /// Soonest first, a quiet calendar's too: the link is the user's own. Nothing over, declined,
    /// said to be in no project or in another one.
    #[test]
    fn a_projects_page_lists_what_is_linked_to_it_and_still_to_come() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let quiet = CalendarEvent {
            id: format!("{APPLE}:q"),
            calendar_id: APPLE.into(),
            ..soon("q", "Quiet", 6)
        };
        let events = [
            soon("a", "Third day", 3),
            soon("b", "Tomorrow", 1),
            soon("p", "Over", -2),
            declined(soon("d", "Declined", 2)),
            soon("n", "No project", 4),
            soon("o", "Other", 5),
            soon("y", "Too far", UPCOMING_DAYS + 5),
            soon("z", "Atlas, nothing said", 40),
        ];
        mirror(&conn, GOOGLE, &events);
        mirror(&conn, APPLE, std::slice::from_ref(&quiet));
        calendar::set_calendar_quiet(&conn, APPLE, true).unwrap();
        for ev in [
            &events[0], &events[1], &events[2], &events[3], &events[6], &quiet,
        ] {
            link(&conn, ev, Some("Atlas"));
        }
        link(&conn, &events[4], None);
        link(&conn, &events[5], Some("Beacon"));

        let page = meetings_of(&conn, "Atlas");
        assert_eq!(titles(&page.upcoming), ["Tomorrow", "Third day", "Quiet"]);
        assert!(page.upcoming.iter().all(|m| !m.repeats));
        assert!(page.suggested.is_empty(), "beyond the days PM guesses in");
        assert_eq!(titles(&meetings_of(&conn, "Beacon").upcoming), ["Other"]);
    }

    /// A series is one row, at its next date, and an occurrence linked on its own is another; one
    /// linked elsewhere is that project's.
    #[test]
    fn a_series_is_one_row_and_an_occurrence_linked_alone_another() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let weeks = [-6, 1, 8, 15, 22, 29].map(coming);
        mirror(&conn, GOOGLE, &weeks);
        link(&conn, &weeks[1], Some("Atlas"));
        set(&conn, &weeks[1], Some("Beacon"), Reach::OnlyThis).unwrap();
        set(&conn, &weeks[3], Some("Atlas"), Reach::OnlyThis).unwrap();

        let page = meetings_of(&conn, "Atlas");
        // The next occurrence is Beacon's, so the series shows the one after.
        assert_eq!(starts(&page.upcoming), [from_today(8), from_today(15)]);
        assert!(page.upcoming.iter().all(|m| m.repeats));
        let theirs = meetings_of(&conn, "Beacon");
        assert_eq!(starts(&theirs.upcoming), [from_today(1)]);
    }

    /// A milestone already puts its day on the page, so that meeting isn't listed again; another
    /// project's milestone takes nothing off this page.
    #[test]
    fn the_day_of_one_of_its_milestones_is_left_out() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let kick = soon("k", "Kick-off", 2);
        let theirs = soon("t", "Pitch", 3);
        let weeks = [1, 8].map(coming);
        mirror(
            &conn,
            GOOGLE,
            &[
                kick.clone(),
                theirs.clone(),
                weeks[0].clone(),
                weeks[1].clone(),
            ],
        );
        for ev in [&kick, &theirs, &weeks[0]] {
            link(&conn, ev, Some("Atlas"));
        }
        for (project, uid) in [
            ("Atlas", "k@google.com"),
            ("Atlas", "wk@google.com"),
            ("Beacon", "t@google.com"),
        ] {
            milestones::add(&conn, project, "due", None, Some(uid.into())).unwrap();
        }
        let page = meetings_of(&conn, "Atlas");
        // The series' milestone is on its next date; the meeting after it is still a meeting.
        assert_eq!(titles(&page.upcoming), ["Pitch", "Weekly"]);
        assert_eq!(starts(&page.upcoming)[1], from_today(8));
    }

    #[test]
    fn one_meeting_on_two_accounts_is_one_row() {
        let (_d, conn) = store(&["Atlas"]);
        let google = soon("a", "Kick-off", 2);
        let apple = CalendarEvent {
            id: format!("{APPLE}:a"),
            calendar_id: APPLE.into(),
            ..google.clone()
        };
        mirror(&conn, GOOGLE, std::slice::from_ref(&google));
        mirror(&conn, APPLE, std::slice::from_ref(&apple));
        link(&conn, &apple, Some("Atlas"));
        assert_eq!(titles(&meetings_of(&conn, "Atlas").upcoming), ["Kick-off"]);
    }

    /// A part split off in Google's own app, its UID another: listed by the series' link, until it
    /// has an answer of its own.
    #[test]
    fn a_part_split_in_google_is_listed_by_its_series_link() {
        let (_d, conn) = store(&["Atlas"]);
        let start = from_today(3);
        let part = occurrence("wk_R20261124T090000", "part@google.com", &start, &start);
        mirror(&conn, GOOGLE, std::slice::from_ref(&part));
        set(&conn, &coming(1), Some("Atlas"), Reach::OnlyThis).unwrap();
        assert!(
            meetings_of(&conn, "Atlas").upcoming.is_empty(),
            "one occurrence"
        );
        link(&conn, &coming(1), Some("Atlas"));
        assert_eq!(starts(&meetings_of(&conn, "Atlas").upcoming), [start]);
        link(&conn, &part, None);
        assert!(meetings_of(&conn, "Atlas").upcoming.is_empty());
    }

    /// Guesses: what's coming within the agenda's days, its title naming the project and nothing said
    /// of it, once per series, the first few. None for an archived project, whose links stay.
    #[test]
    fn a_projects_page_suggests_what_names_it() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let quiet = CalendarEvent {
            id: format!("{APPLE}:q"),
            calendar_id: APPLE.into(),
            ..soon("q", "Atlas quiet", 1)
        };
        let nameless = CalendarEvent {
            uid: None,
            ..soon("u", "Atlas without an ID", 1)
        };
        let weeks = [2, 9].map(|days| CalendarEvent {
            summary: "Atlas weekly".into(),
            ..coming(days)
        });
        let events = [
            declined(soon("d", "Atlas declined", 1)),
            soon("m", "Atlas milestone", 1),
            soon("n", "Atlas dismissed", 1),
            soon("o", "Atlas for Beacon", 1),
            soon("x", "Dentist", 1),
            nameless,
            weeks[0].clone(),
            weeks[1].clone(),
            soon("a", "Atlas review", 3),
            soon("b", "Atlas demo", 4),
            soon("c", "Atlas retro", 5),
        ];
        mirror(&conn, GOOGLE, &events);
        mirror(&conn, APPLE, std::slice::from_ref(&quiet));
        calendar::set_calendar_quiet(&conn, APPLE, true).unwrap();
        milestones::add(&conn, "Beacon", "due", None, Some("m@google.com".into())).unwrap();
        link(&conn, &events[2], None);
        link(&conn, &events[3], Some("Beacon"));

        let page = meetings_of(&conn, "Atlas");
        assert!(page.upcoming.is_empty(), "a guess is never a link");
        assert_eq!(
            titles(&page.suggested),
            ["Atlas weekly", "Atlas review", "Atlas demo"]
        );
        assert!(page.suggested[0].repeats && !page.suggested[1].repeats);

        link(&conn, &events[8], Some("Atlas"));
        projects::set_archived(&conn, "Atlas", true).unwrap();
        let page = meetings_of(&conn, "Atlas");
        assert_eq!(titles(&page.upcoming), ["Atlas review"]);
        assert!(page.suggested.is_empty());
    }

    // --- what a link does in Focus ---

    /// `name`'s card, as Focus reads it for a user whose day is `zone`'s.
    fn card_in(conn: &Connection, name: &str, zone: chrono_tz::Tz) -> projects::ProjectOverview {
        projects::list_overviews(conn, &crate::clock::today_sql_in(zone))
            .unwrap()
            .into_iter()
            .find(|p| p.name == name)
            .expect("project present")
    }

    fn card(conn: &Connection, name: &str) -> projects::ProjectOverview {
        card_in(conn, name, chrono_tz::UTC)
    }

    /// The event the card takes for its deadline.
    fn deadline(p: &projects::ProjectOverview) -> Option<&str> {
        p.calendar_event.as_ref().map(|e| e.summary.as_str())
    }

    /// The card's next linked meeting, and whether it's soon.
    fn next(p: &projects::ProjectOverview) -> Option<(&str, bool)> {
        p.next_meeting
            .as_ref()
            .map(|m| (m.summary.as_str(), m.soon))
    }

    /// Nothing about it: no status, no line on its card.
    fn untouched(p: &projects::ProjectOverview) {
        assert_eq!(p.status, projects::ProjectStatus::OnTrack, "{}", p.name);
        assert_eq!((deadline(p), next(p)), (None, None), "{}", p.name);
    }

    /// A linked event is its project's deadline whatever it's called; a guess still is one within
    /// seven days, and is never a meeting of the project's.
    #[test]
    fn a_linked_event_drives_its_project_and_a_guess_still_does() {
        let (_d, conn) = store(&["Atlas", "Beacon", "Comet"]);
        let events = [
            soon("a", "Dentist", 3),
            soon("b", "Beacon sync", 5),
            soon("c", "Comet review", 9),
        ];
        mirror(&conn, GOOGLE, &events);
        link(&conn, &events[0], Some("Atlas"));

        let atlas = card(&conn, "Atlas");
        assert_eq!(atlas.status, projects::ProjectStatus::DueSoon);
        assert_eq!(deadline(&atlas), Some("Dentist"));
        assert_eq!(next(&atlas), Some(("Dentist", false)));
        let beacon = card(&conn, "Beacon");
        assert_eq!(beacon.status, projects::ProjectStatus::DueSoon);
        assert_eq!(
            (deadline(&beacon), next(&beacon)),
            (Some("Beacon sync"), None)
        );
        let comet = card(&conn, "Comet");
        assert_eq!(
            comet.status,
            projects::ProjectStatus::OnTrack,
            "past a week"
        );
        assert_eq!(deadline(&comet), Some("Comet review"));
    }

    #[test]
    fn a_stored_link_beats_a_title_naming_another_project() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let ev = soon("a", "Beacon review", 1);
        mirror(&conn, GOOGLE, std::slice::from_ref(&ev));
        link(&conn, &ev, Some("Atlas"));
        let atlas = card(&conn, "Atlas");
        assert_eq!(deadline(&atlas), Some("Beacon review"));
        assert_eq!(next(&atlas), Some(("Beacon review", true)));
        untouched(&card(&conn, "Beacon"));
    }

    #[test]
    fn a_dismissed_guess_counts_for_nothing() {
        let (_d, conn) = store(&["Atlas"]);
        let ev = soon("a", "Atlas review", 1);
        mirror(&conn, GOOGLE, std::slice::from_ref(&ev));
        assert_eq!(
            card(&conn, "Atlas").status,
            projects::ProjectStatus::DueSoon
        );
        link(&conn, &ev, None);
        untouched(&card(&conn, "Atlas"));
    }

    /// A weekly meeting is no deadline, linked or guessed: a one-off after it still is, and the
    /// linked series is still the next meeting.
    #[test]
    fn a_repeating_event_never_makes_a_project_due_soon() {
        let (_d, conn) = store(&["Atlas", "Beacon"]);
        let weeks = [1, 8].map(coming);
        let guessed = [2, 9].map(|days| {
            let at = from_today(days);
            CalendarEvent {
                summary: "Beacon weekly".into(),
                ..occurrence("bw", "bw@google.com", &at, &at)
            }
        });
        let both: Vec<CalendarEvent> = weeks.iter().chain(&guessed).cloned().collect();
        mirror(&conn, GOOGLE, &both);
        link(&conn, &weeks[0], Some("Atlas"));

        let atlas = card(&conn, "Atlas");
        assert_eq!(atlas.status, projects::ProjectStatus::OnTrack);
        assert_eq!(
            (deadline(&atlas), next(&atlas)),
            (None, Some(("Weekly", true)))
        );
        untouched(&card(&conn, "Beacon"));

        let once = soon("o", "Launch", 4);
        mirror(
            &conn,
            GOOGLE,
            &[&both[..], std::slice::from_ref(&once)].concat(),
        );
        link(&conn, &once, Some("Atlas"));
        let atlas = card(&conn, "Atlas");
        assert_eq!(atlas.status, projects::ProjectStatus::DueSoon);
        assert_eq!(deadline(&atlas), Some("Launch"));
        assert_eq!(next(&atlas), Some(("Weekly", true)));
    }

    /// What the user declined or set quiet says nothing; nor does a title for an event a milestone
    /// uses, one with no ID, or one naming an archived project. A meeting one account declined and
    /// another is going to still counts.
    #[test]
    fn what_counts_for_nothing_in_focus() {
        let (_d, conn) = store(&["Atlas", "Atlas Roadmap", "Beacon", "Comet"]);
        projects::set_archived(&conn, "Atlas Roadmap", true).unwrap();
        let quiet = CalendarEvent {
            id: format!("{APPLE}:q"),
            calendar_id: APPLE.into(),
            ..soon("q", "Atlas quiet", 1)
        };
        let events = [
            declined(soon("d", "Atlas declined", 1)),
            soon("m", "Atlas pitch", 1),
            CalendarEvent {
                uid: None,
                ..soon("u", "Atlas without an ID", 1)
            },
        ];
        mirror(&conn, GOOGLE, &events);
        mirror(&conn, APPLE, std::slice::from_ref(&quiet));
        calendar::set_calendar_quiet(&conn, APPLE, true).unwrap();
        milestones::add(&conn, "Beacon", "pitch", None, Some("m@google.com".into())).unwrap();
        link(&conn, &events[0], Some("Comet"));
        link(&conn, &quiet, Some("Comet"));
        untouched(&card(&conn, "Atlas"));
        untouched(&card(&conn, "Comet"));
        assert_eq!(next(&card(&conn, "Beacon")), None, "a milestone is no link");

        // Said of the milestone's own event, the link holds: it's the user's.
        link(&conn, &events[1], Some("Atlas"));
        assert_eq!(next(&card(&conn, "Atlas")), Some(("Atlas pitch", true)));
        // Its project has milestones, so no event is its deadline.
        link(&conn, &events[1], Some("Beacon"));
        let beacon = card(&conn, "Beacon");
        assert_eq!(
            (deadline(&beacon), next(&beacon)),
            (None, Some(("Atlas pitch", true)))
        );

        // The same words name the archived project first, which takes no guess.
        let named = soon("r", "Atlas Roadmap", 2);
        mirror(&conn, GOOGLE, std::slice::from_ref(&named));
        calendar::set_calendar_quiet(&conn, APPLE, false).unwrap();
        mirror(&conn, APPLE, &[]);
        assert_eq!(deadline(&card(&conn, "Atlas")), Some("Atlas Roadmap"));
        assert_eq!(deadline(&card(&conn, "Atlas Roadmap")), None);

        // One invitation on both accounts, declined from the Google one only.
        let google = declined(soon("x", "Kick-off", 1));
        let apple = CalendarEvent {
            id: format!("{APPLE}:x"),
            calendar_id: APPLE.into(),
            attendees: Vec::new(),
            ..google.clone()
        };
        let going = CalendarEvent {
            attendees: vec![crate::calendar::Attendee {
                email: Some(ADDRESS.into()),
                response: Some("accepted".into()),
                is_self: true,
                ..Default::default()
            }],
            ..apple
        };
        mirror(&conn, GOOGLE, std::slice::from_ref(&google));
        link(&conn, &google, Some("Comet"));
        untouched(&card(&conn, "Comet"));
        mirror(&conn, APPLE, &[going]);
        assert_eq!(next(&card(&conn, "Comet")), Some(("Kick-off", true)));
    }

    /// `hour`:30 by the clock of `zone`, `days` after the day it is there now.
    fn local(zone: chrono_tz::Tz, days: i64, hour: u32) -> String {
        use chrono::TimeZone;
        let day =
            crate::clock::today_in_at(zone, chrono::Utc::now()) + chrono::Duration::days(days);
        zone.from_local_datetime(&day.and_hms_opt(hour, 30, 0).unwrap())
            .earliest()
            .unwrap()
            .to_utc()
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string()
    }

    /// Days are the user's own, east and west of UTC: late tomorrow is soon though it is already
    /// the day after in UTC, and just past midnight the day after isn't though UTC still says
    /// tomorrow. The soonest is the soonest of the user's days too.
    #[test]
    fn days_are_counted_where_the_user_is() {
        use chrono_tz::{America::Los_Angeles, Asia::Tokyo};
        for zone in [Tokyo, Los_Angeles] {
            let (_d, conn) = store(&["Atlas", "Beacon"]);
            crate::db::set_setting(&conn, crate::settings::TIME_ZONE_KEY, zone.name()).unwrap();
            let late = one_off("a", "a@google.com", "Late", &local(zone, 1, 23));
            let early = one_off("b", "b@google.com", "Early", &local(zone, 2, 0));
            mirror(&conn, GOOGLE, &[late.clone(), early.clone()]);
            link(&conn, &late, Some("Atlas"));
            link(&conn, &early, Some("Beacon"));
            assert_eq!(
                next(&card_in(&conn, "Atlas", zone)),
                Some(("Late", true)),
                "{zone}"
            );
            assert_eq!(
                next(&card_in(&conn, "Beacon", zone)),
                Some(("Early", false)),
                "{zone}"
            );

            // An all-day event the day after sorts before tomorrow evening's by the text of its
            // start, and west of UTC that start reads as the later day too.
            let day =
                crate::clock::today_in_at(zone, chrono::Utc::now()) + chrono::Duration::days(2);
            let all_day = CalendarEvent {
                all_day: true,
                ..one_off("c", "c@google.com", "All day", &day.to_string())
            };
            mirror(&conn, GOOGLE, &[late.clone(), early, all_day.clone()]);
            link(&conn, &all_day, Some("Atlas"));
            assert_eq!(
                next(&card_in(&conn, "Atlas", zone)),
                Some(("Late", true)),
                "{zone}"
            );
        }
    }

    /// A project's status may turn on a linked event, and the briefing names projects by status
    /// and lists the calendar. It never says the two of one another.
    #[test]
    fn the_briefing_never_puts_a_linked_events_title_beside_its_project() {
        let (_d, conn) = store(&["Atlas"]);
        conn.execute(
            "UPDATE projects SET size = 'quick' WHERE name = 'Atlas'",
            [],
        )
        .unwrap();
        let weeks = [1, 8].map(|days| CalendarEvent {
            summary: "Dentist zq".into(),
            ..coming(days)
        });
        mirror(&conn, GOOGLE, &weeks);
        link(&conn, &weeks[0], Some("Atlas"));
        let zone = chrono_tz::UTC;
        let today = crate::clock::today_sql_in(zone);
        let overviews = projects::list_active_overviews(&conn, &today).unwrap();
        assert_eq!(next(&overviews[0]), Some(("Dentist zq", true)));
        let events = calendar::list_upcoming_going(&conn, calendar::AGENDA_DAYS, &today).unwrap();
        let agenda = calendar::focus_agenda(&conn, 7, zone).unwrap();
        let snapshot = crate::briefing::build_flag_snapshot(
            &crate::briefing::SnapshotFacts {
                projects: &overviews,
                events: &events,
                agenda: &agenda,
                ..Default::default()
            },
            &crate::clock::now_local_iso(zone),
            zone,
        )
        .unwrap();
        // Both are in it, so this can't pass by saying neither.
        assert!(snapshot.contains("Atlas"), "{snapshot}");
        assert!(snapshot.contains("Dentist zq"), "{snapshot}");
        for line in snapshot.lines() {
            assert!(
                !(line.contains("Atlas") && line.contains("Dentist zq")),
                "{line}"
            );
        }
    }

    // --- what the page sees ---

    /// A row of the page's list is an agenda event with one more word.
    #[test]
    fn a_meeting_reads_as_an_agenda_event() {
        let (_d, conn) = store(&["Atlas"]);
        let ev = soon("a", "Kick-off", 2);
        mirror(&conn, GOOGLE, std::slice::from_ref(&ev));
        link(&conn, &ev, Some("Atlas"));
        let page = serde_json::to_value(meetings_of(&conn, "Atlas")).unwrap();
        let row = &page["upcoming"][0];
        assert_eq!(row["id"], ev.id.as_str());
        assert_eq!(row["uid"], "a@google.com");
        assert_eq!(row["ended"], false);
        assert_eq!(row["declined"], false);
        assert_eq!(row["repeats"], false);
        assert_eq!(page["suggested"], serde_json::json!([]));
    }

    /// The words the page's types name.
    #[test]
    fn the_wire_words_are_the_pages() {
        for (word, reach) in [("every", Reach::Every), ("only_this", Reach::OnlyThis)] {
            let read: Reach = serde_json::from_str(&format!("\"{word}\"")).unwrap();
            assert_eq!(read, reach);
        }
        assert_eq!(
            serde_json::to_value(EventProject::default()).unwrap(),
            serde_json::json!({
                "linkable": false, "repeats": false, "project": null, "only_this": false,
                "dismissed": false, "suggestion": null, "projects": [], "milestone": null,
            })
        );
        let milestone = EventMilestone {
            project_name: "Atlas".into(),
            label: "pitch".into(),
        };
        assert_eq!(
            serde_json::to_value(milestone).unwrap(),
            serde_json::json!({ "project_name": "Atlas", "label": "pitch" })
        );
    }

    /// Titles and UIDs come from strangers' invitations, so no refusal repeats one, or a project's name.
    #[test]
    fn no_refusal_names_the_event_or_the_project() {
        let (_d, conn) = store(&["Atlas"]);
        let unlinkable = CalendarEvent {
            uid: None,
            ..one_off("u", "", "Secret surgery", "2026-11-03T09:00:00Z")
        };
        let ev = one_off(
            "a",
            "hush@example.org",
            "Secret lunch",
            "2026-11-03T09:00:00Z",
        );
        mirror(&conn, GOOGLE, &[ev.clone(), unlinkable.clone()]);
        let every = Reach::Every;
        let refused = [
            describe(&conn, "google-home:hush").unwrap_err(),
            choose(&conn, "google-home:hush", Some("Atlas"), every).unwrap_err(),
            choose(&conn, &unlinkable.id, Some("Atlas"), every).unwrap_err(),
            choose(&conn, &ev.id, Some("Hush Project"), every).unwrap_err(),
        ]
        .map(|e| e.to_string());
        assert_eq!(
            refused,
            [EVENT_GONE, EVENT_GONE, NO_UID, tasks::NO_SUCH_PROJECT]
        );
        assert_eq!(rows(&conn), 0);
    }
}
