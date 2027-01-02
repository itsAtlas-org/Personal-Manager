// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The only code that sends a calendar write to iCloud, and how it answers the write commands.
//!
//! As [`super::outlook_io`]: a command asks in Google's words ([`RequestPlan`]) and is answered in
//! them, so every rule about a change is the same code for every service. iCloud keeps one file per
//! event, a series with its changed occurrences in the same one, and takes only whole files:
//!
//! - A change reads the file, stops on another version than the one it was planned on, writes the
//!   change into it and puts it back over that very version (`If-Match`, which iCloud honours).
//! - What a save left is read back, answered with, and kept in PM's copy of the calendar at once
//!   ([`calendar_icloud::keep_saved`]), so that no sync shows the old event again.
//! - Each write to a file makes a new version of every occurrence in it. A command that goes on to
//!   another occurrence was planned on the version before its own write, so those are followed.
//! - An event with guests is never changed ([`Refusal::Guests`]): whether Apple would email them isn't
//!   known.
//!
//! Private to the write commands, and kept off every model path by the fence script (I-22). Nothing an
//! event says reaches an error or a log.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use reqwest::Url;
use rusqlite::Connection;
use serde_json::{json, Map, Value};

use super::google_io::{NoAnswer, Reply};
use super::outlook_io::{answer, done, held_back, is_pm_id, listing, unread, Asked};
use super::{Host, Sent, Wire};
use crate::calendar;
use crate::calendar_icloud::{self, Mirror};
use crate::calendar_write::classify::{Method, Verdict};
use crate::calendar_write::icloud::event::{as_sent, Object, Reader, Which};
use crate::calendar_write::icloud::Refusal;
use crate::calendar_write::plan::RequestPlan;
use crate::calendar_write::series::run::Unsent;
use crate::dav::client::{Client, DavError, Read, ReqwestTransport, Transport, Version, Write};
use crate::dav::unread::same_etag;
use crate::dav::{href, items};
use crate::error::{Error, Result};

const UNREADABLE: &str =
    "PM can't read this event's file in iCloud, so it leaves it alone. Change it \
                          in Apple's Calendar.";
const NO_VERSION: &str =
    "iCloud didn't say which version of this event it has, so PM didn't change \
                          it. Try again in a moment.";
const NOT_FOUND: &str = "PM couldn't find this calendar in iCloud. Refresh and try again.";

/// The account's client, `None` when PM has no password for it.
type Open<T> = Box<dyn Fn() -> Result<Option<Client<T>>> + Send + Sync>;

/// A calendar as PM's store knows it.
struct Place {
    collection: Url,
    reader: Reader,
}

/// A file as iCloud gave it, and where it is.
#[derive(Clone)]
struct Held {
    url: Url,
    /// Its path as PM's copy names it.
    path: String,
    object: Object,
}

/// What one command has learned, for its next request.
#[derive(Default)]
struct Memory {
    /// The files read, by UID.
    files: HashMap<String, Held>,
    /// The version each write of this command replaced, to the one it made.
    mine: HashMap<String, String>,
    /// The UIDs of the events it deleted, which PM's copy no longer has a path for.
    deleted: HashSet<String>,
}

pub(super) struct IcloudWire<'a, H, T> {
    host: &'a H,
    /// The Apple Account.
    email: String,
    here: Tz,
    open: Open<T>,
    client: OnceLock<Client<T>>,
    memory: Mutex<Memory>,
}

impl<'a, H: Host> IcloudWire<'a, H, ReqwestTransport> {
    /// iCloud itself, with the app-specific password the keychain holds.
    pub(super) fn signed_in(host: &'a H, email: &str, here: Tz) -> Self {
        let account = email.to_string();
        let open = Box::new(move || calendar_icloud::client_for(&account));
        IcloudWire::new(host, email, here, open)
    }
}

/// Why there is nothing more to do for a request: its answer, already known.
type Early = Box<Sent>;

