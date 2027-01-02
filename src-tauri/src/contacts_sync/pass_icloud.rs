// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One Apple (iCloud) account's pass over its address book: what changed since last time, its lists
//! first (so a membership reads as a label), then what PM has to send ([`super::outbound_icloud`],
//! while the account's sending is on), then its people. This file only reads (INVARIANTS.md I-40, I-42).
//!
//! The rules it keeps, and why:
//!
//! - **The order is Google's** ([`super::pass`]): the lists are read, PM's changes go, and only then is
//!   anyone's card applied. The list of what changed is asked for first, though, so that PM knows the
//!   book is where it was: a card that answers 404 in a book that has moved is not a card that has
//!   gone. While PM sends, the changed cards of people it knows are read after the sends. Read
//!   before, such a card would be applied over the change just made to it. A list whose label was
//!   deleted in PM goes before the lists are read, or it would come back as the label.
//! - **A sync-collection per book, its token in the row's cursor** (RFC 6578). Only versions come
//!   back, so only the cards whose version PM doesn't hold are read. A token iCloud refuses (403, 409,
//!   412, 507, a `valid-sync-token` error, or a 400 or 410 to a token) is dropped and the book is listed
//!   from nothing, which is also what a first link and a Copy once do; a list that can't be had even so
//!   is a Depth 1 PROPFIND of versions, which carries no token. A full listing is owed after 7 days
//!   whatever the token says. Either way a listing reads **only the cards whose version differs from
//!   the link PM holds**; and a link that holds none is read whether a listing names its card or not
//!   (the person was switched off, or waiting to be deleted, and what changed then was passed over).
//! - **Lists are cards of their own** (`X-ADDRESSBOOKSERVER-KIND:group`, members by `UID`), so a
//!   person's lists aren't on the person's card, and an etag that hasn't moved says nothing about
//!   them. Every pass that has work to do therefore reads every list PM already knows beside what
//!   changed, and when a list changed (or went) it reads the people PM holds as well, so a person
//!   added to or taken off a list is merged like any other change. Lists are applied before people,
//!   through the same code Google's groups use ([`super::groups`]): a list is adopted by its folded
//!   name, a rename (a change of the name PM last read, never a version that moved) renames the
//!   label, a deleted one becomes a note and never deletes a label. A list already noted deleted is
//!   not asked for again until a listing names it.
//! - **The people are owed to the lists.** The lists' new versions are kept before the people are
//!   read again, so the book's cursor notes in the same transaction that a regroup is owed
//!   (`regroup`), cleared once nobody read for it alone is missing (a changed card that failed is
//!   listed again anyway). Until then every pass reads the people again, whatever its listing says,
//!   so a pass that stopped between the two can't lose a membership. A cursor that starts from
//!   nothing owes one too: whatever the last cursor owed went with it.
//! - **A list that couldn't be read stops the pass before it changes anyone**: one that failed, or
//!   that came back as something PM can't read as a list. Without it, everyone in it would read as
//!   taken off it. (Until PM gives up on it, below.)
//! - **Complete or no token.** A pass keeps its new token only when every listed card was read,
//!   reported gone or given up on (next). Otherwise the old token stays, the next pass lists the same
//!   changes again, and the pass ends with a sentence that says so.
//! - **A card that never reads is given up on** (`unread` in the cursor, by the rule in
//!   [`crate::dav::unread`]), so it can't hold the account up for ever: PM goes on without it, and the
//!   account's status counts it from then on ([`given_up`]). The person keeps their link (the card is
//!   still listed) and their labels, and a list's label stays on whoever carries it. A new version, or
//!   any full listing, asks for the card again.
//! - **Absence** (a person's link `gone`, a list noted deleted) is judged once, over every book of the
//!   account, and only when each book had a complete full listing: one book's listing says nothing
//!   about another's cards. The full listings' tokens are kept in the same transaction, since a
//!   change list from such a token never mentions a card that had already gone. When only some of the
//!   books were listed in full, no token is kept, and the next pass lists them all.
//! - **The DB guard is never held across an `.await`.** Cards are read in rounds with no guard; each
//!   batch is applied inside one [`Store::with`], which the app's store ties to the store epoch.
//!
//! The cursor is `connector_sources.cursor`, device class, and its own shape (`{"icloud":1,"books":
//! [{"url","token","full_at","regroup","unread"}]}`): a book's address is found by discovery once, and
//! found again when the book answers 404. Nothing a card says reaches an error or a log: every
//! [`Stop`] is fixed words. A throttle's Retry-After (capped by the client) goes back in the report's
//! `wait`, so the runtime waits at least that long.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, Utc};
use reqwest::Url;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::apply::{self, Ctx, Stats};
use super::choices;
use super::groups::{self, GroupEntry, SeenVersion};
use super::matching::Index;
use super::outbound;
use super::outbound_icloud::{self, Sends};
use super::pass::{Ctl, End, Report, Stop, Store};
use crate::contacts_accounts::{self, Acct, GivenUp, ListsChoice};
use crate::dav::client::{Client, DavError, Depth, Read, Transport};
use crate::dav::unread::{self, gave_up, same_etag, unread_after, unread_of, Unread};
use crate::dav::{discover, href, items, xml};
use crate::error::Result;
use crate::ingest::iso_now;
use crate::people::fold::fold_key;
use crate::people::{outbox, STATE_GONE, STATE_LINKED};
use crate::people_google::map::Mapped;
use crate::people_icloud::map::{self as card_map, Group};

/// A full listing is owed once the last one is this old.
const FULL_AFTER_DAYS: i64 = 7;
/// Cards read before their text is mapped and dropped: a round is a few multigets.
const ROUND: usize = 200;
/// People applied in one transaction.
const APPLY_BATCH: usize = 200;
/// The most items one listing may name: four times what PM stores.
const LISTED_MAX: usize = 100_000;
/// The cursor's format. Another version reads as no cursor, which is a first listing.
const CURSOR_VERSION: u32 = 1;

const REFUSED: &str = "Apple refused the request.";
const UNREADABLE: &str = "Apple sent something PM couldn't read.";
const TOO_BIG: &str = "Apple's address book was longer than PM reads.";
const CUT_SHORT: &str = "Apple cut its list of contacts short, which PM doesn't read yet.";
const LISTS_UNREADABLE: &str =
    "PM couldn't read all of Apple's lists, so it left everyone as they were.";
