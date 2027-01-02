// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The sync's tests, on a scripted Google and a throwaway store. Every person is invented
//! (example.com addresses, made-up names). A scripted request must match its step's verb, path and
//! query, so these also pin what PM asks Google for.

use chrono::{DateTime, Duration, Utc};
use rusqlite::params;
use serde_json::{json, Value};

use super::fake::{error_body, Answer, Script, Step};
use super::pass::{run_pass, Ctl, End, Stop};
use super::status;
use super::test_support::{
    changed, contact, deleted, groups_page, in_groups, linked_store, page, system_group,
    user_group, TestStore, ACCOUNT, ACCT,
};
use super::{cursor, due_accounts, groups, matching, run_turn, AccountRun, Due, Trigger};
use crate::contacts_accounts::{self, Acct, SyncMode};
use crate::people::{self, PersonDraft};

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-11-27T10:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
}

fn ctl(force_full: bool) -> Ctl {
    Ctl {
        now: now(),
        force_full,
        full_blocked: false,
        scope: None,
        held: Vec::new(),
    }
}

pub(super) struct Env {
    _dir: tempfile::TempDir,
    pub(super) store: TestStore,
}

pub(super) fn env() -> Env {
    let (dir, conn) = linked_store();
    Env {
        _dir: dir,
        store: TestStore::new(conn),
    }
}

impl Env {
    fn n(&self, sql: &str) -> i64 {
        self.store
            .read(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    fn text(&self, sql: &str) -> String {
        self.store
            .read(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    pub(super) fn id_of(&self, resource: &str) -> i64 {
        self.store.read(|c| {
            c.query_row(
                "SELECT person_id FROM person_sources WHERE external_id = ?1",
                params![resource],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    fn state_of(&self, resource: &str) -> String {
        self.store.read(|c| {
            c.query_row(
                "SELECT state FROM person_sources WHERE external_id = ?1",
                params![resource],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    async fn pass(&self, script: &Script) -> End {
        run_pass(&self.store, script, ACCOUNT, &ctl(false)).await
    }
}

/// The first full sync: no groups, `contacts` in one page, the token `s0`.
pub(super) async fn seed(env: &Env, contacts: Vec<Value>) {
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(contacts, None, Some("s0")))),
    ]);
    let end = env.pass(&script).await;
    assert!(end.stop.is_none());
    script.finished();
}

/// An incremental pass over `changes`, from the token `s0` to `s0`.
pub(super) async fn incremental(env: &Env, changes: Vec<Value>) -> End {
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Json(page(changes, None, Some("s0")))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    end
}

fn alex() -> Value {
    contact(1, "Alex", "Example", "alex@example.com")
}

fn bo() -> Value {
    contact(2, "Bo", "Sample", "bo@example.com")
}

// --- full sync, then incremental -------------------------------------------------------------------------

#[tokio::test]
async fn a_full_sync_then_an_incremental_one() {
    let env = env();
    let first = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex()], Some("p2"), None))),
        Step::full(Answer::Json(page(vec![bo()], None, Some("s1")))).then_page("p2"),
    ]);
    let end = env.pass(&first).await;
    first.finished();
    assert!(end.stop.is_none() && end.report.full && end.report.changed);
    assert_eq!(end.report.created, 2);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'linked'"),
        2
    );
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert_eq!(cur.token.as_deref(), Some("s1"));
    assert!(cur.full_at.is_some());
    // Nothing PM learned from Google is waiting to be sent.
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        0
    );

    let second = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt1")))),
        Step::since(
            "s1",
            Answer::Json(page(
                vec![
                    changed(alex(), 2, |p| p["names"][0]["givenName"] = json!("Alexa")),
                    contact(3, "Cy", "Test", "cy@example.com"),
                    deleted(2),
                ],
                None,
                Some("s2"),
            )),
        ),
    ]);
    let end = env.pass(&second).await;
    second.finished();
    assert!(end.stop.is_none() && !end.report.full);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    assert_eq!(
        env.text("SELECT display_name FROM people WHERE id = 1"),
        "Alexa Example"
    );
    assert_eq!(env.state_of("people/c2"), "gone");
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert_eq!(cur.token.as_deref(), Some("s2"));
    assert_eq!(cur.groups_token.as_deref(), Some("gt1"));
    // A full sync's time is only moved by a full sync.
    assert!(cur.full_at.is_some());
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        0,
        "the sync's own apply path never marks a person for sending"
    );
}

#[tokio::test]
async fn a_truncated_listing_stores_no_token_and_deletes_nothing() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    // A full listing whose second page never arrives: the first page lists only Alex.
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Status(410, json!({}))),
        Step::full(Answer::Json(page(vec![alex()], Some("p2"), None))),
        Step::full(Answer::Offline).then_page("p2"),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert_eq!(end.stop, Some(Stop::Offline));
    assert_eq!(
        env.state_of("people/c2"),
        "linked",
        "absence implies nothing"
    );
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    // The token is still the old one: nothing was stored past the pages that arrived.
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert_eq!(cur.token.as_deref(), Some("s0"));
}

/// Make every link read as last written `minutes` ago (`synced_at` is when PM last wrote it or Google
/// last changed it).
fn age_links(env: &Env, minutes: i64) {
    let at = (Utc::now() - Duration::minutes(minutes)).to_rfc3339();
    env.store.read(|c| {
        c.execute("UPDATE person_sources SET synced_at = ?1", params![at])
            .unwrap()
    });
}

/// A full listing that lacks Bo, run on links last written `minutes` ago: what becomes of Bo's.
async fn bo_after_a_full_listing_without_him(minutes: i64) -> String {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    age_links(&env, minutes);
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex()], None, Some("s5")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl(true)).await;
    script.finished();
    assert!(end.stop.is_none() && end.report.full);
    env.state_of("people/c2")
}

/// Google's feed lags a write by minutes (spec 7.5), so a link PM wrote or made within the last half
/// hour is not read as deleted by a listing that lacks it; one older is.
#[tokio::test]
async fn a_full_listing_does_not_mark_a_fresh_link_gone() {
    assert_eq!(bo_after_a_full_listing_without_him(0).await, "linked");
    assert_eq!(bo_after_a_full_listing_without_him(29).await, "linked");
    assert_eq!(bo_after_a_full_listing_without_him(31).await, "gone");
}

#[tokio::test]
async fn a_complete_full_listing_marks_an_absent_contact_gone() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    // Bo was last written an hour ago: well past the lag a listing can have.
    age_links(&env, 60);
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex()], None, Some("s5")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl(true)).await;
    script.finished();
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(env.state_of("people/c2"), "gone");
    assert_eq!(env.state_of("people/c1"), "linked");
    // A Google delete never deletes the person.
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(
        env.store.read(|c| status::changes(c, None).unwrap().len()),
        1
    );
}

