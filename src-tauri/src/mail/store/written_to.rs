// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Whom the person writes to (#1725), so that they can save somebody as a contact. Worked out of the mail they
//! sent, each time they ask for it, and kept nowhere: there is no list of these people to find, and a mail that
//! is gone at its provider is gone here with it. `commands/mail_people.rs` alone asks (INVARIANTS.md I-47).
//!
//! Only those a mail is addressed to, not the ones in copy. Spam, the bin and drafts don't count, and neither do
//! the person's own addresses and those nobody reads.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;

use super::waiting::{is_automatic, own_addresses, plain};
use super::{Result, AWAY};

/// Somebody the person wrote to. It has no `Debug`.
#[derive(Clone)]
pub struct WroteTo {
    /// As the newest mail that had a name called them, or nothing.
    pub name: String,
    pub address: String,
    pub mails: usize,
    /// When the newest of these mails was sent.
    pub last: String,
}

/// An address the person wrote to without meaning a person: to leave a mailing list, or the one a website
/// makes up for the answers to one thing.
fn is_no_person(address: &str) -> bool {
    let name = address.split('@').next().unwrap_or_default();
    is_automatic(address) || name.contains("unsubscribe") || name.starts_with("reply+")
}

/// Everybody the person wrote to, the most written to first.
pub fn everybody_written_to(conn: &Connection) -> Result<Vec<WroteTo>> {
    let own = own_addresses(conn)?;
    // `INDEXED BY`: the index has all of this, so the mails' texts are never read for it.
    let mut stmt = conn.prepare(&format!(
        "SELECT COALESCE(m.message_id, m.id), json_extract(p.value, '$.address'), \
                COALESCE(json_extract(p.value, '$.name'), ''), m.received_at \
           FROM mail_messages m INDEXED BY idx_mail_messages_with \
           JOIN mail_folders f ON f.id = m.folder_id \
           JOIN json_each(m.recipients, '$.to') p \
          WHERE (f.role = 'sent' \
                 OR m.id IN (SELECT l.message_id FROM mail_labels l \
                               JOIN mail_folders g ON g.id = l.folder_id WHERE g.role = 'sent')) \
            AND f.role NOT IN {AWAY} AND json_extract(p.value, '$.address') LIKE '%_@_%' \
          ORDER BY m.received_at, m.id"
    ))?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, rusqlite::types::Value>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    let mut found: HashMap<String, WroteTo> = HashMap::new();
    // One mail may be there twice, in two folders or sent between two of the person's accounts.
    let mut counted: HashSet<(String, String)> = HashSet::new();
    for row in rows {
        let (mail, address, name, at) = row?;
        let address = address.trim().to_lowercase();
        if own.contains(&plain(&address)) || is_no_person(&address) {
            continue;
        }
        if !counted.insert((format!("{mail:?}"), address.clone())) {
            continue;
        }
        let who = found.entry(address.clone()).or_insert_with(|| WroteTo {
            name: String::new(),
            address: address.clone(),
            mails: 0,
            last: String::new(),
        });
        who.mails += 1;
        who.last = at;
        // Some mail apps put the address where the name goes.
        let name = name.trim().trim_matches(['"', '\'']).trim();
        if !name.is_empty() && !name.contains('@') {
            who.name = name.to_string();
        }
    }
    let mut all: Vec<WroteTo> = found.into_values().collect();
    all.sort_by(|a, b| (b.mails, &b.last, &a.address).cmp(&(a.mails, &a.last, &b.address)));
    Ok(all)
}

#[cfg(test)]
#[path = "written_to_tests.rs"]
mod tests;
