// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Lists and labels with changes on both sides, on a Google that remembers: its contacts and groups
//! change, its tokens expire, a deleted group takes its memberships with it, and it answers whatever
//! PM asks, in whatever order. The rules, whatever happened and wherever a pass was cut off: nothing
//! is sent that nobody asked for, and nobody loses a label nobody took off them. At the end, a random
//! story of both sides, with fixed seeds. Every person is invented.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

use super::choices;
use super::fake::error_body;
use super::outbound::{self, Waiting};
use super::pass::{sync_account, Ctl, End, Stop};
use super::test_support::{contact, linked_store, TestStore, ACCOUNT, ACCT};
use super::wire::{PeopleWire, Reply, WireError};
use crate::calendar_editing::Choice;
use crate::contacts_accounts::{self, Acct, ListsMode, SyncMode};
use crate::error::Result;
use crate::google::CONTACTS_SCOPE;
use crate::people;
use crate::people_google::classify::Verdict;
use crate::people_google::plan::{RequestPlan, Verb};

// --- a Google that remembers ---------------------------------------------------------------------------

pub(super) struct Group {
    pub(super) id: String,
    pub(super) name: String,
    etag: u64,
    pub(super) deleted: bool,
    /// When it last changed, on Google's clock.
    at: u64,
}

pub(super) struct Contact {
    pub(super) n: u32,
    pub(super) given: String,
    /// Their whole name as one text, in place of the parts.
    pub(super) shown: Option<String>,
    pub(super) notes: String,
    starred: bool,
    pub(super) groups: BTreeSet<String>,
    pub(super) uid: Option<String>,
    /// Their emails as Google holds them, whatever PM doesn't model included; `None` for the usual one.
    pub(super) mails: Option<Value>,
    /// Their links, when they have any.
    pub(super) urls: Option<Value>,
    etag: u64,
    at: u64,
}

impl Contact {
    fn json(&self) -> Value {
        let mut p = contact(
            self.n,
            &self.given,
            "Example",
            &format!("p{}@example.org", self.n),
        );
        p["metadata"]["sources"][0]["etag"] = json!(format!("e{}-{}", self.n, self.etag));
        if let Some(shown) = &self.shown {
            p["names"] = json!([{ "unstructuredName": shown }]);
        }
        if !self.notes.is_empty() {
            p["biographies"] = json!([{ "value": self.notes, "contentType": "TEXT_PLAIN" }]);
        }
        if let Some(mails) = &self.mails {
            p["emailAddresses"] = mails.clone();
        }
        if let Some(urls) = &self.urls {
            p["urls"] = urls.clone();
        }
        if let Some(uid) = &self.uid {
            p["clientData"] = json!([{ "key": "pm.uid", "value": uid }]);
        }
        let starred = self.starred.then(|| "starred".to_string());
        p["memberships"] = std::iter::once("myContacts".to_string())
            .chain(starred)
            .chain(self.groups.iter().cloned())
            .map(|g| {
                let name = format!("contactGroups/{g}");
                json!({ "contactGroupMembership": { "contactGroupResourceName": name } })
            })
            .collect();
        p
    }
}

#[derive(Default)]
pub(super) struct World {
    clock: u64,
    pub(super) groups: Vec<Group>,
    pub(super) contacts: Vec<Contact>,
    /// Tokens from before this moment have expired, the people's and the groups'.
    people_from: u64,
    groups_from: u64,
    /// Whether deleting a group changes its members' own versions.
    pub(super) delete_moves_members: bool,
    /// The network goes at this request (counted from the last [`Google::cut`]), and stays gone.
    /// `true`: the request arrived all the same and only its answer was lost.
    cut: Option<(usize, bool)>,
    asked: usize,
    /// A request whose verb and path begin so is refused with this status and reason.
    refuse: Option<(&'static str, u16, &'static str)>,
    /// Every change PM asked for, as `verb path`.
    writes: Vec<String>,
}

impl World {
    fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }

    pub(super) fn contact(&mut self, n: u32) -> &mut Contact {
        self.contacts.iter_mut().find(|c| c.n == n).unwrap()
    }

    pub(super) fn change(&mut self, n: u32, f: impl FnOnce(&mut Contact)) {
        let at = self.tick();
        let c = self.contact(n);
        f(c);
        c.etag += 1;
        c.at = at;
    }

    pub(super) fn put_group(&mut self, id: &str, name: &str) {
        let at = self.tick();
        match self.groups.iter_mut().find(|g| g.id == id) {
            Some(g) => {
                g.name = name.into();
                g.etag += 1;
                g.at = at;
            }
            None => self.groups.push(Group {
                id: id.into(),
                name: name.into(),
                etag: 1,
                deleted: false,
                at,
            }),
        }
    }

    pub(super) fn drop_group(&mut self, id: &str) {
        let at = self.tick();
        let g = self.groups.iter_mut().find(|g| g.id == id).unwrap();
        g.deleted = true;
        g.at = at;
        let moves = self.delete_moves_members;
        for c in &mut self.contacts {
            if c.groups.remove(id) && moves {
                c.etag += 1;
                c.at = at;
            }
        }
    }

    fn live(&self, id: &str) -> Option<&Group> {
        self.groups.iter().find(|g| g.id == id && !g.deleted)
    }

    fn answer(&mut self, plan: &RequestPlan) -> (u16, Value) {
        let url = reqwest::Url::parse(&plan.url).unwrap();
        let path = url.path().trim_start_matches("/v1/").to_string();
        let token = |key: &str| -> Option<u64> {
            url.query_pairs()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.trim_start_matches(char::is_alphabetic).parse().unwrap())
        };
        let verb = match plan.verb {
            Verb::Get => "GET",
            Verb::Post => "POST",
            Verb::Put => "PUT",
            Verb::Patch => "PATCH",
            Verb::Delete => "DELETE",
        };
        let line = format!("{verb} {path}");
        if verb != "GET" {
            self.writes.push(line.clone());
        }
        if let Some((start, status, reason)) = self.refuse {
            if line.starts_with(start) {
                return (status, error_body(status, "FAILED_PRECONDITION", reason));
            }
        }
        let missing = || (404, error_body(404, "NOT_FOUND", "notFound"));
        let stale = || {
            (
                400,
                error_body(400, "FAILED_PRECONDITION", "failedPrecondition"),
            )
        };
        let group_json = |g: &Group| {
            if g.deleted {
                json!({ "resourceName": format!("contactGroups/{}", g.id),
                        "metadata": { "deleted": true } })
            } else {
                json!({ "resourceName": format!("contactGroups/{}", g.id), "name": g.name,
                        "etag": format!("ge{}", g.etag), "groupType": "USER_CONTACT_GROUP" })
            }
        };
        let body = plan.body.clone().unwrap_or(Value::Null);
        match (plan.verb, path.as_str()) {
            (Verb::Get, "contactGroups") => {
                let since = token("syncToken");
                if since.is_some_and(|t| t < self.groups_from) {
                    return (410, json!({}));
                }
                let listed: Vec<Value> = self
                    .groups
                    .iter()
                    .filter(|g| since.map_or(!g.deleted, |t| g.at > t))
                    .map(group_json)
                    .collect();
                (
                    200,
                    json!({ "contactGroups": listed, "nextSyncToken": format!("gt{}", self.clock) }),
                )
            }
            (Verb::Post, "contactGroups") => {
                let name = body["contactGroup"]["name"].as_str().unwrap().to_string();
                if self.groups.iter().any(|g| !g.deleted && g.name == name) {
                    return (409, error_body(409, "ALREADY_EXISTS", "alreadyExists"));
                }
                let id = format!("m{}", self.clock);
                self.put_group(&id, &name);
                (200, group_json(self.live(&id).unwrap()))
            }
            (Verb::Put, group) => {
                let id = group.trim_start_matches("contactGroups/").to_string();
                let Some(g) = self.live(&id) else {
                    return missing();
                };
                if body["contactGroup"]["etag"] != json!(format!("ge{}", g.etag)) {
                    return stale();
                }
                let name = body["contactGroup"]["name"].as_str().unwrap().to_string();
                self.put_group(&id, &name);
                (200, group_json(self.live(&id).unwrap()))
            }
            (Verb::Delete, group) if group.starts_with("contactGroups/") => {
                let id = group.trim_start_matches("contactGroups/").to_string();
                assert!(plan.url.contains("deleteContacts=false"));
                if self.live(&id).is_none() {
                    return missing();
                }
                self.drop_group(&id);
                (200, json!({}))
            }
            (Verb::Delete, person) => {
                let n = person
                    .trim_start_matches("people/c")
                    .trim_end_matches(":deleteContact");
                let n: u32 = n.parse().expect("a contact to delete");
                self.tick();
                self.contacts.retain(|c| c.n != n);
                (200, json!({}))
            }
            (Verb::Get, "people/me/connections") => {
                let since = token("syncToken");
                if since.is_some_and(|t| t < self.people_from) {
                    return (410, json!({}));
                }
                // Two to a page, so a pass can be cut between them.
                let at = token("pageToken").unwrap_or(0) as usize;
                let listed: Vec<Value> = self
                    .contacts
                    .iter()
                    .filter(|c| since.is_none_or(|t| c.at > t))
                    .map(Contact::json)
                    .collect();
                let mut page =
                    json!({ "connections": listed.iter().skip(at).take(2).collect::<Vec<_>>() });
                if listed.len() > at + 2 {
                    page["nextPageToken"] = json!(format!("p{}", at + 2));
                } else {
                    page["nextSyncToken"] = json!(format!("s{}", self.clock));
                }
                (200, page)
            }
            (Verb::Post, "people:createContact") => {
                let at = self.tick();
                let n = 100 + at as u32;
                let made = Contact {
                    n,
                    given: body["names"][0]["givenName"].as_str().unwrap().into(),
                    shown: None,
                    notes: body["biographies"][0]["value"]
                        .as_str()
                        .unwrap_or("")
                        .into(),
                    starred: false,
                    groups: BTreeSet::new(),
                    uid: body["clientData"][0]["value"].as_str().map(str::to_string),
                    mails: body.get("emailAddresses").cloned(),
                    urls: body.get("urls").cloned(),
                    etag: 1,
                    at,
                };
                self.contacts.push(made);
                if !self.write_members(n, &body) {
                    self.contacts.pop();
                    return (400, error_body(400, "INVALID_ARGUMENT", "badRequest"));
                }
                (200, self.contact(n).json())
            }
            (_, person) => {
                let name = person.trim_start_matches("people/c");
                let n: u32 = name
                    .trim_end_matches(":updateContact")
                    .parse()
                    .expect("a request for one contact");
                if !self.contacts.iter().any(|c| c.n == n) {
                    return missing();
                }
                if plan.verb == Verb::Patch {
                    let etag = format!("e{n}-{}", self.contact(n).etag);
                    if body["metadata"]["sources"][0]["etag"] != json!(etag) {
                        return stale();
                    }
                    if body.get("memberships").is_some() && !self.write_members(n, &body) {
                        return (400, error_body(400, "INVALID_ARGUMENT", "badRequest"));
                    }
                    self.change(n, |c| {
                        if let Some(notes) = body.get("biographies") {
                            c.notes = notes[0]["value"].as_str().unwrap_or("").into();
                        }
                        if let Some(mails) = body.get("emailAddresses") {
                            c.mails = Some(mails.clone());
                        }
                        if let Some(urls) = body.get("urls") {
                            c.urls = Some(urls.clone());
                        }
                        if let Some(names) = body.get("names") {
                            let text = |key: &str| names[0][key].as_str().map(str::to_string);
                            c.shown = text("unstructuredName");
                            c.given = text("givenName").unwrap_or_default();
                        }
                    });
                }
                (200, self.contact(n).json())
            }
        }
    }

    /// The memberships of a body, whole, as Google takes them. `false`: one names no group.
    fn write_members(&mut self, n: u32, body: &Value) -> bool {
        let named: Vec<String> = body["memberships"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|m| m.pointer("/contactGroupMembership/contactGroupResourceName"))
            .map(|g| g.as_str().unwrap().trim_start_matches("contactGroups/"))
            .map(str::to_string)
            .collect();
        assert!(named.contains(&"myContacts".to_string()));
        let user: BTreeSet<String> = named
            .iter()
            .filter(|g| *g != "myContacts" && *g != "starred")
            .cloned()
            .collect();
        if user.iter().any(|g| self.live(g).is_none()) {
            return false;
        }
        let c = self.contact(n);
        c.starred = named.contains(&"starred".to_string());
        c.groups = user;
        true
    }
}

#[derive(Default)]
pub(super) struct Google(Mutex<World>);

impl Google {
    pub(super) fn with<T>(&self, f: impl FnOnce(&mut World) -> T) -> T {
        f(&mut self.0.lock().unwrap())
    }

    /// The wire to it, for a pass with nothing happening meanwhile.
    pub(super) fn wire(&self) -> Wire<'_> {
        self.wire_at(None)
    }

    /// The same, with something happening as the nth request is answered.
    pub(super) fn wire_at<'a>(&'a self, at: Option<(usize, &'a (dyn Fn() + Sync))>) -> Wire<'a> {
        Wire {
            google: self,
            at,
            asked: AtomicUsize::new(0),
        }
    }

    /// The network goes at the `n`th request from now (see [`World::cut`]); `None` brings it back.
    pub(super) fn cut(&self, at: Option<(usize, bool)>) {
        self.with(|w| {
            w.asked = 0;
            w.cut = at;
        });
    }

    pub(super) fn person(&self, n: u32, given: &str, groups: &[&str]) {
        self.with(|w| {
            let at = w.tick();
            w.contacts.push(Contact {
                n,
                given: given.into(),
                shown: None,
                notes: String::new(),
                starred: false,
                groups: groups.iter().map(|g| g.to_string()).collect(),
                uid: None,
                mails: None,
                urls: None,
                etag: 1,
                at,
            });
        });
    }

    pub(super) fn flip(&self, n: u32, group: &str) {
        self.with(|w| {
            w.change(n, |c| {
                if !c.groups.remove(group) {
                    c.groups.insert(group.into());
                }
            })
        });
    }

    /// Who is in the group named so, by number; `None` when there is no such group.
    pub(super) fn members(&self, name: &str) -> Option<Vec<u32>> {
        self.with(|w| {
            let id = w.groups.iter().find(|g| !g.deleted && g.name == name)?;
            let id = id.id.clone();
            let members = w.contacts.iter().filter(|c| c.groups.contains(&id));
            Some(members.map(|c| c.n).collect())
        })
    }

    fn expire(&self, people: bool, groups: bool) {
        self.with(|w| {
            let now = w.tick();
            if people {
                w.people_from = now;
            }
            if groups {
                w.groups_from = now;
            }
        });
    }

    /// The changes PM asked for since the last look.
    pub(super) fn writes(&self) -> Vec<String> {
        self.with(|w| std::mem::take(&mut w.writes))
    }
}

