// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where each thing of a person is stored, in every state a link can be in; and the rule under it, that a
//! thing a provider has no box for is written nowhere there. The agreed copies are what the engine's own
//! writers make and its own readers read back, so none of this is a table of what fits where. Every
//! person is invented.

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::super::test_support::store;
use super::*;
use crate::contacts_accounts::{ListsChoice, ListsMode};
use crate::people::{DetailDraft, PersonDraft, PROVIDER_GOOGLE, STATE_LOCAL_ONLY};
use crate::people_google::map::{fields_of, person_for_create, read_person};
use crate::people_google::plan::{update_contact, UpdateInput};
use crate::people_icloud::map as icloud_map;

const GOOGLE: Acct<'static> = Acct {
    provider: PROVIDER_GOOGLE,
    email: "me@example.org",
};
/// At the same address as the Google one.
const ICLOUD: Acct<'static> = Acct {
    provider: PROVIDER_ICLOUD,
    email: "me@example.org",
};

use State::{Apart, Asked, NotThere, Partly, Same, Unheard, Waiting};

struct Env {
    _dir: tempfile::TempDir,
    conn: Connection,
}

fn env(accounts: &[Acct]) -> Env {
    let (dir, conn) = store();
    for &acct in accounts {
        contacts_accounts::upsert_source_for(&conn, acct).unwrap();
        contacts_accounts::set_sync_mode_for(&conn, acct, Some(SyncMode::Live)).unwrap();
    }
    Env { _dir: dir, conn }
}

fn detail(kind: &str, value: &str) -> DetailDraft {
    DetailDraft {
        kind: kind.into(),
        value: value.into(),
        ..DetailDraft::default()
    }
}

/// Dee, with the details given.
fn dee(details: Vec<DetailDraft>) -> PersonDraft {
    PersonDraft {
        given_name: "Dee".into(),
        family_name: "Example".into(),
        details,
        ..PersonDraft::default()
    }
}

fn card_of(name: &str) -> Card {
    Card {
        display_name: name.into(),
        given_name: name.into(),
        ..Card::default()
    }
}

/// What the account's contact says once everything PM could send of this card has been: made by the
/// provider's own writer and read back by its own reader.
fn as_held(acct: Acct, card: &Card, starred: bool) -> Snap {
    let labels = card.labels.clone();
    if acct.provider == PROVIDER_ICLOUD {
        let made = plan::new_card("dee-1", card).unwrap();
        let read = icloud_map::read_person("/book/dee-1.vcf", Some("e1"), &made.text);
        return Snap::of(&read.unwrap(), labels).unwrap();
    }
    let mut person = person_for_create(card, starred, &[], "dee-1");
    person["resourceName"] = json!("people/c1");
    person["etag"] = json!("e1");
    Snap::of(&read_person(&person).unwrap(), labels).unwrap()
}

impl Env {
    fn person(&self, draft: &PersonDraft) -> i64 {
        people::create_person(&self.conn, draft).unwrap()
    }

    fn tx<T>(&self, f: impl FnOnce(&Connection) -> T) -> T {
        let tx = self.conn.unchecked_transaction().unwrap();
        let out = f(&tx);
        tx.commit().unwrap();
        out
    }

    fn run(&self, sql: &str) {
        self.conn.execute(sql, []).unwrap();
    }

    /// A live link, as it is once PM has sent all it can.
    fn link(&self, person: i64, acct: Acct, at: &str) -> i64 {
        let pm = people::get_person_core(&self.conn, person).unwrap();
        let snap = as_held(acct, &Card::from_person(&pm), pm.starred);
        self.link_saying(person, acct, at, &snap)
    }

    /// The link says what PM has now, as after a send that arrived.
    fn agree(&self, person: i64, acct: Acct) {
        let pm = people::get_person_core(&self.conn, person).unwrap();
        let snap = as_held(acct, &Card::from_person(&pm), pm.starred);
        let sql = "UPDATE person_sources SET snapshot = ?2 WHERE person_id = ?1";
        self.conn
            .execute(sql, params![person, snap.to_json()])
            .unwrap();
    }

    fn link_saying(&self, person: i64, acct: Acct, at: &str, snap: &Snap) -> i64 {
        self.tx(|tx| {
            tx.execute(
                "INSERT INTO person_sources(person_id, provider, account, external_id, etag, \
                        snapshot, state, synced_at) \
                 VALUES (?1, ?2, ?3, ?4, 'e1', ?5, 'linked', '2026-12-18T10:00:00Z')",
                params![person, acct.provider, acct.email, at, snap.to_json()],
            )
            .unwrap();
            let link = tx.last_insert_rowid();
            people::pairs::agree(tx, person, link, &[]).unwrap();
            link
        })
    }

    /// An edit in PM, as the page saves one.
    fn edit(&self, person: i64, f: impl FnOnce(&mut PersonDraft)) {
        let now = people::get_person(&self.conn, person).unwrap();
        let mut draft = super::super::write_tests::draft_of(&now);
        f(&mut draft);
        people::update_person(&self.conn, person, &draft, &now.updated_at).unwrap();
    }

