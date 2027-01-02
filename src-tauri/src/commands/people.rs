// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! People (Contacts, PR A): thin commands over `crate::people`, the one owner of the tables.
//!
//! Every command checks its window first (a read may come from the main window or the pop-out
//! Calendar, whose meeting card looks people up; everything else is the main window's), holds the
//! DB guard only for the work, drops it, and then announces the change once through
//! [`people::announce_changed`], so every open view re-reads. Nothing here calls a model, takes
//! `state.conn()` twice, or names a contact value: errors come from `people` as fixed words. No
//! command starts with `set_` (the Settings "Saved" tick). Not model-path code (E13): no model
//! path may name this module.
//!
//! The tiers: a read, the guest field's lookup (`people_guest_matches`), and the meeting card's
//! three commands (`owed_meetings`, `event_guests`, `answer_meeting`),
//! may come from the main window or the pop-out Calendar, where an event's "Log who you met" opens
//! the same card and its guest field offers People; everything else is the main window's. A table in the tests pins every command's
//! tier.
//!
//! `compose_address` is the main window's too: pure (no network, no person read).

use std::time::Instant;

use serde_json::Value;
use tauri::{AppHandle, Manager, State};

use crate::blocking::spawn_blocking_result;
use crate::calendar::Attendee;
use crate::contacts_sync::label_undo;
use crate::error::{Error, Result};
use crate::identity::{self, What};
use crate::people::dupes::DupesReport;
use crate::people::export::{ExportDone, ExportScope, TableRow};
use crate::people::import::{ImportOptions, ImportPreview, ImportResult};
use crate::people::in_touch::{Every, Mail};
use crate::people::meet::{EventGuests, MeetingAnswer, MeetingAnswered, OwedMeeting, PersonRef};
use crate::people::merge::{MergeChoices, MergeDone, MergePreview};
use crate::people::order::PersonOrder;
use crate::people::timeline::{InteractionDraft, TimelineCursor, TimelinePage};
use crate::people::{
    self, Label, ListFilter, ListSort, Person, PersonDraft, PersonRow, PersonSaved,
};
use crate::AppState;

use super::shared::{require_people_main_window, require_people_window};

// --- reading (main window or the pop-out Calendar) --------------------------------------------------------

/// The People list: one filter, an optional search, one sort. People in Trash show only under
/// `Trash`.
#[tauri::command]
pub fn list_people(
    window: tauri::Window,
    state: State<'_, AppState>,
    filter: ListFilter,
    query: Option<String>,
    sort: ListSort,
) -> Result<Vec<PersonRow>> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    people::list_people(&conn, filter, query.as_deref(), sort)
}

/// One person with everything (also one in Trash, so the Trash list can open them).
#[tauri::command]
pub fn get_person(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<Person> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let mut person = people::get_person(&conn, id)?;
    if person.in_touch.is_some() {
        let mail = mail_with(&window, &app, &conn, Some(id))?;
        person.in_touch = people::in_touch::of(&conn, id, &mail)?;
    }
    Ok(person)
}

/// The photos of these people for a list, small, each as an address the page can show. Who has none is left
/// out; at most [`people::photos::LIST_MAX`] are answered, in the order they were asked for.
#[tauri::command]
pub async fn people_photos(
    window: tauri::Window,
    app: AppHandle,
    ids: Vec<i64>,
) -> Result<Vec<(i64, String)>> {
    require_people_window(&window)?;
    spawn_blocking_result("photos of people", move || {
        let state = app.state::<AppState>();
        let conn = state.conn()?;
        let mut out = Vec::new();
        for id in ids.into_iter().take(people::photos::LIST_MAX) {
            if let Some(photo) = people::photos::small(&conn, id)? {
                out.push((id, as_address(&photo)));
            }
        }
        Ok(out)
    })
    .await
}

/// One person's photo for their page, or none.
#[tauri::command]
pub fn person_photo(
    window: tauri::Window,
    state: State<'_, AppState>,
    id: i64,
) -> Result<Option<String>> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let photo = people::photos::large(&conn, id)?;
    Ok(photo.map(|photo| as_address(&photo)))
}

fn as_address(jpeg: &[u8]) -> String {
    use base64::Engine;
    let letters = base64::engine::general_purpose::STANDARD.encode(jpeg);
    format!("data:image/jpeg;base64,{letters}")
}

/// When there was last a mail with those the user keeps in touch with (I-47): the day and nothing else of any
/// mail, in PM's main window and for the vault's owner alone, as every read of mail. Anybody else gets none.
fn mail_with(
    window: &tauri::Window,
    app: &AppHandle,
    conn: &rusqlite::Connection,
    of: Option<i64>,
) -> Result<Mail> {
    if super::mail::require_own_mail(window, app).is_err() {
        return Ok(Mail::default());
    }
    Mail::look(conn, of, |addresses| {
        crate::mail::store::last_with(conn, addresses, None)
    })
}

