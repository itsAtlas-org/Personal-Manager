// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Host API's events (Mods spec §1.5 "Events"): what PM tells a frame, and who may hear it.
//!
//! | Event | Permission | Payload | Source |
//! |---|---|---|---|
//! | `documents.added` | `documents.meta` | `{documents: [...]}`, `documents.list`'s DTO, every field | a document landing (the two `DOCUMENT_LANDED` points, notes, chats: [`note_landed`]) and an un-archive, coalesced |
//! | `documents.deleted` | `documents.meta` | `{ids: [...]}` | every document delete, and an archive, after its commit |
//! | `theme.changed` | `storage` | the snapshot `theme.get` answers with | PM's page, per frame |
//! | `grants.changed` | none | `{}` | the writers of a grant, after their commit |
//! | `mod.paused`, `session.closed` | none | `{}`, `{reason}` | the session's end (`runtime`, `outbox`) |
//! | `tasks.changed` | `tasks.read` | `{}` | [`crate::tasks::announce_changed`], the one place the app announces a task change, coalesced |
//! | `projects.renamed` | `projects.read` | `{from, to}` | a rename, after its commit |
//! | `projects.merged` | `projects.read` | `{from, into}` | a merge, after its commit |
//! | `projects.deleted` | `projects.read` | `{name}` | a project delete, after its commit |
//! | `calendar.synced` | `calendar.read` | `{}` | [`crate::commands::calendars`]' `announce_synced`, events written by a sync or a change check, or a calendar ticked or unticked, coalesced (experimental) |
//! | `map.changed` | `map.tiles` | `{}` | [`map_changed`]: the person turned streaming the map on or off, an area of theirs began, ended, went missing, came back or was deleted, how near PM streams while people are shown changed, or the map's credit did, coalesced (experimental, API 1.2) |
//! | `people.changed` | `people.places` | `{}` | [`app_people_changed`]: the address book's one announcement of a change (`people/mod.rs`), and a list of postcodes or towns that came or went, coalesced (experimental, API 1.3) |
//! | `people.relationsChanged` | `people.relations` | `{}` | [`app_people_changed`] too: the same announcement, to the frames that know who knows whom (experimental, API 1.14) |
//! | `health.changed` | `health.read` | `{}` | [`app_health_changed`]: a reading, a file or a removal changed what PM knows of the person's health, coalesced (experimental, API 1.18) |
//! | `places.changed` | `places.read` | `{}` | [`app_places_changed`]: the person changed the list of their own places, coalesced (experimental, API 1.25) |
//! | `storage.changed` | `storage` | `{}` | [`storage_changed`]: another device of the person's changed what this mod keeps (`linked`); to every frame of the one mod (experimental, API 1.21) |
//! | `map.showPlace` | `people.places` | `{person, kind, id}` | [`super::place_calls::show_place`]: the person pressed "Show on map" beside an address, or beside where somebody is, on a record in People; to the one frame of the tab that opens (experimental, API 1.4) |
//! | `calendar.picked` | `calendar.pick` | `{events: [{uid, title, next, repeat}]}` | [`super::pick_calls::hand_events`]: the person ticked repeating events in PM's own list and pressed the button, to the one frame that asked for the list, or pressed "Add to" on one in the Calendar, to the frame of that mod's tab (experimental, API 1.6) |
//! | `calendar.syncChanged` | `calendar.sync` | `{}` | [`super::sync_calls::calendar_sync_changed`]: what `calendar.sync.get` answers is another thing now (the person turned it on or off, a change was made in Google or answered, PM met a problem); to every frame of the one mod (experimental, API 1.6) |
//! | `voice.heard` | `voice.words` | `{id, event}`, the event as PM's own page gets it | [`super::voice_calls::tell_heard`]: PM listens to what the person says into a box of this frame; to that one frame (experimental, API 1.9) |
//! | `voice.changed` | `voice.words` | `{}` | [`super::voice_calls::voice_changed`]: the Voice mod may have come, gone or been paused (experimental, API 1.9) |
//! | `bookings.picked` | `bookings.pick` | `{bookings: [{uid, kind, title, place, from, to, booked}], last}` | [`super::booking_calls::hand_bookings`]: the person ticked flights, trains and stays in PM's own list and pressed the button; to the one frame that asked for the list (experimental, API 1.13) |
//! | `documents.picked` | `documents.pick` | `{documents: [{key, title}]}` | [`super::document_calls::hand_documents`]: the person ticked documents in PM's own list and pressed the button; to the one frame that asked for the list (experimental, API 1.13) |
//! | `document.text` | `documents.words` | `{key, title, text, cut}` | [`super::document_calls::hand_document_text`]: the person chose one document in PM's own list for the mod to read; to the one frame that asked for the list (experimental, API 1.20) |
//! | `people.picked` | `people.pick` | `{people: [{key, name, facts: [{kind, label, value, title, on}]}], last}` | [`super::people_pick_calls::hand_people`]: the person ticked people, and what the mod may know of each, in PM's own list and pressed the button; to the one frame that asked for the list (experimental, API 1.20) |
//! | `assistant.asked` | none | `{}` | [`super::thing_calls::assistant_asked`]: the person said yes to a change of one of the mod's things, which the answer to `assistant.things.set` holds; to every frame of the one mod (experimental, API 1.23) |
//! | `lifecycle.suspend` | none | `{reason}` | PM, to one frame, before it takes the frame down ([`lifecycle_suspend`]); PM waits for the answer only from a mod whose manifest says `answersSuspend: true` |
//!
//! **Rust filters before anything is sent.** [`emit_with`] is the one way an event reaches a frame. For
//! each live session it asks, in one DB guard, the questions a call would be asked: PM isn't locked, the
//! session is still at its store, the mod runs, and its grant for the event's permission stands (D3's
//! exclusions and the sealed-engine rule included, [`grants::check`]). Only then is the payload built, once,
//! and each permitted session's outbox handed it. A mod that isn't granted gets nothing: not the
//! event, not a notice that there was one. The payload is never PM's own event: `documents.added`
//! is built from the row's columns by `documents::dto` (never the `Document`, which carries paths and
//! account ids), `documents.deleted` carries ids, `theme.changed` is rebuilt from validated fields.
//!
//! **Just before it is delivered, again.** The session's generation and its outbox are asked after the
//! DB guard is gone ([`ModRuntime::still_current`], [`Outbox::deliver`]), so an uninstall, pause, lock
//! or store swap in between delivers nothing, and an event can never reach the next session of the
//! same mod: a session is a new random id with its own outbox, chosen from the live sessions at
//! emission time and closed with its session.
//!
//! **After the commit.** A landing is announced after its row committed (the emit points are
//! post-commit). A deletion is only *noted* where it happens, inside the deleter's transaction
//! (`ingest::delete_document`, the one function every document row goes through, and the rebuild's
//! wipe); [`settle_deleted`] runs a moment later, takes the DB guard, which waits out any writer still
//! holding it, and announces only the ids that are gone: a transaction that rolled back left its
//! documents, so says nothing. Ids are never reused (`AUTOINCREMENT`), so "gone" can't be mistaken
//! for "gone and back". An archived document wasn't visible to a mod (`documents::LISTED`), so its
//! deletion isn't announced to one either: an id a mod couldn't read must not be learnable from an
//! event, as it isn't from a call.
//!
//! **A mod's readable set is the documents that aren't archived**, so shelving a document is, to a
//! mod, a deletion and taking it off the shelf is a landing (no event of their own): the writers of
//! `documents.importance` call [`note_listing_change`] around their UPDATE. What is announced is
//! decided at the flush from the committed rows ([`settle_deleted`] announces the ids that are no
//! longer readable, [`flush_landed`] the ones that are), so a rolled-back archive, or one undone
//! within the interval, says nothing, and an id a mod never could read is never announced. A Rebuild
//! re-creates documents (new ids after a wipe, in-place rewrites otherwise) and says so with one
//! resync notice when it settles ([`documents_resync`]).
//!
//! **Coalesced.** A landing or a deletion waits [`limits::EVENT_COALESCE_MS`] for the next, so an
//! import of a thousand documents is a few events, not a thousand. Each [`Hub`] set is bounded
//! ([`limits::MAX_PENDING_IDS`]) and keyed to the store it was noted in: ids noted over one store are
//! never announced over another, and each emission re-checks that under its own DB guard (the store
//! can be swapped between a flush's checks and its emissions). Ids past the cap are lost to every
//! frame; each session that may hear the event is told it `missed` that many
//! ([`crate::mods::outbox`]'s resync notice), as it is for an event its window or the size cap dropped.
//!
//! **A bare signal is coalesced too.** `tasks.changed` carries nothing (core's own `tasks://changed`
//! carries nothing, and every consumer re-reads the list), so what waits in the hub is one raised flag
//! over a store epoch, with one timer: a ten-thousand-task import is one event. A dropped signal is
//! harmless: the frame is told it `missed` one and lists again.
//!
//! **A project event is not coalesced.** A rename, a merge or a delete is one person's act, announced
//! after its commit by the command layer ([`project_changed`]); its names were captured inside the
//! mutation, so what is announced is what was done, not what is true by then.
//!
//! **`calendar.synced` is a bare signal too** (experimental, PR C3). It fires only from
//! `announce_synced`, the one seam that puts events on the Calendar views' own `calendar://synced`:
//! when a sync or a change check wrote some, and when the user ticks or unticks a calendar (unticking
//! prunes that calendar's events, so a frame needs to hear it). An event the user edits in PM, or a
//! calendar they only mute (the quiet toggle), does not raise it, so a frame that wants those
//! re-reads when it is shown. It carries nothing; the frame asks `calendar.agenda` again.
//!
//! Adding an event is a row in the table, a name in [`EVENTS`] and a call to [`emit_with`].

