// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own IMAP client: just enough of the protocol to read a mailbox, and nothing that changes one.
//!
//! **It can't change a mailbox.** Everything PM can say is a [`Command`], and there is none that
//! stores a flag, moves, copies, deletes, makes or sends. A folder is opened with `EXAMINE`, which the
//! server itself holds read-only, and a message is read with `BODY.PEEK`, which leaves it unread
//! (INVARIANTS.md I-47; a test here reads every command's words).
//!
//! **It goes to one place.** [`connect`] is the only way to a network, always over TLS with the
//! certificate checked, and always to [`HOST`]. The app-specific password is written once, by
//! [`Command::Login`], into a buffer that is wiped (INVARIANTS.md I-42). Nothing the server says
//! reaches an error or a log: every failure is one of [`MailError`]'s fixed sentences.

pub mod parse;

use std::time::Duration;

use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use zeroize::Zeroizing;

use crate::error::Error;
use crate::secret::Secret;
use parse::{Fetched, Response, Value, Verdict};

/// The one mail server PM reads from: iCloud Mail's, as Apple publishes it.
pub const HOST: &str = "imap.mail.me.com";
const PORT: u16 = 993;

/// How long the server gets to take the connection, and to say each next thing.
const CONNECT_WAIT: Duration = Duration::from_secs(20);
const READ_WAIT: Duration = Duration::from_secs(60);
/// The longest line PM reads: the numbers of a very large folder's messages come in one.
const MAX_LINE: usize = 8 * 1024 * 1024;
/// The most one response may hold, its literals included.
const MAX_RESPONSE: usize = 12 * 1024 * 1024;
/// The most one command's answers may come to.
const MAX_ANSWERS: usize = 48 * 1024 * 1024;
/// How much of a message's text PM reads: the start of it, far more than anybody wrote by hand.
pub const TEXT_LIMIT: usize = 256 * 1024;

/// Why mail couldn't be read. Fixed words: nothing a server said is in them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MailError {
    /// The server refused the sign-in.
    SignedOut,
    /// No answer: no network, or the server can't be reached.
    Offline,
    /// The server asks to be left alone for a while.
    Busy,
    /// The folder or message isn't there any more.
    Gone,
    /// The vault was closed or changed meanwhile.
    StoreChanged,
    Failed(&'static str),
}

pub const DIDNT_UNDERSTAND: MailError =
    MailError::Failed("iCloud Mail answered in a way PM didn't understand.");

impl MailError {
    pub fn words(self) -> &'static str {
        match self {
            MailError::SignedOut => "The sign-in was refused.",
            MailError::Offline => {
                "PM couldn't reach the mail server. Check your internet connection."
            }
            MailError::Busy => "The mail server is busy. PM tries again in a while.",
            MailError::Gone => "This mail isn't in the mailbox any more.",
            MailError::StoreChanged => "The vault changed while PM was reading.",
            MailError::Failed(words) => words,
        }
    }
}

impl From<MailError> for Error {
    fn from(e: MailError) -> Self {
        Error::Other(e.words().into())
    }
}

type Answer<T> = std::result::Result<T, MailError>;

/// Which messages of the open folder to list.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Which {
    All,
    Unseen,
    Flagged,
    Answered,
}

/// Everything PM can say to a mail server.
pub enum Command<'a> {
    Login {
        name: &'a str,
        password: &'a Secret,
    },
    Folders,
    Status {
        folder: &'a str,
    },
    /// Open a folder read-only.
    Examine {
        folder: &'a str,
    },
    Search(Which),
    /// Who, what and when, and what a message is made of: never its text.
    Heads {
        uids: &'a [u32],
    },
    /// The start of one part of each message.
    Texts {
        uids: &'a [u32],
        part: &'a str,
    },
    Logout,
}

