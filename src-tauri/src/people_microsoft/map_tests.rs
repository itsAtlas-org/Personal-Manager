// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

use serde_json::json;

use super::*;

/// Every field, as Graph documents a contact.
fn whole() -> Value {
    json!({
        "@odata.etag": "W/\"EQAAABYAAAB\"",
        "id": "AAMkAGI2=",
        "changeKey": "EQAAABYAAAB",
        "parentFolderId": "AAMkFolder=",
        "categories": ["Family", "Book club", "family", ""],
        "displayName": "Ann Example",
        "givenName": "Ann",
        "middleName": "Bea",
        "surname": "Example",
        "title": "Dr",
        "generation": "II",
        "nickName": "Annie",
        "birthday": "1974-07-22T11:59:00Z",
        "personalNotes": "Met at the fair.\r\nLikes tea.",
        "emailAddresses": [
            { "name": "Ann Example", "address": "ann@example.com" },
            { "name": "Ann Example", "address": "/o=ExchangeLabs/ou=Group/cn=ann" },
            { "address": "ann@work.example.com" }
        ],
        "businessPhones": ["555-0101", "555-0102"],
        "homePhones": ["555-0103"],
        "mobilePhone": "555-0104",
        "homeAddress": {
            "street": "1 Test Lane", "city": "Testville", "state": "TS",
            "postalCode": "00001", "countryOrRegion": "Neverland"
        },
        "businessAddress": { "street": "2 Work Way" },
        "otherAddress": {},
        "businessHomePage": "https://example.com",
        "imAddresses": ["ann.example"],
        "companyName": "Example Ltd",
        "jobTitle": "Engineer",
        "department": "Testing",
        "spouseName": "Pat Example",
        "manager": "Max Example",
        "assistantName": null,
        "children": ["Kit Example"]
    })
}

fn card(v: Value) -> Card {
    let contact = read_contact(&v).expect("a contact");
    contact.mapped.card.expect("a card")
}

/// `kind/label` and value, in the card's order.
fn said(card: &Card) -> Vec<(String, String)> {
    let one = |d: &CardDetail| (format!("{}/{}", d.kind, d.label), d.value.clone());
    card.details.iter().map(one).collect()
}

#[test]
fn every_field_pm_has_a_place_for_is_read() {
    let contact = read_contact(&whole()).expect("a contact");
    let m = &contact.mapped;
    assert_eq!(m.resource_name, "AAMkAGI2=");
    assert_eq!(m.etag.as_deref(), Some("EQAAABYAAAB"));
    assert_eq!(contact.folder.as_deref(), Some("AAMkFolder="));
    assert!(!m.deleted && !m.starred && m.ident.is_none());

    let card = m.card.as_ref().expect("a card");
    assert_eq!(card.name_prefix, "Dr");
    assert_eq!(card.given_name, "Ann");
    assert_eq!(card.middle_name, "Bea");
    assert_eq!(card.family_name, "Example");
    assert_eq!(card.name_suffix, "II");
    assert_eq!(card.born_on.as_deref(), Some("1974-07-22"));
    assert_eq!(card.notes, "Met at the fair.\nLikes tea.");
    let expected = [
        ("address/home", None),
        ("address/work", Some("2 Work Way")),
        ("email/", Some("ann@example.com")),
        ("email/", Some("ann@work.example.com")),
        ("nickname/", Some("Annie")),
        ("phone/work", Some("555-0101")),
        ("phone/work", Some("555-0102")),
        ("phone/home", Some("555-0103")),
        ("phone/mobile", Some("555-0104")),
        ("relation/spouse", Some("Pat Example")),
        ("relation/manager", Some("Max Example")),
        ("relation/child", Some("Kit Example")),
        ("web/", Some("https://example.com")),
        ("web/Messenger", Some("ann.example")),
        ("work/", Some("Example Ltd")),
    ];
    let said = said(card);
    assert_eq!(said.len(), expected.len());
    for ((what, value), (kind, text)) in said.iter().zip(expected) {
        assert_eq!(what, kind);
        assert!(text.is_none_or(|t| t == value), "{kind}");
    }
    let home = &card.details[0];
    let parts = home.parts.as_ref().expect("parts");
    assert_eq!(parts["region"], "TS");
    assert_eq!(parts["country"], "Neverland");
    // A street and nothing else is the address, as from a file or Google.
    assert!(card.details[1].parts.is_none());
    let job = card.details.last().expect("the job");
    assert_eq!(job.parts.as_ref().expect("parts")["title"], "Engineer");
    assert!(job.is_current);
}

