// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The requests, exactly: urls with the slash kept, the pinned masks, the etag in the body, and
//! updates that keep what PM doesn't model. Updates are tested end to end through the merge, so a
//! `Send` the engine produces is the one the plan consumes. Every contact here is invented.

use super::*;
use crate::people::card::{Card, CardDetail};
use crate::people::fold::value_key;
use crate::people_google::map::read_person;
use crate::people_google::merge::{merge, Side};

fn query(plan: &RequestPlan) -> Vec<(String, String)> {
    reqwest::Url::parse(&plan.url)
        .unwrap()
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect()
}

fn q<'a>(pairs: &'a [(String, String)], key: &str) -> Vec<&'a str> {
    pairs
        .iter()
        .filter(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
        .collect()
}

/// A contact with Google-only attributes in every array PM edits.
fn fresh() -> Value {
    json!({
        "resourceName": "people/c1234567890",
        "metadata": { "sources": [{ "type": "CONTACT", "id": "1234567890", "etag": "etag-7" }] },
        "names": [{ "givenName": "Sam", "familyName": "Example", "phoneticGivenName": "Sahm",
                    "displayName": "Sam Example", "unstructuredName": "Sam Example" }],
        "birthdays": [{ "date": { "month": 4, "day": 15 } }],
        "emailAddresses": [
            { "value": "sam@example.com", "type": "work", "formattedType": "Work",
              "displayName": "Sam at work", "metadata": { "primary": true, "source": { "type": "CONTACT" } } },
            { "value": "sam.home@example.com", "type": "home", "displayName": "Sam at home" }
        ],
        "phoneNumbers": [
            { "value": "+44 7700 900101", "type": "mobile", "canonicalForm": "+447700900101" }
        ],
        "addresses": [{ "streetAddress": "1 Example Road", "city": "Sampleton", "postalCode": "EX1 2AB",
                        "poBox": "PO 7", "country": "Exland", "countryCode": "XX", "type": "home",
                        "formattedValue": "old text" }],
        "organizations": [{ "name": "Example Works", "title": "Engineer", "department": "Tools",
                            "type": "work", "costCenter": "CC-9", "phoneticName": "Egg-zample" }],
        "urls": [{ "value": "https://example.com/sam", "type": "homePage" }],
        "imClients": [{ "username": "sam#0001", "protocol": "Discord" }],
        "biographies": [{ "value": "Met at the fair.", "contentType": "TEXT_PLAIN" }],
        "memberships": [
            { "contactGroupMembership": { "contactGroupResourceName": "contactGroups/myContacts" } },
            { "contactGroupMembership": { "contactGroupResourceName": "contactGroups/friends" } },
            { "contactGroupMembership": { "contactGroupResourceName": "contactGroups/6a2b3c4d5e" } },
            { "domainMembership": { "inViewerDomain": true } }
        ]
    })
}

fn groups() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("climbing".to_string(), "contactGroups/aa11".to_string()),
        (
            "friends club".to_string(),
            "contactGroups/6a2b3c4d5e".to_string(),
        ),
    ])
}

/// What PM sends after editing `base` into `pm`: the merge's sends, planned against `fresh`.
/// Each PM row remembers the key of the Google item it last agreed with.
/// The edit gets PM's card and the `src_key` of each of its rows (parallel to its details): a test
/// that adds, removes or moves a row moves its `src_key` with it.
fn send_plan(fresh: &Value, edit: impl FnOnce(&mut Card, &mut Vec<String>)) -> Option<RequestPlan> {
    let base = read_person(fresh).unwrap().card.unwrap();
    let mut pm = base.clone();
    let mut src: Vec<String> = base
        .details
        .iter()
        .map(|d| value_key(&d.kind, &d.value, d.parts.as_ref()))
        .collect();
    edit(&mut pm, &mut src);
    let plain = |c| Side {
        card: c,
        starred: false,
        src_keys: &[],
    };
    let mine = Side {
        card: &pm,
        starred: false,
        src_keys: &src,
    };
    let outcome = merge(Some(&plain(&base)), &mine, &plain(&base), &[], "now");
    assert!(outcome.conflicts.is_empty() && outcome.apply.is_empty());
    let g = groups();
    update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh,
        send: &outcome.send,
        groups: &g,
    })
    .unwrap()
}

fn row(card: &Card, kind: &str, n: usize) -> usize {
    card.details
        .iter()
        .enumerate()
        .filter(|(_, d)| d.kind == kind)
        .nth(n)
        .map(|(i, _)| i)
        .unwrap()
}

// --- urls and masks ---------------------------------------------------------------------------------------------

#[test]
fn plan_keeps_the_slash_in_a_resource_name() {
    let get = get_person("people/c123").unwrap();
    assert!(
        get.url
            .starts_with("https://people.googleapis.com/v1/people/c123?"),
        "{}",
        get.url
    );
    assert!(!get.url.contains("%2F") && !get.url.contains("%2f"));
    let del = delete_contact("people/c123").unwrap();
    assert_eq!(
        del.url,
        "https://people.googleapis.com/v1/people/c123:deleteContact"
    );
    assert!(del.verb == Verb::Delete && del.method == Method::Delete);
    let upd = update_contact(&UpdateInput {
        resource: "people/c123",
        fresh: &json!({ "metadata": { "sources": [{ "type": "CONTACT", "etag": "e" }] }, "biographies": [] }),
        send: &[Send::Set(Single::Notes, Some("hi".into()))],
        groups: &groups(),
    })
    .unwrap()
    .unwrap();
    assert!(
        upd.url
            .starts_with("https://people.googleapis.com/v1/people/c123:updateContact?"),
        "{}",
        upd.url
    );
    let grp = delete_group("contactGroups/aa11").unwrap();
    assert!(
        grp.url
            .starts_with("https://people.googleapis.com/v1/contactGroups/aa11?"),
        "{}",
        grp.url
    );
}

