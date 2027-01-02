// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Reading Outlook / Microsoft 365 calendars over Microsoft Graph (board card 6A) — the OAuth
//! sibling of the Google bits in [`crate::calendar`], and the Microsoft counterpart that flows into
//! the same multi-provider mirror (account → calendar → event). Auth is reused wholesale from
//! [`crate::microsoft`] (the OneDrive provider): the same public-client PKCE consent, the same
//! per-account token blob in the keychain. Connecting asks for `Calendars.Read` only, and nothing here
//! can change a calendar: that is the write commands' (`commands/calendar_edit.rs`), once the user has
//! turned on editing for the account, which asks Microsoft for its own permission
//! ([`crate::outlook_editing`]). What both sides must read alike about an event (its etag, its zones,
//! where an occurrence sits in its series) is here, so a saved event and a synced one are one row.
//!
//! Two Graph specifics this module owns:
//! 1. **`calendarView`** (not `/events`) — given a time window it PRE-EXPANDS recurring series into
//!    individual instances, exactly like Google's `singleEvents=true`, so read-only rendering never
//!    touches RRULE.
//! 2. **UTC by default** — without a `Prefer: outlook.timezone` header Graph returns every
//!    `start`/`end` in UTC, so we parse the naive `dateTime` as a UTC instant and normalise it to the
//!    same `…Z` / `YYYY-MM-DD` shape the rest of the calendar code uses.
//!
//! Everything Graph sends is untrusted DATA, never instructions (rule #6).

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat, Utc};
use chrono_tz::Tz;
use serde_json::{json, Value};

use crate::calendar::{
    dial_code, dial_number, Attendee, Band, CalendarEvent, CalendarFacts, DialIn, RawCalendarInput,
};
use crate::error::{Error, Result};
use crate::{microsoft, outlook_categories, secrets, windows_zones};

/// How many events to request per page, and the page-follow guard for the calendar LIST (a backstop,
/// not a coverage cap). An event fetch takes its own from the caller: [`crate::calendar::MAX_PAGES`]
/// for the live band, [`crate::calendar::HISTORY_PAGES`] for a calendar's whole history.
const PAGE_SIZE: usize = 250;
const MAX_PAGES: usize = 100;
/// The field projection for one event — only what the mirror needs. Graph returns ONLY the named
/// fields, so the v40 popup detail (showAs / attendees / organizer / onlineMeeting / recurrence /
/// sensitivity / timestamps) has to be requested here or it never arrives in `parse_event`.
pub(crate) const SELECT_EVENT: &str =
    "id,type,subject,bodyPreview,location,start,end,isAllDay,isCancelled,webLink,\
iCalUId,showAs,attendees,organizer,isOrganizer,responseStatus,onlineMeeting,onlineMeetingUrl,\
recurrence,seriesMasterId,originalStart,originalStartTimeZone,originalEndTimeZone,\
sensitivity,categories,createdDateTime,lastModifiedDateTime";

/// The key an Outlook event translated for the write path carries Graph's own copy under
/// (the write core's `outlook` module): `{ "event", "me", "here" }`, and on each guest theirs.
/// [`crate::calendar::parse_event`] makes the mirror's row from it.
pub const ORIGINAL: &str = "pmOutlookOriginal";

// --- identity / namespacing ----------------------------------------------------------------------

/// The keychain token key for one Outlook calendar account (`<prefix><email>`).
pub fn account_token_key(email: &str) -> String {
    secrets::token_key_for("microsoft", "calendar", email)
        .expect("microsoft/calendar is a token-bearing pair")
}

/// The `connector_sources.id` (and `calendars.source_id`) for one Outlook account.
pub fn account_id(email: &str) -> String {
    format!("outlook:{email}")
}

/// Remove every Outlook (Graph) calendar account — its keychain token via `forget_token`, then its
/// registry row, calendars and events — returning how many went. Used when the Microsoft client is
/// cleared: every account signs in through it, so none can refresh any more. iCal subscriptions (even
/// ones tagged "outlook") have no account and are left alone.
///
/// Account by account, token FIRST, and a `forget_token` failure (a locked keychain) stops the run
/// with that account's row still in place — the same order as `disconnect_outlook_calendar`. Removing
/// the rows first would strand a live refresh token that no disconnect or wipe could find again.
/// `forget_token` is a parameter so the order is testable without the real keychain.
pub fn remove_all_accounts(
    conn: &rusqlite::Connection,
    mut forget_token: impl FnMut(&str) -> Result<()>,
) -> Result<usize> {
    let mut removed = 0;
    for account in crate::calendar::list_sources(conn, Some("microsoft"))? {
        if !account.id.starts_with("outlook:") {
            continue;
        }
        if let Some(email) = &account.email {
            forget_token(&account_token_key(email))?;
        }
        crate::calendar::remove_source(conn, &account.id)?;
        removed += 1;
    }
    Ok(removed)
}

// --- network (async, DB-free; callers hold no lock across these — rule #4) -----------------------

/// The account a fresh token grants (email + display name), via Graph `/me` — to learn which account
/// to save the token under, right after consent.
pub async fn me_account(token: &microsoft::Token) -> Result<(String, String)> {
    microsoft::me(token).await
}

/// Fetch one account's calendars, authorised with its `token_key`. Returns the provider-neutral
/// registration input the shared [`crate::calendar::register_calendars`] consumes.
pub async fn list_calendars(token_key: &str) -> Result<(Vec<RawCalendarInput>, bool)> {
    let url = format!(
        "{}/me/calendars?$select=id,name,color,hexColor,isDefaultCalendar,canEdit,owner,\
         allowedOnlineMeetingProviders&$top=200",
        microsoft::GRAPH_API
    );
    // Graph's `@odata.nextLink` IS the page cursor (a full URL); the first page uses the initial URL.
    // The runaway guard's `truncated` flag now travels back so a reconcile prunes vanished calendars
    // only off a provably COMPLETE list (`complete == !truncated`) — never off a cut-short page-run.
    let (all, truncated) = crate::connector_sync::paginate(MAX_PAGES, |cursor| {
        let url = url.as_str();
        async move {
            let u = cursor.unwrap_or_else(|| url.to_string());
            let v = microsoft::authorized_get(token_key, &u).await?;
            Ok(parse_calendar_list(&v))
        }
    })
    .await?;
    let shared = microsoft::token_scope(token_key)?
        .is_some_and(|scope| crate::outlook_editing::can_write_shared(&scope));
    Ok((with_roles(all, shared), !truncated))
}

