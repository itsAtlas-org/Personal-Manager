// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The Host API's dispatcher (Mods spec §1.5, §1.8, §1.9): the one core every mod call goes
//! through, whoever makes it. The caller is a mod's sealed frame, relayed by PM's page through
//! `mod_call`, or a connected app of the read-only MCP server ([`Caller::Mcp`], with no window).
//!
//! **Two fronts, one projection, one core.** An MCP app is not a mod: it has no session, no `mods`
//! row, no grants. [`call`] therefore hands it to `mods::mcp::dispatch` BEFORE any of the mod-shaped
//! steps below, which does its own ordered checks (store, lock, epoch, the app's pairing and scopes, its
//! limiter) and then asks the same pure cores the frame handlers ask (`task_calls::list_core`,
//! `milestone_calls::list_core`, `calendar_calls::agenda`, `project_calls::names`,
//! `search_calls::answer`) over a [`projection::Projection`] built from the app's scopes. So the grant
//! check lives in two places (a frame's grants, an app's scopes), over one projection and one core per
//! call; `Authorised`, `calls::read` and `ModFacts` are never used for an app.
//!
//! **The check order** ([`dispatch`]), each step refusing with a stable `MOD-####` code:
//! 1. the main window only (a frame's call came from PM's page in `main`; an MCP call has no
//!    window and skips this);
//! 2. the store is open and PM isn't locked (`settings::app_locked_for_mods`), read AFTER step 3's
//!    ticket is taken: enabling the lock writes its flag and then moves every session to a new
//!    generation, so a lock enabled after the ticket is caught by the generation, and one enabled
//!    before it by this read; read the other way round, one enabled between the two slips past
//!    both. (A stale session is therefore told "session ended" before "locked": only the lock's own
//!    sessions learn it is the lock.)
//! 3. the session is live, at the generation the call began under, over the store it was opened in
//!    (`runtime::CallTicket`);
//! 4. the mod runs: its row is active and turned on (paused, parked, installing, blacklisted and an
//!    unaccepted auto-install all refuse), and the method exists in this API (the table);
//! 5. the grant ([`grants`], D3's exclusions and the sealed-engine rule included);
//! 6. the rate bucket and the concurrency cap ([`limits`]), then the call's family's own (the
//!    experimental AI and network calls: tighter, because they hold their admission while they wait
//!    on something outside PM);
//! 7. the handler, with the arguments' size cap first.
//!
//! **Never past an await on stale facts.** Steps 2-5 run in one blocking task, each DB read a short
//! `conn()` taken and dropped in turn (the DB mutex isn't re-entrant, I-14). After every `.await`
//! the call is asked again whether it is current ([`runtime::ModRuntime::still_current`]); and a
//! handler that touches data does so only after [`recheck`] under the very DB guard it uses, which
//! re-runs steps 3-5 there, and asks once more immediately before it commits. So a call in flight
//! across an uninstall, a pause, a lock, a curtain or a vault switch commits nothing.
//!
//! **What a handler answers** is a [`Reply`]: a value; a page action, when PM's page holds what
//! the answer needs (the live theme, the document reader), which the dispatcher has already
//! authorised; bytes, for the vectors; or an error. The page never performs anything Rust didn't authorise, and never one
//! a frame names: the action comes from here.
//!
//! **Rules every write call shares (PR C, K1).** A write that names an existing target also needs the
//! matching READ permissions, checked in the handler before any lookup (`second_read`, one table, one
//! helper, one table-driven test over the dispatch table), so a write-only mod cannot probe ids. A gift
//! (a task or milestone a mod adds) counts against the mod's quota inside the transaction that adds it
//! (`gifts`), and its DTOs are built field by field from a [`projection::Projection`] of the caller's
//! grants. A call that needs the person's yes (a link, a foreign milestone delete, a new project) ends
//! in [`confirm::request`]: PM asks in its own words and the answer comes back through `mod_confirm`
//! ([`confirm::complete`]), which checks the call again before it acts (`mods::confirm` is the registry).
//!
//! **Events** go the other way ([`events`]): Rust asks the same grant questions per session, builds
//! the payload from the store (never PM's own event), and sends only into the outbox of a session
//! that may hear it (`mods::outbox`), bounded by the frame's acknowledgements.

