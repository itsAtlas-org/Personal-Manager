// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Reading Apple (iCloud) calendars: which calendars an account has, keeping PM's copy of each one's
//! event files up to date, and reading that copy as a listing for the calendar mirror. Nothing here
//! changes anything at iCloud: the only requests are PROPFIND, REPORT and GET ([`crate::dav`]). An event
//! the user changes goes out from `commands/calendar_edit/icloud_events.rs`, which hands back what it saved
//! ([`keep_saved`]).
//!
//! **Why PM keeps a copy.** iCloud answers "what changed since this token" (RFC 6578), but the mirror
//! ([`crate::calendar::replace_band`]) needs a whole listing: a change list fed to it would delete
//! everything it didn't name. So the changes go into `icloud_calendar_objects`, and the mirror is
//! written from all of the copy through the path a subscription takes. Later months are expanded from
//! the copy with no download.
//!
//! **The rules a pass keeps:**
//!
//! - **The token is kept only when every listed object was read, reported gone or given up on** (next),
//!   and never without its objects (a row count that disagrees with the table drops it and lists from
//!   nothing). What was read is stored round by round under the token the pass began with, so a pass
//!   that is cut off costs nothing: the next one lists the same changes and skips what it holds by its
//!   version.
//! - **An object iCloud lists and won't give is given up on** after a few passes, by the rule the
//!   contacts keep ([`crate::dav::unread`]): it is marked `skipped` at the version it failed at, and
//!   asked for again when that changes and in the weekly full listing.
//! - **Absence means deleted only when iCloud said so**: a 404 in a change list, or a complete full
//!   listing that left it out. A listing cut short (507) is continued from its token, never taken as
//!   the whole, and one that names nothing at all, not even the calendar itself, is no listing.
//! - **Something PM can't read is not deleted.** A new version that is over 1 MiB, or that PM can't
//!   parse, leaves the version PM had, and is asked for again in the same way. A pass that
//!   first meets an object iCloud won't give takes nothing away: it may be an event that only moved to
//!   a new file. What went is listed again by the next pass, which does take it away.
//! - **A pass writes only over the copy it began with.** The calendar can be unticked, removed, and
//!   ticked or linked again, while iCloud answers, which drops the copy; what the pass worked out no
//!   longer fits it then, so nothing is written and the next sync lists the calendar afresh ([`Mark`]).
//! - **The DB guard is never held across an `.await`**, and nothing is written into another vault than
//!   the pass began in ([`Db`]).
//! - **Nothing an event says reaches an error or a log.**

use std::collections::{BTreeMap, BTreeSet, HashSet};

use chrono::{DateTime, Duration, Utc};
use reqwest::Url;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::calendar::{self, CalendarEvent, CalendarFacts, RawCalendarInput};
use crate::calendar_colours;
use crate::calendar_history;
use crate::dav::client::{Client, DavError, Depth, Read, Transport};
use crate::dav::unread::{self, gave_up, same_etag, Unread};
use crate::dav::{discover, href, items, xml};
use crate::error::{Error, Result};
/// What the calendar sync (and its tests) take from the account, so that they name the address book's
/// modules nowhere themselves (the contacts write fence, INVARIANTS.md I-40).
pub use crate::icloud_accounts::{
    calendar_source_id, client_for, has_calendar, register_calendar_list, CALENDAR_ID_PREFIX,
    PROVIDER,
};
#[cfg(test)]
pub(crate) use crate::icloud_accounts::{
    record_calendar_link, record_reconnect, settle_calendar_removed,
};
use crate::ics;

/// The cursor's format. Another version reads as none, and the home is found again.
const CURSOR_VERSION: u32 = 1;
/// A full listing is owed once the last one is this old, and so is another look at the account's home
/// and addresses.
const FULL_AFTER_DAYS: i64 = 7;
/// The largest event file PM keeps: what [`calendar_history::unpack`] will read back.
const MAX_OBJECT_BYTES: usize = 1 << 20;
/// Objects asked for before their text is packed and dropped.
const ROUND: usize = 200;
/// How many objects PM holds are asked for when iCloud gave none of those a pass wanted.
const OTHERS: usize = 3;
/// The most objects one calendar's listing may name.
const LISTED_MAX: usize = 100_000;
/// The most times a cut-short listing is continued.
const CONTINUE_MAX: usize = 100;

/// Why a read of iCloud didn't finish.
#[derive(Debug)]
pub enum Fail {
    /// The request: offline, signed out, busy, or an answer PM has no use for.
    Dav(DavError),
    /// PM's own side (the store).
    Store(Error),
}

impl From<DavError> for Fail {
    fn from(e: DavError) -> Self {
        Fail::Dav(e)
    }
}

impl From<Error> for Fail {
    fn from(e: Error) -> Self {
        Fail::Store(e)
    }
}

impl From<rusqlite::Error> for Fail {
    fn from(e: rusqlite::Error) -> Self {
        Fail::Store(e.into())
    }
}

impl From<Fail> for Error {
    fn from(fail: Fail) -> Self {
        match fail {
            Fail::Dav(e) => e.into(),
            Fail::Store(e) => e,
        }
    }
}

/// The store a pass writes to. The app's holds the DB guard for one call and refuses another
/// vault's; a test's is a plain connection.
pub trait Db {
    fn with<R>(&self, f: impl FnOnce(&Connection) -> Result<R>) -> Result<R>;
}

// --- the account: its home and its addresses -------------------------------------------------------------

/// What PM remembers about an account's calendars, in its connector row's `cursor` (device class: a
/// missing or stale one is found again).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    icloud: u32,
    /// The calendar home, on the host that serves it.
    pub home: String,
    /// The addresses that are you on a guest list: Apple's, and the Apple ID. Lowercased.
    pub addresses: Vec<String>,
    /// When Apple was last asked for the two above.
    #[serde(default)]
    pub found_at: Option<String>,
}

