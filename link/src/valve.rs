// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The kill switch. Everything this device says to or hears from a relay passes one place in this
//! process, and [`Valve::shut`] closes it: the connections to the relay are cut, and none can be made
//! until [`Valve::open`].
//!
//! Why not ask iroh to avoid the relay: it keeps the relay as a spare and goes back to it by itself when
//! the direct path dies, with whatever had not arrived yet (encrypted, but on the relay all the same).
//! Its public settings can prefer a path, not forbid one. So the relay is reached through a proxy of our
//! own, on this computer only, and iroh can want what it likes.
//!
//! The order is what makes it hold: shut, then the first content; the connection closed with all its
//! content, then open again ([`crate::link`]).

use std::{
    collections::HashSet,
    io,
    net::{Ipv4Addr, SocketAddr},
    sync::{
        atomic::{AtomicU64, Ordering::Relaxed},
        Arc, Mutex,
    },
    time::Duration,
};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::watch,
    task::JoinSet,
};

const HEAD_LIMIT: usize = 4096;
const SLOW: Duration = Duration::from_secs(10);

/// Bytes between this device and the relays.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Flow {
    pub sent: u64,
    pub received: u64,
}

#[derive(Debug, Default)]
struct Counters {
    sent: AtomicU64,
    received: AtomicU64,
}

#[derive(Debug)]
struct Shared {
    /// `host:port` of the relays. Nothing else can be reached through here.
    allowed: Mutex<HashSet<String>>,
    /// Only iroh, in this process, knows it.
    token: String,
    flow: Counters,
}

/// See the module's text.
#[derive(Debug)]
pub struct Valve {
    addr: SocketAddr,
    shared: Arc<Shared>,
    open: watch::Sender<bool>,
    /// How many connections to a relay there are.
    lines: watch::Receiver<usize>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Valve {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Valve {
    /// Starts shut.
    pub async fn new(allowed: impl IntoIterator<Item = String>) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let addr = listener.local_addr()?;
        let shared = Arc::new(Shared {
            allowed: Mutex::new(allowed.into_iter().collect()),
            token: data_encoding::HEXLOWER.encode(&crate::key::random::<16>()),
            flow: Counters::default(),
        });
        let (open, is_open) = watch::channel(false);
        let (lines_tx, lines) = watch::channel(0);
        let task = tokio::spawn(serve(listener, shared.clone(), is_open, lines_tx));
        Ok(Self {
            addr,
            shared,
            open,
            lines,
            task,
        })
    }

    /// Where iroh finds it.
    pub(crate) fn proxy_url(&self) -> String {
        format!("http://link:{}@{}", self.shared.token, self.addr)
    }

    pub fn open(&self) {
        self.open.send_replace(true);
    }

    /// Returns once no connection to a relay is left.
    pub async fn shut(&self) {
        self.open.send_replace(false);
        let mut lines = self.lines.clone();
        // An error means that the serving task is gone, and its connections with it.
        let _ = lines.wait_for(|n| *n == 0).await;
    }

    pub fn is_open(&self) -> bool {
        *self.open.borrow()
    }

    pub fn flow(&self) -> Flow {
        Flow {
            sent: self.shared.flow.sent.load(Relaxed),
            received: self.shared.flow.received.load(Relaxed),
        }
    }
}

async fn serve(
    listener: TcpListener,
    shared: Arc<Shared>,
    open: watch::Receiver<bool>,
    lines: watch::Sender<usize>,
) {
    let mut tasks = JoinSet::new();
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => {
                    tasks.spawn(line(stream, shared.clone(), open.clone(), lines.clone()));
                }
                Err(err) => {
                    tracing::debug!("valve: {err}");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            },
            Some(_) = tasks.join_next() => {}
        }
    }
}

/// Counts a connection for as long as it lives, whatever way its task ends.
struct Line(watch::Sender<usize>);

impl Line {
    fn new(lines: &watch::Sender<usize>) -> Self {
        lines.send_modify(|n| *n += 1);
        Self(lines.clone())
    }
}

impl Drop for Line {
    fn drop(&mut self) {
        self.0.send_modify(|n| *n -= 1);
    }
}

async fn line(
    mut near: TcpStream,
    shared: Arc<Shared>,
    mut open: watch::Receiver<bool>,
    lines: watch::Sender<usize>,
) {
    let Ok(Some(target)) = tokio::time::timeout(SLOW, request(&mut near, &shared)).await else {
        let _ = near.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n").await;
        return;
    };
    // While shut, a request waits here instead of failing: iroh doubles its pause after each failure,
    // and would be up to half a minute late once the valve opens.
    if open.wait_for(|open| *open).await.is_err() {
        return;
    }
    // Counted before the valve is looked at again, so that `shut` either sees this line or this line
    // sees `shut`.
    let counted = Line::new(&lines);
    let run = async {
        if !*open.clone().borrow() {
            return;
        }
        let Ok(Ok(mut far)) = tokio::time::timeout(SLOW, TcpStream::connect(&target)).await else {
            let _ = near.write_all(b"HTTP/1.1 502 Bad Gateway\r\n\r\n").await;
            return;
        };
        let _ = far.set_nodelay(true);
        let _ = near.set_nodelay(true);
        if near.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.is_err() {
            return;
        }
        let (mut near_r, mut near_w) = near.split();
        let (mut far_r, mut far_w) = far.split();
        tokio::select! {
            _ = pipe(&mut near_r, &mut far_w, &shared.flow.sent) => {}
            _ = pipe(&mut far_r, &mut near_w, &shared.flow.received) => {}
        }
    };
    let mut shut = open.clone();
    tokio::select! {
        biased;
        _ = shut.wait_for(|open| !*open) => {}
        () = run => {}
    }
    drop(near);
    drop(counted);
}

