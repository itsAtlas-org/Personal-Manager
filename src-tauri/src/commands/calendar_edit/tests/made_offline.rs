// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Changes made without a connection (#1723, I-62): what is kept and shown, what goes out once Google can
//! be reached, and when PM asks first. Google is scripted, the store is a real one.

use super::super::waiting::{self, kept, Answer, Came, State, To, Why};
use super::*;
use crate::calendar_history::Band;
use chrono::{DateTime, Duration as Days, Utc};

fn now() -> DateTime<Utc> {
    "2026-10-11T10:00:00Z".parse().unwrap()
}

/// The change the editor on `event` makes while Google can't be reached.
fn keep(host: &TestHost, event: &Value, draft: &EventPatchDraft) -> Option<WriteOutcome> {
    let session = keep_session(&host.edit, target(event), event.clone(), None, None).unwrap();
    let open = open_session(&host.edit, &session).unwrap().unwrap();
    waiting::keep_edit(host, &open, draft, now()).unwrap()
}

fn all(host: &TestHost) -> Vec<kept::Waiting> {
    host.with_conn(kept::all).unwrap()
}

fn only(host: &TestHost) -> kept::Waiting {
    let mut all = all(host);
    assert_eq!(all.len(), 1);
    all.remove(0)
}

/// One try at what waits, `after` its being made, through `steps`, which must all be asked for.
async fn try_after(host: &TestHost, steps: Vec<Step>, after: Days) -> (Came, Script) {
    let script = Script::new(steps);
    let w = only(host);
    let event = w.event_id.strip_prefix("cal:").unwrap();
    let target = target(&json!({ "id": event }));
    let to = To {
        wire: &script,
        host,
        target: &target,
        calendar: &new_target(),
        editing: EditingStatus::On,
        now: now() + after,
    };
    let came = waiting::deliver(&to, w).await.unwrap();
    script.asked_all();
    (came, script)
}

async fn send(host: &TestHost, steps: Vec<Step>) -> (Came, Script) {
    try_after(host, steps, Days::minutes(5)).await
}

fn say(host: &TestHost, answer: Answer) -> bool {
    let w = only(host);
    waiting::answer(host, &w.id, w.rev, answer, now()).unwrap()
}

fn shown(host: &TestHost, event: &str) -> Option<CalendarEvent> {
    host.with_conn(|conn| calendar::event_by_id(conn, &format!("cal:{event}")))
        .unwrap()
}

/// What the calendar's ordinary sync reads.
fn band() -> Band {
    Band::live(now() - Days::days(30), now() + Days::days(390))
}

fn read(event: &Value) -> Step {
    Step::get("/events/solo", "", event.clone())
}

fn offline() -> Step {
    Step::new(
        Method::Get,
        "/events/solo",
        "",
        Scripted::Unsent(Unsent::Offline),
    )
}

fn patch_of(script: &Script) -> Value {
    first_write(script).body.expect("a body")
}

fn renamed_there() -> Value {
    written(&dentist(), &[("summary", json!("Check-up"))], "\"s5\"")
}

#[tokio::test]
async fn a_change_is_shown_at_once_and_sent_once_google_can_be_reached() {
    let event = dentist();
    let host = TestHost::holding(std::slice::from_ref(&event));
    let Some(WriteOutcome::Kept { .. }) = keep(&host, &event, &title("Retro")) else {
        panic!("it is kept");
    };
    assert_eq!(shown(&host, "solo").unwrap().summary, "Retro");
    assert_eq!(host.told(), ["cal"]);

    let (came, _) = send(&host, vec![offline()]).await;
    assert!(came == Came::Away && only(&host).state == State::Waiting);
    assert_eq!(shown(&host, "solo").unwrap().summary, "Retro");

    let saved = retitled(&event, "\"s2\"");
    let patch = Step::write(
        Method::Patch,
        "/events/solo",
        "\"s1\"",
        Scripted::Json(saved),
    );
    let (came, script) = send(&host, vec![read(&event), read(&event), patch]).await;
    assert!(came == Came::Done && all(&host).is_empty());
    assert_eq!(patch_of(&script), json!({ "summary": "Retro" }));
    assert_eq!(shown(&host, "solo").unwrap().summary, "Retro");
}

