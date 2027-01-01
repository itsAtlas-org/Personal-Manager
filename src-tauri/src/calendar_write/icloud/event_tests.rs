// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Tests for reading and changing one iCloud event file. All names and events are invented.

use super::*;

const ME: &str = "sam@icloud.com";

fn reader() -> Reader {
    Reader {
        calendar_id: "icloudcal:sam:home".into(),
        me: ME.into(),
        addresses: vec![ME.into(), "sam@example.com".into()],
        here: Tz::Europe__London,
    }
}

fn now() -> DateTime<Utc> {
    "2026-10-01T08:00:00Z".parse().unwrap()
}

fn file(events: &str) -> String {
    format!(
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Apple Inc.//iOS 26.0//EN\n{events}END:VCALENDAR\n"
    )
    .replace('\n', "\r\n")
}

/// One event of a file, `lines` beside its UID.
fn event(lines: &str) -> String {
    format!("BEGIN:VEVENT\nUID:U-1\n{lines}END:VEVENT\n")
}

fn object(events: &str) -> Object {
    Object::read(&file(events), "\"v1\"").expect("the file reads")
}

const LUNCH: &str = "DTSTAMP:20260901T100000Z\nCREATED:20260901T100000Z\nSEQUENCE:2\n\
                     SUMMARY:Lunch\\, late\nDTSTART;TZID=Europe/Paris:20261012T120000\n\
                     DTEND;TZID=Europe/Paris:20261012T130000\nLOCATION:Cafe\n\
                     X-APPLE-STRUCTURED-LOCATION;X-TITLE=Cafe:geo:1,2\n\
                     DESCRIPTION:Bring the plans\nX-ODD;P=1:kept\n";
/// Monday mornings from 5 October, the 19th removed, the 26th moved an hour later and renamed.
const WEEKLY: &str = "DTSTAMP:20260901T100000Z\nSUMMARY:Stand-up\nLOCATION:Room 1\n\
                      DTSTART;TZID=Europe/London:20261005T090000\n\
                      DTEND;TZID=Europe/London:20261005T093000\nRRULE:FREQ=WEEKLY\n";

fn weekly() -> String {
    event(WEEKLY)
}

fn weekly_with_changes() -> String {
    format!(
        "{}{}",
        event(&format!(
            "{WEEKLY}EXDATE;TZID=Europe/London:20261019T090000\n"
        )),
        event(
            "DTSTAMP:20260902T100000Z\nSUMMARY:Planning\nLOCATION:Room 1\n\
             RECURRENCE-ID;TZID=Europe/London:20261026T090000\n\
             DTSTART;TZID=Europe/London:20261026T100000\n\
             DTEND;TZID=Europe/London:20261026T103000\n"
        )
    )
}

fn body(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap()
}

fn change(events: &str, which: Which, with: Value) -> Result<Object, Refusal> {
    let text = reader().change(&object(events), which, &body(with), now())?;
    Ok(Object::read(&text, "\"v2\"").expect("what PM writes reads back"))
}

/// The value of a line of the file's `at`th event.
fn line(object: &Object, at: usize, name: &str) -> Option<String> {
    let event = object.file.parts(EVENT).nth(at)?;
    event.lines().into_iter().find(|l| ics::is_prop(l, name))
}

#[test]
fn a_one_off_reads_as_google_would_say_it() {
    let read = reader().read(&object(&event(LUNCH)), Which::Whole).unwrap();
    assert_eq!(read["id"], "U-1");
    assert_eq!(read["etag"], "\"v1\"");
    assert_eq!(read["summary"], "Lunch, late");
    assert_eq!(read["location"], "Cafe");
    assert_eq!(read["description"], "Bring the plans");
    assert_eq!(
        read["start"],
        json!({"dateTime": "2026-10-12T12:00:00+02:00", "timeZone": "Europe/Paris"})
    );
    assert_eq!(read["organizer"]["self"], true);
    assert_eq!(read["transparency"], "opaque");
    assert_eq!(
        read["reminders"],
        json!({"useDefault": false, "overrides": []})
    );
    assert!(read.get("recurrence").is_none() && read.get("attendees").is_none());
    let row = crate::calendar_icloud::row_of(&read[ORIGINAL]).unwrap();
    assert_eq!(row.id, "icloudcal:sam:home:U-1");
    assert_eq!(row.summary, "Lunch, late");
    assert_eq!(row.etag.as_deref(), Some("\"v1\""));
}

