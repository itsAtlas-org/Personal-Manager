// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The write commands against iCloud: the same code as for Google, over the calendar sync's own
//! scripted server. It keeps files, and takes a change only under the version it was made on. All
//! names and events are invented.

use std::sync::Arc;

use chrono_tz::Tz;

use super::super::icloud_events::IcloudWire;
use super::super::waiting;
use super::*;
use crate::calendar_icloud::fake::{file, Fault, Server, SILENT};
use crate::calendar_icloud::{self, Mirror};
use crate::dav::client::fake::ScriptedHops;
use crate::icloud_editing;

const ME: &str = "alex@example.org";
const CAL: &str = "icloudcal:alex@example.org:home";
const HERE: Tz = Tz::Europe__London;
const LUNCH: &str = "LUNCH-1";
const SERIES: &str = "SERIES-1";

// --- files ---

fn event(uid: &str, lines: &str) -> String {
    format!("BEGIN:VEVENT\nUID:{uid}\nDTSTAMP:20260901T100000Z\n{lines}END:VEVENT\n")
        .replace('\n', "\r\n")
}

fn lunch() -> String {
    file(&[event(
        LUNCH,
        "SUMMARY:Lunch\nLOCATION:Cafe\nDTSTART;TZID=Europe/London:20261012T120000\n\
         DTEND;TZID=Europe/London:20261012T130000\nX-ODD:kept\n",
    )])
}

fn lunch_with_a_guest() -> String {
    lunch().replace(
        "X-ODD:kept\r\n",
        "ORGANIZER:mailto:alex@example.org\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:sam@example.com\r\n",
    )
}

/// Every Monday at nine in London, five times from 5 October: the clocks go back on the 25th.
fn weekly() -> String {
    file(&[event(
        SERIES,
        "SUMMARY:Stand-up\nDTSTART;TZID=Europe/London:20261005T090000\n\
         DTEND;TZID=Europe/London:20261005T093000\nRRULE:FREQ=WEEKLY;COUNT=5\n",
    )])
}

fn occurrence(place: &str) -> String {
    format!("{SERIES}:{place}")
}

const FIRST: &str = "2026-10-05T08:00:00Z";
const SECOND: &str = "2026-10-12T08:00:00Z";
const THIRD: &str = "2026-10-19T08:00:00Z";

// --- the app around it ---

/// PM linked to an iCloud account whose Home calendar holds `files`, synced.
async fn host_with(files: &[(&str, String)]) -> (Server, Arc<TestHost>) {
    host_of(Server::usual(), files).await
}

/// The same with a second calendar, Work, with nothing on it.
async fn host_with_work(files: &[(&str, String)]) -> (Server, Arc<TestHost>) {
    let server = Server::usual();
    server.add_calendar("work", "Work", &["VEVENT"]);
    let (server, host) = host_of(server, files).await;
    sync_of(&server, &host, "work").await;
    server.take_log();
    (server, host)
}

async fn host_of(server: Server, files: &[(&str, String)]) -> (Server, Arc<TestHost>) {
    for (uid, text) in files {
        server.put("home", &format!("{uid}.ics"), text);
    }
    let host = TestHost::holding(&[]);
    let (account, listing) = calendar_icloud::discover_calendars(&server.client(), ME)
        .await
        .unwrap();
    host.with_conn(|conn| {
        calendar_icloud::record_calendar_link(conn, ME, &account, &listing).map(|_| ())
    })
    .unwrap();
    sync(&server, &host).await;
    server.take_log();
    (server, host)
}

struct Store<'a>(&'a TestHost);

impl calendar_icloud::Db for Store<'_> {
    fn with<R>(&self, f: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
        self.0.with_conn(f)
    }
}

/// What a sync would make of the calendar now: the copy, then every row from it.
async fn sync(server: &Server, host: &TestHost) {
    sync_of(server, host, "home").await;
    let rows = copied(host);
    host.with_conn(|conn| calendar::replace_events(conn, CAL, &rows, true).map(|_| ()))
        .unwrap();
}

/// PM's copy of one calendar, brought up to date.
async fn sync_of(server: &Server, host: &TestHost, calendar: &str) {
    let account = host
        .with_conn(|conn| calendar_icloud::load_account(conn, "icloudcal:alex@example.org"))
        .unwrap()
        .unwrap();
    let url = account.collection_url(calendar).unwrap();
    let mirror = Mirror {
        addresses: &account.addresses,
        tz: HERE,
        until: "2027-06-01T00:00:00Z".parse().unwrap(),
    };
    let id = format!("icloudcal:{ME}:{calendar}");
    let passed = calendar_icloud::sync(&Store(host), &server.client(), &id, &url, &mirror).await;
    assert!(passed.is_ok());
}

/// The rows PM's copy of the calendar makes.
fn copied(host: &TestHost) -> Vec<CalendarEvent> {
    let (rows, complete) = host
        .with_conn(|conn| {
            calendar_icloud::events(
                conn,
                CAL,
                &["alias@example.org".into(), ME.into()],
                "2026-09-01T00:00:00Z".parse().unwrap(),
                "2027-06-01T00:00:00Z".parse().unwrap(),
                HERE,
            )
        })
        .unwrap();
    assert!(complete);
    rows
}

fn row(host: &TestHost, id: &str) -> Option<CalendarEvent> {
    host.with_conn(|conn| calendar::event_by_id(conn, &format!("{CAL}:{id}")))
        .unwrap()
}

/// The rows on the calendar and those of PM's copy are what a sync makes of iCloud's files, so the
/// next one changes nothing and an older one can't bring the old event back.
async fn as_synced(server: &Server, host: &TestHost) {
    let shown = |host: &TestHost| {
        let mut rows: Vec<(String, String, String, Option<String>)> = copied(host)
            .iter()
            .filter_map(|r| row(host, r.id.strip_prefix(&format!("{CAL}:")).unwrap()))
            .map(|r| (r.id, r.summary, r.start, r.etag))
            .collect();
        rows.sort();
        rows
    };
    let (before, copy) = (shown(host), copied(host));
    assert_eq!(before.len(), copy.len());
    sync(server, host).await;
    assert_eq!(copied(host), copy);
    assert_eq!(shown(host), before);
}

