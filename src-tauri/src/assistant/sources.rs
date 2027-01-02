// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The list of everything the assistant can read (#1712): one entry for each [`Kind`], with what it holds, the
//! yes it needs, the places it may be used in, and how much of it there is, counted in code.
//!
//! [`super::gather`], [`super::for_chat`] and [`super::for_app`] ask this list what they may read, and the last
//! step before a text is made for a model is [`only`], which drops a part whose place isn't in its entry.
//! So a new place is one word here, and a part that is read by mistake goes nowhere.
//!
//! **Adding something new.** A new [`Kind`] doesn't compile without an entry in [`of`]. A new table in the
//! database fails `sources_tests.rs` until it says which kind reads it, or why the assistant doesn't.
//! A yes of its own ([`Area`]) is for data a person would want to allow or refuse by itself.

use rusqlite::Connection;

use super::access::{Access, Area};
use super::bundle::{Gathered, Kind};
use super::gather::{self, count};
use super::{for_chat, mail_found, mod_data};
use crate::error::Result;
use crate::google_live::{self, Part as Live};
use crate::projects::ProjectOverview;
use crate::tasks::{self, Task};

/// Where a model is given something of the person's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    /// A question typed in the Focus box, which the assistant answers.
    Focus,
    /// The assistant's plan for the day.
    Plan,
    /// A chat, which sees only what it was allowed and has the web.
    Chat,
    /// A project's own chat, which never sees what belongs to no project.
    ProjectChat,
    /// Another app on this computer, which sees only what was ticked for it (INVARIANTS.md I-39).
    App,
}

use Place::{App, Chat, Focus, Plan, ProjectChat};

/// What a count is made from, read once for all of them.
pub(super) struct Look<'a> {
    pub conn: &'a Connection,
    /// The project whose chat this is.
    pub scope: Option<&'a str>,
    pub today: &'a str,
    pub tasks: &'a [Task],
    pub projects: &'a [ProjectOverview],
}

