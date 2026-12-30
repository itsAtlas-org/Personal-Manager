// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What tidying up an inbox keeps (#1497): the piles of an inbox as the person sees them, those they left
//! alone, and the moves they said yes to, of which each goes on until it is through. The only code that
//! reads or writes `mail_tidying`, `mail_tidying_mails` and `mail_tidy_left`. No network, and nothing here
//! moves a mail: that is [`tidy`](crate::mail::tidy), with [`filing`](crate::mail::filing).

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::rules::in_inbox;
use super::waiting::{self, Waiting};
use super::{Party, Result, FROM, UNREAD};
use crate::error::Error;
use crate::mail::sync::stamp;
use crate::mail::{filed, learn, piles};

/// From when on a mail of somebody who wrote little is an old one.
const OLD_DAYS: i64 = 365;
/// How long a finished move is shown, to be taken back.
const SHOWN_DAYS: i64 = 7;
/// The mails of an open pile that are read at once.
pub const AT_ONCE: usize = 100;

/// A pile of an inbox, with where PM would put it.
#[derive(Debug, Clone, Serialize)]
pub struct Heap {
    pub who: String,
    pub kind: piles::Kind,
    pub name: String,
    pub mails: Vec<i64>,
    pub unread: usize,
    pub senders: usize,
    pub newest: String,
    pub oldest: String,
    /// A folder there is, when PM knows one for it.
    pub folder: Option<i64>,
    /// Else the name for a new one.
    pub new_folder: String,
    /// The person said to leave it.
    pub left: bool,
}

/// How far a move is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Moving,
    /// The person stopped it, or it couldn't go on.
    Stopped,
    Done,
    /// It is being taken back.
    Back,
    /// The same, and it couldn't go on.
    BackStopped,
}

impl State {
    const EVERY: [State; 5] = [
        State::Moving,
        State::Stopped,
        State::Done,
        State::Back,
        State::BackStopped,
    ];

    fn word(self) -> &'static str {
        match self {
            State::Moving => "moving",
            State::Stopped => "stopped",
            State::Done => "done",
            State::Back => "back",
            State::BackStopped => "back_stopped",
        }
    }

    fn read(word: &str) -> State {
        // What PM doesn't know stands still.
        let known = State::EVERY.into_iter().find(|s| s.word() == word);
        known.unwrap_or(State::Stopped)
    }
}

/// A pile the person said yes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Move {
    pub id: i64,
    pub source_id: String,
    pub who: String,
    pub name: String,
    pub folder: i64,
    pub state: State,
    /// How many mails it was for, how many of them are there now, and how many are still to go.
    pub mails: i64,
    pub moved: i64,
    pub to_go: i64,
    /// Why it stands still, in PM's own words.
    pub trouble: Option<String>,
    #[serde(skip)]
    pub press: i64,
    #[serde(skip)]
    pub tries: i64,
}

/// What "Tidy up" shows of one account.
#[derive(Debug, Default, Serialize)]
pub struct Look {
    pub piles: Vec<Heap>,
    /// How many mails are in no pile.
    pub rest: usize,
}

