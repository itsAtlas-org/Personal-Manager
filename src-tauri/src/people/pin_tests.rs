// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The pin an address or a place carries (`person_details.place`): who may write it, when it goes,
//! what a merge does with it, and that nothing which builds a card or a request reads it. Every
//! person is invented; the places are public landmarks.

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::merge::{self, MergeChoices};
use super::place::{self, PlaceDraft, PlacePin};
use super::tests::{detail, draft, person, store};
use super::*;

fn building() -> PlaceDraft {
    PlaceDraft {
        lat: 51.50348781234,
        lon: -0.12769651234,
        precision: "building".into(),
        country_code: "gb".into(),
    }
}

fn town() -> PlaceDraft {
    PlaceDraft {
        lat: 38.7077507,
        lon: -9.1365919,
        precision: "city".into(),
        country_code: "PT".into(),
    }
}

fn uk_parts() -> Value {
    json!({
        "street": "10 Downing Street", "city": "London", "postal_code": "SW1A 2AA",
        "country": "United Kingdom"
    })
}

fn address(parts: Value, pin: Option<PlaceDraft>) -> DetailDraft {
    DetailDraft {
        kind: "address".into(),
        label: "Home".into(),
        value: "the text a page sent".into(),
        parts: Some(parts),
        place: pin,
        ..Default::default()
    }
}

fn with(details: Vec<DetailDraft>) -> PersonDraft {
    PersonDraft {
        details,
        ..draft("Alex", "Example")
    }
}

/// The stored detail of `kind` (the only one).
fn stored(conn: &Connection, id: i64, kind: &str) -> Detail {
    get_person(conn, id)
        .unwrap()
        .details
        .into_iter()
        .find(|d| d.kind == kind)
        .expect("the detail")
}