#[tokio::test]
async fn a_410_runs_a_diffing_full_sync_that_creates_no_people() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Status(410, json!({}))),
        Step::full(Answer::Json(page(vec![alex(), bo()], None, Some("s9")))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(end.report.created, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 2);
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert_eq!(cur.token.as_deref(), Some("s9"));
}

#[tokio::test]
async fn the_expired_token_reason_is_matched_as_well_as_the_status() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since(
            "s0",
            Answer::Status(
                400,
                error_body(400, "FAILED_PRECONDITION", "EXPIRED_SYNC_TOKEN"),
            ),
        ),
        Step::full(Answer::Json(page(vec![alex()], None, Some("s9")))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

// --- links kept across Stop syncing and Copy once -----------------------------------------------------------

fn stop_syncing(env: &Env) {
    env.store.read(|c| {
        contacts_accounts::remove_source(c, ACCT).unwrap();
        contacts_accounts::settle_after_sign_out(c, ACCT, None).unwrap();
    });
}

fn link_again(env: &Env, mode: SyncMode) {
    env.store.read(|c| {
        contacts_accounts::upsert_source(c, ACCT).unwrap();
        contacts_accounts::set_sync_mode(c, ACCT, Some(mode)).unwrap();
    });
}

#[tokio::test]
async fn a_re_link_after_stop_syncing_creates_no_people_and_keeps_tombstones() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    // Bo is deleted in PM for good: their link becomes a tombstone of ids.
    let bo_id = env.id_of("people/c2");
    env.store.read(|c| {
        people::trash_people(c, &[bo_id], &[]).unwrap();
        people::delete_people_now(c, &[bo_id]).unwrap();
    });
    assert_eq!(env.state_of("people/c2"), "ignored");

    stop_syncing(&env);
    assert!(env
        .store
        .read(|c| due_accounts(c, None).unwrap())
        .is_empty());
    link_again(&env, SyncMode::Live);

    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex(), bo()], None, Some("s1")))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(end.report.created, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1, "Bo stays deleted");
    assert_eq!(
        env.state_of("people/c2"),
        "ignored",
        "the tombstone is kept"
    );
}

#[tokio::test]
async fn copy_once_then_keep_in_sync_creates_no_people() {
    let env = env();
    env.store.read(|c| {
        contacts_accounts::set_sync_mode(c, ACCT, Some(SyncMode::Once)).unwrap();
    });
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex(), bo()], None, Some("s0")))),
    ]);
    let mut run = AccountRun::default();
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Once,
    };
    let end = run_turn(&env.store, &script, &due, &mut run, now(), false).await;
    script.finished();
    assert!(end.report.full && end.report.created == 2);
    // The copy is done: the sign-in is forgotten, the links stay.
    stop_syncing(&env);
    link_again(&env, SyncMode::Live);
    let again = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex(), bo()], None, Some("s1")))),
    ]);
    let end = env.pass(&again).await;
    again.finished();
    assert_eq!(end.report.created, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
}

#[tokio::test]
async fn forgetting_links_stops_the_account_so_nothing_is_reimported() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    // What Forget does: stop syncing, then delete the account's links.
    stop_syncing(&env);
    env.store
        .read(|c| people::sources::forget_account_links(c, ACCOUNT).unwrap());
    // The scheduler has no account to read, so it asks Google nothing.
    assert!(env
        .store
        .read(|c| due_accounts(c, None).unwrap())
        .is_empty());
    // A pass already in flight stops at its next write, before it brings anybody in.
    let script = Script::new(vec![Step::groups(Answer::Json(groups_page(vec![], None)))]);
    let end = env.pass(&script).await;
    assert_eq!(end.stop, Some(Stop::Stopped));
    assert_eq!(end.report.created, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 0);
}

#[tokio::test]
async fn a_tombstone_is_found_by_its_source_id_after_a_change_of_resource_name() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    let bo_id = env.id_of("people/c2");
    env.store.read(|c| {
        people::trash_people(c, &[bo_id], &[]).unwrap();
        people::delete_people_now(c, &[bo_id]).unwrap();
    });
    // Google gives the same contact (CONTACT id 2) another resource name: still the tombstone.
    let moved = json!({
        "resourceName": "people/c777",
        "metadata": { "sources": [{ "type": "CONTACT", "id": "2", "etag": "x" }] },
        "names": [{ "givenName": "Bo", "familyName": "Sample" }]
    });
    let end = incremental(&env, vec![moved]).await;
    assert_eq!(end.report.created, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

// --- a Google delete never deletes a person ---------------------------------------------------------------------

#[tokio::test]
async fn a_google_delete_never_deletes_a_person() {
    let env = env();
    seed(&env, vec![alex()]).await;
    incremental(&env, vec![deleted(1)]).await;
    assert_eq!(env.state_of("people/c1"), "gone");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(
        env.text("SELECT display_name FROM people"),
        "Alex Example",
        "PM keeps the record"
    );
    let items = env.store.read(|c| status::changes(c, None).unwrap());
    assert!(matches!(items[0], status::ChangeItem::Deleted { .. }));
}

#[tokio::test]
async fn a_deleted_entry_for_an_unknown_contact_creates_nobody() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let end = incremental(&env, vec![deleted(99)]).await;
    assert!(end.stop.is_none() && !end.report.changed);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 1);
}

#[tokio::test]
async fn the_echo_of_our_own_delete_leaves_the_tombstone_alone() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    // PM deleted Bo with the Google tick and Google confirmed: a stripped tombstone.
    let bo_id = env.id_of("people/c2");
    env.store.read(|c| {
        people::trash_people(c, &[bo_id], &[]).unwrap();
        people::delete_people_now(c, &[bo_id]).unwrap();
    });
    let before = env.text("SELECT snapshot FROM person_sources WHERE external_id = 'people/c2'");
    // The deletion comes back in the feed, and so does a late copy of the contact.
    let end = incremental(&env, vec![deleted(2), bo()]).await;
    assert!(end.stop.is_none());
    assert_eq!(env.state_of("people/c2"), "ignored");
    assert_eq!(
        env.text("SELECT snapshot FROM person_sources WHERE external_id = 'people/c2'"),
        before
    );
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

#[tokio::test]
async fn a_reappeared_gone_contact_returns_to_linked() {
    let env = env();
    seed(&env, vec![alex(), bo()]).await;
    incremental(&env, vec![deleted(2)]).await;
    assert_eq!(env.state_of("people/c2"), "gone");
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'gone' AND dirty_at IS NOT NULL"),
        0
    );
    // Undeleted in Google under the same resource name, with a new email.
    let back = changed(bo(), 2, |p| {
        p["emailAddresses"] = json!([{ "value": "bo.new@example.com", "type": "home" }]);
    });
    let end = incremental(&env, vec![back]).await;
    assert!(end.stop.is_none());
    assert_eq!(env.state_of("people/c2"), "linked");
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE external_id = 'people/c2' AND dirty_at IS NOT NULL"),
        1,
        "PM's own changes made meanwhile are sent next"
    );
    assert_eq!(
        env.text(
            "SELECT value FROM person_details WHERE kind = 'email' AND person_id = \
             (SELECT person_id FROM person_sources WHERE external_id = 'people/c2')"
        ),
        "bo.new@example.com"
    );
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    // Its "deleted in Google" item has left Changes to check.
    assert!(env
        .store
        .read(|c| status::changes(c, None).unwrap())
        .is_empty());
}

