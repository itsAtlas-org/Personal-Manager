// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Naming a mail server, signing in to it and reading it, against made-up servers of several makes
//! (`imap::fake`), which panic on anything that would change a mailbox. Filing in
//! one has its test in `filing_tests.rs`. Sending has its own in `smtp.rs`; here is where the password for it may go.

use std::sync::Arc;

use base64::Engine as _;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_rustls::rustls;

use super::*;
use crate::mail::filed;
use crate::mail::imap::fake::{Drawer, Letter, Mailbox, Manner};
use crate::mail::imap::with_tls;
use crate::mail::store::{Role, Scope};
use crate::mail::sync::tests::{a_store, now, subjects, wanted, TestStore};

const MIA: &str = "mia@pier4.example";
const SOURCE: &str = "servermail:mia@pier4.example";

fn said<T: std::fmt::Debug>(it: Result<T>) -> String {
    it.unwrap_err().to_string()
}

#[test]
fn a_server_is_a_name_and_a_port() {
    let at = |typed: &str| Place::read(typed).unwrap();
    assert_eq!(at(" IMAP.Pier4.example. "), Place::at("imap.pier4.example"));
    assert_eq!(
        at("imaps://mail.pier4.example/").shown(),
        "mail.pier4.example"
    );
    let odd = at("mail.pier4.example:1993");
    assert_eq!(
        (odd.port, odd.shown().as_str()),
        (1993, "mail.pier4.example:1993")
    );
    for bad in [
        "",
        "mail",
        "mail pier4.example",
        "mail.pier4.example:0",
        "mail.pier4.example:port",
        "-a.example",
        "a..example",
        "mia@pier4.example",
        "mail.pier4.example/x",
        "caf\u{e9}.example",
    ] {
        assert!(said(Place::read(bad)).contains("isn't the name"), "{bad}");
    }
    // A certificate speaks for a name, and Proton's own program sits on the computer itself.
    for number in ["127.0.0.1:1143", "localhost", "[::1]:993", "192.0.2.7"] {
        assert!(said(Place::read(number)).contains("name, not its number"));
    }
}

#[test]
fn who_cannot_be_linked_here_is_said_before_anything_is_asked() {
    for (address, says) in [
        ("mia-hale@gmail.com", "as Gmail"),
        ("mia@hotmail.co.uk", "as Outlook Mail"),
        ("mia@live.fr", "as Outlook Mail"),
        ("mia-hale@icloud.com", "as iCloud Mail"),
        ("mia@proton.me", "Bridge"),
        ("mia@tutanota.com", "Tuta"),
        ("mia@hey.com", "HEY"),
    ] {
        let wish = Wish::read(address, "mail.pier4.example", "");
        assert!(said(wish).contains(says), "{address}");
    }
    // Work mail under a domain of its own, at one of them.
    for (server, says) in [
        ("imap.gmail.com", "as Gmail"),
        ("outlook.office365.com", "as Outlook Mail"),
        ("imap.mail.me.com", "as iCloud Mail"),
    ] {
        assert!(said(Wish::read(MIA, server, "")).contains(says), "{server}");
    }
    // A name that only looks like it.
    for fine in ["live.pier4.example", "outlook.example", "notgmail.com"] {
        assert_eq!(Whose::of_address(fine), None, "{fine}");
        assert_eq!(Whose::of_server(fine), None, "{fine}");
    }
    assert_eq!(Whose::of_server("imap.notgoogle.com"), None);
}

#[tokio::test]
async fn a_provider_pm_knows_needs_no_looking() {
    for (address, server, who) in [
        ("Mia@Yahoo.co.uk", "imap.mail.yahoo.com", Known::Yahoo),
        ("mia@ymail.com", "imap.mail.yahoo.com", Known::Yahoo),
        ("mia@aol.com", "imap.aol.com", Known::Aol),
        ("mia@fastmail.com", "imap.fastmail.com", Known::Fastmail),
        ("mia@gmx.de", "imap.gmx.net", Known::Gmx),
        ("mia@web.de", "imap.web.de", Known::WebDe),
        ("mia@virginmedia.com", "imap.virginmedia.com", Known::Virgin),
    ] {
        let found = find(address).await.unwrap();
        assert_eq!(found.address, address.to_lowercase());
        assert_eq!(found.server.as_deref(), Some(server));
        assert_eq!(found.known, Some(who));
    }
    assert_eq!(known("yahoo.co.jp"), None);
    assert_eq!(known("yahoo.pier4.example"), None);
    assert!(said(find("mia").await).contains("whole email address"));
    let names = guesses("pier4.example").map(|p| p.shown());
    assert_eq!(
        names,
        ["imap.pier4.example", "mail.pier4.example", "pier4.example"]
    );
}