#[test]
fn a_time_in_utc_or_without_a_zone_names_none() {
    let utc = event("SUMMARY:A\nDTSTART:20261012T120000Z\nDURATION:PT45M\n");
    let read = reader().read(&object(&utc), Which::Whole).unwrap();
    assert_eq!(read["start"], json!({"dateTime": "2026-10-12T12:00:00Z"}));
    assert_eq!(read["end"], json!({"dateTime": "2026-10-12T12:45:00Z"}));
    let floating = event("SUMMARY:A\nDTSTART:20261012T120000\nDTEND:20261012T130000\n");
    let read = reader().read(&object(&floating), Which::Whole).unwrap();
    assert_eq!(
        read["start"],
        json!({"dateTime": "2026-10-12T12:00:00+01:00"})
    );
}

#[test]
fn a_file_of_two_events_or_cut_short_is_left_alone() {
    let two = file(&format!(
        "{}{}",
        event("DTSTART:20261012T120000Z\n"),
        event("DTSTART:20261013T120000Z\n").replace("U-1", "U-2")
    ));
    assert!(Object::read(&two, "v").is_none());
    let whole = file(&event(LUNCH));
    assert!(Object::read(&whole[..whole.len() - 20], "v").is_none());
    assert!(Object::read(&file(""), "v").is_none());
}

#[test]
fn an_occurrence_reads_at_its_own_time_and_place_in_the_series() {
    let object = object(&weekly_with_changes());
    let read = reader()
        .read(&object, Which::Occurrence("2026-10-12T08:00:00Z"))
        .unwrap();
    assert_eq!(read["id"], "U-1:2026-10-12T08:00:00Z");
    assert_eq!(read["recurringEventId"], "U-1");
    assert_eq!(read["summary"], "Stand-up");
    assert_eq!(read["start"], read["originalStartTime"]);
    assert_eq!(
        read["start"],
        json!({"dateTime": "2026-10-12T09:00:00+01:00", "timeZone": "Europe/London"})
    );
    // The clocks have gone back by the 26th.
    let moved = reader()
        .read(&object, Which::Occurrence("2026-10-26T09:00:00Z"))
        .unwrap();
    assert_eq!(moved["summary"], "Planning");
    assert_eq!(moved["start"]["dateTime"], "2026-10-26T10:00:00Z");
    assert_eq!(
        moved["originalStartTime"]["dateTime"],
        "2026-10-26T09:00:00Z"
    );
    let removed = reader()
        .read(&object, Which::Occurrence("2026-10-19T08:00:00Z"))
        .unwrap();
    assert_eq!(removed["status"], "cancelled");
    // No occurrence at all.
    assert!(reader()
        .read(&object, Which::Occurrence("2026-10-13T08:00:00Z"))
        .is_none());
}

#[test]
fn a_series_lists_its_changed_and_removed_occurrences() {
    let object = object(&weekly_with_changes());
    let series = reader().read(&object, Which::Whole).unwrap();
    assert_eq!(series["recurrence"], json!(["RRULE:FREQ=WEEKLY"]));
    let ids = |list: &[Value]| -> Vec<(String, bool)> {
        list.iter()
            .map(|e| {
                (
                    e["id"].as_str().unwrap().to_string(),
                    e["status"] == "cancelled",
                )
            })
            .collect()
    };
    let changed = reader().changed(&object);
    assert_eq!(
        ids(&changed),
        [
            ("U-1:2026-10-26T09:00:00Z".into(), false),
            ("U-1:2026-10-19T08:00:00Z".into(), true)
        ]
    );
    let (from, to) = (
        "2026-10-01T00:00:00Z".parse().unwrap(),
        "2026-11-01T00:00:00Z".parse().unwrap(),
    );
    let (list, complete) = reader().instances(&object, from, to);
    assert!(complete);
    let mut held = ids(&list);
    held.sort();
    assert_eq!(
        held,
        [
            ("U-1:2026-10-05T08:00:00Z".into(), false),
            ("U-1:2026-10-12T08:00:00Z".into(), false),
            ("U-1:2026-10-19T08:00:00Z".into(), true),
            ("U-1:2026-10-26T09:00:00Z".into(), false),
        ]
    );
}