/// Find people for Ctrl K and the pickers. Never returns anyone in Trash.
#[tauri::command]
pub fn search_people(
    window: tauri::Window,
    state: State<'_, AppState>,
    query: String,
    limit: usize,
) -> Result<Vec<PersonRow>> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    people::search_people(&conn, &query, limit)
}

/// The addresses of the people whose name, nickname, former name, email or company holds what the
/// guest field has typed (#1224), one row per address, primary first. Never anyone in Trash, never
/// anyone with no email. Reads only: picking one adds the address to the invite and writes nothing.
#[tauri::command]
pub fn people_guest_matches(
    window: tauri::Window,
    state: State<'_, AppState>,
    query: String,
    limit: usize,
) -> Result<Vec<people::guest_matches::GuestMatch>> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    people::guest_matches::guest_matches(&conn, &query, limit)
}

// --- writing out an address (main window) ---------------------------------------------------------------------

/// The text an address's parts make, the way its country writes it (the one composer, so the page
/// never composes). Reads and writes nothing.
#[tauri::command]
pub fn compose_address(window: tauri::Window, parts: Value) -> Result<String> {
    require_people_main_window(&window)?;
    people::compose_address(&parts)
}

// --- people (main window) ---------------------------------------------------------------------------------------

/// Add a person, with the order of their record if one was set. Returns their id.
#[tauri::command]
pub fn create_person(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    draft: PersonDraft,
    order: Option<PersonOrder>,
) -> Result<i64> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let id = people::order::create(&conn, &draft, order.as_ref())?;
    drop(conn);
    people::announce_changed(&app);
    Ok(id)
}

/// Save the whole record. Refuses with "changed elsewhere" when `base_updated_at` is no longer the
/// record's `updated_at` (the editor was opened on an older copy). `order` is the record's order
/// when the editor changed it; absent leaves it as it is.
#[tauri::command]
pub fn update_person(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    draft: PersonDraft,
    base_updated_at: String,
    order: Option<PersonOrder>,
) -> Result<PersonSaved> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let saved = people::order::update(&conn, id, &draft, &base_updated_at, order.as_ref())?;
    drop(conn);
    people::announce_changed(&app);
    Ok(saved)
}

/// Move people to Trash. `google_delete` names the Google sources the user also asked to delete
/// at Google (offered only for an account that is sending). Returns how many moved. Async, since
/// the sending check reads the keychain, which a sync command would do on the main thread.
#[tauri::command]
pub async fn trash_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    google_delete: Vec<i64>,
) -> Result<usize> {
    require_people_main_window(&window)?;
    // A delete at Google is offered only where PM is sending (the keychain is asked before the
    // guard is taken).
    if !google_delete.is_empty() {
        super::contacts_google::require_sending_for_sources(&state, &google_delete)?;
    }
    let conn = state.conn()?;
    let moved = people::trash_people(&conn, &ids, &google_delete)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(moved)
}

/// Bring people back from Trash. Returns how many came back.
#[tauri::command]
pub fn restore_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let restored = people::restore_people(&conn, &ids)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(restored)
}

/// Delete people for good. Only people already in Trash are deleted. Returns how many were.
#[tauri::command]
pub fn delete_people_now(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let deleted = people::delete_people_now(&conn, &ids)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(deleted)
}

/// Star or unstar people. Returns how many changed.
#[tauri::command]
pub fn star_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    starred: bool,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let changed = people::star_people(&conn, &ids, starred)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(changed)
}

// --- keeping in touch (main window) ------------------------------------------------------------------------------

/// Who it is time to be in touch with, the longest overdue first (#1689). Worked out now: nothing is stored
/// about it and nothing fires.
#[tauri::command]
pub fn people_to_reach(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<people::in_touch::ReachOut>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let mail = mail_with(&window, &app, &conn, None)?;
    people::in_touch::reach_out(&conn, &mail)
}

/// Say how often to be in touch with people (`P6W`), or (absent) that it doesn't matter. Returns how many
/// changed.
#[tauri::command]
pub fn keep_in_touch(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    every: Option<Every>,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let changed = people::in_touch::keep(&conn, &ids, every)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(changed)
}

/// Not now: ask about this person again after `wait` (`P1W`). Returns the day.
#[tauri::command]
pub fn put_off_reaching(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    wait: Every,
) -> Result<String> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let until = people::in_touch::put_off(&conn, id, wait)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(until)
}

// --- "This is me" (main window) ----------------------------------------------------------------------------------

/// Whether to offer the "This is me" line, and who its picker starts on.
#[tauri::command]
pub fn people_me_prompt(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<people::me::MePrompt> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::me::prompt(&conn)
}