#[test]
fn only_plain_resource_names_are_planned() {
    for bad in [
        "people/c",
        "people/c12a",
        "people/12",
        "people/c1/x",
        "people/c1?x=1",
        "people/c1:deleteContact",
        "../people/c1",
        "people/c1%2F",
        "people/me",
        "",
        "contactGroups/aa11",
        " people/c1",
    ] {
        assert!(get_person(bad).is_err(), "{bad:?}");
        assert!(delete_contact(bad).is_err(), "{bad:?}");
        assert!(!is_contact_resource(bad), "{bad:?}");
    }
    for bad in [
        "contactGroups/",
        "contactGroups/a/b",
        "contactGroups/a b",
        "people/c1",
        "contactGroups/..",
        "contactGroups/a?b",
    ] {
        assert!(delete_group(bad).is_err(), "{bad:?}");
        assert!(rename_group(bad, "e", "n").is_err(), "{bad:?}");
        assert!(!is_group_resource(bad), "{bad:?}");
    }
    assert!(
        is_contact_resource("people/c0123456789") && is_group_resource("contactGroups/myContacts")
    );
    assert!(batch_get(&["people/c1", "people/x"]).is_err());
}

#[test]
fn every_read_carries_the_same_masks() {
    let masked = |p: &RequestPlan| {
        let pairs = query(p);
        assert_eq!(q(&pairs, "personFields"), [READ_MASK]);
        assert_eq!(q(&pairs, "sources"), [SOURCES]);
    };
    masked(&list_connections(None, None));
    masked(&get_person("people/c1").unwrap());
    masked(&batch_get(&["people/c1", "people/c2"]).unwrap());
    masked(&create_contact(json!({})));
    let upd = update_contact(&UpdateInput {
        resource: "people/c1",
        fresh: &json!({ "metadata": { "sources": [{ "type": "CONTACT", "etag": "e" }] } }),
        send: &[Send::Set(Single::Notes, Some("x".into()))],
        groups: &groups(),
    })
    .unwrap()
    .unwrap();
    masked(&upd);
}

#[test]
fn the_list_call_is_pinned_and_pages_and_tokens_ride_along() {
    let first = query(&list_connections(None, None));
    assert_eq!(q(&first, "pageSize"), ["1000"]);
    assert_eq!(q(&first, "requestSyncToken"), ["true"]);
    assert!(q(&first, "syncToken").is_empty() && q(&first, "pageToken").is_empty());
    let next = list_connections(Some("sync tok/1"), Some("page+2"));
    let pairs = query(&next);
    assert_eq!(q(&pairs, "syncToken"), ["sync tok/1"]);
    assert_eq!(q(&pairs, "pageToken"), ["page+2"]);
    // Same pinned parameters on every call of one sync.
    assert_eq!(q(&pairs, "pageSize"), ["1000"]);
    assert!(next.verb == Verb::Get && next.method == Method::List);
    assert!(next
        .url
        .starts_with("https://people.googleapis.com/v1/people/me/connections?"));
}

#[test]
fn the_pinned_parameters_hash_is_stable_and_names_what_is_pinned() {
    let h = list_params_hash();
    assert_eq!(h, list_params_hash());
    assert_eq!(h.len(), 32);
    assert!(h.bytes().all(|b| b.is_ascii_hexdigit()));
    // Pinned letter for letter. The hash is stored beside every user's sync token, so changing this
    // text (an order, a separator, a parameter, the mask) makes every stored hash mismatch and
    // forces a full sync, with its first-page quota, for everyone.
    assert_eq!(
        pinned_params(),
        "pageSize=1000;requestSyncToken=true;personFields=names,nicknames,birthdays,events,emailAddresses,phoneNumbers,addresses,organizations,urls,imClients,relations,biographies,userDefined,memberships,clientData,metadata;sources=READ_SOURCE_TYPE_CONTACT"
    );
    assert_eq!(
        h,
        hex::encode(Sha256::digest(pinned_params().as_bytes()))[..32]
    );
}

#[test]
fn a_batch_get_names_each_contact_and_stops_at_the_limit() {
    let names: Vec<String> = (1..=BATCH_GET_MAX)
        .map(|i| format!("people/c{i}"))
        .collect();
    let refs: Vec<&str> = names.iter().map(String::as_str).collect();
    let p = batch_get(&refs).unwrap();
    let pairs = query(&p);
    assert_eq!(q(&pairs, "resourceNames").len(), BATCH_GET_MAX);
    assert!(p
        .url
        .starts_with("https://people.googleapis.com/v1/people:batchGet?"));
    let mut over = refs.clone();
    over.push("people/c9999");
    assert_eq!(batch_get(&over).unwrap_err(), PlanError::TooMany);
}