/// Whether what was done at `at` (or never) is a week old.
fn aged(at: Option<&str>, now: DateTime<Utc>) -> bool {
    at.and_then(|at| DateTime::parse_from_rfc3339(at).ok())
        .is_none_or(|at| now - at.with_timezone(&Utc) >= Duration::days(FULL_AFTER_DAYS))
}

impl Account {
    fn found(apple_id: &str, home: &discover::CalendarHome) -> Account {
        let mut addresses: BTreeSet<String> = home.addresses.iter().cloned().collect();
        addresses.insert(apple_id.to_lowercase());
        Account {
            icloud: CURSOR_VERSION,
            home: home.url.to_string(),
            addresses: addresses.into_iter().collect(),
            found_at: Some(Utc::now().to_rfc3339()),
        }
    }

    /// Whether Apple is due to be asked for the home and the addresses again: you can add an address,
    /// and an old home may go on answering after the account moved.
    pub fn due_a_look(&self) -> bool {
        aged(self.found_at.as_deref(), Utc::now())
    }

    /// The home as a URL the password may go to.
    pub fn home_url(&self) -> Option<Url> {
        href::resolve(&Url::parse(discover::CALENDAR_ROOT).ok()?, &self.home)
    }

    /// The URL of the calendar `remote_id` names (its last path segment).
    pub fn collection_url(&self, remote_id: &str) -> Option<Url> {
        let home = self.home_url()?;
        let path = format!("{}/{remote_id}/", home.path().trim_end_matches('/'));
        href::url_on(&home, &path)
    }
}

/// The account a connector row holds, `None` when it has none PM can read.
pub fn load_account(conn: &Connection, source_id: &str) -> Result<Option<Account>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT cursor FROM connector_sources WHERE id = ?1",
            params![source_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    Ok(raw
        .and_then(|raw| serde_json::from_str::<Account>(&raw).ok())
        .filter(|a| a.icloud == CURSOR_VERSION))
}

/// Keep what Apple said of the account. A home at another path (not only on another host) serves its
/// files at other paths too: a change list from an old token would add them beside the copies' own, so
/// the copies' tokens go, and the next sync of each lists it whole.
pub fn save_account(conn: &Connection, source_id: &str, account: &Account) -> Result<()> {
    let path = |a: &Account| a.home_url().map(|home| href::comparable(home.path()));
    if load_account(conn, source_id)?.is_some_and(|before| path(&before) != path(account)) {
        conn.execute(
            "UPDATE icloud_calendar_state SET sync_token = NULL \
              WHERE calendar_id IN (SELECT id FROM calendars WHERE source_id = ?1)",
            params![source_id],
        )?;
    }
    let raw = serde_json::to_string(account)
        .map_err(|_| Error::Other("PM couldn't save the calendar account.".into()))?;
    conn.execute(
        "UPDATE connector_sources SET cursor = ?2 WHERE id = ?1",
        params![source_id, raw],
    )?;
    Ok(())
}

// --- the calendar list -----------------------------------------------------------------------------------

/// One calendar iCloud lists.
pub struct Listed {
    pub input: RawCalendarInput,
    /// What moves when anything in the calendar does (its ctag and sync token), for the change
    /// check. Empty when iCloud gives neither.
    pub version: String,
}

/// An account's calendars.
pub struct Listing {
    pub calendars: Vec<Listed>,
    /// Every entry of the home was understood, so a calendar PM has that isn't here is gone.
    pub complete: bool,
}

/// The colour of the calendar at `collection`, `None` when iCloud names none.
pub async fn colour_at<T: Transport>(
    client: &Client<T>,
    collection: &Url,
) -> std::result::Result<Option<String>, DavError> {
    let body = xml::calendars_request();
    let (found, _) = discover::propfind(client, collection, Depth::Zero, &body).await?;
    let its_own = found.responses.into_iter().next();
    let colour = its_own.and_then(|r| r.props.color);
    Ok(colour.as_deref().and_then(calendar_colours::icloud))
}

/// The event calendars in `home`: a collection that is a calendar and holds events. A list of
/// reminders (`VTODO` only), the invitation inbox and a subscribed calendar are left out.
pub async fn list_calendars<T: Transport>(
    client: &Client<T>,
    home: &Url,
) -> std::result::Result<Listing, DavError> {
    let body = xml::calendars_request();
    let (found, at) = discover::propfind(client, home, Depth::One, &body).await?;
    let own = href::comparable(at.path());
    let mut calendars = Vec::new();
    let mut complete = true;
    for r in found.responses {
        let Some(path) = href::path_on(&at, &r.href) else {
            complete = false;
            continue;
        };
        let key = href::comparable(&path);
        if key == own {
            continue;
        }
        if !r.props.has_resource_type {
            complete = false;
            continue;
        }
        let holds_events =
            r.props.components.is_empty() || r.props.components.iter().any(|c| c == "VEVENT");
        if !r.props.is_calendar || !holds_events {
            continue;
        }
        let Some(remote_id) = path.trim_end_matches('/').rsplit('/').next() else {
            continue;
        };
        let version = match (&r.props.ctag, &r.props.sync_token) {
            (None, None) => String::new(),
            (ctag, token) => format!(
                "{}|{}",
                ctag.as_deref().unwrap_or_default(),
                token.as_deref().unwrap_or_default()
            ),
        };
        // In Google's words for it, which the editing gate reads. A shared calendar may be there to
        // read only. One that says nothing is the account's to try, and iCloud refuses what it won't
        // have.
        let role = match r.props.may_write {
            Some(true) => "owner",
            Some(false) => "reader",
            None => "writer",
        };
        calendars.push(Listed {
            input: RawCalendarInput {
                remote_id: remote_id.to_string(),
                name: r
                    .props
                    .display_name
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| "Calendar".to_string()),
                color: r.props.color.as_deref().and_then(calendar_colours::icloud),
                is_primary: false,
                facts: CalendarFacts {
                    access_role: Some(role.to_string()),
                    ..CalendarFacts::default()
                },
            },
            version,
        });
    }
    // No calendar at all reads as an answer PM didn't follow, not as every calendar deleted: iCloud
    // keeps at least one, and PM drops the choices made on a calendar it takes for gone.
    complete &= !calendars.is_empty();
    Ok(Listing {
        calendars,
        complete,
    })
}

