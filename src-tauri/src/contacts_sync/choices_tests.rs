// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Sync switch and the Lists choice on a scripted Google and a throwaway store. Invented people
//! only. The Apple halves that need an address book are in `pass_icloud_tests.rs`.

use chrono::Utc;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::super::fake::{Answer, Script, Step};
use super::super::pass::{sync_account, Ctl, End, Stop};
use super::super::test_support::{
    changed, contact, groups_page, in_groups, linked_store, page, user_group, TestStore, ACCOUNT,
    ACCT,
};
use super::super::{due_accounts, groups, outbound, status};
use super::*;
use crate::calendar_editing::Choice;
use crate::google::CONTACTS_SCOPE;
use crate::people;

/// An Apple account at the very address the Google one has.
const APPLE: Acct<'static> = Acct {
    provider: crate::people::PROVIDER_ICLOUD,
    email: ACCT,
};

struct Env {
    _dir: tempfile::TempDir,
    store: TestStore,
}

fn env() -> Env {
    let (dir, conn) = linked_store();
    Env {
        _dir: dir,
        store: TestStore::new(conn),
    }
}

/// Send from now on.
fn sending(env: &Env) {
    env.run(|c| {
        contacts_accounts::set_writing_choice(c, ACCT, Some(Choice::On)).unwrap();
        contacts_accounts::mark_write_granted(c, ACCT).unwrap();
    });
}

fn ctl() -> Ctl {
    Ctl {
        now: Utc::now(),
        force_full: false,
        full_blocked: false,
        scope: Some(CONTACTS_SCOPE.to_string()),
        held: Vec::new(),
    }
}

impl Env {
    fn run<T>(&self, f: impl FnOnce(&Connection) -> T) -> T {
        self.store.read(f)
    }

    fn tx<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        self.store.read(|c| {
            let tx = c.unchecked_transaction().unwrap();
            let out = f(&tx)?;
            tx.commit().unwrap();
            Ok(out)
        })
    }

    fn lists(&self, mode: ListsMode) -> bool {
        self.tx(|c| set_lists(c, ACCOUNT, mode, false)).unwrap()
    }

    fn pause(&self, paused: bool, hold_sending: bool) -> bool {
        self.tx(|c| set_paused(c, ACCOUNT, paused, hold_sending))
            .unwrap()
    }

    async fn pass(&self, steps: Vec<Step>) -> End {
        let script = Script::new(steps);
        let end = sync_account(&self.store, &script, ACCOUNT, &ctl()).await;
        script.finished();
        end
    }

    fn n(&self, sql: &str) -> i64 {
        self.run(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    fn labels(&self) -> Vec<String> {
        self.run(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT l.name FROM person_labels pl JOIN contact_labels l \
                       ON l.id = pl.label_id ORDER BY l.name",
                )
                .unwrap();
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
            rows.map(|r| r.unwrap()).collect()
        })
    }

    /// The labels the two sides last agreed Alex carries.
    fn agreed(&self) -> Vec<String> {
        let text: String = self.run(|c| {
            c.query_row("SELECT snapshot FROM person_sources", [], |r| r.get(0))
                .unwrap()
        });
        Snap::parse(&text).unwrap().card.labels
    }

    fn alex(&self) -> i64 {
        self.n("SELECT person_id FROM person_sources")
    }

    fn copied(&self) -> Option<String> {
        self.run(|c| contacts_accounts::lists_for(c, ACCOUNT).unwrap())
            .copied
    }
}

fn alex() -> Value {
    contact(1, "Alex", "Example", "alex@example.com")
}

fn family_and_work() -> Value {
    groups_page(
        vec![user_group("g1", "Family"), user_group("g2", "Work")],
        Some("gt0"),
    )
}

/// The first read: Alex, in Family.
async fn seed(env: &Env) {
    let end = env
        .pass(vec![
            Step::groups(Answer::Json(family_and_work())),
            Step::full(Answer::Json(page(
                vec![in_groups(alex(), &["g1"])],
                None,
                Some("s0"),
            ))),
        ])
        .await;
    assert!(end.stop.is_none());
}

