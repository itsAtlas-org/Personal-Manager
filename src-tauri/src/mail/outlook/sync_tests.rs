// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Outlook pass and the store together, against a made-up mailbox that answers as Microsoft Graph is
//! documented to.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::time::Duration;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::*;
use crate::error::Result;
use crate::mail::outlook::{Answer, CHANGES_A_PAGE, LASTING, NO_MAILBOX};
use crate::mail::store::{MailRow, Role, Scope, Wanted};
use crate::microsoft::GraphReply;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
pub(in crate::mail) const SOURCE: &str = "outlookmail:mia@example.org";
const GRAPH: &str = "https://graph.microsoft.com/v1.0/me/";

pub(in crate::mail) struct TestStore {
    pub(in crate::mail) conn: Connection,
    told: Cell<u32>,
    copied: RefCell<Vec<Progress>>,
    _dir: tempfile::TempDir,
}

impl Store for TestStore {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Step<T> {
        // As `AppStore`.
        crate::mail::later::in_truth(&self.conn, SOURCE, f).map_err(|e| panic!("the store: {e}"))
    }
    fn announce(&self) {
        self.told.set(self.told.get() + 1);
    }
    fn copied(&self, now: Progress) {
        self.copied.borrow_mut().push(now);
    }
}

pub(in crate::mail) fn a_store() -> TestStore {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    store::link_outlook(&conn, "Mia@example.org", false, false).unwrap();
    TestStore {
        conn,
        told: Cell::new(0),
        copied: RefCell::default(),
        _dir: dir,
    }
}

fn now() -> DateTime<Utc> {
    "2026-12-29T12:00:00Z".parse().unwrap()
}

#[derive(Clone)]
pub(in crate::mail) struct Letter {
    pub(in crate::mail) folder: String,
    day: String,
    subject: String,
    pub(in crate::mail) read: bool,
    flagged: bool,
    draft: bool,
    file: bool,
}

/// The conversation a mail is in: that of its subject.
fn talk(subject: &str) -> String {
    format!("AAQ={}", subject.trim_start_matches("Re: "))
}

/// The words a question holds, how many times to refuse it, and with which status and wait.
type Refuse = (String, usize, u16, Option<u64>);

/// A mailbox at Microsoft. Every change is written to the list of the folder it happened in.
#[derive(Default)]
pub(in crate::mail) struct Outlook {
    /// Id, name, the folder it is in.
    pub(in crate::mail) folders: RefCell<Vec<(String, String, Option<String>)>>,
    pub(in crate::mail) letters: RefCell<BTreeMap<String, Letter>>,
    /// What happened, in order: the folder, and the change as Graph writes it.
    happened: RefCell<Vec<(String, Value)>>,
    /// Places before this one are forgotten.
    forgotten: Cell<usize>,
    pub(in crate::mail) asked: RefCell<Vec<String>>,
    /// Answer the question that holds these words this many times with this status and wait.
    pub(in crate::mail) refuse: RefCell<Option<Refuse>>,
}

impl Outlook {
    fn new() -> Outlook {
        let mailbox = Outlook::default();
        for (id, name) in [
            // As in a mailbox set to German: only the ids Microsoft gives for its names say what they are.
            ("in", "Posteingang"),
            ("out", "Gesendete Elemente"),
            ("arc", "Archiv"),
            ("del", "Gel\u{f6}schte Elemente"),
            ("junk", "Junk-E-Mail"),
            ("dr", "Entw\u{fc}rfe"),
        ] {
            mailbox.folder(id, name, None);
        }
        mailbox
    }

    pub(in crate::mail) fn folder(&self, id: &str, name: &str, inside: Option<&str>) {
        self.folders
            .borrow_mut()
            .push((id.into(), name.into(), inside.map(str::to_string)));
    }

