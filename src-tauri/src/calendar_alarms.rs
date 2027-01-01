// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! When an event itself says to remind: what Google and Apple keep with it, as minutes before the start.
//! Only a phone reads it, because only there PM reminds (`phone/ui/store.js`, `remindAll`). A desktop leaves
//! the field empty and has no table for it, so its rows stay as they were.
//!
//! The table is no step of the migrations: it is a copy that every sync can fill again, and the desktop's
//! steps can go on being numbered without the phone.

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::calendar::CalendarEvent;
use crate::error::Result;
use crate::ics;

/// Whether PM reads them here at all.
pub const KEPT: bool = cfg!(mobile);

/// A Google event's own. `None` when it goes by its calendar's defaults; empty when it wants none, or only
/// an email, which Google sends by itself.
pub fn of_google(event: &Value) -> Option<Vec<i64>> {
    let own = event.get("reminders")?;
    if own.get("useDefault").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let mut minutes: Vec<i64> = own
        .get("overrides")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|one| one.get("method").and_then(Value::as_str) == Some("popup"))
        .filter_map(|one| one.get("minutes")?.as_i64())
        .filter(|m| *m >= 0)
        .collect();
    minutes.sort_unstable();
    minutes.dedup();
    Some(minutes)
}

/// Those of each event in an Apple event file, in the order the events stand in it. An alarm at a fixed
/// time, after the start or counted from the end is left out: the phone counts from the start.
pub fn of_apple(lines: &[String]) -> Vec<Vec<i64>> {
    let mut all = Vec::new();
    let mut event: Option<Vec<i64>> = None;
    let mut alarm: Option<Vec<String>> = None;
    for line in lines {
        match line.as_str() {
            "BEGIN:VEVENT" => event = Some(Vec::new()),
            "END:VEVENT" => all.extend(event.take().map(|mut minutes| {
                minutes.sort_unstable();
                minutes.dedup();
                minutes
            })),
            "BEGIN:VALARM" if event.is_some() => alarm = Some(Vec::new()),
            "END:VALARM" => {
                let before = alarm.take().and_then(|a| minutes_before(&a));
                if let (Some(event), Some(before)) = (event.as_mut(), before) {
                    event.push(before);
                }
            }
            _ => {
                if let Some(alarm) = alarm.as_mut() {
                    alarm.push(line.clone());
                }
            }
        }
    }
    all
}

fn minutes_before(alarm: &[String]) -> Option<i64> {
    let action = ics::find(alarm, "ACTION").unwrap_or("").trim();
    if action.eq_ignore_ascii_case("NONE") || action.eq_ignore_ascii_case("EMAIL") {
        return None;
    }
    let (params, value) = ics::find_prop(alarm, "TRIGGER")?;
    if ics::param(params, "RELATED").is_some_and(|r| r.eq_ignore_ascii_case("END")) {
        return None;
    }
    let seconds = ics::parse_duration(value)?.num_seconds();
    (seconds <= 0).then_some(-seconds / 60)
}

fn there(conn: &Connection) -> Result<bool> {
    Ok(conn
        .prepare_cached(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'event_alarms'",
        )?
        .query_row([], |_| Ok(()))
        .optional()?
        .is_some())
}

/// Keep an event's own beside its row. What says nothing of its own has none.
pub fn keep(conn: &Connection, event: &str, own: Option<&[i64]>) -> Result<()> {
    if let Some(own) = own {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS event_alarms (event_id TEXT PRIMARY KEY, minutes TEXT NOT NULL)",
        )?;
        conn.execute(
            "INSERT INTO event_alarms(event_id, minutes) VALUES (?1, ?2) \
             ON CONFLICT(event_id) DO UPDATE SET minutes = excluded.minutes",
            params![event, serde_json::to_string(own).unwrap_or_default()],
        )?;
    } else if there(conn)? {
        conn.execute("DELETE FROM event_alarms WHERE event_id = ?1", [event])?;
    }
    Ok(())
}

