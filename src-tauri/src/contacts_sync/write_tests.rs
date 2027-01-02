// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The write side, on a scripted Google and a throwaway store (spec 12.2): marking, the outbound
//! pass (update, create, delete, labels), the switch and the answers. Every person is invented
//! (example.com addresses, made-up names). A scripted request must match its step's verb, path,
//! query and the body parts it names, so these also pin what PM sends Google, and a write nobody
//! scripted fails the test where it was sent.

use chrono::{DateTime, Duration, Utc};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::answers::{
    self, CollisionAnswer, ConflictAnswer, ConflictRef, DeletedAnswer, LabelDeletedAnswer,
};
use super::fake::{error_body, Answer, Script, Step};
use super::outbound;
use super::pass::{run_pass, Ctl, End, Stop, UndoOpen};
use super::test_support::{
    as_written_before_country_order, changed, contact, groups_page, in_groups, linked_store, page,
    user_group, TestStore, ACCOUNT, ACCT,
};
use super::wire::{PeopleWire, Reply, WireError};
use super::{owes_now, run_turn, turn_is_due, AccountRun, Due, Trigger};
use crate::calendar_editing::Choice;
use crate::contacts_accounts::{self, Acct, SyncMode};
use crate::google::CONTACTS_SCOPE;
use crate::people::{self, outbox, DetailDraft, Person, PersonDraft};
use crate::people_google::plan::{RequestPlan, Verb};

struct Env {
    _dir: tempfile::TempDir,
    store: TestStore,
}

/// An account that is linked, kept in sync, and sending.
fn env() -> Env {
    let (dir, conn) = linked_store();
    contacts_accounts::set_writing_choice(&conn, ACCT, Some(Choice::On)).unwrap();
    contacts_accounts::mark_write_granted(&conn, ACCT).unwrap();
    Env {
        _dir: dir,
        store: TestStore::new(conn),
    }
}

/// A day ago: the first full sync is old enough to be long done, and young enough to need no other.
fn long_ago() -> DateTime<Utc> {
    Utc::now() - Duration::days(1)
}

fn ctl_at(now: DateTime<Utc>) -> Ctl {
    Ctl {
        now,
        force_full: false,
        full_blocked: false,
        scope: Some(CONTACTS_SCOPE.to_string()),
        held: Vec::new(),
    }
}

/// The groups a pass reads before it sends: nothing new.
fn no_new_groups() -> Step {
    Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0"))))
}

/// A pass that ends at its last send: the groups, then `sends`.
fn cut_at(sends: Vec<Step>) -> Vec<Step> {
    std::iter::once(no_new_groups()).chain(sends).collect()
}

/// A whole pass: the groups, `sends`, then the contacts, nothing new in either.
fn then(sends: Vec<Step>) -> Vec<Step> {
    let mut steps = cut_at(sends);
    steps.push(Step::since(
        "s0",
        Answer::Json(page(vec![], None, Some("s0"))),
    ));
    steps
}

/// A pass with nothing to send and nothing new to read.
fn tail() -> Vec<Step> {
    then(vec![])
}

/// A pass that deletes contacts, which goes before everything else.
fn deleting(deletes: Vec<Step>) -> Vec<Step> {
    deletes.into_iter().chain(tail()).collect()
}

impl Env {
    fn run<T>(&self, f: impl FnOnce(&Connection) -> T) -> T {
        self.store.read(f)
    }

    /// One write in a transaction of its own, as a command runs it.
    fn tx<T>(&self, f: impl FnOnce(&Connection) -> crate::error::Result<T>) -> T {
        self.store.read(|c| {
            let tx = c.unchecked_transaction().unwrap();
            let out = f(&tx).unwrap();
            tx.commit().unwrap();
            out
        })
    }