    pub(in crate::mail) fn letter(&self, id: &str, folder: &str, day: &str, subject: &str) {
        let letter = Letter {
            folder: folder.into(),
            day: day.into(),
            subject: subject.into(),
            read: false,
            flagged: false,
            draft: false,
            file: false,
        };
        self.letters.borrow_mut().insert(id.into(), letter);
        let all = self.headers(id);
        self.write(folder, all);
    }

    fn write(&self, folder: &str, change: Value) {
        self.happened.borrow_mut().push((folder.into(), change));
    }

    fn change(&self, id: &str, f: impl FnOnce(&mut Letter)) {
        f(self.letters.borrow_mut().get_mut(id).unwrap());
    }

    /// Read or unread, at Microsoft: the change names only that.
    pub(in crate::mail) fn mark_read(&self, id: &str, read: bool) {
        self.change(id, |l| l.read = read);
        let folder = self.letters.borrow()[id].folder.clone();
        self.write(&folder, json!({"id": id, "isRead": read}));
    }

    pub(in crate::mail) fn move_to(&self, id: &str, folder: &str) {
        let from = self.letters.borrow()[id].folder.clone();
        self.change(id, |l| l.folder = folder.into());
        self.write(&from, json!({"id": id, "@removed": {"reason": "deleted"}}));
        let all = self.headers(id);
        self.write(folder, all);
    }

    pub(in crate::mail) fn delete(&self, id: &str) {
        let l = self.letters.borrow_mut().remove(id).unwrap();
        self.write(
            &l.folder,
            json!({"id": id, "@removed": {"reason": "deleted"}}),
        );
    }

    pub(in crate::mail) fn headers(&self, id: &str) -> Value {
        let l = self.letters.borrow()[id].clone();
        json!({
            "@odata.etag": "W/\"x\"", "id": id, "subject": l.subject,
            "internetMessageId": format!("<{id}@example.org>"), "conversationId": talk(&l.subject),
            "from": {"emailAddress": {"name": "Ann", "address": "ann@example.org"}},
            "toRecipients": [{"emailAddress": {"name": "Mia", "address": "mia@example.org"}}],
            "ccRecipients": [], "receivedDateTime": format!("{}T09:00:00Z", l.day),
            "isRead": l.read, "isDraft": l.draft,
            "flag": {"flagStatus": if l.flagged { "flagged" } else { "notFlagged" }}
        })
    }

    fn asked_for(&self, part: &str) -> usize {
        self.asked
            .borrow()
            .iter()
            .filter(|a| a.contains(part))
            .count()
    }