impl<H: Host, T: Transport> Wire for IcloudWire<'_, H, T> {
    async fn send(&self, plan: &RequestPlan) -> Sent {
        // Dev builds: never a write to a calendar PM_CALENDAR_WRITE_ALLOW doesn't name.
        #[cfg(debug_assertions)]
        if plan.method != Method::Get && !super::dev_allow::sends_to(&plan.url) {
            return local(super::dev_allow::REFUSED);
        }
        let Some((calendar, asked)) = Asked::of(plan) else {
            return refused(Refusal::GoogleOnly);
        };
        let place = match self.place(&calendar) {
            Ok(place) => place,
            Err(early) => return *early,
        };
        let answered = match (plan.method, asked) {
            (Method::Get, Asked::Event(id)) => self.get_event(&place, &id).await,
            (Method::Get, Asked::Stored { ical, page: None }) => self.stored(&place, &ical).await,
            (Method::Get, Asked::Parts { .. } | Asked::OfAMod) => {
                Ok(done(json!({ "items": [] }), None))
            }
            (
                Method::Get,
                Asked::Instances {
                    id,
                    window,
                    page: None,
                    ..
                },
            ) => self.instances(&place, &id, window).await,
            (Method::Patch, Asked::Event(id)) => self.change(&place, &id, plan).await,
            (Method::Delete, Asked::Event(id)) => self.delete(&place, &id, plan).await,
            (Method::Insert, Asked::New) => self.create(&place, plan).await,
            // PM never hands out a second page here.
            (Method::Get, _) => Ok(unread()),
            _ => Ok(refused(Refusal::GoogleOnly)),
        };
        answered.unwrap_or_else(|early| *early)
    }

    fn wait(&self, pause: Duration) -> impl std::future::Future<Output = ()> + Send {
        tokio::time::sleep(pause)
    }
}

impl<'a, H: Host, T: Transport> IcloudWire<'a, H, T> {
    pub(super) fn new(host: &'a H, email: &str, here: Tz, open: Open<T>) -> Self {
        IcloudWire {
            host,
            email: email.to_string(),
            here,
            open,
            client: OnceLock::new(),
            memory: Mutex::default(),
        }
    }

