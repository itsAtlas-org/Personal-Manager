// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The open mail connections: signs in to Gmail or iCloud Mail, waits in the inbox (IMAP `IDLE`) and says
//! when a mail arrives. One for each account that wants it, all in Android's standing service, which has
//! a process of its own and none of PM's store ([`run`]).
//!
//! It only reads. The inbox is opened with `EXAMINE`, which the server holds read-only, and a mail's
//! sender and subject are read with `BODY.PEEK`, which leaves it unread. A password or a pass is written
//! once, into a buffer that is wiped, and always over TLS with the certificate checked. Nothing the server
//! says goes into an error.

use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use tokio::time::timeout;
use zeroize::Zeroizing;

const PORT: u16 = 993;

const CONNECT_WAIT: Duration = Duration::from_secs(20);
const ANSWER_WAIT: Duration = Duration::from_secs(30);
/// How long to wait before each new try once a connection is lost. A knock (the phone has a network
/// again, or its alarm went off) ends the wait early.
const AGAIN: [u64; 5] = [2, 10, 30, 120, 600];
/// Mail servers may end an `IDLE` after 30 minutes. The phone's alarm knocks before that; this is the
/// belt, for a phone that is awake.
const STAY: Duration = Duration::from_secs(25 * 60);
/// The longest line, and the largest piece in a line, that is read.
const MAX_LINE: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// Signed in and waiting.
    Listening,
    /// The connection answered a knock.
    Alive,
    Mail(Mail),
    /// Nothing more to do until the next event: the phone may sleep.
    Rest,
    /// The connection went away. PM tries again.
    Lost(&'static str),
    /// PM stops: trying again wouldn't help.
    Stopped(&'static str),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Mail {
    pub from: String,
    pub subject: String,
    /// Gmail's own number for it, written as PM's store has it.
    pub id: Option<String>,
    /// When the mail server took it in, in seconds since 1970.
    pub arrived: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Knock {
    /// Check that the connection is still there, or try again now.
    Now,
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Fault {
    Lost(&'static str),
    Final(&'static str),
    Stop,
}

const GONE: Fault = Fault::Lost("the connection ended");

type Answer<T> = Result<T, Fault>;

/// Whose servers they are.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Gmail,
    Icloud,
}

impl Kind {
    fn host(self) -> &'static str {
        match self {
            Kind::Gmail => "imap.gmail.com",
            Kind::Icloud => "imap.mail.me.com",
        }
    }

    /// Why a sign-in was refused, with what helps.
    fn refused(self) -> &'static str {
        match self {
            Kind::Gmail => "Google didn't accept the sign-in. Connect the account again",
            Kind::Icloud => "iCloud didn't accept the address or the app-specific password",
        }
    }
}

/// What a connection signs in with.
pub enum Pass {
    Password(Zeroizing<String>),
    /// Good for an hour, and asked for again at each connection.
    Bearer(Zeroizing<String>),
}

pub struct Account {
    pub kind: Kind,
    pub name: String,
}

impl Account {
    async fn pass(&self) -> Answer<Pass> {
        use crate::error::Error;
        use crate::{google, secrets};
        let key = |prefix: &str| format!("{prefix}{}", self.name);
        match self.kind {
            Kind::Gmail => google::valid_access_token(&key(secrets::GOOGLE_TOKEN_MAIL_PREFIX))
                .await
                .map(|t| Pass::Bearer(Zeroizing::new(t.expose().to_owned())))
                .map_err(|e| match e {
                    Error::Reauth(_) => Fault::Final(self.kind.refused()),
                    _ => OFFLINE,
                }),
            Kind::Icloud => {
                secrets::get_icloud_secret_for(&key(secrets::ICLOUD_APP_PASSWORD_PREFIX))
                    .ok()
                    .flatten()
                    .map(|p| Pass::Password(Zeroizing::new(p.expose().to_owned())))
                    .ok_or(Fault::Final("no password is saved for this account"))
            }
        }
    }
}

const OFFLINE: Fault = Fault::Lost("no network, or the mail server can't be reached");

/// Ways to the connections that are open now.
static KNOCKS: Mutex<Vec<UnboundedSender<Knock>>> = Mutex::new(Vec::new());

fn tell(knock: Knock) {
    let to = KNOCKS.lock().unwrap_or_else(|e| e.into_inner());
    for one in to.iter() {
        let _ = one.send(knock);
    }
}

/// Ask every connection whether it is still there, or to try again now.
pub fn knock() {
    tell(Knock::Now);
}

pub fn stop() {
    tell(Knock::Stop);
}

/// An account in the list the app writes for the service.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Watched {
    pub kind: Kind,
    pub account: String,
}

/// What the service is told, as JSON.
#[derive(Serialize)]
struct Told<'a> {
    account: &'a str,
    kind: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    from: &'a str,
    /// A mail's subject, or why a connection went away.
    #[serde(skip_serializing_if = "str::is_empty")]
    text: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'a str>,
}

