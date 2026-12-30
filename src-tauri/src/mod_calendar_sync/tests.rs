// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

const MOD: &str = "atlas.finances";
const NAME: &str = "Finances";

fn item(start: &str, every: u32, unit: Unit) -> Item {
    Item {
        key: "a".into(),
        title: "Example Music".into(),
        start: start.into(),
        repeat: Rhythm { every, unit },
        lines: vec!["Amount: 10.99 GBP".into(), "Note: Family & friends".into()],
        uid: None,
    }
}

fn monthly() -> Item {
    item("2027-01-15", 1, Unit::Month)
}

fn event(item: &Item) -> Value {
    new_event(MOD, NAME, item).unwrap()
}

fn with(mut event: Value, key: &str, value: Value) -> Value {
    event[key] = value;
    event
}

/// A link as it stands once `item` has been written.
fn link(item: &Item) -> Link {
    Link {
        event: "e1".into(),
        made: true,
        sending: false,
        item: Some(item.clone()),
        seen: Some(seen(&event(item))),
        edit: None,
        keep: false,
    }
}

fn d(s: &str) -> NaiveDate {
    day(s).unwrap()
}

#[test]
fn a_new_event_is_one_free_all_day_event_that_repeats_and_reads_back_the_same() {
    let it = monthly();
    let made = event(&it);
    assert_eq!(made["start"], json!({ "date": "2027-01-15" }));
    assert_eq!(made["end"], json!({ "date": "2027-01-16" }));
    assert_eq!(made["transparency"], "transparent");
    assert_eq!(
        made["description"],
        "[Finances, kept up to date by PM]\nAmount: 10.99 GBP\nNote: Family & friends\n[end of the part PM writes]"
    );
    assert_eq!(key_on(&made, MOD), Some("a"));
    assert_eq!(key_on(&made, "someone.else"), None);
    assert_eq!(seen(&made), meant(&it));
    // Nobody is invited and no reminder is set.
    assert!(made.get("attendees").is_none() && made.get("reminders").is_none());
}

#[test]
fn every_rhythm_reads_back_from_its_own_rule() {
    for start in [
        "2027-01-15",
        "2027-01-29",
        "2027-01-30",
        "2027-01-31",
        "2028-02-29",
    ] {
        for unit in [Unit::Week, Unit::Month, Unit::Year] {
            for every in [1, 3] {
                let it = item(start, every, unit);
                assert_eq!(seen(&event(&it)), meant(&it), "{start} {every} {unit:?}");
            }
        }
    }
}

/// From the 31st, each month has it, on its last day where it must, and March on the 31st again: of the days
/// from the 28th to the one it began on, the last one there is.
#[test]
fn a_short_month_has_it_on_its_last_day() {
    let of = |start: &str, unit| rule(d(start), Rhythm { every: 1, unit });
    assert_eq!(
        of("2027-01-31", Unit::Month),
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1"
    );
    assert_eq!(
        of("2027-01-29", Unit::Month),
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29;BYSETPOS=-1"
    );
    assert_eq!(
        of("2028-02-29", Unit::Year),
        "RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=28,29;BYSETPOS=-1"
    );
    assert_eq!(
        of("2027-01-28", Unit::Month),
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=28"
    );
}

#[test]
fn a_rule_google_or_a_person_wrote_is_read_only_when_it_says_the_same() {
    let start = d("2027-01-15"); // a Friday
    let read = |rule: &str| repeats(&[rule.to_string()], start);
    let every = |every, unit| Repeats::Every(Rhythm { every, unit });
    assert_eq!(read("RRULE:FREQ=MONTHLY"), every(1, Unit::Month));
    assert_eq!(
        read("RRULE:FREQ=WEEKLY;WKST=SU;INTERVAL=4;BYDAY=FR"),
        every(4, Unit::Week)
    );
    assert_eq!(
        read("RRULE:FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=15"),
        every(1, Unit::Year)
    );
    assert_eq!(read("RRULE:FREQ=MONTHLY;BYDAY=3FR"), Repeats::Other);
    assert_eq!(read("RRULE:FREQ=WEEKLY;BYDAY=MO,FR"), Repeats::Other);
    assert_eq!(read("RRULE:FREQ=DAILY"), Repeats::Other);
    assert_eq!(read("RRULE:FREQ=MONTHLY;COUNT=3"), Repeats::Ends);
    assert_eq!(read("RRULE:FREQ=MONTHLY;UNTIL=20271231"), Repeats::Ends);
    assert_eq!(repeats(&[], start), Repeats::Other);
}

