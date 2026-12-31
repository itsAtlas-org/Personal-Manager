// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Handing one mail to a mail server for sending: iCloud's, or the one of a mailbox on a server the person
//! named. For `mail/send.rs` and nothing else (INVARIANTS.md I-47): Gmail and Outlook are sent through their
//! own APIs.
//!
//! **Where it goes** is the caller's to say, with the password that is for that server: [`HOST`] with the
//! app-specific password that opens an iCloud mailbox (INVARIANTS.md I-42), or the server the person was
//! shown when they turned sending on, with that mailbox's password (I-49). The line is encrypted from the first
//! byte. On the ports where servers begin in the open ([`begins_open`]) PM says nothing but hello before the
//! line is a safe one, and stops where the server doesn't offer that. Either way the server has shown a
//! certificate for its name before the password.
//!
//! **All or none.** The mail goes to everybody it is for or to nobody: one address the server refuses ends it
//! before a word of the mail was said. After the last line of it there are three ends: the server took it, it
//! said no, or the line went dead and nobody knows ([`Fate::Unsure`]). PM never tries again by itself.

use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use zeroize::Zeroizing;

use super::imap::{dial, put, with_tls, MailError, Unreached, Wire};
use super::letter::is_address;
use super::send::Fate;
use super::server::Place;
use crate::secret::Secret;

/// iCloud Mail's server for sending, as Apple publishes it.
pub const HOST: &str = "smtp.mail.me.com";
pub const PORT: u16 = 587;

/// Whether servers begin in the open on this port and go over to a safe line when they are asked.
pub fn begins_open(port: u16) -> bool {
    matches!(port, 25 | 587)
}

const WAIT: std::time::Duration = std::time::Duration::from_secs(60);
/// The server may look at a whole mail before it answers.
const LAST_WAIT: std::time::Duration = std::time::Duration::from_secs(300);
/// The most one answer may be: a dozen short lines at most.
const MOST: u64 = 64 * 1024;

const ODD: MailError =
    MailError::Failed("The server for sending answered in a way PM didn't understand.");
const NOT_SAFE: MailError = MailError::Failed(
    "PM couldn't get a safe connection to the server for sending, so it stopped.",
);
const NO_PASSWORDS: MailError =
    MailError::Failed("The server for sending doesn't let apps sign in with a password.");
const NOT_FROM: MailError =
    MailError::Failed("The mail server doesn't let this account send at the moment.");
const NOT_TAKEN: MailError = MailError::Failed("The mail server didn't take this mail.");
const TOO_LARGE: MailError =
    MailError::Failed("This mail is too large for the mail server. Send it with fewer files.");
const TOO_MANY: MailError = MailError::Failed(
    "The mail server takes no more mail from this account for now. Many have a limit for each day.",
);

type Answer<T> = std::result::Result<T, MailError>;

/// Why PM isn't in, for whoever can tell the person more about it than a mail that wasn't sent does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shut {
    Reach(Unreached),
    NoPasswords,
    /// It answered, and not as a server for sending.
    NotSending,
    Refused,
    Busy,
}

impl From<Unreached> for Shut {
    fn from(e: Unreached) -> Shut {
        Shut::Reach(e)
    }
}

impl From<MailError> for Shut {
    fn from(e: MailError) -> Shut {
        match e {
            NOT_SAFE => Shut::Reach(Unreached::NotSafe),
            NO_PASSWORDS => Shut::NoPasswords,
            MailError::SignedOut => Shut::Refused,
            MailError::Offline => Shut::Reach(Unreached::NoAnswer),
            MailError::Busy => Shut::Busy,
            _ => Shut::NotSending,
        }
    }
}

impl From<Shut> for MailError {
    fn from(e: Shut) -> MailError {
        match e {
            Shut::Reach(Unreached::NoName | Unreached::NoAnswer) => MailError::Offline,
            Shut::Reach(Unreached::NotSafe | Unreached::NotItself) => NOT_SAFE,
            Shut::NoPasswords => NO_PASSWORDS,
            Shut::NotSending => ODD,
            Shut::Refused => MailError::SignedOut,
            Shut::Busy => MailError::Busy,
        }
    }
}

struct Line<S> {
    stream: BufReader<S>,
    /// What the server says it can do, in capitals.
    can: Vec<String>,
}

impl<S: Wire> Line<S> {
    fn new(stream: S) -> Self {
        Line {
            stream: BufReader::new(stream),
            can: Vec::new(),
        }
    }

