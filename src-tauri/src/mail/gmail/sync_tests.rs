// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Gmail pass and the store together, against a made-up mailbox that answers as Gmail's API does.

use std::cell::{Cell, RefCell};
use std::time::Duration;

use base64::Engine;
use rusqlite::Connection;
use serde_json::{json, Value};

use super::*;
use crate::error::Result;
use crate::mail::gmail::change::{Change, What};
use crate::mail::gmail::Answer;
use crate::mail::store::{MailRow, Scope, Wanted};

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
pub(in crate::mail) const SOURCE: &str = "gmail:mia@example.org";

pub(in crate::mail) struct TestStore {
    pub(in crate::mail) conn: Connection,
    told: Cell<u32>,
    copied: RefCell<Vec<Progress>>,
    /// The person pressed Refresh, and how often PM then had what is new.
    asked: Cell<bool>,
    looked: Cell<u32>,
    _dir: tempfile::TempDir,
}

impl Store for TestStore {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Step<T> {
        f(&self.conn).map_err(|e| panic!("the store: {e}"))
    }
    fn announce(&self) {
        self.told.set(self.told.get() + 1);
    }
    fn copied(&self, now: Progress) {
        self.copied.borrow_mut().push(now);
    }
    fn is_asked(&self) -> bool {
        self.asked.get()
    }
    fn looking(&self) {
        self.asked.set(false);
    }
    fn looked(&self) {
        self.looked.set(self.looked.get() + 1);
    }
}

pub(in crate::mail) fn a_store() -> TestStore {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    store::link_gmail(&conn, "mia@example.org", false, false).unwrap();
    TestStore {
        conn,
        told: Cell::new(0),
        copied: RefCell::default(),
        asked: Cell::new(false),
        looked: Cell::new(0),
        _dir: dir,
    }
}

pub(in crate::mail) fn now() -> DateTime<Utc> {
    "2026-12-29T12:00:00Z".parse().unwrap()
}

#[derive(Clone)]
pub(in crate::mail) struct Letter {
    id: String,
    labels: Vec<String>,
    at: i64,
    from: String,
    subject: String,
    words: String,
}

/// The conversation a mail is in: that of its subject.
fn talk(subject: &str) -> String {
    format!("t-{}", subject.trim_start_matches("Re: ").replace(' ', "-"))
}

