// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Filing in Gmail against the made-up mailbox, with PM's copy beside it: after every press, and after
//! the next pass, the two say the same.

use super::*;
use crate::mail::gmail::change::{NOT_ALLOWED, NOT_A_NAME, NO_LABEL};
use crate::mail::gmail::sync::tests::{
    a_mailbox, a_store, folder, read, rows, subjects, Gmail, TestStore, SOURCE,
};
use crate::mail::learn::Like;
use crate::mail::store::Scope;

const BOT: &str = "GitHub <notifications@github.example>";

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

/// A linked account with filing on, read once, and its mailbox with a second label.
async fn linked() -> (TestStore, Gmail) {
    let (store, gmail) = (a_store(), a_mailbox());
    let trips = ("Label_2".to_string(), "Trips".to_string());
    gmail.labels.borrow_mut().push(trips);
    store::link_gmail(&store.conn, "mia@example.org", true, false).unwrap();
    read(&store, &gmail).await.unwrap();
    gmail.asked.borrow_mut().clear();
    (store, gmail)
}

async fn run(store: &TestStore, gmail: &Gmail, groups: &[Group], press: i64) -> (Filed, Step<()>) {
    let (mut done, mut client) = (Filed::default(), gmail::Client::new(gmail));
    for group in groups {
        if let Err(e) = relabel_group(store, &mut client, group, press, &mut done).await {
            return (done, Err(e));
        }
    }
    (done, Ok(()))
}

/// Press "Move to" for these mails, looking at `from` when it is a label.
async fn file(
    store: &TestStore,
    gmail: &Gmail,
    press: i64,
    what: &[(&str, &str)],
    from: Option<&str>,
) -> (Filed, Step<()>) {
    let mails: Vec<Wanted> = what
        .iter()
        .map(|(subject, to)| Wanted {
            id: id_of(store, subject),
            folder: folder_id(store, to),
            from: from.map(|f| folder_id(store, f)),
        })
        .collect();
    let groups = filed::groups(&store.conn, &mails).unwrap();
    run(store, gmail, &groups, press).await
}

async fn undo(store: &TestStore, gmail: &Gmail, press: i64) -> (Filed, filed::Back) {
    let back = filed::groups_back(&store.conn, press).unwrap();
    let (done, end) = run(store, gmail, &back.groups, press + 1).await;
    end.unwrap();
    (done, back)
}

