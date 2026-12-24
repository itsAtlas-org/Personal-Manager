// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Lists and labels with changes on both sides, on a Google that remembers: its contacts and groups
//! change, its tokens expire, a deleted group takes its memberships with it, and it answers whatever
//! PM asks, in whatever order. The rules, whatever happened and wherever a pass was cut off: nothing
//! is sent that nobody asked for, and nobody loses a label nobody took off them. At the end, a random
//! story of both sides, with fixed seeds. Every person is invented.

use std::collections::BTreeSet;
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

struct Group {
    id: String,
    name: String,
    etag: u64,
    deleted: bool,
    /// When it last changed, on Google's clock.
    at: u64,
}

struct Contact {
    n: u32,
    given: String,
    notes: String,
    starred: bool,
    groups: BTreeSet<String>,
    uid: Option<String>,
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
        if !self.notes.is_empty() {
            p["biographies"] = json!([{ "value": self.notes, "contentType": "TEXT_PLAIN" }]);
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
struct World {
    clock: u64,
    groups: Vec<Group>,
    contacts: Vec<Contact>,
    /// Tokens from before this moment have expired, the people's and the groups'.
    people_from: u64,
    groups_from: u64,
    /// Whether deleting a group changes its members' own versions.
    delete_moves_members: bool,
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

    fn contact(&mut self, n: u32) -> &mut Contact {
        self.contacts.iter_mut().find(|c| c.n == n).unwrap()
    }

    fn change(&mut self, n: u32, f: impl FnOnce(&mut Contact)) {
        let at = self.tick();
        let c = self.contact(n);
        f(c);
        c.etag += 1;
        c.at = at;
    }

    fn put_group(&mut self, id: &str, name: &str) {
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

    fn drop_group(&mut self, id: &str) {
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
                    notes: String::new(),
                    starred: false,
                    groups: BTreeSet::new(),
                    uid: body["clientData"][0]["value"].as_str().map(str::to_string),
                    etag: 1,
                    at,
                };
                self.contacts.push(made);
                self.write_members(n, &body);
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
struct Google(Mutex<World>);

impl Google {
    fn with<T>(&self, f: impl FnOnce(&mut World) -> T) -> T {
        f(&mut self.0.lock().unwrap())
    }

    /// The network goes at the `n`th request from now (see [`World::cut`]); `None` brings it back.
    fn cut(&self, at: Option<(usize, bool)>) {
        self.with(|w| {
            w.asked = 0;
            w.cut = at;
        });
    }

    fn person(&self, n: u32, given: &str, groups: &[&str]) {
        self.with(|w| {
            let at = w.tick();
            w.contacts.push(Contact {
                n,
                given: given.into(),
                notes: String::new(),
                starred: false,
                groups: groups.iter().map(|g| g.to_string()).collect(),
                uid: None,
                etag: 1,
                at,
            });
        });
    }

    fn flip(&self, n: u32, group: &str) {
        self.with(|w| {
            w.change(n, |c| {
                if !c.groups.remove(group) {
                    c.groups.insert(group.into());
                }
            })
        });
    }

    /// Who is in the group named so, by number; `None` when there is no such group.
    fn members(&self, name: &str) -> Option<Vec<u32>> {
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
    fn writes(&self) -> Vec<String> {
        self.with(|w| std::mem::take(&mut w.writes))
    }
}

/// The wire to that Google. `at` runs something just before the nth request is answered, as when the
/// user acts while a pass is running.
struct Wire<'a> {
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
        let wire = Wire {
            google: &self.google,
            at,
            asked: AtomicUsize::new(0),
        };
        sync_account(&self.store, &wire, ACCOUNT, &ctl(full)).await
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
    /// each person once at most, by one side.
    began: [bool; FOLK],
    flipped: [bool; FOLK],
    fate: Fate,
}

impl Label {
    fn after(&self, i: usize) -> bool {
        self.began[i] != self.flipped[i]
    }
}

struct Story {
    r: Rng,
    env: Env,
    labels: Vec<Label>,
    named: usize,
    notes: [String; FOLK],
    noted: [bool; FOLK],
    given: [String; FOLK],
    seed: u64,
}

impl Story {
    fn name(&mut self) -> String {
        self.named += 1;
        format!("L{}", self.named)
    }

    fn in_list(&self, list: &str, i: usize) -> bool {
        self.env
            .google
            .with(|w| w.contact(i as u32 + 1).groups.contains(list))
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
        let label = &mut self.labels[l];
        // One side, once: with both the outcome would depend on when the passes ran. A label deleted at
        // Google this chapter takes nothing from Google, and one deleted in PM nothing from PM.
        if label.flipped[i]
            || (at_google && (label.list.is_none() || label.fate == Fate::DeletedAtGoogle))
            || (!at_google && matches!(label.fate, Fate::DeletedInPm { .. }))
        {
            return;
        }
        if at_google {
            let list = label.list.clone().unwrap();
            if self.env.google.with(|w| w.live(&list).is_none()) {
                return;
            }
            label.flipped[i] = true;
            self.env.google.flip(i as u32 + 1, &list);
        } else {
            let n = i as u32 + 1;
            // A list made at Google is no label until a pass reads it.
            let Some(name) = self.name_in_pm(l) else {
                return;
            };
            self.labels[l].flipped[i] = true;
            if self.labels[l].after(i) {
                self.env.put_on(n, &name);
            } else {
                self.env.take_off(n, &name);
            }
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
        let in_pm = self.name_in_pm(l).is_some();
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
                    fate: Fate::Stays,
                });
            }
            (1, Some(list)) if untouched => {
                self.labels[l].name = self.name();
                self.labels[l].fate = Fate::RenamedAtGoogle;
                let name = self.labels[l].name.clone();
                self.env.google.with(|w| w.put_group(&list, &name));
            }
            (2, Some(_)) if untouched && in_pm => {
                let was = self.labels[l].name.clone();
                self.labels[l].name = self.name();
                self.labels[l].fate = Fate::RenamedInPm;
                self.env.rename_label(&was, &self.labels[l].name);
            }
            (3, Some(list)) if untouched => {
                self.labels[l].fate = Fate::DeletedAtGoogle;
                self.env.google.with(|w| w.drop_group(&list));
            }
            (4, Some(_)) if untouched && in_pm => {
                let owed = self
                    .env
                    .run(|c| contacts_accounts::sends_lists_for(c, ACCOUNT).unwrap());
                self.labels[l].fate = Fate::DeletedInPm { owed };
                let name = self.labels[l].name.clone();
                self.env.delete_label(&name);
            }
            _ => {}
        }
    }

    /// The account's switches, a sign-out and back in, a copy made once, tokens that expire.
    async fn settings(&mut self) {
        let live = self.mode() == Some(SyncMode::Live);
        match self.r.below(10) {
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
        let n = i as u32 + 1;
        self.named += 1;
        if self.r.below(2) == 0 {
            // Once a chapter: after a send whose answer was lost, PM rightly asks about a second one.
            if std::mem::replace(&mut self.noted[i], true) {
                return;
            }
            self.notes[i] = format!("note {}", self.named);
            let (id, notes) = (self.env.person(n), self.notes[i].clone());
            self.env.run(|c| {
                c.execute(
                    "UPDATE people SET notes = ?2 WHERE id = ?1",
                    params![id, notes],
                )
                .unwrap();
            });
            self.env.tx(|c| people::outbox::mark_dirty(c, &[id]));
        } else {
            self.given[i] = format!("Given{}", self.named);
            let given = self.given[i].clone();
            self.env.google.with(|w| w.change(n, |c| c.given = given));
        }
    }

    /// A pass, often cut off: by the network, with the last request made or not, or by the vault.
    async fn pass(&mut self) {
        let Some(mode) = self.mode() else { return };
        let seed = self.seed;
        let look = |env: &Env| {
            env.google.with(|w| {
                let of = |c: &Contact| (c.groups.clone(), c.starred, c.notes.clone());
                let lists: Vec<_> = w
                    .groups
                    .iter()
                    .map(|g| (g.name.clone(), g.deleted))
                    .collect();
                (w.contacts.iter().map(of).collect::<Vec<_>>(), lists)
            })
        };
        let before = look(&self.env);
        let (sends, sends_lists) = self.may_send();
        match self.r.below(4) {
            0 => {
                let cut = (self.r.below(9), self.r.below(2) == 0);
                self.env.google.cut(Some(cut));
            }
            1 => self.env.store.switch_after(self.r.below(16)),
            _ => {}
        }
        self.env.pass_with(mode == SyncMode::Once, None).await;
        self.env.google.cut(None);
        self.env.store.switch_back();
        let after = look(&self.env);
        if !sends {
            assert!(before == after, "seed {seed}: sent while not sending");
        }
        if !sends_lists {
            let members = |s: &(Vec<(BTreeSet<String>, bool, String)>, _)| {
                s.0.iter().map(|c| c.0.clone()).collect::<Vec<_>>()
            };
            assert!(
                members(&before) == members(&after) && before.1 == after.1,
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
                        let there = self.in_list(list, i);
                        assert!(
                            there == label.began[i] || label.flipped[i],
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
                let Some(carriers) = self.name_in_pm(l).and_then(|n| self.env.carriers(&n)) else {
                    // Not read yet, or not since it was made.
                    assert_eq!(label.began, [false; FOLK], "{what}: the label is gone");
                    continue;
                };
                assert!(
                    carriers.contains(&(i as u32 + 1)) == label.began[i] || label.flipped[i],
                    "{what}, in PM"
                );
            }
        }
    }

    /// Everything on again, passes until nothing is left to do: both sides hold every change either
    /// side made, and the next chapter starts from there.
    async fn settle(&mut self) {
        let seed = self.seed;
        self.env.pause(false);
        self.env.sending(Some(Choice::On));
        self.choose_lists(ListsMode::Keep);
        self.env.quiet().await;
        self.holds("settled");
        self.noted = [false; FOLK];
        let labels = std::mem::take(&mut self.labels);
        for mut label in labels {
            let what = format!("seed {seed}: {} ({:?})", label.name, label.fate);
            let after: Vec<u32> = (0..FOLK)
                .filter(|&i| label.after(i))
                .map(|i| i as u32 + 1)
                .collect();
            let there = self.env.google.members(&label.name);
            let here = self.env.carriers(&label.name);
            match label.fate {
                Fate::DeletedAtGoogle => {
                    if here.is_none() && after.is_empty() {
                        // Made and deleted at Google with no pass between: PM never heard of it.
                        continue;
                    }
                    assert_eq!((there, here), (None, Some(after)), "{what}");
                    label.list = None;
                }
                Fate::DeletedInPm { owed } => {
                    // Gone from both sides, or back with everyone Google has in it.
                    if there.is_none() {
                        assert!(owed && here.is_none(), "{what}");
                        continue;
                    }
                    assert_eq!((there, here), (Some(after.clone()), Some(after)), "{what}");
                }
                _ => {
                    assert_eq!(here.as_ref(), Some(&after), "{what}, in PM");
                    // A label nobody carries needs no list, and one whose list Google deleted once
                    // stays PM's own.
                    if label.list.is_some() {
                        assert_eq!(there, Some(after), "{what}, at Google");
                    } else if there.is_some() {
                        assert_eq!(there, Some(after), "{what}, at Google");
                        let name = label.name.clone();
                        label.list = self.env.google.with(|w| {
                            let mut lists = w.groups.iter();
                            lists.find(|g| g.name == name).map(|g| g.id.clone())
                        });
                    }
                }
            }
            for i in 0..FOLK {
                label.began[i] = label.after(i);
            }
            label.flipped = [false; FOLK];
            label.fate = Fate::Stays;
            self.labels.push(label);
        }
        for i in 0..FOLK {
            let n = i as u32 + 1;
            let id = self.env.person(n);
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
            let real = (self.given[i].clone(), self.notes[i].clone());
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
            fate: Fate::Stays,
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
        env,
        labels,
        named: 10,
        notes: Default::default(),
        noted: [false; FOLK],
        given: std::array::from_fn(|i| format!("P{i}")),
        seed,
    };
    for chapter in 0..4 {
        for step in 0..14 {
            match story.r.below(8) {
                0..=2 => story.flip(),
                3 => story.fate(),
                4 | 5 => story.settings().await,
                _ => story.noise(),
            }
            if story.r.below(2) == 0 {
                story.pass().await;
            }
            story.holds(&format!("chapter {chapter}, step {step}"));
        }
        story.settle().await;
    }
}

/// Changes on both sides, every switch turned at any moment, tokens that expire and passes cut off
/// anywhere. The seeds are ones that failed before the rule they broke was mended, and a few more.
#[tokio::test]
async fn whatever_happens_on_both_sides_nothing_is_sent_unasked_and_no_label_is_lost() {
    let seeds: Vec<u64> = match std::env::var("PM_SIM_SEEDS") {
        // `PM_SIM_SEEDS=1000 cargo test ...` looks further than the suite's few seconds.
        Ok(n) => (1..=n.parse().unwrap()).collect(),
        Err(_) => (1..=30).collect(),
    };
    for seed in seeds {
        eprintln!("seed {seed}");
        a_random_story(seed).await;
    }
}
