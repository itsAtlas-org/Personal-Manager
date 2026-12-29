// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Outlook pass's tests, on a made-up Outlook and a throwaway store. Every person is invented
//! (example.com addresses, made-up names).

use std::sync::Mutex;

use serde_json::json;

use super::super::test_support::{store, TestStore};
use super::super::{due_accounts, run_turn_microsoft, AccountRun};
use super::*;
use crate::contacts_accounts::{ListsMode, SyncMode};
use crate::people;

const ME: Acct<'static> = Acct {
    provider: crate::people::PROVIDER_MICROSOFT,
    email: "me@example.com",
};
/// The default folder's own id, as its contacts name it.
const HOME: &str = "home=";

fn now() -> DateTime<Utc> {
    Utc::now()
}

fn ctl(force_full: bool) -> Ctl {
    Ctl {
        now: now(),
        force_full,
        full_blocked: false,
        scope: None,
        held: Vec::new(),
    }
}

/// An address book that answers as Graph does: a page of a folder's contacts at a time, by count, with
/// only the fields asked for.
#[derive(Default)]
struct Outlook {
    /// Id, name and the folder it is under.
    folders: Vec<(String, String, String)>,
    contacts: Vec<Value>,
    /// The most a page holds, whatever is asked for.
    page: usize,
    /// Answer the request after this many with this.
    fault: Option<(usize, u16, Option<u64>)>,
    offline: bool,
    signed_out: bool,
    asked: Vec<String>,
}

struct Fake(Mutex<Outlook>);

impl Fake {
    fn new() -> Fake {
        Fake(Mutex::new(Outlook {
            page: 1_000,
            ..Outlook::default()
        }))
    }

    fn edit(&self, f: impl FnOnce(&mut Outlook)) {
        f(&mut self.0.lock().unwrap());
    }

    fn put(&self, contact: Value) {
        self.edit(|o| {
            o.contacts.retain(|c| c["id"] != contact["id"]);
            o.contacts.push(contact);
        });
    }

    /// Change a contact, as Outlook does: its version moves with it.
    fn change(&self, id: &str, version: &str, f: impl FnOnce(&mut Value)) {
        self.edit(|o| {
            let contact = o.contacts.iter_mut().find(|c| c["id"] == id).unwrap();
            f(contact);
            contact["changeKey"] = json!(version);
        });
    }

    fn take(&self, id: &str) {
        self.edit(|o| o.contacts.retain(|c| c["id"] != id));
    }

    /// The paths asked for since the last time, without their query.
    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().unwrap().asked)
    }
}

impl Outlook {
    fn answer(&mut self, url: &str) -> (u16, Value) {
        let url = Url::parse(url).unwrap();
        assert!(microsoft::is_graph_url(url.as_str()));
        let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
        let steps: Vec<String> = url
            .path_segments()
            .unwrap()
            .skip(2)
            .map(|s| {
                s.replace("%2F", "/")
                    .replace("%3D", "=")
                    .replace("%2B", "+")
            })
            .collect();
        self.asked.push(steps.join(" "));
        let steps: Vec<&str> = steps.iter().map(String::as_str).collect();
        let select: Vec<&str> = query["$select"].split(',').collect();
        let only = |v: &Value| {
            let mut out = v.clone();
            let fields = out.as_object_mut().unwrap();
            fields.retain(|k, _| select.contains(&k.as_str()));
            out
        };
        let folders_in = |within: &str| -> Vec<Value> {
            let of = self.folders.iter().filter(|(_, _, up)| up == within);
            of.map(|(id, name, _)| json!({ "id": id, "displayName": name }))
                .collect()
        };
        let contacts_in = |within: &str| -> Vec<Value> {
            let of = self.contacts.iter();
            of.filter(|c| c["parentFolderId"] == within)
                .cloned()
                .collect()
        };
        let one = |id: &str| {
            let found = self.contacts.iter().find(|c| c["id"] == id);
            found.map_or((404, json!({})), |c| (200, only(c)))
        };
        let all = match steps.as_slice() {
            ["contactFolders"] => folders_in(HOME),
            ["contactFolders", id, "childFolders"] => folders_in(id),
            ["contacts"] => contacts_in(HOME),
            ["contactFolders", id, "contacts"] => contacts_in(id),
            ["contacts", id] | ["contactFolders", _, "contacts", id] => return one(id),
            other => panic!("nothing in Graph is at {other:?}"),
        };
        let skip: usize = query.get("$skip").map_or(0, |s| s.parse().unwrap());
        let top: usize = query["$top"].parse::<usize>().unwrap().min(self.page);
        let mut page =
            json!({ "value": all.iter().skip(skip).take(top).map(only).collect::<Vec<_>>() });
        if skip + top < all.len() {
            let mut next = url.clone();
            next.query_pairs_mut()
                .clear()
                .append_pair("$select", &query["$select"])
                .append_pair("$top", &query["$top"])
                .append_pair("$skip", &(skip + top).to_string());
            page["@odata.nextLink"] = json!(next.as_str());
        }
        (200, page)
    }
}