    /// What `f` reads or notes in the memory. A poisoned lock is as good as an empty one: everything
    /// in it can be asked for again.
    fn memory<R>(&self, f: impl FnOnce(&mut Memory) -> R) -> R {
        f(&mut self
            .memory
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner))
    }

    fn store<R>(&self, f: impl FnOnce(&Connection) -> Result<R>) -> std::result::Result<R, Early> {
        self.host.with_conn(f).map_err(|error| {
            Box::new(Err(NoAnswer::Unsent {
                error,
                why: Unsent::Local,
            }))
        })
    }

    /// The client, made at the first request: a keychain read, with no DB lock held.
    fn client(&self) -> std::result::Result<&Client<T>, Early> {
        if let Some(client) = self.client.get() {
            return Ok(client);
        }
        match (self.open)() {
            Ok(Some(client)) => Ok(self.client.get_or_init(|| client)),
            Ok(None) => Err(not_sent(DavError::SignedOut)),
            Err(_) => Err(Box::new(local(
                "PM couldn't read the app-specific password.",
            ))),
        }
    }

    /// Where the calendar `remote` of this account is, and who the user is on its guest lists.
    fn place(&self, remote: &str) -> std::result::Result<Place, Early> {
        let source = calendar_icloud::calendar_source_id(&self.email);
        let found = self.store(|conn| {
            let calendar = calendar::calendar_by_id(conn, &format!("{source}:{remote}"))?;
            Ok(calendar.zip(calendar_icloud::load_account(conn, &source)?))
        })?;
        let place = found.and_then(|(calendar, account)| {
            Some(Place {
                collection: account.collection_url(remote)?,
                reader: Reader {
                    calendar_id: calendar.id,
                    me: self.email.clone(),
                    addresses: account.addresses,
                    here: self.here,
                },
            })
        });
        place.ok_or_else(|| Box::new(local(NOT_FOUND)))
    }

    // --- reading ---

    /// The path of the event `uid`'s file: PM's copy says, and for an event PM made that no sync has
    /// brought yet, its own name for it.
    fn path_of(&self, place: &Place, uid: &str) -> std::result::Result<String, Early> {
        let known =
            self.store(|conn| calendar_icloud::path_of(conn, &place.reader.calendar_id, uid))?;
        match known {
            Ok(path) => Ok(path),
            Err(_) if is_pm_id(uid) => Ok(new_path(place, uid)),
            Err(why) => Err(Box::new(held_back(why))),
        }
    }

    /// iCloud's file for the event `uid` now, remembered for this command.
    async fn fetch(&self, place: &Place, uid: &str) -> std::result::Result<Held, Early> {
        if self.memory(|m| m.deleted.contains(uid)) {
            return Err(gone());
        }
        let path = self.path_of(place, uid)?;
        // Only ever a file of this calendar.
        if items::items_in(&place.collection, std::slice::from_ref(&path)).is_empty() {
            return Err(Box::new(local(NOT_FOUND)));
        }
        let forms = std::iter::once(path.clone()).chain(href::at_sign_form(&path));
        for form in forms {
            let Some(url) = href::url_on(&place.collection, &form) else {
                break;
            };
            let told = match self.client()?.read(Read::Get, &url, None).await {
                Ok(told) => told,
                Err(e) => return Err(not_sent(e)),
            };
            match told.status {
                200 => {}
                404 | 410 => continue,
                status => return Err(Box::new(Ok(status_reply(status, false)))),
            }
            let Some(etag) = told.etag.filter(|etag| Version::of(etag).is_some()) else {
                return Err(Box::new(held_back(NO_VERSION)));
            };
            let object = std::str::from_utf8(&told.body)
                .ok()
                .and_then(|text| Object::read(text, &etag))
                .filter(|object| object.uid == uid);
            let Some(object) = object else {
                return Err(Box::new(held_back(UNREADABLE)));
            };
            let held = Held { url, path, object };
            self.memory(|m| m.files.insert(uid.to_string(), held.clone()));
            return Ok(held);
        }
        self.memory(|m| m.files.remove(uid));
        Err(gone())
    }

    /// The file this command read last, or iCloud's now.
    async fn file(&self, place: &Place, uid: &str) -> std::result::Result<Held, Early> {
        match self.memory(|m| m.files.get(uid).cloned()) {
            Some(held) => Ok(held),
            None => self.fetch(place, uid).await,
        }
    }

    async fn get_event(&self, place: &Place, id: &str) -> std::result::Result<Sent, Early> {
        let (uid, which) = which_of(id);
        let held = self.fetch(place, uid).await?;
        match place.reader.read(&held.object, which) {
            Some(event) => Ok(done(event, None)),
            None => Err(gone()),
        }
    }

    /// The event, and for a series every occurrence changed or removed on its own.
    async fn stored(&self, place: &Place, uid: &str) -> std::result::Result<Sent, Early> {
        let held = self.file(place, uid).await?;
        let mut items: Vec<Value> = place
            .reader
            .read(&held.object, Which::Whole)
            .into_iter()
            .collect();
        items.extend(place.reader.changed(&held.object));
        Ok(done(listing(items, None), None))
    }

    /// The occurrences in a window, worked out from the file; without one, all of a series that ends.
    async fn instances(
        &self,
        place: &Place,
        id: &str,
        window: Option<(String, String)>,
    ) -> std::result::Result<Sent, Early> {
        let held = self.file(place, which_of(id).0).await?;
        let edge = |at: &str| {
            DateTime::parse_from_rfc3339(at)
                .ok()
                .map(|at| at.with_timezone(&Utc))
        };
        let window = match window {
            Some((from, to)) => edge(&from).zip(edge(&to)),
            None => place.reader.reach(&held.object),
        };
        let Some((from, to)) = window else {
            return Ok(unread());
        };
        let (items, complete) = place.reader.instances(&held.object, from, to);
        if !complete {
            return Ok(unread());
        }
        Ok(done(listing(items, None), None))
    }

    // --- changing ---

    /// The file a change is for, at the version it was planned on or one this command has made of it
    /// since.
    async fn at_version(
        &self,
        place: &Place,
        uid: &str,
        plan: &RequestPlan,
    ) -> std::result::Result<Held, Early> {
        let held = self.fetch(place, uid).await?;
        let Some(planned) = plan.if_match.clone() else {
            return Ok(held);
        };
        let now = self.memory(|m| {
            let mut at = planned;
            // Each step leaves the map a version it held, so this ends.
            for _ in 0..m.mine.len() {
                match m.mine.get(&at) {
                    Some(next) => at = next.clone(),
                    None => break,
                }
            }
            at
        });
        if same_etag(Some(&now), Some(&held.object.etag)) {
            Ok(held)
        } else {
            Err(Box::new(Ok(answer(Verdict::Conflict, String::new(), None))))
        }
    }

    async fn change(
        &self,
        place: &Place,
        id: &str,
        plan: &RequestPlan,
    ) -> std::result::Result<Sent, Early> {
        let (uid, which) = which_of(id);
        let empty = Map::new();
        let body = plan.body.as_ref().and_then(Value::as_object);
        let body = body.unwrap_or(&empty);
        if body.get("status").and_then(Value::as_str) == Some("cancelled") {
            let held = self.at_version(place, uid, plan).await?;
            let Some(mut was) = place.reader.read(&held.object, which) else {
                return Err(gone());
            };
            self.remove(place, &held, which).await?;
            was["status"] = json!("cancelled");
            return Ok(done(was, None));
        }
        let held = self.at_version(place, uid, plan).await?;
        let text = place
            .reader
            .change(&held.object, which, body, Utc::now())
            .map_err(|why| Box::new(refused(why)))?;
        let now = self.put_back(place, &held, &text).await?;
        Ok(saved(place, now.as_ref(), which, body))
    }

    /// Put `text` in the place of `held`, and read back what iCloud made of it. `None` when it can't
    /// be read back: the change was made all the same.
    async fn put_back(
        &self,
        place: &Place,
        held: &Held,
        text: &str,
    ) -> std::result::Result<Option<Object>, Early> {
        let over = version_of(held)?;
        let change = Write::Change {
            over: &over,
            card: text,
        };
        let version = self.write(change, &held.url).await?;
        Ok(self
            .read_back(place, &held.object.uid, Some(&held.object.etag), version)
            .await)
    }

    async fn delete(
        &self,
        place: &Place,
        id: &str,
        plan: &RequestPlan,
    ) -> std::result::Result<Sent, Early> {
        let (uid, which) = which_of(id);
        let held = self.at_version(place, uid, plan).await?;
        self.remove(place, &held, which).await?;
        Ok(Ok(answer(Verdict::Ok, String::new(), None)))
    }

    /// Take the event off the calendar, or one occurrence out of its series.
    async fn remove(
        &self,
        place: &Place,
        held: &Held,
        which: Which<'_>,
    ) -> std::result::Result<(), Early> {
        if place.reader.has_guests(&held.object) {
            return Err(Box::new(refused(Refusal::Guests)));
        }
        match which {
            Which::Occurrence(at) => {
                let text = place
                    .reader
                    .remove(&held.object, at, Utc::now())
                    .map_err(|why| Box::new(refused(why)))?;
                self.put_back(place, held, &text).await?;
            }
            Which::Whole => {
                let version = version_of(held)?;
                self.write(Write::Delete { version: &version }, &held.url)
                    .await?;
                self.memory(|m| {
                    m.files.remove(&held.object.uid);
                    m.deleted.insert(held.object.uid.clone());
                });
                self.keep(place, &held.path, None);
            }
        }
        Ok(())
    }

    async fn create(&self, place: &Place, plan: &RequestPlan) -> std::result::Result<Sent, Early> {
        let body = plan.body.as_ref().and_then(Value::as_object);
        let uid = body.and_then(|b| b.get("id")).and_then(Value::as_str);
        let (Some(body), Some(uid)) = (body, uid.filter(|id| is_pm_id(id))) else {
            return Ok(refused(Refusal::GoogleOnly));
        };
        let text = place
            .reader
            .create(body, Utc::now())
            .map_err(|why| Box::new(refused(why)))?;
        let path = new_path(place, uid);
        let Some(url) = href::url_on(&place.collection, &path) else {
            return Ok(local(NOT_FOUND));
        };
        match self.write(Write::Create { card: &text }, &url).await {
            Ok(version) => {
                let now = self.read_back(place, uid, None, version).await;
                Ok(saved(place, now.as_ref(), Which::Whole, body))
            }
            // iCloud answers a create where a file is already with the words for "not allowed" or for
            // "not that version": it may be this very event, from a try whose answer was lost.
            Err(early) => {
                let taken = matches!(
                    &*early,
                    Ok(reply) if matches!(reply.verdict, Verdict::Conflict | Verdict::ReadOnly)
                );
                if taken && self.fetch(place, uid).await.is_ok() {
                    return Ok(Ok(answer(Verdict::Duplicate, String::new(), None)));
                }
                Err(early)
            }
        }
    }

    /// Send one change. `Ok` only when iCloud took it, with the new version if it named one.
    async fn write(
        &self,
        change: Write<'_>,
        url: &Url,
    ) -> std::result::Result<Option<Version>, Early> {
        match self.client()?.save_to_icloud_calendar(change, url).await {
            Ok(told) if told.accepted() => Ok(told.version),
            Ok(told) => Err(Box::new(Ok(status_reply(told.status, true)))),
            Err(e) => Err(match e {
                // The answer never came, or can't be read: the change may have been made.
                DavError::Offline | DavError::TooLarge | DavError::Unreadable => {
                    Box::new(Err(NoAnswer::Lost {
                        error: e.into(),
                        retried: false,
                    }))
                }
                e => not_sent(e),
            }),
        }
    }

    /// iCloud's file after a change this command made, kept in PM's copy. `replaced`: the version the
    /// change was made over.
    async fn read_back(
        &self,
        place: &Place,
        uid: &str,
        replaced: Option<&str>,
        made: Option<Version>,
    ) -> Option<Object> {
        let Ok(held) = self.fetch(place, uid).await else {
            self.memory(|m| m.files.remove(uid));
            return None;
        };
        // Followed only while the file is still the one this command wrote.
        let ours = made.is_some_and(|v| same_etag(Some(v.as_str()), Some(&held.object.etag)));
        if let Some(replaced) = replaced.filter(|_| ours) {
            self.memory(|m| {
                m.mine
                    .insert(replaced.to_string(), held.object.etag.clone())
            });
        }
        self.keep(place, &held.path, Some(&held.object));
        Some(held.object)
    }

    /// Bring PM's copy of the calendar to what a change left at `path`. When it can't, the next sync
    /// does: iCloud lists the file as changed.
    fn keep(&self, place: &Place, path: &str, saved: Option<&Object>) {
        let _ = self.host.with_conn(|conn| {
            let mirror = Mirror {
                addresses: &place.reader.addresses,
                tz: self.here,
                until: calendar::feed_window(&calendar::live_band(conn)?)?.1,
            };
            let saved = saved.map(|o| (o.etag.as_str(), o.text.as_str()));
            calendar_icloud::keep_saved(conn, &place.reader.calendar_id, path, saved, &mirror)
        });
    }
}

