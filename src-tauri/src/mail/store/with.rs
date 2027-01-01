// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail with somebody (#1506), by their addresses: what came from them, and what went to them or had them
//! in copy. A conversation is one entry, whoever else is in it, so one between three people is one entry for
//! each of them.
//!
//! Nothing is kept of it. It is read out of PM's copy of the mailboxes each time, so a mail that is gone at
//! its provider is gone here with it, and there is no line that leads nowhere. Spam, the bin and drafts are
//! left out, as they are from every list of PM's own. `commands/mail_people.rs` alone asks, for the person's
//! own eyes, and only while they have it switched on (INVARIANTS.md I-47).

use std::collections::HashSet;

use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection};
use serde::Serialize;

use super::{After, Result, AWAY};

/// Entries on one page.
pub const WITH_PAGE: usize = 10;
/// The most addresses of one person that are looked for.
const MOST: usize = 20;

/// A conversation with somebody. It has no `Debug`.
#[derive(Clone, Serialize)]
pub struct WithMail {
    /// The newest mail in it that is from them or to them, and when it came.
    pub id: i64,
    pub received_at: String,
    /// What that mail is about, as its mailbox has it now.
    pub subject: String,
    /// They wrote that one.
    pub from_them: bool,
    /// How many of its mails are from them or to them.
    pub mails: usize,
}

/// A page of them, the newest first.
#[derive(Clone, Default, Serialize)]
pub struct WithPage {
    pub entries: Vec<WithMail>,
    pub next: Option<After>,
}

/// The mail with whoever has these addresses. An address that is one of the person's own mailboxes isn't looked
/// for: all their mail has it.
pub fn with_somebody(
    conn: &Connection,
    addresses: &[String],
    after: Option<&After>,
) -> Result<WithPage> {
    let own: HashSet<String> = super::accounts(conn)?
        .into_iter()
        .map(|a| a.sign_in.address.trim().to_lowercase())
        .collect();
    let theirs: Vec<String> = addresses
        .iter()
        .map(|a| a.trim().to_lowercase())
        .filter(|a| a.contains('@') && !own.contains(a))
        .take(MOST)
        .collect();
    if theirs.is_empty() {
        return Ok(WithPage::default());
    }
    let from_them = format!(
        "lower(m.from_address) IN ({})",
        vec!["?"; theirs.len()].join(", ")
    );
    // The names are JSON that PM wrote (`Recipients`), so a name can't pass for an address in it.
    let to_them = vec!["instr(lower(m.recipients), ?)"; theirs.len()].join(" OR ");
    let mut with: Vec<Value> = Vec::new();
    let from = theirs.iter().cloned().map(Value::from);
    with.extend(from.clone().chain(from));
    with.extend(theirs.iter().map(|a| {
        Value::from(format!(
            "\"address\":{}",
            serde_json::Value::from(a.as_str())
        ))
    }));
    let after = after.map(|a| (a.received_at.clone(), a.id));
    let (day, id) = after.unzip();
    with.extend([day.clone().into(), day.into(), id.into()]);
    // `INDEXED BY`: all of this stands in the index, so the mails' texts are never read for it. SQLite takes
    // `m.id` and `{from_them}` from the row that `MAX` found.
    let mut entries = conn
        .prepare(&format!(
            "SELECT m.id, MAX(m.received_at) AS newest, {from_them}, \
                    COUNT(DISTINCT COALESCE(m.message_id, m.id)) \
               FROM mail_messages m INDEXED BY idx_mail_messages_with \
               JOIN mail_folders f ON f.id = m.folder_id \
              WHERE f.role NOT IN {AWAY} AND ({from_them} OR {to_them}) \
              GROUP BY f.source_id, COALESCE(NULLIF(m.thread, ''), m.message_id, m.id) \
             HAVING ? IS NULL OR (MAX(m.received_at), m.id) < (?, ?) \
              ORDER BY newest DESC, m.id DESC LIMIT {}",
            WITH_PAGE + 1
        ))?
        .query_map(params_from_iter(with), |r| {
            Ok(WithMail {
                id: r.get(0)?,
                received_at: r.get(1)?,
                subject: String::new(),
                from_them: r.get(2)?,
                mails: r.get::<_, i64>(3)? as usize,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let more = entries.len() > WITH_PAGE;
    entries.truncate(WITH_PAGE);
    let mut subject = conn.prepare("SELECT subject FROM mail_messages WHERE id = ?1")?;
    for entry in &mut entries {
        entry.subject = subject.query_row([entry.id], |r| r.get(0))?;
    }
    let next = entries.last().filter(|_| more).map(|e| After {
        received_at: e.received_at.clone(),
        id: e.id,
    });
    Ok(WithPage { entries, next })
}

#[cfg(test)]
#[path = "with_tests.rs"]
mod tests;