fn wire<'a>(server: &Server, host: &'a TestHost) -> IcloudWire<'a, TestHost, ScriptedHops> {
    let server = server.clone();
    IcloudWire::new(host, ME, HERE, Box::new(move || Ok(Some(server.client()))))
}

fn on(host: &TestHost, id: &str) -> Target {
    host.with_conn(|conn| resolve_target(conn, &format!("{CAL}:{id}")))
        .unwrap()
        .unwrap()
}

async fn try_open(server: &Server, host: &TestHost, id: &str) -> EditLoad {
    let wire = wire(server, host);
    let fresh = match get(&wire, "home", id).await {
        Fetched::Event(fresh) => fresh,
        _ => panic!("no event"),
    };
    let (target, zone) = (on(host, id), Some(HERE));
    open_editor(&wire, host.edit(), target, fresh, EditingStatus::On, zone)
        .await
        .unwrap()
}

fn permissions(load: EditLoad) -> FieldPermissions {
    match load {
        EditLoad::Ready { permissions, .. } => permissions,
        other => panic!("{other:?}"),
    }
}

async fn opened(server: &Server, host: &TestHost, id: &str) -> (String, EditSession) {
    let load = try_open(server, host, id).await;
    let EditLoad::Ready { session, .. } = load else {
        panic!("{load:?}")
    };
    let open = open_session(host.edit(), &session).unwrap().unwrap();
    (session, open)
}

async fn save_opened(
    server: &Server,
    host: &TestHost,
    (session, open): &(String, EditSession),
    draft: EventPatchDraft,
) -> WriteOutcome {
    let (wire, draft) = (wire(server, host), normalised(draft, open));
    let none = GuestAnswer::default();
    save_event(&wire, host, session, open, &draft, EditingStatus::On, &none).await
}

async fn save(server: &Server, host: &TestHost, id: &str, draft: EventPatchDraft) -> WriteOutcome {
    let opened = opened(server, host, id).await;
    save_opened(server, host, &opened, draft).await
}

fn titled(title: &str) -> EventPatchDraft {
    EventPatchDraft {
        summary: Some(title.into()),
        ..Default::default()
    }
}

fn at(day: &str, from: &str, to: &str) -> EventPatchDraft {
    EventPatchDraft {
        time: Some(TimeDraft::Timed {
            start_date: day.into(),
            start_time: from.into(),
            start_zone: HERE.name().into(),
            end_date: day.into(),
            end_time: to.into(),
            end_zone: HERE.name().into(),
        }),
        ..Default::default()
    }
}

/// The changes sent since the last look: method and file.
fn changes(server: &Server) -> Vec<(String, String)> {
    let log = server.take_log().into_iter();
    log.filter(|(method, ..)| method == "PUT" || method == "DELETE")
        .map(|(method, path, _)| (method, path.rsplit('/').next().unwrap().to_string()))
        .collect()
}

fn one(method: &str, uid: &str) -> Vec<(String, String)> {
    vec![(method.to_string(), format!("{uid}.ics"))]
}

fn done(outcome: &WriteOutcome) {
    assert!(
        matches!(outcome, WriteOutcome::Saved { warnings, .. } if warnings.is_empty()),
        "{outcome:?}"
    );
}

/// What a write refused with.
fn why(outcome: WriteOutcome) -> String {
    match outcome {
        WriteOutcome::Failed { message } => message,
        other => panic!("{other:?}"),
    }
}

// --- one event ---

#[tokio::test]
async fn a_save_changes_only_its_own_lines_and_shows_as_a_sync_would() {
    let (server, host) = host_with(&[(LUNCH, lunch())]).await;
    let draft = EventPatchDraft {
        summary: Some("Lunch, late".into()),
        description: Some("Bring the plans<br>and a pen".into()),
        show_as: Some(ShowAs::Free),
        ..at("2026-10-13", "13:00", "14:00")
    };
    done(&save(&server, &host, LUNCH, draft).await);
    assert_eq!(changes(&server), one("PUT", LUNCH));
    let text = server.text("home", "LUNCH-1.ics").unwrap();
    for line in [
        "SUMMARY:Lunch\\, late",
        "DESCRIPTION:Bring the plans\\nand a pen",
        "TRANSP:TRANSPARENT",
        "DTSTART;TZID=Europe/London:20261013T130000",
        "LOCATION:Cafe",
        "X-ODD:kept",
        "BEGIN:VTIMEZONE",
    ] {
        assert!(text.contains(&format!("{line}\r\n")), "{line} in {text}");
    }
    let row = row(&host, LUNCH).unwrap();
    assert_eq!(row.summary, "Lunch, late");
    assert_eq!(row.start, "2026-10-13T12:00:00Z");
    as_synced(&server, &host).await;
}

#[tokio::test]
async fn a_change_made_on_a_phone_meanwhile_is_never_overwritten() {
    let (server, host) = host_with(&[(LUNCH, lunch())]).await;
    let opened = opened(&server, &host, LUNCH).await;
    let phone = lunch().replace("SUMMARY:Lunch", "SUMMARY:Dinner");
    server.put("home", "LUNCH-1.ics", &phone);
    let same = save_opened(&server, &host, &opened, titled("Mine")).await;
    let summary = vec!["summary".into()];
    assert_eq!(same, WriteOutcome::Conflict { fields: summary });
    assert!(changes(&server).is_empty());
    assert_eq!(server.text("home", "LUNCH-1.ics").unwrap(), phone);
    // Another field goes beside it, on the new version.
    let place = EventPatchDraft {
        location: Some("Park".into()),
        ..Default::default()
    };
    done(&save_opened(&server, &host, &opened, place).await);
    let text = server.text("home", "LUNCH-1.ics").unwrap();
    assert!(text.contains("SUMMARY:Dinner") && text.contains("LOCATION:Park"));
    as_synced(&server, &host).await;
}

