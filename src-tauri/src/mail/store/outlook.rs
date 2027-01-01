// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Outlook's part of the store. A mail stands in the one folder it is in, as iCloud's does, under
//! Microsoft's own id (`remote_id`), which it keeps when it is moved. Outlook numbers nothing, so the
//! number in `uid` is one PM made up. Where PM stands in a folder's changes is in `seen_status`.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};

use super::gmail::{drop_mail, put_flagged, put_seen, put_words};
use super::{folders, insert, json, Folder, NewMessage, Result, Role};
use crate::mail::outlook::parse::RawMail;
use crate::mail::outlook::sync::Standing;
use crate::mail::outlook::{Change, Listed};
use crate::mail::shape::{Shape, TextPart};
use crate::mail::sync::stamp;
use crate::mail::text::Text;

/// Bring the account's folders to what Outlook lists, and give them back in the order PM reads them. One
/// that is gone there goes here, with its mail. A list without an inbox is an answer PM doesn't act on.
pub fn put_outlook_folders(
    conn: &Connection,
    source_id: &str,
    listed: &[Listed],
) -> Result<Vec<Folder>> {
    if listed.iter().any(|l| l.role == Role::Inbox) {
        let tx = conn.unchecked_transaction()?;
        let ids: HashSet<&str> = listed.iter().map(|l| l.id.as_str()).collect();
        for folder in folders(&tx, source_id)? {
            if !ids.contains(folder.path.as_str()) {
                tx.execute("DELETE FROM mail_folders WHERE id = ?1", [folder.id])?;
            }
        }
        for l in listed {
            tx.execute(
                "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(source_id, path) DO UPDATE SET name = excluded.name, role = excluded.role",
                params![source_id, l.id, l.name, l.role.word()],
            )?;
        }
        tx.commit()?;
    }
    folders(conn, source_id)
}

pub fn put_outlook_standing(conn: &Connection, folder: i64, standing: &Standing) -> Result<()> {
    conn.execute(
        "UPDATE mail_folders SET seen_status = ?2 WHERE id = ?1",
        params![folder, json(standing)?],
    )?;
    Ok(())
}

/// Whether PM has any mail of a folder.
pub fn has_mail(conn: &Connection, folder: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM mail_messages WHERE folder_id = ?1)",
        [folder],
        |r| r.get(0),
    )?)
}

/// Which of `ids` PM has in a folder.
pub fn lacking(conn: &Connection, folder: i64, ids: &[String]) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for id in ids {
        if find(conn, folder, id)?.is_none() {
            out.push(id.clone());
        }
    }
    Ok(out)
}

/// Let go of the mail of a folder that isn't `there` any more.
pub fn keep_only(conn: &Connection, folder: i64, there: &HashSet<String>) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let had: Vec<(i64, Option<String>)> = tx
        .prepare("SELECT id, remote_id FROM mail_messages WHERE folder_id = ?1")?
        .query_map([folder], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let mut changed = false;
    for (id, remote_id) in had {
        if remote_id.is_none_or(|r| !there.contains(&r)) {
            drop_mail(&tx, id)?;
            changed = true;
        }
    }
    tx.commit()?;
    Ok(changed)
}

/// Do to a folder's mail what Outlook says happened, and note where PM stands now, both or neither. A mail
/// that moved here from another folder of the account comes with all PM knows of it. Returns whether
/// anything changed.
///
/// `opened` is what PM remembers of mails that left their folder in this pass, by their ids: a mail that
/// was opened in PM is still an opened one where it turns up.
///
/// Of a mail that came and went, or went and came back, only the last counts: what PM has already done itself
/// (a move, and its Undo) must not be done once more.
pub fn take_changes(
    conn: &Connection,
    folder: &Folder,
    changes: &[Change],
    standing: &Standing,
    opened: &mut HashMap<String, String>,
) -> Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let (folder, drafts) = (folder.id, folder.role == Role::Drafts);
    let mut changed = false;
    let is_there: HashMap<&str, bool> = changes
        .iter()
        .map(|change| match change {
            Change::Is(mail) => (mail.id.as_str(), true),
            Change::Left(id) => (id.as_str(), false),
        })
        .collect();
    for change in changes {
        let (id, says) = match change {
            Change::Is(mail) => (mail.id.as_str(), true),
            Change::Left(id) => (id.as_str(), false),
        };
        if is_there.get(id) != Some(&says) {
            continue;
        }
        match change {
            Change::Left(id) => {
                if let Some(had) = find(&tx, folder, id)? {
                    let at: Option<String> = tx.query_row(
                        "SELECT opened_at FROM mail_messages WHERE id = ?1",
                        [had],
                        |r| r.get(0),
                    )?;
                    if let Some(at) = at {
                        opened.insert(id.clone(), at);
                    }
                    drop_mail(&tx, had)?;
                    changed = true;
                }
            }
            // A draft shows only in Drafts. It was written on: what PM had of it is old.
            Change::Is(mail) if drafts => {
                if let Some(had) = find(&tx, folder, &mail.id)? {
                    drop_mail(&tx, had)?;
                    changed = true;
                }
                changed |= add(&tx, folder, mail)?;
            }
            Change::Is(mail) if mail.is_draft() => {}
            Change::Is(mail) => {
                let had = match find(&tx, folder, &mail.id)? {
                    Some(had) => Some(had),
                    None => {
                        let moved = move_here(&tx, folder, &mail.id)?;
                        changed |= moved.is_some();
                        moved
                    }
                };
                if let Some(had) = had {
                    if let Some(seen) = mail.seen() {
                        changed |= put_seen(&tx, had, seen)?;
                    }
                    if let Some(flagged) = mail.flagged() {
                        changed |= put_flagged(&tx, had, flagged)?;
                    }
                } else if add(&tx, folder, mail)? {
                    if let Some(at) = opened.remove(&mail.id) {
                        tx.execute(
                            "UPDATE mail_messages SET opened_at = ?2 WHERE id = ?1 AND (?2 <> '' OR seen = 1)",
                            params![tx.last_insert_rowid(), at],
                        )?;
                    }
                    changed = true;
                }
            }
        }
    }
    put_outlook_standing(&tx, folder, standing)?;
    tx.commit()?;
    Ok(changed)
}