#[test]
fn a_change_touches_only_its_own_lines() {
    let after = change(
        &event(LUNCH),
        Which::Whole,
        json!({"summary": "Dinner; with \\ Kim", "transparency": "transparent"}),
    )
    .unwrap();
    assert_eq!(
        line(&after, 0, "SUMMARY").unwrap(),
        "SUMMARY:Dinner\\; with \\\\ Kim"
    );
    assert_eq!(line(&after, 0, "TRANSP").unwrap(), "TRANSP:TRANSPARENT");
    assert_eq!(line(&after, 0, "SEQUENCE").unwrap(), "SEQUENCE:3");
    assert_eq!(
        line(&after, 0, "LAST-MODIFIED").unwrap(),
        "LAST-MODIFIED:20261001T080000Z"
    );
    for (name, held) in [
        ("X-ODD", "X-ODD;P=1:kept"),
        ("DTSTART", "DTSTART;TZID=Europe/Paris:20261012T120000"),
        ("CREATED", "CREATED:20260901T100000Z"),
    ] {
        assert_eq!(line(&after, 0, name).as_deref(), Some(held));
    }
    assert!(line(&after, 0, "X-APPLE-STRUCTURED-LOCATION").is_some());
    let read = reader().read(&after, Which::Whole).unwrap();
    assert_eq!(read["summary"], "Dinner; with \\ Kim");
}

#[test]
fn a_new_place_takes_the_old_pin_with_it() {
    let after = change(&event(LUNCH), Which::Whole, json!({"location": "Park"})).unwrap();
    assert_eq!(line(&after, 0, "LOCATION").unwrap(), "LOCATION:Park");
    assert!(line(&after, 0, "X-APPLE-STRUCTURED-LOCATION").is_none());
    let none = change(&event(LUNCH), Which::Whole, json!({"location": ""})).unwrap();
    assert!(line(&none, 0, "LOCATION").is_none());
}

#[test]
fn a_new_time_describes_its_zone() {
    let after = change(
        &event("SUMMARY:A\nDTSTART:20261012T120000Z\nDURATION:PT45M\n"),
        Which::Whole,
        json!({
            "start": {"dateTime": "2026-10-12T09:00:00-04:00", "timeZone": "America/New_York"},
            "end": {"dateTime": "2026-10-12T10:00:00-04:00", "timeZone": "America/New_York"},
        }),
    )
    .unwrap();
    assert_eq!(
        line(&after, 0, "DTSTART").unwrap(),
        "DTSTART;TZID=America/New_York:20261012T090000"
    );
    assert!(line(&after, 0, "DURATION").is_none());
    assert_eq!(after.file.parts("VTIMEZONE").count(), 1);
    // Described before the event that uses it, and once.
    assert!(after.text.find("BEGIN:VTIMEZONE") < after.text.find("BEGIN:VEVENT"));
    let days = change(
        &event(LUNCH),
        Which::Whole,
        json!({"start": {"date": "2026-10-12"}, "end": {"date": "2026-10-13"}}),
    )
    .unwrap();
    assert_eq!(
        line(&days, 0, "DTSTART").unwrap(),
        "DTSTART;VALUE=DATE:20261012"
    );
}

#[test]
fn the_second_of_a_repeated_hour_is_refused() {
    let at = |offset: &str| {
        change(
            &event(LUNCH),
            Which::Whole,
            json!({
                "start": {"dateTime": format!("2026-10-25T01:30:00{offset}"), "timeZone": "Europe/London"},
                "end": {"dateTime": "2026-10-25T03:00:00+00:00", "timeZone": "Europe/London"},
            }),
        )
    };
    assert!(at("+01:00").is_ok());
    assert_eq!(at("+00:00").err(), Some(Refusal::RepeatedHour));
}

