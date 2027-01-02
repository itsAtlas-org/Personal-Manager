// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The changes that wait, as they are written down (`calendar_waiting`): one an event, whole, with what it
//! was made on and the row PM showed before it. Written before the calendar shows the change, and gone
//! once the service has it or the person took it back.

use chrono::{DateTime, SecondsFormat, TimeDelta, Utc};
use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::calendar::{self, CalendarEvent};
use crate::calendar_write::dto::{EventPatchDraft, GuestNotice, Notify, SeenSummary};
use crate::error::Result;

/// How long a change may wait before PM asks whether it should still be sent.
pub(crate) const ASKS_AFTER: TimeDelta = TimeDelta::hours(24);
/// This computer's clock may be put right by a little without that.
const CLOCK_SLACK: TimeDelta = TimeDelta::minutes(5);

/// What the person did.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum What {
    /// A new event, under the id PM chose for it. `sent`: a request for it has gone out at least once, so
    /// the service may have it already.
    New {
        id: String,
        body: Map<String, Value>,
        sent: bool,
    },
    Edit(Box<Edited>),
    /// `seen`: the event as it was when the person deleted it.
    Delete {
        seen: SeenSummary,
    },
}

/// A change to an event the service has.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Edited {
    /// The copy the change was made on, in Google's shape.
    pub base: Value,
    /// `base` was made from PM's own row, which holds some of it shortened.
    pub from_row: bool,
    /// The zone its times were shown in, where PM doesn't know the event's own.
    pub zone_shown: Option<String>,
    pub draft: EventPatchDraft,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// PM sends it when it can.
    Waiting,
    /// The person has to say something first: [`Why`].
    Asks,
}

/// Why a change asks, or what it is waiting for when that isn't the connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// It waited for more than a day.
    Old,
    /// It came back with a backup.
    Restored,
    /// The same field was changed at the service too ([`Clash`]), or the event to delete was.
    Changed,
    /// The event isn't at the service any more.
    Gone,
    /// Somebody else is on the event now, whom the service could email.
    Guests,
    /// The event or its calendar can't be changed from PM any more.
    NotAllowed,
    /// The service didn't take it.
    Refused,
    /// The account wants a new sign-in. It goes on waiting.
    SignedOut,
}

/// A field both sides changed: what the person made of it, and what the service has now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Clash {
    pub field: String,
    pub mine: Value,
    pub theirs: Value,
}

/// What goes with the state.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Asks {
    pub why: Option<Why>,
    /// The service's or PM's own words for it.
    pub message: Option<String>,
    pub clashes: Vec<Clash>,
    /// The service's copy that was met, for an answer to go on from.
    pub met: Option<Value>,
    /// Who an email would go to, and what the person said to that.
    pub guests: Option<GuestNotice>,
    pub notify: Option<Notify>,
}

/// A change that waits.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Waiting {
    pub id: String,
    /// Goes up with every change to it, so that an answer counts only for what was asked.
    pub rev: i64,
    pub event_id: String,
    pub calendar_id: String,
    pub what: What,
    /// The row as the service last had it. `None` for a new event.
    pub before: Option<CalendarEvent>,
    pub made_at: DateTime<Utc>,
    /// When the person last said that it should be sent.
    pub agreed_at: DateTime<Utc>,
    pub state: State,
    pub asks: Asks,
    pub tried_at: Option<DateTime<Utc>>,
}

impl Waiting {
    pub(crate) fn new(
        event_id: &str,
        calendar_id: &str,
        what: What,
        before: Option<CalendarEvent>,
        now: DateTime<Utc>,
    ) -> Self {
        Waiting {
            id: uuid::Uuid::new_v4().simple().to_string(),
            rev: 1,
            event_id: event_id.to_string(),
            calendar_id: calendar_id.to_string(),
            what,
            before,
            made_at: now,
            agreed_at: now,
            state: State::Waiting,
            asks: Asks::default(),
            tried_at: None,
        }
    }

    /// Whether PM has to ask before it sends this, for the time that went by. A clock that was set back
    /// says nothing about how long it was, so that asks too.
    pub(crate) fn is_old(&self, now: DateTime<Utc>) -> bool {
        now - self.agreed_at > ASKS_AFTER || self.agreed_at - now > CLOCK_SLACK
    }

    /// The person wants it sent: nothing is asked any more.
    pub(crate) fn agreed(&mut self, now: DateTime<Utc>) {
        self.agreed_at = now;
        self.state = State::Waiting;
        self.asks = Asks::default();
        self.tried_at = None;
    }

    pub(crate) fn ask(&mut self, asks: Asks) {
        self.state = State::Asks;
        self.asks = asks;
    }
}