pub(crate) mod ai;
#[cfg(test)]
mod ai_prompt_tests;
#[cfg(test)]
mod ai_tests;
mod booking_calls;
#[cfg(test)]
mod booking_tests;
pub(crate) mod calendar_calls;
#[cfg(test)]
mod calendar_tests;
#[cfg(test)]
pub(crate) mod call_fixtures;
pub(crate) mod calls;
pub mod confirm;
#[cfg(test)]
mod confirm_tests;
mod doc_storage;
mod document_calls;
#[cfg(test)]
mod document_tests;
mod documents;
mod embeddings;
pub mod error;
pub mod events;
mod file_calls;
#[cfg(test)]
mod file_tests;
#[cfg(test)]
mod fixture_tests;
mod focus_calls;
#[cfg(test)]
mod focus_tests;
mod gifts;
pub mod grants;
mod handlers;
mod health_calls;
#[cfg(test)]
mod health_tests;
mod layer_calls;
#[cfg(test)]
mod layer_tests;
pub mod limits;
mod link_calls;
#[cfg(test)]
mod link_tests;
mod map_calls;
#[cfg(test)]
mod map_tests;
pub(crate) mod milestone_calls;
#[cfg(test)]
mod milestone_tests;
pub(crate) mod net;
mod net_fetch;
#[cfg(test)]
mod net_fetch_tests;
mod note_calls;
#[cfg(test)]
mod note_tests;
mod overlay_calls;
#[cfg(test)]
mod overlay_tests;
mod own_place_calls;
#[cfg(test)]
mod own_place_tests;
pub mod people_mark;
mod people_pick_calls;
#[cfg(test)]
mod people_pick_tests;
pub mod permissions;
mod pick_calls;
#[cfg(test)]
mod pick_tests;
mod picture_calls;
#[cfg(test)]
mod picture_tests;
mod place_calls;
#[cfg(test)]
mod place_tests;
pub(crate) mod project_calls;
#[cfg(test)]
mod project_tests;
pub mod projection;
mod relation_calls;
#[cfg(test)]
mod relation_tests;
pub(crate) mod search_calls;
#[cfg(test)]
mod search_tests;
mod second_read;
mod storage;
mod surface;
#[cfg(test)]
mod surface_tests;
mod sync_calls;
#[cfg(test)]
mod sync_tests;
pub mod table;
pub(crate) mod task_calls;
#[cfg(test)]
mod task_tests;
#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod tests;
mod thing_calls;
#[cfg(test)]
mod thing_tests;
pub(crate) mod trip_calls;
#[cfg(test)]
mod trip_tests;
mod voice_calls;
#[cfg(test)]
mod voice_tests;

use std::io;
use std::time::Instant;

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
use tauri::ipc::InvokeResponseBody;
use tauri::{AppHandle, Manager};

pub use booking_calls::{hand_bookings, Booked, BookedAbout, BookedStop};
pub use document_calls::{hand_document_text, hand_documents};
pub use error::{Code, ModError};
pub use file_calls::{data, file_name as data_name};
pub use limits::Calls;
pub use own_place_calls::who_offers;
pub use people_pick_calls::{hand_people, ToldFact, ToldPerson};
pub use pick_calls::hand_events;
pub use picture_calls::{file_name as picture_name, picture};
pub use place_calls::show_place;
pub use sync_calls::{calendar_sync_changed, may_sync_calendar};
pub use thing_calls::assistant_asked;
pub use voice_calls::{tell_heard, voice_changed};

#[cfg(test)]
pub(crate) use ai::PromptRoute;
/// The money prompt's facts about the route (`mod_ai_prompt_info`).
pub(crate) use ai::{prompt_info, PromptInfo};