/// Find the account's calendar home and list it: linking, and whenever the home PM has stops
/// answering.
pub async fn discover_calendars<T: Transport>(
    client: &Client<T>,
    apple_id: &str,
) -> std::result::Result<(Account, Listing), DavError> {
    let home = discover::calendar_home(client).await?;
    let listing = list_calendars(client, &home.url).await?;
    Ok((Account::found(apple_id, &home), listing))
}

/// Whether what the home PM remembers answered can mean that the calendars are served from somewhere
/// else now.
fn may_have_moved(e: DavError) -> bool {
    matches!(
        e,
        DavError::Status(301 | 403 | 404 | 410)
            | DavError::BadRedirect
            | DavError::HostRefused
            | DavError::Unreadable
    )
}

/// The list from the home PM remembers, finding the home again when there is none, it no longer
/// answers as a home does, or `look_again` says to (a weekly look, or a home that has been silent a
/// few times). The account comes back with it when PM looked, to be saved.
pub async fn refresh_calendars<T: Transport>(
    client: &Client<T>,
    apple_id: &str,
    known: Option<&Account>,
    look_again: bool,
) -> std::result::Result<(Option<Account>, Listing), DavError> {
    let home = known.and_then(Account::home_url);
    if let Some(home) = home.as_ref().filter(|_| !look_again) {
        match list_calendars(client, home).await {
            // A home with nothing in it isn't one iCloud serves an account from.
            Ok(listing) if listing.calendars.is_empty() => {}
            Ok(listing) => return Ok((None, listing)),
            Err(e) if may_have_moved(e) => {}
            Err(e) => return Err(e),
        }
    }
    let looked = match discover_calendars(client, apple_id).await {
        Ok((account, listing)) => return Ok((Some(account), listing)),
        Err(e) => e,
    };
    match known.zip(home).filter(|_| look_again) {
        // The look nothing had called for failed in a way of its own, and the home PM has may still
        // answer. Then it is tomorrow's: each look costs more requests than the list.
        Some((known, home)) if !ends_the_turn(looked) => {
            let listing = list_calendars(client, &home).await?;
            let tomorrow = Utc::now() - Duration::days(FULL_AFTER_DAYS - 1);
            let account = Account {
                found_at: Some(tomorrow.to_rfc3339()),
                ..known.clone()
            };
            Ok((Some(account), listing))
        }
        _ => Err(looked),
    }
}

/// Whether a failure is the whole account's (signed out, busy, no connection), so that nothing more is
/// asked of Apple for now.
pub fn ends_the_turn(e: DavError) -> bool {
    matches!(
        e,
        DavError::SignedOut | DavError::Busy(_) | DavError::Offline
    )
}

// --- one calendar's copy ----------------------------------------------------------------------------------

/// A listed object: its path and version.
struct Entry {
    path: String,
    etag: Option<String>,
}

/// What a calendar said is there, and what went.
struct Changes {
    entries: Vec<Entry>,
    gone: Vec<String>,
    /// Where the next change list starts. `None` for a Depth 1 PROPFIND, which has none.
    token: Option<String>,
    /// `entries` is the whole calendar.
    full: bool,
    /// The URL that answered, after any redirect: where the objects are read from.
    at: Url,
}

/// What an answer said of the answer itself.
struct Shape {
    /// It is a part of the list, to be continued.
    cut_short: bool,
    /// The calendar is among what it names, as iCloud has it in every whole listing.
    names_itself: bool,
}

/// A multistatus's objects: only those directly in the collection (its own entry is dropped, as
/// [`items::items_in`] does), each once.
fn entries_of(
    collection: &Url,
    ms: &xml::Multistatus,
    entries: &mut BTreeMap<String, Entry>,
    gone: &mut BTreeMap<String, String>,
) -> Shape {
    let own = href::comparable(collection.path());
    let hrefs: Vec<String> = ms.responses.iter().map(|r| r.href.clone()).collect();
    let keep: BTreeMap<String, String> = items::items_in(collection, &hrefs)
        .into_iter()
        .map(|p| (href::comparable(&p), p))
        .collect();
    let mut shape = Shape {
        cut_short: false,
        names_itself: false,
    };
    for r in &ms.responses {
        // A 507 on a response says the answer is a part of the list (RFC 6578 section 3.6).
        if r.status == Some(507) {
            shape.cut_short = true;
            continue;
        }
        let Some(path) = href::path_on(collection, &r.href) else {
            continue;
        };
        let key = href::comparable(&path);
        shape.names_itself |= key == own;
        let Some(path) = keep.get(&key) else {
            continue;
        };
        if r.status == Some(404) {
            entries.remove(&key);
            gone.insert(key, path.clone());
        } else {
            gone.remove(&key);
            entries.insert(
                key,
                Entry {
                    path: path.clone(),
                    etag: r.props.etag.clone(),
                },
            );
        }
    }
    shape
}