fn find(conn: &Connection, folder: i64, remote_id: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM mail_messages WHERE folder_id = ?1 AND remote_id = ?2",
            params![folder, remote_id],
            |r| r.get(0),
        )
        .optional()?)
}

fn next_number(conn: &Connection, folder: i64) -> Result<u32> {
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(uid), 0) + 1 FROM mail_messages WHERE folder_id = ?1",
        [folder],
        |r| r.get(0),
    )?)
}

/// The mail, if PM has it in another folder of the same account, put into this one. A draft that was sent
/// isn't the draft PM read: that one goes.
fn move_here(conn: &Connection, folder: i64, id: &str) -> Result<Option<i64>> {
    let had: Option<(i64, String)> = conn
        .query_row(
            "SELECT m.id, f.role FROM mail_folders here \
               JOIN mail_folders f ON f.source_id = here.source_id \
               JOIN mail_messages m ON m.folder_id = f.id AND m.remote_id = ?2 \
              WHERE here.id = ?1 LIMIT 1",
            params![folder, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((had, role)) = had else {
        return Ok(None);
    };
    if Role::read(&role) == Role::Drafts {
        drop_mail(conn, had)?;
        return Ok(None);
    }
    conn.execute(
        "UPDATE mail_messages SET folder_id = ?2, uid = ?3 WHERE id = ?1",
        params![had, folder, next_number(conn, folder)?],
    )?;
    Ok(Some(had))
}

/// A mail that PM had moved lies in this folder now, by the id it has there. The pass can have been faster and
/// have read it there already.
pub fn lay_in(conn: &Connection, mail: i64, folder: i64, remote_id: &str) -> Result<()> {
    if let Some(had) = find(conn, folder, remote_id)?.filter(|had| *had != mail) {
        drop_mail(conn, had)?;
    }
    conn.execute(
        "UPDATE mail_messages SET folder_id = ?2, uid = ?3, remote_id = ?4 WHERE id = ?1",
        params![mail, folder, next_number(conn, folder)?, remote_id],
    )?;
    Ok(())
}

/// A mail PM hasn't got. One without the time it came isn't one PM can place.
fn add(conn: &Connection, folder: i64, mail: &RawMail) -> Result<bool> {
    let Some(received) = mail.received() else {
        return Ok(false);
    };
    insert(
        conn,
        folder,
        NewMessage {
            uid: next_number(conn, folder)?,
            remote_id: Some(mail.id.clone()),
            received_at: stamp(received),
            seen: mail.seen().unwrap_or(true),
            flagged: mail.flagged().unwrap_or(false),
            // Outlook doesn't say.
            answered: false,
            head: mail.head(),
            // What is in it is found out with its text.
            shape: Shape {
                text: Some(TextPart::unknown()),
                files: Vec::new(),
            },
        },
    )?;
    Ok(true)
}

/// The newest mails of a folder whose text PM keeps and hasn't got: received since `since`.
pub fn outlook_texts_owed(
    conn: &Connection,
    folder: i64,
    since: &str,
    limit: usize,
) -> Result<Vec<(i64, String)>> {
    Ok(conn
        .prepare(
            "SELECT id, remote_id FROM mail_messages \
              WHERE folder_id = ?1 AND body IS NULL AND received_at >= ?2 AND remote_id IS NOT NULL \
              ORDER BY received_at DESC, id DESC LIMIT ?3",
        )?
        .query_map(params![folder, since, limit as i64], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<std::result::Result<_, _>>()?)
}

/// Keep what is in a mail: its files, its mailing list, and (`text`) its words where they are new enough
/// to be kept.
pub fn put_outlook_whole(
    conn: &Connection,
    id: i64,
    mail: &RawMail,
    text: Option<&Text>,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE mail_messages SET files = ?2, thread = COALESCE(thread, ?5), \
                list_id = COALESCE(?3, list_id, CASE WHEN ?4 THEN NULLIF(from_address, '') END) \
          WHERE id = ?1",
        params![
            id,
            json(&mail.files())?,
            mail.list(),
            mail.can_be_stopped(),
            mail.conversation_id
        ],
    )?;
    if let Some(text) = text {
        put_words(&tx, id, text)?;
    }
    tx.commit()?;
    Ok(())
}

/// A mail that turned out to be gone.
pub fn drop_gone(conn: &Connection, id: i64) -> Result<()> {
    drop_mail(conn, id)
}
