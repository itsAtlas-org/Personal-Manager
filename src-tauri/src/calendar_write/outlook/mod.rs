// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Outlook events, in the shape the rest of the write path reads.
//!
//! Every rule about changing an event (a fresh copy first, a conflict never overwritten, who is
//! emailed, what an Undo may put back, which occurrences) is written once, against Google's event
//! shape. Outlook gets the same rules by being translated rather than by a second copy of them:
//! [`event`] turns a Graph event into that shape and a change back into Graph's, [`repeat`] does it for
//! repeat rules, [`html`] for descriptions. What Outlook can't hold is a [`Refusal`]: nothing is sent.
//!
//! Pure, like the rest of `calendar_write`. The write commands do the sending.

pub mod event;
pub mod html;
pub mod repeat;

use std::fmt;

/// Something in a change that Outlook can't hold as the user asked for it. Shown as is; never names
/// anything the event says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// A repeat on a day some months lack (the 29th to the 31st, or 29 February).
    ShortMonths,
    /// A repeat PM can't write, on a day other than the one it has now.
    CustomRepeat,
    /// Dates skipped or added one by one.
    SetDates,
    /// More than one notification, or an emailed one.
    Reminders,
    /// The calendar's default notifications, which Outlook gives new events only.
    DefaultReminders,
    /// "Public", which Outlook doesn't have.
    Public,
    /// The second of the two times an hour happens when the clocks go back.
    RepeatedHour,
    /// A time PM can't read.
    Time,
    /// Something only Google Calendar has: a colour, a Meet call, what guests may do.
    GoogleOnly,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Refusal::ShortMonths => {
                "Some months don't have that day, and Outlook would use their last day instead. \
                 Pick a day up to the 28th."
            }
            Refusal::CustomRepeat => {
                "PM can't change how this event repeats. Change it in Outlook."
            }
            Refusal::SetDates => {
                "Some of this event's occurrences were removed, and Outlook would bring them back. \
                 Change it in Outlook."
            }
            Refusal::Reminders => {
                "Outlook keeps one notification on an event, and never an emailed one."
            }
            Refusal::DefaultReminders => {
                "Outlook has no default notification to go back to. Pick a time, or none."
            }
            Refusal::Public => "Outlook has no \"Public\" setting for an event.",
            Refusal::RepeatedHour => {
                "That time happens twice that night (the clocks go back), and Outlook can only \
                 keep the first."
            }
            Refusal::Time => "PM couldn't read that time, so nothing was sent.",
            Refusal::GoogleOnly => "Outlook doesn't have that setting, so nothing was sent.",
        })
    }
}