    fn answer(&self, url: &str) -> (u16, Value) {
        let url = reqwest::Url::parse(url).unwrap();
        let get = |k: &str| {
            url.query_pairs()
                .find(|(n, _)| n == k)
                .map(|(_, v)| v.into_owned())
        };
        let steps: Vec<&str> = url.path().split('/').skip(3).collect();
        let gone = (404, json!({"error": {"code": "ErrorItemNotFound"}}));
        let known = |id: &str| self.folders.borrow().iter().any(|(f, ..)| f == id);
        match steps[..] {
            ["mailFolders"] => (200, self.list(None)),
            ["mailFolders", id, "childFolders"] => (200, self.list(Some(id))),
            ["mailFolders", name] => {
                let id = match name {
                    "inbox" => "in",
                    "sentitems" => "out",
                    "archive" => "arc",
                    "deleteditems" => "del",
                    "junkemail" => "junk",
                    "drafts" => "dr",
                    "scheduled" => {
                        return (400, json!({"error": {"code": "ErrorInvalidIdMalformed"}}))
                    }
                    _ => return gone,
                };
                if known(id) {
                    (200, json!({"id": id}))
                } else {
                    gone
                }
            }
            ["mailFolders", id, ..] if !known(id) => gone,
            ["mailFolders", id, "messages", "delta"] => self.delta(id, get),
            ["mailFolders", id, "messages"] => {
                assert_eq!(get("$select").as_deref(), Some("id"));
                let letters = self.letters.borrow();
                let ids: Vec<Value> = letters
                    .iter()
                    .filter(|(_, l)| l.folder == id)
                    .map(|(id, _)| json!({"id": id}))
                    .collect();
                let from: usize = get("$skip").map_or(0, |s| s.parse().unwrap());
                let mut out = json!({"value": ids.iter().skip(from).take(2).collect::<Vec<_>>()});
                if from + 2 < ids.len() {
                    out["@odata.nextLink"] = json!(format!(
                        "{GRAPH}mailFolders/{id}/messages?$select=id&$skip={}",
                        from + 2
                    ));
                }
                (200, out)
            }
            ["messages"] => {
                assert_eq!(get("$select").as_deref(), Some("id,conversationId"));
                let letters = self.letters.borrow();
                let all = letters
                    .iter()
                    .map(|(id, l)| json!({"id": id, "conversationId": talk(&l.subject)}))
                    .collect::<Vec<_>>();
                (200, json!({ "value": all }))
            }
            ["messages", id, "attachments"] => {
                assert!(self.letters.borrow().contains_key(id));
                (
                    200,
                    json!({"value": [
                        {"name": "plan.pdf", "size": 1200, "isInline": false},
                        {"name": "logo.png", "size": 9, "isInline": true}
                    ]}),
                )
            }
            ["messages", id] => {
                let Some(l) = self.letters.borrow().get(id).cloned() else {
                    return gone;
                };
                if get("$select").unwrap().contains("subject") {
                    return (200, self.headers(id));
                }
                (
                    200,
                    json!({
                        "id": id, "conversationId": talk(&l.subject), "hasAttachments": l.file,
                        "body": {"contentType": "html",
                                 "content": format!("<p>The words of {}.</p>", l.subject)},
                        "internetMessageHeaders": [{"name": "List-Id", "value": "News <news.example.org>"}]
                    }),
                )
            }
            _ => panic!("a question PM may not ask: {url}"),
        }
    }

    fn list(&self, inside: Option<&str>) -> Value {
        let folders = self.folders.borrow();
        let mut value: Vec<Value> = folders
            .iter()
            .filter(|(_, _, up)| up.as_deref() == inside)
            .map(|(id, name, _)| {
                let children = folders
                    .iter()
                    .filter(|(_, _, up)| up.as_deref() == Some(id.as_str()))
                    .count();
                let mails = self.letters.borrow();
                let mails = mails.values().filter(|l| l.folder == *id).count();
                json!({"id": id, "displayName": name, "childFolderCount": children,
                       "totalItemCount": mails})
            })
            .collect();
        if inside.is_none() {
            value.push(
                json!({"@odata.type": "#microsoft.graph.mailSearchFolder", "id": "s",
                              "displayName": "Unread", "childFolderCount": 0}),
            );
        }
        json!({"value": value})
    }

    /// Pages of three. A round from the start is everything there, newest first; a later one what happened.
    fn delta(&self, id: &str, get: impl Fn(&str) -> Option<String>) -> (u16, Value) {
        let link = |kind: &str, at: usize, more: usize| {
            json!(format!(
                "{GRAPH}mailFolders('{id}')/messages/delta?${kind}={at}&more={more}"
            ))
        };
        let now = self.happened.borrow().len();
        let (list, from, end, round): (Vec<Value>, usize, usize, &str) =
            if let Some(at) = get("$deltatoken") {
                let at: usize = at.parse().unwrap();
                if at < self.forgotten.get() {
                    return (410, json!({"error": {"code": "SyncStateNotFound"}}));
                }
                let list = self.happened.borrow()[at..]
                    .iter()
                    .filter(|(f, _)| f == id)
                    .map(|(_, c)| c.clone())
                    .collect();
                (
                    list,
                    get("more").unwrap().parse().unwrap(),
                    at,
                    "deltatoken",
                )
            } else {
                let from = get("more").map_or(0, |m| m.parse().unwrap());
                // What happens while the pages are read is in the round after them.
                let end = get("$skiptoken").map_or(now, |t| t.parse().unwrap());
                if from == 0 {
                    assert!(get("$select").unwrap().contains("receivedDateTime"));
                }
                let letters = self.letters.borrow();
                let mut ids: Vec<(&String, &Letter)> =
                    letters.iter().filter(|(_, l)| l.folder == id).collect();
                ids.sort_by(|a, b| b.1.day.cmp(&a.1.day));
                let list = ids.iter().map(|(id, _)| self.headers(id)).collect();
                (list, from, end, "skiptoken")
            };
        let some: Vec<&Value> = list.iter().skip(from).take(3).collect();
        let mut out = json!({"value": some});
        if from + 3 < list.len() {
            out["@odata.nextLink"] = link(round, end, from + 3);
        } else {
            let done = if round == "skiptoken" { end } else { now };
            out["@odata.deltaLink"] = link("deltatoken", done, 0);
        }
        (200, out)
    }
}

