// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The sync and the store together, against the made-up server (`imap::fake`), which panics on anything
//! that would change a mailbox.

use std::cell::{Cell, RefCell};

use super::store::{Marks, Scope, SignIn, Wanted};
use super::*;
use crate::mail::imap::fake::{Drawer, Letter, Mailbox};
use crate::secret::Secret;

const DB_KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const ID: &str = "sam@icloud.com";
pub(in crate::mail) const SOURCE: &str = "icloudmail:sam@icloud.com";

pub(in crate::mail) struct TestStore {
    pub(in crate::mail) conn: Connection,
    told: Cell<u32>,
    copied: RefCell<Vec<Progress>>,
    /// The person pressed Refresh. How many mails there were each time PM had what is new.
    asked: Cell<bool>,
    looked: RefCell<Vec<i64>>,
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
    fn is_asked(&self) -> bool {
        self.asked.get()
    }
    fn looked(&self) {
        let mails = count(self, "SELECT COUNT(*) FROM mail_messages");
        self.looked.borrow_mut().push(mails);
    }
}

fn sign_in(address: &str) -> SignIn {
    SignIn {
        address: address.into(),
        login: "sam".into(),
        files: false,
        sends: false,
        rules: false,
        name: String::new(),
        assistant: None,
        server: None,
        sends_by: None,
    }
}

pub(in crate::mail) fn a_store() -> TestStore {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), DB_KEY).unwrap();
    store::link(&conn, ID, &sign_in(ID)).unwrap();
    TestStore {
        conn,
        told: Cell::new(0),
        copied: RefCell::default(),
        asked: Cell::new(false),
        looked: RefCell::default(),
        _dir: dir,
    }
}

pub(in crate::mail) fn now() -> DateTime<Utc> {
    "2026-12-29T12:00:00Z".parse().unwrap()
}

pub(in crate::mail) async fn read(store: &TestStore, mailbox: &Mailbox) -> Step<Report> {
    let mut client = mailbox.open().await;
    client.login("sam", &Secret::from("abcd")).await.unwrap();
    pass(store, &mut client, SOURCE, now()).await
}

pub(in crate::mail) fn wanted(scope: Scope) -> Wanted {
    Wanted {
        scope,
        words: String::new(),
        unread_only: false,
        stacked: false,
        after: None,
    }
}

pub(in crate::mail) fn subjects(store: &TestStore, wanted: &Wanted) -> Vec<String> {
    let page = store::list(&store.conn, wanted).unwrap();
    page.rows.into_iter().map(|r| r.subject).collect()
}

pub(in crate::mail) fn inbox(store: &TestStore) -> Vec<store::MailRow> {
    store::list(&store.conn, &wanted(Scope::Inboxes))
        .unwrap()
        .rows
}

