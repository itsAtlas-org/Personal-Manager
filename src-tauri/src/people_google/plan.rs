// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The requests PM sends to Google's People API, built without sending them, so their exact shape
//! is tested (spec 7.5, "Testing seam"): the pinned list parameters, the masks, the etag in the
//! body, `updatePersonFields` naming only what changed, and arrays that are Google's own fresh
//! arrays with PM's item changes applied in place.
//!
//! **Resource names** are validated (`people/c` and digits; `contactGroups/` and letters and
//! digits) and appended **without** percent-encoding the slash: the Calendar writer's
//! `is_plain_segment` encodes a segment, which would turn `people/c123` into `people%2Fc123`.
//!
//! **Arrays are replaced whole by Google** (`updatePersonFields` replaces what it lists), so an
//! array is never built from PM's model alone: it starts as Google's fresh array and PM's changes
//! are applied to it item by item, found by their matching key (the item a PM row paired with, by
//! `src_key`). Every attribute PM doesn't model (phonetic names, an address's country code, an
//! email's display name, an organization's cost centre, a type PM has no word for) therefore
//! survives. Singletons (name, birthday, note) never carry a second value.
//!
//! No value is put into an error: [`PlanError`] names the kind of trouble and nothing else.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::people::fold::fold_key;
use crate::people::NOTES_MAX;

use super::classify::Method;
use super::map::{
    born_array, finish_name, key_of_item, new_item, notes_array, set_attr, slots,
    MY_CONTACTS_GROUP, NAME_PARTS, READ_MASK, SOURCES, STARRED_GROUP,
};
use super::merge::{Send, Single};

const API: &str = "https://people.googleapis.com/v1";
/// The page size of every list call: pinned, because Google requires every parameter of a sync to
/// match the call that issued its token.
pub const LIST_PAGE_SIZE: u32 = 1000;
/// `people:batchGet` takes at most this many resource names.
pub const BATCH_GET_MAX: usize = 200;
/// What PM reads of a contact group.
const GROUP_FIELDS: &str = "name,groupType,metadata";

/// The HTTP verb of a request.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Verb {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

/// One request to the People API, ready for the one sender.
#[derive(Clone, PartialEq)]
pub struct RequestPlan {
    pub verb: Verb,
    /// What the classifier should treat the answer as.
    pub method: Method,
    /// The full URL, the resource name's slash intact and the query encoded.
    pub url: String,
    pub body: Option<Value>,
}

impl std::fmt::Debug for RequestPlan {
    /// The kind of request only: the URL and body hold resource names and contact values.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RequestPlan")
            .field("method", &self.method)
            .finish_non_exhaustive()
    }
}

/// Why a request could not be planned. Never carries a value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanError {
    /// A resource name that is not `people/c<digits>` or `contactGroups/<id>`.
    BadResource,
    /// More names than one batch get takes.
    TooMany,
    /// The fresh contact carries no CONTACT etag to send.
    MissingEtag,
    /// A label with no Google group yet: the caller creates the group first.
    UnknownLabel,
    /// An edit or a removal names an item Google's fresh copy no longer has: the caller reads the
    /// contact again and merges again, rather than treating the edit as already made. `at` is the
    /// index in `UpdateInput::send` of the change that failed.
    ItemMissing { at: usize },
    /// PM's note would replace a Google note longer than PM keeps, losing its tail. This one does
    /// not clear on a re-read: the caller drops the `Single::Notes` send at `at` (index in
    /// `UpdateInput::send`), raises a notes conflict instead, and plans the other sends again, so
    /// one stuck note never holds back the contact's other pending edits.
    NotesTooLong { at: usize },
}

impl std::fmt::Display for PlanError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            PlanError::BadResource => "not a Google resource name",
            PlanError::TooMany => "too many contacts for one request",
            PlanError::MissingEtag => "the contact has no etag",
            PlanError::UnknownLabel => "a label has no Google group yet",
            PlanError::ItemMissing { .. } => "an item to change is no longer in the contact",
            PlanError::NotesTooLong { .. } => "the contact's note is longer than PM keeps",
        })
    }
}