    fn label(&self, person: i64, name: &str) -> i64 {
        let label = people::ensure_label(&self.conn, name).unwrap();
        people::label_people(&self.conn, &[person], label).unwrap();
        label
    }

    /// The label's list on an account; `None` for a label kept in PM only.
    fn list(&self, acct: Acct, label: i64, at: Option<&str>) {
        self.conn
            .execute(
                "INSERT INTO label_sources(label_id, provider, account, external_id) \
                 VALUES (?1, ?2, ?3, ?4)",
                params![label, acct.provider, acct.email, at],
            )
            .unwrap();
    }

    fn ask(&self, link: i64, open: &[Conflict]) {
        let sql = "UPDATE person_sources SET conflicts = ?2 WHERE id = ?1";
        let open = serde_json::to_string(open).unwrap();
        self.conn.execute(sql, params![link, open]).unwrap();
    }

    fn stored(&self, person: i64, sending: &[Acct]) -> Stored {
        let sending: Vec<AcctKey> = sending.iter().map(|a| a.key()).collect();
        stored_where(&self.conn, Some(person), &sending).unwrap()
    }

    /// Each thing that isn't everywhere, by a word for it, and its state in each place; in the order of
    /// the words.
    fn said(&self, person: i64, sending: &[Acct]) -> Vec<(String, Vec<State>)> {
        let stored = self.stored(person, sending);
        let pm = people::get_person_core(&self.conn, person).unwrap();
        let word = |t: &Thing| match (t.field, t.id) {
            ("detail", Some(id)) => {
                let mut details = pm.details.iter();
                details.find(|d| d.id == id).unwrap().kind.clone()
            }
            ("label", Some(id)) => {
                let mut labels = pm.labels.iter();
                labels.find(|l| l.id == id).unwrap().name.clone()
            }
            (field, _) => field.to_string(),
        };
        let states = |t: &Thing| t.at.iter().map(|at| at.state).collect();
        let things = stored.things.iter();
        let mut said: Vec<_> = things.map(|t| (word(t), states(t))).collect();
        said.sort();
        said
    }
}

fn says(said: &[(String, Vec<State>)], want: &[(&str, &[State])]) {
    let want: Vec<(String, Vec<State>)> = want
        .iter()
        .map(|(what, at)| (what.to_string(), at.to_vec()))
        .collect();
    assert_eq!(said, want);
}

// --- what is there -----------------------------------------------------------------------------------------

/// Everything PM can hold of someone, sent to both: what isn't in iCloud is what iCloud has no place for,
/// and the rest is said of nothing.
#[test]
fn only_what_is_not_everywhere_is_said() {
    let env = env(&[GOOGLE, ICLOUD]);
    let mut work = detail("work", "Example Ltd");
    work.parts = Some(json!({ "title": "Engineer" }));
    (work.from_date, work.is_current) = (Some("2019-03".into()), true);
    let mut custom = detail("custom", "Biscuit");
    custom.label = "Pet".into();
    let mut address = detail("address", "1 Example Road\nLeeds");
    address.parts = Some(json!({ "street": "1 Example Road", "city": "Leeds" }));
    let person = env.person(&PersonDraft {
        born_on: Some("1990-04-15".into()),
        notes: "Likes tea".into(),
        met_where: "A climbing wall".into(),
        starred: true,
        ..dee(vec![
            detail("email", "dee@example.org"),
            detail("phone", "07700 900001"),
            address,
            detail("web", "https://example.org/dee"),
            work,
            detail("school", "Example College"),
            detail("nickname", "Dee-Dee"),
            detail("former_name", "Dee Sample"),
            detail("date", "2020-06-05"),
            detail("date", "2021"),
            detail("relation", "Cy Example"),
            custom,
            detail("location", "Leeds"),
        ])
    });
    env.link(person, GOOGLE, "people/c1");
    // What an iPhone calls a link nobody labelled, PM has learnt from the card by the time they agree.
    env.run("UPDATE person_details SET label = 'Website' WHERE kind = 'web'");
    env.link(person, ICLOUD, "/book/dee-1.vcf");
    env.run(
        "UPDATE person_sources SET snapshot = replace(snapshot, \
            '\"kind\":\"web\",\"label\":\"\"', '\"kind\":\"web\",\"label\":\"Website\"')",
    );
    let both = [GOOGLE, ICLOUD];
    for sending in [&both[..], &[]] {
        let stored = env.stored(person, sending);
        let places = stored.places.iter().map(|p| p.provider.as_str());
        assert_eq!(
            places.collect::<Vec<_>>(),
            [PROVIDER_GOOGLE, PROVIDER_ICLOUD]
        );
        assert!(!stored.elsewhere);
        says(
            &env.said(person, sending),
            &[
                ("custom", &[Same, NotThere]),
                ("date", &[NotThere, NotThere]),
                ("former_name", &[Same, NotThere]),
                ("school", &[Same, NotThere]),
                ("star", &[Same, NotThere]),
                ("work", &[Same, Partly]),
            ],
        );
        let all = stored.things.iter().flat_map(|t| &t.at);
        let lacks: Vec<_> = all.flat_map(|at| at.lacks.clone()).collect();
        assert_eq!(lacks, ["dates"]);
    }
    // Marked, as someone who has just been edited is, what can't go is still not on its way.
    env.run("UPDATE person_sources SET dirty_at = '2026-12-18T10:00:00Z'");
    let said = env.said(person, &both);
    assert_eq!(said.len(), 6);
    assert!(
        said.iter().all(|(_, at)| !at.contains(&Waiting)),
        "{said:?}"
    );
}

