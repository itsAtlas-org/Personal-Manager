// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Changes made without a connection (#1723, INVARIANTS.md I-62): kept on this computer first ([`kept`]),
//! shown in the calendar at once, and sent when the service can be reached again.
//!
//! - **Which.** A new event, a change and a delete of the person's own events with nobody else on them, one
//!   event at a time. Whatever could email somebody waits for a connection and asks then, as ever.
//! - **Sending** is the same as it would have been with a connection: the service's copy is read first,
//!   and the save commands' own functions compare and send. A change that is there already is done, so
//!   one sent twice, or sent again after a crash, does nothing the second time. A new event keeps the id
//!   PM chose for it, and is looked for before it is made.
//! - **Clashes** are found by comparing the service's copy with the one the change was made on, never by a
//!   clock, and field by field: what only one side changed is joined, and what both changed is the
//!   person's to choose.
//! - **Asking.** One that waited for more than a day, or came back with a backup, is asked about before it
//!   is sent.
//! - **On screen** the row PM stores is the changed one, so every part of PM sees the same event. A sync
//!   that reads the service's version meanwhile keeps it aside ([`lay_over`]).

use std::collections::HashSet;

use chrono::{DateTime, TimeDelta, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::{
    carry_project, event_for_edit, facts_from_row, get, keep_session, move_zone, plan,
    plan_held_delete, resolve_calendar, retry_create, save_event, save_series, seen_of,
    send_delete, send_held_series_delete, shown_zone, CalendarTarget, CreateWrite, EditSession,
    Fetched, GuestAnswer, HeldCreate, Host, InFlight, SeriesWrite, Target, Wire,
    NO_LONGER_CONNECTED, OFFLINE, READ_REFUSED,
};
use crate::calendar::{self, Band, CalendarEvent};
use crate::calendar_editing::EditingStatus;
use crate::calendar_write::attendees::Own;
use crate::calendar_write::description;
use crate::calendar_write::dto::{
    ColourDraft, EditLoad, EventPatchDraft, FieldPermissions, MoveRequest, MoveTo, Notify,
    ReadOnlyReason, ScopeRow, SeenSummary, SeriesChoices, ShowAs, TimeDraft, WriteOutcome,
};
use crate::calendar_write::gate::{self, EditFacts, Kind};
use crate::calendar_write::series::plan::SeriesPlan;
use crate::calendar_write::series::scope::Scope;
use crate::calendar_write::{patch, time, Provider};
use crate::error::{Error, Result};

pub(super) mod kept;

use kept::{Asks, Edited, Waiting, What};
pub(super) use kept::{Clash, State, Why};

/// The choice token that says: keep this change of one occurrence, and send it later.
pub(super) const KEPT: &str = "kept";

/// A change PM couldn't send for a passing reason is tried again after this.
const TRY_AGAIN: TimeDelta = TimeDelta::minutes(5);

pub(super) const ANSWER_FIRST: &str = "This event has a change that waits for your answer. Open \
                                       it in the calendar and answer that first.";
const NEEDS_CONNECTION: &str = "This needs a connection.";
const ON_ITS_WAY: &str = "PM is sending an earlier change of this event. Try again in a moment.";
const NOT_ASKED: &str = "That change isn't waiting any more.";

// --- what may wait ---------------------------------------------------------------------------------

/// Whether a write never reached the service, or may have and PM couldn't look.
pub(super) fn lost_touch(outcome: &WriteOutcome) -> bool {
    match outcome {
        WriteOutcome::Failed { message } => message == OFFLINE,
        WriteOutcome::Unconfirmed => true,
        _ => false,
    }
}

/// Whether a change to the event in `row` may wait: the person's own, with nobody else on it.
fn may_wait(conn: &Connection, row: &CalendarEvent) -> Result<bool> {
    let Some(cal) = calendar::calendar_by_id(conn, &row.calendar_id)? else {
        return Ok(false);
    };
    let facts = facts_from_row(row, &cal);
    Ok(facts.provider.is_some()
        && !facts.others
        && gate::kind_of(facts.event_type) == Kind::Default
        && !facts.locked
        && gate::edit_rights(&facts).any())
}

/// Whether `draft` only changes what PM can change on its own copy, and nothing that emails anybody.
fn draft_may_wait(draft: &EventPatchDraft) -> bool {
    !draft.touches_guests()
        && draft.meet.is_none()
        && draft.calendar.is_none()
        && draft.recurrence.is_none()
}

/// Whether a new event may wait.
pub(super) fn body_may_wait(body: &Map<String, Value>) -> bool {
    !body.contains_key("attendees") && !body.contains_key("conferenceData")
}

// --- the event as PM's own copy has it -------------------------------------------------------------

/// PM's row as an event in Google's shape. What the row holds shortened is shortened here too
/// ([`settled_base`] puts that right once the service's copy can be read).
fn event_of_row(row: &CalendarEvent) -> Value {
    let when = |at: &str, zone: Option<&String>| {
        if row.all_day {
            return json!({ "date": at });
        }
        let mut node = json!({ "dateTime": at });
        if let Some(zone) = zone {
            node["timeZone"] = json!(zone);
        }
        node
    };
    let end = row.end.as_deref().unwrap_or(&row.start);
    let own_id = row
        .id
        .strip_prefix(&format!("{}:", row.calendar_id))
        .unwrap_or(&row.id);
    let mut event = json!({
        "id": own_id,
        "status": row.status.as_deref().unwrap_or("confirmed"),
        "start": when(&row.start, row.start_zone.as_ref()),
        "end": when(end, row.end_zone.as_ref()),
        "organizer": { "self": row.organizer_self },
    });
    let free = row.show_as.as_deref() == Some("free");
    let words = [
        ("summary", Some(&row.summary).filter(|s| *s != NO_TITLE)),
        ("description", row.description.as_ref()),
        ("location", row.location.as_ref()),
        ("visibility", row.visibility.as_ref()),
        ("colorId", row.color_id.as_ref()),
        ("eventLabelId", row.event_label_id.as_ref()),
        ("iCalUID", row.uid.as_ref()),
        ("htmlLink", row.html_link.as_ref()),
        ("recurringEventId", row.series_id.as_ref()),
    ];
    for (key, value) in words {
        if let Some(value) = value {
            event[key] = json!(value);
        }
    }
    if free {
        event["transparency"] = json!("transparent");
    }
    event
}

/// What the mirror calls an event with no title (`calendar::parse_event`).
const NO_TITLE: &str = "(no title)";

/// Which of an event's fields PM's own row holds well enough to be changed there.
fn rights_offline(facts: &EditFacts<'_>, row: &CalendarEvent) -> FieldPermissions {
    let cut = calendar::description_cut(row.description.as_deref());
    let formatted = row
        .description
        .as_deref()
        .is_some_and(|d| !description::pm_can_edit(d));
    let perms = gate::edit_rights(facts);
    let mut reasons = vec![ReadOnlyReason::NoConnection];
    reasons.extend(perms.reasons);
    FieldPermissions {
        // Outlook's rows hold the start of a description, as plain words.
        description: perms.description
            && !cut
            && !formatted
            && facts.provider != Some(Provider::Outlook),
        // The row doesn't hold them, or they need the service to answer.
        repeat: false,
        guests: false,
        reminders: false,
        meet: false,
        calendar: false,
        respond: false,
        reasons,
        ..perms
    }
}

/// The editor on PM's own copy of an event, when its service can't be reached. `None` for one whose
/// changes can't wait.
pub(super) fn open_from_row(
    conn: &Connection,
    edit: &super::CalendarEditState,
    target: &Target,
    device_zone: Option<chrono_tz::Tz>,
) -> Result<Option<EditLoad>> {
    let Some(row) = calendar::event_by_id(conn, &target.row_id)? else {
        return Ok(None);
    };
    if !may_wait(conn, &row)? {
        return Ok(None);
    }
    let Some(cal) = calendar::calendar_by_id(conn, &row.calendar_id)? else {
        return Ok(None);
    };
    let mut permissions = rights_offline(&facts_from_row(&row, &cal), &row);
    let waiting = kept::of_event(conn, &row.id)?;
    if let Some(What::New { body, .. }) = waiting.as_ref().map(|w| &w.what) {
        permissions.time &= !body.contains_key("recurrence");
    }
    let copy = event_of_row(&row);
    let fallback = shown_zone(&target.facts, device_zone);
    let Some(event) = event_for_edit(&copy, fallback.as_deref().unwrap_or("")) else {
        return Ok(None);
    };
    let seen = seen_of(&target.calendar_id, &copy);
    let session = keep_session(edit, target.clone(), copy, None, device_zone)?;
    if let Ok(mut sessions) = edit.sessions.lock() {
        if let Some(open) = sessions.get_mut(&session) {
            open.from_row = true;
        }
    }
    Ok(Some(EditLoad::Ready {
        session,
        event: Box::new(event),
        permissions,
        seen,
        series: None,
        offline: true,
    }))
}

/// The choices for a change to an occurrence when its service can't be asked: this event only.
pub(super) fn choices_offline() -> SeriesChoices {
    let no = || ScopeRow::Refused {
        message: NEEDS_CONNECTION.into(),
    };
    SeriesChoices::Ready {
        this: ScopeRow::Offered {
            warnings: Vec::new(),
            token: KEPT.into(),
            guests: None,
        },
        following: no(),
        all: no(),
        notice: None,
    }
}

/// Whether the choices for `row_id` can be [`choices_offline`].
pub(super) fn can_choose_offline(
    conn: &Connection,
    row_id: &str,
    draft: Option<&EventPatchDraft>,
) -> Result<bool> {
    let Some(row) = calendar::event_by_id(conn, row_id)? else {
        return Ok(false);
    };
    Ok(draft.is_none_or(draft_may_wait) && may_wait(conn, &row)?)
}

// --- the row the calendar shows --------------------------------------------------------------------

/// `row` with what `draft` changes.
fn with_draft(row: &CalendarEvent, draft: &EventPatchDraft) -> CalendarEvent {
    let mut row = row.clone();
    let filled = |s: &String| Some(s.clone()).filter(|s| !s.is_empty());
    if let Some(summary) = &draft.summary {
        row.summary = filled(summary).unwrap_or_else(|| NO_TITLE.into());
    }
    if let Some(location) = &draft.location {
        row.location = filled(location);
    }
    if let Some(words) = &draft.description {
        row.description = filled(words);
    }
    if let Some(when) = draft.time.as_ref().and_then(|t| time::resolve(t).ok()) {
        let timed = json!({ "id": "x", "start": when.start, "end": when.end });
        if let Some(at) = calendar::parse_event(&row.calendar_id, &timed) {
            row.start = at.start;
            row.end = at.end;
            row.all_day = at.all_day;
            // Kept unknown where it was: PM only guessed the zone it showed.
            if row.start_zone.is_some() || row.end_zone.is_some() {
                row.start_zone = at.start_zone;
                row.end_zone = at.end_zone;
            }
        }
    }
    if let Some(show_as) = draft.show_as {
        row.show_as = Some(
            if show_as == ShowAs::Free {
                "free"
            } else {
                "busy"
            }
            .into(),
        );
    }
    if let Some(visibility) = draft.visibility {
        row.visibility = Some(visibility.as_param().into());
    }
    match &draft.colour {
        Some(ColourDraft::Calendar) => {
            row.color_id = None;
            row.event_label_id = None;
        }
        Some(ColourDraft::Colour { id }) => row.color_id = Some(id.clone()),
        Some(categories) => row.event_label_id = categories.color_id(),
        None => {}
    }
    row
}

/// A new event's row before its service has it. A repeating one shows as its first time.
fn row_of_new(calendar_id: &str, id: &str, body: &Map<String, Value>) -> Option<CalendarEvent> {
    let mut event = Value::Object(body.clone());
    event["id"] = json!(id);
    event["status"] = json!("confirmed");
    event["iCalUID"] = json!(uid_of_new(id));
    event["organizer"] = json!({ "self": true });
    event.as_object_mut()?.remove("recurrence");
    calendar::parse_event(calendar_id, &event)
}

/// What PM's own notes on a new event go by until its service gives it a name ([`carry_project`]).
pub(super) fn uid_of_new(id: &str) -> String {
    format!("pm-waiting-{id}")
}

/// The row to show for a change, given the service's row (`before`). `None` shows nothing: a delete.
fn shown(w: &Waiting, before: Option<&CalendarEvent>) -> Option<CalendarEvent> {
    match &w.what {
        What::New { id, body, .. } => row_of_new(&w.calendar_id, id, body),
        What::Edit(edit) => before.map(|row| with_draft(row, &edit.draft)),
        What::Delete { .. } => None,
    }
}

/// Write the row a change shows, or take it away.
fn show(conn: &Connection, w: &Waiting) -> Result<()> {
    match shown(w, w.before.as_ref()) {
        Some(row) => calendar::apply_write_effect(conn, &w.calendar_id, &[row], &[]),
        None => calendar::apply_write_effect(
            conn,
            &w.calendar_id,
            &[],
            std::slice::from_ref(&w.event_id),
        ),
    }
}

/// Lay the changes that wait over what a sync read of a calendar, before it is written: the rows to
/// write, and the ones to take away. The service's own version is kept with the change.
pub(crate) fn lay_over(
    conn: &Connection,
    calendar_id: &str,
    band: &Band,
    mut rows: Vec<CalendarEvent>,
) -> Result<(Vec<CalendarEvent>, Vec<String>)> {
    let mut gone = Vec::new();
    for w in kept::on_calendar(conn, calendar_id)? {
        // The last copy of a repeated id is the one the mirror keeps.
        let read = rows.iter().rev().find(|r| r.id == w.event_id).cloned();
        let is_new = matches!(w.what, What::New { .. });
        if let Some(read) = read.as_ref().filter(|_| !is_new) {
            if w.before.as_ref() != Some(read) {
                kept::note_before(conn, &w.id, read)?;
            }
        }
        let before = read.as_ref().or(w.before.as_ref());
        match shown(&w, before) {
            Some(row) => {
                let listed = read.is_some();
                rows.retain(|r| r.id != w.event_id);
                if listed || band.holds(&row.start) {
                    rows.push(row);
                }
            }
            None => {
                rows.retain(|r| r.id != w.event_id);
                gone.push(w.event_id);
            }
        }
    }
    Ok((rows, gone))
}

// --- keeping a change ------------------------------------------------------------------------------

/// The name a change goes by among the writes on their way, so that it isn't changed while it is sent.
fn claim_key(event_id: &str) -> String {
    format!("waiting\u{1f}{event_id}")
}

fn claim<'a>(edit: &'a super::CalendarEditState, event_id: &str) -> Result<InFlight<'a>> {
    InFlight::claim(edit, &claim_key(event_id)).ok_or_else(|| Error::Other(ON_ITS_WAY.into()))
}

