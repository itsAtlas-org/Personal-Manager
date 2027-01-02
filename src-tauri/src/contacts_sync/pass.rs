// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! One account's pass over Google's contacts (spec 7.3). Its order is the same for every pass, whatever
//! came before it:
//!
//! 1. **What the user deleted is deleted at Google** ([`outbound::run_deletes`]): the contacts they
//!    asked for, then the groups of the labels. Read first, a group still standing would come back as
//!    the label the user has just deleted.
//! 2. **The contact groups are read**, so a membership reads as a label, and a group Google deleted is
//!    known to be gone.
//! 3. **PM's other changes are sent** ([`outbound::run`]). Each contact is merged with what Google has
//!    now: by an older reading of the groups, a contact out of a deleted group would read as one the
//!    user took off that label at Google. They still go before the people are listed, or an older copy
//!    of a contact would be read back over a change waiting to be sent.
//! 4. **The people are listed**, full or incremental.
//!
//! Generic over where the store is ([`Store`]) and where Google is ([`PeopleWire`]), so every rule is
//! tested with a scripted Google and a throwaway store. Three rules shape it:
//!
//! - **The DB guard is never held across an `.await`.** A request is awaited with no guard; each
//!   page is then applied inside one [`Store::with`] call, which holds the guard only for the
//!   synchronous work. The production store re-checks the store epoch under the guard on every call
//!   and refuses once it has changed, so a pass writes nothing after a vault switch (spec 7.6).
//! - **The sync token is written with the last page, or not at all.** Each page is one transaction;
//!   the new token joins the last page's, so a listing that ends early (an error, the page cap, a
//!   contact PM could not fetch whole) stores no token and implies no deletion, and the next pass
//!   lists the same changes again.
//! - **A full sync diffs.** It matches every contact to the link PM already holds, so it creates
//!   nobody twice. Only a *complete* full listing marks absent contacts `gone`, and that never
//!   deletes a person.
//!
//! Nothing a response body says reaches an error here: every [`Stop`] is fixed words, except the
//! API-disabled one, which carries only Google's enable link.

use std::collections::HashSet;

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use serde_json::Value;

use super::apply::{self, Ctx, Stats};
use super::choices;
use super::cursor::{self, Cursor, FullReason};
use super::groups::{self, GroupEntry, GroupStats};
use super::matching::Index;
use super::outbound;
use super::wire::{PeopleWire, Reply, WireError};
use crate::contacts_accounts::{self, Acct, ListsChoice};
use crate::error::Result;
use crate::ingest::iso_now;
use crate::people::outbox;
use crate::people_google::classify::Verdict;
use crate::people_google::map::{read_person, Mapped};
use crate::people_google::plan::{self, list_params_hash, RequestPlan};

/// The most pages one listing reads: 100,000 contacts, four times what PM stores. A listing that is
/// still going past it ended early.
const MAX_PAGES: usize = 100;

/// Why a pass stopped before it finished. Words only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stop {
    /// The store changed (another vault opened) while the pass ran: it wrote nothing since.
    StoreChanged,
    /// No store is open (locked, or taken for a move).
    NoStore,
    /// The account was stopped (Stop syncing, Forget its links) while the pass ran: it writes nothing
    /// more, so nobody it listed after that is brought in.
    Stopped,
    /// The network didn't answer. Not a refusal.
    Offline,
    /// Google no longer has a sign-in for the account: it needs reconnecting.
    SignedOut,
    /// Rate limited (a 429, or the quota's 403): back off.
    Busy,
    /// The People API isn't enabled on the Google Cloud project: the sentence says where to turn it
    /// on. Holds a link and no contact data.
    ApiDisabled(String),
    /// Anything else, in fixed words.
    Failed(&'static str),
}

