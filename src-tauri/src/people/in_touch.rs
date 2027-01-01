// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Keeping in touch (#1689): how often the user wants to hear from somebody, and who it is time for.
//!
//! Three columns on `people`: `touch_every` (how often, an ISO 8601 period such as `P6W`), `touch_since`
//! (the day it was chosen) and `touch_snoozed` (the day before which PM doesn't ask again). All are
//! NULL for somebody the user set nothing for, and PM never sets one by itself.
//!
//! - **Nothing is stored about being overdue and nothing fires.** PM works it out whenever it looks
//!   ([`reach_out`]): the period after the last contact ([`due`]), a small pure function.
//! - **Contact** is a meeting, a call or a message on their timeline, or a mail ([`Mail`]: whoever asks looks
//!   that up, as not everybody may). A note isn't: it is about them, not with them. Nothing of a mail is kept.
//! - **The clock starts on the day the period is chosen,** and again when it is changed, whatever happened
//!   before, so nobody is overdue at once (Atlas, 2027-01-01).
//! - **PM's alone.** It isn't part of a [`super::card::Card`] that goes to an account, and setting it marks
//!   nobody for sending. PM's own contact file carries the period (`X-PM-KEEP-IN-TOUCH`), not the two days.
//! - The user's own record and anyone in Trash are never asked about.
//!
//! Like the rest of `people` this is for no model path but the assistant's one read (I-40).

use std::collections::HashMap;

use chrono::{DateTime, Days, Months, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{
    existing_ids, in_tx, me, no_such_person, refuse, require_transaction, touch_people, zone_hint,
    INTERACTION_KINDS, KIND_EMAIL,
};
use crate::error::Result;

/// The one kind of entry that is no contact: the last of [`INTERACTION_KINDS`], not a second literal (I-12).
pub(crate) const KIND_NOTE: &str = INTERACTION_KINDS[3];

/// The most of one unit a period may have: a year in days, and no one means "every 400 weeks".
const MOST: u32 = 365;

/// How often: `P10D`, `P6W`, `P3M` or `P1Y`, one number and one unit. The same word is in the column, in
/// PM's contact file and on the wire.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Every {
    n: u32,
    unit: Unit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Unit {
    Day,
    Week,
    Month,
    Year,
}

impl Every {
    /// The period a word names; anything else is none.
    pub fn from_word(word: &str) -> Option<Every> {
        let rest = word.trim().strip_prefix('P')?;
        let unit = match rest.chars().last()? {
            'D' => Unit::Day,
            'W' => Unit::Week,
            'M' => Unit::Month,
            'Y' => Unit::Year,
            _ => return None,
        };
        let digits = &rest[..rest.len() - 1];
        if !digits.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let n = digits.parse().ok()?;
        (1..=MOST).contains(&n).then_some(Every { n, unit })
    }

    pub fn word(self) -> String {
        let unit = match self.unit {
            Unit::Day => 'D',
            Unit::Week => 'W',
            Unit::Month => 'M',
            Unit::Year => 'Y',
        };
        format!("P{}{unit}", self.n)
    }

    /// As words, for the assistant: "every week", "every 6 weeks".
    pub(crate) fn in_words(self) -> String {
        let unit = match self.unit {
            Unit::Day => "day",
            Unit::Week => "week",
            Unit::Month => "month",
            Unit::Year => "year",
        };
        match self.n {
            1 => format!("every {unit}"),
            n => format!("every {n} {unit}s"),
        }
    }

    /// The day this long after `day`. A month from 31 January is the last day of February.
    pub fn after(self, day: NaiveDate) -> NaiveDate {
        let days = |n: u32| day.checked_add_days(Days::new(n.into()));
        let months = |n: u32| day.checked_add_months(Months::new(n));
        match self.unit {
            Unit::Day => days(self.n),
            Unit::Week => days(self.n * 7),
            Unit::Month => months(self.n),
            Unit::Year => months(self.n * 12),
        }
        .unwrap_or(NaiveDate::MAX)
    }

    /// About how many days, to tell which of two is the more often.
    fn about_days(self) -> u32 {
        self.n
            * match self.unit {
                Unit::Day => 1,
                Unit::Week => 7,
                Unit::Month => 30,
                Unit::Year => 365,
            }
    }
}

impl Serialize for Every {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.word())
    }
}

impl<'de> Deserialize<'de> for Every {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Every, D::Error> {
        Every::from_word(&String::deserialize(d)?)
            .ok_or_else(|| serde::de::Error::custom("not a period"))
    }
}