/// What a second change leaves of the first: each field the later one names is the later one's.
fn over(first: EventPatchDraft, then: EventPatchDraft) -> EventPatchDraft {
    EventPatchDraft {
        summary: then.summary.or(first.summary),
        location: then.location.or(first.location),
        description: then.description.or(first.description),
        replace_formatting: then.replace_formatting || first.replace_formatting,
        time: then.time.or(first.time),
        show_as: then.show_as.or(first.show_as),
        visibility: then.visibility.or(first.visibility),
        reminders: then.reminders.or(first.reminders),
        colour: then.colour.or(first.colour),
        ..EventPatchDraft::default()
    }
}

/// `event` with the keys of a patch's `body` set, and those it clears taken out.
fn patched(event: &Value, body: &Map<String, Value>) -> Map<String, Value> {
    let mut event = event.as_object().cloned().unwrap_or_default();
    for (key, value) in body {
        match value {
            Value::Null => {
                event.remove(key);
            }
            Value::Object(node) => {
                let mut node = node.clone();
                node.retain(|_, v| !v.is_null());
                event.insert(key.clone(), Value::Object(node));
            }
            value => {
                event.insert(key.clone(), value.clone());
            }
        }
    }
    event
}

fn said(w: &Waiting) -> WriteOutcome {
    WriteOutcome::Kept { id: w.id.clone() }
}