/// Say which person is the user, or (`None`) that nobody is.
#[tauri::command]
pub fn choose_people_me(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: Option<i64>,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::me::set_me(&conn, id)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

#[tauri::command]
pub fn dismiss_people_me_prompt(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::me::dismiss_prompt(&conn)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

// --- relation to you (main window) -------------------------------------------------------------------------------

/// The relations to you in use, a list per person outside Trash who has any.
#[tauri::command]
pub fn list_relations(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Vec<Vec<String>>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::to_you::in_use(&conn)
}

/// Give people a relation to you, or take it off them. Returns how many changed.
#[tauri::command]
pub fn relate_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    relation: String,
    on: bool,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let changed = people::to_you::set(&conn, &ids, &relation, on)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(changed)
}

// --- labels (main window) ----------------------------------------------------------------------------------------

/// Every label, the one it is under, and how many people (outside Trash) are in it.
#[tauri::command]
pub fn list_labels(window: tauri::Window, state: State<'_, AppState>) -> Result<Vec<Label>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::list_labels(&conn)
}

/// Add a label, under `parent_id` if there is one, by its own name. With none, a name like "Friends/Hiking" puts
/// it under "Friends", if that is a label. Returns its id.
#[tauri::command]
pub fn create_label(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    parent_id: Option<i64>,
) -> Result<i64> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let id = people::create_label_under(&conn, &name, parent_id)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(id)
}

/// What renaming, moving or deleting a label would do to the others: how many labels are renamed with it, and
/// how many lists on which accounts. The keychain first, the guard after, as for a merge's preview.
#[tauri::command]
pub async fn preview_label_change(
    window: tauri::Window,
    state: State<'_, AppState>,
    label_id: i64,
    change: people::labels::Change,
) -> Result<people::labels::Preview> {
    require_people_main_window(&window)?;
    let sending = super::contacts_google::sending_accounts(&state)?;
    let conn = state.conn()?;
    people::labels::preview(&conn, label_id, &change, &sending)
}

/// Put a label under another, or at the top (no `parent_id`). It and the labels below it are renamed.
#[tauri::command]
pub fn move_label(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    label_id: i64,
    parent_id: Option<i64>,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::labels::move_label(&conn, label_id, parent_id)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

/// Whether people added to a label under this one get this one too. Adds nobody by itself.
#[tauri::command]
pub fn label_inherits(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    label_id: i64,
    on: bool,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::labels::set_inherit(&conn, label_id, on)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

/// How many people are on a label below this one and not on it: what [`add_people_below_label`] would add.
#[tauri::command]
pub fn count_people_below_label(
    window: tauri::Window,
    state: State<'_, AppState>,
    label_id: i64,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::labels::count_below(&conn, label_id)
}

/// Put everyone who is on a label below this one on it too. Returns who was put on which label, so that can be
/// undone.
#[tauri::command]
pub fn add_people_below_label(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    label_id: i64,
) -> Result<Vec<people::labels::Gained>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let added = people::labels::add_from_below(&conn, label_id)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(added)
}

/// Rename a label, and the labels below it with it. One under another is given its own name, not its parent's.
#[tauri::command]
pub fn rename_label(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    label_id: i64,
    name: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::rename_label(&conn, label_id, &name)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

/// Delete a label. Nobody is deleted with it, nor any label under it: those go up to where it was. Returns the token [`undo_delete_label`] takes; none if the
/// label had gone already.
#[tauri::command]
pub fn delete_label(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    label_id: i64,
) -> Result<Option<String>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let tx = conn.unchecked_transaction()?;
    let deleted = label_undo::delete(&tx, label_id)?;
    tx.commit()?;
    // Held under the guard, so the epoch is the store the label was deleted from. A shelf that can't be
    // used leaves the label deleted, with no Undo.
    let token = deleted.and_then(|label| {
        let mut shelf = state.label_undo.lock().ok()?;
        shelf.put(state.store_epoch(), label).ok()
    });
    drop(conn);
    people::announce_changed(&app);
    Ok(token)
}

/// Put a label just deleted back, on the people who had it, and call off what its deletion owes each
/// account while that hasn't gone out.
#[tauri::command]
pub fn undo_delete_label(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let label = state
        .label_undo
        .lock()
        .map_err(|_| Error::Other("That label can't be put back any more.".into()))?
        .take(&token, state.store_epoch())?;
    let tx = conn.unchecked_transaction()?;
    label_undo::undo(&tx, &label)?;
    tx.commit()?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

/// Put a label on people, with those it is under that ask for them. Returns how many gained it.
#[tauri::command]
pub fn label_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    label_id: i64,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let added = people::label_people(&conn, &ids, label_id)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(added)
}

/// Take a label off people. Returns how many carried it.
#[tauri::command]
pub fn unlabel_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    ids: Vec<i64>,
    label_id: i64,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let removed = people::unlabel_people(&conn, &ids, label_id)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(removed)
}

// --- project links (main window) ---------------------------------------------------------------------------------

/// Link a person to a project by the name the user typed. Resolves to the project's own spelling.
#[tauri::command]
pub fn link_person_project(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    project: String,
) -> Result<String> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let name = people::link_person_project(&conn, id, &project)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(name)
}