pub(in crate::mail) fn count(store: &TestStore, sql: &str) -> i64 {
    store.conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

/// A mailbox with something in each kind of folder.
fn mailbox() -> Mailbox {
    let letter = Letter::new;
    let mut starred = letter(
        7,
        "Tom Reed <tom@example.org>",
        "Boiler",
        "28-Dec-2026 09:00:00 +0100",
        "The boiler man comes on Tuesday.",
    );
    starred.flags = "\\Seen \\Flagged";
    let mut page = letter(
        9,
        "\"Shop\" <news@shop.example>",
        "Sale",
        "29-Dec-2026 08:00:00 +0000",
        "Fallback words",
    );
    page.html = Some("<p>Big sale</p><a href=\"https://shop.example/x\">See it</a>".into());
    let old = letter(
        2,
        "Ann <ann@example.org>",
        "Old plans",
        "01-Mar-2026 10:00:00 +0000",
        "From long ago",
    );
    let mut sent = Drawer::new(
        "Sent Messages",
        vec![letter(
            1,
            "Sam <sam@icloud.com>",
            "Re: Boiler",
            "28-Dec-2026 10:00:00 +0000",
            "Fine by me.",
        )],
    );
    sent.marks = "\\HasNoChildren \\Sent";
    let junk = |path| {
        Drawer::new(
            path,
            vec![letter(
                1,
                "x@example.org",
                "Out of the way",
                "28-Dec-2026 10:00:00 +0000",
                "no",
            )],
        )
    };
    Mailbox::with(vec![
        junk("Junk"),
        Drawer::new(
            "GitHub",
            vec![letter(
                3,
                "bot@example.org",
                "Build passed",
                "20-Dec-2026 10:00:00 +0000",
                "All green",
            )],
        ),
        sent,
        junk("Deleted Messages"),
        junk("Drafts"),
        Drawer::new("INBOX", vec![old, starred, page]),
    ])
}

#[tokio::test]
async fn a_first_pass_brings_in_who_what_and_when_and_the_recent_text() {
    let (store, mailbox) = (a_store(), mailbox());
    let report = read(&store, &mailbox).await.unwrap();
    assert_eq!(
        report,
        Report {
            changed: true,
            ..Report::default()
        }
    );
    assert!(store.told.get() > 0);
    // The inbox leads; drafts, junk and deleted mail come last.
    let folders = store::folder_rows(&store.conn)
        .unwrap()
        .remove(SOURCE)
        .unwrap();
    let names: Vec<_> = folders
        .iter()
        .map(|f| (f.name.as_str(), f.unread))
        .collect();
    assert_eq!(
        names,
        [
            ("Inbox", 2),
            ("Sent", 1),
            ("GitHub", 1),
            ("Drafts", 1),
            ("Spam", 1),
            ("Bin", 1)
        ]
    );
    // PM said how far it was, and has all of it.
    let said = store.copied.borrow().clone();
    assert_eq!((said[0].have, said[0].of), (0, 8));
    assert_eq!(said.last().map(|p| (p.have, p.work)), Some((8, 0)));
    assert!(folders.iter().all(|f| !f.coming));
    // They are in no list but their own.
    for (role, mails) in [(Role::Junk, 1), (Role::Sent, 1), (Role::Archive, 0)] {
        let page = store::list(&store.conn, &wanted(Scope::Role { role })).unwrap();
        assert_eq!(page.rows.len(), mails, "{role:?}");
    }
    let wanted = store::Wanted {
        scope: store::Scope::Everything,
        words: String::new(),
        unread_only: false,
        stacked: false,
        after: None,
    };
    let all = store::list(&store.conn, &wanted).unwrap().rows;
    assert!(all.len() == 5 && all.iter().all(|r| r.subject != "Out of the way"));
    let heard = mailbox.heard();
    let first = heard.iter().find(|h| h.starts_with("EXAMINE")).unwrap();
    assert_eq!(first, "EXAMINE \"INBOX\"");

    let rows = inbox(&store);
    let seen: Vec<_> = rows
        .iter()
        .map(|r| {
            (
                r.subject.as_str(),
                r.unread,
                r.flagged,
                r.received_at.as_str(),
            )
        })
        .collect();
    assert_eq!(
        seen,
        [
            ("Sale", true, false, "2026-12-29T08:00:00Z"),
            ("Boiler", false, true, "2026-12-28T08:00:00Z"),
            ("Old plans", true, false, "2026-03-01T10:00:00Z"),
        ]
    );
    assert_eq!(rows[1].from.name, "Tom Reed");
    assert_eq!(rows[1].snippet, "The boiler man comes on Tuesday.");
    // What is older than PM keeps has no text here, and what would bring it is known.
    let (old, at) = store::mail(&store.conn, rows[2].id).unwrap().unwrap();
    assert_eq!((old.text, old.row.snippet.as_str()), (None, ""));
    let at = at.unwrap();
    let mut client = mailbox.open().await;
    assert_eq!(
        one_text(&mut client, &at).await.unwrap().text,
        "From long ago"
    );
}

#[tokio::test]
async fn an_unchanged_folder_is_passed_over_and_the_inbox_never_is() {
    let (store, mut mailbox) = (a_store(), mailbox());
    read(&store, &mailbox).await.unwrap();
    mailbox.heard = Default::default();
    // Starred on a phone: no number of the folder moves.
    mailbox.drawers[5].letters[2].flags = "\\Flagged";
    let report = read(&store, &mailbox).await.unwrap();
    assert!(report.changed);
    assert!(inbox(&store)[0].flagged);
    let opened: Vec<_> = mailbox
        .heard()
        .into_iter()
        .filter(|h| h.starts_with("EXAMINE") || h.contains("FETCH"))
        .collect();
    assert_eq!(opened, ["EXAMINE \"INBOX\""], "nothing is fetched twice");
    // And with nothing new at all, nothing is said to have changed.
    assert!(!read(&store, &mailbox).await.unwrap().changed);
}

#[tokio::test]
async fn what_leaves_the_mailbox_leaves_pm_and_a_folder_too() {
    let (store, mut mailbox) = (a_store(), mailbox());
    read(&store, &mailbox).await.unwrap();
    mailbox.drawers[5].letters.remove(1);
    mailbox.drawers.remove(1);
    read(&store, &mailbox).await.unwrap();
    assert_eq!(
        subjects(&store, &wanted(Scope::Everything)),
        ["Sale", "Re: Boiler", "Old plans"]
    );
    // A list with no inbox in it isn't one PM believes.
    let mut client = Mailbox::default().open().await;
    pass(&store, &mut client, SOURCE, now()).await.unwrap();
    assert_eq!(count(&store, "SELECT COUNT(*) FROM mail_folders"), 5);
}

#[tokio::test]
async fn a_folder_in_a_new_life_is_read_again_from_nothing() {
    let (store, mut mailbox) = (a_store(), mailbox());
    read(&store, &mailbox).await.unwrap();
    let mut other = Letter::new(
        7,
        "Eve <eve@example.org>",
        "Another mail with an old number",
        "29-Dec-2026 11:00:00 +0000",
        "Hello",
    );
    other.flags = "\\Seen";
    mailbox.drawers[5].validity = 2;
    mailbox.drawers[5].letters = vec![other];
    read(&store, &mailbox).await.unwrap();
    let rows = inbox(&store);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].from.name, "Eve");
    assert_eq!(rows[0].snippet, "Hello");
}

