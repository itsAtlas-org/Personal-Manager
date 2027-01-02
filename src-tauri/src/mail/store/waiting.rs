// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who waits for whom: the lists "Waiting on you" and "Waiting on others" (#1496). The one place that works
//! them out, by plain rules on this computer and with no model.
//!
//! Only the last mail of a conversation counts, and only when it asks something: a question, or one of a few
//! ways to ask for an answer, in the sender's own words and not in what they quote. Then
//!
//! - it waits on **you** when somebody else wrote it, to you and not only with you in copy. Newsletters and
//!   what a machine sends wait for nobody.
//! - it waits on **others** when you wrote it to somebody else.
//!
//! "Not waiting" takes a conversation off both, until a newer mail comes in it.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{Recipients, Result, AWAY, UNREAD};
use crate::mail::sync::stamp;

/// What was asked longer ago isn't waited for any more.
const DAYS: i64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Waiting {
    You,
    Others,
}

/// The numbers beside the lists in the Mail tab.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Lists {
    pub you: usize,
    pub others: usize,
    /// Of the newsletters, the unread ones.
    pub newsletters: i64,
    pub tags: Vec<super::TagRow>,
    /// PM still asks which of the mail it has belongs together.
    pub coming: bool,
}

pub fn lists(conn: &Connection, now: DateTime<Utc>) -> Result<Lists> {
    let since = since(now);
    let waiting = waiting(conn, &since)?;
    let count = |list| waiting.iter().filter(|w| w.list == list).count();
    let (newsletters, coming) = conn.query_row(
        &format!(
            "SELECT (SELECT COUNT(*) FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
                      WHERE m.list_id IS NOT NULL AND f.role NOT IN {AWAY} AND {UNREAD}), \
                    EXISTS (SELECT 1 FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
                             WHERE m.thread IS NULL AND m.received_at >= ?1 AND f.role NOT IN {AWAY})"
        ),
        [&since],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Lists {
        you: count(Waiting::You),
        others: count(Waiting::Others),
        newsletters,
        tags: super::tags(conn)?,
        coming,
    })
}

/// The mails of one list: the last of each conversation in it.
pub(super) fn ids(conn: &Connection, list: Waiting, now: DateTime<Utc>) -> Result<Vec<i64>> {
    Ok(waiting(conn, &since(now))?
        .into_iter()
        .filter(|w| w.list == list)
        .map(|w| w.id)
        .collect())
}

/// A mail that waits for an answer, with everybody else it is with.
pub struct Unanswered {
    pub id: i64,
    pub waits: Waiting,
    /// Who asked, or who was asked: addresses, as the mail has them.
    pub with: Vec<String>,
    pub subject: String,
    pub at: String,
}

/// What both lists hold from `since` on, the newest first.
pub fn unanswered(conn: &Connection, since: DateTime<Utc>) -> Result<Vec<Unanswered>> {
    let mine = own_addresses(conn)?;
    let mut row = conn.prepare(
        "SELECT from_address, recipients, subject, received_at FROM mail_messages WHERE id = ?1",
    )?;
    let mut out = Vec::new();
    for Waiter {
        id, list: waits, ..
    } in waiting(conn, &stamp(since))?
    {
        let (from, recipients, subject, at): (String, String, String, String) =
            row.query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        let with = match waits {
            Waiting::You => vec![from],
            Waiting::Others => {
                let Recipients { to, cc } = serde_json::from_str(&recipients).unwrap_or_default();
                to.into_iter()
                    .chain(cc)
                    .map(|p| p.address)
                    .filter(|a| !mine.contains(&plain(a)) && !is_automatic(a))
                    .collect()
            }
        };
        out.push(Unanswered {
            id,
            waits,
            with,
            subject,
            at,
        });
    }
    out.sort_by(|a, b| (&b.at, b.id).cmp(&(&a.at, a.id)));
    Ok(out)
}