#[test]
fn a_password_comes_out_only_for_the_server_it_was_given_for() {
    let place = Place::at("mail.pier4.example");
    let raw = blob(&place, None, &Secret::from("four \u{fc} words")).unwrap();
    let given = |place: &Place| given_for(&raw, place).map(|k| k.password.expose().to_string());
    assert_eq!(given(&place).as_deref(), Some("four \u{fc} words"));
    assert_eq!(given(&Place::at("mail.pier5.example")), None);
    let door = Place {
        port: 1993,
        ..place.clone()
    };
    assert_eq!(given(&door), None);
    for odd in ["", "{}", &raw.replace("\"v\":1", "\"v\":2")] {
        assert!(given_for(odd, &place).is_none());
    }
    assert_eq!(
        password_key("Mia@Pier4.example"),
        "mail_server_password::mia@pier4.example"
    );
}

/// The row alone doesn't say where a password goes: a vault from elsewhere can name any server.
#[test]
fn a_password_goes_for_sending_only_where_the_person_said() {
    let (place, by) = (
        Place::at("mail.pier4.example"),
        door("smtp.pier4.example", 465),
    );
    let password = Secret::from("abcd");
    let said = |sends: Option<&Place>, row: Option<&Place>| {
        let kept = given_for(&blob(&place, sends, &password).unwrap(), &place).unwrap();
        sends_as_said(kept, row).map(|(at, _)| at)
    };
    assert_eq!(said(Some(&by), Some(&by)), Some(by.clone()));
    assert_eq!(
        said(Some(&by), Some(&door("smtp.pier5.example", 465))),
        None
    );
    assert_eq!(
        said(Some(&by), Some(&door("smtp.pier4.example", 587))),
        None
    );
    assert_eq!(said(None, Some(&by)), None);
    assert_eq!(said(Some(&by), None), None);
    // One saved before PM could send.
    let old =
        "{\"v\":1,\"server\":{\"host\":\"mail.pier4.example\",\"port\":993},\"password\":\"abcd\"}";
    assert!(given_for(old, &place).unwrap().sends.is_none());
}

fn door(host: &str, port: u16) -> Place {
    Place {
        host: host.into(),
        port,
    }
}

#[test]
fn a_server_for_sending_has_two_usual_doors() {
    let at = |typed: &str| -> Vec<String> {
        let places = Place::read_sending(typed).unwrap();
        places.iter().map(Place::shown_for_sending).collect()
    };
    assert_eq!(
        at("SMTP.pier4.example"),
        ["smtp.pier4.example:465", "smtp.pier4.example:587"]
    );
    assert_eq!(at("smtp.pier4.example:587"), ["smtp.pier4.example:587"]);
    assert_eq!(at("smtps://a.example:2465/"), ["a.example:2465"]);
    assert!(said(Place::read_sending("smtp")).contains("smtp.example.org"));
    assert!(said(Place::read_sending("127.0.0.1:1025")).contains("not its number"));
}

#[test]
fn the_server_for_sending_is_looked_for_beside_the_one_that_is_read() {
    assert_eq!(
        sending_guesses("imappro.zoho.example", "pier4.example"),
        [
            "smtppro.zoho.example",
            "mail.zoho.example",
            "imappro.zoho.example",
            "smtp.pier4.example",
            "mail.pier4.example",
        ]
    );
    // GMX has it at mail.gmx.net, and a name twice is asked once.
    assert!(sending_guesses("imap.gmx.net", "gmx.de").contains(&"mail.gmx.net".to_string()));
    assert_eq!(
        sending_guesses("mail.pier4.example", "pier4.example"),
        ["mail.pier4.example", "smtp.pier4.example"]
    );
    assert_eq!(sending_guesses("imap.example", "gmail.com").len(), 1);
    assert!(keeps_its_own_copy(&door("smtp.zoho.eu", 465)));
    assert!(keeps_its_own_copy(&door("smtp.zohocloud.example", 465)));
    assert!(!keeps_its_own_copy(&door("smtp.pier4.example", 465)));
}

