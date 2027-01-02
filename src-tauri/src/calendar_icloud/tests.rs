// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use std::cell::Cell;
use std::time::Instant;

use chrono::{Duration, Utc};
use rusqlite::Connection;

use super::fake::{at, event, file, vevent, Server, SILENT};
use super::*;
use crate::calendar::{Band, Calendar};
use crate::commands::{mirror_listing, CalendarEditState};
use crate::dav::unread::GIVE_UP_AFTER;
use crate::icloud_accounts;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const ID: &str = "ramit@example.org";
const SOURCE: &str = "icloudcal:ramit@example.org";
const HOME_CAL: &str = "icloudcal:ramit@example.org:home";
const TZ: chrono_tz::Tz = chrono_tz::Europe::London;

struct TestDb<'a>(&'a Connection);

impl Db for TestDb<'_> {
    fn with<R>(&self, f: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
        f(self.0)
    }
}

fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    (dir, conn)
}

fn server() -> Server {
    Server::usual()
}

/// Link the account's calendars as the command does.
async fn link(conn: &Connection, server: &Server) {
    let client = server.client();
    let (account, listing) = discover_calendars(&client, ID).await.unwrap();
    icloud_accounts::record_calendar_link(conn, ID, &account, &listing).unwrap();
}

fn home_calendar(conn: &Connection) -> Calendar {
    calendar::calendar_by_id(conn, HOME_CAL)
        .unwrap()
        .expect("the Home calendar")
}

fn live(conn: &Connection) -> Band {
    Band::through_live(calendar::live_band(conn).unwrap().to.unwrap())
}

/// One pass over the Home calendar's copy, on a store that may do something of its own meanwhile.
async fn pass<D: Db>(
    db: &D,
    conn: &Connection,
    server: &Server,
) -> std::result::Result<Passed, Fail> {
    let account = load_account(conn, SOURCE).unwrap().unwrap();
    let url = account.collection_url("home").unwrap();
    let mirror = Mirror {
        addresses: &account.addresses,
        tz: TZ,
        until: calendar::feed_window(&live(conn)).unwrap().1,
    };
    sync(db, &server.client(), HOME_CAL, &url, &mirror).await
}

/// One sync of the Home calendar as the app runs it: the copy, then the mirror from it.
async fn sync_home(conn: &Connection, server: &Server) -> std::result::Result<Passed, Fail> {
    let cal = home_calendar(conn);
    let account = load_account(conn, SOURCE).unwrap().unwrap();
    let band = live(conn);
    let (from, to) = calendar::feed_window(&band).unwrap();
    let passed = pass(&TestDb(conn), conn, server).await?;
    let (found, complete) = events(conn, HOME_CAL, &account.addresses, from, to, TZ).unwrap();
    mirror_listing(
        conn,
        &CalendarEditState::default(),
        &cal,
        &band,
        TZ,
        found,
        complete,
        Instant::now(),
    )
    .unwrap();
    Ok(passed)
}

