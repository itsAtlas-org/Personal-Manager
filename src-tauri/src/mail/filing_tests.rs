// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Filing against the made-up server, with PM's copy beside it: after every press the two say the same.

use super::*;
use crate::mail::imap::fake::{Drawer, Letter, Mailbox, Manner, Says};
use crate::mail::learn::Like;
use crate::mail::store::{Marks, Scope};
use crate::mail::sync::tests::{a_store, count, inbox, read, subjects, wanted, TestStore, SOURCE};
use crate::secret::Secret;

const TOM: &str = "Tom Reed <tom@pier4.example>";
const BOT: &str = "GitHub <notifications@github.example>";

fn letter(uid: u32, from: &str, subject: &str) -> Letter {
    let day = 1 + uid % 28;
    Letter::new(
        uid,
        from,
        subject,
        &format!("{day:02}-Dec-2026 09:00:00 +0000"),
        "Hello",
    )
}

fn mailbox(says: Says) -> Mailbox {
    Mailbox {
        files: Some(says),
        ..Mailbox::with(vec![
            Drawer::new(
                "INBOX",
                vec![
                    letter(4, TOM, "The room"),
                    letter(5, BOT, "[atlas/pm] Run failed"),
                    letter(9, BOT, "[atlas/pm] Run passed"),
                ],
            ),
            Drawer::new(
                "Trips",
                vec![letter(3, TOM, "The boat"), letter(6, TOM, "The train")],
            ),
            Drawer::new("Empty", Vec::new()),
        ])
    }
}

fn folder(store: &TestStore, name: &str) -> i64 {
    let all = store::folder_rows(&store.conn)
        .unwrap()
        .remove(SOURCE)
        .unwrap();
    all.iter().find(|f| f.name == name).expect(name).id
}

fn in_folder(store: &TestStore, name: &str) -> Vec<String> {
    let id = folder(store, name);
    subjects(store, &wanted(Scope::Folder { id }))
}

fn id_of(store: &TestStore, subject: &str) -> i64 {
    let all = store::list(&store.conn, &wanted(Scope::Everything)).unwrap();
    all.rows
        .iter()
        .find(|r| r.subject == subject)
        .expect(subject)
        .id
}

async fn client(mailbox: &Mailbox) -> Client<tokio::io::DuplexStream> {
    let mut client = mailbox.open().await;
    client.login("sam", &Secret::from("abcd")).await.unwrap();
    client
}

async fn run(
    store: &TestStore,
    mailbox: &Mailbox,
    groups: &[Group],
    press: i64,
) -> (Filed, Step<()>) {
    let mut done = Filed::default();
    let mut client = client(mailbox).await;
    for group in groups {
        if let Err(e) = move_group(store, &mut client, group, press, &mut done).await {
            return (done, Err(e));
        }
    }
    (done, Ok(()))
}

async fn file(
    store: &TestStore,
    mailbox: &Mailbox,
    press: i64,
    what: &[(&str, &str)],
) -> (Filed, Step<()>) {
    let mails: Vec<Wanted> = what
        .iter()
        .map(|(subject, to)| to_folder(id_of(store, subject), folder(store, to)))
        .collect();
    let groups = filed::groups(&store.conn, &mails).unwrap();
    run(store, mailbox, &groups, press).await
}

async fn undo(store: &TestStore, mailbox: &Mailbox, press: i64) -> Filed {
    let filed::Back { groups, stuck, .. } = filed::groups_back(&store.conn, press).unwrap();
    assert_eq!(stuck, 0);
    let (done, end) = run(store, mailbox, &groups, press + 1).await;
    end.unwrap();
    done
}