/// The sync-collection REPORT from `token` (everything for none), continued while iCloud cuts it
/// short. `None` when iCloud won't give a change list from there.
async fn sync_collection<T: Transport>(
    client: &Client<T>,
    collection: &Url,
    token: Option<&str>,
) -> std::result::Result<Option<Changes>, DavError> {
    let mut entries = BTreeMap::new();
    let mut gone = BTreeMap::new();
    let mut names_itself = false;
    let mut from = token.map(str::to_string);
    for _ in 0..CONTINUE_MAX {
        let body = xml::sync_request(from.as_deref());
        let read = Read::Report {
            depth: None,
            items: false,
        };
        let answer = client.read(read, collection, Some(&body)).await?;
        if !answer.is_multistatus() {
            return match answer.status {
                403 | 409 | 412 | 507 => Ok(None),
                400 | 410 if from.is_some() => Ok(None),
                _ if answer.stale_token => Ok(None),
                status => Err(DavError::Status(status)),
            };
        }
        let ms = xml::parse_multistatus(&answer.body).map_err(|_| DavError::Unreadable)?;
        let shape = entries_of(&answer.url, &ms, &mut entries, &mut gone);
        names_itself |= shape.names_itself;
        let next = ms.sync_token.filter(|t| !t.is_empty());
        if entries.len() + gone.len() > LISTED_MAX {
            return Err(DavError::TooLarge);
        }
        if !shape.cut_short {
            // Nothing at all isn't an empty calendar, which names itself: read as one, it would
            // delete every event and keep a token that never brings them back.
            if token.is_none() && !names_itself && entries.is_empty() {
                return Err(DavError::Unreadable);
            }
            return Ok(Some(Changes {
                entries: entries.into_values().collect(),
                gone: gone.into_values().collect(),
                token: next,
                full: token.is_none(),
                at: answer.url,
            }));
        }
        if next.is_none() || next == from {
            return Err(DavError::Unreadable);
        }
        from = next;
    }
    Err(DavError::TooLarge)
}

/// Every object's version by a Depth 1 PROPFIND: the list of last resort. It has no token.
async fn versions<T: Transport>(
    client: &Client<T>,
    collection: &Url,
) -> std::result::Result<Changes, DavError> {
    let body = xml::versions_request();
    let answer = client
        .read(Read::Propfind(Depth::One), collection, Some(&body))
        .await?;
    if !answer.is_multistatus() {
        return Err(DavError::Status(answer.status));
    }
    let ms = xml::parse_multistatus(&answer.body).map_err(|_| DavError::Unreadable)?;
    let mut entries = BTreeMap::new();
    let mut gone = BTreeMap::new();
    let shape = entries_of(&answer.url, &ms, &mut entries, &mut gone);
    // A part of the calendar read as all of it would take everything it left out for deleted.
    if shape.cut_short || entries.len() > LISTED_MAX {
        return Err(DavError::TooLarge);
    }
    if !shape.names_itself && entries.is_empty() {
        return Err(DavError::Unreadable);
    }
    Ok(Changes {
        entries: entries.into_values().collect(),
        gone: Vec::new(),
        token: None,
        full: true,
        at: answer.url,
    })
}

/// What changed since `token`, or everything when there is none or iCloud won't say from there.
async fn list_changes<T: Transport>(
    client: &Client<T>,
    collection: &Url,
    token: Option<&str>,
) -> std::result::Result<Changes, DavError> {
    if token.is_some() {
        if let Some(changes) = sync_collection(client, collection, token).await? {
            return Ok(changes);
        }
    }
    match sync_collection(client, collection, None).await? {
        Some(changes) => Ok(changes),
        None => versions(client, collection).await,
    }
}

/// Where a calendar's copy stands. No `Debug`: the unread files' paths can name an address.
#[derive(Clone, Default, PartialEq, Eq)]
struct State {
    sync_token: Option<String>,
    objects: i64,
    complete: bool,
    full_at: Option<String>,
    /// The files iCloud lists and doesn't give, those PM gave up on among them.
    unread: Vec<Unread>,
}

/// An object PM holds: its path as stored, and its version.
struct Held {
    path: String,
    etag: String,
    /// The latest version wasn't usable, or was never given.
    skipped: bool,
    /// PM has a version of it to show.
    usable: bool,
}

fn read_state(conn: &Connection, calendar_id: &str) -> Result<Option<State>> {
    Ok(conn
        .query_row(
            "SELECT sync_token, objects, complete, full_at, unread FROM icloud_calendar_state \
              WHERE calendar_id = ?1",
            params![calendar_id],
            |r| {
                Ok(State {
                    sync_token: r.get(0)?,
                    objects: r.get(1)?,
                    complete: r.get(2)?,
                    full_at: r.get(3)?,
                    unread: r
                        .get::<_, Option<String>>(4)?
                        .and_then(|json| serde_json::from_str(&json).ok())
                        .unwrap_or_default(),
                })
            },
        )
        .optional()?)
}

/// Write where the copy stands; its row count is taken from the table here.
fn write_state(conn: &Connection, calendar_id: &str, state: &State) -> Result<()> {
    let unread = (!state.unread.is_empty())
        .then(|| serde_json::to_string(&state.unread))
        .transpose()
        .map_err(|_| Error::Other("PM couldn't save where a calendar stands.".into()))?;
    conn.execute(
        "INSERT INTO icloud_calendar_state\
             (calendar_id, sync_token, objects, complete, full_at, unread) \
         VALUES (?1, ?2, (SELECT COUNT(*) FROM icloud_calendar_objects WHERE calendar_id = ?1), \
                 ?3, ?4, ?5) \
         ON CONFLICT(calendar_id) DO UPDATE SET sync_token = excluded.sync_token, \
             objects = excluded.objects, complete = excluded.complete, \
             full_at = excluded.full_at, unread = excluded.unread",
        params![
            calendar_id,
            state.sync_token,
            state.complete,
            state.full_at,
            unread
        ],
    )?;
    Ok(())
}

