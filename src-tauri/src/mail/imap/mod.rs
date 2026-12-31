// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! PM's own IMAP client: just enough of the protocol to read a mailbox and to move a mail to another of
//! its folders.
//!
//! **What it can change.** Everything PM can say is a [`Command`]. Five of them change a mailbox.
//! [`Command::Move`], [`Command::MarkSeen`], [`Command::MakeFolder`] and [`Command::ShowFolder`], which has
//! other mail programs show a folder PM made, are `mail/filing.rs`'s, and
//! [`Command::Keep`], which puts a copy of a mail that went out in Sent, is `mail/send.rs`'s, each on the
//! person's press. None deletes, empties, copies or renames, so no mail can be lost by one that goes
//! wrong; sending is `mail/smtp.rs`'s. Reading opens a folder with `EXAMINE`, which the server itself holds
//! read-only, and reads a message with `BODY.PEEK`, which leaves it unread (INVARIANTS.md I-47; tests
//! read every command's words and who says them).
//!
//! **Where it goes.** [`reach`] is the only way to a network, always over TLS with the certificate checked.
//! [`connect`] takes it to [`HOST`], Apple's server, with the app-specific password (INVARIANTS.md I-42), and
//! `mail/server.rs` to the server a person named, with the password they gave for that one (I-49).
//! The password is written once, by [`Command::Login`] into a buffer that is wiped, or after
//! [`Command::LoginThen`]. Nothing the server says reaches an error or a log: every failure is one of
//! [`MailError`]'s fixed sentences.

pub mod parse;

use std::borrow::Cow;
use std::collections::HashMap;
use std::time::Duration;

use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use zeroize::Zeroizing;

use crate::error::Error;
use crate::mail::gmail::Odd;
use crate::mail::text::{self, Answering};
use crate::secret::Secret;
use parse::{Fetched, Response, Value, Verdict};

/// iCloud Mail's server, as Apple publishes it.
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

/// How much of a file PM asks for at a time. Smaller in the tests, whose files are small.
const PIECE: usize = if cfg!(test) { 1024 } else { 4 * 1024 * 1024 };

/// Why mail couldn't be read. Fixed words, at most with a code of PM's own: nothing a server said is in them.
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
    /// There is no Gmail behind the Google account. Asking again won't change that.
    NoMailbox,
    /// Gmail gave an answer PM can't use.
    Odd(Odd),
}

pub const DIDNT_UNDERSTAND: MailError =
    MailError::Failed("The mail server answered in a way PM didn't understand.");

/// A file of a mail that PM doesn't fetch.
pub const TOO_LARGE: MailError =
    MailError::Failed("This file is too large for PM. Open it in your mail provider's own app.");

/// The folder a mail was to go to went away.
pub const NO_FOLDER: MailError =
    MailError::Failed("That folder isn't in the mailbox any more, so nothing was moved to it.");