impl Command<'_> {
    /// The line PM sends, without its tag and line end. In a buffer that is wiped, since one of them
    /// holds the password.
    fn line(&self) -> Answer<Zeroizing<String>> {
        let line = match self {
            Command::Login { name, password } => {
                let (name, password) = (quoted(name)?, quoted(password.expose())?);
                // Sized first, so the password is never left behind in a buffer that grew.
                let mut line = Zeroizing::new(String::with_capacity(
                    "LOGIN  ".len() + name.len() + password.len(),
                ));
                line.push_str("LOGIN ");
                line.push_str(&name);
                line.push(' ');
                line.push_str(&password);
                return Ok(line);
            }
            Command::Folders => "LIST \"\" \"*\"".to_string(),
            Command::Status { folder } => format!(
                "STATUS {} (MESSAGES UIDNEXT UIDVALIDITY UNSEEN)",
                quoted(folder)?.as_str()
            ),
            Command::Examine { folder } => format!("EXAMINE {}", quoted(folder)?.as_str()),
            Command::Search(which) => format!(
                "UID SEARCH {}",
                match which {
                    Which::All => "ALL",
                    Which::Unseen => "UNSEEN",
                    Which::Flagged => "FLAGGED",
                    Which::Answered => "ANSWERED",
                }
            ),
            Command::Heads { uids } => format!(
                "UID FETCH {} (UID FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE \
                 BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID LIST-ID)])",
                set_of(uids)
            ),
            Command::Texts { uids, part } => {
                if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
                    return Err(DIDNT_UNDERSTAND);
                }
                format!(
                    "UID FETCH {} (UID BODY.PEEK[{part}]<0.{TEXT_LIMIT}>)",
                    set_of(uids)
                )
            }
            Command::Logout => "LOGOUT".to_string(),
        };
        Ok(Zeroizing::new(line))
    }
}

/// `text` as an IMAP quoted string. A line end or a character outside ASCII can't stand in one, and in
/// nothing PM sends does either belong.
fn quoted(text: &str) -> Answer<Zeroizing<String>> {
    if !text.bytes().all(|b| (0x20..0x7f).contains(&b)) {
        return Err(DIDNT_UNDERSTAND);
    }
    let mut out = Zeroizing::new(String::with_capacity(text.len() * 2 + 2));
    out.push('"');
    for c in text.chars() {
        if matches!(c, '"' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    Ok(out)
}

/// Message numbers as a set, with runs written as ranges: `4:9,12`.
fn set_of(uids: &[u32]) -> String {
    let mut sorted = uids.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut runs: Vec<(u32, u32)> = Vec::new();
    for uid in sorted {
        match runs.last_mut() {
            Some((_, end)) if end.checked_add(1) == Some(uid) => *end = uid,
            _ => runs.push((uid, uid)),
        }
    }
    runs.iter()
        .map(|(a, b)| {
            if a == b {
                a.to_string()
            } else {
                format!("{a}:{b}")
            }
        })
        .collect::<Vec<_>>()
        .join(",")
}

/// A folder the server lists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    /// Its name as the server writes it, which is how PM must ask for it.
    pub path: String,
    /// What stands between a folder and the one inside it.
    pub separator: Option<String>,
    /// What the server says of it: `\Sent`, `\HasNoChildren`.
    pub marks: Vec<String>,
}

/// A folder's numbers. Two that are alike mean nothing arrived or left.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Status {
    pub messages: u64,
    pub uid_next: u64,
    pub uid_validity: u64,
    pub unseen: u64,
}

pub trait Wire: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Wire for T {}

/// A signed-in or not yet signed-in conversation with a mail server.
pub struct Client<S> {
    stream: BufReader<S>,
    sent: u32,
}

/// Open a conversation with iCloud Mail over TLS, up to its greeting.
pub async fn connect() -> Answer<Client<TlsStream<TcpStream>>> {
    use tokio_rustls::rustls::{self, pki_types::ServerName};
    let setup = || -> Option<_> {
        let roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        let config = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .ok()?
        .with_root_certificates(roots)
        .with_no_client_auth();
        Some((config, ServerName::try_from(HOST).ok()?))
    };
    let (config, name) =
        setup().ok_or(MailError::Failed("PM couldn't set up a safe connection."))?;
    let stream = tokio::time::timeout(CONNECT_WAIT, async {
        let tcp = TcpStream::connect((HOST, PORT)).await?;
        tokio_rustls::TlsConnector::from(std::sync::Arc::new(config))
            .connect(name, tcp)
            .await
    })
    .await
    .map_err(|_| MailError::Offline)?
    .map_err(|e| {
        // A certificate that doesn't check out is not "offline": something stands in between.
        if e.kind() == std::io::ErrorKind::InvalidData {
            MailError::Failed(
                "PM couldn't confirm that it was talking to iCloud Mail, so it stopped.",
            )
        } else {
            MailError::Offline
        }
    })?;
    Client::greeted(stream).await
}

impl<S: Wire> Client<S> {
    /// Take a connection whose server is about to say hello.
    pub async fn greeted(stream: S) -> Answer<Self> {
        let mut client = Client {
            stream: BufReader::new(stream),
            sent: 0,
        };
        let mut read = 0;
        match client.next(&mut read).await? {
            Response::Status {
                verdict: Verdict::Ok,
                ..
            } => Ok(client),
            Response::Status { .. } => Err(MailError::Busy),
            _ => Err(DIDNT_UNDERSTAND),
        }
    }