fn write_down(host: &impl Host, w: &Waiting) -> Result<WriteOutcome> {
    host.with_conn(|conn| {
        kept::put(conn, w)?;
        show(conn, w)
    })?;
    host.landed(&w.calendar_id);
    Ok(said(w))
}

/// Keep an editor's change, or a drop's, for later. `None` when it can't wait: nothing was kept.
pub(super) fn keep_edit(
    host: &impl Host,
    open: &EditSession,
    draft: &EventPatchDraft,
    now: DateTime<Utc>,
) -> Result<Option<WriteOutcome>> {
    if !draft_may_wait(draft) {
        return Ok(None);
    }
    if !draft.names_fields() {
        return Ok(Some(WriteOutcome::NoChange));
    }
    let event_id = &open.target.row_id;
    let _claim = claim(host.edit(), event_id)?;
    let found = host.with_conn(|conn| {
        let Some(row) = calendar::event_by_id(conn, event_id)? else {
            return Ok(None);
        };
        if !may_wait(conn, &row)? {
            return Ok(None);
        }
        Ok(Some((row, kept::of_event(conn, event_id)?)))
    })?;
    let Some((row, before)) = found else {
        return Ok(None);
    };
    let w = match before {
        Some(mut w) => {
            match &mut w.what {
                What::New { body, .. } => {
                    // Its rule goes by its first day, which only the editor of a new event sets.
                    if draft.time.is_some() && body.contains_key("recurrence") {
                        return Ok(None);
                    }
                    let event = Value::Object(body.clone());
                    let change = patch::build_patch(&event, draft)
                        .map_err(|e| Error::Other(e.to_string()))?;
                    *body = patched(&event, &change);
                }
                What::Edit(edit) => {
                    edit.draft = over(std::mem::take(&mut edit.draft), draft.clone());
                }
                What::Delete { .. } => return Ok(None),
            }
            // A question that is open stays open: this says nothing about it.
            if w.state == State::Waiting {
                w.agreed(now);
            }
            w
        }
        None => {
            let zone_shown = row
                .start_zone
                .is_none()
                .then(|| shown_zone(&open.target.facts, open.device_zone))
                .flatten();
            let edit = Edited {
                base: open.base.clone(),
                from_row: open.from_row,
                zone_shown,
                draft: draft.clone(),
            };
            let what = What::Edit(Box::new(edit));
            let calendar_id = row.calendar_id.clone();
            Waiting::new(event_id, &calendar_id, what, Some(row), now)
        }
    };
    write_down(host, &w).map(Some)
}

