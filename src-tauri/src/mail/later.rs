// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What the person did with their mail while there was no connection, and what becomes of it once there is one
//! (INVARIANTS.md I-64): the only code that reads or writes `mail_later` and `mail_later_was`. No network:
//! [`filing`](super::filing) does the moving.
//!
//! **PM shows what was pressed, and a sync finds what the server has.** A press that can't be told yet is kept
//! as a row for each mail, and [`lay`] puts the mail where it goes in PM's copy, so every list, count and
//! search has it there without knowing of any of this. Where the mail truly lies stands in `mail_later_was`.
//! Whatever brings the copy to what the server says does so [`in_truth`], where nothing is laid. There are two
//! such places: `AppStore::with`, which every pass and every move goes through, and the functions here.
//!
//! **In what order.** An account is read first, and only then told ([`due`]). So PM knows when a mail was moved
//! or deleted somewhere else meanwhile, and doesn't overrule that: the press stays here as [`Stuck`], the mail
//! is shown where it lies, and the person says which of the two it is to be ([`decide`]). A press that says
//! what has happened anyway is over.
//!
//! In a mailbox with folders only the last place a mail was put counts. In one with labels the presses go out
//! one by one.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::filed::{self, Group, Item, Place};
use super::imap::MailError;
use super::store::{Role, GMAIL_ID_PREFIX};
use crate::error::{Error, Result};

/// How often PM tries what a server refuses before it asks the person.
const TRIES: i64 = 3;
/// A mail that is only laid in a folder has no number there. These are out of the way of the numbers servers
/// give, and nothing asks a server for them.
const NO_NUMBER: i64 = u32::MAX as i64;

pub const NO_FOLDER_ANY_MORE: &str = "That folder isn't there any more.";

/// Why a press doesn't go out by itself. The owner of `mail_later.stuck`'s values (INVARIANTS.md I-12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stuck {
    /// The mail was moved somewhere else meanwhile.
    Elsewhere,
    /// It isn't in the mailbox any more.
    Gone,
    /// The server didn't do it.
    Refused,
}

impl Stuck {
    fn word(self) -> &'static str {
        match self {
            Stuck::Elsewhere => "elsewhere",
            Stuck::Gone => "gone",
            Stuck::Refused => "refused",
        }
    }

    fn read(word: &str) -> Stuck {
        // What PM doesn't know doesn't go out by itself either.
        [Stuck::Elsewhere, Stuck::Gone]
            .into_iter()
            .find(|s| s.word() == word)
            .unwrap_or(Stuck::Refused)
    }
}

/// A press on one mail that its mailbox doesn't know of yet.
#[derive(Debug, Clone)]
struct Later {
    id: i64,
    press: i64,
    mail: Option<i64>,
    message_id: Option<String>,
    from: Option<i64>,
    to: Option<i64>,
    had_it: bool,
    undoes: Option<i64>,
}

const ROW: &str = "SELECT id, press, mail, message_id, from_folder, to_folder, had_it, undoes, \
                          source_id FROM mail_later";

fn row(r: &Row<'_>) -> rusqlite::Result<Later> {
    Ok(Later {
        id: r.get(0)?,
        press: r.get(1)?,
        mail: r.get(2)?,
        message_id: r.get(3)?,
        from: r.get(4)?,
        to: r.get(5)?,
        had_it: r.get(6)?,
        undoes: r.get(7)?,
    })
}

fn has_labels(source_id: &str) -> bool {
    source_id.starts_with(GMAIL_ID_PREFIX)
}

/// Whether anything of an account waits, or stands still.
pub fn any(conn: &Connection, source_id: &str) -> Result<bool> {
    Ok(conn
        .prepare_cached("SELECT EXISTS (SELECT 1 FROM mail_later WHERE source_id = ?1)")?
        .query_row([source_id], |r| r.get(0))?)
}