impl MailError {
    pub fn words(self) -> Cow<'static, str> {
        let words = match self {
            MailError::SignedOut => "The sign-in was refused.",
            MailError::Offline => {
                "PM couldn't reach the mail server. Check your internet connection."
            }
            MailError::Busy => "The mail server is busy. PM tries again in a while.",
            MailError::Gone => "This mail isn't in the mailbox any more.",
            MailError::StoreChanged => "The vault changed while PM was reading.",
            MailError::Failed(words) => words,
            MailError::NoMailbox => {
                "This Google account has no Gmail mailbox, or Gmail is switched off for it. PM has \
                 stopped asking. Check now asks again."
            }
            MailError::Odd(odd) => return odd.words(),
        };
        words.into()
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
    /// The same for a password with letters outside ASCII, which can't stand in the line: its `size` bytes
    /// follow once the server says so.
    LoginThen {
        name: &'a str,
        size: usize,
    },
    /// What the server can do.
    Capability,
    Folders,
    /// With what each is for, from a server that says it only when asked (RFC 6154).
    FoldersAndUses,
    Status {
        folder: &'a str,
    },
    /// Open a folder read-only.
    Examine {
        folder: &'a str,
    },
    Search(Which),
    /// Which of these are still in the open folder.
    Present {
        uids: &'a [u32],
    },
    /// Open a folder to move mail out of it.
    Select {
        folder: &'a str,
    },
    /// Put messages of the open folder in another one. The server does it as one step, so a message is
    /// always in one of the two.
    Move {
        uids: &'a [u32],
        to: &'a str,
    },
    /// Mark messages of the open folder read, or (`false`) unread.
    MarkSeen {
        uids: &'a [u32],
        seen: bool,
    },
    MakeFolder {
        folder: &'a str,
    },
    /// Put a folder on the list other mail programs show. Many show no other.
    ShowFolder {
        folder: &'a str,
    },
    /// Who, what and when, and what a message is made of: never its text.
    Heads {
        uids: &'a [u32],
    },
    /// A piece of one part of each message.
    Texts {
        uids: &'a [u32],
        part: &'a str,
        /// Where in it to begin, and how much.
        from: usize,
        most: usize,
    },
    /// Where answers to a message go, and the conversation before it.
    Answering {
        uids: &'a [u32],
    },
    /// Which messages of the open folder have this id of their own.
    Called {
        id: &'a str,
    },
    /// Put a message in a folder, marked read: `size` bytes, which follow once the server says so.
    Keep {
        folder: &'a str,
        size: usize,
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
            Command::LoginThen { name, size } => {
                format!("LOGIN {} {{{size}}}", quoted(name)?.as_str())
            }
            Command::Capability => "CAPABILITY".to_string(),
            Command::Folders => "LIST \"\" \"*\"".to_string(),
            Command::FoldersAndUses => "LIST \"\" \"*\" RETURN (SPECIAL-USE)".to_string(),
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
            Command::Present { uids } => format!("UID SEARCH UID {}", set_of(uids)),
            Command::Select { folder } => format!("SELECT {}", quoted(folder)?.as_str()),
            Command::Move { uids, to } => {
                format!("UID MOVE {} {}", set_of(uids), quoted(to)?.as_str())
            }
            Command::MarkSeen { uids, seen } => format!(
                "UID STORE {} {}FLAGS.SILENT (\\Seen)",
                set_of(uids),
                if *seen { '+' } else { '-' }
            ),
            Command::MakeFolder { folder } => format!("CREATE {}", quoted(folder)?.as_str()),
            Command::ShowFolder { folder } => format!("SUBSCRIBE {}", quoted(folder)?.as_str()),
            Command::Heads { uids } => format!(
                "UID FETCH {} (UID FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE \
                 BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID LIST-ID LIST-UNSUBSCRIBE \
                 REFERENCES IN-REPLY-TO)])",
                set_of(uids)
            ),
            Command::Texts {
                uids,
                part,
                from,
                most,
            } => {
                if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
                    return Err(DIDNT_UNDERSTAND);
                }
                format!(
                    "UID FETCH {} (UID BODY.PEEK[{part}]<{from}.{most}>)",
                    set_of(uids)
                )
            }
            Command::Answering { uids } => format!(
                "UID FETCH {} (UID BODY.PEEK[HEADER.FIELDS (REPLY-TO REFERENCES IN-REPLY-TO)])",
                set_of(uids)
            ),
            Command::Called { id } => {
                format!(
                    "UID SEARCH HEADER MESSAGE-ID {}",
                    quoted(&format!("<{id}>"))?.as_str()
                )
            }
            Command::Keep { folder, size } => {
                format!("APPEND {} (\\Seen) {{{size}}}", quoted(folder)?.as_str())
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

impl Listed {
    pub fn is_marked(&self, mark: &str) -> bool {
        self.marks.iter().any(|m| m.eq_ignore_ascii_case(mark))
    }
}

/// The most messages one move takes, so that what the server says of it stays a short answer.
pub const MOVE_AT_ONCE: usize = 200;

/// What moved messages are called where they are now (RFC 4315, `COPYUID`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Moved {
    /// Which life of the folder the new numbers belong to.
    pub validity: u64,
    /// Each old number with its new one.
    pub uids: Vec<(u32, u32)>,
}

impl Moved {
    fn from_code(code: &[Value]) -> Option<Moved> {
        let [word, validity, from, to] = code else {
            return None;
        };
        if !word.is("COPYUID") {
            return None;
        }
        let (from, to) = (listed_in(&from.text()?)?, listed_in(&to.text()?)?);
        (from.len() == to.len()).then(|| Moved {
            validity: validity.number().unwrap_or(0),
            uids: from.into_iter().zip(to).collect(),
        })
    }
}

/// The numbers of a set (`4:6,12`), in its order. `None` for what isn't one, or is longer than any PM
/// asked for.
fn listed_in(set: &str) -> Option<Vec<u32>> {
    let mut out = Vec::new();
    for run in set.split(',') {
        let (a, b) = run.split_once(':').unwrap_or((run, run));
        let (a, b): (u32, u32) = (a.parse().ok()?, b.parse().ok()?);
        let (low, high) = (a.min(b), a.max(b));
        if (high - low) as usize >= MOVE_AT_ONCE - out.len() {
            return None;
        }
        out.extend(low..=high);
    }
    Some(out)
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
    /// What the server says it can do, once it was asked.
    can: Vec<String>,
}

/// A conversation over the network.
pub type Line = Client<TlsStream<TcpStream>>;

/// Why there is no safe line to a server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unreached {
    /// Nobody knows the name, or there is no network to ask on.
    NoName,
    NoAnswer,
    /// It answers, and not in a way that is encrypted from the first byte.
    NotSafe,
    /// Its certificate isn't a good one for that name: something may stand in between.
    NotItself,
}