use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::Connection;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::table::{self, Row};
use super::{documents, grants, limits, Host, ModError};
use crate::mods::ids::ModId;
use crate::mods::outbox::{self, Delivery};
use crate::mods::policy::MOD_API_VERSION;
use crate::mods::runtime::{Audience, ModRuntime};
use crate::AppState;

pub const DOCUMENTS_ADDED: &str = "documents.added";
pub const DOCUMENTS_DELETED: &str = "documents.deleted";
pub const THEME_CHANGED: &str = "theme.changed";
pub const GRANTS_CHANGED: &str = "grants.changed";
pub const MOD_TASKS_CHANGED: &str = "tasks.changed";
pub const PROJECTS_RENAMED: &str = "projects.renamed";
pub const PROJECTS_MERGED: &str = "projects.merged";
pub const PROJECTS_DELETED: &str = "projects.deleted";
pub const CALENDAR_SYNCED: &str = "calendar.synced";
pub const MAP_CHANGED: &str = "map.changed";
/// Named so because `PEOPLE_CHANGED` is PM's own event, which one file may name (`just people-emit`).
pub const MOD_PEOPLE_CHANGED: &str = "people.changed";
pub const MOD_RELATIONS_CHANGED: &str = "people.relationsChanged";
/// Named so because `CHANGED` in `health/reading.rs` is PM's own event, to its window.
pub const MOD_HEALTH_CHANGED: &str = "health.changed";
pub const PLACES_CHANGED: &str = "places.changed";
pub const STORAGE_CHANGED: &str = "storage.changed";
pub const MAP_SHOW_PLACE: &str = "map.showPlace";
pub const CALENDAR_PICKED: &str = "calendar.picked";
pub const BOOKINGS_PICKED: &str = "bookings.picked";
pub const DOCUMENTS_PICKED: &str = "documents.picked";
pub const DOCUMENT_TEXT: &str = "document.text";
pub const PEOPLE_PICKED: &str = "people.picked";
pub const CALENDAR_SYNC_CHANGED: &str = "calendar.syncChanged";
pub const VOICE_HEARD: &str = "voice.heard";
/// `VOICE_CHANGED` is PM's own event, to its windows (`mods::voice`).
pub const VOICE_STATUS_CHANGED: &str = "voice.changed";
pub const ASSISTANT_ASKED: &str = "assistant.asked";
pub const LIFECYCLE_SUSPEND: &str = "lifecycle.suspend";