/// Everything from nothing: what a lists change asks for.
fn everything(person: Value) -> Vec<Step> {
    vec![
        Step::groups(Answer::Json(family_and_work())),
        Step::full(Answer::Json(page(vec![person], None, Some("s0")))),
    ]
}

// --- pause ---------------------------------------------------------------------------------------------

#[test]
fn a_paused_account_is_never_due_and_the_pause_survives_a_restart() {
    let (dir, conn) = linked_store();
    contacts_accounts::upsert_source_for(&conn, APPLE).unwrap();
    contacts_accounts::set_sync_mode_for(&conn, APPLE, Some(SyncMode::Live)).unwrap();
    // A store with no pause key reads as not paused.
    assert_eq!(due_accounts(&conn, None).unwrap().len(), 2);
    let tx = conn.unchecked_transaction().unwrap();
    assert!(!set_paused(&tx, ACCOUNT, true, false).unwrap());
    tx.commit().unwrap();
    drop(conn);
    let conn = crate::db::open(
        &dir.path().join("t.sqlite"),
        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
    )
    .unwrap();
    // The Apple account at the same address is untouched, and asking for the Google one by name
    // (Sync now, a first read) finds nothing either.
    let due = due_accounts(&conn, None).unwrap();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].acct.provider, APPLE.provider);
    assert!(due_accounts(&conn, Some(ACCOUNT)).unwrap().is_empty());
    let tx = conn.unchecked_transaction().unwrap();
    assert!(set_paused(&tx, ACCOUNT, false, false).unwrap());
    assert!(
        !set_paused(&tx, ACCOUNT, false, false).unwrap(),
        "already On"
    );
    tx.commit().unwrap();
    assert_eq!(due_accounts(&conn, None).unwrap().len(), 2);
}

#[tokio::test]
async fn a_paused_account_sends_and_reads_nothing_and_keeps_everything() {
    let env = env();
    seed(&env).await;
    sending(&env);
    let id = env.alex();
    env.run(|c| people::star_people(c, &[id], true).unwrap());
    env.pause(true, false);
    let end = env.pass(vec![]).await;
    assert_eq!(end.stop, Some(Stop::Stopped));
    let has_work = env.run(|c| outbound::has_work(c, ACCOUNT, Some(CONTACTS_SCOPE), &[]).unwrap());
    assert!(!has_work);
    // The row, the links, the mark and the sending switch all stay.
    assert_eq!(env.n("SELECT COUNT(*) FROM connector_sources"), 1);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        1
    );
    assert_eq!(
        env.run(|c| contacts_accounts::writing_choice(c, ACCT).unwrap()),
        Some(Choice::On)
    );
    // The status says paused, and nothing about the last pass.
    let statuses = env.run(|c| {
        status::account_statuses(c, |_| status::Live {
            error: Some("an old error".into()),
            offline: true,
            ..Default::default()
        })
        .unwrap()
    });
    assert!(statuses[0].paused_since.is_some());
    assert_eq!(statuses[0].error, None);
    assert!(!statuses[0].offline);
}

#[test]
fn only_a_keep_in_sync_account_can_be_paused_and_not_now_holds_sending() {
    let env = env();
    env.run(|c| contacts_accounts::set_sync_mode(c, ACCT, Some(SyncMode::Once)).unwrap());
    assert!(env.tx(|c| set_paused(c, ACCOUNT, true, false)).is_err());
    env.run(|c| contacts_accounts::set_sync_mode(c, ACCT, Some(SyncMode::Live)).unwrap());
    sending(&env);
    env.pause(true, false);
    assert!(env.pause(false, true));
    assert_eq!(
        env.run(|c| contacts_accounts::writing_choice(c, ACCT).unwrap()),
        Some(Choice::Paused)
    );
    // An account that never had sending gains no choice from it.
    env.run(|c| contacts_accounts::set_writing_choice(c, ACCT, None).unwrap());
    env.pause(true, false);
    env.pause(false, true);
    assert_eq!(
        env.run(|c| contacts_accounts::writing_choice(c, ACCT).unwrap()),
        None
    );
}