use self::grants::ModFacts;
use self::table::{Lookup, Row};
use super::netfetch::{HopFetcher, PooledHops, SystemHops};
use super::policy::MOD_API_VERSION;
use super::runtime::{CallTicket, ModRuntime};
use super::{EngineState, MAIN_LABEL};
use crate::map_data::MapData;
use crate::milestones::ops::Aftermath;
use crate::notes::Namespace;
use crate::AppState;

/// Who is calling.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Caller {
    /// A mod's sealed frame: the window PM's page relayed the call from, and the session PM opened
    /// for that frame. The mod is the session's, never anything the frame said.
    Frame { window: String, session: String },
    /// A connected app of the MCP server (`mods::mcp`): its row id in `mcp_clients` and the store
    /// epoch its connection was made against. No window and no session; the method is a tool's name.
    /// Everything the connection is allowed is re-read from the store and this device's file on
    /// every call, never from what was true when it connected.
    Mcp { client: i64, store_epoch: u64 },
}

/// The events PM posts to frames, each with its row in the table (`events.rs`).
#[cfg_attr(not(test), allow(unused_imports))]
pub use events::EVENTS;
pub(crate) use link_calls::{check_link, question as link_question};
/// The overlay's day rule, shared with the legacy reader (`pinboard_legacy::clamp_overlay`).
#[cfg(test)]
pub(crate) use overlay_calls::writer_accepts as overlay_writer_accepts;
pub(crate) use overlay_calls::{id_ok as overlay_id_ok, real_date as real_overlay_date};

/// What the dispatcher reaches: the store, the frame sessions, the call limits, the events waiting
/// for their interval, the engine's seal and the app lock. The app is the host; a test builds its own.
pub trait Host: Clone + Send + Sync + 'static {
    fn store(&self) -> &AppState;
    fn runtime(&self) -> &ModRuntime;
    fn calls(&self) -> &Calls;
    fn hub(&self) -> &events::Hub;
    /// The MCP server's state: its limiter, its clock of last use and where this computer's files are.
    fn mcp(&self) -> &super::mcp::Supervisor;
    fn engine_sealed(&self) -> bool;
    /// Whether PM is locked now. An error means the store is closed, which refuses the same way.
    fn app_locked(&self) -> crate::error::Result<bool>;
    /// Whether this account is the vault's owner, and not one that joined a vault somebody shares.
    fn owns_vault(&self) -> bool;

    /// The network edge `net.fetch` goes through: the real one resolves, screens and pins; a test
    /// scripts it (`netfetch::fake`), so the fetch's rules run with no network.
    type Hops: HopFetcher + 'static;
    fn hops(&self) -> &Self::Hops;

    /// The map PM shows (`map.status`, `map.tile`): the person's switch, what is kept of it here, and
    /// its own network edge, which a test scripts apart from `net.fetch`'s.
    type MapNet: HopFetcher + 'static;
    fn map(&self) -> &MapData<Self::MapNet>;

    /// The model side `ai.complete` goes through, and the assistant's own for an app that asks it: the real one routes, prices and calls PM's AI; a
    /// test scripts it, so the call's money rules run with no model.
    type Model: ai::ModelEdge + super::mcp::to_assistant::AssistantEdge + 'static;
    fn model(&self) -> &Self::Model;

    /// Settle what a write left for after its DB guard was dropped (`calls::write`): the task views
    /// re-read, the briefing looks again. The host is the one that can reach every window.
    fn settle(&self, aftermath: Aftermath);

    /// Whether the document engine is already set up: a cheap probe that provisions nothing
    /// (`documents.saveNote` answers `MOD-5007` when it is not, and PM never sets it up for a mod).
    fn engine_ready(&self) -> bool;

    /// Save `body` as a note document under `namespace` and `key` (the shared body of the Pinboard's
    /// note command: embeds, writes the vault file, indexes). Blocking. Returns the document's id.
    /// The engine is already known to be ready.
    fn save_note(
        &self,
        namespace: &Namespace,
        key: &str,
        title: &str,
        body: &str,
    ) -> Result<i64, ModError>;

    /// Search the user's documents for `query` (`documents.search`, and later the MCP server's
    /// `search`): embed it, fuse, rerank when the user has that on, and return at most `limit` chunks
    /// of what a mod may be shown (no chat, no archived document, no summary-less index-only one).
    /// Blocking, and it holds no DB guard across the embed or the rerank. The engine is already
    /// known to be ready.
    fn search(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<crate::retrieval::RetrievedChunk>, ModError>;

    /// Hand `url` (a parsed, screened https address) to the system's browser, detached: it never
    /// waits for the launcher, so a desktop whose launcher blocks cannot hold a thread. Whether
    /// anything started is all PM can know.
    fn open_link(&self, url: &str) -> bool;

    /// A test's hook into a call in flight, so it can change the world at an exact point (an
    /// uninstall between the checks and the commit). Nothing in a build.
    #[cfg(test)]
    fn at(&self, _point: Point) {}
}