#[test]
fn a_create_is_a_post_that_is_never_retried_and_carries_the_pm_id() {
    let body = crate::people_google::map::person_for_create(
        &Card {
            display_name: "Sam Example".into(),
            given_name: "Sam".into(),
            ..Default::default()
        },
        false,
        &[],
        "0123456789abcdef0123456789abcdef",
    );
    let p = create_contact(body);
    assert!(p.verb == Verb::Post && p.method == Method::Create);
    assert!(p
        .url
        .starts_with("https://people.googleapis.com/v1/people:createContact?"));
    assert!(p.body.as_ref().unwrap()["clientData"][0]["key"] == "pm.uid");
    assert!(!crate::people_google::classify::should_retry(
        p.method,
        crate::people_google::classify::Verdict::ServerError,
        1
    ));
}

#[test]
fn the_plans_debug_names_no_value() {
    let p = create_contact(json!({ "names": [{ "givenName": "Zebediah" }] }));
    let text = format!("{p:?}");
    assert!(!text.contains("Zebediah") && !text.contains("googleapis"));
}

// --- contact groups ------------------------------------------------------------------------------------------

#[test]
fn deleting_a_group_never_deletes_its_contacts() {
    let p = delete_group("contactGroups/aa11").unwrap();
    assert_eq!(q(&query(&p), "deleteContacts"), ["false"]);
    assert!(p.verb == Verb::Delete);
}

#[test]
fn group_creation_and_rename_are_planned_as_google_documents_them() {
    let c = create_group("Climbing");
    assert!(c.verb == Verb::Post && c.method == Method::Create);
    assert!(c.url == "https://people.googleapis.com/v1/contactGroups");
    assert_eq!(c.body.as_ref().unwrap()["contactGroup"]["name"], "Climbing");
    let r = rename_group("contactGroups/aa11", "grp-etag", "Bouldering").unwrap();
    assert!(r.verb == Verb::Put && r.method == Method::Update);
    assert_eq!(r.url, "https://people.googleapis.com/v1/contactGroups/aa11");
    let body = r.body.as_ref().unwrap();
    assert_eq!(body["contactGroup"]["etag"], "grp-etag");
    assert_eq!(body["updateGroupFields"], "name");
    let l = list_groups(Some("tok"), None);
    assert_eq!(q(&query(&l), "syncToken"), ["tok"]);
    assert!(l.method == Method::List);
}

// --- updateContact ------------------------------------------------------------------------------------------------

#[test]
fn an_email_edit_updates_its_google_item_in_place() {
    let f = fresh();
    let plan = send_plan(&f, |pm, _| {
        let at = row(pm, "email", 1);
        pm.details[at].value = "sam.home2@example.com".into();
    })
    .expect("a change to send");
    let body = plan.body.as_ref().unwrap();
    // The etag guards the write, and only the changed array is named.
    assert_eq!(body["metadata"]["sources"][0]["type"], "CONTACT");
    assert_eq!(body["metadata"]["sources"][0]["etag"], "etag-7");
    assert_eq!(q(&query(&plan), "updatePersonFields"), ["emailAddresses"]);
    assert!(plan.verb == Verb::Patch && plan.method == Method::Update);
    let emails = body["emailAddresses"].as_array().unwrap();
    assert_eq!(emails.len(), 2, "edited in place, not removed and added");
    // The first is untouched, primary stated in its writable form, display name kept.
    assert_eq!(emails[0]["value"], "sam@example.com");
    assert_eq!(emails[0]["displayName"], "Sam at work");
    assert!(emails[0]["metadata"] == json!({ "sourcePrimary": true }));
    // The second has its new value and everything else it had.
    assert_eq!(emails[1]["value"], "sam.home2@example.com");
    assert_eq!(emails[1]["type"], "home");
    assert_eq!(emails[1]["displayName"], "Sam at home");
    // Output-only keys are not sent back.
    assert!(emails[0].get("formattedType").is_none());
    assert!(body.get("names").is_none() && body.get("phoneNumbers").is_none());
}

