// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One Outlook or Microsoft 365 account's pass: its contacts read, their categories as labels, and
//! nothing sent. The matching, the merge and what "gone" means are the ones Google's and Apple's
//! contacts have ([`super::apply`]); only the reading is here.
//!
//! **Two ways to list.** A *whole* listing reads every contact in full. A *light* one reads only each
//! contact's id and version, and then the few that moved, one by one. Microsoft has a change feed as
//! well, but one per folder and only while a token lives; the light listing says the same for one
//! request per 500 contacts, and can't expire. A whole one is owed for a first read, for Copy again and
//! a one-off copy of the lists, once the last is [`FULL_AFTER_DAYS`] old, and when more than [`FEW`]
//! contacts moved, which is cheaper by the page.
//!
//! **Folders.** `/me/contacts` is the default folder alone, so the folders under it are listed too, and
//! theirs. A few are Outlook's own and hold nobody the user put there ([`is_outlooks_own`]).
//!
//! **What counts as gone.** Both listings name every contact, so one PM holds that is in neither may be
//! gone. Microsoft pages by counting from the start, though, so a contact deleted while PM reads moves
//! another past the page it would have been on. So each missing one is asked for by itself
//! ([`confirm_absent`]): it is gone if Microsoft doesn't have it, or has it in a folder PM doesn't read
//! (a contact deleted in Outlook sits in Deleted Items for a while). One PM can't ask about stays as it
//! is. Nobody is deleted in PM either way: the link becomes `gone` and the user is asked.
//!
//! **A category that nobody has any more** isn't a list that was deleted: PM reads no list of
//! categories, only those on contacts. The label stays, with whoever PM has in it.
//!
//! Generic over the store and the wire like the other two passes, with the same rules: no guard is held
//! across an `.await`, each page is one transaction, and every [`Stop`] is fixed words.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::time::Duration;

use chrono::{DateTime, Utc};
use reqwest::Url;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::apply::{self, Ctx, Stats};
use super::choices;
use super::groups::{self, GroupEntry};
use super::matching::Index;
use super::pass::{Ctl, End, Report, Stop, Store};
use super::wire::WireError;
use crate::contacts_accounts::{self, Acct, ListsChoice};
use crate::error::{Error, Result};
use crate::ingest::iso_now;
use crate::microsoft::{self, GraphReply, GRAPH_API};
use crate::people::{STATE_GONE, STATE_LINKED};
use crate::people_microsoft::map::{self, Contact, SELECT};

/// A whole listing is owed once the last one is this old.
const FULL_AFTER_DAYS: i64 = 7;
/// The most contacts read one by one: past it, reading the pages is less work.
const FEW: usize = 50;
/// The most missing contacts asked about in one pass. The rest are asked about in the next.
const ASK_MAX: usize = 200;
/// Contacts to a page: whole ones (notes can be long), and light ones.
const WHOLE_PAGE: usize = 100;
const LIGHT_PAGE: usize = 500;
/// The most pages one folder's listing has: four times what PM stores, read whole.
const PAGES_MAX: usize = 1_000;
const FOLDERS_MAX: usize = 100;
/// The most contacts PM remembers as making nobody ([`Cursor::nobody`]).
const NOBODY_MAX: usize = 5_000;
/// The longest a throttle is waited for.
const WAIT_MAX: Duration = Duration::from_secs(60 * 60);
const CURSOR_VERSION: u32 = 1;

/// Asks Microsoft for ids that stay the same when a contact moves between folders.
const STEADY_IDS: &str = "IdType=\"ImmutableId\"";

const REFUSED: &str = "Microsoft refused the request.";
const NOT_ALLOWED: &str = "Microsoft didn't let PM read this account's contacts.";
const NO_MAILBOX: &str = "Microsoft found no Outlook contacts for this account.";
const SERVER: &str = "Microsoft had a problem answering.";
const UNREADABLE: &str = "Microsoft sent something PM couldn't read.";
const TOO_BIG: &str = "Outlook has more contacts than PM reads.";
const TOO_MANY_FOLDERS: &str = "Outlook has more contact folders than PM reads.";
const NOT_ASKED: &str = "PM couldn't ask Microsoft.";

// --- the wire -------------------------------------------------------------------------------------------

/// Where the reads go: Microsoft in the app ([`GraphWire`]), a script in the tests. It can only read.
pub trait ReadWire: Sync {
    fn get(
        &self,
        url: &str,
    ) -> impl Future<Output = std::result::Result<GraphReply, WireError>> + Send;
}