/// Keep a drop: where the person put the event, said in the event's own zone as far as PM knows it.
pub(super) fn keep_move(
    host: &impl Host,
    target: &Target,
    request: &MoveRequest,
    now: DateTime<Utc>,
) -> Result<Option<WriteOutcome>> {
    let device = move_zone(request).map_err(|e| Error::Other(e.to_string()))?;
    let row = host.with_conn(|conn| calendar::event_by_id(conn, &target.row_id))?;
    let Some(row) = row else {
        return Ok(None);
    };
    let copy = event_of_row(&row);
    let unzoned = super::unzoned_of(&target.facts);
    let to = time::retime_draft(&request.to, device, unzoned, &copy)
        .map_err(|e| Error::Other(e.to_string()))?;
    let open = EditSession {
        target: target.clone(),
        base: copy,
        master: None,
        device_zone: device,
        meet_request: String::new(),
        opened: std::time::Instant::now(),
        from_row: true,
    };
    let draft = EventPatchDraft {
        time: Some(to),
        ..EventPatchDraft::default()
    };
    keep_edit(host, &open, &draft, now)
}

/// Keep a new event. `sent`: a request for it has gone out, and no answer came.
pub(super) fn keep_new(
    host: &impl Host,
    calendar_id: &str,
    id: &str,
    body: Map<String, Value>,
    sent: bool,
    now: DateTime<Utc>,
) -> Result<WriteOutcome> {
    let event_id = format!("{calendar_id}:{id}");
    let what = What::New {
        id: id.to_string(),
        body,
        sent,
    };
    write_down(host, &Waiting::new(&event_id, calendar_id, what, None, now))
}

/// Keep a delete, in place of any change to the event that waited. A new event that never went out is
/// simply gone. `None` when it can't wait.
pub(super) fn keep_delete(
    host: &impl Host,
    event_id: &str,
    seen: &SeenSummary,
    now: DateTime<Utc>,
) -> Result<Option<WriteOutcome>> {
    let _claim = claim(host.edit(), event_id)?;
    let found = host.with_conn(|conn| {
        let Some(row) = calendar::event_by_id(conn, event_id)? else {
            return Ok(None);
        };
        let waits = may_wait(conn, &row)?;
        Ok(waits.then_some((row, kept::of_event(conn, event_id)?)))
    })?;
    let Some((row, earlier)) = found else {
        return Ok(None);
    };
    let (seen, before) = match earlier {
        Some(w) => match (&w.what, &w.before) {
            (What::New { sent: false, .. }, _) => {
                forget(host, &w, None)?;
                return Ok(Some(super::outcome_for(
                    super::Verdict::Ok,
                    EditingStatus::On,
                )));
            }
            // What the service has is what goes, not what PM was going to make of it.
            (_, Some(before)) => (seen_row(before), before.clone()),
            (_, None) => (seen.clone(), row),
        },
        None => (seen.clone(), row),
    };
    let calendar_id = before.calendar_id.clone();
    let what = What::Delete { seen };
    let w = Waiting::new(event_id, &calendar_id, what, Some(before), now);
    write_down(host, &w).map(Some)
}

/// A row as a delete compares it.
fn seen_row(row: &CalendarEvent) -> SeenSummary {
    SeenSummary {
        summary: row.summary.clone(),
        start: row.start.clone(),
        end: row.end.clone(),
        all_day: row.all_day,
        location: row.location.clone(),
        removal: false,
    }
}

/// Let a change go, and show `row` in its place, or nothing.
fn forget(host: &impl Host, w: &Waiting, row: Option<&CalendarEvent>) -> Result<()> {
    host.with_conn(|conn| {
        kept::remove(conn, &w.id)?;
        match row {
            Some(row) => {
                calendar::apply_write_effect(conn, &w.calendar_id, std::slice::from_ref(row), &[])
            }
            None => calendar::apply_write_effect(
                conn,
                &w.calendar_id,
                &[],
                std::slice::from_ref(&w.event_id),
            ),
        }
    })?;
    host.landed(&w.calendar_id);
    Ok(())
}

// --- sending ---------------------------------------------------------------------------------------

/// What one try came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Came {
    /// The service has it.
    Done,
    /// It asks the person something.
    Asks,
    /// The service can't be reached: nothing else of this account is worth trying now.
    Away,
    /// Not now, for a reason that passes.
    Later,
}

/// Where a change goes, from the store alone: its row may not be there any more.
pub(super) fn target_of(
    conn: &Connection,
    w: &Waiting,
) -> Result<std::result::Result<(Target, CalendarTarget), String>> {
    if calendar::calendar_by_id(conn, &w.calendar_id)?.is_none() {
        return Ok(Err(NO_LONGER_CONNECTED.into()));
    }
    let cal = match resolve_calendar(conn, &w.calendar_id, NO_LONGER_CONNECTED)? {
        Ok(cal) => cal,
        Err(why) => return Ok(Err(super::read_only_message(why).into())),
    };
    let remote_event = w
        .event_id
        .strip_prefix(&format!("{}:", w.calendar_id))
        .filter(|e| super::is_plain_segment(e));
    let Some(remote_event) = remote_event else {
        return Ok(Err(super::UNFIT.into()));
    };
    let target = Target {
        row_id: w.event_id.clone(),
        calendar_id: w.calendar_id.clone(),
        remote_calendar: cal.remote_calendar.clone(),
        remote_event: remote_event.to_string(),
        email: cal.email.clone(),
        token_key: cal.token_key.clone(),
        service: cal.service,
        facts: cal.facts.clone(),
    };
    Ok(Ok((target, cal)))
}

/// Everything one try needs beside the change.
pub(super) struct To<'a, W, H> {
    pub wire: &'a W,
    pub host: &'a H,
    pub target: &'a Target,
    pub calendar: &'a CalendarTarget,
    pub editing: EditingStatus,
    pub now: DateTime<Utc>,
}

