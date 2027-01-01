// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The pure core of changing a calendar event (#884): every decision a save makes, with no HTTP, no
//! keychain and no database, so each is table-tested on its own. The commands that do the I/O (C4)
//! call into it; nothing here can reach a calendar by itself, which is why it needs no fence.
//!
//! - [`dto`]: what crosses the IPC boundary and what a save returns.
//! - [`attendees`]: guests, as changes to Google's own guest list, and who a write would email
//!   (C12): Send / Don't send is the user's every time (R9).
//! - [`call`]: an event's video call, and the body that asks Google for a new Meet call (C18).
//! - [`description`]: whether a description is formatted, and whether PM's editor can write its
//!   formatting back (C19).
//! - [`gate`]: what PM may change about an event, and why not.
//! - [`time`]: wall-clock times in a named zone, DST included, and Google's start/end shapes.
//! - [`patch`]: the PATCH body built from a fresh copy of the event, and the rules for a changed one.
//! - [`classify`]: what Google's answer means, and whether one retry is safe.
//! - [`outlook`] and [`icloud`]: those services' events translated into Google's shape and changes
//!   back, so every rule here covers all three.
//! - [`plan`]: the requests themselves, ids percent-encoded and `sendUpdates` always explicit.
//! - [`reconcile`]: keeping a just-saved event on screen until a sync shows it.
//! - [`incoming`]: the events of a calendar file, as new events to make (#1493).
//! - [`manage`]: the calendars themselves, made, named, coloured and shared (#1724).
//! - [`rsvp`]: replying to an invitation, by changing only the user's own entry on its guest list
//!   (C14).
//! - [`series`]: changing a repeating event, its occurrence, the rest of it from one on, or all of
//!   it, as ordered writes with their checks and compensations.
//!
//! The rules it rests on are in `docs/calendar-full-editing-plan-2026-10-09.md` §3: every edit is
//! diffed against a fresh GET, never the mirror (R1); a change Google made meanwhile is a conflict,
//! never overwritten (R2); the mirror is only ever written from Google's reply (R3).

pub mod attendees;
pub mod call;
pub mod classify;
pub mod description;
pub mod dto;
pub mod gate;
pub mod icloud;
pub mod incoming;
pub mod manage;
pub mod outlook;
pub mod patch;
pub mod plan;
pub mod reconcile;
pub mod rsvp;
pub mod series;
pub mod time;

/// The services whose calendars PM can change. Their rules are one set; where a service lacks
/// something, or does it its own way, the gate and the planners ask which it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Google,
    Outlook,
    Icloud,
}

/// Whether `event`, in Google's shape, is an Outlook event translated into it ([`outlook`]).
pub(crate) fn is_outlook(event: &serde_json::Value) -> bool {
    event.get(crate::outlook_calendar::ORIGINAL).is_some()
}

/// Whether `event`, in Google's shape, is one read from an iCloud event file ([`icloud`]).
pub(crate) fn is_icloud(event: &serde_json::Value) -> bool {
    event.get(icloud::ORIGINAL).is_some()
}

/// The service `event` is at, by the mark its translation leaves.
pub(crate) fn provider_of(event: &serde_json::Value) -> Provider {
    if is_outlook(event) {
        Provider::Outlook
    } else if is_icloud(event) {
        Provider::Icloud
    } else {
        Provider::Google
    }
}