#[tokio::test]
async fn resume_reads_the_lists_from_the_stored_token_before_it_sends() {
    let env = env();
    seed(&env).await;
    sending(&env);
    let id = env.alex();
    env.run(|c| people::star_people(c, &[id], true).unwrap());
    env.pause(true, false);
    env.pause(false, false);
    // Family was deleted in Google while paused. Read first, its label is held; sent first, the
    // merge would read the missing membership as Google taking the label off.
    let mut gone = user_group("g1", "Family");
    gone["metadata"] = json!({ "deleted": true });
    let bare = in_groups(changed(alex(), 2, |_| {}), &[]);
    let end = env
        .pass(vec![
            Step::groups_since("gt0", Answer::Json(groups_page(vec![gone], Some("gt0")))),
            Step::get("people/c1", Answer::Json(bare.clone())),
            Step::update("people/c1", "memberships", Answer::Json(bare.clone())),
            Step::since("s0", Answer::Json(page(vec![bare], None, Some("s0")))),
        ])
        .await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels(), ["Family"]);
}

#[tokio::test]
async fn resume_with_a_refused_token_reads_everything_and_doubles_nobody() {
    let env = env();
    seed(&env).await;
    env.pause(true, false);
    env.pause(false, false);
    let end = env
        .pass(vec![
            Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
            Step::since("s0", Answer::Status(410, json!({}))),
            Step::full(Answer::Json(page(
                vec![in_groups(alex(), &["g1"])],
                None,
                Some("s1"),
            ))),
        ])
        .await;
    assert!(end.stop.is_none());
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

#[tokio::test]
async fn a_pause_or_a_lists_change_stops_a_pass_already_reading() {
    let env = env();
    seed(&env).await;
    let began = env.run(|c| contacts_accounts::lists_for(c, ACCOUNT).unwrap());
    assert!(env.run(|c| still_wanted(c, ACCOUNT, &began).unwrap()));
    env.pause(true, false);
    assert!(!env.run(|c| still_wanted(c, ACCOUNT, &began).unwrap()));
    env.pause(false, false);
    env.lists(ListsMode::Off);
    assert!(!env.run(|c| still_wanted(c, ACCOUNT, &began).unwrap()));
}

// --- lists ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn lists_left_alone_change_no_label_and_keep_compares_as_usual_when_it_is_back() {
    let env = env();
    seed(&env).await;
    assert!(!env.lists(ListsMode::Off));
    // Google moves Alex from Family to Work and renames them; no group is asked for.
    let moved = in_groups(
        changed(alex(), 2, |p| {
            p["names"][0]["givenName"] = json!("Alexander")
        }),
        &["g2"],
    );
    let end = env
        .pass(vec![Step::since(
            "s0",
            Answer::Json(page(vec![moved.clone()], None, Some("s0"))),
        )])
        .await;
    assert!(end.stop.is_none() && end.report.updated == 1);
    assert_eq!(env.labels(), ["Family"]);
    assert_eq!(
        env.agreed(),
        ["Family"],
        "the agreed lists are not advanced"
    );
    // PM adds a label of its own meanwhile.
    let id = env.alex();
    env.run(|c| {
        let chess = people::create_label(c, "Chess").unwrap();
        people::label_people(c, &[id], chess).unwrap();
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap();
    });
    assert!(env.lists(ListsMode::Keep));
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        1,
        "PM's own label is owed again"
    );
    // Everything is read again: Google's move lands, PM's label stays, nobody is doubled.
    let end = env.pass(everything(moved)).await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels(), ["Chess", "Work"]);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 3);
}

#[tokio::test]
async fn off_then_keep_with_nothing_changed_strips_no_label() {
    let env = env();
    seed(&env).await;
    env.lists(ListsMode::Off);
    env.lists(ListsMode::Keep);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        0
    );
    env.pass(everything(in_groups(alex(), &["g1"]))).await;
    assert_eq!(env.labels(), ["Family"]);
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

