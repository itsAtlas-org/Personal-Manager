// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Looking in Google Calendar for one question: the account's own calendar on the days it names, by what
//! it is about, or in the next weeks. The events come back as PM's own, read by the calendar's parser.

use chrono::{Days, NaiveDate};
use chrono_tz::Tz;
use serde_json::{json, Value};
use tokio::time::Instant;

use super::mcp::{ask_each, Asking, Outcomes, Tool};
use crate::calendar::{self, CalendarEvent};

/// The most events of an account: on the days that were asked for, and by what they are about.
const LISTED: usize = 40;
const FOUND: usize = 10;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Sought {
    /// Words of the question, as they were typed.
    pub words: Vec<String>,
    /// The days to look at, the last one included, where the question names some or has no words.
    pub days: Option<(NaiveDate, NaiveDate)>,
    pub zone: Tz,
}

/// An event Google found.
#[derive(Clone)]
pub(crate) struct Event {
    /// Its `id` is Google's own of it, and it is in no calendar of PM's.
    pub event: CalendarEvent,
    /// Google gives a repeating event with the time of its first.
    pub is_first_of_many: bool,
    /// Its page at Google, checked.
    pub url: Option<String>,
}

fn question(sought: &Sought) -> (Tool, Value) {
    if let Some((from, to)) = sought.days {
        let after = to.checked_add_days(Days::new(1)).unwrap_or(to);
        let about = json!({
            "startTime": format!("{from}T00:00:00"),
            "endTime": format!("{after}T00:00:00"),
            "timeZone": sought.zone.name(),
            "orderBy": "startTime",
            "pageSize": LISTED,
        });
        return (Tool::ListEvents, about);
    }
    let about = json!({ "query": sought.words.join(" "), "pageSize": FOUND });
    (Tool::SearchEvents, about)
}

fn event(given: &Value) -> Option<Event> {
    let mut given = given.clone();
    let is_first_of_many = calendar::is_master(&given);
    if is_first_of_many {
        // The parser keeps no series, only its days.
        given.as_object_mut()?.remove("recurrence");
    }
    let mut event = calendar::parse_event("", &given)?;
    event.id = given.get("id")?.as_str()?.to_string();
    let declined = event
        .attendees
        .iter()
        .any(|a| a.is_self && a.response.as_deref() == Some("declined"));
    let url = event.html_link.as_deref().unwrap_or_default();
    let url = super::page_at(url, &["calendar.google.com", "www.google.com/calendar"]);
    (!declined).then_some(Event {
        event,
        is_first_of_many,
        url,
    })
}

pub(super) async fn look(
    accounts: &[String],
    sought: &Sought,
    until: Instant,
    ask: &impl Asking,
) -> (Vec<Event>, Outcomes) {
    if sought.words.is_empty() && sought.days.is_none() {
        return (Vec::new(), Vec::new());
    }
    let (tool, about) = question(sought);
    let wanted: Vec<_> = accounts
        .iter()
        .map(|account| (account.clone(), tool, about.clone()))
        .collect();
    let (pages, outcomes) = ask_each(&wanted, until, ask).await;
    let mut seen = std::collections::HashSet::new();
    let events = pages
        .iter()
        .flatten()
        .filter_map(|page| page.get("events")?.as_array())
        .flatten()
        .filter_map(event)
        // Two accounts that are invited to one event.
        .filter(|e| seen.insert((e.event.id.clone(), e.event.start.clone())))
        .collect();
    (events, outcomes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn named_days_are_listed_and_words_searched_for() {
        let day: NaiveDate = "2026-02-01".parse().unwrap();
        let mut sought = Sought {
            words: vec!["dentist".into()],
            days: None,
            zone: chrono_tz::Europe::Zurich,
        };
        let (tool, about) = question(&sought);
        assert_eq!(tool, Tool::SearchEvents);
        assert_eq!(about["query"], "dentist");
        sought.days = Some((day, day));
        let (tool, about) = question(&sought);
        assert_eq!(tool, Tool::ListEvents);
        assert_eq!(about["startTime"], "2026-02-01T00:00:00");
        assert_eq!(about["endTime"], "2026-02-02T00:00:00");
        assert_eq!(about["timeZone"], "Europe/Zurich");
    }

    #[test]
    fn an_event_is_read_as_the_calendars_own() {
        let given = |more: Value| {
            let mut event = json!({
                "id": "e1", "summary": "Dentist", "location": "Main Street 4",
                "start": { "dateTime": "2026-02-01T09:00:00+01:00" },
                "end": { "dateTime": "2026-02-01T09:30:00+01:00" },
                "htmlLink": "https://www.google.com/calendar/event?eid=abc",
            });
            let more = more.as_object().unwrap().clone();
            event.as_object_mut().unwrap().extend(more);
            event
        };
        let one = event(&given(json!({}))).unwrap();
        assert_eq!(
            (one.event.id.as_str(), one.event.summary.as_str()),
            ("e1", "Dentist")
        );
        assert!(one.url.is_some() && !one.is_first_of_many);
        let weekly = json!({ "recurrence": ["RRULE:FREQ=WEEKLY"] });
        assert!(event(&given(weekly)).unwrap().is_first_of_many);
        let not_going = json!({ "attendees": [{ "email": "mia@example.org", "self": true,
                                                "responseStatus": "declined" }] });
        assert!(event(&given(not_going)).is_none());
        assert!(event(&given(json!({ "status": "cancelled" }))).is_none());
    }
}
