// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! People: PM's own address book (Contacts, PR A), and the single owner of the `people`,
//! `person_details`, `contact_labels`, `person_labels` and `person_sources` tables and of the
//! `person_projects` links (v63).
//!
//! A person is a record with a permanent `id` in this store and a random `uid` across stores;
//! **people are not `entities` rows** and never reference `entities` or `documents` (E2), so two
//! people called Sam coexist and a Rebuild can't orphan anyone. Every function here is a plain
//! `&Connection` function, free of `AppHandle`, so a later reader needs no IPC. Writes that must
//! commit together with another table's rows have an `*_in` form that refuses to run outside a
//! transaction ([`require_transaction`], the shape of `tasks.rs`); the others open their own.
//!
//! The rules every write follows (spec 2.2) live here and in the three submodules: [`fold`] (how
//! text is cleaned and keyed), [`partial_date`] (birthdays with no year) and [`sources`] (links to
//! a vCard file or a Google contact, and the tombstone a purge leaves behind). In short:
//!
//! - **Keys are written with the row.** `sort_key`, `search_key` and each detail's `value_key` are
//!   recomputed in the same transaction as any change ([`rekey_person`]); a query never folds.
//! - **`updated_at` moves on every change** to a person's row, details, labels, star, project links
//!   or mapped sources ([`touch_people`]), strictly forward even inside one millisecond: the
//!   editor's "changed elsewhere" check relies on it. Timeline entries alone do not move it.
//! - **A typed display name is yours.** It is recomposed from the parts only when it was never
//!   typed (it equalled the composition of the old parts).
//! - **No contact value reaches a log, a panic or an error string.** Errors name the field and a
//!   count. Types holding values do not derive `Debug`; their manual `Debug` prints ids and counts.
//! - **Trash, then purge.** Delete moves a person to Trash for [`TRASH_DAYS`] days; [`purge_expired`]
//!   and [`delete_people_now`] then remove them in one transaction, keeping only a Google tombstone
//!   holding ids (spec 2.2).
//!
//! Not model-path code: nothing here may be named from `chat`, `briefing`, `mods` or the MCP tools
//! (E13; the fence that fails the build on it is `scripts/check-contacts-write-fence.mjs`, I-40), but for
//! the one read a map of Atlas's own has ([`for_mods`], named by `mods/api/place_calls.rs` alone), the one
//! the assistant has ([`for_assistant`], by `assistant/gather.rs` alone) and the yes or no that stops a web
//! search with a contact's name in it ([`name_check`], by `web_decide.rs` alone).

pub mod address_format;
pub mod address_text;
pub mod at_meeting;
pub mod birthdays;
pub mod card;
pub mod deletes;
pub mod dupes;
pub mod expected;
pub mod export;
pub mod fold;
pub mod for_assistant;
pub mod for_mods;
pub mod for_remembering;
pub mod for_reminders;
pub mod from_chat;
pub mod from_mail;
pub mod from_network;
pub mod from_snapchat;
pub mod guest_matches;
pub mod import;
pub mod in_touch;
pub mod labels;
pub mod links;
pub mod me;
pub mod meet;
pub mod merge;
pub mod name_check;
pub(crate) mod note_blocks;
pub mod on_events;
pub mod on_tasks;
pub mod order;
pub mod outbox;
pub mod pairs;
pub mod partial_date;
pub mod photos;
pub mod place;
pub mod relations_for_mods;
pub(crate) mod social;
pub mod sources;
pub mod timeline;
pub mod to_you;
pub mod unreadable;
pub mod vcard;
pub mod zone_hint;

#[cfg(test)]
mod address_format_tests;
#[cfg(test)]
mod expected_tests;
#[cfg(test)]
mod from_chat_tests;
#[cfg(test)]
mod from_network_tests;
#[cfg(test)]
mod from_snapchat_tests;
#[cfg(test)]
mod guest_matches_tests;
#[cfg(test)]
mod import_again_tests;
#[cfg(test)]
mod import_tests;
#[cfg(test)]
mod labels_tests;
#[cfg(test)]
mod me_tests;
#[cfg(test)]
mod meet_tests;
#[cfg(test)]
mod merge_tests;
#[cfg(test)]
mod order_tests;
#[cfg(test)]
mod photos_tests;
#[cfg(test)]
mod pin_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod timeline_tests;
#[cfg(test)]
mod to_you_tests;
#[cfg(test)]
mod vcard_tests;
#[cfg(test)]
mod zone_hint_tests;

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{Error, Result};
use fold::{clean_multiline, clean_text, fold_key, value_key};
use note_blocks::NoteBlock;
use sources::SourceInfo;

// --- the closed value sets (I-12: one owner per vocabulary; v63 has no CHECK on them) ----------

/// `person_details.kind`. `web` covers websites and socials (the label carries "Instagram"); `date`
/// is anniversaries and other dates (a birthday is a column); `location` is "where they are now".
/// `relation` is who they are related to, by name; `to_you` is what they are to the user ([`to_you`]).
pub const DETAIL_KINDS: [&str; 13] = [
    "email",
    "phone",
    "address",
    "web",
    "work",
    "school",
    "nickname",
    "former_name",
    "date",
    "relation",
    "custom",
    "location",
    "to_you",
];
/// `person_sources.provider` (and `label_sources.provider`).
#[allow(dead_code)] // the sync names the members; a test pins the list's width (I-12)
pub const PROVIDERS: [&str; 4] = [
    PROVIDER_VCARD,
    PROVIDER_GOOGLE,
    PROVIDER_ICLOUD,
    PROVIDER_MICROSOFT,
];
/// `person_sources.state`.
#[allow(dead_code)] // the sync names the members; a test pins the list's width (I-12)
pub const SOURCE_STATES: [&str; 6] = [
    STATE_LINKED,
    STATE_PENDING_CREATE,
    STATE_PENDING_DELETE,
    STATE_GONE,
    STATE_IGNORED,
    STATE_LOCAL_ONLY,
];
/// `interactions.kind`. `email` arrives with PA-4.
pub const INTERACTION_KINDS: [&str; 4] = ["met", "call", "message", "note"];
/// `meet_prompt_answers.answer`.
pub const PROMPT_ANSWERS: [&str; 3] = ["logged", "skipped", "series_skipped"];
/// `people.leap_day`: which day a 29 February birthday is marked on in years without one (E22).
/// NULL means "not answered yet", which reads as the first of these.
pub const LEAP_DAYS: [&str; 2] = ["feb28", "mar1"];

/// The answer to "which day do we mark a 29 February birthday in other years?". The words on the
/// wire and in the column are [`LEAP_DAYS`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeapDay {
    Feb28,
    Mar1,
}

impl LeapDay {
    /// The stored word.
    pub fn word(self) -> &'static str {
        match self {
            LeapDay::Feb28 => LEAP_DAYS[0],
            LeapDay::Mar1 => LEAP_DAYS[1],
        }
    }

    /// The answer a stored or file word names; any other word is no answer.
    pub fn from_word(word: &str) -> Option<LeapDay> {
        [LeapDay::Feb28, LeapDay::Mar1]
            .into_iter()
            .find(|d| d.word() == word)
    }
}

/// A card imported from a vCard file.
pub const PROVIDER_VCARD: &str = "vcard";
/// A Google contact.
pub const PROVIDER_GOOGLE: &str = "google";
/// An Apple (iCloud) contact, read over CardDAV. Not `apple`, which already means a public-link
/// calendar subscription.
pub const PROVIDER_ICLOUD: &str = "icloud";
/// An Outlook or Microsoft 365 contact, read over Microsoft Graph. PM only reads these: nothing it
/// does changes one ([`crate::contacts_accounts::can_send`]).
pub const PROVIDER_MICROSOFT: &str = "microsoft";
pub const STATE_LINKED: &str = "linked";
pub const STATE_PENDING_CREATE: &str = "pending_create";
/// The user ticked "Also delete them from Google" and Google's delete is not confirmed yet.
pub const STATE_PENDING_DELETE: &str = "pending_delete";
pub const STATE_GONE: &str = "gone";
/// A tombstone holding ids only.
pub const STATE_IGNORED: &str = "ignored";
pub const STATE_LOCAL_ONLY: &str = "local_only";

const KIND_EMAIL: &str = "email";
const KIND_PHONE: &str = "phone";
const KIND_ADDRESS: &str = "address";
const KIND_WEB: &str = "web";
const KIND_LOCATION: &str = "location";
const KIND_WORK: &str = "work";
const KIND_NICKNAME: &str = "nickname";
const KIND_FORMER_NAME: &str = "former_name";
const KIND_SCHOOL: &str = "school";
const KIND_DATE: &str = "date";
const KIND_TO_YOU: &str = "to_you";
const KIND_RELATION: &str = "relation";

// --- the caps, matching Google's so a sync can never fail on size -------------------------------

/// Characters in one value (a name part, a label, a detail's value or parts string).
pub const VALUE_MAX: usize = 1_024;
/// Bytes in a person's notes.
pub const NOTES_MAX: usize = 64 * 1_024;
/// Details one person may hold.
pub const DETAILS_MAX: usize = 500;
/// Labels one person may carry.
pub const LABELS_PER_PERSON_MAX: usize = 64;
/// People one store may hold (a soft cap with a clear message: Google's per-account limit).
pub const PEOPLE_MAX: i64 = 25_000;
/// Days a person stays in Trash before the purge removes them.
pub const TRASH_DAYS: i64 = 30;
/// Words a search query uses (the rest are ignored).
const SEARCH_WORDS_MAX: usize = 8;
/// The most a `parts` JSON may weigh once written.
const PARTS_MAX_BYTES: usize = 16 * 1_024;

/// What an editor save says when the record moved under it (the Google sync can edit a person
/// while the dialog is open). A constant so the frontend can recognise it.
pub const CHANGED_ELSEWHERE: &str =
    "This person was changed somewhere else since you opened them. Close and reopen them to see the latest.";

// --- the one emit ---------------------------------------------------------------------------------

/// Emitted (with `()`) after every people write, once the DB guard is dropped. The People tab
/// debounces its refetch by 250 ms, so an import or a merge emits once, at the end.
pub const PEOPLE_CHANGED: &str = "people://changed";

/// Tell every open view the address book changed. **The one place [`PEOPLE_CHANGED`] is emitted**
/// (`just people-emit` fails the build on any other emit of it). Call it once the DB guard is
/// dropped. A mod that may read where people are hears that something changed, and not what or whose
/// (`people.changed`); no other mod hears anything (E13).
pub fn announce_changed(app: &tauri::AppHandle) {
    use tauri::Emitter;
    let _ = app.emit(PEOPLE_CHANGED, ());
    crate::mods::api::events::app_people_changed(app);
}

// --- the merge Undo shelf (AppState holds the mutex; the rules live in `merge`) -----------------------

/// Put a merge's before-images on the shelf, for the store open now. Returns the Undo token, or
/// none if there was nothing to hold (or the shelf is unusable: the merge then simply has no Undo).
/// Call it while still holding the DB guard, so the epoch is the store the merge wrote to.
pub fn shelve(
    shelf: &std::sync::Mutex<merge::UndoShelf>,
    epoch: u64,
    steps: Vec<merge::UndoStep>,
) -> Option<String> {
    shelf
        .lock()
        .ok()?
        .put(epoch, steps, std::time::Instant::now())
}