/// A date known by its year only is PM's own, and one Google has as the first of the month is there.
#[test]
fn a_date_known_by_its_year_is_only_in_pm() {
    let env = env(&[GOOGLE]);
    let person = env.person(&dee(vec![
        detail("date", "2021"),
        detail("date", "2019-06"),
    ]));
    env.link(person, GOOGLE, "people/c1");
    env.run("UPDATE person_sources SET dirty_at = '2026-12-18T10:00:00Z'");
    says(&env.said(person, &[GOOGLE]), &[("date", &[NotThere])]);
    env.edit(person, |d| d.details[1].value = "2019".into());
    let said = [("date", &[NotThere][..]), ("date", &[NotThere][..])];
    says(&env.said(person, &[GOOGLE]), &said);
}

/// Google can't keep a year alone on a school: the school is there without its dates, and not on its way.
#[test]
fn a_school_dated_by_a_year_is_at_google_without_its_dates() {
    let env = env(&[GOOGLE]);
    let mut school = detail("school", "Example College");
    school.from_date = Some("2026".into());
    let person = env.person(&dee(vec![school]));
    env.link(person, GOOGLE, "people/c1");
    env.run("UPDATE person_sources SET dirty_at = '2026-12-18T10:00:00Z'");
    says(&env.said(person, &[GOOGLE]), &[("school", &[Partly])]);
    let lacks = || env.stored(person, &[GOOGLE]).things[0].at[0].lacks.clone();
    assert_eq!(lacks(), ["dates"]);

    // Of a start and an end, the one with a month is there.
    env.edit(person, |d| d.details[0].to_date = Some("2028-06".into()));
    env.agree(person, GOOGLE);
    says(&env.said(person, &[GOOGLE]), &[("school", &[Partly])]);
    assert_eq!(lacks(), ["date"]);
    // Known by its year only from now on: Google still has the month, and is yet to be told.
    env.edit(person, |d| d.details[0].to_date = Some("2028".into()));
    says(&env.said(person, &[GOOGLE]), &[("school", &[Waiting])]);
}

/// What the page is handed has field words, ids and accounts in it, and nothing of the person.
#[test]
fn no_value_is_in_the_answer() {
    let env = env(&[GOOGLE, ICLOUD]);
    let person = env.person(&dee(vec![
        detail("school", "Zebra College"),
        detail("email", "zebra@example.org"),
    ]));
    env.link(person, GOOGLE, "people/c1");
    env.link(person, ICLOUD, "/book/dee-1.vcf");
    env.label(person, "Zebras");
    env.edit(person, |d| d.notes = "A zebra".into());
    let stored = env.stored(person, &[GOOGLE]);
    assert_eq!(stored.things.len(), 3);
    let text = serde_json::to_string(&stored).unwrap().to_lowercase();
    assert!(!text.contains("zebra") && !text.contains("dee"), "{text}");
}

// --- on its way, or not --------------------------------------------------------------------------------------