/// `people/c` and one or more digits: the only contact names PM sends or stores.
pub fn is_contact_resource(name: &str) -> bool {
    name.strip_prefix("people/c")
        .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
}

/// `contactGroups/` and one or more letters or digits (a user group's id, or a system group's
/// word such as `myContacts`).
pub fn is_group_resource(name: &str) -> bool {
    name.strip_prefix("contactGroups/")
        .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// `path` under the API root, the slash of a resource name kept, the query encoded.
fn url(path: &str, query: &[(&str, &str)]) -> String {
    let mut u = reqwest::Url::parse(&format!("{API}/{path}"))
        .expect("the People API base with a validated path is a valid URL");
    if !query.is_empty() {
        u.query_pairs_mut().extend_pairs(query);
    }
    u.to_string()
}

fn plan(verb: Verb, method: Method, url: String, body: Option<Value>) -> RequestPlan {
    RequestPlan {
        verb,
        method,
        url,
        body,
    }
}

fn contact(name: &str) -> Result<&str, PlanError> {
    if is_contact_resource(name) {
        Ok(name)
    } else {
        Err(PlanError::BadResource)
    }
}

fn group(name: &str) -> Result<&str, PlanError> {
    if is_group_resource(name) {
        Ok(name)
    } else {
        Err(PlanError::BadResource)
    }
}

// --- reading --------------------------------------------------------------------------------------

/// The list call's pinned parameters as a hash, stored beside the sync token. A token is only
/// valid for the call that issued it, so a changed hash means a full sync.
pub fn list_params_hash() -> String {
    let digest = Sha256::digest(pinned_params().as_bytes());
    hex::encode(digest)[..32].to_string()
}

/// The text the hash is of. Its exact form is stored beside every user's sync token, so changing
/// it (an order, a separator, a parameter) makes every stored hash mismatch and forces a full sync
/// for everyone: the tests pin it letter for letter.
fn pinned_params() -> String {
    format!(
        "pageSize={LIST_PAGE_SIZE};requestSyncToken=true;personFields={READ_MASK};sources={SOURCES}"
    )
}

/// `people.connections.list`: every page of a full sync, or the changes since `sync_token`.
/// `page_token` is the previous page's `nextPageToken`.
pub fn list_connections(sync_token: Option<&str>, page_token: Option<&str>) -> RequestPlan {
    let size = LIST_PAGE_SIZE.to_string();
    let mut q = vec![
        ("personFields", READ_MASK),
        ("sources", SOURCES),
        ("pageSize", size.as_str()),
        ("requestSyncToken", "true"),
    ];
    if let Some(t) = sync_token {
        q.push(("syncToken", t));
    }
    if let Some(t) = page_token {
        q.push(("pageToken", t));
    }
    plan(
        Verb::Get,
        Method::List,
        url("people/me/connections", &q),
        None,
    )
}

/// `people.get`: one contact fresh, with the same masks as every other read.
pub fn get_person(resource: &str) -> Result<RequestPlan, PlanError> {
    let path = contact(resource)?;
    Ok(plan(
        Verb::Get,
        Method::Get,
        url(path, &[("personFields", READ_MASK), ("sources", SOURCES)]),
        None,
    ))
}

/// `people:batchGet`: up to [`BATCH_GET_MAX`] contacts at once.
#[allow(dead_code)] // the sync and the outbound pass read one capped contact at a time with `get_person`; nothing batches
pub fn batch_get(resources: &[&str]) -> Result<RequestPlan, PlanError> {
    if resources.len() > BATCH_GET_MAX {
        return Err(PlanError::TooMany);
    }
    let mut q: Vec<(&str, &str)> = Vec::with_capacity(resources.len() + 2);
    for r in resources {
        q.push(("resourceNames", contact(r)?));
    }
    q.push(("personFields", READ_MASK));
    q.push(("sources", SOURCES));
    Ok(plan(
        Verb::Get,
        Method::Get,
        url("people:batchGet", &q),
        None,
    ))
}

/// `people:batchGet` for the photos alone. With the person's own Google profile beside the contact, as
/// Google Contacts shows it: most photos there are the one somebody chose for themselves. Nothing else of
/// the profile is asked for.
pub fn photos_of(resources: &[&str]) -> Result<RequestPlan, PlanError> {
    if resources.len() > BATCH_GET_MAX {
        return Err(PlanError::TooMany);
    }
    let mut q: Vec<(&str, &str)> = Vec::with_capacity(resources.len() + 3);
    for r in resources {
        q.push(("resourceNames", contact(r)?));
    }
    q.push(("personFields", "photos"));
    q.push(("sources", SOURCES));
    q.push(("sources", "READ_SOURCE_TYPE_PROFILE"));
    Ok(plan(
        Verb::Get,
        Method::Get,
        url("people:batchGet", &q),
        None,
    ))
}

// --- writing a contact ----------------------------------------------------------------------------

/// `createContact` with `body` (see [`map::person_for_create`], which carries the `pm.uid`
/// `clientData`). The reply is read with the same masks as every read.
pub fn create_contact(body: Value) -> RequestPlan {
    plan(
        Verb::Post,
        Method::Create,
        url(
            "people:createContact",
            &[("personFields", READ_MASK), ("sources", SOURCES)],
        ),
        Some(body),
    )
}

/// `deleteContact`.
pub fn delete_contact(resource: &str) -> Result<RequestPlan, PlanError> {
    let path = format!("{}:deleteContact", contact(resource)?);
    Ok(plan(Verb::Delete, Method::Delete, url(&path, &[]), None))
}

/// The CONTACT source's etag of a fresh contact.
pub fn contact_etag(person: &Value) -> Option<String> {
    person
        .pointer("/metadata/sources")
        .and_then(Value::as_array)?
        .iter()
        .find(|s| s.get("type").and_then(Value::as_str) == Some("CONTACT"))?
        .get("etag")
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// A text `value` holds under `key`, if it holds one that isn't empty.
fn given<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

/// The CONTACT source an update names: its type, its id where Google gave one, and `etag`.
fn contact_source(person: &Value, etag: &str) -> Value {
    let id = person
        .pointer("/metadata/sources")
        .and_then(Value::as_array)
        .and_then(|s| s.iter().find(|s| given(s, "type") == Some("CONTACT")))
        .and_then(|s| given(s, "id"));
    let mut source = json!({ "type": "CONTACT", "etag": etag });
    if let Some(id) = id {
        source["id"] = json!(id);
    }
    source
}

/// The fields `updatePersonFields` may list, in the order PM lists them.
const UPDATE_ORDER: [&str; 14] = [
    "names",
    "nicknames",
    "birthdays",
    "events",
    "emailAddresses",
    "phoneNumbers",
    "addresses",
    "organizations",
    "urls",
    "imClients",
    "relations",
    "biographies",
    "userDefined",
    "memberships",
];

/// What an update is built from.
pub struct UpdateInput<'a> {
    /// `people/c<digits>`.
    pub resource: &'a str,
    /// The contact as Google has it now (read with the masks a moment ago).
    pub fresh: &'a Value,
    /// What PM changed and Google lacks (`merge::Outcome::send`): the frozen fields are not in it.
    pub send: &'a [Send],
    /// This account's groups by folded label name, for labels PM adds or removes.
    pub groups: &'a BTreeMap<String, String>,
}

/// PM's name for someone it has no name parts for. The merge compares the parts alone, so a rename of
/// them is in no [`Send`]: it is owed for as long as Google calls them something PM did before.
pub struct OneName {
    pub now: String,
    /// What PM called them before they were renamed in it ([`crate::people::outbox::former_names`]).
    pub former: Vec<String>,
    /// Somebody typed it, rather than PM taking a detail of theirs for one.
    pub typed: bool,
}

impl OneName {
    /// Whether it takes the place of `theirs`, the whole of the name Google has for them (empty: none).
    /// A name PM never called them is Google's own, and is left alone however different it is.
    pub fn replaces(&self, theirs: &str) -> bool {
        if self.now.is_empty() || self.now == theirs {
            return false;
        }
        if theirs.is_empty() {
            return self.typed && !self.former.is_empty();
        }
        let key = fold_key(theirs);
        self.former.iter().any(|name| fold_key(name) == key)
    }

    /// [`Self::replaces`] the name of a contact as Google has it now.
    pub fn is_owed(&self, fresh: &Value) -> bool {
        self.replaces(whole_name(fresh))
    }
}

/// The whole of a contact's name as one text. Google gives it beside the parts too, and may have made
/// parts of a text PM sent it.
fn whole_name(person: &Value) -> &str {
    let text = |key: &str| person.pointer(&format!("/names/0/{key}"))?.as_str();
    text("unstructuredName")
        .or_else(|| text("displayName"))
        .unwrap_or("")
}

/// [`update_contact_as`] for someone PM has the name parts of.
#[cfg(test)]
pub fn update_contact(input: &UpdateInput<'_>) -> Result<Option<RequestPlan>, PlanError> {
    update_contact_as(input, None)
}

/// Google's fresh arrays with PM's changes applied, and PM's one name for them where that is owed, as an
/// `updateContact` request. `Ok(None)` when nothing would change (what PM wants is already what Google
/// holds).
pub fn update_contact_as(
    input: &UpdateInput<'_>,
    name: Option<&OneName>,
) -> Result<Option<RequestPlan>, PlanError> {
    let resource = contact(input.resource)?;
    let etag = contact_etag(input.fresh).ok_or(PlanError::MissingEtag)?;
    let mut work = input.fresh.clone();
    let mut touched: BTreeSet<&'static str> = BTreeSet::new();
    let mut name_sets: Vec<(Single, Option<String>)> = Vec::new();
    let mut star: Option<bool> = None;
    let mut label_adds: Vec<&str> = Vec::new();
    let mut label_removes: Vec<&str> = Vec::new();
    // The items already taken out of `work`, by field and index in `fresh`: a later send still
    // finds its item by its place in `fresh`, shifted past these.
    let mut removed: Vec<(&'static str, usize)> = Vec::new();

    for (at, s) in input.send.iter().enumerate() {
        match s {
            Send::Set(f, v) => match f {
                Single::BornOn => {
                    work["birthdays"] = born_array(v.as_deref());
                    touched.insert("birthdays");
                }
                Single::Notes => {
                    // PM keeps at most NOTES_MAX bytes of a note, so its text is a cut copy of a
                    // longer Google note; writing it back would silently drop the tail.
                    let longer = work
                        .pointer("/biographies/0/value")
                        .and_then(Value::as_str)
                        .is_some_and(|raw| raw.len() > NOTES_MAX);
                    if longer {
                        return Err(PlanError::NotesTooLong { at });
                    }
                    work["biographies"] = notes_array(v.as_deref().unwrap_or(""));
                    touched.insert("biographies");
                }
                Single::Starred => star = Some(v.is_some()),
                name => name_sets.push((*name, v.clone())),
            },
            Send::AddLabel(n) => label_adds.push(n),
            Send::RemoveLabel(n) => label_removes.push(n),
            Send::RemoveItem {
                kind,
                google_key,
                nth,
            } => {
                let found = locate(input.fresh, kind, google_key, *nth, &removed)
                    .ok_or(PlanError::ItemMissing { at })?;
                if let Some(a) = work[found.field].as_array_mut() {
                    a.remove(found.index);
                }
                removed.push((found.field, found.original));
                touched.insert(found.field);
            }
            Send::EditItem {
                kind,
                google_key,
                nth,
                attrs,
                to,
                primary,
                ..
            } => {
                let slot = locate(input.fresh, kind, google_key, *nth, &removed)
                    .ok_or(PlanError::ItemMissing { at })?;
                let mut changed = false;
                for attr in attrs {
                    if attr == "primary" {
                        if let Some(a) = work[slot.field].as_array_mut() {
                            changed |= mark_primary(a, slot.index, *primary);
                        }
                    } else {
                        changed |=
                            set_attr(slot.field, &mut work[slot.field][slot.index], attr, to);
                    }
                }
                if changed {
                    touched.insert(slot.field);
                }
            }
            Send::AddItem {
                detail, primary, ..
            } => {
                if let Some((field, item)) = new_item(detail) {
                    let arr = work
                        .as_object_mut()
                        .map(|o| o.entry(field).or_insert_with(|| json!([])));
                    if let Some(Value::Array(a)) = arr {
                        a.push(item);
                        if *primary {
                            let last = a.len() - 1;
                            mark_primary(a, last, true);
                        }
                        touched.insert(field);
                    }
                }
            }
        }
    }

    let one_name = name.filter(|n| n.is_owed(input.fresh));
    if !name_sets.is_empty() || one_name.is_some() {
        let before = work.get("names").cloned();
        let existing = work
            .get("names")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .cloned();
        let mut o = existing
            .as_ref()
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        for (single, v) in &name_sets {
            let key = match single {
                Single::GivenName => "givenName",
                Single::MiddleName => "middleName",
                Single::FamilyName => "familyName",
                Single::NamePrefix => "honorificPrefix",
                _ => "honorificSuffix",
            };
            match v {
                Some(text) => {
                    o.insert(key.into(), json!(text));
                }
                None => {
                    o.remove(key);
                }
            }
        }
        // The same ending as a create's name (`write_name`): output-only keys go, and a free-form
        // name goes only once a part is set. With nothing left the name is cleared, not sent empty.
        // A whole new name takes the place of any parts Google made of the one before it.
        if one_name.is_some() {
            for part in NAME_PARTS {
                o.remove(part);
            }
        }
        finish_name(&mut o, one_name.map(|n| n.now.as_str()));
        work["names"] = if o.is_empty() {
            json!([])
        } else {
            json!([Value::Object(o)])
        };
        if work.get("names") != before.as_ref() {
            touched.insert("names");
        }
    }

    if star.is_some() || !label_adds.is_empty() || !label_removes.is_empty() {
        let mut members = memberships_of(&work);
        let mut changed = false;
        match star {
            Some(true) => changed |= push_unique(&mut members, STARRED_GROUP),
            Some(false) => {
                let n = members.len();
                members.retain(|m| m != STARRED_GROUP);
                changed |= members.len() != n;
            }
            None => {}
        }
        for name in &label_adds {
            let g = input
                .groups
                .get(&fold_key(name))
                .ok_or(PlanError::UnknownLabel)?;
            if !is_group_resource(g) {
                return Err(PlanError::BadResource);
            }
            changed |= push_unique(&mut members, g);
        }
        for name in &label_removes {
            if let Some(g) = input.groups.get(&fold_key(name)) {
                let n = members.len();
                members.retain(|m| m != g);
                changed |= members.len() != n;
            }
        }
        if changed {
            // An update with no membership is refused, and myContacts is never PM's to drop.
            if !members.iter().any(|m| m == MY_CONTACTS_GROUP) {
                members.push(MY_CONTACTS_GROUP.to_string());
            }
            work["memberships"] = Value::Array(
                members
                    .into_iter()
                    .map(|g| json!({ "contactGroupMembership": { "contactGroupResourceName": g } }))
                    .collect(),
            );
            touched.insert("memberships");
        }
    }

    let fields: Vec<&str> = UPDATE_ORDER
        .iter()
        .copied()
        .filter(|f| touched.contains(f))
        .collect();
    if fields.is_empty() {
        return Ok(None);
    }
    let mut body = Map::new();
    body.insert("resourceName".into(), json!(resource));
    // The version as Google gave it: the person's own etag, and the CONTACT source with its type, id
    // and etag. One Google didn't give is left out, never sent empty.
    if let Some(own) = given(input.fresh, "etag") {
        body.insert("etag".into(), json!(own));
    }
    body.insert(
        "metadata".into(),
        json!({ "sources": [contact_source(input.fresh, &etag)] }),
    );
    for f in &fields {
        let arr = match *f {
            "memberships" | "names" | "birthdays" | "biographies" => work[*f].clone(),
            _ => sanitised(work.get(*f)),
        };
        body.insert((*f).to_string(), arr);
    }
    let list = fields.join(",");
    Ok(Some(plan(
        Verb::Patch,
        Method::Update,
        url(
            &format!("{resource}:updateContact"),
            &[
                ("updatePersonFields", list.as_str()),
                ("personFields", READ_MASK),
                ("sources", SOURCES),
            ],
        ),
        Some(Value::Object(body)),
    )))
}

/// The Google fields an update sets, in the order it lists them.
pub fn fields_of(request: &RequestPlan) -> Vec<&'static str> {
    let body = request.body.as_ref();
    UPDATE_ORDER
        .into_iter()
        .filter(|f| body.is_some_and(|b| b.get(f).is_some()))
        .collect()
}

/// What PM calls a Google field, for a sentence about one Google didn't take.
pub fn field_words(field: &str) -> &'static str {
    match field {
        "names" => "the name",
        "nicknames" => "nicknames",
        "birthdays" => "the birthday",
        "events" => "dates",
        "emailAddresses" => "email addresses",
        "phoneNumbers" => "phone numbers",
        "addresses" => "addresses",
        "organizations" => "work and school",
        "urls" => "websites and socials",
        "imClients" => "chat names",
        "relations" => "relations",
        "biographies" => "notes",
        "userDefined" => "custom details",
        _ => "labels",
    }
}