/// The mirrored events' titles, soonest first.
fn titles(conn: &Connection) -> Vec<String> {
    conn.prepare("SELECT summary FROM calendar_events ORDER BY start, summary")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap()
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

fn token(conn: &Connection) -> Option<String> {
    conn.query_row(
        "SELECT sync_token FROM icloud_calendar_state WHERE calendar_id = ?1",
        params![HOME_CAL],
        |r| r.get(0),
    )
    .unwrap()
}

/// Make the weekly full listing due.
fn make_weekly_due(conn: &Connection) {
    conn.execute(
        "UPDATE icloud_calendar_state SET full_at = '2026-01-01T00:00:00Z'",
        [],
    )
    .unwrap();
}

fn gets_and_multigets(log: &[(String, String, String)]) -> String {
    log.iter()
        .filter(|(m, _, body)| m == "GET" || body.contains("calendar-multiget"))
        .map(|(_, path, body)| format!("{path} {body}"))
        .collect()
}

#[tokio::test]
async fn discovery_lists_the_event_calendars_and_your_own_addresses() {
    let server = server();
    server.add_calendar("work", "Work", &[]);
    server.knob(|k| k.read_only = vec!["work"]);
    let (account, listing) = discover_calendars(&server.client(), ID).await.unwrap();
    assert_eq!(
        account.home,
        "https://p07-caldav.icloud.com/1234/calendars/"
    );
    assert_eq!(account.addresses, ["alias@example.org", ID]);
    assert!(listing.complete);
    // The reminders list and the invitation inbox are not calendars PM shows.
    let found: Vec<(&str, &str)> = listing
        .calendars
        .iter()
        .map(|c| (c.input.remote_id.as_str(), c.input.name.as_str()))
        .collect();
    assert_eq!(found, [("home", "Home"), ("work", "Work")]);
    assert_eq!(listing.calendars[0].input.color.as_deref(), Some("#ff2968"));
    assert_eq!(
        account.collection_url("home").unwrap().as_str(),
        "https://p07-caldav.icloud.com/1234/calendars/home/"
    );

    let role = |at: usize| listing.calendars[at].input.facts.access_role.as_deref();
    assert_eq!((role(0), role(1)), (Some("owner"), Some("reader")));

    // Linking writes the rows; the calendars start ticked and under the account.
    let (_dir, conn) = store();
    icloud_accounts::record_calendar_link(&conn, ID, &account, &listing).unwrap();
    let cal = home_calendar(&conn);
    assert!(cal.selected);
    assert_eq!(cal.provider, "icloud");
    assert_eq!(cal.source_id, SOURCE);
    assert_eq!(cal.facts.access_role.as_deref(), Some("owner"));
}

#[tokio::test]
async fn a_list_with_no_calendar_in_it_removes_none() {
    let server = server();
    let (_dir, conn) = store();
    link(&conn, &server).await;
    calendar::set_calendar_quiet(&conn, HOME_CAL, true).unwrap();
    server.state.lock().unwrap().calendars.clear();
    let account = load_account(&conn, SOURCE).unwrap().unwrap();
    let listing = list_calendars(&server.client(), &account.home_url().unwrap())
        .await
        .unwrap();
    assert!(!listing.complete);
    icloud_accounts::register_calendar_list(&conn, SOURCE, &listing).unwrap();
    assert!(home_calendar(&conn).quiet);
}

/// Whatever the old home answers that a home wouldn't (a redirect leading nowhere, a refusal, not
/// found, gone), the new one is found from the start. A failure that says nothing about the home
/// isn't answered with more requests.
#[tokio::test]
async fn a_home_that_moved_is_found_again() {
    let server = server();
    let (account, _) = discover_calendars(&server.client(), ID).await.unwrap();
    for old in [301, 403, 404, 410] {
        server.knob(|k| k.moved = Some(old));
        let (found, listing) = refresh_calendars(&server.client(), ID, Some(&account), false)
            .await
            .unwrap();
        assert_eq!(
            found.unwrap().home,
            "https://p09-caldav.icloud.com/1234/calendars/",
            "{old}"
        );
        assert_eq!(listing.calendars.len(), 1);
    }
    for (old, want) in [
        (500, DavError::Status(500)),
        (401, DavError::SignedOut),
        (503, DavError::Busy(None)),
        (SILENT, DavError::Offline),
    ] {
        server.knob(|k| k.moved = Some(old));
        server.take_log();
        let refused = refresh_calendars(&server.client(), ID, Some(&account), false).await;
        assert_eq!(refused.err(), Some(want));
        assert_eq!(server.take_log().len(), 1, "{old}");
    }
    // Told to look, it finds the new home behind one that gives no answer.
    let (found, _) = refresh_calendars(&server.client(), ID, Some(&account), true)
        .await
        .unwrap();
    assert!(found.unwrap().home.contains("//p09-"));
}

/// A home on another host serves the same paths, so the copies go on from their tokens. One at another
/// path doesn't: each is listed whole, and nothing of the old path stays beside it.
#[tokio::test]
async fn only_a_home_at_another_path_lists_everything_again() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    let kept = token(&conn);
    assert!(kept.is_some());
    let mut account = load_account(&conn, SOURCE).unwrap().unwrap();
    account.home = "https://p09-caldav.icloud.com:443/1234/calendars".into();
    save_account(&conn, SOURCE, &account).unwrap();
    assert_eq!(token(&conn), kept);
    account.home = "https://p09-caldav.icloud.com/1234/elsewhere/".into();
    save_account(&conn, SOURCE, &account).unwrap();
    assert_eq!(token(&conn), None);
}