#[test]
fn a_category_is_known_by_its_name_however_it_is_written() {
    let contact = read_contact(&whole()).expect("a contact");
    assert_eq!(contact.mapped.groups, ["family", "book club"]);
    let names: Vec<&str> = contact.categories.iter().map(|c| &*c.name).collect();
    assert_eq!(names, ["Family", "Book club"]);
    // One no label could be called by is left out rather than kept as a list PM can't name.
    let long = "x".repeat(VALUE_MAX + 1);
    let v = json!({ "id": "a", "displayName": "Ann", "categories": [long, " "] });
    assert!(read_contact(&v)
        .expect("a contact")
        .mapped
        .groups
        .is_empty());
}

#[test]
fn a_birthday_is_a_day_whatever_moment_it_comes_as() {
    for (moment, day) in [
        ("1974-07-22T00:00:00Z", Some("1974-07-22")),
        ("1974-07-22T11:59:00Z", Some("1974-07-22")),
        ("1604-02-29T11:59:00Z", Some("--02-29")),
        ("1974-02-30T00:00:00Z", None),
        ("soon", None),
        ("", None),
    ] {
        assert_eq!(born_on(moment).as_deref(), day, "{moment}");
    }
}

#[test]
fn a_name_with_no_parts_is_the_one_shown() {
    let bakery = card(json!({ "id": "a", "displayName": "The Bakery", "companyName": "" }));
    assert_eq!(bakery.display_name, "The Bakery");
    // With parts, they say the name: what Outlook shows can be "Example, Ann".
    let ann = json!({ "id": "a", "displayName": "Example, Ann", "givenName": "Ann" });
    assert_eq!(card(ann).display_name, "Ann");
}

#[test]
fn a_title_without_a_company_is_no_company() {
    let c =
        card(json!({ "id": "a", "givenName": "Ann", "jobTitle": "Baker", "department": "Bread" }));
    let expected = [
        ("custom/Job title", "Baker"),
        ("custom/Department", "Bread"),
    ];
    assert_eq!(
        said(&c),
        expected.map(|(k, v)| (k.to_string(), v.to_string()))
    );
}

#[test]
fn nothing_to_call_them_by_is_no_card_and_no_id_is_no_contact() {
    let nobody = read_contact(&json!({ "id": "a", "changeKey": "1", "emailAddresses": [] }));
    assert!(nobody.expect("a contact").mapped.card.is_none());
    for v in [
        json!({ "displayName": "Ann" }),
        json!({ "id": "" }),
        json!(null),
        json!([1]),
    ] {
        assert!(read_contact(&v).is_none());
    }
    // Fields of a shape Graph never sends are fields that say nothing.
    let odd = json!({ "id": "a", "givenName": "Ann", "homePhones": "555", "emailAddresses": [3],
        "homeAddress": [], "categories": {}, "birthday": 7 });
    assert!(card(odd).details.is_empty());
}

#[test]
fn has_place_says_what_a_contact_can_hold() {
    for (kind, attr) in [
        ("email", "value"),
        ("phone", "label"),
        ("address", "parts.region"),
        ("work", "parts.title"),
        ("relation", "label"),
    ] {
        assert!(has_place(kind, attr), "{kind} {attr}");
    }
    for (kind, attr) in [
        ("email", "label"),
        ("web", "label"),
        ("address", "parts.po_box"),
        ("work", "from"),
        ("work", "current"),
        ("school", "value"),
        ("date", "value"),
        ("custom", "value"),
        ("location", "value"),
    ] {
        assert!(!has_place(kind, attr), "{kind} {attr}");
    }
}

#[test]
fn the_select_names_every_field_that_is_read() {
    let asked: HashSet<&str> = SELECT.split(',').collect();
    let whole = whole();
    let fields = whole.as_object().expect("an object").keys();
    for field in fields.filter(|f| !f.starts_with('@')) {
        assert!(asked.contains(field.as_str()), "{field}");
    }
    assert_eq!(asked.len(), whole.as_object().expect("an object").len() - 1);
}