/// Say that nobody waits in this mail's conversation, or (`waiting`) take that back.
pub fn settle(conn: &Connection, id: i64, waiting: bool) -> Result<()> {
    let found: Option<(String, String)> = conn
        .query_row(
            "SELECT f.source_id, m.thread FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
              WHERE m.id = ?1 AND m.thread <> ''",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((source, thread)) = found else {
        return Ok(());
    };
    if waiting {
        conn.execute(
            "DELETE FROM mail_not_waiting WHERE source_id = ?1 AND thread = ?2",
            [source, thread],
        )?;
    } else {
        // Up to the mail they looked at: one that came meanwhile is a new one.
        conn.execute(
            "INSERT OR REPLACE INTO mail_not_waiting(source_id, thread, up_to) \
             SELECT ?1, ?2, received_at FROM mail_messages WHERE id = ?3",
            params![source, thread, id],
        )?;
    }
    Ok(())
}

pub(super) fn since(now: DateTime<Utc>) -> String {
    stamp(now - chrono::Duration::days(DAYS))
}

/// The last mail of a conversation.
struct Last {
    id: i64,
    at: String,
    from: String,
    recipients: String,
    list: bool,
    answered: bool,
    sent: bool,
}

/// A conversation in which somebody waits, by its last mail.
pub(super) struct Waiter {
    pub id: i64,
    pub list: Waiting,
    pub source: String,
    /// When that mail came or went.
    pub at: String,
}