impl From<Unreached> for MailError {
    fn from(e: Unreached) -> Self {
        match e {
            Unreached::NoName | Unreached::NoAnswer => MailError::Offline,
            Unreached::NotSafe | Unreached::NotItself => MailError::Failed(
                "PM couldn't confirm that it was talking to iCloud Mail, so it stopped.",
            ),
        }
    }
}

/// Open a conversation with iCloud Mail over TLS, up to its greeting.
pub async fn connect() -> Answer<Line> {
    Client::greeted(reach(HOST, PORT).await?).await
}

/// A safe line to a server, on which nothing has been said yet.
pub(super) async fn reach(
    host: &str,
    port: u16,
) -> std::result::Result<TlsStream<TcpStream>, Unreached> {
    with_tls(dial(host, port).await?, host).await
}

/// A line to a server as it comes, for whoever puts TLS on it next.
pub(super) async fn dial(host: &str, port: u16) -> std::result::Result<TcpStream, Unreached> {
    let open = async {
        let found = tokio::net::lookup_host((host, port)).await;
        let places: Vec<_> = found.map_err(|_| Unreached::NoName)?.collect();
        let tcp = TcpStream::connect(places.as_slice()).await;
        tcp.map_err(|_| Unreached::NoAnswer)
    };
    tokio::time::timeout(CONNECT_WAIT, open)
        .await
        .map_err(|_| Unreached::NoAnswer)?
}

/// `line` with TLS on it, once the other end has shown that it is `host`.
pub(super) async fn with_tls<S: Wire>(
    line: S,
    host: &str,
) -> std::result::Result<TlsStream<S>, Unreached> {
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
        Some((config, ServerName::try_from(host.to_owned()).ok()?))
    };
    let (config, name) = setup().ok_or(Unreached::NotSafe)?;
    let connector = tokio_rustls::TlsConnector::from(std::sync::Arc::new(config));
    tokio::time::timeout(CONNECT_WAIT, connector.connect(name, line))
        .await
        .map_err(|_| Unreached::NoAnswer)?
        .map_err(|e| {
            use rustls::Error as Tls;
            match e.get_ref().and_then(|e| e.downcast_ref::<Tls>()) {
                Some(Tls::InvalidCertificate(_) | Tls::NoCertificatesPresented) => {
                    Unreached::NotItself
                }
                // It speaks, and not TLS as PM needs it.
                Some(_) => Unreached::NotSafe,
                None => Unreached::NoAnswer,
            }
        })
}