#[tokio::test]
async fn two_changes_to_an_event_go_out_as_one() {
    let event = dentist();
    let host = TestHost::holding(std::slice::from_ref(&event));
    keep(&host, &event, &title("Retro")).unwrap();
    let place = EventPatchDraft {
        location: Some("Room 2".into()),
        ..EventPatchDraft::default()
    };
    keep(&host, &event, &place).unwrap();
    let row = shown(&host, "solo").unwrap();
    assert!(row.summary == "Retro" && row.location.as_deref() == Some("Room 2"));

    let saved = written(
        &event,
        &[("summary", json!("Retro")), ("location", json!("Room 2"))],
        "\"s2\"",
    );
    let patch = Step::write(
        Method::Patch,
        "/events/solo",
        "\"s1\"",
        Scripted::Json(saved),
    );
    let (came, script) = send(&host, vec![read(&event), read(&event), patch]).await;
    assert_eq!(came, Came::Done);
    assert_eq!(
        patch_of(&script),
        json!({ "summary": "Retro", "location": "Room 2" })
    );
}

/// A sync that reads Google's older version doesn't take the change off the screen, and taking the change
/// back shows what the sync read.
#[test]
fn a_sync_lays_the_change_over_what_it_read() {
    let event = dentist();
    let host = TestHost::holding(std::slice::from_ref(&event));
    keep(&host, &event, &title("Retro")).unwrap();
    let there = written(&event, &[("location", json!("Room 7"))], "\"s4\"");
    let (rows, _) = host
        .with_conn(|conn| {
            waiting::lay_over(conn, "cal", &band(), rows_of(std::slice::from_ref(&there)))
        })
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].summary == "Retro" && rows[0].location.as_deref() == Some("Room 7"));

    assert!(!say(&host, Answer::TakeBack), "nothing to send");
    let row = shown(&host, "solo").unwrap();
    assert!(row.summary == "Dentist" && row.location.as_deref() == Some("Room 7"));
    assert!(all(&host).is_empty());
}

#[tokio::test]
async fn a_field_changed_there_that_the_person_left_alone_asks_nothing() {
    let event = dentist();
    let host = TestHost::holding(std::slice::from_ref(&event));
    keep(&host, &event, &title("Retro")).unwrap();
    let there = written(&event, &[("location", json!("Room 7"))], "\"s4\"");
    let saved = retitled(&there, "\"s6\"");
    let patch = Step::write(
        Method::Patch,
        "/events/solo",
        "\"s4\"",
        Scripted::Json(saved),
    );
    let (came, script) = send(&host, vec![read(&there), read(&there), patch]).await;
    assert_eq!(came, Came::Done);
    assert_eq!(patch_of(&script), json!({ "summary": "Retro" }));
    let row = shown(&host, "solo").unwrap();
    assert!(row.summary == "Retro" && row.location.as_deref() == Some("Room 7"));
}

/// The same field changed in both places: both versions are shown, and nothing is sent before the answer.
#[tokio::test]
async fn the_same_field_changed_in_both_places_is_asked_about() {
    for mine in [true, false] {
        let event = dentist();
        let host = TestHost::holding(std::slice::from_ref(&event));
        keep(&host, &event, &title("Retro")).unwrap();
        let there = renamed_there();
        let (came, script) = send(&host, vec![read(&there), read(&there)]).await;
        assert_eq!(came, Came::Asks);
        assert!(script.sent().iter().all(|r| r.method == Method::Get));
        let w = only(&host);
        assert!(w.state == State::Asks && w.asks.why == Some(Why::Changed));
        let [clash] = &w.asks.clashes[..] else {
            panic!("one field")
        };
        assert_eq!(clash.field, "summary");
        assert!(clash.mine == json!("Retro") && clash.theirs == json!("Check-up"));

        // An answer to a question that has changed since counts for nothing.
        let fields = |mine: &[&str]| Answer::Fields {
            mine: mine.iter().map(|f| f.to_string()).collect(),
        };
        assert!(waiting::answer(&*host, &w.id, w.rev - 1, fields(&[]), now()).is_err());

        if mine {
            assert!(say(&host, fields(&["summary"])));
            let saved = retitled(&there, "\"s6\"");
            let patch = Step::write(
                Method::Patch,
                "/events/solo",
                "\"s5\"",
                Scripted::Json(saved),
            );
            let (came, _) = send(&host, vec![read(&there), read(&there), patch]).await;
            assert_eq!(came, Came::Done);
            assert_eq!(shown(&host, "solo").unwrap().summary, "Retro");
        } else {
            assert!(!say(&host, fields(&[])), "nothing is left to send");
            assert_eq!(shown(&host, "solo").unwrap().summary, "Check-up");
        }
        assert!(all(&host).is_empty());
    }
}