/// The principal is asked again once a week, so an address you added since is yours on a guest list
/// too. A look that fails in a way of its own leaves the home PM has in use.
#[tokio::test]
async fn your_addresses_are_asked_for_again_once_a_week() {
    let server = server();
    let (mut account, _) = discover_calendars(&server.client(), ID).await.unwrap();
    assert!(!account.due_a_look());
    account.found_at = Some((Utc::now() - Duration::days(8)).to_rfc3339());
    assert!(account.due_a_look());
    // A cursor from before this was kept.
    let old =
        r#"{"icloud":1,"home":"https://p07-caldav.icloud.com/1234/calendars/","addresses":[]}"#;
    assert!(serde_json::from_str::<Account>(old).unwrap().due_a_look());

    server.knob(|k| k.alias = Some("New@Example.org"));
    let (found, _) = refresh_calendars(&server.client(), ID, Some(&account), true)
        .await
        .unwrap();
    let found = found.unwrap();
    assert_eq!(
        found.addresses,
        ["alias@example.org", "new@example.org", ID]
    );
    assert!(!found.due_a_look());

    let no_principal = crate::dav::client::fake::client(
        crate::dav::client::fake::ScriptedHops::new(move |seen| {
            Ok(match seen.path().as_str() {
                "/1234/calendars/" => crate::dav::client::fake::reply(
                    207,
                    &[],
                    "<D:multistatus xmlns:D=\"DAV:\"></D:multistatus>",
                ),
                _ => crate::dav::client::fake::reply(404, &[], ""),
            })
        }),
    );
    let (found, listing) = refresh_calendars(&no_principal, ID, Some(&account), true)
        .await
        .unwrap();
    assert!(!listing.complete);
    // It looks again tomorrow, not at every sync until it works.
    let mut found = found.unwrap();
    assert_eq!(found.home, account.home);
    assert!(!found.due_a_look());
    let at = chrono::DateTime::parse_from_rfc3339(found.found_at.as_deref().unwrap()).unwrap();
    found.found_at = Some((at - Duration::days(1)).to_rfc3339());
    assert!(found.due_a_look());
}

#[tokio::test]
async fn a_first_sync_mirrors_every_event_and_a_second_reads_only_what_changed() {
    let server = server();
    let start = at(3);
    let declined = "ATTENDEE;PARTSTAT=DECLINED;CN=Me:mailto:ALIAS@example.org";
    let other = "ATTENDEE;PARTSTAT=ACCEPTED:mailto:other@example.org";
    server.put("home", "old.ics", &event("old", "Long ago", -900));
    server.put("home", "soon.ics", &event("soon", "Dentist", 2));
    server.put(
        "home",
        "invite.ics",
        &file(&[vevent("invite", "Invite", &start, &[declined, other])]),
    );
    server.put(
        "home",
        "day.ics",
        &file(&[vevent("day", "Day off", "20261110", &[])]),
    );
    let (_dir, conn) = store();
    link(&conn, &server).await;
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    assert_eq!(count(&conn, "icloud_calendar_objects"), 4);
    let mut found = titles(&conn);
    found.sort();
    assert_eq!(found, ["Day off", "Dentist", "Invite", "Long ago"]);
    let attendees: String = conn
        .query_row(
            "SELECT attendees FROM calendar_events WHERE uid = 'invite'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        calendar::own_declined(Some(&attendees), Some("home")),
        Some(true),
        "your own entry is known by the account's addresses"
    );

    server.take_log();
    server.put("home", "soon.ics", &event("soon", "Dentist, moved", 4));
    sync_home(&conn, &server).await.unwrap();
    let asked = gets_and_multigets(&server.take_log());
    assert!(asked.contains("soon.ics"), "{asked}");
    assert!(!asked.contains("old.ics"), "{asked}");
    assert!(titles(&conn).contains(&"Dentist, moved".to_string()));
    assert!(!titles(&conn).contains(&"Dentist".to_string()));
}

/// The mirror's feed rule keeps a one-off older than the oldest one still listed. iCloud says what
/// went, so it goes at any date, and so do a retimed series' old occurrences.
#[tokio::test]
async fn what_icloud_says_went_leaves_the_mirror_at_any_date() {
    let server = server();
    server.put("home", "older.ics", &event("older", "Older", -400));
    server.put("home", "old.ics", &event("old", "Old", -200));
    server.put("home", "moved.ics", &event("moved", "Moved", -100));
    server.put(
        "home",
        "weekly.ics",
        &file(&[vevent(
            "weekly",
            "Weekly",
            &at(-30),
            &["RRULE:FREQ=WEEKLY;COUNT=3"],
        )]),
    );
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(count(&conn, "calendar_events"), 6);

    server.delete("home", "older.ics");
    server.delete("home", "weekly.ics");
    server.put("home", "moved.ics", &event("moved", "Moved", -350));
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(titles(&conn), ["Moved", "Old"]);
}

/// The same when the change list is refused and everything is listed again: what the copy holds and
/// the list doesn't name is gone.
#[tokio::test]
async fn a_refused_token_lists_everything_again() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", -400));
    server.put("home", "b.ics", &event("b", "B", -200));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    server.delete("home", "a.ics");
    server.knob(|k| k.refuse_token = true);
    server.take_log();
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(titles(&conn), ["B"]);
    let empty_tokens = server
        .take_log()
        .iter()
        .filter(|(_, _, b)| b.contains("<D:sync-token></D:sync-token>"))
        .count();
    assert_eq!(empty_tokens, 1);
}