#[test]
fn an_update_keeps_attributes_pm_doesnt_model() {
    let f = fresh();
    let plan = send_plan(&f, |pm, _| {
        pm.given_name = "Samuel".into();
        let p = row(pm, "phone", 0);
        pm.details[p].value = "+44 7700 900199".into();
        let w = row(pm, "work", 0);
        pm.details[w].parts = Some(json!({ "title": "Lead", "department": "Tools" }));
        let a = row(pm, "address", 0);
        pm.details[a].parts = Some(json!({
            "street": "1 Example Road", "city": "Sampleton", "postal_code": "EX1 2AB",
            "po_box": "PO 7", "country": "Elsewhere"
        }));
        pm.notes = "Met at the fair. Likes tea.".into();
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    // Only what changed is named, in a fixed order.
    assert_eq!(
        q(&query(&plan), "updatePersonFields"),
        ["names,phoneNumbers,addresses,organizations,biographies"]
    );
    // The name: PM's part written, Google's phonetic name kept, the free-form twin gone.
    let n = &body["names"][0];
    assert_eq!(n["givenName"], "Samuel");
    assert_eq!(n["familyName"], "Example");
    assert_eq!(n["phoneticGivenName"], "Sahm");
    assert!(n.get("unstructuredName").is_none() && n.get("displayName").is_none());
    assert_eq!(
        body["names"].as_array().unwrap().len(),
        1,
        "a singleton never carries a second value"
    );
    // The phone: new value, Google's canonical form dropped (it is output only).
    assert!(body["phoneNumbers"][0] == json!({ "value": "+44 7700 900199", "type": "mobile" }));
    // The organization: PM's title, Google's cost centre and phonetic name still there.
    let o = &body["organizations"][0];
    assert_eq!(o["title"], "Lead");
    assert_eq!(o["costCenter"], "CC-9");
    assert_eq!(o["phoneticName"], "Egg-zample");
    // The address: PM's country, Google's country code and PO box kept, the stale text gone.
    let a = &body["addresses"][0];
    assert_eq!(a["country"], "Elsewhere");
    assert_eq!(a["countryCode"], "XX");
    assert_eq!(a["poBox"], "PO 7");
    assert!(a.get("formattedValue").is_none());
    assert_eq!(
        body["biographies"][0]["value"],
        "Met at the fair. Likes tea."
    );
    assert_eq!(body["biographies"].as_array().unwrap().len(), 1);
    // Fields PM changed nothing in are not listed or sent.
    for untouched in [
        "emailAddresses",
        "urls",
        "imClients",
        "birthdays",
        "memberships",
        "events",
    ] {
        assert!(body.get(untouched).is_none(), "{untouched}");
    }
}

#[test]
fn an_added_item_is_appended_and_a_removed_one_is_taken_out_of_googles_array() {
    let f = fresh();
    let plan = send_plan(&f, |pm, src| {
        // PM drops the home email and adds a new web link and a nickname.
        let at = row(pm, "email", 1);
        pm.details.remove(at);
        src.remove(at);
        pm.details.push(CardDetail {
            kind: "web".into(),
            label: "Instagram".into(),
            value: "https://example.com/sam-ig".into(),
            ..Default::default()
        });
        pm.details.push(CardDetail {
            kind: "nickname".into(),
            value: "Sammy".into(),
            ..Default::default()
        });
        src.extend([String::new(), String::new()]);
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    assert_eq!(
        q(&query(&plan), "updatePersonFields"),
        ["nicknames,emailAddresses,urls"]
    );
    let emails = body["emailAddresses"].as_array().unwrap();
    assert_eq!(emails.len(), 1);
    assert_eq!(emails[0]["value"], "sam@example.com");
    // The new link joins Google's own url, and the chat handle (a different array) is left alone.
    let urls = body["urls"].as_array().unwrap();
    assert_eq!(urls.len(), 2);
    assert_eq!(urls[0]["value"], "https://example.com/sam");
    assert!(urls[1] == json!({ "value": "https://example.com/sam-ig", "type": "Instagram" }));
    assert!(body.get("imClients").is_none());
    assert!(body["nicknames"] == json!([{ "value": "Sammy", "type": "DEFAULT" }]));
}

#[test]
fn a_chat_handle_edit_goes_to_its_own_array() {
    let f = fresh();
    let plan = send_plan(&f, |pm, _| {
        let at = pm
            .details
            .iter()
            .position(|d| d.value == "sam#0001")
            .unwrap();
        pm.details[at].value = "sam#0002".into();
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    assert_eq!(q(&query(&plan), "updatePersonFields"), ["imClients"]);
    assert!(body["imClients"] == json!([{ "username": "sam#0002", "protocol": "Discord" }]));
}

#[test]
fn nothing_to_change_plans_nothing() {
    let f = fresh();
    // PM "edits" a value to what Google already holds.
    assert!(send_plan(&f, |_, _| {}).is_none());
    let none = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[Send::EditItem {
            row: 0,
            kind: "email".into(),
            google_key: "sam@example.com".into(),
            nth: 0,
            attrs: vec!["value".into()],
            to: CardDetail {
                kind: "email".into(),
                value: "sam@example.com".into(),
                ..Default::default()
            },
            primary: false,
        }],
        groups: &groups(),
    })
    .unwrap();
    assert!(none.is_none());
    // An item the fresh copy no longer has is never invented, and never read as "already done":
    // the caller must read the contact again and merge again, or a dropped edit would look like
    // nothing to change and its dirty mark would be cleared.
    let gone = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[Send::RemoveItem {
            kind: "email".into(),
            google_key: "nobody@example.com".into(),
            nth: 0,
        }],
        groups: &groups(),
    });
    assert_eq!(gone.err(), Some(PlanError::ItemMissing { at: 0 }));
    let lost_edit = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[Send::EditItem {
            row: 0,
            kind: "email".into(),
            google_key: "nobody@example.com".into(),
            nth: 0,
            attrs: vec!["value".into()],
            to: CardDetail {
                kind: "email".into(),
                value: "new@example.com".into(),
                ..Default::default()
            },
            primary: false,
        }],
        groups: &groups(),
    });
    assert_eq!(lost_edit.err(), Some(PlanError::ItemMissing { at: 0 }));
}

