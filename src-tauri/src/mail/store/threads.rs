// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Which mails belong to one conversation: `mail_messages.thread`, a word that all mails of one conversation
//! of an account share.
//!
//! Gmail and Outlook have a name for each conversation, and PM takes that. iCloud has none, so PM goes by
//! what mail programs write into a mail's headers: the ids of the mails before it. They come in any order,
//! the newest first as a rule, so a mail that names two conversations PM knew apart makes them one.
//!
//! `NULL` is a mail PM hasn't asked about, from before it kept this. An empty word is a mail that belongs to
//! no conversation PM could name.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};

use super::{Result, AWAY};
use crate::mail::text::{Party, Talk};

/// The mails of the folder's account. The `+` leaves the search to the indexes on the ids.
const OF_ACCOUNT: &str = "+folder_id IN (SELECT a.id FROM mail_folders a JOIN mail_folders b \
     ON b.source_id = a.source_id WHERE b.id = ?1)";

/// The conversation of a mail that is about to stand in `folder`. `None` when nobody said.
pub(super) fn thread_of(
    conn: &Connection,
    folder: i64,
    message_id: Option<&str>,
    talk: &Talk,
) -> Result<Option<String>> {
    match talk {
        Talk::Unknown => Ok(None),
        Talk::Named(name) => Ok(Some(name.clone())),
        Talk::After(before) => place(conn, folder, message_id, before).map(Some),
    }
}

/// By the ids of the mails before it, the oldest first, and its own.
fn place(
    conn: &Connection,
    folder: i64,
    message_id: Option<&str>,
    before: &[String],
) -> Result<String> {
    let ids: Vec<&str> = before
        .iter()
        .map(String::as_str)
        .chain(message_id)
        .collect();
    let Some(first) = ids.first() else {
        return Ok(String::new());
    };
    // The conversations PM knows any of them by: of the mail itself, or of one that only named it.
    let mut known: Vec<String> = Vec::new();
    let mut find = conn.prepare_cached(&format!(
        "SELECT thread FROM mail_messages WHERE message_id = ?2 AND thread <> '' AND {OF_ACCOUNT} \
         UNION SELECT thread FROM mail_messages WHERE thread = ?2 AND thread <> '' AND {OF_ACCOUNT}"
    ))?;
    for id in &ids {
        for thread in find.query_map(params![folder, id], |r| r.get::<_, String>(0))? {
            let thread = thread?;
            if !known.contains(&thread) {
                known.push(thread);
            }
        }
    }
    // Named after the oldest mail there is a word of, so that one which comes later and names only that one
    // finds the others.
    let thread: String = match find
        .query_map(params![folder, first], |r| r.get(0))?
        .next()
        .transpose()?
    {
        Some(thread) => thread,
        None => first.to_string(),
    };
    for other in known.iter().filter(|k| **k != thread) {
        conn.execute(
            &format!(
                "UPDATE mail_messages SET thread = ?2 \
                  WHERE thread = ?3 AND thread <> '' AND {OF_ACCOUNT}"
            ),
            params![folder, thread, other],
        )?;
        // What the person said of either holds for the mail they said it of.
        conn.execute(
            "UPDATE OR REPLACE mail_not_waiting SET thread = ?2 WHERE thread = ?3 \
                AND source_id = (SELECT source_id FROM mail_folders WHERE id = ?1)",
            params![folder, thread, other],
        )?;
    }
    Ok(thread)
}