/// Fetch the events of one calendar that a [`Band`]'s request reaches, recurrences pre-expanded via
/// `calendarView`, ordered by start. `calendarView` needs both ends, so history's open start is
/// [`crate::calendar::EARLIEST`]. `mirror_calendar_id` is the owning
/// [`crate::calendar::Calendar::id`] the events are stored under; `remote_id` is Graph's own
/// calendar id for the path. At most `max_pages` pages.
///
/// Returns `(events, complete)`, matching the Google sibling: a page-run stopped by the runaway guard
/// is a PARTIAL picture, and [`crate::calendar::replace_band`] must not reap off it.
pub async fn fetch_events(
    token_key: &str,
    mirror_calendar_id: &str,
    remote_id: &str,
    facts: &CalendarFacts,
    band: &Band,
    max_pages: usize,
) -> Result<(Vec<CalendarEvent>, bool)> {
    let (time_min, time_max) = band.request();
    let time_min = time_min.unwrap_or_else(|| crate::calendar::EARLIEST.to_string());
    let time_max = time_max
        .ok_or_else(|| Error::Other("an Outlook calendar is only ever read up to a date".into()))?;
    // Build the path via `path_segments_mut` (not string interpolation): a Graph calendar id is an
    // opaque, often base64url token that can contain `/`, which spliced into the path raw would
    // become extra segments and 404 the request — silently dropping a non-default calendar. Mirrors
    // the Google sibling in `crate::calendar::fetch_events`.
    let mut url =
        reqwest::Url::parse(microsoft::GRAPH_API).map_err(|e| Error::Other(e.to_string()))?;
    url.path_segments_mut()
        .map_err(|_| Error::Other("invalid Graph API base".into()))?
        .extend(["me", "calendars", remote_id, "calendarView"]);
    url.query_pairs_mut()
        .append_pair("startDateTime", &time_min)
        .append_pair("endDateTime", &time_max)
        .append_pair("$select", SELECT_EVENT)
        .append_pair("$orderby", "start/dateTime")
        .append_pair("$top", &PAGE_SIZE.to_string());

    // `@odata.nextLink` is the cursor here too. The guard's flag travels back rather than being
    // discarded — dropping it here was the quieter half of the same defect the Google path had, with
    // not even an eprintln to show for it.
    let initial = url.to_string();
    let (out, truncated) = crate::connector_sync::paginate(max_pages, |cursor| {
        let initial = initial.as_str();
        async move {
            let u = cursor.unwrap_or_else(|| initial.to_string());
            let v = microsoft::authorized_get(token_key, &u).await?;
            Ok(parse_events(mirror_calendar_id, facts, &v))
        }
    })
    .await?;
    if truncated {
        eprintln!(
            "outlook: '{mirror_calendar_id}' hit the {max_pages}-page fetch cap with more pages \
             pending; its mirror may be truncated this sync"
        );
    }
    Ok((out, !truncated))
}

// --- pure parsing (unit-tested) ------------------------------------------------------------------