#[test]
fn the_block_stands_beside_what_the_person_wrote() {
    let ours = block(NAME, &["Amount: 1.00 GBP".into()]);
    let text = with_block("Ring them first.", Some(&ours));
    assert!(text.starts_with("Ring them first.\n\n[Finances"));
    assert_eq!(
        read_block(&text),
        Some(vec!["Amount: 1.00 GBP".to_string()])
    );
    let after = format!("{text}\nAnd ask for Sam.");
    let newer = with_block(&after, Some(&block(NAME, &["Amount: 2.00 GBP".into()])));
    assert!(newer.starts_with("Ring them first.") && newer.ends_with("And ask for Sam."));
    assert_eq!(
        read_block(&newer),
        Some(vec!["Amount: 2.00 GBP".to_string()])
    );
    assert_eq!(
        with_block(&newer, None),
        "Ring them first.\n\nAnd ask for Sam."
    );
    assert_eq!(with_block(&ours, None), "");
    assert_eq!(read_block("Nothing of PM's"), None);
}

/// Google keeps a description as HTML once it was edited there.
#[test]
fn the_block_is_read_and_replaced_in_a_formatted_description() {
    let html = "<b>Mine</b><br>[Finances, kept up to date by PM]<br>Amount: 10.99&nbsp;GBP<br>\
                Note: Family &amp; friends<br>[end of the part PM writes]<br>More";
    assert_eq!(read_block(html), Some(monthly().lines));
    let newer = with_block(html, Some(&block(NAME, &["Note: <b> & co".into()])));
    assert!(newer.starts_with("<b>Mine</b><br>[Finances") && newer.ends_with("<br>More"));
    assert!(newer.contains("Note: &lt;b&gt; &amp; co"));
    assert_eq!(read_block(&newer), Some(vec!["Note: <b> & co".to_string()]));
    assert_eq!(with_block(html, None), "<b>Mine</b><br><br><br>More");
}

#[test]
fn a_line_cant_pass_for_one_of_the_marks() {
    assert!(line_ok("Note: [family]"));
    assert!(!line_ok("x [end of the part PM writes]"));
    assert!(!line_ok("[Else, kept up to date by PM]"));
}

#[test]
fn nothing_is_sent_when_both_sides_agree() {
    let it = monthly();
    assert_eq!(
        decide(Some(&it), Some(&link(&it)), Held::Event(&event(&it))),
        Step::Settle
    );
    assert_eq!(decide(Some(&it), None, Held::Gone), Step::Create);
    assert_eq!(decide(None, None, Held::Gone), Step::Drop);
}

#[test]
fn a_change_in_the_mod_writes_only_what_changed() {
    let was = monthly();
    let now = Item {
        lines: vec!["Amount: 12.99 GBP".into()],
        ..was.clone()
    };
    let step = decide(Some(&now), Some(&link(&was)), Held::Event(&event(&was)));
    let lines = Fields {
        lines: true,
        ..Fields::default()
    };
    assert_eq!(step, Step::Patch(lines));
    let sent = patch(MOD, NAME, &now, &event(&was), lines).unwrap();
    let keys: Vec<&String> = sent.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["description", "extendedProperties"]);
}

#[test]
fn a_change_in_google_is_offered_and_never_written_over() {
    let it = monthly();
    let edited = with(event(&it), "summary", json!("Example Music Plus"));
    let offer = Step::Offer(Edit {
        title: Some("Example Music Plus".into()),
        ..Edit::default()
    });
    assert_eq!(
        decide(Some(&it), Some(&link(&it)), Held::Event(&edited)),
        offer
    );
    // Not even when the mod has something new to say as well.
    let newer = Item {
        lines: vec!["Amount: 12.99 GBP".into()],
        ..it.clone()
    };
    assert_eq!(
        decide(Some(&newer), Some(&link(&it)), Held::Event(&edited)),
        offer
    );
    // The person took it over: both say the same.
    let taken = Item {
        title: "Example Music Plus".into(),
        ..it.clone()
    };
    assert_eq!(
        decide(Some(&taken), Some(&link(&it)), Held::Event(&edited)),
        Step::Settle
    );
    // They chose the mod's version.
    let kept = Link {
        keep: true,
        ..link(&it)
    };
    let title = Fields {
        title: true,
        ..Fields::default()
    };
    assert_eq!(
        decide(Some(&it), Some(&kept), Held::Event(&edited)),
        Step::Patch(title)
    );
}

#[test]
fn each_kind_of_change_in_google_is_told_apart() {
    let it = monthly();
    let offered = |event: Value| match decide(Some(&it), Some(&link(&it)), Held::Event(&event)) {
        Step::Offer(edit) => edit,
        other => panic!("{other:?}"),
    };
    let day = with(event(&it), "start", json!({ "date": "2027-01-20" }));
    let edit = offered(day);
    assert_eq!(edit.start.as_deref(), Some("2027-01-20"));
    let ends = with(
        event(&it),
        "recurrence",
        json!(["RRULE:FREQ=MONTHLY;UNTIL=20270601"]),
    );
    assert_eq!(offered(ends).repeats, Some(Repeats::Ends));
    let text = event(&it)["description"]
        .as_str()
        .unwrap()
        .replace("10.99", "11.99");
    let lines = offered(with(event(&it), "description", json!(text)))
        .lines
        .unwrap();
    assert_eq!(lines[0], "Amount: 11.99 GBP");
    // The lines were taken out.
    let none = offered(with(event(&it), "description", json!("Mine")));
    assert_eq!(none.lines, Some(vec![]));
}