/// Take a merge's steps off the shelf, or refuse in the words of [`merge::NO_LONGER`].
pub fn unshelve(
    shelf: &std::sync::Mutex<merge::UndoShelf>,
    token: &str,
    epoch: u64,
    at: std::time::Instant,
) -> Result<Vec<merge::UndoStep>> {
    shelf
        .lock()
        .map_err(|_| refuse(merge::NO_LONGER))?
        .take(token, epoch, at)
}

/// Put steps back under their token after an Undo that wrote nothing failed for a reason other than
/// a refusal (the database was busy, say): the offer is still good and a retry can use it.
pub fn reshelve(
    shelf: &std::sync::Mutex<merge::UndoShelf>,
    token: String,
    epoch: u64,
    steps: Vec<merge::UndoStep>,
) {
    if let Ok(mut shelf) = shelf.lock() {
        shelf.put_back(token, epoch, steps, std::time::Instant::now());
    }
}

// --- errors: fixed words, never a value -------------------------------------------------------------

fn refuse(message: impl Into<String>) -> Error {
    Error::Other(message.into())
}

/// The refusal for a missing person. Fixed words: never the id's neighbours or any name.
fn no_such_person() -> Error {
    refuse("That person isn't in PM any more.")
}

fn too_long(field: &str, len: usize, max: usize, unit: &str) -> Error {
    refuse(format!(
        "The {field} is too long ({len} of {max} {unit} allowed)."
    ))
}

// --- types -------------------------------------------------------------------------------------------

/// One person to create or save. The editor sends the whole record; `details` replaces the old
/// list (a detail that carries its `id` is updated in place, so the sync's bookkeeping on it
/// survives). Holds contact values, so no `Debug` derive: its manual one prints counts only.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct PersonDraft {
    pub display_name: String,
    pub given_name: String,
    pub middle_name: String,
    pub family_name: String,
    pub name_prefix: String,
    pub name_suffix: String,
    /// `YYYY-MM-DD`, or `--MM-DD` when the year is unknown.
    #[serde(rename = "birthday")]
    pub born_on: Option<String>,
    /// For a 29 February birthday, the day to mark in other years (E22). Any other birthday, or
    /// none, stores nothing here whatever is sent.
    pub leap_day: Option<LeapDay>,
    pub met_where: String,
    /// `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
    pub met_on: Option<String>,
    pub notes: String,
    /// The formatting of the notes ([`note_blocks`]); what doesn't fit them is left out.
    pub note_blocks: Vec<NoteBlock>,
    pub starred: bool,
    pub details: Vec<DetailDraft>,
}

impl std::fmt::Debug for PersonDraft {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PersonDraft")
            .field("details", &self.details.len())
            .finish_non_exhaustive()
    }
}

/// One detail to save. See [`PersonDraft`].
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
pub struct DetailDraft {
    /// The stored row this edits; `None` for a new detail.
    pub id: Option<i64>,
    pub kind: String,
    pub label: String,
    pub value: String,
    pub parts: Option<Value>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub is_current: bool,
    /// The person a relation is ([`links`]): the row then takes their name, whatever `value` says.
    pub linked: Option<i64>,
}

impl std::fmt::Debug for DetailDraft {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DetailDraft")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// One stored detail.
#[derive(Clone, Serialize)]
pub struct Detail {
    pub id: i64,
    pub kind: String,
    pub label: String,
    pub value: String,
    pub parts: Option<Value>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub is_current: bool,
    pub position: i64,
    /// The person a relation is, when the user linked one ([`links`]).
    pub linked: Option<links::Linked>,
    /// Where it is on the map, for an address or a "where they are now" row. Only [`get_person`]
    /// fills it (the record's pin line): [`get_person_core`], which every sync and export reads
    /// through, leaves it `None`, so a pin never rides toward Google or Apple.
    pub place: Option<place::PlacePin>,
}

impl std::fmt::Debug for Detail {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Detail")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// A label as a person carries it.
#[derive(Clone, Serialize)]
pub struct LabelRef {
    pub id: i64,
    pub name: String,
}

impl std::fmt::Debug for LabelRef {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LabelRef")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// A label, where it sits among the others, and how many people (outside Trash) are in it.
#[derive(Clone, Serialize)]
pub struct Label {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    /// The whole name: "Friends/Hiking".
    pub name: String,
    /// Its own name, under its parent: "Hiking". The whole name again for one at the top.
    pub short: String,
    /// The label it is under.
    pub parent_id: Option<i64>,
    /// People added to a label under this one get this one too.
    pub inherit: bool,
    /// How many people carry it or any label below it, each counted once: those a click on it shows.
    pub people: i64,
    /// How many carry the label itself.
    pub own: i64,
}

impl std::fmt::Debug for Label {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Label")
            .field("id", &self.id)
            .field("people", &self.people)
            .finish_non_exhaustive()
    }
}

/// One person, everything (spec 2.3 `get_person`), with the first page of their timeline.
#[derive(Clone, Serialize)]
pub struct Person {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    pub display_name: String,
    pub given_name: String,
    pub middle_name: String,
    pub family_name: String,
    pub name_prefix: String,
    pub name_suffix: String,
    #[serde(rename = "birthday")]
    pub born_on: Option<String>,
    /// The answer to "which day in years without 29 February?"; only ever set with a 29 February
    /// birthday (E22).
    pub leap_day: Option<LeapDay>,
    pub met_where: String,
    pub met_on: Option<String>,
    pub notes: String,
    /// The notes in their blocks where any has formatting ([`note_blocks`]), else empty.
    pub note_blocks: Vec<NoteBlock>,
    pub starred: bool,
    /// The uids folded into this person by merges. Internal: the wire never carries them.
    #[serde(skip)]
    pub folded_idents: Vec<String>,
    pub trashed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub details: Vec<Detail>,
    pub labels: Vec<LabelRef>,
    /// The newest `met` entry's date, or none.
    pub last_met: Option<String>,
    /// How often the user wants to be in touch with them, and when it is time again ([`in_touch`]).
    pub in_touch: Option<in_touch::InTouch>,
    /// The first page of their timeline, newest first; the rest comes from `list_timeline`.
    pub timeline: timeline::TimelinePage,
    pub sources: Vec<SourceInfo>,
    pub projects: Vec<String>,
    /// Whose record has them as a relation ([`links`]). Only [`get_person`] fills it.
    pub related_to: Vec<links::RelatedTo>,
    /// Where on the clock they are, for the record. Only [`get_person`] fills it, like the pins.
    pub zone_hint: Option<zone_hint::ZoneHint>,
    /// The ids of the details a map of Atlas's own shows (`people.places`), for "Show on map" beside each.
    /// Only [`get_person`] fills it, and nobody in Trash has any.
    pub on_map: Vec<i64>,
    /// This person is the user ([`me`]). Only [`get_person`] fills it.
    pub is_me: bool,
    /// The number of their photo ([`photos::number`]), not the photo. Only [`get_person`] fills it.
    pub photo: Option<String>,
    /// Who was merged into them and can be taken apart again. Only [`get_person`] fills it.
    pub merged: Vec<merge::apart::MergedIn>,
    /// Their own order of the record ([`order`]), or none for the usual one. Only [`get_person`]
    /// fills it.
    pub order: Option<order::PersonOrder>,
}

impl std::fmt::Debug for Person {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Person")
            .field("id", &self.id)
            .field("details", &self.details.len())
            .field("labels", &self.labels.len())
            .field("sources", &self.sources.len())
            .field("projects", &self.projects.len())
            .finish_non_exhaustive()
    }
}

/// One row of the list (spec 2.3 `list_people`).
#[derive(Clone, Serialize)]
pub struct PersonRow {
    pub id: i64,
    #[serde(rename = "uid")]
    pub ident: String,
    pub display_name: String,
    /// The primary email, else the primary phone.
    pub primary: Option<String>,
    /// The first work organisation.
    pub company: Option<String>,
    pub labels: Vec<LabelRef>,
    pub starred: bool,
    pub last_met: Option<String>,
    /// The state of the person's link to each account provider (the first link of each), by
    /// provider word: `{ "google": "linked" }`. A provider the person has no link to is absent, and
    /// a vCard file's card is no link.
    pub link_states: BTreeMap<String, String>,
    pub trashed_at: Option<String>,
    /// `YYYY-MM-DD` or `--MM-DD`: the list's upcoming-birthdays strip reads it without a second
    /// round trip per person.
    #[serde(rename = "birthday")]
    pub born_on: Option<String>,
    /// The 29 February answer, read with the birthday so the strip needs no second trip (E22).
    pub leap_day: Option<LeapDay>,
    /// Where on the clock they are: a zone name or a country and town, never a position.
    pub zone_hint: Option<zone_hint::ZoneHint>,
    /// This person is the user ([`me`]).
    pub is_me: bool,
    /// What they are to the user ([`to_you`]). None for the user's own row.
    pub relations: Vec<String>,
    /// The number of their photo ([`photos::numbers`]), not the photo.
    pub photo: Option<String>,
}

impl std::fmt::Debug for PersonRow {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PersonRow")
            .field("id", &self.id)
            .field("labels", &self.labels.len())
            .finish_non_exhaustive()
    }
}

/// What a save answers: enough for the editor to carry on without a second read.
#[derive(Clone, Serialize)]
pub struct PersonSaved {
    pub id: i64,
    pub display_name: String,
    pub updated_at: String,
}

impl std::fmt::Debug for PersonSaved {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PersonSaved")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

/// Which people a list shows. Everything but `Trash` hides people in Trash.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub enum ListFilter {
    All,
    Starred,
    /// Everyone on the label or on any label below it.
    Label(i64),
    Trash,
    Unlabelled,
    /// Everyone who is any of these to the user ("Family" is several of them), the user aside.
    Relations(Vec<String>),
    /// Everyone linked to the project, by its own name as the project's page has it.
    Project(String),
}

/// How a list is ordered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub enum ListSort {
    First,
    Last,
    RecentlyMet,
}

// --- small shared helpers ------------------------------------------------------------------------------

/// The guard behind every `*_in` function: the caller opened a transaction. A programming error,
/// never a user's.
pub(crate) fn require_transaction(conn: &Connection) -> Result<()> {
    if conn.is_autocommit() {
        return Err(refuse(
            "internal error: this write must run inside a transaction",
        ));
    }
    Ok(())
}

/// Run one of the `*_in` writes in a transaction of its own: the thin wrapper shape every public
/// write without a caller's transaction uses. An error drops the transaction, which rolls back.
fn in_tx<T>(conn: &Connection, body: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let tx = conn.unchecked_transaction()?;
    let out = body(&tx)?;
    tx.commit()?;
    Ok(out)
}

/// 32 random lowercase hex characters: the cross-store identity a person is minted with.
pub(crate) fn new_ident() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| refuse("rng failure"))?;
    Ok(hex::encode(bytes))
}

fn now(conn: &Connection) -> Result<String> {
    crate::ingest::iso_now(conn)
}

fn char_count(s: &str) -> usize {
    s.chars().count()
}

fn check_len(field: &str, s: &str) -> Result<()> {
    let n = char_count(s);
    if n > VALUE_MAX {
        return Err(too_long(field, n, VALUE_MAX, "characters"));
    }
    Ok(())
}

/// Set `updated_at` on each person, strictly forward: a write inside the same millisecond as the
/// last one still produces a new value, so the editor's "changed elsewhere" check can't miss it.
pub(crate) fn touch_people(tx: &Connection, ids: &[i64]) -> Result<()> {
    let stamp = now(tx)?;
    let mut stmt = tx.prepare(
        "UPDATE people SET updated_at = CASE WHEN ?1 > updated_at THEN ?1 \
             ELSE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') END \
          WHERE id = ?2",
    )?;
    for id in ids {
        stmt.execute(params![stamp, id])?;
    }
    Ok(())
}