    fn n(&self, sql: &str) -> i64 {
        self.run(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    fn text(&self, sql: &str) -> Option<String> {
        self.run(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    fn person(&self, resource: &str) -> i64 {
        self.run(|c| {
            c.query_row(
                "SELECT person_id FROM person_sources WHERE external_id = ?1",
                params![resource],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    fn source(&self, resource: &str) -> i64 {
        self.run(|c| {
            c.query_row(
                "SELECT id FROM person_sources WHERE external_id = ?1",
                params![resource],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    fn state(&self, resource: &str) -> String {
        self.run(|c| {
            c.query_row(
                "SELECT state FROM person_sources WHERE external_id = ?1",
                params![resource],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    fn dirty(&self, resource: &str) -> bool {
        self.run(|c| {
            c.query_row(
                "SELECT dirty_at IS NOT NULL FROM person_sources WHERE external_id = ?1",
                params![resource],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    /// Save a person with `f` applied to their record, as the editor does.
    fn edit(&self, id: i64, f: impl FnOnce(&mut PersonDraft)) {
        self.run(|c| {
            let p = people::get_person(c, id).unwrap();
            let mut d = draft_of(&p);
            f(&mut d);
            people::update_person(c, id, &d, &p.updated_at).unwrap();
        });
    }

    /// One pass, sending, at `now`.
    async fn pass(&self, steps: Vec<Step>, now: DateTime<Utc>) -> (End, Script) {
        let script = Script::new(steps);
        let end = run_pass(&self.store, &script, ACCOUNT, &ctl_at(now)).await;
        (end, script)
    }

    /// The first full sync of `contacts`, at `long_ago`, reading only.
    async fn seed(&self, contacts: Vec<Value>) {
        let script = Script::new(vec![
            Step::groups(Answer::Json(groups_page(vec![], Some("gt0")))),
            Step::full(Answer::Json(page(contacts, None, Some("s0")))),
        ]);
        let end = run_pass(
            &self.store,
            &script,
            ACCOUNT,
            &Ctl {
                now: long_ago(),
                force_full: false,
                full_blocked: false,
                scope: None,
                held: Vec::new(),
            },
        )
        .await;
        assert_eq!(end.stop, None);
        script.finished();
    }
}

pub(super) fn draft_of(p: &Person) -> PersonDraft {
    PersonDraft {
        display_name: p.display_name.clone(),
        given_name: p.given_name.clone(),
        middle_name: p.middle_name.clone(),
        family_name: p.family_name.clone(),
        name_prefix: p.name_prefix.clone(),
        name_suffix: p.name_suffix.clone(),
        born_on: p.born_on.clone(),
        leap_day: p.leap_day,
        met_where: p.met_where.clone(),
        met_on: p.met_on.clone(),
        notes: p.notes.clone(),
        note_blocks: Vec::new(),
        starred: p.starred,
        details: p
            .details
            .iter()
            .map(|d| DetailDraft {
                id: Some(d.id),
                kind: d.kind.clone(),
                label: d.label.clone(),
                value: d.value.clone(),
                parts: d.parts.clone(),
                from_date: d.from_date.clone(),
                to_date: d.to_date.clone(),
                is_current: d.is_current,
                linked: d.linked.map(|l| l.id),
            })
            .collect(),
    }
}

fn alex() -> Value {
    // An email with an attribute PM doesn't model: an update must keep it.
    let mut p = contact(1, "Alex", "Example", "alex@example.com");
    p["emailAddresses"][0]["displayName"] = json!("Alex at home");
    p
}

fn bo() -> Value {
    contact(2, "Bo", "Sample", "bo@example.com")
}

/// Alex's email, as PM edits it.
fn new_email(draft: &mut PersonDraft) {
    draft.details[0].value = "alex.new@example.com".into();
}

// --- marking ----------------------------------------------------------------------------------------

#[tokio::test]
async fn a_pm_write_to_a_google_field_marks_the_link_and_a_pm_only_one_does_not() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    assert!(!env.dirty("people/c1"), "a read marks nobody");

    // Where they were met is PM's own: nothing owed to Google.
    env.edit(id, |d| d.met_where = "A conference".into());
    assert!(!env.dirty("people/c1"));
    // A change to a field Google holds is.
    env.edit(id, new_email);
    assert!(env.dirty("people/c1"));
}

#[tokio::test]
async fn star_labels_and_merges_mark_the_link_and_the_syncs_own_apply_never_does() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    let (a, b) = (env.person("people/c1"), env.person("people/c2"));
    let clear = |env: &Env| {
        env.run(|c| {
            c.execute("UPDATE person_sources SET dirty_at = NULL", [])
                .unwrap()
        })
    };

    env.run(|c| people::star_people(c, &[a], true).unwrap());
    assert!(env.dirty("people/c1") && !env.dirty("people/c2"));
    clear(&env);

    let label = env.run(|c| people::create_label(c, "Friends").unwrap());
    env.run(|c| people::label_people(c, &[a], label).unwrap());
    assert!(env.dirty("people/c1"));
    clear(&env);
    env.run(|c| people::unlabel_people(c, &[a], label).unwrap());
    assert!(env.dirty("people/c1"));
    clear(&env);

    // Renaming a label marks nobody (the group is owed the name, not the people).
    env.run(|c| people::rename_label(c, label, "Close friends").unwrap());
    assert!(!env.dirty("people/c1"));

    // A merge marks the survivor.
    env.run(|c| {
        let keep = people::merge::MergeChoices {
            name: Some(people::merge::Side::Survivor),
            ..Default::default()
        };
        people::merge::merge_people(c, a, b, &keep).unwrap();
    });
    assert!(env.dirty("people/c1"));
    clear(&env);

    // The sync's own apply: Google changes Alex's name; nobody is marked.
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since(
            "s0",
            Answer::Json(page(
                vec![changed(alex(), 2, |p| {
                    p["names"][0]["givenName"] = json!("Alexander")
                })],
                None,
                Some("s0"),
            )),
        ),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(
        !env.dirty("people/c1"),
        "Google's own change is not PM's to send back"
    );
}

#[tokio::test]
async fn undoing_a_merge_marks_both_people_again() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    let (a, b) = (env.person("people/c1"), env.person("people/c2"));
    let step = env.run(|c| {
        let keep = people::merge::MergeChoices {
            name: Some(people::merge::Side::Survivor),
            ..Default::default()
        };
        people::merge::merge_people(c, a, b, &keep).unwrap().1
    });
    // The merge's own mark may already have been sent: clear it, then take the merge back.
    env.run(|c| {
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap()
    });
    env.run(|c| people::merge::undo_steps(c, &[step]).unwrap());
    assert!(
        env.dirty("people/c1") && env.dirty("people/c2"),
        "both read as they did before the merge, and Google's copies need putting back"
    );
}

#[tokio::test]
async fn an_import_that_fills_a_linked_persons_blank_field_marks_the_link() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    let (a, b) = (env.person("people/c1"), env.person("people/c2"));
    let import = |id: i64, lines: &[&str], label: Option<&str>| {
        let ident = ident_of(&env, id);
        let mut file = format!("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alex Example\r\nUID:{ident}\r\n");
        for l in lines {
            file.push_str(l);
            file.push_str("\r\n");
        }
        file.push_str("END:VCARD\r\n");
        let parsed = people::import::prepare(people::vcard::parse_vcf(file.as_bytes()));
        let options = people::import::ImportOptions {
            label: label.map(str::to_string),
        };
        env.tx(|tx| people::import::commit_in(tx, &parsed.cards, &options));
    };
    // A birthday filling a blank one.
    import(a, &["BDAY:1990-04-05"], None);
    assert_eq!(
        env.text("SELECT birthday FROM people WHERE id = (SELECT person_id FROM person_sources WHERE external_id = 'people/c1')")
            .as_deref(),
        Some("1990-04-05")
    );
    assert!(env.dirty("people/c1"), "the fill is Google's to hear");
    assert!(!env.dirty("people/c2"));
    // A label the import puts on a person.
    env.run(|c| {
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap()
    });
    import(b, &[], Some("Imported"));
    assert!(env.dirty("people/c2"), "so is the label");
}

// --- update -------------------------------------------------------------------------------------------

#[tokio::test]
async fn an_edit_goes_out_as_one_update_that_keeps_what_pm_does_not_model() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, new_email);

    let answer = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "emailAddresses", Answer::Json(answer))
                    .body("/metadata/sources/0/etag", json!("e1-1"))
                    .body("/emailAddresses/0/value", json!("alex.new@example.com"))
                    .body("/emailAddresses/0/displayName", json!("Alex at home"))
                    .body_without("/names"),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(end.report.sent, 1);
    assert!(!env.dirty("people/c1"));
    // R3: the copy PM keeps is Google's answer, with its new etag.
    assert_eq!(
        env.text("SELECT etag FROM person_sources").as_deref(),
        Some("e1-2")
    );
    let snapshot = env.text("SELECT snapshot FROM person_sources").unwrap();
    assert!(snapshot.contains("alex.new@example.com"));
}

/// The whole road of a capitalised label: PM holds "Mobile" (what its editor once saved), the label
/// is edited, the update goes out with Google's own `mobile`, Google's answer comes back, and the
/// next pass has nothing to send and nothing to ask.
#[tokio::test]
async fn a_capitalised_predefined_label_goes_out_as_googles_word_and_then_settles() {
    let number = "+44 7700 900101";
    let with_phone = |ty: &str| {
        let mut p = alex();
        p["phoneNumbers"] = json!([{ "value": number, "type": ty }]);
        p
    };
    let env = env();
    env.seed(vec![with_phone("work")]).await;
    let id = env.person("people/c1");
    env.edit(id, |d| {
        let phone = d.details.iter_mut().find(|x| x.kind == "phone").unwrap();
        phone.label = "Mobile".into();
    });
    assert!(env.dirty("people/c1"));

    let answer = changed(with_phone("work"), 2, |p| {
        p["phoneNumbers"][0]["type"] = json!("mobile")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(with_phone("work"))),
                Step::update("people/c1", "phoneNumbers", Answer::Json(answer))
                    .body("/phoneNumbers/0/type", json!("mobile"))
                    .body("/phoneNumbers/0/value", json!(number)),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(end.report.sent, 1);
    assert!(!env.dirty("people/c1"));
    assert_eq!(
        env.n("SELECT COALESCE(json_array_length(conflicts), 0) FROM person_sources"),
        0
    );

    // Nothing more goes out, and no "Changes to check" question appears for Mobile against mobile.
    let (end, script) = env.pass(tail(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (0, 0));
    assert!(!env.dirty("people/c1"));
    assert_eq!(
        env.n("SELECT COALESCE(json_array_length(conflicts), 0) FROM person_sources"),
        0
    );
    let c = env.run(|c| super::status::changes(c, None).unwrap());
    assert!(c.is_empty(), "no change left to check");
}

#[tokio::test]
async fn nothing_is_sent_unless_the_account_is_sending() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, new_email);
    // Paused: the mark waits, and the pass only reads.
    env.run(|c| contacts_accounts::set_writing_choice(c, ACCT, Some(Choice::Paused)).unwrap());
    let (end, script) = env.pass(tail(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(env.dirty("people/c1"));
    // A token without the write scope reads as off too.
    env.run(|c| contacts_accounts::set_writing_choice(c, ACCT, Some(Choice::On)).unwrap());
    let script = Script::new(tail());
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = Some(crate::google::CONTACTS_READONLY_SCOPE.to_string());
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(env.dirty("people/c1"));
}

#[tokio::test]
async fn writes_are_strictly_sequential_per_account() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    env.edit(env.person("people/c1"), new_email);
    env.edit(env.person("people/c2"), |d| {
        d.details[0].value = "bo.new@example.com".into()
    });
    let a2 = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let b2 = changed(bo(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("bo.new@example.com")
    });
    // One contact is read, written and answered before the next is touched.
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "emailAddresses", Answer::Json(a2)),
                Step::get("people/c2", Answer::Json(bo())),
                Step::update("people/c2", "emailAddresses", Answer::Json(b2)),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(end.report.sent, 2);
}

#[tokio::test]
async fn one_stuck_contact_does_not_hold_back_the_others() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    env.edit(env.person("people/c1"), new_email);
    env.edit(env.person("people/c2"), |d| {
        d.details[0].value = "bo.new@example.com".into()
    });
    let b2 = changed(bo(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("bo.new@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update(
                    "people/c1",
                    "emailAddresses",
                    Answer::Status(400, error_body(400, "INVALID_ARGUMENT", "badRequest")),
                ),
                Step::get("people/c2", Answer::Json(bo())),
                Step::update("people/c2", "emailAddresses", Answer::Json(b2)),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (1, 1));
    assert!(env.dirty("people/c1"), "the refused one waits");
    assert!(!env.dirty("people/c2"));
}

#[tokio::test]
async fn nothing_is_sent_for_a_trashed_person_and_a_restore_resumes_the_write() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, new_email);
    env.run(|c| people::trash_people(c, &[id], &[]).unwrap());
    let (end, script) = env.pass(tail(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(env.dirty("people/c1"));

    env.run(|c| people::restore_people(c, &[id]).unwrap());
    let a2 = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "emailAddresses", Answer::Json(a2)),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(!env.dirty("people/c1"));
}

/// The list the turn began with said nobody was held; the user merged this person while the pass was
/// already running. Asked again before the send, nothing goes and the mark waits.
#[tokio::test]
async fn a_merge_made_while_the_pass_runs_is_held_before_its_send() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, new_email);
    env.store.hold_now(vec![id]);
    let script = Script::new(tail());
    let ctl = ctl_at(Utc::now());
    assert!(ctl.held.is_empty());
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(end.report.sent, 0);
    assert!(env.dirty("people/c1"));
}

#[tokio::test]
async fn nothing_is_sent_while_a_merge_undo_strip_is_showing() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, new_email);
    let script = Script::new(tail());
    let mut ctl = ctl_at(Utc::now());
    ctl.held = vec![id];
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(env.dirty("people/c1"));
}

/// The bulk merge ("Nothing differs") the way the command runs it: one Undo for every pair, shelved
/// with the store's epoch, and the pass told which people the shelf still holds.
#[tokio::test]
async fn a_bulk_merge_marks_every_link_and_nothing_is_sent_until_its_undo_has_gone() {
    use crate::people::merge::{UndoShelf, UNDO_HOLD};
    use std::time::{Duration as Wait, Instant};

    let env = env();
    // Two copies of one person: the second also holds a number, so nothing differs (a merge drops
    // nothing) and the first copy's Google contact is owed the number.
    let mut twin = contact(3, "Alex", "Example", "alex@example.com");
    twin["phoneNumbers"] = json!([{ "value": "555-0101", "type": "mobile" }]);
    env.seed(vec![alex(), twin.clone()]).await;
    let (a, b) = (env.person("people/c1"), env.person("people/c3"));
    assert!(!env.dirty("people/c1") && !env.dirty("people/c3"));

    let (done, steps) = env.run(|c| people::merge::merge_identical_pairs(c, &[(a, b)]).unwrap());
    assert_eq!(done.merged, 1);
    assert_eq!(
        env.person("people/c1"),
        env.person("people/c3"),
        "both Google contacts now belong to the survivor"
    );
    assert!(
        env.dirty("people/c1") && env.dirty("people/c3"),
        "the bulk merge marks every link it moved"
    );

    let mut shelf = UndoShelf::default();
    let (epoch, shown_at) = (7, Instant::now());
    shelf.put(epoch, steps, shown_at).expect("a token");

    // The Undo strip is showing: a pass reads and sends nothing, and both marks wait.
    let script = Script::new(tail());
    let mut ctl = ctl_at(Utc::now());
    ctl.held = shelf.held_people(epoch, shown_at + Wait::from_secs(1));
    assert!(!ctl.held.is_empty());
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(end.report.sent, 0);
    assert!(env.dirty("people/c1") && env.dirty("people/c3"));

    // The strip has gone (its hold is up): the next pass sends, the first copy's contact getting
    // the number and the second, which already has it, no change.
    let after = shown_at + UNDO_HOLD + Wait::from_secs(1);
    let mut ctl = ctl_at(Utc::now());
    ctl.held = shelf.held_people(epoch, after);
    assert!(ctl.held.is_empty());
    let a2 = changed(alex(), 2, |p| {
        p["phoneNumbers"] = json!([{ "value": "555-0101", "type": "mobile" }])
    });
    let script = Script::new(then(vec![
        Step::get("people/c1", Answer::Json(alex())),
        Step::update("people/c1", "phoneNumbers", Answer::Json(a2))
            .body("/phoneNumbers/0/value", json!("555-0101")),
        Step::get("people/c3", Answer::Json(twin)),
    ]));
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    // Both marks are settled; the script allows one update only, so the second contact was read and
    // found to agree.
    assert_eq!(end.report.sent, 2);
    assert!(!env.dirty("people/c1") && !env.dirty("people/c3"));
}

#[tokio::test]
async fn a_stale_etag_rereads_once_then_becomes_a_conflict() {
    let env = env();
    env.seed(vec![alex()]).await;
    env.edit(env.person("people/c1"), new_email);
    let stale = || {
        Answer::Status(
            400,
            error_body(400, "FAILED_PRECONDITION", "failedPrecondition"),
        )
    };
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "emailAddresses", stale()),
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "emailAddresses", stale()),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    // Asked once more, not forever; the user decides.
    assert_eq!(script.count(Verb::Patch), 2);
    assert_eq!(
        env.n("SELECT json_array_length(conflicts) FROM person_sources"),
        1
    );
    assert!(!env.dirty("people/c1"));
    // PM's row still pairs with Google's item, so the open question finds it: a pairing reset to the
    // new value would leave "Use Google's" adding a second email beside PM's.
    let link = env.n("SELECT id FROM person_sources");
    let alex = env.person("people/c1");
    let keys = env.run(|c| people::pairs::keys_of(c, alex, link).unwrap());
    let old = crate::people::fold::value_key("email", "alex@example.com", None);
    assert_eq!(keys.into_values().collect::<Vec<_>>(), [old]);
    let c: Vec<super::status::ChangeItem> = env.run(|c| super::status::changes(c, None).unwrap());
    let super::status::ChangeItem::Conflicts {
        conflicts,
        source_id,
        ..
    } = &c[0]
    else {
        panic!("expected a conflict");
    };
    let which = ConflictRef {
        field: conflicts[0].field.clone(),
        item_key: conflicts[0].item_key.clone(),
        attribute: conflicts[0].attribute.clone(),
    };
    let id = env.person("people/c1");
    env.tx(|tx| answers::answer_conflict(tx, *source_id, &which, ConflictAnswer::UseGoogle));
    assert_eq!(only_email(&env, id), vec!["alex@example.com".to_string()]);
}

/// A note longer than PM keeps can't be written without losing its tail: "Keep PM's" keeps PM's text
/// in PM, and it is neither sent nor asked about again.
#[tokio::test]
async fn keeping_pms_note_over_a_longer_one_at_google_is_an_answer_for_good() {
    let env = env();
    let mut long = alex();
    long["biographies"] = json!([{ "value": "x".repeat(crate::people::NOTES_MAX + 1),
        "contentType": "TEXT_PLAIN" }]);
    env.seed(vec![long.clone()]).await;
    let id = env.person("people/c1");
    env.edit(id, |d| d.notes = "Short".into());
    let read = || then(vec![Step::get("people/c1", Answer::Json(long.clone()))]);
    let (end, script) = env.pass(read(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    let c: Vec<super::status::ChangeItem> = env.run(|c| super::status::changes(c, None).unwrap());
    let super::status::ChangeItem::Conflicts {
        conflicts,
        source_id,
        ..
    } = &c[0]
    else {
        panic!("expected a question");
    };
    assert!(conflicts[0].unwritable);
    let which = ConflictRef {
        field: conflicts[0].field.clone(),
        item_key: None,
        attribute: None,
    };
    env.tx(|tx| answers::answer_conflict(tx, *source_id, &which, ConflictAnswer::KeepPm));
    let (end, script) = env.pass(read(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(script.count(Verb::Patch), 0);
    assert!(!env.dirty("people/c1"));
    let open = env.run(|c| super::status::changes(c, None).unwrap());
    assert!(open.is_empty());
}

#[tokio::test]
async fn a_stale_etag_that_clears_on_the_second_read_is_sent() {
    let env = env();
    env.seed(vec![alex()]).await;
    env.edit(env.person("people/c1"), new_email);
    let a2 = changed(alex(), 3, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let moved = changed(alex(), 2, |p| {
        p["names"][0]["givenName"] = json!("Alexander")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update(
                    "people/c1",
                    "emailAddresses",
                    Answer::Status(
                        400,
                        error_body(400, "FAILED_PRECONDITION", "failedPrecondition"),
                    ),
                ),
                // Google moved the contact meanwhile: its change merges in, and the edit goes.
                Step::get("people/c1", Answer::Json(moved)),
                Step::update("people/c1", "emailAddresses", Answer::Json(a2))
                    .body("/metadata/sources/0/etag", json!("e1-2")),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.text("SELECT given_name FROM people").as_deref(),
        Some("Alexander")
    );
    assert!(!env.dirty("people/c1"));
}

#[tokio::test]
async fn an_update_to_a_contact_deleted_meanwhile_marks_it_gone() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    env.edit(env.person("people/c1"), new_email);
    env.edit(env.person("people/c2"), |d| {
        d.details[0].value = "bo.new@example.com".into()
    });
    let gone = || Answer::Status(404, error_body(404, "NOT_FOUND", "notFound"));
    let (end, script) = env
        .pass(
            then(vec![
                // Gone on the read.
                Step::get("people/c1", gone()),
                // Gone on the write.
                Step::get("people/c2", Answer::Json(bo())),
                Step::update("people/c2", "emailAddresses", gone()),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    for resource in ["people/c1", "people/c2"] {
        assert_eq!(env.state(resource), "gone");
        assert!(!env.dirty(resource));
    }
    // PM keeps the edits, creates nothing, and asks.
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 2);
    assert_eq!(
        env.run(|c| super::status::changes(c, None).unwrap().len()),
        2,
        "each is a change to check"
    );
}

#[tokio::test]
async fn a_write_google_partly_ignored_becomes_pm_only() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, |d| d.born_on = Some("1990-04-05".into()));
    // Google answers without the birthday: it didn't keep it.
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update(
                    "people/c1",
                    "birthdays",
                    Answer::Json(changed(alex(), 2, |_| {})),
                ),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    let kept = env.run(|c| people::sources::sources_of(c, id).unwrap());
    assert_eq!(kept[0].didnt_keep, vec!["birthday".to_string()]);
    // PM keeps its value, and edits to that field aren't sent again.
    assert_eq!(
        env.text("SELECT birthday FROM people").as_deref(),
        Some("1990-04-05")
    );
    env.edit(id, |d| d.born_on = Some("1990-04-06".into()));
    // The contact is read (the person is marked), but nothing is sent for that field.
    let (end, script) = env
        .pass(
            then(vec![Step::get(
                "people/c1",
                Answer::Json(changed(alex(), 2, |_| {})),
            )]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(script.count(Verb::Patch), 0);
    assert!(!env.dirty("people/c1"));
}

/// A school from a year or from a month reaches Google, which keeps no year alone and gives a month back as its
/// first day. Neither reads as Google not keeping the school: a later change to it still goes.
#[tokio::test]
async fn a_school_goes_with_the_dates_google_can_keep() {
    for (from, there) in [
        ("2026", None),
        (
            "2026-09",
            Some(json!({ "year": 2026, "month": 9, "day": 1 })),
        ),
    ] {
        let env = env();
        env.seed(vec![alex()]).await;
        let (id, source) = (env.person("people/c1"), env.source("people/c1"));
        env.edit(id, |d| {
            d.details.push(DetailDraft {
                kind: "school".into(),
                value: "Example College".into(),
                from_date: Some(from.into()),
                is_current: true,
                ..DetailDraft::default()
            });
        });
        let with = |title: Option<&str>, version: u32| {
            changed(alex(), version, |p| {
                let mut school =
                    json!({ "name": "Example College", "type": "school", "current": true });
                if let Some(date) = &there {
                    school["startDate"] = date.clone();
                }
                if let Some(title) = title {
                    school["title"] = json!(title);
                }
                p["organizations"] = json!([school]);
            })
        };
        let sent = Step::update("people/c1", "organizations", Answer::Json(with(None, 2)));
        let sent = match &there {
            Some(_) => sent.body(
                "/organizations/0/startDate",
                json!({ "year": 2026, "month": 9 }),
            ),
            None => sent.body_without("/organizations/0/startDate"),
        };
        let steps = vec![Step::get("people/c1", Answer::Json(alex())), sent];
        let (end, script) = env.pass(then(steps), Utc::now()).await;
        assert_eq!((end.stop, end.report.send_failed), (None, 0));
        script.finished();
        assert!(!env.dirty("people/c1"), "{from}");
        let only_in_pm = env.run(|c| outbox::pm_only_fields(c, source).unwrap());
        assert!(only_in_pm.is_empty(), "{from}: {only_in_pm:?}");

        // Marked again with nothing new, it is read and left.
        env.edit(id, |d| d.details[1].from_date = None);
        env.edit(id, |d| d.details[1].from_date = Some(from.into()));
        let steps = vec![Step::get("people/c1", Answer::Json(with(None, 2)))];
        let (_, script) = env.pass(then(steps), Utc::now()).await;
        script.finished();
        assert!(!env.dirty("people/c1"), "{from}");

        env.edit(id, |d| {
            d.details[1].parts = Some(json!({ "field": "Maths" }))
        });
        let steps = vec![
            Step::get("people/c1", Answer::Json(with(None, 2))),
            Step::update(
                "people/c1",
                "organizations",
                Answer::Json(with(Some("Maths"), 3)),
            )
            .body("/organizations/0/title", json!("Maths")),
        ];
        let (_, script) = env.pass(then(steps), Utc::now()).await;
        script.finished();
        assert!(!env.dirty("people/c1"), "{from}");
        assert_eq!(
            env.text("SELECT from_date FROM person_details WHERE kind = 'school'")
                .as_deref(),
            Some(from),
            "PM keeps its own date"
        );
    }
}

/// A date of its own: a month goes, comes back as its first day and is that date from then on; a year alone
/// is PM's and nothing is sent for it. Neither is given up on.
#[tokio::test]
async fn a_date_goes_unless_only_its_year_is_known() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    let date = |value: &str| DetailDraft {
        kind: "date".into(),
        label: "Anniversary".into(),
        value: value.into(),
        ..DetailDraft::default()
    };
    env.edit(id, |d| d.details.extend([date("2021"), date("2019-06")]));
    let with = |label: &str, version: u32| {
        changed(alex(), version, |p| {
            p["events"] =
                json!([{ "date": { "year": 2019, "month": 6, "day": 1 }, "type": label }]);
        })
    };
    let settled = |what: &str| {
        assert!(!env.dirty("people/c1"), "{what}");
        let given_up = env.run(|c| outbox::pm_only_fields(c, source).unwrap());
        assert!(given_up.is_empty(), "{what}: {given_up:?}");
        let dates = "SELECT group_concat(value) FROM (SELECT value FROM person_details \
                      WHERE kind = 'date' ORDER BY value)";
        assert_eq!(env.text(dates).as_deref(), Some("2019-06,2021"), "{what}");
    };
    let steps = vec![
        Step::get("people/c1", Answer::Json(alex())),
        Step::update("people/c1", "events", Answer::Json(with("Anniversary", 2)))
            .body("/events/0/date", json!({ "year": 2019, "month": 6 }))
            .body_without("/events/1"),
    ];
    let (end, script) = env.pass(then(steps), Utc::now()).await;
    assert_eq!((end.stop, end.report.send_failed), (None, 0));
    script.finished();
    settled("sent");

    // As an older version left it: the month's own keys, and a kind marked as one Google doesn't keep.
    let keys = "SELECT value_key || ' ' || src_key FROM person_details WHERE value = '2019-06'";
    let now = env.text(keys);
    env.run(|c| {
        let old = "UPDATE person_details SET value_key = value, \
                    src_key = replace(src_key, '2019-06-01', value) WHERE value = '2019-06'";
        c.execute(old, []).unwrap();
        outbox::add_pm_only(c, source, &["school".to_string()]).unwrap()
    });
    assert_ne!(env.text(keys), now);
    assert_eq!(env.run(|c| outbox::retry_dated_entries(c).unwrap()), 1);
    assert_eq!(env.text(keys), now);
    assert!(env.dirty("people/c1"));

    // Something else changes: the dates are read and left.
    env.edit(id, |d| d.met_where = "A climbing wall".into());
    env.run(|c| {
        c.execute(
            "UPDATE person_sources SET dirty_at = '2026-12-28T10:00:00.000Z'",
            [],
        )
        .unwrap()
    });
    let steps = vec![Step::get("people/c1", Answer::Json(with("Anniversary", 2)))];
    let (_, script) = env.pass(then(steps), Utc::now()).await;
    script.finished();
    settled("read");

    // Its label is a change Google can take, on the date it has.
    env.edit(id, |d| {
        let month = d.details.iter_mut().find(|d| d.value == "2019-06");
        month.unwrap().label = "First met".into();
    });
    let steps = vec![
        Step::get("people/c1", Answer::Json(with("Anniversary", 2))),
        Step::update("people/c1", "events", Answer::Json(with("First met", 3)))
            .body("/events/0/type", json!("First met"))
            .body_without("/events/1"),
    ];
    let (_, script) = env.pass(then(steps), Utc::now()).await;
    script.finished();
    settled("relabelled");

    // Cut to its year in PM, it stays in Google as it was.
    env.edit(id, |d| {
        let month = d.details.iter_mut().find(|d| d.value == "2019-06");
        month.unwrap().value = "2019".into();
    });
    for what in ["cut to its year", "read once more"] {
        env.run(|c| {
            c.execute(
                "UPDATE person_sources SET dirty_at = '2026-12-28T10:00:00.000Z'",
                [],
            )
            .unwrap()
        });
        let steps = vec![Step::get("people/c1", Answer::Json(with("First met", 3)))];
        let (_, script) = env.pass(then(steps), Utc::now()).await;
        script.finished();
        assert!(!env.dirty("people/c1"), "{what}");
        let dates = "SELECT group_concat(value) FROM (SELECT value FROM person_details \
                      WHERE kind = 'date' ORDER BY value)";
        assert_eq!(env.text(dates).as_deref(), Some("2019,2021"), "{what}");
    }

    // Nor does it go when something else does, and it is still that date of Google's afterwards.
    let noted = |note: &str, version: u32| {
        let mut p = with("Married", version);
        p["biographies"] = json!([{ "value": note, "contentType": "TEXT_PLAIN" }]);
        p
    };
    let year = |d: &&mut DetailDraft| d.value == "2019";
    env.edit(id, |d| {
        d.notes = "Tea".into();
        d.details.iter_mut().find(year).unwrap().label = "Married".into();
    });
    let steps = vec![
        Step::get("people/c1", Answer::Json(with("First met", 3))),
        Step::update(
            "people/c1",
            "events,biographies",
            Answer::Json(noted("Tea", 4)),
        )
        .body(
            "/events/0/date",
            json!({ "year": 2019, "month": 6, "day": 1 }),
        )
        .body_without("/events/1"),
    ];
    let (_, script) = env.pass(then(steps), Utc::now()).await;
    script.finished();
    let given_up = env.run(|c| outbox::pm_only_fields(c, source).unwrap());
    assert!(
        !env.dirty("people/c1") && given_up.is_empty(),
        "{given_up:?}"
    );

    // Known in full after all, it is a change to that date.
    env.edit(id, |d| {
        d.details.iter_mut().find(year).unwrap().value = "2019-07-02".into();
    });
    let mut full = noted("Tea", 5);
    full["events"][0]["date"] = json!({ "year": 2019, "month": 7, "day": 2 });
    let steps = vec![
        Step::get("people/c1", Answer::Json(noted("Tea", 4))),
        Step::update("people/c1", "events", Answer::Json(full))
            .body(
                "/events/0/date",
                json!({ "year": 2019, "month": 7, "day": 2 }),
            )
            .body_without("/events/1"),
    ];
    let (_, script) = env.pass(then(steps), Utc::now()).await;
    script.finished();
    assert!(!env.dirty("people/c1"));
}

/// Dates an older PM gave up on stay so where one was cut to its year since: which of Google's it was is no
/// longer known, and sending would remove that one.
#[tokio::test]
async fn a_date_cut_to_its_year_while_given_up_on_removes_nothing() {
    // (A date known by its month is tried again.)
    for (now, left) in [
        ("2019", &["date"][..]),
        ("2020", &["date"]),
        ("2019-06", &[]),
    ] {
        let env = env();
        let mut there = alex();
        there["events"] = json!([{ "date": { "year": 2019, "month": 6, "day": 1 } }]);
        env.seed(vec![there]).await;
        let (id, source) = (env.person("people/c1"), env.source("people/c1"));
        env.edit(id, |d| {
            let date = d.details.iter_mut().find(|d| d.kind == "date");
            date.unwrap().value = now.into();
        });
        env.tx(|tx| outbox::add_pm_only(tx, source, &["date".into(), "work".into()]));
        assert_eq!(env.run(|c| outbox::retry_dated_entries(c).unwrap()), 1);
        assert_eq!(
            env.run(|c| outbox::pm_only_fields(c, source).unwrap()),
            left,
            "{now}"
        );
    }
}

/// Alex at a school PM dates by a year, as Google has it: `name`, and no date.
async fn alex_at_school(env: &Env) -> impl Fn(&str, u32) -> Value {
    let at = |name: &str, version: u32| {
        changed(alex(), version, |p| {
            p["organizations"] = json!([{ "name": name, "type": "school" }]);
        })
    };
    env.seed(vec![at("Example College", 1)]).await;
    env.edit(env.person("people/c1"), |d| {
        d.details[1].from_date = Some("2026".into());
    });
    at
}

fn school(env: &Env) -> (Option<String>, Option<String>) {
    let read = |what: &str| {
        env.text(&format!(
            "SELECT {what} FROM person_details WHERE kind = 'school'"
        ))
    };
    (read("value"), read("from_date"))
}

/// A date only PM has is no edit of the school Google renames: the new name comes in, and the date stays.
#[tokio::test]
async fn a_school_renamed_at_google_keeps_pms_year_and_asks_nothing() {
    let env = env();
    let at = alex_at_school(&env).await;
    let get = Step::get("people/c1", Answer::Json(at("Example Academy", 2)));
    let (end, script) = env.pass(then(vec![get]), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE conflicts IS NOT NULL"),
        0
    );
    let want = (Some("Example Academy".into()), Some("2026".into()));
    assert_eq!(school(&env), want);
    assert!(!env.dirty("people/c1"));

    // It is that school from here on: one renamed in PM is renamed there, not taken out and put in anew.
    env.edit(env.person("people/c1"), |d| {
        d.details[1].value = "Example University".into();
    });
    let held = |name: &str, version: u32| {
        changed(at(name, version), version, |p| {
            p["organizations"][0]["costCenter"] = json!("CC-1");
        })
    };
    let steps = vec![
        Step::get("people/c1", Answer::Json(held("Example Academy", 2))),
        Step::update(
            "people/c1",
            "organizations",
            Answer::Json(held("Example University", 3)),
        )
        .body("/organizations/0/costCenter", json!("CC-1")),
    ];
    let (_, script) = env.pass(then(steps), Utc::now()).await;
    script.finished();
    assert!(!env.dirty("people/c1"));
}

/// The field of study changed in PM and the name at Google: that is asked, and Google's answer leaves the year.
#[tokio::test]
async fn taking_googles_school_leaves_pms_year() {
    let env = env();
    let at = alex_at_school(&env).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.edit(id, |d| {
        d.details[1].parts = Some(json!({ "field": "Maths" }))
    });
    let get = Step::get("people/c1", Answer::Json(at("Example Academy", 2)));
    env.pass(then(vec![get]), Utc::now()).await;
    let kept = env.text("SELECT conflicts FROM person_sources").unwrap();
    let asked: Value = serde_json::from_str(&kept).unwrap();
    let which = ConflictRef {
        field: "school".into(),
        item_key: asked[0]["item_key"].as_str().map(str::to_string),
        attribute: None,
    };
    env.tx(|tx| answers::answer_conflict(tx, source, &which, ConflictAnswer::UseGoogle));
    let want = (Some("Example Academy".into()), Some("2026".into()));
    assert_eq!(school(&env), want);
}

/// iCloud has no place for when a job began or that it ended, so its answer to a question is no word on them.
#[tokio::test]
async fn taking_iclouds_job_leaves_when_it_was_and_that_it_ended() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.edit(id, |d| {
        d.details.push(DetailDraft {
            kind: "work".into(),
            value: "Example Works".into(),
            from_date: Some("2019-03".into()),
            to_date: Some("2022".into()),
            ..DetailDraft::default()
        });
    });
    let which = ConflictRef {
        field: "work".into(),
        item_key: Some(crate::people::fold::value_key(
            "work",
            "Example Works",
            None,
        )),
        attribute: None,
    };
    let asked = json!([{ "field": "work", "item_key": which.item_key, "pm": { "kind": "work",
        "value": "Example Works" }, "google": { "kind": "work", "value": "Example Bakery",
        "is_current": true }, "seen_at": "2026-12-28T10:00:00Z" }]);
    env.run(|c| {
        c.execute(
            "UPDATE person_sources SET provider = 'icloud', conflicts = ?1, snapshot = NULL",
            params![asked.to_string()],
        )
        .unwrap()
    });
    env.tx(|tx| answers::answer_conflict(tx, source, &which, ConflictAnswer::UseGoogle));
    let job = env.run(|c| people::get_person(c, id).unwrap()).details;
    let job = job.iter().find(|d| d.kind == "work").unwrap();
    assert_eq!(job.value, "Example Bakery");
    assert_eq!(job.from_date.as_deref(), Some("2019-03"));
    assert_eq!(job.to_date.as_deref(), Some("2022"));
    assert!(!job.is_current);
}

/// A school an older PM stopped sending over its month is sent again, once; what Google refused is not.
#[tokio::test]
async fn a_school_given_up_on_over_its_month_is_tried_once_more() {
    let env = env();
    let _ = alex_at_school(&env).await;
    let source = env.source("people/c1");
    let given_up = || {
        env.tx(|tx| outbox::add_pm_only(tx, source, &["birthday".into(), "school".into()]));
        env.run(|c| {
            c.execute("UPDATE person_sources SET dirty_at = NULL", [])
                .unwrap()
        });
    };
    let left = || env.run(|c| outbox::pm_only_fields(c, source).unwrap());
    given_up();
    assert_eq!(env.run(|c| outbox::retry_dated_entries(c).unwrap()), 1);
    assert_eq!(left(), ["birthday"]);
    assert!(env.dirty("people/c1"));
    given_up();
    assert_eq!(env.run(|c| outbox::retry_dated_entries(c).unwrap()), 0);
    assert_eq!(left(), ["birthday", "school"]);
    assert!(!env.dirty("people/c1"));
}

#[tokio::test]
async fn an_open_conflict_keeps_a_partly_ignored_write_from_turning_a_field_pm_only() {
    let env = env();
    let (id, source, _which) = conflicted(&env).await;
    env.edit(id, |d| d.born_on = Some("1990-04-05".into()));
    // Google answers without the birthday, as in the plain case; but the email conflict is still
    // open, so PM and the reply differ for another reason and nothing is said about the birthday.
    let theirs = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.g@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(theirs.clone())),
                Step::update("people/c1", "birthdays", Answer::Json(theirs)),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(script.count(Verb::Patch), 1, "the birthday was sent");
    let kept = env.run(|c| people::sources::sources_of(c, id).unwrap());
    assert!(kept[0].didnt_keep.is_empty());
    assert!(env
        .run(|c| outbox::pm_only_fields(c, source).unwrap())
        .is_empty());
}

/// An address PM stored before countries had an order of their own is still Google's address once
/// Google's copy is composed the new way: an edit of something else sends only that, and the address
/// is never taken for one Google wouldn't keep, which would stop PM sending its changes for good.
#[tokio::test]
async fn an_address_from_before_the_country_order_is_not_sent_or_given_up_on() {
    let env = env();
    let mut alex = contact(1, "Alex", "Example", "alex@example.com");
    alex["addresses"] =
        json!([{ "region": "Almaty Region", "country": "Kazakhstan", "type": "home" }]);
    env.seed(vec![alex.clone()]).await;
    env.run(as_written_before_country_order);
    let noted = |v: u32, text: &str| {
        let text = text.to_string();
        changed(alex.clone(), v, move |p| {
            p["biographies"] = json!([{ "value": text, "contentType": "TEXT_PLAIN" }]);
        })
    };
    // Google changes a note, so the copy PM keeps is composed the new way from here on.
    let mut steps = cut_at(vec![]);
    let theirs = page(vec![noted(2, "Met in May")], None, Some("s0"));
    steps.push(Step::since("s0", Answer::Json(theirs)));
    let (end, script) = env.pass(steps, Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();

    let id = env.person("people/c1");
    env.edit(id, |d| d.notes = "Met in June".into());
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(noted(2, "Met in May"))),
                Step::update(
                    "people/c1",
                    "biographies",
                    Answer::Json(noted(3, "Met in June")),
                )
                .body_without("/addresses"),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    let source = env.source("people/c1");
    assert!(env
        .run(|c| outbox::pm_only_fields(c, source).unwrap())
        .is_empty());
    assert_eq!(
        env.text("SELECT value FROM person_details WHERE kind = 'address'")
            .as_deref(),
        Some("Almaty Region\nKazakhstan")
    );
}

#[tokio::test]
async fn forgetting_an_accounts_links_drops_its_owed_label_ops_and_pm_only_entries() {
    let env = env();
    let label = linked_label_with(&env, "Climbing", "77", vec![alex()]).await;
    let source = env.source("people/c1");
    env.run(|c| people::rename_label(c, label, "Bouldering").unwrap());
    env.run(|c| outbox::add_pm_only(c, source, &["birthday".to_string()]).unwrap());
    assert_eq!(env.run(|c| outbox::label_ops(c, ACCOUNT).unwrap()).len(), 1);
    assert!(!env
        .run(|c| outbox::pm_only_fields(c, source).unwrap())
        .is_empty());
    env.tx(|tx| people::sources::forget_account_links_in(tx, ACCOUNT));
    assert!(env
        .run(|c| outbox::label_ops(c, ACCOUNT).unwrap())
        .is_empty());
    assert!(env
        .run(|c| outbox::pm_only_fields(c, source).unwrap())
        .is_empty());
}

// --- create ---------------------------------------------------------------------------------------------

fn new_person(env: &Env, given: &str) -> i64 {
    env.run(|c| {
        people::create_person(
            c,
            &PersonDraft {
                given_name: given.into(),
                family_name: "Newcomer".into(),
                details: vec![DetailDraft {
                    kind: "email".into(),
                    value: format!("{}@example.com", given.to_lowercase()),
                    ..Default::default()
                }],
                ..Default::default()
            },
        )
        .unwrap()
    })
}

fn waiting_create(env: &Env, person: i64) -> i64 {
    env.tx(|tx| outbox::add_pending_create(tx, person, ACCOUNT));
    env.run(|c| {
        c.query_row(
            "SELECT id FROM person_sources WHERE person_id = ?1 AND state = 'pending_create'",
            params![person],
            |r| r.get(0),
        )
        .unwrap()
    })
}

fn ident_of(env: &Env, person: i64) -> String {
    env.run(|c| {
        c.query_row(
            "SELECT uid FROM people WHERE id = ?1",
            params![person],
            |r| r.get(0),
        )
        .unwrap()
    })
}

/// Google's answer to a create: contact `n` carrying the person's `pm.uid`.
fn created(n: u32, given: &str, ident: &str) -> Value {
    let mut p = contact(
        n,
        given,
        "Newcomer",
        &format!("{}@example.com", given.to_lowercase()),
    );
    p["clientData"] = json!([{ "key": "pm.uid", "value": ident }]);
    p
}

#[tokio::test]
async fn a_new_person_waits_then_is_created_once_and_the_reply_links_it() {
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    let source = waiting_create(&env, id);
    // Waiting to send: dirty, and no id.
    assert_eq!(
        env.n(&format!(
            "SELECT dirty_at IS NOT NULL FROM person_sources WHERE id = {source}"
        )),
        1
    );
    let ident = ident_of(&env, id);
    let (end, script) = env
        .pass(
            then(vec![Step::create(Answer::Json(created(7, "Nia", &ident)))
                .body("/clientData/0/key", json!("pm.uid"))
                .body("/clientData/0/value", json!(ident))
                .body(
                    "/memberships/0/contactGroupMembership/contactGroupResourceName",
                    json!("contactGroups/myContacts"),
                )]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c7"), "linked");
    assert!(!env.dirty("people/c7"));
    // PM is no richer by a second person.
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

#[tokio::test]
async fn an_unsent_create_goes_out_once_and_a_lost_answer_is_not_resent() {
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    let source = waiting_create(&env, id);
    // The request goes and no answer comes back.
    let lost = cut_at(vec![Step::create(Answer::Lost)]);
    let (end, script) = env.pass(lost, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    script.finished();
    let row = |col: &str| {
        env.n(&format!(
            "SELECT {col} IS NOT NULL FROM person_sources WHERE id = {source}"
        )) == 1
    };
    assert!(!row("dirty_at"), "sent: no longer waiting");
    assert!(row("synced_at"), "and when it was sent is kept");
    // Later passes send nothing: no second create.
    for _ in 0..2 {
        let (end, script) = env.pass(tail(), Utc::now()).await;
        assert_eq!(end.stop, None);
        script.finished();
        assert_eq!(script.count(Verb::Post), 0);
    }
}

#[tokio::test]
async fn a_create_refused_before_it_applied_stays_waiting() {
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    let source = waiting_create(&env, id);
    let busy = Answer::Status(
        429,
        error_body(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"),
    );
    let refused = cut_at(vec![Step::create(busy)]);
    let (end, script) = env.pass(refused, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Busy));
    script.finished();
    assert_eq!(
        env.n(&format!("SELECT dirty_at IS NOT NULL AND synced_at IS NULL FROM person_sources WHERE id = {source}")),
        1
    );
}

#[tokio::test]
async fn a_listing_taken_too_soon_after_a_create_does_not_count_as_having_looked() {
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    waiting_create(&env, id);
    let lost = cut_at(vec![Step::create(Answer::Lost)]);
    let (end, script) = env.pass(lost, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    script.finished();
    let sent: DateTime<Utc> = DateTime::parse_from_rfc3339(
        &env.text("SELECT synced_at FROM person_sources WHERE state = 'pending_create'")
            .unwrap(),
    )
    .unwrap()
    .with_timezone(&Utc);
    let listed_at = |when: DateTime<Utc>| {
        env.run(|c| {
            let mut cur = super::cursor::load(c, ACCOUNT).unwrap();
            cur.full_at = Some(when.to_rfc3339());
            super::cursor::store(c, ACCOUNT, &cur).unwrap();
        })
    };
    let due = |now: DateTime<Utc>| env.run(|c| outbound::lost_create_due(c, ACCOUNT, now).unwrap());
    let later = sent + Duration::minutes(20);

    // Some other full listing, five minutes after the send: Google's feed may not have it yet.
    listed_at(sent + Duration::minutes(5));
    assert!(due(later), "the early listing is not a look");
    // One a quarter of an hour after the send is.
    listed_at(sent + Duration::minutes(16));
    assert!(!due(later));
}

#[tokio::test]
async fn a_lost_create_triggers_one_full_listing_after_fifteen_minutes() {
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    waiting_create(&env, id);
    let ident = ident_of(&env, id);
    let lost = cut_at(vec![Step::create(Answer::Lost)]);
    let (end, script) = env.pass(lost, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    script.finished();

    // Five minutes on: an ordinary pass.
    let (end, script) = env.pass(tail(), Utc::now() + Duration::minutes(5)).await;
    assert!(end.stop.is_none() && !end.report.full);
    script.finished();

    // Sixteen minutes on: one full listing, and it finds the contact by its `pm.uid`.
    let at = Utc::now() + Duration::minutes(16);
    let (end, script) = env
        .pass(
            vec![
                Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
                Step::full(Answer::Json(page(
                    vec![created(7, "Nia", &ident)],
                    None,
                    Some("s1"),
                ))),
            ],
            at,
        )
        .await;
    assert!(end.stop.is_none() && end.report.full);
    script.finished();
    assert_eq!(env.state("people/c7"), "linked");
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people"),
        1,
        "linked, not re-imported"
    );
}

/// The pass that creates a contact also runs a full listing (another create was lost, so it is due),
/// and Google's feed doesn't show the new contact yet (writes take minutes to reach it). It must not
/// be read as deleted: it stays linked, with nothing under "Changes to check", and a later listing
/// that does show it changes nothing.
#[tokio::test]
async fn a_contact_created_in_the_pass_is_not_marked_gone_by_that_passs_full_listing() {
    let env = env();
    env.seed(vec![]).await;
    let nia = new_person(&env, "Nia");
    waiting_create(&env, nia);
    let lost = cut_at(vec![Step::create(Answer::Lost)]);
    let (end, script) = env.pass(lost, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    script.finished();

    let bo = new_person(&env, "Bo");
    waiting_create(&env, bo);
    let ident = ident_of(&env, bo);
    // Sixteen minutes on: Bo's create goes out, then the full listing the lost one owes, which lacks him.
    let at = Utc::now() + Duration::minutes(16);
    let (end, script) = env
        .pass(
            vec![
                no_new_groups(),
                Step::create(Answer::Json(created(8, "Bo", &ident))),
                Step::full(Answer::Json(page(vec![], None, Some("s1")))),
            ],
            at,
        )
        .await;
    assert!(end.stop.is_none() && end.report.full);
    script.finished();
    assert_eq!(env.state("people/c8"), "linked");
    assert_eq!(end.report.gone, 0);
    assert_eq!(
        env.run(|c| super::status::changes(c, None).unwrap().len()),
        0,
        "nothing says Bo was deleted in Google"
    );
}

#[tokio::test]
async fn a_retry_that_creates_two_contacts_makes_one_new_person() {
    // A lost create nobody has is offered Retry first; then the retry doubles.
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    let source = waiting_create(&env, id);
    let ident = ident_of(&env, id);
    let lost = cut_at(vec![Step::create(Answer::Lost)]);
    let (end, script) = env.pass(lost, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    script.finished();

    // A complete listing 16 minutes later, without it: Retry is offered.
    let at = Utc::now() + Duration::minutes(16);
    let (end, script) = env
        .pass(
            vec![
                Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
                Step::full(Answer::Json(page(vec![], None, Some("s1")))),
            ],
            at,
        )
        .await;
    assert!(end.report.full);
    script.finished();
    let info = env.run(|c| people::sources::sources_of(c, id).unwrap());
    assert!(info[0].retry, "the listing had no contact with its pm.uid");
    // Not before: a second look an hour apart finds nothing new to do.
    env.tx(|tx| answers::retry_create(tx, source));
    assert_eq!(
        env.n(&format!("SELECT dirty_at IS NOT NULL AND synced_at IS NULL FROM person_sources WHERE id = {source}")),
        1
    );

    // The retry is sent; the first request had landed after all, so Google now has two contacts
    // with the same `pm.uid`. The first links, and the second is one new person, not a second link.
    let (end, script) = env
        .pass(
            vec![
                no_new_groups(),
                Step::create(Answer::Json(created(8, "Nia", &ident))),
                Step::since("s1", Answer::Json(page(vec![], None, Some("s1")))),
            ],
            at + Duration::minutes(1),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c8"), "linked");
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since(
            "s1",
            Answer::Json(page(vec![created(7, "Nia", &ident)], None, Some("s2"))),
        ),
    ]);
    let end = run_pass(
        &env.store,
        &script,
        ACCOUNT,
        &ctl_at(at + Duration::minutes(2)),
    )
    .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people"),
        2,
        "the stray contact is one new person"
    );
    assert_eq!(env.state("people/c8"), "linked");
}

// --- delete ----------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_ticked_delete_survives_a_failed_send_and_never_returns() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    assert_eq!(env.state("people/c1"), "pending_delete");

    // A failed send: it stays, and is tried again.
    let (end, script) = env
        .pass(
            deleting(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::delete(
                    "people/c1",
                    Answer::Status(500, error_body(500, "INTERNAL", "backendError")),
                ),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c1"), "pending_delete");

    // The next one lands: a stripped tombstone.
    let (end, script) = env
        .pass(
            deleting(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::delete("people/c1", Answer::Json(json!({}))),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c1"), "ignored");
    let snapshot = env.text("SELECT snapshot FROM person_sources").unwrap();
    assert!(!snapshot.contains("example.com") && snapshot.contains("pm_uids"));

    // A late echo of the contact never brings anyone back.
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![alex()], None, Some("s0")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE trashed_at IS NULL"),
        0
    );
    assert_eq!(env.state("people/c1"), "ignored");
}

#[tokio::test]
async fn a_delete_the_contact_is_already_gone_for_still_ends_in_a_tombstone() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    let (end, script) = env
        .pass(
            deleting(vec![Step::get(
                "people/c1",
                Answer::Status(404, error_body(404, "NOT_FOUND", "notFound")),
            )]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c1"), "ignored");
}

#[tokio::test]
async fn a_restore_before_the_delete_cancels_it() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    env.run(|c| people::restore_people(c, &[id]).unwrap());
    assert_eq!(env.state("people/c1"), "linked");
    // The contact is read once more: what changed in Google while the delete waited was passed over.
    let steps = then(vec![Step::get("people/c1", Answer::Json(alex()))]);
    let (end, script) = env.pass(steps, Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(script.count(Verb::Delete), 0);
}

/// The question about a contact that changed in Google after it was deleted in PM.
fn asked_about(env: &Env) -> Option<i64> {
    let open = env.run(|c| super::status::changes(c, None).unwrap());
    match &open[..] {
        [super::status::ChangeItem::DeleteChanged { source_id, .. }] => Some(*source_id),
        [] => None,
        _ => panic!("another question"),
    }
}

/// Google's contact deletes get the check iCloud's have: a contact that changed after the tick (here in a
/// field PM doesn't even show) isn't deleted, and the user is asked. Their answer is for the version
/// they were asked about.
#[tokio::test]
async fn a_contact_that_changed_since_the_tick_is_asked_about_and_not_deleted() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    let now = |v: u32| changed(alex(), v, |p| p["photos"] = json!([{ "url": "x" }]));
    let read = |v: u32| Step::get("people/c1", Answer::Json(now(v)));
    let waiting = || env.run(|c| outbound::waiting_counts(c, ACCOUNT).unwrap().deletes);

    let (end, script) = env.pass(deleting(vec![read(2)]), Utc::now()).await;
    script.finished();
    assert!(end.stop.is_none() && end.report.changed && end.report.send_failed == 0);
    assert_eq!(asked_about(&env), Some(source));
    assert_eq!(
        (env.state("people/c1").as_str(), waiting()),
        ("pending_delete", 0)
    );
    // Nothing is asked of Google, or of the user, until they answer.
    let (_, script) = env.pass(tail(), Utc::now()).await;
    script.finished();

    let answer = |answer| env.tx(|tx| answers::answer_changed_delete(tx, source, answer));
    // Changed once more by the time PM comes to delete it: asked again, about that version.
    answer(answers::ChangedDeleteAnswer::DeleteAnyway);
    assert_eq!((asked_about(&env), waiting()), (None, 1));
    let (_, script) = env.pass(deleting(vec![read(3)]), Utc::now()).await;
    script.finished();
    assert_eq!(asked_about(&env), Some(source));
    answer(answers::ChangedDeleteAnswer::DeleteAnyway);
    let gone = Step::delete("people/c1", Answer::Json(json!({})));
    let (_, script) = env.pass(deleting(vec![read(3), gone]), Utc::now()).await;
    script.finished();
    assert_eq!(asked_about(&env), None);
    assert_eq!(env.state("people/c1"), "ignored");
}

#[tokio::test]
async fn a_changed_contact_can_be_kept_in_google_and_never_comes_back() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    let later = || changed(alex(), 2, |p| p["photos"] = json!([{ "url": "x" }]));
    let read = Step::get("people/c1", Answer::Json(later()));
    env.pass(deleting(vec![read]), Utc::now())
        .await
        .1
        .finished();
    env.tx(|tx| {
        answers::answer_changed_delete(tx, source, answers::ChangedDeleteAnswer::KeepThere)
    });
    assert_eq!(env.state("people/c1"), "local_only", "as when switched off");
    // Its next change in Google is nobody's news here.
    let mut steps = cut_at(vec![]);
    let listed = page(vec![later()], None, Some("s1"));
    steps.push(Step::since("s0", Answer::Json(listed)));
    let (end, script) = env.pass(steps, Utc::now()).await;
    script.finished();
    assert!(end.stop.is_none() && !end.report.changed);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM people WHERE trashed_at IS NULL"),
        0
    );
    // Brought back and switched on again, they have the contact they had: read, and no second one made.
    env.run(|c| people::restore_people(c, &[id]).unwrap());
    assert_eq!(env.state("people/c1"), "local_only");
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, true, false));
    let mut steps = cut_at(vec![Step::get("people/c1", Answer::Json(later()))]);
    steps.push(Step::since(
        "s1",
        Answer::Json(page(vec![], None, Some("s1"))),
    ));
    let (end, script) = env.pass(steps, Utc::now()).await;
    script.finished();
    assert_eq!(end.stop, None);
    assert_eq!(env.state("people/c1"), "linked");
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 1);
}

// --- the switch ---------------------------------------------------------------------------------------

#[tokio::test]
async fn switching_off_a_pending_create_never_relinks_a_late_contact() {
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    let source = waiting_create(&env, id);
    let ident = ident_of(&env, id);
    // Not yet sent: simply dropped.
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, false, false));
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 0);
    // Sent (the answer lost), then switched off: local only, with no id.
    let source = {
        let _ = source;
        waiting_create(&env, id)
    };
    let lost = cut_at(vec![Step::create(Answer::Lost)]);
    let (end, script) = env.pass(lost, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    script.finished();
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, false, false));
    assert_eq!(
        env.text(&format!(
            "SELECT state FROM person_sources WHERE id = {source}"
        ))
        .as_deref(),
        Some("local_only")
    );
    // The contact turns up carrying its `pm.uid`: its id is filled in, nothing is applied or sent.
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since(
            "s0",
            Answer::Json(page(vec![created(7, "Nia", &ident)], None, Some("s0"))),
        ),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c7"), "local_only");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

#[tokio::test]
async fn a_switched_back_on_person_sends_what_changed_meanwhile() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, false, false));
    assert_eq!(env.state("people/c1"), "local_only");
    // An edit while off is not marked (the link is off), and a pass sends nothing.
    env.edit(id, new_email);
    assert!(!env.dirty("people/c1"));
    let (end, script) = env.pass(tail(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();

    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, true, false));
    assert_eq!(env.state("people/c1"), "linked");
    assert!(env.dirty("people/c1"));
    let a2 = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "emailAddresses", Answer::Json(a2)),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(!env.dirty("people/c1"));
}

#[tokio::test]
async fn switching_on_a_local_only_person_never_creates_a_second_contact() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, false, false));
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, true, false));
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 1);
    assert_eq!(env.state("people/c1"), "linked");
}

