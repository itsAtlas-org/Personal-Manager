// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Shared helpers for the sync's tests: a throwaway store, the store the scripted passes run on, and
//! invented Google contacts (example.com addresses, 555-01xx numbers, made-up names).

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::pass::{Stop, Store, UndoOpen};
use crate::error::Result;

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

/// The address of the account every test signs in as.
pub const ACCT: &str = "me@example.com";
/// That account as the sync reads it: a Google one.
pub const ACCOUNT: crate::contacts_accounts::Acct<'static> = crate::contacts_accounts::Acct {
    provider: crate::people::PROVIDER_GOOGLE,
    email: ACCT,
};

/// A throwaway encrypted store.
pub fn store() -> (tempfile::TempDir, Connection) {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("t.sqlite"), KEY).unwrap();
    (dir, conn)
}

/// A store with the account linked (Keep in sync) and nothing else.
pub fn linked_store() -> (tempfile::TempDir, Connection) {
    let (dir, conn) = store();
    crate::contacts_accounts::upsert_source(&conn, ACCT).unwrap();
    crate::contacts_accounts::set_sync_mode(
        &conn,
        ACCT,
        Some(crate::contacts_accounts::SyncMode::Live),
    )
    .unwrap();
    (dir, conn)
}

/// Put every address made of a region and a country back to how PM wrote it before countries had an
/// order of their own (the region first), as a store from then holds it: the person's row with its
/// keys, and the copy PM keeps of the contact.
pub fn as_written_before_country_order(conn: &Connection) {
    let old = |parts: &Value| {
        let part = |key: &str| parts[key].as_str().unwrap().to_string();
        format!("{}\n{}", part("region"), part("country"))
    };
    let read = |sql: &str| -> Vec<(i64, Value)> {
        let mut stmt = conn.prepare(sql).unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?)))
            .unwrap();
        rows.map(|r| r.unwrap())
            .map(|(id, text)| (id, serde_json::from_str(&text).unwrap()))
            .collect()
    };
    for (id, parts) in read("SELECT id, parts FROM person_details WHERE kind = 'address'") {
        let text = old(&parts);
        conn.execute(
            "UPDATE person_details SET value = ?2, value_key = ?3, src_key = ?3 WHERE id = ?1",
            rusqlite::params![id, text, crate::people::fold::fold_key(&text)],
        )
        .unwrap();
    }
    for (id, mut snapshot) in read("SELECT id, snapshot FROM person_sources") {
        for d in snapshot["card"]["details"].as_array_mut().unwrap() {
            if d["kind"] == "address" {
                d["value"] = json!(old(&d["parts"]));
            }
        }
        conn.execute(
            "UPDATE person_sources SET snapshot = ?2 WHERE id = ?1",
            rusqlite::params![id, snapshot.to_string()],
        )
        .unwrap();
    }
}

/// The store a scripted pass reads and writes through: one connection, an epoch a test can change,
/// and a count of the calls made (so "a store switch mid-pass" can switch after the nth).
pub struct TestStore {
    conn: Mutex<Connection>,
    epoch: AtomicU64,
    began_in: u64,
    calls: AtomicUsize,
    switch_after: Mutex<Option<usize>>,
    /// The people whose merge Undo strip is "showing now", whatever the pass's list said at its start.
    held_now: Mutex<Vec<i64>>,
    /// The deletes whose Undo is "offered now".
    undo_offered: Mutex<UndoOpen>,
}

impl TestStore {
    pub fn new(conn: Connection) -> TestStore {
        TestStore {
            conn: Mutex::new(conn),
            epoch: AtomicU64::new(1),
            began_in: 1,
            calls: AtomicUsize::new(0),
            switch_after: Mutex::new(None),
            held_now: Mutex::new(Vec::new()),
            undo_offered: Mutex::default(),
        }
    }

    /// A merge made while the pass runs: these people's Undo strips show from now on, though the
    /// pass's own list (taken before it began) doesn't name them.
    pub fn hold_now(&self, people: Vec<i64>) {
        *self.held_now.lock().unwrap() = people;
    }

    /// From now on these deletes have their Undo offered (nothing, to take the offer away).
    pub fn offer_undo(&self, open: UndoOpen) {
        *self.undo_offered.lock().unwrap() = open;
    }

    /// After `n` more calls the store "changes": every later call is refused.
    pub fn switch_after(&self, n: usize) {
        *self.switch_after.lock().unwrap() = Some(self.calls.load(Ordering::SeqCst) + n);
    }