/// A token is never trusted without its objects: with a row gone, everything is listed again.
#[tokio::test]
async fn a_copy_that_lost_rows_is_listed_again_from_nothing() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    server.put("home", "b.ics", &event("b", "B", 3));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    conn.execute("DELETE FROM icloud_calendar_objects", [])
        .unwrap();
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(count(&conn, "icloud_calendar_objects"), 2);
    assert_eq!(titles(&conn), ["A", "B"]);
}

#[tokio::test]
async fn a_list_cut_short_is_continued_and_never_taken_as_the_whole() {
    let server = server();
    for n in 0..5 {
        server.put(
            "home",
            &format!("{n}.ics"),
            &event(&format!("u{n}"), &format!("E{n}"), n + 1),
        );
    }
    server.knob(|k| k.page = Some(2));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(count(&conn, "calendar_events"), 5);
}

/// A new version PM can't use (cut short, not a calendar, over the size cap) leaves the event as it
/// was, and the rest of the calendar goes on updating.
#[tokio::test]
async fn an_event_pm_cannot_read_is_kept_and_holds_nothing_else_back() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    server.put("home", "b.ics", &event("b", "B", 3));
    server.put("home", "c.ics", &event("c", "C", 4));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();

    server.put(
        "home",
        "a.ics",
        "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\n",
    );
    let huge = format!("DESCRIPTION:{}", "x".repeat(MAX_OBJECT_BYTES));
    server.put(
        "home",
        "b.ics",
        &file(&[vevent("b", "B changed", &at(3), &[&huge])]),
    );
    server.delete("home", "c.ics");
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    assert_eq!(titles(&conn), ["A", "B"]);
    let skipped: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM icloud_calendar_objects WHERE skipped = 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(skipped, 2);
}

/// An object iCloud won't give (an error, busy for that one, or no answer at all) holds up nothing
/// but the token, and after a few passes not that either: PM goes on without it, asking only for
/// what changes, until its version moves.
#[tokio::test]
async fn an_object_icloud_never_gives_is_given_up_on() {
    for status in [500, 503, 504, SILENT] {
        let server = server();
        server.put("home", "a.ics", &event("a", "A", 2));
        server.put("home", "b.ics", &event("b", "B", 3));
        let (_dir, conn) = store();
        link(&conn, &server).await;
        sync_home(&conn, &server).await.unwrap();
        let kept = token(&conn);

        server.knob(|k| {
            k.broken.insert("new.ics".to_string(), status);
        });
        server.put("home", "new.ics", &event("new", "New", 5));
        server.put("home", "a.ics", &event("a", "A changed", 2));
        for pass in 1..GIVE_UP_AFTER {
            let ended = sync_home(&conn, &server).await.unwrap();
            assert_eq!(ended, Passed::SomeUnread, "{status}, pass {pass}");
            assert_eq!(token(&conn), kept, "the token isn't kept");
            assert_eq!(titles(&conn), ["A changed", "B"]);
        }
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
        assert_ne!(token(&conn), kept);

        // From here a pass is one request again.
        server.take_log();
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
        assert_eq!(server.take_log().len(), 1, "{status}");
        server.delete("home", "b.ics");
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
        assert_eq!(titles(&conn), ["A changed"]);

        // A new version is a new start.
        server.knob(|k| k.broken.clear());
        server.put("home", "new.ics", &event("new", "New at last", 5));
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
        assert_eq!(titles(&conn), ["A changed", "New at last"]);
    }
}

/// An outage is never one object's trouble: with nothing else given, no failure counts towards
/// giving up, and a busy answer is Apple's.
#[tokio::test]
async fn an_outage_is_not_the_trouble_of_the_objects_it_hits() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    server.put("home", "b.ics", &event("b", "B", 3));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    server.put("home", "a.ics", &event("a", "A changed", 2));
    let all = |status: u16| {
        server.knob(|k| {
            k.broken = ["a.ics", "b.ics"].map(|n| (n.to_string(), status)).into();
        });
    };
    all(500);
    for _ in 0..2 * GIVE_UP_AFTER {
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::SomeUnread);
    }
    all(503);
    match sync_home(&conn, &server).await {
        Err(Fail::Dav(DavError::Busy(_))) => {}
        other => panic!("{other:?}"),
    }
    all(SILENT);
    for _ in 0..2 * GIVE_UP_AFTER {
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::SomeUnread);
    }
    assert_eq!(titles(&conn), ["A", "B"]);
    server.knob(|k| k.broken.clear());
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    assert_eq!(titles(&conn), ["A changed", "B"]);
}