#[tokio::test]
async fn a_merge_never_leaves_a_second_create_beside_a_linked_contact() {
    let env = env();
    env.seed(vec![alex()]).await;
    let linked = env.person("people/c1");
    // A new person is waiting to be created, then the user merges them into the linked one.
    let nia = new_person(&env, "Nia");
    waiting_create(&env, nia);
    let choices = people::merge::MergeChoices {
        name: Some(people::merge::Side::Survivor),
        ..Default::default()
    };
    env.run(|c| people::merge::merge_people(c, linked, nia, &choices).unwrap());
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'pending_create'"),
        0
    );
    // The merged record is owed to the linked contact as an update; this test is about creates.
    env.run(|c| {
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap()
    });
    // Only the read goes out: any createContact would be a write nobody scripted.
    let (end, script) = env.pass(tail(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(script.count(Verb::Post), 0);
    assert_eq!(env.n("SELECT COUNT(*) FROM person_sources"), 1);
}

#[tokio::test]
async fn a_switch_off_tick_is_cancelled_by_switching_back_on() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, false, true));
    assert_eq!(env.state("people/c1"), "pending_delete");
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, true, false));
    assert_eq!(env.state("people/c1"), "linked");
    assert!(env.dirty("people/c1"));
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources"),
        1,
        "nothing deleted, nothing created"
    );
}