/// A contact with two items of every kind that can share a matching key: two stints at one
/// company, two custom fields with the same value, one e-mail under two labels.
fn twins() -> Value {
    let mut f = fresh();
    f["organizations"] = json!([
        { "name": "Acme", "title": "Engineer", "type": "work", "costCenter": "CC-1",
          "startDate": { "year": 2018 }, "endDate": { "year": 2020 } },
        { "name": "Acme", "title": "Manager", "type": "work", "costCenter": "CC-2",
          "startDate": { "year": 2020 }, "current": true }
    ]);
    f["userDefined"] = json!([
        { "key": "Pet", "value": "yes" },
        { "key": "Car", "value": "yes" }
    ]);
    f["emailAddresses"] = json!([
        { "value": "sam@example.com", "type": "work", "displayName": "Sam at work" },
        { "value": "Sam@Example.com", "type": "home", "displayName": "Sam at home" }
    ]);
    f
}

#[test]
fn removing_the_second_of_two_same_key_items_removes_that_one() {
    let f = twins();
    let plan = send_plan(&f, |pm, src| {
        for kind in ["work", "custom", "email"] {
            let at = row(pm, kind, 1);
            pm.details.remove(at);
            src.remove(at);
        }
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    let orgs = body["organizations"].as_array().unwrap();
    assert_eq!(orgs.len(), 1);
    assert_eq!(orgs[0]["title"], "Engineer", "the first stint stays, whole");
    assert_eq!(orgs[0]["costCenter"], "CC-1");
    let custom = body["userDefined"].as_array().unwrap();
    assert!(custom.len() == 1 && custom[0]["key"] == "Pet");
    let emails = body["emailAddresses"].as_array().unwrap();
    assert!(emails.len() == 1 && emails[0]["type"] == "work");
    assert_eq!(emails[0]["displayName"], "Sam at work");
}

#[test]
fn removing_the_first_of_two_same_key_items_removes_that_one() {
    let f = twins();
    let plan = send_plan(&f, |pm, src| {
        for kind in ["work", "custom", "email"] {
            let at = row(pm, kind, 0);
            pm.details.remove(at);
            src.remove(at);
        }
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    // PM kept its second row. It pairs with Google's first (the multiset pairs in order), so what
    // goes is Google's last: the intent is the same, one of two with that key is gone.
    assert_eq!(body["organizations"].as_array().unwrap().len(), 1);
    assert_eq!(body["userDefined"].as_array().unwrap().len(), 1);
    assert_eq!(body["emailAddresses"].as_array().unwrap().len(), 1);
}

#[test]
fn editing_the_second_of_two_same_key_items_edits_that_one() {
    let f = twins();
    let plan = send_plan(&f, |pm, _| {
        let w = row(pm, "work", 1);
        pm.details[w].parts = Some(json!({ "title": "Director" }));
        let c = row(pm, "custom", 1);
        pm.details[c].label = "Bike".into();
        let e = row(pm, "email", 1);
        pm.details[e].label = "other".into();
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    let orgs = body["organizations"].as_array().unwrap();
    assert_eq!(orgs.len(), 2);
    assert_eq!(orgs[0]["title"], "Engineer", "the first stint is untouched");
    assert_eq!(orgs[1]["title"], "Director");
    assert_eq!(orgs[1]["costCenter"], "CC-2");
    let custom = body["userDefined"].as_array().unwrap();
    assert!(custom[0]["key"] == "Pet" && custom[1]["key"] == "Bike");
    let emails = body["emailAddresses"].as_array().unwrap();
    assert!(emails[0]["type"] == "work" && emails[1]["type"] == "other");
    assert_eq!(emails[1]["displayName"], "Sam at home");
}

#[test]
fn a_removal_does_not_move_the_item_a_later_edit_in_the_same_plan_finds() {
    let f = twins();
    let work = |title: &str| CardDetail {
        kind: "work".into(),
        value: "Acme".into(),
        parts: Some(json!({ "title": title })),
        ..Default::default()
    };
    let plan = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[
            Send::RemoveItem {
                kind: "work".into(),
                google_key: "acme".into(),
                nth: 0,
            },
            Send::EditItem {
                row: 0,
                kind: "work".into(),
                google_key: "acme".into(),
                nth: 1,
                attrs: vec!["parts.title".into()],
                to: work("Director"),
                primary: false,
            },
        ],
        groups: &groups(),
    })
    .unwrap()
    .unwrap();
    let orgs = plan.body.as_ref().unwrap()["organizations"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(orgs.len(), 1);
    assert!(orgs[0]["title"] == "Director" && orgs[0]["costCenter"] == "CC-2");
    // The same item can't be removed twice, and a place past the last one is missing.
    let twice = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[
            Send::RemoveItem {
                kind: "work".into(),
                google_key: "acme".into(),
                nth: 1,
            },
            Send::RemoveItem {
                kind: "work".into(),
                google_key: "acme".into(),
                nth: 1,
            },
        ],
        groups: &groups(),
    });
    assert_eq!(twice.err(), Some(PlanError::ItemMissing { at: 1 }));
    let past = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[Send::RemoveItem {
            kind: "work".into(),
            google_key: "acme".into(),
            nth: 2,
        }],
        groups: &groups(),
    });
    assert_eq!(past.err(), Some(PlanError::ItemMissing { at: 0 }));
}

#[test]
fn a_birthday_held_as_text_is_never_a_removal_or_an_edit() {
    // Google holds only the text of a birthday. PM shows it as a detail, and the user deletes it,
    // or edits it, or changes its label: nothing may be sent for it, and nothing may fail.
    let mut f = fresh();
    f["birthdays"] = json!([{ "text": "the first of May" }]);
    assert!(send_plan(&f, |pm, src| {
        let at = row(pm, "custom", 0);
        pm.details.remove(at);
        src.remove(at);
    })
    .is_none());
    assert!(send_plan(&f, |pm, _| {
        let at = row(pm, "custom", 0);
        pm.details[at].value = "May the first".into();
    })
    .is_none());
}

#[test]
fn a_birthday_google_holds_as_a_year_is_not_overwritten_unless_filled_in() {
    let mut f = fresh();
    f["birthdays"] = json!([{ "date": { "year": 1990 } }]);
    let set = |born: &str| {
        let base = read_person(&f).unwrap().card.unwrap();
        assert!(base.born_on.is_none());
        let mut pm = base.clone();
        pm.born_on = Some(born.to_string());
        let plain = |c| Side {
            card: c,
            starred: false,
            src_keys: &[],
        };
        let src: Vec<String> = base
            .details
            .iter()
            .map(|d| value_key(&d.kind, &d.value, d.parts.as_ref()))
            .collect();
        let mine = Side {
            card: &pm,
            starred: false,
            src_keys: &src,
        };
        let out = merge(Some(&plain(&base)), &mine, &plain(&base), &[], "now");
        assert!(out.conflicts.is_empty());
        // Only a fill-in takes PM's copy of the partial birthday (the as-written detail) with it.
        let written = base
            .details
            .iter()
            .position(|d| d.label == crate::people_google::map::BIRTHDAY_AS_WRITTEN)
            .expect("the year is shown as written");
        assert!(
            if born == "1990-05-01" {
                matches!(
                    out.apply.as_slice(),
                    [crate::people_google::merge::Apply::RemoveItem { row }] if *row == written
                )
            } else {
                out.apply.is_empty()
            },
            "{born}: only a fill-in removes PM's copy"
        );
        update_contact(&UpdateInput {
            resource: "people/c1234567890",
            fresh: &f,
            send: &out.send,
            groups: &groups(),
        })
        .unwrap()
    };
    // A different year, or a day with no year: Google's stays.
    assert!(set("1985-05-01").is_none());
    assert!(set("--05-01").is_none());
    // The same year with the day filled in: PM's date replaces the year.
    let plan = set("1990-05-01").unwrap();
    assert_eq!(
        plan.body.as_ref().unwrap()["birthdays"],
        json!([{ "date": { "year": 1990, "month": 5, "day": 1 } }])
    );
}

#[test]
fn a_school_field_edit_becomes_an_organizations_title_in_place() {
    let mut f = fresh();
    f["organizations"] = json!([{ "name": "Example College", "title": "Maths", "type": "school",
        "costCenter": "CC-1" }]);
    let plan = send_plan(&f, |pm, _| {
        let at = row(pm, "school", 0);
        assert_eq!(pm.details[at].parts.as_ref().unwrap()["field"], "Maths");
        pm.details[at].parts = Some(json!({ "field": "Physics" }));
    })
    .expect("a change to send");
    assert_eq!(q(&query(&plan), "updatePersonFields"), ["organizations"]);
    let o = &plan.body.as_ref().unwrap()["organizations"][0];
    assert_eq!(o["title"], "Physics");
    assert_eq!(o["type"], "school");
    assert_eq!(o["costCenter"], "CC-1", "what PM does not model stays");
}

#[test]
fn clearing_every_name_part_clears_the_name_and_keeps_a_free_form_one() {
    // Every part cleared: the name goes, it is not sent as an empty object.
    let mut f = fresh();
    f["names"] =
        json!([{ "givenName": "Sam", "familyName": "Example", "displayName": "Sam Example" }]);
    let plan = send_plan(&f, |pm, _| {
        pm.given_name = String::new();
        pm.family_name = String::new();
    })
    .expect("a change to send");
    assert!(plan.body.as_ref().unwrap()["names"] == json!([]));

    // A name Google holds only as free-form text keeps it when no part is written.
    let mut only_free = fresh();
    only_free["names"] =
        json!([{ "unstructuredName": "Sam Example", "displayName": "Sam Example" }]);
    let upd = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &only_free,
        send: &[Send::Set(Single::GivenName, None)],
        groups: &groups(),
    })
    .unwrap();
    // Nothing changed in the parts and the name is as Google sent it apart from its output-only keys.
    let body = upd.expect("the output-only keys differ").body.unwrap();
    assert_eq!(body["names"][0]["unstructuredName"], "Sam Example");
    assert!(body["names"][0].get("displayName").is_none());
}

