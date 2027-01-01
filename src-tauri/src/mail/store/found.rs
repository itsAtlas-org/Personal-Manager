// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What a question may be answered from (#1499): the mail of the accounts the person lets the assistant read,
//! and of no other. Spam, the bin and drafts are left out, as they are from every list of PM's own. Which of it
//! fits a question is for `assistant/mail_found.rs` to say, the one place that asks here.

use std::collections::HashSet;

use chrono::{DateTime, Utc};
use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection};

use super::{Recipients, Result, Waiting, AWAY, UNREAD};
use crate::mail::sync::stamp;
use crate::mail::text::Party;

/// Which accounts may be read.
pub struct Readable {
    pub(super) sources: Vec<String>,
    pub addresses: Vec<String>,
    /// How many there are that may not.
    pub kept: usize,
}

pub fn readable(conn: &Connection) -> Result<Readable> {
    let accounts = super::accounts(conn)?;
    let all = accounts.len();
    let (sources, addresses): (Vec<_>, Vec<_>) = accounts
        .into_iter()
        .filter(|a| a.sign_in.assistant == Some(true))
        .map(|a| (a.source_id, a.sign_in.address))
        .unzip();
    Ok(Readable {
        kept: all - sources.len(),
        sources,
        addresses,
    })
}

/// Every account, for a phone's Focus, where PM counts by itself and asks no model.
#[cfg(any(mobile, test))]
pub fn every(conn: &Connection) -> Result<Readable> {
    let (sources, addresses) = super::accounts(conn)?
        .into_iter()
        .map(|a| (a.source_id, a.sign_in.address))
        .unzip();
    Ok(Readable {
        sources,
        addresses,
        kept: 0,
    })
}

/// What is looked for. With no words any mail will do.
#[derive(Default)]
pub struct Sought {
    /// One of them is somewhere in the mail. Folded words, letters and digits alone.
    pub words: Vec<String>,
    /// From this moment on, and before that one.
    pub span: Option<(DateTime<Utc>, DateTime<Utc>)>,
    /// Only what is unread in an inbox.
    pub unread: bool,
    pub waiting: Option<Waiting>,
}

/// A mail that was found, with what its sender wrote themselves. It has no `Debug`.
pub struct Found {
    pub id: i64,
    /// The person's own address it came to or went from.
    pub account: String,
    pub from: Party,
    pub to: Vec<Party>,
    /// The person wrote it.
    pub sent: bool,
    pub subject: String,
    pub received_at: String,
    pub unread: bool,
    pub text: String,
}

/// The newest that are looked at for one question.
const MOST: usize = 400;

/// The newest first, and how many there are in all.
pub fn look_through(
    conn: &Connection,
    readable: &Readable,
    sought: &Sought,
    now: DateTime<Utc>,
) -> Result<(Vec<Found>, usize)> {
    if readable.sources.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let slots = vec!["?"; readable.sources.len()].join(", ");
    let mut wanted = format!("f.source_id IN ({slots}) AND f.role NOT IN {AWAY}");
    let mut with: Vec<Value> = readable.sources.iter().cloned().map(Value::from).collect();
    let in_one = |role: &str| {
        format!(
            "(f.role = '{role}' OR EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders g \
                ON g.id = l.folder_id WHERE l.message_id = m.id AND g.role = '{role}'))"
        )
    };
    let sent = in_one("sent");
    if sought.unread {
        wanted.push_str(&format!(" AND {UNREAD} AND {}", in_one("inbox")));
    }
    if let Some((from, until)) = &sought.span {
        wanted.push_str(" AND m.received_at >= ? AND m.received_at < ?");
        with.extend([stamp(*from).into(), stamp(*until).into()]);
    }
    if let Some(list) = sought.waiting {
        let ids: Vec<String> = super::ids(conn, list, now)?
            .iter()
            .map(i64::to_string)
            .collect();
        wanted.push_str(&format!(" AND m.id IN ({})", ids.join(", ")));
    }
    if !sought.words.is_empty() {
        let one = "m.subject LIKE ? OR m.from_name LIKE ? OR m.from_address LIKE ? \
                   OR m.recipients LIKE ? OR m.body LIKE ?";
        wanted.push_str(&format!(
            " AND ({})",
            vec![one; sought.words.len()].join(" OR ")
        ));
        for word in &sought.words {
            let word: String = word
                .chars()
                .filter(|c| crate::lang::is_word_char(*c))
                .collect();
            with.extend(std::iter::repeat_n(Value::from(format!("%{word}%")), 5));
        }
    }
    let from = "FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id";
    let all: i64 = conn.query_row(
        &format!("SELECT count(*) {from} WHERE {wanted}"),
        params_from_iter(&with),
        |r| r.get(0),
    )?;
    let rows = conn
        .prepare(&format!(
            "SELECT m.id, f.source_id, m.from_name, m.from_address, m.recipients, {sent}, m.subject, \
                    m.received_at, {UNREAD}, COALESCE(m.body, m.snippet, ''), m.message_id \
               {from} WHERE {wanted} ORDER BY m.received_at DESC, m.id DESC LIMIT {MOST}"
        ))?
        .query_map(params_from_iter(&with), |r| {
            let source: String = r.get(1)?;
            let at = readable.sources.iter().position(|s| *s == source);
            let Recipients { to, cc } =
                serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default();
            Ok((
                r.get::<_, Option<String>>(10)?,
                Found {
                    id: r.get(0)?,
                    account: at.map_or_else(String::new, |at| readable.addresses[at].clone()),
                    from: Party {
                        name: r.get(2)?,
                        address: r.get(3)?,
                    },
                    to: to.into_iter().chain(cc).collect(),
                    sent: r.get(5)?,
                    subject: r.get(6)?,
                    received_at: r.get(7)?,
                    unread: r.get(8)?,
                    text: super::waiting::own_words(&r.get::<_, String>(9)?),
                },
            ))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    // One mail can lie in two folders of an iCloud account.
    let read = rows.len();
    let mut seen = HashSet::new();
    let found: Vec<Found> = rows
        .into_iter()
        .filter(|(id, mail)| {
            id.as_ref()
                .is_none_or(|id| seen.insert((mail.account.clone(), id.clone())))
        })
        .map(|(_, mail)| mail)
        .collect();
    let twice = read - found.len();
    Ok((
        found,
        usize::try_from(all).unwrap_or(0).saturating_sub(twice),
    ))
}

/// PM's own id of a mail, by the one Gmail has for it in that account.
pub fn held(conn: &Connection, account: &str, gmail_id: &str) -> Result<Option<i64>> {
    use rusqlite::OptionalExtension;
    Ok(conn
        .query_row(
            "SELECT m.id FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
               JOIN connector_sources s ON s.id = f.source_id \
              WHERE m.remote_id = ?1 AND s.provider = 'google' AND lower(s.account_email) = lower(?2)",
            [gmail_id, account],
            |r| r.get(0),
        )
        .optional()?)
}

/// What the sender of a mail wrote themselves, for one that isn't here.
pub fn senders_words(text: &str) -> String {
    super::waiting::own_words(text)
}

/// How many mails the accounts that may be read have here.
pub fn how_many_readable(conn: &Connection, readable: &Readable) -> Result<i64> {
    let mut all = 0;
    for source in &readable.sources {
        all += conn.query_row(
            &format!(
                "SELECT count(*) FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
                  WHERE f.source_id = ?1 AND f.role NOT IN {AWAY}"
            ),
            [source],
            |r| r.get::<_, i64>(0),
        )?;
    }
    Ok(all)
}

#[cfg(test)]
#[path = "found_tests.rs"]
mod tests;