    /// The store is the one the passes began in again (the vault was switched back).
    pub fn switch_back(&self) {
        *self.switch_after.lock().unwrap() = None;
        self.epoch.store(self.began_in, Ordering::SeqCst);
    }

    /// Look at the store directly (no epoch check), as a test's assertions do.
    pub fn read<T>(&self, f: impl FnOnce(&Connection) -> T) -> T {
        f(&self.conn.lock().unwrap())
    }
}

impl Store for TestStore {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> std::result::Result<T, Stop> {
        let n = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
        if self
            .switch_after
            .lock()
            .unwrap()
            .is_some_and(|after| n > after)
        {
            self.epoch.store(2, Ordering::SeqCst);
        }
        if self.epoch.load(Ordering::SeqCst) != self.began_in {
            return Err(Stop::StoreChanged);
        }
        f(&self.conn.lock().unwrap()).map_err(|_| Stop::Failed(super::pass::DB_FAILED))
    }

    fn held_people(&self) -> Vec<i64> {
        self.held_now.lock().unwrap().clone()
    }

    fn undo_open(&self) -> UndoOpen {
        self.undo_offered.lock().unwrap().clone()
    }
}

/// A store shared with the scripted provider, so something can happen in PM while a request is out.
impl Store for std::sync::Arc<TestStore> {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> std::result::Result<T, Stop> {
        (**self).with(f)
    }

    fn held_people(&self) -> Vec<i64> {
        (**self).held_people()
    }

    fn undo_open(&self) -> UndoOpen {
        (**self).undo_open()
    }
}

/// A Google contact: resource name `people/c<n>`, the CONTACT source's id `<n>` and etag `e<n>-<v>`.
pub fn contact(n: u32, given: &str, family: &str, email: &str) -> Value {
    json!({
        "resourceName": format!("people/c{n}"),
        "etag": format!("outer-{n}"),
        "metadata": { "sources": [{ "type": "CONTACT", "id": n.to_string(), "etag": format!("e{n}-1") }] },
        "names": [{ "givenName": given, "familyName": family }],
        "emailAddresses": [{ "value": email, "type": "home" }]
    })
}

/// The same contact at a later version: a new etag, and `edit` applied to the JSON.
pub fn changed(mut person: Value, version: u32, edit: impl FnOnce(&mut Value)) -> Value {
    let n = person["resourceName"]
        .as_str()
        .unwrap()
        .trim_start_matches("people/c")
        .to_string();
    person["metadata"]["sources"][0]["etag"] = json!(format!("e{n}-{version}"));
    edit(&mut person);
    person
}

/// A deleted entry of an incremental listing.
pub fn deleted(n: u32) -> Value {
    json!({
        "resourceName": format!("people/c{n}"),
        "metadata": { "deleted": true, "sources": [{ "type": "CONTACT", "id": n.to_string() }] }
    })
}

/// One page of a connections listing.
pub fn page(people: Vec<Value>, next_page: Option<&str>, next_sync: Option<&str>) -> Value {
    let mut body = json!({ "connections": people });
    if let Some(t) = next_page {
        body["nextPageToken"] = json!(t);
    }
    if let Some(t) = next_sync {
        body["nextSyncToken"] = json!(t);
    }
    body
}

/// A contact group page.
pub fn groups_page(groups: Vec<Value>, next_sync: Option<&str>) -> Value {
    let mut body = json!({ "contactGroups": groups });
    if let Some(t) = next_sync {
        body["nextSyncToken"] = json!(t);
    }
    body
}

/// A group the user made. Its etag follows its name, as Google's changes when the group does.
pub fn user_group(id: &str, name: &str) -> Value {
    json!({
        "resourceName": format!("contactGroups/{id}"),
        "etag": format!("ge-{id}-{name}"),
        "name": name,
        "groupType": "USER_CONTACT_GROUP"
    })
}

/// One of Google's own groups.
pub fn system_group(id: &str) -> Value {
    json!({
        "resourceName": format!("contactGroups/{id}"),
        "etag": format!("ge-{id}"),
        "name": id,
        "groupType": "SYSTEM_CONTACT_GROUP"
    })
}

/// A contact in groups.
pub fn in_groups(mut person: Value, groups: &[&str]) -> Value {
    let members: Vec<Value> = groups
        .iter()
        .map(|g| json!({ "contactGroupMembership": { "contactGroupResourceName": format!("contactGroups/{g}") } }))
        .collect();
    person["memberships"] = json!(members);
    person
}