pub(super) fn waiting(conn: &Connection, since: &str) -> Result<Vec<Waiter>> {
    let mut last: HashMap<(String, String), Last> = HashMap::new();
    let mut mine = own_addresses(conn)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT f.source_id, m.thread, m.id, m.received_at, m.from_address, m.recipients, \
                m.list_id IS NOT NULL, m.answered, \
                f.role = 'sent' OR EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders g \
                    ON g.id = l.folder_id WHERE l.message_id = m.id AND g.role = 'sent') \
           FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
          WHERE m.received_at >= ?1 AND m.thread <> '' AND f.role NOT IN {AWAY} \
          ORDER BY m.received_at, m.id"
    ))?;
    let rows = stmt.query_map([since], |r| {
        Ok((
            (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
            Last {
                id: r.get(2)?,
                at: r.get(3)?,
                from: r.get(4)?,
                recipients: r.get(5)?,
                list: r.get(6)?,
                answered: r.get(7)?,
                sent: r.get(8)?,
            },
        ))
    })?;
    for row in rows {
        let (thread, mail) = row?;
        if mail.sent {
            // Another address of theirs: they wrote from it.
            mine.insert(plain(&mail.from));
        }
        last.insert(thread, mail);
    }
    let settled: HashMap<(String, String), String> = conn
        .prepare("SELECT source_id, thread, up_to FROM mail_not_waiting")?
        .query_map([], |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let mut words =
        conn.prepare("SELECT subject, COALESCE(body, '') FROM mail_messages WHERE id = ?1")?;
    let mut out = Vec::new();
    for (thread, mail) in last {
        if mail.answered || settled.get(&thread).is_some_and(|up_to| *up_to >= mail.at) {
            continue;
        }
        let Recipients { to, cc } = serde_json::from_str(&mail.recipients).unwrap_or_default();
        let is_mine = |address: &str| mine.contains(&plain(address));
        let list = if mail.sent || is_mine(&mail.from) {
            let reaches = |p: &super::Party| !is_mine(&p.address) && !is_automatic(&p.address);
            to.iter().chain(&cc).any(reaches).then_some(Waiting::Others)
        } else {
            let personal = !mail.list && !is_automatic(&mail.from);
            (personal && to.iter().any(|p| is_mine(&p.address))).then_some(Waiting::You)
        };
        let Some(list) = list else { continue };
        let (subject, body): (String, String) =
            words.query_row([mail.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        if asks(&subject, &body) {
            out.push(Waiter {
                id: mail.id,
                list,
                source: thread.0,
                at: mail.at,
            });
        }
    }
    Ok(out)
}

/// The addresses mail comes to, of every account: a mail to one may be answered from another.
pub(super) fn own_addresses(conn: &Connection) -> Result<HashSet<String>> {
    Ok(super::accounts(conn)?
        .into_iter()
        .flat_map(|a| [plain(&a.owner), plain(&a.sign_in.address)])
        .collect())
}

/// An address without what may stand after a `+`.
pub(super) fn plain(address: &str) -> String {
    let address = address.trim().to_lowercase();
    match address.split_once('@') {
        Some((name, at)) => format!("{}@{at}", name.split('+').next().unwrap_or(name)),
        None => address,
    }
}

/// An address nobody reads, or that a program writes from.
pub(super) fn is_automatic(address: &str) -> bool {
    let name: String = address
        .split('@')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect::<String>()
        .to_lowercase();
    const PARTS: [&str; 6] = [
        "noreply",
        "donotreply",
        "notification",
        "mailerdaemon",
        "newsletter",
        "automated",
    ];
    const WHOLE: [&str; 5] = ["postmaster", "bounce", "bounces", "alerts", "alert"];
    PARTS.iter().any(|p| name.contains(p)) || WHOLE.contains(&name.as_str())
}

/// Whether a mail asks its reader for something.
fn asks(subject: &str, body: &str) -> bool {
    let subject = subject.trim();
    let answers = subject
        .split_once(':')
        .is_some_and(|(before, _)| before.chars().count() <= 4 && !before.contains(' '));
    // An answer carries the question of the first mail on.
    (!answers && has_question(subject)) || {
        let own = own_words(body);
        has_question(&own) || has_request(&own)
    }
}

/// What the sender wrote themselves: without what they quote, and what stands under it.
pub(super) fn own_words(body: &str) -> String {
    let lines: Vec<&str> = body.lines().map(str::trim).collect();
    let mut own = String::new();
    for (n, line) in lines.iter().enumerate() {
        if *line == "--" || is_quote_head(&lines[n..]) {
            break;
        }
        if !line.starts_with('>') {
            own.push_str(line);
            own.push('\n');
        }
    }
    own
}

/// The line over a quoted mail, which may be broken into up to three: "On 3 January 2026 at 10:15, Tom
/// <tom@pier4.example> wrote:" in any language, or the block of headers Outlook puts there.
fn is_quote_head(lines: &[&str]) -> bool {
    let line = lines[0];
    if line.is_empty() {
        return false;
    }
    let rule = line.chars().filter(|c| matches!(c, '_' | '-')).count();
    if line.starts_with("-----") || (rule > 20 && rule == line.chars().count()) {
        return true;
    }
    const FROM: [&str; 7] = ["From:", "Von:", "De:", "Da:", "Van:", "Fra:", "Fr\u{e5}n:"];
    if FROM.iter().any(|f| line.starts_with(f)) {
        return true;
    }
    // It goes on in the next line only where nothing ends: not after a sentence, and not over an empty line.
    let goes_on = |line: &&&str| !line.is_empty() && !line.ends_with(['.', '!', '?']);
    let most = 1 + lines[..lines.len().min(3) - 1]
        .iter()
        .take_while(goes_on)
        .count();
    (1..=most).any(|n| {
        let head = lines[..n].join(" ");
        let has_time = head.as_bytes().windows(4).any(|w| {
            w[0].is_ascii_digit() && w[1] == b':' && w[2..].iter().all(u8::is_ascii_digit)
        });
        head.len() < 300 && head.ends_with(':') && (has_time || head.contains('@'))
    })
}

/// A question mark at the end of a word. The ones in a web address don't ask.
fn has_question(words: &str) -> bool {
    words.split_whitespace().any(|w| {
        let w = w.trim_end_matches(|c: char| {
            matches!(
                c,
                ')' | ']' | '"' | '\'' | '\u{201d}' | '\u{2019}' | '!' | '.' | '*' | '_'
            )
        });
        w.ends_with(['?', '\u{ff1f}', '\u{61f}']) && !w.contains("://")
    })
}

/// To ask without a question mark, as people do in English.
fn has_request(words: &str) -> bool {
    const ASKS: [&str; 12] = [
        "let me know",
        "let us know",
        "get back to me",
        "get back to us",
        "can you ",
        "could you ",
        "would you ",
        "please send",
        "please confirm",
        "please reply",
        "please answer",
        "waiting for your",
    ];
    // What closes a mail that asks nothing.
    const POLITE: [&str; 3] = [
        "if you have any",
        "should you have any",
        "if there is anything",
    ];
    let words = words.to_lowercase().replace(['\n', '\t'], " ");
    words
        .split_inclusive(['.', '!'])
        .filter(|s| !POLITE.iter().any(|p| s.contains(p)))
        .any(|s| ASKS.iter().any(|a| s.contains(a)))
}

#[cfg(test)]
#[path = "waiting_tests.rs"]
mod tests;
