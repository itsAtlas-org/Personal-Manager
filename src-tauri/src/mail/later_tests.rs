// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! What was pressed without a connection, against the made-up mailboxes: PM shows it at once, the mailbox hears
//! of it after a pass, and where somebody did something else there meanwhile the person is asked.

use rusqlite::Connection;

use super::*;
use crate::mail::filed::Wanted;
use crate::mail::filing::{carry_group, move_group, relabel_group, Filed};
use crate::mail::imap::NO_FOLDER;
use crate::mail::store::{self, Scope};

fn names(conn: &Connection, which: &str) -> Vec<String> {
    conn.prepare(which)
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect()
}

fn id_of(conn: &Connection, subject: &str) -> i64 {
    conn.query_row(
        "SELECT id FROM mail_messages WHERE subject = ?1",
        [subject],
        |r| r.get(0),
    )
    .expect(subject)
}

fn folder_id(conn: &Connection, name: &str) -> i64 {
    conn.query_row(
        "SELECT id FROM mail_folders WHERE name = ?1 OR path = ?1",
        [name],
        |r| r.get(0),
    )
    .expect(name)
}

/// "Move to", kept because there is no connection.
fn kept(conn: &Connection, press: i64, what: &[(&str, &str)]) {
    let wanted: Vec<Wanted> = what
        .iter()
        .map(|(subject, to)| Wanted {
            id: id_of(conn, subject),
            folder: folder_id(conn, to),
            from: None,
        })
        .collect();
    let groups = filed::groups(conn, &wanted).unwrap();
    assert_eq!(keep(conn, press, &groups).unwrap().len(), what.len());
}

fn binned(conn: &Connection, press: i64, subject: &str) {
    let groups = filed::to_bin(conn, &[id_of(conn, subject)]).unwrap();
    assert_eq!(keep(conn, press, &groups).unwrap().len(), 1);
}

fn left(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM mail_later", [], |r| r.get(0))
        .unwrap()
}

fn laid(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM mail_later_was", [], |r| r.get(0))
        .unwrap()
}

/// What the person is asked about: the mail, where they put it, why it stands still and where it is now.
fn asked(conn: &Connection) -> Vec<(String, String, Option<Stuck>, Option<String>)> {
    let all = changes(conn).unwrap().into_iter();
    all.map(|c| (c.subject, c.to, c.stuck, c.now)).collect()
}

mod imap {
    use super::*;
    use crate::mail::imap::fake::{Drawer, Letter, Mailbox, Says};
    use crate::mail::sync::tests::{a_store, read, subjects, wanted, TestStore, SOURCE};
    use crate::secret::Secret;

    const TOM: &str = "Tom Reed <tom@pier4.example>";

    fn letter(uid: u32, subject: &str) -> Letter {
        let day = format!("{uid:02}-Dec-2026 09:00:00 +0000");
        let mut one = Letter::new(uid, TOM, subject, &day, "Hello");
        // Its own id, which stays when it is moved.
        one.headers = one.headers.replace(
            "Subject: ",
            &format!(
                "Message-ID: <{}@pier4.example>\r\nSubject: ",
                subject.len() * 100 + uid as usize
            ),
        );
        one
    }

    fn mailbox(says: Says) -> Mailbox {
        Mailbox {
            files: Some(says),
            ..Mailbox::with(vec![
                Drawer::new(
                    "INBOX",
                    vec![
                        letter(4, "The room"),
                        letter(5, "The keys"),
                        letter(9, "The bill"),
                    ],
                ),
                Drawer::new("Trips", vec![letter(3, "The boat")]),
                Drawer::new("House", Vec::new()),
                Drawer::new("Deleted Messages", Vec::new()),
            ])
        }
    }

    async fn linked(says: Says) -> (TestStore, Mailbox) {
        let (store, mailbox) = (a_store(), mailbox(says));
        read(&store, &mailbox).await.unwrap();
        (store, mailbox)
    }

    fn shown(store: &TestStore, name: &str) -> Vec<String> {
        let id = folder_id(&store.conn, name);
        subjects(store, &wanted(Scope::Folder { id }))
    }

    /// A pass, and then what waits: as `read_one` has it.
    async fn back_online(store: &TestStore, mailbox: &Mailbox) -> Vec<MailError> {
        read(store, mailbox).await.unwrap();
        judge(&store.conn, SOURCE).unwrap();
        tell(store, mailbox).await
    }