    /// The words after `name` in what the server can do. `None` when it doesn't say it.
    fn can(&self, name: &str) -> Option<Vec<&str>> {
        self.can.iter().find_map(|line| {
            // Some write `AUTH=LOGIN`.
            let mut words = line.split([' ', '=']).filter(|w| !w.is_empty());
            (words.next() == Some(name)).then(|| words.collect())
        })
    }

    /// The server's next answer: its number, and its lines without it.
    async fn answer(&mut self, wait: std::time::Duration) -> Answer<(u16, Vec<String>)> {
        let read = async {
            let mut lines = Vec::new();
            let mut stream = (&mut self.stream).take(MOST);
            loop {
                let mut raw = Vec::new();
                stream
                    .read_until(b'\n', &mut raw)
                    .await
                    .map_err(|_| MailError::Offline)?;
                if raw.is_empty() {
                    return Err(MailError::Offline);
                }
                let line = String::from_utf8_lossy(&raw);
                let line = line.trim_end();
                let code: u16 = line
                    .get(..3)
                    .and_then(|c| c.parse().ok())
                    .filter(|c| (200..600).contains(c))
                    .ok_or(ODD)?;
                lines.push(line.get(4..).unwrap_or_default().to_string());
                if line.as_bytes().get(3) != Some(&b'-') {
                    return Ok((code, lines));
                }
            }
        };
        tokio::time::timeout(wait, read)
            .await
            .map_err(|_| MailError::Offline)?
    }

    async fn write(&mut self, bytes: &[u8]) -> Answer<()> {
        put(self.stream.get_mut(), bytes).await
    }

    async fn say(&mut self, line: &str) -> Answer<(u16, Vec<String>)> {
        self.write(format!("{line}\r\n").as_bytes()).await?;
        self.answer(WAIT).await
    }

    /// Hello, and what the server says it can do. PM's name for itself is an address that says nothing of
    /// the computer it is on.
    async fn hello(&mut self) -> Answer<()> {
        match self.say("EHLO [127.0.0.1]").await? {
            (250, can) => {
                self.can = can.iter().map(|l| l.to_ascii_uppercase()).collect();
                Ok(())
            }
            (400..=499, _) => Err(MailError::Busy),
            _ => Err(ODD),
        }
    }

    async fn greeted(&mut self) -> Answer<()> {
        match self.answer(WAIT).await?.0 {
            220 => Ok(()),
            400..=599 => Err(MailError::Busy),
            _ => Err(ODD),
        }
    }

    async fn sign_in(&mut self, name: &str, password: &Secret) -> Answer<()> {
        let ways = self.can("AUTH").unwrap_or_default();
        let has = |way: &str| ways.contains(&way);
        if !ways.is_empty() && !has("PLAIN") {
            // Older servers ask for the two one by one.
            if !has("LOGIN") {
                return Err(NO_PASSWORDS);
            }
            for (line, then) in [
                (Zeroizing::new("AUTH LOGIN\r\n".to_string()), 334),
                (in_letters("", name.as_bytes()), 334),
                (in_letters("", password.expose().as_bytes()), 235),
            ] {
                self.write(line.as_bytes()).await?;
                let said = self.answer(WAIT).await?.0;
                if said != then {
                    return Err(refused(said));
                }
            }
            return Ok(());
        }
        // Sized first, so the password is never left behind in a buffer that grew.
        let mut plain =
            Zeroizing::new(Vec::with_capacity(name.len() + password.expose().len() + 2));
        plain.push(0);
        plain.extend_from_slice(name.as_bytes());
        plain.push(0);
        plain.extend_from_slice(password.expose().as_bytes());
        self.write(in_letters("AUTH PLAIN ", &plain).as_bytes())
            .await?;
        match self.answer(WAIT).await?.0 {
            235 => Ok(()),
            said => Err(refused(said)),
        }
    }

    /// Hand a mail over. `mail` has no line for the blind copies: those get it by `to` alone.
    async fn hand_over(&mut self, from: &str, to: &[String], mail: &str) -> Fate {
        let mail = dotted(mail);
        // Said before anybody's name, where the server says how much it takes. Nothing or 0 is no limit.
        let most = self.can("SIZE").and_then(|s| s.first()?.parse().ok());
        if most.is_some_and(|most: usize| most > 0 && mail.len() > most) {
            return Fate::No(TOO_LARGE);
        }
        match self.address(from, to).await {
            Ok(()) => {}
            Err(e) => return Fate::No(e),
        }
        match self.say("DATA").await {
            Ok((354, _)) => {}
            Ok((400..=499, _)) => return Fate::No(MailError::Busy),
            Ok(_) => return Fate::No(NOT_TAKEN),
            Err(e) => return Fate::No(e),
        }
        // Without its last line the mail isn't one, and the server drops it.
        if let Err(e) = self.write(mail.as_bytes()).await {
            return Fate::No(e);
        }
        if self.write(b".\r\n").await.is_err() {
            return Fate::Unsure;
        }
        match self.answer(LAST_WAIT).await {
            Ok((200..=299, _)) => Fate::Sent,
            Ok((452, _)) => Fate::No(TOO_MANY),
            Ok((552, _)) => Fate::No(TOO_LARGE),
            Ok((400..=499, _)) => Fate::No(MailError::Busy),
            Ok((500..=599, _)) => Fate::No(NOT_TAKEN),
            _ => Fate::Unsure,
        }
    }