    /// Sign in. A refusal is [`MailError::SignedOut`] unless the server says it is only busy.
    pub async fn login(&mut self, name: &str, password: &Secret) -> Answer<()> {
        match self.run(&Command::Login { name, password }).await {
            Ok(_) => Ok(()),
            Err(Refusal::Said(Verdict::No, code)) => Err(match code.as_deref() {
                Some(
                    "UNAVAILABLE" | "INUSE" | "LIMIT" | "SERVERBUG" | "CONTACTADMIN" | "ALERT",
                ) => MailError::Busy,
                _ => MailError::SignedOut,
            }),
            Err(e) => Err(e.into()),
        }
    }

    pub async fn folders(&mut self) -> Answer<Vec<Listed>> {
        let answers = self.run(&Command::Folders).await?;
        Ok(answers
            .iter()
            .filter_map(|a| match a {
                Said::Data(values) => match values.as_slice() {
                    [word, marks, separator, path] if word.is("LIST") => Some(Listed {
                        path: path.text()?,
                        separator: separator.text(),
                        marks: marks.list()?.iter().filter_map(Value::text).collect(),
                    }),
                    _ => None,
                },
                Said::Status(_) => None,
            })
            .collect())
    }

    pub async fn status(&mut self, folder: &str) -> Answer<Status> {
        let answers = self
            .run(&Command::Status { folder })
            .await
            .map_err(Refusal::of_a_folder)?;
        for a in &answers {
            let Said::Data(values) = a else { continue };
            let [word, _, items] = values.as_slice() else {
                continue;
            };
            let Some(items) = items.list().filter(|_| word.is("STATUS")) else {
                continue;
            };
            let get = |name: &str| {
                items
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .find(|pair| pair[0].is(name))
                    .and_then(|pair| pair[1].number())
            };
            if let (Some(messages), Some(uid_validity)) = (get("MESSAGES"), get("UIDVALIDITY")) {
                return Ok(Status {
                    messages,
                    uid_validity,
                    uid_next: get("UIDNEXT").unwrap_or(0),
                    unseen: get("UNSEEN").unwrap_or(0),
                });
            }
        }
        Err(DIDNT_UNDERSTAND)
    }

    /// Open a folder, read-only, and say which life of it this is: message numbers mean nothing beside
    /// another one's.
    pub async fn examine(&mut self, folder: &str) -> Answer<u64> {
        let answers = self
            .run(&Command::Examine { folder })
            .await
            .map_err(Refusal::of_a_folder)?;
        answers
            .iter()
            .find_map(|a| match a {
                Said::Status(code) => match code.as_slice() {
                    [word, number, ..] if word.is("UIDVALIDITY") => number.number(),
                    _ => None,
                },
                Said::Data(_) => None,
            })
            .ok_or(DIDNT_UNDERSTAND)
    }

    pub async fn search(&mut self, which: Which) -> Answer<Vec<u32>> {
        let answers = self.run(&Command::Search(which)).await?;
        let mut found = None;
        for a in &answers {
            if let Said::Data(values) = a {
                if values.first().is_some_and(|w| w.is("SEARCH")) {
                    let numbers = values[1..]
                        .iter()
                        .filter_map(|v| u32::try_from(v.number()?).ok());
                    found.get_or_insert_with(Vec::new).extend(numbers);
                }
            }
        }
        // No list at all is no answer: read as "nothing there", it would empty the folder in PM.
        found.ok_or(DIDNT_UNDERSTAND)
    }

    pub async fn heads(&mut self, uids: &[u32]) -> Answer<Vec<Fetched>> {
        self.fetch(&Command::Heads { uids }).await
    }

    pub async fn texts(&mut self, uids: &[u32], part: &str) -> Answer<Vec<Fetched>> {
        self.fetch(&Command::Texts { uids, part }).await
    }

    async fn fetch(&mut self, command: &Command<'_>) -> Answer<Vec<Fetched>> {
        let answers = self.run(command).await?;
        Ok(answers
            .iter()
            .filter_map(|a| match a {
                Said::Data(values) => Fetched::from_data(values),
                Said::Status(_) => None,
            })
            .collect())
    }

    /// Say goodbye. Best effort: everything PM read is already saved.
    pub async fn logout(mut self) {
        let _ = tokio::time::timeout(Duration::from_secs(5), self.run(&Command::Logout)).await;
    }