    async fn tell(store: &TestStore, mailbox: &Mailbox) -> Vec<MailError> {
        let mut refusals = Vec::new();
        let mut client = mailbox.open().await;
        client.login("sam", &Secret::from("abcd")).await.unwrap();
        for one in due(&store.conn, SOURCE).unwrap() {
            let mut done = Filed::default();
            let end = move_group(store, &mut client, &one.group, one.press, &mut done).await;
            told(&store.conn, &one, &done.moved).unwrap();
            if let Err(e) = end {
                refused(&store.conn, &one, e).unwrap();
                refusals.push(e);
            }
        }
        refusals
    }

    /// Somebody does this in another mail program.
    fn elsewhere(mailbox: &Mailbox, subject: &str, to: Option<&str>) {
        let mut all = mailbox.now();
        let mut taken = None;
        for drawer in &mut all {
            let at = drawer
                .letters
                .iter()
                .position(|l| l.headers.contains(&format!("Subject: {subject}")));
            if let Some(at) = at {
                taken = Some(drawer.letters.remove(at));
            }
        }
        if let Some(to) = to {
            let drawer = all.iter_mut().find(|d| d.path == to).unwrap();
            let mut one = taken.expect(subject);
            one.uid = 50 + drawer.letters.len() as u32;
            drawer.letters.push(one);
        }
        *mailbox.changed.lock().unwrap() = Some(all);
    }

    #[tokio::test]
    async fn a_press_is_shown_at_once_and_told_after_the_next_pass() {
        let (store, mailbox) = linked(Says::NewNumbers).await;
        kept(
            &store.conn,
            7,
            &[("The room", "Trips"), ("The keys", "House")],
        );
        assert_eq!(shown(&store, "INBOX"), ["The bill"]);
        assert_eq!(shown(&store, "Trips"), ["The room", "The boat"]);
        assert_eq!(shown(&store, "House"), ["The keys"]);
        // Its text and files are still asked for where the server has it.
        let room = id_of(&store.conn, "The room");
        let (_, at) = store::mail(&store.conn, room).unwrap().unwrap();
        let at = at.unwrap();
        assert_eq!((at.path.as_str(), at.uid), ("INBOX", 4));

        // A pass changes nothing of it, neither here nor there.
        read(&store, &mailbox).await.unwrap();
        judge(&store.conn, SOURCE).unwrap();
        assert_eq!(shown(&store, "INBOX"), ["The bill"]);
        assert_eq!(mailbox.holds("INBOX").len(), 3);
        assert_eq!((left(&store.conn), laid(&store.conn)), (2, 2));

        assert!(tell(&store, &mailbox).await.is_empty());
        assert_eq!((left(&store.conn), laid(&store.conn)), (0, 0));
        assert_eq!(mailbox.holds("INBOX"), ["The bill"]);
        assert_eq!(mailbox.holds("Trips"), ["The boat", "The room"]);
        for _ in 0..2 {
            assert_eq!(shown(&store, "Trips"), ["The room", "The boat"]);
            assert_eq!(shown(&store, "INBOX"), ["The bill"]);
            read(&store, &mailbox).await.unwrap();
        }
        // It is a press like any other now: what it moved goes back.
        let back = filed::groups_back(&store.conn, 7).unwrap();
        assert_eq!((back.groups.len(), back.stuck, back.gone), (2, 0, 0));
    }