#[tokio::test]
async fn a_restored_person_switched_back_on_gets_a_new_contact() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    let (end, script) = env
        .pass(
            deleting(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::delete("people/c1", Answer::Json(json!({}))),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    env.run(|c| people::restore_people(c, &[id]).unwrap());
    // No link left but the tombstone: switching on adds a waiting create beside it.
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, true, false));
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'ignored'"),
        1
    );
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE state = 'pending_create'"),
        1
    );
}

#[tokio::test]
async fn a_lost_create_after_a_confirmed_delete_still_links() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    let (_, script) = env
        .pass(
            deleting(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::delete("people/c1", Answer::Json(json!({}))),
            ]),
            Utc::now(),
        )
        .await;
    script.finished();
    env.run(|c| people::restore_people(c, &[id]).unwrap());
    env.tx(|tx| answers::switch_person(tx, id, ACCOUNT, true, false));
    let ident = ident_of(&env, id);
    let lost = cut_at(vec![Step::create(Answer::Lost)]);
    let (end, script) = env.pass(lost, Utc::now()).await;
    assert_eq!(end.stop, Some(Stop::Offline));
    script.finished();
    // The new contact turns up carrying the uid the old tombstone also holds: the person is alive,
    // so it is theirs, and it links.
    let mut found = created(9, "Alex", &ident);
    found["names"][0]["familyName"] = json!("Example");
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![found], None, Some("s0")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c9"), "linked");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