/// The wire to that Google. `at` runs something just before the nth request is answered, as when the
/// user acts while a pass is running.
pub(super) struct Wire<'a> {
    google: &'a Google,
    at: Option<(usize, &'a (dyn Fn() + Sync))>,
    asked: AtomicUsize,
}

impl PeopleWire for Wire<'_> {
    fn send(
        &self,
        plan: &RequestPlan,
    ) -> impl std::future::Future<Output = std::result::Result<Reply, WireError>> + Send {
        let i = self.asked.fetch_add(1, Ordering::SeqCst);
        if let Some((n, act)) = self.at {
            if n == i {
                act();
            }
        }
        std::future::ready(self.google.with(|w| {
            let nth = w.asked;
            w.asked += 1;
            match w.cut {
                Some((at, arrives)) if nth >= at => {
                    if nth == at && arrives {
                        w.answer(plan);
                        Err(WireError::Lost)
                    } else {
                        Err(WireError::Offline)
                    }
                }
                _ => {
                    let (status, body) = w.answer(plan);
                    let mut reply = Reply::new(plan.method, status, body.to_string());
                    if reply.verdict != Verdict::Ok {
                        reply.body = String::new();
                    }
                    Ok(reply)
                }
            }
        }))
    }
}

// --- PM's side -----------------------------------------------------------------------------------------

struct Env {
    _dir: tempfile::TempDir,
    store: TestStore,
    google: Google,
    /// How many minutes from now its passes run.
    later: AtomicUsize,
}

/// An account in sync, sending unless `sending` is false, with nothing in it.
fn empty_env(sending: bool) -> Env {
    let (dir, conn) = linked_store();
    if sending {
        contacts_accounts::set_writing_choice(&conn, ACCT, Some(Choice::On)).unwrap();
        contacts_accounts::mark_write_granted(&conn, ACCT).unwrap();
    }
    Env {
        _dir: dir,
        store: TestStore::new(conn),
        google: Google::default(),
        later: AtomicUsize::new(0),
    }
}

/// Alex and Bo in Family, Cy in Work, all read into PM.
async fn env(sending: bool) -> Env {
    let env = empty_env(sending);
    env.google.with(|w| {
        w.put_group("f", "Family");
        w.put_group("w", "Work");
    });
    env.google.person(1, "Alex", &["f"]);
    env.google.person(2, "Bo", &["f"]);
    env.google.person(3, "Cy", &["w"]);
    env.quiet().await;
    assert_eq!(env.google.writes(), [""; 0], "a first read sends nothing");
    env
}

fn ctl(force_full: bool) -> Ctl {
    Ctl {
        now: Utc::now(),
        force_full,
        full_blocked: false,
        scope: Some(CONTACTS_SCOPE.to_string()),
        held: Vec::new(),
    }
}

impl Env {
    fn run<T>(&self, f: impl FnOnce(&Connection) -> T) -> T {
        self.store.read(f)
    }

    fn tx<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> T {
        self.run(|c| {
            let tx = c.unchecked_transaction().unwrap();
            let out = f(&tx).unwrap();
            tx.commit().unwrap();
            out
        })
    }

    async fn pass(&self) -> End {
        self.pass_with(false, None).await
    }

    async fn pass_with(&self, full: bool, at: Option<(usize, &(dyn Fn() + Sync))>) -> End {
        let wire = self.google.wire_at(at);
        let mut ctl = ctl(full);
        ctl.now += chrono::Duration::minutes(self.later.load(Ordering::SeqCst) as i64);
        sync_account(&self.store, &wire, ACCOUNT, &ctl).await
    }

    /// Passes until one has nothing left to do.
    async fn quiet(&self) {
        for _ in 0..8 {
            let end = self.pass().await;
            assert_eq!(end.stop, None);
            let owes =
                self.run(|c| outbound::has_work(c, ACCOUNT, Some(CONTACTS_SCOPE), &[]).unwrap());
            if !end.report.changed && !owes {
                return;
            }
        }
        panic!("the two sides never settled");
    }

    fn lists(&self, mode: ListsMode) {
        self.lists_holding(mode, false);
    }

    fn lists_holding(&self, mode: ListsMode, hold_sending: bool) {
        self.tx(|c| choices::set_lists(c, ACCOUNT, mode, hold_sending));
    }

    fn pause(&self, paused: bool) {
        self.tx(|c| choices::set_paused(c, ACCOUNT, paused, false));
    }

    fn sending(&self, choice: Option<Choice>) {
        self.run(|c| contacts_accounts::set_writing_choice(c, ACCT, choice).unwrap());
    }

    /// Remove… with the links kept (or a switch to Copy once), as the command settles the store.
    fn sign_out(&self, leave: Option<SyncMode>) {
        self.run(|c| {
            contacts_accounts::remove_source(c, ACCT).unwrap();
            contacts_accounts::settle_after_sign_out(c, ACCT, leave).unwrap();
        });
    }

    /// Link the account (again), as the command records it.
    fn link(&self, mode: SyncMode) {
        self.run(|c| {
            contacts_accounts::upsert_source(c, ACCT).unwrap();
            contacts_accounts::set_sync_mode(c, ACCT, Some(mode)).unwrap();
            contacts_accounts::set_writing_choice(c, ACCT, None).unwrap();
        });
    }

    fn waiting(&self) -> Waiting {
        self.run(|c| outbound::waiting_counts(c, ACCOUNT).unwrap())
    }

    fn waiting_if_kept(&self) -> Waiting {
        self.run(|c| choices::waiting_if_kept(c, ACCOUNT).unwrap())
    }

    fn person(&self, n: u32) -> i64 {
        self.run(|c| {
            c.query_row(
                "SELECT person_id FROM person_sources WHERE external_id = ?1",
                params![format!("people/c{n}")],
                |r| r.get(0),
            )
            .unwrap()
        })
    }

    fn label(&self, name: &str) -> Option<i64> {
        self.run(|c| super::groups::label_by_key(c, &people::fold::fold_key(name)).unwrap())
    }

    /// The id of the group called so at Google.
    fn group(&self, name: &str) -> String {
        self.google.with(|w| {
            let mut live = w.groups.iter().filter(|g| !g.deleted);
            live.find(|g| g.name == name).unwrap().id.clone()
        })
    }

    /// The people who carry a label, by their contact's number; `None` when PM has no such label.
    fn carriers(&self, name: &str) -> Option<Vec<u32>> {
        let id = self.label(name)?;
        Some(self.run(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT DISTINCT s.external_id FROM person_labels pl \
                       JOIN person_sources s ON s.person_id = pl.person_id \
                      WHERE pl.label_id = ?1 ORDER BY s.external_id",
                )
                .unwrap();
            let rows = stmt.query_map(params![id], |r| r.get::<_, String>(0));
            rows.unwrap()
                .map(|r| r.unwrap().trim_start_matches("people/c").parse().unwrap())
                .collect()
        }))
    }

    fn put_on(&self, n: u32, name: &str) {
        let (id, label) = (self.person(n), self.label(name).unwrap());
        self.run(|c| people::label_people(c, &[id], label).unwrap());
    }

    fn take_off(&self, n: u32, name: &str) {
        let (id, label) = (self.person(n), self.label(name).unwrap());
        self.run(|c| people::unlabel_people(c, &[id], label).unwrap());
    }

    fn delete_label(&self, name: &str) {
        let label = self.label(name).unwrap();
        self.run(|c| people::delete_label(c, label).unwrap());
    }

    fn rename_label(&self, name: &str, to: &str) {
        let label = self.label(name).unwrap();
        self.run(|c| people::rename_label(c, label, to).unwrap());
    }

    fn star(&self, n: u32, on: bool) {
        let id = self.person(n);
        self.run(|c| people::star_people(c, &[id], on).unwrap());
    }

    fn marked(&self) -> i64 {
        self.run(|c| {
            c.query_row(
                "SELECT COUNT(*) FROM person_sources WHERE dirty_at IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .unwrap()
        })
    }
}

fn ones(changes: usize) -> Waiting {
    Waiting {
        changes,
        ..Waiting::default()
    }
}

// --- a label deleted in PM -------------------------------------------------------------------------------

/// A label deleted while its account's lists are left alone comes back with everyone in it when they
/// are kept in sync again (or copied again), and nobody is taken out of the group at Google.
#[tokio::test]
async fn a_label_deleted_while_lists_are_left_alone_comes_back_with_its_people() {
    for sending in [true, false] {
        for back in [ListsMode::Keep, ListsMode::Once] {
            let env = env(sending).await;
            env.lists(if back == ListsMode::Keep {
                ListsMode::Off
            } else {
                ListsMode::Once
            });
            assert_eq!(env.pass().await.stop, None);
            env.delete_label("Family");
            // An edit of Alex's own goes out meanwhile, where PM sends.
            env.star(1, true);
            assert_eq!(env.pass().await.stop, None);
            env.lists(back);
            env.quiet().await;
            assert_eq!(env.carriers("Family"), Some(vec![1, 2]));
            assert_eq!(env.google.members("Family"), Some(vec![1, 2]));
            assert_eq!(env.google.with(|w| w.contact(1).starred), sending);
            assert_eq!(env.marked(), i64::from(!sending), "only the star waits");
        }
    }
}

/// Deleted under Keep, and the lists left alone before the delete could be sent: the user is asked on
/// the way back, and gets what they answer. "Send them now" deletes the group; "Not now" brings the
/// label back with everyone in it. Never a group emptied one by one.
#[tokio::test]
async fn a_label_delete_still_owed_when_lists_were_left_alone_is_asked_about() {
    for hold in [false, true] {
        let env = env(true).await;
        env.delete_label("Family");
        env.lists(ListsMode::Off);
        assert_eq!(env.pass().await.stop, None);
        assert_eq!(env.google.writes(), [""; 0]);
        assert_eq!(env.waiting_if_kept().labels_deleted, 1);
        env.lists_holding(ListsMode::Keep, hold);
        env.quiet().await;
        if hold {
            assert_eq!(env.google.writes(), [""; 0]);
            assert_eq!(env.carriers("Family"), Some(vec![1, 2]));
            env.sending(Some(Choice::On));
            env.quiet().await;
            assert_eq!(env.google.members("Family"), Some(vec![1, 2]));
        } else {
            assert_eq!(env.google.writes(), ["DELETE contactGroups/f"]);
            assert_eq!(env.carriers("Family"), None);
        }
    }
}

/// Deleted under Keep, and the lists copied once before the delete could be sent: only Keep sends it, so
/// the list is there to copy and comes in with everyone, and nothing is written at Google.
#[tokio::test]
async fn a_label_delete_still_owed_when_the_lists_are_copied_once_leaves_no_list_out() {
    let env = env(true).await;
    env.delete_label("Family");
    env.lists(ListsMode::Once);
    env.quiet().await;
    assert_eq!(env.carriers("Family"), Some(vec![1, 2]));
    assert_eq!(env.google.members("Family"), Some(vec![1, 2]));
    assert_eq!(env.google.writes(), [""; 0]);
}

/// The same after a pause longer than the groups' token lasts: the delete goes before the groups are
/// read again, so the group still standing is not read back as a label.
#[tokio::test]
async fn a_label_deleted_while_paused_is_deleted_at_google_however_long_the_pause() {
    let env = env(true).await;
    env.pause(true);
    env.delete_label("Family");
    env.google.expire(true, true);
    assert_eq!(env.waiting().labels_deleted, 1);
    env.pause(false);
    env.quiet().await;
    assert_eq!(env.google.members("Family"), None);
    assert_eq!(env.carriers("Family"), None);
    assert_eq!(env.google.writes(), ["DELETE contactGroups/f"]);
}

/// A label deleted with sending off comes back at the next full reading of the groups, with everyone in
/// it, though none of them changed at Google.
#[tokio::test]
async fn a_label_that_comes_back_brings_everyone_who_is_in_it() {
    let env = env(false).await;
    env.delete_label("Family");
    assert_eq!(env.pass().await.stop, None);
    assert_eq!(env.carriers("Family"), None);
    env.google.expire(false, true);
    env.quiet().await;
    assert_eq!(env.carriers("Family"), Some(vec![1, 2]));
    env.star(1, true);
    env.sending(Some(Choice::On));
    env.quiet().await;
    assert_eq!(env.google.members("Family"), Some(vec![1, 2]));
}

/// Deleted and made again under the same name before the delete was sent: the old group goes, and the
/// label is a new one, on whoever was put on it since.
#[tokio::test]
async fn a_label_deleted_and_made_again_is_a_new_label() {
    let env = env(true).await;
    env.delete_label("Family");
    env.run(|c| people::create_label(c, "Family").unwrap());
    env.put_on(1, "Family");
    env.put_on(3, "Family");
    env.quiet().await;
    assert_eq!(env.carriers("Family"), Some(vec![1, 3]));
    assert_eq!(env.google.members("Family"), Some(vec![1, 3]));
    assert!(env.google.with(|w| w.live("f").is_none()));
}

/// The group went at Google too, before PM's delete reached it: as good as deleted.
#[tokio::test]
async fn a_group_delete_finds_the_group_already_gone() {
    let env = env(true).await;
    env.delete_label("Family");
    env.google.with(|w| w.drop_group("f"));
    env.star(1, true);
    env.quiet().await;
    assert_eq!(env.carriers("Family"), None);
    assert_eq!(env.waiting(), Waiting::default());
    assert!(env.run(|c| super::status::changes(c, None).unwrap().is_empty()));
}