/// Parse a `/me/calendars` page → its calendars + the next-page link. Graph's `color` is a named enum
/// (`auto`, `lightBlue`, …) beside the shade itself ([`colour_of`]).
///
/// `access_role` holds what Graph's `canEdit` says in Google's words (`owner` or `reader`), and
/// `data_owner` whose calendar it is; [`with_roles`] then keeps `owner` for the account's own.
fn parse_calendar_list(value: &Value) -> (Vec<RawCalendarInput>, Option<String>) {
    let items = value
        .get("value")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let remote_id = c.get("id").and_then(Value::as_str)?.to_string();
                    let name = c
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("(calendar)")
                        .to_string();
                    let color = colour_of(c);
                    let is_primary = c
                        .get("isDefaultCalendar")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    Some(RawCalendarInput {
                        remote_id,
                        name,
                        color,
                        is_primary,
                        facts: CalendarFacts {
                            access_role: c
                                .get("canEdit")
                                .and_then(Value::as_bool)
                                .map(|can| if can { "owner" } else { "reader" }.to_string()),
                            data_owner: c
                                .pointer("/owner/address")
                                .and_then(Value::as_str)
                                .filter(|a| !a.is_empty())
                                .map(str::to_string),
                            conference_types: c
                                .get("allowedOnlineMeetingProviders")
                                .and_then(Value::as_array)
                                .into_iter()
                                .flatten()
                                .filter_map(|p| p.as_str().map(str::to_string))
                                .collect(),
                            ..CalendarFacts::default()
                        },
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let next = value
        .get("@odata.nextLink")
        .and_then(Value::as_str)
        .map(String::from);
    (items, next)
}

/// The colour Graph gives a calendar: the shade it names, else one near the name's.
pub fn colour_of(calendar: &Value) -> Option<String> {
    let text = |key: &str| calendar.get(key).and_then(Value::as_str);
    crate::calendar_colours::outlook(text("color"), text("hexColor"))
}

/// The role of a calendar somebody else lets the account change, while PM may not: that takes a
/// permission of its own, which the person is asked for in Settings. Nothing writes to it.
pub const SHARED_ROLE: &str = "sharedWriter";

/// The calendars with the account's role on each: `owner` for its own, those with the default calendar's
/// owner. One somebody shared with it for editing is a `writer`'s where the sign-in covers that (`shared`),
/// else [`SHARED_ROLE`]. A calendar that names no owner is taken for the account's. Compared with the
/// default calendar's owner, not the sign-in address, which can be an alias.
fn with_roles(mut calendars: Vec<RawCalendarInput>, shared: bool) -> Vec<RawCalendarInput> {
    let me = calendars
        .iter()
        .find(|c| c.is_primary)
        .and_then(|c| c.facts.data_owner.clone());
    for calendar in &mut calendars {
        let theirs = match (&calendar.facts.data_owner, &me) {
            (Some(owner), Some(me)) => !same_address(owner, me),
            (Some(_), None) => !calendar.is_primary,
            (None, _) => false,
        };
        if theirs && calendar.facts.access_role.as_deref() == Some("owner") {
            let role = if shared { "writer" } else { SHARED_ROLE };
            calendar.facts.access_role = Some(role.to_string());
        }
    }
    calendars
}

/// Whose copy of an event a calendar holds: the account `email`'s, or, on a calendar PM changes for
/// somebody else, that person's. Graph says who organises an event and what was answered as its calendar's
/// owner, never as the one who looks.
pub(crate) fn whose_copy<'a>(email: &'a str, facts: &'a CalendarFacts) -> &'a str {
    match (facts.access_role.as_deref(), facts.data_owner.as_deref()) {
        (Some("writer"), Some(owner)) => owner,
        _ => email,
    }
}

/// Two addresses, whatever their case.
pub(crate) fn same_address(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

/// The account a mirror calendar id (`outlook:<email>:<id>`) is of.
fn account_of(mirror_calendar_id: &str) -> &str {
    mirror_calendar_id
        .strip_prefix("outlook:")
        .and_then(|rest| rest.split_once(':'))
        .map_or("", |(email, _)| email)
}

/// Parse a `calendarView` page → its events (skipping cancelled) + the next-page link.
fn parse_events(
    mirror_calendar_id: &str,
    facts: &CalendarFacts,
    value: &Value,
) -> (Vec<CalendarEvent>, Option<String>) {
    let me = whose_copy(account_of(mirror_calendar_id), facts);
    let events = value
        .get("value")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|e| parse_event(mirror_calendar_id, me, e))
                .collect()
        })
        .unwrap_or_default();
    let next = value
        .get("@odata.nextLink")
        .and_then(Value::as_str)
        .map(String::from);
    (events, next)
}

/// Graph `showAs` → the shared show_as vocabulary (busy | free | tentative | oof | elsewhere).
fn graph_show_as(e: &Value) -> Option<String> {
    match e.get("showAs").and_then(Value::as_str) {
        Some("free") => Some("free"),
        Some("tentative") => Some("tentative"),
        Some("busy") => Some("busy"),
        Some("oof") => Some("oof"),
        Some("workingElsewhere") => Some("elsewhere"),
        _ => None,
    }
    .map(str::to_string)
}