/// Send one change, and write down what came of it.
pub(super) async fn deliver<W: Wire, H: Host>(to: &To<'_, W, H>, w: Waiting) -> Result<Came> {
    let Some(_claim) = InFlight::claim(to.host.edit(), &claim_key(&w.event_id)) else {
        return Ok(Came::Later);
    };
    // As it stands now: it may have been changed or taken back since it was listed.
    let Some(w) = to.host.with_conn(|conn| kept::by_id(conn, &w.id))? else {
        return Ok(Came::Done);
    };
    if w.is_old(to.now) {
        return asks(to, w, Why::Old, None);
    }
    if to.editing != EditingStatus::On {
        let why = super::read_only_message(ReadOnlyReason::EditingOff);
        return asks(to, w, Why::NotAllowed, Some(why.into()));
    }
    match w.what.clone() {
        What::New { id, body, .. } => deliver_new(to, w, &id, body).await,
        What::Edit(edit) => deliver_edit(to, w, *edit).await,
        What::Delete { seen } => deliver_delete(to, w, &seen).await,
    }
}

fn asks<W, H: Host>(
    to: &To<'_, W, H>,
    w: Waiting,
    why: Why,
    message: Option<String>,
) -> Result<Came> {
    let asks = Asks {
        why: Some(why),
        message,
        ..Asks::default()
    };
    ask(to, w, asks)
}

fn ask<W, H: Host>(to: &To<'_, W, H>, mut w: Waiting, mut asks: Asks) -> Result<Came> {
    asks.message = asks.message.map(|m| to.target.service.say(Said(m)).0);
    w.ask(asks);
    write_down(to.host, &w)?;
    Ok(Came::Asks)
}

/// Words to put the service's own name into.
struct Said(String);

impl super::service::Worded for Said {
    fn words(&mut self, each: &mut dyn FnMut(&mut String)) {
        each(&mut self.0);
    }
}

/// It goes on waiting, for `why` when that isn't the connection.
fn waits<W, H: Host>(
    to: &To<'_, W, H>,
    mut w: Waiting,
    came: Came,
    why: Option<Why>,
) -> Result<Came> {
    let told = w.asks.why != why;
    w.asks.why = why;
    // Without a connection nothing was asked of anybody, so the next round may look again at once.
    w.tried_at = (why.is_some() || came == Came::Later).then_some(to.now);
    to.host.with_conn(|conn| {
        kept::put(conn, &w)?;
        show(conn, &w)
    })?;
    if told {
        to.host.landed(&w.calendar_id);
    }
    Ok(came)
}

/// A refusal that is over by itself: the service has a problem of its own, or the answer got lost and the
/// look after it found nothing changed.
fn passes(message: &str) -> bool {
    [super::NOT_SENT, super::QUOTA, super::SERVER_TROUBLE].contains(&message)
        || message.starts_with(super::LOST_TOUCH)
}

/// What any write may come to, past what each kind reads for itself.
fn settled<W, H: Host>(to: &To<'_, W, H>, w: Waiting, outcome: WriteOutcome) -> Result<Came> {
    match outcome {
        WriteOutcome::Saved { .. } | WriteOutcome::NoChange => {
            to.host.with_conn(|conn| {
                kept::remove(conn, &w.id)?;
                // The service had it already, so no write put its row in.
                match (&w.what, &w.before, &outcome) {
                    (What::Edit(_), Some(row), WriteOutcome::NoChange) => {
                        let row = std::slice::from_ref(row);
                        calendar::apply_write_effect(conn, &w.calendar_id, row, &[])
                    }
                    _ => Ok(()),
                }
            })?;
            to.host.landed(&w.calendar_id);
            Ok(Came::Done)
        }
        // Gone is what was asked for; and a new event that was made and deleted since is settled too.
        WriteOutcome::Gone if !matches!(w.what, What::Edit(_)) => {
            forget(to.host, &w, None)?;
            Ok(Came::Done)
        }
        outcome if lost_touch(&outcome) => waits(to, w, Came::Away, None),
        WriteOutcome::Ambiguous { .. } | WriteOutcome::Busy => waits(to, w, Came::Later, None),
        WriteOutcome::Failed { message } if passes(&message) => waits(to, w, Came::Later, None),
        WriteOutcome::Reauth => waits(to, w, Came::Away, Some(Why::SignedOut)),
        WriteOutcome::NeedsChoice {
            guests: Some(guests),
            ..
        } => ask(
            to,
            w,
            Asks {
                why: Some(Why::Guests),
                guests: Some(guests),
                ..Asks::default()
            },
        ),
        WriteOutcome::ReadOnly { reason } => {
            let message = super::read_only_message(reason);
            asks(to, w, Why::NotAllowed, Some(message.into()))
        }
        WriteOutcome::Gone => asks(to, w, Why::Gone, None),
        WriteOutcome::Failed { message } => asks(to, w, Why::Refused, Some(message)),
        // It changed between two looks: the next try reads it again.
        WriteOutcome::Conflict { .. } => waits(to, w, Came::Later, None),
        _ => asks(to, w, Why::Refused, None),
    }
}

/// The service's copy of the event a change is for, or what its absence comes to.
async fn met<W: Wire, H: Host>(
    to: &To<'_, W, H>,
    w: Waiting,
) -> Result<std::result::Result<(Waiting, Value), Came>> {
    let outcome = match get(to.wire, &to.target.remote_calendar, &to.target.remote_event).await {
        Fetched::Event(fresh) if !patch::is_gone(&fresh) => return Ok(Ok((w, fresh))),
        Fetched::Event(_) | Fetched::Gone => WriteOutcome::Gone,
        Fetched::Reauth => WriteOutcome::Reauth,
        Fetched::Busy => WriteOutcome::Busy,
        Fetched::Failed(message) if message == OFFLINE => WriteOutcome::Failed { message },
        Fetched::Failed(message) if message == READ_REFUSED => {
            return asks(to, w, Why::NotAllowed, Some(message)).map(Err)
        }
        // A read that failed some other way: the service has a problem of its own.
        Fetched::Failed(_) => WriteOutcome::Busy,
    };
    settled(to, w, outcome).map(Err)
}

