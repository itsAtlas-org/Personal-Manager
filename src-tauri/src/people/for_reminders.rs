// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who somebody is, for the reminders that put facts together (`crate::adds_up`, #148): by an address on a
//! mail or a guest list, by a project, by an event. For the person's own eyes, on Focus. Not model-path code.
//! Nobody in Trash is found, nor the person themselves.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;

use super::fold::email_key;
use super::me;
use super::meet::{address_of, is_other_human, my_addresses, names_the_user};
use super::KIND_EMAIL;
use crate::adds_up::Who;
use crate::calendar::CalendarEvent;
use crate::error::Result;
use crate::event_kept;

/// Everybody in People, read once.
pub struct Everybody {
    by_id: HashMap<i64, Who>,
    by_address: HashMap<String, i64>,
    mine: HashSet<String>,
    /// Each calendar's account, by the calendar's id.
    accounts: HashMap<String, String>,
}

impl Everybody {
    pub fn load(conn: &Connection) -> Result<Self> {
        let you = me::me(conn)?;
        let mut by_id = HashMap::new();
        let mut stmt =
            conn.prepare("SELECT id, uid, display_name FROM people WHERE trashed_at IS NULL")?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let id: i64 = r.get(0)?;
            if Some(id) != you {
                let (uid, name) = (r.get(1)?, r.get(2)?);
                by_id.insert(id, Who { id, uid, name });
            }
        }
        let mut by_address = HashMap::new();
        let mut stmt = conn.prepare(
            "SELECT value_key, person_id FROM person_details WHERE kind = ?1 ORDER BY person_id, id",
        )?;
        let mut rows = stmt.query([KIND_EMAIL])?;
        while let Some(r) = rows.next()? {
            let id = r.get(1)?;
            if by_id.contains_key(&id) {
                // An address two contacts share is the first one's, as elsewhere in People.
                by_address.entry(r.get(0)?).or_insert(id);
            }
        }
        let accounts = conn
            .prepare(
                "SELECT c.id, s.account_email FROM calendars c JOIN connector_sources s \
                    ON s.id = c.source_id WHERE s.account_email IS NOT NULL",
            )?
            .query_map([], |r| Ok((r.get(0)?, email_key(&r.get::<_, String>(1)?))))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self {
            by_id,
            by_address,
            mine: my_addresses(conn)?,
            accounts,
        })
    }

    pub fn by_id(&self, id: i64) -> Option<&Who> {
        self.by_id.get(&id)
    }

    pub fn by_address(&self, address: &str) -> Option<&Who> {
        let key = email_key(address);
        if self.mine.contains(&key) {
            return None;
        }
        self.by_id(*self.by_address.get(&key)?)
    }

    /// Who the person meets at `ev`, as it stands in the calendar with its guests: those who didn't decline,
    /// and whoever was put on it with "@". Nobody at an event the person isn't on, as a colleague's calendar
    /// shows them, nor where its calendar can't say.
    pub fn at(&self, conn: &Connection, ev: &CalendarEvent) -> Result<Vec<Who>> {
        let put_on = event_kept::people_on(conn, ev)?;
        let account = self.accounts.get(&ev.calendar_id).map(String::as_str);
        let invited = names_the_user(&ev.attendees, account, &self.mine);
        let guests = ev
            .attendees
            .iter()
            .filter(|a| invited && is_other_human(a, &self.mine))
            .filter(|a| a.response.as_deref() != Some("declined"))
            .filter_map(|a| self.by_address(address_of(a)?));
        let mut seen = HashSet::new();
        Ok(guests
            .chain(put_on.iter().filter_map(|c| self.by_id(c.person)))
            .filter(|w| seen.insert(w.id))
            .cloned()
            .collect())
    }
}

/// Who is on which project that isn't archived.
pub fn on_projects(conn: &Connection) -> Result<Vec<(i64, String)>> {
    let mut stmt = conn.prepare(
        "SELECT x.person_id, x.project_name FROM person_projects x \
           JOIN projects p ON p.name = x.project_name WHERE p.archived_at IS NULL",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