// --- a contact deleted in Google -----------------------------------------------------------------------

async fn gone_contact(env: &Env) -> (i64, i64) {
    env.seed(vec![alex()]).await;
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since(
            "s0",
            Answer::Json(page(
                vec![super::test_support::deleted(1)],
                None,
                Some("s0"),
            )),
        ),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c1"), "gone");
    (env.person("people/c1"), env.source("people/c1"))
}

#[tokio::test]
async fn keep_in_pm_only_turns_gone_into_a_tombstone() {
    let env = env();
    let (_, source) = gone_contact(&env).await;
    env.tx(|tx| answers::answer_deleted(tx, source, DeletedAnswer::KeepInPmOnly));
    assert_eq!(env.state("people/c1"), "ignored");
    // Undeleted in Google later: it never re-links.
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![alex()], None, Some("s0")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c1"), "ignored");
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
    assert_eq!(
        env.run(|c| super::status::changes(c, None).unwrap().len()),
        0
    );
}

#[tokio::test]
async fn add_back_to_google_creates_one_new_contact() {
    let env = env();
    let (id, source) = gone_contact(&env).await;
    let ident = ident_of(&env, id);
    env.tx(|tx| answers::answer_deleted(tx, source, DeletedAnswer::AddBack));
    let (end, script) = env
        .pass(
            then(vec![Step::create(Answer::Json(created(5, "Alex", &ident)))]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(script.count(Verb::Post), 1);
    assert_eq!(env.state("people/c5"), "linked");
    assert_eq!(
        env.state("people/c1"),
        "ignored",
        "the old contact stays a tombstone"
    );
    assert_eq!(env.n("SELECT COUNT(*) FROM people"), 1);
}

#[tokio::test]
async fn move_to_trash_trashes_the_person_and_keeps_the_link_gone() {
    let env = env();
    let (id, source) = gone_contact(&env).await;
    env.tx(|tx| answers::answer_deleted(tx, source, DeletedAnswer::MoveToTrash));
    assert_eq!(
        env.n(&format!(
            "SELECT trashed_at IS NOT NULL FROM people WHERE id = {id}"
        )),
        1
    );
    assert_eq!(env.state("people/c1"), "gone");
}

// --- labels --------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_label_first_used_on_a_synced_person_is_made_in_google_and_the_star_maps() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    let label = env.run(|c| people::create_label(c, "Climbing").unwrap());
    env.run(|c| {
        people::label_people(c, &[id], label).unwrap();
        people::star_people(c, &[id], true).unwrap();
    });
    let made = json!({ "resourceName": "contactGroups/77", "etag": "ge77", "name": "Climbing",
                       "groupType": "USER_CONTACT_GROUP" });
    let a2 = in_groups(alex(), &["77"]);
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::group_create(Answer::Json(made))
                    .body("/contactGroup/name", json!("Climbing")),
                Step::update("people/c1", "memberships", Answer::Json(a2))
                    // Every membership write sends the whole array, myContacts kept.
                    .body(
                        "/memberships/0/contactGroupMembership/contactGroupResourceName",
                        json!("contactGroups/starred"),
                    ),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    let sent = script.sent();
    let body = sent
        .iter()
        .rev()
        .find(|p| p.verb == Verb::Patch)
        .and_then(|p| p.body.clone())
        .unwrap();
    let names: Vec<&str> = body["memberships"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|m| {
            m.pointer("/contactGroupMembership/contactGroupResourceName")?
                .as_str()
        })
        .collect();
    assert!(names.contains(&"contactGroups/myContacts"));
    assert!(names.contains(&"contactGroups/77"));
    assert_eq!(
        env.text("SELECT external_id FROM label_sources").as_deref(),
        Some("contactGroups/77")
    );
}

/// A label with a Google group on the account: PM label `name`, group `id`.
async fn linked_label(env: &Env, name: &str, id: &str) -> i64 {
    linked_label_with(env, name, id, vec![]).await
}

/// [`linked_label`], in a first sync that also brings `contacts`.
async fn linked_label_with(env: &Env, name: &str, id: &str, contacts: Vec<Value>) -> i64 {
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group(id, name)],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(contacts, None, Some("s0")))),
    ]);
    let end = run_pass(
        &env.store,
        &script,
        ACCOUNT,
        &Ctl {
            now: long_ago(),
            force_full: false,
            full_blocked: false,
            scope: None,
            held: Vec::new(),
        },
    )
    .await;
    assert_eq!(end.stop, None);
    script.finished();
    env.run(|c| {
        c.query_row(
            "SELECT id FROM contact_labels WHERE name = ?1",
            params![name],
            |r| r.get(0),
        )
        .unwrap()
    })
}