/// The copy as a pass last saw it: where it stands and how many objects it holds. What a pass writes
/// is worked out from these, so when either is another by the time it writes, the copy was dropped
/// while iCloud answered, and may have been started again.
#[derive(PartialEq, Eq)]
struct Mark {
    state: Option<State>,
    rows: i64,
}

impl Mark {
    fn read(conn: &Connection, calendar_id: &str) -> Result<Mark> {
        Ok(Mark {
            state: read_state(conn, calendar_id)?,
            rows: conn.query_row(
                "SELECT COUNT(*) FROM icloud_calendar_objects WHERE calendar_id = ?1",
                params![calendar_id],
                |r| r.get(0),
            )?,
        })
    }

    /// Run `write` in one transaction, if the calendar is still ticked and its copy is as this mark
    /// has it, and take the mark again. `false`: it isn't, or `write` found the copy moved on by a
    /// `false` of its own, and nothing was written.
    fn write<D: Db>(
        &mut self,
        db: &D,
        calendar_id: &str,
        write: impl FnOnce(&Connection) -> Result<bool>,
    ) -> Result<bool> {
        db.with(|conn| {
            let ticked: bool = conn
                .query_row(
                    "SELECT selected FROM calendars WHERE id = ?1",
                    params![calendar_id],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(false);
            if !ticked || Mark::read(conn, calendar_id)? != *self {
                return Ok(false);
            }
            let tx = conn.unchecked_transaction()?;
            if !write(&tx)? {
                return Ok(false);
            }
            *self = Mark::read(&tx, calendar_id)?;
            tx.commit()?;
            Ok(true)
        })
    }
}

fn read_held(conn: &Connection, calendar_id: &str) -> Result<BTreeMap<String, Held>> {
    let mut stmt = conn.prepare(
        "SELECT href, etag, skipped, data IS NOT NULL FROM icloud_calendar_objects \
          WHERE calendar_id = ?1",
    )?;
    let rows = stmt
        .query_map(params![calendar_id], |r| {
            Ok(Held {
                path: r.get(0)?,
                etag: r.get(1)?,
                skipped: r.get(2)?,
                usable: r.get(3)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|h| (href::comparable(&h.path), h))
        .collect())
}

/// One object read from iCloud, ready to store.
struct Fetched {
    path: String,
    etag: String,
    /// The packed text and its event's UID; `None` when this version is one PM can't use.
    usable: Option<(Vec<u8>, Option<String>)>,
}

/// The UID of the object stored at `path`.
fn uid_at(conn: &Connection, calendar_id: &str, path: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT uid FROM icloud_calendar_objects WHERE calendar_id = ?1 AND href = ?2",
            params![calendar_id, path],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten())
}

/// The version of the object stored at `path`, `None` when there is none.
fn etag_at(conn: &Connection, calendar_id: &str, path: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT etag FROM icloud_calendar_objects WHERE calendar_id = ?1 AND href = ?2",
            params![calendar_id, path],
            |r| r.get(0),
        )
        .optional()?)
}

/// The path of the one object that holds the event `uid`, as PM's copy has it. `Err` with the words for
/// the user when no object does, or more than one: a change to one of them would leave the others.
pub fn path_of(
    conn: &Connection,
    calendar_id: &str,
    uid: &str,
) -> Result<std::result::Result<String, &'static str>> {
    let mut stmt = conn.prepare(
        "SELECT href FROM icloud_calendar_objects \
          WHERE calendar_id = ?1 AND uid = ?2 AND data IS NOT NULL LIMIT 2",
    )?;
    let paths = stmt
        .query_map(params![calendar_id, uid], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(match paths.as_slice() {
        [path] => Ok(path.clone()),
        [] => Err("PM doesn't have this event's file from iCloud yet. Try again in a moment."),
        _ => Err(
            "iCloud keeps this event in more than one file, so PM leaves it alone. Change it in \
                  Apple's Calendar.",
        ),
    })
}

/// Every event file PM has of a calendar whose UID is one `wanted` takes: its version and its text.
pub fn kept_objects(
    conn: &Connection,
    calendar_id: &str,
    wanted: impl Fn(&str) -> bool,
) -> Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT uid, etag, data FROM icloud_calendar_objects \
          WHERE calendar_id = ?1 AND uid IS NOT NULL AND data IS NOT NULL",
    )?;
    let mut rows = stmt.query(params![calendar_id])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        if !wanted(&row.get::<_, String>(0)?) {
            continue;
        }
        if let Some(text) = calendar_history::unpack(&row.get::<_, Vec<u8>>(2)?) {
            out.push((row.get(1)?, text));
        }
    }
    Ok(out)
}

