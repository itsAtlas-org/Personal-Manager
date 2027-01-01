// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Filing in Outlook against the made-up mailbox, with PM's copy beside it: after every press, and after
//! the next pass, the two say the same.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::*;
use crate::mail::outlook::change::{Change, MANY, NOT_ALLOWED, NOT_A_NAME};
use crate::mail::outlook::sync::tests::{
    a_mailbox, a_store, folder, read, rows, subjects, Outlook, TestStore, SOURCE,
};
use crate::mail::store::Scope;
use crate::microsoft::{FilingStep, GraphReply};

impl Change for &Outlook {
    async fn change(&self, steps: &[FilingStep<'_>]) -> Step<Vec<GraphReply>> {
        assert!(!steps.is_empty() && steps.len() <= MANY);
        Ok(steps
            .iter()
            .map(|step| {
                let (status, body) = self.step(step);
                GraphReply {
                    status,
                    body: body.to_string(),
                    retry_after: Some(1),
                }
            })
            .collect())
    }
}

impl Outlook {
    fn step(&self, step: &FilingStep<'_>) -> (u16, Value) {
        let said = format!("{step:?}");
        self.asked.borrow_mut().push(said.clone());
        if let Some((words, left, status, _)) = self.refuse.borrow_mut().as_mut() {
            if *left > 0 && said.contains(words.as_str()) {
                *left -= 1;
                return (*status, json!({"error": {"code": "ErrorAccessDenied"}}));
            }
        }
        let gone = (404, json!({"error": {"code": "ErrorItemNotFound"}}));
        let letter = |id: &str| self.letters.borrow().get(id).cloned();
        let known = |id: &str| self.folders.borrow().iter().any(|(f, ..)| f == id);
        match *step {
            FilingStep::LiesIn { mail } => match letter(mail) {
                Some(l) => (200, json!({"id": mail, "parentFolderId": l.folder})),
                None => gone,
            },
            FilingStep::Move { mail, to } => {
                if letter(mail).is_none() || !known(to) {
                    return gone;
                }
                self.move_to(mail, to);
                (201, self.headers(mail))
            }
            FilingStep::Mark { mail, read } => {
                if letter(mail).is_none() {
                    return gone;
                }
                self.mark_read(mail, read);
                (200, self.headers(mail))
            }
            FilingStep::NewFolder { inside, name } => {
                let there = self
                    .folders
                    .borrow()
                    .iter()
                    .any(|(_, n, up)| n == name && up.as_deref() == inside);
                if there || name == "Outbox" {
                    return (409, json!({"error": {"code": "ErrorFolderExists"}}));
                }
                let id = format!("new-{name}");
                self.folder(&id, name, inside);
                (201, json!({"id": id, "displayName": name}))
            }
        }
    }

