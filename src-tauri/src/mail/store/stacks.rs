// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A list with the mails of one conversation in one row, for a person who wants it so. The newest mail of a
//! conversation stands for all of them, and carries the others that the same list has. What belongs together
//! is [`threads`](super::threads)' word.

use std::collections::{HashMap, HashSet};

use rusqlite::{params_from_iter, types::Value, Connection};

use super::{mail_row, After, MailRow, Page, Result, AWAY, FROM, PAGE, ROW};

/// How many mails are looked at in one go for the conversations of a page.
const LOOKED_AT: usize = 4 * PAGE;
/// The most mails one row stands for. The rest of a longer conversation gets a row once these are gone.
const IN_ONE: usize = 100;

/// Holds the mails of the conversations named inside, whatever else is asked of them: from the index of
/// conversations to the mails, as a conversation is short and a list is long.
const OF_THREADS: &str =
    "FROM (SELECT id AS i FROM mail_messages WHERE thread <> '' AND thread IN ({})) t \
     CROSS JOIN mail_messages m ON m.id = t.i JOIN mail_folders f ON f.id = m.folder_id";

/// A conversation: its account and its name there.
type Talk = (String, String);

/// A page of the list that `which` (with its values) says, one row a conversation.
pub(super) fn page(
    conn: &Connection,
    which: &str,
    with: &[Value],
    after: Option<&After>,
) -> Result<Page> {
    let mut heads: Vec<Vec<i64>> = Vec::new();
    let mut from = after.cloned();
    let mut last = None;
    loop {
        let seen = look(conn, which, with, from.as_ref())?;
        let more = seen.len() == LOOKED_AT;
        from = seen.last().map(|(id, _, at)| After {
            received_at: at.clone(),
            id: *id,
        });
        let mut together = members(conn, which, with, &seen)?;
        for (id, talk, received_at) in seen {
            let stack = match talk {
                None => vec![id],
                // One whose newest mail is somewhere above has its row already.
                Some(talk) if together.get(&talk).and_then(|t| t.first()) != Some(&id) => continue,
                Some(talk) => together.remove(&talk).unwrap_or_default(),
            };
            if heads.len() == PAGE {
                return Ok(Page {
                    rows: rows(conn, heads)?,
                    next: last,
                });
            }
            last = Some(After { received_at, id });
            heads.push(stack);
        }
        if !more {
            return Ok(Page {
                rows: rows(conn, heads)?,
                next: None,
            });
        }
    }
}

/// The next mails of the list, with the conversation of each that has one, and when it came.
fn look(
    conn: &Connection,
    which: &str,
    with: &[Value],
    after: Option<&After>,
) -> Result<Vec<(i64, Option<Talk>, String)>> {
    let mut sql = format!(
        "SELECT m.id, f.source_id, COALESCE(m.thread, ''), m.received_at {FROM} WHERE {which}"
    );
    let mut with = with.to_vec();
    if let Some(after) = after {
        sql.push_str(" AND (m.received_at, m.id) < (?, ?)");
        with.push(after.received_at.clone().into());
        with.push(after.id.into());
    }
    sql.push_str(&format!(
        " ORDER BY m.received_at DESC, m.id DESC LIMIT {LOOKED_AT}"
    ));
    Ok(conn
        .prepare(&sql)?
        .query_map(params_from_iter(with), |r| {
            let thread: String = r.get(2)?;
            let talk = match thread.is_empty() {
                true => None,
                false => Some((r.get(1)?, thread)),
            };
            Ok((r.get(0)?, talk, r.get(3)?))
        })?
        .collect::<std::result::Result<_, _>>()?)
}

/// Everything the list has of the conversations of `seen`, the newest first.
fn members(
    conn: &Connection,
    which: &str,
    with: &[Value],
    seen: &[(i64, Option<Talk>, String)],
) -> Result<HashMap<Talk, Vec<i64>>> {
    let names: HashSet<&str> = seen
        .iter()
        .filter_map(|(_, talk, _)| talk.as_ref())
        .map(|(_, thread)| thread.as_str())
        .collect();
    let mut out: HashMap<Talk, Vec<i64>> = HashMap::new();
    if names.is_empty() {
        return Ok(out);
    }
    let marks = vec!["?"; names.len()].join(", ");
    let sql = format!(
        "SELECT m.id, f.source_id, m.thread {} WHERE {which} ORDER BY m.received_at DESC, m.id DESC",
        OF_THREADS.replace("{}", &marks)
    );
    let values = names
        .into_iter()
        .map(|n| Value::from(n.to_string()))
        .chain(with.iter().cloned());
    let mut stmt = conn.prepare(&sql)?;
    let found = stmt.query_map(params_from_iter(values), |r| {
        Ok((r.get::<_, i64>(0)?, (r.get(1)?, r.get(2)?)))
    })?;
    for one in found {
        let (id, talk) = one?;
        let stack = out.entry(talk).or_default();
        if stack.len() < IN_ONE {
            stack.push(id);
        }
    }
    Ok(out)
}

/// The first mail of each stack, with the others in it.
fn rows(conn: &Connection, stacks: Vec<Vec<i64>>) -> Result<Vec<MailRow>> {
    let mut read = read(conn, stacks.iter().flatten())?;
    Ok(stacks
        .into_iter()
        .filter_map(|stack| {
            let mut mails = stack.iter().filter_map(|id| read.remove(id));
            let mut head = mails.next()?;
            head.rest = mails.collect();
            Some(head)
        })
        .collect())
}

fn read<'i>(
    conn: &Connection,
    ids: impl Iterator<Item = &'i i64>,
) -> Result<HashMap<i64, MailRow>> {
    let ids: Vec<String> = ids.map(i64::to_string).collect();
    Ok(conn
        .prepare(&format!("{} WHERE m.id IN ({})", *ROW, ids.join(", ")))?
        .query_map([], |r| mail_row(r).map(|row| (row.id, row)))?
        .collect::<std::result::Result<_, _>>()?)
}

/// All of a mail's conversation, the oldest first, what the person sent among it. Nothing for a mail that is
/// alone. A mail that lies in two folders is there once.
pub fn talk(conn: &Connection, id: i64) -> Result<Vec<MailRow>> {
    let found: Vec<(i64, Option<String>)> = conn
        .prepare(&format!(
            "SELECT m.id, m.message_id FROM mail_messages this \
               JOIN mail_folders g ON g.id = this.folder_id \
               JOIN mail_messages m ON m.thread = this.thread AND m.thread <> '' \
               JOIN mail_folders f ON f.id = m.folder_id AND f.source_id = g.source_id \
              WHERE this.id = ?1 AND this.thread <> '' AND (f.role NOT IN {AWAY} OR m.id = this.id) \
              ORDER BY m.id = this.id DESC, m.received_at DESC, m.id DESC LIMIT {IN_ONE}"
        ))?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let mut named = HashSet::new();
    let ids: Vec<i64> = found
        .into_iter()
        .filter(|(_, message_id)| message_id.clone().is_none_or(|m| named.insert(m)))
        .map(|(id, _)| id)
        .collect();
    if ids.len() < 2 {
        return Ok(Vec::new());
    }
    let mut out: Vec<MailRow> = read(conn, ids.iter())?.into_values().collect();
    out.sort_by(|a, b| (&a.received_at, a.id).cmp(&(&b.received_at, b.id)));
    Ok(out)
}

#[cfg(test)]
#[path = "stacks_tests.rs"]
mod tests;