/// Someone PM has one text for a name for is given the new one where Google still says one PM had for them,
/// whole, whether or not Google has made parts of it. A name PM never called them is left alone, and so is
/// one that is PM's already.
#[test]
fn one_text_for_a_name_goes_only_over_one_pm_had_for_them() {
    let sent = |names: Value, former: &[&str], typed: bool| {
        let mut f = fresh();
        f["names"] = names;
        let name = OneName {
            now: "Bo the plumber".into(),
            former: former.iter().map(|n| n.to_string()).collect(),
            typed,
        };
        let input = UpdateInput {
            resource: "people/c1234567890",
            fresh: &f,
            send: &[],
            groups: &groups(),
        };
        let plan = update_contact_as(&input, Some(&name)).unwrap()?;
        assert!(plan.url.contains("updatePersonFields=names&"));
        Some(plan.body.unwrap()["names"].clone())
    };
    let text = |t: &str| json!([{ "unstructuredName": t, "displayName": t }]);
    let new = json!([{ "unstructuredName": "Bo the plumber" }]);
    let was = &["The plumber"];
    assert!(sent(text("the Plumber"), was, true) == Some(new.clone()));
    let parts = json!([{ "givenName": "The", "familyName": "plumber", "phoneticGivenName": "Th",
                         "unstructuredName": "The plumber", "displayName": "The plumber" }]);
    let kept = json!([{ "phoneticGivenName": "Th", "unstructuredName": "Bo the plumber" }]);
    assert!(sent(parts, was, true) == Some(kept));
    // Somebody else's idea of a name, PM's own already, and nobody renamed.
    assert!(sent(text("Bob"), was, true).is_none());
    assert!(sent(text("Bo the plumber"), was, true).is_none());
    assert!(sent(text("The plumber"), &[], true).is_none());
    // A contact with no name gets one that was typed, not a company PM shows in place of one.
    assert!(sent(json!([]), was, true) == Some(new));
    assert!(sent(json!([]), was, false).is_none());
}