/// Hold a connection open for each account in `list` (JSON, of [`Watched`]) until all are over, on this
/// thread.
pub fn run(list: &str, say: &mut dyn FnMut(String)) {
    let accounts: Vec<Watched> = serde_json::from_str(list).unwrap_or_default();
    let Ok(clock) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return;
    };
    let mut knocks = Vec::new();
    let mut hear = Vec::new();
    for _ in &accounts {
        let (to, from) = unbounded_channel();
        knocks.push(to);
        hear.push(from);
    }
    *KNOCKS.lock().unwrap_or_else(|e| e.into_inner()) = knocks;
    let say = std::cell::RefCell::new(say);
    // The phone may sleep once every connection has nothing to do.
    let busy = std::cell::RefCell::new(vec![true; accounts.len()]);
    let all = accounts.iter().zip(hear).enumerate().map(|(i, (a, hear))| {
        let (say, busy) = (&say, &busy);
        async move {
            let account = Account {
                kind: a.kind,
                name: a.account.clone(),
            };
            let mut told = |event: Event| {
                let rests = matches!(event, Event::Rest | Event::Stopped(_));
                let line = line_for(&a.account, &event);
                let quiet = {
                    let mut busy = busy.borrow_mut();
                    busy[i] = !rests;
                    !busy.contains(&true)
                };
                let mut say = say.borrow_mut();
                if let Some(line) = line {
                    say(line);
                }
                if quiet {
                    say(r#"{"account":"","kind":"rest"}"#.into());
                }
            };
            watch(&account, hear, &mut told).await;
        }
    });
    clock.block_on(futures_util::future::join_all(all));
}

fn line_for(account: &str, event: &Event) -> Option<String> {
    let (kind, from, text, id) = match event {
        Event::Listening => ("listening", "", "", None),
        Event::Alive => ("alive", "", "", None),
        Event::Rest => return None,
        Event::Mail(m) => ("mail", m.from.as_str(), m.subject.as_str(), m.id.as_deref()),
        Event::Lost(why) => ("lost", "", *why, None),
        Event::Stopped(why) => ("stopped", "", *why, None),
    };
    serde_json::to_string(&Told {
        account,
        kind,
        from,
        text,
        id,
    })
    .ok()
}

/// Keep a connection open until told to stop, telling `say` what happens.
pub async fn watch(
    account: &Account,
    mut knocks: UnboundedReceiver<Knock>,
    say: &mut dyn FnMut(Event),
) {
    let mut tries = 0;
    // The number the next mail will have, kept over a lost connection so nothing that arrives in
    // between is missed.
    let mut place = None;
    loop {
        let ready = match account.pass().await {
            Ok(pass) => open(account.kind.host()).await.map(|line| (line, pass)),
            Err(fault) => Err(fault),
        };
        let ended = match ready {
            Ok((line, pass)) => {
                let mut heard = false;
                let ended = stay(
                    line,
                    (account, &pass),
                    &mut knocks,
                    &mut place,
                    &mut |event| {
                        heard |= matches!(event, Event::Listening);
                        say(event)
                    },
                )
                .await;
                if heard {
                    tries = 0;
                }
                ended
            }
            Err(fault) => fault,
        };
        match ended {
            Fault::Stop => return,
            Fault::Final(why) => return say(Event::Stopped(why)),
            Fault::Lost(why) => say(Event::Lost(why)),
        }
        say(Event::Rest);
        let wait = Duration::from_secs(AGAIN[tries.min(AGAIN.len() - 1)]);
        tries += 1;
        match timeout(wait, knocks.recv()).await {
            Ok(None | Some(Knock::Stop)) => return,
            Ok(Some(Knock::Now)) | Err(_) => {}
        }
    }
}