#[tokio::test]
async fn a_deleted_mail_is_moved_to_the_accounts_own_bin_and_back() {
    let mut mailbox = mailbox(Says::NewNumbers);
    let store = a_store();
    read(&store, &mailbox).await.unwrap();
    // An account whose bin PM can't find keeps its mail.
    assert!(filed::to_bin(&store.conn, &[id_of(&store, "The room")]).is_err());

    mailbox
        .drawers
        .push(Drawer::new("Deleted Messages", Vec::new()));
    read(&store, &mailbox).await.unwrap();
    let mails = [id_of(&store, "The room"), id_of(&store, "The boat")];
    let groups = filed::to_bin(&store.conn, &mails).unwrap();
    let (done, end) = run(&store, &mailbox, &groups, 7).await;
    end.unwrap();
    assert_eq!((done.moved.len(), done.missing), (2, 0));
    assert_alike(&store, &mailbox);
    let mut there = mailbox.holds("Deleted Messages");
    there.sort();
    assert_eq!(there, ["The boat", "The room"]);
    assert_eq!(mailbox.holds("Trips"), ["The train"]);

    assert_eq!(undo(&store, &mailbox, 7).await.moved.len(), 2);
    assert_alike(&store, &mailbox);
    assert!(mailbox.holds("Deleted Messages").is_empty());
    assert_eq!(mailbox.holds("Trips").len(), 2);
}

fn to_folder(id: i64, folder: i64) -> Wanted {
    Wanted {
        id,
        folder,
        from: None,
    }
}

/// PM's copy and the mailbox have the same mail in the same folders.
fn assert_alike(store: &TestStore, mailbox: &Mailbox) {
    for (name, path) in [("Inbox", "INBOX"), ("Trips", "Trips"), ("Empty", "Empty")] {
        let (mut here, mut there) = (in_folder(store, name), mailbox.holds(path));
        here.sort();
        there.sort();
        assert_eq!(here, there, "{name}");
    }
}

#[tokio::test]
async fn a_press_moves_mail_at_the_server_and_here_and_undo_puts_it_back() {
    for says in [Says::NewNumbers, Says::NewNumbersAtTheEnd] {
        let (store, mailbox) = (a_store(), mailbox(says));
        read(&store, &mailbox).await.unwrap();
        let failed = id_of(&store, "[atlas/pm] Run failed");
        store::put_opened(&store.conn, failed, true).unwrap();
        let what = [
            ("[atlas/pm] Run failed", "Empty"),
            ("[atlas/pm] Run passed", "Empty"),
            ("The room", "Trips"),
        ];
        let (done, end) = file(&store, &mailbox, 7, &what).await;
        assert_eq!(
            (end, done.press, done.moved.len(), done.missing),
            (Ok(()), Some(7), 3, 0)
        );
        assert!(mailbox.holds("INBOX").is_empty() && inbox(&store).is_empty());
        assert_alike(&store, &mailbox);
        // The same row, so the page still knows it, and its text is still here.
        let (mail, _) = store::mail(&store.conn, failed).unwrap().unwrap();
        assert_eq!(
            (mail.row.folder.as_str(), mail.text.as_deref()),
            ("Empty", Some("Hello"))
        );
        // Read in PM is read at the server once it is filed; the unread one stays unread.
        let flags: Vec<_> = mailbox.now()[2].letters.iter().map(|l| l.flags).collect();
        assert_eq!(flags, ["\\Seen", ""]);
        assert!(!mail.row.unread && owed(&store).is_empty());

        // The next pass has nothing to say about it, and brings nothing back.
        read(&store, &mailbox).await.unwrap();
        assert_alike(&store, &mailbox);
        assert_eq!(id_of(&store, "[atlas/pm] Run failed"), failed);

        assert_eq!(undo(&store, &mailbox, 7).await.moved.len(), 3);
        assert_eq!(mailbox.holds("INBOX").len(), 3);
        assert_alike(&store, &mailbox);
        // It is where it was, and has been read all the same.
        let flags: Vec<_> = mailbox.now()[0].letters.iter().map(|l| l.flags).collect();
        assert_eq!(flags.iter().filter(|f| **f == "\\Seen").count(), 1);
        read(&store, &mailbox).await.unwrap();
        assert_alike(&store, &mailbox);
        // Taken back once, it isn't taken back again.
        assert!(filed::groups_back(&store.conn, 7)
            .unwrap()
            .groups
            .is_empty());
    }
}