/// Unlink a person from a project.
#[tauri::command]
pub fn unlink_person_project(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    project: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::unlink_person_project(&conn, id, &project)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

// --- duplicates and merging (main window) -----------------------------------------------------------------------

/// The finder's snapshot: possible duplicates, grouped by what differs. The rows are read under the
/// DB guard, which is dropped before anything is compared (a big address book never holds the one
/// connection while it thinks).
#[tauri::command]
pub async fn people_duplicates_snapshot(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<DupesReport> {
    require_people_main_window(&window)?;
    // Which accounts are sending is the keychain's say, asked before the guard is taken: the
    // "Nothing differs" preview counts the Google contacts a merge of the group would update (I-16).
    let sending = super::contacts_google::sending_accounts(&state)?;
    let input = {
        let conn = state.conn()?;
        people::dupes::load_sending(&conn, &sending)?
    };
    Ok(people::dupes::scan(&input))
}

/// What merging `from` into `into` would move, and which single-value fields differ.
#[tauri::command]
pub async fn merge_people_preview(
    window: tauri::Window,
    state: State<'_, AppState>,
    into: i64,
    from: i64,
) -> Result<MergePreview> {
    require_people_main_window(&window)?;
    // The keychain first, the guard after: the dialog says how many Google contacts the merge
    // would update (I-16).
    let sending = super::contacts_google::sending_accounts(&state)?;
    let conn = state.conn()?;
    people::merge::preview(&conn, into, from, &sending)
}

/// Merge `from` into `into`. `choices` answers each single-value field that differs; the value not
/// chosen is dropped. The answer carries the Undo token for 30 seconds.
#[tauri::command]
pub fn merge_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    into: i64,
    from: i64,
    choices: MergeChoices,
) -> Result<MergeDone> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let (mut done, step) = people::merge::merge_people(&conn, into, from, &choices)?;
    done.undo = people::shelve(&state.people_undo, state.store_epoch(), vec![step]);
    drop(conn);
    people::announce_changed(&app);
    Ok(done)
}

/// Merge every listed pair that loses nothing (each is judged again here). One Undo for all.
#[tauri::command]
pub fn merge_identical_pairs(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    pairs: Vec<(i64, i64)>,
) -> Result<MergeDone> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let (mut done, steps) = people::merge::merge_identical_pairs(&conn, &pairs)?;
    done.undo = people::shelve(&state.people_undo, state.store_epoch(), steps);
    drop(conn);
    people::announce_changed(&app);
    Ok(done)
}

/// Take a merge back, if its Undo is still good. Returns how many people came back.
#[tauri::command]
pub fn undo_merge_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let steps = people::unshelve(
        &state.people_undo,
        &token,
        state.store_epoch(),
        Instant::now(),
    )?;
    // A refusal (`Error::Other`) is final: the merge can't be undone any more. Anything else (a busy
    // or failing database) wrote nothing, so the offer goes back on the shelf for a retry.
    let back = match people::merge::undo_steps(&conn, &steps) {
        Ok(n) => n,
        Err(e) => {
            if !matches!(e, crate::error::Error::Other(_)) {
                people::reshelve(&state.people_undo, token, state.store_epoch(), steps);
            }
            return Err(e);
        }
    };
    drop(conn);
    people::announce_changed(&app);
    Ok(back)
}

/// Take a merge apart: whoever was merged into `person` is there again. Returns their id.
#[tauri::command]
pub fn separate_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    person: i64,
    merge: i64,
) -> Result<i64> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let back = people::merge::apart::separate(&conn, person, merge)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(back)
}