impl ReadWire for Fake {
    async fn get(&self, url: &str) -> std::result::Result<GraphReply, WireError> {
        let mut o = self.0.lock().unwrap();
        if o.offline {
            return Err(WireError::Offline);
        }
        if o.signed_out {
            return Err(WireError::SignedOut);
        }
        if let Some((after, status, wait)) = o.fault {
            if o.asked.len() >= after {
                return Ok(GraphReply {
                    status,
                    body: b"a body nobody may repeat".to_vec(),
                    retry_after: wait.map(Duration::from_secs),
                });
            }
        }
        let (status, body) = o.answer(url);
        Ok(GraphReply {
            status,
            body: body.to_string().into_bytes(),
            retry_after: None,
        })
    }
}

fn contact(id: &str, given: &str, categories: &[&str]) -> Value {
    json!({
        "id": id,
        "changeKey": "v1",
        "parentFolderId": HOME,
        "categories": categories,
        "givenName": given,
        "surname": "Example",
        "displayName": format!("{given} Example"),
        "emailAddresses": [{ "address": format!("{}@example.com", given.to_lowercase()) }],
    })
}

struct Env {
    _dir: tempfile::TempDir,
    store: TestStore,
    outlook: Fake,
}

fn env() -> Env {
    let (dir, conn) = store();
    contacts_accounts::upsert_source_for(&conn, ME).unwrap();
    contacts_accounts::set_sync_mode_for(&conn, ME, Some(SyncMode::Live)).unwrap();
    Env {
        _dir: dir,
        store: TestStore::new(conn),
        outlook: Fake::new(),
    }
}

impl Env {
    async fn pass(&self) -> Report {
        let end = run_pass(&self.store, &self.outlook, ME, &ctl(false)).await;
        assert_eq!(end.stop, None);
        end.report
    }

    async fn stop(&self) -> (Option<Stop>, Report) {
        let end = run_pass(&self.store, &self.outlook, ME, &ctl(false)).await;
        (end.stop, end.report)
    }

    fn one<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        self.store
            .read(|c| c.query_row(sql, [], |r| r.get(0)).unwrap())
    }

    fn run(&self, sql: &str) {
        self.store.read(|c| c.execute_batch(sql).unwrap());
    }

    /// Everyone and their labels, by name: "Ann Example: Family, Work".
    fn people(&self) -> Vec<String> {
        self.store.read(|c| {
            let mut stmt = c
                .prepare(
                    "SELECT p.display_name, (SELECT group_concat(name, ', ') FROM \
                       (SELECT l.name FROM person_labels pl JOIN contact_labels l ON l.id = pl.label_id \
                         WHERE pl.person_id = p.id ORDER BY l.name)) FROM people p ORDER BY p.display_name",
                )
                .unwrap();
            let rows = stmt.query_map([], |r| {
                let (name, labels): (String, Option<String>) = (r.get(0)?, r.get(1)?);
                Ok(format!("{name}: {}", labels.unwrap_or_default()))
            });
            rows.unwrap().map(|r| r.unwrap()).collect()
        })
    }

    fn state(&self, id: &str) -> String {
        self.one(&format!(
            "SELECT state FROM person_sources WHERE external_id = '{id}'"
        ))
    }

    /// Links made long enough ago that a listing without them says something.
    fn age_links(&self) {
        self.run("UPDATE person_sources SET synced_at = '2026-01-01T00:00:00.000Z'");
    }
}