#[tokio::test]
async fn a_trashed_person_still_receives_google_changes() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let id = env.id_of("people/c1");
    env.store
        .read(|c| people::trash_people(c, &[id], &[]).unwrap());
    incremental(
        &env,
        vec![changed(alex(), 2, |p| {
            p["names"][0]["familyName"] = json!("Exemplar")
        })],
    )
    .await;
    assert_eq!(
        env.text("SELECT family_name FROM people WHERE id = 1"),
        "Exemplar"
    );
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE trashed_at IS NOT NULL"),
        1
    );
}

// --- conflicts ----------------------------------------------------------------------------------------------------

#[tokio::test]
async fn both_sides_changing_a_name_is_a_conflict_that_waits() {
    let env = env();
    seed(&env, vec![alex()]).await;
    env.store.read(|c| {
        c.execute("UPDATE people SET given_name = 'Pat' WHERE id = 1", [])
            .unwrap();
    });
    incremental(
        &env,
        vec![changed(alex(), 2, |p| {
            p["names"][0]["givenName"] = json!("Alexa")
        })],
    )
    .await;
    // Neither side was applied.
    assert_eq!(
        env.text("SELECT given_name FROM people WHERE id = 1"),
        "Pat"
    );
    let items = env.store.read(|c| status::changes(c, None).unwrap());
    assert_eq!(items.len(), 1);
    assert!(matches!(items[0], status::ChangeItem::Conflicts { .. }));
    let account = env
        .store
        .read(|c| status::account_statuses(c, |_| status::Live::default()).unwrap());
    assert_eq!(account[0].changes_to_check, 1);
    // Another pull leaves the open question as it is, with only Google's side refreshed.
    incremental(
        &env,
        vec![changed(alex(), 3, |p| {
            p["names"][0]["givenName"] = json!("Lexi")
        })],
    )
    .await;
    assert_eq!(
        env.text("SELECT given_name FROM people WHERE id = 1"),
        "Pat"
    );
    let stored = env.text("SELECT conflicts FROM person_sources WHERE external_id = 'people/c1'");
    let open: Vec<Value> = serde_json::from_str(&stored).unwrap();
    assert_eq!(open.len(), 1);
    assert_eq!(open[0]["google"], json!("Lexi"));
    assert_eq!(open[0]["pm"], json!("Pat"));
}

// --- more than 100 values ------------------------------------------------------------------------------------------

fn crowded(n: u32, emails: usize) -> Value {
    let mut p = contact(n, "Crowd", "Example", "first@example.com");
    p["emailAddresses"] = json!((0..emails)
        .map(|i| json!({ "value": format!("c{i}@example.com"), "type": "home" }))
        .collect::<Vec<_>>());
    p
}

#[tokio::test]
async fn a_contact_with_exactly_100_emails_is_fetched_whole() {
    let env = env();
    let listed = crowded(1, 100);
    let whole = crowded(1, 120);
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![listed], None, Some("s0")))),
        Step::get("people/c1", Answer::Json(whole)),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_details WHERE kind = 'email'"),
        120,
        "the whole contact is the Google side, never the capped list"
    );
}

#[tokio::test]
async fn a_capped_contact_that_cannot_be_fetched_is_skipped_and_the_token_withheld() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(
            vec![crowded(1, 100), bo()],
            None,
            Some("s0"),
        ))),
        Step::get("people/c1", Answer::Status(500, json!({}))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1, "only Bo came in");
    assert_eq!(end.report.skipped, 1);
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert!(cur.token.is_none(), "the next pass lists it again");
}

// --- groups and labels ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn system_groups_never_become_labels() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![
                system_group("myContacts"),
                system_group("friends"),
                system_group("family"),
                user_group("g1", "Neighbours"),
            ],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(
            vec![in_groups(
                alex(),
                &["myContacts", "friends", "g1", "starred"],
            )],
            None,
            Some("s0"),
        ))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    assert_eq!(env.text("SELECT name FROM contact_labels"), "Neighbours");
    assert_eq!(env.n("SELECT COUNT(*) FROM label_sources"), 1);
    assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 1);
    // Starred is the star, not a label.
    assert_eq!(env.n("SELECT starred FROM people"), 1);
}

#[tokio::test]
async fn an_unlinked_user_group_is_adopted_by_its_folded_name() {
    let env = env();
    let existing = env
        .store
        .read(|c| people::create_label(c, "Family").unwrap());
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("g1", "family")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&script).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    assert_eq!(
        env.n(&format!(
            "SELECT COUNT(*) FROM label_sources WHERE label_id = {existing} AND external_id = 'contactGroups/g1'"
        )),
        1
    );
    assert_eq!(env.text("SELECT name FROM contact_labels"), "Family");
}

#[tokio::test]
async fn a_google_rename_renames_the_label_unless_it_collides() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("g1", "Family"), user_group("g2", "Work")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&script).await;
    // g1 renamed to a free name: PM's label follows. g2 renamed to "Family": it collides.
    let renamed = Script::new(vec![
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(
                vec![user_group("g1", "Relatives"), user_group("g2", "relatives")],
                Some("gt0"),
            )),
        ),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&renamed).await;
    renamed.finished();
    assert_eq!(
        env.n("SELECT COUNT(*) FROM contact_labels WHERE name = 'Relatives'"),
        1
    );
    assert_eq!(
        env.n("SELECT COUNT(*) FROM contact_labels WHERE name = 'Work'"),
        1,
        "the colliding rename is not forced"
    );
    let items = env.store.read(|c| status::changes(c, None).unwrap());
    // The label with the colliding name is itself linked on this account, so "Merge them" is not
    // offered (the answer would refuse it).
    assert!(items.iter().any(|i| matches!(
        i,
        status::ChangeItem::LabelCollides {
            can_merge: false,
            ..
        }
    )));
}

#[tokio::test]
async fn a_group_deleted_in_google_joins_changes_to_check_and_keeps_the_label() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("g1", "Family")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&script).await;
    let gone = json!({ "resourceName": "contactGroups/g1", "metadata": { "deleted": true } });
    let second = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![gone], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&second).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    let items = env.store.read(|c| status::changes(c, None).unwrap());
    assert!(matches!(items[0], status::ChangeItem::LabelDeleted { .. }));
    // "Keep it in PM only" retires the note without anyone clearing it.
    env.store.read(|c| {
        c.execute("UPDATE label_sources SET external_id = NULL", [])
            .unwrap();
        assert!(groups::notes_of(c, ACCOUNT).unwrap().is_empty());
    });
}