/// The same crypto as the rest of PM. It has no key exchange that a quantum computer couldn't break, and
/// rustls warns of that. A mail server decides its own side anyway; the link to the laptop is another
/// matter, and the plan has it.
#[allow(deprecated)]
fn provider() -> tokio_rustls::rustls::crypto::CryptoProvider {
    tokio_rustls::rustls::crypto::ring::default_provider()
}

async fn open(host: &str) -> Answer<impl AsyncRead + AsyncWrite + Unpin> {
    use tokio_rustls::rustls::{self, pki_types::ServerName};
    let offline = OFFLINE;
    let named = host.to_owned();
    let tcp = timeout(CONNECT_WAIT, tokio::net::TcpStream::connect((host, PORT)))
        .await
        .map_err(|_| offline)?
        .map_err(|_| offline)?;
    let setup = || {
        let roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        let config = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(provider()))
            .with_safe_default_protocol_versions()
            .ok()?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Some((config, ServerName::try_from(named).ok()?))
    };
    let (config, host) = setup().ok_or(Fault::Final("a safe connection couldn't be set up"))?;
    let tls = tokio_rustls::TlsConnector::from(std::sync::Arc::new(config));
    timeout(CONNECT_WAIT, tls.connect(host, tcp))
        .await
        .map_err(|_| offline)?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::InvalidData => {
                Fault::Lost("the server couldn't show that it is the right one")
            }
            _ => offline,
        })
}

/// One connection, from the greeting until it ends.
async fn stay<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    account: (&Account, &Pass),
    knocks: &mut UnboundedReceiver<Knock>,
    place: &mut Option<Place>,
    say: &mut dyn FnMut(Event),
) -> Fault {
    let mut line = Line {
        stream: BufReader::new(stream),
        sent: 0,
        half: Vec::new(),
    };
    match listen(&mut line, account, knocks, place, say).await {
        Ok(never) => match never {},
        Err(fault) => fault,
    }
}

enum Never {}

/// Where the inbox was: which life of it, and the number its next mail will have.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    life: u32,
    next: u32,
}

async fn listen<S: AsyncRead + AsyncWrite + Unpin>(
    line: &mut Line<S>,
    (account, pass): (&Account, &Pass),
    knocks: &mut UnboundedReceiver<Knock>,
    place: &mut Option<Place>,
    say: &mut dyn FnMut(Event),
) -> Answer<Never> {
    if !line.answer().await?.starts_with(b"* OK") {
        return Err(Fault::Lost("the mail server is busy"));
    }
    line.sign_in(account, pass).await?;
    let (_, able) = line.run("CAPABILITY").await?;
    if !able
        .iter()
        .any(|a| words(a).any(|w| w.eq_ignore_ascii_case("IDLE")))
    {
        return Err(Fault::Final(
            "this mailbox doesn't offer an open connection",
        ));
    }
    let (_, inbox) = line.run("EXAMINE INBOX").await?;
    let number = |name: &str| inbox.iter().find_map(|a| code(a, name));
    let now = Place {
        life: number("UIDVALIDITY").unwrap_or(0),
        next: number("UIDNEXT").ok_or(Fault::Final(
            "the mail server answered in a way PM didn't understand",
        ))?,
    };
    match place {
        Some(before) if before.life == now.life => {}
        _ => *place = Some(now),
    }
    let place = place.get_or_insert(now);
    say(Event::Listening);
    // What came while the connection was away.
    if place.next < now.next {
        line.fetch_new(account.kind, place, say).await?;
    }
    loop {
        line.send("IDLE").await?;
        if !line.answer().await?.starts_with(b"+") {
            return Err(GONE);
        }
        say(Event::Rest);
        let mut came = false;
        let mut knocked = false;
        tokio::select! {
            heard = line.hear_arrival() => { heard?; came = true; }
            knock = knocks.recv() => match knock {
                Some(Knock::Now) => knocked = true,
                Some(Knock::Stop) | None => {
                    // Said goodbye if it goes quickly; nothing is lost if not.
                    let _ = timeout(Duration::from_secs(2), line.leave()).await;
                    return Err(Fault::Stop);
                }
            },
            _ = tokio::time::sleep(STAY) => knocked = true,
        }
        came |= line.done().await?;
        if came {
            line.fetch_new(account.kind, place, say).await?;
        }
        if knocked {
            say(Event::Alive);
        }
    }
}