/// The event's id and which occurrence of it PM's name for a row says: `uid`, or `uid:start`.
fn which_of(id: &str) -> (&str, Which<'_>) {
    let day = |s: &str| s.len() == 10 && s.parse::<chrono::NaiveDate>().is_ok();
    // `2026-10-12T09:00:00Z` or `2026-10-12`, after a colon.
    for length in [20, 10] {
        let Some(at) = id.len().checked_sub(length + 1).filter(|at| *at > 0) else {
            continue;
        };
        let (Some(uid), Some(":"), Some(place)) = (id.get(..at), id.get(at..=at), id.get(at + 1..))
        else {
            continue;
        };
        let instant = place.ends_with('Z') && DateTime::parse_from_rfc3339(place).is_ok();
        if instant || day(place) {
            return (uid, Which::Occurrence(place));
        }
    }
    (id, Which::Whole)
}

/// Where PM puts a new event: a file named by its id.
fn new_path(place: &Place, uid: &str) -> String {
    format!(
        "{}/{uid}.ics",
        place.collection.path().trim_end_matches('/')
    )
}

fn version_of(held: &Held) -> std::result::Result<Version, Early> {
    Version::of(&held.object.etag).ok_or_else(|| Box::new(held_back(NO_VERSION)))
}

/// The answer to a change that was made: the event as iCloud has it, or none PM can read (the caller
/// looks).
fn saved(place: &Place, now: Option<&Object>, which: Which, sent: &Map<String, Value>) -> Sent {
    match now.and_then(|object| place.reader.read(object, which)) {
        Some(mut event) => {
            as_sent(&mut event, sent);
            done(event, None)
        }
        None => Ok(answer(Verdict::Ok, String::new(), None)),
    }
}