fn to_json<T: Serialize>(of: &T) -> Result<String> {
    serde_json::to_string(of).map_err(|_| calendar::unreadable())
}

fn from_json<T: serde::de::DeserializeOwned>(json: &str) -> Result<T> {
    serde_json::from_str(json).map_err(|_| calendar::unreadable())
}

fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn time(at: &str) -> Result<DateTime<Utc>> {
    at.parse().map_err(|_| calendar::unreadable())
}

const COLUMNS: &str = "id, rev, event_id, calendar_id, what, before, made_at, agreed_at, state, \
                       asks, tried_at";

fn read(r: &Row<'_>) -> rusqlite::Result<Result<Waiting>> {
    let text = |n: &str| r.get::<_, String>(n);
    let maybe = |n: &str| r.get::<_, Option<String>>(n);
    let (id, rev, event_id, calendar_id) = (
        text("id")?,
        r.get("rev")?,
        text("event_id")?,
        text("calendar_id")?,
    );
    let (what, before, state, asks) = (
        text("what")?,
        maybe("before")?,
        text("state")?,
        text("asks")?,
    );
    let (made_at, agreed_at, tried_at) = (text("made_at")?, text("agreed_at")?, maybe("tried_at")?);
    Ok((|| {
        Ok(Waiting {
            id,
            rev,
            event_id,
            calendar_id,
            what: from_json(&what)?,
            before: before.as_deref().map(calendar::row_kept).transpose()?,
            made_at: time(&made_at)?,
            agreed_at: time(&agreed_at)?,
            state: serde_json::from_value(Value::String(state))
                .map_err(|_| calendar::unreadable())?,
            asks: from_json(&asks)?,
            tried_at: tried_at.as_deref().map(time).transpose()?,
        })
    })())
}

fn some(conn: &Connection, rest: &str, with: &[&dyn rusqlite::ToSql]) -> Result<Vec<Waiting>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM calendar_waiting {rest}"))?;
    let rows = stmt
        .query_map(with, read)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter().collect()
}

/// Every change that waits, the oldest first.
pub(crate) fn all(conn: &Connection) -> Result<Vec<Waiting>> {
    some(conn, "ORDER BY made_at, id", &[])
}

pub(crate) fn any(conn: &Connection) -> Result<bool> {
    Ok(
        conn.query_row("SELECT EXISTS(SELECT 1 FROM calendar_waiting)", [], |r| {
            r.get(0)
        })?,
    )
}

pub(crate) fn on_calendar(conn: &Connection, calendar_id: &str) -> Result<Vec<Waiting>> {
    some(
        conn,
        "WHERE calendar_id = ?1 ORDER BY made_at, id",
        &[&calendar_id],
    )
}

pub(crate) fn of_event(conn: &Connection, event_id: &str) -> Result<Option<Waiting>> {
    Ok(some(conn, "WHERE event_id = ?1", &[&event_id])?.pop())
}

pub(crate) fn by_id(conn: &Connection, id: &str) -> Result<Option<Waiting>> {
    Ok(some(conn, "WHERE id = ?1", &[&id])?.pop())
}

/// Write a change down, in place of the one there was for the event.
pub(crate) fn put(conn: &Connection, w: &Waiting) -> Result<()> {
    let state = match serde_json::to_value(w.state) {
        Ok(Value::String(word)) => word,
        _ => return Err(calendar::unreadable()),
    };
    conn.execute(
        "INSERT INTO calendar_waiting(id, rev, event_id, calendar_id, what, before, made_at, \
             agreed_at, state, asks, tried_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) \
         ON CONFLICT(event_id) DO UPDATE SET id = excluded.id, rev = calendar_waiting.rev + 1, \
             calendar_id = excluded.calendar_id, what = excluded.what, before = excluded.before, \
             made_at = excluded.made_at, agreed_at = excluded.agreed_at, state = excluded.state, \
             asks = excluded.asks, tried_at = excluded.tried_at",
        params![
            w.id,
            w.rev,
            w.event_id,
            w.calendar_id,
            to_json(&w.what)?,
            w.before.as_ref().map(calendar::row_to_keep).transpose()?,
            stamp(w.made_at),
            stamp(w.agreed_at),
            state,
            to_json(&w.asks)?,
            w.tried_at.map(stamp),
        ],
    )?;
    Ok(())
}

/// What the service has of the event now, as a sync read it. Nothing the person is asked about changes.
pub(crate) fn note_before(conn: &Connection, id: &str, row: &CalendarEvent) -> Result<()> {
    conn.execute(
        "UPDATE calendar_waiting SET before = ?2 WHERE id = ?1",
        params![id, calendar::row_to_keep(row)?],
    )?;
    Ok(())
}

pub(crate) fn remove(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM calendar_waiting WHERE id = ?1", [id])?;
    Ok(())
}