#[tokio::test]
async fn a_membership_in_a_group_becomes_a_label_on_the_person() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("g1", "Family")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(
            vec![in_groups(alex(), &["g1"])],
            None,
            Some("s0"),
        ))),
    ]);
    env.pass(&script).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 1);
    // Taken out of the group in Google, it comes off the person.
    incremental_with_groups(&env, vec![in_groups(changed(alex(), 2, |_| {}), &[])]).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 0);
}

/// Google's etag moves with its groups, so a contact listed with the etag PM holds is the contact PM
/// has: it is left alone whatever its memberships say (an Apple card is judged by its lists too, as
/// its etag doesn't move with them; that rule is Apple's only).
#[tokio::test]
async fn an_unchanged_google_contact_is_left_alone_whatever_its_groups_say() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("g1", "Family")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(
            vec![in_groups(alex(), &["g1"])],
            None,
            Some("s0"),
        ))),
    ]);
    env.pass(&script).await;
    let synced = env.text("SELECT synced_at FROM person_sources");
    let end = incremental(&env, vec![in_groups(alex(), &[])]).await;
    assert!(end.stop.is_none());
    assert_eq!(end.report.updated, 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 1);
    assert_eq!(env.text("SELECT synced_at FROM person_sources"), synced);
}

async fn incremental_with_groups(env: &Env, changes: Vec<Value>) {
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Json(page(changes, None, Some("s0")))),
    ]);
    env.pass(&script).await;
}

// --- finding the person by pm.uid ---------------------------------------------------------------------------------

fn with_ident(mut person: Value, ident: &str) -> Value {
    person["clientData"] = json!([{ "key": "pm.uid", "value": ident }]);
    person
}

fn pm_person(env: &Env, given: &str) -> (i64, String) {
    env.store.read(|c| {
        let id = people::create_person(
            c,
            &PersonDraft {
                given_name: given.into(),
                family_name: "Example".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let ident: String = c
            .query_row("SELECT uid FROM people WHERE id = ?1", params![id], |r| {
                r.get(0)
            })
            .unwrap();
        (id, ident)
    })
}

fn add_source(
    env: &Env,
    person: Option<i64>,
    external: Option<&str>,
    state: &str,
    snapshot: Option<&str>,
) {
    env.store.read(|c| {
        c.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id, state, snapshot) \
             VALUES (?1, 'google', ?2, ?3, ?4, ?5)",
            params![person, ACCT, external, state, snapshot],
        )
        .unwrap();
    });
}

#[tokio::test]
async fn a_lost_create_is_linked_by_its_pm_uid() {
    let env = env();
    let (id, ident) = pm_person(&env, "Lost");
    add_source(&env, Some(id), None, "pending_create", None);
    let found = with_ident(contact(5, "Lost", "Example", "lost@example.com"), &ident);
    seed(&env, vec![found]).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1, "nobody new");
    assert_eq!(env.state_of("people/c5"), "linked");
    assert_eq!(env.id_of("people/c5"), id);
}

#[tokio::test]
async fn a_pm_uid_on_a_person_already_linked_elsewhere_makes_a_new_person() {
    let env = env();
    let (id, ident) = pm_person(&env, "Twice");
    add_source(&env, Some(id), Some("people/c10"), "linked", None);
    let twin = with_ident(contact(11, "Twice", "Example", "twice@example.com"), &ident);
    seed(&env, vec![twin]).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_ne!(env.id_of("people/c11"), id);
}

#[tokio::test]
async fn a_pm_uid_on_a_local_only_source_without_an_id_only_fills_the_id() {
    let env = env();
    let (id, ident) = pm_person(&env, "Quiet");
    add_source(&env, Some(id), None, "local_only", None);
    let late = with_ident(contact(12, "Quiet", "Changed", "quiet@example.com"), &ident);
    seed(&env, vec![late]).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(env.state_of("people/c12"), "local_only");
    assert_eq!(
        env.text("SELECT family_name FROM people"),
        "Example",
        "nothing is applied"
    );
}

#[tokio::test]
async fn a_tombstone_claims_a_pm_uid_only_while_nobody_outside_trash_holds_it() {
    let env = env();
    add_source(
        &env,
        None,
        Some("people/c20"),
        "ignored",
        Some(r#"{"pm_uids":["deadbeef"],"source_id":"20"}"#),
    );
    let by_uid = with_ident(
        contact(21, "Gone", "Example", "gone@example.com"),
        "deadbeef",
    );
    seed(&env, vec![by_uid.clone()]).await;
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people"),
        0,
        "the deleted stays deleted"
    );

    // A person restored with that uid owns it again: a contact PM made for them links normally.
    env.store.read(|c| {
        c.execute(
            "INSERT INTO people(uid, display_name, given_name, family_name) \
             VALUES ('deadbeef', 'Gone Example', 'Gone', 'Example')",
            [],
        )
        .unwrap();
    });
    let end = incremental(&env, vec![by_uid]).await;
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(env.state_of("people/c21"), "linked");
}

#[tokio::test]
async fn a_tombstone_is_found_by_its_resource_name_even_when_the_contact_carries_no_uid() {
    let env = env();
    add_source(
        &env,
        None,
        Some("people/c30"),
        "ignored",
        Some(r#"{"pm_uids":[],"source_id":null}"#),
    );
    let found = contact(30, "Again", "Example", "again@example.com");
    let mut idx = matching::Index::default();
    let mapped = crate::people_google::map::read_person(&found).unwrap();
    let hit = env
        .store
        .read(|c| matching::find(c, ACCOUNT, &mapped, &mut idx).unwrap());
    assert!(matches!(hit, matching::Match::Source(ref s) if s.state == "ignored"));
}

#[tokio::test]
async fn a_renamed_contact_is_found_by_its_previous_resource_name() {
    let env = env();
    seed(&env, vec![alex()]).await;
    // A new resource name and a new CONTACT id, so only the previous name can find the link.
    let mut moved = contact(9, "Alexa", "Example", "alex@example.com");
    moved["metadata"]["previousResourceNames"] = json!(["people/c1"]);
    let end = incremental(&env, vec![moved]).await;
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1, "nobody new");
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 1);
    assert_eq!(env.state_of("people/c9"), "linked");
}

#[tokio::test]
async fn a_tombstone_claims_a_pm_uid_held_only_by_a_person_in_trash() {
    let env = env();
    let (id, ident) = pm_person(&env, "Binned");
    add_source(&env, Some(id), Some("people/c40"), "ignored", None);
    env.store.read(|c| {
        c.execute(
            "UPDATE people SET trashed_at = '2026-11-01T00:00:00Z' WHERE id = ?1",
            params![id],
        )
        .unwrap();
    });
    let found = with_ident(contact(41, "Binned", "Example", "bin@example.com"), &ident);
    let mapped = crate::people_google::map::read_person(&found).unwrap();
    let mut idx = matching::Index::default();
    let hit = env
        .store
        .read(|c| matching::find(c, ACCOUNT, &mapped, &mut idx).unwrap());
    assert!(matches!(hit, matching::Match::Tombstone));
}