#[tokio::test]
async fn a_label_rename_goes_through_group_update_and_a_delete_never_deletes_people() {
    let env = env();
    let label = linked_label(&env, "Climbing", "77").await;
    env.run(|c| people::rename_label(c, label, "Bouldering").unwrap());
    let renamed = json!({ "resourceName": "contactGroups/77", "etag": "ge77b", "name": "Bouldering",
                          "groupType": "USER_CONTACT_GROUP" });
    let (end, script) = env
        .pass(
            then(vec![Step::group_rename(
                "contactGroups/77",
                Answer::Json(renamed),
            )
            .body("/contactGroup/name", json!("Bouldering"))
            .body("/contactGroup/etag", json!("ge-77-Climbing"))
            .body("/updateGroupFields", json!("name"))]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.text("SELECT etag FROM label_sources").as_deref(),
        Some(r#"{"etag":"ge77b","seen":"Bouldering"}"#)
    );

    // Deleting the label: `deleteContacts=false`, always, and before the groups are read.
    env.run(|c| people::delete_label(c, label).unwrap());
    // While its Undo is offered, the group stays where it is.
    env.store.offer_undo(UndoOpen {
        people: Vec::new(),
        groups: vec!["contactGroups/77".into()],
    });
    let (end, script) = env.pass(tail(), Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    env.store.offer_undo(UndoOpen::default());
    let mut steps = vec![Step::group_delete(
        "contactGroups/77",
        Answer::Json(json!({})),
    )];
    steps.extend(tail());
    let (end, script) = env.pass(steps, Utc::now()).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(env
        .run(|c| outbox::label_ops(c, ACCOUNT).unwrap())
        .is_empty());
}

/// Undone before Google has been told, a label is its old group again: whoever is in it that PM doesn't know
/// stays in it, and nothing is sent. Once the delete has gone, the label is one with no group yet.
#[tokio::test]
async fn an_undone_label_delete_leaves_the_group_alone() {
    use super::label_undo;
    // The delete hasn't gone; couldn't go; was turned away; may have gone, though nobody said so; or went.
    for (answer, keeps_group, still_owed) in [
        (None, true, 0),
        (Some(Answer::Offline), true, 0),
        (Some(Answer::Lost), false, 1),
        (Some(Answer::Status(403, json!({}))), true, 0),
        (Some(Answer::Status(500, json!({}))), false, 1),
        (Some(Answer::Json(json!({}))), false, 0),
    ] {
        let env = env();
        let ada = in_groups(contact(1, "Ada", "Example", "ada@example.com"), &["77"]);
        let label = linked_label_with(&env, "Climbing", "77", vec![ada]).await;
        let mut was = None;
        env.tx(|tx| {
            was = label_undo::delete(tx, label)?;
            Ok(())
        });
        if let Some(answer) = answer {
            // No connection ends the pass there.
            let ends = matches!(answer, Answer::Offline | Answer::Lost);
            let mut steps = vec![Step::group_delete("contactGroups/77", answer)];
            steps.extend(if ends { vec![] } else { tail() });
            let (_, script) = env.pass(steps, Utc::now()).await;
            script.finished();
        }
        env.tx(|tx| label_undo::undo(tx, was.as_ref().unwrap()));
        assert_eq!(
            env.text("SELECT name FROM contact_labels").as_deref(),
            Some("Climbing")
        );
        assert_eq!(env.n("SELECT COUNT(*) FROM person_labels"), 1);
        let linked =
            env.n("SELECT COUNT(*) FROM label_sources WHERE external_id = 'contactGroups/77'");
        assert_eq!(linked == 1, keeps_group);
        let owed = env.run(|c| outbox::label_ops(c, ACCOUNT).unwrap()).len();
        assert_eq!(owed, still_owed);
        let marked = env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL");
        assert_eq!(
            marked == 0,
            keeps_group,
            "they are owed a place in a new one"
        );
        if keeps_group {
            let (end, script) = env.pass(tail(), Utc::now()).await;
            assert_eq!(end.stop, None);
            script.finished();
        }
    }
}

#[tokio::test]
async fn deleting_a_label_with_sending_off_names_the_account() {
    let env = env();
    let label = linked_label(&env, "Climbing", "77").await;
    // Not sending: the account is named, and the delete still goes ahead (and waits).
    let named = env.run(|c| answers::label_accounts(c, label, |_| false).unwrap());
    assert_eq!(named.len(), 1);
    assert_eq!((named[0].acct.as_str(), named[0].sending), (ACCT, false));
    env.run(|c| people::delete_label(c, label).unwrap());
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 0);
    let owed = env.run(|c| outbox::label_ops(c, ACCOUNT).unwrap());
    assert_eq!(owed.len(), 1);
    assert_eq!(owed[0].kind, outbox::OP_DELETE);
    // With sending on, the account reads as sending.
    let env2 = self::env();
    let label2 = linked_label(&env2, "Climbing", "77").await;
    let named = env2.run(|c| answers::label_accounts(c, label2, |_| true).unwrap());
    assert!(named[0].sending);
}

#[tokio::test]
async fn a_label_that_comes_back_before_sending_is_on_is_not_deleted_afterwards() {
    let env = env();
    let label = linked_label(&env, "Climbing", "77").await;
    env.run(|c| people::delete_label(c, label).unwrap());
    // The next read (sending off) brings the group back as a label, which the confirm said it would.
    let script = Script::new(vec![
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(vec![user_group("77", "Climbing")], Some("gt0"))),
        ),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    assert!(env
        .run(|c| outbox::label_ops(c, ACCOUNT).unwrap())
        .is_empty());
}

#[tokio::test]
async fn the_label_answers_retire_their_notes() {
    let env = env();
    let label = linked_label(&env, "Climbing", "77").await;
    // Google deletes the group.
    let gone = json!({ "resourceName": "contactGroups/77", "metadata": { "deleted": true } });
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![gone], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.run(|c| super::status::changes(c, None).unwrap().len()),
        1
    );
    env.tx(|tx| {
        answers::answer_label_deleted(tx, ACCOUNT, label, LabelDeletedAnswer::KeepInPmOnly)
    });
    assert_eq!(
        env.run(|c| super::status::changes(c, None).unwrap().len()),
        0
    );
    assert_eq!(
        env.n("SELECT COUNT(*) FROM label_sources WHERE external_id IS NULL"),
        1
    );
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
}

#[tokio::test]
async fn a_google_rename_onto_another_label_is_kept_or_merged() {
    // Keep PM's name: the note goes, and the group is renamed back when sending.
    let env = env();
    let label = linked_label(&env, "Climbing", "77").await;
    env.run(|c| people::create_label(c, "Rocks").unwrap());
    let script = Script::new(vec![
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(vec![user_group("77", "Rocks")], Some("gt0"))),
        ),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    let items = env.run(|c| super::status::changes(c, None).unwrap());
    assert_eq!(items.len(), 1);
    // "Rocks" is PM's own, with no link on the account: "Merge them" is offered.
    assert!(matches!(
        items[0],
        super::status::ChangeItem::LabelCollides {
            can_merge: true,
            ..
        }
    ));
    env.tx(|tx| answers::answer_label_collision(tx, ACCOUNT, label, CollisionAnswer::KeepPmName));
    assert_eq!(
        env.run(|c| super::status::changes(c, None).unwrap().len()),
        0
    );
    assert_eq!(env.run(|c| outbox::label_ops(c, ACCOUNT).unwrap()).len(), 1);
    let renamed =
        json!({ "resourceName": "contactGroups/77", "etag": "ge77c", "name": "Climbing" });
    let (end, script) = env
        .pass(
            then(vec![Step::group_rename(
                "contactGroups/77",
                Answer::Json(renamed),
            )
            .body("/contactGroup/name", json!("Climbing"))]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();

    // Merge them: the linked label's people move onto the label that has the name.
    let env = self::env();
    let label = linked_label_with(&env, "Climbing", "77", vec![alex(), bo()]).await;
    let rocks = env.run(|c| people::create_label(c, "Rocks").unwrap());
    let (id, bo_id) = (env.person("people/c1"), env.person("people/c2"));
    env.run(|c| {
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap();
        people::label_people(c, &[id], label).unwrap();
        // Bo already carried PM's own "Rocks", which is not a member of Google's group.
        people::label_people(c, &[bo_id], rocks).unwrap();
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap();
    });
    let script = Script::new(vec![
        Step::groups_since(
            "gt0",
            Answer::Json(groups_page(vec![user_group("77", "Rocks")], Some("gt0"))),
        ),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    env.tx(|tx| answers::answer_label_collision(tx, ACCOUNT, label, CollisionAnswer::MergeThem));
    assert_eq!(env.n("SELECT COUNT(*) FROM contact_labels"), 1);
    assert_eq!(
        env.n(&format!(
            "SELECT COUNT(*) FROM person_labels WHERE label_id = {rocks}"
        )),
        2
    );
    assert_eq!(
        env.text("SELECT external_id FROM label_sources").as_deref(),
        Some("contactGroups/77")
    );
    // Everyone who carries the kept label is owed a place in the group now, those who carried it
    // before the merge included.
    assert!(env.dirty("people/c1") && env.dirty("people/c2"));
}

fn refused() -> Answer {
    Answer::Status(400, error_body(400, "INVALID_ARGUMENT", "badRequest"))
}

#[tokio::test]
async fn a_label_google_will_not_make_leaves_the_rest_sent_and_backs_the_account_off() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    let label = env.run(|c| people::create_label(c, "Climbing").unwrap());
    env.run(|c| people::label_people(c, &[id], label).unwrap());
    env.edit(id, new_email);
    let a2 = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::group_create(refused()),
                Step::update("people/c1", "emailAddresses", Answer::Json(a2)),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    // The email went; the label is still owed, and the account backs off its ladder for it.
    assert_eq!((end.report.sent, end.report.send_failed), (1, 1));
    assert!(env.dirty("people/c1"), "the label is still owed");

    // With nothing else to send, the refused label alone counts as a failure, not as work done.
    let env = self::env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    let label = env.run(|c| people::create_label(c, "Climbing").unwrap());
    env.run(|c| people::label_people(c, &[id], label).unwrap());
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::group_create(refused()),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (0, 1));
    assert!(env.dirty("people/c1"));
}

#[tokio::test]
async fn a_create_sent_without_a_label_whose_group_was_refused_still_owes_the_label() {
    let env = env();
    env.seed(vec![]).await;
    let id = new_person(&env, "Nia");
    let label = env.run(|c| people::create_label(c, "Chess").unwrap());
    env.run(|c| people::label_people(c, &[id], label).unwrap());
    waiting_create(&env, id);
    let ident = ident_of(&env, id);
    let (end, script) = env
        .pass(
            then(vec![
                Step::group_create(refused()),
                Step::create(Answer::Json(created(9, "Nia", &ident))),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c9"), "linked");
    assert!(
        env.dirty("people/c9"),
        "the label was left out of the create, so the next pass sends it as an update"
    );
}

#[tokio::test]
async fn a_rename_that_meets_a_stale_group_etag_survives_and_goes_next_pass() {
    let env = env();
    let label = linked_label(&env, "Climbing", "77").await;
    env.run(|c| people::rename_label(c, label, "Bouldering").unwrap());
    // Google moves the group's etag (not its name) between the groups being read and the rename.
    let stale = Answer::Status(
        400,
        error_body(400, "FAILED_PRECONDITION", "failedPrecondition"),
    );
    let (end, script) = env
        .pass(
            then(vec![Step::group_rename("contactGroups/77", stale)
                .body("/contactGroup/etag", json!("ge-77-Climbing"))]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(end.report.send_failed, 1);

    // The next pass reads the etag, and sends the rename with it.
    let moved = json!({ "resourceName": "contactGroups/77", "etag": "ge77x", "name": "Climbing",
                        "groupType": "USER_CONTACT_GROUP" });
    let renamed = json!({ "resourceName": "contactGroups/77", "etag": "ge77y", "name": "Bouldering",
                          "groupType": "USER_CONTACT_GROUP" });
    let (end, script) = env
        .pass(
            vec![
                Step::groups_since("gt0", Answer::Json(groups_page(vec![moved], Some("gt0")))),
                Step::group_rename("contactGroups/77", Answer::Json(renamed))
                    .body("/contactGroup/etag", json!("ge77x"))
                    .body("/contactGroup/name", json!("Bouldering")),
                Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
            ],
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.text("SELECT name FROM contact_labels").as_deref(),
        Some("Bouldering"),
        "the group read didn't undo PM's rename"
    );
    assert!(env
        .run(|c| outbox::label_ops(c, ACCOUNT).unwrap())
        .is_empty());

    // A group Google really renamed still wins over a rename PM owed.
    let env = self::env();
    let label = linked_label(&env, "Climbing", "77").await;
    env.run(|c| people::rename_label(c, label, "Bouldering").unwrap());
    let theirs = json!({ "resourceName": "contactGroups/77", "etag": "ge77z", "name": "Scrambling",
                         "groupType": "USER_CONTACT_GROUP" });
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![theirs], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.text("SELECT name FROM contact_labels").as_deref(),
        Some("Scrambling")
    );
    assert!(env
        .run(|c| outbox::label_ops(c, ACCOUNT).unwrap())
        .is_empty());
}

#[tokio::test]
async fn a_rename_of_a_label_adopted_with_another_case_survives_a_group_etag_change() {
    let env = env();
    // PM's "climbing" is adopted by Google's "Climbing" (folded name): set_link never renames.
    let label = env.run(|c| people::create_label(c, "climbing").unwrap());
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("77", "Climbing")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let end = run_pass(
        &env.store,
        &script,
        ACCOUNT,
        &Ctl {
            now: long_ago(),
            force_full: false,
            full_blocked: false,
            scope: None,
            held: Vec::new(),
        },
    )
    .await;
    assert_eq!(end.stop, None);
    script.finished();
    env.run(|c| people::rename_label(c, label, "Bouldering").unwrap());
    // Only the group's etag moved; its name is still "Climbing", which is "climbing" folded.
    let moved = json!({ "resourceName": "contactGroups/77", "etag": "ge77x", "name": "Climbing",
                        "groupType": "USER_CONTACT_GROUP" });
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![moved], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        env.text("SELECT name FROM contact_labels").as_deref(),
        Some("Bouldering"),
        "a case-different group name is not Google renaming the group"
    );
    assert_eq!(env.run(|c| outbox::label_ops(c, ACCOUNT).unwrap()).len(), 1);
}

#[tokio::test]
async fn a_label_kept_in_pm_only_stays_with_the_people_who_carry_it() {
    let env = env();
    let label = linked_label_with(&env, "Climbing", "77", vec![in_groups(alex(), &["77"])]).await;
    let gone = json!({ "resourceName": "contactGroups/77", "metadata": { "deleted": true } });
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![gone], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    env.tx(|tx| {
        answers::answer_label_deleted(tx, ACCOUNT, label, LabelDeletedAnswer::KeepInPmOnly)
    });
    // No group holds it any more, but the merge still reads it as PM's, so a snapshot taken while
    // the group stood can't read as Google taking it off everyone.
    let held = env.run(|c| super::groups::label_map(c, ACCOUNT).unwrap().held);
    assert!(held.contains(&crate::people::fold::fold_key("Climbing")));
}

// --- the answers to "same field changed" ------------------------------------------------------------

/// Alex's email changed in both places, differently: a conflict.
async fn conflicted(env: &Env) -> (i64, i64, ConflictRef) {
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, new_email);
    let theirs = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.g@example.com")
    });
    let script = Script::new(vec![
        Step::groups_since("gt0", Answer::Json(groups_page(vec![], Some("gt0")))),
        Step::since("s0", Answer::Json(page(vec![theirs], None, Some("s0")))),
    ]);
    let mut ctl = ctl_at(Utc::now());
    ctl.scope = None;
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl).await;
    assert_eq!(end.stop, None);
    script.finished();
    let c: Vec<super::status::ChangeItem> = env.run(|c| super::status::changes(c, None).unwrap());
    let super::status::ChangeItem::Conflicts {
        conflicts,
        source_id,
        ..
    } = &c[0]
    else {
        panic!("expected a conflict");
    };
    let which = ConflictRef {
        field: conflicts[0].field.clone(),
        item_key: conflicts[0].item_key.clone(),
        attribute: conflicts[0].attribute.clone(),
    };
    (id, *source_id, which)
}

fn only_email(env: &Env, id: i64) -> Vec<String> {
    env.run(|c| {
        people::get_person(c, id)
            .unwrap()
            .details
            .iter()
            .filter(|d| d.kind == "email")
            .map(|d| d.value.clone())
            .collect()
    })
}

#[tokio::test]
async fn keep_pms_marks_the_link_and_sends_pms_value() {
    let env = env();
    let (id, source, which) = conflicted(&env).await;
    env.run(|c| {
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap()
    });
    env.tx(|tx| answers::answer_conflict(tx, source, &which, ConflictAnswer::KeepPm));
    assert!(env.dirty("people/c1"));
    assert_eq!(
        only_email(&env, id),
        vec!["alex.new@example.com".to_string()]
    );
    assert_eq!(
        env.run(|c| super::status::changes(c, None).unwrap().len()),
        0,
        "nothing asked twice"
    );
    // The pass sends PM's value over Google's.
    let theirs = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.g@example.com")
    });
    let a3 = changed(alex(), 3, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(theirs)),
                Step::update("people/c1", "emailAddresses", Answer::Json(a3))
                    .body("/emailAddresses/0/value", json!("alex.new@example.com")),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
}