/// Every event this PM sends: a table row each (a test holds the two together), and the names the
/// page lets through to a frame (`modBridge.ts`'s `MOD_EVENTS`, pinned by a test).
#[cfg_attr(not(test), allow(dead_code))] // the coverage tests (the Developer tab reads the table's rows, not this list)
pub const EVENTS: &[&str] = &[
    DOCUMENTS_ADDED,
    DOCUMENTS_DELETED,
    THEME_CHANGED,
    GRANTS_CHANGED,
    outbox::MOD_PAUSED,
    outbox::SESSION_CLOSED,
    MOD_TASKS_CHANGED,
    PROJECTS_RENAMED,
    PROJECTS_MERGED,
    PROJECTS_DELETED,
    CALENDAR_SYNCED,
    MAP_CHANGED,
    MOD_PEOPLE_CHANGED,
    MOD_RELATIONS_CHANGED,
    MOD_HEALTH_CHANGED,
    PLACES_CHANGED,
    STORAGE_CHANGED,
    MAP_SHOW_PLACE,
    CALENDAR_PICKED,
    BOOKINGS_PICKED,
    DOCUMENTS_PICKED,
    DOCUMENT_TEXT,
    PEOPLE_PICKED,
    CALENDAR_SYNC_CHANGED,
    VOICE_HEARD,
    VOICE_STATUS_CHANGED,
    ASSISTANT_ASKED,
    LIFECYCLE_SUSPEND,
];

/// How many documents one query reads for `documents.added`: a flood of landings is announced in
/// slices, so no emission holds the DB guard over the whole of it.
const LANDED_SLICE: usize = 500;

/// What one emission did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Emitted {
    /// Events handed to a frame's channel.
    pub sent: usize,
    /// Events dropped for a full window or an over-size payload (counted in the outbox too).
    pub dropped: usize,
    /// Sessions that were not told: not granted, not running, locked, stale, or closed meanwhile.
    pub refused: usize,
}

impl Emitted {
    fn add(&mut self, other: Emitted) {
        self.sent += other.sent;
        self.dropped += other.dropped;
        self.refused += other.refused;
    }
}

/// Tell every session `audience` names that may hear `name`, the payloads `payloads` builds (once,
/// from the DB under the guard, and only if some session may hear it; each payload is one event).
///
/// Synchronous, and it takes the DB guard itself: call it from a blocking task, never while holding
/// the guard.
pub(super) fn emit_with<H: Host>(
    host: &H,
    name: &'static str,
    audience: &Audience,
    payloads: impl FnOnce(&Connection) -> Result<Vec<Value>, ModError>,
) -> Emitted {
    emit_counting(host, name, audience, 0, payloads)
}

/// [`emit_with`], where `lost` events of this name were never built (the hub's cap): each session
/// that may hear `name` is told it missed that many, with the events (if any) or on their own
/// (`Outbox::note_missed`), so a flood the hub couldn't hold is never silent.
fn emit_counting<H: Host>(
    host: &H,
    name: &'static str,
    audience: &Audience,
    lost: u64,
    payloads: impl FnOnce(&Connection) -> Result<Vec<Value>, ModError>,
) -> Emitted {
    #[cfg(test)]
    host.at(super::Point::BeforeEmit);
    let Some(row) = table::event_row(table::ROWS, name, MOD_API_VERSION) else {
        // A name with no row is never sent: the table test forbids a registered one.
        return Emitted::default();
    };
    let recipients = host.runtime().live_recipients(audience);
    let mut out = Emitted::default();
    if recipients.is_empty() {
        return out;
    }
    // PM locked: no frame is told anything (its page is gone with the app tree, and a lock must
    // never be a way to learn what happened behind it). Read before the DB guard: it takes its own.
    if !matches!(host.app_locked(), Ok(false)) {
        out.refused = recipients.len();
        return out;
    }
    let (permitted, events) = {
        let Ok(conn) = host.store().conn() else {
            out.refused = recipients.len();
            return out;
        };
        // Read under the guard, so it is the epoch of the store the checks below reach.
        let epoch = host.store().store_epoch();
        let mut heard: HashMap<ModId, bool> = HashMap::new();
        let mut permitted = Vec::new();
        for recipient in recipients {
            let ok = recipient.ticket.store_epoch == epoch
                && *heard
                    .entry(recipient.ticket.mod_id.clone())
                    .or_insert_with(|| may_hear(host, &conn, row, &recipient.ticket.mod_id));
            if ok {
                permitted.push(recipient);
            } else {
                out.refused += 1;
            }
        }
        if permitted.is_empty() {
            return out;
        }
        match payloads(&conn) {
            Ok(events) => (permitted, events),
            Err(e) => {
                // A store that moved on is expected, not a failure to report.
                if e.code != super::Code::SessionEnded {
                    eprintln!("mods: couldn't build the {name} event ({})", e.message);
                }
                out.refused += permitted.len();
                return out;
            }
        }
    };
    #[cfg(test)]
    host.at(super::Point::BeforeDelivery);
    for recipient in permitted {
        if host.runtime().still_current(&recipient.ticket).is_err() {
            out.refused += 1;
            continue;
        }
        recipient.outbox.note_missed(lost);
        for payload in &events {
            match recipient.outbox.deliver(name, payload.clone()) {
                Delivery::Sent => out.sent += 1,
                Delivery::Dropped => out.dropped += 1,
                Delivery::Closed => {
                    out.refused += 1;
                    break;
                }
            }
        }
    }
    out
}

/// Whether the mod `id` may be told `row`'s event now: it runs, and holds the permission the row
/// names (an event without one goes to any running mod's session).
fn may_hear<H: Host>(host: &H, conn: &Connection, row: &Row, id: &ModId) -> bool {
    let Ok(Some(facts)) = grants::read_mod(conn, id) else {
        return false;
    };
    if facts.running().is_err() {
        return false;
    }
    match row.permission {
        None => true,
        Some(permission) => grants::check(conn, &facts, permission, host.engine_sealed()).is_ok(),
    }
}

// ---- Coalescing ---------------------------------------------------------------------------------

#[derive(Default)]
struct Pending {
    ids: BTreeSet<i64>,
    /// The store these ids were noted over.
    epoch: u64,
    /// A flush is waiting on its timer.
    scheduled: bool,
    /// Ids dropped past [`limits::MAX_PENDING_IDS`] since the last take: frames are told they missed
    /// that many ([`Hub::take`]).
    dropped: u64,
}

/// A bare signal waiting for its interval to end: one flag, one timer, and the store it was raised
/// over (a signal raised over one store is never sent over another).
#[derive(Default)]
struct Raised {
    raised: bool,
    epoch: u64,
    /// A flush is waiting on its timer.
    scheduled: bool,
}

/// What is waiting for its interval to end: the documents that landed, the ids that may have gone,
/// the task views' bare "something changed", a calendar sync's, the map's, the people's, the health data's and the person's own places'. Managed state (`lib.rs`);
/// a test makes its own, with a short interval.
#[derive(Default)]
pub struct Hub {
    landed: Mutex<Pending>,
    deleted: Mutex<Pending>,
    tasks: Mutex<Raised>,
    calendar: Mutex<Raised>,
    map: Mutex<Raised>,
    people: Mutex<Raised>,
    health: Mutex<Raised>,
    places: Mutex<Raised>,
    /// A test's interval, in place of [`limits::EVENT_COALESCE_MS`].
    delay: Option<Duration>,
}