    fn lies(&self, id: &str) -> String {
        self.letters.borrow()[id].folder.clone()
    }
}

fn id_of(store: &TestStore, subject: &str) -> i64 {
    rows(store, Scope::Everything)
        .iter()
        .find(|r| r.subject == subject)
        .expect(subject)
        .id
}

fn folder_id(store: &TestStore, name: &str) -> i64 {
    match folder(store, name) {
        Scope::Folder { id } => id,
        _ => unreachable!(),
    }
}

/// A linked account with filing on, read once.
async fn linked() -> (TestStore, Outlook) {
    let (store, outlook) = (a_store(), a_mailbox());
    store::link_outlook(&store.conn, "mia@example.org", true, false).unwrap();
    read(&store, &outlook).await.unwrap();
    outlook.asked.borrow_mut().clear();
    (store, outlook)
}

async fn run(
    store: &TestStore,
    outlook: &Outlook,
    groups: &[Group],
    press: i64,
) -> (Filed, Step<()>) {
    let (mut done, client) = (Filed::default(), outlook::Client::new(outlook));
    for group in groups {
        if let Err(e) = carry_group(store, &client, group, press, &mut done).await {
            return (done, Err(e));
        }
    }
    (done, Ok(()))
}

async fn file(
    store: &TestStore,
    outlook: &Outlook,
    press: i64,
    what: &[(&str, &str)],
) -> (Filed, Step<()>) {
    let mails: Vec<Wanted> = what
        .iter()
        .map(|(subject, to)| Wanted {
            id: id_of(store, subject),
            folder: folder_id(store, to),
            from: None,
        })
        .collect();
    let groups = filed::groups(&store.conn, &mails).unwrap();
    run(store, outlook, &groups, press).await
}

async fn undo(store: &TestStore, outlook: &Outlook, press: i64) -> (Filed, filed::Back) {
    let back = filed::groups_back(&store.conn, press).unwrap();
    let (done, end) = run(store, outlook, &back.groups, press + 1).await;
    end.unwrap();
    (done, back)
}

/// Where each mail lies in PM's copy and whether it was read, by its id at Microsoft.
fn here(store: &TestStore) -> BTreeMap<String, (String, bool)> {
    store
        .conn
        .prepare(
            "SELECT m.remote_id, f.path, m.seen FROM mail_messages m \
               JOIN mail_folders f ON f.id = m.folder_id",
        )
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

/// PM's copy says what Microsoft says, now and after reading the account again.
async fn assert_alike(store: &TestStore, outlook: &Outlook) {
    for again in [false, true] {
        if again {
            read(store, outlook).await.unwrap();
        }
        let there: BTreeMap<String, (String, bool)> = outlook
            .letters
            .borrow()
            .iter()
            .map(|(id, l)| (id.clone(), (l.folder.clone(), l.read)))
            .collect();
        assert_eq!(here(store), there, "read again: {again}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_press_moves_a_mail_and_undo_brings_it_back() {
    let (store, outlook) = linked().await;
    let id = id_of(&store, "Letter 5");
    // Read in PM, unread at Microsoft: filed, it is read there too.
    store::put_opened(&store.conn, id, true).unwrap();
    let (done, end) = file(&store, &outlook, 7, &[("Letter 5", "Trips/Porto")]).await;
    end.unwrap();
    assert_eq!(
        (done.press, done.moved.as_slice(), done.missing),
        (Some(7), [id].as_slice(), 0)
    );
    assert_eq!(outlook.lies("m5"), "porto");
    assert!(outlook.letters.borrow()["m5"].read);
    assert_eq!(
        subjects(&store, folder(&store, "Trips/Porto")),
        ["Letter 5", "The flat"]
    );
    assert_eq!(id_of(&store, "Letter 5"), id, "the same row");
    // Taken back before PM read the account again: the mail is in no list twice, and lost from none.
    let (done, _) = undo(&store, &outlook, 7).await;
    assert_eq!(done.moved, [id]);
    assert_eq!(outlook.lies("m5"), "in");
    assert_alike(&store, &outlook).await;
    assert_eq!(id_of(&store, "Letter 5"), id);

    // And once it has: it is found by its id.
    file(&store, &outlook, 9, &[("Letter 5", "Trips")])
        .await
        .1
        .unwrap();
    assert_alike(&store, &outlook).await;
    undo(&store, &outlook, 9).await;
    assert_alike(&store, &outlook).await;
    let again = filed::groups_back(&store.conn, 9).unwrap();
    assert!(again.groups.is_empty(), "once is all");
}

#[tokio::test(start_paused = true)]
async fn archiving_is_a_move_to_the_accounts_own_archive() {
    let (store, outlook) = linked().await;
    file(&store, &outlook, 7, &[("Letter 1", "Archive")])
        .await
        .1
        .unwrap();
    assert_eq!(outlook.lies("m1"), "arc");
    assert_alike(&store, &outlook).await;
    // What was sent, or a draft, goes nowhere by a press on a folder, and nothing goes to the bin by one.
    for to in ["Sent", "Bin", "Spam", "Drafts"] {
        let wanted = Wanted {
            id: id_of(&store, "Letter 2"),
            folder: folder_id(&store, to),
            from: None,
        };
        assert!(filed::groups(&store.conn, &[wanted]).is_err(), "{to}");
    }
}

#[tokio::test(start_paused = true)]
async fn deleting_moves_to_the_bin_and_undo_takes_it_out() {
    let (store, outlook) = linked().await;
    let ids = [id_of(&store, "Letter 3"), id_of(&store, "The flat")];
    let groups = filed::to_bin(&store.conn, &ids).unwrap();
    assert_eq!(groups.len(), 2, "one for each folder they lie in");
    run(&store, &outlook, &groups, 7).await.1.unwrap();
    assert_eq!(
        (outlook.lies("m3"), outlook.lies("p1")),
        ("del".into(), "del".into())
    );
    assert!(!subjects(&store, Scope::Everything).contains(&"Letter 3".to_string()));
    assert_alike(&store, &outlook).await;
    undo(&store, &outlook, 7).await;
    assert_eq!(
        (outlook.lies("m3"), outlook.lies("p1")),
        ("in".into(), "porto".into())
    );
    assert_alike(&store, &outlook).await;
}

/// More than Graph takes in one go, and one that is gone, moved elsewhere or refused doesn't keep the rest.
#[tokio::test(start_paused = true)]
async fn many_go_together_and_one_odd_one_stops_no_other() {
    let (store, outlook) = linked().await;
    for n in 0..45 {
        outlook.letter(&format!("n{n}"), "in", "2026-12-26", &format!("News {n}"));
    }
    read(&store, &outlook).await.unwrap();
    // On the phone meanwhile: one deleted for good, one put in another folder.
    outlook.delete("n3");
    outlook.move_to("n4", "trips");
    // Graph is too busy for a few, twice.
    *outlook.refuse.borrow_mut() = Some(("Move".into(), 5, 429, None));
    let what: Vec<(String, &str)> = (0..45).map(|n| (format!("News {n}"), "Archive")).collect();
    let what: Vec<(&str, &str)> = what.iter().map(|(s, to)| (s.as_str(), *to)).collect();
    let (done, end) = file(&store, &outlook, 7, &what).await;
    end.unwrap();
    assert_eq!((done.moved.len(), done.missing), (43, 2));
    assert_eq!(outlook.lies("n4"), "trips", "where the person put it");
    read(&store, &outlook).await.unwrap();
    assert_eq!(subjects(&store, folder(&store, "Trips")), ["News 4"]);
    assert_alike(&store, &outlook).await;
}

#[tokio::test(start_paused = true)]
async fn what_microsoft_refuses_stays_where_it_is() {
    let (store, outlook) = linked().await;
    *outlook.refuse.borrow_mut() = Some(("Move".into(), 99, 403, None));
    let (done, end) = file(&store, &outlook, 7, &[("Letter 1", "Trips")]).await;
    assert_eq!((done.press, end), (None, Err(NOT_ALLOWED)));
    assert_alike(&store, &outlook).await;
    // The folder went away at Microsoft: the mail is kept, and nothing is said to be missing.
    *outlook.refuse.borrow_mut() = None;
    outlook.folders.borrow_mut().retain(|(id, ..)| id != "arc");
    let (done, end) = file(&store, &outlook, 8, &[("Letter 1", "Archive")]).await;
    assert_eq!((done.press, done.missing, end), (None, 0, Err(NO_FOLDER)));
    assert_eq!(subjects(&store, Scope::Inboxes).len(), 8);
    // Too busy for longer than somebody waits, for one of two: the other has moved, and can be taken back.
    *outlook.refuse.borrow_mut() = Some(("\"m2\", to".into(), 99, 429, None));
    let two = [("Letter 2", "Trips"), ("Letter 3", "Trips")];
    let (done, end) = file(&store, &outlook, 9, &two).await;
    assert_eq!(
        (done.press, done.moved.len(), end),
        (Some(9), 1, Err(MailError::Busy))
    );
    *outlook.refuse.borrow_mut() = None;
    assert_eq!(undo(&store, &outlook, 9).await.0.moved.len(), 1);
    assert_alike(&store, &outlook).await;
}

#[tokio::test(start_paused = true)]
async fn what_was_read_in_pm_is_told_and_what_was_marked_unread_too() {
    let (store, outlook) = linked().await;
    let client = outlook::Client::new(&outlook);
    let tell = || async {
        for (_, items) in filed::owed(&store.conn, SOURCE, None).unwrap() {
            mark_in_outlook(&store, &client, &items).await.unwrap();
        }
    };
    let ids = [id_of(&store, "Letter 1"), id_of(&store, "The flat")];
    for id in ids {
        store::put_opened(&store.conn, id, true).unwrap();
    }
    outlook.delete("p1");
    tell().await;
    assert!(outlook.letters.borrow()["m1"].read);
    assert!(filed::owed(&store.conn, SOURCE, None).unwrap().is_empty());
    store::put_opened(&store.conn, ids[0], false).unwrap();
    tell().await;
    assert!(!outlook.letters.borrow()["m1"].read);
    read(&store, &outlook).await.unwrap();
    assert_alike(&store, &outlook).await;
}

#[tokio::test(start_paused = true)]
async fn a_folder_is_made_with_those_it_is_in() {
    let (store, outlook) = linked().await;
    let client = outlook::Client::new(&outlook);
    let make = |name: &'static str| make_in_outlook(&store, &client, SOURCE, name);
    let path = |id: i64| -> String {
        let sql = "SELECT path FROM mail_folders WHERE id = ?1";
        store.conn.query_row(sql, [id], |r| r.get(0)).unwrap()
    };
    assert_eq!(path(make("Bills").await.unwrap()), "new-Bills");
    // In one that is there, whatever its capitals, and with one between.
    let deep = make("trips/Spain/Vigo").await.unwrap();
    assert_eq!(path(deep), "new-Vigo");
    assert_eq!(folder_id(&store, "Trips/Spain/Vigo"), deep);
    // There already, as when it was made on the phone a moment ago.
    outlook.folder("fresh", "Fresh", None);
    assert_eq!(path(make("Fresh").await.unwrap()), "fresh");
    // One that PM doesn't show has the name, or nothing may be put inside.
    assert_eq!(make("Outbox").await, Err(NOT_A_NAME));
    for no in ["Sent/2026", "Bin/Old"] {
        assert_eq!(make(no).await, Err(NOT_A_NAME_HERE), "{no}");
    }
    // The next pass leaves them be.
    read(&store, &outlook).await.unwrap();
    assert_eq!(folder_id(&store, "Trips/Spain/Vigo"), deep);
}

/// PM learns from where Outlook mail was put, as elsewhere.
#[tokio::test(start_paused = true)]
async fn the_folder_is_expected_from_what_was_filed_before() {
    let (store, outlook) = linked().await;
    store::stop_filing(&store.conn, SOURCE).unwrap();
    let next = id_of(&store, "Letter 7");
    assert!(filed::expected(&store.conn, &[next]).unwrap().is_empty());
    store::link_outlook(&store.conn, "mia@example.org", true, false).unwrap();
    let trips = folder_id(&store, "Trips");
    for (press, subject) in [(7, "Letter 1"), (8, "Letter 2"), (9, "Letter 3")] {
        file(&store, &outlook, press, &[(subject, "Trips")])
            .await
            .1
            .unwrap();
    }
    let expected = filed::expected(&store.conn, &[next]).unwrap();
    assert_eq!(
        expected[&next].guess.as_ref().map(|g| g.folder),
        Some(trips)
    );
    store::put_opened(&store.conn, next, true).unwrap();
    let ready: Vec<i64> = filed::ready(&store.conn)
        .unwrap()
        .iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(ready, [next]);
}
