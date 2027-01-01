// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! When there was last a mail between the person and somebody (#1689): the moment, and nothing else of any
//! mail. A mail to them counts, and one from them that came to the person and not through a mailing list. Drafts,
//! Spam and the bin don't.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection};

use super::{json, Readable, Result, AWAY};

/// For each of these addresses, in small letters, when the newest such mail was there. With `only`, out of
/// the accounts the assistant may read and no other.
pub fn last_with(
    conn: &Connection,
    addresses: &[&str],
    only: Option<&Readable>,
) -> Result<HashMap<String, String>> {
    let mut out: HashMap<String, String> = HashMap::new();
    if addresses.is_empty() {
        return Ok(out);
    }
    // All of the person's mail has their own address, so somebody who shares it isn't told by it.
    let own: HashSet<String> = super::accounts(conn)?
        .into_iter()
        .map(|a| a.sign_in.address.trim().to_lowercase())
        .collect();
    let wanted: Vec<String> = addresses
        .iter()
        .map(|a| a.trim().to_lowercase())
        .filter(|a| !own.contains(a))
        .collect();
    let of = match only {
        Some(_) => "AND f.source_id IN (SELECT value FROM json_each(?2))",
        None => "AND ?2 IS NULL",
    };
    let only = only.map(|r| json(&r.sources)).transpose()?;
    // `INDEXED BY`: the index has all this needs of most mails, so their texts are never read for it. Only
    // where one is from them is its row asked whether it came through a list.
    let from_them = format!(
        "SELECT lower(m.from_address) AS who, MAX(m.received_at) \
           FROM mail_messages m INDEXED BY idx_mail_messages_with \
           JOIN mail_folders f ON f.id = m.folder_id \
          WHERE lower(m.from_address) IN (SELECT value FROM json_each(?1)) \
            AND m.list_id IS NULL AND f.role NOT IN {AWAY} {of} GROUP BY who"
    );
    let to_them = format!(
        "SELECT lower(json_extract(p.value, '$.address')) AS who, MAX(m.received_at) \
           FROM mail_messages m INDEXED BY idx_mail_messages_with \
           JOIN mail_folders f ON f.id = m.folder_id \
           JOIN json_each(m.recipients, '$.to') p \
          WHERE (m.folder_id IN (SELECT id FROM mail_folders WHERE role = 'sent') \
                 OR m.id IN (SELECT l.message_id FROM mail_labels l \
                               JOIN mail_folders g ON g.id = l.folder_id WHERE g.role = 'sent')) \
            AND f.role NOT IN {AWAY} {of} \
            AND lower(json_extract(p.value, '$.address')) IN (SELECT value FROM json_each(?1)) GROUP BY who"
    );
    let wanted = json(&wanted)?;
    for sql in [from_them, to_them] {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![wanted, only], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (who, at) = row?;
            let newest = out.entry(who).or_default();
            if *newest < at {
                *newest = at;
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
#[path = "last_with_tests.rs"]
mod tests;