#[tokio::test]
async fn a_server_that_doesnt_say_the_new_numbers_is_asked_by_the_next_pass() {
    let (store, mailbox) = (a_store(), mailbox(Says::Nothing));
    read(&store, &mailbox).await.unwrap();
    let (done, end) = file(&store, &mailbox, 7, &[("The room", "Trips")]).await;
    assert_eq!((end, done.moved.len()), (Ok(()), 1));
    assert_eq!(mailbox.holds("Trips").len(), 3);
    assert_eq!(in_folder(&store, "Trips").len(), 2);
    // Until then PM can't take it back, and says so.
    assert_eq!(filed::groups_back(&store.conn, 7).unwrap().stuck, 1);
    read(&store, &mailbox).await.unwrap();
    assert_alike(&store, &mailbox);
    undo(&store, &mailbox, 7).await;
    assert_eq!(mailbox.holds("INBOX").len(), 3);
}

#[tokio::test]
async fn what_the_server_refuses_stays_where_it_is_in_both() {
    for says in ["[OVERQUOTA] full", "[CANNOT] no"] {
        let (store, mailbox) = (a_store(), mailbox(Says::No(says)));
        read(&store, &mailbox).await.unwrap();
        let (done, end) = file(&store, &mailbox, 7, &[("The room", "Trips")]).await;
        assert!(end.is_err() && done.press.is_none() && done.moved.is_empty());
        assert_alike(&store, &mailbox);
        assert_eq!(count(&store, "SELECT COUNT(*) FROM mail_filings"), 0);
    }
}

/// A line that goes dead halfway leaves every mail in one of the two folders, says that the press stopped,
/// and the next pass shows where each one is.
#[tokio::test]
async fn a_line_that_goes_dead_halfway_loses_no_mail() {
    let what = [
        ("The room", "Trips"),
        ("[atlas/pm] Run failed", "Empty"),
        ("[atlas/pm] Run passed", "Empty"),
    ];
    // Before the second folder's move reached the server: the first is done and can be taken back.
    let (store, mut there) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &there).await.unwrap();
    there.hangs_up_at = Some("\"Empty\"");
    let (done, end) = file(&store, &there, 7, &what).await;
    assert!(end.is_err());
    assert_eq!((done.press, done.moved.len()), (Some(7), 1));
    assert_eq!(there.holds("Empty").len(), 0);
    assert_alike(&store, &there);
    there.hangs_up_at = None;
    undo(&store, &there, 7).await;
    assert_alike(&store, &there);

    // After it: the server moved the mail and nobody heard. PM claims nothing and reads it again.
    let (store, there) = (a_store(), mailbox(Says::HangsUp));
    read(&store, &there).await.unwrap();
    let (done, end) = file(&store, &there, 7, &what[..1]).await;
    assert!(end.is_err() && done.press.is_none() && done.moved.is_empty());
    assert_eq!(there.holds("Trips").len(), 3);
    assert_eq!(in_folder(&store, "Inbox").len(), 3);
    read(&store, &there).await.unwrap();
    assert_alike(&store, &there);
}

#[tokio::test]
async fn a_folder_or_a_mail_that_went_away_meanwhile_moves_nothing_else() {
    let (store, mut there) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &there).await.unwrap();
    // The mail was deleted on a phone, and the folder it was to go to renamed.
    there.drawers[0].letters.remove(0);
    let (done, end) = file(&store, &there, 7, &[("The room", "Trips")]).await;
    assert_eq!((end, done.missing, done.moved.len()), (Ok(()), 1, 0));
    assert_eq!(inbox(&store).len(), 2);
    there.drawers.remove(2);
    let (_, end) = file(&store, &there, 8, &[("[atlas/pm] Run passed", "Empty")]).await;
    assert_eq!(end, Err(crate::mail::imap::NO_FOLDER));
    // The inbox in a new life: its numbers may be other mails' now.
    there.drawers[0].validity = 2;
    let (_, end) = file(&store, &there, 9, &[("[atlas/pm] Run passed", "Trips")]).await;
    assert!(matches!(end, Err(MailError::Failed(_))));
    assert_eq!(
        (there.holds("INBOX").len(), there.holds("Trips").len()),
        (2, 2)
    );
}