#[test]
fn one_occurrence_becomes_a_copy_with_its_own_start() {
    let after = change(
        &weekly(),
        Which::Occurrence("2026-10-26T09:00:00Z"),
        json!({"summary": "Retro"}),
    )
    .unwrap();
    assert_eq!(after.file.parts(EVENT).count(), 2);
    // The series itself is as it was.
    assert_eq!(line(&after, 0, "SUMMARY").unwrap(), "SUMMARY:Stand-up");
    assert!(line(&after, 0, "LAST-MODIFIED").is_none());
    assert_eq!(line(&after, 1, "SUMMARY").unwrap(), "SUMMARY:Retro");
    assert_eq!(
        line(&after, 1, "RECURRENCE-ID").unwrap(),
        "RECURRENCE-ID;TZID=Europe/London:20261026T090000"
    );
    assert_eq!(
        line(&after, 1, "DTEND").unwrap(),
        "DTEND;TZID=Europe/London:20261026T093000"
    );
    assert!(line(&after, 1, "RRULE").is_none());
    // Changed again, it stays one copy.
    let again = reader()
        .change(
            &after,
            Which::Occurrence("2026-10-26T09:00:00Z"),
            &body(json!({"location": "Park"})),
            now(),
        )
        .unwrap();
    let again = Object::read(&again, "v3").unwrap();
    assert_eq!(again.file.parts(EVENT).count(), 2);
    assert_eq!(line(&again, 1, "SUMMARY").unwrap(), "SUMMARY:Retro");
}

#[test]
fn an_occurrence_removed_is_a_date_left_out() {
    let object = object(&weekly_with_changes());
    let text = reader()
        .remove(&object, "2026-10-26T09:00:00Z", now())
        .unwrap();
    let after = Object::read(&text, "v2").unwrap();
    assert_eq!(after.file.parts(EVENT).count(), 1);
    assert!(text.contains("EXDATE;TZID=Europe/London:20261026T090000\r\n"));
    assert!(text.contains("EXDATE;TZID=Europe/London:20261019T090000\r\n"));
    let read = reader().read(&after, Which::Occurrence("2026-10-26T09:00:00Z"));
    assert_eq!(read.unwrap()["status"], "cancelled");
}

#[test]
fn every_occurrence_takes_what_changed_unless_it_has_its_own() {
    let after = change(
        &weekly_with_changes(),
        Which::Whole,
        json!({"summary": "Morning", "location": "Room 2"}),
    )
    .unwrap();
    assert_eq!(line(&after, 0, "SUMMARY").unwrap(), "SUMMARY:Morning");
    // Renamed on its own, so it keeps its name; its place was the series'.
    assert_eq!(line(&after, 1, "SUMMARY").unwrap(), "SUMMARY:Planning");
    assert_eq!(line(&after, 1, "LOCATION").unwrap(), "LOCATION:Room 2");
}

#[test]
fn a_series_with_changes_of_its_own_keeps_its_time() {
    let time = json!({
        "start": {"dateTime": "2026-10-05T11:00:00+01:00", "timeZone": "Europe/London"},
        "end": {"dateTime": "2026-10-05T11:30:00+01:00", "timeZone": "Europe/London"},
    });
    let refused = change(&weekly_with_changes(), Which::Whole, time.clone());
    assert_eq!(refused.err(), Some(Refusal::OwnChanges));
    let after = change(&weekly(), Which::Whole, time).unwrap();
    assert_eq!(
        line(&after, 0, "DTSTART").unwrap(),
        "DTSTART;TZID=Europe/London:20261005T110000"
    );
    let rule = json!({"recurrence": ["RRULE:FREQ=DAILY;COUNT=3"]});
    let after = change(&weekly(), Which::Whole, rule).unwrap();
    assert_eq!(
        line(&after, 0, "RRULE").unwrap(),
        "RRULE:FREQ=DAILY;COUNT=3"
    );
    let bad = json!({"recurrence": ["RRULE:FREQ=DAILY\r\nATTENDEE:mailto:x@example.com"]});
    assert_eq!(
        change(&weekly(), Which::Whole, bad).err(),
        Some(Refusal::GoogleOnly)
    );
}

