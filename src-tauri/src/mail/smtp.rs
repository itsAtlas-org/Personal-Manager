// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Handing one mail to iCloud's mail server for sending. For `mail/send.rs` and nothing else
//! (INVARIANTS.md I-47): Gmail and Outlook are sent through their own APIs.
//!
//! **It goes to one place**, [`HOST`], with the same app-specific password that opens the mailbox
//! (INVARIANTS.md I-42). The first words are in the open, as Apple has it on this port, so PM says nothing
//! but hello before the line is a safe one, and stops where the server doesn't offer that.
//!
//! **All or none.** The mail goes to everybody it is for or to nobody: one address the server refuses ends it
//! before a word of the mail was said. After the last line of it there are three ends: the server took it, it
//! said no, or the line went dead and nobody knows ([`Fate::Unsure`]). PM never tries again by itself.

use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use zeroize::Zeroizing;

use super::imap::{secured, MailError, Wire};
use super::letter::is_address;
use super::send::Fate;
use crate::secret::Secret;

/// The one server PM hands mail to itself: iCloud Mail's, as Apple publishes it.
pub const HOST: &str = "smtp.mail.me.com";
const PORT: u16 = 587;

const CONNECT_WAIT: std::time::Duration = std::time::Duration::from_secs(20);
const WAIT: std::time::Duration = std::time::Duration::from_secs(60);
/// The server may look at a whole mail before it answers.
const LAST_WAIT: std::time::Duration = std::time::Duration::from_secs(300);
/// The most one answer may be: a dozen short lines at most.
const MOST: u64 = 64 * 1024;

const ODD: MailError = MailError::Failed("iCloud Mail answered in a way PM didn't understand.");
const NOT_SAFE: MailError =
    MailError::Failed("PM couldn't get a safe connection to iCloud Mail, so it stopped.");
const NOT_FROM: MailError =
    MailError::Failed("iCloud Mail doesn't let this account send at the moment.");
const NOT_TAKEN: MailError = MailError::Failed("iCloud Mail didn't take this mail.");
const TOO_MANY: MailError = MailError::Failed(
    "iCloud Mail takes no more mail from this account for now. Apple has a limit for each day.",
);

type Answer<T> = std::result::Result<T, MailError>;

struct Line<S> {
    stream: BufReader<S>,
}

impl<S: Wire> Line<S> {
    fn new(stream: S) -> Self {
        Line {
            stream: BufReader::new(stream),
        }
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
        let send = async {
            self.stream.get_mut().write_all(bytes).await?;
            self.stream.get_mut().flush().await
        };
        match tokio::time::timeout(LAST_WAIT, send).await {
            Ok(Ok(())) => Ok(()),
            _ => Err(MailError::Offline),
        }
    }

    async fn say(&mut self, line: &str) -> Answer<(u16, Vec<String>)> {
        self.write(format!("{line}\r\n").as_bytes()).await?;
        self.answer(WAIT).await
    }

    /// Hello, and what the server says it can do. PM's name for itself is an address that says nothing of
    /// the computer it is on.
    async fn hello(&mut self) -> Answer<Vec<String>> {
        match self.say("EHLO [127.0.0.1]").await? {
            (250, can) => Ok(can.iter().map(|l| l.to_ascii_uppercase()).collect()),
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
        // Sized first, so the password is never left behind in a buffer that grew.
        let mut plain =
            Zeroizing::new(Vec::with_capacity(name.len() + password.expose().len() + 2));
        plain.push(0);
        plain.extend_from_slice(name.as_bytes());
        plain.push(0);
        plain.extend_from_slice(password.expose().as_bytes());
        let mut line = Zeroizing::new(String::with_capacity(plain.len() * 2 + 16));
        line.push_str("AUTH PLAIN ");
        STANDARD.encode_string(&*plain, &mut line);
        line.push_str("\r\n");
        self.write(line.as_bytes()).await?;
        match self.answer(WAIT).await?.0 {
            235 => Ok(()),
            400..=499 => Err(MailError::Busy),
            _ => Err(MailError::SignedOut),
        }
    }

    /// Hand a mail over. `mail` has no line for the blind copies: those get it by `to` alone.
    async fn hand_over(&mut self, from: &str, to: &[String], mail: &str) -> Fate {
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
        if let Err(e) = self.write(dotted(mail).as_bytes()).await {
            return Fate::No(e);
        }
        if self.write(b".\r\n").await.is_err() {
            return Fate::Unsure;
        }
        match self.answer(LAST_WAIT).await {
            Ok((200..=299, _)) => Fate::Sent,
            Ok((452 | 552, _)) => Fate::No(TOO_MANY),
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
    "iCloud Mail doesn't take one of the addresses, so the mail went to nobody. \
     Check how each is written.";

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
async fn safe<S: Wire, T: Wire, F: std::future::Future<Output = Answer<T>>>(
    stream: S,
    secure: impl FnOnce(S) -> F,
) -> Answer<Line<T>> {
    let mut open = Line::new(stream);
    open.greeted().await?;
    if !open.hello().await?.iter().any(|c| c == "STARTTLS") {
        return Err(NOT_SAFE);
    }
    if open.say("STARTTLS").await?.0 != 220 {
        return Err(NOT_SAFE);
    }
    // Words that came before the line was safe could be anybody's.
    if !open.stream.buffer().is_empty() {
        return Err(NOT_SAFE);
    }
    let mut line = Line::new(secure(open.stream.into_inner()).await?);
    line.hello().await?;
    Ok(line)
}

async fn signed_in(
    name: &str,
    password: &Secret,
) -> Answer<Line<tokio_rustls::client::TlsStream<TcpStream>>> {
    let tcp = tokio::time::timeout(CONNECT_WAIT, TcpStream::connect((HOST, PORT)))
        .await
        .map_err(|_| MailError::Offline)?
        .map_err(|_| MailError::Offline)?;
    let mut line = safe(tcp, |tcp| secured(tcp, HOST)).await?;
    line.sign_in(name, password).await?;
    Ok(line)
}

/// Whether the account's password lets PM send, before the person writes anything. Nothing goes out.
pub async fn lets_in(address: &str, password: &Secret) -> Answer<()> {
    let mut line = signed_in(address, password).await?;
    let _ = line.say("QUIT").await;
    Ok(())
}

/// Send one mail.
pub async fn send(address: &str, password: &Secret, to: &[String], mail: &str) -> Fate {
    let mut line = match signed_in(address, password).await {
        Ok(line) => line,
        Err(e) => return Fate::No(e),
    };
    let fate = line.hand_over(address, to, mail).await;
    let _ = line.say("QUIT").await;
    fate
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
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
            (("MAIL", "550 no"), Fate::No(NOT_FROM)),
            (("RCPT TO:<ann", "550 who"), Fate::No(refused)),
            (("RCPT TO:<ann", "452 too many"), Fate::No(TOO_MANY)),
            (("DATA", "hang up"), Fate::No(MailError::Offline)),
            ((".", "554 spam"), Fate::No(NOT_TAKEN)),
            ((".", "451 later"), Fate::No(MailError::Busy)),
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

    #[test]
    fn mail_is_handed_to_apple_alone() {
        assert_eq!((HOST, PORT), ("smtp.mail.me.com", 587));
        for (name, source) in crate::mail::sources() {
            let may = ["send.rs", "smtp.rs"].contains(&name);
            assert!(!source.contains("smtp::") || may, "{name}");
        }
    }
}
