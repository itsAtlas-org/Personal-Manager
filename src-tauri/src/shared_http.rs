// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One HTTP client for everything PM reads at a provider, so that a sync with thousands of questions goes
//! over a connection that is already open instead of making one for each.
//!
//! **Only for reading.** A connection that was open can turn out to be dead when it is used (the computer
//! slept, the network changed), and then nobody knows whether the question arrived. A read is simply asked
//! again. A change isn't: whoever sends one relies on a connection that was never made
//! ([`reqwest::Error::is_connect`]) meaning that nothing was changed, so it gets a new client of its own.

use std::future::Future;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::Client;

use crate::error::{Error, Result};

/// The longest a request may take that doesn't say otherwise.
pub const WAIT: Duration = Duration::from_secs(30);
/// How long a connection nobody uses stays open.
const IDLE: Duration = Duration::from_secs(60);
/// A client reads the system's proxy settings once, when it is made. A new one now and then sees that they
/// changed.
const LASTS: Duration = Duration::from_secs(10 * 60);

/// A client that opens a new connection for what it sends first.
pub fn new_client() -> Result<Client> {
    Client::builder().timeout(WAIT).build().map_err(Error::from)
}

/// The client one provider's reads share.
pub struct Shared(Mutex<Option<(Client, Instant)>>);

impl Shared {
    pub const fn new() -> Shared {
        Shared(Mutex::new(None))
    }

    fn client(&self) -> Result<Client> {
        let mut kept = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((client, made)) = kept.as_ref() {
            if made.elapsed() < LASTS {
                return Ok(client.clone());
            }
        }
        let client = Client::builder()
            .timeout(WAIT)
            .pool_idle_timeout(IDLE)
            .build()?;
        *kept = Some((client.clone(), Instant::now()));
        Ok(client)
    }

    /// The next read opens a new connection.
    fn forget(&self) {
        *self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }

    /// Read with the shared client. Where the connection broke before there was an answer, once more over a
    /// new one: it may have been dead for hours. Not after a wait that ran out, which would double it.
    pub async fn read<T, F>(&self, ask: impl Fn(Client) -> F) -> Result<T>
    where
        F: Future<Output = Result<T>>,
    {
        let broke = match ask(self.client()?).await {
            Err(Error::Http(e)) => e,
            other => return other,
        };
        self.forget();
        if broke.is_timeout() || broke.is_connect() {
            return Err(Error::Http(broke));
        }
        ask(self.client()?).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A server on this computer that answers `each` questions on a connection and then, at the next one,
    /// hangs up. Its address, and how many connections were made.
    async fn a_server(each: usize) -> (String, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/", listener.local_addr().unwrap());
        let made = Arc::new(AtomicUsize::new(0));
        let count = made.clone();
        tokio::spawn(async move {
            while let Ok((mut line, _)) = listener.accept().await {
                count.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut heard = [0; 4096];
                    for _ in 0..each {
                        if line.read(&mut heard).await.unwrap_or(0) == 0 {
                            return;
                        }
                        let said = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";
                        line.write_all(said).await.unwrap();
                    }
                    let _ = line.read(&mut heard).await;
                });
            }
        });
        (address, made)
    }

    async fn ask(client: Client, address: &str) -> Result<String> {
        Ok(client.get(address).send().await?.text().await?)
    }

    #[tokio::test]
    async fn reads_share_one_connection() {
        let (address, made) = a_server(100).await;
        let shared = Shared::new();
        for _ in 0..20 {
            assert_eq!(shared.read(|c| ask(c, &address)).await.unwrap(), "ok");
        }
        assert_eq!(made.load(Ordering::SeqCst), 1);
        // And what is sent to change something doesn't join in.
        ask(new_client().unwrap(), &address).await.unwrap();
        assert_eq!(made.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_connection_that_died_is_noticed_and_the_read_asked_again() {
        let (address, made) = a_server(2).await;
        let shared = Shared::new();
        for _ in 0..6 {
            assert_eq!(shared.read(|c| ask(c, &address)).await.unwrap(), "ok");
        }
        assert_eq!(made.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn with_no_way_there_it_is_asked_once() {
        let tried = AtomicUsize::new(0);
        let shared = Shared::new();
        let e = shared
            .read(|c| {
                tried.fetch_add(1, Ordering::SeqCst);
                // Nothing listens on this one.
                async move { ask(c, "http://127.0.0.1:1/").await }
            })
            .await;
        assert!(matches!(e, Err(Error::Http(e)) if e.is_connect()));
        assert_eq!(tried.load(Ordering::SeqCst), 1);
    }
}