impl Stop {
    /// Why a pass stopped, in fixed words for the log: never a link or anything a reply said.
    pub(super) fn log_words(&self) -> &'static str {
        match self {
            Stop::StoreChanged => "another vault was opened",
            Stop::NoStore => "no vault was open",
            Stop::Stopped => "syncing was changed while it ran",
            Stop::Offline => "no connection",
            Stop::SignedOut => "the sign-in no longer works",
            Stop::Busy => "asked to slow down, or a server error",
            Stop::ApiDisabled(_) => "the People API is off",
            Stop::Failed(sentence) => sentence,
        }
    }
}

/// What a store failure is called, whichever provider's pass ran into it: the cause (a constraint, a full
/// disk) is never put in words.
pub const DB_FAILED: &str = "PM couldn't save what it read from your contacts.";
pub(super) const UNREADABLE: &str = "Google sent something PM couldn't read.";
pub(super) const REFUSED: &str = "Google refused the request.";
pub(super) const SERVER: &str = "Google had a problem answering.";
const TOO_BIG: &str = "Google's list of contacts was longer than PM reads.";

impl From<WireError> for Stop {
    fn from(e: WireError) -> Stop {
        match e {
            WireError::Offline | WireError::Lost => Stop::Offline,
            WireError::SignedOut => Stop::SignedOut,
            WireError::Failed => Stop::Failed("PM couldn't ask Google."),
        }
    }
}

/// What the pass reads and writes the store through.
pub trait Store: Sync {
    /// Run `f` on the open store with its guard held (synchronously: never across an await), or say
    /// why it can't: no store, or not the store the pass began in.
    fn with<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> std::result::Result<T, Stop>;

    /// The people whose merge Undo strip is showing right now. [`Ctl::held`] is what it said when the
    /// turn began; a merge made while the pass runs only shows here, so the outbound pass asks again
    /// before each person's send. Nobody, for a store with no shelf.
    fn held_people(&self) -> Vec<i64> {
        Vec::new()
    }

    /// The deletes an Undo may still take back: nothing of them is deleted at a provider yet. None,
    /// for a store with no Undo to offer.
    fn undo_open(&self) -> UndoOpen {
        UndoOpen::default()
    }
}

/// What a Trash or a deleted label still offers to take back.
#[derive(Default, Clone)]
pub struct UndoOpen {
    /// People just moved to Trash.
    pub people: Vec<i64>,
    /// Groups (or iCloud lists) of labels just deleted, by the provider's name for each.
    pub groups: Vec<String>,
}

/// What a pass is asked to do.
pub struct Ctl {
    pub now: DateTime<Utc>,
    /// Run a full sync whatever the cursor says (a link, Copy again).
    pub force_full: bool,
    /// A full sync that was due was refused with a 429 earlier and is waiting out its ladder: keep
    /// using the incremental token meanwhile (until day 7).
    pub full_blocked: bool,
    /// The scopes the account's token holds (the keychain's answer, read before the pass): with the
    /// account's mode and choice they say whether PM may send ([`contacts_accounts::sending_status`]).
    /// `None` reads as Off, so a pass built without one only reads.
    pub scope: Option<String>,
    /// People whose merge Undo strip is still showing: nothing is sent for them yet (spec 7.5).
    pub held: Vec<i64>,
}

/// What a pass did. Counts only.
#[derive(Default, Clone)]
pub struct Report {
    /// Anything in PM changed (a person made, a field applied, a link gone, a label made).
    pub changed: bool,
    /// A full sync completed.
    pub full: bool,
    pub created: usize,
    pub updated: usize,
    pub gone: usize,
    pub skipped: usize,
    /// The full sync that was due got a 429 on its first page and the pass used the token instead.
    pub full_rate_limited: bool,
    /// Contacts the outbound pass sent a change, a create or a delete for.
    pub sent: usize,
    /// Items the outbound pass could not send (Google refused one, or it couldn't be read): each
    /// stays waiting, and the account backs off its ladder.
    pub send_failed: usize,
    /// The HTTP number of the last change Google refused, for the account's sentence.
    pub refused: Option<u16>,
    /// What Google didn't take of the contacts it refused, in PM's words, each once.
    pub refused_fields: Vec<&'static str>,
    /// A refused contact was sent field by field and none of it went: the trouble isn't in one field,
    /// so no other contact of the pass is taken apart.
    pub apart_in_vain: bool,
    /// A throttled pass whose server said how long to wait (Apple's Retry-After, capped): the account
    /// waits at least this long, whatever its ladder says.
    pub wait: Option<std::time::Duration>,
}