/// Google refuses the delete (it changed the group a moment ago): the label the user deleted doesn't
/// come back meanwhile, whatever the groups' listing says, and the delete goes at the next pass.
#[tokio::test]
async fn a_group_delete_google_refuses_stays_owed_and_the_label_stays_deleted() {
    let env = env(true).await;
    env.delete_label("Family");
    env.google.with(|w| {
        w.put_group("f", "Relatives");
        w.refuse = Some(("DELETE contactGroups/f", 400, "failedPrecondition"));
    });
    env.google.expire(true, true);
    let end = env.pass().await;
    assert_eq!((end.stop, end.report.send_failed), (None, 1));
    assert_eq!(env.waiting().labels_deleted, 1);
    assert_eq!(env.carriers("Family"), None);
    assert_eq!(env.carriers("Relatives"), None);
    env.google.with(|w| w.refuse = None);
    env.quiet().await;
    assert_eq!(env.google.members("Relatives"), None);
    assert_eq!(env.waiting(), Waiting::default());
}

/// One of the groups below a label renamed in PM is one Google won't let PM rename. The label has its new name in
/// PM all the same, and keeps it when that group is listed again; the others go, and that one once it can.
#[tokio::test]
async fn a_group_google_will_not_rename_holds_up_no_other() {
    let env = env(true).await;
    env.google.with(|w| {
        w.put_group("t", "Family/Tea");
        w.put_group("g", "Family/Tea/Green");
    });
    env.google.flip(1, "t");
    env.quiet().await;
    env.google
        .with(|w| w.refuse = Some(("PUT contactGroups/t", 400, "failedPrecondition")));
    env.rename_label("Family", "Kin");
    for _ in 0..2 {
        assert_eq!(env.pass().await.stop, None);
        // Listed again, at another version.
        env.google.with(|w| w.put_group("t", "Family/Tea"));
        env.google.expire(true, true);
    }
    for name in ["Kin", "Kin/Tea", "Kin/Tea/Green"] {
        assert!(env.label(name).is_some(), "{name}");
    }
    assert_eq!(env.google.members("Kin/Tea/Green"), Some(vec![]));
    assert_eq!(env.google.members("Family/Tea"), Some(vec![1]));
    assert_eq!(env.waiting().labels_renamed, 1);
    env.google.with(|w| w.refuse = None);
    env.quiet().await;
    assert_eq!(env.google.members("Kin/Tea"), Some(vec![1]));
    assert_eq!(env.waiting(), Waiting::default());
}

/// A label deleted, and someone who was on it deleted from Google too, before either is sent. The group
/// goes with its members' versions, so the contact goes first: what PM itself moved is no change to
/// ask the user about.
#[tokio::test]
async fn someone_deleted_with_their_label_goes_without_a_question() {
    let env = env(true).await;
    env.google.with(|w| w.delete_moves_members = true);
    let alex = env.person(1);
    let source = env.run(|c| {
        let sql = "SELECT id FROM person_sources WHERE external_id = 'people/c1'";
        c.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap()
    });
    env.delete_label("Family");
    env.run(|c| people::trash_people(c, &[alex], &[source]).unwrap());
    assert_eq!(env.pass().await.stop, None);
    let gone = ["DELETE people/c1:deleteContact", "DELETE contactGroups/f"];
    assert_eq!(env.google.writes(), gone);
    assert!(env.run(|c| super::status::changes(c, None).unwrap().is_empty()));
    env.quiet().await;
}

// --- a list deleted at Google -----------------------------------------------------------------------------

/// Google deleting a list never takes its label off anyone, whatever else PM had to send for them:
/// with no pause, no lists change and nothing expired.
#[tokio::test]
async fn a_list_deleted_at_google_leaves_the_label_on_people_with_changes_waiting() {
    for moves in [true, false] {
        let env = env(true).await;
        env.google.with(|w| {
            w.delete_moves_members = moves;
            w.drop_group("f");
        });
        env.star(1, true);
        env.quiet().await;
        assert_eq!(env.carriers("Family"), Some(vec![1, 2]));
        assert!(env.google.with(|w| w.contact(1).starred));
        assert_eq!(
            env.run(|c| super::status::changes(c, None).unwrap().len()),
            1,
            "the user is asked about the label"
        );
    }
}

/// Google deletes a list and makes another of the same name, with only Alex in it, before the user has
/// answered: the label takes the new list, and Bo, who had it from the old one, keeps it.
#[tokio::test]
async fn a_new_list_with_a_deleted_lists_name_takes_the_label_from_nobody() {
    let env = env(true).await;
    env.google.with(|w| w.drop_group("f"));
    env.quiet().await;
    env.google.with(|w| w.put_group("f2", "Family"));
    env.google.flip(1, "f2");
    env.quiet().await;
    assert_eq!(env.carriers("Family"), Some(vec![1, 2]));
    assert_eq!(env.google.writes(), [""; 0], "nobody asked for anything");
    env.star(2, true);
    env.quiet().await;
    assert_eq!(env.carriers("Family"), Some(vec![1, 2]));
}

/// Wherever a pass is cut off, before a request or after Google took it, and whether the network went
/// or the vault was switched, the next passes finish it: PM's delete is made, Google's is asked about,
/// what waited is sent once, and no label is lost.
#[tokio::test]
async fn a_pass_cut_off_between_any_two_steps_is_finished_by_the_next() {
    for how in 0..3 {
        for at in 0.. {
            let env = env(true).await;
            env.google.with(|w| w.put_group("c", "Climbing"));
            env.google.flip(3, "c");
            env.quiet().await;
            env.delete_label("Work");
            env.google.with(|w| w.drop_group("f"));
            env.rename_label("Climbing", "Bouldering");
            env.star(1, true);
            env.take_off(3, "Bouldering");
            env.put_on(2, "Bouldering");
            env.google.writes();
            match how {
                0 => env.google.cut(Some((at, false))),
                1 => env.google.cut(Some((at, true))),
                _ => env.store.switch_after(at),
            }
            let end = env.pass().await;
            env.google.cut(None);
            env.store.switch_back();
            env.quiet().await;
            assert_eq!(env.carriers("Family"), Some(vec![1, 2]), "{how} at {at}");
            assert_eq!(env.google.members("Work"), None, "{how} at {at}");
            assert_eq!(env.carriers("Work"), None, "{how} at {at}");
            assert_eq!(env.google.members("Bouldering"), Some(vec![2]));
            assert_eq!(env.carriers("Bouldering"), Some(vec![2]));
            assert!(env.google.with(|w| w.contact(1).starred));
            if end.stop.is_none() {
                assert!(at > 6, "the pass was cut off at each of its steps");
                break;
            }
        }
    }
}

// --- the Lists choice ---------------------------------------------------------------------------------------

/// Whatever makes an account read its lists again, what moved while they were left alone is found: here
/// Remove… with the links kept and a new sign-in, which starts on Keep, and a switch to Copy once.
#[tokio::test]
async fn what_moved_while_lists_were_left_alone_is_found_whatever_starts_reading_them_again() {
    // Off, Alex moved from Family to Work, a pass; then Remove… and link again.
    let env = env(true).await;
    env.lists(ListsMode::Off);
    env.google.flip(1, "f");
    env.google.flip(1, "w");
    assert_eq!(env.pass().await.stop, None);
    env.put_on(3, "Family");
    env.star(3, true);
    assert_eq!(env.pass().await.stop, None);
    assert_eq!(env.carriers("Family"), Some(vec![1, 2, 3]));
    assert_eq!(env.marked(), 0, "sent, without the label");
    env.sign_out(None);
    assert_eq!(env.marked(), 1, "Cy's label is owed again");
    env.link(SyncMode::Live);
    env.quiet().await;
    assert_eq!(env.carriers("Family"), Some(vec![2, 3]));
    assert_eq!(env.carriers("Work"), Some(vec![1, 3]));
    // Turning sending on asks about Cy's label, and sends it.
    assert_eq!(env.waiting(), ones(1));
    env.sending(Some(Choice::On));
    env.quiet().await;
    assert_eq!(env.google.members("Family"), Some(vec![2, 3]));
    assert_eq!(env.google.members("Work"), Some(vec![1, 3]));

    // The lists copied once, Alex moved, a pass; then the contacts are copied once.
    let env = self::env(true).await;
    env.lists(ListsMode::Once);
    assert_eq!(env.pass().await.stop, None);
    env.google.flip(1, "f");
    env.google.flip(1, "w");
    assert_eq!(env.pass().await.stop, None);
    assert_eq!(env.carriers("Family"), Some(vec![1, 2]), "left alone");
    env.sign_out(Some(SyncMode::Once));
    env.link(SyncMode::Once);
    let end = env.pass_with(true, None).await;
    assert!(end.stop.is_none() && end.report.full);
    assert_eq!(env.carriers("Family"), Some(vec![2]));
    assert_eq!(env.carriers("Work"), Some(vec![1, 3]));
}

/// Keep chosen while a pass is running, before any of its requests: the pass stops, nothing is lost,
/// and the next one reads everything again.
#[tokio::test]
async fn keep_chosen_at_any_moment_of_a_pass_reads_everything_again() {
    for at in 0.. {
        let env = env(true).await;
        env.lists(ListsMode::Off);
        // Alex leaves Family at Google, and Work, which Cy is in, goes altogether.
        env.google.flip(1, "f");
        env.google.with(|w| w.drop_group("w"));
        assert_eq!(env.pass().await.stop, None);
        // The running pass has two stars, a new person and a change of Google's to deal with. (Merged
        // with the lists kept but not yet read, Cy would lose Work.)
        env.star(1, true);
        env.star(3, true);
        let dee = env.run(|c| {
            let draft = people::PersonDraft {
                given_name: "Dee".into(),
                family_name: "Example".into(),
                ..Default::default()
            };
            let id = people::create_person(c, &draft).unwrap();
            let family = super::groups::label_by_key(c, "family").unwrap().unwrap();
            people::label_people(c, &[id], family).unwrap();
            id
        });
        env.tx(|c| super::answers::add_people(c, &[dee], ACCOUNT));
        env.google
            .with(|w| w.change(2, |c| c.given = "Beau".into()));
        let ran = std::sync::atomic::AtomicBool::new(false);
        let act = || {
            ran.store(true, Ordering::SeqCst);
            env.lists(ListsMode::Keep);
        };
        let end = env.pass_with(false, Some((at, &act))).await;
        if !ran.load(Ordering::SeqCst) {
            assert!(at > 4, "Keep was chosen before each of the requests");
            break;
        }
        assert_eq!(end.stop, Some(Stop::Stopped), "at {at}");
        env.quiet().await;
        let dee = env.google.with(|w| {
            let mut made = w.contacts.iter().filter(|c| c.given == "Dee");
            let n = made.next().expect("Dee is at Google").n;
            assert!(made.next().is_none(), "once");
            n
        });
        for sides in [env.carriers("Family"), env.google.members("Family")] {
            let mut family = sides.unwrap();
            family.sort_unstable();
            assert_eq!(family, [2, dee], "at {at}");
        }
        assert_eq!(env.carriers("Work"), Some(vec![3]), "at {at}");
        assert_eq!(env.google.members("Work"), None, "at {at}");
        assert!(env
            .google
            .with(|w| w.contact(1).starred && w.contact(3).starred));
    }
}

/// Copying the lists once is finished by the first pass that lists everything after it was asked for,
/// wherever an earlier one was cut off: it can't go on reading them for days.
#[tokio::test]
async fn copying_the_lists_once_ends_with_the_next_whole_pass() {
    for after in 0.. {
        let env = env(false).await;
        env.lists(ListsMode::Once);
        env.store.switch_after(after);
        let end = env.pass().await;
        env.store.switch_back();
        let done = end.stop.is_none();
        if !done {
            assert_eq!(env.pass().await.stop, None);
        }
        let lists = env.run(|c| contacts_accounts::lists_for(c, ACCOUNT).unwrap());
        assert!(lists.copied.is_some(), "cut off after {after} calls");
        env.google.flip(1, "f");
        env.quiet().await;
        assert_eq!(env.carriers("Family"), Some(vec![1, 2]), "left alone now");
        if done {
            assert!(after > 3, "the pass was cut off at each of its calls");
            break;
        }
    }
}

// --- the question before Keep -------------------------------------------------------------------------------

/// What is asked before Keep is chosen counts what Keep would send and nothing else: the people whose
/// labels changed, the labels renamed; not a label kept in PM only, nor someone whose label never left.
#[tokio::test]
async fn the_question_before_keep_counts_what_would_be_sent() {
    let env = env(true).await;
    // Google deletes Work; the user keeps it in PM only. Everyone gets it, and it is still PM's own.
    env.google.with(|w| w.drop_group("w"));
    env.quiet().await;
    let work = env.label("Work").unwrap();
    env.tx(|c| {
        super::answers::answer_label_deleted(
            c,
            ACCOUNT,
            work,
            super::answers::LabelDeletedAnswer::KeepInPmOnly,
        )
    });
    env.put_on(1, "Work");
    env.put_on(2, "Work");
    env.quiet().await;
    env.lists(ListsMode::Off);
    env.quiet().await;
    assert_eq!(env.waiting_if_kept(), Waiting::default());

    // Cy into Family, Bo out of it, and a new label on Alex: three people. Family is renamed too.
    env.put_on(3, "Family");
    env.take_off(2, "Family");
    env.run(|c| people::create_label(c, "Chess").unwrap());
    env.put_on(1, "Chess");
    env.rename_label("Family", "Relatives");
    env.star(1, true);
    env.quiet().await;
    assert_eq!(env.waiting(), Waiting::default(), "the star went out");
    let asked = env.waiting_if_kept();
    assert_eq!(
        asked,
        Waiting {
            changes: 3,
            labels_renamed: 1,
            ..Waiting::default()
        }
    );
    assert_eq!(env.google.members("Family"), Some(vec![1, 2]));

    // "Not now": sending is Paused, a pass sends nothing, and the same is asked at the switch.
    env.google.writes();
    env.lists_holding(ListsMode::Keep, true);
    assert_eq!(env.waiting(), asked);
    env.quiet().await;
    assert_eq!(env.google.writes(), [""; 0]);
    assert_eq!(env.waiting(), asked);
    env.sending(Some(Choice::On));
    env.quiet().await;
    let mut writes = env.google.writes();
    writes.sort();
    assert_eq!(
        writes,
        [
            "PATCH people/c1:updateContact",
            "PATCH people/c2:updateContact",
            "PATCH people/c3:updateContact",
            "POST contactGroups",
            "PUT contactGroups/f",
        ]
    );
    assert_eq!(env.google.members("Relatives"), Some(vec![1, 3]));
    assert_eq!(env.google.members("Chess"), Some(vec![1]));
}