#[tokio::test]
async fn opening_a_mail_is_remembered_here_until_the_server_says_unread_again() {
    let (store, mut mailbox) = (a_store(), mailbox());
    read(&store, &mailbox).await.unwrap();
    let id = inbox(&store)[0].id;
    store::put_opened(&store.conn, id, true).unwrap();
    assert!(!inbox(&store)[0].unread);
    // The server still says unread, which it did when the mail was opened here.
    read(&store, &mailbox).await.unwrap();
    assert!(!inbox(&store)[0].unread);
    // Read on a phone, then marked unread there: that is newer than what PM knew.
    mailbox.drawers[5].letters[2].flags = "\\Seen";
    read(&store, &mailbox).await.unwrap();
    mailbox.drawers[5].letters[2].flags = "";
    read(&store, &mailbox).await.unwrap();
    assert!(inbox(&store)[0].unread);
    store::put_opened(&store.conn, id, true).unwrap();
    store::put_opened(&store.conn, id, false).unwrap();
    assert!(inbox(&store)[0].unread);
}

#[tokio::test]
async fn a_pass_that_is_cut_off_keeps_what_it_got_and_the_next_goes_on() {
    let (store, mut mailbox) = (a_store(), mailbox());
    mailbox.hangs_up_at = Some("PEEK[1]");
    assert_eq!(read(&store, &mailbox).await, Err(MailError::Offline));
    assert_eq!(inbox(&store).len(), 3);
    mailbox.hangs_up_at = None;
    read(&store, &mailbox).await.unwrap();
    assert_eq!(inbox(&store)[1].snippet, "The boiler man comes on Tuesday.");
}

#[tokio::test]
async fn new_mail_is_here_before_the_rest_and_refresh_ends_a_pass_early() {
    let (store, mailbox) = (a_store(), mailbox());
    read(&store, &mailbox).await.unwrap();
    read(&store, &mailbox).await.unwrap();
    let all = count(&store, "SELECT COUNT(*) FROM mail_messages");
    // The inbox has three, and there is more in the other folders.
    assert_eq!(store.looked.take(), [3, all]);
    assert!(all > 3);
    // The next pass, which follows at once, begins with the inbox.
    let store = a_store();
    store.asked.set(true);
    assert!(read(&store, &mailbox).await.unwrap().more);
}