    async fn address(&mut self, from: &str, to: &[String]) -> Answer<()> {
        if to.is_empty() || !to.iter().map(String::as_str).chain([from]).all(is_address) {
            return Err(NOT_TAKEN);
        }
        match self.say(&format!("MAIL FROM:<{from}>")).await?.0 {
            250 => {}
            421 | 450..=452 => return Err(TOO_MANY),
            400..=499 => return Err(MailError::Busy),
            _ => return Err(NOT_FROM),
        }
        for one in to {
            match self.say(&format!("RCPT TO:<{one}>")).await?.0 {
                250..=252 => {}
                452 | 552 => return Err(TOO_MANY),
                400..=499 => return Err(MailError::Busy),
                _ => return Err(MailError::Failed(REFUSED_ADDRESS)),
            }
        }
        Ok(())
    }
}

/// Which one isn't said: an address goes into no error.
const REFUSED_ADDRESS: &str =
    "The mail server doesn't take one of the addresses, so the mail went to nobody. \
     Check how each is written.";

/// `start` and `bytes` in base64, as a line in a buffer that is wiped.
fn in_letters(start: &str, bytes: &[u8]) -> Zeroizing<String> {
    let mut line = Zeroizing::new(String::with_capacity(start.len() + bytes.len() * 2 + 8));
    line.push_str(start);
    STANDARD.encode_string(bytes, &mut line);
    line.push_str("\r\n");
    line
}

fn refused(said: u16) -> MailError {
    match said {
        400..=499 => MailError::Busy,
        // It doesn't know the question.
        500..=504 => NO_PASSWORDS,
        _ => MailError::SignedOut,
    }
}

/// A line that begins with a dot gets a second one, which the server takes off again, and the last line has
/// its end.
fn dotted(mail: &str) -> String {
    let mut out = String::with_capacity(mail.len() + 16);
    for line in mail.trim_end_matches("\r\n").split("\r\n") {
        if line.starts_with('.') {
            out.push('.');
        }
        out.push_str(line);
        out.push_str("\r\n");
    }
    out
}

/// From the first word in the open to a line that is safe. `secure` puts TLS on it.
async fn safe<S: Wire, T: Wire, E, F>(
    stream: S,
    secure: impl FnOnce(S) -> F,
) -> std::result::Result<Line<T>, E>
where
    E: From<MailError>,
    F: std::future::Future<Output = std::result::Result<T, E>>,
{
    let mut open = Line::new(stream);
    open.greeted().await?;
    open.hello().await?;
    if open.can("STARTTLS").is_none() || open.say("STARTTLS").await?.0 != 220 {
        return Err(NOT_SAFE.into());
    }
    // Words that came before the line was safe could be anybody's.
    if !open.stream.buffer().is_empty() {
        return Err(NOT_SAFE.into());
    }
    let mut line = Line::new(secure(open.stream.into_inner()).await?);
    line.hello().await?;
    Ok(line)
}

type Opened = std::result::Result<Line<TlsStream<TcpStream>>, Shut>;

/// A safe line to a server that has said hello.
async fn open(at: &Place) -> Opened {
    let tcp = dial(&at.host, at.port).await?;
    if begins_open(at.port) {
        let secure = |tcp| async { with_tls(tcp, &at.host).await.map_err(Shut::from) };
        return safe(tcp, secure).await;
    }
    let mut line = Line::new(with_tls(tcp, &at.host).await?);
    line.greeted().await?;
    line.hello().await?;
    Ok(line)
}

async fn signed_in(at: &Place, name: &str, password: &Secret) -> Opened {
    let mut line = open(at).await?;
    line.sign_in(name, password).await?;
    Ok(line)
}

/// Whether a server for sending answers there, on a safe line and under its own name. It hears no name and
/// no password.
pub async fn is_there(at: &Place) -> bool {
    match open(at).await {
        Ok(mut line) => {
            let takes = line.can("AUTH").is_some();
            let _ = line.say("QUIT").await;
            takes
        }
        Err(_) => false,
    }
}