#[tokio::test]
async fn a_renamed_contact_fetched_whole_keeps_its_previous_resource_names() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let mut listed = crowded(9, 100);
    listed["metadata"]["previousResourceNames"] = json!(["people/c1"]);
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![listed], None, Some("s0")))),
        // The get has no previous names: Google fills them on a listing only.
        Step::get("people/c9", Answer::Json(crowded(9, 120))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people"),
        1,
        "no duplicate person"
    );
    assert_eq!(env.state_of("people/c9"), "linked");
}

#[tokio::test]
async fn a_contact_that_can_never_be_fetched_whole_does_not_hold_the_token_back() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(
            vec![crowded(1, 100), bo()],
            None,
            Some("s0"),
        ))),
        Step::get("people/c1", Answer::Status(404, json!({}))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(end.report.skipped, 1);
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert_eq!(cur.token.as_deref(), Some("s0"), "the full sync completes");
}

#[tokio::test]
async fn a_membership_in_a_group_made_after_the_group_listing_still_becomes_a_label() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since(
            "s0",
            Answer::Json(page(
                vec![in_groups(
                    contact(3, "Cy", "Test", "cy@example.com"),
                    &["g7"],
                )],
                None,
                Some("s1"),
            )),
        ),
        // The groups are read once more, and name the new one.
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(
                vec![user_group("g7", "Neighbours")],
                Some("gt1"),
            )),
        ),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(env.text("SELECT name FROM contact_labels"), "Neighbours");
    assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 1);
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert_eq!(cur.groups_token.as_deref(), Some("gt1"));
}

/// Two groups made while one long listing was being read, each named first by a contact on a different
/// page: the second is read for too, not left without its label until the contact next changes.
#[tokio::test]
async fn a_second_group_made_during_one_listing_becomes_a_label_too() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since(
            "s0",
            Answer::Json(page(
                vec![in_groups(
                    contact(3, "Cy", "Test", "cy@example.com"),
                    &["g7"],
                )],
                Some("p2"),
                None,
            )),
        ),
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(
                vec![user_group("g7", "Neighbours")],
                Some("gt1"),
            )),
        ),
        Step::since(
            "s0",
            Answer::Json(page(
                vec![in_groups(
                    contact(4, "Di", "Test", "di@example.com"),
                    &["g8"],
                )],
                None,
                Some("s1"),
            )),
        )
        .then_page("p2"),
        Step::groups_since(
            "gt1",
            Answer::Json(groups_page(
                vec![user_group("g7", "Neighbours"), user_group("g8", "Cousins")],
                Some("gt2"),
            )),
        ),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 2);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_labels"),
        2,
        "each contact has the label of the group it named"
    );
}

// --- failures --------------------------------------------------------------------------------------------------------

#[tokio::test]
async fn offline_is_not_a_refusal() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let script = Script::new(vec![Step::groups_since("gt0", Answer::Offline)]);
    let mut run = AccountRun::default();
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    let end = run_turn(&env.store, &script, &due, &mut run, now(), false).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    assert!(run.live(now(), false).offline);
    assert!(!run.live(now(), false).backing_off);
    // Tried again at the next tick, not after a ladder.
    assert!(!run.may_run(now(), Trigger::Tick));
    assert!(run.may_run(now() + Duration::seconds(61), Trigger::Tick));
    assert_eq!(env.state_of("people/c1"), "linked");
    assert_eq!(
        env.n("SELECT COUNT(*) FROM connector_sources WHERE state = 'ok'"),
        1
    );
}

#[tokio::test]
async fn a_rate_limit_backs_off_on_the_ladder() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let mut run = AccountRun::default();
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    let mut waits = Vec::new();
    for _ in 0..3 {
        let script = Script::new(vec![Step::groups_since(
            "gt0",
            Answer::Status(
                429,
                error_body(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"),
            ),
        )]);
        let end = run_turn(&env.store, &script, &due, &mut run, now(), false).await;
        assert_eq!(end.stop, Some(Stop::Busy));
        waits.push((run.not_before.unwrap() - now()).num_seconds());
    }
    assert_eq!(waits, vec![30, 60, 120]);
    assert!(!run.may_run(now() + Duration::seconds(100), Trigger::Poke));
    // The user asking goes through.
    assert!(run.may_run(now(), Trigger::Manual));
}

#[tokio::test]
async fn a_429_on_the_due_full_sync_keeps_the_token_until_day_seven() {
    let env = env();
    seed(&env, vec![alex()]).await;
    // Day 6 and a half: the full sync is due, the token still works.
    let later = now() + Duration::hours(24 * 6 + 12);
    let busy = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Status(
            429,
            error_body(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"),
        )),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s1")))),
    ]);
    let end = run_pass(
        &env.store,
        &busy,
        ACCOUNT,
        &Ctl {
            now: later,
            force_full: false,
            full_blocked: false,
            scope: None,
            held: Vec::new(),
        },
    )
    .await;
    busy.finished();
    assert!(end.stop.is_none() && end.report.full_rate_limited && !end.report.full);

    // While the full sync waits out its ladder, the next pass doesn't try it at all.
    let waiting = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s1", Answer::Json(page(vec![], None, Some("s2")))),
    ]);
    let end = run_pass(
        &env.store,
        &waiting,
        ACCOUNT,
        &Ctl {
            now: later,
            force_full: false,
            full_blocked: true,
            scope: None,
            held: Vec::new(),
        },
    )
    .await;
    waiting.finished();
    assert!(end.stop.is_none());

    // Past day 7 the token is gone: a rate limited full sync is a refusal, never a loop.
    let late = now() + Duration::hours(24 * 8);
    let refused = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Status(
            429,
            error_body(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"),
        )),
    ]);
    let end = run_pass(
        &env.store,
        &refused,
        ACCOUNT,
        &Ctl {
            now: late,
            force_full: false,
            full_blocked: true,
            scope: None,
            held: Vec::new(),
        },
    )
    .await;
    refused.finished();
    assert_eq!(end.stop, Some(Stop::Busy));
}

#[tokio::test]
async fn invalid_grant_pauses_the_account_and_changes_nothing_in_pm() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let before = env.text("SELECT snapshot FROM person_sources");
    let script = Script::new(vec![Step::groups_since("gt0", Answer::SignedOut)]);
    let mut run = AccountRun::default();
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    let end = run_turn(&env.store, &script, &due, &mut run, now(), false).await;
    assert_eq!(end.stop, Some(Stop::SignedOut));
    assert_eq!(
        env.text("SELECT state FROM connector_sources"),
        "unreachable"
    );
    assert!(env
        .store
        .read(|c| due_accounts(c, None).unwrap())
        .is_empty());
    assert_eq!(env.text("SELECT snapshot FROM person_sources"), before);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    let shown = env
        .store
        .read(|c| status::account_statuses(c, |_| status::Live::default()).unwrap());
    assert!(shown[0].signed_out);
    // Reconnecting resets it.
    env.store
        .read(|c| contacts_accounts::upsert_source(c, ACCT).unwrap());
    assert_eq!(env.store.read(|c| due_accounts(c, None).unwrap()).len(), 1);
}