/// Whether anything of an account goes out when it can.
pub fn waits(conn: &Connection, source_id: &str) -> Result<bool> {
    Ok(conn
        .prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM mail_later WHERE source_id = ?1 AND stuck IS NULL)",
        )?
        .query_row([source_id], |r| r.get(0))?)
}

// --- what is shown, and what is true ----------------------------------------------------------------------

/// Do something with PM's copy of an account as the server has it. In the caller's one guard of the store, so
/// nobody reads the copy in between.
pub fn in_truth<T>(
    conn: &Connection,
    source_id: &str,
    what: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    if !any(conn, source_id)? {
        return what(conn);
    }
    lift(conn, source_id)?;
    let done = what(conn);
    // Whatever came of it. Were PM closed here, the next pass lays them again.
    lay(conn, source_id)?;
    done
}

/// [`in_truth`] for every account something waits in.
pub fn in_truth_everywhere<T>(
    conn: &Connection,
    what: impl FnOnce(&Connection) -> Result<T>,
) -> Result<T> {
    let accounts: Vec<String> = conn
        .prepare("SELECT DISTINCT source_id FROM mail_later")?
        .query_map([], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    for source_id in &accounts {
        lift(conn, source_id)?;
    }
    let done = what(conn);
    for source_id in &accounts {
        lay(conn, source_id)?;
    }
    done
}

/// Put the mails of an account back where the server has them.
fn lift(conn: &Connection, source_id: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    lift_in(&tx, source_id)?;
    Ok(tx.commit()?)
}

fn lift_in(tx: &Connection, source_id: &str) -> Result<()> {
    let laid: Vec<(i64, i64, i64, String)> = tx
        .prepare_cached(
            "SELECT w.mail, w.folder_id, w.uid, w.labels FROM mail_later_was w \
               JOIN mail_folders f ON f.id = w.folder_id WHERE f.source_id = ?1",
        )?
        .query_map([source_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<std::result::Result<_, _>>()?;
    for (mail, folder, uid, labels) in laid {
        tx.execute(
            "UPDATE mail_messages SET folder_id = ?2, uid = ?3 WHERE id = ?1",
            [mail, folder, uid],
        )?;
        tx.execute("DELETE FROM mail_labels WHERE message_id = ?1", [mail])?;
        tx.execute(
            "INSERT INTO mail_labels(message_id, folder_id) \
             SELECT ?1, f.id FROM json_each(?2) l JOIN mail_folders f ON f.id = l.value",
            params![mail, labels],
        )?;
        tx.execute("DELETE FROM mail_later_was WHERE mail = ?1", [mail])?;
    }
    Ok(())
}

/// Put the mails of an account where the person put them. What came true meanwhile is over, and a mail that
/// isn't where it was taken from is left where it is.
fn lay(conn: &Connection, source_id: &str) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    // Were they laid already, they would seem to be where they go.
    lift_in(&tx, source_id)?;
    for chain in chains(&tx, source_id)? {
        let mut first = true;
        for step in steps(source_id, &chain) {
            let mail = match stands(&tx, source_id, &step)? {
                Stands::Ready(mail) => mail,
                Stands::Done => continue,
                _ => break,
            };
            if std::mem::take(&mut first) {
                tx.execute(
                    "INSERT INTO mail_later_was(mail, folder_id, uid, labels) \
                     SELECT m.id, m.folder_id, m.uid, \
                            (SELECT json_group_array(l.folder_id) FROM mail_labels l WHERE l.message_id = m.id) \
                       FROM mail_messages m WHERE m.id = ?1",
                    [mail],
                )?;
            }
            show(&tx, source_id, mail, &step)?;
        }
    }
    Ok(tx.commit()?)
}

/// What one step does to a mail in PM's copy.
fn show(conn: &Connection, source_id: &str, mail: i64, step: &Step) -> Result<()> {
    let put = |folder: i64| {
        conn.execute(
            "UPDATE mail_messages SET folder_id = ?2, uid = ?3 WHERE id = ?1",
            [mail, folder, NO_NUMBER - mail],
        )
    };
    let Some((_, role, to)) = step
        .to
        .map(|id| filed::place(conn, id))
        .transpose()?
        .flatten()
    else {
        return Ok(());
    };
    if !has_labels(source_id) {
        put(to.id)?;
        return Ok(());
    }
    if role == Role::Trash {
        conn.execute("DELETE FROM mail_labels WHERE message_id = ?1", [mail])?;
        put(to.id)?;
        return Ok(());
    }
    let (lies_in, home) = (folder_of(conn, mail)?, folder_for(conn, source_id, "all")?);
    if let Some(home) = home.filter(|home| lies_in != Some(*home)) {
        // Out of the bin. Which labels it had there only Gmail knows.
        put(home)?;
    }
    if !(step.undoes.is_some() && step.had_it) {
        conn.execute(
            "DELETE FROM mail_labels WHERE message_id = ?1 AND folder_id = ?2",
            params![mail, step.from],
        )?;
    }
    if role != Role::All {
        conn.execute(
            "INSERT OR IGNORE INTO mail_labels(message_id, folder_id) VALUES (?1, ?2)",
            [mail, to.id],
        )?;
    }
    Ok(())
}

fn folder_of(conn: &Connection, mail: i64) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached("SELECT folder_id FROM mail_messages WHERE id = ?1")?
        .query_row([mail], |r| r.get(0))
        .optional()?)
}

