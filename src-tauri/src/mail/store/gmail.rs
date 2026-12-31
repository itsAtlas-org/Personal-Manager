// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Gmail's half of the store: the same two tables, and which labels each mail wears.
//!
//! A Gmail mail stands once, in its account's `All mail` folder (`folder_id`), under Gmail's own id
//! (`remote_id`). Its labels, Inbox and Sent among them, are rows of `mail_labels` that point at the
//! account's other folders. So a folder's id means the same for every account: `list` looks in both.
//!
//! Spam, deleted mail and drafts ([`AWAY`]) stand in those folders instead, and wear no labels in PM: so
//! whatever asks for a label's mail, the inbox's or all of it doesn't meet them. One that comes back out is
//! asked for again, with its labels.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};

use super::{insert, json, NewMessage, Result, Role};
use crate::mail::gmail::sync::Standing;
use crate::mail::gmail::{Event, Label};
use crate::mail::shape::{MailFile, Shape, TextPart};
use crate::mail::text::{clean_line, snippet, Head, Text};

/// The `path` of the folder that holds all of an account's mail. No label's id is empty.
const HOME: &str = "";
/// Gmail's labels for mail that is out of the way. A deleted spam mail is in the bin.
const AWAY: [&str; 3] = ["TRASH", "SPAM", "DRAFT"];

/// The account's labels as PM keeps them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Labels {
    /// The folder every mail stands in.
    pub home: i64,
    /// The other folders, by the label's id at Gmail.
    folders: HashMap<String, i64>,
}

impl Labels {
    pub fn has(&self, id: &str) -> bool {
        self.folders.contains_key(id)
    }

    pub fn ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.folders.keys().cloned().collect();
        ids.sort();
        ids
    }

    fn folder(&self, id: &str) -> Option<i64> {
        self.folders.get(id).copied()
    }

    /// The label that keeps a mail out of the way, where that is its folder.
    fn away(&self, folder: i64) -> Option<&'static str> {
        AWAY.into_iter().find(|l| self.folder(l) == Some(folder))
    }

    /// The folders mail stands in, for a query.
    fn places(&self) -> String {
        let away = AWAY.iter().filter_map(|l| self.folder(l));
        let ids: Vec<String> = away.chain([self.home]).map(|id| id.to_string()).collect();
        ids.join(", ")
    }
}

/// What PM calls a label, and what it is for. `None` for the ones that are marks (unread, starred), and
/// those Gmail puts on by itself.
fn role_of(label: &Label) -> Option<(String, Role)> {
    match label.id.as_str() {
        "INBOX" => Some(("Inbox".into(), Role::Inbox)),
        "SENT" => Some(("Sent".into(), Role::Sent)),
        "DRAFT" => Some(("Drafts".into(), Role::Drafts)),
        "SPAM" => Some(("Spam".into(), Role::Junk)),
        "TRASH" => Some(("Bin".into(), Role::Trash)),
        _ if label.kind == "system" => None,
        _ => Some((clean_line(&label.name), Role::Other)),
    }
}

/// Bring the account's folders to Gmail's labels. One that is gone there goes here; its mail stays, since
/// it stands in `All mail`. A list without an inbox is an answer PM doesn't act on.
pub fn put_labels(conn: &Connection, source_id: &str, listed: &[Label]) -> Result<Labels> {
    let kept: Vec<(&str, String, Role)> = listed
        .iter()
        .filter_map(|l| role_of(l).map(|(name, role)| (l.id.as_str(), name, role)))
        .collect();
    let tx = conn.unchecked_transaction()?;
    let mut put = tx.prepare(
        "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(source_id, path) DO UPDATE SET name = excluded.name, role = excluded.role",
    )?;
    put.execute(params![source_id, HOME, "All mail", Role::All.word()])?;
    if kept.iter().any(|(_, _, role)| *role == Role::Inbox) {
        for (id, name, role) in &kept {
            put.execute(params![source_id, id, name, role.word()])?;
        }
        let ids: HashSet<&str> = kept.iter().map(|(id, ..)| *id).collect();
        for folder in super::folders(&tx, source_id)? {
            if folder.role != Role::All && !ids.contains(folder.path.as_str()) {
                tx.execute("DELETE FROM mail_folders WHERE id = ?1", [folder.id])?;
            }
        }
    }
    drop(put);
    let (mut home, mut folders) = (0, HashMap::new());
    for folder in super::folders(&tx, source_id)? {
        if folder.role == Role::All {
            home = folder.id;
        } else {
            folders.insert(folder.path, folder.id);
        }
    }
    tx.commit()?;
    Ok(Labels { home, folders })
}