    async fn run(&mut self, command: &Command<'_>) -> std::result::Result<Vec<Said>, Refusal> {
        self.sent += 1;
        let tag = format!("pm{}", self.sent);
        let line = command.line()?;
        let mut out = Zeroizing::new(Vec::with_capacity(tag.len() + line.len() + 3));
        out.extend_from_slice(tag.as_bytes());
        out.push(b' ');
        out.extend_from_slice(line.as_bytes());
        out.extend_from_slice(b"\r\n");
        let send = async {
            let stream = self.stream.get_mut();
            stream.write_all(&out).await?;
            stream.flush().await
        };
        match tokio::time::timeout(READ_WAIT, send).await {
            Ok(Ok(())) => {}
            _ => return Err(MailError::Offline.into()),
        }
        let mut said = Vec::new();
        let mut read = 0;
        loop {
            match self.next(&mut read).await? {
                Response::Done {
                    tag: t,
                    verdict,
                    code,
                } if t == tag => {
                    return if verdict == Verdict::Ok {
                        Ok(said)
                    } else {
                        Err(Refusal::Said(verdict, code))
                    }
                }
                Response::Status {
                    verdict: Verdict::Bye,
                    ..
                } if !matches!(command, Command::Logout) => return Err(MailError::Busy.into()),
                Response::Status { code, .. } => said.push(Said::Status(code)),
                Response::Data(values) => said.push(Said::Data(values)),
                Response::Done { .. } | Response::More => return Err(DIDNT_UNDERSTAND.into()),
            }
        }
    }

    /// The next whole response, its literals read into it. `read` adds up what this command has cost.
    async fn next(&mut self, read: &mut usize) -> Answer<Response> {
        let mut buffer = Vec::new();
        loop {
            let from = buffer.len();
            line(&mut self.stream, &mut buffer).await?;
            let Some(size) = parse::literal_at_end(&buffer[from..]) else {
                break;
            };
            if size > MAX_RESPONSE || buffer.len() + size > MAX_RESPONSE {
                return Err(DIDNT_UNDERSTAND);
            }
            let start = buffer.len();
            buffer.resize(start + size, 0);
            wait(self.stream.read_exact(&mut buffer[start..])).await?;
        }
        *read += buffer.len();
        if *read > MAX_ANSWERS {
            return Err(DIDNT_UNDERSTAND);
        }
        parse::response(&buffer).ok_or(DIDNT_UNDERSTAND)
    }
}

/// What a command was told besides how it ended.
enum Said {
    Status(Vec<Value>),
    Data(Vec<Value>),
}

/// Why a command didn't work: the server's verdict, or something that ends the conversation.
enum Refusal {
    Said(Verdict, Option<String>),
    Failed(MailError),
}

impl Refusal {
    /// A folder the server won't open is one that went away; anything else is what it is.
    fn of_a_folder(self) -> MailError {
        match self {
            Refusal::Said(Verdict::No, _) => MailError::Gone,
            other => other.into(),
        }
    }
}

impl From<MailError> for Refusal {
    fn from(e: MailError) -> Self {
        Refusal::Failed(e)
    }
}

impl From<Refusal> for MailError {
    fn from(r: Refusal) -> Self {
        match r {
            Refusal::Failed(e) => e,
            Refusal::Said(Verdict::No, _) => MailError::Busy,
            Refusal::Said(..) => DIDNT_UNDERSTAND,
        }
    }
}

async fn wait<T>(read: impl std::future::Future<Output = std::io::Result<T>>) -> Answer<T> {
    match tokio::time::timeout(READ_WAIT, read).await {
        Ok(Ok(value)) => Ok(value),
        _ => Err(MailError::Offline),
    }
}

/// Add the next line to `out`, its end included, and no more of one than PM reads.
async fn line<R: AsyncBufRead + Unpin>(stream: &mut R, out: &mut Vec<u8>) -> Answer<()> {
    let start = out.len();
    loop {
        let (took, ended) = {
            let ready = wait(stream.fill_buf()).await?;
            if ready.is_empty() {
                return Err(MailError::Offline);
            }
            let end = ready.iter().position(|b| *b == b'\n').map(|i| i + 1);
            let took = end.unwrap_or(ready.len());
            out.extend_from_slice(&ready[..took]);
            (took, end.is_some())
        };
        stream.consume(took);
        if out.len() - start > MAX_LINE {
            return Err(DIDNT_UNDERSTAND);
        }
        if ended {
            return Ok(());
        }
    }
}

#[cfg(test)]
pub mod fake;

#[cfg(test)]
mod tests {
    use super::*;

