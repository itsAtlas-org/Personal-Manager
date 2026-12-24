// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! An Apple account's turn, whole, against the scripted server: the change check and both halves of a
//! full sync, with their bookkeeping.

use std::cell::Cell;
use std::collections::BTreeMap;
use std::time::Duration;

use rusqlite::Connection;

use super::*;
use crate::calendar_icloud::fake::{at, event, file, vevent, Server, SILENT};
use crate::calendar_icloud::{record_calendar_link, record_reconnect, settle_calendar_removed};

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const ID: &str = "ramit@example.org";
const SOURCE: &str = "icloudcal:ramit@example.org";
const TZ: chrono_tz::Tz = chrono_tz::Europe::London;

fn cal_id(name: &str) -> String {
    format!("{SOURCE}:{name}")
}

/// What you do while Apple is answering.
#[derive(Clone, Copy)]
enum Meanwhile {
    /// Open another vault.
    Switch,
    /// Untick this calendar, and tick it again.
    Retick(&'static str),
    /// Remove the account's calendars, and link them again.
    Relink,
}

/// Remove the account's calendars as the command does, and link them again.
fn relink(conn: &Connection) {
    let account = calendar_icloud::load_account(conn, SOURCE)
        .unwrap()
        .unwrap();
    let calendars = calendar::list_calendars(conn).unwrap();
    settle_calendar_removed(conn, ID).unwrap();
    let listing = Listing {
        calendars: Vec::new(),
        complete: false,
    };
    record_calendar_link(conn, ID, &account, &listing).unwrap();
    for calendar in &calendars {
        calendar::upsert_calendar(conn, calendar).unwrap();
    }
}

/// Untick a calendar as the command does, and tick it again.
fn retick(conn: &Connection, calendar: &str) {
    let id = cal_id(calendar);
    calendar::set_calendar_selected(conn, &id, false).unwrap();
    let ticked = calendar::selected_calendars(conn).unwrap();
    let ticked: Vec<String> = ticked.into_iter().map(|c| c.id).collect();
    calendar::prune_unselected(conn, &ticked).unwrap();
    calendar::set_calendar_selected(conn, &id, true).unwrap();
}

/// The store, and what happens after some more uses of it, if anything.
struct Vault<'a> {
    conn: &'a Connection,
    then: Cell<Option<(usize, Meanwhile)>>,
}

impl Db for Vault<'_> {
    fn with<R>(&self, f: impl FnOnce(&Connection) -> Result<R>) -> Result<R> {
        match self.then.get() {
            Some((0, Meanwhile::Switch)) => return Err(Error::Other("another vault".into())),
            Some((0, Meanwhile::Retick(calendar))) => {
                retick(self.conn, calendar);
                self.then.set(None);
            }
            Some((0, Meanwhile::Relink)) => {
                relink(self.conn);
                self.then.set(None);
            }
            Some((left, what)) => self.then.set(Some((left - 1, what))),
            None => {}
        }
        f(self.conn)
    }
}

struct Env {
    _dir: tempfile::TempDir,
    conn: Connection,
    server: Server,
    edit: CalendarEditState,
    /// Which vault is open.
    epoch: Cell<u64>,
}

impl Env {
    /// An account with these calendars linked, and nothing synced.
    async fn new(calendars: &[&str]) -> Env {
        let server = Server::default();
        for id in calendars {
            server.add_calendar(id, id, &["VEVENT"]);
        }
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
        let env = Env {
            _dir: dir,
            conn,
            server,
            edit: CalendarEditState::default(),
            epoch: Cell::new(1),
        };
        let (account, listing) = env.discover().await;
        record_calendar_link(&env.conn, ID, &account, &listing).unwrap();
        env.server.take_log();
        env
    }

    async fn discover(&self) -> (Account, Listing) {
        calendar_icloud::discover_calendars(&self.server.client(), ID)
            .await
            .unwrap()
    }

    fn account(&self) -> CalendarAccount {
        calendar::list_sources(&self.conn, Some(calendar_icloud::PROVIDER))
            .unwrap()
            .remove(0)
    }

    fn state(&self) -> String {
        self.account().state
    }

    fn band(&self) -> Band {
        Band::through_live(calendar::live_band(&self.conn).unwrap().to.unwrap())
    }