/// An event iCloud moved to a file of another name, whose first read fails: it isn't gone, and what
/// you said about it (work or personal) isn't either. A real deletion goes a pass later.
#[tokio::test]
async fn an_event_that_moved_to_a_file_that_fails_once_stays() {
    let server = server();
    let meeting = event("a", "Meeting", 2);
    server.put("home", "a.ics", &meeting);
    server.put("home", "b.ics", &event("b", "B", 3));
    server.put("home", "c.ics", &event("c", "C", 4));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    conn.execute(
        "UPDATE calendar_events SET kind_override = 'work' WHERE uid = 'a'",
        [],
    )
    .unwrap();
    let kind = || -> Option<String> {
        conn.query_row(
            "SELECT kind_override FROM calendar_events WHERE uid = 'a'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };

    server.delete("home", "a.ics");
    server.delete("home", "b.ics");
    server.put("home", "moved.ics", &meeting);
    server.knob(|k| {
        k.broken.insert("moved.ics".to_string(), 500);
    });
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::SomeUnread);
    assert_eq!(titles(&conn), ["Meeting", "B", "C"]);
    server.knob(|k| k.broken.clear());
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    assert_eq!(titles(&conn), ["Meeting", "C"]);
    assert_eq!(kind().as_deref(), Some("work"));
    assert_eq!(count(&conn, "icloud_calendar_objects"), 2);
    // And it survives an ordinary change to the event.
    server.put("home", "moved.ics", &event("a", "Meeting, room 2", 2));
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(titles(&conn), ["Meeting, room 2", "C"]);
    assert_eq!(kind().as_deref(), Some("work"));
}

/// While PM is still trying for a file it has nothing of, the mirror removes nothing for being
/// missing from the copy.
#[tokio::test]
async fn a_file_pm_has_nothing_of_holds_absence_back_while_it_is_tried() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    server.put("home", "b.ics", &event("b", "B", 3));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    // The copy loses its rows; the mirror still has both events, and one file won't be given again.
    conn.execute("DELETE FROM icloud_calendar_objects", [])
        .unwrap();
    server.knob(|k| {
        k.broken.insert("a.ics".to_string(), 500);
    });
    for _ in 1..GIVE_UP_AFTER {
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::SomeUnread);
        assert_eq!(titles(&conn), ["A", "B"]);
    }
}

/// The weekly full listing asks again for what PM couldn't have, a file it gave up on and one it
/// couldn't read alike, and finds what went without a word.
#[tokio::test]
async fn the_weekly_listing_asks_again_for_what_pm_could_not_have() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    server.put("home", "b.ics", &event("b", "B", 3));
    server.put("home", "odd.ics", "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n");
    server.put("home", "went.ics", &event("went", "Went", 4));
    server.knob(|k| {
        k.broken.insert("b.ics".to_string(), 500);
    });
    let (_dir, conn) = store();
    link(&conn, &server).await;
    for _ in 1..GIVE_UP_AFTER {
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::SomeUnread);
    }
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    assert_eq!(titles(&conn), ["A", "Went"]);

    server.knob(|k| k.broken.clear());
    let calendar = |f: &dyn Fn(&mut super::fake::Cal)| {
        f(server
            .state
            .lock()
            .unwrap()
            .calendars
            .get_mut("home")
            .unwrap())
    };
    // Neither is said in a change list: the one is no change, the other iCloud never mentions.
    calendar(&|cal| {
        cal.objects.remove("went.ics");
    });
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    assert_eq!(titles(&conn), ["A", "Went"]);
    make_weekly_due(&conn);
    server.take_log();
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    let asked = gets_and_multigets(&server.take_log());
    assert!(
        asked.contains("b.ics") && asked.contains("odd.ics"),
        "{asked}"
    );
    assert!(!asked.contains("/a.ics"), "{asked}");
    assert_eq!(titles(&conn), ["A", "B"]);
    // Until the next week, one it still can't read is left alone.
    server.take_log();
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(gets_and_multigets(&server.take_log()), "");
}

/// A first sync that is cut off keeps what it read, and the next one asks only for the rest. Until
/// it is whole it has no token and speaks for no absence.
#[tokio::test]
async fn an_interrupted_first_sync_keeps_what_it_read() {
    let server = server();
    for n in 0..451 {
        let day = i64::from(n % 300);
        server.put(
            "home",
            &format!("{n:03}.ics"),
            &event(&format!("u{n}"), &format!("E{n}"), day),
        );
    }
    let (_dir, conn) = store();
    link(&conn, &server).await;
    // Two rounds of two hundred are four multigets each; the last round is refused.
    server.knob(|k| k.multigets = Some(8));
    match sync_home(&conn, &server).await {
        Err(Fail::Dav(DavError::Busy(_))) => {}
        other => panic!("{other:?}"),
    }
    assert_eq!(count(&conn, "icloud_calendar_objects"), 400);
    assert_eq!(token(&conn), None);
    assert!(is_partial(&conn, HOME_CAL).unwrap());
    let (found, complete) = events(
        &conn,
        HOME_CAL,
        &[],
        Utc::now() - Duration::days(1),
        Utc::now() + Duration::days(400),
        TZ,
    )
    .unwrap();
    assert_eq!((found.len(), complete), (400, false));

    server.knob(|k| k.multigets = None);
    server.take_log();
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    let asked = gets_and_multigets(&server.take_log());
    assert_eq!(asked.matches("<D:href>").count(), 51);
    assert_eq!(count(&conn, "calendar_events"), 451);
    assert!(token(&conn).is_some() && !is_partial(&conn, HOME_CAL).unwrap());
}