/// How a pass ended: what it did, and why it stopped early if it did.
pub struct End {
    pub report: Report,
    pub stop: Option<Stop>,
}

/// Run one pass for `acct` (a provider's account, by its lowercased address).
pub async fn run_pass<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
) -> End {
    let mut report = Report::default();
    let stop = run(store, wire, acct, ctl, &mut report).await.err();
    End { report, stop }
}

async fn run<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    report: &mut Report,
) -> std::result::Result<(), Stop> {
    let (mut cur, lists, reads_lists, paused) = store.with(|c| {
        Ok((
            cursor::load(c, acct)?,
            contacts_accounts::lists_for(c, acct)?,
            contacts_accounts::reads_lists_for(c, acct)?,
            contacts_accounts::paused_since_for(c, acct)?.is_some(),
        ))
    })?;
    // Paused after the accounts that are due were listed: nothing is asked of Google.
    if paused {
        return Err(Stop::Stopped);
    }

    // The order is the module's rule (see its docs): deletes, groups, the other sends, people.
    outbound::run_deletes(store, wire, acct, ctl, &lists, report).await?;
    if reads_lists {
        report.changed |= sync_groups(store, wire, acct, ctl, &lists, &mut cur)
            .await?
            .changed;
    }
    outbound::run(store, wire, acct, ctl, &lists, report).await?;

    // A create sent 15 minutes ago that no listing has shown: one full listing, at most one an
    // hour, to find the contact by its `pm.uid` (spec 7.5).
    let lost = !ctl.force_full
        && cur.lost_listing_allowed(ctl.now)
        && store.with(|c| outbound::lost_create_due(c, acct, ctl.now))?;
    // Copying the lists once is done by a full listing, so one is owed until it has finished.
    let reason = cur
        .full_reason(ctl.now, ctl.force_full || lists.copy_owed())
        .or(lost.then_some(FullReason::LostCreate));
    let mut ran_full = false;
    if let Some(reason) = reason {
        // A due-but-not-yet-needed full sync that was rate limited waits its ladder out: the token
        // still works until day 7.
        let optional = matches!(reason, FullReason::Aged | FullReason::LostCreate);
        let wait = reason == FullReason::Aged && ctl.full_blocked && cur.token_usable(ctl.now);
        if reason == FullReason::LostCreate {
            cur.lost_full_at = Some(ctl.now.to_rfc3339());
        }
        if !wait {
            match list_people(store, wire, acct, &lists, &mut cur, true, ctl, report).await? {
                Listed::Done => ran_full = true,
                Listed::Busy => {
                    if optional && cur.token_usable(ctl.now) {
                        report.full_rate_limited = true;
                    } else {
                        return Err(Stop::Busy);
                    }
                }
                Listed::NeedsFull => return Err(Stop::Failed(REFUSED)),
            }
        }
    }
    if !ran_full {
        match list_people(store, wire, acct, &lists, &mut cur, false, ctl, report).await? {
            Listed::Done => {}
            // The token won't do (Google says it expired): a full sync that diffs, never one that
            // re-creates.
            Listed::NeedsFull => {
                match list_people(store, wire, acct, &lists, &mut cur, true, ctl, report).await? {
                    Listed::Done => {}
                    Listed::Busy => return Err(Stop::Busy),
                    Listed::NeedsFull => return Err(Stop::Failed(REFUSED)),
                }
            }
            Listed::Busy => return Err(Stop::Busy),
        }
    }
    store.with(|c| {
        c.execute(
            "UPDATE connector_sources SET last_synced_at = ?2, state = 'ok' WHERE id = ?1",
            params![contacts_accounts::source_id_for(acct), iso_now(c)?],
        )?;
        if report.full {
            choices::note_lists_copied(c, acct, &lists)?;
        }
        Ok(())
    })
}

