// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where PM's People API requests go: [`GoogleWire`] in the app, a script in the tests (the
//! calendar's `Wire` and `Script`, spec 7.5 "Testing seam"). The sync builds every request through
//! `people_google::plan`, sends it through [`PeopleWire`], and reads the answer through the pure
//! classifier, so the whole read path is tested without a network.
//!
//! **A body is read here and nowhere else.** [`Reply`] carries it to the sync, which parses it for
//! the data it needs and drops it; nothing in this module or the sync puts it into an error or a
//! log (a People API body can echo contact fields). The one exception is the API-disabled 403,
//! whose body holds Google's enable link and no contact data ([`crate::contacts_accounts`]).
//!
//! This slice's sender is **GET-only**: a request that is not a GET is refused before anything is
//! sent. The write path is its own sender with its own fence (the outbound slice).

use std::future::Future;
use std::time::Duration;

use crate::error::Error;
use crate::google;
use crate::people_google::classify::{self, Method, Verdict};
use crate::people_google::plan::{RequestPlan, Verb};

/// The most PM reads of one answer: a page of 1,000 contacts is a few megabytes.
const MAX_REPLY_BYTES: usize = 32 * 1024 * 1024;

/// Google's answer: what it means, and the body. Holds contact values, so no `Debug`.
pub struct Reply {
    pub verdict: Verdict,
    pub body: String,
}

impl Reply {
    /// An answer to a request of `method`, classified.
    pub fn new(method: Method, status: u16, body: String) -> Reply {
        Reply {
            verdict: classify::classify(method, status, &body),
            body,
        }
    }
}

/// Why there is no answer. Words only: the cause's text (a URL, a body) is never kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WireError {
    /// The network didn't answer. Not a refusal: tried again next tick.
    Offline,
    /// Google (or the keychain) no longer has a sign-in for the account: it needs reconnecting.
    SignedOut,
    /// Anything else that stopped the request before an answer (a local fault).
    Failed,
}

/// Where requests go.
pub trait PeopleWire: Sync {
    /// Send one request and say what came back. A rate limit and a server error are answers, not
    /// errors; this retries once where [`classify::should_retry`] says that can't apply a change
    /// twice.
    fn send(&self, plan: &RequestPlan) -> impl Future<Output = Result<Reply, WireError>> + Send;
}

/// Google itself, under the account's sign-in: the keychain key of its Contacts token.
pub struct GoogleWire {
    token_key: String,
    client: reqwest::Client,
}

impl GoogleWire {
    /// The wire for `acct` (a lowercased address).
    pub fn for_account(acct: &str) -> Result<GoogleWire, WireError> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|_| WireError::Failed)?;
        Ok(GoogleWire {
            token_key: crate::contacts_accounts::token_key(acct),
            client,
        })
    }
}

impl PeopleWire for GoogleWire {
    async fn send(&self, plan: &RequestPlan) -> Result<Reply, WireError> {
        // Reads only: a write goes through the outbound path's own sender.
        if plan.verb != Verb::Get {
            return Err(WireError::Failed);
        }
        let mut attempt = 1;
        loop {
            // A 429 is handed back at once (`CHECK` never waits): the sync backs off on its ladder.
            let sent = google::authorized_send_with(
                &self.client,
                &self.token_key,
                google::SendPolicy::CHECK,
                |c, bearer| c.get(&plan.url).bearer_auth(bearer),
            )
            .await;
            let resp = match sent {
                Ok(resp) => resp,
                Err(Error::Reauth(_)) => return Err(WireError::SignedOut),
                Err(Error::Http(_)) => return Err(WireError::Offline),
                Err(_) => return Err(WireError::Failed),
            };
            let status = resp.status().as_u16();
            let body = read_capped(resp).await?;
            let reply = Reply::new(plan.method, status, body);
            if status != 429 && classify::should_retry(plan.method, reply.verdict, attempt) {
                attempt += 1;
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            return Ok(reply);
        }
    }
}

/// The answer's body as text, refusing one past [`MAX_REPLY_BYTES`] rather than buffering it.
async fn read_capped(resp: reqwest::Response) -> Result<String, WireError> {
    use futures_util::StreamExt;
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| WireError::Offline)?;
        if buf.len() + chunk.len() > MAX_REPLY_BYTES {
            return Err(WireError::Failed);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}