#[tokio::test]
async fn a_pass_whose_time_is_up_says_there_is_more() {
    let (store, mailbox) = (a_store(), mailbox());
    let mut client = mailbox.open().await;
    let report = pass_until(&store, &mut client, SOURCE, now(), Instant::now())
        .await
        .unwrap();
    assert!(report.more);
    assert!(inbox(&store).is_empty());
    assert_eq!(
        count(&store, "SELECT COUNT(seen_status) FROM mail_folders"),
        0
    );
    assert!(!read(&store, &mailbox).await.unwrap().more);
    assert_eq!(inbox(&store).len(), 3);
}

#[tokio::test]
async fn text_older_than_pm_keeps_goes_and_the_rest_of_the_mail_stays() {
    let (store, mailbox) = (a_store(), mailbox());
    read(&store, &mailbox).await.unwrap();
    let mut client = mailbox.open().await;
    let later = now() + chrono::Duration::days(KEEP_TEXT_DAYS + 5);
    pass(&store, &mut client, SOURCE, later).await.unwrap();
    assert_eq!(count(&store, "SELECT COUNT(body) FROM mail_messages"), 0);
    assert_eq!(count(&store, "SELECT COUNT(links) FROM mail_messages"), 0);
    assert!(inbox(&store).iter().all(|r| r.snippet.is_empty()));
    assert_eq!(subjects(&store, &wanted(Scope::Everything)).len(), 5);
}

#[tokio::test]
async fn a_search_looks_in_the_sender_the_subject_and_the_text_for_every_word() {
    let (store, mailbox) = (a_store(), mailbox());
    read(&store, &mailbox).await.unwrap();
    let find = |words: &str| {
        subjects(
            &store,
            &Wanted {
                words: words.into(),
                ..wanted(Scope::Everything)
            },
        )
    };
    assert_eq!(find("tuesday tom"), ["Boiler"]);
    assert_eq!(find("SHOP.example"), ["Sale"]);
    assert_eq!(find("boiler"), ["Re: Boiler", "Boiler"]);
    // A percent sign is a character to look for, not a wildcard, and a quote is one too.
    for none in ["%", "_", "100%", "' OR 1=1 --", "\\"] {
        assert!(find(none).is_empty(), "{none}");
    }
    let unread = Wanted {
        unread_only: true,
        ..wanted(Scope::Inboxes)
    };
    assert_eq!(subjects(&store, &unread), ["Sale", "Old plans"]);
}

#[test]
fn pages_follow_on_without_a_gap_when_many_mails_share_a_moment() {
    let store = a_store();
    let listed = [imap_listed("INBOX")];
    let folder = store::put_folders(&store.conn, SOURCE, &listed).unwrap()[0].id;
    let total = store::PAGE * 2 + 5;
    let many = (1..=total as u32)
        .map(|uid| NewMessage {
            uid,
            remote_id: None,
            // Seven to a second, so a page ends inside one.
            received_at: format!("2026-12-29T09:{:02}:00Z", uid / 7),
            seen: true,
            flagged: false,
            answered: false,
            head: Default::default(),
            shape: Default::default(),
        })
        .collect();
    store::put_messages(&store.conn, folder, many).unwrap();
    let mut want = wanted(Scope::Folder { id: folder });
    let (mut ids, mut pages) = (Vec::new(), 0);
    loop {
        let page = store::list(&store.conn, &want).unwrap();
        ids.extend(page.rows.iter().map(|r| r.id));
        pages += 1;
        match page.next {
            Some(next) => want.after = Some(next),
            None => break,
        }
    }
    assert_eq!((ids.len(), pages), (total, 3));
    assert!(ids.windows(2).all(|w| w[0] > w[1]));
}