/// The piles of an account's inbox, of the mail that came more than `days` days ago. What is flagged, waits
/// on the person or is about to move stays out.
pub fn look(conn: &Connection, source_id: &str, days: i64, now: DateTime<Utc>) -> Result<Look> {
    filed::must_file(conn, source_id)?;
    let owner: String = super::account(conn, source_id)?
        .map(|a| a.owner)
        .unwrap_or_default();
    let waits: std::collections::HashSet<i64> =
        waiting::ids(conn, Waiting::You, now)?.into_iter().collect();
    let seen: Vec<piles::Seen> = conn
        .prepare(&format!(
            "SELECT m.id, m.from_address, m.from_name, m.list_id, m.received_at, {UNREAD} {FROM} \
              WHERE f.source_id = ?1 AND {} AND m.flagged = 0 AND m.received_at < ?2 \
                AND NOT EXISTS (SELECT 1 FROM mail_tidying_mails t WHERE t.mail = m.id) \
              ORDER BY m.received_at DESC, m.id DESC",
            in_inbox()
        ))?
        .query_map(
            params![source_id, stamp(now - Duration::days(days.clamp(0, 3650)))],
            |r| {
                Ok(piles::Seen {
                    id: r.get(0)?,
                    sender: r.get(1)?,
                    name: r.get(2)?,
                    list: r.get(3)?,
                    at: r.get(4)?,
                    unread: r.get(5)?,
                })
            },
        )?
        .collect::<std::result::Result<Vec<_>, _>>()?
        .into_iter()
        .filter(|m| !waits.contains(&m.id))
        .collect();
    let old = stamp(now - Duration::days(OLD_DAYS));
    let sorted = piles::sort(&seen, learn::company(&owner), &old);
    let left: std::collections::HashSet<String> = conn
        .prepare("SELECT who FROM mail_tidy_left WHERE source_id = ?1")?
        .query_map([source_id], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    let mostly: Vec<(String, Option<String>)> =
        sorted.piles.iter().map(|p| p.mostly.clone()).collect();
    let guesses = filed::folders_for(conn, source_id, &mostly)?;
    let mut out = Look {
        rest: sorted.rest,
        ..Look::default()
    };
    for (pile, guess) in sorted.piles.into_iter().zip(guesses) {
        let new_folder = piles::folder_name(&pile);
        let folder = match pile.kind {
            piles::Kind::Old => archive(conn, source_id)?,
            piles::Kind::Newsletters => filed::folder_called(conn, source_id, &new_folder)?,
            _ => match guess {
                Some(folder) => Some(folder),
                None => filed::folder_called(conn, source_id, &new_folder)?,
            },
        };
        out.piles.push(Heap {
            left: left.contains(&pile.who),
            who: pile.who,
            kind: pile.kind,
            name: pile.name,
            mails: pile.mails,
            unread: pile.unread,
            senders: pile.senders,
            newest: pile.newest,
            oldest: pile.oldest,
            folder,
            new_folder,
        });
    }
    Ok(out)
}

/// Where the account's archived mail goes: Gmail's is All mail.
fn archive(conn: &Connection, source_id: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM mail_folders WHERE source_id = ?1 AND role IN ('archive', 'all') LIMIT 1",
            [source_id],
            |r| r.get(0),
        )
        .optional()?)
}

/// Leave a pile alone, or show it again.
pub fn leave(conn: &Connection, source_id: &str, who: &str, left: bool) -> Result<()> {
    conn.execute(
        match left {
            true => "INSERT OR IGNORE INTO mail_tidy_left(source_id, who) VALUES (?1, ?2)",
            false => "DELETE FROM mail_tidy_left WHERE source_id = ?1 AND who = ?2",
        },
        [source_id, who],
    )?;
    Ok(())
}

/// A mail of an open pile.
#[derive(Debug, Clone, Serialize)]
pub struct Glimpse {
    pub id: i64,
    pub from: Party,
    pub subject: String,
    pub received_at: String,
}

/// The mails of an open pile, in the order they are asked for.
pub fn glimpses(conn: &Connection, ids: &[i64]) -> Result<Vec<Glimpse>> {
    let mut stmt = conn.prepare(
        "SELECT id, from_name, from_address, subject, received_at FROM mail_messages WHERE id = ?1",
    )?;
    let mut out = Vec::new();
    for id in ids.iter().take(AT_ONCE) {
        let found = stmt
            .query_row([id], |r| {
                Ok(Glimpse {
                    id: r.get(0)?,
                    from: Party {
                        name: r.get(1)?,
                        address: r.get(2)?,
                    },
                    subject: r.get(3)?,
                    received_at: r.get(4)?,
                })
            })
            .optional()?;
        out.extend(found);
    }
    Ok(out)
}

// --- the moves ------------------------------------------------------------------------------------------

/// What the person says yes to.
#[derive(Debug, Clone, Deserialize)]
pub struct Yes {
    pub source_id: String,
    pub who: String,
    pub name: String,
    pub folder: i64,
    pub mails: Vec<i64>,
}