/// A change is on its way only while PM is sending it.
#[test]
fn a_change_is_promised_only_while_it_will_go() {
    let env = env(&[GOOGLE, ICLOUD]);
    let person = env.person(&dee(vec![detail("email", "dee@example.org")]));
    let google = env.link(person, GOOGLE, "people/c1");
    env.link(person, ICLOUD, "/book/dee-1.vcf");
    assert_eq!(env.said(person, &[]), []);
    env.edit(person, |d| {
        d.notes = "New".into();
        d.details[0].value = "d@example.org".into();
        d.details.push(detail("phone", "07700 900001"));
    });
    let all = |google: State, icloud: State| -> Vec<(String, Vec<State>)> {
        ["email", "notes", "phone"]
            .map(|what| (what.to_string(), vec![google, icloud]))
            .to_vec()
    };
    let both = [GOOGLE, ICLOUD];
    assert_eq!(env.said(person, &both), all(Waiting, Waiting));
    assert_eq!(env.said(person, &[ICLOUD]), all(NotThere, Waiting));
    assert_eq!(env.said(person, &[]), all(NotThere, NotThere));
    // An edit leaves an older one there; what is new leaves nothing.
    let stored = env.stored(person, &both);
    let older = stored.things.iter().filter(|t| t.at[0].other);
    assert_eq!(older.count(), 1);

    // Its Sync is paused, or it is signed out: whatever the switch says, nothing goes and nothing is read.
    let since = |at: Option<&str>| {
        contacts_accounts::set_paused_for(&env.conn, GOOGLE, at.map(str::to_string)).unwrap();
    };
    since(Some("2026-12-18T10:00:00Z"));
    assert_eq!(env.said(person, &both), all(NotThere, Waiting));
    let places = env.stored(person, &both).places;
    let current: Vec<_> = places.iter().map(|p| p.current).collect();
    assert_eq!(current, [false, true]);
    since(None);
    env.run("UPDATE connector_sources SET state = 'unreachable' WHERE provider = 'google'");
    assert_eq!(env.said(person, &both), all(NotThere, Waiting));
    env.run("UPDATE connector_sources SET state = 'ok'");

    // Nothing is sent for someone in Trash.
    people::trash_people(&env.conn, &[person], &[]).unwrap();
    assert_eq!(env.said(person, &both), all(NotThere, NotThere));
    people::restore_people(&env.conn, &[person]).unwrap();

    // A link nothing has marked waits for the next edit, so nothing is on its way there.
    env.run(&format!(
        "UPDATE person_sources SET dirty_at = NULL WHERE id = {google}"
    ));
    assert_eq!(env.said(person, &both), all(NotThere, Waiting));

    // A contact PM can't read any more: nothing goes there, and PM vouches for nothing it holds now.
    env.tx(|tx| unreadable::note(tx, google).unwrap());
    let places = env.stored(person, &both).places;
    let current: Vec<_> = places.iter().map(|p| p.current).collect();
    assert_eq!(current, [false, true]);
}

/// iCloud keeps one company and one nickname: another of either isn't on its way.
#[test]
fn a_second_nickname_is_not_on_its_way_to_icloud() {
    let env = env(&[GOOGLE, ICLOUD]);
    let mut job = detail("work", "Example Ltd");
    job.is_current = true;
    let person = env.person(&dee(vec![detail("nickname", "Dee-Dee"), job]));
    env.link(person, GOOGLE, "people/c1");
    env.link(person, ICLOUD, "/book/dee-1.vcf");
    env.edit(person, |d| {
        d.details.push(detail("nickname", "Dizzy"));
        d.details.push(detail("work", "Sample Ltd"));
    });
    says(
        &env.said(person, &[GOOGLE, ICLOUD]),
        &[
            ("nickname", &[Waiting, NotThere]),
            ("work", &[Waiting, NotThere]),
        ],
    );
}

/// Kept in PM by the user's own answer, refused by Google, or still being asked about: none is on its way.
#[test]
fn what_stays_and_what_is_asked_about() {
    let env = env(&[GOOGLE]);
    let person = env.person(&PersonDraft {
        notes: "Old".into(),
        ..dee(vec![detail("email", "dee@example.org")])
    });
    let link = env.link(person, GOOGLE, "people/c1");
    env.edit(person, |d| {
        d.notes = "New".into();
        d.born_on = Some("1990-04-15".into());
        d.details[0].value = "d@example.org".into();
    });
    let question = |field: &str, key: Option<&str>, pm: Value, google: Value| Conflict {
        field: field.into(),
        item_key: key.map(str::to_string),
        attribute: None,
        pm,
        google,
        seen_at: "2026-12-18T10:00:00Z".into(),
        unwritable: false,
    };
    let notes = question("notes", None, json!("New"), json!("Old"));
    let email = question(
        "email",
        Some("dee@example.org"),
        json!({ "kind": "email", "value": "d@example.org" }),
        json!({ "kind": "email", "value": "dee@example.org" }),
    );
    env.ask(link, &[notes.clone(), email]);
    says(
        &env.said(person, &[GOOGLE]),
        &[
            ("birthday", &[Waiting]),
            ("email", &[Asked]),
            ("notes", &[Asked]),
        ],
    );
    env.ask(link, &[]);
    outbox::keep_in_pm(&env.conn, link, &notes).unwrap();
    outbox::add_pm_only(&env.conn, link, &["birthday".into()]).unwrap();
    says(
        &env.said(person, &[GOOGLE]),
        &[
            ("birthday", &[NotThere]),
            ("email", &[Waiting]),
            ("notes", &[NotThere]),
        ],
    );
    // Google has its own note and email still, and never had a birthday.
    let stored = env.stored(person, &[GOOGLE]);
    let other = stored.things.iter().map(|t| (t.field, t.at[0].other));
    assert_eq!(
        other.collect::<Vec<_>>(),
        [("birthday", false), ("notes", true), ("detail", true)]
    );
}