    fn vault(&self, then: Option<(usize, Meanwhile)>) -> Vault<'_> {
        Vault {
            conn: &self.conn,
            then: Cell::new(then),
        }
    }

    /// A change check, as the command runs one for the account.
    async fn check(&self) -> Checked {
        self.check_in(&self.vault(None)).await
    }

    async fn check_in(&self, db: &Vault<'_>) -> Checked {
        let ticked = calendar::selected_calendars(&self.conn).unwrap();
        let ticked: Vec<&Calendar> = ticked.iter().collect();
        check_account(
            db,
            &self.edit,
            self.epoch.get(),
            &self.account(),
            &ticked,
            || Ok(Some(self.server.client())),
            &self.band(),
            TZ,
        )
        .await
    }

    /// The account's part in a full sync: both halves, and the state the sync leaves it in.
    async fn full(&self) -> std::result::Result<Vec<Turned>, Fail> {
        self.full_in(&self.vault(None)).await
    }

    async fn full_in(&self, db: &Vault<'_>) -> std::result::Result<Vec<Turned>, Fail> {
        let account = self.account();
        let client = || Ok(Some(self.server.client()));
        let listed = list_for_sync(db, &self.edit, self.epoch.get(), &account, client).await;
        let (turn, listing) = listed.inspect_err(|e| self.note(is_signed_out(e), false))?;
        let ticked = calendar::selected_calendars(&self.conn).unwrap();
        let ticked: Vec<&Calendar> = ticked.iter().collect();
        let turned = turn
            .read(&ticked, listing.as_ref(), false, &self.band(), TZ)
            .await;
        let refused = |t: &Turned| t.ended.as_ref().is_err_and(is_signed_out);
        let whole = |t: &Turned| matches!(&t.ended, Ok(Some(o)) if o.all_read && o.complete);
        self.note(turned.iter().any(refused), turned.iter().all(whole));
        Ok(turned)
    }

    fn note(&self, signed_out: bool, whole: bool) {
        if signed_out {
            calendar::set_source_state(&self.conn, SOURCE, "unreachable").unwrap();
        } else if whole {
            calendar::set_source_synced(&self.conn, SOURCE).unwrap();
        }
    }

    /// Whether the change check may ask for `id` (an account or a calendar) in `secs` seconds.
    fn may_ask_in(&self, id: &str, secs: u64) -> bool {
        let then = Instant::now() + Duration::from_secs(secs);
        watch(&self.edit, |w| w.may_ask(id, then))
    }

    /// Whether `id` waits `secs` seconds from about now.
    fn waits(&self, id: &str, secs: u64) -> bool {
        !self.may_ask_in(id, secs - 5) && self.may_ask_in(id, secs)
    }

    fn wait_out(&self) {
        watch(&self.edit, Watch::wait_out);
    }

    /// The mirrored titles of one calendar, soonest first.
    fn titles(&self, calendar: &str) -> Vec<String> {
        self.conn
            .prepare(
                "SELECT summary FROM calendar_events WHERE calendar_id = ?1 ORDER BY start, summary",
            )
            .unwrap()
            .query_map([cal_id(calendar)], |r| r.get(0))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap()
    }

    /// The requests since the last look: how many, and whether one was for `path`.
    fn asked(&self) -> Vec<String> {
        self.server
            .take_log()
            .into_iter()
            .map(|(_, path, _)| path)
            .collect()
    }
}