/// What a change PM just made left at `path`: the object as iCloud holds it now, or `None` for one PM
/// deleted. Into the copy at once, with the event's rows at every date, so that nothing written from
/// the copy before the next pass puts the old version back. Nothing for a calendar with no copy.
pub fn keep_saved(
    conn: &Connection,
    calendar_id: &str,
    path: &str,
    saved: Option<(&str, &str)>,
    mirror: &Mirror<'_>,
) -> Result<()> {
    let ticked: bool = conn
        .query_row(
            "SELECT selected FROM calendars WHERE id = ?1",
            params![calendar_id],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(false);
    let Some(state) = read_state(conn, calendar_id)?.filter(|_| ticked) else {
        return Ok(());
    };
    let tx = conn.unchecked_transaction()?;
    let mut touched = BTreeSet::new();
    match saved {
        Some((etag, text)) => {
            let facts = (text.len() <= MAX_OBJECT_BYTES)
                .then(|| ics::read_object(text, mirror.tz))
                .flatten();
            let object = Fetched {
                path: path.to_string(),
                etag: etag.to_string(),
                usable: facts.map(|f| (calendar_history::pack(text), f.uid)),
            };
            store_object(&tx, calendar_id, path, &object, &mut touched)?;
        }
        None => {
            touched.extend(uid_at(&tx, calendar_id, path)?);
            tx.execute(
                "DELETE FROM icloud_calendar_objects WHERE calendar_id = ?1 AND href = ?2",
                params![calendar_id, path],
            )?;
        }
    }
    settle_touched(&tx, calendar_id, &touched, mirror)?;
    write_state(&tx, calendar_id, &state)?;
    tx.commit()?;
    Ok(())
}

/// Store one object at `path`, noting in `touched` the UIDs whose events may have changed by it.
fn store_object(
    conn: &Connection,
    calendar_id: &str,
    path: &str,
    object: &Fetched,
    touched: &mut BTreeSet<String>,
) -> Result<()> {
    let Some((data, uid)) = &object.usable else {
        return skip_object(conn, calendar_id, path, &object.etag);
    };
    touched.extend(uid_at(conn, calendar_id, path)?);
    touched.extend(uid.clone());
    conn.execute(
        "INSERT INTO icloud_calendar_objects(calendar_id, href, etag, uid, data, skipped) \
         VALUES (?1, ?2, ?3, ?4, ?5, 0) \
         ON CONFLICT(calendar_id, href) DO UPDATE SET etag = excluded.etag, \
             uid = excluded.uid, data = excluded.data, skipped = 0",
        params![calendar_id, path, object.etag, uid, data],
    )?;
    Ok(())
}

/// Note that the object at `path` has a version PM can't have. The one PM had stays: what it can't
/// read is not deleted.
fn skip_object(conn: &Connection, calendar_id: &str, path: &str, etag: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO icloud_calendar_objects(calendar_id, href, etag, skipped) \
         VALUES (?1, ?2, ?3, 1) \
         ON CONFLICT(calendar_id, href) DO UPDATE SET etag = excluded.etag, skipped = 1",
        params![calendar_id, path, etag],
    )?;
    Ok(())
}

/// How a pass over one calendar ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Passed {
    /// Every listed object was read, reported gone or given up on, so the new token was kept.
    Whole,
    /// Some weren't. What was read is stored, and the next pass asks for the rest.
    SomeUnread,
    /// The copy the pass began with was dropped while iCloud answered (unticked or removed, and
    /// perhaps ticked or linked again since), so the rest was written nowhere. The next sync lists
    /// the calendar afresh.
    Superseded,
}

/// How the mirror shows a calendar's events, for the rows a pass brings up to date as it goes.
pub struct Mirror<'a> {
    /// The addresses that are you.
    pub addresses: &'a [String],
    /// The user's zone.
    pub tz: chrono_tz::Tz,
    /// The end of what the mirror holds live.
    pub until: DateTime<Utc>,
}