/// Where a call in flight stops for a test's hook.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Point {
    /// Steps 1-5 passed; the blocking task has returned.
    Authorised,
    /// In a handler's blocking task, before it takes the DB guard.
    BeforeData,
    /// In a handler's transaction, its write made, just before the commit. The DB guard is held:
    /// a hook here must not take it.
    BeforeCommit,
    /// An event's recipients are chosen and its payload built; nothing is delivered yet. The DB guard
    /// is released.
    BeforeDelivery,
    /// The app lock has just been read (its answer is on its way back to the caller).
    LockRead,
    /// An event is about to choose its recipients: the moment between a flush's own checks and the
    /// emission.
    BeforeEmit,
    /// An `ai.complete` booking is priced and written, and is about to go into the call's slot.
    /// The DB guard is held: a hook here must not take it.
    Booking,
    /// An `ai.complete` booking is made and the call is about to be checked once more. The DB guard
    /// is held: a hook here must not take it.
    Booked,
    /// A note's heavy step (`documents.saveNote`: the embed and the vault write) has begun. No guard is
    /// held: a hook here may change the world (an uninstall landing mid-call) with the host's own tools.
    Embedding,
    /// The document engine's readiness has just been read (`documents.saveNote`). No guard is held.
    EngineRead,
}

impl Host for AppHandle {
    fn store(&self) -> &AppState {
        self.state::<AppState>().inner()
    }

    fn runtime(&self) -> &ModRuntime {
        self.state::<ModRuntime>().inner()
    }

    fn calls(&self) -> &Calls {
        self.state::<Calls>().inner()
    }

    fn hub(&self) -> &events::Hub {
        self.state::<events::Hub>().inner()
    }

    fn mcp(&self) -> &super::mcp::Supervisor {
        self.state::<super::mcp::Supervisor>().inner()
    }

    /// Unsealed until the engine has said otherwise (`EngineState`), including before it is managed.
    fn engine_sealed(&self) -> bool {
        self.try_state::<EngineState>()
            .is_some_and(|state| state.engine_sealed())
    }

    fn app_locked(&self) -> crate::error::Result<bool> {
        crate::settings::app_locked_for_mods(self.store())
    }

    fn owns_vault(&self) -> bool {
        crate::commands::owns_vault(self)
    }

    fn settle(&self, aftermath: Aftermath) {
        aftermath.finish(self.store(), self);
    }

    fn engine_ready(&self) -> bool {
        self.store().sidecar.is_ready()
    }

    fn save_note(
        &self,
        namespace: &Namespace,
        key: &str,
        title: &str,
        body: &str,
    ) -> Result<i64, ModError> {
        crate::notes::save(self.store(), namespace, key, title, body)
            .map(|document| document.id)
            .map_err(ModError::internal)
    }