#[tokio::test]
async fn a_pass_that_began_before_a_press_neither_drops_the_mail_nor_brings_it_back() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let (from, to) = (folder(&store, "Inbox"), folder(&store, "Trips"));
    // What the pass was told of both folders, before the press.
    let before = |uids: &[u32], next| Marks {
        all: uids.iter().copied().collect(),
        next: Some(next),
        ..Marks::default()
    };
    let (of_inbox, of_trips) = (before(&[4, 5, 9], 10), before(&[3, 6], 7));
    file(&store, &mailbox, 7, &[("The room", "Trips")])
        .await
        .1
        .unwrap();
    store::reconcile(&store.conn, to, &of_trips).unwrap();
    let (_, missing) = store::reconcile(&store.conn, from, &of_inbox).unwrap();
    assert_eq!(missing, [4]);
    let brought = store::NewMessage {
        uid: 4,
        received_at: "2026-12-05T09:00:00Z".into(),
        seen: false,
        flagged: false,
        answered: false,
        head: Default::default(),
        shape: Default::default(),
        remote_id: None,
    };
    store::put_messages(&store.conn, from, vec![brought]).unwrap();
    assert_alike(&store, &mailbox);
    // A mail that is gone when a later pass asks does go.
    store::reconcile(&store.conn, to, &before(&[3, 6], 8)).unwrap();
    assert_eq!(in_folder(&store, "Trips").len(), 2);
}

#[tokio::test]
async fn a_new_folder_is_made_once_and_can_be_filed_in() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let mut line = client(&mailbox).await;
    for name in ["Caf\u{e9} & bills", "Caf\u{e9} & bills"] {
        let id = make(&store, &mut line, SOURCE, name).await.unwrap();
        assert_eq!(folder(&store, "Caf\u{e9} & bills"), id);
    }
    assert_eq!(mailbox.now().len(), 4);
    assert_eq!(
        filed::folder_called(&store.conn, SOURCE, "trips").unwrap(),
        Some(folder(&store, "Trips"))
    );
    // PM leaves deleted mail alone, so it doesn't file there either.
    assert!(make(&store, &mut line, SOURCE, "Trash").await.is_err());
    // Never read before, it starts the life the server names, and undo works from it.
    file(&store, &mailbox, 7, &[("The room", "Caf\u{e9} & bills")])
        .await
        .1
        .unwrap();
    assert_eq!(in_folder(&store, "Caf\u{e9} & bills"), ["The room"]);
    undo(&store, &mailbox, 7).await;
    assert_eq!(inbox(&store).len(), 3);
}

#[test]
fn a_folders_name_is_one_the_server_can_keep() {
    assert_eq!(folder_name("  Work /  Clients ").unwrap(), "Work / Clients");
    for bad in [
        "", "  ", "/", "a//b", "/a", "a/", "In*", "50%", "a\"b", "a\\b", "InBox",
    ] {
        assert!(folder_name(bad).is_err(), "{bad}");
    }
    assert!(folder_name(&"a".repeat(81)).is_err());
}

#[tokio::test]
async fn pm_expects_a_mail_where_mail_like_it_lies_and_learns_from_each_press() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let (room, passed) = (
        id_of(&store, "The room"),
        id_of(&store, "[atlas/pm] Run passed"),
    );
    let expects = |id: i64| {
        filed::expected(&store.conn, &[id])
            .unwrap()
            .remove(&id)
            .unwrap()
    };
    // Two of Tom's lie in Trips, sorted there long before PM.
    let guess = expects(room).guess.unwrap();
    assert_eq!(
        (guess.folder, guess.like, guess.own),
        (folder(&store, "Trips"), Like::Sender, false)
    );
    assert_eq!(expects(passed).guess, None);
    // Only what was read is ready, and only what has a folder.
    assert!(filed::ready(&store.conn).unwrap().is_empty());
    for id in [room, passed] {
        store::put_opened(&store.conn, id, true).unwrap();
    }
    let ready: Vec<i64> = filed::ready(&store.conn)
        .unwrap()
        .iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(ready, [room]);

    // One press teaches the rest of its kind.
    file(&store, &mailbox, 7, &[("[atlas/pm] Run failed", "Empty")])
        .await
        .1
        .unwrap();
    let guess = expects(passed).guess.unwrap();
    assert_eq!(
        (guess.folder, guess.like, guess.own),
        (folder(&store, "Empty"), Like::Subject, true)
    );
    assert_eq!(filed::ready(&store.conn).unwrap().len(), 2);
    // Taken back, it was never said.
    undo(&store, &mailbox, 7).await;
    assert_eq!(
        expects(passed),
        filed::Expected {
            guess: None,
            likely: vec![]
        }
    );

    // A new address of a company PM knows.
    let conn = &store.conn;
    conn.execute(
        "UPDATE mail_messages SET from_address = 'crew@mail.pier4.example' WHERE id = ?1",
        [room],
    )
    .unwrap();
    assert_eq!(expects(room).guess, None, "two of a company are too few");
    assert_eq!(expects(room).likely, [folder(&store, "Trips")]);
}