/// Microsoft Graph, with the account's own Contacts sign-in.
pub struct GraphWire {
    token_key: String,
}

impl GraphWire {
    pub fn new(email: &str) -> GraphWire {
        GraphWire {
            token_key: contacts_accounts::microsoft_token_key(email),
        }
    }
}

impl ReadWire for GraphWire {
    async fn get(&self, url: &str) -> std::result::Result<GraphReply, WireError> {
        microsoft::authorized_read(&self.token_key, url, &[STEADY_IDS])
            .await
            .map_err(|e| match e {
                Error::Reauth(_) => WireError::SignedOut,
                Error::Http(_) => WireError::Offline,
                _ => WireError::Failed,
            })
    }
}

impl super::photos::PictureWire for GraphWire {
    async fn picture(&self, url: &str) -> std::result::Result<(u16, Vec<u8>), WireError> {
        microsoft::authorized_read_picture(
            &self.token_key,
            url,
            &[STEADY_IDS],
            crate::people::photos::MAX_BYTES,
        )
        .await
        .map_err(|e| match e {
            Error::Reauth(_) => WireError::SignedOut,
            Error::Http(_) => WireError::Offline,
            _ => WireError::Failed,
        })
    }
}

/// Where the photo of contact `id` is.
pub(super) fn photo_address(id: &str) -> String {
    address(&["contacts", id, "photo", "$value"], &[])
}

fn stop_of(e: WireError) -> Stop {
    match e {
        WireError::Offline | WireError::Lost => Stop::Offline,
        WireError::SignedOut => Stop::SignedOut,
        WireError::Failed => Stop::Failed(NOT_ASKED),
    }
}

/// Ask for `url` and read the answer: `None` for something that isn't there.
async fn ask<W: ReadWire>(
    wire: &W,
    url: &str,
    report: &mut Report,
) -> std::result::Result<Option<Value>, Stop> {
    let reply = wire.get(url).await.map_err(stop_of)?;
    match reply.status {
        200 => serde_json::from_str(&reply.body)
            .map(Some)
            .map_err(|_| Stop::Failed(UNREADABLE)),
        404 => Ok(None),
        401 => Err(Stop::SignedOut),
        403 => Err(Stop::Failed(NOT_ALLOWED)),
        429 | 503 => {
            report.wait = reply
                .retry_after
                .map(|wait| Duration::from_secs(wait).min(WAIT_MAX));
            Err(Stop::Busy)
        }
        500.. => Err(Stop::Failed(SERVER)),
        _ => Err(Stop::Failed(REFUSED)),
    }
}

/// `me/…` with each step escaped (ids are case-sensitive and can hold `/`, `+` and `=`).
fn address(steps: &[&str], query: &[(&str, &str)]) -> String {
    let mut url = Url::parse(GRAPH_API).expect("the Graph address is one");
    url.path_segments_mut()
        .expect("the Graph address has a path")
        .push("me")
        .extend(steps);
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query);
    }
    url.into()
}

/// The page after this one. One that isn't Microsoft's is refused by the wire.
fn next_link(page: &Value) -> Option<String> {
    let next = page.get("@odata.nextLink").and_then(Value::as_str);
    next.map(str::to_string)
}

fn entries(page: &Value) -> std::result::Result<&Vec<Value>, Stop> {
    let items = page.get("value").and_then(Value::as_array);
    items.ok_or(Stop::Failed(UNREADABLE))
}

// --- the cursor -------------------------------------------------------------------------------------------

/// Where the account's sync has got to. Ids and versions only, never anything of a contact.
#[derive(Clone, Default, Serialize, Deserialize)]
struct Cursor {
    #[serde(default)]
    microsoft: u32,
    /// When the last whole listing finished.
    #[serde(default)]
    full_at: Option<String>,
    /// Contacts that made nobody (nothing to call them by, or PM couldn't take them) at the version
    /// they had: read again only once they change, or by a whole listing.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    nobody: BTreeMap<String, String>,
}

/// The account's cursor; a missing, damaged or foreign one reads as the empty one.
fn load_cursor(conn: &Connection, acct: Acct) -> Result<Cursor> {
    let text: Option<Option<String>> = conn
        .query_row(
            "SELECT cursor FROM connector_sources WHERE id = ?1",
            params![contacts_accounts::source_id_for(acct)],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text
        .flatten()
        .and_then(|t| serde_json::from_str::<Cursor>(&t).ok())
        .filter(|c| c.microsoft == CURSOR_VERSION)
        .unwrap_or_default())
}

