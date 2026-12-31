// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Who knows whom (#1406), end to end through the dispatcher over a real store: who may ask, what a mod is
//! told, what never leaves the address book, and PM's half of the contract the mod kit is written against
//! (`tests/people-relations-fixtures.json`). Everybody here is invented and planted straight into the tables,
//! since nothing under `mods/` may name the address book. What a page of people holds is tested beside the
//! read itself (`people/relations_for_mods_tests.rs`).

use std::collections::BTreeSet;

use rusqlite::params;
use serde_json::{json, Value};

use super::call_fixtures::{add_mod, call, code, first, page, second, unsigned, value};
use super::test_support::TestHost;
use super::*;

const MAP: &str = "atlas.people-map";
const ADA: &str = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const BEA: &str = "1b2c3d4e5f60718293a4b5c6d7e8f90a";

fn person(host: &TestHost, uid: &str, name: &str) -> i64 {
    host.sql(|c| {
        c.execute(
            "INSERT INTO people(uid, display_name) VALUES (?1, ?2)",
            [uid, name],
        )
        .unwrap();
        c.last_insert_rowid()
    })
}

/// A detail of somebody's, whatever kind it is.
fn row(host: &TestHost, person: i64, kind: &str, label: &str, value: &str, linked: Option<i64>) {
    host.sql(|c| {
        c.execute(
            "INSERT INTO person_details(person_id, kind, label, value, linked_person) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![person, kind, label, value, linked],
        )
        .unwrap();
    });
}

/// Ada, whose sister is Bea and who also names somebody PM doesn't have.
fn ada_and_bea(host: &TestHost) -> (i64, i64) {
    let ada = person(host, ADA, "Ada Example");
    let bea = person(host, BEA, "Bea Example");
    row(host, ada, "relation", "Sister", "Bea Example", Some(bea));
    row(host, ada, "relation", "", "Cy Cooper", None);
    (ada, bea)
}

fn world() -> (TestHost, String) {
    first(MAP, &["storage", "people.relations"])
}

async fn relations(host: &TestHost, session: &str) -> Value {
    value(call(host, session, "people.relations", json!({})).await)
}

fn fixtures() -> Value {
    serde_json::from_str(include_str!(
        "../../../../tests/people-relations-fixtures.json"
    ))
    .unwrap()
}

fn fields(v: &Value) -> BTreeSet<String> {
    v.as_object().unwrap().keys().cloned().collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nobody_but_a_first_party_mod_with_the_permission_is_told_who_knows_whom() {
    for (host, session) in [
        second("acme.map", &["people.relations"]),
        unsigned("acme.map", "first", &["people.relations"]),
        // Where people live is another permission, and neither gives the other.
        first("atlas.world-map", &["map.tiles", "people.places"]),
        // Ones that could take it further, whatever their row says they were granted.
        first("atlas.leaky", &["people.relations", "internet"]),
        first("atlas.linker", &["people.relations", "links"]),
        first("atlas.both", &["people.relations", "people.places"]),
    ] {
        ada_and_bea(&host);
        for (method, args) in [
            ("people.relations", json!({})),
            ("ui.openContact", json!({"person": ADA})),
        ] {
            let said = code(call(&host, &session, method, args).await);
            assert_eq!(said, Code::NotGranted, "{method}");
        }
    }
    let (host, session) = world();
    ada_and_bea(&host);
    for (method, args) in [
        ("people.places", json!({})),
        ("ui.openPerson", json!({"person": ADA})),
    ] {
        let said = code(call(&host, &session, method, args).await);
        assert_eq!(said, Code::NotGranted, "{method}");
    }
}

/// Everything PM holds of somebody that isn't told is planted, and looked for in the whole of the answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_else_of_a_person_is_in_an_answer() {
    let (host, session) = world();
    let (ada, _) = ada_and_bea(&host);
    row(&host, ada, "to_you", "", "friend", None);
    for kind in [
        "email",
        "phone",
        "web",
        "work",
        "school",
        "nickname",
        "former_name",
        "date",
        "address",
        "location",
        "custom",
        "a kind of a later PM",
    ] {
        row(
            &host,
            ada,
            kind,
            "planted label",
            "planted@example.org",
            None,
        );
    }
    host.sql(|c| {
        c.execute(
            "UPDATE people SET notes = 'planted note', birthday = '1990-02-03', met_where = 'planted', \
             given_name = 'planted', family_name = 'planted', search_key = 'planted', sort_key = 'planted', \
             merged_uids = '[\"planted\"]' WHERE id = ?1",
            [ada],
        )
        .unwrap();
        c.execute(
            "INSERT INTO contact_labels(uid, name, name_key) VALUES ('planted', 'Choir', 'choir')",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO person_labels(person_id, label_id) VALUES (?1, last_insert_rowid())",
            [ada],
        )
        .unwrap();
        c.execute(
            "UPDATE person_details SET value_key = 'planted', from_date = '1990-02'",
            [],
        )
        .unwrap();
    });
    let said = relations(&host, &session).await;
    let text = said.to_string();
    for word in ["planted", "1990", "example.org", "birthday", "note"] {
        assert!(!text.contains(word), "{word} in the answer");
    }
    let promised = &fixtures()["calls"]["people.relations"]["replies"]["accepted"][1];
    assert_eq!(fields(&said), fields(promised));
    assert_eq!(
        said["people"],
        json!([
            {
                "person": ADA,
                "name": "Ada Example",
                "me": false,
                "toYou": ["friend"],
                "labels": ["Choir"],
                "relations": [
                    {"word": "Sister", "person": BEA, "name": null},
                    {"word": "", "person": null, "name": "Cy Cooper"},
                ],
            },
            {
                "person": BEA,
                "name": "Bea Example",
                "me": false,
                "toYou": [],
                "labels": [],
                "relations": [],
            },
        ])
    );
    for one in said["people"].as_array().unwrap() {
        assert_eq!(fields(one), fields(&promised["people"][1]));
    }
    assert_eq!(
        fields(&said["people"][0]["relations"][0]),
        fields(&promised["people"][1]["relations"][0])
    );
    assert_eq!(said["next"], Value::Null);
    assert_eq!(said["others"], json!(0));
}