/// The copy a change was made on, as the service would have said it. PM's row holds some of it
/// shortened, and not every zone: where the service's copy now reads the same in a row as the one the
/// change was made on, the field is the service's own; where it doesn't, it was changed there.
fn settled_base(
    edit: &Edited,
    before: &CalendarEvent,
    now: &CalendarEvent,
    fresh: &Value,
) -> Value {
    let mut base = edit.base.clone();
    if !edit.from_row {
        return base;
    }
    let mut same = |keys: &[&str], unchanged: bool| {
        if unchanged {
            for key in keys {
                base[*key] = fresh.get(*key).cloned().unwrap_or(Value::Null);
            }
        }
    };
    same(&["summary"], before.summary == now.summary);
    same(&["location"], before.location == now.location);
    same(&["description"], before.description == now.description);
    same(
        &["start", "end"],
        (&before.start, &before.end, before.all_day) == (&now.start, &now.end, now.all_day),
    );
    same(&["transparency"], before.show_as == now.show_as);
    same(&["visibility"], before.visibility == now.visibility);
    same(
        &["colorId", "eventLabelId"],
        (&before.color_id, &before.event_label_id) == (&now.color_id, &now.event_label_id),
    );
    base
}

/// A time set while PM didn't know the event's own zone, in that zone now that it does.
fn in_its_zone(edit: &Edited, fresh: &Value) -> EventPatchDraft {
    let mut draft = edit.draft.clone();
    let (Some(shown), Some(TimeDraft::Timed { .. })) = (&edit.zone_shown, &draft.time) else {
        return draft;
    };
    let Some(TimeDraft::Timed {
        start_date,
        start_time,
        start_zone,
        end_date,
        end_time,
        end_zone,
    }) = &draft.time
    else {
        return draft;
    };
    // A zone the person chose stays.
    if start_zone != shown || end_zone != shown {
        return draft;
    }
    let to = MoveTo::Timed {
        start_date: start_date.clone(),
        start_time: start_time.clone(),
        end_date: end_date.clone(),
        end_time: end_time.clone(),
    };
    let zone = time::parse_zone(shown).ok();
    if let Ok(time) = time::retime_draft(&to, zone, zone, fresh) {
        draft.time = Some(time);
    }
    draft
}

async fn deliver_edit<W: Wire, H: Host>(
    to: &To<'_, W, H>,
    w: Waiting,
    mut edit: Edited,
) -> Result<Came> {
    let (mut w, fresh) = match met(to, w).await? {
        Ok(met) => met,
        Err(came) => return Ok(came),
    };
    // It became a whole repeating event, or something else PM keeps no row of.
    let Some(now) = calendar::parse_event(&w.calendar_id, &fresh) else {
        let why = super::read_only_message(ReadOnlyReason::BecameRepeating);
        return asks(to, w, Why::NotAllowed, Some(why.into()));
    };
    let now = calendar::stored_form(&now);
    if let Some(before) = &w.before {
        edit.base = settled_base(&edit, before, &now, &fresh);
    }
    edit.from_row = false;
    edit.draft = in_its_zone(&edit, &fresh);
    edit.zone_shown = None;
    let draft = edit.draft.clone();
    let answer = GuestAnswer {
        notify: w.asks.notify,
        asked: w.asks.guests.clone(),
    };
    let open = EditSession {
        target: to.target.clone(),
        base: edit.base.clone(),
        master: None,
        device_zone: None,
        meet_request: String::new(),
        opened: std::time::Instant::now(),
        from_row: false,
    };
    w.what = What::Edit(Box::new(edit));
    w.before = Some(now.clone());
    // No editor is open on it: an empty session name belongs to none.
    let outcome = if fresh.get("recurringEventId").is_some() {
        let ctx = this_only(to);
        save_series(
            &ctx,
            "",
            open,
            draft.clone(),
            Scope::This,
            None,
            answer.notify,
        )
        .await
    } else {
        save_event(to.wire, to.host, "", &open, &draft, to.editing, &answer).await
    };
    match outcome {
        WriteOutcome::Conflict { fields } if !fields.is_empty() => {
            let clashes = clashes(&fields, &with_draft(&now, &draft), &now, &draft, &fresh);
            ask(
                to,
                w,
                Asks {
                    why: Some(Why::Changed),
                    clashes,
                    met: Some(fresh),
                    ..Asks::default()
                },
            )
        }
        outcome => settled(to, w, outcome),
    }
}

/// A write to one occurrence, its choice made when it was kept.
fn this_only<'a, W, H>(to: &To<'a, W, H>) -> SeriesWrite<'a, W, H> {
    SeriesWrite {
        wire: to.wire,
        host: to.host,
        target: to.target,
        editing: to.editing,
        missing_ok: true,
        new_series_id: plan::client_event_id,
        dest: None,
    }
}

async fn deliver_delete<W: Wire, H: Host>(
    to: &To<'_, W, H>,
    w: Waiting,
    seen: &SeenSummary,
) -> Result<Came> {
    let (w, fresh) = match met(to, w).await? {
        Ok(met) => met,
        Err(came) => return Ok(came),
    };
    let answer = GuestAnswer {
        notify: w.asks.notify,
        asked: w.asks.guests.clone(),
    };
    let outcome = if fresh.get("recurringEventId").is_some() {
        let ctx = this_only(to);
        let row = &to.target.row_id;
        // Planned on the row, which a delete that waits has taken away.
        let back = w.before.clone();
        to.host.with_conn(|conn| match &back {
            Some(row) => {
                calendar::apply_write_effect(conn, &w.calendar_id, std::slice::from_ref(row), &[])
            }
            None => Ok(()),
        })?;
        let sent = match plan_held_delete(&ctx, row, seen, Scope::This, None, answer.notify).await {
            Ok((_flight, held)) => {
                send_held_series_delete(&ctx, row, seen, Scope::This, &held).await
            }
            Err(outcome) => outcome,
        };
        to.host.with_conn(|conn| show(conn, &w))?;
        sent
    } else {
        send_delete(to.wire, to.host, to.target, seen, &answer).await
    };
    match outcome {
        WriteOutcome::Gone => settled(to, w, WriteOutcome::NoChange),
        WriteOutcome::Conflict { fields } if !fields.is_empty() => ask(
            to,
            w,
            Asks {
                why: Some(Why::Changed),
                met: Some(fresh),
                ..Asks::default()
            },
        ),
        outcome => settled(to, w, outcome),
    }
}

