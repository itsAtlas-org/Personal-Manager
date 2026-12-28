// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Where PM's People API requests go: the one sender in `commands/contacts_google.rs` in the app, a
//! script in the tests (the calendar's `Wire` and `Script`, spec 7.5 "Testing seam"). The sync builds
//! every request through `people_google::plan`, sends it through [`PeopleWire`], and reads the answer
//! through the pure classifier, so the whole path, reads and writes, is tested without a network.
//!
//! **A body is read here and nowhere else.** [`Reply`] carries it to the sync, which parses it for
//! the data it needs and drops it; nothing in this module or the sync puts it into an error or a
//! log (a People API body can echo contact fields). The sender hands a body back only for a success
//! and for the API-disabled 403, whose body holds Google's enable link and no contact data
//! ([`crate::contacts_accounts`]).
//!
//! **This module sends nothing.** The sender is the private one in `commands/contacts_google.rs`
//! (I-40): the only code that sends a contacts request, read or write, with the dev allow-list
//! enforced at that one place.

use std::future::Future;

use crate::people_google::classify::{self, Method, Verdict};
use crate::people_google::plan::RequestPlan;

/// Google's answer: what it means, and the body. Holds contact values, so no `Debug`.
pub struct Reply {
    /// The HTTP number.
    pub status: u16,
    pub verdict: Verdict,
    pub body: String,
}

impl Reply {
    /// An answer to a request of `method`, classified.
    pub fn new(method: Method, status: u16, body: String) -> Reply {
        Reply {
            status,
            verdict: classify::classify(method, status, &body),
            body,
        }
    }
}

/// Why there is no answer. Words only: the cause's text (a URL, a body) is never kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WireError {
    /// The network didn't answer, and the request never left. Not a refusal: tried again next tick.
    Offline,
    /// Google (or the keychain) no longer has a sign-in for the account: it needs reconnecting.
    SignedOut,
    /// Anything else that stopped the request before an answer (a local fault, or the dev build's
    /// allow-list refusing a write). The request was not sent.
    Failed,
    /// The request went and no answer came back (a dropped connection, an unreadable reply): a
    /// change may have been applied. A create that ends so is looked for by its `pm.uid`, never
    /// sent twice.
    Lost,
}

/// Where requests go.
pub trait PeopleWire: Sync {
    /// Send one request and say what came back. A rate limit and a server error are answers, not
    /// errors; this retries once where [`classify::should_retry`] says that can't apply a change
    /// twice.
    fn send(&self, plan: &RequestPlan) -> impl Future<Output = Result<Reply, WireError>> + Send;
}
