// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What Google's changes do to an address's pin (`person_details.place`) and its stored text, on the
//! scripted Google of `tests.rs`. The pin is PM's alone: a change to anything else keeps it, a change
//! to the flat keeps it, a change to the street or town drops it, and a pass over unchanged parts
//! leaves the stored text exactly as it was, whatever order the composer writes now.

use serde_json::{json, Value};

use super::test_support::{as_written_before_country_order, changed, contact};
use super::tests::{env, incremental, seed, Env};
use crate::people::place::{self, PlaceDraft};

const OLD_ORDER: &str = "Unter den Linden 77\nBerlin 10117\nGermany";

fn berlin() -> Value {
    let mut c = contact(1, "Alex", "Example", "alex@example.com");
    c["phoneNumbers"] = json!([{ "value": "+49 30 5550100", "type": "mobile" }]);
    c["addresses"] = json!([{
        "streetAddress": "Unter den Linden 77",
        "city": "Berlin",
        "postalCode": "10117",
        "country": "Germany",
        "type": "home"
    }]);
    c
}

fn pin() -> PlaceDraft {
    PlaceDraft {
        lat: 52.5155757,
        lon: 13.3800699,
        precision: "building".into(),
        country_code: "DE".into(),
    }
}

/// Alex, synced from Google with a Berlin address, the address pinned and its text put back to the
/// order PM wrote before the table. Returns the person and the address's detail id.
async fn pinned_alex(env: &Env) -> (i64, i64) {
    seed(env, vec![berlin()]).await;
    let person = env.id_of("people/c1");
    let detail = env.store.read(|c| {
        c.query_row(
            "SELECT id FROM person_details WHERE person_id = ?1 AND kind = 'address'",
            [person],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    });
    env.store.read(|c| {
        c.execute(
            "UPDATE person_details SET value = ?2 WHERE id = ?1",
            rusqlite::params![detail, OLD_ORDER],
        )
        .unwrap();
        let text = place::to_text(&place::pin_from_draft(&pin(), "2026-12-18").unwrap());
        c.execute(
            "UPDATE person_details SET place = ?2 WHERE id = ?1",
            rusqlite::params![detail, text],
        )
        .unwrap();
    });
    (person, detail)
}

/// The person's one address as stored. Google's change to an address's street or town is a different
/// address to the matching, so the row may be a new one: look it up by kind, not by id.
fn row(env: &Env, person: i64) -> (String, Option<String>, Option<String>) {
    env.store.read(|c| {
        c.query_row(
            "SELECT value, parts, place FROM person_details WHERE person_id = ?1 AND kind = 'address'",
            [person],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
    })
}

#[tokio::test]
async fn a_pass_over_unchanged_parts_leaves_an_address_stored_in_the_old_order_and_its_pin_alone() {
    let env = env();
    let (person, _) = pinned_alex(&env).await;
    // Google sends the contact again with a new etag and the same address.
    let end = incremental(&env, vec![changed(berlin(), 2, |_| {})]).await;
    assert!(end.stop.is_none());
    let (value, _, place) = row(&env, person);
    assert_eq!(
        value, OLD_ORDER,
        "nothing recomposes a stored address by itself"
    );
    assert!(place.is_some(), "the pin stays");
}

#[tokio::test]
async fn a_phone_changed_in_google_keeps_the_addresss_pin_and_text() {
    let env = env();
    let (person, _) = pinned_alex(&env).await;
    let end = incremental(
        &env,
        vec![changed(berlin(), 2, |c| {
            c["phoneNumbers"] = json!([{ "value": "+49 30 5550199", "type": "mobile" }]);
        })],
    )
    .await;
    assert!(end.stop.is_none());
    let phone: String = env.store.read(|c| {
        c.query_row(
            "SELECT value FROM person_details WHERE person_id = ?1 AND kind = 'phone'",
            [person],
            |r| r.get(0),
        )
        .unwrap()
    });
    assert_eq!(phone, "+49 30 5550199", "the phone did change");
    let (value, _, place) = row(&env, person);
    assert_eq!(value, OLD_ORDER);
    assert!(place.is_some());
}

#[tokio::test]
async fn a_flat_changed_in_google_shows_in_pm_and_keeps_the_pin() {
    let env = env();
    let (person, _) = pinned_alex(&env).await;
    let end = incremental(
        &env,
        vec![changed(berlin(), 2, |c| {
            c["addresses"][0]["extendedAddress"] = json!("Hinterhaus, 3. Stock");
        })],
    )
    .await;
    assert!(end.stop.is_none());
    let (value, parts, place) = row(&env, person);
    assert!(value.contains("Hinterhaus, 3. Stock"), "{value}");
    let parts: Value = serde_json::from_str(&parts.unwrap()).unwrap();
    assert_eq!(parts["extended"], "Hinterhaus, 3. Stock");
    let pin = place::from_text(place.as_deref()).expect("the pin stays");
    assert_eq!(pin.precision, "building");
}

#[tokio::test]
async fn a_street_or_town_changed_in_google_drops_the_pin() {
    for (field, now) in [("streetAddress", "Friedrichstrasse 1"), ("city", "Potsdam")] {
        let env = env();
        let (person, _) = pinned_alex(&env).await;
        let end = incremental(
            &env,
            vec![changed(berlin(), 2, |c| {
                c["addresses"][0][field] = json!(now)
            })],
        )
        .await;
        assert!(end.stop.is_none());
        let (value, _, place) = row(&env, person);
        assert!(value.contains(now), "{field}: {value}");
        assert_eq!(place, None, "{field}: the pin goes with the move");
    }
}

/// Two addresses of a region and a country alone, stored before countries had an order of their own.
/// Google's copy is composed the new way, country first for these two, and must still be the same
/// addresses: neither is swapped for a new row, which would lose its text and its pin.
#[tokio::test]
async fn addresses_with_no_street_or_town_from_before_the_order_stay_the_same_rows() {
    let env = env();
    let mut two = contact(1, "Alex", "Example", "alex@example.com");
    two["addresses"] = json!([
        { "region": "Almaty Region", "country": "Kazakhstan", "type": "home" },
        { "region": "Chuy Region", "country": "Kyrgyzstan", "type": "work" }
    ]);
    seed(&env, vec![two.clone()]).await;
    let rows = || {
        env.store.read(|c| {
            let mut stmt = c
                .prepare("SELECT id, value, place FROM person_details WHERE kind = 'address' ORDER BY id")
                .unwrap();
            let rows = stmt
                .query_map([], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))
                })
                .unwrap();
            rows.map(|r| r.unwrap()).collect::<Vec<_>>()
        })
    };
    env.store.read(|c| {
        as_written_before_country_order(c);
        let text = place::to_text(&place::pin_from_draft(&pin(), "2026-12-18").unwrap());
        c.execute(
            "UPDATE person_details SET place = ?1 WHERE kind = 'address'",
            [text],
        )
        .unwrap();
    });
    let before = rows();
    assert_eq!(before[0].1, "Almaty Region\nKazakhstan");
    assert_eq!(before[1].1, "Chuy Region\nKyrgyzstan");
    // Google changes something else about them.
    let end = incremental(
        &env,
        vec![changed(two, 2, |c| {
            c["biographies"] = json!([{ "value": "Met in May", "contentType": "TEXT_PLAIN" }]);
        })],
    )
    .await;
    assert!(end.stop.is_none());
    assert_eq!(rows(), before, "the same rows, text and pins");
}

#[tokio::test]
async fn a_new_google_contact_arrives_with_no_pin() {
    let env = env();
    seed(&env, vec![berlin()]).await;
    let (value, place): (String, Option<String>) = env.store.read(|c| {
        c.query_row(
            "SELECT value, place FROM person_details WHERE kind = 'address'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    });
    assert_eq!(place, None);
    // And it was composed the way Germany writes it.
    assert_eq!(value, "Unter den Linden 77\n10117 Berlin\nGermany");
}