/// No key of somebody in Trash is said, only the name the other person's record has anyway.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn somebody_in_trash_is_told_of_only_as_a_name_on_somebody_elses_record() {
    let (host, session) = world();
    ada_and_bea(&host);
    host.sql(|c| {
        c.execute(
            "UPDATE people SET trashed_at = '2026-12-26T10:00:00Z' WHERE uid = ?1",
            [BEA],
        )
        .unwrap()
    });
    let said = relations(&host, &session).await;
    assert!(!said.to_string().contains(BEA));
    assert_eq!(said["people"].as_array().unwrap().len(), 1);
    assert_eq!(
        said["people"][0]["relations"][0],
        json!({"word": "Sister", "person": null, "name": "Bea Example"})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_goes_on_after_its_cursor_and_nothing_is_written_down() {
    let (host, session) = world();
    ada_and_bea(&host);
    let changes = host.sql(|c| c.total_changes());
    let after = json!({"cursor": ADA});
    let said = value(call(&host, &session, "people.relations", after).await);
    assert_eq!(said["people"].as_array().unwrap().len(), 1);
    assert_eq!(said["people"][0]["person"], json!(BEA));
    assert_eq!(host.sql(|c| c.total_changes()), changes);
}

/// A refusal repeats nothing of what was sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_says_nothing_of_the_argument() {
    let (host, session) = world();
    for (method, args) in [
        ("people.relations", json!({"cursor": "Ada Example"})),
        ("people.relations", json!({"Ada Example": 1})),
        ("ui.openContact", json!({"person": "Ada Example"})),
        ("ui.openContact", json!({"person": ADA, "Ada Example": 1})),
    ] {
        match call(&host, &session, method, args.clone()).await {
            Reply::Error { error } => {
                assert_eq!(error.code, Code::BadArgs, "{args}");
                assert!(!error.message.contains("Ada"), "{}", error.message);
            }
            _ => panic!("{method} {args} was answered"),
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_person_is_opened_in_pms_own_tab() {
    let (host, session) = world();
    let said = call(&host, &session, "ui.openContact", json!({"person": BEA})).await;
    assert_eq!(
        page(said),
        (PageAction::UiOpenPerson, json!({"person": BEA}))
    );
}

/// The one announcement of a change reaches this mod and the World Map by its own event each, and says
/// nothing of whose record it was.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_change_is_told_to_who_may_know() {
    let (host, _session) = world();
    add_mod(&host, "atlas.atlas", true, "first", &["storage"], &[]);
    assert_eq!(events::flush_people_changed(&host).sent, 0);
    events::people_changed(&host);
    assert_eq!(events::flush_people_changed(&host).sent, 1);
    let row = table::event_row(table::ROWS, "people.relationsChanged", MOD_API_VERSION).unwrap();
    let example = &fixtures()["events"]["people.relationsChanged"];
    assert_eq!(json!(row.permission), example["permission"]);
    assert_eq!(example["payload"], json!({}));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pm_takes_and_refuses_the_arguments_the_contract_shows_from_the_permission_it_names() {
    let fixtures = fixtures();
    for method in ["people.relations", "ui.openContact"] {
        let examples = &fixtures["calls"][method];
        let row = table::ROWS.iter().find(|r| r.name == method).unwrap();
        assert_eq!(json!(row.permission), examples["permission"], "{method}");
        let (host, session) = world();
        for args in examples["args"]["accepted"].as_array().unwrap() {
            let said = call(&host, &session, method, args.clone()).await;
            assert!(!matches!(said, Reply::Error { .. }), "{method} {args}");
        }
        for args in examples["args"]["refused"].as_array().unwrap() {
            let said = code(call(&host, &session, method, args.clone()).await);
            assert_eq!(said, Code::BadArgs, "{method} {args}");
        }
    }
    // As many as `relations_for_mods::PER_PAGE`, which this file may not name.
    assert_eq!(fixtures["limits"]["peoplePerPage"], json!(500));
}