/// Say two people are not the same: the finder never offers the pair again.
#[tauri::command]
pub fn mark_people_distinct(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    a: i64,
    b: i64,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::dupes::mark_distinct(&conn, a, b)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

/// Offer the hidden pairs again. Returns how many were hidden.
#[tauri::command]
pub fn restore_people_distinct(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let shown = people::dupes::restore_distinct(&conn)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(shown)
}

// --- vCard import and export (main window) ---------------------------------------------------------------------

/// The longest a file's name is shown (it is the user's own text, but a hostile name is still text).
const FILE_NAME_CHARS: usize = 120;

/// Pick a `.vcf` file and read what is in it, writing nothing (spec 5.2). The backend opens the
/// picker, so the path never round-trips through the webview. The file is read with a cap and
/// parsed off the DB guard; the parse is then held in memory for ten minutes under the returned
/// `preview_id`, and a new preview replaces it. A cancelled picker answers `None`.
#[tauri::command]
pub async fn pick_vcard_and_preview(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<ImportPreview>> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    let app2 = app.clone();
    // Deliberately NOT `blocking::spawn_blocking_result`: the picker returns an `Option`, not a
    // `Result` (the `set_proton_cli_path` shape).
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title(crate::app_language::say("Choose a contacts file"))
            .add_filter("vCard", &["vcf", "vcard"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| Error::Other("The file dialog didn't open.".into()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| Error::Other("PM couldn't read the chosen file's place.".into()))?;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .map(|n| people::card::truncate_chars(&people::fold::clean_text(&n), FILE_NAME_CHARS).0)
        .unwrap_or_default();
    // Parse, then count against the store, both off the async worker: counting is a few lookups
    // per card. The epoch is read under the guard, so a store that changes afterwards makes the
    // hold stale (a refusal), never wrong.
    let app2 = app.clone();
    let (parsed, counts, epoch) = spawn_blocking_result("contacts file", move || {
        let bytes = people::import::read_capped(&path)?;
        let parsed = people::import::read(&bytes);
        let state = app2.state::<AppState>();
        let conn = state.conn()?;
        let epoch = state.store_epoch();
        let counts = people::import::preview_counts(&conn, &parsed.cards)?;
        Ok((parsed, counts, epoch))
    })
    .await?;
    let mut preview = ImportPreview::of(String::new(), file_name, &parsed, counts);
    let held = state
        .people_import
        .lock()
        .map_err(|_| Error::Other("PM couldn't hold that file.".into()))?
        .put(epoch, parsed.cards, Instant::now())?;
    preview.preview_id = held;
    Ok(Some(preview))
}

/// Import the file read by the last preview, as one transaction, then tell every view once. A
/// preview that was replaced, is over ten minutes old or was read under another store refuses in
/// plain words and writes nothing.
#[tauri::command]
pub async fn commit_vcard_import(
    window: tauri::Window,
    app: AppHandle,
    preview_id: String,
    options: ImportOptions,
) -> Result<ImportResult> {
    require_people_main_window(&window)?;
    // A big file is thousands of writes and a duplicate scan: off the main thread, which would
    // otherwise freeze the window for it.
    let app2 = app.clone();
    let done = spawn_blocking_result("contacts import", move || {
        let state = app2.state::<AppState>();
        // The Google Contacts sync leaves the store to the import while it commits.
        let _importing = state.contacts_sync.importing();
        let conn = state.conn()?;
        let mut done = people::import::commit_held(
            &conn,
            &state.people_import,
            state.store_epoch(),
            &preview_id,
            &options,
            Instant::now(),
        )?;
        // The review count is a courtesy: the import is already written, so a failure to read for
        // it must not turn a finished import into an error (or skip telling the views).
        let dupes = people::dupes::load(&conn).ok();
        drop(conn);
        let paired = dupes.as_ref().map(people::import::paired_split);
        done.review = paired
            .as_ref()
            .map_or(0, |(all, _)| people::import::review_in(all, &done.touched));
        (done.google_ids, done.google_review) = people::import::google_candidates(
            paired.as_ref().map(|(_, strong)| strong),
            &done.created,
        );
        Ok(done)
    })
    .await?;
    people::announce_changed(&app);
    Ok(done)
}

/// Forget a preview whose dialog closed without importing, so the file's contacts don't sit in
/// memory for the rest of the ten minutes. Nothing is written or announced; an id that is gone,
/// replaced or already imported is simply nothing to forget.
#[tauri::command]
pub fn discard_vcard_preview(
    window: tauri::Window,
    state: State<'_, AppState>,
    preview_id: String,
) -> Result<()> {
    require_people_main_window(&window)?;
    people::import::discard_held(&state.people_import, &preview_id);
    Ok(())
}

/// Write people as a vCard 3.0 file, with their photos if `photos`, and with `timeline` their timeline as a spreadsheet beside it
/// (spec 5.3). The backend opens the save dialog (rule L-5: decrypted data is never written to a
/// path the webview names). People in Trash are never written. A cancelled dialog answers `None`.
#[tauri::command]
pub async fn export_people(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    scope: ExportScope,
    timeline: bool,
    photos: bool,
) -> Result<Option<ExportDone>> {
    use tauri_plugin_dialog::DialogExt;
    require_people_main_window(&window)?;
    identity::confirm(&app, What::Export).await?;
    let exported = {
        let conn = state.conn()?;
        people::export::build(&conn, &scope, timeline, photos)?
    };
    let app2 = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app2.dialog()
            .file()
            .set_title(crate::app_language::say("Export people"))
            .set_file_name("people.vcf")
            .add_filter("vCard", &["vcf"])
            .blocking_save_file()
    })
    .await
    .map_err(|_| Error::Other("The file dialog didn't open.".into()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let dest = picked
        .into_path()
        .map_err(|_| Error::Other("PM couldn't read the chosen file's place.".into()))?;
    let done = spawn_blocking_result("contacts export", move || {
        people::export::write(&dest, &exported)
    })
    .await?;
    Ok(Some(done))
}

/// The rows for "Copy as table": these people, in this order, for the page to put on the
/// clipboard. The user's own copy of their own address book, like the export: nothing is written,
/// sent or logged. Async, so reading thousands of people doesn't hold the window.
#[tauri::command]
pub async fn people_table_rows(
    window: tauri::Window,
    state: State<'_, AppState>,
    ids: Vec<i64>,
) -> Result<Vec<TableRow>> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::export::table_rows(&conn, &ids)
}

// --- the timeline (main window) ------------------------------------------------------------------------------

/// One page of a person's timeline, newest first. `before` is the previous page's `next`.
#[tauri::command]
pub fn list_timeline(
    window: tauri::Window,
    state: State<'_, AppState>,
    person_id: i64,
    before: Option<TimelineCursor>,
    limit: Option<usize>,
) -> Result<TimelinePage> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::timeline::list_timeline(
        &conn,
        person_id,
        before.as_ref(),
        limit.unwrap_or(people::timeline::PAGE),
    )
}

/// Log a meeting, call, message or note naming one or more people. Never changes the people's own
/// records, so an open editor still saves. Returns the entry's id.
#[tauri::command]
pub fn add_interaction(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    draft: InteractionDraft,
) -> Result<i64> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    let id = people::timeline::add_interaction(&conn, &draft)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(id)
}