#[test]
fn a_server_that_lets_nobody_send_is_told_with_its_name() {
    let place = door("smtp.pier4.example", 465);
    for (shut, says) in [
        (Shut::Reach(Unreached::NoName), "no server called"),
        (Shut::Reach(Unreached::NoAnswer), "on port 465"),
        (Shut::Reach(Unreached::NotSafe), "465 or 587"),
        (Shut::Reach(Unreached::NotItself), "certificate"),
        (Shut::NotSending, "SMTP"),
        (Shut::NoPasswords, "can't send mail"),
        (Shut::Refused, "SMTP turned off"),
        (Shut::Busy, "Try again"),
    ] {
        let words = words_for_sending(shut, &place);
        assert!(words.contains(says) && words.contains("smtp.pier4.example"));
        // When a mail goes out, its words go to the log too.
        assert!(!MailError::from(shut).words().contains("pier4"));
    }
}

#[test]
fn the_password_is_taken_as_typed_but_for_the_groups_some_show_it_in() {
    let read = |typed: &str, host: &str| {
        parse_password(typed, &Place::at(host)).map(|p| p.expose().to_string())
    };
    assert_eq!(
        read(" two words ", "mail.pier4.example").unwrap(),
        "two words"
    );
    assert_eq!(
        read("abcd efgh ijkl", "imap.mail.yahoo.com").unwrap(),
        "abcdefghijkl"
    );
    for bad in ["", "  ", "a\nb"] {
        assert!(said(read(bad, "mail.pier4.example")).contains("Type the password"));
    }
    let wish = |login: &str| Wish::read(MIA, "mail.pier4.example", login);
    assert_eq!(wish(" ").unwrap().login, MIA);
    assert_eq!(wish("Mia Hale").unwrap().login, "Mia Hale");
    assert!(said(wish("m\u{ed}a")).contains("plain letters"));
}

// --- signing in ---------------------------------------------------------------------------------------------

async fn trouble(mailbox: &Mailbox) -> Option<Trouble> {
    greet(mailbox.line(), MIA, &Secret::from("abcd"))
        .await
        .err()
}

#[tokio::test]
async fn what_is_wrong_is_told_apart() {
    let place = Place::at("mail.pier4.example");
    let can = |before| Mailbox {
        manner: Manner {
            can: [before, before],
            ..Manner::default()
        },
        ..Mailbox::default()
    };
    let no = |says| Mailbox {
        refuses: Some(says),
        ..Mailbox::default()
    };
    assert_eq!(trouble(&can("IMAP4rev1")).await, None);
    let closed = can("IMAP4rev1 LOGINDISABLED AUTH=XOAUTH2");
    for (mailbox, is, says) in [
        (
            closed.clone(),
            Trouble::NoPasswords,
            "doesn't let apps sign in",
        ),
        (can("SOMETHING"), Trouble::NotMail, "not as a mail server"),
        (
            no("[AUTHENTICATIONFAILED] no"),
            Trouble::Refused,
            "user name and password",
        ),
        (no("[UNAVAILABLE] later"), Trouble::Busy, "Try again"),
    ] {
        let got = trouble(&mailbox).await.unwrap();
        assert_eq!(got, is);
        let words = got.words(&place);
        assert!(
            words.contains(says) && words.contains("mail.pier4.example"),
            "{words}"
        );
    }
    // It was never sent the password.
    assert_eq!(closed.heard(), ["CAPABILITY"]);
    for (reach, says) in [
        (Unreached::NoName, "no server called"),
        (Unreached::NoAnswer, "didn't answer on port 993"),
        (Unreached::NotSafe, "no encrypted connection"),
        (Unreached::NotItself, "certificate"),
    ] {
        assert!(Trouble::Reach(reach).words(&place).contains(says));
    }
    // A sync's words go to the log, and name nobody.
    for all in [
        Trouble::Reach(Unreached::NoName),
        Trouble::Reach(Unreached::NotItself),
        Trouble::NotMail,
        Trouble::NoPasswords,
        Trouble::Refused,
        Trouble::Busy,
    ] {
        assert!(!all.quiet().words().contains("pier4"));
    }
}

#[tokio::test]
async fn a_password_in_any_letters_gets_through() {
    for password in ["pass \"word\\", "p\u{e4}ssw\u{f6}rt \u{20ac}"] {
        let mailbox = Mailbox {
            password: (!password.is_ascii()).then_some(password),
            ..Mailbox::default()
        };
        let enter = greet(mailbox.line(), MIA, &Secret::from(password)).await;
        assert!(enter.is_ok());
        assert!(mailbox.heard().iter().all(|line| !line.contains("ss")));
    }
    let other = Mailbox {
        password: Some("p\u{e4}ss"),
        ..Mailbox::default()
    };
    let wrong = greet(other.line(), MIA, &Secret::from("p\u{f6}ss")).await;
    assert_eq!(wrong.err(), Some(Trouble::Refused));
}