/// An answer that lists nothing at all, not even the calendar, isn't an empty calendar. One that
/// names the calendar and nothing in it is.
#[tokio::test]
async fn a_listing_of_nothing_deletes_nothing() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    server.knob(|k| k.empty_lists = true);
    let nothing = |ended: std::result::Result<Passed, Fail>| match ended {
        Err(Fail::Dav(DavError::Unreadable)) => {}
        other => panic!("{other:?}"),
    };
    nothing(sync_home(&conn, &server).await);
    assert_eq!(count(&conn, "icloud_calendar_state"), 0, "no token is kept");
    server.knob(|k| k.empty_lists = false);
    sync_home(&conn, &server).await.unwrap();
    let kept = token(&conn);

    make_weekly_due(&conn);
    server.knob(|k| k.empty_lists = true);
    nothing(sync_home(&conn, &server).await);
    assert_eq!(titles(&conn), ["A"]);
    assert_eq!(token(&conn), kept);

    server.knob(|k| k.empty_lists = false);
    server.delete("home", "a.ics");
    assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
    assert_eq!(titles(&conn), Vec::<String>::new());
}

/// iCloud gives no change list at all: every version by a PROPFIND, each time, and only what moved
/// is read.
#[tokio::test]
async fn a_calendar_with_no_change_list_is_read_by_its_versions() {
    for status in [403, 507] {
        let server = server();
        server.knob(|k| k.no_lists = Some(status));
        server.put("home", "a.ics", &event("a", "A", 2));
        server.put("home", "b.ics", &event("b", "B", 3));
        let (_dir, conn) = store();
        link(&conn, &server).await;
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
        assert_eq!(titles(&conn), ["A", "B"]);
        assert_eq!(token(&conn), None);
        server.delete("home", "a.ics");
        server.put("home", "c.ics", &event("c", "C", 4));
        server.take_log();
        assert_eq!(sync_home(&conn, &server).await.unwrap(), Passed::Whole);
        assert_eq!(titles(&conn), ["B", "C"], "{status}");
        let asked = gets_and_multigets(&server.take_log());
        assert!(asked.contains("c.ics") && !asked.contains("b.ics"));
    }
}

/// The same version, however its quotes are written, isn't read twice.
#[tokio::test]
async fn a_version_written_without_its_quotes_is_the_same_version() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    server.knob(|k| k.bare_versions = true);
    sync_home(&conn, &server).await.unwrap();
    make_weekly_due(&conn);
    server.take_log();
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(gets_and_multigets(&server.take_log()), "");
}

/// A series with an occurrence taken out, one moved, and an all-day one, through a whole pass: each
/// occurrence once, where it is now.
#[tokio::test]
async fn a_series_with_exceptions_is_mirrored_as_it_stands() {
    let server = server();
    let day = |n: i64| {
        (Utc::now() + Duration::days(n))
            .format("%Y%m%d")
            .to_string()
    };
    let series = vevent(
        "s",
        "Standup",
        &at(1),
        &["RRULE:FREQ=DAILY;COUNT=4", &format!("EXDATE:{}", at(2))],
    );
    let moved = vevent(
        "s",
        "Standup, late",
        &at(3).replace("T10", "T15"),
        &[&format!("RECURRENCE-ID:{}", at(3))],
    );
    server.put("home", "s.ics", &file(&[series.clone(), moved]));
    server.put(
        "home",
        "days.ics",
        &file(&[vevent(
            "days",
            "Away",
            &day(1),
            &["RRULE:FREQ=DAILY;COUNT=3"],
        )]),
    );
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    let starts = |uid: &str| -> Vec<String> {
        conn.prepare("SELECT start FROM calendar_events WHERE uid = ?1 ORDER BY start")
            .unwrap()
            .query_map([uid], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap()
    };
    let when = |n: i64, time: &str| {
        (Utc::now() + Duration::days(n))
            .format(&format!("%Y-%m-%d{time}"))
            .to_string()
    };
    assert_eq!(
        starts("s"),
        [
            when(1, "T10:00:00Z"),
            when(3, "T15:00:00Z"),
            when(4, "T10:00:00Z")
        ]
    );
    assert_eq!(starts("days"), [when(1, ""), when(2, ""), when(3, "")]);
    // The moved one put back: its row goes with the change.
    server.put("home", "s.ics", &file(&[series]));
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(
        starts("s"),
        [
            when(1, "T10:00:00Z"),
            when(3, "T10:00:00Z"),
            when(4, "T10:00:00Z")
        ]
    );
}

#[tokio::test]
async fn apple_refusing_or_busy_leaves_everything_as_it_was() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    let kept = token(&conn);
    server.delete("home", "a.ics");
    for (status, want) in [(401, DavError::SignedOut), (503, DavError::Busy(None))] {
        server.knob(|k| k.down = Some(status));
        match sync_home(&conn, &server).await {
            Err(Fail::Dav(e)) => assert_eq!(e, want),
            other => panic!("{other:?}"),
        }
        assert_eq!(titles(&conn), ["A"]);
        assert_eq!(token(&conn), kept);
    }
}