/// A mailbox at Gmail. Every change goes through [`Gmail::happen`], which writes its history.
#[derive(Default)]
pub(in crate::mail) struct Gmail {
    pub(in crate::mail) labels: RefCell<Vec<(String, String)>>,
    letters: RefCell<Vec<Letter>>,
    history: RefCell<Vec<Value>>,
    /// History before this is forgotten.
    forgotten: Cell<usize>,
    pub(in crate::mail) asked: RefCell<Vec<String>>,
    /// Refuse to change anything, with this status and these words.
    pub(in crate::mail) no_changes: Cell<Option<(u16, &'static str)>>,
    /// What to answer instead, where the question holds these words.
    odd: RefCell<Vec<(String, u16, String)>>,
    /// Refuse everything after so many questions, with this status.
    refuse_after: Cell<Option<(usize, u16)>>,
    /// Say that it is too much to so many questions, after so many.
    too_much: Cell<Option<(usize, usize)>>,
    /// A mail that comes when so many questions were asked.
    comes: Cell<Option<(usize, &'static str)>>,
    /// Mails that Gmail leaves out of a conversation.
    unsaid: RefCell<Vec<String>>,
}

/// A mail as Gmail writes it.
fn said(l: &Letter, whole: bool, history: usize) -> Value {
    let mut out = json!({
        "id": l.id, "threadId": talk(&l.subject), "labelIds": l.labels, "internalDate": (l.at * 1000).to_string(),
        "historyId": history.to_string(),
        "payload": {"mimeType": "text/plain", "headers": [
            {"name": "From", "value": l.from},
            {"name": "Subject", "value": l.subject},
        ]}
    });
    if whole {
        let words = base64::engine::general_purpose::URL_SAFE.encode(&l.words);
        out["payload"]["body"] = json!({"size": l.words.len(), "data": words});
    }
    out
}

impl Gmail {
    pub(in crate::mail) fn letter(&self, id: &str, day: &str, subject: &str, labels: &[&str]) {
        self.letter_from("Ann <ann@example.org>", id, day, subject, labels);
    }

    pub(in crate::mail) fn letter_from(
        &self,
        from: &str,
        id: &str,
        day: &str,
        subject: &str,
        labels: &[&str],
    ) {
        let at: DateTime<Utc> = format!("{day}T09:00:00Z").parse().unwrap();
        self.letters.borrow_mut().push(Letter {
            id: id.into(),
            labels: labels.iter().map(|l| l.to_string()).collect(),
            at: at.timestamp(),
            from: from.into(),
            subject: subject.into(),
            words: format!("The words of {subject}."),
        });
        self.history
            .borrow_mut()
            .push(json!({"messagesAdded": [{"message": {"id": id}}]}));
    }

    pub(in crate::mail) fn happen(&self, id: &str, on: &[&str], off: &[&str]) {
        let mut letters = self.letters.borrow_mut();
        let letter = letters.iter_mut().find(|l| l.id == id).unwrap();
        letter.labels.retain(|l| !off.contains(&l.as_str()));
        letter.labels.extend(on.iter().map(|l| l.to_string()));
        let mut happened = json!({});
        for (what, list) in [("labelsAdded", on), ("labelsRemoved", off)] {
            if !list.is_empty() {
                happened[what] = json!([{"message": {"id": id}, "labelIds": list}]);
            }
        }
        self.history.borrow_mut().push(happened);
    }

    pub(in crate::mail) fn delete(&self, id: &str) {
        self.letters.borrow_mut().retain(|l| l.id != id);
        self.history
            .borrow_mut()
            .push(json!({"messagesDeleted": [{"message": {"id": id}}]}));
    }

    pub(in crate::mail) fn asked_for(&self, part: &str) -> usize {
        let asked = self.asked.borrow();
        asked.iter().filter(|a| a.contains(part)).count()
    }

    fn answer(&self, path: &str, query: &[(&str, &str)]) -> (u16, Value) {
        let get = |k: &str| query.iter().find(|(n, _)| *n == k).map(|(_, v)| *v);
        // Pages of three, to have some.
        let page = |all: Vec<Value>, name: &str| {
            let from: usize = get("pageToken").map_or(0, |t| t.parse().unwrap());
            let most = get("maxResults").unwrap().parse::<usize>().unwrap().min(3);
            let mut out = json!({});
            let some: Vec<Value> = all.iter().skip(from).take(most).cloned().collect();
            if !some.is_empty() {
                out[name] = json!(some);
            }
            if from + most < all.len() {
                out["nextPageToken"] = json!((from + most).to_string());
            }
            out
        };
        let letters = self.letters.borrow();
        let has = |l: &Letter, label: &str| l.labels.iter().any(|x| x == label);
        match path {
            "labels" => {
                let own = [
                    "INBOX",
                    "SENT",
                    "DRAFT",
                    "SPAM",
                    "TRASH",
                    "UNREAD",
                    "STARRED",
                    "IMPORTANT",
                ];
                let mut all: Vec<Value> = own
                    .iter()
                    .map(|l| json!({"id": l, "name": l, "type": "system"}))
                    .collect();
                all.extend(
                    self.labels
                        .borrow()
                        .iter()
                        .map(|(id, name)| json!({"id": id, "name": name, "type": "user"})),
                );
                (200, json!({"labels": all}))
            }
            "messages" => {
                let since: Option<i64> =
                    get("q").map(|q| q.strip_prefix("after:").unwrap().parse().unwrap());
                let mut found: Vec<&Letter> = letters
                    .iter()
                    .filter(|l| {
                        get("includeSpamTrash") == Some("true")
                            || !has(l, "TRASH") && !has(l, "SPAM")
                    })
                    .filter(|l| get("labelIds").is_none_or(|x| has(l, x)))
                    .filter(|l| since.is_none_or(|s| l.at >= s))
                    .collect();
                found.sort_by_key(|l| std::cmp::Reverse(l.at));
                let ids = found
                    .iter()
                    .map(|l| json!({"id": l.id, "threadId": talk(&l.subject)}))
                    .collect();
                (200, page(ids, "messages"))
            }
            "history" => {
                let from: usize = get("startHistoryId").unwrap().parse().unwrap();
                if from < self.forgotten.get() {
                    return (404, json!({}));
                }
                let history = self.history.borrow();
                let mut out = page(history[from..].to_vec(), "history");
                out["historyId"] = json!(history.len().to_string());
                (200, out)
            }
            _ if path.starts_with("threads/") => {
                let id = path.trim_start_matches("threads/");
                assert_eq!(get("format"), Some("metadata"));
                let unsaid = self.unsaid.borrow();
                let of_it: Vec<Value> = letters
                    .iter()
                    .filter(|l| talk(&l.subject) == id && !unsaid.contains(&l.id))
                    .map(|l| {
                        let question = format!("messages/{}?", l.id);
                        let odd = self.odd.borrow();
                        // One PM can't read by itself, it can't read here either.
                        match odd.iter().any(|(part, ..)| question.starts_with(part)) {
                            true => json!({"id": [l.id]}),
                            false => said(l, false, 0),
                        }
                    })
                    .collect();
                (200, json!({"id": id, "messages": of_it}))
            }
            _ => {
                let id = path.strip_prefix("messages/").expect("a path PM may ask");
                let Some(l) = letters.iter().find(|l| l.id == id) else {
                    return (404, json!({}));
                };
                let whole = get("format") == Some("full");
                (200, said(l, whole, self.history.borrow().len()))
            }
        }
    }
}

impl Gmail {
    /// The labels a mail wears, or none when it isn't there.
    pub(in crate::mail) fn worn(&self, id: &str) -> Vec<String> {
        let letters = self.letters.borrow();
        let mut worn = letters
            .iter()
            .find(|l| l.id == id)
            .map(|l| l.labels.clone())
            .unwrap_or_default();
        worn.sort();
        worn
    }

    fn relabel(&self, ids: &[&str], body: &Value) -> (u16, &'static str) {
        let list = |key: &str| -> Vec<String> {
            let ids = body[key].as_array().unwrap();
            ids.iter()
                .map(|l| l.as_str().unwrap().to_string())
                .collect()
        };
        let (on, off) = (list("addLabelIds"), list("removeLabelIds"));
        let known = |l: &String| {
            ["INBOX", "UNREAD", "TRASH"].contains(&l.as_str())
                || self.labels.borrow().iter().any(|(id, _)| id == l)
        };
        if !on.iter().chain(&off).all(known) {
            return (400, r#"{"error":{"message":"labelId not found"}}"#);
        }
        let there = |id: &&str| self.letters.borrow().iter().any(|l| l.id == **id);
        if !ids.iter().all(there) {
            return (404, "");
        }
        for id in ids {
            // Only what changes anything is history.
            let worn = self.worn(id);
            let on: Vec<&str> = on.iter().map(String::as_str).collect();
            let off: Vec<&str> = off.iter().map(String::as_str).collect();
            let has = |l: &&str| worn.iter().any(|w| w == l);
            let on: Vec<&str> = on.into_iter().filter(|l| !has(l)).collect();
            let off: Vec<&str> = off.into_iter().filter(has).collect();
            if !on.is_empty() || !off.is_empty() {
                self.happen(id, &on, &off);
            }
        }
        // Empty, as the answer to a change of many is.
        (200, "")
    }
}

impl Change for &Gmail {
    async fn change(&self, what: What<'_>, body: &Value) -> Answer<(u16, String)> {
        self.asked.borrow_mut().push(format!("{what:?} {body}"));
        if let Some((status, words)) = self.no_changes.get() {
            return Ok((status, words.into()));
        }
        Ok(match what {
            What::One(id) => match self.relabel(&[id], body) {
                (200, _) => (
                    200,
                    json!({"id": id, "labelIds": self.worn(id)}).to_string(),
                ),
                (status, words) => (status, words.into()),
            },
            What::Many => {
                let ids: Vec<&str> = body["ids"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|id| id.as_str().unwrap())
                    .collect();
                let (status, words) = self.relabel(&ids, body);
                (if status == 200 { 204 } else { status }, words.into())
            }
            What::NewLabel => {
                let name = body["name"].as_str().unwrap().to_string();
                let mut labels = self.labels.borrow_mut();
                if ["spam", "drafts"].contains(&name.as_str()) {
                    (400, json!({}).to_string())
                } else if labels.iter().any(|(_, n)| *n == name) {
                    (409, json!({}).to_string())
                } else {
                    let id = format!("Label_{}", labels.len() + 1);
                    labels.push((id.clone(), name));
                    (200, json!({"id": id}).to_string())
                }
            }
        })
    }
}

impl Ask for &Gmail {
    async fn get(&self, path: &str, query: &[(&str, &str)]) -> Answer<(u16, String)> {
        let words: Vec<String> = query.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let n = {
            let mut asked = self.asked.borrow_mut();
            asked.push(format!("{path}?{}", words.join("&")));
            asked.len()
        };
        if let Some((_, id)) = self.comes.get().filter(|(at, _)| n >= *at) {
            self.comes.set(None);
            self.letter(id, "2026-12-29", "Just in", &["INBOX"]);
        }
        if self
            .too_much
            .get()
            .is_some_and(|(after, times)| n > after && n <= after + times)
        {
            return Ok((429, String::new()));
        }
        if let Some((_, status)) = self.refuse_after.get().filter(|(after, _)| n > *after) {
            return Ok((status, String::new()));
        }
        let question = format!("{path}?{}", words.join("&"));
        let odd = self.odd.borrow();
        if let Some((_, status, body)) = odd.iter().find(|(part, ..)| question.contains(part)) {
            return Ok((*status, body.clone()));
        }
        let (status, body) = self.answer(path, query);
        // As Gmail does it: an empty page is status 204, with no body at all.
        let empty = body.as_object().is_some_and(serde_json::Map::is_empty);
        Ok(match (status, empty) {
            (200, true) => (204, String::new()),
            (_, true) => (status, String::new()),
            _ => (status, body.to_string()),
        })
    }
}

pub(in crate::mail) async fn read(store: &TestStore, gmail: &Gmail) -> Step<Report> {
    gmail.asked.borrow_mut().clear();
    pass(store, &mut Client::new(gmail).copying(), SOURCE, now()).await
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

/// The folder a label became, by its name.
pub(in crate::mail) fn folder(store: &TestStore, name: &str) -> Scope {
    let folders = store::folder_rows(&store.conn).unwrap();
    let id = folders[SOURCE].iter().find(|f| f.name == name).unwrap().id;
    Scope::Folder { id }
}

pub(in crate::mail) fn a_mailbox() -> Gmail {
    let gmail = Gmail::default();
    gmail
        .labels
        .borrow_mut()
        .push(("Label_1".into(), "Boat".into()));
    gmail.letter("a1", "2026-03-01", "Old plans", &["Label_1"]);
    gmail.letter("a2", "2026-12-20", "Winter storage", &["INBOX", "Label_1"]);
    gmail.letter("a3", "2026-12-27", "Dinner", &["SENT"]);
    gmail.letter(
        "a4",
        "2026-12-28",
        "Boiler",
        &["INBOX", "UNREAD", "STARRED"],
    );
    gmail.letter("a5", "2026-12-28", "Half a thought", &["DRAFT"]);
    gmail.letter("a6", "2026-12-28", "You won", &["SPAM", "UNREAD"]);
    gmail
}

#[tokio::test(start_paused = true)]
async fn a_mailbox_is_read_once_and_each_mail_stands_once() {
    let (store, gmail) = (a_store(), a_mailbox());
    let report = read(&store, &gmail).await.unwrap();
    assert!(report.changed && !report.more);
    assert_eq!(
        subjects(&store, Scope::Everything),
        ["Boiler", "Dinner", "Winter storage", "Old plans"]
    );
    assert_eq!(
        subjects(&store, Scope::Inboxes),
        ["Boiler", "Winter storage"]
    );
    assert_eq!(
        subjects(&store, folder(&store, "Boat")),
        ["Winter storage", "Old plans"]
    );
    assert_eq!(subjects(&store, folder(&store, "Sent")), ["Dinner"]);
    assert_eq!(subjects(&store, folder(&store, "All mail")).len(), 4);

    let inbox = rows(&store, Scope::Inboxes);
    assert!(inbox[0].unread && inbox[0].flagged && !inbox[1].unread);
    assert_eq!(inbox[0].snippet, "The words of Boiler.");
    assert_eq!(
        (inbox[1].folder.as_str(), &inbox[1].labels[..]),
        ("Inbox", &["Boat".to_string()][..])
    );
    // Of a mail from before PM keeps texts, who and what: its words are asked for when it is opened.
    let old = rows(&store, folder(&store, "Boat")).pop().unwrap();
    assert_eq!((old.snippet.as_str(), old.folder.as_str()), ("", "Boat"));
    let (mail, at) = store::mail(&store.conn, old.id).unwrap().unwrap();
    assert!(mail.text.is_none());
    assert_eq!(at.unwrap().remote_id.as_deref(), Some("a1"));
    // The phone's notifications know a mail by Gmail's id alone.
    let numbered = |of: &str, id: &str| store::numbered(&store.conn, of, id).unwrap();
    assert_eq!(numbered("Mia@example.org", "a1"), Some(old.id));
    assert_eq!(numbered("mia@example.org", "nothing"), None);
    assert_eq!(numbered("sam@example.org", "a1"), None);
    // The recent ones in full, the old one and the spam by their headers alone.
    assert_eq!(gmail.asked_for("format=full"), 4);
    assert_eq!(gmail.asked_for("format=metadata"), 2);
    // Spam and drafts are in their own folders, and in no other list.
    assert_eq!(subjects(&store, folder(&store, "Spam")), ["You won"]);
    assert_eq!(
        subjects(&store, folder(&store, "Drafts")),
        ["Half a thought"]
    );
    assert!(subjects(&store, folder(&store, "Bin")).is_empty());
    let starred = Scope::Flagged {
        source_id: Some(SOURCE.into()),
    };
    assert_eq!(subjects(&store, starred), ["Boiler"]);

    // Nothing happened since: two small questions, and nothing to show.
    let told = store.told.get();
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(report, Report::default());
    assert_eq!((gmail.asked.borrow().len(), store.told.get()), (2, told));
}

#[tokio::test(start_paused = true)]
async fn what_happens_at_gmail_happens_here() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();

    gmail.letter("b1", "2026-12-29", "Tickets", &["INBOX", "UNREAD"]);
    gmail.happen("a4", &["Label_1"], &["INBOX", "UNREAD", "STARRED"]);
    gmail.happen("a2", &["TRASH"], &["INBOX"]);
    gmail.happen("a6", &["INBOX"], &["SPAM"]);
    gmail.delete("a3");
    // New, and gone again before PM looked.
    gmail.letter("b2", "2026-12-29", "Never mind", &["INBOX"]);
    gmail.delete("b2");
    assert!(read(&store, &gmail).await.unwrap().changed);
    assert_eq!(subjects(&store, Scope::Inboxes), ["Tickets", "You won"]);
    assert_eq!(
        subjects(&store, folder(&store, "Boat")),
        ["Boiler", "Old plans"]
    );
    let filed = &rows(&store, folder(&store, "Boat"))[0];
    assert!(!filed.unread && !filed.flagged);
    assert_eq!(subjects(&store, folder(&store, "Bin")), ["Winter storage"]);
    assert!(subjects(&store, folder(&store, "Spam")).is_empty());
    // Only the new one and the one that is no spam after all: not the one that went to the bin, nor the
    // one already gone again.
    assert_eq!(gmail.asked_for("format=full"), 2);

    // Read in PM, then marked unread at Gmail: unread again.
    let id = rows(&store, Scope::Inboxes)[0].id;
    store::put_opened(&store.conn, id, true).unwrap();
    gmail.happen("b1", &[], &["UNREAD"]);
    read(&store, &gmail).await.unwrap();
    gmail.happen("b1", &["UNREAD"], &[]);
    read(&store, &gmail).await.unwrap();
    assert!(rows(&store, Scope::Inboxes)[0].unread);

    // Out of the bin: back.
    gmail.happen("a2", &["INBOX"], &["TRASH"]);
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, Scope::Inboxes).len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_label_made_a_moment_ago_and_one_that_went() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    // The label list PM read had no such label; the mail that came with the next question has.
    let mut client = Client::new(&gmail);
    let labels = client.labels().await.unwrap();
    let known = store::put_labels(&store.conn, SOURCE, &labels).unwrap();
    assert!(!known.has("Label_2"));
    gmail
        .labels
        .borrow_mut()
        .push(("Label_2".into(), "Trips/Oslo".into()));
    gmail.letter("b1", "2026-12-29", "Tickets", &["Label_2"]);
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, folder(&store, "Trips/Oslo")), ["Tickets"]);