#[tokio::test]
async fn copy_the_lists_once_reads_them_once_and_copy_again_reads_them_again() {
    let env = env();
    seed(&env).await;
    env.lists(ListsMode::Off);
    assert!(env.lists(ListsMode::Once));
    // A pass that got nowhere has copied nothing.
    let end = env.pass(vec![Step::groups(Answer::Offline)]).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    assert_eq!(env.copied(), None);
    let end = env.pass(everything(in_groups(alex(), &["g2"]))).await;
    assert!(end.stop.is_none());
    assert_eq!(env.labels(), ["Work"]);
    let copied = env.copied().expect("the day of the copy");
    assert_eq!(copied.len(), "2026-12-23".len());
    // From now on it is Leave alone.
    let back = in_groups(changed(alex(), 3, |_| {}), &["g1"]);
    env.pass(vec![Step::since(
        "s0",
        Answer::Json(page(vec![back.clone()], None, Some("s0"))),
    )])
    .await;
    assert_eq!(env.labels(), ["Work"]);
    // Copy again.
    assert!(env.lists(ListsMode::Once));
    assert_eq!(env.copied(), None);
    env.pass(everything(back)).await;
    assert_eq!(env.labels(), ["Family"]);
}

#[test]
fn each_account_keeps_its_own_lists_choice() {
    let env = env();
    env.run(|c| {
        contacts_accounts::upsert_source_for(c, APPLE).unwrap();
        contacts_accounts::set_sync_mode_for(c, APPLE, Some(SyncMode::Live)).unwrap();
    });
    let keep = env.run(|c| contacts_accounts::lists_for(c, APPLE).unwrap());
    assert_eq!(keep.mode, ListsMode::Keep, "no entry reads as keep");
    env.lists(ListsMode::Off);
    assert!(env.run(|c| contacts_accounts::reads_lists_for(c, APPLE).unwrap()));
    assert!(!env.run(|c| contacts_accounts::reads_lists_for(c, ACCOUNT).unwrap()));
    // The pause is the account's own too.
    env.tx(|c| set_paused(c, APPLE, true, false)).unwrap();
    assert_eq!(
        env.run(|c| contacts_accounts::paused_since_for(c, ACCOUNT).unwrap()),
        None
    );
}

#[test]
fn a_copy_once_account_takes_the_lists_with_its_contacts_or_leaves_them() {
    let env = env();
    env.run(|c| contacts_accounts::set_sync_mode(c, ACCT, Some(SyncMode::Once)).unwrap());
    assert!(env
        .tx(|c| set_lists(c, ACCOUNT, ListsMode::Once, false))
        .is_err());
    assert!(!env.lists(ListsMode::Off));
    assert!(!env.run(|c| contacts_accounts::reads_lists_for(c, ACCOUNT).unwrap()));
    assert!(!env.lists(ListsMode::Keep), "applied by the next copy");
    assert!(env.run(|c| contacts_accounts::reads_lists_for(c, ACCOUNT).unwrap()));
    env.run(|c| contacts_accounts::set_sync_mode(c, ACCT, None).unwrap());
    assert!(env
        .tx(|c| set_lists(c, ACCOUNT, ListsMode::Off, false))
        .is_err());
}

#[tokio::test]
async fn lists_left_alone_are_owed_no_delete_and_count_nothing() {
    let env = env();
    seed(&env).await;
    sending(&env);
    env.lists(ListsMode::Off);
    env.run(|c| {
        let family = groups::label_by_key(c, "family").unwrap().unwrap();
        people::rename_label(c, family, "Relatives").unwrap();
    });
    let waiting = env.run(|c| outbound::waiting_counts(c, ACCOUNT).unwrap());
    assert_eq!(waiting.labels_renamed, 0, "a rename waits, unsent");
    env.run(|c| {
        let family = groups::label_by_key(c, "relatives").unwrap().unwrap();
        people::delete_label(c, family).unwrap();
    });
    env.lists(ListsMode::Keep);
    let waiting = env.run(|c| outbound::waiting_counts(c, ACCOUNT).unwrap());
    assert_eq!(waiting.labels_deleted, 0, "Google's group is not deleted");
}