impl Ask for &Outlook {
    async fn get(&self, url: &str, prefer: &[&str]) -> Answer<GraphReply> {
        assert!(prefer.contains(&LASTING), "{url} without the ids that last");
        // Microsoft writes a folder in its links in another way than PM does.
        let plain = url
            .replace("mailFolders('", "mailFolders/")
            .replace("')", "");
        assert_eq!(plain.contains("/delta"), prefer.contains(&CHANGES_A_PAGE));
        self.asked.borrow_mut().push(plain.clone());
        if let Some((words, left, status, wait)) = self.refuse.borrow_mut().as_mut() {
            if *left > 0 && plain.contains(words.as_str()) {
                *left -= 1;
                return Ok(GraphReply {
                    status: *status,
                    body: String::new(),
                    retry_after: *wait,
                });
            }
        }
        let (status, body) = self.answer(&plain);
        Ok(GraphReply {
            status,
            body: body.to_string(),
            retry_after: None,
        })
    }
}

pub(in crate::mail) async fn read(store: &TestStore, outlook: &Outlook) -> Step<Report> {
    outlook.asked.borrow_mut().clear();
    pass(store, &Client::new(outlook), SOURCE, now()).await
}

pub(in crate::mail) fn rows(store: &TestStore, scope: Scope) -> Vec<MailRow> {
    let wanted = Wanted {
        scope,
        words: String::new(),
        unread_only: false,
        stacked: false,
        after: None,
    };
    store::list(&store.conn, &wanted).unwrap().rows
}

pub(in crate::mail) fn subjects(store: &TestStore, scope: Scope) -> Vec<String> {
    rows(store, scope).into_iter().map(|r| r.subject).collect()
}

pub(in crate::mail) fn folder(store: &TestStore, name: &str) -> Scope {
    let folders = store::folder_rows(&store.conn).unwrap();
    let id = folders[SOURCE].iter().find(|f| f.name == name).unwrap().id;
    Scope::Folder { id }
}

pub(in crate::mail) fn a_mailbox() -> Outlook {
    let o = Outlook::new();
    o.folder("trips", "Trips", None);
    o.folder("porto", "Porto", Some("trips"));
    for n in 1..=7 {
        o.letter(
            &format!("m{n}"),
            "in",
            &format!("2026-12-{:02}", 10 + n),
            &format!("Letter {n}"),
        );
    }
    o.letter("old", "in", "2025-03-01", "Long ago");
    o.letter("s1", "out", "2026-12-20", "Sent one");
    o.letter("p1", "porto", "2026-12-05", "The flat");
    o.letter("d1", "dr", "2026-12-05", "Half a draft");
    o.letter("x1", "del", "2026-12-05", "Thrown away");
    o.letter("j1", "junk", "2026-12-05", "You won");
    o
}