fn lock(pending: &Mutex<Pending>) -> MutexGuard<'_, Pending> {
    pending.lock().unwrap_or_else(|e| e.into_inner())
}

impl Hub {
    #[cfg(test)]
    pub fn with_delay(delay: Duration) -> Self {
        Self {
            delay: Some(delay),
            ..Self::default()
        }
    }

    fn delay(&self) -> Duration {
        self.delay
            .unwrap_or(Duration::from_millis(limits::EVENT_COALESCE_MS))
    }

    /// Note `ids` over `epoch`; true when the caller must start the timer. Ids noted over another
    /// store are dropped first: they are never announced over this one.
    fn note(pending: &Mutex<Pending>, ids: &[i64], epoch: u64) -> bool {
        let mut p = lock(pending);
        if p.epoch != epoch {
            p.ids.clear();
            p.dropped = 0;
            p.epoch = epoch;
        }
        for id in ids {
            if p.ids.len() >= limits::MAX_PENDING_IDS && !p.ids.contains(id) {
                p.dropped += 1;
            } else {
                p.ids.insert(*id);
            }
        }
        let start = !p.ids.is_empty() && !p.scheduled;
        p.scheduled |= start;
        start
    }

    /// Take what is pending: the store it was noted over, the ids, and how many more were dropped
    /// for the cap (which the frames are told they missed).
    fn take(pending: &Mutex<Pending>) -> (u64, Vec<i64>, u64) {
        let mut p = lock(pending);
        p.scheduled = false;
        (
            p.epoch,
            std::mem::take(&mut p.ids).into_iter().collect(),
            std::mem::take(&mut p.dropped),
        )
    }

    /// Raise the signal over `epoch`; true when the caller must start the timer. A signal raised over
    /// another store is dropped first.
    fn raise(signal: &Mutex<Raised>, epoch: u64) -> bool {
        let mut r = signal.lock().unwrap_or_else(|e| e.into_inner());
        r.epoch = epoch;
        r.raised = true;
        let start = !r.scheduled;
        r.scheduled = true;
        start
    }

    /// Take the signal: the store it was raised over, and whether it is up.
    fn lower(signal: &Mutex<Raised>) -> (u64, bool) {
        let mut r = signal.lock().unwrap_or_else(|e| e.into_inner());
        r.scheduled = false;
        (r.epoch, std::mem::take(&mut r.raised))
    }

    /// Whether the task signal is up, and whether its timer is running.
    #[cfg(test)]
    fn tasks_state(&self) -> (bool, bool) {
        let r = self.tasks.lock().unwrap();
        (r.raised, r.scheduled)
    }

    /// Whether the calendar signal is up, and whether its timer is running.
    #[cfg(test)]
    fn calendar_state(&self) -> (bool, bool) {
        let r = self.calendar.lock().unwrap();
        (r.raised, r.scheduled)
    }

    /// Ids waiting, and ids dropped for the cap since the last take: (landed, deleted).
    #[cfg(test)]
    fn counts(&self) -> ((usize, u64), (usize, u64)) {
        let (l, d) = (lock(&self.landed), lock(&self.deleted));
        ((l.ids.len(), l.dropped), (d.ids.len(), d.dropped))
    }
}

#[derive(Clone, Copy)]
enum Which {
    Landed,
    Deleted,
    Tasks,
    Calendar,
    Map,
    People,
    Health,
    Places,
}

/// Start the timer for one set: when it ends the set is flushed on the blocking pool. The host is
/// moved in, so the flush has what it needs and nothing is held while it waits.
fn schedule<H: Host>(host: &H, which: Which) {
    let host = host.clone();
    let delay = host.hub().delay();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        let _ = tauri::async_runtime::spawn_blocking(move || match which {
            Which::Landed => drop(flush_landed(&host)),
            Which::Deleted => drop(settle_deleted(&host)),
            Which::Tasks => drop(flush_tasks_changed(&host)),
            Which::Calendar => drop(flush_calendar_synced(&host)),
            Which::Map => drop(flush_map_changed(&host)),
            Which::People => drop(flush_people_changed(&host)),
            Which::Health => drop(flush_health_changed(&host)),
            Which::Places => drop(flush_places_changed(&host)),
        })
        .await;
    });
}

// ---- documents.added ----------------------------------------------------------------------------

/// A document joined what a mod may read (a connector brought it, an import or a note or a chat
/// indexed it, or it was taken off the shelf) and its row has committed: tell the frames that may
/// know, after the interval. Cheap when no frame is live. Called from the `DOCUMENT_LANDED` emit
/// points (`ingest.rs`, `connector_sync.rs`) and, through [`note_landed`], from every other writer of
/// a new document and from the un-archive, whether or not the document is in the review queue: a
/// mod mirrors the list, not the queue. A document announced twice (a re-sync) is announced twice;
/// the payload is the document as it is *at the flush* (an archived one is left out,
/// [`documents::added_payloads`]), so a mod keys by id.
pub fn document_landed<H: Host>(host: &H, id: i64) {
    if !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::note(&host.hub().landed, &[id], epoch) {
        schedule(host, Which::Landed);
    }
}

/// The end of a landing interval: the documents that landed, in slices, as the list's DTO.
pub(super) fn flush_landed<H: Host>(host: &H) -> Emitted {
    let (epoch, ids, lost) = Hub::take(&host.hub().landed);
    let mut total = Emitted::default();
    for slice in ids.chunks(LANDED_SLICE) {
        if host.store().store_epoch() != epoch {
            break;
        }
        // The check above is made with no guard held: the store can be swapped before the emission
        // takes it, so the payload closure (under the guard) asks again, as `settle_deleted` does.
        let said = emit_with(host, DOCUMENTS_ADDED, &Audience::Everyone, |conn| {
            stays_over(host, epoch)?;
            documents::added_payloads(conn, slice)
        });
        total.add(said);
    }
    total.add(say_lost(host, DOCUMENTS_ADDED, epoch, lost));
    total
}

