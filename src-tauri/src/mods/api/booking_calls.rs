// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own pick of the flights, trains and stays PM finds (API 1.13): `ui.pickBookings` and the event
//! `bookings.picked`.
//!
//! **A mod never reads the calendar for this**, by the same rule as `ui.pickCalendarEvents` ([`super::pick_calls`]):
//! it asks PM for the list and learns only that the list opened. The list is PM's own window. The person ticks
//! there and presses the button, or closes it, and a mod isn't told when they do. What they ticked goes to the
//! one frame that asked: not how many there are, and not which calendar they were in.
//!
//! **What a booking tells**, field by field: `{uid, kind, title, place, from, to}`. `kind` is `flight`, `train`
//! or `stay`; `from` and `to` are `{day, time}`, by the clock of each place where the event names one, and `time`
//! is `null` for whole days ([`crate::calendar_bookings`]). `uid` is the event's iCal UID, never PM's row id. No
//! description, guest or link.
//!
//! PM's page names the ticked ones by their rows, and they are read again here, under the guard the grant is
//! checked under: nothing a page or a frame said about one is passed on.

use std::collections::HashSet;

use serde_json::{json, Value};

use super::calendar_calls::{TEXT_MAX_CHARS, UID_MAX_CHARS};
use super::events::{emit_with, Emitted, BOOKINGS_PICKED};
use super::handlers::no_args;
use super::{Host, ModError, PageAction, Reply};
use crate::calendar_bookings::{bookings, Booking};
use crate::mods::runtime::Audience;

/// The most one press hands over: some years of travelling. PM's list holds to it too (`BOOKINGS_MAX` in
/// `modPageHooks.ts`; a test holds them equal).
pub const BOOKINGS_MAX: usize = 300;
/// How many go in one message: as many of the longest as stay under `MAX_EVENT_BYTES`.
const PER_MESSAGE: usize = 15;

/// `ui.pickBookings()`: PM's own list of the flights, trains and stays it finds.
pub(super) fn pick(args: &Value) -> Result<Reply, ModError> {
    no_args(args)?;
    Ok(Reply::Page {
        action: PageAction::UiPickBookings,
        args: json!({}),
    })
}

/// A calendar's own text, as one line of a length a mod can count on.
fn line(text: &str) -> String {
    let one = text.split_whitespace().collect::<Vec<_>>().join(" ");
    one.chars()
        .filter(|c| !c.is_control())
        .take(TEXT_MAX_CHARS)
        .collect()
}

/// A booking as the mod gets it.
fn picked(b: &Booking) -> Value {
    let uid = b
        .uid
        .as_deref()
        .filter(|u| u.chars().nth(UID_MAX_CHARS).is_none());
    json!({
        "uid": uid,
        "kind": b.kind,
        "title": line(&b.title),
        "place": b.place.as_deref().map(line),
        "from": b.from,
        "to": b.to,
    })
}

/// The person pressed the button in PM's list: tell the frame of `session` the bookings whose rows are `ids`, if
/// its mod may still hear it. A row that is gone since is left out.
pub fn hand_bookings<H: Host>(host: &H, session: &str, ids: &[String]) -> Emitted {
    if ids.is_empty() || ids.len() > BOOKINGS_MAX {
        return Emitted::default();
    }
    let ticked: HashSet<&str> = ids.iter().map(String::as_str).collect();
    emit_with(
        host,
        BOOKINGS_PICKED,
        &Audience::Session(session.to_owned()),
        |conn| {
            let zone = crate::commands::resolve_zone(conn);
            let found: Vec<Value> = bookings(conn, zone)
                .map_err(ModError::internal)?
                .iter()
                .filter(|b| ticked.contains(b.id.as_str()))
                .map(picked)
                .collect();
            let all = found.len();
            Ok(found
                .chunks(PER_MESSAGE)
                .enumerate()
                .map(|(n, some)| {
                    // Whether that was the last of them, so that a page can speak of all of them at once.
                    let last = (n + 1) * PER_MESSAGE >= all;
                    json!({ "bookings": some, "last": last })
                })
                .collect())
        },
    )
}