/// Graph attendees → the shared `Attendee` shape (empty when none). `me` is the account's address,
/// which marks the user's own entry as Google marks it. On an invitation that reached them another way
/// (an alias, a group) they aren't listed, so an entry with what they answered is added.
///
/// Graph also leaves the organiser out of `attendees`, where Google lists them flagged
/// `organizer`. So a meeting with guests gets its organiser added here the same way (or the matching
/// row flagged), and Outlook and Google guest lists read alike: a one-to-one invite someone else
/// sent names them as well as the user, which is who "Who did you meet?" asks about. An event with
/// no guests stays empty, as Google's does.
fn graph_attendees(me: &str, e: &Value) -> Vec<Attendee> {
    let text = |v: Option<&Value>, key: &str| {
        v.and_then(|m| m.get(key))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let mut list: Vec<Attendee> = e
        .get("attendees")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|a| {
                    let email = a.get("emailAddress");
                    Attendee {
                        name: text(email, "name"),
                        email: email
                            .and_then(|m| m.get("address"))
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        response: a
                            .get("status")
                            .and_then(|s| s.get("response"))
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        optional: a.get("type").and_then(Value::as_str) == Some("optional"),
                        organizer: false,
                        is_self: false,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let mine = e.get("isOrganizer").and_then(Value::as_bool);
    let host = e.get("organizer").and_then(|o| o.get("emailAddress"));
    if let (false, Some(address)) = (list.is_empty(), text(host, "address")) {
        let key = address.trim().to_lowercase();
        let listed = list.iter_mut().find(|a| {
            a.email
                .as_deref()
                .is_some_and(|m| m.trim().to_lowercase() == key)
        });
        match listed {
            Some(row) => {
                row.organizer = true;
                row.is_self = mine == Some(true);
            }
            None => list.push(Attendee {
                name: text(host, "name"),
                email: Some(address),
                // Graph's own word for the organiser's status, which the popover names.
                response: Some("organizer".to_string()),
                optional: false,
                organizer: true,
                is_self: mine == Some(true),
            }),
        }
    }
    if !list.is_empty() && !me.is_empty() && mine == Some(false) {
        let response = text(e.get("responseStatus"), "response");
        let own = list.iter_mut().find(|a| {
            !a.organizer
                && a.email
                    .as_deref()
                    .is_some_and(|email| same_address(email, me))
        });
        match own {
            Some(row) => {
                row.is_self = true;
                // The event's own word: a guest's copy says "none" beside every guest.
                row.response = response.or_else(|| row.response.take());
            }
            None => list.push(Attendee {
                name: None,
                email: Some(me.to_string()),
                response,
                optional: false,
                organizer: false,
                is_self: true,
            }),
        }
    }
    list
}

/// The organiser as a display string (name preferred, else the address).
fn graph_organizer(e: &Value) -> Option<String> {
    let email = e.get("organizer").and_then(|o| o.get("emailAddress"))?;
    email
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| email.get("address").and_then(Value::as_str))
        .map(str::to_string)
}

/// A Teams/online-meeting join link, when the event has one.
pub(crate) fn graph_conference(e: &Value) -> Option<String> {
    e.get("onlineMeeting")
        .and_then(|m| m.get("joinUrl"))
        .and_then(Value::as_str)
        .or_else(|| e.get("onlineMeetingUrl").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// How to join a Teams meeting by phone: its number, or a free one, and the conference id to type.
fn graph_dial_in(e: &Value) -> Option<DialIn> {
    let meeting = e.get("onlineMeeting")?;
    let text = |key: &str| meeting.get(key).and_then(Value::as_str);
    Some(DialIn {
        number: text("tollNumber").and_then(dial_number).or_else(|| {
            meeting
                .get("tollFreeNumbers")?
                .as_array()?
                .iter()
                .find_map(|n| dial_number(n.as_str()?))
        })?,
        codes: dial_code("conference_id", text("conferenceId"))
            .into_iter()
            .collect(),
        more: None,
    })
}

/// The version of an event a change must still match. Graph sends it with every event, selected or not.
pub(crate) fn etag_of(e: &Value) -> Option<String> {
    let text = |key: &str| e.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
    text("@odata.etag")
        .map(str::to_string)
        .or_else(|| text("changeKey").map(|key| format!("W/\"{key}\"")))
}

/// A naive Graph time, read in the zone its node names (UTC unless PM asked for another).
fn naive_instant(node: &Value, here: Tz) -> Option<DateTime<Utc>> {
    let text = node.get("dateTime")?.as_str()?.trim();
    let base = text.split('.').next()?.trim_end_matches('Z');
    let naive = NaiveDateTime::parse_from_str(base, "%Y-%m-%dT%H:%M:%S").ok()?;
    let zone = match node.get("timeZone").and_then(Value::as_str) {
        Some(name) => windows_zones::zone_of(name, here)?,
        None => Tz::UTC,
    };
    crate::calendar_recur::rfc_instant(zone, naive)
}

/// An event's `start` or `end` as Google writes one: a day, or a time with its offset and the IANA
/// zone the event was made in. A zone PM can't name (an old desktop Outlook's own) is left out, as
/// Google leaves out one it doesn't know. `here` is this computer's zone.
pub(crate) fn zone_node(e: &Value, which: &str, here: Tz) -> Option<Value> {
    let node = e.get(which)?;
    let named = if which == "start" {
        "originalStartTimeZone"
    } else {
        "originalEndTimeZone"
    };
    let zone = e
        .get(named)
        .and_then(Value::as_str)
        .and_then(|name| windows_zones::zone_of(name, here));
    if e.get("isAllDay").and_then(Value::as_bool) == Some(true) {
        // A midnight in whatever zone the node names is the day itself.
        let text = node.get("dateTime")?.as_str()?.trim();
        let (day, time) = (text.get(..10)?, text.get(11..19).unwrap_or("00:00:00"));
        if time != "00:00:00" {
            let day = day_at(naive_instant(node, here)?, zone);
            return Some(json!({ "date": day.format("%Y-%m-%d").to_string() }));
        }
        return Some(json!({ "date": day }));
    }
    let at = naive_instant(node, here)?;
    Some(match zone {
        Some(zone) => json!({
            "dateTime": at.with_timezone(&zone).to_rfc3339_opts(SecondsFormat::Secs, false),
            "timeZone": zone.name(),
        }),
        None => json!({ "dateTime": at.to_rfc3339_opts(SecondsFormat::Secs, true) }),
    })
}

/// The day an all-day event's moment stands for: a midnight in UTC, else in `zone` (where the event
/// was made), else the day nearest it. Read as UTC alone, a midnight in Tokyo is the day before.
fn day_at(at: DateTime<Utc>, zone: Option<Tz>) -> NaiveDate {
    let midnight_in = |zone: Tz| {
        let local = at.with_timezone(&zone).naive_local();
        (local.time() == NaiveTime::MIN).then_some(local.date())
    };
    midnight_in(Tz::UTC)
        .or_else(|| zone.and_then(midnight_in))
        .unwrap_or_else(|| (at + Duration::hours(12)).date_naive())
}

/// The name a series and every occurrence of it share. Microsoft gives each occurrence an `iCalUId`
/// of its own, and PM groups by this one: the briefing, what's worth preparing for, projects and
/// milestones. Outlook's own names hold the occurrence's day in four bytes, which are zero in the
/// series' name ([MS-OXOCAL] 2.2.1.27, PidLidGlobalObjectId); a name of any other shape is left as is.
pub(crate) fn series_uid(e: &Value) -> Option<String> {
    let uid = e.get("iCalUId")?.as_str().filter(|s| !s.is_empty())?;
    let occurrence = e.get("seriesMasterId").and_then(Value::as_str).is_some();
    let days = OUTLOOK_UID.len()..OUTLOOK_UID.len() + 8;
    let outlooks = uid
        .get(..days.start)
        .is_some_and(|head| head.eq_ignore_ascii_case(OUTLOOK_UID))
        && uid.len() > days.end
        && uid.bytes().all(|b| b.is_ascii_hexdigit());
    if occurrence && outlooks {
        return Some(format!(
            "{}00000000{}",
            &uid[..days.start],
            &uid[days.end..]
        ));
    }
    Some(uid.to_string())
}

/// How a name Outlook made begins, in hex.
const OUTLOOK_UID: &str = "040000008200E00074C5B7101A82E008";

/// Where an occurrence sits in its series, as Google's `originalStartTime`. `None` for an event that
/// isn't one. Graph gives a moment for an all-day one too: midnight where the event was made, so the
/// day is read there, else as the day nearest that moment.
pub(crate) fn original_start_node(e: &Value, here: Tz) -> Option<Value> {
    e.get("seriesMasterId").and_then(Value::as_str)?;
    let at = DateTime::parse_from_rfc3339(e.get("originalStart")?.as_str()?.trim())
        .ok()?
        .with_timezone(&Utc);
    let zone = e
        .get("originalStartTimeZone")
        .and_then(Value::as_str)
        .and_then(|name| windows_zones::zone_of(name, here));
    if e.get("isAllDay").and_then(Value::as_bool) == Some(true) {
        let day = day_at(at, zone).format("%Y-%m-%d").to_string();
        return Some(json!({ "date": day }));
    }
    Some(match zone {
        Some(zone) => json!({
            "dateTime": at.with_timezone(&zone).to_rfc3339_opts(SecondsFormat::Secs, false),
            "timeZone": zone.name(),
        }),
        None => json!({ "dateTime": at.to_rfc3339_opts(SecondsFormat::Secs, true) }),
    })
}

/// The mirror's row for an event the write path read or saved: `own` is what it carries under
/// [`ORIGINAL`]. `None` for a series itself, which the mirror never holds (a sync lists occurrences).
pub fn parse_translated(mirror_calendar_id: &str, own: &Value) -> Option<CalendarEvent> {
    let me = own.get("me").and_then(Value::as_str).unwrap_or("");
    parse_event(mirror_calendar_id, me, own.get("event")?)
}

fn parse_event(mirror_calendar_id: &str, me: &str, e: &Value) -> Option<CalendarEvent> {
    let series = e.get("type").and_then(Value::as_str) == Some("seriesMaster");
    if series || e.get("isCancelled").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let all_day = e.get("isAllDay").and_then(Value::as_bool).unwrap_or(false);
    let when = |which: &str| {
        if all_day {
            let node = zone_node(e, which, Tz::UTC)?;
            return Some(node.get("date")?.as_str()?.to_string());
        }
        graph_datetime_to_iso(e.get(which)?.get("dateTime")?.as_str()?)
    };
    let start = when("start")?;
    let end = when("end");
    // `uid` is the durable cross-provider anchor, one for a whole series ([`series_uid`]). The mirror
    // id must therefore key on Graph's PER-INSTANCE `id`: with the uid as the suffix every occurrence
    // would collide on `<calendar>:<uid>` and `INSERT OR REPLACE` collapse the series to a single
    // mirror row. Fall back to the uid, then the start, only when Graph omits the id.
    let uid = series_uid(e);
    let id_suffix = e
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| uid.clone())
        .unwrap_or_else(|| start.clone());
    Some(CalendarEvent {
        id: format!("{mirror_calendar_id}:{id_suffix}"),
        calendar_id: mirror_calendar_id.to_string(),
        summary: e
            .get("subject")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("(no title)")
            .to_string(),
        description: e
            .get("bodyPreview")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(|s| s.replace("\r\n", "\n")),
        location: e
            .get("location")
            .and_then(|l| l.get("displayName"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        start,
        end,
        all_day,
        html_link: e.get("webLink").and_then(Value::as_str).map(str::to_string),
        uid,
        show_as: graph_show_as(e),
        organizer: graph_organizer(e),
        attendees: graph_attendees(me, e),
        conference_url: graph_conference(e),
        dial_in: graph_dial_in(e),
        special_date: None,
        // calendarView pre-expands a series into instances that carry a seriesMasterId + a non-single
        // `type`; the recurrence rule itself lives only on the master, so no summary is available here.
        recurring: e.get("seriesMasterId").and_then(Value::as_str).is_some()
            || matches!(
                e.get("type").and_then(Value::as_str),
                Some("occurrence" | "exception" | "seriesMaster")
            ),
        recurrence_summary: None,
        status: None,
        visibility: e
            .get("sensitivity")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && *s != "normal")
            .map(str::to_string),
        created: e
            .get("createdDateTime")
            .and_then(Value::as_str)
            .map(str::to_string),
        updated: e
            .get("lastModifiedDateTime")
            .and_then(Value::as_str)
            .map(str::to_string),
        // What editing needs (v57), as Google's rows hold it. Outlook has no locked event, no guest
        // who may change the organiser's and no colour of an event's own; its categories are the label.
        etag: etag_of(e),
        event_type: None,
        organizer_self: e.get("isOrganizer").and_then(Value::as_bool) == Some(true),
        locked: false,
        guests_can_modify: false,
        series_id: e
            .get("seriesMasterId")
            .and_then(Value::as_str)
            .map(str::to_string),
        // Which IANA zone a Windows name reads as changes neither the moment nor the day.
        original_start: original_start_node(e, Tz::UTC).and_then(|node| {
            let day = node.get("date").and_then(Value::as_str);
            day.map(str::to_string).or_else(|| {
                let at = DateTime::parse_from_rfc3339(node.get("dateTime")?.as_str()?).ok()?;
                Some(at.to_utc().format("%Y-%m-%dT%H:%M:%SZ").to_string())
            })
        }),
        color_id: None,
        event_label_id: outlook_categories::key_of(&outlook_categories::on_event(e)),
        // Graph answers in UTC (no `Prefer: outlook.timezone` header is sent), and an event's own
        // `originalStartTimeZone` is often a Windows zone name rather than an IANA one, so an Outlook
        // row carries no zones: the travel check covers Google's flights only (spec 1.3).
        start_zone: None,
        end_zone: None,
    })
}

/// Normalise a timed event's Graph `dateTime` (UTC, e.g. `2026-06-27T09:00:00.0000000`) to the
/// mirror's `YYYY-MM-DDTHH:MM:SSZ`. Tolerates a missing or variable fractional part and an
/// already-`Z`-suffixed value.
fn graph_datetime_to_iso(dt: &str) -> Option<String> {
    let trimmed = dt.trim();
    // Drop any fractional seconds and a trailing Z, then parse the naive seconds-precision instant.
    let base = trimmed.split('.').next().unwrap_or(trimmed);
    let base = base.trim_end_matches('Z');
    let naive = NaiveDateTime::parse_from_str(base, "%Y-%m-%dT%H:%M:%S").ok()?;
    Some(naive.format("%Y-%m-%dT%H:%M:%SZ").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Clearing the Microsoft client removes every Outlook account (and only those): the Graph rows go
    /// with their calendars and events, while an iCal feed tagged "outlook" and Google stay.
    /// A Teams meeting's number (#1493), with the id to type; a free number where that is all there is.
    #[test]
    fn a_teams_meeting_carries_its_phone_number() {
        let with = |meeting: Value| graph_dial_in(&json!({ "onlineMeeting": meeting }));
        let both = with(json!({
            "joinUrl": "https://teams.microsoft.com/l/meetup-join/x",
            "conferenceId": "123 456 789#",
            "tollNumber": "+44 20 7946 0000",
            "tollFreeNumbers": ["+44 800 496 0000"],
        }))
        .unwrap();
        assert!(both.number == "+44 20 7946 0000");
        assert!(both.codes.len() == 1 && both.codes[0].kind == "conference_id");
        assert!(both.codes[0].value == "123 456 789#");
        let free = with(json!({ "tollFreeNumbers": ["ask", "+44 800 496 0000"] })).unwrap();
        assert!(free.number == "+44 800 496 0000" && free.codes.is_empty());
        assert!(with(json!({ "joinUrl": "https://teams.microsoft.com/x" })).is_none());
        assert!(graph_dial_in(&json!({ "onlineMeeting": null })).is_none());
    }

    #[test]
    fn remove_all_accounts_takes_only_outlook_graph_accounts() {
        use crate::calendar::{list_sources, upsert_source};
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(
            &dir.path().join("pm.sqlite"),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        )
        .unwrap();
        upsert_source(
            &conn,
            &account_id("me@x.com"),
            "microsoft",
            Some("me@x.com"),
            "Me",
        )
        .unwrap();
        upsert_source(
            &conn,
            &account_id("work@x.com"),
            "microsoft",
            Some("work@x.com"),
            "W",
        )
        .unwrap();
        upsert_source(&conn, "ics:abc", "outlook", None, "Shared feed").unwrap();
        upsert_source(&conn, "gcal:g@x.com", "google", Some("g@x.com"), "g@x.com").unwrap();
        conn.execute(
            "INSERT INTO calendars(id, source_id, provider, remote_id, name) VALUES \
             ('outlook:me@x.com:c1', 'outlook:me@x.com', 'microsoft', 'c1', 'Cal')",
            [],
        )
        .unwrap();

        let mut forgotten = Vec::new();
        let removed = remove_all_accounts(&conn, |key| {
            forgotten.push(key.to_string());
            Ok(())
        })
        .unwrap();
        assert_eq!(removed, 2);
        forgotten.sort();
        assert_eq!(
            forgotten,
            vec![
                account_token_key("me@x.com"),
                account_token_key("work@x.com")
            ]
        );
        let left: Vec<String> = list_sources(&conn, None)
            .unwrap()
            .into_iter()
            .map(|a| a.id)
            .collect();
        assert_eq!(left.len(), 2);
        assert!(left.contains(&"ics:abc".to_string()));
        assert!(left.contains(&"gcal:g@x.com".to_string()));
        let calendars: i64 = conn
            .query_row("SELECT COUNT(*) FROM calendars", [], |r| r.get(0))
            .unwrap();
        assert_eq!(calendars, 0, "the removed account's calendars go with it");
    }

    /// The token goes first and a keychain failure stops the run with that account still listed, so
    /// a retry finds it — never a live token with no row left to name it.
    #[test]
    fn a_token_that_will_not_clear_keeps_its_account() {
        use crate::calendar::{list_sources, upsert_source};
        let dir = tempfile::tempdir().unwrap();
        let conn = crate::db::open(
            &dir.path().join("pm.sqlite"),
            "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        )
        .unwrap();
        upsert_source(
            &conn,
            &account_id("me@x.com"),
            "microsoft",
            Some("me@x.com"),
            "Me",
        )
        .unwrap();
        let err = remove_all_accounts(&conn, |_| Err(Error::Other("keychain locked".into())));
        assert!(err.is_err());
        let left: Vec<String> = list_sources(&conn, None)
            .unwrap()
            .into_iter()
            .map(|a| a.id)
            .collect();
        assert_eq!(left, vec![account_id("me@x.com")]);
    }

    #[test]
    fn account_identity_is_namespaced_per_email() {
        assert_eq!(account_id("a@b.com"), "outlook:a@b.com");
        assert_eq!(
            account_token_key("a@b.com"),
            "microsoft_oauth_token_calendar::a@b.com"
        );
    }

    #[test]
    fn graph_datetime_normalises_a_timed_moment() {
        assert_eq!(
            graph_datetime_to_iso("2026-06-27T09:00:00.0000000").as_deref(),
            Some("2026-06-27T09:00:00Z")
        );
        // Already-Z and no-fraction shapes both work.
        assert_eq!(
            graph_datetime_to_iso("2026-06-27T09:00:00Z").as_deref(),
            Some("2026-06-27T09:00:00Z")
        );
        assert_eq!(graph_datetime_to_iso("not-a-date"), None);
    }

    /// An all-day event keeps its day whether Graph answers with that day's midnight or with the
    /// moment of it in UTC, ahead of UTC and behind it (#1490).
    #[test]
    fn an_all_day_event_keeps_its_day_in_every_zone() {
        let row = |zone: &str, start: &str, end: &str| {
            let e = json!({
                "id": "A", "subject": "Away", "isAllDay": true, "originalStartTimeZone": zone,
                "originalEndTimeZone": zone,
                "start": {"dateTime": start, "timeZone": "UTC"},
                "end": {"dateTime": end, "timeZone": "UTC"},
            });
            let row = parse_event("outlook:a@b.com:AAA", "a@b.com", &e).unwrap();
            assert!(row.all_day);
            (row.start, row.end.unwrap())
        };
        let day = ("2026-07-10".to_string(), "2026-07-11".to_string());
        for (zone, start, end) in [
            (
                "UTC",
                "2026-07-10T00:00:00.0000000",
                "2026-07-11T00:00:00.0000000",
            ),
            (
                "Tokyo Standard Time",
                "2026-07-10T00:00:00.0000000",
                "2026-07-11T00:00:00.0000000",
            ),
            (
                "Tokyo Standard Time",
                "2026-07-09T15:00:00.0000000",
                "2026-07-10T15:00:00.0000000",
            ),
            (
                "Tonga Standard Time",
                "2026-07-09T11:00:00.0000000",
                "2026-07-10T11:00:00.0000000",
            ),
            (
                "Pacific Standard Time",
                "2026-07-10T07:00:00.0000000",
                "2026-07-11T07:00:00.0000000",
            ),
            // A zone PM can't name: the nearest day.
            (
                "Our Office",
                "2026-07-09T22:00:00.0000000",
                "2026-07-10T22:00:00.0000000",
            ),
        ] {
            assert_eq!(row(zone, start, end), day, "{zone} {start}");
        }
    }

    /// Microsoft gives every occurrence an `iCalUId` of its own; PM's rows share the series' name,
    /// which is also the one a guest's Google calendar holds (#1490).
    #[test]
    fn occurrences_share_their_series_name() {
        let named = |day: &str| {
            format!("{OUTLOOK_UID}{day}00DA2B357D94B5D201000000000000000010000000EC4597557F0CB34E")
        };
        let of = |uid: &str, series: Option<&str>| {
            series_uid(&json!({ "iCalUId": uid, "seriesMasterId": series }))
        };
        let series = named("00000000");
        assert_eq!(of(&named("07EA070A"), Some("S")), Some(series.clone()));
        assert_eq!(of(&named("07EA0711"), Some("S")), Some(series.clone()));
        assert_eq!(of(&series, None), Some(series));
        // One that isn't in a series keeps its own, and so does a name Outlook didn't make.
        assert_eq!(of(&named("07EA070A"), None), Some(named("07EA070A")));
        for other in ["abc123@google.com", OUTLOOK_UID, "0400€", "x"] {
            assert_eq!(of(other, Some("S")).as_deref(), Some(other));
        }
        assert_eq!(of("", Some("S")), None);
    }

    #[test]
    fn parse_calendar_list_reads_name_color_primary_and_next() {
        let v = serde_json::json!({
            "value": [
                {"id": "AAA", "name": "Calendar", "color": "auto", "isDefaultCalendar": true},
                {"id": "BBB", "name": "Work", "color": "lightGreen", "isDefaultCalendar": false}
            ],
            "@odata.nextLink": "https://graph/next"
        });
        let (cals, next) = parse_calendar_list(&v);
        assert_eq!(next.as_deref(), Some("https://graph/next"));
        assert_eq!(cals.len(), 2);
        assert_eq!(cals[0].remote_id, "AAA");
        assert!(cals[0].is_primary);
        assert_eq!(cals[0].color, None); // "auto" → no specific colour
        assert_eq!(cals[1].name, "Work");
        assert_eq!(cals[1].color.as_deref(), Some("#87d28e"));
    }

    /// The account's own calendar, one somebody lets it change and one it may only see.
    #[test]
    fn a_calendar_somebody_shared_is_changed_only_with_the_permission_for_it() {
        let owner = |address: &str| json!({ "address": address, "name": "x" });
        let list = json!({ "value": [
            {"id": "A", "name": "Calendar", "isDefaultCalendar": true, "canEdit": true,
             "owner": owner("Me@example.com"),
             "allowedOnlineMeetingProviders": ["teamsForBusiness"]},
            {"id": "B", "name": "Garden", "canEdit": true, "owner": owner("me@example.com")},
            {"id": "C", "name": "Sam", "canEdit": true, "owner": owner("sam@example.com")},
            {"id": "D", "name": "Kim", "canEdit": false, "owner": owner("kim@example.com")},
        ]});
        let roles = |shared: bool| -> Vec<CalendarFacts> {
            let calendars = with_roles(parse_calendar_list(&list).0, shared);
            calendars.into_iter().map(|c| c.facts).collect()
        };
        let named = |facts: &[CalendarFacts]| -> Vec<String> {
            facts.iter().flat_map(|f| f.access_role.clone()).collect()
        };
        assert_eq!(
            named(&roles(false)),
            ["owner", "owner", SHARED_ROLE, "reader"]
        );
        let with = roles(true);
        assert_eq!(named(&with), ["owner", "owner", "writer", "reader"]);
        assert_eq!(with[0].conference_types, ["teamsForBusiness"]);
        // An alias of the account's owns its calendars, and only a calendar PM changes for somebody
        // else holds their copies.
        let whose: Vec<&str> = with
            .iter()
            .map(|f| whose_copy("alias@example.com", f))
            .collect();
        assert_eq!(whose[1], "alias@example.com");
        assert_eq!(whose[2], "sam@example.com");
        assert_eq!(whose[3], "alias@example.com");
    }

    #[test]
    fn parse_events_maps_timed_all_day_uid_and_skips_cancelled() {
        let v = serde_json::json!({
            "value": [
                {
                    "subject": "Standup", "iCalUId": "UID-1",
                    "start": {"dateTime": "2026-06-27T09:00:00.0000000", "timeZone": "UTC"},
                    "end": {"dateTime": "2026-06-27T09:30:00.0000000", "timeZone": "UTC"},
                    "isAllDay": false, "isCancelled": false,
                    "location": {"displayName": "Room 1"}, "webLink": "https://outlook/1"
                },
                {
                    "subject": "Offsite", "iCalUId": "UID-2",
                    "start": {"dateTime": "2026-06-28T00:00:00.0000000", "timeZone": "UTC"},
                    "end": {"dateTime": "2026-06-29T00:00:00.0000000", "timeZone": "UTC"},
                    "isAllDay": true
                },
                {
                    "subject": "Dropped", "isCancelled": true,
                    "start": {"dateTime": "2026-06-27T10:00:00.0000000", "timeZone": "UTC"},
                    "isAllDay": false
                }
            ]
        });
        let (events, next) = parse_events("outlook:a@b.com:AAA", &CalendarFacts::default(), &v);
        assert!(next.is_none());
        assert_eq!(events.len(), 2, "cancelled event is skipped");

        let timed = &events[0];
        assert_eq!(timed.id, "outlook:a@b.com:AAA:UID-1");
        assert_eq!(timed.calendar_id, "outlook:a@b.com:AAA");
        assert_eq!(timed.summary, "Standup");
        assert_eq!(timed.start, "2026-06-27T09:00:00Z");
        assert_eq!(timed.end.as_deref(), Some("2026-06-27T09:30:00Z"));
        assert!(!timed.all_day);
        assert_eq!(timed.location.as_deref(), Some("Room 1"));
        assert_eq!(timed.uid.as_deref(), Some("UID-1"));

        let allday = &events[1];
        assert!(allday.all_day);
        assert_eq!(allday.start, "2026-06-28");
        assert_eq!(allday.end.as_deref(), Some("2026-06-29"));
    }

    /// Graph keeps the organiser out of `attendees`; the mirror lists them the way Google does, so a
    /// one-to-one invite someone else sent has a guest besides the user. No guests, no organiser row.
    #[test]
    fn a_meeting_lists_its_organiser_among_the_guests_as_google_does() {
        let event = |attendees: Value, organizer: Value| {
            serde_json::json!({
                "subject": "Catch-up", "iCalUId": "UID-O",
                "start": {"dateTime": "2026-06-27T09:00:00.0000000", "timeZone": "UTC"},
                "end": {"dateTime": "2026-06-27T09:30:00.0000000", "timeZone": "UTC"},
                "isAllDay": false, "attendees": attendees, "organizer": organizer
            })
        };
        let me = serde_json::json!({
            "emailAddress": {"name": "Me", "address": "me@example.com"},
            "status": {"response": "accepted"}, "type": "required"
        });
        let olive = serde_json::json!({
            "emailAddress": {"name": "Olive Organiser", "address": "Olive.Organiser@example.com"}
        });

        // Someone else's invite to the user alone: the organiser joins the list, named and flagged.
        let got = graph_attendees("", &event(serde_json::json!([me]), olive.clone()));
        assert_eq!(got.len(), 2);
        let host = &got[1];
        assert!(host.organizer && !host.is_self && !host.optional);
        assert_eq!(host.name.as_deref(), Some("Olive Organiser"));
        assert_eq!(host.email.as_deref(), Some("Olive.Organiser@example.com"));
        assert_eq!(host.response.as_deref(), Some("organizer"));
        assert!(!got[0].organizer);
        // The display line keeps its name, and the parsed event carries the same list.
        let parsed = parse_event(
            "outlook:me@example.com:AAA",
            "",
            &event(serde_json::json!([me]), olive.clone()),
        )
        .expect("an event");
        assert_eq!(parsed.organizer.as_deref(), Some("Olive Organiser"));
        assert_eq!(parsed.attendees, got);

        // Already on the list (in any case): flagged, never doubled.
        let listed = serde_json::json!({
            "emailAddress": {"name": "Olive", "address": "olive.organiser@example.com"},
            "status": {"response": "organizer"}
        });
        let got = graph_attendees("", &event(serde_json::json!([me, listed]), olive.clone()));
        assert_eq!(got.len(), 2);
        assert!(got[1].organizer);
        assert_eq!(got[1].name.as_deref(), Some("Olive"));

        // An event with no guests (the user's own, or a feed-like booking) gains no organiser row.
        assert!(graph_attendees("", &event(serde_json::json!([]), olive.clone())).is_empty());
        assert!(graph_attendees("", &event(Value::Null, olive)).is_empty());
        // An organiser with no address adds nothing.
        let nameless = serde_json::json!({"emailAddress": {"name": "Olive"}});
        assert_eq!(
            graph_attendees("", &event(serde_json::json!([me]), nameless)).len(),
            1
        );
    }

    #[test]
    fn recurring_instances_sharing_one_ical_uid_get_distinct_mirror_ids() {
        // calendarView pre-expands a series: PM names every instance by the series' one uid, and Graph
        // gives each an `id` of its own. Keying the mirror id on the instance id keeps them distinct — keying
        // on the UID would collapse the whole series to one row via INSERT OR REPLACE.
        let v = serde_json::json!({
            "value": [
                {
                    "id": "INST-A", "subject": "Weekly", "iCalUId": "SERIES-UID",
                    "start": {"dateTime": "2026-06-01T09:00:00.0000000", "timeZone": "UTC"},
                    "end": {"dateTime": "2026-06-01T09:30:00.0000000", "timeZone": "UTC"},
                    "isAllDay": false
                },
                {
                    "id": "INST-B", "subject": "Weekly", "iCalUId": "SERIES-UID",
                    "start": {"dateTime": "2026-06-08T09:00:00.0000000", "timeZone": "UTC"},
                    "end": {"dateTime": "2026-06-08T09:30:00.0000000", "timeZone": "UTC"},
                    "isAllDay": false
                }
            ]
        });
        let (events, _) = parse_events("outlook:a@b.com:AAA", &CalendarFacts::default(), &v);
        assert_eq!(events.len(), 2);
        assert_ne!(events[0].id, events[1].id, "instances must not collide");
        assert_eq!(events[0].id, "outlook:a@b.com:AAA:INST-A");
        assert_eq!(events[1].id, "outlook:a@b.com:AAA:INST-B");
        // Both keep the shared UID for cross-provider dedup.
        assert_eq!(events[0].uid.as_deref(), Some("SERIES-UID"));
        assert_eq!(events[1].uid.as_deref(), Some("SERIES-UID"));
    }
}