/// Tell the sessions that may hear `name` that they missed `lost` events the hub couldn't hold
/// (nothing, when none, or when the store is no longer the one they were noted over).
fn say_lost<H: Host>(host: &H, name: &'static str, epoch: u64, lost: u64) -> Emitted {
    if lost == 0 {
        return Emitted::default();
    }
    emit_counting(host, name, &Audience::Everyone, lost, |_| {
        stays_over(host, epoch)?;
        Ok(Vec::new())
    })
}

/// Fails unless the store is still the one `epoch` names. Asked inside an emission's payload
/// closure, which runs under the DB guard, so what was noted over one store is never announced
/// over the next.
fn stays_over<H: Host>(host: &H, epoch: u64) -> Result<(), ModError> {
    if host.store().store_epoch() == epoch {
        Ok(())
    } else {
        Err(ModError::session_ended())
    }
}

// ---- documents.deleted --------------------------------------------------------------------------

/// Ids that may have just left what a mod may read (deleted, or archived: a mod's readable set is
/// the documents that aren't archived, [`documents::LISTED`]), noted inside the writer's transaction
/// (so before its commit); announced after the interval if they are out of that set then
/// ([`settle_deleted`]). The writer reports only documents a mod could see ([`is_listed`]).
pub fn documents_deleted<H: Host>(host: &H, ids: &[i64]) {
    if ids.is_empty() || !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::note(&host.hub().deleted, ids, epoch) {
        schedule(host, Which::Deleted);
    }
}

/// The end of a deletion interval: of the ids noted, the ones a mod can no longer read (no row, or
/// archived), as ids in slices of [`limits::MAX_IDS_PER_EVENT`]. Taking the DB guard waits for any
/// writer still holding it (the one that noted them, mid-transaction), so what it finds is committed
/// or rolled back: a rolled-back delete or archive leaves the document listed and says nothing, and
/// so does an archive that was undone within the interval.
pub(super) fn settle_deleted<H: Host>(host: &H) -> Emitted {
    let (epoch, ids, lost) = Hub::take(&host.hub().deleted);
    let mut total = Emitted::default();
    if ids.is_empty() && lost == 0 {
        return total;
    }
    let gone = {
        let Ok(conn) = host.store().conn() else {
            return total;
        };
        if host.store().store_epoch() != epoch {
            return total;
        }
        match unlisted(&conn, &ids) {
            Ok(gone) => gone,
            Err(e) => {
                eprintln!("mods: couldn't settle deleted documents ({})", e.message);
                return total;
            }
        }
    };
    // The guard is gone: the store can still be swapped before an emission takes it again, which
    // would announce this store's ids over the next. Each emission checks the epoch under its own
    // guard, and sends nothing if it moved.
    for slice in gone.chunks(limits::MAX_IDS_PER_EVENT) {
        let said = emit_with(host, DOCUMENTS_DELETED, &Audience::Everyone, |_| {
            stays_over(host, epoch)?;
            Ok(vec![json!({ "ids": slice })])
        });
        total.add(said);
    }
    total.add(say_lost(host, DOCUMENTS_DELETED, epoch, lost));
    total
}

/// Of `ids`, the ones a mod can't read now (no row in `documents`, or an archived one), in id order.
fn unlisted(conn: &Connection, ids: &[i64]) -> Result<Vec<i64>, ModError> {
    let wanted = serde_json::to_string(ids).map_err(ModError::internal)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT value FROM json_each(?1) \
             WHERE value NOT IN (SELECT d.id FROM documents d WHERE {}) ORDER BY value",
            documents::LISTED
        ))
        .map_err(ModError::internal)?;
    let rows = stmt
        .query_map([wanted], |r| r.get::<_, i64>(0))
        .map_err(ModError::internal)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(ModError::internal)
}