/// A save of the person as the record holds them now, `edit` applied to the address (or place) row.
fn save(
    conn: &Connection,
    id: i64,
    kind: &str,
    edit: impl FnOnce(&mut DetailDraft),
) -> PersonSaved {
    let p = get_person(conn, id).unwrap();
    let mut d = PersonDraft {
        display_name: p.display_name.clone(),
        given_name: p.given_name.clone(),
        family_name: p.family_name.clone(),
        details: p
            .details
            .iter()
            .map(|d| DetailDraft {
                id: Some(d.id),
                kind: d.kind.clone(),
                label: d.label.clone(),
                value: d.value.clone(),
                parts: d.parts.clone(),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    edit(d.details.iter_mut().find(|x| x.kind == kind).unwrap());
    update_person(conn, id, &d, &p.updated_at).unwrap()
}

fn pinned_person(conn: &Connection) -> i64 {
    create_person(conn, &with(vec![address(uk_parts(), Some(building()))])).unwrap()
}

// --- the pin itself ---------------------------------------------------------------------------------

#[test]
fn a_pin_is_checked_rounded_to_six_decimals_and_dated_by_pm_not_the_page() {
    let pin = place::pin_from_draft(&building(), "2026-12-18T10:00:00.000Z").unwrap();
    assert_eq!((pin.lat, pin.lon), (51.503488, -0.127697));
    assert_eq!(pin.precision, "building");
    assert_eq!(pin.country_code, "GB");
    assert_eq!(pin.source, "photon");
    assert_eq!(pin.at, "2026-12-18");
    for bad in [
        PlaceDraft {
            lat: 91.0,
            ..building()
        },
        PlaceDraft {
            lat: f64::NAN,
            ..building()
        },
        PlaceDraft {
            lon: -181.0,
            ..building()
        },
        PlaceDraft {
            precision: "roof".into(),
            ..building()
        },
        PlaceDraft {
            country_code: "GBR".into(),
            ..building()
        },
        PlaceDraft {
            country_code: "g1".into(),
            ..building()
        },
    ] {
        assert!(place::pin_from_draft(&bad, "2026-12-18").is_err());
    }
    // No code is allowed (a service that gave none).
    let none = PlaceDraft {
        country_code: String::new(),
        ..building()
    };
    assert_eq!(
        place::pin_from_draft(&none, "2026-12-18")
            .unwrap()
            .country_code,
        ""
    );
    // The text round-trips, and a damaged column reads as no pin.
    assert_eq!(place::from_text(Some(&place::to_text(&pin))), Some(pin));
    for junk in [
        None,
        Some(""),
        Some("nope"),
        Some("{}"),
        Some(r#"{"lat":1}"#),
    ] {
        assert_eq!(place::from_text(junk), None, "{junk:?}");
    }
}

#[test]
fn the_flat_alone_may_change_under_a_pin_and_nothing_else() {
    let old = uk_parts();
    let flat = |text: &str| {
        let mut p = old.clone();
        p["extended"] = json!(text);
        p
    };
    assert!(place::survives("a", Some(&old), "b", Some(&flat("Flat 2"))));
    assert!(place::survives(
        "a",
        Some(&flat("Flat 2")),
        "b",
        Some(&flat("Flat 3"))
    ));
    assert!(place::survives("a", Some(&flat("Flat 2")), "b", Some(&old)));
    // Blanks and spaces are nothing.
    let mut spaced = old.clone();
    spaced["po_box"] = json!("  ");
    spaced["city"] = json!(" London ");
    assert!(place::survives("a", Some(&old), "a", Some(&spaced)));
    for key in [
        "street",
        "city",
        "postal_code",
        "country",
        "region",
        "po_box",
    ] {
        let mut moved = old.clone();
        moved[key] = json!("elsewhere");
        assert!(
            !place::survives("a", Some(&old), "a", Some(&moved)),
            "{key}"
        );
    }
    // The parts went (a hand edit of the text) or arrived.
    assert!(!place::survives("a", Some(&old), "a", None));
    assert!(!place::survives("a", None, "a", Some(&old)));
}

#[test]
fn a_free_text_address_keeps_its_pin_for_the_same_text_or_a_flat_line_added_or_taken_away() {
    let one = "10 Downing Street\nLondon\nSW1A 2AA";
    assert!(place::survives(one, None, one, None));
    assert!(place::survives(
        one,
        None,
        " 10 Downing Street \nLondon\nSW1A 2AA",
        None
    ));
    assert!(place::survives(
        one,
        None,
        "10 Downing Street\nFlat 2\nLondon\nSW1A 2AA",
        None
    ));
    assert!(place::survives(
        "10 Downing Street\nFlat 2\nLondon\nSW1A 2AA",
        None,
        one,
        None
    ));
    assert!(!place::survives(
        one,
        None,
        "10 Downing Street\nLeeds\nSW1A 2AA",
        None
    ));
    assert!(!place::survives(
        one,
        None,
        "11 Downing Street\nFlat 2\nLondon\nSW1A 2AA",
        None
    ));
    assert!(!place::survives(
        one,
        None,
        "10 Downing Street\nLondon",
        None
    ));
    // A place's one line either holds or goes.
    assert!(place::survives("Lisbon", None, "Lisbon", None));
    assert!(!place::survives("Lisbon", None, "Porto", None));
}

// --- the editor's save -----------------------------------------------------------------------------------

#[test]
fn a_pick_saved_with_a_new_address_is_stored_as_a_pin_and_read_back_for_the_record() {
    let (_d, conn) = store();
    let id = pinned_person(&conn);
    let d = stored(&conn, id, "address");
    let pin: PlacePin = d.place.expect("the record reads the pin");
    assert_eq!(
        (pin.lat, pin.lon, pin.precision.as_str()),
        (51.503488, -0.127697, "building")
    );
    assert_eq!(pin.source, "photon");
    assert_eq!(pin.at.len(), 10);
    // The text is the country's, composed in Rust, not the page's.
    assert_eq!(
        d.value,
        "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom"
    );
}

#[test]
fn a_save_that_changes_nothing_or_only_the_label_keeps_the_pin() {
    let (_d, conn) = store();
    let id = pinned_person(&conn);
    save(&conn, id, "address", |_| {});
    assert!(stored(&conn, id, "address").place.is_some());
    save(&conn, id, "address", |d| d.label = "Work".into());
    assert!(stored(&conn, id, "address").place.is_some());
}

#[test]
fn a_flat_added_changed_or_taken_away_keeps_the_pin_and_recomposes_the_text() {
    let (_d, conn) = store();
    let id = pinned_person(&conn);
    let with_flat = |text: &str| {
        let text = text.to_string();
        move |d: &mut DetailDraft| {
            let mut parts = d.parts.clone().unwrap();
            if text.is_empty() {
                parts.as_object_mut().unwrap().remove("extended");
            } else {
                parts["extended"] = json!(text);
            }
            d.parts = Some(parts);
        }
    };
    save(&conn, id, "address", with_flat("Flat 2"));
    let d = stored(&conn, id, "address");
    assert_eq!(
        d.value,
        "10 Downing Street\nFlat 2\nLondon\nSW1A 2AA\nUnited Kingdom"
    );
    assert!(d.place.is_some());
    save(&conn, id, "address", with_flat("Flat 3"));
    let d = stored(&conn, id, "address");
    assert!(d.value.contains("Flat 3") && !d.value.contains("Flat 2"));
    assert!(d.place.is_some());
    save(&conn, id, "address", with_flat(""));
    let d = stored(&conn, id, "address");
    assert_eq!(
        d.value,
        "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom"
    );
    assert!(d.place.is_some());
}

#[test]
fn a_changed_street_town_postcode_or_country_drops_the_pin() {
    for (key, now) in [
        ("street", "11 Downing Street"),
        ("city", "Leeds"),
        ("postal_code", "LS1 1AA"),
        ("country", "France"),
        ("region", "England"),
    ] {
        let (_d, conn) = store();
        let id = pinned_person(&conn);
        save(&conn, id, "address", |d| {
            d.parts.as_mut().unwrap()[key] = json!(now);
        });
        assert!(stored(&conn, id, "address").place.is_none(), "{key}");
    }
}

#[test]
fn a_hand_edit_of_the_text_drops_the_parts_and_the_pin_with_them() {
    let (_d, conn) = store();
    let id = pinned_person(&conn);
    save(&conn, id, "address", |d| {
        d.value = "10 Downing Street, Westminster".into();
        d.parts = None;
    });
    let d = stored(&conn, id, "address");
    assert!(d.place.is_none());
    assert!(d.parts.is_none());
    assert_eq!(d.value, "10 Downing Street, Westminster");
}

#[test]
fn a_new_pick_replaces_the_pin_and_a_pick_with_the_row_unmoved_still_wins() {
    let (_d, conn) = store();
    let id = pinned_person(&conn);
    save(&conn, id, "address", |d| d.place = Some(town()));
    let pin = stored(&conn, id, "address").place.unwrap();
    assert_eq!(pin.precision, "city");
    assert_eq!(pin.country_code, "PT");
}

#[test]
fn a_where_they_are_now_row_keeps_its_pin_for_the_same_text_and_loses_it_when_the_text_changes() {
    let (_d, conn) = store();
    let id = create_person(
        &conn,
        &with(vec![DetailDraft {
            kind: "location".into(),
            value: "Lisbon, Portugal".into(),
            place: Some(town()),
            ..Default::default()
        }]),
    )
    .unwrap();
    assert_eq!(
        stored(&conn, id, "location").place.unwrap().precision,
        "city"
    );
    save(&conn, id, "location", |_| {});
    assert!(stored(&conn, id, "location").place.is_some());
    save(&conn, id, "location", |d| {
        d.value = "Porto, Portugal".into()
    });
    assert!(stored(&conn, id, "location").place.is_none());
}

#[test]
fn only_an_address_or_a_place_can_hold_a_pin() {
    let (_d, conn) = store();
    let id = create_person(
        &conn,
        &with(vec![DetailDraft {
            kind: "email".into(),
            value: "alex@example.com".into(),
            place: Some(building()),
            ..Default::default()
        }]),
    )
    .unwrap();
    let n: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM person_details WHERE person_id = ?1 AND place IS NOT NULL",
            [id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 0);
    // A pin the page sends that isn't one is refused, naming no value.
    let bad = PlaceDraft {
        precision: "roof".into(),
        ..building()
    };
    let err = create_person(&conn, &with(vec![address(uk_parts(), Some(bad))])).unwrap_err();
    assert!(!err.to_string().contains("roof"), "{err}");
}

#[test]
fn a_save_over_unchanged_parts_leaves_an_address_stored_in_the_old_order_untouched() {
    let (_d, conn) = store();
    let id = create_person(
        &conn,
        &with(vec![address(json!({"street": "X", "city": "Y"}), None)]),
    )
    .unwrap();
    // A German address, as PM wrote it before the table: the town before the postcode.
    let parts = json!({
        "street": "Unter den Linden 77", "city": "Berlin", "postal_code": "10117",
        "country": "Germany"
    });
    let p = get_person(&conn, id).unwrap();
    let old_order = "Unter den Linden 77\nBerlin 10117\nGermany";
    conn.execute(
        "UPDATE person_details SET value = ?2, parts = ?3 WHERE id = ?1",
        params![p.details[0].id, old_order, parts.to_string()],
    )
    .unwrap();
    // Saving the person with those parts again (a rename, say) recomposes nothing.
    let p = get_person(&conn, id).unwrap();
    let d = PersonDraft {
        display_name: "Alex Renamed".into(),
        given_name: "Alex".into(),
        family_name: "Renamed".into(),
        details: vec![DetailDraft {
            id: Some(p.details[0].id),
            kind: "address".into(),
            value: p.details[0].value.clone(),
            parts: p.details[0].parts.clone(),
            ..Default::default()
        }],
        ..Default::default()
    };
    update_person(&conn, id, &d, &p.updated_at).unwrap();
    assert_eq!(stored(&conn, id, "address").value, old_order);
}

// --- Find on map ----------------------------------------------------------------------------------------------

fn detail_id(conn: &Connection, id: i64) -> i64 {
    get_person(conn, id).unwrap().details[0].id
}

#[test]
fn find_on_map_stores_only_the_pin_and_leaves_the_text_and_parts() {
    let (_d, conn) = store();
    let id = create_person(
        &conn,
        &with(vec![DetailDraft {
            kind: "address".into(),
            value: "10 Downing Street\nLondon".into(),
            ..Default::default()
        }]),
    )
    .unwrap();
    let before = get_person(&conn, id).unwrap();
    pin_address(&conn, id, detail_id(&conn, id), &building(), None).unwrap();
    let after = get_person(&conn, id).unwrap();
    assert_eq!(after.details[0].value, before.details[0].value);
    assert!(after.details[0].parts.is_none());
    assert_eq!(
        after.details[0].place.as_ref().unwrap().precision,
        "building"
    );
    // The record moved (an open editor is told), and a later save of the same text keeps the pin.
    assert_ne!(after.updated_at, before.updated_at);
    save(&conn, id, "address", |_| {});
    assert!(stored(&conn, id, "address").place.is_some());
}

#[test]
fn use_this_address_replaces_the_text_and_parts_and_pins() {
    let (_d, conn) = store();
    let id = create_person(
        &conn,
        &with(vec![DetailDraft {
            kind: "address".into(),
            value: "number ten".into(),
            ..Default::default()
        }]),
    )
    .unwrap();
    pin_address(
        &conn,
        id,
        detail_id(&conn, id),
        &building(),
        Some(&uk_parts()),
    )
    .unwrap();
    let d = stored(&conn, id, "address");
    assert_eq!(
        d.value,
        "10 Downing Street\nLondon\nSW1A 2AA\nUnited Kingdom"
    );
    assert_eq!(d.parts.as_ref().unwrap()["postal_code"], "SW1A 2AA");
    assert!(d.place.is_some());
}

#[test]
fn find_on_map_refuses_another_persons_row_a_row_of_another_kind_and_a_person_in_trash() {
    let (_d, conn) = store();
    let a = pinned_person(&conn);
    let b = person(&conn, "Bo", "Sample");
    let mail = create_person(&conn, &with(vec![detail("email", "x@example.com")])).unwrap();
    let a_detail = detail_id(&conn, a);
    assert!(pin_address(&conn, b, a_detail, &town(), None).is_err());
    assert!(pin_address(&conn, mail, detail_id(&conn, mail), &town(), None).is_err());
    assert!(pin_address(&conn, 9999, a_detail, &town(), None).is_err());
    let bad = PlaceDraft {
        lat: 200.0,
        ..town()
    };
    assert!(pin_address(&conn, a, a_detail, &bad, None).is_err());
    assert!(pin_address(&conn, a, a_detail, &town(), Some(&json!("text"))).is_err());
    trash_people(&conn, &[a], &[]).unwrap();
    assert!(pin_address(&conn, a, a_detail, &town(), None).is_err());
}

#[test]
fn find_on_map_without_replacing_changes_nothing_google_would_send() {
    let (_d, conn) = store();
    let id = pinned_person(&conn);
    let digest = |c: &Connection| outbox::mapped_digest(c, id).unwrap();
    let before = digest(&conn);
    pin_address(&conn, id, detail_id(&conn, id), &town(), None).unwrap();
    assert_eq!(
        digest(&conn),
        before,
        "the pin is no part of what a card carries"
    );
}

// --- a merge ----------------------------------------------------------------------------------------------

fn merged_pin(into_pin: Option<PlaceDraft>, from_pin: Option<PlaceDraft>) -> Option<PlacePin> {
    let (_d, conn) = store();
    let a = create_person(
        &conn,
        &PersonDraft {
            given_name: "Ann".into(),
            family_name: "Lee".into(),
            details: vec![address(uk_parts(), into_pin)],
            ..Default::default()
        },
    )
    .unwrap();
    let b = create_person(
        &conn,
        &PersonDraft {
            given_name: "Ann".into(),
            family_name: "Lee".into(),
            details: vec![address(uk_parts(), from_pin)],
            ..Default::default()
        },
    )
    .unwrap();
    merge::merge_people(&conn, a, b, &MergeChoices::default()).unwrap();
    stored(&conn, a, "address").place
}

#[test]
fn a_merge_carries_a_pin_only_onto_an_equal_row_that_has_none() {
    // The survivor has none: the dropped row's pin comes across.
    assert_eq!(
        merged_pin(None, Some(building())).unwrap().precision,
        "building"
    );
    // The survivor has one: it stays, whatever the dropped row held.
    assert_eq!(
        merged_pin(Some(town()), Some(building()))
            .unwrap()
            .precision,
        "city"
    );
    assert_eq!(
        merged_pin(Some(building()), None).unwrap().precision,
        "building"
    );
    assert!(merged_pin(None, None).is_none());
}

#[test]
fn a_merge_that_moves_a_row_moves_its_pin_and_its_undo_puts_both_back() {
    let (_d, conn) = store();
    let a = create_person(
        &conn,
        &PersonDraft {
            given_name: "Ann".into(),
            family_name: "Lee".into(),
            details: vec![detail("email", "ann@example.com")],
            ..Default::default()
        },
    )
    .unwrap();
    let b = create_person(
        &conn,
        &PersonDraft {
            given_name: "Ann".into(),
            family_name: "Lee".into(),
            details: vec![address(uk_parts(), Some(building()))],
            ..Default::default()
        },
    )
    .unwrap();
    let (_, step) = merge::merge_people(&conn, a, b, &MergeChoices::default()).unwrap();
    assert!(stored(&conn, a, "address").place.is_some());
    merge::undo_steps(&conn, &[step]).unwrap();
    assert!(stored(&conn, b, "address").place.is_some());
}

// --- who reads the column --------------------------------------------------------------------------------

#[test]
fn what_builds_a_card_a_vcard_or_a_request_never_reads_the_pin() {
    let (_d, conn) = store();
    let id = pinned_person(&conn);
    // The one read a sync or an export makes leaves it out; the record's read puts it in.
    assert!(get_person_core(&conn, id).unwrap().details[0]
        .place
        .is_none());
    assert!(get_person(&conn, id).unwrap().details[0].place.is_some());
    // So no card carries it, nor a vCard.
    let card = card::Card::from_person(&get_person_core(&conn, id).unwrap());
    let json = serde_json::to_string(&card).unwrap();
    assert!(
        !json.contains("lat") && !json.contains("photon") && !json.contains("place"),
        "{json}"
    );
    let mut text = String::new();
    for d in &card.details {
        text.push_str(&d.value);
    }
    assert!(!text.contains("51.5"));
}

/// Every file whose SQL mentions both `person_details` and the column: the editor's save and the
/// record's read, Find on map and the merge (`people/mod.rs`, `people/merge.rs`), the sync's apply
/// and the migration. A file that builds a card, a vCard or a Google or iCloud request is not among
/// them, and a new one has to be added here on purpose.
#[test]
fn only_the_writers_and_the_records_read_name_the_column() {
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    walk(&root, &mut files);
    let mut naming: Vec<String> = files
        .iter()
        .filter(|p| {
            let name = p.file_name().unwrap().to_string_lossy().to_string();
            !name.ends_with("_tests.rs") && name != "tests.rs"
        })
        .filter(|p| {
            let text = std::fs::read_to_string(p).unwrap();
            // The shipped part: up to an inline test module, where there is one.
            let cut = ["#[cfg(test)]\nmod tests {", "#[cfg(test)]\n#[path"]
                .iter()
                .filter_map(|m| text.find(m))
                .min()
                .unwrap_or(text.len());
            let shipped = &text[..cut];
            // The text of each string literal (the odd pieces between quotes).
            shipped.split('"').skip(1).step_by(2).any(|lit| {
                lit.contains("person_details")
                    && lit
                        .split(|c: char| !(c.is_alphanumeric() || c == '_'))
                        .any(|w| w == "place")
            })
        })
        .map(|p| {
            p.strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        })
        .collect();
    naming.sort();
    assert_eq!(
        naming,
        [
            "contacts_sync/apply.rs",
            "db/migrations.rs",
            "people/merge.rs",
            "people/mod.rs",
            // The time difference: a pin becomes a zone name, and no position leaves it.
            "people/zone_hint.rs",
        ],
        "a new file names the pin's column: does it build a card or a request?"
    );
}