fn gone() -> Early {
    Box::new(Ok(answer(Verdict::Gone, String::new(), None)))
}

fn refused(why: Refusal) -> Sent {
    held_back(&why.to_string())
}

fn local(why: &str) -> Sent {
    Err(NoAnswer::Unsent {
        error: Error::Other(why.into()),
        why: Unsent::Local,
    })
}

/// A request that changed nothing: a read that failed, or a write Apple turned away unread.
fn not_sent(e: DavError) -> Early {
    if matches!(e, DavError::Busy(_)) {
        return Box::new(Ok(answer(Verdict::RateLimited, String::new(), None)));
    }
    let why = match e {
        DavError::SignedOut => Unsent::SignIn,
        DavError::Offline => Unsent::Offline,
        _ => Unsent::Local,
    };
    Box::new(Err(NoAnswer::Unsent {
        error: e.into(),
        why,
    }))
}

/// iCloud's status for a request it didn't do, as Google would say it.
fn status_reply(status: u16, write: bool) -> Reply {
    let verdict = match status {
        412 => Verdict::Conflict,
        404 | 410 => Verdict::Gone,
        403 => Verdict::ReadOnly,
        500..=599 => Verdict::ServerError,
        status => Verdict::Other(status, String::new()),
    };
    Reply {
        maybe_applied: write && verdict == Verdict::ServerError,
        verdict,
        body: String::new(),
        date: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rows_name_says_which_occurrence() {
        for (id, uid, place) in [
            ("A-1", "A-1", None),
            ("A-1:2026-10-12", "A-1", Some("2026-10-12")),
            (
                "a:b@example.com:2026-10-12T09:00:00Z",
                "a:b@example.com",
                Some("2026-10-12T09:00:00Z"),
            ),
            ("2026-10-12", "2026-10-12", None),
            (":2026-10-12", ":2026-10-12", None),
            ("A-1:2026-13-12", "A-1:2026-13-12", None),
            ("é:2026-10-12", "é", Some("2026-10-12")),
        ] {
            let which = place.map_or(Which::Whole, Which::Occurrence);
            assert_eq!(which_of(id), (uid, which), "{id}");
        }
    }
}