#[tokio::test]
async fn a_disabled_api_says_where_to_turn_it_on() {
    let env = env();
    let script = Script::new(vec![Step::groups(Answer::Status(
        403,
        error_body(403, "PERMISSION_DENIED", "SERVICE_DISABLED"),
    ))]);
    let end = env.pass(&script).await;
    match end.stop {
        Some(Stop::ApiDisabled(sentence)) => {
            assert!(sentence.contains("People API"));
            assert!(sentence.contains("people.googleapis.com"));
        }
        _ => panic!("the disabled API wasn't recognised"),
    }
}

#[tokio::test]
async fn a_response_body_never_reaches_a_stop() {
    let env = env();
    let sentinel = "Sentinel-Zed-Quux";
    for answer in [
        Answer::Status(400, json!({ "error": { "message": sentinel } })),
        Answer::Status(500, json!({ "error": { "message": sentinel } })),
        Answer::Status(403, json!({ "error": { "message": sentinel } })),
    ] {
        let script = Script::new(vec![Step::groups(answer)]);
        let end = env.pass(&script).await;
        // No message on the assert: what a pass returns is never printed, even in a test.
        let words = format!("{:?}", end.stop);
        assert!(!words.contains(sentinel));
        assert!(end.stop.is_some());
    }
}

#[tokio::test]
async fn a_store_switch_mid_pass_writes_nothing() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex()], Some("p2"), None))),
        Step::full(Answer::Json(page(vec![bo()], None, Some("s0")))).then_page("p2"),
    ]);
    // The cursor read, the groups write and the label read go through; the first page does not.
    env.store.switch_after(3);
    let end = env.pass(&script).await;
    assert_eq!(end.stop, Some(Stop::StoreChanged));
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 0);
    let cur = env.store.read(|c| cursor::load(c, ACCOUNT).unwrap());
    assert!(cur.token.is_none());
}

#[tokio::test]
async fn a_contact_pm_cannot_take_is_skipped_and_the_page_goes_on() {
    let env = env();
    // PM refuses the middle contact's link at the very end of its work, after the person and the
    // details are already written: the savepoint must take all of that back.
    env.store.read(|c| {
        c.execute_batch(
            "CREATE TRIGGER refuse_clash BEFORE INSERT ON person_sources \
             WHEN NEW.external_id = 'people/c7' \
             BEGIN SELECT RAISE(ABORT, 'refused'); END;",
        )
        .unwrap();
    });
    let clash = contact(7, "Clash", "Example", "clash@example.com");
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(
            vec![
                alex(),
                clash,
                bo(),
                contact(3, "Cy", "Test", "cy@example.com"),
            ],
            None,
            Some("s0"),
        ))),
    ]);
    let end = env.pass(&script).await;
    script.finished();
    assert!(end.stop.is_none());
    assert_eq!(end.report.skipped, 1);
    assert_eq!(end.report.created, 3, "the page went on past it");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 3);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE display_name LIKE 'Clash%'"),
        0,
        "no half a person left behind"
    );
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_details WHERE value = 'clash@example.com'"),
        0
    );
}

#[tokio::test]
async fn a_google_rename_refreshes_the_sort_and_search_keys() {
    let env = env();
    let mut mono = contact(2, "x", "y", "mono@example.com");
    mono["names"] = json!([{ "unstructuredName": "Old Moniker" }]);
    seed(&env, vec![alex(), mono.clone()]).await;
    incremental(
        &env,
        vec![
            changed(alex(), 2, |p| p["names"][0]["givenName"] = json!("Zed")),
            changed(mono, 2, |p| {
                p["names"] = json!([{ "unstructuredName": "New Moniker" }])
            }),
        ],
    )
    .await;
    let keys = |resource: &str| -> (String, String, String) {
        env.store.read(|c| {
            c.query_row(
                "SELECT p.display_name, p.sort_key, p.search_key FROM people p \
                   JOIN person_sources s ON s.person_id = p.id WHERE s.external_id = ?1",
                params![resource],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap()
        })
    };
    let (name, sort, search) = keys("people/c1");
    assert_eq!(name, "Zed Example");
    // (The address still holds "alex", so the old given name is judged by the sort key.)
    assert_eq!(sort, people::fold::sort_key("Zed Example"));
    assert!(search.contains("zed"));
    let (name, sort, search) = keys("people/c2");
    assert_eq!(name, "New Moniker");
    assert_eq!(sort, people::fold::sort_key("New Moniker"));
    assert!(search.contains("new moniker"));
    assert!(!search.contains("old moniker"));
}

#[tokio::test]
async fn a_group_deleted_in_google_leaves_its_label_on_the_people_who_carry_it() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("g1", "Family")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(
            vec![in_groups(alex(), &["g1"])],
            None,
            Some("s0"),
        ))),
    ]);
    env.pass(&script).await;
    assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 1);
    // The group is deleted, and the member is listed without it: nobody took the label off them.
    let gone = json!({ "resourceName": "contactGroups/g1", "metadata": { "deleted": true } });
    let second = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![gone], Some("gt0")))),
        Step::since(
            "s0",
            Answer::Json(page(
                vec![in_groups(changed(alex(), 2, |_| {}), &[])],
                None,
                Some("s0"),
            )),
        ),
    ]);
    let end = env.pass(&second).await;
    second.finished();
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 1);
    let items = env.store.read(|c| status::changes(c, None).unwrap());
    assert!(items
        .iter()
        .any(|i| matches!(i, status::ChangeItem::LabelDeleted { .. })));
}

#[tokio::test]
async fn a_pm_label_name_outlives_an_unchanged_group_and_a_case_only_rename_applies() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("g1", "Family")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&script).await;
    // PM renamed the label itself; Google's group is the same one it last read.
    env.store.read(|c| {
        c.execute(
            "UPDATE contact_labels SET name = 'Kin', name_key = 'kin'",
            [],
        )
        .unwrap();
    });
    let same = Script::new(vec![
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(vec![user_group("g1", "Family")], Some("gt0"))),
        ),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&same).await;
    assert_eq!(env.text("SELECT name FROM contact_labels"), "Kin");

    // Google changes only the case of a name it holds: PM writes it as Google does.
    env.store.read(|c| {
        c.execute(
            "UPDATE contact_labels SET name = 'family', name_key = 'family'",
            [],
        )
        .unwrap();
        let read = json!({ "etag": "ge-g1-family", "seen": "family" }).to_string();
        c.execute("UPDATE label_sources SET etag = ?1", [read])
            .unwrap();
    });
    let cased = Script::new(vec![
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(vec![user_group("g1", "Family")], Some("gt0"))),
        ),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&cased).await;
    assert_eq!(env.text("SELECT name FROM contact_labels"), "Family");
}