// --- answers --------------------------------------------------------------------------------------------

pub(super) fn parse_json(body: &str) -> std::result::Result<Value, Stop> {
    serde_json::from_str(body).map_err(|_| Stop::Failed(UNREADABLE))
}

/// Why a reply that isn't a success stops the pass. The body is read for nothing but the API-disabled
/// 403's enable link.
pub(super) fn stop_for(reply: &Reply) -> Stop {
    match reply.verdict {
        Verdict::RateLimited => Stop::Busy,
        Verdict::ApiDisabled => {
            Stop::ApiDisabled(contacts_accounts::api_disabled_error(&reply.body).to_string())
        }
        Verdict::Reauth | Verdict::InsufficientScope => Stop::SignedOut,
        Verdict::ServerError => Stop::Failed(SERVER),
        _ => Stop::Failed(REFUSED),
    }
}

async fn send<W: PeopleWire>(wire: &W, plan: &RequestPlan) -> std::result::Result<Reply, Stop> {
    wire.send(plan).await.map_err(Stop::from)
}

// --- the contact groups ---------------------------------------------------------------------------------

/// List the account's contact groups and apply them as labels. A full listing (no token yet, an
/// expired one, or a group whose name PM never noted: [`groups::names_to_learn`]) also notes the linked groups it didn't list as deleted in Google. When everyone has to
/// be listed again for what it found ([`GroupStats::relist`]), the people's token goes with the
/// groups' changes, so a pass that stops here still owes that listing.
async fn sync_groups<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    ctl: &Ctl,
    lists: &ListsChoice,
    cur: &mut Cursor,
) -> std::result::Result<GroupStats, Stop> {
    let mut full =
        cur.groups_token.is_none() || store.with(|conn| groups::names_to_learn(conn, acct))?;
    loop {
        let mut entries: Vec<GroupEntry> = Vec::new();
        let mut listed: HashSet<String> = HashSet::new();
        let mut page: Option<String> = None;
        let mut next_token: Option<String> = None;
        let mut expired = false;
        let mut complete = false;
        for _ in 0..MAX_PAGES {
            let token = if full {
                None
            } else {
                cur.groups_token.as_deref()
            };
            let reply = send(wire, &plan::list_groups(token, page.as_deref())).await?;
            match reply.verdict {
                Verdict::Ok => {}
                Verdict::ExpiredSyncToken => {
                    expired = true;
                    break;
                }
                _ => return Err(stop_for(&reply)),
            }
            let body = parse_json(&reply.body)?;
            for g in body
                .get("contactGroups")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if let Some(entry) = groups::parse_group(g) {
                    listed.insert(entry.resource_name.clone());
                    entries.push(entry);
                }
            }
            page = body
                .get("nextPageToken")
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty())
                .map(str::to_string);
            if page.is_none() {
                next_token = body
                    .get("nextSyncToken")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                complete = true;
                break;
            }
        }
        if expired {
            if full {
                return Err(Stop::Failed(REFUSED));
            }
            full = true;
            continue;
        }
        if !complete {
            return Err(Stop::Failed(TOO_BIG));
        }
        let mut next = cur.clone();
        next.groups_token = next_token;
        let read = store.with(|conn| {
            if !choices::still_wanted(conn, acct, lists)? {
                return Ok(None);
            }
            let tx = conn.unchecked_transaction()?;
            // A group delete PM owes goes out only while lists are kept: copied once, the list comes in.
            let sending = contacts_accounts::sends_lists_for(&tx, acct)?
                && outbound::sending_on(&tx, acct, ctl.scope.as_deref())?;
            let mut read = groups::apply_groups(&tx, acct, &entries, sending, &mut next.arrived)?;
            outbox::give_up_on_groups_asked(&tx, acct, ctl.now)?;
            if full {
                read.changed |= groups::mark_missing_groups(&tx, acct, &listed)?.changed;
            }
            if read.relist {
                next.token = None;
            }
            cursor::store(&tx, acct, &next)?;
            tx.commit()?;
            Ok(Some(read))
        })?;
        let read = read.ok_or(Stop::Stopped)?;
        *cur = next;
        return Ok(read);
    }
}