fn imap_listed(path: &str) -> crate::mail::imap::Listed {
    crate::mail::imap::Listed {
        path: path.into(),
        separator: Some("/".into()),
        marks: Vec::new(),
    }
}

#[test]
fn another_mailbox_under_the_same_apple_id_starts_empty() {
    let store = a_store();
    store::put_folders(&store.conn, SOURCE, &[imap_listed("INBOX")]).unwrap();
    // The same one again keeps what is here.
    store::link(&store.conn, ID, &sign_in(ID)).unwrap();
    assert_eq!(count(&store, "SELECT COUNT(*) FROM mail_folders"), 1);
    store::link(&store.conn, ID, &sign_in("other@me.com")).unwrap();
    assert_eq!(count(&store, "SELECT COUNT(*) FROM mail_folders"), 0);
    let account = store::account(&store.conn, SOURCE).unwrap().unwrap();
    assert_eq!(account.sign_in.address, "other@me.com");
    // A refused account is well again once it is linked, and a new password brings back no account that
    // was taken out.
    store::mark_refused(&store.conn, SOURCE).unwrap();
    assert!(store::accounts(&store.conn).unwrap()[0].refused);
    store::put_sign_in(&store.conn, ID, &sign_in("other@me.com")).unwrap();
    assert!(!store::accounts(&store.conn).unwrap()[0].refused);
    store::unlink(&store.conn, ID).unwrap();
    store::put_sign_in(&store.conn, ID, &sign_in(ID)).unwrap();
    assert!(store::accounts(&store.conn).unwrap().is_empty());
}

#[test]
fn a_mail_that_arrives_while_the_folder_is_read_is_not_taken_for_one_that_left() {
    let store = a_store();
    let folder = store::put_folders(&store.conn, SOURCE, &[imap_listed("INBOX")]).unwrap()[0].id;
    let marks = Marks {
        all: [4, 9, 2].into(),
        unseen: [9].into(),
        ..Marks::default()
    };
    let (changed, missing) = store::reconcile(&store.conn, folder, &marks).unwrap();
    assert!(!changed);
    assert_eq!(missing, [9, 4, 2], "newest first");
}

#[tokio::test]
async fn a_conversation_goes_by_the_ids_in_its_mails() {
    let answer = |uid: u32, before: &str| {
        let day = format!("{:02}-Dec-2026 09:00:00 +0000", uid);
        let mut l = Letter::new(uid, "Tom <tom@pier4.example>", "The room", &day, "Fine.");
        l.headers = l.headers.replace(
            "\r\n\r\n",
            &format!("\r\nReferences: {before}\r\nList-Unsubscribe: <mailto:x@y.example>\r\n\r\n"),
        );
        l
    };
    let first = Letter::new(
        1,
        "Tom <tom@pier4.example>",
        "The room",
        "01-Dec-2026 09:00:00 +0000",
        "Hi.",
    );
    let mailbox = Mailbox::with(vec![
        Drawer::new(
            "INBOX",
            vec![first, answer(3, "<1@example.org> <2@example.org>")],
        ),
        Drawer::new("Sent Messages", vec![answer(2, "<1@example.org>")]),
    ]);
    let store = a_store();
    read(&store, &mailbox).await.unwrap();
    let together = "SELECT COUNT(*) FROM mail_messages WHERE thread = '1@example.org'";
    assert_eq!(count(&store, together), 3);
    assert_eq!(
        count(
            &store,
            "SELECT COUNT(*) FROM mail_messages WHERE list_id = 'tom@pier4.example'"
        ),
        2
    );

    // Mail from before PM kept that is asked for its ids, and that once.
    store
        .conn
        .execute("UPDATE mail_messages SET thread = NULL", [])
        .unwrap();
    assert!(read(&store, &mailbox).await.unwrap().changed);
    assert_eq!(count(&store, together), 3);
    let asked = || {
        let heard = mailbox.heard();
        heard.iter().filter(|l| l.contains("(REPLY-TO")).count()
    };
    assert_eq!(asked(), 2);
    assert!(!read(&store, &mailbox).await.unwrap().changed);
    assert_eq!(asked(), 2);
}