#[tokio::test]
async fn use_googles_applies_the_snapshot_and_keep_both_keeps_two() {
    let env = env();
    let (id, source, which) = conflicted(&env).await;
    env.run(|c| {
        c.execute("UPDATE person_sources SET dirty_at = NULL", [])
            .unwrap()
    });
    env.tx(|tx| answers::answer_conflict(tx, source, &which, ConflictAnswer::UseGoogle));
    assert_eq!(only_email(&env, id), vec!["alex.g@example.com".to_string()]);
    assert!(!env.dirty("people/c1"), "Google's value needs no sending");

    let env = self::env();
    let (id, source, which) = conflicted(&env).await;
    env.tx(|tx| answers::answer_conflict(tx, source, &which, ConflictAnswer::KeepBoth));
    let mut both = only_email(&env, id);
    both.sort();
    assert_eq!(
        both,
        vec![
            "alex.g@example.com".to_string(),
            "alex.new@example.com".to_string()
        ]
    );
    assert!(env.dirty("people/c1"));
}

// --- what the confirm counts -------------------------------------------------------------------------

#[tokio::test]
async fn the_waiting_changes_confirm_counts_pending_deletes() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    let (a, b) = (env.person("people/c1"), env.person("people/c2"));
    env.edit(a, new_email);
    let source = env.source("people/c2");
    env.run(|c| people::trash_people(c, &[b], &[source]).unwrap());
    let waiting = env.run(|c| outbound::waiting_counts(c, ACCOUNT).unwrap());
    // One person with changes, and one contact to delete: the delete is not also a person.
    assert_eq!((waiting.changes, waiting.deletes), (1, 1));
    // Nothing waiting for an account with nothing owed.
    assert_eq!(
        env.run(|c| outbound::waiting_counts(c, Acct::google("other@example.com")).unwrap()),
        outbound::Waiting {
            changes: 0,
            deletes: 0,
            labels_renamed: 0,
            labels_deleted: 0
        }
    );
}

#[tokio::test]
async fn the_waiting_changes_confirm_counts_people_not_links() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    let (a, b) = (env.person("people/c1"), env.person("people/c2"));
    // The merge leaves one person with two marked links on the account, and a new person waits to
    // be added: two people, three marked rows.
    let choices = people::merge::MergeChoices {
        name: Some(people::merge::Side::Survivor),
        ..Default::default()
    };
    env.run(|c| people::merge::merge_people(c, a, b, &choices).unwrap());
    let nia = new_person(&env, "Nia");
    waiting_create(&env, nia);
    assert_eq!(
        env.n("SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL"),
        3
    );
    let waiting = env.run(|c| outbound::waiting_counts(c, ACCOUNT).unwrap());
    assert_eq!((waiting.changes, waiting.deletes), (2, 0));
}

#[tokio::test]
async fn label_changes_are_counted_apart_from_people_and_contacts() {
    let env = env();
    let script = Script::new(vec![
        Step::groups(Answer::Json(groups_page(
            vec![user_group("77", "Climbing"), user_group("78", "Chess")],
            Some("gt0"),
        ))),
        Step::full(Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let end = run_pass(
        &env.store,
        &script,
        ACCOUNT,
        &Ctl {
            now: long_ago(),
            force_full: false,
            full_blocked: false,
            scope: None,
            held: Vec::new(),
        },
    )
    .await;
    assert_eq!(end.stop, None);
    script.finished();
    let id_of = |name: &str| -> i64 {
        env.run(|c| {
            c.query_row(
                "SELECT id FROM contact_labels WHERE name = ?1",
                params![name],
                |r| r.get(0),
            )
            .unwrap()
        })
    };
    let (renamed, deleted) = (id_of("Climbing"), id_of("Chess"));
    env.run(|c| people::rename_label(c, renamed, "Bouldering").unwrap());
    env.run(|c| people::delete_label(c, deleted).unwrap());
    let waiting = env.run(|c| outbound::waiting_counts(c, ACCOUNT).unwrap());
    assert_eq!(
        (
            waiting.changes,
            waiting.deletes,
            waiting.labels_renamed,
            waiting.labels_deleted
        ),
        (0, 0, 1, 1),
        "a label is not a person or a contact the confirm counts"
    );
}

// --- lists left alone ----------------------------------------------------------------------------------

/// Put the account's lists on Leave alone, as the choice stores it, without the reread.
fn leave_lists_alone(env: &Env) {
    env.run(|c| {
        contacts_accounts::set_lists_for(
            c,
            ACCOUNT,
            Some(contacts_accounts::ListsChoice {
                mode: contacts_accounts::ListsMode::Off,
                copied: None,
            }),
        )
        .unwrap()
    });
}

#[tokio::test]
async fn an_update_with_lists_left_alone_sends_no_memberships() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    leave_lists_alone(&env);
    env.run(|c| {
        let chess = people::create_label(c, "Chess").unwrap();
        people::label_people(c, &[id], chess).unwrap();
    });
    env.edit(id, new_email);
    let after = changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    });
    let script = Script::new(vec![
        Step::get("people/c1", Answer::Json(alex())),
        Step::update("people/c1", "emailAddresses", Answer::Json(after))
            .body_without("/memberships"),
        // No group is made and none is listed.
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert!(!env.dirty("people/c1"));
}

/// The memberships of a request's body, in order.
fn members_of(body: &Value) -> Vec<String> {
    let members = body["memberships"].as_array().cloned().unwrap_or_default();
    members
        .iter()
        .filter_map(|m| m.pointer("/contactGroupMembership/contactGroupResourceName"))
        .filter_map(|name| Some(name.as_str()?.to_string()))
        .collect()
}

/// A new contact under Leave alone goes into none of the user's lists: only where Google keeps every
/// contact it shows, and the star when it has one.
#[tokio::test]
async fn a_create_with_lists_left_alone_goes_into_no_list() {
    for (starred, members) in [
        (false, vec!["contactGroups/myContacts"]),
        (
            true,
            vec!["contactGroups/myContacts", "contactGroups/starred"],
        ),
    ] {
        let env = env();
        env.seed(vec![]).await;
        leave_lists_alone(&env);
        let id = new_person(&env, "Cy");
        env.run(|c| {
            let chess = people::create_label(c, "Chess").unwrap();
            people::label_people(c, &[id], chess).unwrap();
            people::star_people(c, &[id], starred).unwrap();
        });
        env.tx(|c| answers::add_people(c, &[id], ACCOUNT));
        let script = Script::new(vec![
            Step::create(Answer::Json(created(9, "Cy", &ident_of(&env, id)))),
            Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
        ]);
        let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
        assert_eq!(end.stop, None);
        script.finished();
        assert_eq!(members_of(script.sent()[0].body.as_ref().unwrap()), members);
    }
}

/// Starring someone under Leave alone writes the whole membership array, as Google wants it: every
/// list Google has them in stays, though PM reads none of them.
#[tokio::test]
async fn a_star_sent_with_lists_left_alone_keeps_every_list_google_has() {
    let env = env();
    linked_label_with(&env, "Climbing", "77", vec![in_groups(alex(), &["77"])]).await;
    leave_lists_alone(&env);
    // Google puts them in another list meanwhile.
    let there = in_groups(alex(), &["myContacts", "77", "88"]);
    let id = env.person("people/c1");
    env.run(|c| people::star_people(c, &[id], true).unwrap());
    let starred = changed(
        in_groups(alex(), &["myContacts", "77", "88", "starred"]),
        2,
        |_| {},
    );
    let script = Script::new(vec![
        Step::get("people/c1", Answer::Json(there)),
        Step::update("people/c1", "memberships", Answer::Json(starred)),
        Step::since("s0", Answer::Json(page(vec![], None, Some("s0")))),
    ]);
    let end = run_pass(&env.store, &script, ACCOUNT, &ctl_at(Utc::now())).await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(
        members_of(script.sent()[1].body.as_ref().unwrap()),
        [
            "contactGroups/myContacts",
            "contactGroups/77",
            "contactGroups/88",
            "contactGroups/starred"
        ]
    );
    assert!(!env.dirty("people/c1"));
}

// --- when a change goes, and what one item's trouble holds back -----------------------------------------------

fn bad_request() -> Answer {
    Answer::Status(400, error_body(400, "INVALID_ARGUMENT", "badRequest"))
}

fn alex_new() -> Value {
    changed(alex(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("alex.new@example.com")
    })
}

fn bo_new() -> Value {
    changed(bo(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("bo.new@example.com")
    })
}

fn bos_email(draft: &mut PersonDraft) {
    draft.details[0].value = "bo.new@example.com".into();
}

/// A turn as the scheduler runs one, so the run remembers how it ended.
async fn turn(env: &Env, run: &mut AccountRun, steps: Vec<Step>) -> End {
    let due = Due {
        acct: ACCOUNT.key(),
        mode: SyncMode::Live,
    };
    run.scope = Some(CONTACTS_SCOPE.to_string());
    let script = Script::new(steps);
    let end = run_turn(&env.store, &script, &due, run, Utc::now(), false).await;
    script.finished();
    // A change made after this is later than the turn's end, to the millisecond.
    std::thread::sleep(std::time::Duration::from_millis(5));
    end
}

/// What the scheduler would ask at a tick `after` seconds from now.
fn owes(env: &Env, run: &AccountRun, after: i64) -> bool {
    env.run(|c| {
        let now = Utc::now() + Duration::seconds(after);
        owes_now(c, ACCOUNT, Some(CONTACTS_SCOPE), &[], run, now).unwrap()
    })
}

#[tokio::test]
async fn a_change_is_sent_at_the_next_tick_once_the_typing_has_stopped() {
    let env = env();
    env.seed(vec![alex()]).await;
    let mut run = AccountRun::default();
    turn(&env, &mut run, tail()).await;
    assert!(!owes(&env, &run, 60), "nothing waits");

    env.edit(env.person("people/c1"), new_email);
    // Not on the quarter hour, so it is the waiting change that brings the account forward.
    let tick = Utc::now() + Duration::seconds(60);
    assert!(!run.may_run(tick, Trigger::Tick));
    assert!(!owes(&env, &run, 0), "someone may still be typing");
    assert!(owes(&env, &run, 20));
    assert!(turn_is_due(&run, Trigger::Tick, tick, || owes(
        &env, &run, 60
    )));

    // A label delete or a waiting person carries no newer mark, and still goes.
    run.ended = Some(Utc::now() + Duration::hours(1));
    assert!(owes(&env, &run, 60));
}

/// Whether the scheduler would take the account's turn at a tick `after` seconds from now.
fn tick_takes(env: &Env, run: &AccountRun, after: i64) -> bool {
    let tick = Utc::now() + Duration::seconds(after);
    turn_is_due(run, Trigger::Tick, tick, || owes(env, run, after))
}

#[tokio::test]
async fn a_refused_contact_is_tried_again_on_the_ladder_and_not_at_every_tick() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    env.edit(env.person("people/c1"), new_email);
    let mut run = AccountRun::default();
    let end = turn(
        &env,
        &mut run,
        then(vec![
            Step::get("people/c1", Answer::Json(alex())),
            Step::update("people/c1", "emailAddresses", bad_request()),
        ]),
    )
    .await;
    assert_eq!((end.report.send_failed, end.report.refused), (1, Some(400)));
    assert!(env.dirty("people/c1"));
    // Not before the first wait (30 s) has run out, then well ahead of the quarter hour.
    assert!(!tick_takes(&env, &run, 20));
    assert!(tick_takes(&env, &run, 40));
    // The ladder comes before a new change, too.
    env.edit(env.person("people/c2"), bos_email);
    assert!(owes(&env, &run, 20));
    assert!(!tick_takes(&env, &run, 20));

    // Refused again, the next wait is twice as long.
    let end = turn(
        &env,
        &mut run,
        then(vec![
            Step::get("people/c1", Answer::Json(alex())),
            Step::update("people/c1", "emailAddresses", bad_request()),
            Step::get("people/c2", Answer::Json(bo())),
            Step::update("people/c2", "emailAddresses", Answer::Json(bo_new())),
        ]),
    )
    .await;
    assert_eq!((end.report.sent, end.report.send_failed), (1, 1));
    assert!(!tick_takes(&env, &run, 40));
    assert!(tick_takes(&env, &run, 70));
}

/// Google's own error, over one value of an update as far as anyone can tell from outside.
fn own_error() -> Answer {
    Answer::Status(500, error_body(500, "INTERNAL", "backendError"))
}

/// Alex with a new email, a new given name and a note: three fields for one update.
fn three_changes(env: &Env) {
    env.edit(env.person("people/c1"), |d| {
        new_email(d);
        d.given_name = "Alexa".into();
        d.notes = "Met at the fair".into();
    });
}

/// Alex at Google with those of [`three_changes`] it has taken.
fn alex_with(name: bool, email: bool, note: bool, version: u32) -> Value {
    changed(alex(), version, |p| {
        if name {
            p["names"][0]["givenName"] = json!("Alexa");
            p["names"][0]["displayName"] = json!("Alexa Example");
        }
        if email {
            p["emailAddresses"][0]["value"] = json!("alex.new@example.com");
        }
        if note {
            p["biographies"] = json!([{ "value": "Met at the fair", "contentType": "TEXT_PLAIN" }]);
        }
    })
}

const THREE: &str = "names,emailAddresses,biographies";

#[tokio::test]
async fn one_value_google_cannot_take_holds_back_only_its_own_field() {
    for trouble in [own_error, bad_request] {
        let env = env();
        env.seed(vec![alex()]).await;
        three_changes(&env);
        let mut run = AccountRun::default();
        let end = turn(
            &env,
            &mut run,
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", THREE, trouble()),
                Step::get("people/c1", Answer::Json(alex())),
                Step::update(
                    "people/c1",
                    "names",
                    Answer::Json(alex_with(true, false, false, 2)),
                )
                .body_without("/emailAddresses")
                .body_without("/biographies"),
                Step::update("people/c1", "biographies", trouble())
                    .body("/metadata/sources/0/etag", json!("e1-2")),
                Step::get("people/c1", Answer::Json(alex_with(true, false, false, 2))),
                Step::update(
                    "people/c1",
                    "emailAddresses",
                    Answer::Json(alex_with(true, true, false, 3)),
                ),
            ]),
        )
        .await;
        assert_eq!(end.stop, None);
        assert_eq!((end.report.sent, end.report.send_failed), (1, 1));
        assert_eq!(end.report.refused_fields, ["notes"]);
        let why = run.error.as_deref().unwrap();
        assert!(why.ends_with("Google didn't take: notes."), "{why}");
        assert!(env.dirty("people/c1"), "the note is still owed");

        // The next pass owes the note alone, and once Google takes it nothing is.
        let end = turn(
            &env,
            &mut run,
            then(vec![
                Step::get("people/c1", Answer::Json(alex_with(true, true, false, 3))),
                Step::update(
                    "people/c1",
                    "biographies",
                    Answer::Json(alex_with(true, true, true, 4)),
                ),
            ]),
        )
        .await;
        assert_eq!((end.report.sent, end.report.send_failed), (1, 0));
        assert!(!env.dirty("people/c1"));
        assert_eq!(run.error, None);
    }
}

