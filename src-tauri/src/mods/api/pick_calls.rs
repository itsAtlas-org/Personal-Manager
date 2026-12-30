// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own pick of repeating calendar events (#1405, API 1.6): `ui.pickCalendarEvents` and the
//! event `calendar.picked`.
//!
//! **A mod never reads the calendar for this.** It asks PM for the list, and learns only that the list
//! opened. The list is PM's own window: the person picks a calendar there, ticks events and presses the
//! button, or closes it, and a mod isn't told when they do. What they ticked goes to the one frame that
//! asked, and the mod is told of nothing else: no other event, not which calendar it was or how many there
//! are.
//!
//! **Or from the event itself**: "Add to Finances" on a repeating event in PM's Calendar opens the mod's tab
//! and hands that frame the one event, in the same words. The person's press is the pick there too, and
//! nothing a mod does brings it about.
//!
//! **What an event tells**, field by field: `{uid, title, next, repeat}`. `next` is a day, `repeat` is
//! `{every, unit}` or `null` when PM can't tell from the days ([`crate::calendar_repeats`]). `uid` is the
//! series' iCal UID by `calendar.agenda`'s rule, never PM's row id. No time, place, description, guest or
//! link, and no name of the calendar.
//!
//! PM's page names the ticked ones by their rows, and they are read again here, under the guard the grant is
//! checked under: nothing a page or a frame said about an event is passed on.

use std::collections::HashSet;

use serde_json::{json, Value};

use super::calendar_calls::{TEXT_MAX_CHARS, UID_MAX_CHARS};
use super::events::{emit_with, Emitted, CALENDAR_PICKED};
use super::handlers::no_args;
use super::{Host, ModError, PageAction, Reply};
use crate::calendar_repeats::{repeating, RepeatingEvent};
use crate::mods::runtime::Audience;

/// The most events one press hands over. PM's list holds to it too (`PICK_MAX` in `modPageHooks.ts`; a test
/// holds them equal).
pub const PICK_MAX: usize = 200;
/// How many go in one message: as many of the longest as stay under `MAX_EVENT_BYTES`.
const PER_MESSAGE: usize = 20;

/// `ui.pickCalendarEvents()`: PM's own list of a calendar's repeating events.
pub(super) fn pick(args: &Value) -> Result<Reply, ModError> {
    no_args(args)?;
    Ok(Reply::Page {
        action: PageAction::UiPickCalendarEvents,
        args: json!({}),
    })
}

/// An event as the mod gets it.
fn picked(event: &RepeatingEvent) -> Value {
    // One line: a title is a feed's own text.
    let title = event.title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title: String = title
        .chars()
        .filter(|c| !c.is_control())
        .take(TEXT_MAX_CHARS)
        .collect();
    let uid = event
        .uid
        .as_deref()
        .filter(|u| u.chars().nth(UID_MAX_CHARS).is_none());
    json!({ "uid": uid, "title": title, "next": event.next, "repeat": event.repeat })
}

/// The person pressed the button in PM's list: tell the frame of `session` the events of `calendar` whose
/// rows are `ids`, if its mod may still hear it. Or they pressed "Add to" on one in the Calendar, where the
/// row may be any occurrence of it. A row that is gone since is left out, as is a series that has ended.
pub fn hand_events<H: Host>(host: &H, session: &str, calendar: &str, ids: &[String]) -> Emitted {
    if ids.is_empty() || ids.len() > PICK_MAX {
        return Emitted::default();
    }
    let ticked: HashSet<&str> = ids.iter().map(String::as_str).collect();
    emit_with(
        host,
        CALENDAR_PICKED,
        &Audience::Session(session.to_owned()),
        |conn| {
            let zone = crate::commands::resolve_zone(conn);
            let today = crate::clock::today_in_at(zone, chrono::Utc::now());
            let events: Vec<Value> = repeating(conn, calendar, zone, today)
                .map_err(ModError::internal)?
                .iter()
                .filter(|e| e.rows.iter().any(|row| ticked.contains(row.as_str())))
                .map(picked)
                .collect();
            Ok(events
                .chunks(PER_MESSAGE)
                .map(|some| json!({ "events": some }))
                .collect())
        },
    )
}