#[tokio::test]
async fn the_first_read_brings_everyone_in_with_their_categories() {
    let env = env();
    env.outlook.edit(|o| o.page = 2);
    env.outlook.put(contact("a", "Ann", &["Family"]));
    env.outlook
        .put(contact("b", "Bob", &["family", "Book club"]));
    env.outlook.put(contact("c", "Cat", &[]));
    let report = env.pass().await;
    assert!(report.full && report.changed);
    assert_eq!((report.created, report.skipped), (3, 0));
    assert_eq!(
        env.people(),
        [
            "Ann Example: Family",
            "Bob Example: Book club, Family",
            "Cat Example: "
        ]
    );
    assert_eq!(
        env.one::<i64>("SELECT COUNT(*) FROM person_sources WHERE provider = 'microsoft' AND account = 'me@example.com' AND state = 'linked' AND dirty_at IS NULL"),
        3
    );
    assert!(env
        .one::<Option<String>>("SELECT last_synced_at FROM connector_sources")
        .is_some());

    // Nothing moved: the folders and one short listing, and nothing in PM changes.
    env.outlook.edit(|o| o.page = 1_000);
    env.outlook.asked();
    let report = env.pass().await;
    assert!(!report.full && !report.changed);
    assert_eq!(env.outlook.asked(), ["contactFolders", "contacts"]);
}

#[tokio::test]
async fn only_what_changed_is_read_again() {
    let env = env();
    for (id, name) in [("a", "Ann"), ("b", "Bob")] {
        env.outlook.put(contact(id, name, &["Family"]));
    }
    env.pass().await;
    env.outlook.asked();
    env.outlook.change("a", "v2", |c| {
        c["mobilePhone"] = json!("555-0101");
        c["categories"] = json!(["Work"]);
    });
    env.outlook.put(contact("d/e+f=", "Dee", &[]));
    let report = env.pass().await;
    assert_eq!((report.created, report.updated), (1, 1));
    assert_eq!(
        env.outlook.asked(),
        [
            "contactFolders",
            "contacts",
            "contacts a",
            "contacts d/e+f="
        ]
    );
    assert_eq!(
        env.people(),
        ["Ann Example: Work", "Bob Example: Family", "Dee Example: "]
    );
    assert_eq!(
        env.one::<String>("SELECT value FROM person_details WHERE kind = 'phone'"),
        "555-0101"
    );
    // A label nobody has a category for any more is still there, and still whoever's PM put in it.
    env.outlook
        .change("b", "v2", |c| c["categories"] = json!([]));
    env.pass().await;
    assert_eq!(
        env.one::<i64>("SELECT COUNT(*) FROM contact_labels WHERE name = 'Family'"),
        1
    );
}

#[tokio::test]
async fn many_changes_are_read_by_the_page() {
    let env = env();
    for n in 0..=FEW {
        env.outlook
            .put(contact(&format!("c{n:03}"), &format!("P{n:03}"), &[]));
    }
    env.pass().await;
    env.outlook.edit(|o| {
        for c in &mut o.contacts {
            c["changeKey"] = json!("v2");
            c["jobTitle"] = json!("Baker");
            c["companyName"] = json!("Bread Ltd");
        }
    });
    env.outlook.asked();
    let report = env.pass().await;
    assert!(report.full);
    assert_eq!(report.updated, FEW + 1);
    assert_eq!(
        env.outlook.asked(),
        ["contactFolders", "contacts", "contacts"]
    );
}

#[tokio::test]
async fn what_pm_changed_stays_pms_and_a_change_on_both_sides_is_asked_about() {
    let env = env();
    env.outlook.put(contact("a", "Ann", &["Family"]));
    env.pass().await;
    env.run(
        "UPDATE people SET notes = 'mine', birthday = '1980-01-02'; DELETE FROM person_labels;",
    );
    env.outlook.change("a", "v2", |c| {
        c["personalNotes"] = json!("theirs");
        c["nickName"] = json!("Annie");
    });
    env.pass().await;
    assert_eq!(env.one::<String>("SELECT notes FROM people"), "mine");
    assert_eq!(
        env.one::<String>("SELECT birthday FROM people"),
        "1980-01-02"
    );
    // Their nickname came in, the label the user took off stays off, and only the notes are a question.
    assert_eq!(
        env.one::<String>("SELECT value FROM person_details WHERE kind = 'nickname'"),
        "Annie"
    );
    assert_eq!(env.people(), ["Ann Example: "]);
    let conflicts: String = env.one("SELECT conflicts FROM person_sources");
    let conflicts: Value = serde_json::from_str(&conflicts).unwrap();
    assert_eq!(conflicts.as_array().unwrap().len(), 1);
    assert_eq!(conflicts[0]["field"], "notes");
}