struct Line<S> {
    stream: BufReader<S>,
    sent: u32,
    /// What was read of a line that isn't whole yet, kept when waiting for it was interrupted.
    half: Vec<u8>,
}

impl<S: AsyncRead + AsyncWrite + Unpin> Line<S> {
    async fn write(&mut self, bytes: &[u8]) -> Answer<()> {
        let go = async {
            self.stream.write_all(bytes).await?;
            self.stream.flush().await
        };
        timeout(ANSWER_WAIT, go)
            .await
            .map_err(|_| GONE)?
            .map_err(|_| GONE)
    }

    async fn send(&mut self, command: &str) -> Answer<String> {
        self.sent += 1;
        let tag = format!("p{}", self.sent);
        let line = Zeroizing::new(format!("{tag} {command}\r\n"));
        self.write(line.as_bytes()).await?;
        Ok(tag)
    }

    /// The next whole answer, with the pieces of text it announces (`{120}`) in it. Safe to interrupt.
    async fn next(&mut self) -> Answer<Vec<u8>> {
        loop {
            match shape(&self.half) {
                Shape::Whole => return Ok(std::mem::take(&mut self.half)),
                Shape::Piece { until } if until > MAX_LINE => {
                    return Err(Fault::Lost("the mail server sent more than PM reads"))
                }
                Shape::Piece { until } => {
                    let mut some = [0u8; 4096];
                    let want = (until - self.half.len()).min(some.len());
                    let got = self
                        .stream
                        .read(&mut some[..want])
                        .await
                        .map_err(|_| GONE)?;
                    if got == 0 {
                        return Err(GONE);
                    }
                    self.half.extend_from_slice(&some[..got]);
                    continue;
                }
                Shape::Line => {}
            }
            loop {
                let seen = self.stream.fill_buf().await.map_err(|_| GONE)?;
                if seen.is_empty() {
                    return Err(GONE);
                }
                let end = seen.iter().position(|b| *b == b'\n').map(|i| i + 1);
                let take = end.unwrap_or(seen.len());
                self.half.extend_from_slice(&seen[..take]);
                self.stream.consume(take);
                if self.half.len() > MAX_LINE {
                    return Err(Fault::Lost("the mail server sent more than PM reads"));
                }
                if end.is_some() {
                    break;
                }
            }
        }
    }

    async fn answer(&mut self) -> Answer<Vec<u8>> {
        timeout(ANSWER_WAIT, self.next()).await.map_err(|_| GONE)?
    }

    /// The answers up to the one that ends command `tag`, and whether that one was a yes.
    async fn until(&mut self, tag: &str) -> Answer<(bool, Vec<Vec<u8>>)> {
        let mut said = Vec::new();
        let start = format!("{tag} ");
        loop {
            let answer = self.answer().await?;
            if answer.starts_with(start.as_bytes()) {
                let ok = answer[start.len()..].starts_with(b"OK");
                said.push(answer);
                return Ok((ok, said));
            }
            if answer.starts_with(b"* BYE") {
                return Err(GONE);
            }
            said.push(answer);
        }
    }

    /// [`Self::until`] for a sign-in. A refused XOAUTH2 is told as a question first, with the reason in
    /// it, and the server says no only after an empty line.
    async fn signed(&mut self, tag: &str) -> Answer<(bool, Vec<Vec<u8>>)> {
        let first = self.answer().await?;
        if first.starts_with(b"+") {
            self.write(b"\r\n").await?;
            return self.until(tag).await;
        }
        if first.starts_with(b"* BYE") {
            return Err(GONE);
        }
        let start = format!("{tag} ");
        if first.starts_with(start.as_bytes()) {
            let ok = first[start.len()..].starts_with(b"OK");
            return Ok((ok, vec![first]));
        }
        self.until(tag).await
    }

    async fn run(&mut self, command: &str) -> Answer<(bool, Vec<Vec<u8>>)> {
        let tag = self.send(command).await?;
        let (ok, said) = self.until(&tag).await?;
        if ok {
            Ok((ok, said))
        } else {
            Err(Fault::Lost("the mail server refused a request"))
        }
    }