/// Keep a move the person said yes to. Of the mails it names, those that are in the account's inbox now.
pub fn begin(conn: &Connection, yes: &Yes, now: DateTime<Utc>) -> Result<i64> {
    filed::must_file(conn, &yes.source_id)?;
    let ours: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM mail_folders WHERE id = ?1 AND source_id = ?2 \
           AND role IN ('other', 'archive', 'all'))",
        params![yes.folder, yes.source_id],
        |r| r.get(0),
    )?;
    if !ours {
        return Err(Error::Other(
            "PM can't put mail in that folder. Choose another one.".into(),
        ));
    }
    let tx = conn.unchecked_transaction()?;
    // One press takes it all back, so its number is its own.
    let press: i64 = tx.query_row(
        "SELECT MAX(?1, 1 + COALESCE((SELECT MAX(press) FROM mail_filings), 0), \
                    1 + COALESCE((SELECT MAX(press) FROM mail_tidying), 0))",
        [now.timestamp_millis()],
        |r| r.get(0),
    )?;
    tx.execute(
        "INSERT INTO mail_tidying(source_id, who, name, folder_id, press, state, mails, at) \
         VALUES (?1, ?2, ?3, ?4, ?5, 'moving', 0, ?6)",
        params![
            yes.source_id,
            yes.who,
            yes.name,
            yes.folder,
            press,
            stamp(now)
        ],
    )?;
    let id = tx.last_insert_rowid();
    {
        let mut one = tx.prepare(&format!(
            "INSERT OR IGNORE INTO mail_tidying_mails(move, mail) \
             SELECT ?1, m.id {FROM} WHERE m.id = ?2 AND f.source_id = ?3 AND {} \
                AND NOT EXISTS (SELECT 1 FROM mail_tidying_mails t WHERE t.mail = m.id)",
            in_inbox()
        ))?;
        for mail in &yes.mails {
            one.execute(params![id, mail, yes.source_id])?;
        }
    }
    let mails = tx.execute(
        "UPDATE mail_tidying SET mails = (SELECT COUNT(*) FROM mail_tidying_mails WHERE move = ?1) \
          WHERE id = ?1 AND EXISTS (SELECT 1 FROM mail_tidying_mails WHERE move = ?1)",
        [id],
    )?;
    if mails == 0 {
        return Err(Error::Other(
            "These mails aren't in the inbox any more.".into(),
        ));
    }
    tx.commit()?;
    Ok(id)
}

const MOVE: &str = "SELECT t.id, t.source_id, t.who, t.name, t.folder_id, t.state, t.mails, \
       (SELECT COUNT(*) FROM mail_filings g WHERE g.press = t.press AND g.undone = 0), \
       (SELECT COUNT(*) FROM mail_tidying_mails m WHERE m.move = t.id), \
       t.trouble, t.press, t.tries FROM mail_tidying t";

fn a_move(r: &rusqlite::Row<'_>) -> rusqlite::Result<Move> {
    Ok(Move {
        id: r.get(0)?,
        source_id: r.get(1)?,
        who: r.get(2)?,
        name: r.get(3)?,
        folder: r.get(4)?,
        state: State::read(&r.get::<_, String>(5)?),
        mails: r.get(6)?,
        moved: r.get(7)?,
        to_go: r.get(8)?,
        trouble: r.get(9)?,
        press: r.get(10)?,
        tries: r.get(11)?,
    })
}

/// Every move that isn't through, and the ones that were finished lately, newest first.
pub fn moves(conn: &Connection) -> Result<Vec<Move>> {
    Ok(conn
        .prepare(&format!("{MOVE} ORDER BY t.id DESC"))?
        .query_map([], a_move)?
        .collect::<std::result::Result<_, _>>()?)
}

/// The one to go on with. What is taken back goes first, since the person waits for it, and one that failed
/// lets the others by.
pub fn next(conn: &Connection) -> Result<Option<Move>> {
    Ok(conn
        .query_row(
            &format!(
                "{MOVE} WHERE t.state IN ('back', 'moving') \
                  ORDER BY t.state = 'back' DESC, t.tries, t.id LIMIT 1"
            ),
            [],
            a_move,
        )
        .optional()?)
}