/// Sent to iCloud, and no answer came: PM can't say it is there, nor that it isn't.
#[test]
fn a_write_nobody_answered_is_neither_there_nor_not() {
    let env = env(&[ICLOUD]);
    let person = env.person(&dee(vec![detail("email", "dee@example.org")]));
    let link = env.link(person, ICLOUD, "/book/dee-1.vcf");
    env.edit(person, |d| d.notes = "New".into());
    let pm = people::get_person_core(&env.conn, person).unwrap();
    let mut snap = as_held(ICLOUD, &Card::from_person(&pm), false);
    snap.sent = Some(snap.card.clone());
    snap.card.notes.clear();
    let sql = "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1";
    env.conn
        .execute(sql, params![link, snap.to_json()])
        .unwrap();
    says(&env.said(person, &[]), &[("notes", &[Unheard])]);
    says(&env.said(person, &[ICLOUD]), &[("notes", &[Waiting])]);
    // Changed again since, PM's own is certainly not there.
    env.edit(person, |d| d.notes = "Newer".into());
    says(&env.said(person, &[]), &[("notes", &[NotThere])]);
}

// --- which places there are ----------------------------------------------------------------------------------

#[test]
fn only_linked_accounts_with_a_live_copy_are_places() {
    let env = env(&[ICLOUD]);
    let school = || dee(vec![detail("school", "Example College")]);
    // In no account at all.
    let person = env.person(&school());
    let stored = env.stored(person, &[]);
    assert!(!stored.elsewhere);
    assert_eq!((stored.places.len(), stored.things.len()), (0, 0));
    assert_eq!(stored.accounts.len(), 1);

    env.link(person, ICLOUD, "/book/dee-1.vcf");
    let link = env.link(person, GOOGLE, "people/c1");
    let places = |stored: &Stored| -> Vec<String> {
        stored.places.iter().map(|p| p.provider.clone()).collect()
    };
    // The Google account isn't linked (its links were kept): it isn't named, but may well have a copy.
    let stored = env.stored(person, &[]);
    assert_eq!(places(&stored), [PROVIDER_ICLOUD]);
    assert!(stored.elsewhere);
    says(&env.said(person, &[]), &[("school", &[NotThere])]);

    contacts_accounts::upsert_source_for(&env.conn, GOOGLE).unwrap();
    let mode = |mode| contacts_accounts::set_sync_mode_for(&env.conn, GOOGLE, Some(mode)).unwrap();
    mode(SyncMode::Once);
    assert_eq!(places(&env.stored(person, &[])), [PROVIDER_ICLOUD]);
    mode(SyncMode::Live);
    let stored = env.stored(person, &[]);
    assert_eq!(places(&stored), [PROVIDER_GOOGLE, PROVIDER_ICLOUD]);
    assert!(!stored.elsewhere);

    // What a link that isn't live says of a copy.
    for (state, dirty, elsewhere) in [
        (STATE_LOCAL_ONLY, "NULL", true),
        ("pending_delete", "NULL", true),
        // Deleted there, and "Keep in PM only" or PM's own delete since.
        (STATE_IGNORED, "NULL", false),
        (STATE_GONE, "NULL", false),
        (STATE_PENDING_CREATE, "'2026-12-18'", false),
        (STATE_PENDING_CREATE, "NULL", true),
    ] {
        env.run(&format!(
            "UPDATE person_sources SET state = '{state}', dirty_at = {dirty} WHERE id = {link}"
        ));
        let stored = env.stored(person, &[GOOGLE]);
        assert_eq!(places(&stored), [PROVIDER_ICLOUD], "{state}");
        assert_eq!(stored.elsewhere, elsewhere, "{state}");
    }
    // A file they were imported from is no account.
    let filed = env.person(&school());
    env.run(&format!(
        "INSERT INTO person_sources(person_id, provider, account, state) \
         VALUES ({filed}, 'vcard', '', 'linked')"
    ));
    let stored = env.stored(filed, &[]);
    assert!(stored.places.is_empty() && !stored.elsewhere);
}

/// Two people merged into one can have two contacts on one account. It is one place, and what either
/// contact has is there.
#[test]
fn two_contacts_on_one_account_are_one_place() {
    let second = Acct::google("work@example.org");
    let env = env(&[GOOGLE, second]);
    let person = env.person(&dee(vec![detail("email", "dee@example.org")]));
    let mut name_only = card_of("Dee");
    name_only.family_name = "Example".into();
    let name_only = as_held(GOOGLE, &name_only, false);
    env.link_saying(person, GOOGLE, "people/c1", &name_only);
    says(&env.said(person, &[]), &[("email", &[NotThere])]);
    env.link(person, GOOGLE, "people/c2");
    let stored = env.stored(person, &[]);
    assert_eq!((stored.places.len(), stored.things.len()), (1, 0));
    // Another account of the same provider is another place.
    env.link_saying(person, second, "people/c3", &name_only);
    let stored = env.stored(person, &[]);
    let at: Vec<_> = stored.places.iter().map(|p| p.acct.as_str()).collect();
    assert_eq!(at, [GOOGLE.email, second.email]);
    says(&env.said(person, &[]), &[("email", &[Same, NotThere])]);
}

// --- the name ------------------------------------------------------------------------------------------------