// --- the people -----------------------------------------------------------------------------------------

/// How a people listing ended.
enum Listed {
    Done,
    /// The changes since the token won't do: it has expired, or everyone has to be listed again.
    NeedsFull,
    /// The first page of a full sync was rate limited.
    Busy,
}

/// How reading a cut contact whole ended.
enum Whole {
    Got(Box<Mapped>),
    /// Not now (a server that stumbled, an answer PM couldn't read): skipped this pass, and the token
    /// withheld so the next pass lists the contact again.
    Later,
    /// Never (Google has no such contact, or won't show it): skipped, but the listing still counts.
    /// A contact that can never be read must not keep a full sync from ever finishing; it stays as
    /// it was until it next changes in Google.
    Never,
}

/// A contact the list call may have cut (exactly 100 emails or numbers), read whole with
/// `people.get`. `listed` is the entry the listing gave: only the whole copy's values are taken from
/// the get, because Google fills the identity of a renamed contact (`previousResourceNames`) only on
/// a listing.
async fn fetch_whole<W: PeopleWire>(wire: &W, listed: &Mapped) -> std::result::Result<Whole, Stop> {
    let Ok(request) = plan::get_person(&listed.resource_name) else {
        return Ok(Whole::Never);
    };
    let reply = match wire.send(&request).await {
        Ok(reply) => reply,
        Err(WireError::Failed) => return Ok(Whole::Later),
        Err(e) => return Err(Stop::from(e)),
    };
    match reply.verdict {
        Verdict::Ok => {}
        Verdict::Gone | Verdict::BadRequest => return Ok(Whole::Never),
        Verdict::Other(_) | Verdict::ServerError => return Ok(Whole::Later),
        _ => return Err(stop_for(&reply)),
    }
    let Ok(person) = serde_json::from_str::<Value>(&reply.body) else {
        return Ok(Whole::Later);
    };
    Ok(match read_person(&person) {
        Some(mut m) => {
            // `people.get` is the whole contact, however many values it has.
            m.may_be_cut = false;
            m.previous_names = listed.previous_names.clone();
            Whole::Got(Box::new(m))
        }
        None => Whole::Never,
    })
}