#[tokio::test]
async fn a_contact_deleted_in_outlook_asks_and_deletes_nobody() {
    let env = env();
    for (id, name) in [("a", "Ann"), ("b", "Bob"), ("c", "Cat")] {
        env.outlook.put(contact(id, name, &[]));
    }
    env.pass().await;
    env.age_links();
    // One is really gone, and one sits in Deleted Items, which PM doesn't read.
    env.outlook.take("a");
    env.outlook
        .change("b", "v2", |c| c["parentFolderId"] = json!("bin="));
    let report = env.pass().await;
    assert_eq!(report.gone, 2);
    assert_eq!(
        (env.state("a"), env.state("b")),
        ("gone".into(), "gone".into())
    );
    assert_eq!(env.state("c"), "linked");
    assert_eq!(env.one::<i64>("SELECT COUNT(*) FROM people"), 3);

    // Gone is asked about once. One that comes back is linked again.
    env.outlook.asked();
    env.pass().await;
    assert_eq!(env.outlook.asked(), ["contactFolders", "contacts"]);
    env.outlook
        .change("b", "v3", |c| c["parentFolderId"] = json!(HOME));
    env.pass().await;
    assert_eq!(env.state("b"), "linked");
    assert_eq!(env.one::<i64>("SELECT COUNT(*) FROM people"), 3);
}

/// Outlook pages by counting, so a contact deleted while PM reads can hide the one after it.
#[tokio::test]
async fn one_a_listing_missed_is_not_taken_for_gone() {
    struct Hides(Fake);
    impl ReadWire for Hides {
        async fn get(&self, url: &str) -> std::result::Result<GraphReply, WireError> {
            let mut reply = self.0.get(url).await?;
            let mut body: Value = serde_json::from_slice(&reply.body).unwrap();
            if let Some(items) = body["value"].as_array_mut() {
                items.retain(|c| c["id"] != "b");
            }
            reply.body = body.to_string().into_bytes();
            Ok(reply)
        }
    }
    let env = env();
    env.outlook.put(contact("a", "Ann", &[]));
    env.outlook.put(contact("b", "Bob", &[]));
    env.pass().await;
    env.age_links();
    let Env {
        store,
        outlook,
        _dir,
    } = env;
    let end = run_pass(&store, &Hides(outlook), ME, &ctl(true)).await;
    assert_eq!((end.stop, end.report.gone), (None, 0));
}

#[tokio::test]
async fn folders_are_read_but_for_outlooks_own() {
    let env = env();
    let folder =
        |id: &str, name: &str, up: &str| (id.to_string(), name.to_string(), up.to_string());
    env.outlook.edit(|o| {
        o.folders = vec![
            folder("clients=", "Clients", HOME),
            folder("old=", "Old ones", "clients="),
            folder("cache=", "Recipient Cache", HOME),
            folder("guid=", "{06967759-274D-40B2-A3EB-D7F9E73727D7}", HOME),
        ];
    });
    for (id, name, within) in [
        ("a", "Ann", HOME),
        ("b", "Bob", "clients="),
        ("c", "Cat", "old="),
        ("d", "Dee", "cache="),
        ("e", "Eve", "guid="),
    ] {
        let mut c = contact(id, name, &[]);
        c["parentFolderId"] = json!(within);
        env.outlook.put(c);
    }
    env.pass().await;
    assert_eq!(
        env.people(),
        ["Ann Example: ", "Bob Example: ", "Cat Example: "]
    );
    // One in a folder is read again where it is, and one moved between folders is the same person.
    env.outlook.asked();
    env.outlook
        .change("c", "v2", |c| c["nickName"] = json!("Kitty"));
    env.pass().await;
    assert!(env
        .outlook
        .asked()
        .contains(&"contactFolders old= contacts c".to_string()));
    env.age_links();
    env.outlook
        .change("c", "v3", |c| c["parentFolderId"] = json!(HOME));
    let report = env.pass().await;
    assert_eq!((report.created, report.gone), (0, 0));
    assert_eq!(env.one::<i64>("SELECT COUNT(*) FROM people"), 3);
}

#[tokio::test]
async fn a_contact_that_makes_nobody_is_read_once() {
    let env = env();
    env.outlook
        .put(json!({ "id": "x", "changeKey": "v1", "parentFolderId": HOME }));
    env.pass().await;
    env.outlook.asked();
    env.pass().await;
    assert_eq!(env.outlook.asked(), ["contactFolders", "contacts"]);
    // Given a name, it is somebody.
    env.outlook
        .change("x", "v2", |c| c["givenName"] = json!("Xan"));
    assert_eq!(env.pass().await.created, 1);
    // The cursor holds what it needs and nothing of a contact.
    let cursor: String = env.one("SELECT cursor FROM connector_sources");
    let cursor: Value = serde_json::from_str(&cursor).unwrap();
    let keys: Vec<&String> = cursor.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["full_at", "microsoft"]);
}