#[test]
fn a_name_is_its_parts_and_the_one_typed_over_them_is_another_thing() {
    let env = env(&[GOOGLE, ICLOUD]);
    let person = env.person(&dee(vec![]));
    env.link(person, GOOGLE, "people/c1");
    env.link(person, ICLOUD, "/book/dee-1.vcf");
    assert_eq!(env.said(person, &[]), []);
    let both = [GOOGLE, ICLOUD];
    env.edit(person, |d| d.display_name = "The plumber".into());
    says(
        &env.said(person, &both),
        &[("shown_name", &[NotThere, NotThere])],
    );
    env.edit(person, |d| {
        d.display_name = String::new();
        d.family_name = "Sample".into();
    });
    says(&env.said(person, &both), &[("name", &[Waiting, Waiting])]);
}

/// Someone with no name parts goes by one text, and a new one goes to both, as the record says. One that only
/// differs from what an account has, with nobody having renamed them, goes nowhere.
#[test]
fn a_rename_of_someone_with_one_text_for_a_name() {
    let env = env(&[GOOGLE, ICLOUD]);
    let person = env.person(&PersonDraft {
        display_name: "The plumber".into(),
        ..PersonDraft::default()
    });
    let snap = Snap {
        card: Card {
            display_name: "The plumber".into(),
            ..Card::default()
        },
        ..Snap::default()
    };
    env.link_saying(person, GOOGLE, "people/c1", &snap);
    env.link_saying(person, ICLOUD, "/book/dee-1.vcf", &snap);
    assert_eq!(env.said(person, &[]), []);
    env.edit(person, |d| d.display_name = "Bo the plumber".into());
    let both = [GOOGLE, ICLOUD];
    says(&env.said(person, &both), &[("name", &[Waiting, Waiting])]);
    says(
        &env.said(person, &[ICLOUD]),
        &[("name", &[NotThere, Waiting])],
    );
    says(&env.said(person, &[]), &[("name", &[NotThere, NotThere])]);
    env.run("DELETE FROM settings WHERE key = 'contacts_former_names'");
    says(&env.said(person, &both), &[("name", &[NotThere, NotThere])]);
}

// --- labels ----------------------------------------------------------------------------------------------------

#[test]
fn a_label_stands_by_its_own_rules() {
    let env = env(&[GOOGLE, ICLOUD]);
    let person = env.person(&dee(vec![]));
    let tea = env.label(person, "Tea");
    env.link(person, GOOGLE, "people/c1");
    env.link(person, ICLOUD, "/book/dee-1.vcf");
    env.list(GOOGLE, tea, Some("contactGroups/a"));
    env.list(ICLOUD, tea, Some("/book/tea.vcf"));
    let both = [GOOGLE, ICLOUD];
    assert_eq!(env.said(person, &both), []);

    // One put on them since, which has no list anywhere yet.
    let walks = env.label(person, "Walks");
    let walks_is = |at: [State; 2], sending: &[Acct]| {
        says(&env.said(person, sending), &[("Walks", &at)]);
    };
    walks_is([Waiting, Waiting], &both);
    walks_is([NotThere, NotThere], &[]);
    // An iCloud list is sent for the difference, whatever became of the person's mark.
    env.run("UPDATE person_sources SET dirty_at = NULL");
    walks_is([NotThere, Waiting], &both);

    // Kept in PM only, by the user's answer.
    env.list(ICLOUD, walks, None);
    walks_is([NotThere, NotThere], &both);
    env.run("DELETE FROM label_sources WHERE external_id IS NULL");

    // Deleted at Google, and the user hasn't said what to do. (Dee's copy still names it.)
    env.tx(|tx| groups::note_deleted(tx, GOOGLE, tea).unwrap());
    says(
        &env.said(person, &both),
        &[("Tea", &[Asked, Same]), ("Walks", &[NotThere, Waiting])],
    );
    crate::db::delete_setting(&env.conn, groups::NOTES_KEY).unwrap();

    // Renamed in PM: the lists still have the old name.
    people::unlabel_people(&env.conn, &[person], walks).unwrap();
    people::rename_label(&env.conn, tea, "Coffee").unwrap();
    says(&env.said(person, &both), &[("Coffee", &[Waiting, Waiting])]);
    says(
        &env.said(person, &[GOOGLE]),
        &[("Coffee", &[Waiting, NotThere])],
    );
    let stored = env.stored(person, &[]);
    assert!(stored.things[0].at.iter().all(|at| at.other));
    // The rename is the label's own: it goes, although nothing is sent for someone in Trash.
    people::trash_people(&env.conn, &[person], &[]).unwrap();
    says(&env.said(person, &both), &[("Coffee", &[Waiting, Waiting])]);
}