/// A row that isn't there (the account was stopped meanwhile) is left alone.
fn store_cursor(conn: &Connection, acct: Acct, cursor: Option<&Cursor>) -> Result<()> {
    conn.execute(
        "UPDATE connector_sources SET cursor = ?2 WHERE id = ?1",
        params![
            contacts_accounts::source_id_for(acct),
            cursor.map(|c| serde_json::to_string(c).unwrap_or_default())
        ],
    )?;
    Ok(())
}

/// Forget where the sync has got to, so the next pass reads every contact.
pub(super) fn forget_place(conn: &Connection, acct: Acct) -> Result<()> {
    store_cursor(conn, acct, None)
}

fn aged(full_at: Option<&str>, now: DateTime<Utc>) -> bool {
    let at = full_at.and_then(|t| DateTime::parse_from_rfc3339(t).ok());
    at.is_none_or(|at| now.signed_duration_since(at) >= chrono::Duration::days(FULL_AFTER_DAYS))
}

// --- the folders ------------------------------------------------------------------------------------------

/// Whether a folder is one Outlook keeps for itself: the people you wrote to once, a copy of your
/// organisation's directory, chat's buddy lists. Nobody in them is someone the user added, and the
/// first alone can hold thousands. By their names, which Exchange never translates. "Companies" is
/// left in: people name a folder that.
fn is_outlooks_own(name: &str) -> bool {
    const OWN: [&str; 6] = [
        "Recipient Cache",
        "GAL Contacts",
        "Organizational Contacts",
        "PeopleCentricConversation Buddies",
        "Skype for Business Contacts",
        "Lync Contacts",
    ];
    OWN.iter().any(|own| own.eq_ignore_ascii_case(name.trim()))
        || (name.starts_with('{') && name.ends_with('}'))
}

/// The folders to read: `None` is the default one, by whose own address its contacts are asked for.
async fn folders<W: ReadWire>(
    wire: &W,
    report: &mut Report,
) -> std::result::Result<Vec<Option<String>>, Stop> {
    let query = [("$select", "id,displayName"), ("$top", "100")];
    let mut found: Vec<Option<String>> = vec![None];
    let mut at = 0;
    // Each folder found is asked for the ones under it.
    while at < found.len() {
        let first = match &found[at] {
            None => address(&["contactFolders"], &query),
            Some(id) => address(&["contactFolders", id, "childFolders"], &query),
        };
        let mut next = Some(first);
        let mut pages = 0;
        while let Some(url) = next {
            pages += 1;
            let page = match ask(wire, &url, report).await? {
                Some(page) => page,
                None if at == 0 => return Err(Stop::Failed(NO_MAILBOX)),
                // Deleted since it was named: its contacts went with it.
                None => break,
            };
            for folder in entries(&page)? {
                let text = |key: &str| folder.get(key).and_then(Value::as_str);
                let Some(id) = text("id").filter(|id| !id.is_empty()) else {
                    return Err(Stop::Failed(UNREADABLE));
                };
                let known = found.iter().flatten().any(|f| f == id);
                if !known && !is_outlooks_own(text("displayName").unwrap_or_default()) {
                    found.push(Some(id.to_string()));
                }
            }
            if found.len() > FOLDERS_MAX || pages > FOLDERS_MAX {
                return Err(Stop::Failed(TOO_MANY_FOLDERS));
            }
            next = next_link(&page);
        }
        at += 1;
    }
    Ok(found)
}

// --- the pass ---------------------------------------------------------------------------------------------

/// What PM holds of one of the account's contacts.
struct Held {
    state: String,
    etag: Option<String>,
}

fn held(conn: &Connection, acct: Acct) -> Result<HashMap<String, Held>> {
    let mut stmt = conn.prepare(
        "SELECT external_id, state, etag FROM person_sources \
          WHERE provider = ?1 AND account = ?2 AND external_id IS NOT NULL",
    )?;
    let rows = stmt
        .query_map(params![acct.provider, acct.email], |r| {
            let of = Held {
                state: r.get(1)?,
                etag: r.get(2)?,
            };
            Ok((r.get(0)?, of))
        })?
        .collect::<std::result::Result<_, _>>()?;
    Ok(rows)
}