#[tokio::test]
async fn the_first_pass_reads_every_folder() {
    let (store, o) = (a_store(), a_mailbox());
    o.change("m7", |l| l.file = true);
    let report = read(&store, &o).await.unwrap();
    assert_eq!(
        report,
        Report {
            changed: true,
            more: false,
            ..Report::default()
        }
    );
    let names: Vec<(String, Role)> = store::folder_rows(&store.conn).unwrap()[SOURCE]
        .iter()
        .map(|f| (f.name.clone(), f.role))
        .collect();
    assert_eq!(
        names,
        [
            ("Inbox".to_string(), Role::Inbox),
            ("Sent".to_string(), Role::Sent),
            ("Archive".to_string(), Role::Archive),
            ("Trips".to_string(), Role::Other),
            ("Trips/Porto".to_string(), Role::Other),
            ("Drafts".to_string(), Role::Drafts),
            ("Spam".to_string(), Role::Junk),
            ("Bin".to_string(), Role::Trash),
        ]
    );
    // What lies in these three shows only there, and the text of spam and deleted mail waits.
    let there = |name| {
        let mail = rows(&store, folder(&store, name)).remove(0);
        (mail.subject, mail.snippet)
    };
    assert_eq!(
        there("Drafts"),
        ("Half a draft".into(), "The words of Half a draft.".into())
    );
    assert_eq!(there("Spam"), ("You won".into(), String::new()));
    assert_eq!(there("Bin"), ("Thrown away".into(), String::new()));
    assert_eq!(
        subjects(&store, Scope::Inboxes),
        [
            "Letter 7", "Letter 6", "Letter 5", "Letter 4", "Letter 3", "Letter 2", "Letter 1",
            "Long ago"
        ]
    );
    assert_eq!(
        subjects(&store, folder(&store, "Trips/Porto")),
        ["The flat"]
    );
    assert_eq!(subjects(&store, Scope::Everything).len(), 10);
    // The text of the last three months, with its files' names. The rest is asked for when it is opened.
    let all = rows(&store, Scope::Inboxes);
    assert_eq!(
        (all[0].snippet.as_str(), all[0].files),
        ("The words of Letter 7.", 1)
    );
    assert!(all[0].unread && all[7].snippet.is_empty());
    assert_eq!(o.asked_for("messages/old?"), 0);
    let (mail, at) = store::mail(&store.conn, all[7].id).unwrap().unwrap();
    assert!(mail.text.is_none());
    assert_eq!(at.unwrap().remote_id.as_deref(), Some("old"));
}

#[tokio::test]
async fn a_quiet_mailbox_costs_one_question_a_folder_and_changes_nothing() {
    let (store, o) = (a_store(), a_mailbox());
    read(&store, &o).await.unwrap();
    let report = read(&store, &o).await.unwrap();
    assert_eq!(report, Report::default());
    assert_eq!(o.asked_for("/delta"), 8);
    assert_eq!(o.asked_for("/me/messages/"), 0);
}

#[tokio::test]
async fn what_happened_since_is_followed() {
    let (store, o) = (a_store(), a_mailbox());
    read(&store, &o).await.unwrap();
    o.letter("m8", "in", "2026-12-28", "Letter 8");
    o.mark_read("m1", true);
    o.delete("m2");
    o.move_to("m3", "junk");
    let report = read(&store, &o).await.unwrap();
    assert!(report.changed);
    let inbox = rows(&store, Scope::Inboxes);
    let names: Vec<&str> = inbox.iter().map(|r| r.subject.as_str()).collect();
    assert_eq!(
        names,
        ["Letter 8", "Letter 7", "Letter 6", "Letter 5", "Letter 4", "Letter 1", "Long ago"]
    );
    assert_eq!(inbox[0].snippet, "The words of Letter 8.");
    assert!(!inbox[5].unread && inbox[4].unread);
    // Only the new one's text was asked for.
    assert_eq!(o.asked_for("/me/messages/"), 1);
}