/// What each mail wears in PM's copy, by its id at Gmail. A draft, spam and deleted mail wear nothing there:
/// they stand in the folder itself.
fn worn_here(store: &TestStore) -> Vec<(String, Vec<String>)> {
    store
        .conn
        .prepare(
            "SELECT m.remote_id, json_group_array(f.path) FILTER (WHERE f.path IS NOT NULL), m.seen, \
                    (SELECT path FROM mail_folders h \
                      WHERE h.id = m.folder_id AND h.role IN ('drafts', 'junk', 'trash')) \
               FROM mail_messages m LEFT JOIN mail_labels l ON l.message_id = m.id \
               LEFT JOIN mail_folders f ON f.id = l.folder_id \
              GROUP BY m.id ORDER BY m.remote_id",
        )
        .unwrap()
        .query_map([], |r| {
            let mut labels: Vec<String> =
                serde_json::from_str(&r.get::<_, String>(1)?).unwrap_or_default();
            labels.extend(r.get::<_, Option<String>>(3)?);
            if !r.get::<_, bool>(2)? {
                labels.push("UNREAD".into());
            }
            labels.sort();
            Ok((r.get(0)?, labels))
        })
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

/// PM's copy says of every mail it has what Gmail says, now and after reading the account again.
async fn assert_alike(store: &TestStore, gmail: &Gmail) {
    for again in [false, true] {
        if again {
            read(store, gmail).await.unwrap();
        }
        for (id, here) in worn_here(store) {
            let mut there = gmail.worn(&id);
            there.retain(|l| l != "STARRED");
            // Of a mail that lies there PM keeps no other label, and asks again when it comes out.
            let away = |l: &String| matches!(l.as_str(), "DRAFT" | "SPAM" | "TRASH");
            if there.iter().any(away) {
                there.retain(|l| away(l) || l == "UNREAD");
            }
            assert_eq!(here, there, "{id}, read again: {again}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_press_takes_a_mail_from_the_inbox_and_puts_the_label_on() {
    let (store, gmail) = linked().await;
    // Read in PM, unread at Gmail: filed, it is read there too.
    store::put_opened(&store.conn, id_of(&store, "Boiler"), true).unwrap();
    let (done, end) = file(&store, &gmail, 7, &[("Boiler", "Trips")], None).await;
    end.unwrap();
    assert_eq!(
        (done.press, done.moved.len(), done.missing),
        (Some(7), 1, 0)
    );
    assert_eq!(gmail.worn("a4"), ["Label_2", "STARRED"]);
    assert_eq!(gmail.asked.borrow().len(), 1, "one question");
    assert_eq!(subjects(&store, Scope::Inboxes), ["Winter storage"]);
    assert_eq!(subjects(&store, folder(&store, "Trips")), ["Boiler"]);
    assert_alike(&store, &gmail).await;

    let (done, _) = undo(&store, &gmail, 7).await;
    assert_eq!(done.moved.len(), 1);
    assert_eq!(gmail.worn("a4"), ["INBOX", "STARRED"]);
    assert_alike(&store, &gmail).await;
    // Once is all.
    assert!(filed::groups_back(&store.conn, 7)
        .unwrap()
        .groups
        .is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_label_that_was_there_before_stays_when_a_press_is_taken_back() {
    let (store, gmail) = linked().await;
    file(&store, &gmail, 7, &[("Winter storage", "Boat")], None)
        .await
        .1
        .unwrap();
    assert_eq!(gmail.worn("a2"), ["Label_1"]);
    undo(&store, &gmail, 7).await;
    assert_eq!(gmail.worn("a2"), ["INBOX", "Label_1"]);
    assert_alike(&store, &gmail).await;
}

#[tokio::test(start_paused = true)]
async fn a_mail_leaves_the_label_the_person_is_looking_at() {
    let (store, gmail) = linked().await;
    // In the inbox and in Boat, moved from Boat: the inbox keeps it.
    file(
        &store,
        &gmail,
        7,
        &[("Winter storage", "Trips")],
        Some("Boat"),
    )
    .await
    .1
    .unwrap();
    assert_eq!(gmail.worn("a2"), ["INBOX", "Label_2"]);
    undo(&store, &gmail, 7).await;
    assert_eq!(gmail.worn("a2"), ["INBOX", "Label_1"]);
    // Not in the inbox and found by searching: it only gets the label.
    file(&store, &gmail, 9, &[("Old plans", "Trips")], None)
        .await
        .1
        .unwrap();
    assert_eq!(gmail.worn("a1"), ["Label_1", "Label_2"]);
    undo(&store, &gmail, 9).await;
    assert_eq!(gmail.worn("a1"), ["Label_1"]);
    assert_alike(&store, &gmail).await;

    // Nothing to ask: it is there already, or it left the inbox before. Nor does anything go to Sent.
    let groups = |subject: &str, to: &str| {
        let wanted = Wanted {
            id: id_of(&store, subject),
            folder: folder_id(&store, to),
            from: None,
        };
        filed::groups(&store.conn, &[wanted])
    };
    assert!(groups("Old plans", "Boat").unwrap().is_empty());
    assert!(groups("Boiler", "Inbox").unwrap().is_empty());
    assert!(groups("Old plans", "All mail").unwrap().is_empty());
    assert!(groups("Boiler", "Sent").is_err());
}

/// "Archive" is Gmail's own: the mail leaves the inbox, whatever label is open, and is in All mail.
#[tokio::test(start_paused = true)]
async fn an_archived_mail_leaves_the_inbox_and_nothing_else() {
    let (store, gmail) = linked().await;
    store::put_opened(&store.conn, id_of(&store, "Boiler"), true).unwrap();
    let both = [("Boiler", "All mail"), ("Winter storage", "All mail")];
    let (done, end) = file(&store, &gmail, 7, &both, Some("Boat")).await;
    end.unwrap();
    assert_eq!((done.moved.len(), done.missing), (2, 0));
    assert_eq!(gmail.worn("a4"), ["STARRED"]);
    assert_eq!(gmail.worn("a2"), ["Label_1"]);
    assert!(subjects(&store, Scope::Inboxes).is_empty());
    assert_eq!(subjects(&store, folder(&store, "All mail")).len(), 4);
    assert_alike(&store, &gmail).await;
    // Taking mail of this sender out of the way is no folder to expect the next one in.
    let boiler = id_of(&store, "Boiler");
    let expected = filed::expected(&store.conn, &[boiler]).unwrap();
    assert!(!expected[&boiler]
        .likely
        .contains(&folder_id(&store, "All mail")));

    let (done, back) = undo(&store, &gmail, 7).await;
    assert_eq!((done.moved.len(), back.gone, back.stuck), (2, 0, 0));
    assert_eq!(gmail.worn("a4"), ["INBOX", "STARRED"]);
    assert_eq!(gmail.worn("a2"), ["INBOX", "Label_1"]);
    assert_alike(&store, &gmail).await;
}

async fn to_bin(store: &TestStore, gmail: &Gmail, press: i64, what: &[&str]) -> Filed {
    let mails: Vec<i64> = what.iter().map(|s| id_of(store, s)).collect();
    let groups = filed::to_bin(&store.conn, &mails).unwrap();
    let (done, end) = run(store, gmail, &groups, press).await;
    end.unwrap();
    done
}

/// Delete is Gmail's own too: the mail lies in the bin, and taken back it has every label it had.
#[tokio::test(start_paused = true)]
async fn a_deleted_mail_lies_in_the_bin_and_comes_back_with_its_labels() {
    let (store, gmail) = linked().await;
    store::put_opened(&store.conn, id_of(&store, "Boiler"), true).unwrap();
    let before = ["Boiler", "Winter storage", "Old plans"];
    let done = to_bin(&store, &gmail, 7, &before).await;
    assert_eq!((done.moved.len(), done.missing), (3, 0));
    assert_eq!(gmail.worn("a4"), ["STARRED", "TRASH"]);
    assert_eq!(gmail.worn("a2"), ["Label_1", "TRASH"]);
    assert_eq!(gmail.worn("a1"), ["Label_1", "TRASH"]);
    assert!(subjects(&store, Scope::Inboxes).is_empty());
    assert!(subjects(&store, folder(&store, "Boat")).is_empty());
    let bin = subjects(&store, folder(&store, "Bin"));
    assert!(before.iter().all(|s| bin.contains(&s.to_string())));
    assert_alike(&store, &gmail).await;
    // Where a mail was thrown away is no folder to expect the next one in.
    let boiler = store
        .conn
        .query_row(
            "SELECT id FROM mail_messages WHERE remote_id = 'a4'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap();
    let expected = filed::expected(&store.conn, &[boiler]).unwrap();
    assert!(expected[&boiler].guess.is_none() && expected[&boiler].likely.is_empty());
    // Once more changes nothing.
    assert!(filed::to_bin(&store.conn, &[boiler]).unwrap().is_empty());

    let (done, back) = undo(&store, &gmail, 7).await;
    assert_eq!((done.moved.len(), back.gone, back.stuck), (3, 0, 0));
    assert_eq!(gmail.worn("a4"), ["INBOX", "STARRED"]);
    assert_eq!(gmail.worn("a2"), ["INBOX", "Label_1"]);
    assert_eq!(gmail.worn("a1"), ["Label_1"]);
    assert_eq!(subjects(&store, folder(&store, "Boat")).len(), 2);
    assert_alike(&store, &gmail).await;
}

/// Only the press on Delete leads to the bin, and filing does not.
#[tokio::test(start_paused = true)]
async fn nothing_is_filed_in_the_bin_and_filing_has_to_be_on() {
    let (store, _) = linked().await;
    let wanted = Wanted {
        id: id_of(&store, "Boiler"),
        folder: folder_id(&store, "Bin"),
        from: None,
    };
    assert!(filed::groups(&store.conn, &[wanted]).is_err());
    store::stop_filing(&store.conn, SOURCE).unwrap();
    assert!(filed::to_bin(&store.conn, &[wanted.id]).is_err());
}

/// The way back for a mail that was filed by mistake, also long after the press.
#[tokio::test(start_paused = true)]
async fn a_mail_goes_back_to_the_inbox_out_of_a_label() {
    let (store, gmail) = linked().await;
    let back = [("Old plans", "Inbox")];
    file(&store, &gmail, 7, &back, Some("Boat"))
        .await
        .1
        .unwrap();
    assert_eq!(gmail.worn("a1"), ["INBOX"]);
    assert_alike(&store, &gmail).await;
    undo(&store, &gmail, 7).await;
    assert_eq!(gmail.worn("a1"), ["Label_1"]);
    // Still in the inbox too: it only loses the label.
    let back = [("Winter storage", "Inbox")];
    file(&store, &gmail, 9, &back, Some("Boat"))
        .await
        .1
        .unwrap();
    assert_eq!(gmail.worn("a2"), ["INBOX"]);
    undo(&store, &gmail, 9).await;
    assert_eq!(gmail.worn("a2"), ["INBOX", "Label_1"]);
    assert_alike(&store, &gmail).await;
}

#[tokio::test(start_paused = true)]
async fn many_go_in_one_question_and_one_that_is_gone_keeps_no_other_back() {
    let (store, gmail) = linked().await;
    for n in 0..4 {
        gmail.letter(
            &format!("b{n}"),
            "2026-12-29",
            &format!("Note {n}"),
            &["INBOX"],
        );
    }
    read(&store, &gmail).await.unwrap();
    gmail.asked.borrow_mut().clear();
    let first = [("Note 0", "Trips"), ("Note 1", "Trips")];
    let (done, end) = file(&store, &gmail, 7, &first, None).await;
    end.unwrap();
    assert_eq!((done.moved.len(), gmail.asked.borrow().len()), (2, 1));
    assert_alike(&store, &gmail).await;

    // One is deleted and one put in the bin on the phone, and PM hasn't looked since.
    gmail.delete("b2");
    gmail.happen("a4", &["TRASH"], &["INBOX"]);
    let rest = [
        ("Note 2", "Trips"),
        ("Note 3", "Trips"),
        ("Boiler", "Trips"),
    ];
    let (done, end) = file(&store, &gmail, 9, &rest, None).await;
    end.unwrap();
    assert_eq!((done.moved.len(), done.missing), (1, 2));
    assert!(
        gmail.worn("a4").contains(&"TRASH".to_string()),
        "still in the bin"
    );
    let mut there = subjects(&store, folder(&store, "Trips"));
    there.sort();
    assert_eq!(there, ["Note 0", "Note 1", "Note 3"]);
    assert_alike(&store, &gmail).await;
}

#[tokio::test(start_paused = true)]
async fn what_changed_at_gmail_since_a_press_is_left_alone_by_undo() {
    let (store, gmail) = linked().await;
    let both = [("Boiler", "Trips"), ("Winter storage", "Trips")];
    file(&store, &gmail, 7, &both, None).await.1.unwrap();
    gmail.happen("a4", &[], &["Label_2"]);
    read(&store, &gmail).await.unwrap();
    let (done, back) = undo(&store, &gmail, 7).await;
    assert_eq!((done.moved.len(), back.gone, back.stuck), (1, 1, 0));
    assert!(!gmail.worn("a4").contains(&"INBOX".to_string()));
    assert_alike(&store, &gmail).await;
}

#[tokio::test(start_paused = true)]
async fn a_refused_press_moves_nothing_here_either() {
    let (store, gmail) = linked().await;
    let denied = r#"{"error":{"status":"PERMISSION_DENIED"}}"#;
    for (status, words, why) in [
        (403, denied, NOT_ALLOWED),
        (401, "", MailError::SignedOut),
        (503, "", MailError::Busy),
        (400, "labelId not found", NO_LABEL),
    ] {
        gmail.no_changes.set(Some((status, words)));
        let (done, end) = file(&store, &gmail, 7, &[("Boiler", "Trips")], None).await;
        assert_eq!((end, done.press), (Err(why), None));
        assert_eq!(subjects(&store, Scope::Inboxes).len(), 2);
    }
    assert!(filed::groups_back(&store.conn, 7)
        .unwrap()
        .groups
        .is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_new_label_is_made_and_one_that_is_there_is_used() {
    let (store, gmail) = linked().await;
    let mut client = gmail::Client::new(&gmail);
    let made = make_label(&store, &mut client, SOURCE, "Home/Repairs").await;
    assert_eq!(made, Ok(folder_id(&store, "Home/Repairs")));
    // Made at Gmail since PM looked.
    let there = ("Label_9".to_string(), "Taxes".to_string());
    gmail.labels.borrow_mut().push(there);
    let found = make_label(&store, &mut client, SOURCE, "Taxes").await;
    assert_eq!(found, Ok(folder_id(&store, "Taxes")));
    let refused = make_label(&store, &mut client, SOURCE, "spam").await;
    assert_eq!(refused, Err(NOT_A_NAME));
    file(&store, &gmail, 7, &[("Boiler", "Taxes")], None)
        .await
        .1
        .unwrap();
    assert!(gmail.worn("a4").contains(&"Label_9".to_string()));
}

/// PM learns from the labels mail already wears, and from the person's presses.
#[tokio::test(start_paused = true)]
async fn the_labels_there_say_where_a_mail_goes() {
    let (store, gmail) = linked().await;
    for n in 0..3 {
        let (id, day) = (format!("g{n}"), format!("2026-12-1{n}"));
        gmail.letter_from(BOT, &id, &day, "[atlas/pm] Run failed", &["Label_1"]);
    }
    gmail.letter_from(BOT, "g8", "2026-12-28", "[atlas/pm] Run passed", &["INBOX"]);
    gmail.letter_from(
        BOT,
        "g9",
        "2026-12-29",
        "[atlas/pm] Run late",
        &["INBOX", "UNREAD"],
    );
    read(&store, &gmail).await.unwrap();
    let conn = &store.conn;
    let ready = filed::ready(conn).unwrap();
    // Read, and in the inbox. The one that wears its label already only has to leave the inbox.
    let of: Vec<_> = ready
        .iter()
        .map(|r| (r.subject.as_str(), r.guess.folder, r.guess.like))
        .collect();
    let boat = folder_id(&store, "Boat");
    assert_eq!(of[0], ("[atlas/pm] Run passed", boat, Like::Subject));
    let late = id_of(&store, "[atlas/pm] Run late");
    let guess = |id| filed::expected(conn, &[id]).unwrap()[&id].guess.unwrap();
    assert_eq!((guess(late).folder, guess(late).own), (boat, false));

    // One press elsewhere is followed.
    let passed = [("[atlas/pm] Run passed", "Trips")];
    file(&store, &gmail, 7, &passed, None).await.1.unwrap();
    let trips = folder_id(&store, "Trips");
    assert_eq!((guess(late).folder, guess(late).own), (trips, true));
    // And forgotten when it is taken back.
    undo(&store, &gmail, 7).await;
    assert_eq!(guess(late).folder, boat);
}

/// Until filing is on, PM expects nothing of a Gmail account and refuses a press before it asks anything.
#[tokio::test(start_paused = true)]
async fn nothing_is_filed_until_it_is_turned_on() {
    let (store, _) = linked().await;
    let conn = &store.conn;
    let wanted = [Wanted {
        id: id_of(&store, "Boiler"),
        folder: folder_id(&store, "Trips"),
        from: None,
    }];
    assert!(filed::groups(conn, &wanted).is_ok() && filed::must_file(conn, SOURCE).is_ok());
    store::stop_filing(conn, SOURCE).unwrap();
    let refused = filed::groups(conn, &wanted).unwrap_err().to_string();
    assert!(refused.contains("Turn on filing"), "{refused}");
    assert!(filed::must_file(conn, SOURCE).is_err());
    assert!(filed::expected(conn, &[wanted[0].id]).unwrap().is_empty());
    assert!(filed::ready(conn).unwrap().is_empty());
}

/// A large mailbox: 60,000 mails, half of them in the inbox. Run by hand:
/// `cargo test --lib how_long_gmail_takes -- --ignored --nocapture`.
#[test]
#[ignore = "a measurement"]
fn how_long_gmail_takes() {
    let store = a_store();
    let conn = &store.conn;
    store::link_gmail(conn, "mia@example.org", true, false).unwrap();
    conn.execute_batch(
        "INSERT INTO mail_folders(id, source_id, path, name, role) VALUES \
             (1, 'gmail:mia@example.org', '', 'All mail', 'all'), \
             (2, 'gmail:mia@example.org', 'INBOX', 'Inbox', 'inbox'); \
         WITH RECURSIVE n(i) AS (SELECT 10 UNION ALL SELECT i + 1 FROM n WHERE i < 49) \
         INSERT INTO mail_folders(id, source_id, path, name, role) \
             SELECT i, 'gmail:mia@example.org', 'Label_' || i, 'Label ' || i, 'other' FROM n; \
         WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60000) \
         INSERT INTO mail_messages(id, folder_id, uid, remote_id, received_at, from_name, from_address, \
                 subject, recipients, seen, flagged, answered, files, body) \
             SELECT i, 1, i, 'r' || i, strftime('%Y-%m-%dT%H:%M:%SZ', 1700000000 + i * 500, 'unixepoch'), \
                 'S', 's' || (i / 2 * 7919 % 3000) || '@c' || (i / 2 * 7919 % 3000 % 700) || '.example', \
                 'Subject ' || (i % 50), '{}', 1, 0, 0, '[]', printf('%.2000c', 'x') FROM n; \
         INSERT INTO mail_labels(message_id, folder_id) SELECT id, 2 FROM mail_messages WHERE id % 2 = 0; \
         INSERT INTO mail_labels(message_id, folder_id) \
             SELECT id, 10 + (id / 2 * 7919 % 3000) % 40 FROM mail_messages WHERE id % 2 = 1;",
    )
    .unwrap();
    let at = std::time::Instant::now();
    let newest: i64 = conn
        .query_row(
            "SELECT SUM(id) FROM (SELECT m.id FROM mail_labels l CROSS JOIN mail_messages m \
               ON m.id = l.message_id WHERE l.folder_id = 2 AND COALESCE(m.opened_at <> '', m.seen = 1) \
              ORDER BY m.received_at DESC, m.id DESC LIMIT 2000)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    println!("newest: {newest} in {:?}", at.elapsed());
    let at = std::time::Instant::now();
    let ready = filed::ready(conn).unwrap().len();
    println!("ready: {ready} in {:?}", at.elapsed());
    let ids: Vec<i64> = (59_800..=60_000).collect();
    let at = std::time::Instant::now();
    let expected = filed::expected(conn, &ids).unwrap().len();
    println!("expected: {expected} in {:?}", at.elapsed());
    let at = std::time::Instant::now();
    let owed = filed::owed(conn, &store::accounts(conn).unwrap()[0].source_id, None).unwrap();
    println!("owed: {} in {:?}", owed.len(), at.elapsed());
}

#[tokio::test]
async fn a_rule_marks_mail_read_where_it_is() {
    let (store, gmail) = linked().await;
    let boiler = id_of(&store, "Boiler");
    let source: String = store
        .conn
        .query_row("SELECT source_id FROM mail_folders LIMIT 1", [], |r| {
            r.get(0)
        })
        .unwrap();
    store::put_opened(&store.conn, boiler, true).unwrap();
    let groups = filed::unread_of(&store.conn, &source, &[boiler]).unwrap();
    assert_eq!(groups.len(), 1);
    let mut client = gmail::Client::new(&gmail);
    label_unread(&store, &mut client, &groups[0].1)
        .await
        .unwrap();
    assert_eq!(gmail.worn("a4"), ["INBOX", "STARRED"]);
    assert!(filed::unread_of(&store.conn, &source, &[boiler])
        .unwrap()
        .is_empty());
    assert_alike(&store, &gmail).await;
}

#[tokio::test(start_paused = true)]
async fn what_was_read_or_marked_unread_in_pm_is_told_to_gmail() {
    let (store, gmail) = linked().await;
    let source: String = store
        .conn
        .query_row("SELECT source_id FROM mail_folders LIMIT 1", [], |r| {
            r.get(0)
        })
        .unwrap();
    let (boiler, winter) = (id_of(&store, "Boiler"), id_of(&store, "Winter storage"));
    let mut client = gmail::Client::new(&gmail);
    // One was read already and is marked unread, the other one the other way round.
    store::put_opened(&store.conn, boiler, true).unwrap();
    store::put_opened(&store.conn, winter, false).unwrap();
    for (_, items) in filed::owed(&store.conn, &source, None).unwrap() {
        label_unread(&store, &mut client, &items).await.unwrap();
    }
    assert_eq!(gmail.worn("a4"), ["INBOX", "STARRED"]);
    assert_eq!(gmail.worn("a2"), ["INBOX", "Label_1", "UNREAD"]);
    assert!(filed::owed(&store.conn, &source, None).unwrap().is_empty());
    assert_alike(&store, &gmail).await;

    // Several of a kind are one question.
    store::put_opened(&store.conn, boiler, false).unwrap();
    store::put_opened(&store.conn, id_of(&store, "Old plans"), false).unwrap();
    gmail.asked.borrow_mut().clear();
    for (_, items) in filed::owed(&store.conn, &source, None).unwrap() {
        assert_eq!(items.len(), 2);
        label_unread(&store, &mut client, &items).await.unwrap();
    }
    assert_eq!(gmail.asked.borrow().len(), 1);
    assert_eq!(gmail.worn("a4"), ["INBOX", "STARRED", "UNREAD"]);
    assert_alike(&store, &gmail).await;
}