/// A question about a label can't be answered while the lists are left alone (PM's side couldn't be
/// sent, Google's would change a label from a list PM isn't following), so it isn't asked or counted.
/// It waits, with the notes about lists, for them to be kept in sync again.
#[tokio::test]
async fn a_question_about_a_label_waits_while_lists_are_left_alone() {
    let env = env();
    seed(&env).await;
    let question = |field: &str, key: Option<&str>| {
        json!({ "field": field, "item_key": key, "attribute": null, "pm": null, "google": null,
                "seen_at": "2026-12-20T09:00:00Z" })
    };
    let ask = |questions: Vec<Value>| {
        env.run(|c| {
            c.execute(
                "UPDATE person_sources SET conflicts = ?1",
                params![json!(questions).to_string()],
            )
            .unwrap()
        });
    };
    let counted = || {
        env.run(|c| status::account_statuses(c, |_| status::Live::default()).unwrap())[0]
            .changes_to_check
    };
    let label = || question("label", Some("family"));
    ask(vec![question("notes", None), label()]);
    assert_eq!(counted(), 2);
    env.lists(ListsMode::Off);
    assert_eq!(counted(), 1);
    ask(vec![label()]);
    assert_eq!(counted(), 0);
    assert!(env.run(|c| status::changes(c, None).unwrap().is_empty()));
    env.lists(ListsMode::Keep);
    assert_eq!(counted(), 1);
}

// --- remove and wipe ---------------------------------------------------------------------------------

#[test]
fn removing_an_account_clears_its_pause_and_lists_and_copy_once_keeps_the_lists() {
    let env = env();
    env.run(|c| {
        contacts_accounts::upsert_source_for(c, APPLE).unwrap();
        contacts_accounts::set_sync_mode_for(c, APPLE, Some(SyncMode::Live)).unwrap();
    });
    let choose = |env: &Env| {
        env.tx(|c| {
            set_paused(c, ACCOUNT, true, false)?;
            set_paused(c, APPLE, true, false)?;
            set_lists(c, ACCOUNT, ListsMode::Off, false)?;
            set_lists(c, APPLE, ListsMode::Off, false)
        })
        .unwrap();
    };
    let of = |env: &Env, acct: Acct| {
        env.run(|c| {
            (
                contacts_accounts::paused_since_for(c, acct)
                    .unwrap()
                    .is_some(),
                contacts_accounts::lists_for(c, acct).unwrap().mode,
            )
        })
    };
    choose(&env);
    env.run(|c| contacts_accounts::settle_after_sign_out(c, ACCT, Some(SyncMode::Once)).unwrap());
    assert_eq!(of(&env, ACCOUNT), (false, ListsMode::Off));
    env.run(|c| {
        contacts_accounts::set_sync_mode(c, ACCT, Some(SyncMode::Live)).unwrap();
    });
    choose(&env);
    env.run(|c| contacts_accounts::settle_after_sign_out(c, ACCT, None).unwrap());
    assert_eq!(of(&env, ACCOUNT), (false, ListsMode::Keep));
    assert_eq!(of(&env, APPLE), (true, ListsMode::Off), "Apple's own");
    env.run(|c| crate::icloud_accounts::settle_unlinked(c, ACCT).unwrap());
    assert_eq!(of(&env, APPLE), (false, ListsMode::Keep));
}

#[test]
fn clearing_a_providers_accounts_takes_the_pause_and_lists_keys() {
    let env = env();
    env.pause(true, false);
    env.lists(ListsMode::Off);
    let count = |env: &Env| {
        env.run(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM settings WHERE key IN (?1, ?2)",
                params![contacts_accounts::PAUSED_KEY, contacts_accounts::LISTS_KEY],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        })
    };
    assert_eq!(count(&env), 2);
    env.run(|c| contacts_accounts::clear_all(c).unwrap());
    assert_eq!(count(&env), 0);
}