/// A rename in PM and a removal at Google meet: the group takes PM's name, and the person Google took
/// off it stays off. (The agreed copy follows the new name, or PM would put them back.)
#[tokio::test]
async fn a_rename_in_pm_and_a_removal_at_google_both_stand() {
    let env = env(true).await;
    env.rename_label("Family", "Relatives");
    env.google.flip(2, "f");
    env.star(2, true);
    env.quiet().await;
    assert_eq!(env.carriers("Relatives"), Some(vec![1]));
    assert_eq!(env.google.members("Relatives"), Some(vec![1]));
}

// --- what the user does while a write is out ---------------------------------------------------------------

impl Env {
    /// Save someone the way the page does.
    fn save(&self, id: i64, f: impl FnOnce(&mut people::PersonDraft)) {
        self.run(|c| {
            let p = people::get_person(c, id).unwrap();
            let mut draft = super::write_tests::draft_of(&p);
            f(&mut draft);
            people::update_person(c, id, &draft, &p.updated_at).unwrap();
        });
    }

    fn new_person(&self, given: &str, mail: &str) -> i64 {
        self.run(|c| {
            let draft = people::PersonDraft {
                given_name: given.into(),
                family_name: "Example".into(),
                details: vec![people::DetailDraft {
                    kind: "email".into(),
                    value: mail.into(),
                    ..Default::default()
                }],
                ..Default::default()
            };
            people::create_person(c, &draft).unwrap()
        })
    }

    fn merge(&self, into: i64, from: i64) {
        self.run(|c| {
            let choices = people::merge::MergeChoices {
                name: Some(people::merge::Side::Survivor),
                ..Default::default()
            };
            people::merge::merge_people(c, into, from, &choices).unwrap();
        });
    }

    fn count(&self, sql: &str) -> i64 {
        self.run(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }
}

/// An email edited again while its first edit, or the create it goes with, is on its way is that email
/// still, and keeps what Google holds of it that PM has no word for.
#[tokio::test]
async fn an_email_edited_again_while_a_write_is_out_is_the_same_email() {
    let odd = |mail: &str| json!([{ "value": mail, "type": "home", "displayName": "At home" }]);
    let env = env(true).await;
    let alex = env.person(1);
    env.google
        .with(|w| w.change(1, |c| c.mails = Some(odd("a@example.org"))));
    env.quiet().await;
    let mail = |id: i64, to: &str| {
        env.save(id, |d| {
            let mail = d.details.iter_mut().find(|d| d.kind == "email");
            mail.unwrap().value = to.into();
        });
    };
    mail(alex, "b@example.org");
    // The groups, the contact read, and the change: as that is answered.
    let act = || mail(alex, "c@example.org");
    env.pass_with(false, Some((2, &act))).await;
    assert_eq!(env.google.writes().len(), 1);
    env.quiet().await;
    let there = env.google.with(|w| w.contact(1).mails.clone());
    assert_eq!(there, Some(odd("c@example.org")));

    let dee = env.new_person("Dee", "d@example.org");
    env.tx(|c| super::answers::add_people(c, &[dee], ACCOUNT));
    let act = || mail(dee, "e@example.org");
    env.pass_with(false, Some((1, &act))).await;
    // Google adds something of its own to the email it was made with.
    let n = env.google.with(|w| {
        let n = w.contacts.iter().find(|c| c.given == "Dee").unwrap().n;
        assert!(w.contact(n).mails.as_ref().unwrap()[0]["value"] == json!("d@example.org"));
        w.change(n, |c| c.mails = Some(odd("d@example.org")));
        n
    });
    env.quiet().await;
    let there = env.google.with(|w| w.contact(n).mails.clone());
    let there = there.unwrap();
    assert_eq!(there.as_array().unwrap().len(), 1);
    assert_eq!(
        (&there[0]["value"], &there[0]["displayName"]),
        (&json!("e@example.org"), &json!("At home"))
    );
}

/// Someone whose create Google never answered, or is still to answer, is merged into someone else: they
/// are one person in PM however it came out, with the contact Google made, and never a second one.
#[tokio::test]
async fn merging_someone_on_their_way_to_google_doubles_nobody() {
    #[derive(Debug, PartialEq)]
    enum How {
        /// The answer is lost, and the merge comes after.
        Lost,
        /// The merge comes while the request is out, and the answer arrives.
        Meanwhile,
        /// The same, and Google turns the request away.
        Refused,
    }
    for (how, has_one) in [
        (How::Lost, true),
        (How::Lost, false),
        (How::Meanwhile, true),
        (How::Meanwhile, false),
        (How::Refused, true),
    ] {
        let what = format!("{how:?}, has one {has_one}");
        let env = env(true).await;
        let dee = env.new_person("Dee", "d@example.org");
        env.tx(|c| super::answers::add_people(c, &[dee], ACCOUNT));
        let into = if has_one {
            env.person(1)
        } else {
            env.new_person("Ann", "n@example.org")
        };
        // The groups, then the create.
        match how {
            How::Lost => {
                env.google.cut(Some((1, true)));
                env.pass().await;
                env.google.cut(None);
                env.merge(into, dee);
            }
            _ => {
                if how == How::Refused {
                    let refuse = Some(("POST people:createContact", 429, "rateLimitExceeded"));
                    env.google.with(|w| w.refuse = refuse);
                }
                let act = || env.merge(into, dee);
                let end = env.pass_with(false, Some((1, &act))).await;
                let stop = (how == How::Refused).then_some(Stop::Busy);
                assert_eq!(end.stop, stop, "{what}");
                env.google.with(|w| w.refuse = None);
            }
        }
        env.quiet().await;
        env.google.expire(true, true);
        env.quiet().await;
        let made = usize::from(how != How::Refused);
        let contacts = env.google.with(|w| w.contacts.len());
        assert_eq!(contacts, 3 + made, "{what}");
        let people = 3 + i64::from(!has_one);
        assert_eq!(env.count("SELECT COUNT(*) FROM people"), people, "{what}");
        let links = "SELECT COUNT(*) FROM person_sources WHERE state = 'linked' AND person_id = ";
        let links = env.count(&format!("{links}{into}"));
        assert_eq!(links as usize, made + usize::from(has_one), "{what}");
        let rows = env.count("SELECT COUNT(*) FROM person_sources");
        assert_eq!(rows as usize, 3 + made, "{what}");
        assert_eq!(env.marked(), 0, "{what}");
    }
}

impl Env {
    fn switch(&self, id: i64, on: bool) {
        self.tx(|c| super::answers::switch_person(c, id, ACCOUNT, on, false));
    }

    /// Dee, whose create Google took without PM hearing so.
    async fn unheard(&self) -> i64 {
        let dee = self.new_person("Dee", "d@example.org");
        self.tx(|c| super::answers::add_people(c, &[dee], ACCOUNT));
        // The groups, then the create.
        self.google.cut(Some((1, true)));
        self.pass().await;
        self.google.cut(None);
        assert_eq!(self.google.with(|w| w.contacts.len()), 4);
        dee
    }

    /// The create went out so many minutes ago.
    fn sent_ago(&self, minutes: i64) {
        let at = (Utc::now() - chrono::Duration::minutes(minutes)).to_rfc3339();
        let sql = "UPDATE person_sources SET synced_at = ?1 WHERE external_id IS NULL";
        self.run(|c| c.execute(sql, [at]).unwrap());
    }

    fn mails_of(&self, id: i64) -> Vec<String> {
        self.run(|c| {
            let sql = "SELECT value FROM person_details WHERE person_id = ?1 AND kind = 'email' \
                        ORDER BY value";
            let mut stmt = c.prepare(sql).unwrap();
            let rows = stmt.query_map([id], |r| r.get(0)).unwrap();
            rows.map(|r| r.unwrap()).collect()
        })
    }
}

/// Someone is switched off and on again, by their record or by adding them, while PM is waiting to hear
/// what became of their create. It is that create PM goes on looking for: one contact, one person, and what
/// was edited meanwhile. Only once Google has shown everything it has, without it, is it sent again.
#[tokio::test]
async fn someone_off_and_on_while_their_create_is_unanswered_is_not_made_twice() {
    for added in [false, true] {
        for merged in [false, true] {
            let env = env(true).await;
            let dee = env.unheard().await;
            env.switch(dee, false);
            let mut who = dee;
            if merged {
                who = env.new_person("Ann", "n@example.org");
                env.merge(who, dee);
            }
            if added {
                let n = env.tx(|c| super::answers::add_people(c, &[who], ACCOUNT));
                assert_eq!(n, 1);
            } else {
                env.switch(who, true);
            }
            env.pass().await;
            let what = format!("added {added}, merged {merged}");
            assert_eq!(env.google.with(|w| w.contacts.len()), 4, "{what}");
            env.sent_ago(20);
            env.quiet().await;
            assert_eq!(env.google.with(|w| w.contacts.len()), 4, "{what}");
            assert_eq!(env.count("SELECT COUNT(*) FROM people"), 4, "{what}");
            let links = env.count("SELECT COUNT(*) FROM person_sources WHERE state = 'linked'");
            assert_eq!((links, env.marked()), (4, 0), "{what}");
        }
    }

    // It never got there, and a whole listing has said so.
    let env = env(true).await;
    let dee = env.unheard().await;
    env.google.with(|w| w.contacts.retain(|c| c.given != "Dee"));
    env.switch(dee, false);
    env.sent_ago(20);
    assert_eq!(env.pass_with(true, None).await.stop, None);
    env.switch(dee, true);
    env.quiet().await;
    let dees = |w: &mut World| w.contacts.iter().filter(|c| c.given == "Dee").count();
    assert_eq!(env.google.with(dees), 1);
    assert_eq!(env.count("SELECT COUNT(*) FROM people"), 4);
}

/// An email changed at Google before PM finds the contact it made is one email with a question, not two on
/// both sides.
#[tokio::test]
async fn an_email_changed_at_google_while_a_create_is_unheard_is_asked_about() {
    for off_meanwhile in [false, true] {
        let env = env(true).await;
        let dee = env.unheard().await;
        env.google.with(|w| {
            let n = w.contacts.iter().find(|c| c.given == "Dee").unwrap().n;
            let mail = json!([{ "value": "there@example.org" }]);
            w.change(n, |c| c.mails = Some(mail));
        });
        if off_meanwhile {
            // Found while Dee is off: only its id is noted.
            env.switch(dee, false);
            env.quiet().await;
            env.switch(dee, true);
        }
        env.quiet().await;
        env.google.writes();
        assert_eq!(env.mails_of(dee), ["d@example.org"], "{off_meanwhile}");
        let open = env.run(|c| super::status::changes(c, None).unwrap());
        let [super::status::ChangeItem::Conflicts {
            source_id,
            conflicts,
            ..
        }] = &open[..]
        else {
            panic!("one question");
        };
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].google["value"], "there@example.org");
        let which = super::answers::ConflictRef {
            field: "email".into(),
            item_key: conflicts[0].item_key.clone(),
            attribute: None,
        };
        // Edited while the question is open, PM's is still the one it is about.
        env.save(dee, |d| d.details[0].value = "mine@example.org".into());
        env.quiet().await;
        assert_eq!(env.google.writes(), [""; 0]);
        let keep = super::answers::ConflictAnswer::KeepPm;
        env.tx(|c| super::answers::answer_conflict(c, *source_id, &which, keep));
        env.quiet().await;
        assert_eq!(env.mails_of(dee), ["mine@example.org"]);
        let there = env.google.with(|w| {
            let dee = w.contacts.iter().find(|c| c.given == "Dee").unwrap();
            dee.mails.clone().unwrap()
        });
        assert_eq!(there.as_array().unwrap().len(), 1);
        assert_eq!(there[0]["value"], "mine@example.org");
    }
}

/// Someone kept at Google when they were to be deleted has their contact back when they are added again.
#[tokio::test]
async fn adding_someone_who_was_kept_at_google_gives_them_their_contact_back() {
    let env = env(true).await;
    let alex = env.person(1);
    env.tx(|c| super::answers::switch_person(c, alex, ACCOUNT, false, true));
    env.google
        .with(|w| w.change(1, |c| c.notes = "Changed".into()));
    env.pass().await;
    let source = env.count("SELECT id FROM person_sources WHERE external_id = 'people/c1'");
    let keep = super::answers::ChangedDeleteAnswer::KeepThere;
    env.tx(|c| super::answers::answer_changed_delete(c, source, keep));
    let added = env.tx(|c| super::answers::add_people(c, &[alex], ACCOUNT));
    assert_eq!(added, 1);
    env.quiet().await;
    assert_eq!(env.google.with(|w| w.contacts.len()), 3);
    assert_eq!(env.person(1), alex);
    assert_eq!(env.google.writes(), [""; 0]);
    let notes = "SELECT notes = 'Changed' FROM people WHERE id = ";
    assert_eq!(env.count(&format!("{notes}{alex}")), 1);
}