/// A pass that ends before the mirror is written from the copy (PM quits, say) has left it right for
/// every event it held: a changed one is there as it is now, once, and as yours to decline.
#[tokio::test]
async fn a_changed_event_is_never_missing_between_the_copy_and_the_mirror() {
    let server = server();
    let you = |answer: &str| format!("ATTENDEE;PARTSTAT={answer}:mailto:alias@example.org");
    let meeting =
        |day: i64, answer: &str| file(&[vevent("a", "Meeting", &at(day), &[&you(answer)])]);
    server.put("home", "a.ics", &meeting(2, "ACCEPTED"));
    server.put("home", "b.ics", &event("b", "B", 3));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    server.put("home", "a.ics", &meeting(9, "DECLINED"));
    server.delete("home", "b.ics");
    server.put("home", "c.ics", &event("c", "C", 4));
    pass(&TestDb(&conn), &conn, &server).await.unwrap();
    assert_eq!(titles(&conn), ["Meeting"]);
    let (start, attendees): (String, String) = conn
        .query_row("SELECT start, attendees FROM calendar_events", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    let day = (Utc::now() + Duration::days(9)).format("%Y-%m-%d");
    assert_eq!(start, format!("{day}T10:00:00Z"));
    assert_eq!(
        calendar::own_declined(Some(&attendees), Some("home")),
        Some(true)
    );
}

/// A calendar unticked while iCloud was answering keeps none of what arrived.
#[tokio::test]
async fn nothing_is_stored_for_a_calendar_unticked_meanwhile() {
    struct Unticks<'a>(&'a Connection, Cell<u32>);
    impl Db for Unticks<'_> {
        fn with<R>(&self, f: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
            self.1.set(self.1.get() + 1);
            // The second call is the one that stores.
            if self.1.get() == 2 {
                calendar::set_calendar_selected(self.0, HOME_CAL, false)?;
                calendar::prune_unselected(self.0, &[])?;
            }
            f(self.0)
        }
    }
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    let (_dir, conn) = store();
    link(&conn, &server).await;
    let db = Unticks(&conn, Cell::new(0));
    let ended = pass(&db, &conn, &server).await.unwrap();
    assert_eq!(ended, Passed::Superseded);
    assert_eq!(count(&conn, "icloud_calendar_objects"), 0);
    assert_eq!(count(&conn, "icloud_calendar_state"), 0);
}

/// Every way a calendar's history is cleared takes PM's copy with it, and ticking it again downloads
/// it afresh.
#[tokio::test]
async fn every_clearing_path_drops_the_copy() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    let (_dir, conn) = store();
    let gone = |conn: &Connection| {
        assert_eq!(count(conn, "icloud_calendar_objects"), 0);
        assert_eq!(count(conn, "icloud_calendar_state"), 0);
        assert_eq!(count(conn, "calendar_events"), 0);
    };
    type Clear = fn(&Connection);
    let paths: [(&str, Clear); 4] = [
        ("untick, others still ticked", |c| {
            calendar::prune_unselected(c, &["another".to_string()]).unwrap()
        }),
        ("untick the last", |c| {
            calendar::clear_all_events(c).unwrap()
        }),
        ("gone from iCloud", |c| {
            calendar::prune_calendars_not_in(c, SOURCE, &[]).unwrap()
        }),
        ("removed", |c| calendar::remove_source(c, SOURCE).unwrap()),
    ];
    for (name, clear) in paths {
        link(&conn, &server).await;
        sync_home(&conn, &server).await.unwrap();
        assert_eq!(count(&conn, "icloud_calendar_objects"), 1, "{name}");
        assert!(has_copy(&conn, HOME_CAL).unwrap(), "{name}");
        clear(&conn);
        gone(&conn);
    }
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    server.take_log();
    calendar::prune_unselected(&conn, &["another".to_string()]).unwrap();
    sync_home(&conn, &server).await.unwrap();
    assert!(gets_and_multigets(&server.take_log()).contains("a.ics"));
    assert_eq!(titles(&conn), ["A"]);
}