#[test]
fn an_event_with_guests_or_someone_elses_is_left_alone() {
    for lines in [
        "ORGANIZER:mailto:sam@icloud.com\nATTENDEE;PARTSTAT=ACCEPTED:mailto:kim@example.com\n",
        "ORGANIZER;CN=Kim:mailto:kim@example.com\nATTENDEE:mailto:sam@icloud.com\n",
    ] {
        let event = event(&format!("{LUNCH}{lines}"));
        let refused = change(&event, Which::Whole, json!({"summary": "B"}));
        assert_eq!(refused.err(), Some(Refusal::Guests));
    }
    // The user alone on their own event is no guest.
    let mine = event(&format!(
        "{LUNCH}ORGANIZER:mailto:SAM@icloud.com\nATTENDEE:mailto:sam@example.com\n"
    ));
    assert!(change(&mine, Which::Whole, json!({"summary": "B"})).is_ok());
    let guests = json!({"attendees": [{"email": "kim@example.com"}]});
    assert_eq!(
        change(&event(LUNCH), Which::Whole, guests).err(),
        Some(Refusal::Guests)
    );
}

#[test]
fn a_zone_pm_does_not_know_is_left_alone() {
    let odd = event("SUMMARY:A\nDTSTART;TZID=Office:20261012T120000\nDURATION:PT1H\n");
    assert_eq!(
        change(&odd, Which::Whole, json!({"summary": "B"})).err(),
        Some(Refusal::Time)
    );
}

#[test]
fn a_description_is_kept_as_plain_words() {
    let html = json!({"description": "One &amp; two<br>three"});
    let after = change(&event(LUNCH), Which::Whole, html.clone()).unwrap();
    assert_eq!(
        line(&after, 0, "DESCRIPTION").unwrap(),
        "DESCRIPTION:One & two\\nthree"
    );
    let mut read = reader().read(&after, Which::Whole).unwrap();
    as_sent(&mut read, &body(html.clone()));
    assert_eq!(read["description"], html["description"]);
    let bold = json!({"description": "<b>One</b>"});
    assert_eq!(
        change(&event(LUNCH), Which::Whole, bold).err(),
        Some(Refusal::Formatting)
    );
}

fn alarm_part(lines: &str) -> String {
    format!("BEGIN:VALARM\n{lines}END:VALARM\n")
}

#[test]
fn notifications_read_and_change_one_by_one() {
    let two = event(&format!(
        "{LUNCH}{}{}",
        alarm_part("ACTION:AUDIO\nTRIGGER:-PT15M\nATTACH;VALUE=URI:Chord\n"),
        alarm_part("ACTION:NONE\nTRIGGER;VALUE=DATE-TIME:19760401T005545Z\n")
    ));
    let read = reader().read(&object(&two), Which::Whole).unwrap();
    assert_eq!(
        read["reminders"]["overrides"],
        json!([{"method": "popup", "minutes": 15}])
    );
    let more = json!({"reminders": {"useDefault": false, "overrides": [
        {"method": "popup", "minutes": 15}, {"method": "popup", "minutes": 1440}]}});
    let after = change(&two, Which::Whole, more.clone()).unwrap();
    assert!(after.text.contains("ATTACH;VALUE=URI:Chord"));
    assert!(after.text.contains("TRIGGER:-PT1440M"));
    let read = reader().read(&after, Which::Whole).unwrap();
    assert_eq!(read["reminders"], more["reminders"]);
    let none = json!({"reminders": {"useDefault": false, "overrides": []}});
    let after = change(&two, Which::Whole, none).unwrap();
    assert!(!after.text.contains("Chord") && after.text.contains("ACTION:NONE"));
    let default = json!({"reminders": {"useDefault": true}});
    assert_eq!(
        change(&two, Which::Whole, default).err(),
        Some(Refusal::DefaultReminders)
    );
    // One at a fixed time isn't one PM can show, so it never reads as "none".
    let fixed = event(&format!(
        "{LUNCH}{}",
        alarm_part("ACTION:DISPLAY\nTRIGGER;VALUE=DATE-TIME:20261012T080000Z\n")
    ));
    let read = reader().read(&object(&fixed), Which::Whole).unwrap();
    assert_eq!(read["reminders"]["overrides"], json!([{}]));
}