impl<S: Wire> Client<S> {
    /// Take a connection whose server is about to say hello.
    pub async fn greeted(stream: S) -> Answer<Self> {
        let mut client = Client {
            stream: BufReader::new(stream),
            sent: 0,
            can: Vec::new(),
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

    /// Ask the server what it can do, and say whether that is to be read from.
    pub async fn reads_mail(&mut self) -> Answer<bool> {
        let answers = self.run(&Command::Capability).await?;
        self.can = answers
            .iter()
            .filter_map(|a| match a {
                Said::Data(values) => values.split_first().filter(|(w, _)| w.is("CAPABILITY")),
                Said::Status(_) => None,
            })
            .flat_map(|(_, can)| can.iter().filter_map(Value::text))
            .map(|word| word.to_ascii_uppercase())
            .collect();
        Ok(self.can("IMAP4REV1") || self.can("IMAP4REV2"))
    }

    fn can(&self, word: &str) -> bool {
        self.can.iter().any(|w| w == word)
    }

    /// Whether it can move a mail in one step. It was asked what it can do.
    pub fn moves_mail(&self) -> bool {
        self.can("MOVE") || self.can("IMAP4REV2")
    }

    /// Whether the server lets anybody in with a name and a password. It was asked what it can do.
    pub fn takes_passwords(&self) -> bool {
        !self.can("LOGINDISABLED")
    }

    /// Sign in. A refusal is [`MailError::SignedOut`] unless the server says it is only busy.
    pub async fn login(&mut self, name: &str, password: &Secret) -> Answer<()> {
        let secret = password.expose();
        let said = if secret.is_ascii() {
            self.run(&Command::Login { name, password }).await
        } else {
            let size = secret.len();
            self.say(&Command::LoginThen { name, size }, secret.as_bytes())
                .await
        };
        match said {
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
        let uses = self.can("SPECIAL-USE") && self.can("LIST-EXTENDED");
        let ask = if uses {
            Command::FoldersAndUses
        } else {
            Command::Folders
        };
        let answers = self.run(&ask).await?;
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
        self.open(&Command::Examine { folder }).await
    }

    /// [`Client::examine`], to move mail out of the folder.
    pub async fn select(&mut self, folder: &str) -> Answer<u64> {
        self.open(&Command::Select { folder }).await
    }

    async fn open(&mut self, command: &Command<'_>) -> Answer<u64> {
        let answers = self.run(command).await.map_err(Refusal::of_a_folder)?;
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
        let found = self.numbers(&Command::Search(which)).await?;
        match which {
            // No list at all is no answer: read as "nothing there", it would empty the folder in PM.
            Which::All => found.ok_or(DIDNT_UNDERSTAND),
            // Some servers say nothing where no mail is starred or answered.
            _ => Ok(found.unwrap_or_default()),
        }
    }

    /// Which of `uids` are still in the open folder.
    pub async fn present(&mut self, uids: &[u32]) -> Answer<Vec<u32>> {
        let mut found = self
            .numbers(&Command::Present { uids })
            .await?
            .unwrap_or_default();
        found.retain(|uid| uids.contains(uid));
        Ok(found)
    }

    async fn numbers(&mut self, command: &Command<'_>) -> Answer<Option<Vec<u32>>> {
        let answers = self.run(command).await?;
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
        Ok(found)
    }

    /// Move messages of the selected folder to another, and say what they are called there: the life of
    /// that folder, and each old number with its new one. `None` when the server doesn't say.
    pub async fn move_to(&mut self, uids: &[u32], to: &str) -> Answer<Option<Moved>> {
        let answers =
            self.run(&Command::Move { uids, to })
                .await
                .map_err(|refusal| match refusal {
                    Refusal::Said(_, Some(code))
                        if code == "TRYCREATE" || code == "NONEXISTENT" =>
                    {
                        NO_FOLDER
                    }
                    Refusal::Said(_, Some(code)) if code == "OVERQUOTA" => MailError::Failed(
                        "Your mailbox is full, so the mail server didn't move the mail.",
                    ),
                    Refusal::Said(..) => MailError::Failed("The mail server didn't move the mail."),
                    other => other.into(),
                })?;
        Ok(answers.iter().find_map(|a| match a {
            Said::Status(code) => Moved::from_code(code),
            Said::Data(_) => None,
        }))
    }

    pub async fn mark_seen(&mut self, uids: &[u32], seen: bool) -> Answer<()> {
        self.run(&Command::MarkSeen { uids, seen }).await?;
        Ok(())
    }

    pub async fn make_folder(&mut self, folder: &str) -> Answer<()> {
        match self.run(&Command::MakeFolder { folder }).await {
            Ok(_) => Ok(()),
            // Made on a phone a moment ago: it is there, which is what was asked for.
            Err(Refusal::Said(_, Some(code))) if code == "ALREADYEXISTS" => Ok(()),
            Err(Refusal::Said(..)) => {
                Err(MailError::Failed("The mail server didn't make the folder."))
            }
            Err(other) => Err(other.into()),
        }
    }

    /// Have other mail programs show a folder PM made. One that isn't shown is there all the same.
    pub async fn show_folder(&mut self, folder: &str) -> Answer<()> {
        match self.run(&Command::ShowFolder { folder }).await {
            Err(Refusal::Failed(e)) => Err(e),
            _ => Ok(()),
        }
    }

    pub async fn heads(&mut self, uids: &[u32]) -> Answer<Vec<Fetched>> {
        self.fetch(&Command::Heads { uids }).await
    }

    pub async fn texts(&mut self, uids: &[u32], part: &str) -> Answer<Vec<Fetched>> {
        let most = TEXT_LIMIT;
        self.fetch(&Command::Texts {
            uids,
            part,
            from: 0,
            most,
        })
        .await
    }

    /// One part of one message, up to `most` bytes of it.
    pub async fn part(&mut self, uid: u32, part: &str, most: usize) -> Answer<Option<Vec<u8>>> {
        self.piece(uid, part, 0, most).await
    }

    /// All of one part, a piece at a time: a file may be larger than one answer. `most` is the most of it
    /// there may be.
    pub async fn whole(&mut self, uid: u32, part: &str, most: usize) -> Answer<Vec<u8>> {
        let mut all = Vec::new();
        loop {
            let piece = self.piece(uid, part, all.len(), PIECE).await?;
            let piece = piece.unwrap_or_default();
            let last = piece.len() < PIECE;
            all.extend(piece);
            if all.len() > most {
                return Err(TOO_LARGE);
            }
            if last {
                return Ok(all);
            }
        }
    }

    async fn piece(
        &mut self,
        uid: u32,
        part: &str,
        from: usize,
        most: usize,
    ) -> Answer<Option<Vec<u8>>> {
        let answers = self
            .fetch(&Command::Texts {
                uids: &[uid],
                part,
                from,
                most,
            })
            .await?;
        Ok(answers
            .iter()
            .find(|f| f.uid() == Some(uid))
            .and_then(|f| f.section().and_then(Value::bytes))
            .map(<[u8]>::to_vec))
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

    /// What an answer to a message of the open folder needs of it.
    pub async fn answering(&mut self, uid: u32) -> Answer<Option<Answering>> {
        Ok(self.all_answering(&[uid]).await?.remove(&uid))
    }

    /// The same for several. One the server says nothing of is left out.
    pub async fn all_answering(&mut self, uids: &[u32]) -> Answer<HashMap<u32, Answering>> {
        let answers = self.fetch(&Command::Answering { uids }).await?;
        Ok(answers
            .iter()
            .filter_map(|f| {
                let bytes = f.section().and_then(Value::bytes)?;
                Some((f.uid()?, text::answering(bytes)))
            })
            .collect())
    }

    /// Put a copy of a mail that went out in `folder`, unless the server did that itself.
    pub async fn keep_sent(&mut self, folder: &str, id: &str, mail: &str) -> Answer<()> {
        self.examine(folder).await?;
        let there = self.numbers(&Command::Called { id }).await?;
        if there.is_some_and(|found| !found.is_empty()) {
            return Ok(());
        }
        let size = mail.len();
        self.say(&Command::Keep { folder, size }, mail.as_bytes())
            .await?;
        Ok(())
    }

    /// Say goodbye. Best effort: everything PM read is already saved.
    pub async fn logout(mut self) {
        let _ = tokio::time::timeout(Duration::from_secs(5), self.run(&Command::Logout)).await;
    }

    async fn run(&mut self, command: &Command<'_>) -> std::result::Result<Vec<Said>, Refusal> {
        self.say(command, &[]).await
    }

    /// Say a command, and `then` what follows it once the server asks for that.
    async fn say(
        &mut self,
        command: &Command<'_>,
        mut then: &[u8],
    ) -> std::result::Result<Vec<Said>, Refusal> {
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
                        said.push(Said::Status(code));
                        Ok(said)
                    } else {
                        let code = code.first().and_then(Value::text);
                        Err(Refusal::Said(verdict, code.map(|c| c.to_ascii_uppercase())))
                    }
                }
                Response::Status {
                    verdict: Verdict::Bye,
                    ..
                } if !matches!(command, Command::Logout) => return Err(MailError::Busy.into()),
                Response::Status { code, .. } => said.push(Said::Status(code)),
                Response::Data(values) => said.push(Said::Data(values)),
                Response::More if !then.is_empty() => {
                    put(self.stream.get_mut(), then).await?;
                    put(self.stream.get_mut(), b"\r\n").await?;
                    then = &[];
                }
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

/// Send bytes on their way, however many: a slow line gets the time it needs as long as they move.
pub(super) async fn put<S: AsyncWrite + Unpin>(stream: &mut S, bytes: &[u8]) -> Answer<()> {
    for piece in bytes.chunks(64 * 1024) {
        wait(async {
            stream.write_all(piece).await?;
            stream.flush().await
        })
        .await?;
    }
    Ok(())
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

    /// The words of every command that only reads, with the password PM would send.
    fn lines() -> Vec<String> {
        let password = Secret::from("abcd-efgh-ijkl-mnop");
        let uids = [9, 4, 5, 6, 12];
        [
            Command::Login {
                name: "mia",
                password: &password,
            },
            Command::LoginThen {
                name: "mia",
                size: 9,
            },
            Command::Capability,
            Command::Folders,
            Command::FoldersAndUses,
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
                from: 0,
                most: TEXT_LIMIT,
            },
            Command::Present { uids: &uids },
            Command::Answering { uids: &uids },
            Command::Called {
                id: "9@example.org",
            },
            Command::Logout,
        ]
        .iter()
        .map(|c| {
            // A new command has to be added above, and so be read by the test below.
            match c {
                Command::Login { .. }
                | Command::LoginThen { .. }
                | Command::Capability
                | Command::Folders
                | Command::FoldersAndUses
                | Command::Status { .. }
                | Command::Examine { .. }
                | Command::Search(_)
                | Command::Present { .. }
                | Command::Heads { .. }
                | Command::Texts { .. }
                | Command::Answering { .. }
                | Command::Called { .. }
                | Command::Logout => {}
                Command::Select { .. }
                | Command::Move { .. }
                | Command::MarkSeen { .. }
                | Command::MakeFolder { .. }
                | Command::ShowFolder { .. }
                | Command::Keep { .. } => panic!("not a command that reads"),
            }
            c.line().map(|l| l.to_string()).unwrap()
        })
        .collect()
    }

    /// The commands that change a mailbox, word for word: a move, the read mark, a new folder and that it is
    /// shown, and a copy of what the person sent. Nothing PM can say deletes, empties, copies or renames.
    #[test]
    fn five_commands_change_a_mailbox_and_none_can_lose_a_mail() {
        let uids = [9, 4, 5];
        let line = |c: Command<'_>| c.line().unwrap().to_string();
        assert_eq!(
            line(Command::Select { folder: "INBOX" }),
            "SELECT \"INBOX\""
        );
        let to = "Work \"A\"";
        assert_eq!(
            line(Command::Move { uids: &uids, to }),
            r#"UID MOVE 4:5,9 "Work \"A\"""#
        );
        let mark = |seen| line(Command::MarkSeen { uids: &uids, seen });
        assert_eq!(mark(true), "UID STORE 4:5,9 +FLAGS.SILENT (\\Seen)");
        assert_eq!(mark(false), "UID STORE 4:5,9 -FLAGS.SILENT (\\Seen)");
        assert_eq!(
            line(Command::MakeFolder { folder: "Trips" }),
            "CREATE \"Trips\""
        );
        assert_eq!(
            line(Command::ShowFolder { folder: "Trips" }),
            "SUBSCRIBE \"Trips\""
        );
        let folder = "Sent Messages";
        assert_eq!(
            line(Command::Keep { folder, size: 7 }),
            "APPEND \"Sent Messages\" (\\Seen) {7}"
        );
        let source = crate::mail::sources()
            .into_iter()
            .find(|(name, _)| *name == "imap/mod.rs")
            .unwrap()
            .1;
        for never in ["Deleted", "EXPUNGE", "\"DELETE", "\"RENAME", "UID COPY"] {
            assert!(!source.contains(never), "{never}");
        }
    }

    /// What changes a mailbox is said in one file, which does it on the person's press.
    #[test]
    fn only_filing_says_what_changes_a_mailbox() {
        for (name, source) in crate::mail::sources() {
            let calls = [
                ".select(",
                ".move_to(",
                ".mark_seen(",
                ".make_folder(",
                ".show_folder(",
            ];
            for call in calls {
                assert!(
                    !source.contains(call) || name == "filing.rs",
                    "{name} calls {call}"
                );
            }
            // The copy of what was sent is `send.rs`'s.
            assert!(
                !source.contains(".keep_sent(") || name == "send.rs",
                "{name}"
            );
        }
    }

    #[test]
    fn a_server_says_what_moved_mail_is_called_now() {
        let code = |line: &str| match parse::response(line.as_bytes()) {
            Some(Response::Status { code, .. } | Response::Done { code, .. }) => {
                Moved::from_code(&code)
            }
            _ => None,
        };
        let moved = Moved {
            validity: 7,
            uids: vec![(4, 20), (5, 21), (9, 30)],
        };
        for says in ["*", "pm3"] {
            let line = format!("{says} OK [COPYUID 7 4:5,9 20:21,30] Done\r\n");
            assert_eq!(code(&line).as_ref(), Some(&moved));
        }
        // Not as many new as old, no numbers, or far more than PM asked for.
        for bad in [
            "7 4:5 20",
            "7 4:x 20:21",
            "7 1:4294967295 1:4294967295",
            "7",
        ] {
            assert_eq!(code(&format!("* OK [COPYUID {bad}] Done\r\n")), None);
        }
    }

    /// Reading changes nothing: no word that does is in any command the sync says, and every read of a
    /// message is a peek, which leaves it unread.
    #[test]
    fn no_command_that_reads_can_change_a_mailbox() {
        for line in lines() {
            // The name of a header, which PM only reads.
            let upper = line.to_ascii_uppercase().replace("LIST-UNSUBSCRIBE", "");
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
            lines()[12],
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
            assert!(Command::Texts {
                uids: &[1],
                part,
                from: 0,
                most: 9
            }
            .line()
            .is_err());
        }
    }

    #[test]
    fn mail_has_one_way_to_a_network_and_apples_password_one_server() {
        assert_eq!((HOST, PORT), ("imap.mail.me.com", 993));
        // One way in all of mail but for sending's (`smtp.rs`). Apple's password goes with `connect`, which
        // names one host, and only `server.rs`, which has no hand on that password, says another.
        for (name, source) in crate::mail::sources() {
            let calls = source.matches("reach(").count();
            let may = match name {
                // Its definition, and `connect`.
                "imap/mod.rs" => 2,
                "server.rs" => 2,
                _ => 0,
            };
            assert_eq!(calls, may, "{name}");
            assert!(name != "server.rs" || !source.contains("icloud_accounts"));
        }
        for (name, source) in crate::mail::sources() {
            let opens = source.matches("TcpStream::connect(").count();
            assert_eq!(opens, usize::from(name == "imap/mod.rs"), "{name}");
            // Its definition and `reach`; and sending, which puts TLS on it before a name or a password.
            let dials = match name {
                "imap/mod.rs" => 2,
                "smtp.rs" => 1,
                _ => 0,
            };
            assert_eq!(source.matches("dial(").count(), dials, "{name}");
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