/// Whether a listed contact has to be read. One PM isn't in step with is read when it changed, one
/// marked gone because it is back, one PM doesn't know because it is new. The rest (a contact the user
/// keeps in PM only, or whose person they deleted) stay unread.
fn is_owed(held: Option<&Held>, nobody: Option<&String>, version: &str) -> bool {
    match held {
        None => nobody.is_none_or(|was| was != version),
        Some(link) if link.state == STATE_LINKED => link.etag.as_deref() != Some(version),
        Some(link) => link.state == STATE_GONE,
    }
}

/// One pass, and what it has met so far.
struct Pass<'a, S, W> {
    store: &'a S,
    wire: &'a W,
    acct: Acct<'a>,
    lists: ListsChoice,
    /// Whether the categories are read as labels in this pass.
    reads_lists: bool,
    folders: Vec<Option<String>>,
    /// Every contact a listing named.
    listed: HashSet<String>,
    /// The folders those are in, by their own ids: the default one's isn't in `folders`.
    listed_in: HashSet<String>,
    /// Labels made by this pass ([`groups::apply_groups`]).
    arrived: HashSet<i64>,
    seen: HashSet<i64>,
    nobody: BTreeMap<String, String>,
}

/// Run one pass for `acct`.
pub async fn run_pass<S: Store, W: ReadWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
) -> End {
    let mut report = Report::default();
    let stop = run(store, wire, acct, ctl, &mut report).await.err();
    End { report, stop }
}

async fn run<S: Store, W: ReadWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    report: &mut Report,
) -> std::result::Result<(), Stop> {
    let (cursor, lists, reads_lists, paused) = store.with(|c| {
        Ok((
            load_cursor(c, acct)?,
            contacts_accounts::lists_for(c, acct)?,
            contacts_accounts::reads_lists_for(c, acct)?,
            contacts_accounts::paused_since_for(c, acct)?.is_some(),
        ))
    })?;
    // Paused after the accounts that are due were listed: nothing is asked of Microsoft.
    if paused {
        return Err(Stop::Stopped);
    }
    let owed = ctl.force_full || lists.copy_owed() || aged(cursor.full_at.as_deref(), ctl.now);
    let mut pass = Pass {
        store,
        wire,
        acct,
        lists,
        reads_lists,
        folders: folders(wire, report).await?,
        listed: HashSet::new(),
        listed_in: HashSet::new(),
        arrived: HashSet::new(),
        seen: HashSet::new(),
        nobody: cursor.nobody.clone(),
    };
    let few = if owed {
        None
    } else {
        pass.light(report).await?
    };
    let full = few.is_none();
    match few {
        Some(few) => pass.read_each(few, report).await?,
        None => pass.whole(report).await?,
    }
    let absent = pass.confirm_absent(report).await?;
    pass.finish(absent, full, &cursor, ctl, report)
}