/// How much there is of a kind, in a few words of PM's own and numbers: nobody's text, but for the addresses
/// of the person's own mail accounts.
type Sums = fn(&Look<'_>) -> Result<Vec<String>>;

/// One thing the assistant can read.
pub(super) struct Source {
    /// The yes it needs. `None` is for what is made of everything or is about PM itself: it goes only where
    /// the assistant itself reads, and no chat is ever given it.
    pub yes: Option<Area>,
    pub places: &'static [Place],
    /// `None` where its lines are all there is to say.
    pub sums: Option<Sums>,
}

/// Every kind, in the order PM says how much there is of each.
pub(super) const EVERY: [Kind; 25] = [
    Kind::Calendar,
    Kind::Tasks,
    Kind::Projects,
    Kind::Milestones,
    Kind::Flags,
    Kind::Documents,
    Kind::Chats,
    Kind::Passages,
    Kind::People,
    Kind::Pinboard,
    Kind::Mods,
    Kind::Mail,
    Kind::Health,
    Kind::Mood,
    Kind::Preferences,
    Kind::Work,
    Kind::Watched,
    Kind::Plan,
    Kind::Notes,
    Kind::PutAway,
    Kind::Guide,
    Kind::Here,
    Kind::Troubles,
    Kind::Public,
    Kind::Maker,
];

/// The entry of a kind.
pub(super) fn of(kind: Kind) -> Source {
    let (yes, places, sums): (_, &'static [Place], Option<Sums>) = match kind {
        // Events of the calendars the person linked and didn't make quiet.
        Kind::Calendar => (
            Some(Area::Calendar),
            &[Focus, Plan, Chat, ProjectChat, App],
            Some(events),
        ),
        // Tasks, with their days and projects. Who one is for stands on it only where People may be read too.
        Kind::Tasks => (
            Some(Area::Work),
            &[Focus, Plan, Chat, ProjectChat, App],
            Some(open_tasks),
        ),
        // Projects and how they stand.
        Kind::Projects => (
            Some(Area::Work),
            &[Focus, Plan, Chat, ProjectChat, App],
            Some(projects),
        ),
        // Milestones of projects.
        Kind::Milestones => (
            Some(Area::Work),
            &[Focus, Plan, Chat, ProjectChat, App],
            Some(milestones),
        ),
        // What PM's own checks found: late, blocked, clashing.
        Kind::Flags => (Some(Area::Work), &[Focus, Plan, Chat, ProjectChat], None),
        // The list of documents, and never their text.
        Kind::Documents => (
            Some(Area::Files),
            &[Focus, Plan, Chat, ProjectChat],
            Some(files),
        ),
        // The list of past chats with their summaries.
        Kind::Chats => (
            Some(Area::Files),
            &[Focus, Plan, Chat, ProjectChat],
            Some(chats),
        ),
        // Text out of documents and past chats, found by search.
        Kind::Passages => (
            // A chat is given them as its numbered sources, and not as a part of the bundle.
            Some(Area::Files),
            &[Focus, Chat, ProjectChat, App],
            None,
        ),
        // Contacts, when the person last saw them, and the open tasks that are for or about them.
        Kind::People => (
            Some(Area::People),
            &[Focus, Plan, Chat, ProjectChat],
            Some(people),
        ),
        // Notes on the Pinboard.
        Kind::Pinboard => (
            Some(Area::Notes),
            &[Focus, Plan, Chat],
            Some(pinboard_notes),
        ),
        // What the other mods keep, and the dates they put in the calendar.
        Kind::Mods => (Some(Area::Notes), &[Focus, Plan, Chat], Some(other_mods)),
        // Mail of the accounts the person lets the assistant read (INVARIANTS.md I-47). The plan gets only who has
        // waited longest for an answer (`super::mail_today`).
        Kind::Mail => (Some(Area::Mail), &[Focus, Plan, Chat], Some(mail)),
        // Steps, sleep, workouts and body figures, on two yeses of their own (INVARIANTS.md I-51).
        Kind::Health => (Some(Area::Health), &[Focus], Some(health)),
        // Moods from an app that logs them, without what was written.
        Kind::Mood => (Some(Area::Mood), &[Focus], Some(moods)),
        // How the person likes things, as they confirmed it.
        Kind::Preferences => (
            Some(Area::Learned),
            &[Focus, Plan, Chat, ProjectChat],
            Some(learned),
        ),
        // What the person's other AI apps say they are doing.
        Kind::Work => (None, &[Plan], None),
        // New entries of the documents and folders the person asked PM to watch.
        Kind::Watched => (None, &[Focus], None),
        // The assistant's own plan for today.
        Kind::Plan => (None, &[Focus], None),
        // What the assistant noted of each project on its first look.
        Kind::Notes => (None, &[Plan], None),
        // Points of the last plans that the person put away.
        Kind::PutAway => (None, &[Plan], None),
        // PM's own guide.
        Kind::Guide => (None, &[Focus], None),
        // What is switched on, installed and connected on this computer.
        Kind::Here => (None, &[Focus], None),
        // What didn't work here, out of PM's own record of it.
        Kind::Troubles => (None, &[Focus], None),
        // PM's public list on GitHub.
        Kind::Public => (None, &[Focus], None),
        // Whether the person makes PM.
        Kind::Maker => (None, &[Focus], None),
    };
    Source { yes, places, sums }
}

/// Whether `kind` is ever used in `place`, whatever the person allows.
pub(super) fn is_for(kind: Kind, place: Place) -> bool {
    of(kind).places.contains(&place)
}

/// Whether a look-up in `place` may read `kind` for a model, with what the person allows.
pub(super) fn may_read(kind: Kind, place: Place, access: &Access) -> bool {
    is_for(kind, place) && of(kind).yes.is_some_and(|area| access.allows(area))
}

/// Whether anything of `area` is ever used in `place`.
pub(super) fn has_any(area: Area, place: Place) -> bool {
    let mut every = EVERY.into_iter();
    every.any(|kind| of(kind).yes == Some(area) && is_for(kind, place))
}

/// What may go to a model in `place`. Everything that is read asks the list first, so nothing should fall
/// out here. A part with no lines has only PM's own word on why.
pub(super) fn only(place: Place, mut sections: Vec<Gathered>) -> Vec<Gathered> {
    sections.retain(|s| {
        let fits = s.items.is_empty() || is_for(s.kind, place);
        debug_assert!(fits, "{:?} isn't on the list for {place:?}", s.kind);
        fits
    });
    sections
}

/// How much there is of each kind that `place` may read.
pub(super) fn sum_up(look: &Look<'_>, place: Place, access: &Access) -> Result<Vec<String>> {
    let mut parts = Vec::new();
    for kind in EVERY {
        if let Some(sums) = of(kind).sums.filter(|_| may_read(kind, place, access)) {
            parts.extend(sums(look)?);
        }
    }
    Ok(parts)
}

// --- the sums --------------------------------------------------------------------------------------

fn of_them(n: usize, what: &str) -> String {
    count(i64::try_from(n).unwrap_or(i64::MAX), what)
}

fn events(look: &Look<'_>) -> Result<Vec<String>> {
    if look.scope.is_some() {
        return Ok(vec!["the meetings linked to it".into()]);
    }
    let ahead = look.conn.query_row(
        "SELECT count(*) FROM calendar_events WHERE substr(start, 1, 10) >= ?1 \
           AND calendar_id NOT IN (SELECT id FROM calendars WHERE quiet = 1)",
        [look.today],
        |r| r.get(0),
    )?;
    Ok(vec![format!(
        "the calendar, past and to come ({} from today on)",
        count(ahead, "event")
    )])
}

fn open_tasks(look: &Look<'_>) -> Result<Vec<String>> {
    let open = look
        .tasks
        .iter()
        .filter(|t| t.status != tasks::STATUS_DONE)
        .filter(|t| look.scope.is_some() || !t.project_archived);
    Ok(vec![of_them(open.count(), "open task")])
}

fn projects(look: &Look<'_>) -> Result<Vec<String>> {
    Ok(match look.scope {
        Some(_) => Vec::new(),
        None => vec![of_them(look.projects.len(), "project")],
    })
}

fn milestones(look: &Look<'_>) -> Result<Vec<String>> {
    let all = look.projects.iter().map(|p| p.milestones.len()).sum();
    Ok(vec![of_them(all, "milestone")])
}

fn files(look: &Look<'_>) -> Result<Vec<String>> {
    let (all, elsewhere) = look.conn.query_row(
        "SELECT count(*), count(CASE WHEN source_type = 'index_only' THEN 1 END) FROM documents \
          WHERE source_type <> 'chat' AND importance IS NOT 'archive' AND (?1 IS NULL OR project = ?1)",
        [look.scope],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
    )?;
    let mut files = count(all, "file");
    if elsewhere > 0 {
        files.push_str(&format!(
            " ({elsewhere} of them in connected drives and folders)"
        ));
    }
    Ok(vec![files])
}

fn chats(look: &Look<'_>) -> Result<Vec<String>> {
    let all = look.conn.query_row(
        "SELECT count(*) FROM conversations WHERE ?1 IS NULL OR project = ?1",
        [look.scope],
        |r| r.get(0),
    )?;
    Ok(vec![count(all, "chat")])
}

fn people(look: &Look<'_>) -> Result<Vec<String>> {
    Ok(vec![count(for_chat::contacts(look.conn)?, "contact")])
}

fn pinboard_notes(look: &Look<'_>) -> Result<Vec<String>> {
    let board = gather::pinboard(look.conn)?;
    Ok(vec![of_them(board.items.len(), "Pinboard note")])
}

fn other_mods(look: &Look<'_>) -> Result<Vec<String>> {
    Ok(match mod_data::names(look.conn)?.len() {
        0 => Vec::new(),
        n => vec![format!("what {} keep", of_them(n, "other mod"))],
    })
}

fn mail(look: &Look<'_>) -> Result<Vec<String>> {
    let mut parts = Vec::new();
    let mail = mail_found::holds(look.conn)?;
    if !mail.addresses.is_empty() {
        parts.push(format!(
            "the mail of {} ({})",
            mail.addresses.join(" and "),
            count(mail.mails, "mail")
        ));
    }
    let at_google = google_live::searched(look.conn, Live::Gmail)?;
    if !at_google.is_empty() {
        parts.push(format!(
            "the Gmail of {}, searched at Google for a message that needs it",
            at_google.join(" and ")
        ));
    }
    Ok(parts)
}

fn health(_: &Look<'_>) -> Result<Vec<String>> {
    Ok(vec![
        "the health figures of the user's watch, apps and files".into(),
    ])
}

fn moods(_: &Look<'_>) -> Result<Vec<String>> {
    Ok(vec!["the moods the user logged".into()])
}

fn learned(_: &Look<'_>) -> Result<Vec<String>> {
    Ok(vec![
        "what PM has learned about how the user likes things".into()
    ])
}

#[cfg(test)]
#[path = "sources_tests.rs"]
mod tests;