/// Outlook keeps a draft's id while it is written on, and when it is sent.
#[tokio::test]
async fn a_draft_is_read_again_when_it_is_written_on_and_leaves_when_it_is_sent() {
    let (store, o) = (a_store(), a_mailbox());
    o.change("d1", |l| l.draft = true);
    o.folder("gone", "An old folder", Some("del"));
    o.letter("g1", "gone", "2026-12-05", "Long thrown away");
    read(&store, &o).await.unwrap();
    // A folder in the bin isn't listed, nor is what is in it.
    assert_eq!(store::folder_rows(&store.conn).unwrap()[SOURCE].len(), 8);

    o.change("d1", |l| l.subject = "A whole draft".into());
    o.write("dr", json!({"id": "d1", "isRead": true}));
    read(&store, &o).await.unwrap();
    let drafts = rows(&store, folder(&store, "Drafts"));
    assert_eq!(drafts.len(), 1);
    assert_eq!(drafts[0].subject, "A whole draft");
    assert_eq!(drafts[0].snippet, "The words of A whole draft.");

    o.change("d1", |l| {
        l.draft = false;
        l.subject = "As it was sent".into();
    });
    o.move_to("d1", "out");
    read(&store, &o).await.unwrap();
    assert!(rows(&store, folder(&store, "Drafts")).is_empty());
    let sent = rows(&store, folder(&store, "Sent"));
    assert_eq!(sent[1].snippet, "The words of As it was sent.");
}

/// A mail that moves is the same mail: one that was opened in PM doesn't turn up unread, whichever of the
/// two folders PM looks at first.
#[tokio::test]
async fn a_moved_mail_stays_opened() {
    let (store, o) = (a_store(), a_mailbox());
    read(&store, &o).await.unwrap();
    let opened = |subject: &str| {
        let row = rows(&store, Scope::Everything)
            .into_iter()
            .find(|r| r.subject == subject)
            .unwrap();
        (row.id, row.unread)
    };
    store::put_opened(&store.conn, opened("Letter 5").0, true).unwrap();
    store::put_opened(&store.conn, opened("The flat").0, true).unwrap();
    // Out of the inbox, which is read first, and into it.
    o.move_to("m5", "trips");
    o.move_to("p1", "in");
    read(&store, &o).await.unwrap();
    assert_eq!(subjects(&store, folder(&store, "Trips")), ["Letter 5"]);
    assert!(subjects(&store, Scope::Inboxes).contains(&"The flat".to_string()));
    assert!(subjects(&store, folder(&store, "Trips/Porto")).is_empty());
    assert!(!opened("Letter 5").1 && !opened("The flat").1);
    // Marked unread in PM, of which Microsoft isn't told, it stays so too.
    o.mark_read("m4", true);
    read(&store, &o).await.unwrap();
    store::put_opened(&store.conn, opened("Letter 4").0, false).unwrap();
    o.move_to("m4", "trips");
    read(&store, &o).await.unwrap();
    assert!(opened("Letter 4").1);
    assert_eq!(subjects(&store, Scope::Everything).len(), 10);
}

#[tokio::test]
async fn a_forgotten_place_is_read_from_the_start_without_losing_or_doubling() {
    let (store, o) = (a_store(), a_mailbox());
    read(&store, &o).await.unwrap();
    o.delete("m2");
    o.mark_read("m1", true);
    o.letter("m8", "in", "2026-12-28", "Letter 8");
    o.forgotten.set(o.happened.borrow().len());
    read(&store, &o).await.unwrap();
    let inbox = rows(&store, Scope::Inboxes);
    let names: Vec<&str> = inbox.iter().map(|r| r.subject.as_str()).collect();
    assert_eq!(
        names,
        [
            "Letter 8", "Letter 7", "Letter 6", "Letter 5", "Letter 4", "Letter 3", "Letter 1",
            "Long ago"
        ]
    );
    assert!(!inbox[6].unread);
    // The texts PM has aren't asked for again, but for a draft's: it may have been written on.
    assert_eq!(o.asked_for("/me/messages/m8"), 1);
    assert_eq!(o.asked_for("/me/messages/"), 2);
}