/// The condition goes with the change itself: a phone's save between PM's look and its own still wins.
#[tokio::test]
async fn icloud_turning_a_version_away_is_a_conflict_not_a_save() {
    let (server, host) = host_with(&[(LUNCH, lunch())]).await;
    let etag = row(&host, LUNCH).unwrap().etag.unwrap();
    let plan = plan::patch_event(
        "home",
        LUNCH,
        &etag,
        json!({ "summary": "x" }),
        Notify::None,
        plan::VersionFlags::default(),
    );
    server.knob(|k| k.faults.push_back(Fault::Refuse(412)));
    let reply = wire(&server, &host).send(&plan).await.ok().unwrap();
    assert_eq!(reply.verdict, Verdict::Conflict);
    // And one planned on another version stops before it is sent.
    server.put("home", "LUNCH-1.ics", &lunch());
    server.take_log();
    let reply = wire(&server, &host).send(&plan).await.ok().unwrap();
    assert_eq!(reply.verdict, Verdict::Conflict);
    assert!(changes(&server).is_empty());
}

#[tokio::test]
async fn a_save_whose_answer_was_lost_is_found() {
    for lost in [SILENT, 500] {
        let (server, host) = host_with(&[(LUNCH, lunch())]).await;
        let opened = opened(&server, &host, LUNCH).await;
        server.knob(|k| k.faults.push_back(Fault::MadeThen(lost)));
        done(&save_opened(&server, &host, &opened, titled("Late lunch")).await);
        assert_eq!(changes(&server), one("PUT", LUNCH), "{lost}");
        assert_eq!(row(&host, LUNCH).unwrap().summary, "Late lunch");
    }
}

#[tokio::test]
async fn a_save_with_no_connection_changes_nothing() {
    let (server, host) = host_with(&[(LUNCH, lunch())]).await;
    let opened = opened(&server, &host, LUNCH).await;
    server.knob(|k| k.down = Some(SILENT));
    let said = why(save_opened(&server, &host, &opened, titled("x")).await);
    assert!(said.contains("Nothing was changed"), "{said}");
    server.knob(|k| k.down = Some(401));
    let said = save_opened(&server, &host, &opened, titled("x")).await;
    assert!(!matches!(said, WriteOutcome::Saved { .. }), "{said:?}");
    assert_eq!(server.text("home", "LUNCH-1.ics").unwrap(), lunch());
    assert_eq!(row(&host, LUNCH).unwrap().summary, "Lunch");
}

#[tokio::test]
async fn undo_puts_a_dragged_event_back() {
    let (server, host) = host_with(&[(LUNCH, lunch())]).await;
    let moved = save(&server, &host, LUNCH, at("2026-10-14", "12:00", "13:00")).await;
    let WriteOutcome::Saved {
        undo: Some(undo), ..
    } = moved
    else {
        panic!("{moved:?}")
    };
    let back = undo_change(&wire(&server, &host), &*host, &undo.undo_token).await;
    assert!(matches!(back, WriteOutcome::Saved { .. }), "{back:?}");
    assert_eq!(row(&host, LUNCH).unwrap().start, "2026-10-12T11:00:00Z");
    as_synced(&server, &host).await;
}

/// Whether Apple emails guests isn't known, so an event with any isn't changed at all: not by the
/// editor, and not by the sender.
#[tokio::test]
async fn an_event_with_guests_is_left_alone() {
    let (server, host) = host_with(&[(LUNCH, lunch_with_a_guest())]).await;
    let may = permissions(try_open(&server, &host, LUNCH).await);
    assert_eq!(may, FieldPermissions::none(ReadOnlyReason::GuestsOnIcloud));
    let etag = row(&host, LUNCH).unwrap().etag.unwrap();
    let flags = plan::VersionFlags::default();
    for plan in [
        plan::patch_event(
            "home",
            LUNCH,
            &etag,
            json!({"summary": "x"}),
            Notify::None,
            flags,
        ),
        plan::delete_event("home", LUNCH, &etag, Notify::None),
    ] {
        let reply = wire(&server, &host).send(&plan).await.ok().unwrap();
        assert!(matches!(reply.verdict, Verdict::HeldBack(_)));
    }
    let outcome = send_delete(
        &wire(&server, &host),
        &*host,
        &on(&host, LUNCH),
        &seen(&host, LUNCH),
        &GuestAnswer::default(),
    )
    .await;
    assert!(
        !matches!(outcome, WriteOutcome::Saved { .. }),
        "{outcome:?}"
    );
    assert!(changes(&server).is_empty());
}

// --- a new event ---

fn new_event(title: &str) -> NewEventDraft {
    serde_json::from_value(json!({
        "summary": title,
        "description": "One<br>two",
        "time": {
            "kind": "timed",
            "start_date": "2026-10-19", "start_time": "09:00", "start_zone": "Europe/London",
            "end_date": "2026-10-19", "end_time": "10:00", "end_zone": "Europe/London",
        },
    }))
    .unwrap()
}

async fn create(server: &Server, host: &TestHost, draft: NewEventDraft) -> WriteOutcome {
    let target = host
        .with_conn(|conn| resolve_calendar(conn, CAL, "gone"))
        .unwrap()
        .unwrap();
    let ctx = CreateWrite {
        wire: &wire(server, host),
        host,
        target: &target,
        editing: EditingStatus::On,
        new_id: plan::client_event_id,
        new_ref: new_create_ref,
        new_request: new_meet_request,
        made: Default::default(),
    };
    let outcome = create_event(&ctx, draft, None, &GuestAnswer::default()).await;
    names_its_row(host, &outcome, ctx.made.get());
    outcome
}

/// The one file the server was sent, less its ending.
fn made(server: &Server) -> String {
    let sent = changes(server);
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].0, "PUT");
    sent[0].1.strip_suffix(".ics").unwrap().to_string()
}

#[tokio::test]
async fn a_new_event_is_made_once_and_shows_as_a_sync_would() {
    let (server, host) = host_with(&[]).await;
    let outcome = create(&server, &host, new_event("Lunch")).await;
    assert!(matches!(outcome, WriteOutcome::Saved { .. }), "{outcome:?}");
    let uid = made(&server);
    let row = row(&host, &uid).unwrap();
    assert_eq!(
        (row.summary.as_str(), row.start.as_str()),
        ("Lunch", "2026-10-19T08:00:00Z")
    );
    assert_eq!(row.description.as_deref(), Some("One\ntwo"));
    as_synced(&server, &host).await;
}