#[tokio::test]
async fn a_mail_goes_only_to_a_folder_of_its_own_account_and_not_to_sent() {
    let (store, mut there) = (a_store(), mailbox(Says::NewNumbers));
    there.drawers.push(Drawer::new("Sent Messages", Vec::new()));
    read(&store, &there).await.unwrap();
    let id = id_of(&store, "The room");
    let conn = &store.conn;
    conn.execute_batch(
        "INSERT INTO connector_sources(id, provider, service, label, account_email) \
             VALUES ('icloudmail:b', 'icloud', 'mail', 'b', 'b@me.com'); \
         INSERT INTO mail_folders(id, source_id, path, name, role) \
             VALUES (900, 'icloudmail:b', 'Trips', 'Trips', 'other');",
    )
    .unwrap();
    for to in [900, folder(&store, "Sent"), 901] {
        assert!(filed::groups(conn, &[to_folder(id, to)]).is_err(), "{to}");
    }
    // Already there, not in PM, or named twice: nothing to ask the server.
    let here = folder(&store, "Inbox");
    let trips = folder(&store, "Trips");
    assert!(filed::groups(conn, &[to_folder(id, here)])
        .unwrap()
        .is_empty());
    assert!(filed::groups(conn, &[to_folder(12_345, trips)])
        .unwrap()
        .is_empty());
    let twice = [to_folder(id, trips), to_folder(id, trips)];
    assert_eq!(filed::groups(conn, &twice).unwrap()[0].items.len(), 1);
}

/// An account PM only reads (Gmail, until filing is turned on): no folder is expected and a press is
/// refused before anything is asked of a server.
#[tokio::test]
async fn an_account_pm_cannot_file_in_offers_nothing() {
    let store = a_store();
    read(&store, &mailbox(Says::NewNumbers)).await.unwrap();
    let conn = &store.conn;
    let id = id_of(&store, "The room");
    store::put_opened(conn, id, true).unwrap();
    let wanted = [to_folder(id, folder(&store, "Trips"))];
    assert_eq!(filed::expected(conn, &[id]).unwrap().len(), 1);
    assert_eq!(filed::ready(conn).unwrap().len(), 1);
    assert_eq!(filed::groups(conn, &wanted).unwrap().len(), 1);

    conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
    conn.execute(
        "UPDATE connector_sources SET id = 'other:sam', provider = 'google'",
        [],
    )
    .unwrap();
    conn.execute("UPDATE mail_folders SET source_id = 'other:sam'", [])
        .unwrap();
    assert!(filed::expected(conn, &[id]).unwrap().is_empty());
    assert!(filed::ready(conn).unwrap().is_empty());
    assert!(filed::groups(conn, &wanted).is_err());
    let refused = filed::must_file(conn, "other:sam").unwrap_err().to_string();
    assert!(refused.contains("Turn on filing"), "{refused}");
    // An Outlook account is another, until the same is turned on there (I-47).
    let outlook = store::outlook_source_id("sam@example.org");
    for files in [false, true] {
        store::link_outlook(conn, "sam@example.org", files, false).unwrap();
        assert_eq!(filed::must_file(conn, &outlook).is_ok(), files);
    }
}