/// The day it is time to be in touch again: the period after the last contact, or after the day the period
/// was chosen where that is later, so that nobody is overdue at once; and not before the day it was put off
/// to. It is time from that day on.
fn due(
    every: Every,
    last: Option<NaiveDate>,
    since: NaiveDate,
    snoozed: Option<NaiveDate>,
) -> NaiveDate {
    let day = every.after(last.map_or(since, |last| last.max(since)));
    snoozed.map_or(day, |until| day.max(until))
}

/// What a person's record says of it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct InTouch {
    pub every: Every,
    /// The newest meeting, call, message or mail, `YYYY-MM-DD`.
    pub last: Option<String>,
    /// That was a mail, which their timeline doesn't show.
    pub mail: bool,
    /// The day it is time again, `YYYY-MM-DD`.
    pub due: String,
}

/// Somebody it is time for.
#[derive(Clone, Serialize)]
pub struct ReachOut {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    pub display_name: String,
    #[serde(flatten)]
    pub in_touch: InTouch,
}

impl std::fmt::Debug for ReachOut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ReachOut")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// The newest logged meeting, call or message of the person `p` in a query with [`KIND_NOTE`] as its `?1`: the
/// one definition of it.
const LAST_CONTACT: &str = "(SELECT MAX(i.on_date) FROM interaction_people ip \
     JOIN interactions i ON i.id = ip.interaction_id WHERE ip.person_id = p.id AND i.kind <> ?1)";

fn day(text: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(text.get(..10)?, "%Y-%m-%d").ok()
}

/// When there was last a mail with those who have a period, by person. Empty where whoever asks may not know:
/// mail is for the person alone, and for the assistant only with a yes for the account (I-47).
#[derive(Clone, Default)]
pub struct Mail(HashMap<i64, NaiveDate>);

impl Mail {
    /// `find` gets the addresses and says when there was last a mail with each, by the address in small
    /// letters: an instant, which is a day on the user's own calendar. It isn't asked when nobody has a
    /// period. With `of`, for that one person.
    pub fn look(
        conn: &Connection,
        of: Option<i64>,
        find: impl FnOnce(&[&str]) -> Result<HashMap<String, String>>,
    ) -> Result<Mail> {
        let mut stmt = conn.prepare_cached(
            "SELECT p.id, d.value_key FROM people p JOIN person_details d ON d.person_id = p.id \
              WHERE p.touch_every IS NOT NULL AND d.kind = ?1 AND (?2 IS NULL OR p.id = ?2)",
        )?;
        let theirs = stmt
            .query_map(params![KIND_EMAIL, of], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if theirs.is_empty() {
            return Ok(Mail::default());
        }
        let addresses: Vec<&str> = theirs.iter().map(|(_, a)| a.as_str()).collect();
        let found = find(&addresses)?;
        let zone = crate::commands::resolve_zone(conn);
        let mut out: HashMap<i64, NaiveDate> = HashMap::new();
        for (id, address) in &theirs {
            let at = found
                .get(address)
                .and_then(|at| DateTime::parse_from_rfc3339(at).ok());
            if let Some(at) = at {
                let on = at.with_timezone(&zone).date_naive();
                let newest = out.entry(*id).or_insert(on);
                *newest = on.max(*newest);
            }
        }
        Ok(Mail(out))
    }

    fn with(&self, id: i64) -> Option<NaiveDate> {
        self.0.get(&id).copied()
    }
}

/// The stored columns as a record says them, with the last mail. A period that can't be read (a later
/// PM's) is none.
fn read(
    r: &rusqlite::Row<'_>,
    at: usize,
    mail: Option<NaiveDate>,
) -> rusqlite::Result<Option<InTouch>> {
    let every: Option<String> = r.get(at)?;
    let since: Option<String> = r.get(at + 1)?;
    let snoozed: Option<String> = r.get(at + 2)?;
    let last: Option<String> = r.get(at + 3)?;
    let Some(every) = every.as_deref().and_then(Every::from_word) else {
        return Ok(None);
    };
    let Some(since) = since.as_deref().and_then(day) else {
        return Ok(None);
    };
    let logged = last.as_deref().and_then(day);
    let last = logged.max(mail);
    Ok(Some(InTouch {
        every,
        mail: last > logged,
        last: last.map(|d| d.to_string()),
        due: due(every, last, since, snoozed.as_deref().and_then(day)).to_string(),
    }))
}

/// What is set for one person, or none.
pub fn of(conn: &Connection, id: i64, mail: &Mail) -> Result<Option<InTouch>> {
    Ok(conn
        .prepare_cached(&format!(
            "SELECT p.touch_every, p.touch_since, p.touch_snoozed, {LAST_CONTACT} \
               FROM people p WHERE p.id = ?2"
        ))?
        .query_row(params![KIND_NOTE, id], |r| read(r, 0, mail.with(id)))
        .optional()?
        .flatten())
}

/// Who it is time to be in touch with, the longest overdue first.
pub fn reach_out(conn: &Connection, mail: &Mail) -> Result<Vec<ReachOut>> {
    reach_out_on(conn, &zone_hint::today(conn), mail)
}

/// [`reach_out`] on a given day (`YYYY-MM-DD`).
pub(crate) fn reach_out_on(conn: &Connection, today: &str, mail: &Mail) -> Result<Vec<ReachOut>> {
    let you = me::me(conn)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT p.id, p.uid, p.display_name, p.touch_every, p.touch_since, p.touch_snoozed, {LAST_CONTACT} \
           FROM people p WHERE p.touch_every IS NOT NULL AND p.trashed_at IS NULL \
          ORDER BY p.sort_key, p.id"
    ))?;
    let rows = stmt.query_map(params![KIND_NOTE], |r| {
        Ok(read(r, 3, mail.with(r.get(0)?))?
            .map(|in_touch| (r.get(0), r.get(1), r.get(2), in_touch)))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let Some((id, ident, display_name, in_touch)) = row? else {
            continue;
        };
        let id = id?;
        if in_touch.due.as_str() <= today && you != Some(id) {
            out.push(ReachOut {
                id,
                ident: ident?,
                display_name: display_name?,
                in_touch,
            });
        }
    }
    // Stable: those due on one day stay in the order of their names.
    out.sort_by(|a, b| a.in_touch.due.cmp(&b.in_touch.due));
    Ok(out)
}

