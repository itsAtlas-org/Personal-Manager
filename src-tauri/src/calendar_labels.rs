// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The labels of a Google calendar (#1493): a name and a colour the person made there, which an event
//! carries by id (`eventLabelId`) and which sets the colour Google draws it in, before the event's own
//! `colorId`. Each calendar has its own list, read with `calendars.get` and kept in
//! `calendars.event_labels`. PM shows labels and never changes one.
//!
//! The list is only read for a calendar that has a labelled event, so a person without labels costs Google
//! nothing. A label PM doesn't know (the list couldn't be read, or the label is newer than it) leaves the
//! event its own colour, then its calendar's.
//!
//! An Outlook calendar keeps its account's categories in the same place ([`crate::outlook_categories`]).
//!
//! A label's name is the person's own text from outside PM: it is shown, and never logged.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::calendar::{Calendar, CalendarEvent};
use crate::error::Result;
use crate::outlook_categories;

/// Google's own limits: 200 labels to a calendar, 50 characters to a name.
const MAX_LABELS: usize = 200;
const MAX_NAME_CHARS: usize = 50;

/// One label as its calendar lists it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EventLabel {
    pub id: String,
    /// `None` for a label that is only a colour.
    pub name: Option<String>,
    /// `#rrggbb`, lower case, and nothing else ([`hex_colour`]).
    pub color: String,
}

/// What the page is told of the label on an event.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct ShownLabel {
    pub name: Option<String>,
    pub color: String,
}

/// `#rrggbb` in lower case, or `None` for anything else: the value becomes a style in the page.
fn hex_colour(text: &str) -> Option<String> {
    let digits = text.trim().strip_prefix('#')?;
    (digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| format!("#{}", digits.to_ascii_lowercase()))
}

/// The labels in a `calendars.get` reply. One without an id or a colour PM can take is left out.
fn parse(reply: &serde_json::Value) -> Vec<EventLabel> {
    let Some(list) = reply
        .pointer("/labelProperties/eventLabels")
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|one| {
            let text = |key: &str| one.get(key).and_then(|v| v.as_str()).map(str::trim);
            let name: String = text("name")
                .unwrap_or_default()
                .chars()
                .map(|c| if c.is_control() { ' ' } else { c })
                .take(MAX_NAME_CHARS)
                .collect();
            Some(EventLabel {
                id: text("id").filter(|id| !id.is_empty())?.to_string(),
                name: (!name.trim().is_empty()).then(|| name.trim().to_string()),
                color: hex_colour(text("backgroundColor")?)?,
            })
        })
        .take(MAX_LABELS)
        .collect()
}

/// Ask Google for one calendar's labels. Readable with the read-only permission every account has.
/// Network only: callers hold no lock across it.
pub async fn fetch(token_key: &str, remote_id: &str) -> Result<Vec<EventLabel>> {
    let url = crate::calendar::calendar_url(remote_id)?;
    Ok(parse(
        &crate::google::authorized_get(token_key, url.as_str()).await?,
    ))
}

/// The labels PM keeps of a calendar; `None` when they were never read.
pub fn stored(conn: &Connection, calendar_id: &str) -> Result<Option<Vec<EventLabel>>> {
    let json: Option<Option<String>> = conn
        .query_row(
            "SELECT event_labels FROM calendars WHERE id = ?1",
            params![calendar_id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json.flatten().and_then(|j| serde_json::from_str(&j).ok()))
}

/// Keep a calendar's labels as Google listed them. A calendar that has gone meanwhile stays gone.
pub fn store(conn: &Connection, calendar_id: &str, labels: &[EventLabel]) -> Result<()> {
    conn.execute(
        "UPDATE calendars SET event_labels = ?2 WHERE id = ?1",
        params![
            calendar_id,
            serde_json::to_string(labels).unwrap_or_default()
        ],
    )?;
    Ok(())
}

/// Which labels a calendar's events carry.
fn carried(conn: &Connection, calendar_id: &str) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT event_label_id FROM calendar_events \
         WHERE calendar_id = ?1 AND event_label_id IS NOT NULL",
    )?;
    let ids = stmt
        .query_map(params![calendar_id], |r| r.get(0))?
        .collect::<std::result::Result<_, _>>()?;
    Ok(ids)
}

