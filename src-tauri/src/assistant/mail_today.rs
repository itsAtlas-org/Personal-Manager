// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Mail in the morning (#1709): how much is new, how much waits, and the two or three that have waited longest for
//! the person. Of the accounts they let the assistant read and no other (INVARIANTS.md I-47), and only while
//! "Show mail with it" is on.
//!
//! **Which mails are named, and in which order, is worked out here with no model**, so that the page, the plan
//! and a phone all say the same. The numbers are never told to a model: PM shows them itself, and a plan isn't
//! written anew because a mail came. What goes along with everything else for the plan is who wrote the two or
//! three, when, and the subject, and no word of the mail itself.

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use rusqlite::Connection;

use super::bundle::{Gathered, Item, Kind};
use super::cite::Target;
use super::{daily, gather};
use crate::error::Result;
use crate::mail::store::{self, Today, Waits};

/// `None` where there is nothing to show: it is switched off, or no account may be read.
pub fn today(conn: &Connection, now: DateTime<Utc>) -> Result<Option<Today>> {
    if !daily::choices(conn)?.mail {
        return Ok(None);
    }
    let readable = store::readable(conn)?;
    if readable.addresses.is_empty() {
        return Ok(None);
    }
    store::today(conn, &readable, now).map(Some)
}

/// What the plan is told.
pub(super) fn section(conn: &Connection, now: DateTime<Utc>, zone: Tz) -> Result<Gathered> {
    let Some(today) = today(conn, now)? else {
        return Ok(Gathered {
            note: Some("The user hasn't let you see their mail for this, so say nothing of it"),
            ..Gathered::new(Kind::Mail, Vec::new())
        });
    };
    let items: Vec<Item> = (0u8..)
        .zip(&today.longest)
        .map(|(rank, mail)| {
            Item::new(rank, line(mail, zone)).about(Target::Mail { id: mail.id }, label(mail))
        })
        .collect();
    let note = if items.is_empty() {
        "No mail waits for the user's answer, as far as PM can tell"
    } else {
        "Of the mail that waits for the user's answer, what has waited longest. PM shows them these and how many \
         more there are beside your plan"
    };
    Ok(Gathered {
        note: Some(note),
        ..Gathered::new(Kind::Mail, items)
    })
}

/// Whether a mail the plan names is over.
pub(super) fn is_over(conn: &Connection, id: i64) -> Result<bool> {
    store::is_settled(conn, id)
}

fn who(mail: &Waits) -> &str {
    match mail.from.name.trim() {
        "" => &mail.from.address,
        name => name,
    }
}

/// What its link is called: its subject, or whom it is from.
fn label(mail: &Waits) -> String {
    gather::title(match mail.subject.trim() {
        "" => who(mail),
        subject => subject,
    })
}

fn line(mail: &Waits, zone: Tz) -> String {
    let day = DateTime::parse_from_rfc3339(&mail.since).map_or_else(
        |_| mail.since.clone(),
        |at| at.with_timezone(&zone).format("%A %Y-%m-%d").to_string(),
    );
    let (who, subject) = (gather::title(who(mail)), gather::title(&mail.subject));
    if subject.is_empty() {
        return format!("{who} has waited since {day} for an answer to a mail without a subject");
    }
    format!("{who} has waited since {day} for an answer to the mail \"{subject}\"")
}

#[cfg(test)]
#[path = "mail_today_tests.rs"]
mod tests;