    async fn sign_in(&mut self, account: &Account, pass: &Pass) -> Answer<()> {
        let bad = Fault::Final("the address or password has a character mail servers don't use");
        let command = match pass {
            Pass::Password(password) => {
                let (name, password) = (
                    quoted(&account.name).ok_or(bad)?,
                    quoted(password).ok_or(bad)?,
                );
                let mut c = Zeroizing::new(String::with_capacity(8 + name.len() + password.len()));
                for part in ["LOGIN ", name.as_str(), " ", password.as_str()] {
                    c.push_str(part);
                }
                c
            }
            // Google's way to sign in without a password (XOAUTH2).
            Pass::Bearer(token) => {
                let open = Zeroizing::new(format!(
                    "user={}\x01auth=Bearer {}\x01\x01",
                    account.name,
                    token.as_str()
                ));
                let coded =
                    Zeroizing::new(base64::engine::general_purpose::STANDARD.encode(&*open));
                Zeroizing::new(format!("AUTHENTICATE XOAUTH2 {}", coded.as_str()))
            }
        };
        let tag = self.send(&command).await?;
        let (ok, said) = self.signed(&tag).await?;
        if ok {
            return Ok(());
        }
        let busy = [
            "UNAVAILABLE",
            "INUSE",
            "LIMIT",
            "SERVERBUG",
            "CONTACTADMIN",
            "ALERT",
        ];
        let last = said
            .last()
            .map(|a| String::from_utf8_lossy(a).to_uppercase())
            .unwrap_or_default();
        Err(if busy.iter().any(|b| last.contains(&format!("[{b}"))) {
            Fault::Lost("the mail server is busy")
        } else {
            Fault::Final(account.kind.refused())
        })
    }

    /// Wait, as long as it takes, until the server says that the inbox has a new mail.
    async fn hear_arrival(&mut self) -> Answer<()> {
        loop {
            let said = self.next().await?;
            if said.starts_with(b"* BYE") {
                return Err(GONE);
            }
            if is_exists(&said) {
                return Ok(());
            }
        }
    }

    /// End the wait. Whether a mail came in the meantime.
    async fn done(&mut self) -> Answer<bool> {
        self.write(b"DONE\r\n").await?;
        let tag = format!("p{}", self.sent);
        let (_, said) = self.until(&tag).await?;
        Ok(said.iter().any(|a| is_exists(a)))
    }

    async fn leave(&mut self) -> Answer<()> {
        self.done().await?;
        self.send("LOGOUT").await?;
        Ok(())
    }

    /// Read who and what of every mail from `place` on, and move `place` past them.
    async fn fetch_new(
        &mut self,
        kind: Kind,
        place: &mut Place,
        say: &mut dyn FnMut(Event),
    ) -> Answer<()> {
        let number = match kind {
            Kind::Gmail => "X-GM-MSGID ",
            Kind::Icloud => "",
        };
        let (_, said) = self
            .run(&format!(
                "UID FETCH {}:* (UID {number}INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT)])",
                place.next
            ))
            .await?;
        let first = place.next;
        for answer in &said {
            // `n:*` also answers with the last mail there is, when none is new.
            if let Some((uid, mail)) = fetched(answer).filter(|(uid, _)| *uid >= first) {
                place.next = place.next.max(uid.saturating_add(1));
                say(Event::Mail(mail));
            }
        }
        Ok(())
    }
}

/// What an answer that is being read still needs.
#[derive(Debug, PartialEq, Eq)]
enum Shape {
    Whole,
    /// Everything up to its next line end.
    Line,
    /// The rest of a piece of text that a line announced (`{120}`), up to this many bytes in all.
    Piece {
        until: usize,
    },
}

fn shape(read: &[u8]) -> Shape {
    let mut at = 0;
    loop {
        let Some(end) = read[at..].windows(2).position(|w| w == b"\r\n") else {
            return Shape::Line;
        };
        let end = at + end;
        let Some(size) = announced(&read[at..end]) else {
            return Shape::Whole;
        };
        let until = (end + 2).saturating_add(size);
        if until > read.len() {
            return Shape::Piece { until };
        }
        at = until;
    }
}

/// How long the piece of text is that this line's end announces.
fn announced(line: &[u8]) -> Option<usize> {
    let line = line.strip_suffix(b"}")?;
    let open = line.iter().rposition(|b| *b == b'{')?;
    std::str::from_utf8(&line[open + 1..]).ok()?.parse().ok()
}