#[test]
fn a_new_event_is_a_whole_file_named_by_pm() {
    let id = "0123456789abcdef0123456789abcdef";
    let sent = body(json!({
        "id": id,
        "summary": "Swim",
        "start": {"dateTime": "2026-10-12T18:00:00+01:00", "timeZone": "Europe/London"},
        "end": {"dateTime": "2026-10-12T19:00:00+01:00", "timeZone": "Europe/London"},
        "recurrence": ["RRULE:FREQ=WEEKLY;COUNT=3"],
        "reminders": {"useDefault": false, "overrides": [{"method": "popup", "minutes": 0}]},
    }));
    let text = reader().create(&sent, None, now()).unwrap();
    let made = Object::read(&text, "v1").unwrap();
    assert_eq!(made.uid, id);
    assert_eq!(made.file.parts("VTIMEZONE").count(), 1);
    let read = reader().read(&made, Which::Whole).unwrap();
    for key in ["summary", "start", "end", "recurrence", "reminders"] {
        assert_eq!(read[key], sent[key], "{key}");
    }
    let (from, to) = reader().reach(&made).unwrap();
    assert_eq!(reader().instances(&made, from, to).0.len(), 3);
    assert!(reader().reach(&object(&weekly())).is_none());
}

#[test]
fn an_all_day_series_names_its_days() {
    let days = event(
        "SUMMARY:Bins\nDTSTART;VALUE=DATE:20261005\nDTEND;VALUE=DATE:20261006\nRRULE:FREQ=WEEKLY\n",
    );
    let read = reader()
        .read(&object(&days), Which::Occurrence("2026-10-12"))
        .unwrap();
    assert_eq!(read["id"], "U-1:2026-10-12");
    assert_eq!(read["start"], json!({"date": "2026-10-12"}));
    let after = change(
        &days,
        Which::Occurrence("2026-10-12"),
        json!({"start": {"date": "2026-10-13"}, "end": {"date": "2026-10-14"}}),
    )
    .unwrap();
    assert_eq!(
        line(&after, 1, "RECURRENCE-ID").unwrap(),
        "RECURRENCE-ID;VALUE=DATE:20261012"
    );
    let text = reader().remove(&after, "2026-10-19", now()).unwrap();
    assert!(text.contains("EXDATE;VALUE=DATE:20261019"));
}

#[test]
fn an_occurrence_in_the_hour_the_clocks_skip_is_left_alone() {
    let nightly = event(
        "SUMMARY:Backup\nDTSTART;TZID=Europe/London:20260322T013000\n\
         DTEND;TZID=Europe/London:20260322T014500\nRRULE:FREQ=DAILY\n",
    );
    let object = object(&nightly);
    let from = "2026-03-29T00:00:00Z".parse().unwrap();
    let to = "2026-03-29T12:00:00Z".parse().unwrap();
    let (list, _) = reader().instances(&object, from, to);
    let Some(id) = list
        .iter()
        .filter_map(|e| e["id"].as_str())
        .find(|id| id.contains("2026-03-29"))
    else {
        return;
    };
    let place = id.strip_prefix("U-1:").unwrap();
    assert_eq!(
        reader().remove(&object, place, now()).err(),
        Some(Refusal::SkippedHour)
    );
}

/// A new end leaves each occurrence changed or removed on its own where it was, while it is still one
/// of the series' occurrences; any other new rule would leave it tied to a start that is gone.
#[test]
fn a_series_ends_earlier_around_its_own_changes_or_not_at_all() {
    let events = weekly_with_changes();
    let ends = |rule: &str| change(&events, Which::Whole, json!({ "recurrence": [rule] }));
    for rule in [
        "RRULE:FREQ=WEEKLY;UNTIL=20261026T090000Z",
        "RRULE:UNTIL=20261102T090000Z;FREQ=WEEKLY",
        "RRULE:FREQ=WEEKLY;COUNT=4",
    ] {
        let after = ends(rule).unwrap_or_else(|why| panic!("{rule}: {why}"));
        assert_eq!(line(&after, 0, "RRULE").as_deref(), Some(rule));
        let changed = reader().changed(&after);
        let before = reader().changed(&object(&events));
        assert_eq!(changed.len(), before.len());
        assert_eq!(changed[0]["summary"], "Planning");
    }
    for rule in [
        // Past the one removed, short of the one changed.
        "RRULE:FREQ=WEEKLY;UNTIL=20261025T090000Z",
        "RRULE:FREQ=WEEKLY;COUNT=3",
        "RRULE:FREQ=WEEKLY;INTERVAL=2",
        "RRULE:FREQ=DAILY",
    ] {
        assert_eq!(ends(rule).err(), Some(Refusal::OwnChanges), "{rule}");
    }
    let moved = json!({
        "recurrence": ["RRULE:FREQ=WEEKLY;COUNT=4"],
        "start": {"dateTime": "2026-10-05T10:00:00+01:00", "timeZone": "Europe/London"},
        "end": {"dateTime": "2026-10-05T10:30:00+01:00", "timeZone": "Europe/London"},
    });
    let moved = change(&events, Which::Whole, moved);
    assert_eq!(moved.err(), Some(Refusal::OwnChanges));
}

