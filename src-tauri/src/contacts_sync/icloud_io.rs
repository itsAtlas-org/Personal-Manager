// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The iCloud contacts sender (INVARIANTS.md I-40): the only code that changes a card in someone's
//! real address book. It is private to the sync, and nothing else in the tree may name the DAV client's
//! write function (`scripts/check-contacts-write-fence.mjs`).
//!
//! It sends one card at a time and says what came of it in the few words [`super::outbound_icloud`]
//! decides by. Two things it never does:
//!
//! - **It never writes over what it hasn't read.** A change and a delete need the [`Version`] the card
//!   was read at, which only [`Sender::read`] gives, and a reply with no version is refused there. A card
//!   whose text PM can't hold exactly (bytes that aren't UTF-8, [`Fresh::exact`]) can't be written back
//!   changed. It can be deleted, which takes its version and none of its words.
//! - **It never takes silence for an answer.** No reply, or a server error, may come after Apple did what
//!   it was asked: both are [`Trouble::Silent`], and the caller reads the card again before it believes
//!   either.
//!
//! **Dev builds** refuse every change outside the one iCloud list `PM_CONTACTS_WRITE_ALLOW` names
//! ([`Gate`]): the people in it, and that list itself, may change, and no other list may be made, changed
//! or deleted. The check is here, at the sender, so no caller can skip it. Release builds have none of it.

use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};

use reqwest::Url;
use rusqlite::Connection;

use super::outbound::Res;
use super::pass::Stop;
use super::pass_icloud::stop_of;
use crate::contacts_accounts::Acct;
use crate::dav::client::{Client, DavError, Depth, Read, Transport, Version, Write};
use crate::dav::{href, xml};
use crate::error::Result;

/// Why there is nothing to say of a card.
pub(super) enum Trouble {
    /// What ends the pass, whichever card it was asked about.
    Stop(Stop),
    /// No answer, or a server error. A write may have been done all the same.
    Silent,
}

impl From<Stop> for Trouble {
    fn from(stop: Stop) -> Trouble {
        Trouble::Stop(stop)
    }
}

/// What asking about one card came to.
pub(super) type Asked<T> = std::result::Result<T, Trouble>;

/// A card as Apple has it now. Holds contact values: no `Debug`.
pub(super) struct Fresh {
    /// Where it answered, which is where a change of it goes.
    at: Url,
    pub(super) text: String,
    pub(super) version: Version,
    /// `text` is the card's bytes exactly. Where they aren't UTF-8 (a fold inside a character) it is
    /// what the reading pass makes of them, and nothing is ever written from it.
    pub(super) exact: bool,
}

pub(super) enum Got {
    Card(Fresh),
    /// Apple has no card there.
    Gone,
    /// Apple won't give it, or gave it with no version: it is left alone.
    Refused,
}

/// What Apple said to a change.
pub(super) enum Sent {
    /// It is done. The card's new version, when Apple named it.
    Done(Option<Version>),
    /// The card isn't the version PM read any more (or a new card's name is taken). Nothing changed.
    Moved,
    /// Apple won't do it. Nothing changed.
    Refused,
}

/// Which cards a change may touch: every one, except in a dev build.
pub(super) enum Gate {
    #[cfg_attr(all(debug_assertions, not(test)), allow(dead_code))] // never open in a dev build
    Open,
    /// A dev build with no list named, or one PM doesn't know: nothing may be changed.
    #[cfg(debug_assertions)]
    Shut,
    /// A dev build: only this list, people in it, and new people who carry its label.
    #[cfg(debug_assertions)]
    List { path: String, label_key: String },
}

impl Gate {
    /// The gate for an account, read from the store before anything is sent. (The unit tests' passes
    /// run with it open; the rule has tests of its own.)
    pub(super) fn for_account(conn: &Connection, acct: Acct) -> Result<Gate> {
        #[cfg(all(debug_assertions, not(test)))]
        {
            let named = std::env::var(dev_allow::VAR).ok();
            dev_allow::resolve_for(conn, acct, named.as_deref())
        }
        #[cfg(not(all(debug_assertions, not(test))))]
        {
            let _ = (conn, acct);
            Ok(Gate::Open)
        }
    }
}