    // Renamed, then removed: the folder goes, and its mail is still in All mail.
    gmail.labels.borrow_mut()[1].1 = "Oslo".into();
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, folder(&store, "Oslo")), ["Tickets"]);
    gmail.labels.borrow_mut().remove(1);
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, folder(&store, "All mail"))[0], "Tickets");
    assert_eq!(store::folder_rows(&store.conn).unwrap()[SOURCE].len(), 7);
}

#[tokio::test(start_paused = true)]
async fn where_the_history_was_forgotten_the_lists_are_compared() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    gmail.delete("a2");
    gmail.happen("a4", &["Label_1"], &["UNREAD", "INBOX"]);
    gmail.happen("a3", &["STARRED"], &[]);
    gmail.letter("b1", "2026-12-29", "Tickets", &["INBOX"]);
    gmail.forgotten.set(gmail.history.borrow().len());
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, Scope::Inboxes), ["Tickets"]);
    assert_eq!(
        subjects(&store, folder(&store, "Boat")),
        ["Boiler", "Old plans"]
    );
    assert!(rows(&store, folder(&store, "Sent"))[0].flagged);
    assert!(!rows(&store, folder(&store, "Boat"))[0].unread);
    // Only the new mail was fetched again.
    assert_eq!(gmail.asked_for("format=full"), 1);
}