/// The next mails of a move, those that are still in the inbox. The others were moved or deleted somewhere
/// else, and drop out.
pub fn next_mails(conn: &Connection, id: i64, most: usize) -> Result<Vec<i64>> {
    conn.execute(
        &format!(
            "DELETE FROM mail_tidying_mails WHERE move = ?1 \
                AND mail NOT IN (SELECT m.id {FROM} WHERE m.id IN \
                    (SELECT mail FROM mail_tidying_mails WHERE move = ?1) AND {})",
            in_inbox()
        ),
        [id],
    )?;
    Ok(conn
        .prepare("SELECT mail FROM mail_tidying_mails WHERE move = ?1 ORDER BY mail DESC LIMIT ?2")?
        .query_map(params![id, most as i64], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?)
}

/// These were asked for, whatever came of each. The move is done when none are left.
pub fn went(conn: &Connection, id: i64, mails: &[i64], now: DateTime<Utc>) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    for mail in mails {
        tx.execute(
            "DELETE FROM mail_tidying_mails WHERE move = ?1 AND mail = ?2",
            [id, *mail],
        )?;
    }
    tx.execute(
        "UPDATE mail_tidying SET tries = 0, trouble = NULL WHERE id = ?1",
        [id],
    )?;
    tx.execute(
        "UPDATE mail_tidying SET state = 'done', at = ?2 WHERE id = ?1 AND state = 'moving' \
            AND NOT EXISTS (SELECT 1 FROM mail_tidying_mails WHERE move = ?1)",
        params![id, stamp(now)],
    )?;
    tx.commit()?;
    Ok(())
}

/// It couldn't go on. It is tried again by itself a few times (`most`), and then stands still.
pub fn stuck(conn: &Connection, id: i64, why: &str, most: i64) -> Result<()> {
    conn.execute(
        "UPDATE mail_tidying SET tries = tries + 1, trouble = ?2, \
                state = CASE WHEN tries + 1 < ?3 THEN state \
                             WHEN state = 'back' THEN 'back_stopped' ELSE 'stopped' END \
          WHERE id = ?1 AND state IN ('moving', 'back')",
        params![id, why, most],
    )?;
    Ok(())
}

/// The person stops a move, or has it go on.
pub fn stop(conn: &Connection, id: i64, stop: bool) -> Result<()> {
    let ways: &[(State, State)] = match stop {
        true => &[(State::Moving, State::Stopped)],
        false => &[
            (State::Stopped, State::Moving),
            (State::BackStopped, State::Back),
        ],
    };
    for (from, to) in ways {
        conn.execute(
            "UPDATE mail_tidying SET state = ?3, tries = 0, trouble = NULL WHERE id = ?1 AND state = ?2",
            params![id, from.word(), to.word()],
        )?;
    }
    Ok(())
}

/// The person takes a move back: what wasn't moved yet stays, and what was goes to the inbox again.
pub fn take_back(conn: &Connection, id: i64) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM mail_tidying_mails WHERE move = ?1", [id])?;
    tx.execute(
        "UPDATE mail_tidying SET state = 'back', tries = 0, trouble = NULL WHERE id = ?1",
        [id],
    )?;
    tx.commit()?;
    Ok(())
}

/// Not all of what was moved could be put back. It is told once the rest is.
pub fn missed(conn: &Connection, id: i64, why: &str) -> Result<()> {
    conn.execute(
        "UPDATE mail_tidying SET trouble = ?2, tries = 0 WHERE id = ?1",
        params![id, why],
    )?;
    Ok(())
}

/// A move is taken back. It is forgotten, unless there is something to tell of it.
pub fn is_back(conn: &Connection, id: i64, now: DateTime<Utc>) -> Result<()> {
    conn.execute(
        "DELETE FROM mail_tidying WHERE id = ?1 AND trouble IS NULL",
        [id],
    )?;
    conn.execute(
        "UPDATE mail_tidying SET state = 'done', at = ?2 WHERE id = ?1",
        params![id, stamp(now)],
    )?;
    Ok(())
}

/// The person has seen how a move ended. What a stopped one didn't move stays in the inbox.
pub fn close_move(conn: &Connection, id: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM mail_tidying WHERE id = ?1 AND state IN ('done', 'stopped', 'back_stopped')",
        [id],
    )?;
    Ok(())
}

/// Forget the finished ones of last week.
pub fn sweep_moves(conn: &Connection, now: DateTime<Utc>) -> Result<()> {
    conn.execute(
        "DELETE FROM mail_tidying WHERE state = 'done' AND at < ?1",
        [stamp(now - Duration::days(SHOWN_DAYS))],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "tidy_tests.rs"]
mod tests;
