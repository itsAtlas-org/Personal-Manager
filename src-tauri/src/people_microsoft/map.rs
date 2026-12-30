// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! A Microsoft Graph `contact` as PM reads it ([`read_contact`]).
//!
//! **What is read.** The fields of [`SELECT`], which are the ones PM has a place for. An Outlook
//! contact has its own shape: two lists of numbers and one mobile number, one address each for home,
//! work and the rest, one job. An email address there has no word for what kind it is, only a name PM
//! doesn't need.
//!
//! **Categories are the lists.** Outlook has no groups of contacts a program can read: people sort
//! theirs with coloured categories, a word or more on the contact itself. Each is a PM label. A
//! category has no id but its name, which Microsoft never lets change, so the name folded is its id
//! ([`Category`]). Contact *folders* are read (`contacts_sync::pass_microsoft`) but are not labels.
//!
//! **What is never read.** The photo, the profession, the initials, the office's room, the phonetic
//! names and how Outlook files the name: PM has no place for them, and they stay in Outlook.
//!
//! Only a contact with nothing to call it by has no card. A contact's text never reaches an error: the
//! only failure is `None`.

use std::collections::{BTreeMap, HashSet};

use serde_json::{Map, Value};

use crate::people::card::{flat_parts, truncate_chars, Card, CardDetail};
use crate::people::fold::{clean_multiline, clean_text, fold_key};
use crate::people::vcard::address_value;
use crate::people::{partial_date, VALUE_MAX};
use crate::people_google::map::{LeftAlone, Mapped};

/// What every whole read of a contact asks for, so a listing and a single read have one shape.
pub const SELECT: &str = "id,changeKey,parentFolderId,categories,displayName,givenName,middleName,\
surname,title,generation,nickName,birthday,personalNotes,emailAddresses,businessPhones,homePhones,\
mobilePhone,businessAddress,homeAddress,otherAddress,businessHomePage,imAddresses,companyName,\
jobTitle,department,spouseName,manager,assistantName,children";

/// The year phones write for a birthday whose year nobody gave, which Exchange keeps as it is.
const NO_YEAR: &str = "1604-";

/// One category a contact is in.
pub struct Category {
    /// Its name, folded: Outlook takes "Family" and "family" for one category.
    pub id: String,
    pub name: String,
}

/// A contact, and the categories it is in, which [`Mapped::groups`] names by id.
pub struct Contact {
    pub mapped: Mapped,
    pub categories: Vec<Category>,
    /// The folder it is in.
    pub folder: Option<String>,
}

fn raw<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn line(text: &str) -> String {
    truncate_chars(&clean_text(text), VALUE_MAX).0
}

fn text_of(v: &Value, key: &str) -> String {
    line(raw(v, key))
}

/// The strings of an array field.
fn texts_of<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a str> {
    let items = v.get(key).and_then(Value::as_array);
    items.into_iter().flatten().filter_map(Value::as_str)
}

/// The birthday. Graph gives a moment for it, midday or midnight of the day in UTC; only the day means
/// anything.
fn born_on(moment: &str) -> Option<String> {
    let day = moment.get(..10)?;
    match day.strip_prefix(NO_YEAR) {
        Some(rest) => partial_date::normalise_born_on(&format!("--{rest}")),
        None => partial_date::normalise_born_on(day),
    }
}

/// PM's address parts and Graph's.
const ADDRESS_PARTS: [(&str, &str); 5] = [
    ("street", "street"),
    ("city", "city"),
    ("region", "state"),
    ("postal_code", "postalCode"),
    ("country", "countryOrRegion"),
];

/// Graph's fields of a kind that has several, each with the label it has in PM.
const PHONES: [(&str, &str); 2] = [("businessPhones", "work"), ("homePhones", "home")];
const ADDRESSES: [(&str, &str); 3] = [
    ("homeAddress", "home"),
    ("businessAddress", "work"),
    ("otherAddress", "other"),
];
const RELATIONS: [(&str, &str); 3] = [
    ("spouseName", "spouse"),
    ("manager", "manager"),
    ("assistantName", "assistant"),
];

/// Whether Outlook has a place for this attribute of a detail, as `stored_where` asks of each provider.
pub fn has_place(kind: &str, attr: &str) -> bool {
    match (kind, attr) {
        ("email" | "phone" | "address" | "web" | "work" | "nickname" | "relation", "value") => true,
        ("phone" | "address" | "relation", "label") => true,
        ("work", "parts.title" | "parts.department") => true,
        ("address", part) => ADDRESS_PARTS
            .iter()
            .any(|(ours, _)| part.strip_prefix("parts.") == Some(ours)),
        _ => false,
    }
}

fn detail(kind: &str, label: &str, value: String) -> Option<CardDetail> {
    (!value.is_empty()).then(|| CardDetail {
        kind: kind.to_string(),
        label: label.to_string(),
        value,
        ..CardDetail::default()
    })
}