fn person_exists(conn: &Connection, id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM people WHERE id = ?1)",
        params![id],
        |r| r.get(0),
    )?)
}

/// The email addresses somebody is found by elsewhere in PM, in the form they compare by. None for somebody in
/// Trash, and none for the person's own record: they don't look themselves up.
pub fn addresses_to_find(conn: &Connection, person: i64) -> Result<Vec<String>> {
    if me::me(conn)? == Some(person) {
        return Ok(Vec::new());
    }
    let found = conn
        .prepare(
            "SELECT DISTINCT d.value_key FROM person_details d JOIN people p ON p.id = d.person_id \
              WHERE d.person_id = ?1 AND d.kind = 'email' AND d.value_key <> '' \
                AND p.trashed_at IS NULL",
        )?
        .query_map(params![person], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

/// The ids that exist, deduplicated, in the order given.
fn existing_ids(conn: &Connection, ids: &[i64]) -> Result<Vec<i64>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for &id in ids {
        if seen.insert(id) && person_exists(conn, id)? {
            out.push(id);
        }
    }
    Ok(out)
}

// --- names ----------------------------------------------------------------------------------------------

/// The five name parts of a person, cleaned.
#[derive(Default)]
struct NameParts {
    prefix: String,
    given: String,
    middle: String,
    family: String,
    suffix: String,
}

/// What a person is called when nobody typed a name (spec 2.2): prefix given middle family suffix,
/// else the first nickname, else the first work organisation, else the first email, else the first
/// phone. `details` is `(kind, value)` in display order (position within kind). Empty when there is
/// nothing to go on.
fn compose_display_name(name: &NameParts, details: &[(String, String)]) -> String {
    let full = [
        &name.prefix,
        &name.given,
        &name.middle,
        &name.family,
        &name.suffix,
    ]
    .iter()
    .filter(|s| !s.is_empty())
    .map(|s| s.as_str())
    .collect::<Vec<_>>()
    .join(" ");
    if !full.is_empty() {
        return full;
    }
    for kind in [KIND_NICKNAME, KIND_WORK, KIND_EMAIL, KIND_PHONE] {
        if let Some((_, value)) = details.iter().find(|(k, v)| k == kind && !v.is_empty()) {
            return value.clone();
        }
    }
    String::new()
}

/// Whether `name`, a person's display name, is one of their own email addresses or phone numbers, however
/// each is spaced: what [`compose_display_name`] falls back to for somebody PM knows no name of. A mod isn't
/// told those (`for_mods`), so it isn't told such a name either.
fn named_by_a_way_to_reach_them(conn: &Connection, uid: &str, name: &str) -> Result<bool> {
    let mut stmt = conn.prepare_cached(
        "SELECT d.kind, d.value FROM person_details d JOIN people p ON p.id = d.person_id \
          WHERE p.uid = ?1 AND d.kind IN (?2, ?3)",
    )?;
    let mut rows = stmt.query(params![uid, KIND_EMAIL, KIND_PHONE])?;
    while let Some(row) = rows.next()? {
        let (kind, value): (String, String) = (row.get(0)?, row.get(1)?);
        // A name with letters in it is no number, whatever digits it has.
        if kind == KIND_PHONE && name.chars().any(char::is_alphabetic) && name.trim() != value {
            continue;
        }
        let key = value_key(&kind, &value, None);
        if !key.is_empty() && key == value_key(&kind, name, None) {
            return Ok(true);
        }
    }
    Ok(false)
}

// --- a draft, cleaned and checked -------------------------------------------------------------------------

struct CleanDetail {
    id: Option<i64>,
    kind: String,
    label: String,
    value: String,
    parts: Option<Value>,
    from_date: Option<String>,
    to_date: Option<String>,
    is_current: bool,
    linked: Option<i64>,
}

struct CleanDraft {
    display_name: String,
    name: NameParts,
    born_on: Option<String>,
    leap_day: Option<LeapDay>,
    met_where: String,
    met_on: Option<String>,
    notes: String,
    /// As `people.note_blocks` holds them.
    note_blocks: Option<String>,
    starred: bool,
    details: Vec<CleanDetail>,
}

/// Clean every string inside a `parts` JSON and check its size. Unknown keys are kept verbatim
/// (forward compatibility); only the text inside is cleaned.
fn clean_parts(value: &Value, multiline: bool, depth: usize) -> Result<Value> {
    if depth > 4 {
        return Err(refuse("A detail's extra fields are nested too deeply."));
    }
    Ok(match value {
        Value::String(s) => {
            let cleaned = if multiline {
                clean_multiline(s)
            } else {
                clean_text(s)
            };
            check_len("detail", &cleaned)?;
            Value::String(cleaned)
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|v| clean_parts(v, multiline, depth + 1))
                .collect::<Result<Vec<_>>>()?,
        ),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                out.insert(clean_text(k), clean_parts(v, multiline, depth + 1)?);
            }
            Value::Object(out)
        }
        other => other.clone(),
    })
}

/// The text a country writes for an address's parts (`vcard::address_value`, the one composer).
fn composed_from(parts: &Value) -> Option<String> {
    let text = vcard::address_value(parts.as_object()?);
    (!text.is_empty()).then_some(text)
}

/// `parts` composed under the one composer, from a draft's JSON: strings cleaned, anything that
/// isn't an object refused. Pure: reads nothing, writes nothing (`compose_address`).
pub fn compose_address(parts: &Value) -> Result<String> {
    let cleaned = clean_parts(parts, true, 0)?;
    if !cleaned.is_object() {
        return Err(refuse("An address's parts must be an object."));
    }
    Ok(composed_from(&cleaned).unwrap_or_default())
}

/// A date field: blank means none; otherwise it must be a real date of the shape `normalise` takes.
fn clean_date(
    field: &str,
    raw: &Option<String>,
    normalise: fn(&str) -> Option<String>,
) -> Result<Option<String>> {
    let Some(text) = raw else { return Ok(None) };
    let text = clean_text(text);
    if text.is_empty() {
        return Ok(None);
    }
    normalise(&text)
        .map(Some)
        .ok_or_else(|| refuse(format!("The {field} isn't a real date.")))
}

/// Validate and clean a whole draft before anything is written (spec 2.2: caps are checked before
/// the write). No refusal quotes a value.
fn clean_draft(draft: &PersonDraft) -> Result<CleanDraft> {
    if draft.details.len() > DETAILS_MAX {
        return Err(refuse(format!(
            "A person can hold up to {DETAILS_MAX} details ({} given).",
            draft.details.len()
        )));
    }
    let single = |field: &str, s: &str| -> Result<String> {
        let c = clean_text(s);
        check_len(field, &c)?;
        Ok(c)
    };
    let name = NameParts {
        prefix: single("name prefix", &draft.name_prefix)?,
        given: single("given name", &draft.given_name)?,
        middle: single("middle name", &draft.middle_name)?,
        family: single("family name", &draft.family_name)?,
        suffix: single("name suffix", &draft.name_suffix)?,
    };
    let display_name = single("name", &draft.display_name)?;
    let met_where = single("place you met", &draft.met_where)?;
    let notes = clean_multiline(&draft.notes);
    if notes.len() > NOTES_MAX {
        return Err(too_long("notes", notes.len(), NOTES_MAX, "bytes"));
    }
    let born_on = clean_date("birthday", &draft.born_on, partial_date::normalise_born_on)?;
    // Kept only while it means something (E22): one rule, applied on every write path.
    let leap_day = partial_date::kept_leap_day(born_on.as_deref(), draft.leap_day);
    // No "not in the future" rule: the spec has none, and the device clock and the user's zone can
    // both put a true date ahead of "today", which would then lock every later save of the person.
    let met_on = clean_date("date you met", &draft.met_on, partial_date::normalise_dated)?;

    let mut details = Vec::with_capacity(draft.details.len());
    let mut seen_ids = HashSet::new();
    for d in &draft.details {
        if !DETAIL_KINDS.contains(&d.kind.as_str()) {
            return Err(refuse("A detail has a kind PM doesn't know."));
        }
        if let Some(id) = d.id {
            if !seen_ids.insert(id) {
                return Err(refuse("A detail appears twice in one save."));
            }
        }
        let multiline = d.kind == KIND_ADDRESS;
        let value = if multiline {
            clean_multiline(&d.value)
        } else {
            clean_text(&d.value)
        };
        check_len(&d.kind, &value)?;
        // A blank row (an editor line left empty) holds nothing; it is dropped, not saved.
        if value.is_empty() {
            continue;
        }
        let value = if d.kind == KIND_DATE {
            partial_date::normalise_any(&value)
                .ok_or_else(|| refuse("A date detail isn't a real date."))?
        } else {
            value
        };
        let parts = match &d.parts {
            None | Some(Value::Null) => None,
            Some(v @ Value::Object(_)) => {
                let cleaned = clean_parts(v, multiline, 0)?;
                if cleaned.to_string().len() > PARTS_MAX_BYTES {
                    return Err(too_long(
                        "details' extra fields",
                        cleaned.to_string().len(),
                        PARTS_MAX_BYTES,
                        "bytes",
                    ));
                }
                Some(cleaned)
            }
            Some(_) => return Err(refuse("A detail's extra fields must be an object.")),
        };
        details.push(CleanDetail {
            id: d.id,
            kind: d.kind.clone(),
            // What they are to you is the value alone.
            label: if d.kind == KIND_TO_YOU {
                String::new()
            } else {
                single("label", &d.label)?
            },
            value,
            parts,
            from_date: clean_date("from date", &d.from_date, partial_date::normalise_dated)?,
            to_date: clean_date("to date", &d.to_date, partial_date::normalise_dated)?,
            is_current: d.is_current,
            linked: d.linked,
        });
    }
    Ok(CleanDraft {
        display_name,
        name,
        born_on,
        leap_day,
        met_where,
        met_on,
        note_blocks: note_blocks::stored(&draft.note_blocks, &notes),
        notes,
        starred: draft.starred,
        details,
    })
}

/// `(kind, value)` in display order: details grouped by kind in the order given.
fn ordered_pairs(details: &[CleanDetail]) -> Vec<(String, String)> {
    details
        .iter()
        .map(|d| (d.kind.clone(), d.value.clone()))
        .collect()
}