/// Save an edit over an entry: its kind, date, time, note and people (its meeting link stays).
#[tauri::command]
pub fn update_interaction(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    draft: InteractionDraft,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::timeline::update_interaction(&conn, id, &draft)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

/// Delete an entry, for everyone it names.
#[tauri::command]
pub fn delete_interaction(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> Result<()> {
    require_people_main_window(&window)?;
    let conn = state.conn()?;
    people::timeline::delete_interaction(&conn, id)?;
    drop(conn);
    people::announce_changed(&app);
    Ok(())
}

// --- "who did you meet?" (main window or the pop-out Calendar) -----------------------------------------------

/// The meetings owed an answer now, newest first (spec 6.2): recent, with other human guests,
/// and not yet answered.
#[tauri::command]
pub fn owed_meetings(
    window: tauri::Window,
    state: State<'_, AppState>,
) -> Result<Vec<OwedMeeting>> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    people::meet::owed_meetings(&conn)
}

/// An event's guests sorted for the meeting card (the people PM knows, and those it doesn't): what
/// "Log who you met" opens on a past event that is not on the owed list. The guests are the ones the
/// calendar already showed the caller; nothing is stored or announced.
#[tauri::command]
pub fn event_guests(
    window: tauri::Window,
    state: State<'_, AppState>,
    guests: Vec<Attendee>,
) -> Result<EventGuests> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    people::meet::event_guests(&conn, &guests)
}