/// The answer never came, or iCloud says a file is there already: it is the event PM just sent, and
/// nothing is made twice.
#[tokio::test]
async fn a_new_event_whose_answer_was_lost_is_found_by_its_name() {
    for lost in [SILENT, 500, 503, 412, 403] {
        let (server, host) = host_with(&[]).await;
        server.knob(|k| k.faults.push_back(Fault::MadeThen(lost)));
        let outcome = create(&server, &host, new_event("Lunch")).await;
        assert!(
            matches!(outcome, WriteOutcome::Saved { .. }),
            "{lost}: {outcome:?}"
        );
        let uid = made(&server);
        assert_eq!(row(&host, &uid).unwrap().summary, "Lunch");
        assert_eq!(
            server.state.lock().unwrap().calendars["home"].objects.len(),
            1
        );
    }
}

#[tokio::test]
async fn a_new_event_icloud_wont_have_is_said() {
    let (server, host) = host_with(&[]).await;
    server.knob(|k| k.faults.push_back(Fault::Refuse(403)));
    let outcome = create(&server, &host, new_event("Lunch")).await;
    assert!(
        !matches!(outcome, WriteOutcome::Saved { .. }),
        "{outcome:?}"
    );
    assert!(copied(&host).is_empty());
}

#[tokio::test]
async fn a_new_repeating_event_lands_its_occurrences() {
    let (server, host) = host_with(&[]).await;
    let mut draft = new_event("Stand-up");
    draft.recurrence = Some(
        serde_json::from_value(json!({
            "pattern": { "kind": "weekly", "days": ["mon"] }, "interval": 1,
            "ends": { "kind": "after", "count": 3 }
        }))
        .unwrap(),
    );
    let outcome = create(&server, &host, draft).await;
    assert!(matches!(outcome, WriteOutcome::Saved { .. }), "{outcome:?}");
    let uid = made(&server);
    for place in [
        "2026-10-19T08:00:00Z",
        "2026-10-26T09:00:00Z",
        "2026-11-02T09:00:00Z",
    ] {
        assert!(row(&host, &format!("{uid}:{place}")).is_some(), "{place}");
    }
    as_synced(&server, &host).await;
}

// --- deleting ---

/// Everything that waits, sent to iCloud a few minutes after it was made without a connection.
async fn sent_later(server: &Server, host: &TestHost) {
    for w in host.with_conn(waiting::kept::all).unwrap() {
        let (target, calendar) = host
            .with_conn(|conn| waiting::target_of(conn, &w))
            .unwrap()
            .unwrap();
        let to = waiting::To {
            wire: &wire(server, host),
            host,
            target: &target,
            calendar: &calendar,
            editing: EditingStatus::On,
            now: chrono::Utc::now() + chrono::Duration::minutes(5),
        };
        let came = waiting::deliver(&to, w).await.unwrap();
        assert_eq!(came, waiting::Came::Done);
    }
    assert!(host.with_conn(waiting::kept::all).unwrap().is_empty());
}

/// Without a connection (#1723) a change, a new event and a delete are kept, and each reaches iCloud
/// once, as the person made it.
#[tokio::test]
async fn changes_made_offline_reach_icloud_once() {
    let (server, host) = host_with(&[(LUNCH, lunch())]).await;
    let now = chrono::Utc::now;
    let target = on(&host, LUNCH);
    let load = host
        .with_conn(|conn| waiting::open_from_row(conn, &host.edit, &target, Some(HERE)))
        .unwrap();
    let Some(EditLoad::Ready { session, .. }) = load else {
        panic!("it opens on PM's own copy")
    };
    let open = open_session(&host.edit, &session).unwrap().unwrap();
    let kept = waiting::keep_edit(&*host, &open, &titled("Long lunch"), now()).unwrap();
    assert!(matches!(kept, Some(WriteOutcome::Kept { .. })), "{kept:?}");
    assert_eq!(row(&host, LUNCH).unwrap().summary, "Long lunch");
    sent_later(&server, &host).await;
    assert_eq!(changes(&server), one("PUT", LUNCH));
    as_synced(&server, &host).await;
    assert_eq!(row(&host, LUNCH).unwrap().summary, "Long lunch");

    let id = plan::client_event_id();
    let body = patch::insert_body(&new_event("Tea")).unwrap();
    waiting::keep_new(&*host, CAL, &id, body, false, now()).unwrap();
    server.take_log();
    sent_later(&server, &host).await;
    let uid = made(&server);
    assert_eq!(row(&host, &uid).unwrap().summary, "Tea");
    as_synced(&server, &host).await;

    let gone = seen(&host, LUNCH);
    server.take_log();
    let kept = waiting::keep_delete(&*host, &target.row_id, &gone, now()).unwrap();
    assert!(matches!(kept, Some(WriteOutcome::Kept { .. })), "{kept:?}");
    sent_later(&server, &host).await;
    assert_eq!(changes(&server), one("DELETE", LUNCH));
    assert!(row(&host, LUNCH).is_none());
}

fn seen(host: &TestHost, id: &str) -> SeenSummary {
    let row = row(host, id).unwrap();
    SeenSummary {
        summary: row.summary,
        start: row.start,
        end: row.end,
        all_day: row.all_day,
        location: row.location,
        removal: !row.organizer_self,
    }
}

#[tokio::test]
async fn a_deleted_event_leaves_icloud_the_calendar_and_the_copy() {
    for fault in [None, Some(Fault::MadeThen(SILENT))] {
        let (server, host) = host_with(&[(LUNCH, lunch())]).await;
        let target = on(&host, LUNCH);
        server.knob(|k| k.faults.extend(fault));
        let gone = send_delete(
            &wire(&server, &host),
            &*host,
            &target,
            &seen(&host, LUNCH),
            &GuestAnswer::default(),
        )
        .await;
        assert!(matches!(gone, WriteOutcome::Saved { .. }), "{gone:?}");
        assert_eq!(changes(&server), one("DELETE", LUNCH));
        assert!(server.text("home", "LUNCH-1.ics").is_none());
        assert!(row(&host, LUNCH).is_none());
        sync(&server, &host).await;
        assert!(copied(&host).is_empty());
    }
}

// --- repeating events ---