/// What was filed goes with the account, and says nothing in a folder's next life.
#[tokio::test]
async fn what_was_filed_goes_with_the_account() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    file(&store, &mailbox, 7, &[("The room", "Trips")])
        .await
        .1
        .unwrap();
    store::put_validity(&store.conn, folder(&store, "Trips"), 2).unwrap();
    let back = filed::groups_back(&store.conn, 7).unwrap();
    assert_eq!((back.groups.len(), back.stuck), (0, 1));
    assert_eq!(count(&store, "SELECT COUNT(*) FROM mail_filings"), 1);
    store::unlink(&store.conn, "sam@icloud.com").unwrap();
    assert_eq!(count(&store, "SELECT COUNT(*) FROM mail_filings"), 0);
}

/// A rule moves a mail as a press does, but says nothing of where the person puts such mail by hand.
#[tokio::test]
async fn what_a_rule_moved_is_no_press_to_learn_from() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let (_, end) = file(&store, &mailbox, 7, &[("The room", "Empty")]).await;
    end.unwrap();
    let own = "SELECT COUNT(*) FROM mail_filings WHERE by_rule = 0";
    assert_eq!(count(&store, own), 1);
    filed::was_a_rule(&store.conn, 7).unwrap();
    assert_eq!(count(&store, own), 0);
    // It can be taken back all the same.
    undo(&store, &mailbox, 7).await;
    assert_alike(&store, &mailbox);
}

#[tokio::test]
async fn a_rule_marks_mail_read_where_it_is() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let ids = ["The room", "[atlas/pm] Run failed"].map(|s| id_of(&store, s));
    for id in ids {
        store::put_opened(&store.conn, id, true).unwrap();
    }
    let groups = filed::unread_of(&store.conn, SOURCE, &ids).unwrap();
    assert_eq!((groups.len(), groups[0].1.len()), (1, 2));
    assert!(filed::unread_of(&store.conn, "icloudmail:other", &ids)
        .unwrap()
        .is_empty());
    let mut line = client(&mailbox).await;
    for (folder, items) in &groups {
        mark_group(&store, &mut line, folder, items).await.unwrap();
    }
    let unread = "SELECT COUNT(*) FROM mail_messages WHERE seen = 0 AND id IN";
    let named = format!("{unread} ({}, {})", ids[0], ids[1]);
    assert_eq!(count(&store, &named), 0);
    // The server has them as read too, so there is nothing left to ask.
    assert!(filed::unread_of(&store.conn, SOURCE, &ids)
        .unwrap()
        .is_empty());
    let flags: Vec<_> = mailbox.now()[0].letters.iter().map(|l| l.flags).collect();
    assert_eq!(flags, ["\\Seen", "\\Seen", ""]);
    assert_alike(&store, &mailbox);
}

#[tokio::test]
async fn a_pile_moves_and_goes_back_in_parts_of_one_press() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    for subject in ["[atlas/pm] Run failed", "[atlas/pm] Run passed", "The room"] {
        let (done, end) = file(&store, &mailbox, 7, &[(subject, "Empty")]).await;
        end.unwrap();
        assert_eq!(done.press, Some(7));
    }
    assert_eq!(mailbox.holds("Empty").len(), 3);
    let mut back = filed::groups_back(&store.conn, 7).unwrap();
    assert!(back.only(2), "there is more");
    run(&store, &mailbox, &back.groups, 8).await.1.unwrap();
    filed::over(&store.conn, &back).unwrap();
    assert_eq!(mailbox.holds("Empty").len(), 1);
    assert_alike(&store, &mailbox);
    // One that can't be put back isn't asked for for ever.
    let mut back = filed::groups_back(&store.conn, 7).unwrap();
    assert!(!back.only(2));
    filed::over(&store.conn, &back).unwrap();
    let back = filed::groups_back(&store.conn, 7).unwrap();
    assert_eq!((back.groups.len(), back.stuck, back.gone), (0, 0, 0));
}