fn words(answer: &[u8]) -> impl Iterator<Item = &str> {
    std::str::from_utf8(answer)
        .unwrap_or("")
        .split(|c: char| c.is_whitespace() || matches!(c, '[' | ']' | '(' | ')'))
        .filter(|w| !w.is_empty())
}

/// `* 23 EXISTS`: how many mails the inbox has now. The server says so when one arrives.
fn is_exists(answer: &[u8]) -> bool {
    let mut w = words(answer);
    w.next() == Some("*")
        && w.next().is_some_and(|n| n.parse::<u32>().is_ok())
        && w.next().is_some_and(|e| e.eq_ignore_ascii_case("EXISTS"))
}

/// The number behind `name` in an answer's code: `* OK [UIDNEXT 4392]`.
fn code(answer: &[u8], name: &str) -> Option<u32> {
    let mut w = words(answer);
    w.find(|x| x.eq_ignore_ascii_case(name))?;
    w.next()?.parse().ok()
}

fn quoted(text: &str) -> Option<Zeroizing<String>> {
    if !text.bytes().all(|b| (0x20..0x7f).contains(&b)) {
        return None;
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
    Some(out)
}

fn fetched(answer: &[u8]) -> Option<(u32, Mail)> {
    let first = answer.windows(2).position(|w| w == b"\r\n")?;
    let head = std::str::from_utf8(&answer[..first]).ok()?;
    if !head.starts_with("* ") || !head.to_ascii_uppercase().contains(" FETCH (") {
        return None;
    }
    // The server may put the number and the time before the text or after it.
    let (from, size) = piece_in(answer)?;
    let (text, tail) = (answer.get(from..from + size)?, answer.get(from + size..)?);
    let around = format!("{head} {}", String::from_utf8_lossy(tail));
    let uid = after(&around, "UID ")?
        .split([' ', ')'])
        .next()?
        .trim()
        .parse()
        .ok()?;
    // Gmail writes its number in tens here and in sixteens everywhere else.
    let id = after(&around, "X-GM-MSGID ")
        .and_then(|t| t.split([' ', ')']).next()?.trim().parse::<u64>().ok())
        .map(|n| format!("{n:x}"));
    let arrived = after(&around, "INTERNALDATE \"").and_then(|t| when(t.split('"').next()?));
    let parsed = mail_parser::MessageParser::default().parse(text);
    let parsed = parsed.as_ref();
    let from = parsed
        .and_then(|m| m.from())
        .and_then(|f| f.first())
        .and_then(|a| a.name().or(a.address()))
        .unwrap_or("Someone");
    let subject = parsed.and_then(|m| m.subject()).unwrap_or("(no subject)");
    Some((
        uid,
        Mail {
            from: from.to_string(),
            subject: subject.to_string(),
            id,
            arrived,
        },
    ))
}

fn piece_in(answer: &[u8]) -> Option<(usize, usize)> {
    let end = answer.windows(2).position(|w| w == b"\r\n")?;
    Some((end + 2, announced(&answer[..end])?))
}

fn after<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    text.find(word).map(|i| &text[i + word.len()..])
}

/// `17-Jan-2027 02:44:25 -0700` in seconds since 1970.
fn when(text: &str) -> Option<i64> {
    let mut parts = text.split_whitespace();
    let (date, time, zone) = (parts.next()?, parts.next()?, parts.next()?);
    let mut date = date.split('-');
    let (day, month, year) = (date.next()?, date.next()?, date.next()?);
    let months = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let month = months.iter().position(|m| month.eq_ignore_ascii_case(m))? as i64 + 1;
    let (day, year): (i64, i64) = (day.parse().ok()?, year.parse().ok()?);
    let mut time = time.split(':').map(|n| n.parse::<i64>().ok());
    let (h, m, s) = (time.next()??, time.next()??, time.next()??);
    let away: i64 = zone.parse().ok()?;
    let away = (away / 100) * 3600 + (away % 100) * 60;
    // Days since 1970 (Howard Hinnant's days_from_civil).
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let of_era = y - era * 400;
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468;
    Some(days * 86_400 + h * 3600 + m * 60 + s - away)
}

#[cfg(test)]
#[path = "watch_tests.rs"]
mod tests;