#[test]
fn a_note_longer_than_pm_keeps_is_not_overwritten_with_its_cut_copy() {
    let mut f = fresh();
    f["biographies"] = json!([{ "value": "x".repeat(crate::people::NOTES_MAX + 1),
        "contentType": "TEXT_PLAIN" }]);
    let err = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[
            Send::Set(Single::Starred, Some("1".into())),
            Send::Set(Single::Notes, Some("short".into())),
        ],
        groups: &groups(),
    })
    .unwrap_err();
    // The error names which send is stuck, so the caller can drop it and plan the rest.
    assert_eq!(err, PlanError::NotesTooLong { at: 1 });
}

#[test]
fn a_birthday_and_a_note_are_singletons_and_clear_with_an_empty_array() {
    let f = fresh();
    let plan = send_plan(&f, |pm, _| {
        pm.born_on = Some("1990-04-15".into());
        pm.notes = String::new();
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    assert_eq!(
        q(&query(&plan), "updatePersonFields"),
        ["birthdays,biographies"]
    );
    assert!(body["birthdays"] == json!([{ "date": { "year": 1990, "month": 4, "day": 15 } }]));
    assert!(body["biographies"] == json!([]));
}

/// What a contact will say once an update reaches it, read as any other: PM's change, in PM's order, and
/// everything else as it was, at the version PM read.
#[test]
fn a_contact_once_updated_reads_as_pm_has_it() {
    let f = fresh();
    let plan = send_plan(&f, |pm, src| {
        let a = row(pm, "email", 0);
        pm.details.swap(a, a + 1);
        src.swap(a, a + 1);
        pm.notes = "Met at the fête.".into();
        pm.family_name = "Sample".into();
    })
    .unwrap();
    let there = read_person(&once_updated(&f, &plan)).unwrap();
    let was = read_person(&f).unwrap();
    assert!((&there.etag, &there.groups) == (&was.etag, &was.groups));
    let (card, was) = (there.card.unwrap(), was.card.unwrap());
    assert_eq!(card.notes, "Met at the fête.");
    assert_eq!(
        (&*card.given_name, &*card.display_name),
        ("Sam", "Sam Sample")
    );
    let of = |card: &Card, kind: &str| -> Vec<String> {
        let details = card.details.iter().filter(|d| d.kind == kind);
        details.map(|d| d.value.clone()).collect()
    };
    let emails = ["sam.home@example.com", "sam@example.com"];
    assert_eq!(of(&card, "email"), emails);
    let rest = |card: &Card| {
        let mut rest = card.details.clone();
        rest.retain(|d| d.kind != "email");
        rest
    };
    assert!(rest(&card) == rest(&was));
}

#[test]
fn the_primary_choice_is_written_as_source_primary_on_one_item() {
    let f = fresh();
    let plan = send_plan(&f, |pm, src| {
        let a = row(pm, "email", 0);
        pm.details.swap(a, a + 1);
        src.swap(a, a + 1);
    })
    .unwrap();
    let body = plan.body.as_ref().unwrap();
    let emails = body["emailAddresses"].as_array().unwrap();
    // Google's order is kept; the flag moved to the home address.
    assert_eq!(emails[0]["value"], "sam@example.com");
    assert!(emails[0].get("metadata").is_none());
    assert!(emails[1]["metadata"] == json!({ "sourcePrimary": true }));
    assert_eq!(emails[1]["displayName"], "Sam at home");
}

#[test]
fn a_missing_etag_is_refused_and_says_nothing_of_the_contact() {
    let err = update_contact(&UpdateInput {
        resource: "people/c1",
        fresh: &json!({ "metadata": { "sources": [{ "type": "PROFILE", "etag": "p" }] } }),
        send: &[Send::Set(Single::Notes, Some("x".into()))],
        groups: &groups(),
    })
    .unwrap_err();
    assert_eq!(err, PlanError::MissingEtag);
    assert!(!err.to_string().contains("people/c1"));
}

#[test]
fn the_body_carries_the_contacts_own_etag_and_source_id() {
    let body_for = |fresh: Value| {
        update_contact(&UpdateInput {
            resource: "people/c1234567890",
            fresh: &fresh,
            send: &[Send::Set(Single::Notes, Some("x".into()))],
            groups: &groups(),
        })
        .unwrap()
        .unwrap()
        .body
        .unwrap()
    };
    let mut given = fresh();
    given["etag"] = json!("outer-7");
    // A profile listed first is not the source to name.
    given["metadata"]["sources"] = json!([
        { "type": "PROFILE", "id": "99", "etag": "p" },
        { "type": "CONTACT", "id": "1234567890", "etag": "etag-7", "updateTime": "t" }
    ]);
    let body = body_for(given);
    assert_eq!(body["etag"], "outer-7");
    assert!(
        body["metadata"]
            == json!({ "sources": [{ "type": "CONTACT", "id": "1234567890", "etag": "etag-7" }] })
    );
    // What Google didn't give is left out: not null, not empty.
    for gap in [json!(null), json!("")] {
        let mut bare = fresh();
        bare["etag"] = gap.clone();
        bare["metadata"]["sources"][0]["id"] = gap;
        let body = body_for(bare);
        assert!(body.get("etag").is_none());
        assert!(
            body["metadata"] == json!({ "sources": [{ "type": "CONTACT", "etag": "etag-7" }] })
        );
    }
}

// --- memberships -----------------------------------------------------------------------------------------------

#[test]
fn a_membership_write_keeps_my_contacts_and_the_system_groups_pm_doesnt_own() {
    let f = fresh();
    let plan = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &f,
        send: &[
            Send::Set(Single::Starred, Some("1".into())),
            Send::AddLabel("Climbing".into()),
        ],
        groups: &groups(),
    })
    .unwrap()
    .unwrap();
    assert_eq!(q(&query(&plan), "updatePersonFields"), ["memberships"]);
    let names: Vec<&str> = plan.body.as_ref().unwrap()["memberships"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            m["contactGroupMembership"]["contactGroupResourceName"]
                .as_str()
                .unwrap()
        })
        .collect();
    assert_eq!(
        names,
        [
            "contactGroups/myContacts",
            "contactGroups/friends",
            "contactGroups/6a2b3c4d5e",
            "contactGroups/starred",
            "contactGroups/aa11"
        ]
    );

    // Removing a label and the star leaves the rest, including a system group.
    let mut with_star = f.clone();
    with_star["memberships"].as_array_mut().unwrap().push(
        json!({ "contactGroupMembership": { "contactGroupResourceName": "contactGroups/starred" } }),
    );
    let plan = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &with_star,
        send: &[
            Send::Set(Single::Starred, None),
            Send::RemoveLabel("Friends Club".into()),
        ],
        groups: &groups(),
    })
    .unwrap()
    .unwrap();
    let names: Vec<&str> = plan.body.as_ref().unwrap()["memberships"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            m["contactGroupMembership"]["contactGroupResourceName"]
                .as_str()
                .unwrap()
        })
        .collect();
    assert_eq!(names, ["contactGroups/myContacts", "contactGroups/friends"]);
}