async fn deliver_new<W: Wire, H: Host>(
    to: &To<'_, W, H>,
    mut w: Waiting,
    id: &str,
    body: Map<String, Value>,
) -> Result<Came> {
    let plan = SeriesPlan::create(
        &to.calendar.remote_calendar,
        id,
        body.clone(),
        &Own::default(),
        Some(Notify::None),
    );
    // Nobody is on it: [`body_may_wait`].
    let Some(plan) = plan.filter(|plan| plan.guests.is_none()) else {
        return asks(to, w, Why::Refused, Some(super::UNFIT.into()));
    };
    // From here on it may be there, whatever happens to PM.
    w.what = What::New {
        id: id.to_string(),
        body: body.clone(),
        sent: true,
    };
    to.host.with_conn(|conn| kept::put(conn, &w))?;
    // Told apart from an answer that got lost: without a connection nothing goes out at all.
    if let Fetched::Failed(message) = get(to.wire, &to.target.remote_calendar, id).await {
        if message == OFFLINE {
            return settled(to, w, WriteOutcome::Failed { message });
        }
    }
    let ctx = CreateWrite {
        wire: to.wire,
        host: to.host,
        target: to.calendar,
        editing: to.editing,
        new_id: plan::client_event_id,
        new_ref: super::new_create_ref,
        new_request: super::new_meet_request,
        made: std::sync::OnceLock::new(),
    };
    let token = (ctx.new_ref)();
    to.host.edit().hold_create(
        &token,
        HeldCreate {
            target: to.calendar.clone(),
            plan,
            body: body.clone(),
            posts: 0,
            at: std::time::Instant::now(),
        },
    );
    let outcome = retry_create(&ctx, &token, body).await;
    // The queue looks for it again, not a token.
    if let Ok(mut creates) = to.host.edit().creates.lock() {
        creates.remove(&token);
    }
    if matches!(outcome, WriteOutcome::Saved { .. }) {
        if let Some(uid) = ctx.made.get() {
            carry_project(to.host, &uid_of_new(id), None, uid);
        }
        // Outlook names an event itself, so PM's own row for it isn't the one that landed.
        to.host.with_conn(|conn| {
            let own = calendar::event_by_id(conn, &w.event_id)?;
            if own.is_some_and(|row| row.uid.as_deref() == Some(&uid_of_new(id))) {
                let id = std::slice::from_ref(&w.event_id);
                calendar::apply_write_effect(conn, &w.calendar_id, &[], id)?;
            }
            Ok(())
        })?;
    }
    settled(to, w, outcome)
}

/// What the person chooses between, field by field. Google's own keys are grouped as the editor has them.
fn clashes(
    keys: &[String],
    mine: &CalendarEvent,
    theirs: &CalendarEvent,
    draft: &EventPatchDraft,
    fresh: &Value,
) -> Vec<Clash> {
    let when =
        |row: &CalendarEvent| json!({ "start": row.start, "end": row.end, "all_day": row.all_day });
    let mut out: Vec<Clash> = Vec::new();
    for key in keys {
        let Some(field) = field_of(key) else {
            continue;
        };
        if out.iter().any(|c| c.field == field) {
            continue;
        }
        let of = |row: &CalendarEvent| match field {
            "summary" => json!(row.summary),
            "location" => json!(row.location),
            "description" => json!(row.description),
            "time" => when(row),
            "show_as" => json!(row.show_as),
            "visibility" => json!(row.visibility),
            _ => json!(row.color_id),
        };
        let (mine, theirs) = if field == "reminders" {
            (json!(draft.reminders), json!(patch::reminders_of(fresh)))
        } else {
            (of(mine), of(theirs))
        };
        out.push(Clash {
            field: field.into(),
            mine,
            theirs,
        });
    }
    out
}

fn field_of(key: &str) -> Option<&'static str> {
    Some(match key {
        "summary" => "summary",
        "location" => "location",
        "description" => "description",
        "start" | "end" => "time",
        "transparency" => "show_as",
        "visibility" => "visibility",
        "colorId" | "eventLabelId" => "colour",
        "reminders" => "reminders",
        _ => return None,
    })
}

// --- answers ---------------------------------------------------------------------------------------

/// What the person says to a change that waits.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "say", rename_all = "snake_case")]
pub enum Answer {
    /// Send it, as it is.
    Send,
    /// Let it go: the event is again as the service has it.
    TakeBack,
    /// For each field both sides changed, whose stays: the ones named here are the person's.
    Fields { mine: Vec<String> },
    /// The event is gone there: make it again, as a new one.
    Again,
    /// Send it, and have the people on it emailed or not.
    Notify { notify: Notify },
}

/// Take an answer. Whether there is something to send now.
pub(super) fn answer(
    host: &impl Host,
    id: &str,
    rev: i64,
    said: Answer,
    now: DateTime<Utc>,
) -> Result<bool> {
    let Some(w) = host.with_conn(|conn| kept::by_id(conn, id))? else {
        return Err(Error::Other(NOT_ASKED.into()));
    };
    let _claim = claim(host.edit(), &w.event_id)?;
    let Some(mut w) = host
        .with_conn(|conn| kept::by_id(conn, id))?
        // Except to let it go, an answer counts for what was asked.
        .filter(|w| w.rev == rev || said == Answer::TakeBack)
    else {
        return Err(Error::Other(NOT_ASKED.into()));
    };
    let asked = std::mem::take(&mut w.asks);
    match said {
        Answer::TakeBack => {
            if let What::New { sent: true, .. } = &w.what {
                // It may be there already, so letting it go is deleting it.
                let Some(row) = shown(&w, None) else {
                    return forget(host, &w, None).map(|()| false);
                };
                w.what = What::Delete {
                    seen: seen_row(&row),
                };
                w.before = Some(row);
                w.agreed(now);
                write_down(host, &w)?;
                return Ok(true);
            }
            forget(host, &w, w.before.clone().as_ref())?;
            return Ok(false);
        }
        Answer::Send => {
            if let (What::Delete { seen }, Some(met)) = (&mut w.what, &asked.met) {
                if let Some(now) = seen_of(&w.calendar_id, met) {
                    *seen = now;
                }
            }
        }
        Answer::Fields { mine } => {
            let (What::Edit(edit), Some(met)) = (&mut w.what, &asked.met) else {
                return Err(Error::Other(NOT_ASKED.into()));
            };
            for clash in &asked.clashes {
                if mine.contains(&clash.field) {
                    // Knowing what is there, the person's goes over it.
                    for key in keys_of(&clash.field) {
                        edit.base[*key] = met.get(*key).cloned().unwrap_or(Value::Null);
                    }
                } else {
                    leave(&mut edit.draft, &clash.field);
                }
            }
            if !edit.draft.names_fields() {
                forget(host, &w, w.before.clone().as_ref())?;
                return Ok(false);
            }
        }
        Answer::Again => {
            let What::Edit(edit) = &w.what else {
                return Err(Error::Other(NOT_ASKED.into()));
            };
            let change = patch::build_patch(&edit.base, &edit.draft)
                .map_err(|e| Error::Other(e.to_string()))?;
            let mut body = patched(&edit.base, &change);
            body.retain(|key, value| MADE_AGAIN.contains(&key.as_str()) && !value.is_null());
            let id = plan::client_event_id();
            forget(host, &w, None)?;
            keep_new(host, &w.calendar_id, &id, body, false, now)?;
            return Ok(true);
        }
        Answer::Notify { notify } => {
            w.agreed(now);
            w.asks.guests = asked.guests;
            w.asks.notify = Some(notify);
            write_down(host, &w)?;
            return Ok(true);
        }
    }
    w.agreed(now);
    write_down(host, &w)?;
    Ok(true)
}