/// The contact read as `fresh`, with what `request` ([`update_contact`]) sets in place of what was there: what
/// it says if the request arrives. Its version stays the old one, for nobody knows the new one yet.
pub fn once_updated(fresh: &Value, request: &RequestPlan) -> Value {
    let mut there = fresh.clone();
    let set = request.body.as_ref().and_then(Value::as_object);
    for (field, value) in set.into_iter().flatten() {
        if !UPDATE_ORDER.contains(&field.as_str()) {
            continue;
        }
        let mut value = value.clone();
        // Which item is the primary one is written one way and read another.
        for item in value.as_array_mut().into_iter().flatten() {
            if let Some(meta) = item.get_mut("metadata").and_then(Value::as_object_mut) {
                let first = meta.get("sourcePrimary").cloned();
                meta.extend(first.map(|first| ("primary".to_string(), first)));
            }
            // A month is kept as its first day.
            for key in ["startDate", "endDate", "date"] {
                let date = item.get_mut(key).and_then(Value::as_object_mut);
                if let Some(date) =
                    date.filter(|d| d.contains_key("year") && d.contains_key("month"))
                {
                    date.entry("day").or_insert(json!(1));
                }
            }
        }
        there[field.as_str()] = value;
    }
    there
}

/// Where an item is in the array being edited, and where it was in the fresh copy.
struct Found {
    field: &'static str,
    /// Its index in the working array (earlier removals taken out).
    index: usize,
    /// Its index in Google's fresh array.
    original: usize,
}