fn folder_for(conn: &Connection, source_id: &str, role: &str) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached(
            "SELECT id FROM mail_folders WHERE source_id = ?1 AND role = ?2 ORDER BY id LIMIT 1",
        )?
        .query_row([source_id, role], |r| r.get(0))
        .optional()?)
}

// --- the presses on one mail --------------------------------------------------------------------------------

/// What waits of an account, the presses on one mail together and in their order. A mail that has another row
/// in PM's copy since is found again.
fn chains(conn: &Connection, source_id: &str) -> Result<Vec<Vec<Later>>> {
    let rows: Vec<Later> = conn
        .prepare_cached(&format!(
            "{ROW} WHERE source_id = ?1 AND stuck IS NULL ORDER BY id"
        ))?
        .query_map([source_id], row)?
        .collect::<std::result::Result<_, _>>()?;
    let mut out: Vec<Vec<Later>> = Vec::new();
    for mut one in rows {
        if one.mail.is_none() {
            one.mail = found_again(conn, source_id, &one)?;
            conn.execute(
                "UPDATE mail_later SET mail = ?2 WHERE id = ?1",
                params![one.id, one.mail],
            )?;
        }
        let same = |chain: &&mut Vec<Later>| match one.mail {
            Some(mail) => chain[0].mail == Some(mail),
            None => chain[0].mail.is_none() && chain[0].message_id == one.message_id,
        };
        match out.iter_mut().find(same) {
            Some(chain) if one.mail.is_some() || one.message_id.is_some() => chain.push(one),
            _ => out.push(vec![one]),
        }
    }
    Ok(out)
}

/// The mail in PM's copy that has the same id of its own: where it was taken from, else where it goes, else
/// anywhere but among what the person wrote.
fn found_again(conn: &Connection, source_id: &str, one: &Later) -> Result<Option<i64>> {
    Ok(conn
        .prepare_cached(
            "SELECT m.id FROM mail_messages m JOIN mail_folders f ON f.id = m.folder_id \
              WHERE m.message_id = ?1 AND f.source_id = ?2 \
                AND (f.role NOT IN ('sent', 'drafts') OR f.id IN (?3, ?4)) \
              ORDER BY f.id IS ?3 DESC, f.id IS ?4 DESC, m.id DESC LIMIT 1",
        )?
        .query_row(params![one.message_id, source_id, one.from, one.to], |r| {
            r.get(0)
        })
        .optional()?)
}