fn empty_to_none(s: &str) -> Option<&str> {
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

// --- keys -------------------------------------------------------------------------------------------------

/// Recompute a person's `sort_key`, `search_key` and every detail's `value_key` from what is
/// stored. Called inside the transaction of every write that changes a person or their details,
/// and by the merge and the sync's apply path. A no-op for an unknown id.
pub(crate) fn rekey_person(tx: &Connection, person_id: i64) -> Result<()> {
    type NameRow = (String, Option<String>, Option<String>, Option<String>);
    let row: Option<NameRow> = tx
        .query_row(
            "SELECT display_name, given_name, middle_name, family_name FROM people WHERE id = ?1",
            params![person_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((display, given, middle, family)) = row else {
        return Ok(());
    };
    links::settle(tx, person_id)?;
    struct Row {
        id: i64,
        kind: String,
        value: String,
        parts: Option<String>,
        key: String,
    }
    let mut stmt = tx.prepare(
        "SELECT id, kind, value, parts, value_key FROM person_details \
          WHERE person_id = ?1 ORDER BY kind, position, id",
    )?;
    let rows = stmt
        .query_map(params![person_id], |r| {
            Ok(Row {
                id: r.get(0)?,
                kind: r.get(1)?,
                value: r.get(2)?,
                parts: r.get(3)?,
                key: r.get(4)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    for row in &rows {
        let parts: Option<Value> = row
            .parts
            .as_deref()
            .and_then(|t| serde_json::from_str(t).ok());
        let key = value_key(&row.kind, &row.value, parts.as_ref());
        if key != row.key {
            tx.execute(
                "UPDATE person_details SET value_key = ?2 WHERE id = ?1",
                params![row.id, key],
            )?;
        }
    }
    let pairs: Vec<(&str, &str)> = rows
        .iter()
        .map(|r| (r.kind.as_str(), r.value.as_str()))
        .collect();
    let search = fold::search_key(&fold::SearchParts {
        display_name: &display,
        given_name: given.as_deref().unwrap_or(""),
        middle_name: middle.as_deref().unwrap_or(""),
        family_name: family.as_deref().unwrap_or(""),
        details: &pairs,
    });
    tx.execute(
        "UPDATE people SET sort_key = ?2, search_key = ?3 WHERE id = ?1",
        params![person_id, fold::sort_key(&display), search],
    )?;
    Ok(())
}

/// Put the usernames and WhatsApp numbers of link rows into the search keys written before a key held
/// them. Run at every open, since an older build sharing the vault writes keys without them; it reads
/// the link rows once and writes nothing when none is missing. Returns how many people it changed.
pub(crate) fn refresh_link_keys(conn: &Connection) -> Result<usize> {
    let rows: Vec<(i64, String, String)> = conn
        .prepare(
            "SELECT p.id, p.search_key, d.value FROM person_details d \
               JOIN people p ON p.id = d.person_id WHERE d.kind = 'web'",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<std::result::Result<_, _>>()?;
    let missing: BTreeSet<i64> = rows
        .iter()
        .filter(|(_, key, value)| {
            let (words, phones) = key.split_once(fold::KEY_SPLIT).unwrap_or((key, ""));
            social::username(value).is_some_and(|name| !words.contains(&fold_key(&name)))
                || social::number_key(value).is_some_and(|number| !phones.contains(&number))
        })
        .map(|(id, ..)| *id)
        .collect();
    if missing.is_empty() {
        return Ok(0);
    }
    in_tx(conn, |tx| {
        for id in &missing {
            rekey_person(tx, *id)?;
        }
        Ok(missing.len())
    })
}

/// What a display name is composed from: the stored display name, the name parts, and the
/// `(kind, value)` details in display order.
type NameAndDetails = (String, NameParts, Vec<(String, String)>);

/// A person's stored name parts and `(kind, value)` details in display order, for composing the name
/// they would be called by. `None` for an unknown id.
fn stored_name_and_details(conn: &Connection, person_id: i64) -> Result<Option<NameAndDetails>> {
    type Row = (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let row: Option<Row> = conn
        .query_row(
            "SELECT display_name, given_name, middle_name, family_name, name_prefix, name_suffix \
               FROM people WHERE id = ?1",
            params![person_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?;
    let Some((display, given, middle, family, prefix, suffix)) = row else {
        return Ok(None);
    };
    let mut stmt = conn.prepare(
        "SELECT kind, value FROM person_details WHERE person_id = ?1 ORDER BY kind, position, id",
    )?;
    let pairs = stmt
        .query_map(params![person_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<std::result::Result<Vec<(String, String)>, _>>()?;
    Ok(Some((
        display,
        NameParts {
            prefix: prefix.unwrap_or_default(),
            given: given.unwrap_or_default(),
            middle: middle.unwrap_or_default(),
            family: family.unwrap_or_default(),
            suffix: suffix.unwrap_or_default(),
        },
        pairs,
    )))
}

/// Whether a person's display name is still the one their parts compose (it was never typed, spec
/// 2.2). The sync asks before it changes a person's parts, so a name the user typed is left alone
/// and one that follows the parts keeps following them.
pub(crate) fn display_follows_parts(conn: &Connection, person_id: i64) -> Result<bool> {
    Ok(stored_name_and_details(conn, person_id)?
        .is_some_and(|(display, name, pairs)| display == compose_display_name(&name, &pairs)))
}

/// Set a person's display name to the one their parts now compose, when that is not blank. The
/// caller decided it should follow the parts ([`display_follows_parts`], asked before the change).
pub(crate) fn recompose_display_name(tx: &Connection, person_id: i64) -> Result<()> {
    require_transaction(tx)?;
    let Some((_, name, pairs)) = stored_name_and_details(tx, person_id)? else {
        return Ok(());
    };
    let (composed, _) = card::truncate_chars(&compose_display_name(&name, &pairs), VALUE_MAX);
    if !composed.is_empty() {
        tx.execute(
            "UPDATE people SET display_name = ?2 WHERE id = ?1",
            params![person_id, composed],
        )?;
    }
    Ok(())
}

/// Someone PM called `was` may have another name now. With no name parts that is in the display name
/// alone, which no merge compares, so it is noted for their contacts at Google and Apple
/// ([`outbox::add_former_name`]): all but `by`, the link the new name came by. Called once the display
/// name has settled.
pub(crate) fn note_former_name(
    tx: &Connection,
    person_id: i64,
    was: &str,
    by: Option<i64>,
) -> Result<()> {
    let Some((display, n, _)) = stored_name_and_details(tx, person_id)? else {
        return Ok(());
    };
    let parts = [&n.prefix, &n.given, &n.middle, &n.family, &n.suffix];
    if display == was || parts.iter().any(|part| !part.is_empty()) {
        return Ok(());
    }
    outbox::add_former_name(tx, person_id, was, by)
}

// --- create and update ----------------------------------------------------------------------------------

/// A stored detail as an update reads it before the save.
struct OldDetail {
    id: i64,
    kind: String,
    value: String,
    parts: Option<Value>,
    place: Option<String>,
}

/// An address with parts reads as its country writes it. A save that changed an address's parts
/// (or made them) puts the composed text in, so the stored text never depends on the page's.
fn recompose(d: &mut CleanDetail) {
    if d.kind == KIND_ADDRESS {
        if let Some(text) = d.parts.as_ref().and_then(composed_from) {
            d.value = text;
        }
    }
}

fn insert_detail(
    tx: &Connection,
    person_id: i64,
    d: &CleanDetail,
    position: i64,
    stamp: &str,
) -> Result<()> {
    let key = value_key(&d.kind, &d.value, d.parts.as_ref());
    tx.execute(
        "INSERT INTO person_details(person_id, kind, label, value, parts, from_date, to_date, \
                                    is_current, position, value_key, created_at, updated_at, \
                                    linked_person) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12)",
        params![
            person_id,
            d.kind,
            d.label,
            d.value,
            d.parts.as_ref().map(Value::to_string),
            d.from_date,
            d.to_date,
            d.is_current,
            position,
            key,
            stamp,
            d.linked
        ],
    )?;
    Ok(())
}

/// The position of each detail among those of its kind, in the order given.
fn positions(details: &[CleanDetail]) -> Vec<i64> {
    let mut next: HashMap<&str, i64> = HashMap::new();
    details
        .iter()
        .map(|d| {
            let slot = next.entry(d.kind.as_str()).or_insert(0);
            let at = *slot;
            *slot += 1;
            at
        })
        .collect()
}

/// Create a person in the caller's transaction. Returns the new id. Refuses a blank record (no
/// name, email, phone, nickname or company to call them by) and a store already holding
/// [`PEOPLE_MAX`] people.
pub fn create_person_in(tx: &Connection, draft: &PersonDraft) -> Result<i64> {
    require_transaction(tx)?;
    let held: i64 = tx.query_row("SELECT COUNT(*) FROM people", [], |r| r.get(0))?;
    if held >= PEOPLE_MAX {
        return Err(refuse(format!(
            "PM holds up to {PEOPLE_MAX} people. Delete some before adding more."
        )));
    }
    let clean = clean_draft(draft)?;
    if clean.details.iter().any(|d| d.id.is_some()) {
        return Err(refuse("A new person can't reuse another person's details."));
    }
    let mut clean = clean;
    clean.details.iter_mut().for_each(recompose);
    links::check(tx, None, &mut clean.details)?;
    let display = if clean.display_name.is_empty() {
        compose_display_name(&clean.name, &ordered_pairs(&clean.details))
    } else {
        clean.display_name.clone()
    };
    if display.is_empty() {
        return Err(refuse("Give them a name, an email or a phone number."));
    }
    check_len("name", &display)?;
    let stamp = now(tx)?;
    tx.execute(
        "INSERT INTO people(uid, display_name, given_name, middle_name, family_name, name_prefix, \
                            name_suffix, birthday, leap_day, met_where, met_on, notes, starred, \
                            created_at, updated_at, note_blocks) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?15)",
        params![
            new_ident()?,
            display,
            empty_to_none(&clean.name.given),
            empty_to_none(&clean.name.middle),
            empty_to_none(&clean.name.family),
            empty_to_none(&clean.name.prefix),
            empty_to_none(&clean.name.suffix),
            clean.born_on,
            clean.leap_day.map(LeapDay::word),
            clean.met_where,
            clean.met_on,
            clean.notes,
            clean.starred,
            stamp,
            clean.note_blocks
        ],
    )?;
    let id = tx.last_insert_rowid();
    for (d, position) in clean.details.iter().zip(positions(&clean.details)) {
        insert_detail(tx, id, d, position, &stamp)?;
    }
    rekey_person(tx, id)?;
    Ok(id)
}

/// Create a person. Returns the new id.
#[cfg(test)]
pub fn create_person(conn: &Connection, draft: &PersonDraft) -> Result<i64> {
    order::create(conn, draft, None)
}

/// The page edits an address as one text and drops the parts it was read from once that changes. Where
/// the edit is one part's ([`vcard::address_parts_edited`]), the parts stay, with that one changed, or
/// an account that holds them would be left with one line in place of them all.
fn keep_address_parts(old: &OldDetail, d: &mut CleanDetail) {
    if (old.kind.as_str(), d.kind.as_str()) != (KIND_ADDRESS, KIND_ADDRESS) || d.parts.is_some() {
        return;
    }
    if let Some(parts) = old.parts.as_ref().and_then(Value::as_object) {
        d.parts = vcard::address_parts_edited(parts, &old.value, &d.value).map(Value::Object);
    }
}

/// Save a person in the caller's transaction: refuses when `updated_at` is no longer
/// `base_updated_at` (the record moved under the editor), when the person is in Trash, and when a
/// detail's `id` isn't one of theirs. `details` replaces the list: an id keeps its row (and what the
/// sync pairs it by, [`pairs`]), a missing id deletes, no id inserts.
///
/// The display name follows spec 2.2: recomposed from the new parts when the old one was never
/// typed (it equalled the composition of the old parts) and the draft didn't change it; a typed
/// name is left alone.
pub fn update_person_in(
    tx: &Connection,
    id: i64,
    draft: &PersonDraft,
    base_updated_at: &str,
) -> Result<PersonSaved> {
    require_transaction(tx)?;
    type Stored = (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
    );
    let stored: Option<Stored> = tx
        .query_row(
            "SELECT display_name, given_name, middle_name, family_name, name_prefix, name_suffix, \
                    updated_at, trashed_at FROM people WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .optional()?;
    let Some((old_display, og, om, of, op, os, updated_at, trashed_at)) = stored else {
        return Err(no_such_person());
    };
    if updated_at != base_updated_at {
        return Err(refuse(CHANGED_ELSEWHERE));
    }
    if trashed_at.is_some() {
        return Err(refuse("That person is in Trash. Restore them to edit."));
    }
    let mut clean = clean_draft(draft)?;
    links::check(tx, Some(id), &mut clean.details)?;
    // A save that changes a field Google holds marks the person's Google link for sending; one that
    // changes only PM's own fields (where you met) does not.
    let watch = outbox::Watch::begin(tx, &[id])?;

    // The old details, in display order, to learn whether the old name was ever typed, whether an
    // address's parts changed (its text is then composed here) and whether its pin stays.
    let old_rows: Vec<OldDetail> = {
        let mut stmt = tx.prepare(
            "SELECT id, kind, value, parts, place FROM person_details WHERE person_id = ?1 \
              ORDER BY kind, position, id",
        )?;
        let rows = stmt
            .query_map(params![id], |r| {
                let parts: Option<String> = r.get(3)?;
                Ok(OldDetail {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    value: r.get(2)?,
                    parts: parts.and_then(|t| serde_json::from_str(&t).ok()),
                    place: r.get(4)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    let old_details: Vec<(i64, String, String)> = old_rows
        .iter()
        .map(|d| (d.id, d.kind.clone(), d.value.clone()))
        .collect();
    let old_ids: HashSet<i64> = old_details.iter().map(|(i, _, _)| *i).collect();
    // A row's pin after this save, and its text when its parts changed: decided before the display
    // name is composed, which reads the text.
    let mut pins: Vec<Option<String>> = Vec::with_capacity(clean.details.len());
    let stamp = now(tx)?;
    for d in &mut clean.details {
        let old = d.id.and_then(|i| old_rows.iter().find(|o| o.id == i));
        if let Some(old) = old {
            keep_address_parts(old, d);
        }
        let parts_changed = old.is_none_or(|o| {
            place::parts_pairs(o.parts.as_ref(), true) != place::parts_pairs(d.parts.as_ref(), true)
        });
        if parts_changed {
            recompose(d);
        }
        let kept = old.and_then(|o| {
            let same_kind = o.kind == d.kind && (d.kind == KIND_ADDRESS || d.kind == KIND_LOCATION);
            (same_kind && place::survives(&o.value, o.parts.as_ref(), &d.value, d.parts.as_ref()))
                .then(|| o.place.clone())
                .flatten()
        });
        pins.push(kept);
    }
    if clean
        .details
        .iter()
        .filter_map(|d| d.id)
        .any(|i| !old_ids.contains(&i))
    {
        return Err(refuse("A detail doesn't belong to this person."));
    }
    let old_name = NameParts {
        prefix: op.unwrap_or_default(),
        given: og.unwrap_or_default(),
        middle: om.unwrap_or_default(),
        family: of.unwrap_or_default(),
        suffix: os.unwrap_or_default(),
    };
    let old_pairs: Vec<(String, String)> = old_details
        .iter()
        .map(|(_, k, v)| (k.clone(), v.clone()))
        .collect();
    let was_typed = old_display != compose_display_name(&old_name, &old_pairs);
    let new_composed = compose_display_name(&clean.name, &ordered_pairs(&clean.details));
    let display = if clean.display_name.is_empty() {
        new_composed
    } else if !was_typed && clean.display_name == old_display {
        // Never typed, and the editor left it alone: follow the parts.
        new_composed
    } else {
        clean.display_name.clone()
    };
    if display.is_empty() {
        return Err(refuse("Give them a name, an email or a phone number."));
    }
    check_len("name", &display)?;

    tx.execute(
        "UPDATE people SET display_name = ?2, given_name = ?3, middle_name = ?4, family_name = ?5, \
                           name_prefix = ?6, name_suffix = ?7, birthday = ?8, leap_day = ?9, \
                           met_where = ?10, met_on = ?11, notes = ?12, starred = ?13, \
                           note_blocks = ?14 \
          WHERE id = ?1",
        params![
            id,
            display,
            empty_to_none(&clean.name.given),
            empty_to_none(&clean.name.middle),
            empty_to_none(&clean.name.family),
            empty_to_none(&clean.name.prefix),
            empty_to_none(&clean.name.suffix),
            clean.born_on,
            clean.leap_day.map(LeapDay::word),
            clean.met_where,
            clean.met_on,
            clean.notes,
            clean.starred,
            clean.note_blocks
        ],
    )?;

    let kept: HashSet<i64> = clean.details.iter().filter_map(|d| d.id).collect();
    for old in &old_ids {
        if !kept.contains(old) {
            tx.execute("DELETE FROM person_details WHERE id = ?1", params![old])?;
        }
    }
    for ((d, position), pin) in clean
        .details
        .iter()
        .zip(positions(&clean.details))
        .zip(&pins)
    {
        match d.id {
            Some(detail_id) => {
                tx.execute(
                    "UPDATE person_details SET kind = ?2, label = ?3, value = ?4, parts = ?5, \
                            from_date = ?6, to_date = ?7, is_current = ?8, position = ?9, \
                            updated_at = ?10, place = ?12, linked_person = ?13 \
                      WHERE id = ?1 AND person_id = ?11",
                    params![
                        detail_id,
                        d.kind,
                        d.label,
                        d.value,
                        d.parts.as_ref().map(Value::to_string),
                        d.from_date,
                        d.to_date,
                        d.is_current,
                        position,
                        stamp,
                        id,
                        pin,
                        d.linked
                    ],
                )?;
            }
            None => insert_detail(tx, id, d, position, &stamp)?,
        }
    }
    rekey_person(tx, id)?;
    touch_people(tx, &[id])?;
    note_former_name(tx, id, &old_display, None)?;
    watch.finish(tx)?;
    let updated_at: String = tx.query_row(
        "SELECT updated_at FROM people WHERE id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    Ok(PersonSaved {
        id,
        display_name: display,
        updated_at,
    })
}

/// Save a person. See [`update_person_in`].
#[cfg(test)]
pub fn update_person(
    conn: &Connection,
    id: i64,
    draft: &PersonDraft,
    base_updated_at: &str,
) -> Result<PersonSaved> {
    order::update(conn, id, draft, base_updated_at, None)
}

// --- reading one person -----------------------------------------------------------------------------------

fn labels_of(conn: &Connection, id: i64) -> Result<Vec<LabelRef>> {
    let mut stmt = conn.prepare(
        "SELECT l.id, l.name FROM person_labels pl JOIN contact_labels l ON l.id = pl.label_id \
          WHERE pl.person_id = ?1 ORDER BY l.name_key",
    )?;
    let rows = stmt
        .query_map(params![id], |r| {
            Ok(LabelRef {
                id: r.get(0)?,
                name: r.get(1)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// A person with everything: details, labels, last met, sources and projects, and the first page
/// of their timeline. Works for a person in Trash too (the Trash list opens their record).
pub fn get_person(conn: &Connection, id: i64) -> Result<Person> {
    let mut person = get_person_core(conn, id)?;
    person.timeline = timeline::first_page(conn, id)?;
    // The pins, for the record's pin line. This is the only read of the `place` column that builds
    // a person for a screen; the sync's and the export's read (`get_person_core`) never selects it.
    let mut stmt = conn.prepare(
        "SELECT id, place FROM person_details WHERE person_id = ?1 AND place IS NOT NULL",
    )?;
    let pins = stmt
        .query_map(params![id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    for (detail_id, text) in pins {
        if let Some(d) = person.details.iter_mut().find(|d| d.id == detail_id) {
            d.place = place::from_text(Some(&text));
        }
    }
    let (hint, on_map) = zone_hint::for_record(conn, id, &zone_hint::today(conn))?;
    person.zone_hint = hint;
    if person.trashed_at.is_none() {
        person.on_map = on_map;
    }
    person.is_me = me::me(conn)? == Some(id);
    person.related_to = links::related_to(conn, id)?;
    person.photo = photos::number(conn, id)?;
    person.merged = merge::apart::of(conn, id)?;
    person.order = order::of(conn, &person.ident)?;
    Ok(person)
}

/// [`get_person`] without the timeline page (it comes back empty). The export and import loops
/// read a whole address book through this: a page of notes per person would be loaded and dropped.
pub(crate) fn get_person_core(conn: &Connection, id: i64) -> Result<Person> {
    type Row = (
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
        String,
        bool,
        Option<String>,
        Option<String>,
        String,
        String,
    );
    let row: Option<Row> = conn
        .query_row(
            "SELECT uid, display_name, given_name, middle_name, family_name, name_prefix, \
                    name_suffix, birthday, leap_day, met_where, met_on, notes, starred, \
                    merged_uids, trashed_at, created_at, updated_at FROM people WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                    r.get(13)?,
                    r.get(14)?,
                    r.get(15)?,
                    r.get(16)?,
                ))
            },
        )
        .optional()?;
    let Some((
        ident,
        display_name,
        given,
        middle,
        family,
        prefix,
        suffix,
        born_on,
        leap,
        met_where,
        met_on,
        notes,
        starred,
        merged,
        trashed_at,
        created_at,
        updated_at,
    )) = row
    else {
        return Err(no_such_person());
    };
    let mut stmt = conn.prepare(
        "SELECT d.id, d.kind, d.label, d.value, d.parts, d.from_date, d.to_date, d.is_current, \
                d.position, p.id, p.trashed_at IS NOT NULL \
           FROM person_details d LEFT JOIN people p ON p.id = d.linked_person \
          WHERE d.person_id = ?1 ORDER BY d.kind, d.position, d.id",
    )?;
    let details = stmt
        .query_map(params![id], |r| {
            let parts: Option<String> = r.get(4)?;
            Ok(Detail {
                id: r.get(0)?,
                kind: r.get(1)?,
                label: r.get(2)?,
                value: r.get(3)?,
                parts: parts.and_then(|t| serde_json::from_str(&t).ok()),
                from_date: r.get(5)?,
                to_date: r.get(6)?,
                is_current: r.get(7)?,
                position: r.get(8)?,
                linked: r
                    .get::<_, Option<i64>>(9)?
                    .map(|id| r.get(10).map(|in_trash| links::Linked { id, in_trash }))
                    .transpose()?,
                place: None,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    let mut stmt = conn.prepare(
        "SELECT project_name FROM person_projects WHERE person_id = ?1 ORDER BY project_name",
    )?;
    let projects = stmt
        .query_map(params![id], |r| r.get(0))?
        .collect::<std::result::Result<Vec<String>, _>>()?;
    drop(stmt);
    Ok(Person {
        id,
        ident,
        display_name,
        given_name: given.unwrap_or_default(),
        middle_name: middle.unwrap_or_default(),
        family_name: family.unwrap_or_default(),
        name_prefix: prefix.unwrap_or_default(),
        name_suffix: suffix.unwrap_or_default(),
        born_on,
        leap_day: leap.as_deref().and_then(LeapDay::from_word),
        met_where,
        met_on,
        note_blocks: note_blocks::of(conn, id)?,
        notes,
        starred,
        folded_idents: sources::parse_ident_list(merged.as_deref()),
        trashed_at,
        created_at,
        updated_at,
        details,
        labels: labels_of(conn, id)?,
        last_met: timeline::last_met(conn, id)?,
        in_touch: in_touch::of(conn, id, &in_touch::Mail::default())?,
        timeline: timeline::TimelinePage {
            entries: Vec::new(),
            next: None,
        },
        sources: sources::sources_of(conn, id)?,
        projects,
        related_to: Vec::new(),
        zone_hint: None,
        on_map: Vec::new(),
        is_me: false,
        photo: None,
        merged: Vec::new(),
        order: None,
    })
}

// --- lists and search ---------------------------------------------------------------------------------

/// The digit key of a query (or one word of it) that asks for a phone number: only digits and phone
/// punctuation, at least three digits in all. A shorter one ("12") matches names and emails only,
/// so it can't flood the list with every number that happens to hold it.
fn phone_shaped(text: &str) -> Option<String> {
    if !text
        .chars()
        .all(|c| fold::ascii_digit(c).is_some() || matches!(c, '+' | '-' | '(' | ')' | '.' | ' '))
    {
        return None;
    }
    let key = fold::digits_key(text);
    if key.chars().filter(char::is_ascii_digit).count() >= 3 {
        Some(key)
    } else {
        None
    }
}

/// Digits a phone query must keep once its leading zeros are off for [`trunkless`] to try them:
/// fewer would turn up numbers that only share a short run.
const TRUNKLESS_DIGITS_MIN: usize = 6;

/// A phone query's digits without the zeros it starts with: the trunk prefix of a number typed the
/// national way ("020 7946 0000" is "2079460000"), which a number saved in international form
/// ("+44 20 7946 0000", keyed "+442079460000") doesn't hold. None when the query doesn't start with
/// a zero or too few digits would be left. It covers every country whose trunk prefix is 0, and a
/// number dialled from abroad with "00"; Russia's 8 isn't one of them.
fn trunkless(digits: &str) -> Option<String> {
    let rest = digits.trim_start_matches('0');
    (rest.len() < digits.len() && rest.len() >= TRUNKLESS_DIGITS_MIN).then(|| rest.to_string())
}

/// The match of a phone query's digits against the phone half, and its trunkless form beside it,
/// with their parameters pushed in order.
fn phone_match(phones: &str, digits: String, params: &mut Vec<SqlValue>) -> String {
    let trunk_off = trunkless(&digits);
    params.push(SqlValue::Text(digits));
    match trunk_off {
        Some(rest) => {
            params.push(SqlValue::Text(rest));
            format!("instr({phones}, ?) > 0 OR instr({phones}, ?) > 0")
        }
        None => format!("instr({phones}, ?) > 0"),
    }
}

/// The SQL that ANDs the query's folded words over `people.search_key` (aliased `p`), with its
/// parameters pushed in order. Empty when the query holds no word.
fn search_clause(query: &str, params: &mut Vec<SqlValue>) -> String {
    const TEXT: &str = "substr(p.search_key, 1, instr(p.search_key || char(31), char(31)) - 1)";
    const PHONES: &str = "substr(p.search_key, instr(p.search_key || char(31), char(31)) + 1)";
    let folded = fold_key(query);
    let words: Vec<&str> = folded
        .split(' ')
        .filter(|w| !w.is_empty())
        .take(SEARCH_WORDS_MAX)
        .collect();
    let mut clauses = Vec::new();
    for word in &words {
        params.push(SqlValue::Text(word.to_string()));
        match phone_shaped(word) {
            Some(digits) => {
                let phone = phone_match(PHONES, digits, params);
                clauses.push(format!("(instr({TEXT}, ?) > 0 OR {phone})"));
            }
            None => clauses.push(format!("instr({TEXT}, ?) > 0")),
        }
    }
    let joined = clauses.join(" AND ");
    // A number typed with spaces ("+44 20 7946 0123") has words too short to be phone words on
    // their own, so the query is also judged as a whole: its digits, run together, may match a
    // phone. The per-word match stays as the other branch, so a name and a number still combine.
    if words.len() > 1 {
        if let Some(digits) = phone_shaped(&words.join(" ")) {
            let phone = phone_match(PHONES, digits, params);
            return format!("(({joined}) OR {phone})");
        }
    }
    joined
}

fn query_rows(
    conn: &Connection,
    filter: ListFilter,
    query: Option<&str>,
    sort: ListSort,
    limit: Option<usize>,
) -> Result<Vec<PersonRow>> {
    let mut values: Vec<SqlValue> = Vec::new();
    let mut wheres: Vec<String> = Vec::new();
    match filter {
        ListFilter::All => wheres.push("p.trashed_at IS NULL".into()),
        ListFilter::Starred => wheres.push("p.trashed_at IS NULL AND p.starred = 1".into()),
        ListFilter::Label(label_id) => {
            wheres.push(format!(
                "p.trashed_at IS NULL AND EXISTS (SELECT 1 FROM person_labels pl \
                  WHERE pl.person_id = p.id AND pl.label_id IN {})",
                labels::WITHIN
            ));
            values.push(SqlValue::Integer(label_id));
        }
        ListFilter::Unlabelled => wheres.push(
            "p.trashed_at IS NULL AND NOT EXISTS \
             (SELECT 1 FROM person_labels pl WHERE pl.person_id = p.id)"
                .into(),
        ),
        ListFilter::Trash => wheres.push("p.trashed_at IS NOT NULL".into()),
        ListFilter::Relations(words) => {
            wheres.push(format!(
                "p.trashed_at IS NULL AND EXISTS (SELECT 1 FROM person_details d \
                  WHERE d.person_id = p.id AND d.kind = '{KIND_TO_YOU}' \
                    AND d.value_key IN (SELECT value FROM json_each(?))) AND p.id IS NOT ?"
            ));
            let keys: Vec<String> = words.iter().map(|w| fold_key(w)).collect();
            values.push(SqlValue::Text(Value::from(keys).to_string()));
            values.push(me::me(conn)?.map_or(SqlValue::Null, SqlValue::Integer));
        }
        ListFilter::Project(name) => {
            wheres.push(
                "p.trashed_at IS NULL AND EXISTS (SELECT 1 FROM person_projects pp \
                  WHERE pp.person_id = p.id AND pp.project_name = ?)"
                    .into(),
            );
            values.push(SqlValue::Text(name));
        }
    }
    if let Some(q) = query {
        let clause = search_clause(q, &mut values);
        if !clause.is_empty() {
            wheres.push(clause);
        }
    }
    let order = match sort {
        ListSort::RecentlyMet => "lm.last_met IS NULL, lm.last_met DESC, p.sort_key, p.id",
        // `Last` is ordered below, in Rust, by family name; this is its tiebreak.
        ListSort::First | ListSort::Last => "p.sort_key, p.id",
    };
    let first_of = |kind: &str| {
        format!(
            "(SELECT d.value FROM person_details d WHERE d.person_id = p.id AND d.kind = '{kind}' \
               ORDER BY d.position, d.id LIMIT 1)"
        )
    };
    let sql = format!(
        "SELECT p.id, p.uid, p.display_name, p.starred, p.trashed_at, p.family_name, p.sort_key, \
                {email}, {phone}, {company}, lm.last_met, \
                p.birthday, p.leap_day \
           FROM people p \
           LEFT JOIN (SELECT ip.person_id AS pid, MAX(i.on_date) AS last_met \
                        FROM interaction_people ip JOIN interactions i ON i.id = ip.interaction_id \
                       WHERE i.kind = 'met' GROUP BY ip.person_id) lm ON lm.pid = p.id \
          WHERE {wheres} ORDER BY {order}{limit}",
        email = first_of(KIND_EMAIL),
        phone = first_of(KIND_PHONE),
        company = first_of(KIND_WORK),
        wheres = wheres.join(" AND "),
        limit = match (sort, limit) {
            // `Last` re-sorts after the read, so it can only be cut after.
            (ListSort::Last, _) | (_, None) => String::new(),
            (_, Some(n)) => format!(" LIMIT {n}"),
        },
    );
    struct Raw {
        row: PersonRow,
        family_key: String,
    }
    let mut stmt = conn.prepare(&sql)?;
    let mut raws = stmt
        .query_map(params_from_iter(values.iter()), |r| {
            let family: Option<String> = r.get(5)?;
            let sort_key: String = r.get(6)?;
            let email: Option<String> = r.get(7)?;
            let phone: Option<String> = r.get(8)?;
            Ok(Raw {
                family_key: match family.as_deref().map(fold_key) {
                    Some(k) if !k.is_empty() => k,
                    _ => sort_key,
                },
                row: PersonRow {
                    id: r.get(0)?,
                    ident: r.get(1)?,
                    display_name: r.get(2)?,
                    primary: email.or(phone),
                    company: r.get(9)?,
                    labels: Vec::new(),
                    starred: r.get(3)?,
                    last_met: r.get(10)?,
                    link_states: BTreeMap::new(),
                    trashed_at: r.get(4)?,
                    born_on: r.get(11)?,
                    leap_day: r
                        .get::<_, Option<String>>(12)?
                        .as_deref()
                        .and_then(LeapDay::from_word),
                    zone_hint: None,
                    is_me: false,
                    relations: Vec::new(),
                    photo: None,
                },
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(stmt);
    if sort == ListSort::Last {
        // The one sort that folds at read time: the v63 schema stores only `sort_key` (the folded
        // display name), no folded family name. A change to `fold_key` therefore also changes this
        // order until the next write of each person; a stored family key is a schema change.
        // Stable: people with the same family name keep their first-name order.
        raws.sort_by(|a, b| a.family_key.cmp(&b.family_key));
        if let Some(n) = limit {
            raws.truncate(n);
        }
    }
    let mut by_person: HashMap<i64, Vec<LabelRef>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT pl.person_id, l.id, l.name FROM person_labels pl \
           JOIN contact_labels l ON l.id = pl.label_id ORDER BY l.name_key",
    )?;
    let pairs = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            LabelRef {
                id: r.get(1)?,
                name: r.get(2)?,
            },
        ))
    })?;
    for pair in pairs {
        let (person, label) = pair?;
        by_person.entry(person).or_default().push(label);
    }
    drop(stmt);
    // Each person's first link per provider, oldest row first, as the list's one-state-per-provider.
    let mut links: HashMap<i64, BTreeMap<String, String>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT person_id, provider, state FROM person_sources \
          WHERE person_id IS NOT NULL AND provider <> ?1 ORDER BY id",
    )?;
    let rows = stmt.query_map(params![PROVIDER_VCARD], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        let (person, provider, state) = row?;
        links
            .entry(person)
            .or_default()
            .entry(provider)
            .or_insert(state);
    }
    drop(stmt);
    let ids: Vec<i64> = raws.iter().map(|raw| raw.row.id).collect();
    let mut hints = zone_hint::hints(conn, &ids, &zone_hint::today(conn))?;
    let you = me::me(conn)?;
    let mut relations = to_you::by_person(conn)?;
    let mut photos = photos::numbers(conn)?;
    Ok(raws
        .into_iter()
        .map(|mut raw| {
            raw.row.relations = relations.remove(&raw.row.id).unwrap_or_default();
            raw.row.labels = by_person.remove(&raw.row.id).unwrap_or_default();
            raw.row.photo = photos.remove(&raw.row.id);
            raw.row.link_states = links.remove(&raw.row.id).unwrap_or_default();
            raw.row.zone_hint = hints.remove(&raw.row.id);
            raw.row.is_me = you == Some(raw.row.id);
            raw.row
        })
        .collect())
}

/// The list the People tab shows: one filter, an optional search, one sort. People in Trash appear
/// under `Trash` and nowhere else. `last_met` comes from one grouped subquery over the timeline.
pub fn list_people(
    conn: &Connection,
    filter: ListFilter,
    query: Option<&str>,
    sort: ListSort,
) -> Result<Vec<PersonRow>> {
    query_rows(conn, filter, query, sort, None)
}

/// Somebody by their name, with what tells them from another of that name: their work, else their address.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Named {
    pub id: i64,
    pub name: String,
    pub hint: Option<String>,
}

/// Those of `ids` that are there, in this order.
pub fn named(conn: &Connection, ids: &[i64]) -> Result<Vec<Named>> {
    let sql = format!(
        "SELECT p.id, p.display_name, \
                (SELECT d.value FROM person_details d WHERE d.person_id = p.id \
                    AND d.kind IN ('{KIND_WORK}', '{KIND_EMAIL}', '{KIND_PHONE}') \
                  ORDER BY d.kind = '{KIND_WORK}' DESC, d.kind = '{KIND_EMAIL}' DESC, d.position, d.id \
                  LIMIT 1) \
           FROM people p WHERE p.id = ?1"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut found = Vec::new();
    for id in ids {
        found.extend(
            stmt.query_row([id], |r| {
                Ok(Named {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    hint: r.get(2)?,
                })
            })
            .optional()?,
        );
    }
    Ok(found)
}

/// Find people for Ctrl K and the pickers: the folded words of `query` ANDed over names, nicknames,
/// emails and companies; a word of three or more digits also matches phone numbers. Never returns
/// a person in Trash. A blank query returns the first `limit` people alphabetically.
pub fn search_people(conn: &Connection, query: &str, limit: usize) -> Result<Vec<PersonRow>> {
    query_rows(
        conn,
        ListFilter::All,
        Some(query),
        ListSort::First,
        Some(limit.clamp(1, 200)),
    )
}

// --- star ---------------------------------------------------------------------------------------------------

/// Star or unstar people. Returns how many changed.
pub fn star_people(conn: &Connection, ids: &[i64], starred: bool) -> Result<usize> {
    in_tx(conn, |tx| star_people_in(tx, ids, starred))
}

/// [`star_people`] in the caller's transaction.
pub fn star_people_in(tx: &Connection, ids: &[i64], starred: bool) -> Result<usize> {
    require_transaction(tx)?;
    let mut changed = Vec::new();
    for id in existing_ids(tx, ids)? {
        let n = tx.execute(
            "UPDATE people SET starred = ?2 WHERE id = ?1 AND starred <> ?2",
            params![id, starred],
        )?;
        if n > 0 {
            changed.push(id);
        }
    }
    touch_people(tx, &changed)?;
    outbox::mark_dirty(tx, &changed)?;
    Ok(changed.len())
}

// --- labels ---------------------------------------------------------------------------------------------------

fn clean_label_name(name: &str) -> Result<String> {
    let cleaned = clean_text(name);
    if cleaned.is_empty() {
        return Err(refuse("A label needs a name."));
    }
    check_len("label name", &cleaned)?;
    Ok(cleaned)
}

/// Every label with where it sits and how many people (outside Trash) are in it, by name.
pub fn list_labels(conn: &Connection) -> Result<Vec<Label>> {
    let mut places = labels::places(conn)?;
    let mut stmt = conn.prepare(
        "WITH RECURSIVE within(top, id) AS (SELECT id, id FROM contact_labels UNION \
                SELECT w.top, l.id FROM contact_labels l JOIN within w ON l.parent_id = w.id), \
              held AS (SELECT w.top, COUNT(DISTINCT p.id) AS people, \
                              COUNT(DISTINCT CASE WHEN w.id = w.top THEN p.id END) AS own \
                         FROM within w JOIN person_labels pl ON pl.label_id = w.id \
                         JOIN people p ON p.id = pl.person_id AND p.trashed_at IS NULL \
                        GROUP BY w.top) \
         SELECT l.id, l.uid, l.name, COALESCE(h.people, 0), COALESCE(h.own, 0) \
           FROM contact_labels l LEFT JOIN held h ON h.top = l.id ORDER BY l.name_key",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Label {
                id: r.get(0)?,
                ident: r.get(1)?,
                name: r.get(2)?,
                people: r.get(3)?,
                own: r.get(4)?,
                short: String::new(),
                parent_id: None,
                inherit: true,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|mut label| {
            if let Some(place) = places.remove(&label.id) {
                label.short = place.short;
                label.parent_id = place.parent;
                label.inherit = place.inherit;
            }
            label
        })
        .collect())
}

/// Make a label by the name typed for it: "Friends/Hiking" goes under "Friends", if there is one. Names are
/// unique by their folded form (Google rejects two groups with one name), so "Family" and "family" are one
/// label: this refuses the second. (The page may name a parent too, so only the tests call this.)
#[cfg(test)]
pub fn create_label(conn: &Connection, name: &str) -> Result<i64> {
    create_label_under(conn, name, None)
}

/// Make a label under the label `parent`, by a short name of its own; with none, by the name typed, which may
/// itself put it under one ([`labels::create_in`]).
pub fn create_label_under(conn: &Connection, name: &str, parent: Option<i64>) -> Result<i64> {
    in_tx(conn, |tx| labels::create_in(tx, name, parent, true))
}

/// Make a label by a name nobody typed just now (a file's, or a provider's a user takes), in the caller's
/// transaction. Under another as one typed is, where the name is exactly that.
pub fn create_label_in(tx: &Connection, name: &str) -> Result<i64> {
    labels::create_in(tx, name, None, false)
}

/// [`ensure_label_in`] in a transaction of its own. The app always has one open already (an
/// import's), so only the tests call this.
#[cfg(test)]
pub fn ensure_label(conn: &Connection, name: &str) -> Result<i64> {
    in_tx(conn, |tx| ensure_label_in(tx, name))
}

/// The label a name means, made if it doesn't exist yet (a typed new label), in the caller's
/// transaction (an import's labels).
pub fn ensure_label_in(tx: &Connection, name: &str) -> Result<i64> {
    require_transaction(tx)?;
    let key = fold_key(&clean_label_name(name)?);
    let existing: Option<i64> = tx
        .query_row(
            "SELECT id FROM contact_labels WHERE name_key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()?;
    match existing {
        Some(id) => Ok(id),
        None => create_label_in(tx, name),
    }
}

/// Rename a label, and with it every label below it (`labels`). Refuses a name another label already holds;
/// changing only the case of its own name is fine. The people who carry it change too (their label name is
/// part of the record), so their `updated_at` moves like any other label write.
pub fn rename_label(conn: &Connection, label_id: i64, name: &str) -> Result<()> {
    in_tx(conn, |tx| labels::rename_in(tx, label_id, name))
}

/// Everyone who carries a label (in Trash or not).
fn carriers_of(tx: &Connection, label_id: i64) -> Result<Vec<i64>> {
    let mut stmt = tx.prepare("SELECT person_id FROM person_labels WHERE label_id = ?1")?;
    let rows = stmt
        .query_map(params![label_id], |r| r.get(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// [`delete_label_in`] in a transaction of its own. The app's delete can be undone
/// (`contacts_sync::label_undo`) and has one open already, so only the tests call this.
#[cfg(test)]
pub fn delete_label(conn: &Connection, label_id: i64) -> Result<usize> {
    in_tx(conn, |tx| Ok(delete_label_in(tx, label_id)?.people))
}

/// What a deleted label left behind.
pub(crate) struct LabelGone {
    /// How many people carried it.
    #[allow(dead_code)] // the app says it before the delete; the tests ask
    pub(crate) people: usize,
    pub(crate) sublabels: Vec<labels::Sublabel>,
}

/// Delete a label. Never deletes a person: the people who carried it just lose it. Nor a label below it: its
/// sublabels go up to where it was.
pub(crate) fn delete_label_in(tx: &Connection, label_id: i64) -> Result<LabelGone> {
    require_transaction(tx)?;
    let orphans = labels::orphans_of(tx, label_id)?;
    let carriers = carriers_of(tx, label_id)?;
    let key: Option<String> = tx
        .query_row(
            "SELECT name_key FROM contact_labels WHERE id = ?1",
            params![label_id],
            |r| r.get(0),
        )
        .optional()?;
    // Before the row goes: its links to Google's groups go with it, and the group is owed a delete.
    outbox::queue_label_delete(tx, label_id)?;
    tx.execute(
        "DELETE FROM contact_labels WHERE id = ?1",
        params![label_id],
    )?;
    // The agreed copy of each contact's lists names labels, so this one goes from it too.
    if let Some(key) = key {
        crate::contacts_sync::groups::forget_agreed(tx, None, &[key].into())?;
    }
    touch_people(tx, &carriers)?;
    Ok(LabelGone {
        people: carriers.len(),
        sublabels: orphans.settle(tx)?,
    })
}

fn label_exists(conn: &Connection, label_id: i64) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM contact_labels WHERE id = ?1)",
        params![label_id],
        |r| r.get(0),
    )?)
}

/// Put a label on people, and with it the labels it is under, as far up as they ask for it
/// ([`labels::inherited`]). A person who already carries it is skipped; one with no room for all of them
/// ([`LABELS_PER_PERSON_MAX`]) refuses the whole call (nothing is written). Returns how many people gained
/// the label.
pub fn label_people(conn: &Connection, ids: &[i64], label_id: i64) -> Result<usize> {
    in_tx(conn, |tx| label_people_in(tx, ids, label_id))
}

/// [`label_people`] in the caller's transaction.
pub fn label_people_in(tx: &Connection, ids: &[i64], label_id: i64) -> Result<usize> {
    Ok(label_people_saying(tx, ids, label_id)?[0].people.len())
}

/// [`label_people_in`], saying who gained which label: the label itself first, then those it is under.
pub(crate) fn label_people_saying(
    tx: &Connection,
    ids: &[i64],
    label_id: i64,
) -> Result<Vec<labels::Gained>> {
    require_transaction(tx)?;
    let added = put_on_label(tx, ids, label_id)?;
    let mut gained = vec![labels::Gained {
        label_id,
        people: added.clone(),
    }];
    for label_id in labels::inherited(tx, label_id)? {
        let people = put_on_label(tx, &added, label_id)?;
        gained.push(labels::Gained { label_id, people });
    }
    touch_people(tx, &added)?;
    outbox::mark_dirty(tx, &added)?;
    Ok(gained)
}

/// Put one label on people. Returns those who gained it, for the caller to mark.
fn put_on_label(tx: &Connection, ids: &[i64], label_id: i64) -> Result<Vec<i64>> {
    if !label_exists(tx, label_id)? {
        return Err(refuse("That label isn't in PM any more."));
    }
    let mut added = Vec::new();
    for id in existing_ids(tx, ids)? {
        let has: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM person_labels WHERE person_id = ?1 AND label_id = ?2)",
            params![id, label_id],
            |r| r.get(0),
        )?;
        if has {
            continue;
        }
        let held: i64 = tx.query_row(
            "SELECT COUNT(*) FROM person_labels WHERE person_id = ?1",
            params![id],
            |r| r.get(0),
        )?;
        if held >= LABELS_PER_PERSON_MAX as i64 {
            return Err(refuse(format!(
                "A person can carry up to {LABELS_PER_PERSON_MAX} labels."
            )));
        }
        tx.execute(
            "INSERT INTO person_labels(person_id, label_id) VALUES (?1, ?2)",
            params![id, label_id],
        )?;
        added.push(id);
    }
    Ok(added)
}

/// Take a label off people, and only that one: the labels it is under, and those below it, stay. Returns how
/// many carried it.
pub fn unlabel_people(conn: &Connection, ids: &[i64], label_id: i64) -> Result<usize> {
    in_tx(conn, |tx| unlabel_people_in(tx, ids, label_id))
}

/// [`unlabel_people`] in the caller's transaction.
pub fn unlabel_people_in(tx: &Connection, ids: &[i64], label_id: i64) -> Result<usize> {
    require_transaction(tx)?;
    let mut removed = Vec::new();
    for id in existing_ids(tx, ids)? {
        let n = tx.execute(
            "DELETE FROM person_labels WHERE person_id = ?1 AND label_id = ?2",
            params![id, label_id],
        )?;
        if n > 0 {
            removed.push(id);
        }
    }
    touch_people(tx, &removed)?;
    outbox::mark_dirty(tx, &removed)?;
    Ok(removed.len())
}

// --- project links --------------------------------------------------------------------------------------------

/// Link a person to a project by the name typed. The name is first resolved to the project it
/// means (`tasks::canonical_project`: "atlas" finds "Atlas"), and a project that doesn't exist yet
/// gets its row (`projects::ensure_named`), so the foreign key holds and a case variant never makes
/// a second project. Returns the canonical name that was stored.
pub fn link_person_project(conn: &Connection, id: i64, typed: &str) -> Result<String> {
    in_tx(conn, |tx| link_person_project_in(tx, id, typed))
}

/// [`link_person_project`] in the caller's transaction.
pub fn link_person_project_in(tx: &Connection, id: i64, typed: &str) -> Result<String> {
    require_transaction(tx)?;
    let typed = clean_text(typed);
    if typed.is_empty() {
        return Err(refuse("Name the project to link."));
    }
    check_len("project name", &typed)?;
    if !person_exists(tx, id)? {
        return Err(no_such_person());
    }
    let canonical = crate::tasks::canonical_project(tx, &typed)?;
    crate::projects::ensure_named(tx, &canonical)?;
    let n = tx.execute(
        "INSERT OR IGNORE INTO person_projects(person_id, project_name, created_at) \
         VALUES (?1, ?2, ?3)",
        params![id, canonical, now(tx)?],
    )?;
    if n > 0 {
        touch_people(tx, &[id])?;
    }
    Ok(canonical)
}

/// Unlink a person from a project, by the name the record shows. A link that isn't there is not an
/// error. The project itself is untouched.
pub fn unlink_person_project(conn: &Connection, id: i64, project: &str) -> Result<()> {
    in_tx(conn, |tx| unlink_person_project_in(tx, id, project))
}

/// [`unlink_person_project`] in the caller's transaction.
pub fn unlink_person_project_in(tx: &Connection, id: i64, project: &str) -> Result<()> {
    require_transaction(tx)?;
    if !person_exists(tx, id)? {
        return Err(no_such_person());
    }
    let n = tx.execute(
        "DELETE FROM person_projects WHERE person_id = ?1 AND project_name = ?2",
        params![id, project],
    )?;
    if n > 0 {
        touch_people(tx, &[id])?;
    }
    Ok(())
}

// --- Trash, purge --------------------------------------------------------------------------------------------

/// Move people to Trash. `google_delete` names Google sources (by `person_sources.id`) whose
/// contact the user also asked to delete at Google (P2's tick): each linked source with a Google
/// id becomes `pending_delete`. It is empty unless the user ticked it for an account PM is sending
/// for; the command checks the sending state before this is called. A source that doesn't belong to
/// one of these people is refused (nothing is written). A person already in Trash keeps the date
/// they went in, so trashing twice never extends the 30 days. Returns how many people moved.
pub fn trash_people(conn: &Connection, ids: &[i64], google_delete: &[i64]) -> Result<usize> {
    in_tx(conn, |tx| trash_people_in(tx, ids, google_delete))
}

/// [`trash_people`] in the caller's transaction.
pub fn trash_people_in(tx: &Connection, ids: &[i64], google_delete: &[i64]) -> Result<usize> {
    require_transaction(tx)?;
    let people = existing_ids(tx, ids)?;
    let stamp = now(tx)?;
    let mut moved = Vec::new();
    for &id in &people {
        let n = tx.execute(
            "UPDATE people SET trashed_at = ?2 WHERE id = ?1 AND trashed_at IS NULL",
            params![id, stamp],
        )?;
        if n > 0 {
            moved.push(id);
        }
    }
    for &source_id in google_delete {
        let row: Option<(Option<i64>, String, String, bool)> = tx
            .query_row(
                "SELECT person_id, provider, state, external_id IS NOT NULL \
                   FROM person_sources WHERE id = ?1",
                params![source_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((owner, provider, state, has_external)) = row else {
            return Err(refuse("That link isn't in PM any more."));
        };
        if !owner.is_some_and(|o| people.contains(&o)) {
            return Err(refuse("That link doesn't belong to these people."));
        }
        // Nothing to delete at Google for a link that never reached it (or is already handled).
        // (A vCard file's card has no account to delete at: only an account provider's link counts.)
        if provider != PROVIDER_VCARD && state == STATE_LINKED && has_external {
            tx.execute(
                "UPDATE person_sources SET state = ?2 WHERE id = ?1",
                params![source_id, STATE_PENDING_DELETE],
            )?;
        }
    }
    touch_people(tx, &moved)?;
    Ok(moved.len())
}

/// Bring people back from Trash. A `pending_delete` source that hasn't been sent goes back to
/// `linked` (the delete is cancelled); a delete Google already confirmed left a tombstone, which
/// stays, so the person returns with no Google link. Returns how many people came back.
pub fn restore_people(conn: &Connection, ids: &[i64]) -> Result<usize> {
    in_tx(conn, |tx| restore_people_in(tx, ids))
}

/// [`restore_people`] in the caller's transaction (an import that brings someone back from Trash).
pub fn restore_people_in(tx: &Connection, ids: &[i64]) -> Result<usize> {
    require_transaction(tx)?;
    let mut back = Vec::new();
    for id in existing_ids(tx, ids)? {
        let n = tx.execute(
            "UPDATE people SET trashed_at = NULL WHERE id = ?1 AND trashed_at IS NOT NULL",
            params![id],
        )?;
        if n > 0 {
            back.push(id);
            let waiting: Vec<i64> = {
                let mut stmt = tx
                    .prepare("SELECT id FROM person_sources WHERE person_id = ?1 AND state = ?2")?;
                let rows = stmt
                    .query_map(params![id, STATE_PENDING_DELETE], |r| r.get(0))?
                    .collect::<std::result::Result<_, _>>()?;
                rows
            };
            for source_id in waiting {
                deletes::call_off(tx, source_id)?;
            }
        }
    }
    touch_people(tx, &back)?;
    Ok(back.len())
}

/// Delete people for good, in the caller's transaction (spec 2.2, steps 1 to 5):
///
/// 1. collect the interactions they took part in (through a temp table, not one huge `IN`), since
///    the cascade in step 3 removes those links;
/// 2. [`sources::retire`]: file sources go, Google sources become tombstones of ids;
/// 3. delete the people (the FK nulls `person_id` on the tombstones and cascades details, labels,
///    project links and `interaction_people`);
/// 4. delete, of the interactions from step 1, only those left with nobody;
/// 5. delete the "not the same person" pairs naming a removed uid, and its order of the record.
///
/// Returns how many people were deleted. Unknown ids are skipped.
pub fn delete_people_in(tx: &Connection, ids: &[i64]) -> Result<usize> {
    require_transaction(tx)?;
    tx.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS people_doomed(id INTEGER PRIMARY KEY); \
         CREATE TEMP TABLE IF NOT EXISTS people_doomed_ix(id INTEGER PRIMARY KEY); \
         DELETE FROM people_doomed; DELETE FROM people_doomed_ix;",
    )?;
    {
        let mut stmt =
            tx.prepare("INSERT OR IGNORE INTO people_doomed SELECT id FROM people WHERE id = ?1")?;
        for id in ids {
            stmt.execute(params![id])?;
        }
    }
    // Step 1.
    tx.execute(
        "INSERT OR IGNORE INTO people_doomed_ix \
         SELECT DISTINCT interaction_id FROM interaction_people \
          WHERE person_id IN (SELECT id FROM people_doomed)",
        [],
    )?;
    let doomed: Vec<i64> = {
        let mut stmt = tx.prepare("SELECT id FROM people_doomed")?;
        let rows = stmt
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    let mut idents: Vec<String> = Vec::new();
    for id in &doomed {
        if let Some(all) = sources::idents_of(tx, *id)? {
            idents.extend(all);
        }
    }
    for id in &doomed {
        me::forget(tx, *id)?;
    }
    // Step 2.
    sources::retire(tx, &doomed)?;
    // Step 3.
    let removed = tx.execute(
        "DELETE FROM people WHERE id IN (SELECT id FROM people_doomed)",
        [],
    )?;
    // Step 4.
    tx.execute(
        "DELETE FROM interactions WHERE id IN (SELECT id FROM people_doomed_ix) \
           AND NOT EXISTS (SELECT 1 FROM interaction_people ip WHERE ip.interaction_id = interactions.id)",
        [],
    )?;
    // Step 5.
    {
        let mut stmt =
            tx.prepare("DELETE FROM person_distinct_pairs WHERE low_uid = ?1 OR high_uid = ?1")?;
        for ident in &idents {
            stmt.execute(params![ident])?;
        }
    }
    // Their own order of the record, and that of anyone merged into them.
    for ident in &idents {
        order::forget(tx, ident)?;
    }
    tx.execute_batch("DELETE FROM people_doomed; DELETE FROM people_doomed_ix;")?;
    Ok(removed)
}

/// Delete people for good ("Delete now" in Trash), in one transaction. See [`delete_people_in`].
///
/// Only people already in Trash are deleted: this is irreversible and the command takes ids from
/// the webview, so a stale selection can never destroy a live record. A live or unknown id is
/// skipped, and the count is of people actually deleted. (A merge removes its losers through
/// [`delete_people_in`], which has no such limit.)
pub fn delete_people_now(conn: &Connection, ids: &[i64]) -> Result<usize> {
    in_tx(conn, |tx| {
        let mut trashed = Vec::new();
        for id in existing_ids(tx, ids)? {
            let in_trash: bool = tx.query_row(
                "SELECT trashed_at IS NOT NULL FROM people WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )?;
            if in_trash {
                trashed.push(id);
            }
        }
        delete_people_in(tx, &trashed)
    })
}

/// Purge everyone who went into Trash more than [`TRASH_DAYS`] days before `now` (an ISO UTC
/// instant), in one transaction. Returns how many were removed.
pub fn purge_expired(conn: &Connection, now: &str) -> Result<usize> {
    let tx = conn.unchecked_transaction()?;
    let expired: Vec<i64> = {
        let mut stmt = tx.prepare(
            "SELECT id FROM people WHERE trashed_at IS NOT NULL \
               AND trashed_at < strftime('%Y-%m-%dT%H:%M:%fZ', ?1, ?2)",
        )?;
        let rows = stmt
            .query_map(params![now, format!("-{TRASH_DAYS} days")], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    if expired.is_empty() {
        return Ok(0);
    }
    let n = delete_people_in(&tx, &expired)?;
    tx.commit()?;
    Ok(n)
}

/// The purge a store runs when it opens: [`purge_expired`] as of the store's own clock, and the merges that
/// can't be taken apart any more.
pub fn purge_on_open(conn: &Connection) -> Result<usize> {
    let at = now(conn)?;
    in_tx(conn, |tx| merge::apart::purge(tx, &at))?;
    purge_expired(conn, &at)
}