#[tokio::test]
async fn an_update_google_took_despite_its_own_error_is_not_sent_again() {
    let env = env();
    env.seed(vec![alex()]).await;
    three_changes(&env);
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", THREE, own_error()),
                Step::get("people/c1", Answer::Json(alex_with(true, true, true, 2))),
            ]),
            Utc::now(),
        )
        .await;
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (1, 0));
    assert!(!env.dirty("people/c1"));
}

#[tokio::test]
async fn every_field_taken_on_its_own_leaves_nothing_owed() {
    let env = env();
    env.seed(vec![alex()]).await;
    three_changes(&env);
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", THREE, own_error()),
                Step::get("people/c1", Answer::Json(alex())),
                Step::update(
                    "people/c1",
                    "names",
                    Answer::Json(alex_with(true, false, false, 2)),
                ),
                Step::update(
                    "people/c1",
                    "biographies",
                    Answer::Json(alex_with(true, false, true, 3)),
                ),
                Step::update(
                    "people/c1",
                    "emailAddresses",
                    Answer::Json(alex_with(true, true, true, 4)),
                ),
            ]),
            Utc::now(),
        )
        .await;
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (1, 0));
    assert_eq!(end.report.refused, None);
    assert!(!env.dirty("people/c1"));
}

#[tokio::test]
async fn when_no_field_goes_the_next_contact_is_not_taken_apart_too() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    three_changes(&env);
    env.edit(env.person("people/c2"), |d| {
        bos_email(d);
        d.notes = "Met at the fair".into();
    });
    let read = || Step::get("people/c1", Answer::Json(alex()));
    let (end, script) = env
        .pass(
            then(vec![
                read(),
                Step::update("people/c1", THREE, own_error()),
                read(),
                Step::update("people/c1", "names", own_error()),
                read(),
                Step::update("people/c1", "biographies", own_error()),
                read(),
                Step::update("people/c1", "emailAddresses", own_error()),
                Step::get("people/c2", Answer::Json(bo())),
                Step::update("people/c2", "emailAddresses,biographies", own_error()),
            ]),
            Utc::now(),
        )
        .await;
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (0, 2));
    assert_eq!(end.report.refused, Some(500));
    assert!(env.dirty("people/c1") && env.dirty("people/c2"));
}

#[tokio::test]
async fn the_contact_not_taken_apart_goes_first_in_the_next_pass() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    three_changes(&env);
    env.edit(env.person("people/c2"), |d| {
        bos_email(d);
        d.notes = "Met at the fair".into();
    });
    let read = || Step::get("people/c1", Answer::Json(alex()));
    let nothing_of_alex = || {
        vec![
            read(),
            Step::update("people/c1", THREE, own_error()),
            read(),
            Step::update("people/c1", "names", own_error()),
            read(),
            Step::update("people/c1", "biographies", own_error()),
            read(),
            Step::update("people/c1", "emailAddresses", own_error()),
        ]
    };
    let bo_whole = || {
        vec![
            Step::get("people/c2", Answer::Json(bo())),
            Step::update("people/c2", "emailAddresses,biographies", own_error()),
        ]
    };
    let mut run = AccountRun::default();
    let first = nothing_of_alex().into_iter().chain(bo_whole()).collect();
    turn(&env, &mut run, then(first)).await;

    let mut steps = bo_whole();
    steps.extend([
        Step::get("people/c2", Answer::Json(bo())),
        Step::update("people/c2", "biographies", own_error()),
        Step::get("people/c2", Answer::Json(bo())),
        Step::update("people/c2", "emailAddresses", Answer::Json(bo_new())),
    ]);
    steps.extend(nothing_of_alex());
    let end = turn(&env, &mut run, then(steps)).await;
    assert_eq!((end.report.sent, end.report.send_failed), (1, 2));
}

#[tokio::test]
async fn a_field_google_took_despite_its_error_is_not_reported() {
    let env = env();
    env.seed(vec![alex()]).await;
    three_changes(&env);
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", THREE, own_error()),
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "names", own_error()),
                Step::get("people/c1", Answer::Json(alex_with(true, false, false, 2))),
                Step::update(
                    "people/c1",
                    "biographies",
                    Answer::Json(alex_with(true, false, true, 3)),
                ),
                Step::update(
                    "people/c1",
                    "emailAddresses",
                    Answer::Json(alex_with(true, true, true, 4)),
                ),
            ]),
            Utc::now(),
        )
        .await;
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (1, 0));
    assert!(end.report.refused_fields.is_empty());
    assert!(!env.dirty("people/c1"));
}

#[tokio::test]
async fn a_field_google_did_not_keep_turns_pm_only_beside_one_it_refuses() {
    let env = env();
    env.seed(vec![alex()]).await;
    let id = env.person("people/c1");
    env.edit(id, |d| {
        new_email(d);
        d.born_on = Some("1990-04-05".into());
    });
    let both = "birthdays,emailAddresses";
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", both, own_error()),
                Step::get("people/c1", Answer::Json(alex())),
                // Google answers without the birthday.
                Step::update(
                    "people/c1",
                    "birthdays",
                    Answer::Json(changed(alex(), 2, |_| {})),
                ),
                Step::update("people/c1", "emailAddresses", own_error()),
            ]),
            Utc::now(),
        )
        .await;
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (1, 1));
    let kept = env.run(|c| people::sources::sources_of(c, id).unwrap());
    assert_eq!(kept[0].didnt_keep, vec!["birthday".to_string()]);
    assert!(env.dirty("people/c1"), "the email is still owed");
}

/// A script that lets something happen in PM right after its request number `after` was answered.
struct Meanwhile<'a, F: Fn() + Sync> {
    script: &'a Script,
    after: usize,
    happens: F,
}

impl<F: Fn() + Sync> PeopleWire for Meanwhile<'_, F> {
    fn send(
        &self,
        plan: &RequestPlan,
    ) -> impl std::future::Future<Output = Result<Reply, WireError>> + Send {
        let answer = self.script.send(plan);
        if self.script.sent().len() == self.after {
            (self.happens)();
        }
        answer
    }
}

#[tokio::test]
async fn a_merge_or_the_switch_between_two_fields_stops_the_rest() {
    for switch in [false, true] {
        let env = env();
        env.seed(vec![alex()]).await;
        three_changes(&env);
        let id = env.person("people/c1");
        let script = Script::new(then(vec![
            Step::get("people/c1", Answer::Json(alex())),
            Step::update("people/c1", THREE, own_error()),
            Step::get("people/c1", Answer::Json(alex())),
            Step::update(
                "people/c1",
                "names",
                Answer::Json(alex_with(true, false, false, 2)),
            ),
        ]));
        let wire = Meanwhile {
            script: &script,
            // The groups, two reads, the refused update and the name.
            after: 5,
            happens: || {
                if switch {
                    env.run(|c| {
                        contacts_accounts::set_writing_choice(c, ACCT, Some(Choice::Paused))
                            .unwrap()
                    });
                } else {
                    env.store.hold_now(vec![id]);
                }
            },
        };
        let end = run_pass(&env.store, &wire, ACCOUNT, &ctl_at(Utc::now())).await;
        script.finished();
        assert_eq!((end.report.sent, end.report.send_failed), (1, 0));
        assert!(env.dirty("people/c1"), "the note and the email wait");
    }
}

#[tokio::test]
async fn google_being_unwell_does_not_take_a_contact_apart() {
    let env = env();
    env.seed(vec![alex()]).await;
    three_changes(&env);
    let unwell = Answer::Status(503, error_body(503, "UNAVAILABLE", "backendError"));
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", THREE, unwell),
            ]),
            Utc::now(),
        )
        .await;
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (0, 1));
}

#[tokio::test]
async fn a_delete_held_for_its_undo_goes_after_a_refusal_in_the_same_pass() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    env.edit(env.person("people/c1"), new_email);
    let (id, source) = (env.person("people/c2"), env.source("people/c2"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    env.store.offer_undo(UndoOpen {
        people: vec![id],
        groups: Vec::new(),
    });
    let mut run = AccountRun::default();
    let end = turn(
        &env,
        &mut run,
        then(vec![
            Step::get("people/c1", Answer::Json(alex())),
            Step::update("people/c1", "emailAddresses", bad_request()),
        ]),
    )
    .await;
    assert_eq!(end.report.send_failed, 1);
    assert_eq!(env.state("people/c2"), "pending_delete");
    // Nothing about it is newer than the pass, and it still doesn't wait for the quarter hour.
    assert!(tick_takes(&env, &run, 40));
}

#[tokio::test]
async fn with_the_people_api_off_only_a_new_change_brings_the_account_forward() {
    let env = env();
    env.seed(vec![alex()]).await;
    env.edit(env.person("people/c1"), new_email);
    let mut run = AccountRun::default();
    let off = Answer::Status(
        403,
        error_body(403, "PERMISSION_DENIED", "accessNotConfigured"),
    );
    let end = turn(&env, &mut run, cut_at(vec![Step::get("people/c1", off)])).await;
    assert!(matches!(end.stop, Some(Stop::ApiDisabled(_))));
    assert!(!tick_takes(&env, &run, 40));
    assert!(!owes(&env, &run, 3600));

    env.edit(env.person("people/c1"), |d| d.notes = "later".into());
    assert!(tick_takes(&env, &run, 20));
}

#[tokio::test]
async fn a_throttle_still_delays_a_new_change() {
    let env = env();
    env.seed(vec![alex()]).await;
    env.edit(env.person("people/c1"), new_email);
    let mut run = AccountRun::default();
    let end = turn(
        &env,
        &mut run,
        cut_at(vec![Step::get(
            "people/c1",
            Answer::Status(
                429,
                error_body(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"),
            ),
        )]),
    )
    .await;
    assert_eq!(end.stop, Some(Stop::Busy));
    env.edit(env.person("people/c1"), |d| d.notes = "later".into());
    for trigger in [Trigger::Tick, Trigger::Poke] {
        assert!(!turn_is_due(&run, trigger, Utc::now(), || true));
    }
}

#[tokio::test]
async fn a_delete_brings_the_account_forward_after_a_refusal_too() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    env.edit(env.person("people/c1"), new_email);
    let mut run = AccountRun::default();
    turn(
        &env,
        &mut run,
        then(vec![
            Step::get("people/c1", Answer::Json(alex())),
            Step::update("people/c1", "emailAddresses", bad_request()),
        ]),
    )
    .await;
    let (id, source) = (env.person("people/c2"), env.source("people/c2"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    assert!(!owes(&env, &run, 0));
    assert!(owes(&env, &run, 20));
}

#[tokio::test]
async fn a_contact_that_failed_goes_to_the_back() {
    let env = env();
    let cy = contact(3, "Cy", "Example", "cy@example.com");
    env.seed(vec![alex(), bo(), cy.clone()]).await;
    env.edit(env.person("people/c1"), new_email);
    env.edit(env.person("people/c2"), bos_email);
    env.edit(env.person("people/c3"), |d| {
        d.details[0].value = "cy.new@example.com".into()
    });
    // Marks are kept to the millisecond: the attempt below is later than every one of the edits.
    std::thread::sleep(std::time::Duration::from_millis(5));
    // The first is refused at the read, which by itself would leave its mark where it was, and the
    // second meets a throttle, which ends the pass before the third.
    let (end, script) = env
        .pass(
            cut_at(vec![
                Step::get("people/c1", bad_request()),
                Step::get(
                    "people/c2",
                    Answer::Status(
                        429,
                        error_body(429, "RESOURCE_EXHAUSTED", "rateLimitExceeded"),
                    ),
                ),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, Some(Stop::Busy));
    script.finished();
    // Next time the two that haven't been refused go first.
    let cy_new = changed(cy.clone(), 2, |p| {
        p["emailAddresses"][0]["value"] = json!("cy.new@example.com")
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c2", Answer::Json(bo())),
                Step::update("people/c2", "emailAddresses", Answer::Json(bo_new())),
                Step::get("people/c3", Answer::Json(cy)),
                Step::update("people/c3", "emailAddresses", Answer::Json(cy_new)),
                Step::get("people/c1", Answer::Json(alex())),
                Step::update("people/c1", "emailAddresses", Answer::Json(alex_new())),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
}

#[tokio::test]
async fn a_database_error_on_one_contact_does_not_stop_the_others() {
    let env = env();
    env.seed(vec![alex(), bo()]).await;
    env.edit(env.person("people/c1"), new_email);
    env.edit(env.person("people/c2"), bos_email);
    env.run(|c| {
        c.execute_batch(
            "CREATE TRIGGER broken BEFORE UPDATE ON person_sources \
              WHEN OLD.external_id = 'people/c1' BEGIN SELECT RAISE(ABORT, 'broken'); END",
        )
        .unwrap()
    });
    let (end, script) = env
        .pass(
            then(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::get("people/c2", Answer::Json(bo())),
                Step::update("people/c2", "emailAddresses", Answer::Json(bo_new())),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!((end.report.sent, end.report.send_failed), (1, 1));
    assert!(env.dirty("people/c1") && !env.dirty("people/c2"));
}

#[tokio::test]
async fn a_delete_waits_while_its_undo_is_offered() {
    let env = env();
    env.seed(vec![alex()]).await;
    let (id, source) = (env.person("people/c1"), env.source("people/c1"));
    env.run(|c| people::trash_people(c, &[id], &[source]).unwrap());
    assert_eq!(env.run(|c| outbound::trashed_lately(c, 15).unwrap()), [id]);
    env.store.offer_undo(UndoOpen {
        people: vec![id],
        groups: Vec::new(),
    });
    let (end, script) = env.pass(tail(), Utc::now()).await;
    assert_eq!((end.stop, end.report.send_failed), (None, 0));
    script.finished();
    assert_eq!(env.state("people/c1"), "pending_delete");

    env.store.offer_undo(UndoOpen::default());
    let (end, script) = env
        .pass(
            deleting(vec![
                Step::get("people/c1", Answer::Json(alex())),
                Step::delete("people/c1", Answer::Json(json!({}))),
            ]),
            Utc::now(),
        )
        .await;
    assert_eq!(end.stop, None);
    script.finished();
    assert_eq!(env.state("people/c1"), "ignored");

    // The offer is over once the person has been in Trash a while.
    env.run(|c| {
        c.execute(
            "UPDATE people SET trashed_at = '2026-01-01T00:00:00.000Z' WHERE id = ?1",
            params![id],
        )
        .unwrap()
    });
    assert!(env
        .run(|c| outbound::trashed_lately(c, 15).unwrap())
        .is_empty());
}