/// Put them on the events that were read.
pub fn fill(conn: &Connection, events: &mut [CalendarEvent]) -> Result<()> {
    if events.is_empty() || !there(conn)? {
        return Ok(());
    }
    let read = |r: &rusqlite::Row<'_>| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?));
    let mut all: HashMap<String, String> = if let [one] = events {
        conn.prepare_cached("SELECT event_id, minutes FROM event_alarms WHERE event_id = ?1")?
            .query_map([&one.id], read)?
            .collect::<rusqlite::Result<_>>()?
    } else {
        conn.prepare_cached("SELECT event_id, minutes FROM event_alarms")?
            .query_map([], read)?
            .collect::<rusqlite::Result<_>>()?
    };
    for event in events {
        event.alarms = all
            .remove(&event.id)
            .and_then(|minutes| serde_json::from_str(&minutes).ok());
    }
    Ok(())
}

/// Let go of those whose event is gone.
pub fn sweep(conn: &Connection) -> Result<()> {
    if there(conn)? {
        conn.execute(
            "DELETE FROM event_alarms WHERE event_id NOT IN (SELECT id FROM calendar_events)",
            [],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_google_event_goes_by_its_own_or_by_its_calendars() {
        let of = |reminders: Value| of_google(&json!({ "reminders": reminders }));
        assert_eq!(of_google(&json!({})), None);
        assert_eq!(of(json!({"useDefault": true})), None);
        assert_eq!(of(json!({"useDefault": false})), Some(vec![]));
        let own = json!([{"method": "popup", "minutes": 1440}, {"method": "email", "minutes": 60},
                         {"method": "popup", "minutes": 15}, {"method": "popup", "minutes": 15}]);
        assert_eq!(
            of(json!({"useDefault": false, "overrides": own})),
            Some(vec![15, 1440])
        );
    }

    #[test]
    fn an_apple_events_alarms_are_counted_from_its_start() {
        let text = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nBEGIN:VALARM\nACTION:DISPLAY\nTRIGGER:-PT30M\n\
                    END:VALARM\nBEGIN:VALARM\nACTION:AUDIO\nTRIGGER:PT0S\nEND:VALARM\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:b\nBEGIN:VALARM\nACTION:NONE\nTRIGGER;VALUE=DATE-TIME:19760401T005545Z\n\
                    END:VALARM\nBEGIN:VALARM\nACTION:DISPLAY\nTRIGGER;RELATED=END:-PT5M\nEND:VALARM\n\
                    BEGIN:VALARM\nACTION:DISPLAY\nTRIGGER:PT5M\nEND:VALARM\nEND:VEVENT\nEND:VCALENDAR";
        assert_eq!(of_apple(&ics::unfold(text)), [vec![0, 30], vec![]]);
    }

    #[test]
    fn they_are_kept_beside_the_row_and_go_with_it() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE calendar_events (id TEXT PRIMARY KEY); INSERT INTO calendar_events VALUES ('a')")
            .unwrap();
        let event = |id: &str| CalendarEvent {
            id: id.into(),
            ..CalendarEvent::default()
        };
        let mut events = [event("a"), event("b")];
        // Nothing was kept yet: no table is made for asking.
        keep(&conn, "a", None).unwrap();
        fill(&conn, &mut events).unwrap();
        assert!(!there(&conn).unwrap());

        keep(&conn, "a", Some(&[10])).unwrap();
        keep(&conn, "a", Some(&[5, 60])).unwrap();
        keep(&conn, "b", Some(&[])).unwrap();
        fill(&conn, &mut events).unwrap();
        assert_eq!(events[0].alarms, Some(vec![5, 60]));
        assert_eq!(events[1].alarms, Some(vec![]));
        sweep(&conn).unwrap();
        fill(&conn, &mut events).unwrap();
        assert_eq!(events[1].alarms, None);
        keep(&conn, "a", None).unwrap();
        fill(&conn, &mut events[..1]).unwrap();
        assert_eq!(events[0].alarms, None);
    }
}