/// When a calendar's list is read again.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum When {
    /// In a full sync: whenever an event carries a label, as one may have been renamed or recoloured.
    Labelled,
    /// In the quick check: only when an event carries a label PM doesn't know.
    Unknown,
}

/// Whether `calendar`'s labels are to be read from Google now.
pub fn due(conn: &Connection, calendar: &Calendar, when: When) -> Result<bool> {
    if calendar.provider != "google" {
        return Ok(false);
    }
    let carried = carried(conn, &calendar.id)?;
    if carried.is_empty() || when == When::Labelled {
        return Ok(!carried.is_empty());
    }
    let known = stored(conn, &calendar.id)?.unwrap_or_default();
    Ok(carried
        .iter()
        .any(|id| !known.iter().any(|label| label.id == *id)))
}

/// Every calendar's labels, for showing a list of events.
#[derive(Default)]
pub struct Labels(HashMap<String, HashMap<String, ShownLabel>>);

impl Labels {
    pub fn load(conn: &Connection) -> Result<Self> {
        let mut stmt =
            conn.prepare("SELECT id, event_labels FROM calendars WHERE event_labels IS NOT NULL")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(Self(
            rows.into_iter()
                .map(|(calendar, json)| {
                    let labels: Vec<EventLabel> = serde_json::from_str(&json).unwrap_or_default();
                    let by_id = labels
                        .into_iter()
                        // A category without a colour draws nothing.
                        .filter(|l| !l.color.is_empty())
                        .map(|l| {
                            (
                                l.id,
                                ShownLabel {
                                    name: l.name,
                                    color: l.color,
                                },
                            )
                        })
                        .collect();
                    (calendar, by_id)
                })
                .collect(),
        ))
    }