    #[tokio::test]
    async fn only_the_last_place_counts_and_a_press_taken_back_never_leaves_pm() {
        let (store, mailbox) = linked(Says::NewNumbers).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        kept(&store.conn, 8, &[("The room", "House")]);
        binned(&store.conn, 9, "The room");
        assert_eq!(shown(&store, "Deleted Messages"), ["The room"]);
        assert_eq!(take_back(&store.conn, 9).unwrap(), 1);
        assert_eq!(shown(&store, "House"), ["The room"]);
        // One from the middle: the last starts where that one did.
        assert_eq!(take_back(&store.conn, 7).unwrap(), 1);
        assert_eq!(shown(&store, "House"), ["The room"]);
        kept(&store.conn, 10, &[("The room", "Trips")]);

        assert!(back_online(&store, &mailbox).await.is_empty());
        let moves = mailbox
            .heard()
            .iter()
            .filter(|l| l.contains("UID MOVE"))
            .count();
        assert_eq!(moves, 1);
        assert_eq!(mailbox.holds("Trips"), ["The boat", "The room"]);
        assert_eq!(left(&store.conn), 0);

        kept(&store.conn, 11, &[("The bill", "House")]);
        assert_eq!(take_back(&store.conn, 11).unwrap(), 1);
        assert_eq!(shown(&store, "INBOX"), ["The bill", "The keys"]);
        assert_eq!((left(&store.conn), laid(&store.conn)), (0, 0));
        assert!(due(&store.conn, SOURCE).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_mail_moved_somewhere_else_meanwhile_is_the_persons_to_decide() {
        for mine in [true, false] {
            let (store, mailbox) = linked(Says::NewNumbers).await;
            kept(
                &store.conn,
                7,
                &[("The room", "Trips"), ("The keys", "Trips")],
            );
            elsewhere(&mailbox, "The room", Some("House"));
            assert!(back_online(&store, &mailbox).await.is_empty());
            // What nothing speaks against went, and the other is where they put it there.
            assert_eq!(mailbox.holds("Trips"), ["The boat", "The keys"]);
            assert_eq!(mailbox.holds("House"), ["The room"]);
            assert_eq!(shown(&store, "House"), ["The room"]);
            assert_eq!(
                asked(&store.conn),
                [(
                    "The room".to_string(),
                    "Trips".to_string(),
                    Some(Stuck::Elsewhere),
                    Some("House".to_string())
                )]
            );
            // Nothing goes out while it waits for an answer.
            back_online(&store, &mailbox).await;
            assert_eq!(mailbox.holds("House"), ["The room"]);

            let id = changes(&store.conn).unwrap()[0].id;
            assert_eq!(
                decide(&store.conn, id, mine).unwrap().as_deref(),
                Some(SOURCE)
            );
            assert!(tell(&store, &mailbox).await.is_empty());
            assert_eq!(left(&store.conn), 0);
            let (there, not) = if mine {
                ("Trips", "House")
            } else {
                ("House", "Trips")
            };
            assert!(mailbox.holds(there).contains(&"The room".to_string()));
            assert!(shown(&store, there).contains(&"The room".to_string()));
            assert!(!mailbox.holds(not).contains(&"The room".to_string()));
            // Asked twice, once is enough.
            assert_eq!(decide(&store.conn, id, mine).unwrap(), None);
        }
    }

    #[tokio::test]
    async fn what_happened_there_anyway_needs_no_question() {
        let (store, mailbox) = linked(Says::NewNumbers).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        binned(&store.conn, 8, "The keys");
        kept(&store.conn, 9, &[("The bill", "House")]);
        elsewhere(&mailbox, "The room", Some("Trips"));
        elsewhere(&mailbox, "The keys", None);
        elsewhere(&mailbox, "The bill", None);
        assert!(back_online(&store, &mailbox).await.is_empty());
        assert!(!mailbox.heard().iter().any(|l| l.contains("UID MOVE")));
        // Moved there, and deleted there: both as they wanted. Deleted there and filed here isn't.
        assert_eq!(
            asked(&store.conn),
            [(
                "The bill".to_string(),
                "House".to_string(),
                Some(Stuck::Gone),
                None
            )]
        );
        let id = changes(&store.conn).unwrap()[0].id;
        assert!(decide(&store.conn, id, true).is_err());
        decide(&store.conn, id, false).unwrap();
        assert_eq!(left(&store.conn), 0);
    }

    #[tokio::test]
    async fn what_the_server_refuses_is_tried_three_times_and_then_asked_about() {
        let (store, mailbox) = linked(Says::No("[NOPERM] no")).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        for _ in 0..2 {
            assert_eq!(back_online(&store, &mailbox).await.len(), 1);
            assert_eq!(shown(&store, "Trips"), ["The room", "The boat"]);
            assert_eq!(asked(&store.conn)[0].2, None);
        }
        back_online(&store, &mailbox).await;
        assert_eq!(asked(&store.conn)[0].2, Some(Stuck::Refused));
        assert!(changes(&store.conn).unwrap()[0].why.is_some());
        // Where it is, and not where it couldn't go.
        assert_eq!(shown(&store, "Trips"), ["The boat"]);
        assert!(back_online(&store, &mailbox).await.is_empty());

        // A dead line is no refusal, however often.
        kept(&store.conn, 8, &[("The keys", "Trips")]);
        for _ in 0..5 {
            let one = due(&store.conn, SOURCE).unwrap().remove(0);
            refused(&store.conn, &one, MailError::Offline).unwrap();
        }
        assert_eq!(asked(&store.conn)[0].2, None);
        let one = due(&store.conn, SOURCE).unwrap().remove(0);
        refused(&store.conn, &one, NO_FOLDER).unwrap();
        assert!(waits(&store.conn, SOURCE).unwrap());
    }

    #[tokio::test]
    async fn a_press_taken_back_on_its_way_is_undone_there_too() {
        let (store, mailbox) = linked(Says::NewNumbers).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        let one = due(&store.conn, SOURCE).unwrap().remove(0);
        // Undo comes while the server is being told.
        assert_eq!(take_back(&store.conn, 7).unwrap(), 1);
        assert!(shown(&store, "INBOX").contains(&"The room".to_string()));
        let mut client = mailbox.open().await;
        client.login("sam", &Secret::from("abcd")).await.unwrap();
        let mut done = Filed::default();
        move_group(&store, &mut client, &one.group, 7, &mut done)
            .await
            .unwrap();
        told(&store.conn, &one, &done.moved).unwrap();
        assert!(mailbox.holds("Trips").contains(&"The room".to_string()));
        assert!(shown(&store, "INBOX").contains(&"The room".to_string()));
        assert!(back_online(&store, &mailbox).await.is_empty());
        assert!(mailbox.holds("INBOX").contains(&"The room".to_string()));
        assert_eq!(left(&store.conn), 0);
        assert!(filed::groups_back(&store.conn, 7)
            .unwrap()
            .groups
            .is_empty());
    }

    #[tokio::test]
    async fn a_press_from_before_is_taken_back_without_a_connection() {
        let (store, mailbox) = linked(Says::NewNumbers).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        back_online(&store, &mailbox).await;
        let back = in_truth_everywhere(&store.conn, |c| filed::groups_back(c, 7)).unwrap();
        keep(&store.conn, 8, &back.groups).unwrap();
        assert!(shown(&store, "INBOX").contains(&"The room".to_string()));
        assert!(mailbox.holds("Trips").contains(&"The room".to_string()));
        assert!(back_online(&store, &mailbox).await.is_empty());
        assert!(mailbox.holds("INBOX").contains(&"The room".to_string()));
        assert!(filed::groups_back(&store.conn, 7)
            .unwrap()
            .groups
            .is_empty());
    }

    #[tokio::test]
    async fn a_folder_that_was_numbered_anew_keeps_what_waits() {
        let (store, mailbox) = linked(Says::NewNumbers).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        let mut all = mailbox.now();
        all[0].validity += 1;
        for letter in &mut all[0].letters {
            letter.uid += 100;
        }
        *mailbox.changed.lock().unwrap() = Some(all);
        assert!(back_online(&store, &mailbox).await.is_empty());
        assert_eq!(mailbox.holds("Trips"), ["The boat", "The room"]);
        assert_eq!(left(&store.conn), 0);
    }

    #[tokio::test]
    async fn a_server_that_gives_no_new_numbers_is_no_reason_to_ask() {
        let (store, mailbox) = linked(Says::Nothing).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        for _ in 0..2 {
            assert!(back_online(&store, &mailbox).await.is_empty());
            assert!(asked(&store.conn).is_empty());
        }
        assert_eq!(shown(&store, "Trips"), ["The room", "The boat"]);
    }

    #[tokio::test]
    async fn a_rule_or_a_pile_leaves_a_mail_alone_that_waits() {
        let (store, _) = linked(Says::NewNumbers).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        let wanted = ["The room", "The keys"].map(|subject| Wanted {
            id: id_of(&store.conn, subject),
            folder: folder_id(&store.conn, "House"),
            from: None,
        });
        let mut groups = filed::groups(&store.conn, &wanted).unwrap();
        leave_out(&store.conn, &mut groups).unwrap();
        assert_eq!(groups.iter().map(|g| g.items.len()).sum::<usize>(), 1);
    }

    #[tokio::test]
    async fn all_of_it_goes_with_the_account() {
        let (store, _) = linked(Says::NewNumbers).await;
        kept(&store.conn, 7, &[("The room", "Trips")]);
        store
            .conn
            .execute("DELETE FROM connector_sources WHERE id = ?1", [SOURCE])
            .unwrap();
        assert_eq!((left(&store.conn), laid(&store.conn)), (0, 0));
        assert!(names(&store.conn, "SELECT subject FROM mail_messages").is_empty());
    }
}

mod gmail {
    use super::*;
    use crate::mail::gmail;
    use crate::mail::gmail::sync::tests::{
        a_mailbox, a_store, folder, read, subjects, Gmail, TestStore, SOURCE,
    };

    async fn linked() -> (TestStore, Gmail) {
        let (store, gmail) = (a_store(), a_mailbox());
        let trips = ("Label_2".to_string(), "Trips".to_string());
        gmail.labels.borrow_mut().push(trips);
        store::link_gmail(&store.conn, "mia@example.org", true, false).unwrap();
        read(&store, &gmail).await.unwrap();
        (store, gmail)
    }

    async fn back_online(store: &TestStore, gmail: &Gmail) {
        read(store, gmail).await.unwrap();
        judge(&store.conn, SOURCE).unwrap();
        for _ in 0..5 {
            for one in due(&store.conn, SOURCE).unwrap() {
                let (mut done, mut client) = (Filed::default(), gmail::Client::new(gmail));
                relabel_group(store, &mut client, &one.group, one.press, &mut done)
                    .await
                    .unwrap();
                told(&store.conn, &one, &done.moved).unwrap();
            }
        }
        read(store, gmail).await.unwrap();
    }

    fn shown(store: &TestStore, name: &str) -> Vec<String> {
        subjects(store, folder(store, name))
    }

    #[tokio::test(start_paused = true)]
    async fn labels_are_shown_at_once_and_told_press_by_press() {
        let (store, gmail) = linked().await;
        kept(
            &store.conn,
            7,
            &[("Boiler", "Trips"), ("Winter storage", "All mail")],
        );
        assert!(subjects(&store, Scope::Inboxes).is_empty());
        assert_eq!(shown(&store, "Trips"), ["Boiler"]);
        // And on from there.
        let wanted = Wanted {
            id: id_of(&store.conn, "Boiler"),
            folder: folder_id(&store.conn, "Boat"),
            from: Some(folder_id(&store.conn, "Trips")),
        };
        let groups = filed::groups(&store.conn, &[wanted]).unwrap();
        keep(&store.conn, 8, &groups).unwrap();
        assert!(shown(&store, "Trips").is_empty());
        read(&store, &gmail).await.unwrap();
        assert!(shown(&store, "Boat").contains(&"Boiler".to_string()));
        assert_eq!(gmail.worn("a4"), ["INBOX", "STARRED", "UNREAD"]);

        back_online(&store, &gmail).await;
        assert_eq!(left(&store.conn), 0);
        assert_eq!(gmail.worn("a4"), ["Label_1", "STARRED", "UNREAD"]);
        assert_eq!(gmail.worn("a2"), ["Label_1"]);
        assert!(shown(&store, "Boat").contains(&"Boiler".to_string()));
        // Both presses can be taken back, the last one first.
        for (press, worn) in [(8, "Label_2"), (7, "INBOX")] {
            let back = filed::groups_back(&store.conn, press).unwrap();
            let groups: Vec<Group> = back
                .groups
                .into_iter()
                .filter(|g| g.items.iter().any(|i| i.remote_id.as_deref() == Some("a4")))
                .collect();
            keep(&store.conn, 20 + press, &groups).unwrap();
            back_online(&store, &gmail).await;
            assert!(gmail.worn("a4").contains(&worn.to_string()), "{press}");
        }
        assert!(!gmail.worn("a4").contains(&"Label_2".to_string()));
    }

    #[tokio::test(start_paused = true)]
    async fn a_deleted_mail_is_in_the_bin_at_once_and_comes_back_with_its_labels() {
        let (store, gmail) = linked().await;
        binned(&store.conn, 7, "Winter storage");
        assert!(shown(&store, "Bin").contains(&"Winter storage".to_string()));
        assert!(!shown(&store, "Boat").contains(&"Winter storage".to_string()));
        take_back(&store.conn, 7).unwrap();
        assert!(shown(&store, "Boat").contains(&"Winter storage".to_string()));
        assert!(subjects(&store, Scope::Inboxes).contains(&"Winter storage".to_string()));

        binned(&store.conn, 8, "Winter storage");
        back_online(&store, &gmail).await;
        assert_eq!(gmail.worn("a2"), ["Label_1", "TRASH"]);
        let back = filed::groups_back(&store.conn, 8).unwrap();
        keep(&store.conn, 9, &back.groups).unwrap();
        assert!(subjects(&store, Scope::Inboxes).contains(&"Winter storage".to_string()));
        back_online(&store, &gmail).await;
        assert_eq!(gmail.worn("a2"), ["INBOX", "Label_1"]);
        assert!(shown(&store, "Boat").contains(&"Winter storage".to_string()));
        assert_eq!((left(&store.conn), laid(&store.conn)), (0, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn a_mail_filed_or_deleted_there_meanwhile_is_asked_about() {
        // What happens at Gmail, and whether that goes against "Boiler to Trips".
        for (on, off, asks) in [
            (&["Label_1"][..], &["INBOX"][..], Some("Boat")),
            (&["TRASH"][..], &["INBOX"][..], Some("Bin")),
            // Only archived, or labelled and left in the inbox: both can be had.
            (&[][..], &["INBOX"][..], None),
            (&["Label_1"][..], &[][..], None),
            (&["Label_2"][..], &["INBOX"][..], None),
        ] {
            let (store, gmail) = linked().await;
            kept(&store.conn, 7, &[("Boiler", "Trips")]);
            gmail.happen("a4", on, off);
            back_online(&store, &gmail).await;
            let now: Vec<Option<String>> = asked(&store.conn)
                .into_iter()
                .map(|(.., now)| now)
                .collect();
            assert_eq!(
                now,
                asks.map(|n| Some(n.to_string()))
                    .into_iter()
                    .collect::<Vec<_>>()
            );
            if asks.is_none() {
                assert!(gmail.worn("a4").contains(&"Label_2".to_string()));
                continue;
            }
            assert!(!gmail.worn("a4").contains(&"Label_2".to_string()));
            let id = changes(&store.conn).unwrap()[0].id;
            decide(&store.conn, id, true).unwrap();
            back_online(&store, &gmail).await;
            let worn = gmail.worn("a4");
            assert!(worn.contains(&"Label_2".to_string()), "{worn:?}");
            assert!(!worn.contains(&on[0].to_string()), "{worn:?}");
            assert_eq!(shown(&store, "Trips"), ["Boiler"]);
            assert_eq!(left(&store.conn), 0);
        }
    }

    /// Spam stays spam: PM takes nothing out of there, whatever was pressed before.
    #[tokio::test(start_paused = true)]
    async fn nothing_is_taken_out_of_spam() {
        let (store, gmail) = linked().await;
        kept(&store.conn, 7, &[("Boiler", "Trips")]);
        gmail.happen("a4", &["SPAM"], &["INBOX"]);
        back_online(&store, &gmail).await;
        let id = changes(&store.conn).unwrap()[0].id;
        assert!(decide(&store.conn, id, true).is_err());
        assert_eq!(left(&store.conn), 1);
        decide(&store.conn, id, false).unwrap();
        assert!(gmail.worn("a4").contains(&"SPAM".to_string()));
    }
}

mod outlook {
    use super::*;
    use crate::mail::outlook;
    use crate::mail::outlook::sync::tests::{
        a_mailbox, a_store, folder, read, subjects, Outlook, TestStore, SOURCE,
    };

    async fn back_online(store: &TestStore, outlook: &Outlook) {
        read(store, outlook).await.unwrap();
        judge(&store.conn, SOURCE).unwrap();
        for one in due(&store.conn, SOURCE).unwrap() {
            let (mut done, client) = (Filed::default(), outlook::Client::new(outlook));
            carry_group(store, &client, &one.group, one.press, &mut done)
                .await
                .unwrap();
            told(&store.conn, &one, &done.moved).unwrap();
        }
        read(store, outlook).await.unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn an_outlook_mail_goes_where_it_was_put_and_can_come_back() {
        let (store, mailbox) = (a_store(), a_mailbox());
        store::link_outlook(&store.conn, "mia@example.org", true, false).unwrap();
        read(&store, &mailbox).await.unwrap();
        let before = subjects(&store, Scope::Inboxes);
        let subject = before[0].clone();
        binned(&store.conn, 7, &subject);
        let bin: String = store
            .conn
            .query_row(
                "SELECT name FROM mail_folders WHERE role = 'trash'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!subjects(&store, Scope::Inboxes).contains(&subject));
        back_online(&store, &mailbox).await;
        assert!(subjects(&store, folder(&store, &bin)).contains(&subject));
        assert_eq!((left(&store.conn), laid(&store.conn)), (0, 0));
        let back = filed::groups_back(&store.conn, 7).unwrap();
        keep(&store.conn, 8, &back.groups).unwrap();
        assert_eq!(subjects(&store, Scope::Inboxes), before);
        back_online(&store, &mailbox).await;
        assert_eq!(subjects(&store, Scope::Inboxes), before);
        assert_eq!(left(&store.conn), 0);
    }
}