#[tokio::test(start_paused = true)]
async fn a_pass_that_stops_leaves_what_it_got_and_the_next_goes_on() {
    let (store, gmail) = (a_store(), a_mailbox());
    // Refused in the middle of the mails.
    gmail.refuse_after.set(Some((17, 429)));
    assert_eq!(read(&store, &gmail).await, Err(MailError::Busy));
    let copied = || -> usize {
        store
            .conn
            .query_row("SELECT COUNT(*) FROM mail_messages", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap() as usize
    };
    let got = copied();
    assert!((1..6).contains(&got), "{got}");
    gmail.refuse_after.set(None);
    // New mail comes before the rest of the old.
    gmail.letter("b1", "2026-12-29", "Tickets", &["INBOX"]);
    read(&store, &gmail).await.unwrap();
    assert_eq!(rows(&store, Scope::Everything).len(), 5);
    assert_eq!(copied(), 7);
    assert_eq!(
        gmail.asked_for("format=full") + gmail.asked_for("format=metadata"),
        7 - got
    );

    // Its time is up at once: it says that there is more.
    let store = a_store();
    let mut client = Client::new(&gmail);
    let report = pass_until(&store, &mut client, SOURCE, now(), Instant::now())
        .await
        .unwrap();
    assert!(report.more && !report.changed);
    read(&store, &gmail).await.unwrap();
    assert_eq!(rows(&store, Scope::Everything).len(), 5);
}

/// Which folders of the account may still get mail that is there already.
fn coming(store: &TestStore) -> Vec<String> {
    let rows = &store::folder_rows(&store.conn).unwrap()[SOURCE];
    let still = rows.iter().filter(|f| f.coming);
    still.map(|f| f.name.clone()).collect()
}

/// There can be hours of old mail. Spam, the bin and drafts don't wait for it.
#[tokio::test(start_paused = true)]
async fn the_old_mail_comes_last_and_the_page_hears_how_far_it_is() {
    let (store, gmail) = (a_store(), a_mailbox());
    for n in 0..30 {
        gmail.letter(
            &format!("o{n}"),
            "2025-03-01",
            &format!("Long ago {n}"),
            &[],
        );
    }
    gmail.letter("s1", "2025-03-01", "Old spam", &["SPAM"]);
    gmail.letter("d1", "2025-03-01", "Old draft", &["DRAFT"]);
    // Refused in the middle of the old mail.
    gmail.refuse_after.set(Some((50, 429)));
    assert_eq!(read(&store, &gmail).await, Err(MailError::Busy));
    let old = rows(&store, Scope::Everything);
    let old = old
        .iter()
        .filter(|r| r.subject.starts_with("Long ago"))
        .count();
    assert!(old > 0 && old < 30, "{old}");
    assert_eq!(
        subjects(&store, folder(&store, "Spam")),
        ["You won", "Old spam"]
    );
    assert_eq!(subjects(&store, folder(&store, "Drafts")).len(), 2);
    assert_eq!(coming(&store), ["Inbox", "Sent", "Boat", "All mail"]);
    let said = store.copied.borrow().clone();
    // Four recent mails count three times.
    assert_eq!(
        said[0],
        Progress {
            have: 0,
            of: 38,
            work: 46
        }
    );
    assert!(said
        .windows(2)
        .all(|w| w[0].have <= w[1].have && w[0].work >= w[1].work));

    gmail.refuse_after.set(None);
    read(&store, &gmail).await.unwrap();
    assert!(coming(&store).is_empty());
    let last = *store.copied.borrow().last().unwrap();
    assert_eq!((last.have, last.of, last.work), (38, 38, 0));
    // With all of it here, a look for new mail is no copying.
    store.copied.borrow_mut().clear();
    gmail.letter("b1", "2026-12-29", "Tickets", &["INBOX"]);
    read(&store, &gmail).await.unwrap();
    assert!(store.copied.borrow().is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_empty_mailbox_is_read_and_filled_later() {
    let (store, gmail) = (a_store(), Gmail::default());
    assert_eq!(read(&store, &gmail).await, Ok(Report::default()));
    assert!(subjects(&store, Scope::Everything).is_empty());
    gmail.letter("a1", "2026-12-29", "Hello", &["INBOX"]);
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, Scope::Inboxes), ["Hello"]);
}

#[tokio::test(start_paused = true)]
async fn a_large_mailbox_is_read_at_googles_pace() {
    let (store, gmail) = (a_store(), Gmail::default());
    for n in 0..200 {
        gmail.letter(&format!("m{n}"), "2026-12-28", "One of many", &["INBOX"]);
    }
    let start = tokio::time::Instant::now();
    read(&store, &gmail).await.unwrap();
    let took = start.elapsed();
    assert!(
        took > Duration::from_secs(100) && took < Duration::from_secs(200),
        "{took:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn an_account_goes_with_all_that_was_its_own() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    // Beside an iCloud account, whose mail stays where it is.
    let sign_in = store::SignIn {
        address: "mia@icloud.com".into(),
        login: "mia".into(),
        files: false,
        sends: false,
        rules: false,
        name: String::new(),
        assistant: None,
        server: None,
        sends_by: None,
    };
    store::link(&store.conn, "mia@icloud.com", &sign_in).unwrap();
    let accounts = store::accounts(&store.conn).unwrap();
    let providers: Vec<_> = accounts.iter().map(|a| a.provider).collect();
    assert_eq!(providers, [store::Provider::Gmail, store::Provider::Icloud]);

    // Linked again, everything is still there.
    store::link_gmail(&store.conn, "Mia@Example.org", false, false).unwrap();
    assert_eq!(rows(&store, Scope::Everything).len(), 4);
    let count = |table: &str| -> i64 {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        store.conn.query_row(&sql, [], |r| r.get(0)).unwrap()
    };
    assert!(count("mail_labels") > 0);
    store::unlink_gmail(&store.conn, "mia@example.org").unwrap();
    for table in ["mail_messages", "mail_folders", "mail_labels"] {
        assert_eq!(count(table), 0, "{table}");
    }
    assert_eq!(store::accounts(&store.conn).unwrap().len(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_old_mail_is_filled_in_when_it_is_opened() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    let id = rows(&store, Scope::Everything).pop().unwrap().id;
    let mail = Client::new(&gmail).mail("a1", Much::Whole).await.unwrap();
    store::put_opened_gmail(&store.conn, id, &mail.shape(), None).unwrap();
    // Older than PM keeps texts: what is in it is known now, and its words are asked for each time.
    let (shown, at) = store::mail(&store.conn, id).unwrap().unwrap();
    assert!(shown.text.is_none() && at.is_some_and(|at| at.id == id));
    store::put_opened_gmail(&store.conn, id, &mail.shape(), Some(&mail.text())).unwrap();
    let (shown, _) = store::mail(&store.conn, id).unwrap().unwrap();
    assert_eq!(shown.text.as_deref(), Some("The words of Old plans."));
}

impl Gmail {
    fn answers_oddly(&self, part: &str, status: u16, body: &str) {
        let odd = (part.to_string(), status, body.to_string());
        self.odd.borrow_mut().push(odd);
    }
}

fn left_out(mails: usize, code: &str) -> LeftOut {
    LeftOut {
        mails,
        code: code.into(),
    }
}

#[tokio::test(start_paused = true)]
async fn one_mail_pm_cant_read_doesnt_hold_the_others_back() {
    let (store, gmail) = (a_store(), a_mailbox());
    // The newest one, asked for before the others, says neither its text nor who it is from.
    let refused = r#"{"error":{"message":"Lunch","errors":[{"reason":"failedPrecondition"}]}}"#;
    gmail.letter("c1", "2026-12-29", "Lunch", &["INBOX"]);
    gmail.answers_oddly("messages/c1?format=full", 400, refused);
    gmail.answers_oddly("messages/c1?format=metadata", 200, "[]");
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(rows(&store, Scope::Everything).len(), 4);
    let code = "mail-400-failedPrecondition";
    assert_eq!(report.left_out, left_out(1, code));
    // Not asked for again and again, but still said.
    gmail.letter("c2", "2026-12-29", "Tickets", &["INBOX"]);
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(gmail.asked_for("messages/c1?format=full"), 0);
    assert_eq!(report.left_out, left_out(1, code));
    assert_eq!(rows(&store, Scope::Everything).len(), 5);

    // Another version of PM tries it again.
    let home = store::put_labels(&store.conn, SOURCE, &[]).unwrap().home;
    let mut standing = store::standing(&store.conn, home).unwrap();
    standing.left_by = "0.0.1".into();
    store::put_standing(&store.conn, home, &standing).unwrap();
    gmail.odd.borrow_mut().clear();
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(report.left_out, LeftOut::default());
    assert_eq!(rows(&store, Scope::Everything).len(), 6);
}

#[tokio::test(start_paused = true)]
async fn a_mail_left_out_is_forgotten_when_it_is_deleted() {
    let (store, gmail) = (a_store(), a_mailbox());
    gmail.letter("c1", "2026-12-29", "Lunch", &["INBOX"]);
    gmail.answers_oddly("messages/c1?format=full", 400, "");
    gmail.answers_oddly("messages/c1?format=metadata", 400, "");
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(report.left_out, left_out(1, "mail-400"));
    gmail.delete("c1");
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(report.left_out.mails, 0);
}

#[tokio::test(start_paused = true)]
async fn a_mail_whose_text_cant_be_read_still_says_who_and_what() {
    let (store, gmail) = (a_store(), a_mailbox());
    gmail.letter("c1", "2026-12-29", "Lunch", &["INBOX"]);
    gmail.answers_oddly("messages/c1?format=full", 200, r#"{"id":"#);
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(report.left_out, LeftOut::default());
    let newest = &rows(&store, Scope::Inboxes)[0];
    assert_eq!(newest.subject, "Lunch");
    // Opening it asks for the text, and says what is wrong if it still can't be read.
    let (shown, _) = store::mail(&store.conn, newest.id).unwrap().unwrap();
    assert!(shown.text.is_none());
    let e = Client::new(&gmail).mail("c1", Much::Whole).await;
    let words = e.unwrap_err().words();
    assert!(words.contains("(code mail-json-cut)"), "{words}");
}

#[tokio::test(start_paused = true)]
async fn when_no_mail_can_be_read_the_pass_stops_and_leaves_none_out() {
    let (store, gmail) = (a_store(), Gmail::default());
    for n in 0..60 {
        gmail.letter(&format!("m{n}"), "2026-12-28", "One of many", &["INBOX"]);
    }
    gmail.answers_oddly("?format=full", 400, "");
    gmail.answers_oddly("?format=metadata", 400, "");
    let stopped = read(&store, &gmail).await.unwrap_err();
    assert!(stopped.words().contains("mail-400"));
    assert_eq!(gmail.asked_for("?format=full"), ODD_IN_A_ROW);
    gmail.odd.borrow_mut().clear();
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(report.left_out, LeftOut::default());
    assert_eq!(rows(&store, Scope::Everything).len(), 60);
}

#[tokio::test(start_paused = true)]
async fn a_history_or_a_label_pm_cant_read_is_gone_around() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    gmail.letter("b1", "2026-12-29", "Tickets", &["INBOX"]);
    gmail.happen("a3", &["STARRED"], &[]);
    gmail.answers_oddly("history?", 400, "");
    gmail.answers_oddly("labelIds=Label_1", 400, "");
    // The newest mail doesn't say where the history stands, the next one does.
    gmail.answers_oddly("messages/b1?format=minimal", 200, "{\"historyId\":[]}");
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, Scope::Inboxes)[0], "Tickets");
    assert!(rows(&store, folder(&store, "Sent"))[0].flagged);
    // What PM had of the label stays.
    assert!(!rows(&store, folder(&store, "Boat")).is_empty());
}

/// Any page can be empty: a mailbox without drafts, a label or an inbox with nothing in it, a history in
/// which nothing happened. Gmail answers each with status 204.
#[tokio::test(start_paused = true)]
async fn an_empty_page_is_an_answer() {
    let gmail = Gmail::default();
    gmail.letter("a1", "2026-01-05", "Hello", &["SENT"]);
    let mut client = Client::new(&gmail);
    for label in ["DRAFT", "INBOX", "Label_1"] {
        assert_eq!(client.ids(Which::Label(label)).await, Ok(vec![]), "{label}");
    }
    assert_eq!(
        client.ids(Which::Since(now().timestamp())).await,
        Ok(vec![])
    );
    gmail.answers_oddly("history?", 204, "");
    assert_eq!(client.events("1").await, Ok((vec![], "1".to_string())));
    // Where a mail was asked for, nothing is no answer.
    gmail.answers_oddly("messages/a1", 204, "");
    let e = client.mail("a1", Much::Whole).await.unwrap_err();
    assert!(e.words().contains("mail-missing"));
}

#[tokio::test(start_paused = true)]
async fn what_is_out_of_the_way_is_in_its_own_folder_alone() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    let labels = |store: &TestStore| -> i64 {
        let sql = "SELECT COUNT(*) FROM mail_labels l JOIN mail_messages m ON m.id = l.message_id \
                    WHERE m.remote_id = 'a2'";
        store.conn.query_row(sql, [], |r| r.get(0)).unwrap()
    };
    assert_eq!(labels(&store), 2);
    // Gmail leaves a deleted mail its labels. Here nothing that reads a label may meet it.
    gmail.happen("a2", &["TRASH"], &[]);
    read(&store, &gmail).await.unwrap();
    assert_eq!(labels(&store), 0);
    assert_eq!(subjects(&store, folder(&store, "Bin")), ["Winter storage"]);
    assert_eq!(subjects(&store, folder(&store, "Boat")), ["Old plans"]);
    // A star put on it there is seen, and a label is not.
    gmail.happen("a2", &["STARRED", "SENT"], &[]);
    read(&store, &gmail).await.unwrap();
    assert!(rows(&store, folder(&store, "Bin"))[0].flagged);
    assert_eq!(labels(&store), 0);
    // Out again, with the labels it has at Gmail.
    gmail.happen("a2", &[], &["TRASH", "SENT"]);
    read(&store, &gmail).await.unwrap();
    assert_eq!(labels(&store), 2);
    assert_eq!(
        subjects(&store, Scope::Inboxes),
        ["Boiler", "Winter storage"]
    );
    // For good: gone from the bin too.
    gmail.happen("a2", &["TRASH"], &["INBOX"]);
    gmail.delete("a2");
    read(&store, &gmail).await.unwrap();
    assert!(subjects(&store, folder(&store, "Bin")).is_empty());
}

#[tokio::test(start_paused = true)]
async fn the_lists_say_what_is_in_the_bin_where_the_history_was_forgotten() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    gmail.happen("a2", &["TRASH"], &["INBOX"]);
    gmail.happen("a6", &["INBOX"], &["SPAM"]);
    gmail.happen("a4", &["SPAM"], &["UNREAD"]);
    gmail.forgotten.set(gmail.history.borrow().len());
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, folder(&store, "Bin")), ["Winter storage"]);
    assert_eq!(subjects(&store, folder(&store, "Spam")), ["Boiler"]);
    assert!(!rows(&store, folder(&store, "Spam"))[0].unread);
    assert_eq!(subjects(&store, Scope::Inboxes), ["You won"]);
}

