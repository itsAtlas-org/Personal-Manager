// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person filed where: the only code that reads or writes `mail_filings`, and the half of
//! filing that is in PM's copy. Which mails a press means, what PM's copy becomes once the server has
//! moved them, how a press is taken back, and what [`learn`](super::learn) has to go on. No network.
//!
//! A row is one mail that one press moved. It says the sender, the list and how the subject began, so
//! PM knows next time, and the numbers the mail had and has, so a press can be undone and a sync that
//! began before it can't bring the mail back.
//!
//! In Gmail a folder is a label, and a mail stays where it is ("All mail"). To move it is to put the new
//! label on and take one off: the inbox's, or that of the label the person was looking at. To archive it is
//! only to take the inbox's off. In Outlook a mail lies in one folder, as at iCloud, and has an id that lasts,
//! as in Gmail: it is found again by that, wherever its number says it is.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::imap::Moved;
use super::learn::{self, Guess, Like, Past};
use super::store::{self, Account, Provider, Role, GMAIL_ID_PREFIX};
use super::text::Party;
use crate::error::{Error, Result};

/// How many earlier mails of a sender are read: more than [`learn`] looks at of any one kind.
const EARLIER: usize = 60;
/// The most mails "Sort what you've read" offers at once, and how many it looks through for them.
const READY: usize = 200;
const LOOKED_THROUGH: usize = 2000;

/// The folders a mail can be filed in. The inbox is where a mail is taken from, and what was sent stays
/// with what was sent.
const CAN_HOLD: &str = "('other', 'archive')";

/// Whether PM can file mail of this account: where [`filing`](super::filing) knows how to move it, for
/// Gmail and Outlook only once the person turned that on, and at a server they named only where that can move a mail in
/// one step. The one place that says so. Elsewhere PM expects no
/// folder and refuses a press.
pub fn can_file(account: &Account) -> bool {
    match account.provider {
        Provider::Icloud => true,
        Provider::Gmail | Provider::Outlook | Provider::Server => account.sign_in.files,
    }
}

/// Whether PM can tell an account's mailbox that a mail was read. Gmail and Outlook allow it with filing. A server
/// a person named can be told even where it can't move a mail: the mark is in the first IMAP there was.
pub fn can_mark(account: &Account) -> bool {
    match account.provider {
        Provider::Icloud | Provider::Server => true,
        Provider::Gmail | Provider::Outlook => account.sign_in.files,
    }
}

/// The accounts [`can_file`] says yes to, by their rows' ids.
fn that_can_file(conn: &Connection) -> Result<HashSet<String>> {
    Ok(store::accounts(conn)?
        .into_iter()
        .filter(can_file)
        .map(|a| a.source_id)
        .collect())
}

fn must_be(can: bool) -> Result<()> {
    if can {
        return Ok(());
    }
    Err(Error::Other(
        "PM may not move mail in this account. Turn on filing for it first.".into(),
    ))
}

pub fn must_file(conn: &Connection, source_id: &str) -> Result<()> {
    must_be(that_can_file(conn)?.contains(source_id))
}

/// Whether the account's mail wears labels, instead of lying in one folder.
fn has_labels(source_id: &str) -> bool {
    source_id.starts_with(GMAIL_ID_PREFIX)
}

// --- which mails, and where to ---------------------------------------------------------------------------

/// One mail to one folder, as the page asks for it.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Wanted {
    pub id: i64,
    pub folder: i64,
    /// The folder it is taken from, where it can be in several: the one the person is looking at. Without
    /// one it is taken from the inbox.
    #[serde(default)]
    pub from: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub id: i64,
    /// Its path, or its label's id at Gmail. Empty for Gmail's "All mail", which is no label.
    pub path: String,
    pub validity: Option<u64>,
}

/// One mail of a [`Group`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// Its row in PM's copy. A mail that is moved back may have none yet.
    pub mail: Option<i64>,
    pub uid: u32,
    /// Gmail's or Outlook's own id of the mail: then its number says nothing.
    pub remote_id: Option<String>,
    /// It wore the label a press put it in before that press, so taking the press back leaves it on.
    pub had_it: bool,
    /// The read mark to set on the way: what the server wasn't told yet.
    pub mark: Option<bool>,
    /// The filing this takes back.
    pub undoes: Option<i64>,
}

impl Item {
    /// Whether the label of the folder it comes from goes off. "All mail" is none, and one that was there
    /// before the press this takes back stays.
    pub fn leaves(&self, group: &Group) -> bool {
        !group.from.path.is_empty() && !(self.undoes.is_some() && self.had_it)
    }
}

/// Mails that go from one folder to one other: what the server is asked in one go.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Group {
    pub source_id: String,
    pub from: Place,
    pub to: Place,
    pub items: Vec<Item>,
}

fn add(groups: &mut Vec<Group>, source_id: &str, from: Place, to: Place, item: Item) {
    match groups
        .iter_mut()
        .find(|g| g.from.id == from.id && g.to.id == to.id)
    {
        Some(group) => group.items.push(item),
        None => groups.push(Group {
            source_id: source_id.to_string(),
            from,
            to,
            items: vec![item],
        }),
    }
}