/// A change that names only what changed, of a mail PM hasn't got.
#[tokio::test]
async fn half_a_mail_is_asked_for_whole() {
    let (store, o) = (a_store(), a_mailbox());
    read(&store, &o).await.unwrap();
    o.letter("m9", "in", "2026-12-28", "Letter 9");
    o.happened.borrow_mut().pop();
    o.mark_read("m9", false);
    o.write("in", json!({"id": "never", "isRead": true}));
    read(&store, &o).await.unwrap();
    assert_eq!(subjects(&store, Scope::Inboxes)[0], "Letter 9");
    assert_eq!(subjects(&store, Scope::Inboxes).len(), 9);
}

#[tokio::test]
async fn a_pass_without_time_goes_on_where_it_stopped() {
    let (store, o) = (a_store(), a_mailbox());
    let late = Instant::now() - Duration::from_secs(1);
    let report = pass_until(&store, &Client::new(&o), SOURCE, now(), late)
        .await
        .unwrap();
    assert!(report.more);
    let coming = || -> usize {
        let rows = &store::folder_rows(&store.conn).unwrap()[SOURCE];
        rows.iter().filter(|f| f.coming).count()
    };
    assert_eq!(coming(), 8);
    // Stopped after the first page: the next pass begins with the second.
    *o.refuse.borrow_mut() = Some(("skiptoken".into(), 1, 500, None));
    assert_eq!(read(&store, &o).await, Err(MailError::Busy));
    assert_eq!(subjects(&store, Scope::Inboxes).len(), 3);
    read(&store, &o).await.unwrap();
    assert_eq!(o.asked_for("mailFolders/in/messages/delta?%24select"), 0);
    assert_eq!(subjects(&store, Scope::Inboxes).len(), 8);
    assert_eq!(coming(), 0);
    let all = o.letters.borrow().len();
    let said = store.copied.borrow().clone();
    assert_eq!((said[0].have, said[0].of), (0, all));
    assert_eq!(said.last().map(|p| (p.have, p.work)), Some((all, 0)));
    // After that, a look for new mail is no copying.
    store.copied.borrow_mut().clear();
    o.letter("m8", "in", "2026-12-28", "Letter 8");
    read(&store, &o).await.unwrap();
    assert!(store.copied.borrow().is_empty());
}

#[tokio::test]
async fn a_short_wait_is_sat_out_and_a_long_one_ends_the_pass() {
    let (store, o) = (a_store(), a_mailbox());
    *o.refuse.borrow_mut() = Some(("/delta".into(), 1, 429, Some(0)));
    read(&store, &o).await.unwrap();
    o.letter("m8", "in", "2026-12-28", "Letter 8");
    *o.refuse.borrow_mut() = Some(("/delta".into(), 1, 429, Some(600)));
    assert_eq!(read(&store, &o).await, Err(MailError::Busy));
}

/// One mail Outlook can't hand over doesn't keep the rest from being read; many are Outlook's trouble.
#[tokio::test]
async fn one_odd_mail_holds_nothing_up() {
    let (store, o) = (a_store(), a_mailbox());
    *o.refuse.borrow_mut() = Some(("/me/messages/m7".into(), 9, 400, None));
    read(&store, &o).await.unwrap();
    let inbox = rows(&store, Scope::Inboxes);
    assert!(inbox[0].snippet.is_empty() && !inbox[1].snippet.is_empty());
    // It is asked for again the next time.
    *o.refuse.borrow_mut() = None;
    read(&store, &o).await.unwrap();
    assert_eq!(
        rows(&store, Scope::Inboxes)[0].snippet,
        "The words of Letter 7."
    );

    let (store, o) = (a_store(), a_mailbox());
    *o.refuse.borrow_mut() = Some(("/me/messages/".into(), 99, 400, None));
    assert!(matches!(read(&store, &o).await, Err(MailError::Failed(_))));
}