/// Whether a mod could see document `id` (it exists and isn't archived). Asked by the deleter just
/// before the row goes, inside its transaction.
pub fn is_listed(conn: &Connection, id: i64) -> bool {
    conn.query_row(
        &format!(
            "SELECT {} FROM documents d WHERE d.id = ?1",
            documents::LISTED
        ),
        [id],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

/// The ids of every document a mod can see: the rebuild's wipe reads them just before it clears the
/// table.
pub fn listed_ids(conn: &Connection) -> Vec<i64> {
    let sql = format!(
        "SELECT d.id FROM documents d WHERE {} ORDER BY d.id",
        documents::LISTED
    );
    conn.prepare(&sql)
        .and_then(|mut stmt| {
            stmt.query_map([], |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .unwrap_or_default()
}

/// What a writer of documents reports, in terms of the set a mod may read (the documents that aren't
/// archived): ids that may have left it, or may have joined it. Both are only *noted* where they
/// happen, possibly inside a transaction that hasn't committed; what is announced is decided at the
/// end of the interval from the committed rows ([`settle_deleted`], [`flush_landed`]), so a
/// rollback announces nothing.
#[derive(Clone, Copy)]
pub enum Note<'a> {
    /// Deleted, or put on the shelf.
    Left(&'a [i64]),
    /// Created, or taken off the shelf.
    Joined(&'a [i64]),
}

type Notify = Arc<dyn for<'a> Fn(Note<'a>) + Send + Sync>;

/// Where [`note_deleted`] and [`note_landed`] report. Set once by `setup()` with the app; empty in a
/// unit test of the code that writes.
static NOTES: Mutex<Option<Notify>> = Mutex::new(None);

/// Report document writes to the app's mod events (`lib.rs` setup).
pub fn install_notes(app: AppHandle) {
    set_notes(Some(Arc::new(move |note| report(&app, note))));
}

/// Hand a note to the hub of `host`.
fn report<H: Host>(host: &H, note: Note<'_>) {
    match note {
        Note::Left(ids) => documents_deleted(host, ids),
        Note::Joined(ids) => {
            for id in ids {
                document_landed(host, *id);
            }
        }
    }
}

#[cfg(test)]
thread_local! {
    static TEST_NOTES: std::cell::RefCell<Option<Notify>> = const { std::cell::RefCell::new(None) };
}

fn set_notes(notify: Option<Notify>) {
    *NOTES.lock().unwrap_or_else(|e| e.into_inner()) = notify;
}

fn send_note(note: Note<'_>) {
    // A test of the code that writes reports to its own host, on its own thread, so one test's
    // writes can never reach another's.
    #[cfg(test)]
    if let Some(notify) = TEST_NOTES.with(|n| n.borrow().clone()) {
        notify(note);
        return;
    }
    let notify = NOTES.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(notify) = notify {
        notify(note);
    }
}

/// What the code under test reported on this thread, for the tests of the writers (which have a
/// store of their own, not a host): the notes they made, in order, whatever they would announce.
#[cfg(test)]
pub(crate) mod testing {
    use super::*;

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum Noted {
        Left(Vec<i64>),
        Joined(Vec<i64>),
    }

    /// Records this thread's notes until dropped.
    pub struct Recording(Arc<Mutex<Vec<Noted>>>);

    pub fn record() -> Recording {
        let seen: Arc<Mutex<Vec<Noted>>> = Arc::default();
        let into = Arc::clone(&seen);
        TEST_NOTES.with(|n| {
            *n.borrow_mut() = Some(Arc::new(move |note| {
                into.lock().unwrap().push(match note {
                    Note::Left(ids) => Noted::Left(ids.to_vec()),
                    Note::Joined(ids) => Noted::Joined(ids.to_vec()),
                });
            }));
        });
        Recording(seen)
    }

    impl Recording {
        /// What was noted since the last call.
        pub fn take(&self) -> Vec<Noted> {
            std::mem::take(&mut *self.0.lock().unwrap())
        }
    }

    impl Drop for Recording {
        fn drop(&mut self) {
            TEST_NOTES.with(|n| *n.borrow_mut() = None);
        }
    }
}

/// The document rows `ids` were deleted (or archived) in the caller's transaction, not yet
/// committed. Never blocks, never touches the DB: it only notes, and the announcement waits for the
/// commit ([`settle_deleted`]). Callers: `ingest::delete_document` and the rebuild's wipe beside it
/// (deletes), and [`note_listing_change`] (an archive).
pub fn note_deleted(ids: &[i64]) {
    send_note(Note::Left(ids));
}

/// The document rows `ids` were created (or taken off the shelf), committed or about to be. Never
/// blocks, never touches the DB: the announcement is made at the end of the interval from the rows
/// as they are then ([`flush_landed`]), so an id whose write rolled back, or that is archived by
/// then, says nothing. Callers: every writer of a new document that isn't one of the two
/// `DOCUMENT_LANDED` emit points (notes, chat births), and [`note_listing_change`] (an un-archive).
pub fn note_landed(ids: &[i64]) {
    send_note(Note::Joined(ids));
}

/// Whether a document with this importance is in a mod's readable set ([`documents::LISTED`] in
/// Rust, for a writer that already holds the old value).
pub fn importance_is_listed(importance: Option<&str>) -> bool {
    importance != Some(documents::ARCHIVE)
}

/// A writer is about to change `id`'s importance (the one column that archives a document): it
/// reads [`is_listed`] first, and calls this after its UPDATE with that answer. An archive
/// (listed, now not) is noted as a deletion and an un-archive (not listed, now is) as a landing, so
/// a mod's readable set stays what its events say. Nothing else (a move between two levels that are
/// both readable, a row that was never readable and still isn't) is news, so an id a mod couldn't
/// read is never announced. Inside the writer's transaction, like every note.
pub fn note_listing_change(conn: &Connection, id: i64, was_listed: bool) {
    match (was_listed, is_listed(conn, id)) {
        (true, false) => note_deleted(&[id]),
        (false, true) => note_landed(&[id]),
        _ => {}
    }
}

// ---- tasks.changed ------------------------------------------------------------------------------

/// A task, a stack, or anything a task's links read changed and the DB guard is gone
/// ([`crate::tasks::announce_changed`], the one place the app says so): tell the frames that may
/// know, after the interval. Cheap when no frame is live. The payload is `{}`: the frame lists again.
pub fn tasks_changed<H: Host>(host: &H) {
    if !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::raise(&host.hub().tasks, epoch) {
        schedule(host, Which::Tasks);
    }
}

/// [`tasks_changed`] for the app, which may call it before the mods' state is managed (a test of
/// task code has no app at all): then there is nobody to tell.
pub fn app_tasks_changed(app: &AppHandle) {
    if app.try_state::<Hub>().is_some()
        && app.try_state::<ModRuntime>().is_some()
        && app.try_state::<AppState>().is_some()
    {
        tasks_changed(app);
    }
}

/// The end of the interval: one `tasks.changed` if the signal is still up and the store is the one it
/// was raised over.
pub(super) fn flush_tasks_changed<H: Host>(host: &H) -> Emitted {
    let (epoch, raised) = Hub::lower(&host.hub().tasks);
    if !raised {
        return Emitted::default();
    }
    emit_with(host, MOD_TASKS_CHANGED, &Audience::Everyone, |_| {
        stays_over(host, epoch)?;
        Ok(vec![json!({})])
    })
}

// ---- calendar.synced ----------------------------------------------------------------------------

/// Events were written by a sync or a change check, or a calendar was ticked or unticked, and the DB
/// guard is gone ([`crate::commands::calendars`]' `announce_synced`): tell the frames that hold
/// `calendar.read`, after the interval.
/// Cheap when no frame is live. The payload is `{}`: the frame asks `calendar.agenda` again.
pub fn calendar_synced<H: Host>(host: &H) {
    if !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::raise(&host.hub().calendar, epoch) {
        schedule(host, Which::Calendar);
    }
}

/// [`calendar_synced`] for the app, which may call it before the mods' state is managed (the
/// calendar's own tests have no app at all): then there is nobody to tell.
pub fn app_calendar_synced(app: &AppHandle) {
    if app.try_state::<Hub>().is_some()
        && app.try_state::<ModRuntime>().is_some()
        && app.try_state::<AppState>().is_some()
    {
        calendar_synced(app);
    }
}

/// The end of the interval: one `calendar.synced` if the signal is still up and the store is the one
/// it was raised over.
pub(super) fn flush_calendar_synced<H: Host>(host: &H) -> Emitted {
    let (epoch, raised) = Hub::lower(&host.hub().calendar);
    if !raised {
        return Emitted::default();
    }
    emit_with(host, CALENDAR_SYNCED, &Audience::Everyone, |_| {
        stays_over(host, epoch)?;
        Ok(vec![json!({})])
    })
}

// ---- map.changed --------------------------------------------------------------------------------

/// What `map.status` answers changed: tell the frames that hold `map.tiles`, after the interval. Cheap
/// when no frame is live. The payload is `{}`: the frame asks `map.status` again.
pub fn map_changed<H: Host>(host: &H) {
    if !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::raise(&host.hub().map, epoch) {
        schedule(host, Which::Map);
    }
}

/// The end of the interval: one `map.changed` if the signal is still up. Unlike the others it is about
/// this computer and not a store, but a frame of another store than it was raised over has read the
/// status since.
pub(super) fn flush_map_changed<H: Host>(host: &H) -> Emitted {
    let (epoch, raised) = Hub::lower(&host.hub().map);
    if !raised {
        return Emitted::default();
    }
    emit_with(host, MAP_CHANGED, &Audience::Everyone, |_| {
        stays_over(host, epoch)?;
        Ok(vec![json!({})])
    })
}

// ---- people.changed -----------------------------------------------------------------------------

/// Something in the address book changed, or a list that says where people are: tell the frames that hold
/// `people.places` or `people.relations`, after the interval. Cheap when no frame is live. The payload is `{}`, and it stays so:
/// not whose record it was, nor that somebody was deleted. The frame asks again.
pub fn people_changed<H: Host>(host: &H) {
    if !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::raise(&host.hub().people, epoch) {
        schedule(host, Which::People);
    }
}

/// [`people_changed`] for the app (`announce_changed` in `people/mod.rs`, the one place it says so), which may call it before the mods' state is managed: then there is nobody to tell.
pub fn app_people_changed(app: &AppHandle) {
    if app.try_state::<Hub>().is_some()
        && app.try_state::<ModRuntime>().is_some()
        && app.try_state::<AppState>().is_some()
    {
        people_changed(app);
    }
}

/// The end of the interval: one `people.changed` and one `people.relationsChanged`, each to those that may
/// hear it, if the signal is still up and the store is the one it was raised over.
pub(super) fn flush_people_changed<H: Host>(host: &H) -> Emitted {
    let (epoch, raised) = Hub::lower(&host.hub().people);
    if !raised {
        return Emitted::default();
    }
    let mut told = Emitted::default();
    for event in [MOD_PEOPLE_CHANGED, MOD_RELATIONS_CHANGED] {
        told.add(emit_with(host, event, &Audience::Everyone, |_| {
            stays_over(host, epoch)?;
            Ok(vec![json!({})])
        }));
    }
    told
}

// ---- health.changed -----------------------------------------------------------------------------

/// PM knows something else of the person's health now: tell the frames that hold `health.read`, after the interval,
/// and not what. A reading says so after every step, so the interval matters here.
pub fn health_changed<H: Host>(host: &H) {
    if !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::raise(&host.hub().health, epoch) {
        schedule(host, Which::Health);
    }
}

/// [`health_changed`] for the app (`announce` in `health/reading.rs`), as [`app_people_changed`] is.
pub fn app_health_changed(app: &AppHandle) {
    if app.try_state::<Hub>().is_some()
        && app.try_state::<ModRuntime>().is_some()
        && app.try_state::<AppState>().is_some()
    {
        health_changed(app);
    }
}

/// The end of the interval: one `health.changed`, if the store is still the one the signal was raised over.
pub(super) fn flush_health_changed<H: Host>(host: &H) -> Emitted {
    let (epoch, raised) = Hub::lower(&host.hub().health);
    if !raised {
        return Emitted::default();
    }
    emit_with(host, MOD_HEALTH_CHANGED, &Audience::Everyone, |_| {
        stays_over(host, epoch)?;
        Ok(vec![json!({})])
    })
}

// ---- places.changed -----------------------------------------------------------------------------

/// The person changed the list of their own places: tell the frames that hold `places.read`, after the interval, and
/// not what.
pub fn places_changed<H: Host>(host: &H) {
    if !host.runtime().any_live() {
        return;
    }
    let epoch = host.store().store_epoch();
    if Hub::raise(&host.hub().places, epoch) {
        schedule(host, Which::Places);
    }
}

/// [`places_changed`] for the app (`commands/your_places.rs`), as [`app_people_changed`] is.
pub fn app_places_changed(app: &AppHandle) {
    if app.try_state::<Hub>().is_some()
        && app.try_state::<ModRuntime>().is_some()
        && app.try_state::<AppState>().is_some()
    {
        places_changed(app);
    }
}

/// The end of the interval: one `places.changed`, if the store is still the one the signal was raised over.
pub(super) fn flush_places_changed<H: Host>(host: &H) -> Emitted {
    let (epoch, raised) = Hub::lower(&host.hub().places);
    if !raised {
        return Emitted::default();
    }
    emit_with(host, PLACES_CHANGED, &Audience::Everyone, |_| {
        stays_over(host, epoch)?;
        Ok(vec![json!({})])
    })
}

// ---- storage.changed ----------------------------------------------------------------------------

/// Another device of the person's changed what `mod_id` keeps: its frames read it again. Like
/// [`project_changed`], from a blocking task and never while holding the DB guard.
pub fn storage_changed<H: Host>(host: &H, mod_id: ModId) -> Emitted {
    emit_with(host, STORAGE_CHANGED, &Audience::Mod(mod_id), |_| {
        Ok(vec![json!({})])
    })
}

/// [`storage_changed`] for the app, as [`announce_project_change`] is.
pub fn app_storage_changed(app: &AppHandle, mod_id: &str) {
    if app.try_state::<ModRuntime>().is_none() || !app.runtime().any_live() {
        return;
    }
    let Ok(mod_id) = ModId::parse(mod_id) else {
        return;
    };
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        let _ = storage_changed(&app, mod_id);
    }));
}

// ---- projects.renamed, projects.merged, projects.deleted ---------------------------------------------

/// What a project mutation did to a project's name, as the mutation's own closure captured it (inside
/// its transaction, before the rows moved), so what is announced is what was done.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectChange {
    Renamed { from: String, to: String },
    Merged { from: String, into: String },
    Deleted { name: String },
}

impl ProjectChange {
    fn event(&self) -> (&'static str, Value) {
        match self {
            Self::Renamed { from, to } => (PROJECTS_RENAMED, json!({ "from": from, "to": to })),
            Self::Merged { from, into } => (PROJECTS_MERGED, json!({ "from": from, "into": into })),
            Self::Deleted { name } => (PROJECTS_DELETED, json!({ "name": name })),
        }
    }
}

/// A project mutation committed: tell every frame that holds `projects.read`. Synchronous and it
/// takes the DB guard: call it from a blocking task, never while holding the guard
/// ([`announce_project_change`] is the app's way).
pub fn project_changed<H: Host>(host: &H, change: &ProjectChange) -> Emitted {
    let (name, payload) = change.event();
    emit_with(host, name, &Audience::Everyone, |_| Ok(vec![payload]))
}

/// [`project_changed`] from the command layer, after the mutation's commit: handed to the blocking
/// pool, so a command's own task never waits on the DB guard for it.
pub fn announce_project_change(app: &AppHandle, change: ProjectChange) {
    if app.try_state::<ModRuntime>().is_none() || !app.runtime().any_live() {
        return;
    }
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        let _ = project_changed(&app, &change);
    }));
}