#[tokio::test]
async fn an_old_change_asks_before_it_is_sent() {
    let event = dentist();
    let host = TestHost::holding(std::slice::from_ref(&event));
    keep(&host, &event, &title("Retro")).unwrap();
    let (came, _) = try_after(&host, Vec::new(), Days::hours(25)).await;
    assert!(came == Came::Asks && only(&host).asks.why == Some(Why::Old));
    assert!(say(&host, Answer::Send));
    assert_eq!(only(&host).state, State::Waiting);
}

#[tokio::test]
async fn a_changed_event_that_is_gone_there_can_be_made_again() {
    let event = dentist();
    let host = TestHost::holding(std::slice::from_ref(&event));
    keep(&host, &event, &title("Retro")).unwrap();
    let (came, _) = send(&host, vec![Step::status("/events/solo", "", 404)]).await;
    assert!(came == Came::Asks && only(&host).asks.why == Some(Why::Gone));
    assert!(say(&host, Answer::Again));
    let w = only(&host);
    let kept::What::New { body, sent, .. } = &w.what else {
        panic!("a new event")
    };
    assert!(body["summary"] == "Retro" && !sent && w.event_id != "cal:solo");
    assert!(shown(&host, "solo").is_none());
    let (_, id) = w.event_id.split_once(':').unwrap();
    assert_eq!(shown(&host, id).unwrap().summary, "Retro");
}

/// Somebody else on the event: a change would email them, so it isn't kept, and one that was kept before
/// they came asks.
#[tokio::test]
async fn a_change_that_could_email_somebody_never_goes_by_itself() {
    let mut invited = dentist();
    invited["attendees"] = json!([
        { "email": "me@example.com", "self": true, "organizer": true, "responseStatus": "accepted" },
        { "email": "ada@example.com", "responseStatus": "accepted" }
    ]);
    let host = TestHost::holding(std::slice::from_ref(&invited));
    assert!(keep(&host, &invited, &title("Retro")).is_none());
    assert!(all(&host).is_empty());

    let event = dentist();
    let host = TestHost::holding(std::slice::from_ref(&event));
    keep(&host, &event, &title("Retro")).unwrap();
    let (came, script) = send(&host, vec![read(&invited), read(&invited)]).await;
    assert!(came == Came::Asks && only(&host).asks.why == Some(Why::Guests));
    assert!(script.sent().iter().all(|r| r.method == Method::Get));
}

#[tokio::test]
async fn a_delete_waits_and_can_be_taken_back() {
    let event = dentist();
    let seen = seen_by_user(&fresh_event(event.clone()));
    let host = TestHost::holding(std::slice::from_ref(&event));
    waiting::keep_delete(&*host, "cal:solo", &seen, now())
        .unwrap()
        .unwrap();
    assert!(shown(&host, "solo").is_none());
    // A sync that still reads it leaves it off the calendar.
    let (rows, gone) = host
        .with_conn(|conn| {
            waiting::lay_over(conn, "cal", &band(), rows_of(std::slice::from_ref(&event)))
        })
        .unwrap();
    assert!(rows.is_empty() && gone == ["cal:solo"]);
    assert!(!say(&host, Answer::TakeBack));
    assert_eq!(shown(&host, "solo").unwrap().summary, "Dentist");

    waiting::keep_delete(&*host, "cal:solo", &seen, now())
        .unwrap()
        .unwrap();
    let delete = Step::write(
        Method::Delete,
        "/events/solo",
        "\"s1\"",
        Scripted::Status(204),
    );
    let (came, _) = send(&host, vec![read(&event), read(&event), delete]).await;
    assert!(came == Came::Done && all(&host).is_empty() && shown(&host, "solo").is_none());
}

#[tokio::test]
async fn a_delete_of_what_changed_there_asks() {
    let event = dentist();
    let seen = seen_by_user(&fresh_event(event.clone()));
    let host = TestHost::holding(std::slice::from_ref(&event));
    waiting::keep_delete(&*host, "cal:solo", &seen, now())
        .unwrap()
        .unwrap();
    let there = renamed_there();
    let (came, _) = send(&host, vec![read(&there), read(&there)]).await;
    assert!(came == Came::Asks && only(&host).asks.why == Some(Why::Changed));
    assert!(say(&host, Answer::Send));
    let delete = Step::write(
        Method::Delete,
        "/events/solo",
        "\"s5\"",
        Scripted::Status(204),
    );
    let (came, _) = send(&host, vec![read(&there), read(&there), delete]).await;
    assert!(came == Came::Done && all(&host).is_empty());
}