/// The rest of a series cut in two is the series' own event with what is different: what Apple keeps
/// in it and PM doesn't read goes along, and so do the times as they were written.
#[test]
fn the_rest_of_a_series_keeps_what_apple_wrote() {
    let id = "0123456789abcdef0123456789abcdef";
    let series = object(&event(&format!(
        "{WEEKLY}X-APPLE-STRUCTURED-LOCATION;X-TITLE=Room 1:geo:1,2\nX-ODD;P=1:kept\n\
         BEGIN:VALARM\nACTION:AUDIO\nTRIGGER:-PT15M\nX-TONE:bell\nEND:VALARM\n"
    )));
    let whole = reader().read(&series, Which::Whole).unwrap();
    let mut rest = body(json!({
        "id": id,
        "summary": "Stand-up, short",
        "start": {"dateTime": "2026-10-19T09:00:00+01:00", "timeZone": "Europe/London"},
        "end": {"dateTime": "2026-10-19T09:30:00+01:00", "timeZone": "Europe/London"},
        "recurrence": ["RRULE:FREQ=WEEKLY"],
        "extendedProperties": {"private": {
            "pmSplitOf": "U-1", "pmSplitAt": "2026-10-19T08:00:00Z", "pmSplitPlan": "digest",
        }},
    }));
    for key in ["location", "transparency", "reminders"] {
        rest.insert(key.into(), whole[key].clone());
    }
    let made = |rest: &Map<String, Value>| {
        let text = reader().create(rest, Some(&series), now()).unwrap();
        Object::read(&text, "v1").unwrap()
    };
    let part = made(&rest);
    assert_eq!(part.uid, id);
    let read = reader().read(&part, Which::Whole).unwrap();
    for key in [
        "summary",
        "start",
        "end",
        "recurrence",
        "location",
        "reminders",
        "extendedProperties",
    ] {
        assert_eq!(read[key], rest[key], "{key}");
    }
    for kept in ["X-APPLE-STRUCTURED-LOCATION", "X-ODD"] {
        assert!(line(&part, 0, kept).is_some(), "{kept}");
    }
    assert!(part.text.contains("X-TONE:bell"));
    assert!(line(&part, 0, "RECURRENCE-ID").is_none() && line(&part, 0, "EXDATE").is_none());
    // Another place has another pin.
    rest.insert("location".into(), json!("Room 2"));
    assert!(line(&made(&rest), 0, "X-APPLE-STRUCTURED-LOCATION").is_none());

    // A series with no zone goes on with none, at its own time and at no other.
    let floating = object(&event(
        "SUMMARY:Stretch\nDTSTART:20261005T070000\nDTEND:20261005T071000\nRRULE:FREQ=WEEKLY\n",
    ));
    let starts = |hour: &str| {
        let rest = body(json!({
            "id": id,
            "summary": "Stretch",
            "start": {"dateTime": format!("2026-10-19T{hour}:00:00+01:00"), "timeZone": "Europe/London"},
            "end": {"dateTime": format!("2026-10-19T{hour}:10:00+01:00"), "timeZone": "Europe/London"},
            "recurrence": ["RRULE:FREQ=WEEKLY"],
        }));
        let text = reader().create(&rest, Some(&floating), now()).unwrap();
        line(&Object::read(&text, "v1").unwrap(), 0, "DTSTART").unwrap()
    };
    assert_eq!(starts("07"), "DTSTART:20261019T070000");
    assert_eq!(starts("08"), "DTSTART;TZID=Europe/London:20261019T080000");
}