#[test]
fn an_update_never_leaves_a_contact_with_no_group() {
    let f = json!({
        "metadata": { "sources": [{ "type": "CONTACT", "etag": "e" }] },
        "memberships": [{ "contactGroupMembership": { "contactGroupResourceName": "contactGroups/6a2b3c4d5e" } }]
    });
    let plan = update_contact(&UpdateInput {
        resource: "people/c1",
        fresh: &f,
        send: &[Send::RemoveLabel("Friends Club".into())],
        groups: &groups(),
    })
    .unwrap()
    .unwrap();
    assert!(
        plan.body.as_ref().unwrap()["memberships"]
            == json!([{ "contactGroupMembership": { "contactGroupResourceName": "contactGroups/myContacts" } }])
    );
}

#[test]
fn a_label_with_no_group_yet_is_refused_by_name_of_nothing() {
    let err = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &fresh(),
        send: &[Send::AddLabel("Brand new label".into())],
        groups: &groups(),
    })
    .unwrap_err();
    assert_eq!(err, PlanError::UnknownLabel);
    assert!(!err.to_string().contains("Brand"));
    // Removing a label PM never mapped has nothing to remove.
    let none = update_contact(&UpdateInput {
        resource: "people/c1234567890",
        fresh: &fresh(),
        send: &[Send::RemoveLabel("Brand new label".into())],
        groups: &groups(),
    })
    .unwrap();
    assert!(none.is_none());
}

/// What a job's month becomes at Google is known before it answers: an update whose answer is lost has
/// arrived when the contact says the first of that month.
#[test]
fn a_month_that_was_sent_is_awaited_as_its_first_day() {
    let body = json!({ "organizations": [{ "name": "Example Works", "type": "work",
        "startDate": { "year": 2019, "month": 3 }, "endDate": { "year": 2022, "month": 7, "day": 31 } }] });
    let request = RequestPlan {
        verb: Verb::Patch,
        method: Method::Update,
        url: String::new(),
        body: Some(body),
    };
    let there = once_updated(&fresh(), &request);
    let job = &there["organizations"][0];
    assert_eq!(
        job["startDate"],
        json!({ "year": 2019, "month": 3, "day": 1 })
    );
    assert_eq!(
        job["endDate"],
        json!({ "year": 2022, "month": 7, "day": 31 })
    );
}