/// A change for a contact with nothing left to call it by is said once, and goes when there is.
#[tokio::test]
async fn a_change_for_a_contact_pm_cannot_read_is_said_once_at_google() {
    let env = env(true).await;
    let (alex, given) = (
        env.person(1),
        env.google.with(|w| w.contact(1).given.clone()),
    );
    let mails = env.google.with(|w| {
        let mails = w.contact(1).mails.clone();
        w.change(1, |c| {
            (c.given, c.shown) = (String::new(), Some(String::new()));
            c.mails = Some(json!([]));
        });
        mails
    });
    env.save(alex, |d| d.notes = "From PM".into());
    for _ in 0..2 {
        let end = env.pass().await;
        assert_eq!((end.stop, end.report.send_failed), (None, 0));
    }
    assert_eq!(env.google.writes(), [""; 0]);
    assert_eq!(env.waiting(), Waiting::default());
    let open = env.run(|c| super::status::changes(c, None).unwrap());
    assert!(matches!(
        &open[..],
        [super::status::ChangeItem::Conflicts { conflicts, .. }] if conflicts[0].field == "contact"
    ));
    env.google.with(|w| {
        w.change(1, |c| {
            (c.given, c.shown, c.mails) = (given.clone(), None, mails.clone());
        });
    });
    env.quiet().await;
    assert_eq!(env.google.with(|w| w.contact(1).notes.clone()), "From PM");
    assert!(env.run(|c| super::status::changes(c, None).unwrap().is_empty()));
}

/// A label is renamed, or deleted, while Google is making its group, or before PM hears that it did: the
/// group is that label's, with its new name, or goes with it. No empty label of the old name comes back.
#[tokio::test]
async fn a_label_changed_before_its_group_is_known_is_no_second_label() {
    for heard in [true, false] {
        for deleted in [false, true] {
            let what = format!("heard {heard}, deleted {deleted}");
            let env = env(true).await;
            env.run(|c| people::create_label(c, "Chess").unwrap());
            env.put_on(1, "Chess");
            let change = || {
                if deleted {
                    env.delete_label("Chess");
                } else {
                    env.rename_label("Chess", "Go");
                }
            };
            // The groups, the contact, the group made.
            if heard {
                env.pass_with(false, Some((2, &change))).await;
            } else {
                env.google.cut(Some((2, true)));
                env.pass().await;
                env.google.cut(None);
                change();
            }
            assert!(env.google.members("Chess").is_some(), "{what}");
            env.quiet().await;
            if deleted {
                assert_eq!((env.label("Chess"), env.label("Go")), (None, None));
                assert_eq!(env.google.members("Chess"), None, "{what}");
                assert_eq!(env.waiting(), Waiting::default(), "{what}");
                continue;
            }
            assert_eq!(env.google.members("Chess"), None, "{what}");
            assert_eq!(env.label("Chess"), None, "{what}");
            assert_eq!(env.google.members("Go"), Some(vec![1]), "{what}");
            assert_eq!(env.carriers("Go"), Some(vec![1]), "{what}");
            assert_eq!(env.google.with(|w| w.groups.len()), 3, "{what}");
        }
    }
}

/// Renamed once more while its rename is out, a label's group ends with the last name.
#[tokio::test]
async fn a_label_renamed_again_while_its_rename_is_out_ends_with_the_last_name() {
    let env = env(true).await;
    env.rename_label("Family", "Kin");
    let again = || env.rename_label("Kin", "Relatives");
    // The groups, then the rename.
    env.pass_with(false, Some((1, &again))).await;
    env.quiet().await;
    assert_eq!(env.google.members("Relatives"), Some(vec![1, 2]));
    assert_eq!(env.carriers("Relatives"), Some(vec![1, 2]));
    assert_eq!(env.label("Kin"), None);
}

/// Google's answer to a change of somebody's labels, star, note and email is lost, and the user takes it all
/// back before the next pass, whatever a label is called by then: what is there of PM's is PM's own, and no
/// news. What somebody did at Google since is.
#[tokio::test]
async fn an_update_google_never_answered_undoes_nothing_the_user_did_since() {
    for arrived in [true, false] {
        for renamed in [false, true] {
            let what = format!("arrived {arrived}, renamed {renamed}");
            let env = env(true).await;
            env.run(|c| people::create_label(c, "Tea").unwrap());
            env.put_on(3, "Tea");
            let alex = env.person(1);
            let email = |to: &str| env.save(alex, |d| d.details[0].value = to.into());
            env.quiet().await;
            env.google.writes();
            env.put_on(1, "Work");
            env.take_off(1, "Family");
            env.star(1, true);
            env.save(alex, |d| d.notes = "Likes tea".into());
            email("new@example.org");
            // The groups and the contact, then the change to it.
            env.google.cut(Some((2, arrived)));
            assert_eq!(env.pass().await.stop, Some(Stop::Offline), "{what}");
            env.google.cut(None);
            assert_eq!(env.google.writes().len(), usize::from(arrived), "{what}");
            let there = env.google.members("Work").unwrap();
            assert_eq!(there.contains(&1), arrived, "{what}");

            env.take_off(1, "Work");
            env.put_on(1, "Family");
            env.star(1, false);
            env.save(alex, |d| d.notes = String::new());
            email("p1@example.org");
            let work = if renamed { "Job" } else { "Work" };
            if renamed {
                env.rename_label("Work", work);
            }
            env.google.flip(1, &env.group("Tea"));
            env.quiet().await;

            assert_eq!(env.google.members(work), Some(vec![3]), "{what}");
            assert_eq!(env.carriers(work), Some(vec![3]), "{what}");
            assert_eq!(env.google.members("Family"), Some(vec![1, 2]), "{what}");
            assert_eq!(env.carriers("Family"), Some(vec![1, 2]), "{what}");
            assert_eq!(env.carriers("Tea"), Some(vec![1, 3]), "{what}");
            let (starred, notes, mails) = env.google.with(|w| {
                let c = w.contact(1);
                (
                    c.starred,
                    c.notes.clone(),
                    c.json()["emailAddresses"].clone(),
                )
            });
            assert_eq!((starred, notes.as_str()), (false, ""), "{what}");
            assert_eq!(mails.as_array().unwrap().len(), 1, "{what}");
            assert_eq!(mails[0]["value"], "p1@example.org", "{what}");
            let person = env.run(|c| people::get_person(c, alex).unwrap());
            assert_eq!((person.starred, person.notes.as_str()), (false, ""));
            assert_eq!(env.mails_of(alex), ["p1@example.org"], "{what}");
            assert!(env.run(|c| super::status::changes(c, None).unwrap().is_empty()));
            assert_eq!(env.waiting(), Waiting::default(), "{what}");
        }
    }
}

/// The same, with the account's lists left alone before PM hears: nothing is read of them, so what was sent is
/// remembered, through whatever else is sent meanwhile, until they are kept in sync again.
#[tokio::test]
async fn a_label_google_never_answered_about_is_remembered_while_lists_are_left_alone() {
    for arrived in [true, false] {
        for on in [true, false] {
            let what = format!("arrived {arrived}, put on {on}");
            let env = env(true).await;
            let label = if on { "Work" } else { "Family" };
            let set = |on: bool| {
                if on {
                    env.put_on(1, label)
                } else {
                    env.take_off(1, label)
                }
            };
            set(on);
            env.google.cut(Some((2, arrived)));
            assert_eq!(env.pass().await.stop, Some(Stop::Offline), "{what}");
            env.google.cut(None);
            env.lists(ListsMode::Off);
            set(!on);
            env.star(1, true);
            env.quiet().await;
            // Another change, which Google turns away.
            env.star(1, false);
            env.google
                .with(|w| w.refuse = Some(("PATCH", 412, "conditionNotMet")));
            env.pass().await;
            env.google.with(|w| w.refuse = None);
            env.rename_label(label, "Renamed");
            env.lists(ListsMode::Keep);
            env.quiet().await;
            let who = if on { vec![3] } else { vec![1, 2] };
            assert_eq!(env.google.members("Renamed"), Some(who.clone()), "{what}");
            assert_eq!(env.carriers("Renamed"), Some(who), "{what}");
            assert!(env.run(|c| super::status::changes(c, None).unwrap().is_empty()));
        }
    }
}

/// A change to a contact that Google turned away, or that never left, is nothing PM sent: what somebody then
/// does at Google, though it is the same, is theirs.
#[tokio::test]
async fn an_update_google_turned_away_is_not_remembered_against_it() {
    for refused in [true, false] {
        let env = env(true).await;
        env.put_on(1, "Work");
        if refused {
            env.google
                .with(|w| w.refuse = Some(("PATCH", 412, "conditionNotMet")));
        } else {
            env.google.cut(Some((2, false)));
        }
        env.pass().await;
        env.google.with(|w| w.refuse = None);
        env.google.cut(None);
        env.take_off(1, "Work");
        env.google.flip(1, "w");
        env.quiet().await;
        assert_eq!(env.carriers("Work"), Some(vec![1, 3]), "{refused}");
        assert_eq!(env.google.members("Work"), Some(vec![1, 3]), "{refused}");
    }
}

/// Deleted before PM hears that its group was made, and made again: the group there is the new label's, with
/// whoever is on that one. And with only a copy of the lists asked for, it comes in like any other list.
#[tokio::test]
async fn a_group_unheard_of_goes_only_with_a_label_that_is_gone() {
    for once in [false, true] {
        let env = env(true).await;
        env.run(|c| people::create_label(c, "Chess").unwrap());
        env.put_on(1, "Chess");
        env.google.cut(Some((2, true)));
        env.pass().await;
        env.google.cut(None);
        env.delete_label("Chess");
        if once {
            env.lists(ListsMode::Once);
        } else {
            env.run(|c| people::create_label(c, "Chess").unwrap());
            env.put_on(3, "Chess");
        }
        env.quiet().await;
        let who = if once { vec![] } else { vec![3] };
        assert_eq!(env.google.members("Chess"), Some(who.clone()));
        assert_eq!(env.carriers("Chess"), Some(who));
        assert_eq!(env.google.with(|w| w.groups.len()), 3, "one group");
    }
}

/// The answer to a rename is lost, and the user renames the label again before the next pass, or puts its
/// old name back: PM knows its own rename when it reads it, and the last name stands. One that never
/// arrived is no reason to take that name for PM's when somebody gives it at Google later.
#[tokio::test]
async fn a_rename_google_never_answered_undoes_nothing_the_user_did_since() {
    for arrived in [true, false] {
        for next in ["Cocoa", "Family", "Kin"] {
            let what = format!("arrived {arrived}, then {next}");
            let env = env(true).await;
            env.rename_label("Family", "Kin");
            // The groups, then the rename.
            env.google.cut(Some((1, arrived)));
            assert_eq!(env.pass().await.stop, Some(Stop::Offline));
            env.google.cut(None);
            assert_eq!(env.google.members("Kin").is_some(), arrived);
            if next != "Kin" {
                env.rename_label("Kin", next);
            }
            env.quiet().await;
            assert_eq!(env.google.members(next), Some(vec![1, 2]), "{what}");
            assert_eq!(env.carriers(next), Some(vec![1, 2]), "{what}");
            assert_eq!(env.google.with(|w| w.groups.len()), 2, "{what}");
            // Renamed at Google after that, to any name, Google's stands.
            for there in ["Kin", "Relatives"] {
                env.google.with(|w| w.put_group("f", there));
                env.quiet().await;
                assert_eq!(env.carriers(there), Some(vec![1, 2]), "{what}");
                assert_eq!(env.google.members(there), Some(vec![1, 2]), "{what}");
            }
        }
    }
    // It never arrived, Google's version of the group moves, and then somebody at Google picks the same
    // name before PM has sent the last one.
    let env = env(true).await;
    env.rename_label("Family", "Kin");
    env.google.cut(Some((1, false)));
    env.pass().await;
    env.google.cut(None);
    env.sending(Some(Choice::Paused));
    env.rename_label("Kin", "Cocoa");
    for there in ["Family", "Kin"] {
        env.google.with(|w| w.put_group("f", there));
        env.quiet().await;
    }
    env.sending(Some(Choice::On));
    env.quiet().await;
    assert_eq!(env.google.members("Kin"), Some(vec![1, 2]));
    assert_eq!(env.carriers("Kin"), Some(vec![1, 2]));
}

/// A group PM asked for and Google never made isn't waited for: a quarter of an hour on, one of that name
/// is somebody's own.
#[tokio::test]
async fn a_group_that_was_never_made_is_not_looked_for_for_good() {
    let env = env(true).await;
    env.run(|c| people::create_label(c, "Chess").unwrap());
    env.put_on(1, "Chess");
    env.google.cut(Some((2, false)));
    env.pass().await;
    env.google.cut(None);
    env.rename_label("Chess", "Go");
    let pass_at = |minutes: i64| {
        let wire = env.google.wire();
        let mut ctl = ctl(false);
        ctl.now = Utc::now() + chrono::Duration::minutes(minutes);
        let store = &env.store;
        async move { sync_account(store, &wire, ACCOUNT, &ctl).await }
    };
    // It may still turn up: no second group is asked for.
    assert_eq!(pass_at(5).await.stop, None);
    assert_eq!(env.google.with(|w| w.groups.len()), 2);
    assert_eq!(pass_at(20).await.stop, None);
    env.quiet().await;
    assert_eq!(env.google.members("Go"), Some(vec![1]));
    env.google.with(|w| w.put_group("c", "Chess"));
    env.quiet().await;
    assert_eq!(env.carriers("Chess"), Some(vec![]));
    assert_eq!(env.google.members("Go"), Some(vec![1]));
}

/// Deleted with their contact, brought back and switched on, someone gets a new contact, in every list PM has
/// them on that Google still has. One it deleted, while the user is still to say what becomes of the label,
/// is not named: Google would turn the whole contact away.
#[tokio::test]
async fn someone_added_again_is_in_the_lists_they_were_in() {
    for deleted in [false, true] {
        let env = env(true).await;
        env.google.flip(1, "w");
        if deleted {
            env.google.with(|w| w.drop_group("w"));
        }
        env.quiet().await;
        let alex = env.person(1);
        let source = env.count("SELECT id FROM person_sources WHERE external_id = 'people/c1'");
        env.run(|c| people::trash_people(c, &[alex], &[source]).unwrap());
        assert_eq!(env.pass().await.stop, None);
        assert_eq!(env.google.members("Family"), Some(vec![2]));
        env.run(|c| people::restore_people(c, &[alex]).unwrap());
        env.tx(|c| super::answers::switch_person(c, alex, ACCOUNT, true, false));
        env.quiet().await;
        let on = |name: &str| env.google.members(name).map(|who| who.len());
        let work = (!deleted).then_some(2);
        assert_eq!((on("Family"), on("Work")), (Some(2), work), "{deleted}");
        assert_eq!(env.marked(), 0);
    }
}