// ---- lifecycle.suspend ---------------------------------------------------------------------------------

/// Why PM is about to take a frame down, as the frame is told (`{reason}`). A mod that keeps nothing
/// unsaved can ignore it; one that debounces its saves says `"answersSuspend": true` in its manifest,
/// flushes and answers `{ flushed: true }` on its port, and PM waits for that answer, no longer than
/// its own deadline (`mods::suspend`). Without the manifest's word PM does not wait at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SuspendReason {
    /// The tab was left or the window hidden.
    Hidden,
    /// PM is locking.
    Locked,
    /// The mod is being paused.
    Paused,
    /// The mod is being uninstalled.
    Uninstalled,
    /// The mod is being updated or repaired.
    Updated,
    /// The vault is being switched.
    Vault,
    /// PM is quitting.
    Quit,
}

impl SuspendReason {
    pub const ALL: [SuspendReason; 7] = [
        Self::Hidden,
        Self::Locked,
        Self::Paused,
        Self::Uninstalled,
        Self::Updated,
        Self::Vault,
        Self::Quit,
    ];

    pub fn word(self) -> &'static str {
        match self {
            Self::Hidden => "hidden",
            Self::Locked => "locked",
            Self::Paused => "paused",
            Self::Uninstalled => "uninstalled",
            Self::Updated => "updated",
            Self::Vault => "vault",
            Self::Quit => "quit",
        }
    }

    /// The reason a word names, for the page's request: only the seven PM tells a frame.
    pub fn from_word(word: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|r| r.word() == word)
    }
}