/// One thing the server is asked to do with one mail.
#[derive(Debug, Clone)]
struct Step {
    press: i64,
    mail: Option<i64>,
    /// Where the mail was when it was pressed on, and where it goes.
    from: Option<i64>,
    to: Option<i64>,
    had_it: bool,
    undoes: Option<i64>,
    /// The rows this is the end of.
    rows: Vec<i64>,
}

/// What the presses on one mail come to: each by itself where mail has labels, else only the last place.
fn steps(source_id: &str, chain: &[Later]) -> Vec<Step> {
    let step = |from: &Later, last: &Later, rows: Vec<i64>| Step {
        press: last.press,
        mail: last.mail,
        from: from.from,
        to: last.to,
        had_it: last.had_it,
        undoes: last.undoes,
        rows,
    };
    if has_labels(source_id) {
        return chain
            .iter()
            .map(|one| step(one, one, vec![one.id]))
            .collect();
    }
    match (chain.first(), chain.last()) {
        (Some(first), Some(last)) => {
            vec![step(first, last, chain.iter().map(|one| one.id).collect())]
        }
        _ => Vec::new(),
    }
}

/// Where a mail is to what was asked for it.
#[derive(Debug, PartialEq, Eq)]
enum Stands {
    /// Where it was taken from, as this row.
    Ready(i64),
    /// What was asked for is so.
    Done,
    /// Somebody put it somewhere else.
    Elsewhere,
    Gone,
    /// The folder it goes to is gone.
    NoFolder,
}

fn stands(conn: &Connection, source_id: &str, step: &Step) -> Result<Stands> {
    let Some((_, to_role, to)) = step
        .to
        .map(|id| filed::place(conn, id))
        .transpose()?
        .flatten()
    else {
        return Ok(Stands::NoFolder);
    };
    let Some(mail) = step.mail else {
        return Ok(Stands::Gone);
    };
    let Some(lies_in) = folder_of(conn, mail)? else {
        return Ok(Stands::Gone);
    };
    if !has_labels(source_id) {
        return Ok(match lies_in {
            there if there == to.id => Stands::Done,
            there if Some(there) == step.from => Stands::Ready(mail),
            _ => Stands::Elsewhere,
        });
    }
    let role_of = |folder: i64| -> Result<Option<Role>> {
        Ok(filed::place(conn, folder)?.map(|(_, role, _)| role))
    };
    let lies = role_of(lies_in)?;
    let from = match step.from {
        Some(from) => role_of(from)?.map(|role| (from, role)),
        None => None,
    };
    if to_role == Role::Trash && lies == Some(Role::Trash) {
        return Ok(Stands::Done);
    }
    if matches!(from, Some((_, Role::Trash))) {
        return Ok(match lies {
            Some(Role::Trash) => Stands::Ready(mail),
            _ => Stands::Done,
        });
    }
    if lies != Some(Role::All) {
        return Ok(Stands::Elsewhere);
    }
    // No label leaves it, or the one that does is still on.
    let Some((from, _)) = from.filter(|(_, role)| *role != Role::All) else {
        let there = to_role != Role::Trash && filed::wears(conn, mail, to.id)?;
        return Ok(if there {
            Stands::Done
        } else {
            Stands::Ready(mail)
        });
    };
    if filed::wears(conn, mail, from)? {
        return Ok(Stands::Ready(mail));
    }
    if to_role == Role::All || (to_role != Role::Trash && filed::wears(conn, mail, to.id)?) {
        return Ok(Stands::Done);
    }
    Ok(match another_label(conn, mail)? {
        true => Stands::Elsewhere,
        // Only archived there: nothing speaks against the folder it was given here.
        false => Stands::Ready(mail),
    })
}