/// Who a change is about, for a dev build's gate: a card's `UID`, a new person's labels, a list by its
/// path, or a list that isn't there yet.
#[cfg_attr(not(debug_assertions), allow(dead_code))] // only a dev build's gate reads it
pub(super) enum About<'a> {
    Card(Option<&'a str>),
    New(&'a [String]),
    List(&'a str),
    NewList,
}

/// One address book, and the account's client to change it through.
pub(super) struct Sender<'a, T> {
    client: &'a Client<T>,
    book: &'a Url,
    #[cfg_attr(not(debug_assertions), allow(dead_code))] // always open in a release build
    gate: Gate,
    /// How many times a card's request has come to nothing ([`Trouble::Silent`]).
    silences: AtomicUsize,
    /// The status Apple last turned something away with, 0 for none.
    refusal: AtomicU16,
}

/// A status no one can say the outcome of.
fn is_silence(status: u16) -> bool {
    status >= 500
}

impl<'a, T: Transport> Sender<'a, T> {
    pub(super) fn new(client: &'a Client<T>, book: &'a Url, gate: Gate) -> Self {
        Sender {
            client,
            book,
            gate,
            silences: AtomicUsize::new(0),
            refusal: AtomicU16::new(0),
        }
    }

    pub(super) fn silences(&self) -> usize {
        self.silences.load(Ordering::Relaxed)
    }

    /// The status Apple last turned something away with since this was last asked: the number the
    /// account's sentence gives, which is all a user can tell anyone of it.
    pub(super) fn refusal(&self) -> Option<u16> {
        Some(self.refusal.swap(0, Ordering::Relaxed)).filter(|status| *status != 0)
    }

    /// Whether what Apple last turned away may be about one value of the card: a request it calls wrong, or
    /// an error of its own over it. Asked before [`Self::refusal`] clears it.
    pub(super) fn may_be_one_value(&self) -> Option<u16> {
        let status = self.refusal.load(Ordering::Relaxed);
        matches!(status, 400 | 403 | 409 | 413 | 415 | 422 | 500).then_some(status)
    }

    fn silent(&self) -> Trouble {
        self.silences.fetch_add(1, Ordering::Relaxed);
        Trouble::Silent
    }

    fn trouble(&self, e: DavError) -> Trouble {
        match e {
            DavError::Offline => self.silent(),
            other => Trouble::Stop(stop_of(other)),
        }
    }

    /// The card at `path` as it is now. Asked for by its other `%40` form too when the first isn't
    /// there, as the reading pass does.
    pub(super) async fn read(&self, path: &str) -> Asked<Got> {
        for form in std::iter::once(path.to_string()).chain(href::at_sign_form(path)) {
            let Some(at) = href::url_on(self.book, &form) else {
                return Ok(Got::Refused);
            };
            let answer = match self.client.read_card(&at).await {
                Ok(answer) => answer,
                Err(e @ (DavError::Offline | DavError::SignedOut | DavError::Busy(_))) => {
                    return Err(self.trouble(e))
                }
                Err(_) => return Ok(Got::Refused),
            };
            match answer.status {
                200 => {
                    let version = answer.etag.as_deref().and_then(Version::of);
                    let (text, exact) = match String::from_utf8(answer.body) {
                        Ok(text) => (text, true),
                        Err(e) => (String::from_utf8_lossy(e.as_bytes()).into_owned(), false),
                    };
                    return Ok(match version {
                        Some(version) => Got::Card(Fresh {
                            at: answer.url,
                            text,
                            version,
                            exact,
                        }),
                        None => Got::Refused,
                    });
                }
                404 | 410 => {}
                status if is_silence(status) => {
                    self.refusal.store(status, Ordering::Relaxed);
                    eprintln!("contacts: iCloud didn't give a contact ({status})");
                    return Err(self.silent());
                }
                status => {
                    self.refusal.store(status, Ordering::Relaxed);
                    eprintln!("contacts: iCloud refused a read ({status})");
                    return Ok(Got::Refused);
                }
            }
        }
        Ok(Got::Gone)
    }

    /// Whether Apple is there at all, asked after a silence: `Ok` makes it that one card's trouble.
    pub(super) async fn answers(&self) -> Res<()> {
        let ask = xml::versions_request();
        let read = Read::Propfind(Depth::Zero);
        match self.client.read(read, self.book, Some(&ask)).await {
            Err(e @ (DavError::Offline | DavError::SignedOut | DavError::Busy(_))) => {
                Err(stop_of(e))
            }
            Ok(answer) if is_silence(answer.status) => Err(Stop::Busy),
            _ => Ok(()),
        }
    }

    /// Put a new card in the book under `name`. [`Sent::Moved`]: a card of that name is there.
    pub(super) async fn create(&self, name: &str, card: &str, about: About<'_>) -> Asked<Sent> {
        let path = format!("{}/{name}", self.book.path().trim_end_matches('/'));
        let Some(at) = href::url_on(self.book, &path) else {
            return Ok(Sent::Refused);
        };
        // iCloud answers 403 where the standard says 412.
        self.write(Write::Create { card }, &at, about, &[403, 412])
            .await
    }

    /// Put a changed text over the card `was`, if it is still the version PM read.
    pub(super) async fn change(&self, was: &Fresh, card: &str, about: About<'_>) -> Asked<Sent> {
        if !was.exact {
            return Ok(Sent::Refused);
        }
        let over = &was.version;
        self.write(
            Write::Change { over, card },
            &was.at,
            about,
            &[404, 409, 410, 412],
        )
        .await
    }

    /// Delete the card `was`. The caller has just judged that this version may go.
    pub(super) async fn delete(&self, was: &Fresh, about: About<'_>) -> Asked<Sent> {
        let version = &was.version;
        let sent = self.write(
            Write::Delete { version },
            &was.at,
            about,
            &[404, 409, 410, 412],
        );
        sent.await
    }

    async fn write(
        &self,
        write: Write<'_>,
        at: &Url,
        about: About<'_>,
        moved: &[u16],
    ) -> Asked<Sent> {
        if !self.allows(about).await? {
            return Ok(Sent::Refused);
        }
        let answered = self.client.write_to_icloud(write, at).await;
        if let Some(answer) = answered.as_ref().ok().filter(|a| !a.accepted()) {
            self.refusal.store(answer.status, Ordering::Relaxed);
            eprintln!("contacts: iCloud didn't take a change ({})", answer.status);
        }
        match answered {
            Ok(answer) if answer.accepted() => Ok(Sent::Done(answer.version)),
            Ok(answer) if moved.contains(&answer.status) => Ok(Sent::Moved),
            Ok(answer) if is_silence(answer.status) => Err(self.silent()),
            Ok(_) => Ok(Sent::Refused),
            Err(e @ (DavError::SignedOut | DavError::Busy(_))) => Err(self.trouble(e)),
            // Turned away before Apple's address book saw it.
            Err(DavError::HostRefused | DavError::BadRedirect) => Ok(Sent::Refused),
            Err(_) => Err(self.silent()),
        }
    }

    #[cfg(not(debug_assertions))]
    async fn allows(&self, _about: About<'_>) -> Asked<bool> {
        Ok(true)
    }

    /// The dev build's rule. Who is in the list is read from Apple each time: a dev run changes a
    /// handful of cards, and an old answer could let one more through.
    #[cfg(debug_assertions)]
    async fn allows(&self, about: About<'_>) -> Asked<bool> {
        use crate::people::fold::fold_key;
        use crate::people_icloud::map;
        let (path, label_key) = match &self.gate {
            Gate::Open => return Ok(true),
            Gate::Shut => return Ok(false),
            Gate::List { path, label_key } => (path, label_key),
        };
        match about {
            About::New(labels) => Ok(labels.iter().any(|l| fold_key(l) == *label_key)),
            // The list named may change its members and its name; no other list may, or be made.
            About::List(at) => Ok(href::comparable(at) == href::comparable(path)),
            About::NewList => Ok(false),
            About::Card(ident) => Ok(match Box::pin(self.read(path)).await? {
                Got::Card(list) => map::read_group(path, None, &list.text)
                    .is_some_and(|list| !map::in_lists(ident, &[list]).is_empty()),
                _ => false,
            }),
        }
    }
}

/// Dev builds only: the iCloud list a change may touch, by the name of the PM label it is. The same
/// variable as Google's sender reads: each account resolves it among its own lists, so a name that is a
/// list in one account alone opens that account alone.
#[cfg(debug_assertions)]
mod dev_allow {
    use rusqlite::{params, Connection};

    use super::Gate;
    use crate::contacts_accounts::Acct;
    use crate::error::Result;
    use crate::people::fold::fold_key;

    #[cfg_attr(test, allow(dead_code))] // the tests name a list themselves
    pub(super) const VAR: &str = "PM_CONTACTS_WRITE_ALLOW";

    pub(super) fn resolve_for(conn: &Connection, acct: Acct, named: Option<&str>) -> Result<Gate> {
        let label_key = fold_key(named.unwrap_or(""));
        let mut stmt = conn.prepare(
            "SELECT s.external_id FROM label_sources s JOIN contact_labels l ON l.id = s.label_id \
              WHERE s.provider = ?1 AND s.account = ?2 AND s.external_id IS NOT NULL \
                AND l.name_key = ?3",
        )?;
        let mut lists = stmt
            .query_map(params![acct.provider, acct.email, label_key], |r| r.get(0))?
            .collect::<std::result::Result<Vec<String>, _>>()?;
        Ok(match (lists.pop(), lists.is_empty()) {
            (Some(path), true) if !label_key.is_empty() => Gate::List { path, label_key },
            _ => Gate::Shut,
        })
    }
}

#[cfg(test)]
#[path = "icloud_io_tests.rs"]
mod tests;