/// Google says "nothing here" with status 204 and no words, and an account stopped over it.
#[tokio::test]
async fn an_empty_list_may_come_as_nothing_at_all() {
    for list in ["/attachments", "/childFolders"] {
        let (store, o) = (a_store(), a_mailbox());
        o.change("m7", |l| l.file = true);
        *o.refuse.borrow_mut() = Some((list.into(), 99, 204, None));
        read(&store, &o).await.unwrap();
        let left = o.refuse.borrow().as_ref().unwrap().1;
        assert!(left < 99, "{list} was never asked for");
        let inbox = rows(&store, Scope::Inboxes);
        assert_eq!(inbox.len(), 8);
        assert_eq!(inbox[0].snippet, "The words of Letter 7.");
    }
}

#[tokio::test]
async fn a_folder_that_goes_takes_its_mail_and_no_answer_takes_nothing() {
    let (store, o) = (a_store(), a_mailbox());
    read(&store, &o).await.unwrap();
    o.folders.borrow_mut().retain(|(id, ..)| id != "porto");
    read(&store, &o).await.unwrap();
    assert_eq!(subjects(&store, Scope::Everything).len(), 9);
    *o.refuse.borrow_mut() = Some(("mailFolders".into(), 1, 401, None));
    assert_eq!(read(&store, &o).await, Err(MailError::SignedOut));
    // Without an inbox there is no mailbox, and PM keeps what it has.
    o.folders.borrow_mut().retain(|(id, ..)| id != "in");
    assert_eq!(read(&store, &o).await, Err(NO_MAILBOX));
    assert_eq!(subjects(&store, Scope::Everything).len(), 9);
}

#[tokio::test]
async fn a_mails_mailing_list_is_kept_with_its_text() {
    let (store, o) = (a_store(), a_mailbox());
    read(&store, &o).await.unwrap();
    let lists: Vec<Option<String>> = store
        .conn
        .prepare(
            "SELECT list_id FROM mail_messages WHERE remote_id IN ('m7', 'old') ORDER BY remote_id",
        )
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap();
    assert_eq!(lists, [Some("news.example.org".to_string()), None]);
}

fn threads(store: &TestStore) -> Vec<(String, String)> {
    store
        .conn
        .prepare("SELECT subject, thread FROM mail_messages WHERE thread <> '' ORDER BY subject")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap()
}

#[tokio::test]
async fn a_conversation_is_the_one_outlook_names() {
    let (store, o) = (a_store(), a_mailbox());
    o.letter("s2", "out", "2026-12-20", "Re: Letter 7");
    read(&store, &o).await.unwrap();
    let all = threads(&store);
    assert_eq!(all.len(), 14);
    let of = |subject: &str| &all.iter().find(|(s, _)| s == subject).unwrap().1;
    assert_eq!(of("Re: Letter 7"), of("Letter 7"));
    assert_ne!(of("Letter 6"), of("Letter 7"));
    // Mail from before PM kept that: a few are asked one by one, many by one list.
    for (which, asked) in [("subject LIKE '%Letter 7'", (2, 0)), ("1", (0, 1))] {
        let forget = format!("UPDATE mail_messages SET thread = NULL WHERE {which}");
        store.conn.execute(&forget, []).unwrap();
        if which == "1" {
            for n in 0..FEW {
                let id = format!("n{n}");
                o.letter(&id, "arc", "2025-01-01", &format!("Older {n}"));
            }
            read(&store, &o).await.unwrap();
            store.conn.execute(&forget, []).unwrap();
        }
        o.asked.borrow_mut().clear();
        assert!(read(&store, &o).await.unwrap().changed);
        assert_eq!(
            (o.asked_for("/me/messages/"), o.asked_for("/me/messages?")),
            asked
        );
        assert_eq!(threads(&store)[..2].len(), 2);
        assert!(!read(&store, &o).await.unwrap().changed);
    }
}
