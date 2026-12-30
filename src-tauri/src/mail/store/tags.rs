// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The person's own tags on mail (#1496): words of theirs, the same over all accounts, in PM only. The mailbox
//! isn't told, so a tag works in every account alike; Gmail's labels are its folders.
//!
//! A tag stays on a mail when that moves to another folder or is read again from the server, where its row in
//! PM is a new one: it goes by the mail's own id.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{Result, AWAY, UNREAD};
use crate::error::Error;

/// Letters in a name.
const LONGEST: usize = 40;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tag {
    pub id: i64,
    pub name: String,
}

/// A tag as the Mail tab's column shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TagRow {
    #[serde(flatten)]
    pub tag: Tag,
    /// How many mails have it, and how many of them are unread.
    pub mails: i64,
    pub unread: i64,
}

/// What a mail `m` is known by in `mail_tagged` and `mail_ruled`: its own id, or for the few without one when it came and from
/// whom.
pub(super) const KEY: &str =
    "COALESCE(m.message_id, 'at:' || m.received_at || ' ' || m.from_address)";

/// Every tag (`tag`) on every mail (`mail`, its row): [`KEY`] the other way round, so that the indexes help.
pub(super) const TAGGED: &str = "SELECT g.tag_id AS tag, m.id AS mail FROM mail_tagged g \
       JOIN mail_messages m ON m.message_id = g.mail \
       JOIN mail_folders f ON f.id = m.folder_id AND f.source_id = g.source_id \
     UNION ALL SELECT g.tag_id, m.id FROM mail_tagged g \
       JOIN mail_folders f ON f.source_id = g.source_id \
       JOIN mail_messages m ON m.folder_id = f.id AND m.message_id IS NULL \
        AND m.received_at = substr(g.mail, 4, instr(g.mail, ' ') - 4) \
        AND m.from_address = substr(g.mail, instr(g.mail, ' ') + 1) \
      WHERE g.mail LIKE 'at:%'";

/// The tags of the mail `m` in `f`, as JSON.
pub(super) fn of_a_mail() -> String {
    format!(
        "(SELECT json_group_array(json_object('id', id, 'name', name)) FROM \
           (SELECT t.id, t.name FROM mail_tagged g JOIN mail_tags t ON t.id = g.tag_id \
             WHERE g.source_id = f.source_id AND g.mail = {KEY} ORDER BY t.name COLLATE NOCASE))"
    )
}

/// All of them, by name.
pub fn tags(conn: &Connection) -> Result<Vec<TagRow>> {
    Ok(conn
        .prepare(&format!(
            "SELECT t.id, t.name, COUNT(m.id), COALESCE(SUM(m.id IS NOT NULL AND {UNREAD}), 0) \
               FROM mail_tags t LEFT JOIN ({TAGGED}) g ON g.tag = t.id \
               LEFT JOIN mail_messages m ON m.id = g.mail \
                AND m.folder_id NOT IN (SELECT id FROM mail_folders WHERE role IN {AWAY}) \
              GROUP BY t.id ORDER BY t.name COLLATE NOCASE"
        ))?
        .query_map([], |r| {
            Ok(TagRow {
                tag: Tag {
                    id: r.get(0)?,
                    name: r.get(1)?,
                },
                mails: r.get(2)?,
                unread: r.get(3)?,
            })
        })?
        .collect::<std::result::Result<_, _>>()?)
}

/// Make a tag, or find the one of that name.
pub fn make_tag(conn: &Connection, name: &str) -> Result<Tag> {
    let name = cleaned(name)?;
    conn.execute(
        "INSERT INTO mail_tags(name) VALUES (?1) ON CONFLICT DO NOTHING",
        [&name],
    )?;
    Ok(conn.query_row(
        "SELECT id, name FROM mail_tags WHERE name = ?1",
        [&name],
        |r| {
            Ok(Tag {
                id: r.get(0)?,
                name: r.get(1)?,
            })
        },
    )?)
}

/// Put a tag on a mail, or take it off.
pub fn put_tag(conn: &Connection, mail: i64, tag: i64, on: bool) -> Result<()> {
    let sql = if on {
        format!(
            "INSERT OR IGNORE INTO mail_tagged(source_id, mail, tag_id) \
             SELECT f.source_id, {KEY}, t.id FROM mail_messages m \
               JOIN mail_folders f ON f.id = m.folder_id JOIN mail_tags t ON t.id = ?2 WHERE m.id = ?1"
        )
    } else {
        format!(
            "DELETE FROM mail_tagged WHERE tag_id = ?2 AND (source_id, mail) IN \
               (SELECT f.source_id, {KEY} FROM mail_messages m \
                  JOIN mail_folders f ON f.id = m.folder_id WHERE m.id = ?1)"
        )
    };
    conn.execute(&sql, params![mail, tag])?;
    Ok(())
}

/// Call a tag something else. Not what another one is called.
pub fn rename_tag(conn: &Connection, tag: i64, name: &str) -> Result<()> {
    let name = cleaned(name)?;
    let taken: Option<i64> = conn
        .query_row(
            "SELECT id FROM mail_tags WHERE name = ?1 AND id <> ?2",
            params![name, tag],
            |r| r.get(0),
        )
        .optional()?;
    if taken.is_some() {
        return Err(Error::Other(
            "There is a tag with that name already.".into(),
        ));
    }
    conn.execute(
        "UPDATE mail_tags SET name = ?2 WHERE id = ?1",
        params![tag, name],
    )?;
    Ok(())
}

/// Take a tag off every mail and forget it. The mail stays.
pub fn delete_tag(conn: &Connection, tag: i64) -> Result<()> {
    conn.execute("DELETE FROM mail_tags WHERE id = ?1", [tag])?;
    Ok(())
}

fn cleaned(name: &str) -> Result<String> {
    let name = crate::mail::text::clean_line(name);
    if name.is_empty() {
        return Err(Error::Other("A tag needs a name.".into()));
    }
    if name.chars().count() > LONGEST {
        return Err(Error::Other(format!(
            "A tag's name can have {LONGEST} letters at most."
        )));
    }
    Ok(name)
}

#[cfg(test)]
#[path = "tags_tests.rs"]
mod tests;