/// On a server the person named, with everything inside the inbox and a dot between.
#[tokio::test]
async fn mail_on_a_named_server_is_filed_where_its_folders_are() {
    const MIA: &str = "servermail:mia@pier4.example";
    let mailbox = Mailbox {
        manner: Manner {
            separator: ".",
            ..Manner::default()
        },
        files: Some(Says::NewNumbers),
        ..Mailbox::with(vec![
            Drawer::new("INBOX", vec![letter(4, TOM, "The room")]),
            Drawer::new("INBOX.Archive", Vec::new()),
        ])
    };
    let store = a_store();
    store::unlink(&store.conn, "sam@icloud.com").unwrap();
    let place = crate::mail::server::Place {
        host: "mail.pier4.example".into(),
        port: 993,
    };
    store::link_server(&store.conn, "mia@pier4.example", "mia", &place, true, None).unwrap();
    let mut client = client(&mailbox).await;
    let now = crate::mail::sync::tests::now();
    let pass = crate::mail::sync::pass(&store, &mut client, MIA, now).await;
    pass.unwrap();

    // A new folder goes where the others are, and other mail programs are told of it.
    let made = make(&store, &mut client, MIA, "Work/Bo\u{f6}ts").await;
    let path = "INBOX.Work.Bo&APY-ts";
    assert!(mailbox.heard().contains(&format!("SUBSCRIBE \"{path}\"")));
    // A dot would make two folders of it.
    let dotted = make(&store, &mut client, MIA, "St. Ives").await;
    assert_eq!(dotted, Err(NOT_A_NAME_HERE));

    let archive = store::folder_rows(&store.conn).unwrap()[MIA]
        .iter()
        .find(|f| f.role == store::Role::Archive)
        .expect("an archive")
        .id;
    let mut done = Filed::default();
    for (press, to, there) in [(1, made.unwrap(), path), (2, archive, "INBOX.Archive")] {
        let what = [to_folder(id_of(&store, "The room"), to)];
        let groups = filed::groups(&store.conn, &what).unwrap();
        let end = move_group(&store, &mut client, &groups[0], press, &mut done).await;
        end.unwrap();
        assert_eq!(mailbox.holds(there), ["The room"]);
        assert!(mailbox.holds("INBOX").is_empty());
    }
    for press in [2, 1] {
        let back = filed::groups_back(&store.conn, press).unwrap();
        let end = move_group(&store, &mut client, &back.groups[0], press + 10, &mut done).await;
        end.unwrap();
    }
    assert_eq!(mailbox.holds("INBOX"), ["The room"]);
}

/// What is left to tell the server, by the mails' subjects.
fn owed(store: &TestStore) -> Vec<(String, bool)> {
    let owed = filed::owed(&store.conn, SOURCE, None).unwrap();
    owed.iter()
        .flat_map(|(_, items)| items)
        .map(|i| {
            let (mail, _) = store::mail(&store.conn, i.mail.unwrap()).unwrap().unwrap();
            (mail.row.subject, i.mark.unwrap())
        })
        .collect()
}

async fn tell(store: &TestStore, mailbox: &Mailbox) {
    let mut line = client(mailbox).await;
    for (folder, items) in filed::owed(&store.conn, SOURCE, None).unwrap() {
        mark_group(store, &mut line, &folder, &items).await.unwrap();
    }
}

fn is_unread(store: &TestStore, id: i64) -> bool {
    store::mail(&store.conn, id).unwrap().unwrap().0.row.unread
}