/// The newest mails of a folder whose conversation PM hasn't asked about, by their numbers.
pub fn threads_owed(conn: &Connection, folder: i64, limit: usize) -> Result<Vec<u32>> {
    Ok(conn
        .prepare(
            "SELECT uid FROM mail_messages WHERE folder_id = ?1 AND thread IS NULL \
              ORDER BY received_at DESC, id DESC LIMIT ?2",
        )?
        .query_map(params![folder, limit as i64], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?)
}

/// What the server said of `asked`: the ids before each. One it said nothing of isn't asked for again.
pub fn put_threads(
    conn: &Connection,
    folder: i64,
    asked: &[u32],
    said: &HashMap<u32, Vec<String>>,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for uid in asked {
        let row: Option<(i64, Option<String>)> = tx
            .query_row(
                "SELECT id, message_id FROM mail_messages \
                  WHERE folder_id = ?1 AND uid = ?2 AND thread IS NULL",
                params![folder, uid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, message_id)) = row {
            let thread = match said.get(uid) {
                Some(before) => place(&tx, folder, message_id.as_deref(), before)?,
                None => String::new(),
            };
            put(&tx, id, &thread)?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// A mail of a conversation, as far as its sender wrote it.
#[derive(Clone)]
pub struct Said {
    pub from: Party,
    pub at: String,
    pub text: String,
}

/// The conversation of a mail up to it, the oldest first, at most `most` of them and without what each quotes
/// of the others. It ends with the mail itself.
pub fn conversation(conn: &Connection, mail: i64, most: usize) -> Result<Vec<Said>> {
    let mut out: Vec<Said> = conn
        .prepare(&format!(
            "SELECT m.from_name, m.from_address, m.received_at, COALESCE(m.body, '') \
               FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
               JOIN mail_messages this ON this.id = ?1 JOIN mail_folders g ON g.id = this.folder_id \
              WHERE m.id = this.id \
                 OR (this.thread <> '' AND m.thread = this.thread AND f.source_id = g.source_id \
                     AND f.role NOT IN {AWAY} AND m.received_at <= this.received_at \
                     AND m.message_id IS NOT this.message_id) \
              ORDER BY m.id = this.id DESC, m.received_at DESC, m.id DESC LIMIT ?2"
        ))?
        .query_map(params![mail, most as i64], |r| {
            Ok(Said {
                from: Party {
                    name: r.get(0)?,
                    address: r.get(1)?,
                },
                at: r.get(2)?,
                text: super::waiting::own_words(&r.get::<_, String>(3)?),
            })
        })?
        .collect::<std::result::Result<_, _>>()?;
    out.reverse();
    Ok(out)
}

/// Somebody who wrote to the person, with the newest of their mails.
pub struct Writer {
    pub party: Party,
    pub newest: i64,
}

/// Who wrote to the person since `since`, the latest first. No mailing lists.
pub fn writers(conn: &Connection, since: &str) -> Result<Vec<Writer>> {
    // SQLite takes the other columns from the row that `MAX` found.
    Ok(conn
        .prepare(&format!(
            "SELECT m.from_name, m.from_address, m.id, MAX(m.received_at) AS at \
               FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
              WHERE f.role NOT IN {AWAY} AND f.role <> 'sent' AND m.received_at >= ?1 \
                AND m.from_address <> '' AND m.list_id IS NULL \
              GROUP BY lower(m.from_address) ORDER BY at DESC"
        ))?
        .query_map([since], |r| {
            Ok(Writer {
                party: Party {
                    name: r.get(0)?,
                    address: r.get(1)?,
                },
                newest: r.get(2)?,
            })
        })?
        .collect::<std::result::Result<_, _>>()?)
}

/// The provider's ids of an account's mails whose conversation PM hasn't asked about.
pub fn unnamed(conn: &Connection, source_id: &str) -> Result<HashSet<String>> {
    Ok(conn
        .prepare(&format!(
            "SELECT m.remote_id FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
              WHERE f.source_id = ?1 AND f.role NOT IN {AWAY} \
                AND m.thread IS NULL AND m.remote_id IS NOT NULL"
        ))?
        .query_map([source_id], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?)
}

/// Give the mails `asked` names the conversation the provider says each is in.
pub fn name_threads(
    conn: &Connection,
    source_id: &str,
    asked: &HashSet<String>,
    said: &HashMap<String, String>,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let rows: Vec<(i64, String)> = tx
        .prepare(
            "SELECT m.id, m.remote_id FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
              WHERE f.source_id = ?1 AND m.thread IS NULL AND m.remote_id IS NOT NULL",
        )?
        .query_map([source_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    for (id, remote_id) in rows.iter().filter(|(_, remote)| asked.contains(remote)) {
        put(&tx, *id, said.get(remote_id).map_or("", String::as_str))?;
    }
    tx.commit()?;
    Ok(())
}

/// These mails are from before PM asked whether one can be unsubscribed from, too: its links tell.
fn put(conn: &Connection, id: i64, thread: &str) -> Result<()> {
    conn.prepare_cached(
        "UPDATE mail_messages SET thread = ?2, list_id = COALESCE(list_id, \
             CASE WHEN links LIKE '%unsubscribe%' AND subject NOT LIKE 're:%' \
                   AND subject NOT LIKE 'fw:%' AND subject NOT LIKE 'fwd:%' \
                  THEN NULLIF(from_address, '') END) \
          WHERE id = ?1",
    )?
    .execute(params![id, thread])?;
    Ok(())
}

#[cfg(test)]
#[path = "threads_tests.rs"]
mod tests;