/// The group "Family" with a version of its own, as Google gives it when something else of it changed.
fn family_at(version: &str) -> Value {
    let mut group = user_group("g1", "Family");
    group["etag"] = json!(version);
    group
}

fn call_it_kin(env: &Env) {
    env.store.read(|c| {
        let sql = "UPDATE contact_labels SET name = 'Kin', name_key = 'kin'";
        c.execute(sql, []).unwrap();
    });
}

/// A label called something else in PM only (the account isn't sent to, or its other account renamed it)
/// keeps that name when Google's group changes in any way but its name. Renamed there, Google's stands.
#[tokio::test]
async fn a_pm_label_name_outlives_a_group_that_changed_without_its_name() {
    let env = env();
    let first = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![family_at("v1")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&first).await;
    call_it_kin(&env);
    let mut relatives = family_at("v4");
    relatives["name"] = json!("Relatives");
    for (group, name) in [
        (family_at("v2"), "Kin"),
        (family_at("v3"), "Kin"),
        (relatives, "Relatives"),
    ] {
        let next = Script::new(vec![
            Step::groups_since("gt0", Answer::Json(groups_page(vec![group], Some("gt0")))),
            Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
        ]);
        env.pass(&next).await;
        next.finished();
        assert_eq!(env.text("SELECT name FROM contact_labels"), name);
    }
}

/// PM used to keep a Google group's version alone. Such a group is read once more with all the others, so
/// its name is known before its version next moves; then PM asks for the changes only, as before.
#[tokio::test]
async fn a_group_noted_without_its_name_is_listed_once_more() {
    let env = env();
    let first = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![family_at("v1")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    env.pass(&first).await;
    env.store.read(|c| {
        c.execute("UPDATE label_sources SET etag = 'v1'", [])
            .unwrap();
    });
    call_it_kin(&env);
    let changes = || Step::since("s0", Answer::Json(page(vec![], None, Some("s0"))));
    let again = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![family_at("v1")],
            Some("gt1"),
        ))),
        changes(),
    ]);
    env.pass(&again).await;
    again.finished();
    let moved = Script::new(vec![
        Step::groups_since(
            "gt1",
            Answer::Json(groups_page(vec![family_at("v2")], Some("gt1"))),
        ),
        changes(),
    ]);
    env.pass(&moved).await;
    moved.finished();
    assert_eq!(env.text("SELECT name FROM contact_labels"), "Kin");

    // One deleted at Google is in no listing: it is no reason to ask for them all every time.
    let gone = json!({ "resourceName": "contactGroups/g1", "metadata": { "deleted": true } });
    let since = |groups| Step::groups_since("gt1", Answer::Json(groups_page(groups, Some("gt1"))));
    env.pass(&Script::new(vec![since(vec![gone]), changes()]))
        .await;
    env.store.read(|c| {
        c.execute("UPDATE label_sources SET etag = 'v2'", [])
            .unwrap();
    });
    let quiet = Script::new(vec![since(vec![]), changes()]);
    env.pass(&quiet).await;
    quiet.finished();
}

#[tokio::test]
async fn a_contact_with_no_room_left_is_skipped_not_recorded_short() {
    let env = env();
    seed(&env, vec![alex()]).await;
    env.store.read(|c| {
        c.execute_batch(&format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {}) \
             INSERT INTO person_details(person_id, kind, label, value, position, value_key) \
             SELECT 1, 'custom', 'filler', 'v' || i, i, 'k' || i FROM n;",
            crate::people::DETAILS_MAX
        ))
        .unwrap();
    });
    let end = incremental(
        &env,
        vec![changed(alex(), 2, |p| {
            p["emailAddresses"] = json!([
                { "value": "alex@example.com", "type": "home" },
                { "value": "alex2@example.com", "type": "work" }
            ])
        })],
    )
    .await;
    assert!(end.stop.is_none());
    assert_eq!(end.report.skipped, 1);
    assert_eq!(
        env.text("SELECT etag FROM person_sources WHERE external_id = 'people/c1'"),
        "e1-1",
        "still what PM last agreed with, so the contact is read again, not taken as edited in PM"
    );
}

// --- status ---------------------------------------------------------------------------------------------------------

#[tokio::test]
async fn the_status_names_the_last_sync_and_what_waits() {
    let env = env();
    seed(&env, vec![alex()]).await;
    let shown = env
        .store
        .read(|c| status::account_statuses(c, |_| status::Live::default()).unwrap());
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].acct, ACCT);
    assert_eq!(shown[0].mode, Some(SyncMode::Live));
    assert!(shown[0].last_synced_at.is_some());
    assert!(!shown[0].signed_out);
    assert_eq!(shown[0].changes_to_check, 0);
}

// --- the runtime ------------------------------------------------------------------------------------------------------

#[test]
fn the_tick_follows_the_cadence_and_a_poke_does_not() {
    let mut run = AccountRun::default();
    assert!(
        run.may_run(now(), Trigger::Tick),
        "a first pass is due at once"
    );
    let ok = End {
        report: Default::default(),
        stop: None,
    };
    run.record(&ok, now());
    assert!(!run.may_run(now() + Duration::minutes(14), Trigger::Tick));
    assert!(run.may_run(now() + Duration::minutes(15), Trigger::Tick));
    assert!(run.may_run(now() + Duration::minutes(1), Trigger::Poke));
}

#[test]
fn a_copy_is_whole_only_for_copy_once_and_a_finished_full_sync() {
    let end = |stop: Option<Stop>, full: bool| End {
        report: super::pass::Report {
            full,
            ..Default::default()
        },
        stop,
    };
    let me = Acct::google("me@example.org");
    assert!(super::copy_complete(me, SyncMode::Once, &end(None, true)));
    assert!(!super::copy_complete(me, SyncMode::Once, &end(None, false)));
    assert!(!super::copy_complete(
        me,
        SyncMode::Once,
        &end(Some(Stop::Offline), true)
    ));
    assert!(!super::copy_complete(me, SyncMode::Live, &end(None, true)));
}

/// The release that follows a finished copy is Google's, keyed by the bare address: another
/// provider's copy at the same address must not reach it (it would sign the Google account out).
#[test]
fn another_providers_finished_copy_never_releases_a_google_sign_in() {
    let done = End {
        report: super::pass::Report {
            full: true,
            ..Default::default()
        },
        stop: None,
    };
    let other = Acct::new("second", "me@example.org");
    assert!(super::copy_complete(
        Acct::google("me@example.org"),
        SyncMode::Once,
        &done
    ));
    assert!(!super::copy_complete(other, SyncMode::Once, &done));
}