    fn search(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<crate::retrieval::RetrievedChunk>, ModError> {
        search_calls::search_store(self.store(), query, limit, |id, pages| {
            let app = self.clone();
            async move { crate::commands::live_text_of(&app, id, pages).await }
        })
    }

    fn open_link(&self, url: &str) -> bool {
        // The error's text repeats the address, so only its kind is logged.
        open::that_detached(url)
            .map_err(|e| eprintln!("mod link: no browser opened ({:?})", e.kind()))
            .is_ok()
    }

    type Hops = SystemHops;

    fn hops(&self) -> &SystemHops {
        static HOPS: SystemHops = SystemHops::new();
        &HOPS
    }

    type MapNet = PooledHops;

    fn map(&self) -> &MapData<PooledHops> {
        self.state::<MapData<PooledHops>>().inner()
    }

    type Model = AppHandle;

    /// The app handle is the model edge itself (`ai::ModelEdge for AppHandle`).
    fn model(&self) -> &AppHandle {
        self
    }
}

/// A page action: an authorised call PM's page answers, from what only it holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum PageAction {
    /// PM's live theme: its CSS custom properties and its axes (`modTheme.ts`).
    #[serde(rename = "theme.get")]
    ThemeGet,
    /// PM's own document reader, opened on a document Rust found readable by the caller
    /// (`ModFrame.tsx`, through the app's `ReaderProvider`).
    #[serde(rename = "ui.openDocument")]
    UiOpenDocument,
    /// PM's own key field for one of the mod's declared secret slots (`secrets.set`): the person
    /// types the key there, and the page sends it to Rust, never to the frame.
    #[serde(rename = "secrets.set")]
    SecretsSet,
    /// A notice strip with the mod's name, in PM's own band (`notify`).
    #[serde(rename = "notify")]
    Notify,
    /// PM's own task editor, on a task Rust found (or on a new one with a prefill that is text for its
    /// fields, `ui.openTaskEditor`). The page answers at once; the editor stays open on its own.
    #[serde(rename = "ui.openTaskEditor")]
    UiOpenTaskEditor,
    /// PM's own "Map data" window, where the person turns streaming on or off (`ui.openMapData`). The
    /// page answers at once; the window stays open on its own.
    #[serde(rename = "ui.openMapData")]
    UiOpenMapData,
    /// PM's own People tab, on somebody a mod was told of (`ui.openPerson`). The page looks them up; the
    /// mod isn't told whether they are still there.
    #[serde(rename = "ui.openPerson")]
    UiOpenPerson,
    /// PM's own list of the repeating events of a calendar, where the person ticks the ones the mod gets
    /// (`ui.pickCalendarEvents`). The page answers at once; what was ticked comes as `calendar.picked`.
    #[serde(rename = "ui.pickCalendarEvents")]
    UiPickCalendarEvents,
    /// PM's own list of the flights, trains and stays it finds (`ui.pickBookings`), as the one above; what was
    /// ticked comes as `bookings.picked`.
    #[serde(rename = "ui.pickBookings")]
    UiPickBookings,
    /// PM's own list of the person's documents (`ui.pickDocuments`), as the two above; what was ticked comes as
    /// `documents.picked`.
    #[serde(rename = "ui.pickDocuments")]
    UiPickDocuments,
    /// The same list, for one document whose text the mod gets (`ui.pickDocumentText`): it comes as `document.text`.
    #[serde(rename = "ui.pickDocumentText")]
    UiPickDocumentText,
    /// PM's own list of people, those at an event first, where the person ticks what the mod gets to know of them
    /// (`ui.pickPeople`); it comes as `people.picked`.
    #[serde(rename = "ui.pickPeople")]
    UiPickPeople,
    /// PM's own list of the places a mod offers (`places.offer`), where the person ticks the ones PM keeps. The page
    /// answers at once, and the mod is told nothing more.
    #[serde(rename = "places.offer")]
    PlacesOffer,
    /// The system's own window for saving a picture the mod drew (`ui.savePicture`). The page answers once the person
    /// has said where it goes, or closed the window.
    #[serde(rename = "ui.savePicture")]
    UiSavePicture,
    /// The same window for a file of the mod's own data (`ui.saveFile`).
    #[serde(rename = "ui.saveFile")]
    UiSaveFile,
    /// PM's own window where the person turns the sync with Google Calendar on or off
    /// (`ui.openCalendarSync`).
    #[serde(rename = "ui.openCalendarSync")]
    UiOpenCalendarSync,
    /// Where the frame stands: in the mod's tab, or in its panel on Focus and by which line (`ui.where`).
    #[serde(rename = "ui.where")]
    UiWhere,
    /// PM listens to what the person says into a text box of the mod's page (`voice.start`). Only the page
    /// knows whether the person has just pressed something, which is when it may begin.
    #[serde(rename = "voice.start")]
    VoiceStart,
    /// It stops (`voice.stop`): the page knows which one is this frame's.
    #[serde(rename = "voice.stop")]
    VoiceStop,
}