fn keep_dentist(host: &TestHost, sent: bool) {
    let body = patch::insert_body(&dentist_draft()).unwrap();
    waiting::keep_new(host, "cal", NEW, body, sent, now()).unwrap();
}

#[tokio::test]
async fn a_new_event_waits_and_is_made_once() {
    let host = TestHost::holding(&[]);
    keep_dentist(&host, false);
    assert_eq!(shown(&host, NEW).unwrap().summary, "Dentist");
    // Changed again before it is sent: one new event, as it is now.
    let row = shown(&host, NEW).unwrap();
    let open = waiting_editor(&host, &row);
    waiting::keep_edit(&*host, &open, &title("Retro"), now())
        .unwrap()
        .unwrap();
    assert_eq!(shown(&host, NEW).unwrap().summary, "Retro");

    let mut draft = dentist_draft();
    draft.summary = "Retro".into();
    let copy = google_copy(&draft, "\"n1\"");
    let post = Step::new(
        Method::Insert,
        "/events",
        "sendUpdates=none",
        Scripted::Json(copy),
    );
    let looks = || new_read(absent());
    let (came, script) = send(&host, vec![looks(), looks(), looks(), post]).await;
    assert!(came == Came::Done && all(&host).is_empty());
    assert_eq!(patch_of(&script)["summary"], "Retro");
    assert_eq!(shown(&host, NEW).unwrap().summary, "Retro");
}

/// The first try may have landed: PM looks for it, and makes no second one.
#[tokio::test]
async fn a_new_event_that_landed_before_isnt_made_twice() {
    let host = TestHost::holding(&[]);
    keep_dentist(&host, true);
    let copy = || new_read(Scripted::Json(google_copy(&dentist_draft(), "\"n1\"")));
    let (came, script) = send(&host, vec![copy(), copy()]).await;
    assert!(came == Came::Done && all(&host).is_empty());
    assert!(script.sent().iter().all(|r| r.method == Method::Get));
    assert_eq!(shown(&host, NEW).unwrap().summary, "Dentist");
}

/// One that never went out is simply gone once it is deleted; one that may be there has to be deleted there.
#[test]
fn a_new_event_taken_back_leaves_nothing_behind() {
    let host = TestHost::holding(&[]);
    keep_dentist(&host, false);
    assert!(!say(&host, Answer::TakeBack));
    assert!(all(&host).is_empty() && shown(&host, NEW).is_none());

    keep_dentist(&host, true);
    assert!(say(&host, Answer::TakeBack));
    assert!(matches!(only(&host).what, kept::What::Delete { .. }));
    assert!(shown(&host, NEW).is_none());
}

/// The editor as it opens on PM's own copy of `row`.
fn waiting_editor(host: &TestHost, row: &CalendarEvent) -> EditSession {
    let event = row.id.strip_prefix("cal:").unwrap();
    let target = target(&json!({ "id": event }));
    let load = host
        .with_conn(|conn| waiting::open_from_row(conn, &host.edit, &target, None))
        .unwrap();
    let Some(EditLoad::Ready {
        session, offline, ..
    }) = load
    else {
        panic!("it opens");
    };
    assert!(offline);
    open_session(&host.edit, &session).unwrap().unwrap()
}

/// What the offline editor changes on PM's shortened copy goes out as only that change.
#[tokio::test]
async fn the_editor_opens_on_pms_own_copy() {
    let mut event = dentist();
    event["description"] = json!("Bring <b>forms</b>");
    let host = TestHost::holding(std::slice::from_ref(&event));
    let row = shown(&host, "solo").unwrap();
    let open = waiting_editor(&host, &row);
    waiting::keep_edit(&*host, &open, &title("Retro"), now())
        .unwrap()
        .unwrap();
    let saved = retitled(&event, "\"s2\"");
    let patch = Step::write(
        Method::Patch,
        "/events/solo",
        "\"s1\"",
        Scripted::Json(saved),
    );
    let (came, script) = send(&host, vec![read(&event), read(&event), patch]).await;
    assert_eq!(came, Came::Done);
    assert_eq!(patch_of(&script), json!({ "summary": "Retro" }));
}