const BOOK_GONE: &str = "PM couldn't find the address book on Apple.";
/// A pass that read what it could and left some cards for the next one.
pub(super) const SOME_UNREAD: &str =
    "Apple didn't send every contact PM asked for, so PM will try again soon.";

/// What a DAV failure ends the pass as.
pub(super) fn stop_of(e: DavError) -> Stop {
    match e {
        DavError::Offline => Stop::Offline,
        DavError::SignedOut => Stop::SignedOut,
        DavError::Busy(_) => Stop::Busy,
        other => Stop::Failed(other.sentence()),
    }
}

/// Why a book's turn ended early.
enum Fail {
    Stop(Stop),
    /// The book answered 404: its address changed, or it went. Discovery looks again, once.
    BookMissing,
}

impl From<Stop> for Fail {
    fn from(s: Stop) -> Fail {
        Fail::Stop(s)
    }
}

fn dav(e: DavError) -> Fail {
    Fail::Stop(stop_of(e))
}

// --- the cursor ------------------------------------------------------------------------------------------

/// Where one address book's sync has got to.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct BookCursor {
    /// The book's address on the host that serves it.
    url: String,
    /// The sync token. Opaque; never printed (this type has no `Debug`).
    #[serde(default)]
    token: Option<String>,
    /// When the last full listing finished.
    #[serde(default)]
    full_at: Option<String>,
    /// A list of this book changed (its new version is kept) and the people it names haven't all
    /// been read again since. Written in the transaction that keeps the lists, cleared once they have
    /// (or PM gave up on them); while it stands every pass reads the people again.
    #[serde(default)]
    regroup: bool,
    /// The cards PM asked for and couldn't read, those it gave up on among them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    unread: Vec<Unread>,
}

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct IcloudCursor {
    #[serde(default)]
    icloud: u32,
    #[serde(default)]
    books: Vec<BookCursor>,
    /// The labels this pass has made or given another name so far, whichever book their lists are in
    /// ([`groups::apply_groups`]). The pass's own: never stored.
    #[serde(skip)]
    arrived: HashSet<i64>,
}

/// The account's cursor; a missing, damaged or foreign one reads as the empty one.
fn load_cursor(conn: &Connection, acct: Acct) -> Result<IcloudCursor> {
    let text: Option<Option<String>> = conn
        .query_row(
            "SELECT cursor FROM connector_sources WHERE id = ?1",
            params![contacts_accounts::source_id_for(acct)],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text
        .flatten()
        .and_then(|t| serde_json::from_str::<IcloudCursor>(&t).ok())
        .filter(|c| c.icloud == CURSOR_VERSION)
        .unwrap_or(IcloudCursor {
            icloud: CURSOR_VERSION,
            ..IcloudCursor::default()
        }))
}

/// Store the account's cursor. A row that isn't there (the account was stopped meanwhile) is left
/// alone.
fn store_cursor(conn: &Connection, acct: Acct, cursor: &IcloudCursor) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET cursor = ?2 WHERE id = ?1",
        params![
            contacts_accounts::source_id_for(acct),
            serde_json::to_string(cursor).unwrap_or_default()
        ],
    )?;
    Ok(())
}

/// The account's address books, on the hosts that serve them.
pub(super) fn books(conn: &Connection, acct: Acct) -> Result<Vec<Url>> {
    let books = load_cursor(conn, acct)?.books;
    Ok(books
        .iter()
        .filter_map(|b| Url::parse(&b.url).ok())
        .collect())
}

/// Whether the card at `path` is one the last pass asked for and couldn't read.
pub(super) fn is_unread(conn: &Connection, acct: Acct, path: &str) -> Result<bool> {
    let books = load_cursor(conn, acct)?.books;
    Ok(books.iter().any(|b| unread_of(&b.unread, path).is_some()))
}

/// What PM is going on without in this account, as its cursor has it now. `None` for an account with no
/// cursor of this kind: a finished Copy once's went with its row.
pub(super) fn given_up(conn: &Connection, acct: Acct) -> Result<Option<GivenUp>> {
    let cursor = load_cursor(conn, acct)?;
    if cursor.books.is_empty() {
        return Ok(None);
    }
    let unread = cursor.books.iter().flat_map(|b| &b.unread);
    let given_up: Vec<&Unread> = unread.filter(|u| u.given_up()).collect();
    if given_up.is_empty() {
        return Ok(Some(GivenUp::default()));
    }
    let known = Known::read(conn, acct)?;
    let mut out = GivenUp::default();
    for card in given_up {
        if known.list_path(&card.path).is_some() {
            out.lists += 1;
        } else {
            out.contacts += 1;
        }
    }
    Ok(Some(out))
}

/// Drop every book's token, so the next pass lists the address book from nothing
/// ([`super::choices`]).
pub(super) fn forget_tokens(conn: &Connection, acct: Acct) -> Result<()> {
    let mut cursor = load_cursor(conn, acct)?;
    for book in &mut cursor.books {
        book.token = None;
        book.full_at = None;
    }
    store_cursor(conn, acct, &cursor)
}

/// Whether a full listing is owed: none was ever recorded, or the last is past day 7.
fn aged(full_at: Option<&str>, now: DateTime<Utc>) -> bool {
    full_at
        .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
        .is_none_or(|at| now - at.with_timezone(&Utc) >= Duration::days(FULL_AFTER_DAYS))
}

// --- what PM holds ---------------------------------------------------------------------------------------

/// A path as it may be written in the store: itself, and its other `%40` form.
fn forms_of(path: &str) -> impl Iterator<Item = String> {
    std::iter::once(path.to_string()).chain(href::at_sign_form(path))
}

/// A list PM holds a link for.
struct KnownList {
    /// The path as stored.
    path: String,
    /// Its version as last read.
    etag: Option<String>,
    /// Its label carries a "deleted" note the user hasn't answered: the list went, and isn't asked
    /// for again until a listing names it.
    noted_deleted: bool,
    /// PM sent it to be made and hasn't heard whether it was.
    unheard: bool,
}