/// An account that was read before PM kept spam, the bin and drafts gets them, and nothing twice.
#[tokio::test(start_paused = true)]
async fn an_account_from_before_gets_its_spam_and_drafts() {
    let (store, gmail) = (a_store(), a_mailbox());
    read(&store, &gmail).await.unwrap();
    let listed = Client::new(&gmail).labels().await.unwrap();
    let home = store::put_labels(&store.conn, SOURCE, &listed)
        .unwrap()
        .home;
    let mut standing = store::standing(&store.conn, home).unwrap();
    assert!(standing.whole && standing.away);
    standing.away = false;
    store::put_standing(&store.conn, home, &standing).unwrap();
    let sql = "DELETE FROM mail_messages WHERE remote_id IN ('a5', 'a6')";
    store.conn.execute(sql, []).unwrap();
    read(&store, &gmail).await.unwrap();
    assert_eq!(subjects(&store, folder(&store, "Spam")), ["You won"]);
    assert_eq!(subjects(&store, folder(&store, "Drafts")).len(), 1);
    assert_eq!(gmail.asked_for("messages/a"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_conversation_is_the_one_gmail_names() {
    let (store, gmail) = (a_store(), a_mailbox());
    gmail.letter("a7", "2026-12-28", "Re: Winter storage", &["SENT"]);
    read(&store, &gmail).await.unwrap();
    let threads = || -> Vec<(String, String)> {
        store
            .conn
            .prepare(
                "SELECT subject, thread FROM mail_messages WHERE thread <> '' ORDER BY subject",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<std::result::Result<_, _>>()
            .unwrap()
    };
    let all = threads();
    assert_eq!(all.len(), 7);
    let of = |subject: &str| all.iter().find(|(s, _)| s == subject).unwrap().1.clone();
    assert_eq!(of("Re: Winter storage"), of("Winter storage"));
    // Mail from before PM kept that gets it from the list of all, and that once.
    store
        .conn
        .execute("UPDATE mail_messages SET thread = NULL", [])
        .unwrap();
    assert!(read(&store, &gmail).await.unwrap().changed);
    assert!(gmail.asked_for("threadId") > 0);
    assert_eq!(gmail.asked_for("format="), 0);
    // Nobody asks for the spam and the drafts, in which nobody waits.
    assert_eq!(threads().len(), 5);
    assert!(!read(&store, &gmail).await.unwrap().changed);
    assert_eq!(gmail.asked_for("threadId"), 0);
}

// --- old mail by the conversation -----------------------------------------------------------------------

/// What Gmail counts for the mails and conversations that were asked for.
fn units(gmail: &Gmail) -> usize {
    let asked = gmail.asked.borrow();
    let of = |a: &String| match a {
        a if a.starts_with("threads/") => 40,
        a if a.contains("format=full") => 60,
        a if a.contains("format=metadata") => 20,
        _ => 0,
    };
    asked.iter().map(of).sum()
}

#[test]
fn mails_come_together_where_that_costs_less() {
    let ids = |list: &str| -> Vec<String> { list.split(' ').map(str::to_string).collect() };
    let talks = "a1:A b1:B a2:A c1:C b2:B a3:A d1:D";
    let talks = talks
        .split(' ')
        .map(|t| t.split_once(':').unwrap())
        .map(|(id, talk)| (id.to_string(), talk.to_string()))
        .collect();
    let one = |id: &str| Want::Mail(id.into(), Much::Headers);
    assert_eq!(
        cheapest(ids("b1 a1 a2 x1 c1 b2 a3 d1"), &talks),
        [
            one("b1"),
            Want::Talk {
                id: "A".into(),
                mails: ids("a1 a2 a3"),
            },
            one("x1"),
            one("c1"),
            one("b2"),
            one("d1"),
        ]
    );
    // PM has one of the three already: two cost the same by themselves.
    assert_eq!(cheapest(ids("a1 a2"), &talks), [one("a1"), one("a2")]);
}

/// A made-up mailbox: 1,000 old mails, of which 450 are in 84 conversations of three to 25.
#[tokio::test(start_paused = true)]
async fn an_old_mailbox_costs_less_by_the_conversation() {
    let (store, gmail) = (a_store(), Gmail::default());
    let mut n = 0;
    for (talks, mails) in [(400, 1), (75, 2), (50, 3), (20, 5), (10, 10), (4, 25)] {
        for talk in 0..talks {
            for _ in 0..mails {
                let subject = format!("Talk {talk} of {mails}");
                gmail.letter(&format!("m{n}"), "2025-03-01", &subject, &[]);
                n += 1;
            }
        }
    }
    let start = tokio::time::Instant::now();
    while read(&store, &gmail).await.unwrap().more {}
    let took = start.elapsed();
    assert_eq!(rows_of(&store), 1_000);
    // One by one it is 20 for each, so 20,000.
    assert_eq!(units(&gmail), 550 * 20 + 84 * 40);
    assert!(took < Duration::from_secs(240), "{took:?}");
    let last = *store.copied.borrow().last().unwrap();
    assert_eq!((last.have, last.of, last.work), (1_000, 1_000, 0));
}

fn rows_of(store: &TestStore) -> usize {
    let sql = "SELECT COUNT(*) FROM mail_messages";
    let count = store.conn.query_row(sql, [], |r| r.get::<_, i64>(0));
    count.unwrap() as usize
}

/// Seven old mails of one conversation, one of them starred.
fn a_long_talk() -> Gmail {
    let gmail = Gmail::default();
    for n in 1..=7 {
        let labels: &[&str] = if n == 4 { &["STARRED"] } else { &[] };
        gmail.letter(&format!("o{n}"), "2025-03-01", "Re: The pier", labels);
    }
    gmail
}

#[tokio::test(start_paused = true)]
async fn one_unreadable_mail_doesnt_cost_the_others_in_its_conversation() {
    let (store, gmail) = (a_store(), a_long_talk());
    gmail.answers_oddly("messages/o3?", 400, "");
    // And one that Gmail doesn't name among them is asked for by itself.
    gmail.unsaid.borrow_mut().push("o5".into());
    let report = read(&store, &gmail).await.unwrap();
    assert_eq!(rows_of(&store), 6);
    assert_eq!(report.left_out, left_out(1, "headers-400"));
    assert_eq!(gmail.asked_for("threads/"), 1);
    let one_by_one = gmail.asked_for("format=metadata") - 1;
    assert_eq!(one_by_one, 2);
    let all = rows(&store, Scope::Everything);
    assert_eq!(all.iter().filter(|r| r.flagged).count(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_conversation_pm_cant_get_comes_mail_by_mail() {
    // Too large or in another shape, or gone; and an account in which PM may not ask for any.
    for (status, body) in [(400, ""), (200, "[]"), (404, ""), (403, "{}")] {
        let (store, gmail) = (a_store(), a_long_talk());
        for n in 1..=3 {
            gmail.letter(&format!("p{n}"), "2025-02-01", "Paint", &[]);
        }
        gmail.answers_oddly("threads/", status, body);
        let report = read(&store, &gmail).await.unwrap();
        assert_eq!(report.left_out, LeftOut::default());
        assert_eq!(rows_of(&store), 10, "{status}");
        let tried = if status == 403 { 1 } else { 2 };
        assert_eq!(gmail.asked_for("threads/"), tried, "{status}");
    }
}

// --- while old mail is copied ---------------------------------------------------------------------------

/// Old mails in a conversation each.
fn many_old_ones(count: usize) -> Gmail {
    let gmail = Gmail::default();
    for n in 0..count {
        let subject = format!("Long ago {n}");
        gmail.letter(&format!("o{n}"), "2025-03-01", &subject, &[]);
    }
    gmail
}

/// How many mails were asked for after this one.
fn asked_after(gmail: &Gmail, id: &str) -> usize {
    let asked = gmail.asked.borrow();
    let question = format!("messages/{id}?");
    let at = asked.iter().position(|a| a.starts_with(&question));
    let later = &asked[at.expect("it was asked for")..];
    later
        .iter()
        .filter(|a| a.contains("format=metadata"))
        .count()
}

#[tokio::test(start_paused = true)]
async fn new_mail_comes_while_old_mail_is_copied() {
    let (store, gmail) = (a_store(), many_old_ones(900));
    // Lists come three at a time here, so there are some 600 questions before the first mail.
    gmail.comes.set(Some((700, "n1")));
    while read(&store, &gmail).await.unwrap().more {}
    assert_eq!(rows_of(&store), 901);
    // Within a minute, which is 270 of the old ones, and some 800 were still to go.
    let later = asked_after(&gmail, "n1");
    assert!((500..=800).contains(&later), "{later}");
    assert_eq!(gmail.asked_for("messages/n1?"), 1);
}

#[tokio::test(start_paused = true)]
async fn refresh_brings_new_mail_at_once_while_old_mail_is_copied() {
    let (store, gmail) = (a_store(), many_old_ones(200));
    // Read once up to here, so that the pass below begins with the copying.
    gmail.refuse_after.set(Some((250, 500)));
    assert_eq!(read(&store, &gmail).await, Err(MailError::Busy));
    gmail.refuse_after.set(None);
    let before = store.looked.get();
    gmail.letter("n1", "2026-12-29", "Just in", &["INBOX"]);
    store.asked.set(true);
    read(&store, &gmail).await.unwrap();
    assert!(store.looked.get() > before && !store.asked.get());
    assert_eq!(rows_of(&store), 201);
}

#[tokio::test(start_paused = true)]
async fn when_google_says_it_is_too_much_the_copying_slows_down_and_goes_on() {
    let (store, gmail) = (a_store(), many_old_ones(60));
    gmail.too_much.set(Some((70, 3)));
    let start = tokio::time::Instant::now();
    let report = read(&store, &gmail).await.unwrap();
    assert!(!report.more);
    assert_eq!(rows_of(&store), 60);
    // Three waits, and the rest at a slower pace than before.
    assert!(start.elapsed() > Duration::from_secs(7 + 10));

    // For good, it is the account's turn to wait. That is after the waits, a minute together, and
    // what the slower pace adds to them.
    let (store, gmail) = (a_store(), many_old_ones(60));
    gmail.too_much.set(Some((70, usize::MAX - 70)));
    let start = tokio::time::Instant::now();
    assert_eq!(read(&store, &gmail).await, Err(MailError::Busy));
    let took = start.elapsed();
    assert!((63..120).contains(&took.as_secs()), "{took:?}");
    assert!(rows_of(&store) > 0);
}

#[tokio::test(start_paused = true)]
async fn the_page_hears_of_old_mail_every_few_seconds() {
    let (store, gmail) = (a_store(), many_old_ones(300));
    let start = tokio::time::Instant::now();
    while read(&store, &gmail).await.unwrap().more {}
    assert_eq!(rows_of(&store), 300);
    // Not with every ten of them.
    let (told, took) = (u64::from(store.told.get()), start.elapsed().as_secs());
    assert!((5..=took / 5).contains(&told), "{told} in {took} s");
    assert!(told < 30);
}