/// Whether the account's password lets PM send, before the person writes anything. Nothing goes out.
pub async fn lets_in(at: &Place, name: &str, password: &Secret) -> std::result::Result<(), Shut> {
    let mut line = signed_in(at, name, password).await?;
    let _ = line.say("QUIT").await;
    Ok(())
}

/// Send one mail by the server at `at`, signed in to as `name`.
pub async fn send(
    at: &Place,
    name: &str,
    password: &Secret,
    from: &str,
    to: &[String],
    mail: &str,
) -> Fate {
    let mut line = match signed_in(at, name, password).await {
        Ok(line) => line,
        Err(e) => return Fate::No(e.into()),
    };
    let fate = line.hand_over(from, to, mail).await;
    let _ = line.say("QUIT").await;
    fate
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::AsyncWriteExt;
    use tokio::io::DuplexStream;

    /// A made-up server: what it answers to a line that begins with these words, instead of yes.
    #[derive(Clone, Default)]
    struct Server {
        says: Vec<(&'static str, &'static str)>,
        heard: Arc<Mutex<Vec<String>>>,
    }

    impl Server {
        fn with(says: &[(&'static str, &'static str)]) -> Server {
            Server {
                says: says.to_vec(),
                ..Server::default()
            }
        }

        fn open(&self) -> DuplexStream {
            let (near, far) = tokio::io::duplex(1 << 20);
            tokio::spawn(self.clone().serve(far));
            near
        }

        fn heard(&self) -> Vec<String> {
            self.heard.lock().unwrap().clone()
        }

        async fn serve(self, far: DuplexStream) {
            let mut far = BufReader::new(far);
            let hello = self.instead("hello").unwrap_or("220 ready");
            let _ = far
                .get_mut()
                .write_all(format!("{hello}\r\n").as_bytes())
                .await;
            let mut body = false;
            loop {
                let mut line = String::new();
                if !matches!(far.read_line(&mut line).await, Ok(n) if n > 0) {
                    return;
                }
                let line = line.trim_end_matches("\r\n").to_string();
                self.heard.lock().unwrap().push(line.clone());
                if body && line != "." {
                    continue;
                }
                let usual = match line.split(' ').next().unwrap() {
                    "EHLO" => "250-hello\r\n250-STARTTLS\r\n250 AUTH LOGIN PLAIN",
                    "STARTTLS" => "220 go on",
                    "AUTH" => "235 welcome",
                    "DATA" => "354 go on",
                    _ => "250 yes",
                };
                let says = self.instead(&line).unwrap_or(usual);
                if says == "hang up" {
                    return;
                }
                body = says.starts_with("354");
                let _ = far
                    .get_mut()
                    .write_all(format!("{says}\r\n").as_bytes())
                    .await;
            }
        }

        fn instead(&self, line: &str) -> Option<&'static str> {
            let found = self
                .says
                .iter()
                .find(|(begins, _)| line.starts_with(begins));
            found.map(|(_, says)| *says)
        }
    }

    async fn sent(server: &Server) -> Fate {
        let password = Secret::from("abcd-efgh-ijkl-mnop");
        let mut line = match safe(server.open(), |s| async { Ok(s) }).await {
            Ok(line) => line,
            Err(e) => return Fate::No(e),
        };
        if let Err(e) = line.sign_in("sam@icloud.com", &password).await {
            return Fate::No(e);
        }
        let to = ["mia@example.org", "ann@example.org"].map(String::from);
        line.hand_over(
            "sam@icloud.com",
            &to,
            "To: Mia\r\n\r\n.one\r\n..\r\ntwo\r\n",
        )
        .await
    }

    #[tokio::test]
    async fn a_mail_is_handed_over_once_the_line_is_safe() {
        let server = Server::default();
        assert_eq!(sent(&server).await, Fate::Sent);
        assert_eq!(
            server.heard(),
            [
                "EHLO [127.0.0.1]",
                "STARTTLS",
                "EHLO [127.0.0.1]",
                "AUTH PLAIN AHNhbUBpY2xvdWQuY29tAGFiY2QtZWZnaC1pamtsLW1ub3A=",
                "MAIL FROM:<sam@icloud.com>",
                "RCPT TO:<mia@example.org>",
                "RCPT TO:<ann@example.org>",
                "DATA",
                "To: Mia",
                "",
                "..one",
                "...",
                "two",
                ".",
            ]
        );
    }

    #[tokio::test]
    async fn no_password_is_said_on_an_open_line() {
        for says in [
            ("EHLO", "250 hello"),
            ("STARTTLS", "454 not now"),
            // Slipped in before the line was safe.
            ("STARTTLS", "220 go on\r\n250 yes"),
        ] {
            let server = Server::with(&[says]);
            assert_eq!(sent(&server).await, Fate::No(NOT_SAFE));
            assert!(server.heard().iter().all(|l| !l.starts_with("AUTH")));
        }
    }

    /// Only an end nobody heard is unsure. Everything before it, and every no, sent nothing.
    #[tokio::test]
    async fn pm_knows_when_nothing_went_out() {
        let refused = MailError::Failed(REFUSED_ADDRESS);
        for (says, means) in [
            (("hello", "554 go away"), Fate::No(MailError::Busy)),
            (("AUTH", "535 no"), Fate::No(MailError::SignedOut)),
            (("AUTH", "454 later"), Fate::No(MailError::Busy)),
            (("AUTH", "502 what"), Fate::No(NO_PASSWORDS)),
            (("MAIL", "550 no"), Fate::No(NOT_FROM)),
            (("RCPT TO:<ann", "550 who"), Fate::No(refused)),
            (("RCPT TO:<ann", "452 too many"), Fate::No(TOO_MANY)),
            (("DATA", "hang up"), Fate::No(MailError::Offline)),
            ((".", "554 spam"), Fate::No(NOT_TAKEN)),
            ((".", "451 later"), Fate::No(MailError::Busy)),
            ((".", "452 enough"), Fate::No(TOO_MANY)),
            ((".", "552 large"), Fate::No(TOO_LARGE)),
            ((".", "hang up"), Fate::Unsure),
            ((".", "what"), Fate::Unsure),
        ] {
            let server = Server::with(&[says]);
            assert_eq!(sent(&server).await, means, "{says:?}");
            if says.0.starts_with("RCPT") {
                assert!(!server.heard().contains(&"DATA".to_string()));
            }
        }
    }

    /// The way in is the server's to name, and one that takes no password hears none.
    #[tokio::test]
    async fn a_server_is_signed_in_to_the_way_it_asks_for() {
        let says = "250-hello\r\n250-STARTTLS\r\n250 AUTH=LOGIN";
        let server = Server::with(&[
            ("EHLO", says),
            ("AUTH LOGIN", "334 VXNlcm5hbWU6"),
            ("c2Ft", "334 UGFzc3dvcmQ6"),
            ("YWJj", "235 welcome"),
        ]);
        assert_eq!(sent(&server).await, Fate::Sent);
        let heard = server.heard();
        assert_eq!(heard[3], "AUTH LOGIN");
        assert_eq!(heard[4], "c2FtQGljbG91ZC5jb20=");
        assert_eq!(heard[5], "YWJjZC1lZmdoLWlqa2wtbW5vcA==");

        let says = "250-hello\r\n250-STARTTLS\r\n250 AUTH XOAUTH2";
        let server = Server::with(&[("EHLO", says)]);
        assert_eq!(sent(&server).await, Fate::No(NO_PASSWORDS));
        assert!(server.heard().iter().all(|l| !l.starts_with("AUTH")));
    }

    #[tokio::test]
    async fn a_mail_the_server_calls_too_large_isnt_begun() {
        for (size, fate) in [
            ("SIZE 10", Fate::No(TOO_LARGE)),
            ("SIZE 1000000", Fate::Sent),
            ("SIZE 0", Fate::Sent),
            ("SIZE", Fate::Sent),
        ] {
            let says = format!("250-hello\r\n250-STARTTLS\r\n250-{size}\r\n250 AUTH PLAIN");
            let server = Server::with(&[("EHLO", says.leak())]);
            assert_eq!(sent(&server).await, fate, "{size}");
            let begun = server.heard().iter().any(|l| l.starts_with("MAIL"));
            assert_eq!(begun, fate == Fate::Sent);
        }
    }

    /// Only the two ports where servers begin that way are spoken to in the open, and there PM insists on a
    /// safe line before the password. `send.rs` alone hands mail over.
    #[test]
    fn mail_is_handed_over_on_a_safe_line_alone() {
        assert_eq!((HOST, PORT), ("smtp.mail.me.com", 587));
        assert!(begins_open(PORT) && begins_open(25));
        assert!(!begins_open(465) && !begins_open(2525));
        for (name, source) in crate::mail::sources() {
            // `server.rs` finds a server for sending, and has the words for one that lets nobody in.
            let may = ["send.rs", "smtp.rs", "server.rs"].contains(&name);
            assert!(!source.contains("smtp::") || may, "{name}");
        }
    }
}