/// Answer one meeting in a single step: log who was there (guests PM doesn't know become people,
/// anyone ticked from Trash comes back), skip it, or skip its whole series. Answering again
/// replaces an earlier skip. `event_ical` is empty for an event with no iCal id, which can only be
/// logged. `title` defaults to the mirrored event's.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn answer_meeting(
    window: tauri::Window,
    app: AppHandle,
    state: State<'_, AppState>,
    event_ical: String,
    start: String,
    people: Vec<PersonRef>,
    answer: MeetingAnswer,
    note: Option<String>,
    title: Option<String>,
) -> Result<MeetingAnswered> {
    require_people_window(&window)?;
    let conn = state.conn()?;
    let done = people::meet::answer_meeting(
        &conn,
        &event_ical,
        &start,
        &people,
        answer,
        note.as_deref(),
        title.as_deref(),
    )?;
    drop(conn);
    people::announce_changed(&app);
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Which window a command may be called from.
    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    enum Tier {
        /// The main window or the pop-out Calendar: `require_people_window`.
        Read,
        /// The main window only: `require_people_main_window`.
        Main,
    }

    /// Every people command and its tier (spec 2.3). Later slices add their commands here; the
    /// test below fails on a command in the file that is missing from this table, and on a table
    /// row whose command is not in the file.
    const TIERS: &[(&str, Tier)] = &[
        ("list_people", Tier::Read),
        ("get_person", Tier::Read),
        ("people_photos", Tier::Read),
        ("person_photo", Tier::Read),
        ("search_people", Tier::Read),
        ("people_guest_matches", Tier::Read),
        ("compose_address", Tier::Main),
        ("create_person", Tier::Main),
        ("update_person", Tier::Main),
        ("trash_people", Tier::Main),
        ("restore_people", Tier::Main),
        ("delete_people_now", Tier::Main),
        ("star_people", Tier::Main),
        ("people_to_reach", Tier::Main),
        ("keep_in_touch", Tier::Main),
        ("put_off_reaching", Tier::Main),
        ("people_me_prompt", Tier::Main),
        ("choose_people_me", Tier::Main),
        ("dismiss_people_me_prompt", Tier::Main),
        ("list_relations", Tier::Main),
        ("relate_people", Tier::Main),
        ("list_labels", Tier::Main),
        ("create_label", Tier::Main),
        ("preview_label_change", Tier::Main),
        ("move_label", Tier::Main),
        ("label_inherits", Tier::Main),
        ("count_people_below_label", Tier::Main),
        ("add_people_below_label", Tier::Main),
        ("rename_label", Tier::Main),
        ("delete_label", Tier::Main),
        ("undo_delete_label", Tier::Main),
        ("label_people", Tier::Main),
        ("unlabel_people", Tier::Main),
        ("link_person_project", Tier::Main),
        ("unlink_person_project", Tier::Main),
        ("people_duplicates_snapshot", Tier::Main),
        ("merge_people_preview", Tier::Main),
        ("merge_people", Tier::Main),
        ("merge_identical_pairs", Tier::Main),
        ("undo_merge_people", Tier::Main),
        ("separate_people", Tier::Main),
        ("mark_people_distinct", Tier::Main),
        ("restore_people_distinct", Tier::Main),
        ("pick_vcard_and_preview", Tier::Main),
        ("commit_vcard_import", Tier::Main),
        ("discard_vcard_preview", Tier::Main),
        ("export_people", Tier::Main),
        ("people_table_rows", Tier::Main),
        ("list_timeline", Tier::Main),
        ("add_interaction", Tier::Main),
        ("update_interaction", Tier::Main),
        ("delete_interaction", Tier::Main),
        ("owed_meetings", Tier::Read),
        ("event_guests", Tier::Read),
        ("answer_meeting", Tier::Read),
    ];

    /// Commands the pop-out Calendar may call that also write: the meeting card answers from there.
    const READ_TIER_WRITES: &[&str] = &["answer_meeting"];

    /// Main-window commands that only read (they announce nothing).
    const MAIN_READS: &[&str] = &[
        "list_labels",
        "list_relations",
        "preview_label_change",
        "count_people_below_label",
        // The composer touches no store at all.
        "compose_address",
        "people_duplicates_snapshot",
        "merge_people_preview",
        // The import's preview and the export write nothing in the store: the file is the write.
        "pick_vcard_and_preview",
        "discard_vcard_preview",
        "export_people",
        "people_table_rows",
        "list_timeline",
        "people_me_prompt",
        "people_to_reach",
    ];

    /// The shipped part of this file, and each command's body in it (name, body).
    fn commands() -> Vec<(String, String)> {
        let source = include_str!("people.rs");
        let shipped = source
            .split("#[cfg(test)]\nmod tests {")
            .next()
            .unwrap_or_default();
        shipped
            .split("#[tauri::command]\n")
            .skip(1)
            .map(|chunk| {
                let name = chunk
                    .strip_prefix("pub async fn ")
                    .or_else(|| chunk.strip_prefix("pub fn "))
                    .and_then(|rest| rest.split('(').next())
                    .expect("a command is `pub fn name(` or `pub async fn name(`")
                    .to_owned();
                // Comment lines dropped, so a guard named only in a comment proves nothing.
                let body = chunk
                    .split("\n}\n")
                    .next()
                    .unwrap_or_default()
                    .lines()
                    .filter(|line| !line.trim_start().starts_with("//"))
                    .collect::<Vec<_>>()
                    .join("\n");
                (name, body)
            })
            .collect()
    }

    /// Each command opens with its tier's guard, and the table and the file name the same
    /// commands. A command with no guard, or the wrong one, is how the briefing window (or the
    /// pop-out Calendar) ends up changing the address book.
    #[test]
    fn every_command_checks_the_window_its_tier_names() {
        let found = commands();
        let mut names: Vec<&str> = found.iter().map(|(n, _)| n.as_str()).collect();
        let mut table: Vec<&str> = TIERS.iter().map(|(n, _)| *n).collect();
        names.sort_unstable();
        table.sort_unstable();
        assert_eq!(names, table, "the tier table and the commands disagree");
        for (name, body) in &found {
            let tier = TIERS.iter().find(|(n, _)| n == name).expect("listed").1;
            let (want, other) = match tier {
                Tier::Read => (
                    "require_people_window(&window)?;",
                    "require_people_main_window",
                ),
                Tier::Main => (
                    "require_people_main_window(&window)?;",
                    "require_people_window",
                ),
            };
            let at = body.find(want).unwrap_or(usize::MAX);
            let conn_at = body.find("state.conn()?").unwrap_or(usize::MAX);
            assert!(
                at < conn_at,
                "{name}: its guard comes before it reads the store"
            );
            assert!(
                !body.contains(other),
                "{name}: it names the other tier's guard"
            );
            assert!(
                !name.starts_with("set_"),
                "{name}: no command starts with `set_`"
            );
        }
    }

    /// A Trash that also deletes at Google asks the sending gate before it moves anyone (checked as
    /// text: the command needs a window and the keychain to run).
    #[test]
    fn a_trash_with_google_deletes_asks_the_sending_gate_first() {
        let found = commands();
        let (_, body) = found
            .iter()
            .find(|(n, _)| n == "trash_people")
            .expect("trash_people is a command");
        let gate = body
            .find("contacts_google::require_sending_for_sources(&state, &google_delete)?")
            .expect("gated");
        assert!(gate < body.find("people::trash_people(").unwrap());
    }

    /// The merge preview and the duplicate snapshot say how many Google contacts a merge would
    /// update, which needs the keychain: asked before the guard is taken, and on an async command,
    /// since a sync one runs on the main thread and a keychain waiting on an unlock prompt would
    /// freeze the app (checked as text). The Trash that also deletes at Google is the same case.
    #[test]
    fn the_merge_previews_ask_which_accounts_send_before_taking_the_guard() {
        let found = commands();
        let source = include_str!("people.rs");
        // Trash with a Google delete reads the keychain through the sending check, so it is async
        // for the same reason.
        let trash = "trash_people";
        assert!(
            source.contains(&format!("pub async fn {trash}(")),
            "{trash} is async"
        );
        for (name, reads) in [
            ("merge_people_preview", "people::merge::preview("),
            ("people_duplicates_snapshot", "people::dupes::load_sending("),
            ("preview_label_change", "people::labels::preview("),
        ] {
            assert!(
                source.contains(&format!("pub async fn {name}(")),
                "{name} is async"
            );
            let (_, body) = found
                .iter()
                .find(|(n, _)| n == name)
                .unwrap_or_else(|| panic!("{name} is a command"));
            let asked = body
                .find("contacts_google::sending_accounts(&state)?")
                .unwrap_or_else(|| panic!("{name} asks which accounts send"));
            assert!(asked < body.find("state.conn()?").unwrap(), "{name}");
            assert!(body.contains(reads), "{name}");
        }
    }

    /// A command that changes the address book drops the DB guard, then announces once; a read
    /// announces nothing. (`announce_changed` is the one emit, and the gate in
    /// `scripts/check-people-emit.mjs` keeps it so.)
    #[test]
    fn writes_announce_after_the_guard_drops_and_reads_do_not() {
        for (name, body) in commands() {
            let tier = TIERS.iter().find(|(n, _)| *n == name).expect("listed").1;
            let reads_only = (tier == Tier::Read && !READ_TIER_WRITES.contains(&name.as_str()))
                || MAIN_READS.contains(&name.as_str());
            if reads_only {
                assert!(
                    !body.contains("announce_changed"),
                    "{name}: a read announces"
                );
                continue;
            }
            assert_eq!(
                body.matches("people::announce_changed(&app);").count(),
                1,
                "{name}"
            );
            assert_eq!(
                body.matches("state.conn()?").count(),
                1,
                "{name}: one guard"
            );
            let dropped = body.find("drop(conn);").expect("it drops the guard");
            let announced = body.find("people::announce_changed(&app);").unwrap();
            assert!(
                dropped < announced,
                "{name}: the guard drops before the emit"
            );
            let write = ["people::", "label_undo::"];
            assert!(
                write.iter().filter_map(|w| body.find(w)).min().unwrap() < dropped,
                "{name}: the write is under the guard"
            );
        }
    }

    /// The argument shapes the webview sends: bare words for the unit variants, `{"Label": 3}`
    /// for the one that carries an id; a draft's birthday travels as `birthday`; a draft with
    /// fields left out is still a draft.
    #[test]
    fn the_wire_shapes_the_frontend_sends_parse() {
        for (json, want) in [
            ("\"All\"", ListFilter::All),
            ("\"Starred\"", ListFilter::Starred),
            ("\"Trash\"", ListFilter::Trash),
            ("\"Unlabelled\"", ListFilter::Unlabelled),
            ("{\"Label\":3}", ListFilter::Label(3)),
            (
                "{\"Relations\":[\"mum\",\"dad\"]}",
                ListFilter::Relations(vec!["mum".into(), "dad".into()]),
            ),
        ] {
            assert_eq!(
                serde_json::from_str::<ListFilter>(json).unwrap(),
                want,
                "{json}"
            );
        }
        for (json, want) in [
            ("\"First\"", ListSort::First),
            ("\"Last\"", ListSort::Last),
            ("\"RecentlyMet\"", ListSort::RecentlyMet),
        ] {
            assert_eq!(
                serde_json::from_str::<ListSort>(json).unwrap(),
                want,
                "{json}"
            );
        }
        assert!(serde_json::from_str::<ListFilter>("\"Everyone\"").is_err());

        let draft: PersonDraft = serde_json::from_str(
            "{\"display_name\":\"Sam Example\",\"birthday\":\"--03-04\",\
              \"details\":[{\"kind\":\"email\",\"value\":\"sam@example.com\"}]}",
        )
        .unwrap();
        assert_eq!(draft.display_name, "Sam Example");
        assert_eq!(draft.born_on.as_deref(), Some("--03-04"));
        assert_eq!(draft.details.len(), 1);
    }
}