/// Bring one calendar's copy up to date from `collection`: what changed since its token, or
/// everything when there is none, it is a week old, iCloud refuses it or the copy doesn't match it.
/// A changed or deleted event's rows in the mirror are brought to what it is now in the same
/// transaction that stores the change, so a sync that stops right after leaves neither its old rows
/// nor a gap where it was. Events that are new to the mirror wait for the caller to write it.
///
/// What was read is stored round by round, so an `Err` can leave the copy part-way ([`is_partial`]):
/// the caller writes the mirror from it then too.
pub async fn sync<D: Db, T: Transport>(
    db: &D,
    client: &Client<T>,
    calendar_id: &str,
    collection: &Url,
    mirror: &Mirror<'_>,
) -> std::result::Result<Passed, Fail> {
    let (mut mark, held) = db.with(|c| {
        calendar::name_rows_by_event(c, calendar_id)?;
        Ok((Mark::read(c, calendar_id)?, read_held(c, calendar_id)?))
    })?;
    let before = mark.state.clone().unwrap_or_default();
    let now = Utc::now();
    // A token without its objects would leave the mirror empty for good.
    let whole_copy = before.objects == held.len() as i64;
    // The weekly full listing, which also asks once more for what PM couldn't have.
    let weekly = aged(before.full_at.as_deref(), now);
    let token = before.sync_token.clone().filter(|_| whole_copy && !weekly);
    let changes = list_changes(client, collection, token.as_deref()).await?;
    let at = &changes.at;

    let mut listed: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut to_read = Vec::new();
    for entry in &changes.entries {
        let key = href::comparable(&entry.path);
        let etag = entry.etag.clone().filter(|e| !e.is_empty());
        let same = held
            .get(&key)
            .is_some_and(|h| same_etag(Some(&h.etag), etag.as_deref()));
        if !same || (weekly && held.get(&key).is_some_and(|h| h.skipped)) {
            to_read.push(entry.path.clone());
        }
        listed.insert(key, etag);
    }
    let version_of = |path: &str| listed.get(&href::comparable(path)).cloned().flatten();
    // The path an object is stored under: the one it came by first.
    let stored_path = |path: &str| {
        held.get(&href::comparable(path))
            .map_or_else(|| path.to_string(), |h| h.path.clone())
    };
    let mut gone: BTreeSet<String> = changes.gone.iter().map(|p| href::comparable(p)).collect();
    if changes.full {
        gone.extend(held.keys().filter(|k| !listed.contains_key(*k)).cloned());
    }

    // Until the pass is whole the copy starts again from where this one did.
    let part_way = State {
        sync_token: token.filter(|_| !changes.full),
        complete: false,
        ..before.clone()
    };
    let mut failed: Vec<String> = Vec::new();
    // Whether iCloud gave PM any object, and whether it said it was busy for one.
    let (mut gives, mut busy) = (false, false);
    let (mut unknown_zones, mut unread_rules) = (0, 0);
    for round in to_read.chunks(ROUND) {
        let got = items::read_objects(client, at, round).await?;
        gives |= !got.read.is_empty();
        busy |= got.busy > 0;
        gone.extend(got.gone.iter().map(|p| href::comparable(p)));
        failed.extend(got.failed);
        let mut fetched = Vec::new();
        for item in got.read {
            let facts = (item.data.len() <= MAX_OBJECT_BYTES)
                .then(|| ics::read_object(&item.data, mirror.tz))
                .flatten();
            unknown_zones += facts.as_ref().map_or(0, |f| f.unknown_zones);
            unread_rules += facts.as_ref().map_or(0, |f| f.unread_rules);
            fetched.push(Fetched {
                usable: facts.map(|f| (calendar_history::pack(&item.data), f.uid)),
                etag: item
                    .etag
                    .filter(|e| !e.is_empty())
                    .or_else(|| version_of(&item.path))
                    .unwrap_or_default(),
                path: item.path,
            });
        }
        if fetched.is_empty() {
            continue;
        }
        let stored = mark.write(db, calendar_id, |tx| {
            let mut touched = BTreeSet::new();
            for object in &fetched {
                let path = stored_path(&object.path);
                // Saved by PM while iCloud answered ([`keep_saved`]): what was read may be from
                // before that, so the calendar is listed again rather than put back.
                let began_at = held.get(&href::comparable(&path)).map(|h| h.etag.as_str());
                let now = etag_at(tx, calendar_id, &path)?;
                if now.as_deref() != began_at && now.as_deref() != Some(object.etag.as_str()) {
                    return Ok(false);
                }
                store_object(tx, calendar_id, &path, object, &mut touched)?;
            }
            settle_touched(tx, calendar_id, &touched, mirror)?;
            write_state(tx, calendar_id, &part_way)?;
            Ok(true)
        })?;
        if !stored {
            return Ok(Passed::Superseded);
        }
    }
    if unknown_zones + unread_rules > 0 {
        eprintln!(
            "calendar: {unknown_zones} iCloud event times name a zone PM doesn't know (read in \
             yours), and {unread_rules} events repeat by a rule it can't follow (only the first is \
             shown)"
        );
    }

    // Whose trouble the failures are: the files' own only if iCloud is giving PM others.
    let asked: HashSet<String> = to_read.iter().map(|p| href::comparable(p)).collect();
    if !failed.is_empty() && !gives {
        let usable = held
            .iter()
            .filter(|(key, h)| !h.skipped && !gone.contains(*key))
            .map(|(_, h)| h.path.clone());
        // A few, in one request: one that has gone bad unchanged mustn't speak for all of iCloud.
        let others: Vec<String> = unread::others(usable, &asked, &before.unread)
            .take(OTHERS)
            .collect();
        if !others.is_empty() {
            let got = items::read_objects(client, at, &others).await?;
            gives = !got.read.is_empty();
            // Busy for everything is Apple's. With nothing else to ask for, this pass can't tell: the
            // calendar is tried again by itself, and the account's others go on.
            if !gives && busy {
                return Err(DavError::Busy(client.asked_to_wait()).into());
            }
        }
    }
    let unread = unread::unread_after(
        &before.unread,
        failed.iter().map(|p| (p.clone(), version_of(p))).collect(),
        gives && failed.len() <= items::FEW,
        |path| {
            let key = href::comparable(path);
            !asked.contains(&key) && !gone.contains(&key)
        },
    );
    let trying: Vec<Option<&Held>> = failed
        .iter()
        .filter(|p| !gave_up(&unread, p))
        .map(|p| held.get(&href::comparable(p)))
        .collect();
    let whole = trying.is_empty();
    // While PM still tries for a file it has nothing of, the copy can't say what isn't there.
    let complete = trying.iter().all(|h| h.is_some_and(|h| h.usable));
    // Such a file, met for the first time, may be an event that only moved to a new name: what went
    // stays for this pass. The token isn't kept, so the next one lists it again, and by then the
    // file is remembered (its row, below) and holds nothing back.
    let hold = trying.iter().any(|h| h.is_none());
    if whole && !failed.is_empty() {
        eprintln!(
            "calendar: PM goes on without {} iCloud event files Apple lists and doesn't give",
            failed.len()
        );
    }

    let stored = mark.write(db, calendar_id, |tx| {
        let mut touched = BTreeSet::new();
        for went in gone.iter().filter(|_| !hold).filter_map(|k| held.get(k)) {
            touched.extend(uid_at(tx, calendar_id, &went.path)?);
            tx.execute(
                "DELETE FROM icloud_calendar_objects WHERE calendar_id = ?1 AND href = ?2",
                params![calendar_id, went.path],
            )?;
        }
        for path in &failed {
            if gave_up(&unread, path) {
                let etag = version_of(path).unwrap_or_default();
                skip_object(tx, calendar_id, &stored_path(path), &etag)?;
            } else if !held.contains_key(&href::comparable(path)) {
                skip_object(tx, calendar_id, path, "")?;
            }
        }
        settle_touched(tx, calendar_id, &touched, mirror)?;
        let state = if whole {
            State {
                sync_token: changes.token.clone(),
                // One listed in full for another reason (a refused token, or a calendar that gives
                // none) leaves the weekly one due when it was.
                full_at: if weekly {
                    Some(now.to_rfc3339())
                } else {
                    before.full_at.clone()
                },
                ..State::default()
            }
        } else {
            part_way
        };
        let state = State {
            complete,
            unread: unread.clone(),
            ..state
        };
        write_state(tx, calendar_id, &state)?;
        Ok(true)
    })?;
    Ok(match (stored, whole) {
        (false, _) => Passed::Superseded,
        (true, true) => Passed::Whole,
        (true, false) => Passed::SomeUnread,
    })
}