    /// The label on `event`, when its calendar lists it: of several categories, the first with a colour.
    pub fn of(&self, event: &CalendarEvent) -> Option<ShownLabel> {
        let id = event.event_label_id.as_deref()?;
        let listed = self.0.get(&event.calendar_id)?;
        match outlook_categories::names_in(id) {
            Some(names) => names.iter().find_map(|name| listed.get(name)).cloned(),
            None => listed.get(id).cloned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calendar::{CalendarFacts, RawCalendarInput};
    use serde_json::json;

    const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    const ACCOUNT: &str = "gcal:me@example.com";

    fn store_with(calendars: &[&str]) -> (tempfile::TempDir, Connection, Vec<Calendar>) {
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        crate::calendar::upsert_source(&conn, ACCOUNT, "google", Some("me@example.com"), "me")
            .unwrap();
        let items: Vec<_> = calendars
            .iter()
            .map(|id| RawCalendarInput {
                remote_id: id.to_string(),
                name: id.to_string(),
                color: None,
                is_primary: false,
                facts: CalendarFacts::default(),
            })
            .collect();
        let listed =
            crate::calendar::register_calendars(&conn, ACCOUNT, "google", &items, true, |_| true)
                .unwrap();
        (dir, conn, listed)
    }

    fn event(calendar: &Calendar, id: &str, label: Option<&str>) -> CalendarEvent {
        let mut item = json!({
            "id": id,
            "summary": "Dentist",
            "start": {"dateTime": "2026-10-05T09:00:00Z"},
            "end": {"dateTime": "2026-10-05T10:00:00Z"},
        });
        if let Some(label) = label {
            item["eventLabelId"] = json!(label);
        }
        crate::calendar::parse_event(&calendar.id, &item).unwrap()
    }

    fn put(conn: &Connection, calendar: &Calendar, events: &[CalendarEvent]) {
        crate::calendar::replace_events(conn, &calendar.id, events, true).unwrap();
    }

    fn label(id: &str, name: Option<&str>, color: &str) -> EventLabel {
        EventLabel {
            id: id.into(),
            name: name.map(Into::into),
            color: color.into(),
        }
    }

    #[test]
    fn a_reply_is_read_strictly() {
        let reply = json!({"id": "c", "labelProperties": {"eventLabels": [
            {"id": "a", "name": " Garden ", "backgroundColor": "#039BE5"},
            {"id": "b", "backgroundColor": "#112233"},
            {"id": "", "name": "no id", "backgroundColor": "#112233"},
            {"id": "c", "name": "no colour"},
            {"id": "d", "name": "not a colour", "backgroundColor": "red;position:fixed"},
            {"id": "e", "name": "short", "backgroundColor": "#123"},
            {"id": "f", "name": "x".repeat(80), "backgroundColor": "#abcdef"},
            {"id": "g", "name": "two\nlines", "backgroundColor": "#abcdef"},
        ]}});
        let labels = parse(&reply);
        let long = "x".repeat(50);
        assert!(
            labels
                == [
                    label("a", Some("Garden"), "#039be5"),
                    label("b", None, "#112233"),
                    label("f", Some(&long), "#abcdef"),
                    label("g", Some("two lines"), "#abcdef"),
                ]
        );
        assert!(parse(&json!({"id": "c"})).is_empty());
        assert!(parse(&json!({"labelProperties": {"eventLabels": "x"}})).is_empty());
    }

    #[test]
    fn a_calendar_is_asked_only_when_an_event_carries_a_label() {
        let (_dir, conn, cals) = store_with(&["garden", "work"]);
        let (garden, work) = (&cals[0], &cals[1]);
        put(&conn, garden, &[event(garden, "e1", Some("a"))]);
        put(&conn, work, &[event(work, "e2", None)]);

        for when in [When::Labelled, When::Unknown] {
            assert!(due(&conn, garden, when).unwrap());
            assert!(!due(&conn, work, when).unwrap());
        }
        store(&conn, &garden.id, &[label("a", None, "#112233")]).unwrap();
        // Known now: the quick check leaves it, and a full sync still looks for a new name.
        assert!(!due(&conn, garden, When::Unknown).unwrap());
        assert!(due(&conn, garden, When::Labelled).unwrap());

        let mut outlook = garden.clone();
        outlook.provider = "microsoft".into();
        assert!(!due(&conn, &outlook, When::Labelled).unwrap());
    }

    #[test]
    fn an_event_gets_its_own_calendars_label_or_none() {
        let (_dir, conn, cals) = store_with(&["garden", "work"]);
        let (garden, work) = (&cals[0], &cals[1]);
        store(
            &conn,
            &garden.id,
            &[label("a", Some("Planting"), "#112233")],
        )
        .unwrap();
        let labels = Labels::load(&conn).unwrap();
        let shown = labels.of(&event(garden, "e1", Some("a"))).unwrap();
        assert_eq!(
            serde_json::to_value(&shown).unwrap(),
            json!({"name": "Planting", "color": "#112233"})
        );
        assert!(labels.of(&event(garden, "e1", Some("b"))).is_none());
        assert!(labels.of(&event(garden, "e1", None)).is_none());
        // The same id on another calendar is another label.
        assert!(labels.of(&event(work, "e1", Some("a"))).is_none());
    }

    #[test]
    fn an_outlook_event_takes_the_first_of_its_categories_with_a_colour() {
        let (_dir, conn, cals) = store_with(&["garden"]);
        let list = [
            label("Plain", Some("Plain"), ""),
            label("Work", Some("Work"), "#112233"),
            label("Home", Some("Home"), "#445566"),
        ];
        store(&conn, &cals[0].id, &list).unwrap();
        let labels = Labels::load(&conn).unwrap();
        let on = |names: &[&str]| {
            let names: Vec<String> = names.iter().map(|n| n.to_string()).collect();
            let key = outlook_categories::key_of(&names);
            labels
                .of(&event(&cals[0], "e1", key.as_deref()))
                .map(|l| l.color)
        };
        assert_eq!(
            on(&["New", "Plain", "Work", "Home"]).as_deref(),
            Some("#112233")
        );
        assert_eq!(on(&["Plain"]), None);
        assert_eq!(on(&[]), None);
    }
}
