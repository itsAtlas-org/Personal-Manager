// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The last mail with somebody, over made-up mail.

use super::*;
use crate::mail::store::{self, NewMessage, Role};
use crate::mail::text::{Head, Party, Talk};

const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

struct Mailboxes {
    conn: Connection,
    _dir: tempfile::TempDir,
    uid: std::cell::Cell<u32>,
}

impl Mailboxes {
    /// An account, which the assistant may read or not.
    fn link(&self, address: &str, assistant: Option<bool>) {
        let sign_in = store::SignIn {
            address: address.into(),
            login: "mia".into(),
            files: false,
            sends: false,
            rules: false,
            name: String::new(),
            assistant,
            server: None,
            sends_by: None,
        };
        store::link(&self.conn, address, &sign_in).unwrap();
    }

    fn folder(&self, account: &str, role: Role) -> i64 {
        self.conn
            .execute(
                "INSERT INTO mail_folders(source_id, path, name, role) VALUES (?1, ?2, ?2, ?2)",
                [&format!("icloudmail:{account}"), role.word()],
            )
            .unwrap();
        self.conn.last_insert_rowid()
    }

    fn put(&self, folder: i64, from: &str, to: &[&str], cc: &[&str], list: bool, at: &str) -> i64 {
        let party = |address: &&str| Party {
            name: String::new(),
            address: (*address).into(),
        };
        let uid = self.uid.replace(self.uid.get() + 1);
        let message = NewMessage {
            uid,
            remote_id: None,
            received_at: at.into(),
            seen: true,
            flagged: false,
            answered: false,
            head: Head {
                from: party(&from),
                to: to.iter().map(party).collect(),
                cc: cc.iter().map(party).collect(),
                subject: "The room".into(),
                sent: None,
                message_id: Some(format!("m{uid}")),
                list: list.then(|| "news.example".into()),
                talk: Talk::After(Vec::new()),
            },
            shape: Default::default(),
        };
        store::put_messages(&self.conn, folder, vec![message]).unwrap();
        self.conn
            .query_row("SELECT MAX(id) FROM mail_messages", [], |r| r.get(0))
            .unwrap()
    }

    fn with(&self, who: &str) -> Option<String> {
        last_with(&self.conn, &[who], None)
            .unwrap()
            .remove(&who.to_lowercase())
    }
}

fn mailboxes() -> Mailboxes {
    let dir = tempfile::tempdir().unwrap();
    let conn = crate::db::open(&dir.path().join("pm.sqlite"), KEY).unwrap();
    Mailboxes {
        conn,
        _dir: dir,
        uid: 1.into(),
    }
}

const MIA: &str = "mia@example.org";
const TOM: &str = "tom@pier4.example";

#[test]
fn a_mail_to_them_and_one_from_them_count_and_the_newest_wins() {
    let m = mailboxes();
    m.link(MIA, None);
    let (inbox, sent) = (m.folder(MIA, Role::Inbox), m.folder(MIA, Role::Sent));
    assert!(m.with(TOM).is_none());
    m.put(
        inbox,
        "Tom@Pier4.example",
        &[MIA],
        &[],
        false,
        "2026-12-01T09:00:00Z",
    );
    assert_eq!(m.with(TOM).unwrap(), "2026-12-01T09:00:00Z");
    m.put(
        sent,
        MIA,
        &["zoe@example.net", TOM],
        &[],
        false,
        "2026-12-03T09:00:00Z",
    );
    m.put(inbox, TOM, &[MIA], &[], false, "2026-12-02T09:00:00Z");
    assert_eq!(m.with(TOM).unwrap(), "2026-12-03T09:00:00Z");
    assert_eq!(m.with("TOM@pier4.example").unwrap(), "2026-12-03T09:00:00Z");
    // Somebody who shares the person's own address isn't told by it.
    assert!(m.with(MIA).is_none());
    assert!(last_with(&m.conn, &[], None).unwrap().is_empty());
}

#[test]
fn a_copy_a_list_a_draft_spam_and_the_bin_do_not() {
    let m = mailboxes();
    m.link(MIA, None);
    let (inbox, sent) = (m.folder(MIA, Role::Inbox), m.folder(MIA, Role::Sent));
    let at = "2026-12-01T09:00:00Z";
    m.put(sent, MIA, &["zoe@example.net"], &[TOM], false, at);
    m.put(inbox, TOM, &["all@news.example"], &[], true, at);
    for role in [Role::Drafts, Role::Junk, Role::Trash] {
        let away = m.folder(MIA, role);
        m.put(away, TOM, &[MIA], &[], false, at);
        m.put(away, MIA, &[TOM], &[], false, at);
    }
    // What somebody else wrote to them, with the user in copy, is no mail with them either.
    m.put(inbox, "zoe@example.net", &[TOM], &[MIA], false, at);
    assert!(m.with(TOM).is_none());
}

#[test]
fn what_gmail_keeps_once_is_found_by_its_label() {
    let m = mailboxes();
    m.link(MIA, None);
    let (all, sent) = (m.folder(MIA, Role::All), m.folder(MIA, Role::Sent));
    let mail = m.put(all, MIA, &[TOM], &[], false, "2026-12-01T09:00:00Z");
    assert!(m.with(TOM).is_none());
    m.conn
        .execute("INSERT INTO mail_labels VALUES (?1, ?2)", [mail, sent])
        .unwrap();
    assert_eq!(m.with(TOM).unwrap(), "2026-12-01T09:00:00Z");
}

#[test]
fn the_assistant_gets_nothing_of_an_account_without_a_yes() {
    let m = mailboxes();
    for (account, yes, at) in [
        ("a@example.org", None, "2026-12-05T09:00:00Z"),
        ("b@example.org", Some(false), "2026-12-04T09:00:00Z"),
        ("c@example.org", Some(true), "2026-12-01T09:00:00Z"),
    ] {
        m.link(account, yes);
        let (inbox, sent) = (
            m.folder(account, Role::Inbox),
            m.folder(account, Role::Sent),
        );
        m.put(inbox, TOM, &[account], &[], false, at);
        m.put(sent, account, &[TOM], &[], false, at);
    }
    let readable = store::readable(&m.conn).unwrap();
    let may = last_with(&m.conn, &[TOM], Some(&readable)).unwrap();
    assert_eq!(may[TOM], "2026-12-01T09:00:00Z");
    assert_eq!(m.with(TOM).unwrap(), "2026-12-05T09:00:00Z");
}
