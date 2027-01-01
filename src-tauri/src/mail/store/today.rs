// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The mail of a morning (#1709): how many conversations have something new, how many wait, and which have waited
//! longest. By the rules of the Mail tab's own lists (`waiting.rs`), on this computer and with no model, and
//! only of the accounts it is given. Its tests are `assistant/mail_today_tests.rs`, where it is asked from.

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::Serialize;

use super::waiting::{since, waiting, Waiting};
use super::{Readable, Result, AWAY, UNREAD};
use crate::mail::sync::stamp;
use crate::mail::text::Party;

/// What came longer ago than this isn't new.
const NEW_HOURS: i64 = 24;
/// The most that are named.
const LONGEST: usize = 3;

/// It has no `Debug`: what it holds is other people's words.
#[derive(Serialize)]
pub struct Today {
    /// Conversations with an unread mail that came to an inbox in the last day.
    pub new: usize,
    /// Conversations that wait for the person's answer.
    pub you: usize,
    /// Conversations in which the person waits for somebody else's.
    pub others: usize,
    /// Of those that wait for the person, the ones that have waited longest, the longest first.
    pub longest: Vec<Waits>,
}

/// A mail that waits for the person's answer.
#[derive(Serialize)]
pub struct Waits {
    pub id: i64,
    pub from: Party,
    pub subject: String,
    /// When it came.
    pub since: String,
}

pub fn today(conn: &Connection, readable: &Readable, now: DateTime<Utc>) -> Result<Today> {
    let mut waiting = waiting(conn, &since(now))?;
    waiting.retain(|w| readable.sources.contains(&w.source));
    let count = |list| waiting.iter().filter(|w| w.list == list).count();
    let (you, others) = (count(Waiting::You), count(Waiting::Others));
    waiting.retain(|w| w.list == Waiting::You);
    waiting.sort_by(|a, b| (&a.at, a.id).cmp(&(&b.at, b.id)));
    waiting.truncate(LONGEST);
    let mut words =
        conn.prepare("SELECT from_name, from_address, subject FROM mail_messages WHERE id = ?1")?;
    let longest = waiting
        .into_iter()
        .map(|w| {
            words.query_row([w.id], |r| {
                Ok(Waits {
                    id: w.id,
                    from: Party {
                        name: r.get(0)?,
                        address: r.get(1)?,
                    },
                    subject: r.get(2)?,
                    since: w.at,
                })
            })
        })
        .collect::<std::result::Result<_, _>>()?;
    Ok(Today {
        new: how_many_new(conn, readable, now)?,
        you,
        others,
        longest,
    })
}

fn how_many_new(conn: &Connection, readable: &Readable, now: DateTime<Utc>) -> Result<usize> {
    if readable.sources.is_empty() {
        return Ok(0);
    }
    let slots = vec!["?"; readable.sources.len()].join(", ");
    let mut with = vec![stamp(now - Duration::hours(NEW_HOURS))];
    with.extend(readable.sources.iter().cloned());
    // A mail that PM hasn't asked about yet is a conversation of its own.
    let new: i64 = conn.query_row(
        &format!(
            "SELECT count(*) FROM (SELECT DISTINCT f.source_id, COALESCE(NULLIF(m.thread, ''), m.id) \
               FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
              WHERE m.received_at >= ? AND f.source_id IN ({slots}) AND f.role NOT IN {AWAY} AND {UNREAD} \
                AND (f.role = 'inbox' OR EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders g \
                     ON g.id = l.folder_id WHERE l.message_id = m.id AND g.role = 'inbox')))"
        ),
        params_from_iter(&with),
        |r| r.get(0),
    )?;
    Ok(usize::try_from(new).unwrap_or(0))
}

/// Whether nobody waits for an answer to this mail any more: it was answered, a newer one came in its
/// conversation, the person said so, or it is gone.
pub fn is_settled(conn: &Connection, id: i64) -> Result<bool> {
    let settled: Option<bool> = conn
        .query_row(
            &format!(
                "SELECT m.answered OR f.role IN {AWAY} \
                     OR EXISTS (SELECT 1 FROM mail_not_waiting n WHERE n.source_id = f.source_id \
                                 AND n.thread = m.thread AND n.up_to >= m.received_at) \
                     OR (m.thread <> '' AND EXISTS (SELECT 1 FROM mail_messages o \
                                 JOIN mail_folders g ON g.id = o.folder_id \
                                WHERE o.thread = m.thread AND g.source_id = f.source_id \
                                  AND g.role NOT IN {AWAY} AND o.received_at > m.received_at)) \
                   FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id WHERE m.id = ?1"
            ),
            [id],
            |r| r.get::<_, Option<bool>>(0).map(|s| s.unwrap_or(false)),
        )
        .optional()?;
    Ok(settled.unwrap_or(true))
}