/// Someone PM has no room for a detail of is counted and left waiting, and everybody else is sent.
#[tokio::test]
async fn someone_with_no_room_for_more_holds_nobody_up_at_google() {
    let env = env(true).await;
    let (alex, bo) = (env.person(1), env.person(2));
    env.save(alex, |d| {
        let more = (d.details.len()..people::DETAILS_MAX).map(|n| people::DetailDraft {
            kind: "location".into(),
            value: format!("Place {n}"),
            ..Default::default()
        });
        d.details.extend(more);
        d.notes = "Full".into();
    });
    env.save(bo, |d| d.notes = "Sent".into());
    let two = json!([{ "value": "p1@example.org" }, { "value": "q1@example.org" }]);
    env.google.with(|w| w.change(1, |c| c.mails = Some(two)));
    let end = env.pass().await;
    assert_eq!((end.stop, end.report.send_failed), (None, 1));
    let notes = |n| env.google.with(|w| w.contact(n).notes.clone());
    assert_eq!([notes(1), notes(2)], ["", "Sent"]);
    env.save(alex, |d| d.details.truncate(5));
    env.quiet().await;
    assert_eq!(notes(1), "Full");
}

// --- two accounts -----------------------------------------------------------------------------------------

/// One label in two Google accounts, the second's lists left alone: the first keeps in step, the second
/// is neither read nor sent, and kept in sync again it catches up without losing anyone.
#[tokio::test]
async fn one_label_in_two_accounts_follows_the_one_whose_lists_are_kept() {
    const OTHER: Acct<'static> = Acct {
        provider: people::PROVIDER_GOOGLE,
        email: "other@example.org",
    };
    let env = env(true).await;
    let other = Google::default();
    other.with(|w| w.put_group("g", "Family"));
    other.person(1, "Alex", &["g"]);
    other.person(4, "Dee", &["g"]);
    env.run(|c| {
        contacts_accounts::upsert_source_for(c, OTHER).unwrap();
        contacts_accounts::set_sync_mode_for(c, OTHER, Some(SyncMode::Live)).unwrap();
        contacts_accounts::set_writing_choice_for(c, OTHER, Some(Choice::On)).unwrap();
    });
    let pass_other = || async {
        let wire = Wire {
            google: &other,
            at: None,
            asked: AtomicUsize::new(0),
        };
        for _ in 0..3 {
            let end = sync_account(&env.store, &wire, OTHER, &ctl(false)).await;
            assert_eq!(end.stop, None);
        }
    };
    pass_other().await;
    assert_eq!(env.carriers("Family"), Some(vec![1, 2, 4]));
    env.tx(|c| choices::set_lists(c, OTHER, ListsMode::Off, false));
    // Dee leaves Family in PM, the label is renamed, and the second account's own list gains nobody.
    env.take_off(4, "Family");
    env.rename_label("Family", "Relatives");
    pass_other().await;
    env.quiet().await;
    assert_eq!(env.google.members("Relatives"), Some(vec![1, 2]));
    assert_eq!(other.members("Family"), Some(vec![1, 4]), "left alone");
    env.tx(|c| choices::set_lists(c, OTHER, ListsMode::Keep, false));
    pass_other().await;
    assert_eq!(other.members("Relatives"), Some(vec![1]));
    assert_eq!(env.carriers("Relatives"), Some(vec![1, 2]));
}

/// Two labels merged because one Google account gave one the other's name: a second Google account's group of
/// the label that went gets the name of the one that stays, whatever it was called there by then: the
/// label's name, an earlier one it was still owed a rename from, or a third label's, which is asked about.
#[tokio::test]
async fn two_labels_merged_rename_the_group_in_a_second_google_account() {
    const OTHER: Acct<'static> = Acct {
        provider: people::PROVIDER_GOOGLE,
        email: "other@example.org",
    };
    #[derive(Clone, Copy, Debug, PartialEq)]
    enum There {
        Same,
        Earlier,
        Third,
    }
    use super::answers::{answer_label_collision, CollisionAnswer};
    for there in [There::Same, There::Earlier, There::Third] {
        let env = env(true).await;
        let other = Google::default();
        other.with(|w| w.put_group("g", "Family"));
        other.person(4, "Dee", &["g"]);
        let sends = |choice| {
            env.run(|c| contacts_accounts::set_writing_choice_for(c, OTHER, Some(choice)).unwrap());
        };
        env.run(|c| {
            contacts_accounts::upsert_source_for(c, OTHER).unwrap();
            contacts_accounts::set_sync_mode_for(c, OTHER, Some(SyncMode::Live)).unwrap();
        });
        let settled = || async {
            for _ in 0..3 {
                let end = sync_account(&env.store, &other.wire(), OTHER, &ctl(false)).await;
                assert_eq!(end.stop, None);
                env.quiet().await;
            }
        };
        sends(Choice::On);
        settled().await;
        env.run(|c| people::create_label(c, "Chess").unwrap());
        env.run(|c| people::create_label(c, "Go").unwrap());
        sends(Choice::Paused);
        let mut called = "Family";
        match there {
            There::Same => {}
            There::Earlier => {
                env.rename_label("Family", "Kin");
                called = "Kin";
            }
            There::Third => other.with(|w| w.put_group("g", "Go")),
        }
        settled().await;
        env.google.with(|w| w.put_group("f", "Chess"));
        settled().await;
        let label = env.label(called).unwrap();
        env.tx(|tx| answer_label_collision(tx, ACCOUNT, label, CollisionAnswer::MergeThem));
        if there != There::Third {
            // Its version moves, and its name doesn't: that is nobody's rename.
            other.with(|w| w.put_group("g", "Family"));
        }
        sends(Choice::On);
        settled().await;
        if there == There::Third {
            assert_eq!(other.members("Go"), Some(vec![4]));
            let label = env.label("Chess").unwrap();
            env.tx(|tx| answer_label_collision(tx, OTHER, label, CollisionAnswer::KeepPmName));
            settled().await;
        }
        assert_eq!(other.members("Chess"), Some(vec![4]), "{there:?}");
        assert_eq!(env.google.members("Chess"), Some(vec![1, 2]), "{there:?}");
        assert_eq!(env.carriers("Chess"), Some(vec![1, 2, 4]), "{there:?}");
        assert_eq!((env.label("Family"), env.label("Kin")), (None, None));
        assert!(env.run(|c| super::status::changes(c, None).unwrap().is_empty()));
    }
}

// --- a random story of both sides ------------------------------------------------------------------------------

/// xorshift: a seed always tells the same story.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) % n as u64) as usize
    }
}

const FOLK: usize = 4;

/// `PM_SIM_TRACE=1` tells the story as it goes, for a seed that fails.
fn trace(line: impl FnOnce() -> String) {
    if std::env::var_os("PM_SIM_TRACE").is_some() {
        eprintln!("  {}", line());
    }
}

/// What happens to a label once in a chapter, beside people going on and off it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Fate {
    Stays,
    RenamedInPm,
    RenamedAtGoogle,
    DeletedAtGoogle,
    DeletedInPm {
        /// Its account's lists were kept in sync then, so its group is owed a delete.
        owed: bool,
    },
}

/// A label of the story, and its list.
struct Label {
    name: String,
    /// The list's id at Google; `None` for a label that is PM's own.
    list: Option<String>,
    /// Who had it when the chapter began (both sides alike), and who was put on or taken off since:
    /// each person by one side alone, and by Google once at most.
    began: [bool; FOLK],
    flipped: [bool; FOLK],
    /// Of those changed in PM, who the user has since changed back.
    by_pm: [bool; FOLK],
    back: [bool; FOLK],
    fate: Fate,
    /// Deleted in PM, it may be a label again: PM wasn't changing the account's lists for a while.
    may_be_back: bool,
    /// What PM called it earlier this chapter. Back, it has the name Google has, and a rename before the
    /// delete may never have gone.
    earlier: Vec<String>,
}

impl Label {
    fn after(&self, i: usize) -> bool {
        self.began[i] != (self.flipped[i] && !self.back[i])
    }
}

/// Where someone is, beside their labels.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Away {
    Here,
    /// In Trash, their contact left alone.
    Trashed,
    /// Switched off: neither side hears of the other.
    Off,
    /// Their contact is to be deleted.
    Going,
}

struct Story {
    r: Rng,
    env: Env,
    /// The people's ids in PM, and their contacts' numbers at Google: another once one was made anew.
    pm: [i64; FOLK],
    at: [u32; FOLK],
    /// Whose contact was made anew this chapter.
    anew: [bool; FOLK],
    away: [Away; FOLK],
    /// The versions of each contact the user agreed to have deleted.
    may_go: BTreeMap<u32, BTreeSet<String>>,
    labels: Vec<Label>,
    named: usize,
    notes: [String; FOLK],
    /// The next pass is to make a contact and not hear so.
    lose_next: bool,
    given: [String; FOLK],
    seed: u64,
}

impl Story {
    fn name(&mut self) -> String {
        self.named += 1;
        format!("L{}", self.named)
    }

    /// Whether someone's contact is in a list, when they have one.
    fn in_list(&self, list: &str, i: usize) -> Option<bool> {
        self.env.google.with(|w| {
            let mut contacts = w.contacts.iter();
            let theirs = contacts.find(|c| c.n == self.at[i])?;
            Some(theirs.groups.contains(list))
        })
    }

    fn has_contact(&self, i: usize) -> bool {
        let n = self.at[i];
        self.env
            .google
            .with(|w| w.contacts.iter().any(|c| c.n == n))
    }

    /// Who is in the list of this name at Google, by place.
    fn members(&self, name: &str) -> Option<Vec<usize>> {
        let mut there: Vec<usize> = Vec::new();
        for n in self.env.google.members(name)? {
            let i = self.at.iter().position(|at| *at == n);
            there.push(i.unwrap_or_else(|| panic!("seed {}: whose is c{n}?", self.seed)));
        }
        there.sort_unstable();
        Some(there)
    }

    /// Who carries a label in PM, by place.
    fn carriers(&self, name: &str) -> Option<Vec<usize>> {
        let id = self.env.label(name)?;
        let on = |i: &usize| {
            let sql =
                "SELECT EXISTS(SELECT 1 FROM person_labels WHERE label_id = ?1 AND person_id = ?2)";
            let args = params![id, self.pm[*i]];
            self.env
                .run(|c| c.query_row(sql, args, |r| r.get::<_, bool>(0)).unwrap())
        };
        Some((0..FOLK).filter(on).collect())
    }

    /// Someone's link that is no tombstone, its state and the contact it is to.
    fn link(&self, i: usize) -> Option<(i64, String, Option<String>)> {
        let sql = "SELECT id, state, external_id FROM person_sources \
                    WHERE person_id = ?1 AND state <> 'ignored'";
        let row = |r: &rusqlite::Row| Ok((r.get(0)?, r.get(1)?, r.get(2)?));
        self.env.run(|c| c.query_row(sql, [self.pm[i]], row).ok())
    }

    /// Someone is deleted or switched off in PM, with their contact to go too or not; or, if they are away
    /// already, brought back.
    fn come_and_go(&mut self) {
        // Often someone whose create nobody has heard about, if there is anyone.
        let unheard = |i: &usize| {
            let link = self.link(*i);
            link.is_some_and(|(_, state, contact)| state != "gone" && contact.is_none())
        };
        let unheard = (0..FOLK).find(unheard).filter(|_| self.r.below(2) == 0);
        let i = unheard.unwrap_or_else(|| self.r.below(FOLK));
        if self.away[i] != Away::Here {
            return self.bring_back(i);
        }
        let what = self.r.below(4);
        let live = |state: &str| matches!(state, "linked" | "pending_create");
        let link = self.link(i).filter(|(_, state, _)| live(state));
        let Some((source, state, _)) = link else {
            return;
        };
        let tick = what < 2 && state == "linked" && self.may_send().0;
        if tick {
            let version: Option<String> = self.env.run(|c| {
                let sql = "SELECT etag, snapshot FROM person_sources WHERE id = ?1";
                let row = |r: &rusqlite::Row| Ok((r.get(0)?, r.get(1)?));
                let (etag, snapshot): (Option<String>, Option<String>) =
                    c.query_row(sql, [source], row).unwrap();
                people::deletes::agreed_version(etag.as_deref(), snapshot.as_deref())
            });
            self.may_go
                .insert(self.at[i], version.into_iter().collect());
        }
        let trash = what.is_multiple_of(2);
        if trash {
            let ticked: Vec<i64> = tick.then_some(source).into_iter().collect();
            self.env
                .run(|c| people::trash_people(c, &[self.pm[i]], &ticked).unwrap());
        } else {
            self.env
                .tx(|c| super::answers::switch_person(c, self.pm[i], ACCOUNT, false, tick));
        }
        self.away[i] = match (tick, trash) {
            (true, _) => Away::Going,
            (false, true) => Away::Trashed,
            (false, false) => Away::Off,
        };
        trace(|| format!("P{} is away, {:?}", i + 1, self.away[i]));
    }

    /// Out of Trash, and switched on: with the contact they had, or a new one if that is gone.
    fn bring_back(&mut self, i: usize) {
        let person = self.pm[i];
        self.env
            .run(|c| people::restore_people(c, &[person]).unwrap());
        self.env
            .tx(|c| super::answers::switch_person(c, person, ACCOUNT, true, false));
        self.away[i] = Away::Here;
        self.may_go.remove(&self.at[i]);
        // Made anew, half the time the answer to that is lost.
        let link = self.link(i);
        self.lose_next |=
            link.is_some_and(|(_, state, _)| state == "pending_create") && self.r.below(2) == 0;
        trace(|| format!("P{} is back: {:?}", i + 1, self.link(i)));
    }