/// Say how often to be in touch with people, or (`None`) that it doesn't matter. Returns how many changed.
/// The user's own record is left out. Changing the period starts the clock anew, and
/// forgets that somebody was put off.
pub fn keep(conn: &Connection, ids: &[i64], every: Option<Every>) -> Result<usize> {
    in_tx(conn, |tx| keep_in(tx, ids, every))
}

/// [`keep`] in the caller's transaction.
pub(crate) fn keep_in(tx: &Connection, ids: &[i64], every: Option<Every>) -> Result<usize> {
    require_transaction(tx)?;
    let you = me::me(tx)?;
    let word = every.map(Every::word);
    let today = zone_hint::today(tx);
    let mut changed = Vec::new();
    for id in existing_ids(tx, ids)? {
        if you == Some(id) && every.is_some() {
            continue;
        }
        let n = tx.execute(
            "UPDATE people SET touch_every = ?2, touch_snoozed = NULL, \
                    touch_since = CASE WHEN ?2 IS NULL THEN NULL ELSE ?3 END \
              WHERE id = ?1 AND touch_every IS NOT ?2",
            params![id, word, today],
        )?;
        if n > 0 {
            changed.push(id);
        }
    }
    // `updated_at` moves as for a star, and nothing is marked for sending: no account is told.
    touch_people(tx, &changed)?;
    Ok(changed.len())
}

/// Not now: ask again about this person `wait` from today. Returns that day.
pub fn put_off(conn: &Connection, id: i64, wait: Every) -> Result<String> {
    in_tx(conn, |tx| {
        let today = zone_hint::today(tx);
        let until = wait
            .after(day(&today).ok_or_else(|| refuse("PM couldn't tell what day it is."))?)
            .to_string();
        let n = tx.execute(
            "UPDATE people SET touch_snoozed = ?2 \
              WHERE id = ?1 AND touch_every IS NOT NULL AND trashed_at IS NULL",
            params![id, until],
        )?;
        if n == 0 {
            return Err(no_such_person());
        }
        touch_people(tx, &[id])?;
        Ok(until)
    })
}

/// A merge, in its transaction: the one who stays keeps the more frequent of the two, with its days, as a
/// star on either side stays. Its Undo needs nothing of this: it puts both rows back whole.
pub(crate) fn follow_merge(tx: &Connection, from: i64, into: i64) -> Result<()> {
    let days = |id| -> Result<Option<u32>> {
        Ok(of(tx, id, &Mail::default())?.map(|t| t.every.about_days()))
    };
    let Some(theirs) = days(from)? else {
        return Ok(());
    };
    if days(into)?.is_some_and(|ours| ours <= theirs) {
        return Ok(());
    }
    tx.execute(
        "UPDATE people SET (touch_every, touch_since, touch_snoozed) = \
                (SELECT touch_every, touch_since, touch_snoozed FROM people WHERE id = ?2) \
          WHERE id = ?1",
        params![into, from],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "in_touch_tests.rs"]
mod tests;