pub fn standing(conn: &Connection, home: i64) -> Result<Standing> {
    let kept: Option<String> = conn.query_row(
        "SELECT seen_status FROM mail_folders WHERE id = ?1",
        [home],
        |r| r.get(0),
    )?;
    Ok(kept
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

pub fn put_standing(conn: &Connection, home: i64, standing: &Standing) -> Result<()> {
    conn.execute(
        "UPDATE mail_folders SET seen_status = ?2 WHERE id = ?1",
        params![home, json(standing)?],
    )?;
    Ok(())
}

/// Gmail's ids of the mails PM has.
pub fn known(conn: &Connection, labels: &Labels) -> Result<HashSet<String>> {
    Ok(conn
        .prepare(&format!(
            "SELECT remote_id FROM mail_messages WHERE folder_id IN ({}) AND remote_id IS NOT NULL",
            labels.places()
        ))?
        .query_map([], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?)
}

/// PM's own number for a mail that a phone's notification names by Gmail's id. `None` when PM hasn't read
/// that mail yet.
#[cfg_attr(not(any(mobile, test)), allow(dead_code))]
pub fn numbered(conn: &Connection, address: &str, id: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT m.id FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
               JOIN connector_sources s ON s.id = f.source_id \
              WHERE m.remote_id = ?1 AND s.account_email = ?2 COLLATE NOCASE",
            [id, address],
            |r| r.get(0),
        )
        .optional()?)
}

/// A mail as Gmail gave it.
pub struct GmailMail {
    pub id: String,
    pub labels: Vec<String>,
    pub received_at: String,
    pub head: Head,
    /// `None` when only the headers were asked for: what is in the mail isn't known yet.
    pub shape: Option<Shape>,
    pub text: Option<Text>,
}

/// Save mails PM hasn't got. One it has stays as it is.
pub fn put_gmail(conn: &Connection, labels: &Labels, mails: Vec<GmailMail>) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for m in mails {
        if find(&tx, labels, &m.id)?.is_some() {
            continue;
        }
        let has = |label: &str| m.labels.iter().any(|l| l == label);
        let (stands, folders) = match AWAY.into_iter().find(|l| has(l)) {
            Some(away) => match labels.folder(away) {
                Some(folder) => (folder, Vec::new()),
                None => continue,
            },
            None => (
                labels.home,
                m.labels.iter().filter_map(|l| labels.folder(l)).collect(),
            ),
        };
        let shape = m.shape.unwrap_or_else(|| Shape {
            text: Some(TextPart::unknown()),
            files: Vec::new(),
        });
        insert(
            &tx,
            stands,
            NewMessage {
                uid: next_uid(&tx, stands)?,
                remote_id: Some(m.id.clone()),
                received_at: m.received_at,
                seen: !has("UNREAD"),
                flagged: has("STARRED"),
                // Gmail doesn't say.
                answered: false,
                head: m.head,
                shape,
            },
        )?;
        let id = tx.last_insert_rowid();
        if let Some(text) = m.text {
            put_words(&tx, id, &text)?;
        }
        for folder in folders {
            wear(&tx, id, folder)?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub(super) fn put_words(conn: &Connection, id: i64, text: &Text) -> Result<()> {
    conn.execute(
        "UPDATE mail_messages SET body = ?2, links = ?3, snippet = ?4 WHERE id = ?1",
        params![id, text.text, json(&text.links)?, snippet(&text.text)],
    )?;
    Ok(())
}

/// Keep what a mail turned out to be made of, asked for because the person opened it, and (`text`) its
/// words where they are new enough to be kept.
pub fn put_opened_gmail(
    conn: &Connection,
    id: i64,
    shape: &Shape,
    text: Option<&Text>,
) -> Result<()> {
    conn.execute(
        "UPDATE mail_messages SET text_part = ?2, files = ?3 WHERE id = ?1",
        params![
            id,
            // A mail that was asked for once and has no text would be asked for each time.
            json(shape.text.as_ref().unwrap_or(&TextPart::unknown()))?,
            json::<Vec<MailFile>>(&shape.files)?
        ],
    )?;
    if let Some(text) = text {
        put_words(conn, id, text)?;
    }
    Ok(())
}

/// A mail PM has, and the folder it stands in.
fn find(conn: &Connection, labels: &Labels, remote_id: &str) -> Result<Option<(i64, i64)>> {
    Ok(conn
        .prepare_cached(&format!(
            "SELECT id, folder_id FROM mail_messages WHERE folder_id IN ({}) AND remote_id = ?1",
            labels.places()
        ))?
        .query_row([remote_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?)
}

/// Gmail numbers nothing, and the column wants a number of its own for each.
fn next_uid(conn: &Connection, folder: i64) -> Result<u32> {
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(uid), 0) + 1 FROM mail_messages WHERE folder_id = ?1",
        [folder],
        |r| r.get(0),
    )?)
}

/// It was deleted, or called spam: from now on it stands there.
pub fn put_away(conn: &Connection, id: i64, folder: i64) -> Result<()> {
    conn.execute("DELETE FROM mail_labels WHERE message_id = ?1", [id])?;
    conn.execute(
        "UPDATE mail_messages SET folder_id = ?2, uid = ?3 WHERE id = ?1",
        params![id, folder, next_uid(conn, folder)?],
    )?;
    Ok(())
}

/// Out of the bin again: it stands with all the others, and wears the `labels` Gmail says it has.
pub fn bring_home(conn: &Connection, id: i64, source_id: &str, labels: &[String]) -> Result<()> {
    let folders = super::folders(conn, source_id)?;
    let Some(home) = folders.iter().find(|f| f.role == Role::All) else {
        return Ok(());
    };
    put_away(conn, id, home.id)?;
    for folder in folders.iter().filter(|f| labels.contains(&f.path)) {
        if !AWAY.contains(&folder.path.as_str()) {
            wear(conn, id, folder.id)?;
        }
    }
    Ok(())
}

pub fn wear(conn: &Connection, id: i64, folder: i64) -> Result<bool> {
    let n = conn.execute(
        "INSERT INTO mail_labels(message_id, folder_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
        [id, folder],
    )?;
    Ok(n > 0)
}

pub fn take_off(conn: &Connection, id: i64, folder: i64) -> Result<bool> {
    let n = conn.execute(
        "DELETE FROM mail_labels WHERE message_id = ?1 AND folder_id = ?2",
        [id, folder],
    )?;
    Ok(n > 0)
}

/// Read or not, at Gmail. Marked unread there after it had been read: unread here too.
pub(super) fn put_seen(conn: &Connection, id: i64, seen: bool) -> Result<bool> {
    let n = conn.execute(
        "UPDATE mail_messages SET seen = ?2, \
                opened_at = CASE WHEN seen = 1 AND ?2 = 0 THEN NULL ELSE opened_at END \
          WHERE id = ?1 AND seen <> ?2",
        params![id, seen],
    )?;
    Ok(n > 0)
}

pub(super) fn put_flagged(conn: &Connection, id: i64, flagged: bool) -> Result<bool> {
    let n = conn.execute(
        "UPDATE mail_messages SET flagged = ?2 WHERE id = ?1 AND flagged <> ?2",
        params![id, flagged],
    )?;
    Ok(n > 0)
}

pub(super) fn drop_mail(conn: &Connection, id: i64) -> Result<()> {
    conn.execute("DELETE FROM mail_messages WHERE id = ?1", [id])?;
    Ok(())
}

/// Do to the mails PM has what happened to them at Gmail, in order. Returns whether anything changed, and
/// the ids of the mails PM lacks, newest first.
pub fn follow(conn: &Connection, labels: &Labels, events: &[Event]) -> Result<(bool, Vec<String>)> {
    let tx = conn.unchecked_transaction()?;
    let mut changed = false;
    let mut missing: Vec<&str> = Vec::new();
    for event in events {
        let (Event::Added(id) | Event::Deleted(id) | Event::Labels { id, .. }) = event;
        match (event, find(&tx, labels, id)?) {
            (Event::Added(_), Some(_)) => {}
            (Event::Deleted(_), had) => {
                missing.retain(|m| *m != id);
                if let Some((had, _)) = had {
                    drop_mail(&tx, had)?;
                    changed = true;
                }
            }
            (Event::Labels { added, removed, .. }, Some((had, stands))) => {
                let is_in = |list: &[String], label: &str| list.iter().any(|l| l == label);
                let away = labels.away(stands);
                let to = AWAY.into_iter().find(|l| is_in(added, l));
                if let Some(folder) = to.and_then(|l| labels.folder(l)) {
                    if folder != stands {
                        put_away(&tx, had, folder)?;
                        changed = true;
                    }
                } else if away.is_some_and(|l| is_in(removed, l)) {
                    // Asked for as it is now: PM hasn't kept its labels.
                    drop_mail(&tx, had)?;
                    changed = true;
                    missing.push(id);
                    continue;
                }
                let at_home = away.is_none() && to.is_none();
                for (list, on) in [(added, true), (removed, false)] {
                    for label in list {
                        changed |= mark(&tx, labels, had, label, on, at_home)?;
                    }
                }
            }
            // Asked for as it is now, whatever happened to it on the way.
            (_, None) => {
                if !missing.contains(&id.as_str()) {
                    missing.push(id);
                }
            }
        }
    }
    let missing = missing.into_iter().rev().map(str::to_string).collect();
    tx.commit()?;
    Ok((changed, missing))
}

/// One label of a mail, on or off: a mark, or for a mail `at_home` a folder.
fn mark(
    conn: &Connection,
    labels: &Labels,
    id: i64,
    label: &str,
    on: bool,
    at_home: bool,
) -> Result<bool> {
    match (label, labels.folder(label)) {
        ("UNREAD", _) => put_seen(conn, id, !on),
        ("STARRED", _) => put_flagged(conn, id, on),
        (label, _) if !at_home || AWAY.contains(&label) => Ok(false),
        (_, Some(folder)) if on => wear(conn, id, folder),
        (_, Some(folder)) => take_off(conn, id, folder),
        _ => Ok(false),
    }
}

/// Bring what PM has to Gmail's own lists: the mails that are `there`, and which of them wear each label.
pub fn compare(
    conn: &Connection,
    labels: &Labels,
    there: &HashSet<String>,
    lists: &HashMap<String, HashSet<String>>,
) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let had: Vec<(i64, String, i64)> = tx
        .prepare(&format!(
            "SELECT id, remote_id, folder_id FROM mail_messages \
              WHERE folder_id IN ({}) AND remote_id IS NOT NULL",
            labels.places()
        ))?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let mut changed = false;
    for (id, remote_id, stands) in had {
        let was = labels.away(stands);
        // Where Gmail's list couldn't be read, a mail is where it was.
        let away = AWAY.into_iter().find(|l| {
            lists
                .get(*l)
                .map_or(was == Some(*l), |list| list.contains(&remote_id))
        });
        if !there.contains(&remote_id) || (was.is_some() && away.is_none()) {
            // Gone, or back out of the bin: then it is asked for again, with its labels.
            drop_mail(&tx, id)?;
            changed = true;
            continue;
        }
        if let Some(folder) = away.filter(|_| away != was).and_then(|l| labels.folder(l)) {
            put_away(&tx, id, folder)?;
            changed = true;
        }
        for (label, wearing) in lists {
            let on = wearing.contains(&remote_id);
            changed |= mark(&tx, labels, id, label, on, away.is_none())?;
        }
    }
    tx.commit()?;
    Ok(changed)
}