impl PageAction {
    #[cfg_attr(not(test), allow(dead_code))]
    pub const ALL: [PageAction; 19] = [
        Self::ThemeGet,
        Self::UiOpenDocument,
        Self::SecretsSet,
        Self::Notify,
        Self::UiOpenTaskEditor,
        Self::UiOpenMapData,
        Self::UiOpenPerson,
        Self::UiPickCalendarEvents,
        Self::UiPickBookings,
        Self::UiPickDocuments,
        Self::UiPickDocumentText,
        Self::UiPickPeople,
        Self::PlacesOffer,
        Self::UiSavePicture,
        Self::UiSaveFile,
        Self::UiOpenCalendarSync,
        Self::UiWhere,
        Self::VoiceStart,
        Self::VoiceStop,
    ];

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn name(self) -> &'static str {
        match self {
            Self::ThemeGet => "theme.get",
            Self::UiOpenDocument => "ui.openDocument",
            Self::SecretsSet => "secrets.set",
            Self::Notify => "notify",
            Self::UiOpenTaskEditor => "ui.openTaskEditor",
            Self::UiOpenMapData => "ui.openMapData",
            Self::UiOpenPerson => "ui.openPerson",
            Self::UiPickCalendarEvents => "ui.pickCalendarEvents",
            Self::UiPickBookings => "ui.pickBookings",
            Self::UiPickDocuments => "ui.pickDocuments",
            Self::UiPickDocumentText => "ui.pickDocumentText",
            Self::UiPickPeople => "ui.pickPeople",
            Self::PlacesOffer => "places.offer",
            Self::UiSavePicture => "ui.savePicture",
            Self::UiSaveFile => "ui.saveFile",
            Self::UiOpenCalendarSync => "ui.openCalendarSync",
            Self::UiWhere => "ui.where",
            Self::VoiceStart => "voice.start",
            Self::VoiceStop => "voice.stop",
        }
    }
}

/// The answer to one call, as `mod_call` returns it to PM's page.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    /// The call's result, for the frame.
    Value { value: Value },
    /// Authorised: PM's page performs `action` with `args` (which Rust checked) and answers.
    Page { action: PageAction, args: Value },
    /// Refused, or failed: `{code, message}` for the frame.
    Error { error: ModError },
    /// A binary answer (`embeddings.documentVectors`, layout in `embeddings.rs`, and a square of the
    /// map, layout in `map_calls.rs`; the first word tells them apart). It never goes
    /// through JSON: [`Reply::into_body`] hands it to the webview as a raw IPC body, which the page
    /// receives as an `ArrayBuffer` and transfers to the frame.
    #[serde(skip)]
    Binary { bytes: Vec<u8> },
}

impl Reply {
    pub fn value(value: Value) -> Self {
        Self::Value { value }
    }