fn series_ctx<'a>(
    wire: &'a IcloudWire<'a, TestHost, ScriptedHops>,
    host: &'a TestHost,
    target: &'a Target,
) -> SeriesWrite<'a, IcloudWire<'a, TestHost, ScriptedHops>, TestHost> {
    SeriesWrite {
        wire,
        host,
        target,
        editing: EditingStatus::On,
        missing_ok: true,
        new_series_id: plan::client_event_id,
        dest: None,
    }
}

async fn save_scope(
    server: &Server,
    host: &TestHost,
    id: &str,
    draft: EventPatchDraft,
    scope: Scope,
) -> WriteOutcome {
    let (session, open) = opened(server, host, id).await;
    let draft = normalised(draft, &open);
    let (wire, target) = (wire(server, host), on(host, id));
    let ctx = series_ctx(&wire, host, &target);
    save_series(&ctx, &session, open, draft, scope, None, None).await
}

async fn delete_scope(server: &Server, host: &TestHost, id: &str, scope: Scope) -> WriteOutcome {
    let (wire, target) = (wire(server, host), on(host, id));
    let ctx = series_ctx(&wire, host, &target);
    let seen = seen(host, id);
    let row = target.row_id.clone();
    let (_flight, held) = match plan_held_delete(&ctx, &row, &seen, scope, None, None).await {
        Ok(planned) => planned,
        Err(refused) => return refused,
    };
    send_held_series_delete(&ctx, &row, &seen, scope, &held).await
}

/// What the choice "this, following or all" says for each, for a draft.
async fn scopes(
    server: &Server,
    host: &TestHost,
    id: &str,
    draft: EventPatchDraft,
) -> [ScopeRow; 3] {
    let (session, open) = opened(server, host, id).await;
    let request = ChoiceRequest::Edit {
        session,
        draft: Box::new(normalised(draft, &open)),
    };
    let mirror = host.mirror(CAL).unwrap();
    let offered = choices(
        &wire(server, host),
        host,
        &on(host, id),
        EditingStatus::On,
        &mirror,
        &request,
        Some(open.opened()),
        None,
    )
    .await;
    match offered {
        SeriesChoices::Ready {
            this,
            following,
            all,
            ..
        } => [this, following, all],
        other => panic!("{other:?}"),
    }
}

fn offered(row: &ScopeRow) -> bool {
    matches!(row, ScopeRow::Offered { .. } | ScopeRow::AsAll { .. })
}

fn refused(row: &ScopeRow) -> &str {
    match row {
        ScopeRow::Refused { message } => message,
        other => panic!("{other:?}"),
    }
}

fn series_starts(host: &TestHost) -> Vec<(String, String)> {
    let mut rows = copied(host);
    rows.sort_by(|a, b| a.start.cmp(&b.start));
    rows.into_iter().map(|r| (r.start, r.summary)).collect()
}

#[tokio::test]
async fn a_repeating_event_offers_one_all_or_from_here_on() {
    let (server, host) = host_with(&[(SERIES, weekly())]).await;
    for row in scopes(&server, &host, &occurrence(SECOND), titled("Daily")).await {
        assert!(offered(&row), "{row:?}");
    }
    let [_, following, _] = scopes(&server, &host, &occurrence(FIRST), titled("Daily")).await;
    assert!(matches!(following, ScopeRow::AsAll { .. }), "{following:?}");
    assert!(changes(&server).is_empty());
}

/// "This and following" is two files: the new one first, so a failure never loses an occurrence.
#[tokio::test]
async fn from_here_on_is_a_second_series() {
    let (server, host) = host_with(&[(SERIES, weekly())]).await;
    let late = EventPatchDraft {
        summary: Some("Late stand-up".into()),
        ..at("2026-10-19", "11:00", "11:30")
    };
    done(&save_scope(&server, &host, &occurrence(THIRD), late, Scope::Following).await);
    let sent = changes(&server);
    assert_eq!(sent.len(), 2, "{sent:?}");
    assert_eq!(sent[1], ("PUT".into(), format!("{SERIES}.ics")));
    let (_, file) = &sent[0];
    let part = server.text("home", file).unwrap();
    assert!(part.contains(&format!("X-PM-SPLIT-OF:{SERIES}\r\n")));
    let was = |start: &str| (start.to_string(), "Stand-up".to_string());
    let now = |start: &str| (start.to_string(), "Late stand-up".to_string());
    assert_eq!(
        series_starts(&host),
        [
            was(FIRST),
            was(SECOND),
            now("2026-10-19T10:00:00Z"),
            now("2026-10-26T11:00:00Z"),
            now("2026-11-02T11:00:00Z"),
        ]
    );
    as_synced(&server, &host).await;
    // The new part is a series like any other, cut again or changed whole.
    let uid = file.strip_suffix(".ics").unwrap();
    let next = format!("{uid}:2026-10-26T11:00:00Z");
    done(&save_scope(&server, &host, &next, titled("Sync"), Scope::Following).await);
    assert_eq!(
        series_starts(&host)[2..],
        [
            now("2026-10-19T10:00:00Z"),
            ("2026-10-26T11:00:00Z".into(), "Sync".into()),
            ("2026-11-02T11:00:00Z".into(), "Sync".into()),
        ]
    );
    as_synced(&server, &host).await;
}

/// The first series still ends where it did when iCloud won't have its new end: the new part goes again.
#[tokio::test]
async fn a_cut_icloud_wont_finish_leaves_one_series() {
    let (server, host) = host_with(&[(SERIES, weekly())]).await;
    server.knob(|k| {
        k.down = None;
        k.read_only.clear();
    });
    let (session, open) = opened(&server, &host, &occurrence(THIRD)).await;
    // The new part is made, its original's new end refused.
    server.knob(|k| k.faults = [Fault::MadeThen(201), Fault::Refuse(403)].into());
    let draft = normalised(titled("Late"), &open);
    let (wire, target) = (wire(&server, &host), on(&host, &occurrence(THIRD)));
    let ctx = series_ctx(&wire, &host, &target);
    let outcome = save_series(&ctx, &session, open, draft, Scope::Following, None, None).await;
    assert!(
        !matches!(outcome, WriteOutcome::Saved { .. }),
        "{outcome:?}"
    );
    sync(&server, &host).await;
    let starts = series_starts(&host);
    assert_eq!(starts.len(), 5, "{starts:?}");
    assert!(starts.iter().all(|(_, title)| title == "Stand-up"));
}