#[tokio::test]
async fn someone_the_user_deleted_in_pm_does_not_come_back() {
    let env = env();
    env.outlook.put(contact("a", "Ann", &[]));
    env.pass().await;
    env.run("UPDATE person_sources SET state = 'ignored'");
    env.outlook
        .change("a", "v2", |c| c["nickName"] = json!("Annie"));
    env.outlook.asked();
    let report = env.pass().await;
    assert!(!report.changed);
    assert_eq!(env.outlook.asked(), ["contactFolders", "contacts"]);
}

#[tokio::test]
async fn categories_left_alone_change_nothing_and_are_all_read_once_wanted() {
    let env = env();
    let lists = |mode| {
        env.store.read(|c| {
            let tx = c.unchecked_transaction().unwrap();
            let run = choices::set_lists(&tx, ME, mode, false).unwrap();
            tx.commit().unwrap();
            run
        })
    };
    assert!(!lists(ListsMode::Off));
    env.outlook.put(contact("a", "Ann", &["Family"]));
    env.pass().await;
    assert_eq!(env.people(), ["Ann Example: "]);
    assert_eq!(env.one::<i64>("SELECT COUNT(*) FROM contact_labels"), 0);
    // Its version is kept, so it isn't read at every look.
    env.outlook.asked();
    env.pass().await;
    assert_eq!(env.outlook.asked(), ["contactFolders", "contacts"]);

    // Once: they come in, then what changes there stays there.
    assert!(lists(ListsMode::Once));
    assert!(env.pass().await.full);
    assert_eq!(env.people(), ["Ann Example: Family"]);
    env.outlook
        .change("a", "v2", |c| c["categories"] = json!(["Work"]));
    env.pass().await;
    assert_eq!(env.people(), ["Ann Example: Family"]);

    // Kept in step: as they are now.
    assert!(lists(ListsMode::Keep));
    env.pass().await;
    assert_eq!(env.people(), ["Ann Example: Work"]);
}

#[tokio::test]
async fn a_label_renamed_in_pm_keeps_its_name_and_its_people() {
    let env = env();
    env.outlook.put(contact("a", "Ann", &["Family"]));
    env.pass().await;
    env.run("UPDATE contact_labels SET name = 'Relatives', name_key = 'relatives'");
    env.outlook.put(contact("b", "Bob", &["Family"]));
    env.outlook
        .change("a", "v2", |c| c["nickName"] = json!("Annie"));
    env.pass().await;
    assert_eq!(
        env.people(),
        ["Ann Example: Relatives", "Bob Example: Relatives"]
    );
}

#[tokio::test]
async fn every_way_it_can_end_early_says_so_and_loses_nothing() {
    let env = env();
    env.outlook.put(contact("a", "Ann", &[]));
    env.pass().await;
    env.age_links();
    let busy = [(429, Some(30)), (503, None)];
    for (status, wait) in busy {
        env.outlook
            .edit(|o| o.fault = Some((o.asked.len() + 1, status, wait)));
        let (stop, report) = env.stop().await;
        assert_eq!(stop, Some(Stop::Busy));
        assert_eq!(report.wait, wait.map(Duration::from_secs));
    }
    for (status, stop) in [
        (401, Stop::SignedOut),
        (403, Stop::Failed(NOT_ALLOWED)),
        (404, Stop::Failed(REFUSED)),
        (400, Stop::Failed(REFUSED)),
        (500, Stop::Failed(SERVER)),
        // Not what Graph says: a sign-in page, say.
        (200, Stop::Failed(UNREADABLE)),
    ] {
        env.outlook
            .edit(|o| o.fault = Some((o.asked.len() + 1, status, None)));
        assert_eq!(env.stop().await.0, Some(stop), "{status}");
    }
    env.outlook
        .edit(|o| o.fault = Some((o.asked.len(), 404, None)));
    assert_eq!(env.stop().await.0, Some(Stop::Failed(NO_MAILBOX)));
    env.outlook.edit(|o| {
        o.fault = None;
        o.offline = true;
    });
    assert_eq!(env.stop().await.0, Some(Stop::Offline));
    assert_eq!(env.state("a"), "linked");
    // And whoever is missing isn't gone while PM can't ask about them.
    env.outlook.edit(|o| o.offline = false);
    env.outlook.take("a");
    env.outlook
        .edit(|o| o.fault = Some((o.asked.len() + 2, 500, None)));
    assert_eq!(env.stop().await.0, Some(Stop::Failed(SERVER)));
    assert_eq!(env.state("a"), "linked");
}