/// A certificate that a server made itself, for `mail.pier4.example`. Its key was thrown away.
const HOME_MADE: &str = "\
MIIBsTCCAVagAwIBAgIUJ6dSiehNva+3u3FuB3tiMbSnPrswCgYIKoZIzj0EAwIwHTEbMBkGA1UEAwwSbWFpbC5w\
aWVyNC5leGFtcGxlMCAXDTI2MTIzMDIyMDgyOVoYDzIxMjYxMjA2MjIwODI5WjAdMRswGQYDVQQDDBJtYWlsLnBp\
ZXI0LmV4YW1wbGUwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQV174wOxzaxdRE45qbI0K0aWDIlntG0jVM6UBA\
n2rBSCEI++DYVZ7d9pzWjDtlCV4m6YtD99jfUNEphxNJDzyTo3IwcDAdBgNVHQ4EFgQUx8jyW78oJk32aNUpuNwA\
bx83zcMwHwYDVR0jBBgwFoAUx8jyW78oJk32aNUpuNwAbx83zcMwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHREEFjAU\
ghJtYWlsLnBpZXI0LmV4YW1wbGUwCgYIKoZIzj0EAwIDSQAwRgIhALLdhO/yNkvgh7OKaaTUhRwJBYHWh5k4MtQ0\
ZJkCVjeyAiEA8n8V8a+fEf8NsRw3y9gxB1k3ppKlPHIIMG5bC2OmnHo=";

/// Shows [`HOME_MADE`], and signs with nothing: PM has to turn away before it looks at that.
#[derive(Debug)]
struct Unsigned;

impl rustls::sign::SigningKey for Unsigned {
    fn choose_scheme(
        &self,
        _: &[rustls::SignatureScheme],
    ) -> Option<Box<dyn rustls::sign::Signer>> {
        Some(Box::new(Unsigned))
    }
    fn algorithm(&self) -> rustls::SignatureAlgorithm {
        rustls::SignatureAlgorithm::ECDSA
    }
}

impl rustls::sign::Signer for Unsigned {
    fn sign(&self, _: &[u8]) -> std::result::Result<Vec<u8>, rustls::Error> {
        Ok(vec![0; 70])
    }
    fn scheme(&self) -> rustls::SignatureScheme {
        rustls::SignatureScheme::ECDSA_NISTP256_SHA256
    }
}

impl rustls::server::ResolvesServerCert for Unsigned {
    fn resolve(
        &self,
        _: rustls::server::ClientHello<'_>,
    ) -> Option<Arc<rustls::sign::CertifiedKey>> {
        let der = base64::engine::general_purpose::STANDARD
            .decode(HOME_MADE)
            .unwrap();
        let key = rustls::sign::CertifiedKey::new(vec![der.into()], Arc::new(Unsigned));
        Some(Arc::new(key))
    }
}

#[tokio::test]
async fn nothing_is_said_on_a_line_that_is_not_safe() {
    let host = "mail.pier4.example";
    // A certificate nobody PM trusts has signed, for the very name.
    let (near, far) = tokio::io::duplex(1 << 16);
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_cert_resolver(Arc::new(Unsigned));
    let server = tokio::spawn(async move {
        let accept = tokio_rustls::TlsAcceptor::from(Arc::new(config)).accept(far);
        accept.await.is_err()
    });
    assert_eq!(with_tls(near, host).await.err(), Some(Unreached::NotItself));
    assert!(server.await.unwrap(), "the line was never opened");
    // One that speaks in the open, as on port 143.
    let (near, mut far) = tokio::io::duplex(1 << 16);
    let heard = tokio::spawn(async move {
        far.write_all(b"* OK ready when you are\r\n").await.unwrap();
        let mut heard = Vec::new();
        let _ = far.read_to_end(&mut heard).await;
        heard
    });
    assert_eq!(with_tls(near, host).await.err(), Some(Unreached::NotSafe));
    let heard = heard.await.unwrap();
    assert!(!String::from_utf8_lossy(&heard).contains("LOGIN"));
    // One that hangs up.
    let (near, far) = tokio::io::duplex(64);
    drop(far);
    assert_eq!(with_tls(near, host).await.err(), Some(Unreached::NoAnswer));
}