/// Removing the Apple calendars of an address that is also a Google account leaves Google's.
#[tokio::test]
async fn removing_apples_calendars_leaves_googles_at_the_same_address() {
    let server = server();
    server.put("home", "a.ics", &event("a", "A", 2));
    let (_dir, conn) = store();
    let google = calendar::google_account_id(ID);
    calendar::upsert_source(&conn, &google, "google", Some(ID), ID).unwrap();
    calendar::register_calendars(
        &conn,
        &google,
        "google",
        &[RawCalendarInput {
            remote_id: "home".into(),
            name: "Home".into(),
            color: None,
            is_primary: true,
            facts: CalendarFacts::default(),
        }],
        true,
        |_| true,
    )
    .unwrap();
    conn.execute(
        "INSERT INTO calendar_events(id, calendar_id, summary, start, all_day, uid) \
         VALUES ('g1', ?1, 'Google one', ?2, 0, 'a')",
        params![format!("{google}:home"), "2026-12-01T10:00:00Z"],
    )
    .unwrap();
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    // A deletion in iCloud of a UID Google holds too leaves Google's row.
    server.delete("home", "a.ics");
    sync_home(&conn, &server).await.unwrap();
    assert_eq!(titles(&conn), ["Google one"]);
    server.put("home", "a.ics", &event("a", "A", 2));
    sync_home(&conn, &server).await.unwrap();
    icloud_accounts::settle_calendar_removed(&conn, ID).unwrap();
    assert_eq!(titles(&conn), ["Google one"]);
    assert_eq!(calendar::list_sources(&conn, None).unwrap().len(), 1);
}

/// The months past the live band come from the copy, and a calendar with no copy is never whole.
#[tokio::test]
async fn later_months_are_expanded_from_the_copy() {
    let server = server();
    server.put(
        "home",
        "w.ics",
        &file(&[vevent("w", "Weekly", &at(1), &["RRULE:FREQ=WEEKLY"])]),
    );
    let (_dir, conn) = store();
    let from = Utc::now() + Duration::days(900);
    let to = from + Duration::days(28);
    assert_eq!(
        events(&conn, HOME_CAL, &[], from, to, TZ).unwrap(),
        (Vec::new(), false)
    );
    link(&conn, &server).await;
    sync_home(&conn, &server).await.unwrap();
    server.take_log();
    let (found, complete) = events(&conn, HOME_CAL, &[], from, to, TZ).unwrap();
    assert!(complete);
    assert_eq!(found.len(), 4);
    assert!(server.take_log().is_empty(), "no download");
}

/// The re-mirror of a large calendar (the plan's measure: over a second on a developer's machine
/// would mean writing only the changed events). The bound here is loose: CI's machines are slow and
/// this is a debug build.
#[tokio::test]
async fn a_five_thousand_event_calendar_is_mirrored_again_in_good_time() {
    let server = server();
    let (_dir, conn) = store();
    link(&conn, &server).await;
    let cal = home_calendar(&conn);
    let tx = conn.unchecked_transaction().unwrap();
    for n in 0..5000i64 {
        let extra: &[&str] = if n % 50 == 0 {
            &["RRULE:FREQ=WEEKLY;COUNT=20"]
        } else {
            &[]
        };
        let text = file(&[vevent(
            &format!("u{n}"),
            &format!("Event {n}"),
            &at(n % 700 - 350),
            extra,
        )]);
        tx.execute(
            "INSERT INTO icloud_calendar_objects(calendar_id, href, etag, uid, data) \
             VALUES (?1, ?2, 'e', ?3, ?4)",
            params![
                HOME_CAL,
                format!("/1234/calendars/home/{n}.ics"),
                format!("u{n}"),
                calendar_history::pack(&text)
            ],
        )
        .unwrap();
    }
    tx.execute(
        "INSERT INTO icloud_calendar_state(calendar_id, objects, complete) VALUES (?1, 5000, 1)",
        params![HOME_CAL],
    )
    .unwrap();
    tx.commit().unwrap();
    let band = live(&conn);
    let (from, to) = calendar::feed_window(&band).unwrap();
    let mirror = || {
        let (found, complete) = events(&conn, HOME_CAL, &[], from, to, TZ).unwrap();
        assert!(complete);
        mirror_listing(
            &conn,
            &CalendarEditState::default(),
            &cal,
            &band,
            TZ,
            found,
            complete,
            Instant::now(),
        )
        .unwrap();
    };
    mirror();
    assert!(count(&conn, "calendar_events") >= 6000);
    let again = Instant::now();
    mirror();
    let took = again.elapsed();
    eprintln!("re-mirror of 5,000 iCloud objects: {took:?}");
    assert!(took < std::time::Duration::from_secs(60), "{took:?}");
}