    /// Answer every question about a contact that changed before PM could delete it.
    fn answer_deletes(&mut self) {
        let open = self.env.run(|c| super::status::changes(c, None).unwrap());
        for item in open {
            let super::status::ChangeItem::DeleteChanged { source_id, .. } = item else {
                continue;
            };
            let anyway = self.r.below(2) == 0;
            let sql = "SELECT external_id, q.value ->> 'google' \
                         FROM person_sources s, json_each(s.conflicts) q \
                        WHERE s.id = ?1 AND q.value ->> 'field' = 'delete'";
            let row = |r: &rusqlite::Row| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?));
            let (contact, version) = self
                .env
                .run(|c| c.query_row(sql, [source_id], row).unwrap());
            let n = contact.trim_start_matches("people/c").parse().unwrap();
            let i = self.at.iter().position(|at| *at == n).unwrap();
            assert_eq!(self.away[i], Away::Going, "seed {}: P{i}", self.seed);
            let answer = if anyway {
                self.may_go.entry(n).or_default().insert(version);
                super::answers::ChangedDeleteAnswer::DeleteAnyway
            } else {
                self.away[i] = Away::Off;
                super::answers::ChangedDeleteAnswer::KeepThere
            };
            self.env
                .tx(|c| super::answers::answer_changed_delete(c, source_id, answer));
        }
    }

    /// Note whose contact is another now than the one they had.
    fn look_who_is_made_anew(&mut self) {
        for i in 0..FOLK {
            let link = self.link(i).and_then(|(_, _, contact)| contact);
            let n = link.map(|c| c.trim_start_matches("people/c").parse().unwrap());
            if let Some(n) = n.filter(|n: &u32| *n != self.at[i]) {
                (self.at[i], self.anew[i]) = (n, true);
            }
        }
    }

    /// Whether someone's contact and PM have agreed on anything: not one PM made without hearing so, whose id
    /// may have been noted since. What is said about it on either side is a question of its own.
    fn has_met(&self, i: usize) -> bool {
        let sql = "SELECT EXISTS(SELECT 1 FROM person_sources WHERE person_id = ?1 \
                      AND state <> 'ignored' AND external_id IS NOT NULL AND snapshot IS NOT NULL)";
        self.env
            .run(|c| c.query_row(sql, [self.pm[i]], |r| r.get(0)).unwrap())
    }

    /// Whether someone's contact was sent to be made, and PM has heard and read nothing of it since.
    fn is_out(&self, i: usize) -> bool {
        let sql = "SELECT EXISTS(SELECT 1 FROM person_sources WHERE person_id = ?1 \
                      AND state <> 'ignored' AND synced_at IS NOT NULL AND snapshot IS NULL)";
        self.env
            .run(|c| c.query_row(sql, [self.pm[i]], |r| r.get(0)).unwrap())
    }

    /// Whether PM may send a contact's changes now, and whether it may change lists.
    fn may_send(&self) -> (bool, bool) {
        self.env.run(|c| {
            let sends = contacts_accounts::is_linked(c, ACCT).unwrap()
                && contacts_accounts::paused_since_for(c, ACCOUNT)
                    .unwrap()
                    .is_none()
                && outbound::sending_on(c, ACCOUNT, Some(CONTACTS_SCOPE)).unwrap();
            let lists = contacts_accounts::sends_lists_for(c, ACCOUNT).unwrap();
            (sends, sends && lists)
        })
    }

    fn mode(&self) -> Option<SyncMode> {
        self.env
            .run(|c| contacts_accounts::sync_mode(c, ACCT).unwrap())
    }

    /// Someone goes on or off a label, in PM or at Google.
    fn flip(&mut self) {
        if self.labels.is_empty() {
            return;
        }
        let (l, i) = (self.r.below(self.labels.len()), self.r.below(FOLK));
        let at_google = self.r.below(2) == 0;
        // In PM the user may change their mind, whatever Google has had time to answer; but not about
        // someone whose contact PM made and hasn't heard of.
        let again = !at_google && self.labels[l].by_pm[i] && !self.is_out(i);
        let label = &mut self.labels[l];
        // One side: with both the outcome would depend on when the passes ran. A label deleted at
        // Google this chapter takes nothing from Google, and one deleted in PM nothing from PM.
        if (label.flipped[i] && !again)
            || (at_google && (label.list.is_none() || label.fate == Fate::DeletedAtGoogle))
            || (!at_google && matches!(label.fate, Fate::DeletedInPm { .. }))
        {
            return;
        }
        if at_google {
            let list = label.list.clone().unwrap();
            if self.env.google.with(|w| w.live(&list).is_none()) || !self.has_contact(i) {
                return;
            }
            self.labels[l].flipped[i] = true;
            trace(|| format!("P{} on or off {list}, at Google", i + 1));
            self.env.google.flip(self.at[i], &list);
        } else {
            if self.away[i] == Away::Trashed {
                return;
            }
            // A list made at Google is no label until a pass reads it.
            let Some(name) = self.name_in_pm(l) else {
                return;
            };
            let label = &mut self.labels[l];
            label.back[i] = label.flipped[i] && !label.back[i];
            (label.flipped[i], label.by_pm[i]) = (true, true);
            let (on, id) = (self.labels[l].after(i), self.env.label(&name).unwrap());
            trace(|| format!("P{} on {name} ({on}), in PM", i + 1));
            let who = [self.pm[i]];
            self.env.run(|c| {
                if on {
                    people::label_people(c, &who, id).unwrap();
                } else {
                    people::unlabel_people(c, &who, id).unwrap();
                }
            });
        }
    }

    /// The label's name in PM now, which a rename at Google reaches only when a pass reads it. `None`
    /// for a label PM hasn't.
    fn name_in_pm(&self, l: usize) -> Option<String> {
        let Some(list) = &self.labels[l].list else {
            return Some(self.labels[l].name.clone());
        };
        self.env.run(|c| {
            c.query_row(
                "SELECT l.name FROM contact_labels l JOIN label_sources s ON s.label_id = l.id \
                  WHERE s.external_id = ?1",
                params![format!("contactGroups/{list}")],
                |r| r.get(0),
            )
            .ok()
        })
    }

    /// A label is renamed or deleted, on one side, or a new one is made.
    fn fate(&mut self) {
        // Every label deleted: the story goes on without any.
        if self.labels.is_empty() {
            return;
        }
        let l = self.r.below(self.labels.len());
        let kind = self.r.below(6);
        let untouched =
            self.labels[l].fate == Fate::Stays && self.labels[l].flipped == [false; FOLK];
        // A list made at Google is no label until a pass reads it.
        let list = self.labels[l].list.clone();
        match (kind, list) {
            (0, _) if self.labels.len() < 6 => {
                let name = self.name();
                let google = self.r.below(2) == 0;
                let list = google.then(|| format!("n{}", self.named));
                match &list {
                    Some(id) => self.env.google.with(|w| w.put_group(id, &name)),
                    None => {
                        self.env.run(|c| people::create_label(c, &name).unwrap());
                    }
                }
                self.labels.push(Label {
                    name,
                    list,
                    began: [false; FOLK],
                    flipped: [false; FOLK],
                    by_pm: [false; FOLK],
                    back: [false; FOLK],
                    fate: Fate::Stays,
                    may_be_back: false,
                    earlier: Vec::new(),
                });
            }
            (1, Some(list)) if untouched => {
                self.labels[l].name = self.name();
                self.labels[l].fate = Fate::RenamedAtGoogle;
                let name = self.labels[l].name.clone();
                self.env.google.with(|w| w.put_group(&list, &name));
            }
            (2, _) if self.may_change_in_pm(l) => {
                let was = self.labels[l].name.clone();
                self.labels[l].name = self.name();
                self.labels[l].fate = Fate::RenamedInPm;
                self.env.rename_label(&was, &self.labels[l].name);
                self.labels[l].earlier.push(was);
            }
            (3, Some(list)) if untouched => {
                self.labels[l].fate = Fate::DeletedAtGoogle;
                self.env.google.with(|w| w.drop_group(&list));
            }
            (4, _) if self.may_change_in_pm(l) => {
                let owed = self.owes_deletes(l);
                self.labels[l].fate = Fate::DeletedInPm { owed };
                let name = self.labels[l].name.clone();
                self.env.delete_label(&name);
            }
            _ => {}
        }
    }

    /// Whether a label can be renamed or deleted in PM: it is there, and nobody has changed who is on it this
    /// chapter (or it is PM's own, whose group Google may be making), nor the label, but to rename it in PM.
    fn may_change_in_pm(&self, l: usize) -> bool {
        let label = &self.labels[l];
        matches!(label.fate, Fate::Stays | Fate::RenamedInPm)
            && (label.list.is_none() || label.flipped == [false; FOLK])
            && self.name_in_pm(l).is_some()
    }

    /// Whether a label deleted in PM now is one Google is to lose too. (PM's own leaves nothing there.)
    fn owes_deletes(&self, l: usize) -> bool {
        self.labels[l].list.is_none()
            || self
                .env
                .run(|c| contacts_accounts::sends_lists_for(c, ACCOUNT).unwrap())
    }

    /// While PM isn't changing Google's lists, those of labels deleted in PM are read back as labels, as the
    /// user was told.
    fn lists_may_be_back(&mut self) {
        if !self.may_send().1 {
            for label in &mut self.labels {
                label.may_be_back |= matches!(label.fate, Fate::DeletedInPm { .. });
            }
        }
    }

    /// The account's switches, a sign-out and back in, a copy made once, tokens that expire.
    async fn settings(&mut self) {
        let live = self.mode() == Some(SyncMode::Live);
        let what = self.r.below(10);
        trace(|| format!("setting {what}, live {live}"));
        match what {
            n @ 0..=3 if live => {
                let mode = [
                    ListsMode::Off,
                    ListsMode::Off,
                    ListsMode::Once,
                    ListsMode::Keep,
                ][n];
                self.choose_lists(mode);
            }
            n @ 4..=5 if live => self.env.pause(n == 4),
            6 if live => self.env.sending(Some(Choice::Paused)),
            7 if live => self.env.sending(Some(Choice::On)),
            8 => {
                // Remove… with the links kept, or a switch to Copy once; then back.
                let once = self.r.below(2) == 0;
                self.env.sign_out(once.then_some(SyncMode::Once));
                if once {
                    self.env.link(SyncMode::Once);
                    let end = self.env.pass_with(true, None).await;
                    assert!(end.stop.is_none());
                    self.env.sign_out(Some(SyncMode::Once));
                }
                self.env.link(SyncMode::Live);
            }
            _ => {
                let (people, groups) = (self.r.below(2) == 0, self.r.below(2) == 0);
                self.env.google.expire(people, groups);
            }
        }
    }

    /// Choose what happens to the lists, checking that what is asked before Keep is the truth.
    fn choose_lists(&mut self, mode: ListsMode) {
        let was = self
            .env
            .run(|c| contacts_accounts::lists_for(c, ACCOUNT).unwrap().mode);
        let before = self.env.waiting();
        let asked = self.env.waiting_if_kept();
        self.env.lists(mode);
        if mode == ListsMode::Keep && was != ListsMode::Keep {
            let now = self.env.waiting();
            let promised = if asked == Waiting::default() {
                before
            } else {
                asked
            };
            assert_eq!(now, promised, "seed {}: the question was true", self.seed);
        }
    }

    /// Someone's note is edited in PM, or their name at Google: a change that has nothing to do with
    /// lists, and must neither carry one along nor be lost.
    fn noise(&mut self) {
        let i = self.r.below(FOLK);
        self.named += 1;
        if self.r.below(2) == 0 {
            // After a create whose answer was lost, whatever its note says, PM rightly asks about a second.
            if self.is_out(i) {
                return;
            }
            self.notes[i] = format!("note {}", self.named);
            trace(|| format!("P{} has {}, in PM", i + 1, self.notes[i]));
            let (id, notes) = (self.pm[i], self.notes[i].clone());
            self.env.run(|c| {
                c.execute(
                    "UPDATE people SET notes = ?2 WHERE id = ?1",
                    params![id, notes],
                )
                .unwrap();
            });
            self.env.tx(|c| people::outbox::mark_dirty(c, &[id]));
        } else if self.has_contact(i) && self.has_met(i) {
            self.given[i] = format!("Given{}", self.named);
            let (n, given) = (self.at[i], self.given[i].clone());
            self.env.google.with(|w| w.change(n, |c| c.given = given));
        }
    }

    /// A pass, often cut off: by the network, with the last request made or not, or by the vault.
    async fn pass(&mut self) {
        let Some(mode) = self.mode() else { return };
        let seed = self.seed;
        let look = |env: &Env| {
            env.google.with(|w| {
                let of = |c: &Contact| (c.n, (c.groups.clone(), c.starred, c.notes.clone()));
                let lists: Vec<_> = w
                    .groups
                    .iter()
                    .map(|g| (g.name.clone(), g.deleted))
                    .collect();
                (w.contacts.iter().map(of).collect::<BTreeMap<_, _>>(), lists)
            })
        };
        let before = look(&self.env);
        let version = |c: &Contact| (c.n, format!("e{}-{}", c.n, c.etag));
        let versions: Vec<(u32, String)> = self
            .env
            .google
            .with(|w| w.contacts.iter().map(version).collect());
        let (sends, sends_lists) = self.may_send();
        let lose = std::mem::take(&mut self.lose_next);
        match self.r.below(4) {
            // The groups, then most likely the create.
            _ if lose => {
                let nth = 1 + self.r.below(2);
                self.env.google.cut(Some((nth, true)));
            }
            0 => {
                let cut = (self.r.below(9), self.r.below(2) == 0);
                self.env.google.cut(Some(cut));
            }
            1 => self.env.store.switch_after(self.r.below(16)),
            _ => {}
        }
        self.env.google.writes();
        // As one of its requests is answered, the user renames a label, or deletes it: often one of PM's own
        // somebody is on, whose group this pass may be making.
        let l = self.r.below(self.labels.len().max(1));
        let is_new = |l: &Label| l.list.is_none() && l.flipped != [false; FOLK];
        let new = self.labels.iter().position(is_new);
        let l = new.filter(|_| self.r.below(3) > 0).unwrap_or(l);
        let changes = self.r.below(3) == 0 && !self.labels.is_empty() && self.may_change_in_pm(l);
        let new = (self.r.below(2) == 0).then(|| self.name());
        let nth = self.r.below(9);
        if changes && self.r.below(2) == 0 {
            // And that answer is lost: what PM asked for is there, for a label that is another now.
            self.env.google.cut(Some((nth, true)));
        }
        let owed = changes && self.owes_deletes(l);
        let ran = std::sync::atomic::AtomicBool::new(false);
        let was = changes.then(|| self.labels[l].name.clone());
        let act = || {
            ran.store(true, Ordering::SeqCst);
            match (&was, &new) {
                (Some(was), Some(new)) => self.env.rename_label(was, new),
                (Some(was), None) => self.env.delete_label(was),
                _ => {}
            }
        };
        let at: Option<(usize, &(dyn Fn() + Sync))> = changes.then_some((nth, &act));
        let end = self.env.pass_with(mode == SyncMode::Once, at).await;
        self.env.google.cut(None);
        self.env.store.switch_back();
        if ran.load(Ordering::SeqCst) {
            trace(|| format!("{was:?} became {new:?} at {nth}"));
            let label = &mut self.labels[l];
            label.fate = match new {
                Some(new) => {
                    label.earlier.push(std::mem::replace(&mut label.name, new));
                    Fate::RenamedInPm
                }
                None => Fate::DeletedInPm { owed },
            };
        }
        let after = look(&self.env);
        trace(|| format!("a pass: {:?}, {:?}", end.stop, self.env.google.writes()));
        for label in &self.labels {
            let (here, there) = (
                self.carriers(&label.name),
                self.env.google.members(&label.name),
            );
            trace(|| {
                let list = &label.list;
                format!(
                    "  {} ({list:?}): {here:?} here, {there:?} there",
                    label.name
                )
            });
        }
        if !sends {
            assert!(before == after, "seed {seed}: sent while not sending");
        }
        self.look_who_is_made_anew();
        // A contact goes only for someone who is to go with it, as they were when the user said so.
        for (n, version) in versions {
            if !self
                .env
                .google
                .with(|w| w.contacts.iter().any(|c| c.n == n))
            {
                let i = self.at.iter().position(|at| *at == n).unwrap();
                let agreed = self.may_go.get(&n).is_some_and(|v| v.contains(&version));
                assert!(
                    self.away[i] == Away::Going && agreed,
                    "seed {seed}: P{i} deleted at Google, {:?}",
                    self.away[i]
                );
            }
        }
        if !sends_lists {
            // (A contact made or deleted meanwhile is in no list of PM's doing.)
            let same = after.0.iter().all(|(n, (groups, ..))| {
                let was = before.0.get(n).map(|(groups, ..)| groups);
                groups == was.unwrap_or(&BTreeSet::new())
            });
            assert!(
                same && before.1 == after.1,
                "seed {seed}: a list changed while lists are left alone or sending is off"
            );
        }
    }

    /// What must hold at any moment, wherever the last pass stopped: nobody nobody touched has moved on
    /// or off anything, on either side.
    fn holds(&self, when: &str) {
        for (l, label) in self.labels.iter().enumerate() {
            let seed = self.seed;
            for i in 0..FOLK {
                let what = format!(
                    "seed {seed}, {when}: P{} and {} ({:?})",
                    i + 1,
                    label.name,
                    label.fate
                );
                if let Some(list) = &label.list {
                    if self.env.google.with(|w| w.live(list).is_some()) {
                        // (A contact made anew is in no list while the lists are left alone.)
                        let there = self.in_list(list, i).filter(|_| !self.anew[i]);
                        assert!(
                            there.is_none_or(|on| on == label.began[i]) || label.flipped[i],
                            "{what}, at Google"
                        );
                    } else {
                        assert!(
                            matches!(
                                label.fate,
                                Fate::DeletedAtGoogle | Fate::DeletedInPm { owed: true }
                            ),
                            "{what}: nobody deleted the list"
                        );
                    }
                }
                if matches!(label.fate, Fate::DeletedInPm { .. }) {
                    continue;
                }
                let Some(carriers) = self.name_in_pm(l).and_then(|n| self.carriers(&n)) else {
                    // Not read yet, or not since it was made.
                    assert_eq!(label.began, [false; FOLK], "{what}: the label is gone");
                    continue;
                };
                assert!(
                    carriers.contains(&i) == label.began[i] || label.flipped[i],
                    "{what}, in PM"
                );
            }
        }
    }

    /// Everything on again, passes until nothing is left to do: both sides hold every change either
    /// side made, and the next chapter starts from there.
    async fn settle(&mut self) {
        let seed = self.seed;
        // Late enough for a group PM asked for, and Google never made, to be given up on.
        self.env.later.store(20, Ordering::SeqCst);
        self.env.pause(false);
        self.env.sending(Some(Choice::On));
        self.choose_lists(ListsMode::Keep);
        // Some are back before their contact can go. Of the others, those Google changed meanwhile are asked
        // about, as often as it takes.
        for i in 0..FOLK {
            if self.away[i] != Away::Here && self.r.below(3) == 0 {
                self.bring_back(i);
            }
        }
        for _ in 0..3 {
            self.env.quiet().await;
            self.answer_deletes();
        }
        for i in 0..FOLK {
            if self.away[i] != Away::Here {
                self.bring_back(i);
            }
        }
        self.env.quiet().await;
        // Someone brought back before PM heard that their contact went after all: asked about, and added
        // back.
        for i in 0..FOLK {
            let Some((source, ..)) = self.link(i).filter(|(_, state, _)| state == "gone") else {
                continue;
            };
            trace(|| format!("P{} is added back", i + 1));
            let answer = super::answers::DeletedAnswer::AddBack;
            self.env
                .tx(|c| super::answers::answer_deleted(c, source, answer));
        }
        self.env.quiet().await;
        // A create listed while they were in Trash is found when everything is listed again, as it is a
        // quarter of an hour after it went.
        self.env.google.expire(true, false);
        self.env.quiet().await;
        self.look_who_is_made_anew();
        self.holds("settled");
        let anew = std::mem::take(&mut self.anew);
        let labels = std::mem::take(&mut self.labels);
        for mut label in labels {
            let what = format!("seed {seed}: {} ({:?})", label.name, label.fate);
            if matches!(label.fate, Fate::DeletedInPm { .. }) {
                let mut earlier = label.earlier.iter();
                let back = earlier.find(|name| self.env.google.members(name).is_some());
                label.name = back.cloned().unwrap_or(label.name);
            }
            let there = self.members(&label.name);
            let here = self.carriers(&label.name);
            // Whoever has a new contact has the labels PM had them on: what Google did to the old one is gone
            // with it.
            let on = |i: &usize| match (anew[*i], &here) {
                (true, Some(here)) => here.contains(i),
                _ => label.after(*i),
            };
            let mut after: Vec<usize> = (0..FOLK).filter(on).collect();
            let list_at_google = |label: &Label| {
                self.env.google.with(|w| {
                    let mut lists = w.groups.iter();
                    lists.find(|g| g.name == label.name).map(|g| g.id.clone())
                })
            };
            match label.fate {
                Fate::DeletedAtGoogle => {
                    if here.is_none() && after.is_empty() {
                        // Made and deleted at Google with no pass between: PM never heard of it.
                        continue;
                    }
                    assert_eq!((there, here), (None, Some(after.clone())), "{what}");
                    label.list = None;
                }
                Fate::DeletedInPm { owed } => {
                    // Gone from both sides, or back with everyone Google has in it.
                    if there.is_none() {
                        assert!(owed && here.is_none(), "{what}");
                        continue;
                    }
                    assert!(label.may_be_back, "{what}: back, and nobody asked for it");
                    assert_eq!(there, here, "{what}");
                    if label.list.is_some() {
                        assert_eq!(there, Some(after.clone()), "{what}");
                    } else {
                        // PM's own, whose group it never heard was made, has whoever that group has.
                        label.list = list_at_google(&label);
                        after = here.unwrap_or_default();
                    }
                }
                _ => {
                    assert_eq!(here.as_ref(), Some(&after), "{what}, in PM");
                    // A label nobody carries needs no list, and one whose list Google deleted once
                    // stays PM's own.
                    if label.list.is_some() {
                        assert_eq!(there, Some(after.clone()), "{what}, at Google");
                    } else if there.is_some() {
                        assert_eq!(there, Some(after.clone()), "{what}, at Google");
                        label.list = list_at_google(&label);
                    }
                }
            }
            label.began = std::array::from_fn(|i| after.contains(&i));
            (label.flipped, label.by_pm, label.back) = Default::default();
            label.fate = Fate::Stays;
            label.may_be_back = false;
            label.earlier.clear();
            self.labels.push(label);
        }
        // No label or list by a name nobody gave it, nor by one it had before.
        let mut known: Vec<String> = self.labels.iter().map(|l| l.name.clone()).collect();
        known.sort();
        let mut here = self.env.run(|c| {
            let mut stmt = c.prepare("SELECT name FROM contact_labels").unwrap();
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
            rows.map(|r| r.unwrap()).collect::<Vec<_>>()
        });
        here.sort();
        assert_eq!(here, known, "seed {seed}: the labels in PM");
        let there = self.env.google.with(|w| {
            let live = w.groups.iter().filter(|g| !g.deleted);
            live.map(|g| g.name.clone()).collect::<Vec<_>>()
        });
        assert!(
            there.iter().all(|name| known.contains(name)),
            "seed {seed}: {there:?} at Google, {known:?} in PM"
        );
        let contacts = self.env.google.with(|w| w.contacts.len());
        assert_eq!(contacts, FOLK, "seed {seed}: a contact each");
        for (i, anew) in anew.into_iter().enumerate() {
            let (n, id) = (self.at[i], self.pm[i]);
            let (given, notes): (String, String) = self.env.run(|c| {
                c.query_row(
                    "SELECT given_name, notes FROM people WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap()
            });
            let there = self
                .env
                .google
                .with(|w| (w.contact(n).given.clone(), w.contact(n).notes.clone()));
            if anew {
                // A name Google gave the contact that is gone may never have been heard here.
                self.given[i].clone_from(&given);
            }
            let real = (self.given[i].clone(), self.notes[i].clone());
            trace(|| {
                let sql = "SELECT group_concat(state || ' ' || ifnull(conflicts, '-') || ifnull(dirty_at, '-') \
                           || ifnull(snapshot, '-')) FROM person_sources WHERE person_id = ?1";
                let links: Option<String> = self
                    .env
                    .run(|c| c.query_row(sql, params![id], |r| r.get(0)).unwrap());
                format!("P{}: {links:?}", i + 1)
            });
            assert_eq!(
                ((given, notes), there),
                (real.clone(), real),
                "seed {seed}: P{n}"
            );
        }
        // Quiet: the next pass asks what changed, and that is all.
        self.env.google.writes();
        let end = self.env.pass().await;
        assert!(end.stop.is_none() && !end.report.changed && !end.report.full);
        assert!(self.env.google.writes().is_empty(), "seed {seed}: quiet");
        assert_eq!(self.env.waiting(), Waiting::default(), "seed {seed}");
        let people = self.env.run(|c| {
            c.query_row("SELECT COUNT(*) FROM people", [], |r| r.get::<_, i64>(0))
                .unwrap()
        });
        assert_eq!(people, FOLK as i64, "seed {seed}: nobody twice");
        // The clock goes back, and with it the time Google was last listed in full: a create that goes out
        // from here on is later than that.
        self.env.later.store(0, Ordering::SeqCst);
        let sql = "UPDATE connector_sources SET cursor = json_set(cursor, '$.full_at', ?1) \
                    WHERE cursor ->> 'full_at' IS NOT NULL";
        let now = Utc::now().to_rfc3339();
        self.env.run(|c| c.execute(sql, [&now]).unwrap());
    }
}