/// What an event that is made again takes from the one that is gone.
const MADE_AGAIN: &[&str] = &[
    "summary",
    "location",
    "description",
    "start",
    "end",
    "transparency",
    "visibility",
    "colorId",
    "reminders",
];

fn keys_of(field: &str) -> &'static [&'static str] {
    match field {
        "summary" => &["summary"],
        "location" => &["location"],
        "description" => &["description"],
        "time" => &["start", "end"],
        "show_as" => &["transparency"],
        "visibility" => &["visibility"],
        "colour" => &["colorId", "eventLabelId"],
        "reminders" => &["reminders"],
        _ => &[],
    }
}

/// The person leaves a field as the service has it.
fn leave(draft: &mut EventPatchDraft, field: &str) {
    match field {
        "summary" => draft.summary = None,
        "location" => draft.location = None,
        "description" => draft.description = None,
        "time" => draft.time = None,
        "show_as" => draft.show_as = None,
        "visibility" => draft.visibility = None,
        "colour" => draft.colour = None,
        "reminders" => draft.reminders = None,
        _ => {}
    }
}

/// A change whose calendar isn't in PM any more, or can't be written to: it asks, with `why` for words.
pub(super) fn nowhere(host: &impl Host, mut w: Waiting, why: String) -> Result<()> {
    w.ask(Asks {
        why: Some(Why::NotAllowed),
        message: Some(why),
        ..Asks::default()
    });
    write_down(host, &w).map(|_| ())
}

pub(super) fn needs_connection() -> WriteOutcome {
    WriteOutcome::Failed {
        message: NEEDS_CONNECTION.into(),
    }
}

pub(super) fn answer_first() -> WriteOutcome {
    WriteOutcome::Failed {
        message: ANSWER_FIRST.into(),
    }
}

/// How the change of an event stands, if it has one.
pub(super) fn state_of(conn: &Connection, event_id: &str) -> Result<Option<State>> {
    Ok(kept::of_event(conn, event_id)?.map(|w| w.state))
}

pub(super) fn is_on(conn: &Connection, event_id: &str) -> Result<bool> {
    Ok(state_of(conn, event_id)?.is_some())
}

pub(super) fn any(conn: &Connection) -> Result<bool> {
    kept::any(conn)
}

// --- for the page ----------------------------------------------------------------------------------

/// A change that waits, as the calendar shows it. Nothing of the service's own ids is in it.
#[derive(Debug, Clone, Serialize)]
pub struct WaitingChange {
    id: String,
    rev: i64,
    event_id: String,
    calendar_id: String,
    /// new | edit | delete
    kind: &'static str,
    title: String,
    start: String,
    end: Option<String>,
    all_day: bool,
    /// A new repeating event, which shows only its first time until it is sent.
    repeats: bool,
    made_at: DateTime<Utc>,
    state: State,
    why: Option<Why>,
    message: Option<String>,
    clashes: Vec<Clash>,
}

fn for_the_page(w: Waiting) -> Option<WaitingChange> {
    let row = shown(&w, w.before.as_ref()).or_else(|| w.before.clone())?;
    let (kind, repeats) = match &w.what {
        What::New { body, .. } => ("new", body.contains_key("recurrence")),
        What::Edit(_) => ("edit", false),
        What::Delete { .. } => ("delete", false),
    };
    Some(WaitingChange {
        id: w.id,
        rev: w.rev,
        event_id: w.event_id,
        calendar_id: w.calendar_id,
        kind,
        title: row.summary,
        start: row.start,
        end: row.end,
        all_day: row.all_day,
        repeats,
        made_at: w.made_at,
        state: w.state,
        why: w.asks.why,
        message: w.asks.message,
        clashes: w.asks.clashes,
    })
}

pub(super) fn list(conn: &Connection) -> Result<Vec<WaitingChange>> {
    Ok(kept::all(conn)?
        .into_iter()
        .filter_map(for_the_page)
        .collect())
}

/// What is due to be sent: everything that waits, or the one named, except what was tried just now.
pub(super) fn due(
    conn: &Connection,
    only: Option<&str>,
    now: DateTime<Utc>,
) -> Result<Vec<Waiting>> {
    let rested = |w: &Waiting| {
        w.tried_at
            .is_none_or(|at| now - at >= TRY_AGAIN || at > now)
    };
    Ok(kept::all(conn)?
        .into_iter()
        .filter(|w| w.state == State::Waiting)
        .filter(|w| match only {
            Some(id) => w.event_id == id,
            None => rested(w),
        })
        .collect())
}

/// The accounts one round found out of reach.
#[derive(Default)]
pub(super) struct OutOfReach(HashSet<String>);

impl OutOfReach {
    pub(super) fn holds(&self, target: &Target) -> bool {
        self.0.contains(&target.token_key)
    }

    pub(super) fn note(&mut self, target: &Target, came: Came) {
        if came == Came::Away {
            self.0.insert(target.token_key.clone());
        }
    }
}