// --- reading ------------------------------------------------------------------------------------------------

fn letter(uid: u32, subject: &str) -> Letter {
    let day = "28-Dec-2026 09:00:00 +0000";
    Letter::new(
        uid,
        "Tom <tom@pier4.example>",
        subject,
        day,
        "See you there.",
    )
}

fn drawer(path: &'static str, marks: &'static str) -> Drawer {
    let mut drawer = Drawer::new(path, vec![letter(1, path)]);
    drawer.marks = marks;
    drawer
}

fn linked() -> TestStore {
    let store = a_store();
    store::unlink(&store.conn, "sam@icloud.com").unwrap();
    let place = Place::at("mail.pier4.example");
    store::link_server(&store.conn, MIA, "mia", &place, false, None).unwrap();
    store
}

async fn read(store: &TestStore, mailbox: &Mailbox) -> Vec<(String, Role)> {
    let mut client = greet(mailbox.line(), "mia", &Secret::from("abcd"))
        .await
        .ok()
        .unwrap();
    let report = crate::mail::sync::pass(store, &mut client, SOURCE, now()).await;
    assert!(!report.unwrap().more);
    let mut folders = store::folder_rows(&store.conn).unwrap();
    folders
        .remove(SOURCE)
        .unwrap()
        .into_iter()
        .map(|f| {
            assert!(!f.coming);
            (f.name, f.role)
        })
        .collect()
}

/// Everything inside the inbox, a dot between, no word on what a folder is for, and silence where a search
/// finds nothing: an older server, as many hosts have.
#[tokio::test]
async fn an_older_server_is_read_and_its_folders_are_told_by_their_names() {
    let mailbox = Mailbox {
        manner: Manner {
            separator: ".",
            quiet: true,
            ..Manner::default()
        },
        ..Mailbox::with(vec![
            drawer("INBOX", "\\HasChildren"),
            drawer("INBOX.Sent", ""),
            drawer("INBOX.Sent Items", ""),
            drawer("INBOX.Entw&APw-rfe", ""),
            drawer("INBOX.spam", ""),
            drawer("INBOX.Trash", ""),
            drawer("INBOX.Work.Boats", ""),
        ])
    };
    let store = linked();
    let folders = read(&store, &mailbox).await;
    let folders: Vec<_> = folders.iter().map(|(n, r)| (n.as_str(), *r)).collect();
    assert_eq!(
        folders,
        [
            ("Inbox", Role::Inbox),
            ("Sent", Role::Sent),
            ("Sent Items", Role::Other),
            ("Work/Boats", Role::Other),
            ("Drafts", Role::Drafts),
            ("Spam", Role::Junk),
            ("Bin", Role::Trash),
        ]
    );
    assert_eq!(subjects(&store, &wanted(Scope::Inboxes)), ["INBOX"]);
    assert!(mailbox.heard().contains(&"LIST \"\" \"*\"".to_string()));
}

/// One that says what its folders are for when it is asked, in names of the person's own, with a virtual
/// folder that only repeats the others.
#[tokio::test]
async fn a_newer_server_is_asked_what_its_folders_are_for() {
    let mailbox = Mailbox {
        manner: Manner {
            can: [
                "IMAP4rev1 AUTH=PLAIN",
                "IMAP4rev1 LIST-EXTENDED SPECIAL-USE MOVE",
            ],
            uses_when_asked: true,
            ..Manner::default()
        },
        ..Mailbox::with(vec![
            drawer("INBOX", ""),
            drawer("Outgoing", "\\Sent"),
            drawer("Sent", ""),
            drawer("Not wanted", "\\Junk"),
            drawer("Starred", "\\Flagged"),
            drawer("Everything", "\\All"),
            drawer("INBOX/Kept", ""),
        ])
    };
    let store = linked();
    let folders = read(&store, &mailbox).await;
    let folders: Vec<_> = folders.iter().map(|(n, r)| (n.as_str(), *r)).collect();
    assert_eq!(
        folders,
        [
            ("Inbox", Role::Inbox),
            ("Sent", Role::Sent),
            ("INBOX/Kept", Role::Other),
            ("Sent", Role::Other),
            ("Spam", Role::Junk),
        ]
    );
}