    /// The reply as the IPC body `mod_call` returns: JSON for everything but [`Reply::Binary`], whose
    /// bytes go out raw.
    pub fn into_body(self) -> InvokeResponseBody {
        match self {
            Self::Binary { bytes } => InvokeResponseBody::Raw(bytes),
            other => InvokeResponseBody::Json(serde_json::to_string(&other).unwrap_or_else(|e| {
                // Every other variant is plain data, so this can't fail; if it ever does the page
                // is told PM failed, never handed nothing.
                let error = ModError::internal(e);
                serde_json::to_string(&Self::Error { error }).unwrap_or_default()
            })),
        }
    }

    /// The reply held to its cap: [`limits::MAX_RESULT_BYTES`] of JSON, or
    /// [`limits::MAX_BINARY_RESULT_BYTES`] of bytes.
    fn capped(self) -> Self {
        let too_large = match &self {
            Self::Value { value } | Self::Page { args: value, .. } => {
                !fits_json(value, limits::MAX_RESULT_BYTES)
            }
            Self::Binary { bytes } => bytes.len() > limits::MAX_BINARY_RESULT_BYTES,
            Self::Error { .. } => false,
        };
        if too_large {
            Self::Error {
                error: ModError::new(Code::TooLarge, "The answer is too large to send."),
            }
        } else {
            self
        }
    }
}

/// Whether `value` serialises to at most `cap` bytes, found by counting without building the text
/// (and stopping at the cap).
fn fits_json(value: &Value, cap: usize) -> bool {
    struct Count {
        n: usize,
        cap: usize,
    }
    impl io::Write for Count {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.n += buf.len();
            if self.n > self.cap {
                return Err(io::Error::other("past the cap"));
            }
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    serde_json::to_writer(&mut Count { n: 0, cap }, value).is_ok()
}

/// A call that passed steps 1-5: its ticket and its table row. What the mod is (its grants, its
/// manifest) a handler reads again from [`recheck`], under the guard it touches data with, never
/// from what step 4 saw.
#[derive(Debug, Clone)]
pub struct Authorised {
    pub ticket: CallTicket,
    pub row: &'static Row,
}

/// Answer one call. Never fails: every refusal is a [`Reply::Error`] with its code.
pub async fn dispatch<H: Host>(host: &H, caller: Caller, method: &str, args: &str) -> Reply {
    dispatch_in(host, table::ROWS, caller, method, args).await
}

/// [`dispatch`] against `rows`: this PM's table, or a test's that gives a real handler another
/// permission.
async fn dispatch_in<H: Host>(
    host: &H,
    rows: &'static [Row],
    caller: Caller,
    method: &str,
    args: &str,
) -> Reply {
    match call(host, rows, caller, method, args).await {
        Ok(reply) => reply.capped(),
        Err(error) => Reply::Error { error },
    }
}

async fn call<H: Host>(
    host: &H,
    rows: &'static [Row],
    caller: Caller,
    method: &str,
    args: &str,
) -> Result<Reply, ModError> {
    let (window, session) = match caller {
        Caller::Frame { window, session } => (window, session),
        // An app is not a mod: none of the steps below (a session, a mod's row, grants) apply, and
        // `mcp::dispatch` makes its own ordered checks before it asks the shared cores.
        Caller::Mcp {
            client,
            store_epoch,
        } => return super::mcp::dispatch(host, client, store_epoch, method, args).await,
    };
    // 1. The main window only.
    if window != MAIN_LABEL {
        return Err(ModError::new(
            Code::NotGranted,
            "Mods run only in PM's main window.",
        ));
    }
    // 2-5, off the async runtime.
    let auth = {
        let host = host.clone();
        let method = method.to_owned();
        blocking(move || authorise(&host, rows, &session, &method)).await?
    };
    #[cfg(test)]
    host.at(Point::Authorised);
    still_current(host, &auth)?;
    // 6. The rate bucket and the concurrency cap. The admission counts the call as in flight until
    // it returns.
    let _admission = host.calls().admit(&auth.ticket.mod_id, Instant::now())?;
    // ...and, for a call that waits on a model or a website, its family's own (the row says which),
    // held for as long as the call runs. A general call gets an admission that counts nothing.
    let _family =
        host.calls()
            .admit_family(&auth.ticket.mod_id, auth.row.family, Instant::now())?;
    // 7. The handler.
    if args.len() > limits::MAX_ARGS_BYTES {
        return Err(ModError::new(
            Code::TooLarge,
            "A call's arguments are too large.",
        ));
    }
    let args: Value = serde_json::from_str(args)
        .map_err(|_| ModError::bad_args("A call's arguments must be JSON."))?;
    handlers::run(host, &auth, &args).await
}

/// Steps 2-5, in one blocking task.
fn authorise<H: Host>(
    host: &H,
    rows: &'static [Row],
    session: &str,
    method: &str,
) -> Result<Authorised, ModError> {
    // 3. The session, at its generation: first, so the lock check below can't be overtaken by a lock
    // enabled between the two (the generation moves after the lock's flag is written).
    let ticket = host
        .runtime()
        .begin_call(session)
        .map_err(|_| ModError::session_ended())?;
    // 2. The store is open and PM isn't locked (this takes and drops its own `conn()`).
    if !matches!(host.app_locked(), Ok(false)) {
        return Err(ModError::locked());
    }
    let conn = host.store().conn().map_err(|_| ModError::locked())?;
    if host.store().store_epoch() != ticket.store_epoch {
        return Err(ModError::session_ended());
    }
    // 4. The mod runs, and the method exists.
    let facts = running_mod(&conn, &ticket)?;
    let row = method_row(table::lookup_call(rows, method, MOD_API_VERSION))?;
    // 5. The grant.
    if let Some(permission) = row.permission {
        grants::check(&conn, &facts, permission, host.engine_sealed())?;
    }
    Ok(Authorised { ticket, row })
}

/// The row a looked-up name gives, or its refusal.
fn method_row(lookup: Lookup) -> Result<&'static Row, ModError> {
    match lookup {
        Lookup::Found(row) => Ok(row),
        Lookup::Removed(_) => Err(ModError::new(
            Code::RemovedMethod,
            "This PM no longer has that call.",
        )),
        Lookup::Unknown => Err(ModError::new(
            Code::UnknownMethod,
            "PM has no call by that name.",
        )),
    }
}