/// A finished Copy once has no Contacts row (it went with the sign-in), but its line still says when
/// it was copied, and how many contacts the copy could not take instead of reading as whole. A clean
/// full sync after clears the count; one for an account that was stopped meanwhile records nothing.
#[test]
fn a_copied_account_keeps_its_date_and_what_the_copy_left_out() {
    let (_dir, conn) = linked_store();
    contacts_accounts::set_sync_mode(&conn, ACCT, Some(SyncMode::Once)).unwrap();
    let person = people::create_person(
        &conn,
        &PersonDraft {
            given_name: "Sam".into(),
            family_name: "Example".into(),
            ..Default::default()
        },
    )
    .unwrap();
    conn.execute(
        "INSERT INTO person_sources(person_id, provider, account, external_id) \
         VALUES (?1, 'google', ?2, 'people/c1')",
        params![person, ACCT],
    )
    .unwrap();
    super::record_full_sync(&conn, ACCOUNT, 2).unwrap();
    // The copy is whole: the sign-in goes, and with it the row.
    contacts_accounts::remove_source(&conn, ACCT).unwrap();
    let shown = status::account_statuses(&conn, |_| status::Live::default()).unwrap();
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].mode, Some(SyncMode::Once));
    assert_eq!(shown[0].skipped, 2);
    assert!(shown[0].last_synced_at.is_some(), "Copied on a date");

    // Linked again and copied cleanly: nothing left out any more.
    contacts_accounts::upsert_source(&conn, ACCT).unwrap();
    super::record_full_sync(&conn, ACCOUNT, 0).unwrap();
    let shown = status::account_statuses(&conn, |_| status::Live::default()).unwrap();
    assert_eq!(shown[0].skipped, 0);

    // Stopped while the pass ran: no row, so nothing is recorded.
    contacts_accounts::remove_source(&conn, ACCT).unwrap();
    contacts_accounts::set_full_sync(&conn, ACCT, None).unwrap();
    super::record_full_sync(&conn, ACCOUNT, 5).unwrap();
    assert!(contacts_accounts::full_syncs_of(&conn, "google")
        .unwrap()
        .is_empty());
}

#[test]
fn a_vcard_import_in_progress_holds_the_scheduler_back() {
    let runtime = super::Runtime::default();
    assert!(!runtime.import_committing());
    {
        let _guard = runtime.importing();
        assert!(runtime.import_committing());
    }
    assert!(!runtime.import_committing());
    // One pass at a time, whoever asked.
    let first = runtime.claim();
    assert!(first.is_some() && runtime.claim().is_none());
}

// --- two providers at one address ---------------------------------------------------------------------------

/// The account a second provider holds at Google's own address.
const SECOND: Acct<'static> = Acct {
    provider: contacts_accounts::SECOND_PROVIDER,
    email: ACCT,
};

fn link_second(env: &Env) {
    env.store.read(|c| {
        c.execute(
            "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES (?1, ?2, 'contacts', ?3, ?3)",
            params![
                contacts_accounts::source_id_for(SECOND),
                SECOND.provider,
                SECOND.email
            ],
        )
        .unwrap();
        contacts_accounts::set_sync_mode_for(c, SECOND, Some(SyncMode::Live)).unwrap();
    });
}

/// The sync takes the provider from the account it is reading: the same address under two providers
/// is two accounts. Both are due, each reads into links of its own provider, the same resource name
/// under both is two links, and the cursor, the status and the runtime state of one never show up
/// in the other.
#[tokio::test]
async fn two_providers_at_one_address_sync_as_two_accounts() {
    let env = env();
    link_second(&env);

    let due = env.store.read(|c| due_accounts(c, None).unwrap());
    assert_eq!(due.len(), 2);
    assert_eq!(due[0].acct, ACCOUNT.key());
    assert_eq!(due[1].acct, SECOND.key());
    assert_eq!(
        env.store
            .read(|c| due_accounts(c, Some(SECOND)).unwrap())
            .len(),
        1
    );

    // Google reads Alex and Bo; the second provider reads an Alex of its own under the same name.
    seed(&env, vec![alex(), bo()]).await;
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::full(Answer::Json(page(vec![alex()], None, Some("t0")))),
    ]);
    let end = run_pass(&env.store, &script, SECOND, &ctl(false)).await;
    script.finished();
    assert!(end.stop.is_none());
    let links = |provider: &str| {
        env.n(&format!(
            "SELECT COUNT(*) FROM person_sources WHERE provider = '{provider}' \
               AND account = 'me@example.com' AND external_id LIKE 'people/c%'"
        ))
    };
    assert_eq!((links("google"), links("second")), (2, 1));
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE external_id = 'people/c1'"),
        2,
        "one resource name, two accounts, two links"
    );
    // Each account's own token.
    let cursors = env.store.read(|c| {
        (
            cursor::load(c, ACCOUNT).unwrap().token,
            cursor::load(c, SECOND).unwrap().token,
        )
    });
    assert_eq!(cursors, (Some("s0".to_string()), Some("t0".to_string())));

    // The status list has both, and one's changes never count as the other's.
    let shown = env
        .store
        .read(|c| status::account_statuses(c, |_| status::Live::default()).unwrap());
    let providers: Vec<&str> = shown.iter().map(|s| s.provider.as_str()).collect();
    assert_eq!(providers, ["google", contacts_accounts::SECOND_PROVIDER]);
    env.store.read(|c| {
        c.execute(
            "UPDATE person_sources SET state = 'gone' \
              WHERE provider = 'google' AND external_id = 'people/c1'",
            [],
        )
        .unwrap();
        assert!(!status::changes(c, Some(ACCOUNT)).unwrap().is_empty());
        assert!(status::changes(c, Some(SECOND)).unwrap().is_empty());
    });

    // The runtime keeps each account's state under its provider as well.
    let runtime = super::Runtime::default();
    let run = AccountRun {
        failures: 3,
        ..AccountRun::default()
    };
    runtime.put_run(ACCOUNT, 1, run);
    assert_eq!(runtime.run_of(ACCOUNT, 1).failures, 3);
    assert_eq!(runtime.run_of(SECOND, 1).failures, 0);
    assert!(!runtime.live_of(SECOND, 1, now()).backing_off);
}

/// The scheduler's first looks: within seconds of starting, again that soon while no store is open,
/// then once a tick.
#[tokio::test(start_paused = true)]
async fn the_first_look_comes_within_seconds_of_starting() {
    let started = tokio::time::Instant::now();
    let looked = std::sync::Mutex::new(Vec::new());
    let looking = super::keep_looking(|| {
        let mut looked = looked.lock().unwrap();
        looked.push(started.elapsed().as_secs());
        // No store is open at the first two looks.
        std::future::ready(looked.len() > 2)
    });
    let _ = tokio::time::timeout(std::time::Duration::from_secs(140), looking).await;
    assert_eq!(*looked.lock().unwrap(), [5, 10, 15, 75, 135]);
}