/// One that writes names as literals and quotes what others leave bare.
#[tokio::test]
async fn a_wordy_server_is_read_the_same() {
    let mailbox = Mailbox {
        manner: Manner {
            wordy: true,
            separator: "\\\\",
            ..Manner::default()
        },
        ..Mailbox::with(vec![drawer("Inbox", ""), drawer("Deleted Items", "")])
    };
    let store = linked();
    let folders = read(&store, &mailbox).await;
    assert_eq!(
        folders,
        [
            ("Inbox".to_string(), Role::Inbox),
            ("Bin".to_string(), Role::Trash)
        ]
    );
    let mails = store::list(&store.conn, &wanted(Scope::Inboxes))
        .unwrap()
        .rows;
    assert_eq!((mails.len(), mails[0].subject.as_str()), (1, "Inbox"));
}

#[tokio::test]
async fn signing_in_again_keeps_the_mail_and_another_server_does_not() {
    let store = linked();
    read(&store, &Mailbox::with(vec![drawer("INBOX", "")])).await;
    let by = door("smtp.pier4.example", 465);
    let link_by = |login: &str, host: &str, by: Option<&Place>| {
        store::link_server(&store.conn, MIA, login, &Place::at(host), true, by).unwrap();
        let account = store::account(&store.conn, SOURCE).unwrap().unwrap();
        let mails = store::how_many(&store.conn, SOURCE).unwrap();
        (account, mails)
    };
    let link = |login: &str, host: &str| {
        let (account, mails) = link_by(login, host, None);
        (account.sign_in.assistant, account.refused, mails)
    };
    let sends = || {
        store::account(&store.conn, SOURCE)
            .unwrap()
            .unwrap()
            .sign_in
            .sends
    };
    store::let_assistant(&store.conn, SOURCE, true).unwrap();
    store::mark_refused(&store.conn, SOURCE).unwrap();
    assert_eq!(link("mia", "mail.pier4.example"), (Some(true), false, 1));
    // Sending stays on with a new password only where that is for the same server for sending.
    store::let_send_by(&store.conn, SOURCE, &by).unwrap();
    assert!(sends());
    link_by("mia", "mail.pier4.example", Some(&by));
    assert!(sends());
    link_by("mia", "mail.pier4.example", None);
    assert!(!sends());
    store::let_send_by(&store.conn, SOURCE, &by).unwrap();
    assert_eq!(link("mia", "imap.pier4.example"), (None, false, 0));
    let account = store::account(&store.conn, SOURCE).unwrap().unwrap();
    assert_eq!(account.provider, store::Provider::Server);
    assert!(!account.sign_in.sends && account.sign_in.sends_by.is_none());
    // What it can do is the server's to say, and it is asked again with each pass.
    assert!(filed::can_file(&account));
    store::can_move(&store.conn, SOURCE, false).unwrap();
    let account = store::account(&store.conn, SOURCE).unwrap().unwrap();
    assert!(!filed::can_file(&account));
}

#[tokio::test]
async fn only_a_server_that_says_so_can_move_mail() {
    for (can, moves) in [
        ("IMAP4rev1 UIDPLUS", false),
        ("IMAP4rev1 MOVE", true),
        ("IMAP4rev1 IMAP4rev2", true),
    ] {
        let mailbox = Mailbox {
            manner: Manner {
                can: ["IMAP4rev1", can],
                ..Manner::default()
            },
            ..Mailbox::default()
        };
        let client = greet(mailbox.line(), "mia", &Secret::from("abcd")).await;
        assert_eq!(client.ok().unwrap().moves_mail(), moves, "{can}");
    }
}

#[test]
fn a_new_folder_goes_beside_the_others() {
    let listed = |all: &[(&str, &str)]| -> Vec<imap::Listed> {
        all.iter()
            .map(|(path, sep)| imap::Listed {
                path: path.to_string(),
                separator: Some(sep.to_string()),
                marks: Vec::new(),
            })
            .collect()
    };
    let at = |all: &[(&str, &str)], name| store::path_for(&listed(all), name);
    assert_eq!(at(&[("INBOX", "."), ("Trips", ".")], "A/B").unwrap(), "A.B");
    assert_eq!(
        at(&[("Inbox", "/"), ("Inbox/Trips", "/")], "A").unwrap(),
        "Inbox/A"
    );
    // Only an inbox says nothing of where folders go.
    assert_eq!(at(&[("INBOX", ".")], "A").unwrap(), "A");
    assert_eq!(at(&[("INBOX", ".")], "A.B"), None);
    assert_eq!(at(&[("INBOX", "/")], "A.B").unwrap(), "A.B");
}