/// Changes of their own before the cut stay where they are; one from there on rules it out.
#[tokio::test]
async fn a_cut_goes_after_the_occurrences_changed_on_their_own() {
    for remove in [false, true] {
        let (server, host) = host_with(&[(SERIES, weekly())]).await;
        let second = occurrence(SECOND);
        done(&match remove {
            true => delete_scope(&server, &host, &second, Scope::This).await,
            false => save_scope(&server, &host, &second, titled("Retro"), Scope::This).await,
        });
        for from in [FIRST, SECOND] {
            if from == SECOND && remove {
                continue;
            }
            let [_, following, _] =
                scopes(&server, &host, &occurrence(from), titled("Daily")).await;
            // From the first on is all of them, which a new title is offered for.
            assert_eq!(offered(&following), from == FIRST, "{following:?}");
        }
        let third = occurrence(THIRD);
        done(&save_scope(&server, &host, &third, titled("Daily"), Scope::Following).await);
        let titles: Vec<String> = series_starts(&host).into_iter().map(|(_, t)| t).collect();
        let before: &[&str] = match remove {
            true => &["Stand-up"],
            false => &["Stand-up", "Retro"],
        };
        assert_eq!(titles, [before, &["Daily"; 3]].concat());
        as_synced(&server, &host).await;
    }
}

#[tokio::test]
async fn one_occurrence_changes_alone() {
    let (server, host) = host_with(&[(SERIES, weekly())]).await;
    let ten = at("2026-10-12", "10:00", "10:30");
    done(&save_scope(&server, &host, &occurrence(SECOND), ten, Scope::This).await);
    assert_eq!(changes(&server), one("PUT", SERIES));
    assert_eq!(
        row(&host, &occurrence(SECOND)).unwrap().start,
        "2026-10-12T09:00:00Z"
    );
    assert_eq!(row(&host, &occurrence(FIRST)).unwrap().start, FIRST);
    as_synced(&server, &host).await;
    // Again, now that it has a copy of its own.
    let late = titled("Late stand-up");
    done(&save_scope(&server, &host, &occurrence(SECOND), late, Scope::This).await);
    let row = row(&host, &occurrence(SECOND)).unwrap();
    assert_eq!(
        (row.summary.as_str(), row.start.as_str()),
        ("Late stand-up", "2026-10-12T09:00:00Z")
    );
    as_synced(&server, &host).await;
}

#[tokio::test]
async fn every_occurrence_changes_together() {
    let (server, host) = host_with(&[(SERIES, weekly())]).await;
    done(
        &save_scope(
            &server,
            &host,
            &occurrence(SECOND),
            titled("Daily"),
            Scope::All,
        )
        .await,
    );
    as_synced(&server, &host).await;
    let ten = at("2026-10-12", "10:00", "10:30");
    done(&save_scope(&server, &host, &occurrence(SECOND), ten, Scope::All).await);
    let starts = series_starts(&host);
    assert_eq!(starts.len(), 5);
    assert_eq!(starts[0], ("2026-10-05T09:00:00Z".into(), "Daily".into()));
    assert_eq!(starts[4], ("2026-11-02T10:00:00Z".into(), "Daily".into()));
    as_synced(&server, &host).await;
}

/// Every occurrence's new title, over one that has a copy of its own in the file: each write makes a
/// new version of all of them, and PM follows its own.
#[tokio::test]
async fn a_new_title_for_all_reaches_the_occurrence_with_its_own_time() {
    let (server, host) = host_with(&[(SERIES, weekly())]).await;
    let ten = at("2026-10-12", "10:00", "10:30");
    done(&save_scope(&server, &host, &occurrence(SECOND), ten, Scope::This).await);
    done(
        &save_scope(
            &server,
            &host,
            &occurrence(THIRD),
            titled("Planning"),
            Scope::This,
        )
        .await,
    );
    done(
        &save_scope(
            &server,
            &host,
            &occurrence(FIRST),
            titled("Daily"),
            Scope::All,
        )
        .await,
    );
    let second = row(&host, &occurrence(SECOND)).unwrap();
    assert_eq!(
        (second.summary.as_str(), second.start.as_str()),
        ("Daily", "2026-10-12T09:00:00Z")
    );
    as_synced(&server, &host).await;
}

/// A series' new time would leave the occurrences changed or removed on their own at the old one.
#[tokio::test]
async fn a_series_with_changes_of_its_own_is_never_moved() {
    for remove in [false, true] {
        let (server, host) = host_with(&[(SERIES, weekly())]).await;
        let second = occurrence(SECOND);
        done(&match remove {
            true => delete_scope(&server, &host, &second, Scope::This).await,
            false => save_scope(&server, &host, &second, titled("Retro"), Scope::This).await,
        });
        changes(&server);
        let ten = at("2026-10-05", "10:00", "10:30");
        let [this, _, all] = scopes(&server, &host, &occurrence(FIRST), ten).await;
        assert!(offered(&this));
        assert!(refused(&all).contains("on their own"), "{all:?}");
        let [.., all] = scopes(&server, &host, &occurrence(FIRST), titled("Daily")).await;
        assert!(offered(&all), "{all:?}");
        assert!(changes(&server).is_empty());
    }
}

#[tokio::test]
async fn one_occurrence_or_the_whole_series_is_deleted() {
    let (server, host) = host_with(&[(SERIES, weekly())]).await;
    done(&delete_scope(&server, &host, &occurrence(SECOND), Scope::This).await);
    assert_eq!(changes(&server), one("PUT", SERIES));
    assert!(row(&host, &occurrence(SECOND)).is_none());
    assert_eq!(copied(&host).len(), 4);
    as_synced(&server, &host).await;
    done(&delete_scope(&server, &host, &occurrence(THIRD), Scope::Following).await);
    assert_eq!(changes(&server), one("PUT", SERIES));
    assert_eq!(series_starts(&host).len(), 1);
    as_synced(&server, &host).await;
    server.take_log();
    done(&delete_scope(&server, &host, &occurrence(FIRST), Scope::All).await);
    assert_eq!(changes(&server), one("DELETE", SERIES));
    assert!(copied(&host).is_empty());
    assert!(row(&host, &occurrence(FIRST)).is_none());
}