/// The Google item that is the `nth` (from 0) with matching key `key` among the fresh copy's items
/// of `kind`, in the order the merge counted them. Several items can share a key (two stints at
/// one company, one address under two labels), so the first match is not always the right one.
/// `removed` are the fresh indices already taken out of the working copy; an item among them is
/// gone.
fn locate(
    fresh: &Value,
    kind: &str,
    key: &str,
    nth: usize,
    removed: &[(&'static str, usize)],
) -> Option<Found> {
    let slot = slots(fresh, kind)
        .into_iter()
        .filter(|s| key_of_item(kind, s.field, &fresh[s.field][s.index]).as_deref() == Some(key))
        .nth(nth)?;
    if removed.contains(&(slot.field, slot.index)) {
        return None;
    }
    let before = removed
        .iter()
        .filter(|(f, i)| *f == slot.field && *i < slot.index)
        .count();
    Some(Found {
        field: slot.field,
        index: slot.index - before,
        original: slot.index,
    })
}

fn push_unique(members: &mut Vec<String>, g: &str) -> bool {
    if members.iter().any(|m| m == g) {
        false
    } else {
        members.push(g.to_string());
        true
    }
}

/// Whether an item is its array's primary one, read or written form.
fn primary_flag(item: &Value) -> bool {
    item.get("metadata")
        .and_then(|m| m.get("primary").or_else(|| m.get("sourcePrimary")))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn set_primary_flag(item: &mut Value, on: bool) {
    if let Some(o) = item.as_object_mut() {
        if on {
            o.insert("metadata".into(), json!({ "sourcePrimary": true }));
        } else {
            o.remove("metadata");
        }
    }
}

/// Make item `index` the primary one of its array (every other item then isn't), or take the flag
/// off it. Returns whether any item's primary flag changed.
fn mark_primary(items: &mut [Value], index: usize, primary: bool) -> bool {
    let before: Vec<bool> = items.iter().map(primary_flag).collect();
    if primary {
        for (i, item) in items.iter_mut().enumerate() {
            set_primary_flag(item, i == index);
        }
    } else if let Some(item) = items.get_mut(index) {
        set_primary_flag(item, false);
    }
    let after: Vec<bool> = items.iter().map(primary_flag).collect();
    before != after
}

/// An array as Google accepts it back: the output-only twins of fields gone, and a primary item
/// stated as `sourcePrimary` (the writable form), so no item's primary flag changes by being sent.
fn sanitised(arr: Option<&Value>) -> Value {
    let Some(items) = arr.and_then(Value::as_array) else {
        return json!([]);
    };
    Value::Array(
        items
            .iter()
            .map(|item| {
                let Some(o) = item.as_object() else {
                    return item.clone();
                };
                let mut o = o.clone();
                for out in ["formattedType", "formattedProtocol", "canonicalForm"] {
                    o.remove(out);
                }
                let primary = o
                    .get("metadata")
                    .and_then(|m| m.get("primary").or_else(|| m.get("sourcePrimary")))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if primary {
                    o.insert("metadata".into(), json!({ "sourcePrimary": true }));
                } else {
                    o.remove("metadata");
                }
                Value::Object(o)
            })
            .collect(),
    )
}

/// The contact-group memberships of a person, whatever their type, in order.
fn memberships_of(person: &Value) -> Vec<String> {
    person
        .get("memberships")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    m.pointer("/contactGroupMembership/contactGroupResourceName")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default()
}

// --- contact groups -------------------------------------------------------------------------------

/// `contactGroups.list`, with its own sync token.
pub fn list_groups(sync_token: Option<&str>, page_token: Option<&str>) -> RequestPlan {
    let size = LIST_PAGE_SIZE.to_string();
    let mut q = vec![("pageSize", size.as_str()), ("groupFields", GROUP_FIELDS)];
    if let Some(t) = sync_token {
        q.push(("syncToken", t));
    }
    if let Some(t) = page_token {
        q.push(("pageToken", t));
    }
    plan(Verb::Get, Method::List, url("contactGroups", &q), None)
}

/// `contactGroups.create`.
pub fn create_group(name: &str) -> RequestPlan {
    plan(
        Verb::Post,
        Method::Create,
        url("contactGroups", &[]),
        Some(json!({ "contactGroup": { "name": name }, "readGroupFields": GROUP_FIELDS })),
    )
}

/// `contactGroups.update`: a rename, guarded by the group's etag.
pub fn rename_group(resource: &str, etag: &str, name: &str) -> Result<RequestPlan, PlanError> {
    let path = group(resource)?;
    Ok(plan(
        Verb::Put,
        Method::Update,
        url(path, &[]),
        Some(json!({
            "contactGroup": { "resourceName": resource, "etag": etag, "name": name },
            "updateGroupFields": "name",
            "readGroupFields": GROUP_FIELDS,
        })),
    ))
}

/// `contactGroups.delete`, with **`deleteContacts=false` always**: deleting a label never deletes
/// people.
pub fn delete_group(resource: &str) -> Result<RequestPlan, PlanError> {
    let path = group(resource)?;
    Ok(plan(
        Verb::Delete,
        Method::Delete,
        url(path, &[("deleteContacts", "false")]),
        None,
    ))
}

#[cfg(test)]
#[path = "plan_tests.rs"]
mod tests;
