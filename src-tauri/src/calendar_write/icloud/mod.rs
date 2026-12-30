// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! iCloud events, in the shape the rest of the write path reads.
//!
//! As [`super::outlook`] does for Outlook, so that every rule about changing an event stays written
//! once. iCloud has no request for "change this field": it keeps one iCalendar file per event, a
//! repeating event's changed occurrences in the same one, and takes only whole files. So [`event`]
//! reads a file as Google-shaped events and writes a change into it, leaving every line it isn't about
//! as Apple had it ([`file`]); [`zone`] describes a time zone the way such a file must. What iCloud
//! can't hold, or PM doesn't risk, is a [`Refusal`]: nothing is sent.
//!
//! Pure, like the rest of `calendar_write`. The write commands do the sending.

pub mod event;
pub mod file;
pub mod zone;

use std::fmt;

pub use crate::calendar_icloud::ORIGINAL;

/// Something PM doesn't write into an iCloud event. Shown as is; never names anything the event says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// Guests: Apple may email them, and PM can't say whether it will.
    Guests,
    /// An emailed notification.
    EmailReminder,
    /// The calendar's default notifications, which each Apple device keeps for itself.
    DefaultReminders,
    /// Bold, a list, a link: iCloud keeps plain words.
    Formatting,
    /// The second of the two times an hour happens when the clocks go back.
    RepeatedHour,
    /// An occurrence in the hour the clocks skip.
    SkippedHour,
    /// A time PM can't read, or in a zone it doesn't know.
    Time,
    /// A new time or repeat for a series with occurrences changed or removed on their own.
    OwnChanges,
    /// One occurrence of a series the file doesn't hold.
    NoSeries,
    /// Something only Google Calendar has.
    GoogleOnly,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Refusal::Guests => {
                "PM doesn't change iCloud events that have guests yet. Change it in Apple's Calendar."
            }
            Refusal::EmailReminder => "iCloud doesn't email notifications. Pick a time instead.",
            Refusal::DefaultReminders => {
                "Default notifications are set on each Apple device. Pick a time, or none."
            }
            Refusal::Formatting => {
                "iCloud keeps a description as plain text. Take the formatting out and save again."
            }
            Refusal::RepeatedHour => {
                "That time happens twice that night (the clocks go back), and iCloud can only keep \
                 the first."
            }
            Refusal::SkippedHour => {
                "The clocks skip this occurrence's time that night, so PM leaves it alone. Change it \
                 in Apple's Calendar."
            }
            Refusal::Time => {
                "PM can't read this event's time zone, so nothing was sent. Change it in Apple's \
                 Calendar."
            }
            Refusal::OwnChanges => {
                "Occurrences of this event were changed or removed on their own, and changing every \
                 occurrence's time or repeat would lose that. Change it in Apple's Calendar."
            }
            Refusal::NoSeries => {
                "iCloud gives only this one occurrence of the event, so PM leaves it alone. Change it \
                 in Apple's Calendar."
            }
            Refusal::GoogleOnly => "iCloud doesn't have that setting, so nothing was sent.",
        })
    }
}