/// Tell the one session `session` PM is about to take its frame down. No permission: it is PM's word
/// about the session itself, with nothing of the user's in it, so any running mod's session hears it.
pub fn lifecycle_suspend<H: Host>(host: &H, session: &str, reason: SuspendReason) -> Emitted {
    emit_with(
        host,
        LIFECYCLE_SUSPEND,
        &Audience::Session(session.to_owned()),
        |_| Ok(vec![json!({ "reason": reason.word() })]),
    )
}

// ---- theme.changed ------------------------------------------------------------------------------

/// One string of the theme snapshot, as short as any axis name is.
fn short_text<'a>(theme: &'a Value, key: &str) -> Option<&'a str> {
    theme[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 64)
}

/// The theme snapshot PM's page posted, rebuilt from exactly the fields `theme.get` answers with
/// (`modTheme.ts`): custom properties (names that start `--`, text values) and six axes. Anything
/// else in what the page sent is left out, and a snapshot that doesn't have the shape is refused.
fn theme_payload(theme: &Value) -> Option<Value> {
    let vars = theme["vars"].as_object()?;
    let mut clean = serde_json::Map::new();
    for (name, value) in vars {
        if !name.starts_with("--") {
            return None;
        }
        clean.insert(name.clone(), json!(value.as_str()?));
    }
    Some(json!({
        "vars": clean,
        "mode": short_text(theme, "mode")?,
        "system": short_text(theme, "system")?,
        "accent": short_text(theme, "accent")?,
        "colorblind": theme["colorblind"].as_bool()?,
        "depth": short_text(theme, "depth")?,
        "reduceMotion": theme["reduceMotion"].as_bool()?,
    }))
}

/// PM's theme changed, as the page of `session`'s frame saw it: tell that frame, if it holds
/// `storage`. The page posts one per frame, so a frame is told its own and never another's (and a
/// frame mounted after a change reads `theme.get`).
pub fn theme_changed<H: Host>(host: &H, session: &str, theme: &Value) -> Emitted {
    let Some(payload) = theme_payload(theme) else {
        return Emitted::default();
    };
    emit_with(
        host,
        THEME_CHANGED,
        &Audience::Session(session.to_owned()),
        |_| Ok(vec![payload]),
    )
}

// ---- a Rebuild ----------------------------------------------------------------------------------

/// A Rebuild over store `epoch` has settled (finished, or failed part way): every live session is
/// sent the resync notice, once, because it re-listed nothing itself and its list may now be
/// anything.
///
/// **Why a notice and not `documents.added` for each document.** On the arm that wipes (a changed
/// embedder width) every document comes back under a new id (`AUTOINCREMENT`), over minutes; on the
/// others the rows are updated in place, with titles, chunk counts and filings that no event
/// describes. Announcing each document would send a mod a flood it must reconcile with a wipe it
/// was already told of (`documents.deleted`, noted by the wipe), and the in-place arm would
/// announce every document of the vault. One notice at the end says what is true: "you missed
/// events, list again", and the list is then right. The notice is the outbox's own (an empty
/// `grants.changed` carrying `missed`), which reveals nothing, so it goes to every running mod,
/// granted `documents.meta` or not. A frame that is not at that store (a swap during the run), a
/// locked PM and a mod that isn't running hear nothing, as for any event.
pub fn documents_resync<H: Host>(host: &H, epoch: u64) -> Emitted {
    emit_counting(host, GRANTS_CHANGED, &Audience::Everyone, 1, |_| {
        stays_over(host, epoch)?;
        Ok(Vec::new())
    })
}

// ---- grants.changed -----------------------------------------------------------------------------

/// The grants of `mods` changed (a decision recorded, an install's consent written), and the change
/// has committed: each is told to re-ask. The payload is empty on purpose: it says only that the
/// answers to "may I?" may differ, never what another mod holds (D3 makes one unsigned mod's grant
/// another's refusal, so naming permissions could leak it). The writers of a grant
/// (`grants::record_install_consent`, `grants::set_decision`) are called by the Mods tab's commands,
/// which call this after their commit, for the mod and, when the change touched a read or an egress
/// permission of an unsigned mod, for every other unsigned mod (`tab::consent::announce`).
pub fn grants_changed<H: Host>(host: &H, mods: &[ModId]) -> Emitted {
    let mut total = Emitted::default();
    let distinct: BTreeSet<&ModId> = mods.iter().collect();
    for id in distinct {
        let said = emit_with(host, GRANTS_CHANGED, &Audience::Mod(id.clone()), |_| {
            Ok(vec![json!({})])
        });
        total.add(said);
    }
    total
}

#[cfg(test)]
mod tests;