// --- another calendar ---

const WORK: &str = "icloudcal:alex@example.org:work";

fn work(host: &TestHost) -> CalendarTarget {
    host.with_conn(|conn| resolve_calendar(conn, WORK, "gone"))
        .unwrap()
        .unwrap()
}

/// The titles on one calendar of PM's.
fn titles_on(host: &TestHost, calendar: &str) -> Vec<String> {
    host.with_conn(|conn| {
        let mut titles: Vec<String> = calendar::list_all_events(conn)?
            .into_iter()
            .filter(|row| row.calendar_id == calendar)
            .map(|row| row.summary)
            .collect();
        titles.sort();
        Ok(titles)
    })
    .unwrap()
}

async fn put_on_work(server: &Server, host: &TestHost, draft: EventPatchDraft) -> WriteOutcome {
    let opened = opened(server, host, LUNCH).await;
    put_opened_on_work(server, host, &opened, draft).await
}

async fn put_opened_on_work(
    server: &Server,
    host: &TestHost,
    (session, open): &(String, EditSession),
    draft: EventPatchDraft,
) -> WriteOutcome {
    let draft = normalised(draft, open);
    save_and_transfer(
        &wire(server, host),
        host,
        session,
        open,
        &draft,
        EditingStatus::On,
        &GuestAnswer::default(),
        &work(host),
    )
    .await
}

fn verbs(server: &Server) -> Vec<String> {
    let log = server.take_log().into_iter().map(|(method, ..)| method);
    log.filter(|m| !matches!(m.as_str(), "GET" | "REPORT" | "PROPFIND"))
        .collect()
}

/// The file goes as it is, in one step, with a change made in the same save before it.
#[tokio::test]
async fn an_event_goes_to_another_calendar_whole() {
    let (server, host) = host_with_work(&[(LUNCH, lunch())]).await;
    let EditLoad::Ready { permissions, .. } = try_open(&server, &host, LUNCH).await else {
        panic!("it opens")
    };
    assert!(permissions.calendar);
    let outcome = put_on_work(&server, &host, EventPatchDraft::default()).await;
    assert!(
        matches!(&outcome, WriteOutcome::Saved { calendar: Some(on), warnings, .. }
            if on == WORK && warnings.is_empty()),
        "{outcome:?}"
    );
    assert_eq!(verbs(&server), ["MOVE"]);
    assert_eq!(server.text("home", "LUNCH-1.ics"), None);
    assert_eq!(server.text("work", "LUNCH-1.ics").unwrap(), lunch());
    assert!(titles_on(&host, CAL).is_empty());
    assert_eq!(titles_on(&host, WORK), ["Lunch"]);
    // PM's copies agree already.
    sync(&server, &host).await;
    sync_of(&server, &host, "work").await;
    assert!(copied(&host).is_empty());

    let (server, host) = host_with_work(&[(LUNCH, lunch())]).await;
    let outcome = put_on_work(&server, &host, titled("Long lunch")).await;
    assert!(matches!(outcome, WriteOutcome::Saved { .. }), "{outcome:?}");
    assert_eq!(verbs(&server), ["PUT", "MOVE"]);
    assert_eq!(titles_on(&host, WORK), ["Long lunch"]);

    // Somebody else gave it another time while the editor was open: the title is saved, and the event
    // stays until the person has seen that time.
    let (server, host) = host_with_work(&[(LUNCH, lunch())]).await;
    let opened = opened(&server, &host, LUNCH).await;
    let later = lunch().replace("20261012T1", "20261013T1");
    server.put("home", &format!("{LUNCH}.ics"), &later);
    let outcome = put_opened_on_work(&server, &host, &opened, titled("Long lunch")).await;
    assert!(
        !matches!(outcome, WriteOutcome::Saved { .. }),
        "{outcome:?}"
    );
    assert_eq!(verbs(&server), ["PUT"]);
    assert!(titles_on(&host, WORK).is_empty());
}

/// Refused, it is where it was; an answer that never came is looked for, and nothing goes twice.
#[tokio::test]
async fn a_move_icloud_doesnt_make_leaves_the_event() {
    for status in [403, 405, 412, 501] {
        let (server, host) = host_with_work(&[(LUNCH, lunch())]).await;
        server.knob(|k| k.faults = [Fault::Refuse(status)].into());
        let outcome = put_on_work(&server, &host, EventPatchDraft::default()).await;
        assert!(
            !matches!(outcome, WriteOutcome::Saved { .. }),
            "{status}: {outcome:?}"
        );
        assert_eq!(verbs(&server), ["MOVE"]);
        assert_eq!(server.text("home", "LUNCH-1.ics").unwrap(), lunch());
        assert_eq!(titles_on(&host, CAL), ["Lunch"]);
        assert!(titles_on(&host, WORK).is_empty());
    }
    for lost in [SILENT, 500] {
        let (server, host) = host_with_work(&[(LUNCH, lunch())]).await;
        server.knob(|k| k.faults = [Fault::MadeThen(lost)].into());
        let outcome = put_on_work(&server, &host, EventPatchDraft::default()).await;
        assert!(
            matches!(outcome, WriteOutcome::Saved { .. }),
            "{lost}: {outcome:?}"
        );
        assert_eq!(verbs(&server), ["MOVE"]);
        assert!(titles_on(&host, CAL).is_empty());
        assert_eq!(titles_on(&host, WORK), ["Lunch"]);
    }
}