/// Bring the mirror's rows of the `touched` UIDs to what their objects say now. A UID with no object
/// left went, so its rows go at every date; a changed one is judged only as far as it is expanded
/// here (the months loaded further ahead are read again when they are shown).
fn settle_touched(
    conn: &Connection,
    calendar_id: &str,
    touched: &BTreeSet<String>,
    mirror: &Mirror<'_>,
) -> Result<()> {
    // Only what the mirror holds can be stale: a first sync touches everything and holds nothing.
    let mirrored: BTreeSet<String> = calendar::rows_with_uid(conn, calendar_id)?
        .into_iter()
        .map(|row| row.uid)
        .filter(|uid| touched.contains(uid))
        .collect();
    if mirrored.is_empty() {
        return Ok(());
    }
    let mut texts: Vec<Stored> = Vec::new();
    let mut left: HashSet<String> = HashSet::new();
    let mut unreadable: HashSet<String> = HashSet::new();
    let mut stmt = conn.prepare(
        "SELECT uid, data, etag FROM icloud_calendar_objects \
          WHERE calendar_id = ?1 AND uid IS NOT NULL AND data IS NOT NULL",
    )?;
    let mut rows = stmt.query(params![calendar_id])?;
    while let Some(row) = rows.next()? {
        let uid: String = row.get(0)?;
        if !mirrored.contains(&uid) {
            continue;
        }
        match calendar_history::unpack(&row.get::<_, Vec<u8>>(1)?) {
            Some(text) => {
                texts.push(Stored {
                    text,
                    etag: row.get(2)?,
                });
                left.insert(uid);
            }
            None => {
                unreadable.insert(uid);
            }
        }
    }
    let (changed, gone): (Vec<String>, Vec<String>) = mirrored
        .into_iter()
        .filter(|uid| !unreadable.contains(uid))
        .partition(|uid| left.contains(uid));
    // What went needs nothing expanded to be known gone, however much the rest expands to.
    calendar::clear_uid_rows(conn, calendar_id, &gone, &HashSet::new(), None)?;
    let (events, parsed) = ics::parse_objects(
        texts.iter().map(Stored::parts),
        calendar_id,
        earliest()?,
        mirror.until,
        mirror.tz,
        mirror.addresses,
    );
    if !parsed {
        return Ok(());
    }
    calendar::replace_uid_rows(conn, calendar_id, &changed, &events, mirror.until)
}

/// Whether PM holds a copy of the calendar. Unticking it, or clearing history, drops the copy.
pub fn has_copy(conn: &Connection, calendar_id: &str) -> Result<bool> {
    Ok(read_state(conn, calendar_id)?.is_some())
}

/// Whether PM's copy is one a pass left part-way ([`sync`]).
pub fn is_partial(conn: &Connection, calendar_id: &str) -> Result<bool> {
    Ok(read_state(conn, calendar_id)?.is_some_and(|s| !s.complete))
}

fn earliest() -> Result<DateTime<Utc>> {
    calendar_history::start_instant(calendar::EARLIEST)
        .ok_or_else(|| Error::Other("bad earliest calendar date".into()))
}

/// One stored object: its text and its version.
struct Stored {
    text: String,
    etag: String,
}

impl Stored {
    fn parts(&self) -> (&str, &str) {
        (&self.text, &self.etag)
    }
}

/// The stored objects, and whether every one could be read back.
fn texts_of(conn: &Connection, calendar_id: &str) -> Result<(Vec<Stored>, bool)> {
    let mut stmt = conn.prepare(
        "SELECT data, etag FROM icloud_calendar_objects \
          WHERE calendar_id = ?1 AND data IS NOT NULL ORDER BY href",
    )?;
    let mut rows = stmt.query(params![calendar_id])?;
    let mut texts = Vec::new();
    let mut all = true;
    while let Some(row) = rows.next()? {
        match calendar_history::unpack(&row.get::<_, Vec<u8>>(0)?) {
            Some(text) => texts.push(Stored {
                text,
                etag: row.get(1)?,
            }),
            None => all = false,
        }
    }
    Ok((texts, all))
}

/// The key an event read from a file by the write path carries its mirror row under, made as a sync
/// makes one ([`row_of`]).
pub const ORIGINAL: &str = "pmIcloudOriginal";

/// The mirror row an event carries under [`ORIGINAL`].
pub fn row_of(own: &serde_json::Value) -> Option<CalendarEvent> {
    let mut row: CalendarEvent = serde_json::from_value(own.get("row")?.clone()).ok()?;
    row.etag = own
        .get("etag")
        .and_then(serde_json::Value::as_str)
        .filter(|e| !e.is_empty())
        .map(str::to_string);
    Some(row)
}

/// The copy of `calendar_id` as a listing of its events between `from` and `to`, and whether that
/// listing is the whole of them (so the mirror may remove what it lacks). A calendar with no copy
/// yet lists nothing and is never whole. No network.
pub fn events(
    conn: &Connection,
    calendar_id: &str,
    addresses: &[String],
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    tz: chrono_tz::Tz,
) -> Result<(Vec<CalendarEvent>, bool)> {
    let complete: Option<bool> = conn
        .query_row(
            "SELECT complete FROM icloud_calendar_state WHERE calendar_id = ?1",
            params![calendar_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(complete) = complete else {
        return Ok((Vec::new(), false));
    };
    let (texts, read) = texts_of(conn, calendar_id)?;
    let (events, parsed) = ics::parse_objects(
        texts.iter().map(Stored::parts),
        calendar_id,
        from,
        to,
        tz,
        addresses,
    );
    Ok((events, complete && read && parsed))
}

#[cfg(test)]
pub(crate) mod fake;
#[cfg(test)]
mod tests;