    /// Every command's words, with the password PM would send.
    fn lines() -> Vec<String> {
        let password = Secret::from("abcd-efgh-ijkl-mnop");
        let uids = [9, 4, 5, 6, 12];
        [
            Command::Login {
                name: "mia",
                password: &password,
            },
            Command::Folders,
            Command::Status { folder: "INBOX" },
            Command::Examine { folder: "INBOX" },
            Command::Search(Which::All),
            Command::Search(Which::Unseen),
            Command::Search(Which::Flagged),
            Command::Search(Which::Answered),
            Command::Heads { uids: &uids },
            Command::Texts {
                uids: &uids,
                part: "1.2",
            },
            Command::Logout,
        ]
        .iter()
        .map(|c| {
            // A new command has to be added above, and so be read by the test below.
            match c {
                Command::Login { .. }
                | Command::Folders
                | Command::Status { .. }
                | Command::Examine { .. }
                | Command::Search(_)
                | Command::Heads { .. }
                | Command::Texts { .. }
                | Command::Logout => {}
            }
            c.line().map(|l| l.to_string()).unwrap()
        })
        .collect()
    }

    /// Nothing PM can say changes a mailbox: no word that does is in any command, and every read of a
    /// message is a peek, which leaves it unread.
    #[test]
    fn no_command_can_change_a_mailbox() {
        for line in lines() {
            let upper = line.to_ascii_uppercase();
            for word in upper.split(|c: char| !c.is_ascii_alphanumeric()) {
                assert!(
                    ![
                        "STORE",
                        "COPY",
                        "MOVE",
                        "EXPUNGE",
                        "APPEND",
                        "SELECT",
                        "CREATE",
                        "DELETE",
                        "RENAME",
                        "SUBSCRIBE",
                        "UNSUBSCRIBE",
                        "SETMETADATA",
                        "SETACL",
                        "CLOSE",
                    ]
                    .contains(&word),
                    "{line}"
                );
            }
            if upper.contains("BODY[") || upper.contains("RFC822.TEXT") {
                panic!("a read that marks the message as read: {line}");
            }
        }
    }

    #[test]
    fn a_command_is_one_line_whatever_a_folder_is_called() {
        assert_eq!(
            lines()[9],
            "UID FETCH 4:6,9,12 (UID BODY.PEEK[1.2]<0.262144>)"
        );
        assert_eq!(
            Command::Examine {
                folder: "a \"b\" \\ c"
            }
            .line()
            .unwrap()
            .as_str(),
            r#"EXAMINE "a \"b\" \\ c""#
        );
        for bad in ["a\r\nb LOGOUT", "a\nb", "caf\u{e9}", "\0"] {
            assert!(Command::Examine { folder: bad }.line().is_err());
        }
        for part in ["", "1]", "1 2", "TEXT", "1\r\n"] {
            assert!(Command::Texts { uids: &[1], part }.line().is_err());
        }
    }

    #[test]
    fn the_password_goes_to_apples_mail_server_alone() {
        assert_eq!((HOST, PORT), ("imap.mail.me.com", 993));
        // One way to a network in all of mail, and it names no host but that one.
        for (name, source) in crate::mail::sources() {
            let opens = source.matches("TcpStream::connect(").count();
            assert_eq!(opens, usize::from(name == "imap/mod.rs"), "{name}");
            for other in ["reqwest", "UdpSocket", "dangerous()"] {
                assert!(!source.contains(other), "{name} names {other}");
            }
        }
    }

    #[tokio::test]
    async fn a_refused_sign_in_is_told_from_a_busy_server() {
        use fake::Mailbox;
        let password = Secret::from("abcd-efgh-ijkl-mnop");
        let mut client = Mailbox::default().open().await;
        assert_eq!(client.login("mia", &password).await, Ok(()));
        for (says, means) in [
            ("[AUTHENTICATIONFAILED] no", MailError::SignedOut),
            ("no", MailError::SignedOut),
            ("[UNAVAILABLE] later", MailError::Busy),
        ] {
            let mut client = Mailbox {
                refuses: Some(says),
                ..Mailbox::default()
            }
            .open()
            .await;
            assert_eq!(client.login("mia", &password).await, Err(means));
        }
    }

    #[tokio::test]
    async fn a_server_that_hangs_up_or_floods_is_an_error_not_a_hang() {
        let (near, far) = tokio::io::duplex(64);
        drop(far);
        assert_eq!(Client::greeted(near).await.err(), Some(MailError::Offline));
        let (near, mut far) = tokio::io::duplex(1024);
        tokio::spawn(async move {
            let _ = far.write_all(b"* OK {99999999999}\r\n").await;
        });
        assert_eq!(Client::greeted(near).await.err(), Some(DIDNT_UNDERSTAND));
    }
}
