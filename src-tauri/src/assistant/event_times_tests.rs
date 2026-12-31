// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The times and time zones people type.

use super::*;

fn t(written: &str) -> Option<NaiveTime> {
    let time = |w: &str| NaiveTime::parse_from_str(w, "%H:%M").unwrap();
    Some(written).filter(|w| !w.is_empty()).map(time)
}

/// The start and end of a new event, where the model wrote these.
fn new(line: &str, start: &str, end: &str) -> (Option<NaiveTime>, Option<NaiveTime>) {
    Clocks::read(line).meant(t(start), t(end), true)
}

#[test]
fn a_time_is_read_however_a_model_writes_it() {
    for (written, meant) in [
        ("14:30", "14:30"),
        ("1430", "14:30"),
        ("14:30:00", "14:30"),
        ("09:00", "09:00"),
        ("9:05", "09:05"),
        ("2:30 pm", "14:30"),
        ("12am", "00:00"),
        ("24:00", "00:00"),
        ("3", ""),
        ("25:00", ""),
        ("afternoon", ""),
        ("14:30 to 15:00", ""),
        ("", ""),
    ] {
        assert_eq!(clock(written), t(meant), "{written}");
    }
}

#[test]
fn an_end_that_was_typed_is_never_lost() {
    for line in [
        "add an event call from 1430 to 1500 on the 6th",
        "add an event call 14:30-15:00",
        "add an event call 14:30 – 15:00 on 2027-01-06",
        "add an event call on 06-01-2027 1430-1500",
        "add an event call on 6 January 2027 1430 till 1500",
        "add an event call 2:30pm to 3pm",
        "add an event call 2:30 to 3pm",
        "add an event call 2:30 to 3",
        "neuer Termin Anruf 14:30 bis 15 Uhr",
        "新建日程 电话 14:30到15:00",
        "नया इवेंट कॉल 14:30 से 15:00",
    ] {
        assert_eq!(new(line, "14:30", ""), (t("14:30"), t("15:00")), "{line}");
        assert_eq!(
            new(line, "14:30", "15:30"),
            (t("14:30"), t("15:00")),
            "{line}"
        );
    }
    // Past midnight, and past noon.
    let night = "add an event ferry 22:00 to 01:00";
    assert_eq!(new(night, "22:00", ""), (t("22:00"), t("01:00")));
    let late = "add an event party 10:30 to 11:30 tonight";
    assert_eq!(new(late, "22:30", ""), (t("22:30"), t("23:30")));
    let long = "add an event fair 10:00 to 23:00";
    assert_eq!(new(long, "10:00", ""), (t("10:00"), t("23:00")));
    let lunch = "add an event lunch 11:30 to 1";
    assert_eq!(new(lunch, "11:30", ""), (t("11:30"), t("13:00")));
}

#[test]
fn a_start_that_is_not_in_the_line_gives_way() {
    let line = "add an event call 1430 to 1500 buenos aires time";
    // Counted over to London's clock, and left out.
    for start in ["17:30", ""] {
        assert_eq!(new(line, start, ""), (t("14:30"), t("15:00")));
    }
    let one = "add an event call at 14:30 tokyo time";
    assert_eq!(new(one, "05:30", ""), (t("14:30"), None));
    assert_eq!(new(one, "05:30", "06:00"), (t("14:30"), t("15:00")));
    // A half of the day that the line leaves open is the model's to say.
    assert_eq!(
        new("add an event tea at 3", "15:00", ""),
        (t("15:00"), None)
    );
    // Of a move without a zone the line has the old time too.
    let line = Clocks::read("move the 10:00 to 11:00 call to 14:00");
    assert_eq!(line.meant(t("14:00"), None, false), (t("14:00"), None));
    let line = Clocks::read("move the call from 10:00 to 11:00");
    assert_eq!(line.meant(t("11:00"), None, false), (t("11:00"), None));
    let line = Clocks::read("move the 10:00 call an hour later");
    assert_eq!(line.meant(t("11:00"), None, true), (t("11:00"), None));
}

#[test]
fn a_number_that_is_no_time_ends_nothing() {
    for line in [
        "add an event read pages 10 to 20 at 14:30",
        "add an event fair 2026 to 2027 at 14:30",
        "add an event trip 05-01-2027 at 14:30",
        "add an event 3rd to 4th round at 14:30",
        "add an event plan for January 2027 - 14:30",
    ] {
        assert_eq!(new(line, "14:30", ""), (t("14:30"), None), "{line}");
    }
}

#[test]
fn a_place_with_its_time_is_a_zone() {
    use Tz::*;
    for (line, zone_meant) in [
        (
            "1430 to 1500 on buenos aires timezone",
            America__Argentina__Buenos_Aires,
        ),
        (
            "from 1430 to 1500 on Buenos Aires time for the 6th",
            America__Argentina__Buenos_Aires,
        ),
        (
            "call at 3 in the Buenos Aires time zone",
            America__Argentina__Buenos_Aires,
        ),
        ("call at 3, time zone: New York", America__New_York),
        ("call at 3 São Paulo's time", America__Sao_Paulo),
        ("Anruf um 15 Uhr New Yorker Zeit", America__New_York),
        ("Anruf um 15 Uhr, Zeitzone Tokyo", Asia__Tokyo),
        ("call at 3pm EST", America__New_York),
        ("call 14:30-15:00 cet", Europe__Berlin),
        ("call at 3 eastern time", America__New_York),
        ("call at 3pm UK time", Europe__London),
        ("call at 15:00 UTC", UTC),
        ("call at 15:00 UTC+2", Etc__GMTMinus2),
        ("call at 15:00 GMT-3", Etc__GMTPlus3),
        ("call at 15:00 ET", America__New_York),
    ] {
        match zone(line) {
            Zone::Named(zone, _) => assert_eq!(zone, zone_meant, "{line}"),
            other => panic!("{line}: {other:?}"),
        }
    }
}

#[test]
fn a_place_alone_and_a_time_alone_are_none() {
    for line in [
        "add an event dinner in Paris at 3",
        "add an event flight to Buenos Aires 14:30 to 15:00",
        "add an event lunch time at 12",
        "add an event tea at 3 for the first time",
        "add an event wake up at 7",
        "neuer Termin um 15 Uhr et cetera",
        "add an event UK trade fair at 10",
        "add an event call at 3 PM",
    ] {
        assert_eq!(zone(line), Zone::Own, "{line}");
    }
}

#[test]
fn a_zone_pm_cannot_read_is_said_to_be_one() {
    for line in [
        "call at 3 in the Atlantis time zone",
        "call at 3 UTC+5:30",
        "Anruf um 15 Uhr Zeitzone Mumbai",
        "电话 15:00 孟买时区",
    ] {
        assert_eq!(zone(line), Zone::Unread { plainly: true }, "{line}");
    }
    for line in [
        "call at 3 Mumbai time",
        "call at 14:30 ART",
        "电话 15:00 孟买时间",
        "call at 3 San Juan time",
    ] {
        assert_eq!(zone(line), Zone::Unread { plainly: false }, "{line}");
    }
}

#[test]
fn a_zone_is_found_by_its_name_and_no_other() {
    let argentina = Tz::America__Argentina__Buenos_Aires;
    assert_eq!(by_name("america/argentina/buenos_aires"), Some(argentina));
    assert_eq!(by_name("america/new york"), Some(Tz::America__New_York));
    assert_eq!(by_name("est"), Some(Tz::America__New_York));
    for written in ["", "mars/base", "buenos aires", "local"] {
        assert_eq!(by_name(written), None, "{written}");
    }
}