/// The full sync leaves the versions it applied noted, so the check after it is one request, and reads
/// only the calendar that moved.
#[tokio::test]
async fn a_check_is_one_request_and_reads_only_what_moved() {
    let env = Env::new(&["home", "work"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    env.server.put("work", "b.ics", &event("b", "B", 3));
    let turned = env.full().await.unwrap();
    assert!(turned.iter().all(|t| t.wrote));
    env.asked();
    let checked = env.check().await;
    assert_eq!(
        checked,
        Checked {
            asked: true,
            wrote: vec![],
            whole: true
        }
    );
    assert_eq!(env.asked().len(), 1);

    env.server.put("work", "b.ics", &event("b", "B moved", 4));
    assert_eq!(env.check().await.wrote, [cal_id("work")]);
    assert!(!env.asked().iter().any(|p| p.contains("/home/")));
    assert_eq!(env.titles("work"), ["B moved"]);
    env.check().await;
    assert_eq!(env.asked().len(), 1);

    // Ticked again after its copy was dropped, it is read whatever was seen before.
    retick(&env.conn, "work");
    assert_eq!(env.check().await.wrote, [cal_id("work")]);
    assert_eq!(env.titles("work"), ["B moved"]);
}

/// Apple gives the list and refuses the reads: the account's wait grows all the same, holds the full
/// sync too, and is over once a turn gets through.
#[tokio::test]
async fn a_throttle_after_a_good_list_makes_the_wait_grow() {
    let env = Env::new(&["home", "work"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    env.server.put("work", "b.ics", &event("b", "B", 3));
    env.server.knob(|k| k.multigets = Some(0));
    for wait in [30, 60, 120, 240] {
        assert!(!env.check().await.whole);
        assert!(env.waits(ID, wait), "{wait}");
        // The turn ended there: the second calendar wasn't asked for.
        assert!(!env.asked().iter().any(|p| p.contains("/work/")));

        // Until then nobody asks, the full sync neither.
        assert!(!env.check().await.asked);
        match env.full().await {
            Err(Fail::Dav(DavError::Busy(_))) => {}
            _ => panic!("the full sync keeps to the wait"),
        }
        assert!(env.asked().is_empty());
        env.wait_out();
    }
    env.server.knob(|k| k.multigets = None);
    assert!(env.check().await.whole);
    assert!(env.may_ask_in(ID, 0));
    assert_eq!(
        (env.titles("home"), env.titles("work")),
        (vec!["A".into()], vec!["B".into()])
    );
    // The count began again.
    env.server.knob(|k| k.down = Some(429));
    env.check().await;
    assert!(env.waits(ID, 30));
    // And the password being taken again ends the wait there and then.
    icloud_answers_again(&env.edit, SOURCE);
    assert!(env.may_ask_in(ID, 0));
}

/// A calendar that always fails waits by itself, longer each time; the ones after it are read, and
/// neither the account nor the full sync is held back.
#[tokio::test]
async fn a_failing_calendar_waits_alone_and_the_next_one_is_read() {
    for status in [500, 404] {
        let env = Env::new(&["bad", "good"]).await;
        env.server.put("bad", "a.ics", &event("a", "A", 2));
        env.server.put("good", "b.ics", &event("b", "B", 3));
        env.server.knob(|k| {
            k.failing.insert("bad".into(), status);
        });
        for wait in [30, 60, 120] {
            let checked = env.check().await;
            assert!(checked.asked && !checked.whole);
            assert_eq!(env.titles("good"), ["B"]);
            assert!(env.waits(&cal_id("bad"), wait) && env.may_ask_in(ID, 0));
            env.asked();
            env.check().await;
            assert_eq!(env.asked().len(), 1, "the list, and not the calendar");
            env.wait_out();
        }
        let turned = env.full().await.unwrap();
        assert!(turned[0].ended.is_err() && turned[1].ended.is_ok());
        env.server.knob(|k| k.failing.clear());
        env.full().await.unwrap();
        assert_eq!(env.titles("bad"), ["A"]);
        assert!(env.may_ask_in(&cal_id("bad"), 0));
    }
}

/// Apple is busy for the one file a calendar has, and there is nothing else in it to ask for. That
/// can't be told from a throttle there, so the calendar waits alone and the next one is asked, whose
/// own answer says which it was.
#[tokio::test]
async fn a_calendar_whose_only_file_is_refused_holds_up_no_other() {
    let env = Env::new(&["bad", "good"]).await;
    env.server.put("bad", "a.ics", &event("a", "A", 2));
    env.server.put("good", "b.ics", &event("b", "B", 3));
    env.server.knob(|k| {
        k.broken.insert("a.ics".into(), 503);
    });
    env.check().await;
    assert_eq!(env.titles("good"), ["B"]);
    assert!(env.waits(&cal_id("bad"), 30) && env.may_ask_in(ID, 0));

    env.server.put("good", "b.ics", &event("b", "B later", 4));
    env.wait_out();
    env.server.knob(|k| k.multigets = Some(1));
    env.check().await;
    assert_eq!(env.titles("good"), ["B"]);
    assert!(env.waits(ID, 30), "a real throttle is the account's");
}

/// The calendars moved: the check that meets the old home's answer finds the new one, saves it and
/// goes on from the copy's token.
#[tokio::test]
async fn the_check_finds_a_home_that_moved() {
    for old in [301, 403, 404, 410] {
        let env = Env::new(&["home"]).await;
        env.server.put("home", "a.ics", &event("a", "A", 2));
        env.server.put("home", "b.ics", &event("b", "B", 3));
        env.full().await.unwrap();
        env.server.knob(|k| k.moved = Some(old));
        env.server.put("home", "a.ics", &event("a", "A later", 5));
        let checked = env.check().await;
        assert!(checked.whole, "{old}");
        assert_eq!(env.titles("home"), ["B", "A later"], "{old}");
        let account = calendar_icloud::load_account(&env.conn, SOURCE).unwrap();
        assert!(account.unwrap().home.contains("//p09-"));
        assert!(env.may_ask_in(ID, 0));
        env.asked();
        env.check().await;
        assert_eq!(env.asked().len(), 1);
    }
}

/// An old home that gives no answer at all is looked past after a few times, while the way in answers.
#[tokio::test]
async fn a_home_gone_silent_is_looked_past_after_a_few_checks() {
    let env = Env::new(&["home"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    env.server.knob(|k| k.moved = Some(SILENT));
    for _ in 0..3 {
        assert!(env.check().await.wrote.is_empty());
        assert_eq!(env.asked().len(), 1, "no connection isn't chased");
    }
    assert_eq!(env.check().await.wrote, [cal_id("home")]);
    assert_eq!(env.titles("home"), ["A"]);
}

/// The old home refuses even the new password. A reconnect keeps the home Apple named when it was
/// checked, so it holds.
#[tokio::test]
async fn a_reconnect_takes_the_home_apple_names_now() {
    let env = Env::new(&["home"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    env.server.knob(|k| k.moved = Some(401));
    env.check().await;
    assert_eq!(env.state(), "unreachable");
    // Signed out, the check asks for nothing.
    env.asked();
    assert!(!env.check().await.asked && env.asked().is_empty());

    let found = env.discover().await;
    assert!(record_reconnect(&env.conn, ID, Some(&found)).unwrap());
    icloud_answers_again(&env.edit, SOURCE);
    assert_eq!(env.state(), "ok");
    env.full().await.unwrap();
    assert_eq!(env.titles("home"), ["A"]);
    assert_eq!(env.state(), "ok");

    // Removed while Apple answered, the calendars don't come back with it.
    settle_calendar_removed(&env.conn, ID).unwrap();
    assert!(!record_reconnect(&env.conn, ID, Some(&found)).unwrap());
    assert!(calendar::list_calendars(&env.conn).unwrap().is_empty());
}

/// Only having no password, or Apple refusing it, asks for a reconnect. A keychain that wouldn't answer
/// is a failure like another: tried again later, and by the full sync whenever it runs.
#[tokio::test]
async fn a_keychain_error_is_not_a_refusal() {
    let env = Env::new(&["home"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    let ticked = calendar::selected_calendars(&env.conn).unwrap();
    let ticked: Vec<&Calendar> = ticked.iter().collect();
    let (db, band) = (env.vault(None), env.band());
    let check = |client: Result<Option<Client<crate::dav::client::fake::ScriptedHops>>>| {
        let (env, ticked, db, band) = (&env, &ticked, &db, &band);
        async move {
            let account = env.account();
            check_account(db, &env.edit, 1, &account, ticked, || client, band, TZ).await
        }
    };
    let locked = || Err(Error::Other("the keychain is locked".into()));
    assert!(!check(locked()).await.whole);
    assert_eq!(env.state(), "ok");
    assert!(env.waits(ID, 30));
    let account = env.account();
    let listed: Listed<'_, _, crate::dav::client::fake::ScriptedHops> =
        list_for_sync(&db, &env.edit, 1, &account, locked).await;
    assert!(listed.is_err_and(|e| !is_signed_out(&e)));
    assert!(env.asked().is_empty());
    env.full().await.unwrap();
    assert_eq!(env.titles("home"), ["A"]);

    env.wait_out();
    check(Ok(None)).await;
    assert_eq!(env.state(), "unreachable");
}

/// The vault is switched at any moment of a check: nothing more is written, nothing is noted as
/// applied that isn't, and back in the vault the next check has it all.
#[tokio::test]
async fn a_vault_switched_at_any_moment_leaves_nothing_half_told() {
    for after in 0..12 {
        let env = Env::new(&["home", "work"]).await;
        env.server.put("home", "a.ics", &event("a", "A", 2));
        env.server.put("home", "b.ics", &event("b", "B", 3));
        env.server.put("work", "c.ics", &event("c", "C", 4));
        env.full().await.unwrap();
        env.server.put("home", "a.ics", &event("a", "A later", 5));
        env.server.delete("home", "b.ics");
        env.server.put("work", "c.ics", &event("c", "C later", 6));
        env.check_in(&env.vault(Some((after, Meanwhile::Switch))))
            .await;
        assert_eq!(env.state(), "ok", "{after}");
        env.wait_out();
        env.check().await;
        assert_eq!(env.titles("home"), ["A later"], "{after}");
        assert_eq!(env.titles("work"), ["C later"], "{after}");
    }
}

/// Unticked and ticked again, or removed and linked again, at any moment of a turn: what the pass worked
/// out from the dropped copy is stored nowhere, and the next sync has the whole calendar.
#[tokio::test]
async fn a_calendar_ticked_or_linked_again_at_any_moment_comes_back_whole() {
    let moments = (0..12).flat_map(|n| [(n, Meanwhile::Retick("home")), (n, Meanwhile::Relink)]);
    for (after, what) in moments {
        let env = Env::new(&["home"]).await;
        for n in 0..5 {
            let text = event(&format!("u{n}"), &format!("E{n}"), n + 1);
            env.server.put("home", &format!("{n}.ics"), &text);
        }
        env.full().await.unwrap();
        env.server.put("home", "0.ics", &event("u0", "E0 later", 9));
        env.check_in(&env.vault(Some((after, what)))).await;
        env.check().await;
        assert_eq!(
            env.titles("home"),
            ["E1", "E2", "E3", "E4", "E0 later"],
            "{after}"
        );
    }
}

/// What was applied in one vault says nothing about another's copy.
#[tokio::test]
async fn another_vault_reads_its_own_copy() {
    let env = Env::new(&["home"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    env.full().await.unwrap();
    assert!(env.check().await.wrote.is_empty());
    env.epoch.set(2);
    assert_eq!(env.check().await.wrote, [cal_id("home")]);
    assert!(env.check().await.wrote.is_empty());
}

/// Unlinked, or its calendars removed, after the list and before a calendar is read: nothing is wrong,
/// so nothing is reported.
#[tokio::test]
async fn calendars_removed_mid_sync_are_left_alone_without_a_failure() {
    let env = Env::new(&["home", "work"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    let account = env.account();
    let ticked = calendar::selected_calendars(&env.conn).unwrap();
    let ticked: Vec<&Calendar> = ticked.iter().collect();
    let db = env.vault(None);
    let client = || Ok(Some(env.server.client()));
    let listed = list_for_sync(&db, &env.edit, env.epoch.get(), &account, client).await;
    let (turn, listing) = listed.map_err(|_| ()).expect("listed");
    settle_calendar_removed(&env.conn, ID).unwrap();
    let turned = turn
        .read(&ticked, listing.as_ref(), false, &env.band(), TZ)
        .await;
    assert_eq!(turned.len(), 2);
    for one in turned {
        assert!(!one.wrote);
        assert!(
            matches!(one.ended, Ok(None)),
            "{:?}",
            one.ended.err().map(Error::from)
        );
    }
}

/// A list that fails in a way of its own leaves the calendars PM knows to be read; an account that
/// can't be reached isn't asked for each of them.
#[tokio::test]
async fn a_full_sync_goes_on_without_the_list() {
    let env = Env::new(&["home", "work"]).await;
    env.server.put("home", "a.ics", &event("a", "A", 2));
    env.server.knob(|k| k.no_home = Some(500));
    let turned = env.full().await.unwrap();
    assert_eq!(turned.len(), 2);
    assert_eq!(env.titles("home"), ["A"]);
    assert!(
        !env.may_ask_in(ID, 0),
        "the check waits before the next list"
    );

    env.server.knob(|k| k.down = Some(SILENT));
    env.asked();
    assert!(matches!(
        env.full().await,
        Err(Fail::Dav(DavError::Offline))
    ));
    assert_eq!(env.asked().len(), 1);
}

/// A first sync cut off part-way shows what it has read, and the check goes on from there.
#[tokio::test]
async fn a_pass_cut_off_part_way_shows_what_it_read() {
    let env = Env::new(&["home"]).await;
    for n in 0..230 {
        let name = format!("{n:03}.ics");
        let text = event(&format!("u{n}"), &format!("E{n}"), i64::from(n));
        env.server.put("home", &name, &text);
    }
    env.server.knob(|k| k.multigets = Some(4));
    let checked = env.check().await;
    assert_eq!(checked.wrote, [cal_id("home")]);
    assert!(!checked.whole);
    assert_eq!(env.titles("home").len(), 200);
    env.server.knob(|k| k.multigets = None);
    env.wait_out();
    assert!(env.check().await.whole);
    assert_eq!(env.titles("home").len(), 230);

    // Ticked again, and cut off again, at a version the check has already seen applied: the next check
    // still goes on, rather than leaving the calendar part-filled until a full sync.
    retick(&env.conn, "home");
    env.server.knob(|k| k.multigets = Some(4));
    env.check().await;
    assert_eq!(env.titles("home").len(), 200);
    env.server.knob(|k| k.multigets = None);
    env.wait_out();
    env.check().await;
    assert_eq!(env.titles("home").len(), 230);
}

/// One event kept in two calendars is in both, and leaves only the one it is deleted from.
#[tokio::test]
async fn one_event_in_two_calendars_is_each_ones_own() {
    let env = Env::new(&["home", "work"]).await;
    for cal in ["home", "work"] {
        env.server.put(cal, "a.ics", &event("a", "A", 2));
    }
    env.full().await.unwrap();
    env.server.delete("home", "a.ics");
    env.check().await;
    assert!(env.titles("home").is_empty());
    assert_eq!(env.titles("work"), ["A"]);
}

// --- random trouble ------------------------------------------------------------------------------------------

/// xorshift: a seed always tells the same story.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) % n as u64) as usize
    }
}

const CALS: [&str; 2] = ["home", "work"];
const EVENTS: usize = 5;

/// What Apple really holds in a random story: each event's version (`None`: not there) and the name of
/// its file.
#[derive(Default)]
struct Real {
    version: [[Option<usize>; EVENTS]; 2],
    /// The version its file came with.
    since: [[usize; EVENTS]; 2],
    named: [[usize; EVENTS]; 2],
    next: usize,
}

impl Real {
    fn title(&self, c: usize, i: usize) -> Option<String> {
        self.version[c][i].map(|v| format!("E{i} v{v}"))
    }

    /// The last event repeats three times.
    fn rows(i: usize) -> usize {
        if i + 1 == EVENTS {
            3
        } else {
            1
        }
    }

    fn file(&self, c: usize, i: usize) -> String {
        format!("e{i}-{}.ics", self.named[c][i])
    }

    fn put(&mut self, server: &Server, c: usize, i: usize) {
        self.next += 1;
        if self.version[c][i].replace(self.next).is_none() {
            self.since[c][i] = self.next;
        }
        let repeats: &[&str] = if Self::rows(i) > 1 {
            &["RRULE:FREQ=WEEKLY;COUNT=3"]
        } else {
            &[]
        };
        // Every version is on another day, some long past.
        let day = (self.next * 37 % 700) as i64 - 350;
        let title = self.title(c, i).unwrap();
        let text = file(&[vevent(&format!("uid-{i}"), &title, &at(day), repeats)]);
        server.put(CALS[c], &self.file(c, i), &text);
    }

    fn delete(&mut self, server: &Server, c: usize, i: usize) {
        self.version[c][i] = None;
        server.delete(CALS[c], &self.file(c, i));
    }
}

/// How many rows the mirror has of each title in one calendar.
fn shown(env: &Env, c: usize) -> BTreeMap<String, usize> {
    let mut rows = BTreeMap::new();
    for title in env.titles(CALS[c]) {
        *rows.entry(title).or_default() += 1;
    }
    rows
}

/// Events come, change, go and move to other files while iCloud won't give this file or that calendar,
/// cuts its lists short, refuses tokens, throttles, refuses the password or moves the calendars, and
/// you untick and tick, unlink and link, or switch vaults, in the middle of it. All along no event goes
/// from PM that is still in iCloud, in the same file, unless its calendar was unticked or removed; and
/// once Apple is well PM agrees with it, and a check is one request.
async fn a_random_story(seed: u64) {
    let mut r = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let env = Env::new(&CALS).await;
    let mut real = Real::default();
    for c in 0..2 {
        for i in 0..EVENTS {
            real.put(&env.server, c, i);
        }
    }
    // The events PM shows some version of that have been there, in one file, since it did.
    let mut steady = [[false; EVENTS]; 2];
    for _ in 0..40 {
        let (c, i) = (r.below(2), r.below(EVENTS));
        // Nothing at all is answered only for a while: the rest of the trouble is worth more.
        if r.below(3) > 0 {
            env.server.knob(|k| k.down = None);
        }
        match r.below(16) {
            0..=3 => real.put(&env.server, c, i),
            4 if real.version[c][i].is_some() => {
                real.delete(&env.server, c, i);
                steady[c][i] = false;
            }
            5 if real.version[c][i].is_some() => {
                real.delete(&env.server, c, i);
                real.named[c][i] += 1;
                real.put(&env.server, c, i);
                steady[c][i] = false;
            }
            6 | 7 => {
                let status = [500, 503, 504, SILENT][r.below(4)];
                let name = real.file(c, i);
                env.server.knob(|k| {
                    k.broken.insert(name, status);
                });
            }
            8 => env.server.knob(|k| k.broken.clear()),
            9 => {
                let status = [500, 503, 404, SILENT][r.below(4)];
                env.server.knob(|k| {
                    k.failing.insert(CALS[c].into(), status);
                });
            }
            10 => env.server.knob(|k| k.failing.clear()),
            11 => env.server.knob(|k| k.refuse_token = true),
            12 => env.server.knob(|k| k.page = [None, Some(2)][c]),
            13 => env.server.knob(|k| {
                k.down = Some([503, 429, 401, SILENT, 500][i]);
            }),
            14 => env.server.knob(|k| {
                k.no_lists = [None, Some(403)][c];
                k.moved = k.moved.or([None, Some(404), Some(301)][i % 3]);
            }),
            _ => env.server.knob(|k| k.multigets = [None, Some(i)][c]),
        }
        for _ in 0..1 + r.below(5) {
            if r.below(3) > 0 {
                env.wait_out();
            }
            let what = match r.below(16) {
                0..=2 => Some(Meanwhile::Switch),
                3 | 4 => Some(Meanwhile::Retick(CALS[c])),
                5 => Some(Meanwhile::Relink),
                _ => None,
            };
            let vault = env.vault(what.map(|w| (r.below(14), w)));
            if r.below(3) == 0 {
                let _ = env.full_in(&vault).await;
            } else {
                env.check_in(&vault).await;
            }
            match what {
                Some(Meanwhile::Retick(_)) if vault.then.get().is_none() => {
                    steady[c] = [false; EVENTS];
                }
                Some(Meanwhile::Relink) if vault.then.get().is_none() => {
                    steady = [[false; EVENTS]; 2];
                }
                _ => {}
            }
            for (c, held) in steady.iter_mut().enumerate() {
                let shown = shown(&env, c);
                for (i, held) in held.iter_mut().enumerate() {
                    let of_event = format!("E{i} v");
                    let versions = shown.keys().filter_map(|t| t.strip_prefix(&of_event));
                    let latest = versions.filter_map(|v| v.parse::<usize>().ok()).max();
                    assert!(
                        latest.is_some() || !*held,
                        "seed {seed}: event {i} went from {} and is still in iCloud",
                        CALS[c]
                    );
                    *held = real.version[c][i].is_some() && latest >= Some(real.since[c][i]);
                }
            }
        }
    }

    env.server.knob(|k| {
        let moved = k.moved;
        *k = Default::default();
        k.moved = moved;
    });
    // A week on, when what PM gave up on is asked for again.
    env.conn
        .execute("UPDATE icloud_calendar_state SET full_at = NULL", [])
        .unwrap();
    env.wait_out();
    let turned = env.full().await.unwrap();
    assert_eq!(env.state(), "ok", "seed {seed}");
    for t in &turned {
        assert!(
            matches!(&t.ended, Ok(Some(o)) if o.all_read && o.complete),
            "seed {seed}"
        );
    }
    for (c, name) in CALS.iter().enumerate() {
        let want: BTreeMap<String, usize> = (0..EVENTS)
            .filter_map(|i| Some((real.title(c, i)?, Real::rows(i))))
            .collect();
        assert_eq!(shown(&env, c), want, "seed {seed}: {name}");
    }
    env.asked();
    assert!(env.check().await.wrote.is_empty(), "seed {seed}");
    assert_eq!(env.asked().len(), 1, "seed {seed}: quiet");
}

/// A few seconds' worth; six hundred seeds were run when this was written.
#[tokio::test]
async fn whatever_goes_wrong_pm_ends_up_agreeing_with_icloud() {
    for seed in 1..=12 {
        a_random_story(seed).await;
    }
}