/// Whether a Gmail mail wears a label of the person's own.
fn another_label(conn: &Connection, mail: i64) -> Result<bool> {
    Ok(conn
        .prepare_cached(
            "SELECT EXISTS (SELECT 1 FROM mail_labels l JOIN mail_folders f ON f.id = l.folder_id \
                             WHERE l.message_id = ?1 AND f.role IN ('other', 'archive', 'inbox'))",
        )?
        .query_row([mail], |r| r.get(0))?)
}

// --- keeping and taking back ----------------------------------------------------------------------------------

/// Keep what a press asks for until the mailbox can be told. Answers the mails it is for, where PM has them.
/// Runs outside of [`in_truth`]: the groups say where the mails are as the person sees them.
pub fn keep(conn: &Connection, press: i64, groups: &[Group]) -> Result<Vec<i64>> {
    let tx = conn.unchecked_transaction()?;
    let mut kept = Vec::new();
    for group in groups {
        for item in &group.items {
            let known: Option<(Option<String>, String, String)> = match (item.mail, item.undoes) {
                (Some(mail), _) => tx
                    .query_row(
                        "SELECT message_id, COALESCE(NULLIF(from_name, ''), from_address), subject \
                           FROM mail_messages WHERE id = ?1",
                        [mail],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?,
                // Moved before, and not read there yet.
                (None, Some(filing)) => tx
                    .query_row(
                        "SELECT message_id, sender, '' FROM mail_filings WHERE id = ?1",
                        [filing],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?,
                (None, None) => None,
            };
            let Some((message_id, sender, subject)) = known else {
                continue;
            };
            // Where the person sees it, which a press that is taken back doesn't know.
            let from = match item.mail {
                Some(mail) if !has_labels(&group.source_id) => folder_of(&tx, mail)?,
                _ => None,
            };
            tx.execute(
                "INSERT INTO mail_later(source_id, press, mail, message_id, sender, subject, from_folder, \
                     to_folder, to_name, had_it, undoes) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, \
                         COALESCE((SELECT name FROM mail_folders WHERE id = ?8), ''), ?9, ?10)",
                params![
                    group.source_id,
                    press,
                    item.mail,
                    message_id,
                    sender,
                    subject,
                    from.unwrap_or(group.from.id),
                    group.to.id,
                    item.had_it,
                    item.undoes,
                ],
            )?;
            kept.extend(item.mail);
        }
    }
    tx.commit()?;
    let mut accounts: Vec<&str> = groups.iter().map(|g| g.source_id.as_str()).collect();
    accounts.sort_unstable();
    accounts.dedup();
    for source_id in accounts {
        lay(conn, source_id)?;
    }
    Ok(kept)
}

/// Take back what of a press the mailbox wasn't told yet: then it never is. Answers how many mails that was.
pub fn take_back(conn: &Connection, press: i64) -> Result<usize> {
    let rows = rows_of(conn, "press = ?1", press)?;
    drop_rows(conn, &rows)
}

/// Rows with the account of each.
fn rows_of(conn: &Connection, which: &str, value: i64) -> Result<Vec<(String, Later)>> {
    Ok(conn
        .prepare(&format!("{ROW} WHERE {which} ORDER BY id"))?
        .query_map([value], |r| Ok((r.get(8)?, row(r)?)))?
        .collect::<std::result::Result<_, _>>()?)
}

/// Let go of rows. What was pressed on the same mail after one of them then starts where that one did.
fn drop_rows(conn: &Connection, rows: &[(String, Later)]) -> Result<usize> {
    let tx = conn.unchecked_transaction()?;
    for (_, one) in rows {
        tx.execute(
            "UPDATE mail_later SET from_folder = ?2 WHERE id = ( \
                 SELECT MIN(n.id) FROM mail_later n WHERE n.id > ?1 AND n.mail = ?3) \
                AND from_folder IS ?4",
            params![one.id, one.from, one.mail, one.to],
        )?;
        tx.execute("DELETE FROM mail_later WHERE id = ?1", [one.id])?;
    }
    tx.commit()?;
    let mut accounts: Vec<&String> = rows.iter().map(|(source, _)| source).collect();
    accounts.sort_unstable();
    accounts.dedup();
    for source_id in accounts {
        lay(conn, source_id)?;
    }
    Ok(rows.len())
}

// --- telling the mailbox ---------------------------------------------------------------------------------------

/// Mails that one press has go the same way, with the rows that are through once they are there.
#[derive(Debug)]
pub struct Due {
    pub press: i64,
    pub group: Group,
    /// By the mail's row in PM.
    rows: Vec<(i64, Vec<i64>)>,
}

impl Due {
    fn every_row(&self) -> impl Iterator<Item = i64> + '_ {
        self.rows.iter().flat_map(|(_, rows)| rows.iter().copied())
    }
}

/// What the mailbox of an account is to be told next. Of a mail with several presses only the first step, as
/// where the next one starts is known after it.
pub fn due(conn: &Connection, source_id: &str) -> Result<Vec<Due>> {
    in_truth(conn, source_id, |conn| {
        let mut out: Vec<Due> = Vec::new();
        for chain in chains(conn, source_id)? {
            let Some(step) = next_step(conn, source_id, &chain)? else {
                continue;
            };
            let Stands::Ready(mail) = stands(conn, source_id, &step)? else {
                continue;
            };
            let Some(item) = filed::item(conn, mail, step.had_it, step.undoes)? else {
                continue;
            };
            let place = |id: Option<i64>| -> Result<Option<Place>> {
                let found = id.map(|id| filed::place(conn, id)).transpose()?.flatten();
                Ok(found.map(|(_, _, place)| place))
            };
            let from = match has_labels(source_id) {
                // A label that was deleted meanwhile leaves no mail any more.
                true => match place(step.from)? {
                    Some(from) => Some(from),
                    None => place(folder_for(conn, source_id, "all")?)?,
                },
                false => place(folder_of(conn, mail)?)?,
            };
            let (Some(from), Some(to)) = (from, place(step.to)?) else {
                continue;
            };
            match out.iter_mut().find(|d| {
                d.press == step.press && d.group.from.id == from.id && d.group.to.id == to.id
            }) {
                Some(due) => {
                    due.group.items.push(item);
                    due.rows.push((mail, step.rows));
                }
                None => out.push(Due {
                    press: step.press,
                    rows: vec![(mail, step.rows)],
                    group: Group {
                        source_id: source_id.to_string(),
                        from,
                        to,
                        items: vec![item],
                    },
                }),
            }
        }
        Ok(out)
    })
}

/// The first step of a mail that isn't over yet. Those that are go.
fn next_step(conn: &Connection, source_id: &str, chain: &[Later]) -> Result<Option<Step>> {
    for step in steps(source_id, chain) {
        if stands(conn, source_id, &step)? != Stands::Done {
            return Ok(Some(step));
        }
        through(conn, &step)?;
    }
    Ok(None)
}

/// What a step asked for is so.
fn through(conn: &Connection, step: &Step) -> Result<()> {
    if let Some(filing) = step.undoes {
        conn.execute("UPDATE mail_filings SET undone = 1 WHERE id = ?1", [filing])?;
    }
    for id in &step.rows {
        conn.execute("DELETE FROM mail_later WHERE id = ?1", [id])?;
    }
    Ok(())
}

/// The mailbox has these mails where they were to go. Whoever took the press back while it was on its way is
/// heard: then it is to be undone there too.
pub fn told(conn: &Connection, due: &Due, moved: &[i64]) -> Result<()> {
    let mut taken_back = false;
    for (mail, rows) in due.rows.iter().filter(|(mail, _)| moved.contains(mail)) {
        let mut still = 0;
        for id in rows {
            still += conn.execute("DELETE FROM mail_later WHERE id = ?1", [id])?;
        }
        let undo = due
            .group
            .items
            .iter()
            .any(|i| i.mail == Some(*mail) && i.undoes.is_some());
        taken_back |= still == 0 && !undo;
    }
    if taken_back {
        let back = filed::groups_back(conn, due.press)?;
        keep(conn, due.press, &back.groups)?;
    }
    lay(conn, &due.group.source_id)
}

/// The mailbox didn't take these. Without a connection that says nothing. What a server refuses is tried a few
/// times, and then the person is asked.
pub fn refused(conn: &Connection, due: &Due, why: MailError) -> Result<()> {
    let counts = !matches!(
        why,
        MailError::Offline | MailError::Busy | MailError::SignedOut | MailError::StoreChanged
    );
    for id in due.every_row() {
        conn.execute(
            "UPDATE mail_later SET why = ?2, tries = tries + ?3, \
                    stuck = CASE WHEN tries + ?3 >= ?4 THEN ?5 END \
              WHERE id = ?1",
            params![id, why.words(), counts, TRIES, Stuck::Refused.word()],
        )?;
    }
    lay(conn, &due.group.source_id)
}

/// After a pass that read all there was of an account: what doesn't go together with what happened there
/// stands still and waits for the person.
pub fn judge(conn: &Connection, source_id: &str) -> Result<()> {
    in_truth(conn, source_id, |conn| {
        for chain in chains(conn, source_id)? {
            let Some(step) = next_step(conn, source_id, &chain)? else {
                continue;
            };
            let into_bin = |id: i64| -> Result<bool> {
                Ok(filed::place(conn, id)?.is_some_and(|(_, role, _)| role == Role::Trash))
            };
            let (stuck, why) = match stands(conn, source_id, &step)? {
                Stands::Ready(_) | Stands::Done => continue,
                // Deleted here and gone there: that is what they wanted.
                Stands::Gone if step.to.map(into_bin).transpose()? == Some(true) => {
                    through(conn, &step)?;
                    continue;
                }
                Stands::Gone => (Stuck::Gone, None),
                Stands::Elsewhere => (Stuck::Elsewhere, None),
                Stands::NoFolder => (Stuck::Refused, Some(NO_FOLDER_ANY_MORE)),
            };
            // All that was pressed on this mail after it, too.
            for one in chain {
                conn.execute(
                    "UPDATE mail_later SET stuck = ?2, why = ?3 WHERE id = ?1",
                    params![one.id, stuck.word(), why],
                )?;
            }
        }
        Ok(())
    })
}

// --- what the person sees of it --------------------------------------------------------------------------------

/// A change that needs the person, or waits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Change {
    /// What [`decide`] takes.
    pub id: i64,
    pub source_id: String,
    /// The mail, while PM has it.
    pub mail: Option<i64>,
    pub from: String,
    pub subject: String,
    /// The folder the person put it in, and whether that is the bin or the archive.
    pub to: String,
    pub to_role: Option<Role>,
    /// Why it stands still. Without it the change goes out when it can.
    pub stuck: Option<Stuck>,
    /// Where the mail is now, when somebody moved it.
    pub now: Option<String>,
    pub now_role: Option<Role>,
    /// What the last try came to, in PM's own words.
    pub why: Option<String>,
    pub made_at: String,
}