#[tokio::test]
async fn a_series_goes_to_another_calendar_with_its_changes() {
    let (server, host) = host_with_work(&[(SERIES, weekly())]).await;
    let second = occurrence(SECOND);
    done(&save_scope(&server, &host, &second, titled("Retro"), Scope::This).await);
    server.take_log();
    let (session, open) = opened(&server, &host, &occurrence(FIRST)).await;
    let (wire, target, work) = (
        wire(&server, &host),
        on(&host, &occurrence(FIRST)),
        work(&host),
    );
    let ctx = SeriesWrite {
        dest: Some(&work),
        ..series_ctx(&wire, &host, &target)
    };
    let draft = normalised(
        EventPatchDraft {
            calendar: Some(WORK.into()),
            ..Default::default()
        },
        &open,
    );
    let outcome = save_series(&ctx, &session, open, draft, Scope::All, None, None).await;
    assert!(matches!(outcome, WriteOutcome::Saved { .. }), "{outcome:?}");
    assert_eq!(verbs(&server), ["MOVE"]);
    assert!(titles_on(&host, CAL).is_empty());
    assert_eq!(
        titles_on(&host, WORK),
        ["Retro", "Stand-up", "Stand-up", "Stand-up", "Stand-up"]
    );
}

// --- whose event it is ---

#[tokio::test]
async fn an_icloud_row_resolves_to_its_account_and_its_own_switch() {
    let (_server, host) = host_with(&[(LUNCH, lunch())]).await;
    let target = on(&host, LUNCH);
    assert!(matches!(target.service, Service::Icloud { .. }));
    assert_eq!(
        (target.email.as_str(), target.remote_calendar.as_str()),
        (ME, "home")
    );
    let on = Some(calendar_editing::Choice::On);
    host.with_conn(|conn| {
        // Neither Google's switch nor Outlook's for the same address is a word on it.
        calendar_editing::set_choice(conn, ME, on)?;
        crate::outlook_editing::set_choice(conn, ME, on)?;
        assert_eq!(target.choice(conn)?, None);
        icloud_editing::set_choice(conn, ME, on)?;
        assert_eq!(target.choice(conn)?, on);
        Ok(())
    })
    .unwrap();
}

#[tokio::test]
async fn a_calendar_shared_to_be_read_is_read_only() {
    let server = Server::usual();
    server.knob(|k| k.read_only = vec!["home"]);
    server.put("home", "LUNCH-1.ics", &lunch());
    let host = TestHost::holding(&[]);
    let (account, listing) = calendar_icloud::discover_calendars(&server.client(), ME)
        .await
        .unwrap();
    host.with_conn(|conn| {
        calendar_icloud::record_calendar_link(conn, ME, &account, &listing).map(|_| ())
    })
    .unwrap();
    sync(&server, &host).await;
    let may = permissions(try_open(&server, &host, LUNCH).await);
    assert!(!may.any() && !may.delete && !may.respond, "{may:?}");
}

/// An error or a refusal never carries what the event says.
#[tokio::test]
async fn icloud_answers_in_its_own_name_and_never_with_the_event() {
    let (server, host) = host_with(&[(LUNCH, lunch())]).await;
    let service = on(&host, LUNCH).service;
    let off = service.say(WriteOutcome::Failed {
        message: read_only_message(ReadOnlyReason::EditingOff).into(),
    });
    assert_eq!(
        why(off),
        "Editing isn't on for this iCloud account. Turn it on in Settings › Connectors › Apple \
         (iCloud)."
    );
    let opened = opened(&server, &host, LUNCH).await;
    for status in [400, 403, 404, 500, 507] {
        server.knob(|k| k.faults.push_back(Fault::Refuse(status)));
        let said = format!(
            "{:?}",
            save_opened(&server, &host, &opened, titled("Secret title")).await
        );
        assert!(!said.contains("Saved {"), "{status}: {said}");
        assert!(!said.contains("Lunch") && !said.contains("Secret") && !said.contains("Cafe"));
    }
}

// --- the calendar's colour ---

async fn recolour(server: &Server, host: &TestHost, hex: &str) -> Result<()> {
    colour::change(&wire(server, host), host, CAL, "home", hex).await
}

fn shown(host: &TestHost) -> Option<String> {
    let cal = host.with_conn(|conn| calendar::calendar_by_id(conn, CAL));
    cal.unwrap().unwrap().color
}

#[tokio::test]
async fn a_calendar_gets_another_colour_in_icloud_and_in_pm() {
    let (server, host) = host_with(&[]).await;
    assert_eq!(shown(&host).as_deref(), Some("#ff2968"));
    recolour(&server, &host, "#0B8043").await.unwrap();
    assert_eq!(
        server.state.lock().unwrap().calendars["home"].colour,
        "#0B8043FF"
    );
    assert_eq!(shown(&host).as_deref(), Some("#0b8043"));
    assert!(recolour(&server, &host, "lightGreen").await.is_err());
}

#[tokio::test]
async fn pm_shows_the_colour_icloud_kept_and_says_so() {
    let (server, host) = host_with(&[]).await;
    server.knob(|k| k.keeps_colours = true);
    let why = recolour(&server, &host, "#0b8043").await.unwrap_err();
    assert!(why.to_string().contains("kept another colour"), "{why}");
    assert_eq!(shown(&host).as_deref(), Some("#ff2968"));
    server.knob(|k| k.keeps_colours = false);
    // Made, and the answer lost: the look after it says so.
    server.knob(|k| k.faults.push_back(Fault::MadeThen(SILENT)));
    recolour(&server, &host, "#0b8043").await.unwrap();
    server.knob(|k| k.faults.push_back(Fault::Refuse(403)));
    assert!(recolour(&server, &host, "#d50000").await.is_err());
    assert_eq!(shown(&host).as_deref(), Some("#0b8043"));
}

/// A subscription's colour is PM's alone, so what reads it again leaves it.
#[test]
fn the_colour_of_a_subscription_stays() {
    let host = TestHost::holding(&[]);
    let feed = calendar::IcsFeed {
        id: "ics:1".into(),
        provider: "other".into(),
        label: "Bin days".into(),
        url: "https://example.org/bins.ics".into(),
    };
    let read = || host.with_conn(|conn| calendar::register_feed_source(conn, &feed));
    read().unwrap();
    colour::keep(&*host, "ics:1", "#0B8043").unwrap();
    assert!(colour::keep(&*host, "ics:1", "green").is_err());
    read().unwrap();
    let cal = host.with_conn(|conn| calendar::calendar_by_id(conn, "ics:1"));
    assert_eq!(cal.unwrap().unwrap().color.as_deref(), Some("#0b8043"));
}