/// What the person writes around PM's lines, and every field PM doesn't write, is theirs: no change to offer.
#[test]
fn what_pm_doesnt_write_is_nobodys_business() {
    let it = monthly();
    let text = format!(
        "Ring them.\n{}",
        event(&it)["description"].as_str().unwrap()
    );
    let theirs = with(
        with(event(&it), "description", json!(text)),
        "colorId",
        json!("5"),
    );
    assert_eq!(
        decide(Some(&it), Some(&link(&it)), Held::Event(&theirs)),
        Step::Settle
    );
}

#[test]
fn an_event_deleted_in_google_is_offered_and_made_again_only_on_a_yes() {
    let it = monthly();
    let gone = Step::Offer(Edit::gone());
    assert_eq!(decide(Some(&it), Some(&link(&it)), Held::Gone), gone);
    let kept = Link {
        keep: true,
        ..link(&it)
    };
    assert_eq!(decide(Some(&it), Some(&kept), Held::Gone), Step::Create);
    // One whose answer never came, and that isn't there: it goes out again under its own id.
    let sending = Link {
        sending: true,
        ..link(&it)
    };
    assert_eq!(decide(Some(&it), Some(&sending), Held::Gone), Step::Create);
}

#[test]
fn only_an_event_pm_made_is_ever_deleted() {
    let it = monthly();
    let linked = Link {
        made: false,
        ..link(&it)
    };
    let there = event(&it);
    assert_eq!(
        decide(None, Some(&link(&it)), Held::Event(&there)),
        Step::Delete
    );
    assert_eq!(
        decide(None, Some(&linked), Held::Event(&there)),
        Step::Unlink
    );
    assert_eq!(decide(None, Some(&link(&it)), Held::Gone), Step::Drop);
    let off = unlinked(&with(
        there,
        "description",
        json!(with_block("Mine", Some(&block(NAME, &[])))),
    ));
    assert_eq!(off["description"], "Mine");
    assert_eq!(
        off["extendedProperties"]["private"][KEY_PROPERTY],
        Value::Null
    );
}

/// An event the person had already keeps its title, its day and its time until the mod changes them.
#[test]
fn a_linked_event_gets_pms_lines_and_keeps_the_rest() {
    let it = monthly();
    let own = json!({
        "summary": "music sub", "description": "Mine",
        "start": { "dateTime": "2026-03-15T09:00:00Z", "timeZone": "Europe/London" },
        "end": { "dateTime": "2026-03-15T09:30:00Z", "timeZone": "Europe/London" },
        "recurrence": ["RRULE:FREQ=MONTHLY"],
    });
    let linked = Link {
        made: false,
        item: Some(Item {
            lines: vec![],
            ..it.clone()
        }),
        seen: Some(seen(&own)),
        ..link(&it)
    };
    let step = decide(Some(&it), Some(&linked), Held::Event(&own));
    assert_eq!(
        step,
        Step::Patch(Fields {
            lines: true,
            ..Fields::default()
        })
    );
    // When the mod does move it, it keeps its time of day and its length.
    let when = Fields {
        when: true,
        ..Fields::default()
    };
    let body = patch(MOD, NAME, &it, &own, when).unwrap();
    assert_eq!(
        body["start"],
        json!({ "dateTime": "2027-01-15T09:00:00", "timeZone": "Europe/London" })
    );
    assert_eq!(body["end"]["dateTime"], "2027-01-15T09:30:00");
}

#[test]
fn many_deletes_at_once_wait_for_a_yes() {
    assert!(may_delete(3, 3) && may_delete(5, 10));
    assert!(!may_delete(4, 4) && !may_delete(6, 10));
}

#[test]
fn a_list_and_a_state_are_kept_and_forgotten() {
    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
    assert_eq!(items(&conn, MOD).unwrap(), None);
    assert!(set_items(&conn, MOD, &[monthly()]).unwrap());
    assert!(!set_items(&conn, MOD, &[monthly()]).unwrap());
    let state_of = State {
        calendar: "c".into(),
        links: [("a".to_string(), link(&monthly()))].into(),
        ..State::default()
    };
    set_state(&conn, MOD, &state_of).unwrap();
    assert_eq!(state(&conn, MOD).unwrap(), Some(state_of));
    db::set_setting(&conn, &items_setting(MOD), "{").unwrap();
    assert_eq!(items(&conn, MOD).unwrap(), None);
    forget(&conn, MOD).unwrap();
    assert_eq!(state(&conn, MOD).unwrap(), None);
}