#[allow(clippy::too_many_arguments)] // one pass's inputs; a struct would only rename them
async fn list_people<S: Store, W: PeopleWire>(
    store: &S,
    wire: &W,
    acct: Acct<'_>,
    lists: &ListsChoice,
    cur: &mut Cursor,
    full: bool,
    ctl: &Ctl,
    report: &mut Report,
) -> std::result::Result<Listed, Stop> {
    let sync_token = if full { None } else { cur.token.clone() };
    let before = report.clone();
    let mut ctx = Ctx {
        acct,
        now: String::new(),
        labels: store.with(|c| groups::label_map(c, acct))?,
        stats: Stats::default(),
        seen: HashSet::new(),
        seen_names: HashSet::new(),
    };
    // Something this listing should have applied wasn't: it stores no token, so the next one lists it.
    let mut incomplete = false;
    // The groups are read again when a contact names a group PM has no label for yet (made after the
    // last reading), and not again for a group already asked about: one Google doesn't show must not
    // cost a reading on every page.
    let mut asked_about: HashSet<String> = HashSet::new();
    let mut page_token: Option<String> = None;
    for page_no in 0..MAX_PAGES {
        let request = plan::list_connections(sync_token.as_deref(), page_token.as_deref());
        let reply = send(wire, &request).await?;
        match reply.verdict {
            Verdict::Ok => {}
            Verdict::ExpiredSyncToken if !full => return Ok(Listed::NeedsFull),
            Verdict::RateLimited if full && page_no == 0 => return Ok(Listed::Busy),
            _ => return Err(stop_for(&reply)),
        }
        let body = parse_json(&reply.body)?;
        let next_page = body
            .get("nextPageToken")
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
            .map(str::to_string);
        let next_sync = body
            .get("nextSyncToken")
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
            .map(str::to_string);

        let mut mapped: Vec<Mapped> = Vec::new();
        for person in body
            .get("connections")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(m) = read_person(person) else {
                continue;
            };
            if !m.may_be_cut {
                mapped.push(m);
                continue;
            }
            match fetch_whole(wire, &m).await? {
                Whole::Got(whole) => mapped.push(*whole),
                outcome => {
                    // Present in Google but not read: never taken for absent, never merged cut.
                    ctx.seen_names.insert(m.resource_name.clone());
                    ctx.stats.skipped += 1;
                    incomplete |= matches!(outcome, Whole::Later);
                }
            }
        }

        // A contact in a group made after the groups were read has no label to take yet, and its
        // snapshot would be stored without it; reading the groups once more names it.
        let unknown: Vec<String> = mapped
            .iter()
            .flat_map(|m| m.groups.iter())
            .filter(|g| !ctx.labels.names.contains_key(*g) && !asked_about.contains(*g))
            .cloned()
            .collect();
        if !unknown.is_empty() && !ctx.labels.off {
            asked_about.extend(unknown);
            let read = sync_groups(store, wire, acct, ctl, lists, cur).await?;
            report.changed |= read.changed;
            if read.relist {
                // Someone this listing won't name (or named on an earlier page) may be in the group
                // that has just got its label.
                if !full {
                    return Ok(Listed::NeedsFull);
                }
                incomplete = true;
            }
        }

        let last = next_page.is_none();
        // Google says the listing is whole when its last page carries the next sync token. The token
        // is kept only then, and only when every contact in it was read.
        let whole = last && next_sync.is_some();
        let token_to_store = if whole && !incomplete {
            next_sync.clone()
        } else {
            None
        };
        let mut next = cur.clone();
        if let Some(token) = &token_to_store {
            next.v = 1;
            next.params = list_params_hash();
            next.token = Some(token.clone());
            if full {
                next.full_at = Some(ctl.now.to_rfc3339());
            }
        }
        let alive = store.with(|conn| {
            // Stopped, paused (or its links forgotten) while Google was answering: bring nobody in.
            if !choices::still_wanted(conn, acct, lists)? {
                return Ok(false);
            }
            let tx = conn.unchecked_transaction()?;
            ctx.now = iso_now(&tx)?;
            // Read with the page: the groups may just have been read again, and a label the user
            // renamed or deleted while Google was answering must not come back by its old name.
            ctx.labels = groups::label_map(&tx, acct)?;
            let mut idx = Index::default();
            for m in &mapped {
                apply::apply_entry(&tx, &mut ctx, &mut idx, m)?;
            }
            // Only a complete full listing says anything about absence; and the token comes with
            // the last page's changes or not at all.
            if whole && full {
                apply::mark_absent_gone(&tx, &mut ctx)?;
            }
            if token_to_store.is_some() {
                cursor::store(&tx, acct, &next)?;
            }
            tx.commit()?;
            Ok(true)
        })?;
        if !alive {
            return Err(Stop::Stopped);
        }
        report.created = before.created + ctx.stats.created;
        report.updated = before.updated + ctx.stats.updated;
        report.gone = before.gone + ctx.stats.gone;
        report.skipped = before.skipped + ctx.stats.skipped;
        report.changed |= ctx.stats.changed();
        if last {
            if full && token_to_store.is_some() {
                report.full = true;
            }
            if token_to_store.is_some() {
                *cur = next;
            }
            return Ok(Listed::Done);
        }
        page_token = next_page;
    }
    // Still going after the cap: a listing that ended early, which stores no token and deletes
    // nothing.
    Err(Stop::Failed(TOO_BIG))
}