impl<S: Store, W: ReadWire> Pass<'_, S, W> {
    /// Note a contact as listed. Says whether it is the first time (a page can repeat one, and a contact
    /// can be moved while PM reads).
    fn list(&mut self, id: &str, folder: Option<&str>) -> bool {
        if let Some(folder) = folder {
            self.listed_in.insert(folder.to_string());
        }
        self.listed.insert(id.to_string())
    }

    fn contacts_url(&self, folder: usize, select: &str, page: usize) -> String {
        let top = page.to_string();
        let query = [("$select", select), ("$top", top.as_str())];
        match &self.folders[folder] {
            None => address(&["contacts"], &query),
            Some(id) => address(&["contactFolders", id, "contacts"], &query),
        }
    }

    /// List every contact by its version, and answer with those to read, each with its folder's place.
    /// `None` when so many moved that a whole listing is the better way.
    async fn light(
        &mut self,
        report: &mut Report,
    ) -> std::result::Result<Option<Vec<(usize, String)>>, Stop> {
        let (acct, store) = (self.acct, self.store);
        let held = store.with(|c| held(c, acct))?;
        let mut owed = Vec::new();
        for folder in 0..self.folders.len() {
            let first = self.contacts_url(folder, "id,changeKey,parentFolderId", LIGHT_PAGE);
            let mut next = Some(first);
            let mut pages = 0;
            while let Some(url) = next {
                pages += 1;
                if pages > PAGES_MAX {
                    return Err(Stop::Failed(TOO_BIG));
                }
                let page = ask(self.wire, &url, report).await?;
                let page = page.ok_or(Stop::Failed(REFUSED))?;
                for item in entries(&page)? {
                    let text = |key: &str| item.get(key).and_then(Value::as_str);
                    let id = text("id").ok_or(Stop::Failed(UNREADABLE))?;
                    if self.list(id, text("parentFolderId")) {
                        let version = text("changeKey").unwrap_or_default();
                        if is_owed(held.get(id), self.nobody.get(id), version) {
                            owed.push((folder, id.to_string()));
                        }
                    }
                }
                if owed.len() > FEW {
                    // Read from the start again, in full.
                    self.listed.clear();
                    self.listed_in.clear();
                    return Ok(None);
                }
                next = next_link(&page);
            }
        }
        Ok(Some(owed))
    }

    /// Read these contacts one by one.
    async fn read_each(
        &mut self,
        few: Vec<(usize, String)>,
        report: &mut Report,
    ) -> std::result::Result<(), Stop> {
        let mut read = Vec::new();
        for (folder, id) in few {
            let query = [("$select", SELECT)];
            let url = match &self.folders[folder] {
                None => address(&["contacts", &id], &query),
                Some(within) => address(&["contactFolders", within, "contacts", &id], &query),
            };
            // One that went since it was listed is missed by the next pass, which asks about it.
            if let Some(contact) = ask(self.wire, &url, report).await? {
                read.push(map::read_contact(&contact).ok_or(Stop::Failed(UNREADABLE))?);
            }
        }
        self.apply(&read, report)
    }

    /// Read every contact in full, a page at a time.
    async fn whole(&mut self, report: &mut Report) -> std::result::Result<(), Stop> {
        for folder in 0..self.folders.len() {
            let mut next = Some(self.contacts_url(folder, SELECT, WHOLE_PAGE));
            let mut pages = 0;
            while let Some(url) = next {
                pages += 1;
                if pages > PAGES_MAX {
                    return Err(Stop::Failed(TOO_BIG));
                }
                let page = ask(self.wire, &url, report).await?;
                let page = page.ok_or(Stop::Failed(REFUSED))?;
                let mut read = Vec::new();
                for item in entries(&page)? {
                    let contact = map::read_contact(item).ok_or(Stop::Failed(UNREADABLE))?;
                    if self.list(&contact.mapped.resource_name, contact.folder.as_deref()) {
                        read.push(contact);
                    }
                }
                self.apply(&read, report)?;
                next = next_link(&page);
            }
        }
        Ok(())
    }

    /// Apply contacts to PM, their categories first so each is a label to be in, in one transaction.
    fn apply(
        &mut self,
        contacts: &[Contact],
        report: &mut Report,
    ) -> std::result::Result<(), Stop> {
        if contacts.is_empty() {
            return Ok(());
        }
        let categories: Vec<GroupEntry> = map::all_categories(contacts)
            .into_iter()
            .map(|c| GroupEntry {
                resource_name: c.id.clone(),
                name: c.name.clone(),
                // Its name is all a category is, and it can't change: one version for good, so a name
                // the user gives the label in PM stays.
                etag: Some("category".into()),
                user_group: true,
                deleted: false,
            })
            .collect();
        let (acct, lists, reads_lists) = (self.acct, &self.lists, self.reads_lists);
        let mut arrived = std::mem::take(&mut self.arrived);
        let mut ctx = Ctx {
            acct,
            now: String::new(),
            labels: groups::LabelMap::default(),
            stats: Stats::default(),
            seen: std::mem::take(&mut self.seen),
            seen_names: HashSet::new(),
        };
        let done = self.store.with(|conn| {
            // Stopped, paused or its lists chosen again while Microsoft was answering.
            if !choices::still_wanted(conn, acct, lists)? {
                return Ok(None);
            }
            let tx = conn.unchecked_transaction()?;
            ctx.now = iso_now(&tx)?;
            let mut changed = false;
            if reads_lists {
                // Not sending: PM never owes Outlook the deletion of a category.
                changed =
                    groups::apply_groups(&tx, acct, &categories, false, &mut arrived)?.changed;
            }
            ctx.labels = groups::label_map(&tx, acct)?;
            let mut idx = Index::default();
            for contact in contacts {
                apply::apply_entry(&tx, &mut ctx, &mut idx, &contact.mapped)?;
            }
            let mut known = tx.prepare(
                "SELECT EXISTS(SELECT 1 FROM person_sources \
                  WHERE provider = ?1 AND account = ?2 AND external_id = ?3)",
            )?;
            let mut made_nobody = Vec::new();
            for contact in contacts {
                let id = &contact.mapped.resource_name;
                let made: bool =
                    known.query_row(params![acct.provider, acct.email, id], |r| r.get(0))?;
                if !made {
                    made_nobody.push(id.clone());
                }
            }
            drop(known);
            tx.commit()?;
            Ok(Some((changed, made_nobody)))
        })?;
        let Some((labels_changed, made_nobody)) = done else {
            return Err(Stop::Stopped);
        };
        let made_nobody: HashSet<String> = made_nobody.into_iter().collect();
        for contact in contacts {
            let m = &contact.mapped;
            self.nobody.remove(&m.resource_name);
            let version = m.etag.clone().unwrap_or_default();
            if made_nobody.contains(&m.resource_name) && self.nobody.len() < NOBODY_MAX {
                self.nobody.insert(m.resource_name.clone(), version);
            }
        }
        self.arrived = arrived;
        self.seen = ctx.seen;
        report.created += ctx.stats.created;
        report.updated += ctx.stats.updated;
        report.gone += ctx.stats.gone;
        report.skipped += ctx.stats.skipped;
        report.changed |= labels_changed || ctx.stats.changed();
        Ok(())
    }

    /// Of the contacts PM is in step with and no listing named, those that are gone (see the module's
    /// words). The rest are noted as listed, so nothing judges them by their absence.
    async fn confirm_absent(
        &mut self,
        report: &mut Report,
    ) -> std::result::Result<Vec<String>, Stop> {
        let (acct, store) = (self.acct, self.store);
        let mut missing: Vec<String> = store
            .with(|c| held(c, acct))?
            .into_iter()
            .filter(|(id, link)| link.state == STATE_LINKED && !self.listed.contains(id))
            .map(|(id, _)| id)
            .collect();
        missing.sort_unstable();
        let mut gone = Vec::new();
        for (asked, id) in missing.into_iter().enumerate() {
            let stays = if asked < ASK_MAX {
                let url = address(&["contacts", &id], &[("$select", "id,parentFolderId")]);
                match ask(self.wire, &url, report).await? {
                    None => false,
                    Some(contact) => {
                        let folder = contact.get("parentFolderId").and_then(Value::as_str);
                        let read = |f: &str| {
                            self.listed_in.contains(f)
                                || self.folders.iter().flatten().any(|o| o == f)
                        };
                        folder.is_none_or(read)
                    }
                }
            } else {
                true
            };
            if stays {
                self.listed.insert(id);
            } else {
                gone.push(id);
            }
        }
        Ok(gone)
    }

    /// Mark who is gone, and note where the sync has got to.
    fn finish(
        self,
        absent: Vec<String>,
        full: bool,
        was: &Cursor,
        ctl: &Ctl,
        report: &mut Report,
    ) -> std::result::Result<(), Stop> {
        let mut nobody = self.nobody;
        nobody.retain(|id, _| self.listed.contains(id));
        let next = Cursor {
            microsoft: CURSOR_VERSION,
            full_at: if full {
                Some(ctl.now.to_rfc3339())
            } else {
                was.full_at.clone()
            },
            nobody,
        };
        let (acct, lists) = (self.acct, &self.lists);
        let mut ctx = Ctx {
            acct,
            now: String::new(),
            labels: groups::LabelMap::default(),
            stats: Stats::default(),
            seen: self.seen,
            seen_names: self.listed,
        };
        let alive = self.store.with(|conn| {
            if !choices::still_wanted(conn, acct, lists)? {
                return Ok(false);
            }
            let tx = conn.unchecked_transaction()?;
            ctx.now = iso_now(&tx)?;
            if !absent.is_empty() {
                apply::mark_absent_gone(&tx, &mut ctx)?;
            }
            store_cursor(&tx, acct, Some(&next))?;
            tx.execute(
                "UPDATE connector_sources SET last_synced_at = ?2, state = 'ok' WHERE id = ?1",
                params![contacts_accounts::source_id_for(acct), ctx.now],
            )?;
            if full {
                choices::note_lists_copied(&tx, acct, lists)?;
            }
            tx.commit()?;
            Ok(true)
        })?;
        if !alive {
            return Err(Stop::Stopped);
        }
        report.full = full;
        report.gone += ctx.stats.gone;
        report.changed |= ctx.stats.changed();
        Ok(())
    }
}

#[cfg(test)]
#[path = "pass_microsoft_tests.rs"]
mod tests;