#[tokio::test]
async fn what_was_read_or_marked_unread_in_pm_is_told_to_the_server_once() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let flags = |drawer: usize| -> Vec<&str> {
        let now = mailbox.now();
        now[drawer].letters.iter().map(|l| l.flags).collect()
    };
    let (room, boat) = (id_of(&store, "The room"), id_of(&store, "The boat"));
    assert!(owed(&store).is_empty());
    for id in [room, boat] {
        store::put_opened(&store.conn, id, true).unwrap();
    }
    // No line, or PM was closed: a pass later it is still known, and still read here.
    read(&store, &mailbox).await.unwrap();
    let both = [("The room".into(), true), ("The boat".into(), true)];
    assert_eq!(owed(&store), both);
    assert!(!is_unread(&store, room));
    let one = filed::owed(&store.conn, SOURCE, Some(&[room, 999])).unwrap();
    assert_eq!((one.len(), one[0].1.len()), (1, 1));
    tell(&store, &mailbox).await;
    assert_eq!(
        (flags(0), flags(1)),
        (vec!["\\Seen", "", ""], vec!["\\Seen", ""])
    );
    assert!(owed(&store).is_empty());

    // Unread again, which it is here at once and after a pass that read the old mark.
    store::put_opened(&store.conn, room, false).unwrap();
    read(&store, &mailbox).await.unwrap();
    assert!(is_unread(&store, room));
    assert_eq!(owed(&store), [("The room".into(), false)]);
    tell(&store, &mailbox).await;
    assert_eq!(flags(0), ["", "", ""]);
    read(&store, &mailbox).await.unwrap();
    assert!(is_unread(&store, room) && owed(&store).is_empty());

    // Both before the server was told: nothing is left to say.
    store::put_opened(&store.conn, room, true).unwrap();
    store::put_opened(&store.conn, room, false).unwrap();
    store::put_opened(&store.conn, boat, false).unwrap();
    store::put_opened(&store.conn, boat, true).unwrap();
    assert!(owed(&store).is_empty());
    assert!(is_unread(&store, room) && !is_unread(&store, boat));
    // Another account is never asked about these.
    assert!(filed::owed(&store.conn, "icloudmail:other", None)
        .unwrap()
        .is_empty());
}

/// The person changes their mind while the server is being told.
#[tokio::test]
async fn the_last_press_wins_over_what_the_server_was_just_told() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let room = id_of(&store, "The room");
    for read_it in [true, false] {
        store::put_opened(&store.conn, room, read_it).unwrap();
        let asked = filed::owed(&store.conn, SOURCE, None).unwrap();
        store::put_opened(&store.conn, room, !read_it).unwrap();
        let mut line = client(&mailbox).await;
        for (folder, items) in &asked {
            mark_group(&store, &mut line, folder, items).await.unwrap();
        }
        assert_eq!(is_unread(&store, room), read_it);
        assert_eq!(owed(&store), [("The room".into(), !read_it)]);
        tell(&store, &mailbox).await;
        assert_eq!(is_unread(&store, room), read_it);
        // Ready for the other way round.
        store::put_opened(&store.conn, room, true).unwrap();
        tell(&store, &mailbox).await;
    }
}

/// A mail marked unread in PM and filed before the server knew goes there as an unread one.
#[tokio::test]
async fn a_mail_marked_unread_is_unread_where_it_is_filed() {
    let (store, mailbox) = (a_store(), mailbox(Says::NewNumbers));
    read(&store, &mailbox).await.unwrap();
    let room = id_of(&store, "The room");
    store::put_opened(&store.conn, room, true).unwrap();
    tell(&store, &mailbox).await;
    store::put_opened(&store.conn, room, false).unwrap();
    // Nor is it one of those that are read and can be sorted away.
    assert!(filed::ready(&store.conn).unwrap().is_empty());
    file(&store, &mailbox, 7, &[("The room", "Empty")])
        .await
        .1
        .unwrap();
    assert_eq!(mailbox.now()[2].letters[0].flags, "");
    assert!(is_unread(&store, room) && owed(&store).is_empty());
}

/// Which mailboxes can be told. Gmail's and Outlook's permission only reads until filing is turned on.
#[tokio::test]
async fn only_a_mailbox_pm_may_change_is_told() {
    let store = a_store();
    read(&store, &mailbox(Says::NewNumbers)).await.unwrap();
    let (conn, room) = (&store.conn, id_of(&store, "The room"));
    assert_eq!(
        filed::to_tell(conn, &[room, 999]).unwrap(),
        [(SOURCE.to_string(), vec![room])].into()
    );
    let can = |provider, files| {
        let mut account = store::account(conn, SOURCE).unwrap().unwrap();
        (account.provider, account.sign_in.files) = (provider, files);
        filed::can_mark(&account)
    };
    assert!(can(Provider::Icloud, false) && can(Provider::Server, false));
    for asks in [Provider::Gmail, Provider::Outlook] {
        assert!(can(asks, true) && !can(asks, false));
    }
}