async fn pipe<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
    from: &mut R,
    to: &mut W,
    count: &AtomicU64,
) -> io::Result<()> {
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        let n = from.read(&mut buf).await?;
        if n == 0 {
            return Ok(());
        }
        to.write_all(&buf[..n]).await?;
        count.fetch_add(n as u64, Relaxed);
    }
}

/// Reads `CONNECT host:port` and gives the target back if it is a relay and the token is right.
async fn request(stream: &mut TcpStream, shared: &Shared) -> Option<String> {
    let mut head = Vec::new();
    // A byte at a time: what follows the head belongs to the relay.
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= HEAD_LIMIT {
            return None;
        }
        head.push(stream.read_u8().await.ok()?);
    }
    let head = String::from_utf8(head).ok()?;
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    if first.next()? != "CONNECT" {
        return None;
    }
    let target = first.next()?.to_owned();
    let want = data_encoding::BASE64.encode(format!("link:{}", shared.token).as_bytes());
    let token_ok = lines
        .filter_map(|l| l.split_once(':'))
        .any(|(name, value)| {
            name.eq_ignore_ascii_case("proxy-authorization")
                && value.trim().strip_prefix("Basic ") == Some(want.as_str())
        });
    let allowed = shared
        .allowed
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .contains(&target);
    (token_ok && allowed).then_some(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn echo() -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let (mut r, mut w) = s.split();
                    let _ = tokio::io::copy(&mut r, &mut w).await;
                });
            }
        });
        addr
    }

    async fn ask(valve: &Valve, target: &str, token: &str) -> (TcpStream, String) {
        let mut s = TcpStream::connect(valve.addr).await.unwrap();
        let auth = data_encoding::BASE64.encode(format!("link:{token}").as_bytes());
        s.write_all(
            format!("CONNECT {target} HTTP/1.1\r\nProxy-Authorization: Basic {auth}\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
        let mut answer = vec![0u8; 12];
        let _ = tokio::time::timeout(Duration::from_millis(300), s.read_exact(&mut answer)).await;
        (s, String::from_utf8_lossy(&answer).into_owned())
    }

    #[tokio::test]
    async fn only_the_relay_and_only_with_the_token() {
        let relay = echo().await.to_string();
        let other = echo().await.to_string();
        let valve = Valve::new([relay.clone()]).await.unwrap();
        valve.open();
        let token = valve.shared.token.clone();
        assert_eq!(ask(&valve, &relay, &token).await.1, "HTTP/1.1 200");
        assert_eq!(ask(&valve, &other, &token).await.1, "HTTP/1.1 403");
        assert_eq!(ask(&valve, &relay, "guess").await.1, "HTTP/1.1 403");
    }

    #[tokio::test]
    async fn shut_cuts_what_runs_and_holds_what_comes() {
        let relay = echo().await.to_string();
        let valve = Valve::new([relay.clone()]).await.unwrap();
        let token = valve.shared.token.clone();
        // Starts shut: the request waits.
        let (mut early, answer) = ask(&valve, &relay, &token).await;
        assert!(answer.starts_with('\0'), "{answer:?}");
        valve.open();
        let mut answer = [0u8; 19];
        early.read_exact(&mut answer).await.unwrap();
        assert!(answer.starts_with(b"HTTP/1.1 200"));
        early.write_all(b"ping").await.unwrap();
        let mut back = [0u8; 4];
        early.read_exact(&mut back).await.unwrap();
        assert_eq!(&back, b"ping");
        assert_eq!(
            valve.flow(),
            Flow {
                sent: 4,
                received: 4
            }
        );

        valve.shut().await;
        let _ = early.write_all(b"secret").await;
        assert_eq!(early.read(&mut back).await.unwrap_or(0), 0);
        assert_eq!(valve.flow().sent, 4);
    }

    #[tokio::test]
    async fn a_closed_near_side_leaves_no_line() {
        let relay = echo().await.to_string();
        let valve = Valve::new([relay.clone()]).await.unwrap();
        let token = valve.shared.token.clone();
        valve.open();
        for _ in 0..20 {
            drop(ask(&valve, &relay, &token).await);
        }
        tokio::time::timeout(Duration::from_secs(5), valve.shut())
            .await
            .expect("every line ends");
    }
}