async fn a_random_story(seed: u64) {
    let mut r = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let env = empty_env(true);
    env.google
        .with(|w| w.delete_moves_members = seed.is_multiple_of(2));
    let mut labels = Vec::new();
    for l in 0..3 {
        let (id, name) = (format!("l{l}"), format!("L{l}"));
        env.google.with(|w| w.put_group(&id, &name));
        labels.push(Label {
            name,
            list: Some(id),
            began: std::array::from_fn(|_| r.below(2) == 0),
            flipped: [false; FOLK],
            by_pm: [false; FOLK],
            back: [false; FOLK],
            fate: Fate::Stays,
            may_be_back: false,
            earlier: Vec::new(),
        });
    }
    for i in 0..FOLK {
        let lists: Vec<&str> = labels
            .iter()
            .filter(|l| l.began[i])
            .filter_map(|l| l.list.as_deref())
            .collect();
        env.google.person(i as u32 + 1, &format!("P{i}"), &lists);
    }
    env.quiet().await;
    let mut story = Story {
        r,
        pm: std::array::from_fn(|i| env.person(i as u32 + 1)),
        at: std::array::from_fn(|i| i as u32 + 1),
        anew: [false; FOLK],
        away: [Away::Here; FOLK],
        may_go: BTreeMap::new(),
        env,
        labels,
        named: 10,
        notes: Default::default(),
        lose_next: false,
        given: std::array::from_fn(|i| format!("P{i}")),
        seed,
    };
    for chapter in 0..4 {
        for step in 0..14 {
            match story.r.below(10) {
                0..=2 => story.flip(),
                3 => story.fate(),
                4 | 5 => story.settings().await,
                6 | 7 => story.come_and_go(),
                _ => story.noise(),
            }
            story.lists_may_be_back();
            if story.r.below(2) == 0 {
                story.pass().await;
                story.lists_may_be_back();
            }
            story.holds(&format!("chapter {chapter}, step {step}"));
        }
        story.settle().await;
    }
}

/// Changes on both sides, every switch turned at any moment, people deleted, switched off and brought back,
/// tokens that expire and passes cut off anywhere. The seeds are ones that failed before the rule they
/// broke was mended, and a few more.
#[tokio::test]
async fn whatever_happens_on_both_sides_nothing_is_sent_unasked_and_no_label_is_lost() {
    // `PM_SIM_SEEDS=1000 cargo test ...` looks further than the suite's few seconds, and
    // `PM_SIM_SEED=7` at that one alone.
    let of = |name: &str| std::env::var(name).ok().map(|n| n.parse::<u64>().unwrap());
    let seeds = match of("PM_SIM_SEED") {
        Some(one) => one..=one,
        None => 1..=of("PM_SIM_SEEDS").unwrap_or(30),
    };
    for seed in seeds {
        eprintln!("seed {seed}");
        a_random_story(seed).await;
    }
}