/// A folder with its account, and what it is for.
pub(super) fn place(conn: &Connection, id: i64) -> Result<Option<(String, Role, Place)>> {
    Ok(conn
        .query_row(
            "SELECT source_id, role, path, uid_validity FROM mail_folders WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    Role::read(&r.get::<_, String>(1)?),
                    Place {
                        id,
                        path: r.get(2)?,
                        validity: r.get::<_, Option<i64>>(3)?.map(|v| v as u64),
                    },
                ))
            },
        )
        .optional()?)
}

/// What the server has to be asked for a press. A mail that isn't in PM any more, or is in that folder
/// already, is left out.
pub fn groups(conn: &Connection, wanted: &[Wanted]) -> Result<Vec<Group>> {
    let can_file = that_can_file(conn)?;
    let mut out = Vec::new();
    let mut taken = HashSet::new();
    for w in wanted {
        let found: Option<(i64, u32, Option<bool>, Option<String>)> = conn
            .query_row(
                &format!(
                    "SELECT folder_id, uid, {OWED}, remote_id FROM mail_messages m WHERE id = ?1"
                ),
                [w.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((folder, uid, mark, remote_id)) = found else {
            continue;
        };
        let (to_source, role, to) = place(conn, w.folder)?
            .ok_or_else(|| Error::Other("That folder isn't in PM any more.".into()))?;
        let Some((source_id, lies_in, mut from)) = place(conn, folder)? else {
            continue;
        };
        if source_id != to_source {
            return Err(Error::Other(
                "A mail can only go to a folder of its own account.".into(),
            ));
        }
        must_be(can_file.contains(&source_id))?;
        // A Gmail mail is archived by leaving the inbox: it stays in All mail.
        let labels = has_labels(&source_id);
        let archives = role == Role::All && labels;
        if !archives && !matches!(role, Role::Inbox | Role::Archive | Role::Other) {
            return Err(Error::Other("PM doesn't file mail in that folder.".into()));
        }
        let mut had_it = false;
        if labels {
            // Outside of All mail no label takes it anywhere.
            if lies_in != Role::All {
                continue;
            }
            had_it = wears(conn, w.id, to.id)?;
            // Archived, it leaves the inbox and keeps the label that is open.
            match taken_from(conn, w.id, w.from.filter(|_| !archives))? {
                Some(label) => from = label,
                // In no folder it could leave, and in this one already.
                None if had_it => continue,
                None => {}
            }
        }
        if from.id != to.id && taken.insert(w.id) {
            let item = Item {
                mail: Some(w.id),
                uid,
                remote_id,
                had_it,
                mark,
                undoes: None,
            };
            add(&mut out, &source_id, from, to, item);
        }
    }
    Ok(out)
}

/// What the server has to be asked to put mails in the bin of their account. What is there already, is spam or
/// a draft, or isn't in PM any more is left out. No other function leads to a bin: [`groups`] refuses it, so
/// neither a rule nor a pile gets there.
pub fn to_bin(conn: &Connection, mails: &[i64]) -> Result<Vec<Group>> {
    let can_file = that_can_file(conn)?;
    let mut out = Vec::new();
    let mut taken = HashSet::new();
    for mail in mails {
        let found: Option<(i64, u32, Option<bool>, Option<String>)> = conn
            .query_row(
                &format!(
                    "SELECT folder_id, uid, {OWED}, remote_id FROM mail_messages m WHERE id = ?1"
                ),
                [mail],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((folder, uid, mark, remote_id)) = found else {
            continue;
        };
        let Some((source_id, role, mut from)) = place(conn, folder)? else {
            continue;
        };
        if matches!(role, Role::Trash | Role::Junk | Role::Drafts) || !taken.insert(*mail) {
            continue;
        }
        must_be(can_file.contains(&source_id))?;
        let bin: Option<i64> = conn
            .query_row(
                "SELECT id FROM mail_folders WHERE source_id = ?1 AND role = 'trash' ORDER BY id LIMIT 1",
                [&source_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some((_, _, to)) = bin.map(|id| place(conn, id)).transpose()?.flatten() else {
            return Err(Error::Other(
                "PM can't find this account's bin, so it left the mail where it is.".into(),
            ));
        };
        // At Gmail it leaves the inbox and keeps its other labels, as when it is deleted there.
        if has_labels(&source_id) {
            if let Some(inbox) = taken_from(conn, *mail, None)? {
                from = inbox;
            }
        }
        let item = Item {
            mail: Some(*mail),
            uid,
            remote_id,
            had_it: false,
            mark,
            undoes: None,
        };
        add(&mut out, &source_id, from, to, item);
    }
    Ok(out)
}

pub(super) fn wears(conn: &Connection, mail: i64, label: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM mail_labels WHERE message_id = ?1 AND folder_id = ?2)",
        [mail, label],
        |r| r.get(0),
    )?)
}

/// A mail of a press that was kept ([`later`](super::later)), for the server to be asked about it now.
pub(super) fn item(
    conn: &Connection,
    mail: i64,
    had_it: bool,
    undoes: Option<i64>,
) -> Result<Option<Item>> {
    Ok(conn
        .query_row(
            &format!("SELECT uid, remote_id, {OWED} FROM mail_messages m WHERE id = ?1"),
            [mail],
            |r| {
                Ok(Item {
                    mail: Some(mail),
                    uid: r.get(0)?,
                    remote_id: r.get(1)?,
                    had_it,
                    mark: r.get(2)?,
                    undoes,
                })
            },
        )
        .optional()?)
}

/// What a Gmail mail leaves when it goes to `to` from wherever it is now: the bin, the inbox, a label of the
/// person's own, or nothing, which is All mail.
pub(super) fn leaves_now(conn: &Connection, mail: i64, to: i64) -> Result<Option<i64>> {
    let lies_in: Option<(i64, String)> = conn
        .query_row(
            "SELECT f.id, f.role FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
              WHERE m.id = ?1",
            [mail],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((lies_in, role)) = lies_in else {
        return Ok(None);
    };
    if Role::read(&role) != Role::All {
        return Ok(Some(lies_in));
    }
    let label: Option<i64> = conn
        .query_row(
            &format!(
                "SELECT f.id FROM mail_labels l JOIN mail_folders f ON f.id = l.folder_id \
                  WHERE l.message_id = ?1 AND f.id <> ?2 AND (f.role = 'inbox' OR f.role IN {CAN_HOLD}) \
                  ORDER BY f.role <> 'inbox', f.id LIMIT 1"
            ),
            [mail, to],
            |r| r.get(0),
        )
        .optional()?;
    Ok(Some(label.unwrap_or(lies_in)))
}

/// The label a Gmail mail leaves when it is filed: the one the person is `looking` at, or the inbox's.
/// `None` when it wears neither: then it only gets the new one.
fn taken_from(conn: &Connection, mail: i64, looking: Option<i64>) -> Result<Option<Place>> {
    let label: Option<i64> = conn
        .query_row(
            &format!(
                "SELECT f.id FROM mail_labels l JOIN mail_folders f ON f.id = l.folder_id \
                  WHERE l.message_id = ?1 AND (f.role = 'inbox' OR (f.id = ?2 AND f.role IN {CAN_HOLD})) \
                  ORDER BY f.id = ?2 DESC LIMIT 1"
            ),
            params![mail, looking.unwrap_or_default()],
            |r| r.get(0),
        )
        .optional()?;
    Ok(match label {
        Some(id) => place(conn, id)?.map(|(_, _, place)| place),
        None => None,
    })
}

/// A row of a press, as [`groups_back`] reads it.
struct Row {
    filing: i64,
    there: i64,
    back: Option<i64>,
    uid: Option<u32>,
    remote_id: Option<String>,
    had_it: bool,
}

/// The way back of a press.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Back {
    /// What is still where it put it.
    pub groups: Vec<Group>,
    /// How many PM can't take back, because it doesn't know what they are called there, or the folder
    /// they came from is gone.
    pub stuck: usize,
    /// How many don't wear the label any more that it put on: taken off somewhere else, or deleted.
    pub gone: usize,
}

impl Back {
    /// Keep the first `most` mails, and say whether there were more.
    pub fn only(&mut self, most: usize) -> bool {
        let all: usize = self.groups.iter().map(|g| g.items.len()).sum();
        let mut room = most;
        for group in &mut self.groups {
            group.items.truncate(room);
            room -= group.items.len();
        }
        self.groups.retain(|g| !g.items.is_empty());
        all > most
    }
}

/// Whatever came of taking these back, they aren't asked for again.
pub fn over(conn: &Connection, back: &Back) -> Result<()> {
    for filing in back
        .groups
        .iter()
        .flat_map(|g| &g.items)
        .filter_map(|i| i.undoes)
    {
        conn.execute("UPDATE mail_filings SET undone = 1 WHERE id = ?1", [filing])?;
    }
    Ok(())
}

pub fn groups_back(conn: &Connection, press: i64) -> Result<Back> {
    let rows: Vec<Row> = conn
        .prepare(
            "SELECT f.id, f.folder_id, f.from_folder_id, \
                    COALESCE(f.uid, (SELECT MAX(m.uid) FROM mail_messages m \
                                      WHERE m.folder_id = f.folder_id AND m.message_id = f.message_id)), \
                    f.remote_id, f.had_it \
               FROM mail_filings f WHERE f.press = ?1 AND f.undone = 0 ORDER BY f.id",
        )?
        .query_map([press], |r| {
            Ok(Row {
                filing: r.get(0)?,
                there: r.get(1)?,
                back: r.get(2)?,
                uid: r.get(3)?,
                remote_id: r.get(4)?,
                had_it: r.get(5)?,
            })
        })?
        .collect::<std::result::Result<_, _>>()?;
    let mut out = Back::default();
    for row in rows {
        let there = row.there;
        // A mail with an id of its own is found by that. A Gmail one is in the folder if it wears the label. All
        // mail is none: there an archived mail is as long as it stands in it.
        let (mail, uid) = match &row.remote_id {
            Some(remote_id) => {
                let found: Option<(i64, u32)> = conn
                    .query_row(
                        "SELECT m.id, m.uid FROM mail_messages m \
                          WHERE m.remote_id = ?2 \
                            AND (m.folder_id = ?1 OR EXISTS (SELECT 1 FROM mail_labels l \
                                  WHERE l.message_id = m.id AND l.folder_id = ?1))",
                        params![there, remote_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((mail, uid)) = found else {
                    out.gone += 1;
                    continue;
                };
                (Some(mail), Some(uid))
            }
            None => (None, row.uid),
        };
        let (Some(back), Some(uid)) = (row.back, uid) else {
            out.stuck += 1;
            continue;
        };
        let (Some((source_id, _, from)), Some((_, _, to))) =
            (place(conn, there)?, place(conn, back)?)
        else {
            out.stuck += 1;
            continue;
        };
        let mail = match mail {
            Some(mail) => Some(mail),
            None => conn
                .query_row(
                    "SELECT id FROM mail_messages WHERE folder_id = ?1 AND uid = ?2",
                    params![there, uid],
                    |r| r.get(0),
                )
                .optional()?,
        };
        let item = Item {
            mail,
            uid,
            remote_id: row.remote_id,
            had_it: row.had_it,
            // It was read, wherever it lies.
            mark: None,
            undoes: Some(row.filing),
        };
        add(&mut out.groups, &source_id, from, to, item);
    }
    Ok(out)
}

// --- once the server has moved them -----------------------------------------------------------------------

/// Bring PM's copy to what the server did: `items` of the group are in its other folder now, called
/// what `told` says. Where it didn't say, PM's copy lets go of the mail and the next sync finds it there.
/// `press` is what the person pressed, for taking it back.
pub fn settle(
    conn: &Connection,
    press: i64,
    group: &Group,
    items: &[Item],
    told: Option<&Moved>,
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let new_uid: HashMap<u32, u32> = match told {
        Some(moved) => {
            // A folder PM hasn't read yet starts the life the server names.
            tx.execute(
                "UPDATE mail_folders SET uid_validity = ?2 WHERE id = ?1 AND uid_validity IS NULL",
                params![group.to.id, moved.validity as i64],
            )?;
            let life: Option<i64> = tx
                .query_row(
                    "SELECT uid_validity FROM mail_folders WHERE id = ?1",
                    [group.to.id],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            if life == Some(moved.validity as i64) {
                moved.uids.iter().copied().collect()
            } else {
                HashMap::new()
            }
        }
        None => HashMap::new(),
    };
    for item in items {
        let uid = new_uid.get(&item.uid).copied();
        match item.undoes {
            Some(filing) => {
                // Back where an earlier press had put it, it has a new number, which undoing that one needs.
                tx.execute(
                    "UPDATE mail_filings SET uid = ?2 \
                      WHERE undone = 0 AND remote_id IS NULL AND EXISTS ( \
                            SELECT 1 FROM mail_filings f WHERE f.id = ?1 AND f.id <> mail_filings.id \
                               AND f.from_folder_id = mail_filings.folder_id \
                               AND f.from_uid = mail_filings.uid)",
                    params![filing, uid],
                )?;
                // Kept, so a sync that began before can't bring the mail back there, and never learned from.
                tx.execute(
                    "UPDATE mail_filings SET undone = 1, from_folder_id = ?2, from_uid = ?3 WHERE id = ?1",
                    params![filing, group.from.id, item.uid],
                )?;
            }
            None => note(&tx, press, group, item, uid)?,
        }
        let Some(mail) = item.mail else { continue };
        match uid {
            Some(uid) => {
                // The sync can have been faster and have read it there already.
                tx.execute(
                    "DELETE FROM mail_messages WHERE folder_id = ?1 AND uid = ?2 AND id <> ?3",
                    params![group.to.id, uid, mail],
                )?;
                tx.execute(
                    "UPDATE mail_messages SET folder_id = ?2, uid = ?3 WHERE id = ?1",
                    params![mail, group.to.id, uid],
                )?;
                now_marked(&tx, item)?;
            }
            None => {
                tx.execute("DELETE FROM mail_messages WHERE id = ?1", [mail])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

/// The same for a Gmail account, once Gmail changed the labels of `items`: each wears the group's other
/// label now, and not the first one, unless that was there before the press this takes back. Out of the bin it
/// has the labels Gmail says it has `now`: PM keeps none of a mail that lies there.
pub fn relabelled(
    conn: &Connection,
    press: i64,
    group: &Group,
    items: &[Item],
    now: &[String],
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    let role = |place: &Place| -> Result<Option<Role>> {
        Ok(self::place(&tx, place.id)?.map(|(_, role, _)| role))
    };
    let into_bin = role(&group.to)? == Some(Role::Trash);
    let out_of_bin = role(&group.from)? == Some(Role::Trash);
    for item in items {
        match item.undoes {
            Some(filing) => {
                tx.execute("UPDATE mail_filings SET undone = 1 WHERE id = ?1", [filing])?;
            }
            None => note(&tx, press, group, item, None)?,
        }
        // Gone from PM's copy meanwhile: a label needs its mail.
        let Some(mail) = item.mail.filter(|m| has_row(&tx, *m)) else {
            continue;
        };
        if into_bin {
            store::put_away(&tx, mail, group.to.id)?;
        } else {
            if out_of_bin {
                store::bring_home(&tx, mail, &group.source_id, now)?;
            } else if item.leaves(group) {
                store::take_off(&tx, mail, group.from.id)?;
            }
            if !group.to.path.is_empty() {
                store::wear(&tx, mail, group.to.id)?;
            }
        }
        now_marked(&tx, item)?;
    }
    tx.commit()?;
    Ok(())
}

/// The same for an Outlook account, once the mails lie in the group's other folder, each by the id it has now.
pub fn carried(
    conn: &Connection,
    press: i64,
    group: &Group,
    items: &[(&Item, String)],
) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (item, now) in items {
        match item.undoes {
            Some(filing) => {
                tx.execute("UPDATE mail_filings SET undone = 1 WHERE id = ?1", [filing])?;
            }
            None => note(&tx, press, group, item, None)?,
        }
        // A press is taken back by the id, so this one and those before it have to know the new one.
        if let Some(was) = item.remote_id.as_ref().filter(|was| *was != now) {
            tx.execute(
                "UPDATE mail_filings SET remote_id = ?2 WHERE remote_id = ?1",
                params![was, now],
            )?;
        }
        // Gone from PM's copy meanwhile: the next pass reads it where it lies.
        let Some(mail) = item.mail.filter(|m| has_row(&tx, *m)) else {
            continue;
        };
        store::lay_in(&tx, mail, group.to.id, now)?;
        now_marked(&tx, item)?;
    }
    tx.commit()?;
    Ok(())
}

fn has_row(conn: &Connection, mail: i64) -> bool {
    conn.query_row("SELECT 1 FROM mail_messages WHERE id = ?1", [mail], |_| {
        Ok(())
    })
    .is_ok()
}

fn note(conn: &Connection, press: i64, group: &Group, item: &Item, uid: Option<u32>) -> Result<()> {
    let known = item
        .mail
        .map(|mail| {
            conn.query_row(
                "SELECT from_address, list_id, subject, message_id FROM mail_messages WHERE id = ?1",
                [mail],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()
        })
        .transpose()?
        .flatten();
    // Gone from PM's copy while the server was moving it: nothing to say of it.
    let Some((sender, list, subject, message_id)) = known else {
        return Ok(());
    };
    conn.execute(
        "INSERT INTO mail_filings(press, folder_id, uid, from_folder_id, from_uid, message_id, sender, \
             list_id, subject_key, marked_seen, remote_id, had_it) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            press,
            group.to.id,
            uid,
            group.from.id,
            // PM's own number for a Gmail or Outlook mail, which another mail can get later.
            item.remote_id.is_none().then_some(item.uid),
            message_id,
            sender,
            list,
            learn::subject_key(&subject),
            item.mark == Some(true),
            item.remote_id,
            item.had_it,
        ],
    )?;
    Ok(())
}

/// A rule moved these, and not the person by hand.
pub fn was_a_rule(conn: &Connection, press: i64) -> Result<()> {
    conn.execute(
        "UPDATE mail_filings SET by_rule = 1 WHERE press = ?1",
        [press],
    )?;
    Ok(())
}

/// What a rule that marks mail read has to ask for.
const TO_READ: &str = "iif(m.seen = 0, 1, NULL)";

/// Of these mails of an account the ones the server has as unread, by the folder they are in.
pub fn unread_of(
    conn: &Connection,
    source_id: &str,
    mails: &[i64],
) -> Result<Vec<(Place, Vec<Item>)>> {
    by_folder(conn, source_id, mails, TO_READ)
}

/// Of these mails of an account the ones with a `mark` to set, by the folder they are in.
fn by_folder(
    conn: &Connection,
    source_id: &str,
    mails: &[i64],
    mark: &str,
) -> Result<Vec<(Place, Vec<Item>)>> {
    let mut of_one = conn.prepare(&format!(
        "SELECT m.id, m.uid, m.remote_id, {mark}, m.folder_id \
           FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
          WHERE m.id = ?1 AND f.source_id = ?2 AND {mark} IS NOT NULL"
    ))?;
    let mut out: Vec<(Place, Vec<Item>)> = Vec::new();
    for mail in mails {
        let found = of_one
            .query_row(params![mail, source_id], |r| {
                Ok((to_mark(r)?, r.get::<_, i64>(4)?))
            })
            .optional()?;
        let Some((item, folder)) = found else {
            continue;
        };
        if let Some((_, items)) = out.iter_mut().find(|(p, _)| p.id == folder) {
            items.push(item);
        } else if let Some((_, _, place)) = place(conn, folder)? {
            out.push((place, vec![item]));
        }
    }
    Ok(out)
}

/// A mail whose read mark is to be set, out of its row, number, the provider's id and the mark.
fn to_mark(r: &rusqlite::Row<'_>) -> rusqlite::Result<Item> {
    Ok(Item {
        mail: Some(r.get(0)?),
        uid: r.get(1)?,
        remote_id: r.get(2)?,
        had_it: false,
        mark: r.get(3)?,
        undoes: None,
    })
}

/// What the server still has to be told of a mail: that it was read (1), that it is unread again (0), or
/// nothing. [`store::put_opened`] writes it.
const OWED: &str = "CASE WHEN m.seen = 0 AND m.opened_at <> '' THEN 1 \
                         WHEN m.seen = 1 AND m.opened_at = '' THEN 0 END";

/// The mails of an account whose mailbox wasn't told yet what the person did with them, by the folder they are
/// in: of all its mail, or `among` these.
pub fn owed(
    conn: &Connection,
    source_id: &str,
    among: Option<&[i64]>,
) -> Result<Vec<(Place, Vec<Item>)>> {
    if let Some(mails) = among {
        return by_folder(conn, source_id, mails, OWED);
    }
    let folders: Vec<i64> = conn
        .prepare("SELECT id FROM mail_folders WHERE source_id = ?1 ORDER BY id")?
        .query_map([source_id], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    let mut of_one = conn.prepare(&format!(
        "SELECT m.id, m.uid, m.remote_id, {OWED} FROM mail_messages m \
          WHERE m.folder_id = ?1 AND {OWED} IS NOT NULL"
    ))?;
    let mut out: Vec<(Place, Vec<Item>)> = Vec::new();
    for folder in folders {
        let items: Vec<Item> = of_one
            .query_map([folder], to_mark)?
            .collect::<std::result::Result<_, _>>()?;
        if items.is_empty() {
            continue;
        }
        if let Some((_, _, place)) = place(conn, folder)? {
            out.push((place, items));
        }
    }
    Ok(out)
}

/// These mails by the account they are in, as far as its mailbox can be told.
pub fn to_tell(conn: &Connection, mails: &[i64]) -> Result<HashMap<String, Vec<i64>>> {
    let can: HashSet<String> = store::accounts(conn)?
        .into_iter()
        .filter(can_mark)
        .map(|a| a.source_id)
        .collect();
    let mut out: HashMap<String, Vec<i64>> = HashMap::new();
    let mut of_one = conn.prepare(
        "SELECT f.source_id FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id WHERE m.id = ?1",
    )?;
    for mail in mails {
        let its: Option<String> = of_one.query_row([mail], |r| r.get(0)).optional()?;
        if let Some(its) = its.filter(|s| can.contains(s)) {
            out.entry(its).or_default().push(*mail);
        }
    }
    Ok(out)
}

/// The server has a mail marked like this now. Whoever did the opposite while it was being told is heard: then
/// the server is owed that.
fn now_marked(conn: &Connection, item: &Item) -> Result<()> {
    let sql = match item.mark {
        None => return Ok(()),
        Some(true) => {
            "UPDATE mail_messages SET seen = 1, \
                    opened_at = CASE WHEN seen = 0 AND opened_at IS NULL THEN '' ELSE opened_at END \
              WHERE id = ?1"
        }
        Some(false) => {
            "UPDATE mail_messages SET seen = 0, opened_at = NULLIF(opened_at, '') WHERE id = ?1"
        }
    };
    conn.execute(sql, [item.mail])?;
    Ok(())
}

/// [`now_marked`] for several.
pub fn are_marked(conn: &Connection, items: &[&Item]) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for item in items {
        now_marked(&tx, item)?;
    }
    Ok(tx.commit()?)
}

/// Let go of mails the server doesn't have in their folder any more.
pub fn forget(conn: &Connection, items: &[&Item]) -> Result<()> {
    for item in items {
        conn.execute("DELETE FROM mail_messages WHERE id = ?1", [item.mail])?;
    }
    Ok(())
}

// --- what goes where ------------------------------------------------------------------------------------

/// What PM expects of a mail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Expected {
    /// The folder it most likely belongs in, when that is clear.
    pub guess: Option<Guess>,
    /// The folders of mail like it, the likeliest first: where a list to pick from starts.
    pub likely: Vec<i64>,
}

/// A mail in an inbox that was read and has a folder PM expects.
#[derive(Clone, Serialize)]
pub struct Ready {
    pub id: i64,
    pub source_id: String,
    pub from: Party,
    pub subject: String,
    pub received_at: String,
    pub guess: Guess,
}

/// What a guess is made from.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Known {
    source_id: String,
    sender: String,
    list: Option<String>,
    key: String,
}

/// How an earlier mail was found: as the person's own press or not, its row there, and its folder.
type FoundAs = (bool, i64, i64);

/// Where a company's mail lies: the folder, how much of it, and when the newest came.
type Lies = Vec<(i64, usize, String)>;

/// Works out what is expected of many mails, reading what is the same for several of them once.
struct Expecting<'c> {
    conn: &'c Connection,
    known: HashMap<Known, Expected>,
    /// By account, then by company.
    companies: HashMap<String, HashMap<String, Lies>>,
    /// By account, the folders mail can be filed in.
    holds: HashMap<String, HashSet<i64>>,
}

impl<'c> Expecting<'c> {
    fn new(conn: &'c Connection) -> Self {
        Expecting {
            conn,
            known: HashMap::new(),
            companies: HashMap::new(),
            holds: HashMap::new(),
        }
    }

    fn of(&mut self, mail: Known) -> Result<Expected> {
        if let Some(expected) = self.known.get(&mail) {
            return Ok(expected.clone());
        }
        let mut past = self.of_the_sender(&mail)?;
        if past.is_empty() {
            past = self.of_the_company(&mail)?;
        }
        if !self.holds.contains_key(&mail.source_id) {
            let read = self
                .conn
                .prepare(&format!(
                    "SELECT id FROM mail_folders WHERE source_id = ?1 AND role IN {CAN_HOLD}"
                ))?
                .query_map([&mail.source_id], |r| r.get(0))?
                .collect::<std::result::Result<_, _>>()?;
            self.holds.insert(mail.source_id.clone(), read);
        }
        let holds: &HashSet<i64> = &self.holds[&mail.source_id];
        let expected = Expected {
            // Put back in the inbox by hand counts too: then no folder is expected.
            guess: learn::guess(&past).filter(|g| holds.contains(&g.folder)),
            likely: learn::ranked(&past)
                .into_iter()
                .filter(|f| holds.contains(f))
                .take(3)
                .collect(),
        };
        self.known.insert(mail, expected.clone());
        Ok(expected)
    }

    /// The earlier mail of the sender or list: what the person filed, and what lies in the folders.
    fn of_the_sender(&self, mail: &Known) -> Result<Vec<Past>> {
        if mail.sender.is_empty() && mail.list.is_none() {
            return Ok(Vec::new());
        }
        let like = |key: &str| {
            if !key.is_empty() && key == mail.key {
                Like::Subject
            } else {
                Like::Sender
            }
        };
        // By its id, since a mail of this sender on this list is found twice.
        // With its folder, since a Gmail mail can be in two.
        let mut past: HashMap<FoundAs, (String, Past)> = HashMap::new();
        // The folders of a mail: the one it lies in, or its labels.
        let (folder, its_folders) = if has_labels(&mail.source_id) {
            (
                "l.folder_id",
                "CROSS JOIN mail_labels l ON l.message_id = m.id \
                 CROSS JOIN mail_folders d ON d.id = l.folder_id",
            )
        } else {
            (
                "m.folder_id",
                "CROSS JOIN mail_folders d ON d.id = m.folder_id",
            )
        };
        for (column, who) in [
            ("sender", Some(&mail.sender)),
            ("list_id", mail.list.as_ref()),
        ] {
            let Some(who) = who.filter(|w| !w.is_empty()) else {
                continue;
            };
            let of_the_mail = if column == "sender" {
                "from_address"
            } else {
                column
            };
            for (own, sql) in [
                (
                    true,
                    format!(
                        "SELECT f.id, f.filed_at, f.folder_id, f.subject_key FROM mail_filings f \
                           JOIN mail_folders d ON d.id = f.folder_id \
                          WHERE f.{column} = ?1 AND d.source_id = ?2 AND f.undone = 0 AND f.by_rule = 0 \
                            AND d.role <> 'trash' \
                          ORDER BY f.filed_at DESC LIMIT ?3"
                    ),
                ),
                (
                    false,
                    // CROSS: by date from the index, whatever the planner thinks of the folders.
                    format!(
                        "SELECT m.id, m.received_at, {folder}, m.subject FROM mail_messages m \
                          {its_folders} \
                          WHERE m.{of_the_mail} = ?1 AND d.source_id = ?2 AND d.role IN {CAN_HOLD} \
                          ORDER BY m.received_at DESC LIMIT ?3"
                    ),
                ),
            ] {
                let mut stmt = self.conn.prepare_cached(&sql)?;
                let mut rows = stmt.query(params![who, mail.source_id, EARLIER as i64])?;
                while let Some(r) = rows.next()? {
                    let (id, folder): (i64, i64) = (r.get(0)?, r.get(2)?);
                    let words: String = r.get(3)?;
                    let like = if own {
                        like(&words)
                    } else {
                        like(&learn::subject_key(&words))
                    };
                    past.insert((own, id, folder), (r.get(1)?, Past { folder, like, own }));
                }
            }
        }
        let mut past: Vec<(FoundAs, (String, Past))> = past.into_iter().collect();
        past.sort_by(|(a_id, a), (b_id, b)| b.0.cmp(&a.0).then(b_id.cmp(a_id)));
        Ok(past.into_iter().map(|(_, (_, p))| p).collect())
    }

    /// The mail of other addresses of the sender's company.
    fn of_the_company(&mut self, mail: &Known) -> Result<Vec<Past>> {
        let Some(company) = learn::company(&mail.sender) else {
            return Ok(Vec::new());
        };
        if !self.companies.contains_key(&mail.source_id) {
            let read = self.companies_of(&mail.source_id)?;
            self.companies.insert(mail.source_id.clone(), read);
        }
        let lies = self
            .companies
            .get(&mail.source_id)
            .and_then(|all| all.get(company));
        Ok(lies
            .into_iter()
            .flatten()
            .flat_map(|(folder, count, _)| {
                let one = Past {
                    folder: *folder,
                    like: Like::Company,
                    own: false,
                };
                std::iter::repeat_n(one, (*count).min(EARLIER))
            })
            .collect())
    }

    fn companies_of(&self, source_id: &str) -> Result<HashMap<String, Lies>> {
        let mut out: HashMap<String, Lies> = HashMap::new();
        let mut stmt = self.conn.prepare(&if has_labels(source_id) {
            format!(
                "SELECT m.from_address, l.folder_id, COUNT(*), MAX(m.received_at) \
                   FROM mail_messages m INDEXED BY idx_mail_messages_sender \
                  CROSS JOIN mail_labels l ON l.message_id = m.id \
                  CROSS JOIN mail_folders d ON d.id = l.folder_id \
                  WHERE d.source_id = ?1 AND d.role IN {CAN_HOLD} \
                  GROUP BY m.from_address, l.folder_id"
            )
        } else {
            format!(
                "SELECT m.from_address, m.folder_id, COUNT(*), MAX(m.received_at) \
                   FROM mail_messages m INDEXED BY idx_mail_messages_sender \
                  CROSS JOIN mail_folders d ON d.id = m.folder_id \
                  WHERE d.source_id = ?1 AND d.role IN {CAN_HOLD} \
                  GROUP BY m.from_address, m.folder_id"
            )
        })?;
        let rows = stmt.query_map([source_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)? as usize,
                r.get::<_, String>(3)?,
            ))
        })?;
        for row in rows {
            let (address, folder, count, newest) = row?;
            if let Some(company) = learn::company(&address) {
                out.entry(company.to_string())
                    .or_default()
                    .push((folder, count, newest));
            }
        }
        for lies in out.values_mut() {
            lies.sort_by(|a, b| b.2.cmp(&a.2));
        }
        Ok(out)
    }
}

/// What PM expects of each of these mails, by its id.
pub fn expected(conn: &Connection, ids: &[i64]) -> Result<HashMap<i64, Expected>> {
    let can_file = that_can_file(conn)?;
    let mut expecting = Expecting::new(conn);
    let mut out = HashMap::new();
    for id in ids {
        let known = conn
            .prepare_cached(
                "SELECT d.source_id, m.from_address, m.list_id, m.subject FROM mail_messages m \
                   JOIN mail_folders d ON d.id = m.folder_id WHERE m.id = ?1",
            )?
            .query_row([id], |r| {
                Ok(Known {
                    source_id: r.get(0)?,
                    sender: r.get(1)?,
                    list: r.get(2)?,
                    key: learn::subject_key(&r.get::<_, String>(3)?),
                })
            })
            .optional()?;
        if let Some(known) = known.filter(|k| can_file.contains(&k.source_id)) {
            out.insert(*id, expecting.of(known)?);
        }
    }
    Ok(out)
}

/// The folder PM expects the mail of each of these senders in, whatever its subject.
pub fn folders_for(
    conn: &Connection,
    source_id: &str,
    senders: &[(String, Option<String>)],
) -> Result<Vec<Option<i64>>> {
    let mut expecting = Expecting::new(conn);
    senders
        .iter()
        .map(|(sender, list)| {
            let known = Known {
                source_id: source_id.to_string(),
                sender: sender.clone(),
                list: list.clone(),
                key: String::new(),
            };
            Ok(expecting.of(known)?.guess.map(|g| g.folder))
        })
        .collect()
}

/// The read mail of the inboxes that PM expects in a folder, newest first.
pub fn ready(conn: &Connection) -> Result<Vec<Ready>> {
    let mut expecting = Expecting::new(conn);
    let inboxes: Vec<(i64, String)> = conn
        .prepare("SELECT id, source_id FROM mail_folders WHERE role = 'inbox'")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    const READ: &str = "COALESCE(m.opened_at <> '', m.seen = 1) \
                        ORDER BY m.received_at DESC, m.id DESC LIMIT ?2";
    const SAID: &str = "m.id, m.from_name, m.from_address, m.subject, m.received_at, m.list_id";
    let can_file = that_can_file(conn)?;
    let mut out = Vec::new();
    for (inbox, source_id) in inboxes.into_iter().filter(|(_, s)| can_file.contains(s)) {
        // Each inbox by itself, so the index gives the newest and the rest of a large one isn't read.
        let mut stmt = conn.prepare_cached(&if has_labels(&source_id) {
            format!(
                "SELECT {SAID} FROM mail_labels l CROSS JOIN mail_messages m ON m.id = l.message_id \
                  WHERE l.folder_id = ?1 AND {READ}"
            )
        } else {
            format!("SELECT {SAID} FROM mail_messages m WHERE m.folder_id = ?1 AND {READ}")
        })?;
        let mut rows = stmt.query(params![inbox, LOOKED_THROUGH as i64])?;
        let mut found = 0;
        while let Some(r) = rows.next()? {
            let (address, subject): (String, String) = (r.get(2)?, r.get(3)?);
            let known = Known {
                source_id: source_id.clone(),
                sender: address.clone(),
                list: r.get(5)?,
                key: learn::subject_key(&subject),
            };
            let Some(guess) = expecting.of(known)?.guess else {
                continue;
            };
            out.push(Ready {
                id: r.get(0)?,
                source_id: source_id.clone(),
                from: Party {
                    name: r.get(1)?,
                    address,
                },
                subject,
                received_at: r.get(4)?,
                guess,
            });
            found += 1;
            if found == READY {
                break;
            }
        }
    }
    out.sort_by(|a, b| (&b.received_at, b.id).cmp(&(&a.received_at, a.id)));
    out.truncate(READY);
    Ok(out)
}

/// The folder of an account that is called this, whatever its capitals.
pub fn folder_called(conn: &Connection, source_id: &str, name: &str) -> Result<Option<i64>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT id, name FROM mail_folders WHERE source_id = ?1 AND role IN {CAN_HOLD}"
    ))?;
    let all = stmt
        .query_map([source_id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let wanted = name.to_lowercase();
    Ok(all
        .into_iter()
        .find(|(_, n)| n.to_lowercase() == wanted)
        .map(|(id, _)| id))
}

/// The folder with this path at the server, when mail can be filed there.
pub fn folder_at(conn: &Connection, source_id: &str, path: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            &format!(
                "SELECT id FROM mail_folders WHERE source_id = ?1 AND path = ?2 AND role IN {CAN_HOLD}"
            ),
            params![source_id, path],
            |r| r.get(0),
        )
        .optional()?)
}
