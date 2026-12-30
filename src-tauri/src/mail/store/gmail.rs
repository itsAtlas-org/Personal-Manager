// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Gmail's half of the store: the same two tables, and which labels each mail wears.
//!
//! A Gmail mail stands once, in its account's `All mail` folder (`folder_id`), under Gmail's own id
//! (`remote_id`). Its labels, Inbox and Sent among them, are rows of `mail_labels` that point at the
//! account's other folders. So a folder's id means the same for every account: `list` looks in both.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};

use super::{insert, json, NewMessage, Result, Role};
use crate::mail::gmail::sync::Standing;
use crate::mail::gmail::{Event, Label};
use crate::mail::shape::{MailFile, Shape, TextPart};
use crate::mail::text::{clean_line, snippet, Head, Text};

/// The `path` of the folder that holds all of an account's mail. No label's id is empty.
const HOME: &str = "";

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
}

/// What PM calls a label, and what it is for. `None` for the ones that are marks (unread, starred), and
/// those Gmail puts on by itself.
fn role_of(label: &Label) -> Option<(String, Role)> {
    match label.id.as_str() {
        "INBOX" => Some(("Inbox".into(), Role::Inbox)),
        "SENT" => Some(("Sent".into(), Role::Sent)),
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
pub fn known(conn: &Connection, home: i64) -> Result<HashSet<String>> {
    Ok(conn
        .prepare(
            "SELECT remote_id FROM mail_messages WHERE folder_id = ?1 AND remote_id IS NOT NULL",
        )?
        .query_map([home], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?)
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
pub fn put_gmail(
    conn: &Connection,
    home: i64,
    labels: &Labels,
    mails: Vec<GmailMail>,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    // Gmail numbers nothing, and the column wants a number of its own for each.
    let mut uid: u32 = tx.query_row(
        "SELECT COALESCE(MAX(uid), 0) FROM mail_messages WHERE folder_id = ?1",
        [home],
        |r| r.get(0),
    )?;
    for m in mails {
        if find(&tx, home, &m.id)?.is_some() {
            continue;
        }
        uid += 1;
        let has = |label: &str| m.labels.iter().any(|l| l == label);
        let folders: Vec<i64> = m.labels.iter().filter_map(|l| labels.folder(l)).collect();
        let shape = m.shape.unwrap_or_else(|| Shape {
            text: Some(TextPart::unknown()),
            files: Vec::new(),
        });
        insert(
            &tx,
            home,
            NewMessage {
                uid,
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

pub(super) fn find(conn: &Connection, home: i64, remote_id: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM mail_messages WHERE folder_id = ?1 AND remote_id = ?2",
            params![home, remote_id],
            |r| r.get(0),
        )
        .optional()?)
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

/// Do to the mails PM has what happened to them at Gmail, in order. `left` are the labels whose mail PM
/// doesn't keep. Returns whether anything changed, and the ids of the mails PM lacks, newest first.
pub fn follow(
    conn: &Connection,
    home: i64,
    labels: &Labels,
    events: &[Event],
    left: &[&str],
) -> Result<(bool, Vec<String>)> {
    let tx = conn.unchecked_transaction()?;
    let mut changed = false;
    let mut missing: Vec<&str> = Vec::new();
    // Now in the bin or among the spam: nothing to ask for until it comes out again.
    let mut put_away: HashSet<&str> = HashSet::new();
    let leaves = |list: &[String]| list.iter().any(|l| left.contains(&l.as_str()));
    for event in events {
        let (id, had) = match event {
            Event::Added(id) | Event::Deleted(id) | Event::Labels { id, .. } => {
                (id.as_str(), find(&tx, home, id)?)
            }
        };
        match (event, had) {
            (Event::Added(_), Some(_)) => {}
            (Event::Deleted(_), had) => {
                missing.retain(|m| *m != id);
                if let Some(had) = had {
                    drop_mail(&tx, had)?;
                    changed = true;
                }
            }
            (Event::Labels { added, .. }, had) if leaves(added) => {
                missing.retain(|m| *m != id);
                put_away.insert(id);
                if let Some(had) = had {
                    drop_mail(&tx, had)?;
                    changed = true;
                }
            }
            (Event::Labels { added, removed, .. }, Some(had)) => {
                for (list, on) in [(added, true), (removed, false)] {
                    for label in list {
                        changed |= match (label.as_str(), labels.folder(label)) {
                            ("UNREAD", _) => put_seen(&tx, had, !on)?,
                            ("STARRED", _) => put_flagged(&tx, had, on)?,
                            (_, Some(folder)) if on => wear(&tx, had, folder)?,
                            (_, Some(folder)) => take_off(&tx, had, folder)?,
                            _ => false,
                        };
                    }
                }
            }
            (Event::Labels { removed, .. }, None) if put_away.contains(id) && !leaves(removed) => {}
            // Asked for as it is now, whatever happened to it on the way.
            (_, None) => {
                put_away.remove(id);
                if !missing.contains(&id) {
                    missing.push(id);
                }
            }
        }
    }
    let missing = missing.into_iter().rev().map(str::to_string).collect();
    tx.commit()?;
    Ok((changed, missing))
}

/// Bring what PM has to Gmail's own lists: the mails that are `there`, and which of them wear each label.
pub fn compare(
    conn: &Connection,
    home: i64,
    labels: &Labels,
    there: &HashSet<String>,
    lists: &HashMap<String, HashSet<String>>,
) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let had: Vec<(i64, String)> = tx
        .prepare("SELECT id, remote_id FROM mail_messages WHERE folder_id = ?1 AND remote_id IS NOT NULL")?
        .query_map([home], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let mut changed = false;
    for (id, remote_id) in had {
        if !there.contains(&remote_id) {
            drop_mail(&tx, id)?;
            changed = true;
            continue;
        }
        for (label, wearing) in lists {
            let on = wearing.contains(&remote_id);
            changed |= match (label.as_str(), labels.folder(label)) {
                ("UNREAD", _) => put_seen(&tx, id, !on)?,
                ("STARRED", _) => put_flagged(&tx, id, on)?,
                (_, Some(folder)) if on => wear(&tx, id, folder)?,
                (_, Some(folder)) => take_off(&tx, id, folder)?,
                _ => false,
            };
        }
    }
    tx.commit()?;
    Ok(changed)
}