/// The ticket's mod, read from its row, if it still runs. No row means it was uninstalled.
fn running_mod(conn: &Connection, ticket: &CallTicket) -> Result<ModFacts, ModError> {
    let facts = grants::read_mod(conn, &ticket.mod_id)
        .map_err(ModError::internal)?
        .ok_or_else(ModError::session_ended)?;
    facts.running()?;
    Ok(facts)
}

/// Whether the call may go on: its session is still at its generation (the runtime's answer). Asked
/// after every `.await`.
pub(crate) fn still_current<H: Host>(host: &H, auth: &Authorised) -> Result<(), ModError> {
    host.runtime()
        .still_current(&auth.ticket)
        .map_err(|_| ModError::session_ended())
}

/// Before a handler reads or writes a mod's data, under the DB guard (or the transaction) it is
/// about to use: steps 3-5 again, so nothing that changed since [`authorise`] is missed. The store
/// epoch is read under that guard, so it is the epoch of the store the handler will touch. Returns
/// the mod as it is now. A handler that commits calls [`still_current`] once more right before its
/// commit.
pub(crate) fn recheck<H: Host>(
    host: &H,
    conn: &Connection,
    auth: &Authorised,
) -> Result<ModFacts, ModError> {
    still_current(host, auth)?;
    if host.store().store_epoch() != auth.ticket.store_epoch {
        return Err(ModError::session_ended());
    }
    let facts = running_mod(conn, &auth.ticket)?;
    if let Some(permission) = auth.row.permission {
        grants::check(conn, &facts, permission, host.engine_sealed())?;
    }
    Ok(facts)
}

/// Run blocking work (DB, files) on the blocking pool. A panic there is PM's failure.
pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ModError> + Send + 'static,
) -> Result<T, ModError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(ModError::internal)?
}