/// The last press on each mail that its mailbox doesn't know of, the newest first.
pub fn changes(conn: &Connection) -> Result<Vec<Change>> {
    let labels = "(SELECT g.id FROM mail_labels l JOIN mail_folders g ON g.id = l.folder_id \
                    WHERE l.message_id = m.id AND g.role IN ('other', 'archive', 'inbox') \
                    ORDER BY g.role = 'inbox', g.id LIMIT 1)";
    let mut stmt = conn.prepare(&format!(
        "SELECT p.id, p.source_id, p.mail, p.sender, p.subject, COALESCE(t.name, p.to_name), t.role, \
                p.stuck, n.name, n.role, p.why, p.made_at \
           FROM mail_later p LEFT JOIN mail_folders t ON t.id = p.to_folder \
           LEFT JOIN mail_messages m ON m.id = p.mail AND p.stuck = 'elsewhere' \
           LEFT JOIN mail_folders n ON n.id = COALESCE({labels}, m.folder_id) \
          WHERE NOT EXISTS (SELECT 1 FROM mail_later x WHERE x.mail = p.mail AND x.id > p.id) \
          ORDER BY p.id DESC"
    ))?;
    let rows = stmt.query_map([], |r| {
        let role = |n: usize| -> rusqlite::Result<Option<Role>> {
            Ok(r.get::<_, Option<String>>(n)?.map(|w| Role::read(&w)))
        };
        Ok(Change {
            id: r.get(0)?,
            source_id: r.get(1)?,
            mail: r.get(2)?,
            from: r.get(3)?,
            subject: r.get(4)?,
            to: r.get(5)?,
            to_role: role(6)?,
            stuck: r.get::<_, Option<String>>(7)?.map(|w| Stuck::read(&w)),
            now: r.get(8)?,
            now_role: role(9)?,
            why: r.get(10)?,
            made_at: r.get(11)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<_, _>>()?)
}

/// The person says what becomes of a change that stands still: it goes out after all (`mine`), from wherever
/// the mail is now, or the mailbox keeps what it has. Answers the account it is in.
pub fn decide(conn: &Connection, id: i64, mine: bool) -> Result<Option<String>> {
    let rows = match rows_of(conn, "id = ?1", id)?.pop() {
        // Two presses, or it came true meanwhile.
        None => return Ok(None),
        Some((source, one)) => match one.mail {
            Some(mail) => rows_of(conn, "mail = ?1", mail)?,
            None => vec![(source, one)],
        },
    };
    let source_id = rows[0].0.clone();
    if !mine {
        drop_rows(conn, &rows)?;
        return Ok(Some(source_id));
    }
    in_truth(conn, &source_id, |conn| {
        let Some((_, last)) = rows.last() else {
            return Ok(());
        };
        let (Some(mail), Some(to)) = (last.mail, last.to) else {
            return Err(Error::Other(
                "This mail or its folder isn't there any more.".into(),
            ));
        };
        for (_, one) in &rows[..rows.len() - 1] {
            conn.execute("DELETE FROM mail_later WHERE id = ?1", [one.id])?;
        }
        if has_labels(&source_id) && folder_of(conn, mail)? == folder_for(conn, &source_id, "junk")?
        {
            return Err(Error::Other(
                "Gmail has this mail in Spam. PM doesn't take mail out of there.".into(),
            ));
        }
        // From where it is now. A Gmail mail leaves the label the person had it in, or the first of its own.
        let from = match has_labels(&source_id) {
            false => folder_of(conn, mail)?,
            true => filed::leaves_now(conn, mail, to)?,
        };
        conn.execute(
            "UPDATE mail_later SET from_folder = ?2, stuck = NULL, why = NULL, tries = 0, undoes = NULL \
              WHERE id = ?1",
            params![last.id, from],
        )?;
        Ok(())
    })?;
    Ok(Some(source_id))
}

/// Of these mails of a rule or a pile, leave out the ones the person moved themselves and the mailbox doesn't
/// know of.
pub fn leave_out(conn: &Connection, groups: &mut Vec<Group>) -> Result<()> {
    let mut waits = conn.prepare("SELECT EXISTS (SELECT 1 FROM mail_later WHERE mail = ?1)")?;
    for group in groups.iter_mut() {
        let mut keep = Vec::new();
        for item in group.items.drain(..) {
            if !waits.query_row([item.mail], |r| r.get(0))? {
                keep.push(item);
            }
        }
        group.items = keep;
    }
    groups.retain(|g| !g.items.is_empty());
    Ok(())
}

#[cfg(test)]
#[path = "later_tests.rs"]
mod tests;