/// The links and lists PM holds for the account, by the path each is the card of.
struct Known {
    /// People: comparable path to (path as stored, the version PM holds). A `gone` link holds no
    /// version: a card that comes back is read whatever its etag says.
    people: HashMap<String, (String, Option<String>)>,
    /// Lists, by comparable path.
    lists: HashMap<String, KnownList>,
    /// The paths of the people with a live link.
    linked: Vec<String>,
}

impl Known {
    fn read(conn: &Connection, acct: Acct) -> Result<Known> {
        let mut people = HashMap::new();
        let mut linked = Vec::new();
        let mut stmt = conn.prepare(
            "SELECT external_id, etag, state FROM person_sources \
              WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
        )?;
        let rows = stmt
            .query_map(params![acct.provider, acct.email], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for (path, etag, state) in rows {
            if state == STATE_LINKED {
                linked.push(path.clone());
            }
            let etag = if state == STATE_GONE { None } else { etag };
            people.insert(href::comparable(&path), (path, etag));
        }
        let deleted: HashSet<i64> = groups::notes_of(conn, acct)?
            .into_iter()
            .filter(|n| n.kind == groups::NOTE_DELETED)
            .map(|n| n.label_id)
            .collect();
        let mut stmt = conn.prepare(
            "SELECT external_id, etag, label_id FROM label_sources \
              WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
        )?;
        let lists = stmt
            .query_map(params![acct.provider, acct.email], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?
            .into_iter()
            .map(|(path, stored, label_id)| {
                let (etag, _) = groups::read_version(acct, stored.as_deref());
                let version = SeenVersion::parse(stored.as_deref());
                let list = KnownList {
                    path,
                    etag,
                    noted_deleted: deleted.contains(&label_id),
                    unheard: version.is_some_and(|v| v.is_unheard()),
                };
                (href::comparable(&list.path), list)
            })
            .collect();
        Ok(Known {
            people,
            lists,
            linked,
        })
    }

    /// The version PM holds of this path's card, person's or list's. A list noted deleted holds
    /// none: one a listing names again is read, so its note can go.
    fn version_of(&self, path: &str) -> Option<Option<&str>> {
        let key = href::comparable(path);
        if let Some((_, etag)) = self.people.get(&key) {
            return Some(etag.as_deref());
        }
        self.lists
            .get(&key)
            .map(|l| l.etag.as_deref().filter(|_| !l.noted_deleted))
    }

    /// PM holds exactly this version of this path's card.
    fn unchanged(&self, path: &str, etag: Option<&str>) -> bool {
        self.version_of(path)
            .is_some_and(|held| same_etag(held, etag))
    }

    /// The path as PM stored it, when it is a list's.
    fn list_path(&self, path: &str) -> Option<&str> {
        self.lists
            .get(&href::comparable(path))
            .map(|l| l.path.as_str())
    }

    /// Whether this path is a list's that is already noted deleted.
    fn noted_deleted(&self, path: &str) -> bool {
        self.lists
            .get(&href::comparable(path))
            .is_some_and(|l| l.noted_deleted)
    }

    /// Whether this path is a list's that PM sent to be made and hasn't heard of.
    fn unheard(&self, path: &str) -> bool {
        self.lists
            .get(&href::comparable(path))
            .is_some_and(|l| l.unheard)
    }

    /// The lists of this book PM reads at every pass: every one it holds a link for that isn't noted
    /// deleted. Another book's lists are that book's to read.
    fn lists_in(&self, book: &Url) -> Vec<String> {
        let paths: Vec<String> = self
            .lists
            .values()
            .filter(|l| !l.noted_deleted)
            .map(|l| l.path.clone())
            .collect();
        items::items_in(book, &paths)
    }

    /// The people of this book with a live link.
    fn linked_in(&self, book: &Url) -> Vec<String> {
        items::items_in(book, &self.linked)
    }

    /// Whether PM linked to this path's card, or took in another version of it, since `before`.
    fn met_since(&self, before: &Known, path: &str) -> bool {
        let linked = |known: &Known| {
            let mut paths = known.linked.iter();
            paths.any(|p| href::comparable(p) == href::comparable(path))
        };
        linked(self) && (!linked(before) || self.version_of(path) != before.version_of(path))
    }

    /// The path as PM stored it, when it is a person's.
    fn person_path(&self, path: &str) -> Option<&str> {
        self.people
            .get(&href::comparable(path))
            .map(|(p, _)| p.as_str())
    }
}

// --- listing ---------------------------------------------------------------------------------------------

struct Entry {
    path: String,
    etag: Option<String>,
}

/// What a book said is there, and what went.
struct Listing {
    entries: Vec<Entry>,
    /// Paths reported gone (a 404 entry of a change list).
    gone: Vec<String>,
    /// Where the next change list starts. None for a Depth 1 PROPFIND, which has no token.
    token: Option<String>,
    /// Every card of the book is in `entries`: a listing from no token, or a PROPFIND.
    full: bool,
}

enum Synced {
    Listing(Listing),
    /// iCloud won't give a change list from this token (or, with none, at all).
    Refused,
}

/// The entries and gone paths of a multistatus: only cards directly in the book (the book's own entry
/// and anything ending in `/` are dropped, as `dav::items::items_in` does), each once.
fn entries_of(book: &Url, ms: &xml::Multistatus) -> (Vec<Entry>, Vec<String>, bool) {
    let hrefs: Vec<String> = ms.responses.iter().map(|r| r.href.clone()).collect();
    let keep: HashMap<String, String> = items::items_in(book, &hrefs)
        .into_iter()
        .map(|p| (href::comparable(&p), p))
        .collect();
    let mut entries = Vec::new();
    let mut gone = Vec::new();
    let mut seen = HashSet::new();
    let mut cut_short = false;
    for r in &ms.responses {
        // A 507 on a response says the answer is a part of the list (RFC 6578 section 3.6).
        if r.status == Some(507) {
            cut_short = true;
            continue;
        }
        let Some(path) = href::path_on(book, &r.href) else {
            continue;
        };
        let key = href::comparable(&path);
        let Some(path) = keep.get(&key) else {
            continue;
        };
        if !seen.insert(key) {
            continue;
        }
        if r.status == Some(404) {
            gone.push(path.clone());
        } else {
            entries.push(Entry {
                path: path.clone(),
                etag: r.props.etag.clone(),
            });
        }
    }
    (entries, gone, cut_short)
}

/// One sync-collection REPORT: what changed since `token`, or everything for none.
async fn sync_collection<T: Transport>(
    client: &Client<T>,
    book: &Url,
    token: Option<&str>,
) -> std::result::Result<Synced, Fail> {
    let body = xml::sync_request(token);
    let read = Read::Report {
        depth: None,
        items: false,
    };
    let answer = client.read(read, book, Some(&body)).await.map_err(dav)?;
    if answer.is_multistatus() {
        let ms = xml::parse_multistatus(&answer.body).map_err(|_| Stop::Failed(UNREADABLE))?;
        let (entries, gone, cut_short) = entries_of(book, &ms);
        if cut_short {
            return Err(Stop::Failed(CUT_SHORT).into());
        }
        return Ok(Synced::Listing(Listing {
            entries,
            gone,
            token: ms.sync_token.filter(|t| !t.is_empty()),
            full: token.is_none(),
        }));
    }
    match answer.status {
        404 => Err(Fail::BookMissing),
        403 | 409 | 412 | 507 => Ok(Synced::Refused),
        400 | 410 if token.is_some() => Ok(Synced::Refused),
        _ if answer.stale_token => Ok(Synced::Refused),
        _ => Err(Stop::Failed(REFUSED).into()),
    }
}

/// Every card's version, by a Depth 1 PROPFIND: the list of last resort. It has no token.
async fn versions<T: Transport>(
    client: &Client<T>,
    book: &Url,
) -> std::result::Result<Listing, Fail> {
    let body = xml::versions_request();
    let answer = client
        .read(Read::Propfind(Depth::One), book, Some(&body))
        .await
        .map_err(dav)?;
    if answer.status == 404 {
        return Err(Fail::BookMissing);
    }
    if !answer.is_multistatus() {
        return Err(Stop::Failed(REFUSED).into());
    }
    let ms = xml::parse_multistatus(&answer.body).map_err(|_| Stop::Failed(UNREADABLE))?;
    let (entries, _, cut_short) = entries_of(book, &ms);
    // A part of the book read as all of it would take everyone it left out for gone.
    if cut_short {
        return Err(Stop::Failed(CUT_SHORT).into());
    }
    Ok(Listing {
        entries,
        gone: Vec::new(),
        token: None,
        full: true,
    })
}

/// What changed in a book: since `token` if iCloud accepts it, else everything.
async fn list<T: Transport>(
    client: &Client<T>,
    book: &Url,
    token: Option<&str>,
) -> std::result::Result<Listing, Fail> {
    if token.is_some() {
        if let Synced::Listing(l) = sync_collection(client, book, token).await? {
            return Ok(l);
        }
    }
    match sync_collection(client, book, None).await? {
        Synced::Listing(l) => Ok(l),
        Synced::Refused => versions(client, book).await,
    }
}

// --- reading cards ---------------------------------------------------------------------------------------

/// What reading some paths gave, the lists and the people apart. Holds contact values, so no `Debug`.
#[derive(Default)]
struct Cards {
    lists: Vec<Group>,
    people: Vec<Mapped>,
    /// 404 at the read: the card went after it was listed.
    gone: Vec<String>,
    /// Neither read nor known to be gone.
    failed: Vec<String>,
    /// Some of `failed` answered 503 or 504: a throttle, unless Apple is giving other cards.
    busy: bool,
    /// Cards that were read and weren't cards PM can use (text that isn't a vCard, a list with no name).
    unreadable: usize,
}

impl Cards {
    /// Apple gave PM a card.
    fn gave(&self) -> bool {
        !self.lists.is_empty() || !self.people.is_empty()
    }
}

async fn read_cards<T: Transport>(
    client: &Client<T>,
    book: &Url,
    paths: &[String],
) -> std::result::Result<Cards, Stop> {
    let mut out = Cards::default();
    for round in paths.chunks(ROUND) {
        let got = items::read_items(client, book, round)
            .await
            .map_err(stop_of)?;
        out.busy |= got.busy > 0;
        out.gone.extend(got.gone);
        out.failed.extend(got.failed);
        for item in got.read {
            let etag = item.etag.as_deref();
            if card_map::is_group_card(&item.data) {
                match card_map::read_group(&item.path, etag, &item.data) {
                    Some(list) => out.lists.push(list),
                    None => out.unreadable += 1,
                }
            } else {
                match card_map::read_person(&item.path, etag, &item.data) {
                    Some(person) => out.people.push(person),
                    None => out.unreadable += 1,
                }
            }
        }
    }
    Ok(out)
}

/// Whether Apple gives PM any other card of the book, asked when a pass read none of those it wanted:
/// a card PM holds, and has had no trouble with, is read beside them ([`unread::others`]). Not one this
/// listing says went: it answers 404, and a pass a list stops never tells PM it went, so the next would
/// ask it again.
async fn gives_another<T: Transport>(
    client: &Client<T>,
    book: &Url,
    known: &Known,
    listing: &Listing,
    wanted: &HashSet<String>,
    unread: &[Unread],
) -> std::result::Result<bool, Stop> {
    let key = |p: &String| href::comparable(p);
    let went: HashSet<String> = listing.gone.iter().map(key).collect();
    let there: HashSet<String> = listing.entries.iter().map(|e| key(&e.path)).collect();
    let held = known
        .linked_in(book)
        .into_iter()
        .filter(|p| !went.contains(&key(p)) && (!listing.full || there.contains(&key(p))));
    let other = unread::others(held, wanted, unread).next();
    match other {
        Some(path) => Ok(read_cards(client, book, &[path]).await?.gave()),
        None => Ok(false),
    }
}

// --- the pass --------------------------------------------------------------------------------------------

/// Run one pass for `acct` (an Apple ID) through `client`.
pub async fn run_pass<S: Store, T: Transport>(
    store: &S,
    client: &Client<T>,
    acct: Acct<'_>,
    ctl: &Ctl,
) -> End {
    let mut report = Report::default();
    let stop = run(store, client, acct, ctl, &mut report).await.err();
    if matches!(stop, Some(Stop::Busy)) {
        // Apple said how long to wait (capped by the client): the runtime waits at least that.
        report.wait = client.asked_to_wait();
    }
    End { report, stop }
}

/// What the account's books said about absence, gathered book by book and judged once at the end:
/// a link or a list is absent only when no book of the account listed it.
#[derive(Default)]
struct Absence {
    /// The links some listing reached.
    seen: HashSet<i64>,
    /// The paths some full listing named (each in both `%40` forms).
    seen_names: HashSet<String>,
    /// The lists some full listing named (each in both `%40` forms).
    lists: HashSet<String>,
}

/// How one book's turn ended.
struct BookEnd {
    /// After a complete full listing: the book's new cursor, not stored yet (see [`run`]).
    whole: Option<BookCursor>,
    /// Some card was neither read, reported gone nor given up on: the book kept its old token.
    incomplete: bool,
}

/// Find the account's books on Apple and note them in the cursor, with no token. Each owes a regroup:
/// the lists keep the versions PM read under an earlier cursor, and one it still owed went with that
/// cursor (the account was stopped and linked again, or its book moved).
async fn discover_books<T: Transport>(
    client: &Client<T>,
) -> std::result::Result<Vec<BookCursor>, Stop> {
    let found = discover::contacts(client).await.map_err(stop_of)?;
    Ok(found
        .into_iter()
        .map(|url| BookCursor {
            url: url.to_string(),
            regroup: true,
            ..BookCursor::default()
        })
        .collect())
}

/// What the account does with its lists, as the pass found it when it began.
struct Lists {
    /// The choice then: a change made while the pass runs stops it ([`choices::still_wanted`]).
    began: ListsChoice,
    /// Whether this pass reads the lists. Left alone, their cards' versions, their names as last
    /// seen and an owed regroup all stay as they are, so turning Keep back on finds what moved.
    read: bool,
}

/// Keep the cursor, unless the account was stopped or paused meanwhile.
fn keep_cursor<S: Store>(
    store: &S,
    acct: Acct<'_>,
    lists: &Lists,
    cursor: &IcloudCursor,
) -> std::result::Result<(), Stop> {
    let alive = store.with(|conn| {
        if !choices::still_wanted(conn, acct, &lists.began)? {
            return Ok(false);
        }
        store_cursor(conn, acct, cursor)?;
        Ok(true)
    })?;
    if alive {
        Ok(())
    } else {
        Err(Stop::Stopped)
    }
}

async fn run<S: Store, T: Transport>(
    store: &S,
    client: &Client<T>,
    acct: Acct<'_>,
    ctl: &Ctl,
    report: &mut Report,
) -> std::result::Result<(), Stop> {
    let (mut cur, lists, paused) = store.with(|c| {
        Ok((
            load_cursor(c, acct)?,
            Lists {
                began: contacts_accounts::lists_for(c, acct)?,
                read: contacts_accounts::reads_lists_for(c, acct)?,
            },
            contacts_accounts::paused_since_for(c, acct)?.is_some(),
        ))
    })?;
    // Paused after the accounts that are due were listed: nothing is asked of Apple.
    if paused {
        return Err(Stop::Stopped);
    }
    let mut discovered = false;
    if cur.books.is_empty() {
        cur.books = discover_books(client).await?;
        discovered = true;
        keep_cursor(store, acct, &lists, &cur)?;
    }
    let mut whole: Vec<(usize, BookCursor)> = Vec::new();
    let mut incomplete = false;
    let mut absence = Absence::default();
    let mut at = 0;
    while at < cur.books.len() {
        match sync_book(
            store,
            client,
            acct,
            ctl,
            &lists,
            &mut cur,
            at,
            &mut absence,
            report,
        )
        .await
        {
            Ok(end) => {
                whole.extend(end.whole.map(|book| (at, book)));
                incomplete |= end.incomplete;
                at += 1;
            }
            // Moved or gone: look for the books once, and start over with what is found.
            Err(Fail::BookMissing) if !discovered => {
                cur.books = discover_books(client).await?;
                discovered = true;
                keep_cursor(store, acct, &lists, &cur)?;
                whole.clear();
                incomplete = false;
                absence = Absence::default();
                at = 0;
            }
            Err(Fail::BookMissing) => return Err(Stop::Failed(BOOK_GONE)),
            Err(Fail::Stop(stop)) => return Err(stop),
        }
    }
    let some_whole = !whole.is_empty();
    report.full = some_whole && whole.len() == cur.books.len();
    for (at, book) in whole {
        cur.books[at] = book;
    }
    if report.full {
        judge_absence(store, acct, &lists, absence, &cur, report)?;
    } else if some_whole {
        // Another book wasn't listed in full, so who went can't be judged, and no change list from
        // these tokens would mention them again: the next pass lists every book from nothing.
        for book in &mut cur.books {
            book.token = None;
        }
        keep_cursor(store, acct, &lists, &cur)?;
    }
    if incomplete {
        // What was read is applied; what wasn't is listed again by the next pass, which the
        // account's status says rather than reading as a pass that had nothing to do. No date is
        // written, the account's or its lists': this isn't a sync, or a copy, that finished.
        return Err(Stop::Failed(SOME_UNREAD));
    }
    store.with(|c| {
        c.execute(
            "UPDATE connector_sources SET last_synced_at = ?2, state = 'ok' WHERE id = ?1",
            params![contacts_accounts::source_id_for(acct), iso_now(c)?],
        )?;
        if report.full {
            choices::note_lists_copied(c, acct, &lists.began)?;
        }
        Ok(())
    })
}

/// After a complete full listing of every book: a linked person no book listed is `gone`, and a
/// linked list no book listed is noted deleted (never a deletion). The books' new cursor is stored
/// with it: once a token is kept, no later change list mentions a card that had already gone.
fn judge_absence<S: Store>(
    store: &S,
    acct: Acct<'_>,
    lists: &Lists,
    absence: Absence,
    cur: &IcloudCursor,
    report: &mut Report,
) -> std::result::Result<(), Stop> {
    let mut ctx = Ctx {
        acct,
        now: String::new(),
        labels: groups::LabelMap::default(),
        stats: Stats::default(),
        seen: absence.seen,
        seen_names: absence.seen_names,
    };
    let lists_changed = store.with(|conn| {
        if !choices::still_wanted(conn, acct, &lists.began)? {
            return Ok(None);
        }
        let tx = conn.unchecked_transaction()?;
        ctx.now = iso_now(&tx)?;
        // Lists left alone weren't listed, so none of them is judged absent.
        let changed = lists.read && groups::mark_missing_groups(&tx, acct, &absence.lists)?.changed;
        apply::mark_absent_gone(&tx, &mut ctx)?;
        store_cursor(&tx, acct, cur)?;
        tx.commit()?;
        Ok(Some(changed))
    })?;
    let Some(lists_changed) = lists_changed else {
        return Err(Stop::Stopped);
    };
    report.gone += ctx.stats.gone;
    report.changed |= lists_changed || ctx.stats.changed();
    Ok(())
}

/// One book's turn. What its full listing says about absence is added to `absence`, for the account
/// to judge once every book has had its turn.
#[allow(clippy::too_many_arguments)]
async fn sync_book<S: Store, T: Transport>(
    store: &S,
    client: &Client<T>,
    acct: Acct<'_>,
    ctl: &Ctl,
    lists: &Lists,
    cur: &mut IcloudCursor,
    at: usize,
    absence: &mut Absence,
    report: &mut Report,
) -> std::result::Result<BookEnd, Fail> {
    let held = cur.books[at].clone();
    let book = Url::parse(&held.url).map_err(|_| Fail::BookMissing)?;
    // Copying the lists once is done by full listings of every book, so each is owed one until it has.
    let everything =
        ctl.force_full || lists.began.copy_owed() || aged(held.full_at.as_deref(), ctl.now);
    let token = held.token.clone().filter(|_| !everything);
    let listing = list(client, &book, token.as_deref()).await?;
    if listing.entries.len() + listing.gone.len() > LISTED_MAX {
        return Err(Stop::Failed(TOO_BIG).into());
    }
    let full = listing.full;
    let known = store.with(|c| Known::read(c, acct))?;

    // The cards whose version isn't the one PM holds, and those PM gave up on, whatever theirs is.
    let mut to_read: Vec<String> = listing
        .entries
        .iter()
        .filter(|e| !known.unchanged(&e.path, e.etag.as_deref()) || gave_up(&held.unread, &e.path))
        .filter(|e| lists.read || known.list_path(&e.path).is_none())
        .map(|e| e.path.clone())
        .collect();
    // And those of links PM holds no version for (one that is live again after PM had stopped reading
    // it), which a change list doesn't name.
    if !full {
        let named: HashSet<String> = listing
            .entries
            .iter()
            .map(|e| &e.path)
            .chain(&listing.gone)
            .map(|p| href::comparable(p))
            .collect();
        let unnamed = known.linked_in(&book).into_iter().filter(|p| {
            known.version_of(p) == Some(None)
                && !named.contains(&href::comparable(p))
                && !gave_up(&held.unread, p)
        });
        to_read.extend(unnamed);
    }
    // And the lists PM is looking for, whatever a listing says of them.
    let looked_for = if lists.read {
        store.with(|c| outbound_icloud::lists::to_look_for(c, acct))?
    } else {
        HashSet::new()
    };
    let looked_for: Vec<String> = items::items_in(&book, &Vec::from_iter(looked_for));
    let in_hand: HashSet<String> = to_read
        .iter()
        .chain(&listing.gone)
        .map(|p| href::comparable(p))
        .collect();
    let missing =
        |p: &&String| !in_hand.contains(&href::comparable(p)) && !gave_up(&held.unread, p);
    to_read.extend(looked_for.iter().filter(missing).cloned());
    // A regroup an earlier pass owed is read whatever this listing says.
    let owed = lists.read && held.regroup;
    // Whether PM sends in this turn: decided once, since it decides what is read before and after.
    let sending = store.with(|c| outbound_icloud::owes(c, acct, ctl))?;
    let books = cur.books.iter().map(|b| Url::parse(&b.url));
    let books: Vec<Url> = books
        .collect::<std::result::Result<_, _>>()
        .map_err(|_| Fail::BookMissing)?;
    let sends = Sends {
        store,
        client,
        acct,
        ctl,
        began: &lists.began,
        books: &books,
        at,
    };
    // Before any list is read: one still standing would come back as the label the user deleted.
    if sending {
        sends.delete_lists(report).await?;
    }
    if to_read.is_empty() && listing.gone.is_empty() && !full && !owed {
        if sending {
            let mut nobody_is_read_next = Vec::new();
            sends
                .run(&[], &mut nobody_is_read_next, &held.unread, report)
                .await?;
        }
        // Nothing moved: the new token is all there is to keep.
        let mut next = held.clone();
        if listing.token.is_some() {
            next.token = listing.token.clone();
        }
        if next != held {
            cur.books[at] = next;
            keep_cursor(store, acct, lists, cur)?;
        }
        return Ok(BookEnd {
            whole: None,
            incomplete: false,
        });
    }

    // What to read: the changed cards, and every list of the book PM knows, whether it changed or
    // not. The lists are what say who is in what, and a changed person is judged against all of them.
    let book_lists = if lists.read {
        known.lists_in(&book)
    } else {
        Vec::new()
    };
    // While PM sends, the changed cards of people it knows wait until it has: each send reads its own
    // card, and one read before it would be applied over what was sent.
    let (later, mut want): (Vec<String>, Vec<String>) = to_read
        .into_iter()
        .partition(|p| sending && known.person_path(p).is_some());
    let mut wanted: HashSet<String> = want.iter().map(|p| href::comparable(p)).collect();
    for list_path in &book_lists {
        if wanted.insert(href::comparable(list_path)) {
            want.push(list_path.clone());
        }
    }
    let mut first = read_cards(client, &book, &want).await?;

    // The lists, as entries: those whose version moved, and those that went.
    let mut gone: Vec<String> = listing.gone.clone();
    gone.extend(first.gone.iter().cloned());
    // Every list PM knows here was read as a list, or went. One that failed, or came back as
    // something PM can't read as a list, would read as everyone in it taken off it.
    let settled: HashSet<String> = first
        .lists
        .iter()
        .map(|g| g.path.as_str())
        .chain(gone.iter().map(String::as_str))
        .map(href::comparable)
        .collect();
    let lost_lists: Vec<&String> = book_lists
        .iter()
        .filter(|p| !settled.contains(&href::comparable(p)))
        .collect();

    // What failed, and whether Apple is giving other cards, which makes a failure the card's own.
    let mut failed: Vec<String> = first.failed.clone();
    for path in &lost_lists {
        let same = |f: &String| href::comparable(f) == href::comparable(path);
        if !failed.iter().any(same) {
            failed.push((*path).clone());
        }
    }
    let mut gives = first.gave();
    if !gives && !failed.is_empty() {
        gives = gives_another(client, &book, &known, &listing, &wanted, &held.unread).await?;
        if !gives && first.busy {
            return Err(Stop::Busy.into());
        }
    }
    let listed: HashMap<String, Option<String>> = listing
        .entries
        .iter()
        .map(|e| (href::comparable(&e.path), e.etag.clone()))
        .collect();
    let unread_now =
        |failed: &[String], gives: bool, wanted: &HashSet<String>, later: &[String]| {
            // The version listed now; for a card the listing doesn't name (one read for its lists), the
            // one it failed at before or the one PM holds.
            let version = |path: &String| match listed.get(&href::comparable(path)) {
                Some(etag) => etag.clone(),
                None => match unread_of(&held.unread, path) {
                    Some(u) => u.etag.clone(),
                    None => known.version_of(path).flatten().map(str::to_string),
                },
            };
            unread_after(
                &held.unread,
                failed.iter().map(|p| (p.clone(), version(p))).collect(),
                gives && failed.len() <= items::FEW,
                // A full listing names every card there is, and every unread one it names was asked for:
                // all but the lists, when they are left alone, and those still to be read (`later`).
                |path| {
                    let key = href::comparable(path);
                    if !lists.read && known.list_path(path).is_some()
                        || later.iter().any(|p| href::comparable(p) == key)
                    {
                        return true;
                    }
                    !full
                        && !wanted.contains(&key)
                        && !listing.gone.iter().any(|g| href::comparable(g) == key)
                },
            )
        };
    // A list that is still being tried stops the pass here, once its failure is counted.
    let unread = unread_now(&failed, gives, &wanted, &later);
    if lost_lists.iter().any(|p| !gave_up(&unread, p)) {
        // Nothing read here is applied, so a card PM had given up on is owed though it read now: PM
        // may hold its version already, and then nothing but this note asks for it again.
        let mut next = unread;
        for card in &held.unread {
            if card.given_up() && unread_of(&next, &card.path).is_none() {
                next.push(card.clone());
            }
        }
        cur.books[at].unread = next;
        keep_cursor(store, acct, lists, cur)?;
        return Err(Stop::Failed(LISTS_UNREADABLE).into());
    }
    // A list PM didn't know, met while lists are left alone, was read only to see what it was.
    let listed_lists: &[Group] = if lists.read { &first.lists } else { &[] };
    let mut entries: Vec<GroupEntry> = listed_lists
        .iter()
        // One PM had given up on is news at any version: people came and went without it.
        .filter(|g| !known.unchanged(&g.path, g.etag.as_deref()) || gave_up(&held.unread, &g.path))
        .map(|g| GroupEntry {
            resource_name: g.path.clone(),
            name: g.name.clone(),
            etag: g.etag.clone(),
            user_group: true,
            deleted: false,
        })
        .collect();
    // A list that went is news once: one already noted deleted changes nobody again. One PM sent to be
    // made, that isn't there and that no listing has ever named, never was.
    let mut deleted_lists: HashSet<String> = HashSet::new();
    let mut never_made: Vec<String> = Vec::new();
    for (i, path) in gone.iter().enumerate().filter(|_| lists.read) {
        if let Some(stored) = known.list_path(path) {
            if known.unheard(path) && i >= listing.gone.len() {
                never_made.push(stored.to_string());
            } else if !known.noted_deleted(path) && deleted_lists.insert(stored.to_string()) {
                entries.push(GroupEntry {
                    resource_name: stored.to_string(),
                    name: String::new(),
                    etag: None,
                    user_group: false,
                    deleted: true,
                });
            }
        }
    }
    let regroup = !entries.is_empty() || owed;
    // A full listing says which lists of this book exist; the account judges absence over all books.
    if full {
        for list in listed_lists {
            absence.lists.extend(forms_of(&list.path));
        }
        // One PM gave up on couldn't be read, which isn't gone.
        for path in &lost_lists {
            absence.lists.extend(forms_of(path));
        }
    }
    // The lists' new versions are kept here, before the people are read again: the cursor owes the
    // regroup in the same transaction, so a pass that stops before the people are applied can't
    // leave a membership change behind.
    cur.books[at].regroup |= regroup;
    let list_change = store.with(|conn| {
        if !choices::still_wanted(conn, acct, &lists.began)? {
            return Ok(None);
        }
        let tx = conn.unchecked_transaction()?;
        let sends_lists = contacts_accounts::sends_lists_for(&tx, acct)?
            && outbound::sending_on(&tx, acct, ctl.scope.as_deref())?;
        let read = groups::apply_groups(&tx, acct, &entries, sends_lists, &mut cur.arrived)?;
        let changed = read.changed;
        // What PM had sent of a list, and never heard about, is settled by what the list says.
        for list in listed_lists {
            groups::hear(&tx, acct, list)?;
        }
        for path in &never_made {
            groups::never_made(&tx, acct, path)?;
        }
        // A list the user kept when asked has been read: it is a label again, or it isn't there. (Only
        // those: a label deleted while its list was being looked for still owes the delete.)
        outbox::change_ops(&tx, acct, |ops| {
            let read = |path: &str| {
                settled.contains(&href::comparable(path)) && looked_for.iter().any(|p| p == path)
            };
            ops.retain(|o| !(o.is_kept() && read(&o.external_id)));
        })?;
        if regroup && !owed {
            store_cursor(&tx, acct, cur)?;
        }
        tx.commit()?;
        Ok(Some(changed))
    })?;
    let Some(lists_changed) = list_change else {
        return Err(Stop::Stopped.into());
    };
    report.changed |= lists_changed;

    // PM's own changes, once the lists are what Apple has and before anyone's card is. `first.lists` comes
    // back as PM left them, which is what the people are read against.
    if sending {
        sends.run(&gone, &mut first.lists, &unread, report).await?;
        // A card PM has met since the listing is there, whatever the listing said.
        let now = store.with(|c| Known::read(c, acct))?;
        gone.retain(|path| !now.met_since(&known, path));
        if full && lists.read {
            for list in &first.lists {
                absence.lists.extend(forms_of(&list.path));
            }
        }
    }
    // What the lists are called in PM, asked in the transaction each batch is applied in: a label the user
    // renamed or deleted while the cards were being read must not come back by its old name.
    let labels_now = |conn: &Connection| -> Result<groups::LabelMap> {
        let mut labels = groups::label_map(conn, acct)?;
        // Nobody's membership of a list PM gave up on is known, so its label stays on whoever carries it.
        for path in &lost_lists {
            let name = known.list_path(path).and_then(|p| labels.names.get(p));
            if let Some(key) = name.map(|n| fold_key(n)) {
                labels.held.insert(key.clone());
                labels.unread.insert(key);
            }
        }
        Ok(labels)
    };

    // The people: the changed cards, and (when a list changed, or a regroup is owed) everyone of the
    // book PM holds a link for, so that who is in the list is read off their card again.
    let mut people = first.people;
    // The contacts PM couldn't take: cards that weren't cards, and those it gave up on (a pass that is
    // still trying one says so instead of counting it). A list is in one of the two counts and is no
    // contact: it is counted apart (`given_up`).
    let mut not_taken = (first.unreadable + first.failed.len()).saturating_sub(lost_lists.len());
    if !later.is_empty() {
        let more = read_cards(client, &book, &later).await?;
        wanted.extend(later.iter().map(|p| href::comparable(p)));
        gives |= more.gave();
        if !gives && !more.failed.is_empty() {
            gives = gives_another(client, &book, &known, &listing, &wanted, &held.unread).await?;
            if !gives && more.busy {
                return Err(Stop::Busy.into());
            }
        }
        gone.extend(more.gone);
        not_taken += more.unreadable + more.failed.len();
        failed.extend(more.failed);
        people.extend(more.people);
    }
    // What `failed` gains after these is people read for the regroup alone.
    let for_regroup = failed.len();
    if regroup {
        let extra: Vec<String> = known
            .linked_in(&book)
            .into_iter()
            .filter(|p| wanted.insert(href::comparable(p)))
            .collect();
        let more = read_cards(client, &book, &extra).await?;
        gives |= more.gave();
        if !gives && more.busy {
            return Err(Stop::Busy.into());
        }
        gone.extend(more.gone);
        not_taken += more.unreadable + more.failed.len();
        failed.extend(more.failed);
        people.extend(more.people);
    }
    let unread = unread_now(&failed, gives, &wanted, &[]);
    let incomplete = failed.iter().any(|p| !gave_up(&unread, p));
    for person in &mut people {
        person.groups = card_map::in_lists(person.ident.as_deref(), &first.lists);
    }
    // A card the book dropped: a person's link goes `gone`, and nobody is deleted. A path PM has no
    // link for names nobody, and a list's path is the list's (above).
    let mut dropped: HashSet<String> = HashSet::new();
    for path in &gone {
        if known.list_path(path).is_some() {
            continue;
        }
        let stored = known.person_path(path).unwrap_or(path.as_str());
        if dropped.insert(href::comparable(stored)) {
            people.push(card_map::deleted(stored));
        }
    }

    let mut ctx = Ctx {
        acct,
        now: String::new(),
        labels: groups::LabelMap::default(),
        stats: Stats::default(),
        seen: HashSet::new(),
        seen_names: HashSet::new(),
    };
    if full {
        // A full listing is every card of the book: the ones PM didn't read are present, whatever
        // their version.
        for e in &listing.entries {
            ctx.seen_names.extend(forms_of(&e.path));
        }
    }
    for batch in people.chunks(APPLY_BATCH) {
        let alive = store.with(|conn| {
            if !choices::still_wanted(conn, acct, &lists.began)? {
                return Ok(false);
            }
            let tx = conn.unchecked_transaction()?;
            ctx.now = iso_now(&tx)?;
            ctx.labels = labels_now(&tx)?;
            let mut idx = Index::default();
            for m in batch {
                apply::apply_entry(&tx, &mut ctx, &mut idx, m)?;
            }
            tx.commit()?;
            Ok(true)
        })?;
        if !alive {
            return Err(Stop::Stopped.into());
        }
    }

    report.created += ctx.stats.created;
    report.updated += ctx.stats.updated;
    report.gone += ctx.stats.gone;
    report.skipped += ctx.stats.skipped + not_taken;
    report.changed |= ctx.stats.changed();

    let mut next = cur.books[at].clone();
    // A changed card that failed is listed again by the token this pass keeps. Someone who was read
    // only for the regroup isn't, so while one of them is missing it stays owed; owed for any other
    // reason, it would read the whole book again at every try. A pass that left the lists alone read
    // nobody for them: a regroup owed before it stays owed.
    if lists.read {
        next.regroup = failed[for_regroup..].iter().any(|p| !gave_up(&unread, p));
    }
    next.unread = unread;
    // A complete pass keeps what the listing gave: its token, or none (a Depth 1 PROPFIND has none, and
    // the next pass lists from nothing again). An incomplete one keeps the token it began with.
    if !incomplete {
        next.token = listing.token.clone();
        if full && listing.token.is_some() {
            next.full_at = Some(ctl.now.to_rfc3339());
        }
    }
    // Only a complete full listing says anything about absence, judged by the account once every book
    // has had its turn. Its cursor waits for that: see `run`.
    if full && !incomplete {
        absence.seen.extend(ctx.seen);
        absence.seen_names.extend(ctx.seen_names);
        return Ok(BookEnd {
            whole: Some(next),
            incomplete,
        });
    }
    cur.books[at] = next;
    keep_cursor(store, acct, lists, cur)?;
    Ok(BookEnd {
        whole: None,
        incomplete,
    })
}

#[cfg(test)]
#[path = "pass_icloud_tests.rs"]
mod tests;