/// Lists that are left alone, or were copied once, aren't kept in step: PM says nothing of any one label.
#[test]
fn labels_apart_are_said_of_the_place_and_not_of_each_label() {
    let env = env(&[GOOGLE, ICLOUD]);
    let person = env.person(&PersonDraft {
        starred: true,
        ..dee(vec![])
    });
    env.link(person, GOOGLE, "people/c1");
    env.link(person, ICLOUD, "/book/dee-1.vcf");
    env.label(person, "Tea");
    for (mode, copied) in [
        (ListsMode::Off, None),
        (ListsMode::Once, Some("2026-12-18")),
    ] {
        for acct in [GOOGLE, ICLOUD] {
            let copied = copied.map(str::to_string);
            let choice = Some(ListsChoice { mode, copied });
            contacts_accounts::set_lists_for(&env.conn, acct, choice).unwrap();
        }
        let stored = env.stored(person, &[GOOGLE, ICLOUD]);
        assert!(stored.places.iter().all(|p| !p.labels));
        // The star is no list of anybody's: Google has it, and iCloud has no place for it.
        says(&env.said(person, &[GOOGLE]), &[("star", &[Same, NotThere])]);
    }
    // One apart and one kept: the label is said of the one that is kept.
    contacts_accounts::set_lists_for(&env.conn, GOOGLE, None).unwrap();
    says(
        &env.said(person, &[GOOGLE]),
        &[("Tea", &[Waiting, Apart]), ("star", &[Same, NotThere])],
    );
}

// --- the boxes -----------------------------------------------------------------------------------------------

#[test]
fn an_account_says_what_it_has_no_box_for() {
    let env = env(&[GOOGLE, ICLOUD]);
    let stored = stored_where(&env.conn, None, &[ICLOUD.key()]).unwrap();
    let accounts = stored.accounts.iter();
    let said: Vec<_> = accounts
        .map(|a| (&a.provider[..], a.sends, &a.no_box[..]))
        .collect();
    let none_in_icloud = [
        "school",
        "former_name",
        "custom",
        "location",
        "to_you",
        "work_dates",
        "met",
    ];
    assert_eq!(
        said,
        [
            (PROVIDER_GOOGLE, false, &["location", "to_you", "met"][..]),
            (PROVIDER_ICLOUD, true, &none_in_icloud[..]),
        ]
    );
    assert!(stored.places.is_empty() && stored.things.is_empty());
}

/// Marks no contact would have by itself. (A date's is its own, written with dashes or without.)
const MARKS: [&str; 6] = ["qxvalue", "qxlabel", "qxpart", "qxmet", "1987-06", "198706"];

/// A detail of this kind, marked in everything it has.
fn marked(kind: &str) -> CardDetail {
    let value = match kind {
        "date" => "1987-06-05",
        "web" => "https://example.org/qxvalue",
        _ => "qxvalue",
    };
    let parts = match kind {
        "work" => Some(json!({ "title": "qxpart", "department": "qxpart2" })),
        "school" => Some(json!({ "field": "qxpart" })),
        "address" => Some(json!({ "street": "qxvalue", "city": "qxpart" })),
        _ => None,
    };
    let dated = matches!(kind, "work" | "school" | "location");
    let labelled = !dated && !matches!(kind, "nickname" | "former_name");
    CardDetail {
        kind: kind.into(),
        label: if labelled { "qxlabel" } else { "" }.into(),
        value: value.into(),
        parts,
        from_date: dated.then(|| "1987-06".to_string()),
        to_date: None,
        is_current: dated,
    }
}

fn adding(detail: CardDetail) -> Send {
    Send::AddItem {
        row: 0,
        detail,
        primary: false,
    }
}

/// The lines of a card that have a mark in them, by property (`item1.X-ABLabel` is `X-ABLABEL`).
fn marked_lines(card: &str) -> Vec<String> {
    let unfolded = card.replace("\r\n ", "");
    let lines = unfolded.split("\r\n").filter(|line| {
        let line = line.to_lowercase();
        MARKS.iter().any(|mark| line.contains(mark))
    });
    let property = |line: &str| {
        let head = line.split([':', ';']).next().unwrap();
        head.rsplit('.').next().unwrap().to_uppercase()
    };
    lines.map(property).collect()
}