fn address(v: &Value, label: &str) -> Option<CardDetail> {
    let mut parts = Map::new();
    for (ours, theirs) in ADDRESS_PARTS {
        let text = clean_multiline(raw(v, theirs));
        if !text.is_empty() {
            parts.insert(ours.to_string(), Value::String(text));
        }
    }
    let mut d = detail("address", label, address_value(&parts))?;
    d.parts = flat_parts("address", Some(&Value::Object(parts)));
    Some(d)
}

/// The job. A title or a department with no company is not a company, so it is kept under its own name,
/// as a file's is.
fn work(v: &Value) -> Vec<CardDetail> {
    let (title, department) = (text_of(v, "jobTitle"), text_of(v, "department"));
    let Some(mut job) = detail("work", "", text_of(v, "companyName")) else {
        return [
            detail("custom", "Job title", title),
            detail("custom", "Department", department),
        ]
        .into_iter()
        .flatten()
        .collect();
    };
    let parts: Map<String, Value> = [("title", title), ("department", department)]
        .into_iter()
        .filter(|(_, text)| !text.is_empty())
        .map(|(key, text)| (key.to_string(), Value::String(text)))
        .collect();
    job.parts = (!parts.is_empty()).then_some(Value::Object(parts));
    // Outlook keeps one job and no dates for it: the one they have.
    job.is_current = true;
    vec![job]
}

fn card_of(v: &Value) -> Option<Card> {
    let mut card = Card {
        given_name: text_of(v, "givenName"),
        middle_name: text_of(v, "middleName"),
        family_name: text_of(v, "surname"),
        name_prefix: text_of(v, "title"),
        name_suffix: text_of(v, "generation"),
        born_on: born_on(raw(v, "birthday")),
        notes: clean_multiline(raw(v, "personalNotes")),
        ..Card::default()
    };
    let has_parts = [
        &card.given_name,
        &card.middle_name,
        &card.family_name,
        &card.name_prefix,
        &card.name_suffix,
    ]
    .iter()
    .any(|part| !part.is_empty());
    if !has_parts {
        card.display_name = text_of(v, "displayName");
    }

    let details = &mut card.details;
    let emails = v.get("emailAddresses").and_then(Value::as_array);
    for email in emails.into_iter().flatten() {
        // Someone of the same organisation can be there by an Exchange directory path instead.
        let address = Some(text_of(email, "address")).filter(|a| a.contains('@'));
        details.extend(address.and_then(|a| detail("email", "", a)));
    }
    for (field, label) in PHONES {
        details.extend(texts_of(v, field).filter_map(|n| detail("phone", label, line(n))));
    }
    details.extend(detail("phone", "mobile", text_of(v, "mobilePhone")));
    for (field, label) in ADDRESSES {
        details.extend(v.get(field).and_then(|a| address(a, label)));
    }
    details.extend(detail("web", "", text_of(v, "businessHomePage")));
    details.extend(texts_of(v, "imAddresses").filter_map(|a| detail("web", "Messenger", line(a))));
    details.extend(work(v));
    details.extend(detail("nickname", "", text_of(v, "nickName")));
    for (field, label) in RELATIONS {
        details.extend(detail("relation", label, text_of(v, field)));
    }
    details.extend(texts_of(v, "children").filter_map(|c| detail("relation", "child", line(c))));
    card.finish()?;
    Some(card)
}

/// The categories, each once. One whose name is empty or longer than a label's can be isn't one here:
/// PM could never call a label by it.
fn categories_of(v: &Value) -> Vec<Category> {
    let mut seen = HashSet::new();
    texts_of(v, "categories")
        .map(clean_text)
        .filter(|name| name.chars().count() <= VALUE_MAX)
        .map(|name| Category {
            id: fold_key(&name),
            name,
        })
        .filter(|c| !c.id.is_empty() && seen.insert(c.id.clone()))
        .collect()
}

/// A contact as PM's [`Mapped`]. `None` for something with no id to know it by.
pub fn read_contact(v: &Value) -> Option<Contact> {
    let id = v.get("id")?.as_str().filter(|id| !id.is_empty())?;
    let categories = categories_of(v);
    let given = |key: &str| Some(raw(v, key).to_string()).filter(|s| !s.is_empty());
    Some(Contact {
        mapped: Mapped {
            resource_name: id.to_string(),
            contact_id: None,
            // Moves with any change to the contact, its categories among them.
            etag: given("changeKey"),
            previous_names: Vec::new(),
            deleted: false,
            // Nothing in it is PM's: PM never wrote it.
            ident: None,
            card: card_of(v),
            starred: false,
            groups: categories.iter().map(|c| c.id.clone()).collect(),
            may_be_cut: false,
            left_alone: LeftAlone::new(),
        },
        categories,
        folder: given("parentFolderId"),
    })
}

/// Every category these contacts are in, once each, in a settled order.
pub fn all_categories(contacts: &[Contact]) -> Vec<&Category> {
    let mut all: BTreeMap<&str, &Category> = BTreeMap::new();
    for category in contacts.iter().flat_map(|c| &c.categories) {
        all.entry(&category.id).or_insert(category);
    }
    all.into_values().collect()
}

#[cfg(test)]
#[path = "map_tests.rs"]
mod tests;