#[tokio::test]
async fn a_link_that_leads_away_from_microsoft_is_not_followed() {
    struct Away;
    impl ReadWire for Away {
        async fn get(&self, url: &str) -> std::result::Result<GraphReply, WireError> {
            // The app's wire asks `authorized_read`, which refuses an address that isn't Graph's.
            if !microsoft::is_graph_url(url) {
                return Err(WireError::Failed);
            }
            let body = json!({ "value": [], "@odata.nextLink": "https://example.com/next" });
            Ok(GraphReply {
                status: 200,
                body: body.to_string().into_bytes(),
                retry_after: None,
            })
        }
    }
    let env = env();
    let end = run_pass(&env.store, &Away, ME, &ctl(false)).await;
    assert_eq!(end.stop, Some(Stop::Failed(NOT_ASKED)));
}

#[tokio::test]
async fn stopped_paused_or_another_vault_brings_nobody_in() {
    let env = env();
    env.outlook.put(contact("a", "Ann", &[]));
    // The vault changes once the pass has begun.
    env.store.switch_after(1);
    assert_eq!(env.stop().await.0, Some(Stop::StoreChanged));
    env.store.switch_back();
    env.store.read(|c| {
        contacts_accounts::set_paused_for(c, ME, Some("2026-12-29T10:00:00Z".into())).unwrap();
    });
    env.outlook.asked();
    assert_eq!(env.stop().await.0, Some(Stop::Stopped));
    assert!(env.outlook.asked().is_empty());
    assert_eq!(env.one::<i64>("SELECT COUNT(*) FROM people"), 0);
}

#[tokio::test]
async fn a_turn_pauses_a_signed_out_account_and_a_copy_once_reads_everything() {
    let env = env();
    env.outlook.put(contact("a", "Ann", &[]));
    env.pass().await;
    env.store
        .read(|c| contacts_accounts::set_sync_mode_for(c, ME, Some(SyncMode::Once)).unwrap());
    let due = env.store.read(|c| due_accounts(c, None).unwrap());
    assert_eq!(due.len(), 1);
    let mut run = AccountRun::default();
    let end = run_turn_microsoft(&env.store, &env.outlook, &due[0], &mut run, now(), false).await;
    assert!(end.report.full);
    assert!(super::super::copy_complete(ME, SyncMode::Once, &end));

    env.outlook.edit(|o| o.signed_out = true);
    let end = run_turn_microsoft(&env.store, &env.outlook, &due[0], &mut run, now(), false).await;
    assert_eq!(end.stop, Some(Stop::SignedOut));
    assert_eq!(
        env.one::<String>("SELECT state FROM connector_sources"),
        "unreachable"
    );
    assert!(env
        .store
        .read(|c| due_accounts(c, None).unwrap())
        .is_empty());
}

#[tokio::test]
async fn the_same_person_in_google_too_stays_two_until_the_user_says() {
    let env = env();
    env.store.read(|c| {
        let draft = people::PersonDraft {
            given_name: "Ann".into(),
            family_name: "Example".into(),
            ..Default::default()
        };
        let id = people::create_person(c, &draft).unwrap();
        c.execute(
            "INSERT INTO person_sources(person_id, provider, account, external_id) \
             VALUES (?1, 'google', 'me@example.com', 'people/c1')",
            params![id],
        )
        .unwrap();
    });
    env.outlook.put(contact("a", "Ann", &[]));
    env.pass().await;
    assert_eq!(env.one::<i64>("SELECT COUNT(*) FROM people"), 2);
}

#[test]
fn a_whole_listing_is_owed_after_a_week() {
    let at = |days: i64| (now() - chrono::Duration::days(days)).to_rfc3339();
    assert!(aged(None, now()) && aged(Some("not a time"), now()));
    assert!(aged(Some(&at(FULL_AFTER_DAYS)), now()));
    assert!(!aged(Some(&at(FULL_AFTER_DAYS - 1)), now()));
}

#[test]
fn a_foreign_cursor_reads_as_none() {
    let env = env();
    env.run("UPDATE connector_sources SET cursor = '{\"icloud\":1,\"full_at\":\"2026-12-29T10:00:00Z\"}'");
    let cursor = env.store.read(|c| load_cursor(c, ME).unwrap());
    assert!(cursor.full_at.is_none());
}