/// The fields of a Google contact that have a mark in them.
fn marked_fields(person: &Value) -> Vec<String> {
    let has_mark = |v: &Value| {
        let text = v.to_string().to_lowercase();
        // Google writes a date in pieces.
        let dated = text.contains(r#""year":1987"#);
        dated || MARKS.iter().any(|mark| text.contains(mark))
    };
    let fields = person.as_object().unwrap().iter();
    let marked = fields.filter(|(_, v)| has_mark(v));
    marked.map(|(field, _)| field.clone()).collect()
}

/// The marks are in what a kind has of its own, and nowhere else; a kind that has nothing has none.
fn only_in(found: Vec<String>, own: &[&str], what: &str) {
    assert_eq!(found.is_empty(), own.is_empty(), "{what}: {found:?}");
    let strays = found.iter().filter(|f| !own.contains(&f.as_str()));
    assert_eq!(strays.count(), 0, "{what}: {found:?}");
}

/// The rule for everything PM sends: a thing goes where the other side has a real box for it, and a
/// thing with no box goes nowhere: not into the notes, a custom field, a link or any other text. For every
/// kind and both providers, on a new contact and added to one that is there.
#[test]
fn what_has_no_box_is_written_nowhere_else_as_text() {
    let base = card_of("Dee");
    let icloud_now = plan::new_card("dee-1", &base).unwrap().text;
    let mut google_now = person_for_create(&base, false, &[], "dee-1");
    google_now["resourceName"] = json!("people/c1");
    google_now["metadata"] = json!({ "sources": [{ "type": "CONTACT", "id": "1", "etag": "e1" }] });
    for kind in DETAIL_KINDS {
        let add = [adding(marked(kind))];
        let card = Card {
            details: vec![marked(kind)],
            ..base.clone()
        };

        // iCloud: the lines a kind may be on. None may be on NOTE, and only a link on URL.
        let own: &[&str] = match kind {
            "email" => &["EMAIL", "X-ABLABEL"],
            "phone" => &["TEL", "X-ABLABEL"],
            "address" => &["ADR", "X-ABLABEL"],
            "web" => &["URL", "X-ABLABEL"],
            "work" => &["ORG", "TITLE"],
            "nickname" => &["NICKNAME"],
            "date" => &["X-ABDATE", "X-ABLABEL"],
            "relation" => &["X-ABRELATEDNAMES", "X-ABLABEL"],
            _ => &[],
        };
        assert_eq!(own.is_empty(), !has_box(PROVIDER_ICLOUD, kind, "value"));
        let made = plan::new_card("dee-1", &card).unwrap().text;
        let changed = plan::update_with(&icloud_now, &add, &plan::Known::default());
        assert_eq!(changed.text.is_none(), own.is_empty(), "{kind}");
        for text in std::iter::once(made).chain(changed.text) {
            only_in(marked_lines(&text), own, kind);
            // A job's dates have no box, though the job has.
            assert!(kind != "work" || !text.contains("1987"));
        }

        // Google: only the field that is the kind's own.
        let own = fields_of(kind);
        assert_eq!(own.is_empty(), !has_box(PROVIDER_GOOGLE, kind, "value"));
        let made = person_for_create(&card, false, &[], "dee-1");
        let changed = update_contact(&UpdateInput {
            resource: "people/c1",
            fresh: &google_now,
            send: &add,
            groups: &Default::default(),
        });
        let changed = changed.unwrap().and_then(|plan| plan.body);
        assert_eq!(changed.is_none(), own.is_empty(), "{kind}");
        for person in std::iter::once(made).chain(changed) {
            only_in(marked_fields(&person), own, kind);
        }
    }
}

/// The same for what PM has that is no detail: where and when you met, the day a 29 February birthday is
/// marked on, and the labels and the star, which are never text on a contact.
#[test]
fn what_is_pms_own_is_written_nowhere() {
    let card = Card {
        met_where: "qxmet".into(),
        met_on: Some("1987-06".into()),
        born_on: Some("2000-02-29".into()),
        leap_day: Some(people::LeapDay::Mar1),
        labels: vec!["qxlabel".into()],
        ..card_of("Dee")
    };
    let made = plan::new_card("dee-1", &card).unwrap().text;
    only_in(marked_lines(&made), &[], "a new card");
    for word in ["LEAP", "MAR1", "CATEGORIES"] {
        assert!(!made.to_uppercase().contains(word), "{word}");
    }
    let person = person_for_create(&card, true, &[], "dee-1");
    only_in(marked_fields(&person), &[], "a new contact");
    assert!(!person.to_string().contains("mar1"));

    // A star, a label and the birthday Google keeps as text, sent as changes of a person, change
    // nothing of an iCloud card.
    let sends = [
        Send::Set(Single::Starred, Some("1".into())),
        Send::AddLabel("qxlabel".into()),
        adding(CardDetail {
            label: BIRTHDAY_AS_WRITTEN.into(),
            ..marked("custom")
        }),
    ];
    let planned = plan::update_with(&made, &sends, &plan::Known::default());
    assert!(planned.text.is_none() && planned.asked.is_empty());
}

/// An edit of what a job says, with its dates: the box takes what is its own, and the dates go nowhere.
#[test]
fn an_edit_takes_only_what_has_a_box() {
    let job = marked("work");
    let base = Card {
        details: vec![job.clone()],
        ..card_of("Dee")
    };
    let card = plan::new_card("dee-1", &base).unwrap().text;
    let edit = |attrs: &[&str], title: &str| {
        let mut to = job.clone();
        to.parts = Some(json!({ "title": title, "department": "qxpart2" }));
        let changes = [Send::EditItem {
            row: 0,
            kind: "work".into(),
            google_key: value_key("work", &job.value, job.parts.as_ref()),
            nth: 0,
            attrs: attrs.iter().map(|a| a.to_string()).collect(),
            to,
            primary: false,
        }];
        plan::update_with(&card, &changes, &plan::Known::default())
    };
    let dates = edit(&["from"], "qxpart");
    assert!(dates.text.is_none() && dates.asked.is_empty());
    let text = edit(&["from", "parts.title"], "Plumber").text.unwrap();
    assert!(text.contains("TITLE:Plumber") && !text.contains("1987"));
}
