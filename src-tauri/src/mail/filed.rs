// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person filed where: the only code that reads or writes `mail_filings`, and the half of
//! filing that is in PM's copy. Which mails a press means, what PM's copy becomes once the server has
//! moved them, how a press is taken back, and what [`learn`](super::learn) has to go on. No network.
//!
//! A row is one mail that one press moved. It says the sender, the list and how the subject began, so
//! PM knows next time, and the numbers the mail had and has, so a press can be undone and a sync that
//! began before it can't bring the mail back.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::imap::Moved;
use super::learn::{self, Guess, Like, Past};
use super::store::{Role, ICLOUD_ID_PREFIX};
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

/// Whether PM can file mail of this account: only where [`filing`](super::filing) knows how to move it.
/// The one place that says so. Elsewhere PM expects no folder, shows no button and refuses a press.
pub fn can_file(source_id: &str) -> bool {
    source_id.starts_with(ICLOUD_ID_PREFIX)
}

pub fn must_file(source_id: &str) -> Result<()> {
    if can_file(source_id) {
        return Ok(());
    }
    Err(Error::Other(
        "PM can't move mail in this account yet.".into(),
    ))
}

// --- which mails, and where to ---------------------------------------------------------------------------

/// One mail to one folder, as the page asks for it.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Wanted {
    pub id: i64,
    pub folder: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub id: i64,
    pub path: String,
    pub validity: Option<u64>,
}

/// One mail of a [`Group`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    /// Its row in PM's copy. A mail that is moved back may have none yet.
    pub mail: Option<i64>,
    pub uid: u32,
    /// The read mark to set on the way: a mail read in PM is read once it is filed, and undoing that
    /// makes it unread again.
    pub mark: Option<bool>,
    /// The filing this takes back.
    pub undoes: Option<i64>,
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
fn place(conn: &Connection, id: i64) -> Result<Option<(String, Role, Place)>> {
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
    let mut out = Vec::new();
    let mut taken = HashSet::new();
    for w in wanted {
        let found: Option<(i64, u32, bool)> = conn
            .query_row(
                "SELECT folder_id, uid, seen = 0 AND opened_at IS NOT NULL FROM mail_messages \
                  WHERE id = ?1",
                [w.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((folder, uid, read_here)) = found else {
            continue;
        };
        let (to_source, role, to) = place(conn, w.folder)?
            .ok_or_else(|| Error::Other("That folder isn't in PM any more.".into()))?;
        let Some((source_id, _, from)) = place(conn, folder)? else {
            continue;
        };
        if source_id != to_source {
            return Err(Error::Other(
                "A mail can only go to a folder of its own account.".into(),
            ));
        }
        must_file(&source_id)?;
        if role == Role::Sent {
            return Err(Error::Other("PM doesn't file mail in Sent.".into()));
        }
        if from.id != to.id && taken.insert(w.id) {
            let item = Item {
                mail: Some(w.id),
                uid,
                mark: read_here.then_some(true),
                undoes: None,
            };
            add(&mut out, &source_id, from, to, item);
        }
    }
    Ok(out)
}

/// A row of a press: its id, the folder it put the mail in and took it from, the mail's number there, and
/// whether filing marked it read.
type Row = (i64, i64, Option<i64>, Option<u32>, bool);

/// The way back of a press: what is still where it put it. Also how many mails PM can't take back,
/// because it doesn't know what they are called there.
pub fn groups_back(conn: &Connection, press: i64) -> Result<(Vec<Group>, usize)> {
    let rows: Vec<Row> = conn
        .prepare(
            "SELECT f.id, f.folder_id, f.from_folder_id, \
                    COALESCE(f.uid, (SELECT MAX(m.uid) FROM mail_messages m \
                                      WHERE m.folder_id = f.folder_id AND m.message_id = f.message_id)), \
                    f.marked_seen \
               FROM mail_filings f WHERE f.press = ?1 AND f.undone = 0 ORDER BY f.id",
        )?
        .query_map([press], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    let (mut out, mut stuck) = (Vec::new(), 0);
    for (filing, there, back, uid, marked) in rows {
        let (Some(back), Some(uid)) = (back, uid) else {
            stuck += 1;
            continue;
        };
        let (Some((source_id, _, from)), Some((_, _, to))) =
            (place(conn, there)?, place(conn, back)?)
        else {
            stuck += 1;
            continue;
        };
        let mail = conn
            .query_row(
                "SELECT id FROM mail_messages WHERE folder_id = ?1 AND uid = ?2",
                params![there, uid],
                |r| r.get(0),
            )
            .optional()?;
        let item = Item {
            mail,
            uid,
            mark: marked.then_some(false),
            undoes: Some(filing),
        };
        add(&mut out, &source_id, from, to, item);
    }
    Ok((out, stuck))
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
                    "UPDATE mail_messages SET folder_id = ?2, uid = ?3, seen = COALESCE(?4, seen) \
                      WHERE id = ?1",
                    params![mail, group.to.id, uid, item.mark],
                )?;
            }
            None => {
                tx.execute("DELETE FROM mail_messages WHERE id = ?1", [mail])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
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
             list_id, subject_key, marked_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            press,
            group.to.id,
            uid,
            group.from.id,
            item.uid,
            message_id,
            sender,
            list,
            learn::subject_key(&subject),
            item.mark == Some(true),
        ],
    )?;
    Ok(())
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
        let mut past: HashMap<(bool, i64), (String, Past)> = HashMap::new();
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
                          WHERE f.{column} = ?1 AND d.source_id = ?2 AND f.undone = 0 \
                          ORDER BY f.filed_at DESC LIMIT ?3"
                    ),
                ),
                (
                    false,
                    // CROSS: by date from the index, whatever the planner thinks of the folders.
                    format!(
                        "SELECT m.id, m.received_at, m.folder_id, m.subject FROM mail_messages m \
                          CROSS JOIN mail_folders d ON d.id = m.folder_id \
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
                    past.insert((own, id), (r.get(1)?, Past { folder, like, own }));
                }
            }
        }
        let mut past: Vec<((bool, i64), (String, Past))> = past.into_iter().collect();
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
        let mut stmt = self.conn.prepare(&format!(
            "SELECT m.from_address, m.folder_id, COUNT(*), MAX(m.received_at) \
               FROM mail_messages m INDEXED BY idx_mail_messages_sender \
              CROSS JOIN mail_folders d ON d.id = m.folder_id \
              WHERE d.source_id = ?1 AND d.role IN {CAN_HOLD} GROUP BY m.from_address, m.folder_id"
        ))?;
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
        if let Some(known) = known.filter(|k| can_file(&k.source_id)) {
            out.insert(*id, expecting.of(known)?);
        }
    }
    Ok(out)
}

/// The read mail of the inboxes that PM expects in a folder, newest first.
pub fn ready(conn: &Connection) -> Result<Vec<Ready>> {
    let mut expecting = Expecting::new(conn);
    let inboxes: Vec<(i64, String)> = conn
        .prepare("SELECT id, source_id FROM mail_folders WHERE role = 'inbox'")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<_, _>>()?;
    // Each inbox by itself, so the index gives the newest and the rest of a large one isn't read.
    let mut stmt = conn.prepare(
        "SELECT id, from_name, from_address, subject, received_at, list_id FROM mail_messages \
          WHERE folder_id = ?1 AND (seen = 1 OR opened_at IS NOT NULL) \
          ORDER BY received_at DESC, id DESC LIMIT ?2",
    )?;
    let mut out = Vec::new();
    for (inbox, source_id) in inboxes.into_iter().filter(|(_, s)| can_file(s)) {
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
