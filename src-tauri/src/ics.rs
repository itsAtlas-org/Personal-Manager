// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! iCalendar (.ics) feed parsing — the no-OAuth calendar path (Step 6). A Google
//! Calendar "secret address in iCal format" (or any ICS URL) needs no sign-in, so it
//! works even on accounts in Google's Advanced Protection Program, which blocks
//! unverified OAuth apps. We parse the feed into the same [`CalendarEvent`] shape the
//! OAuth path produces, so the agenda / name-match / chat reuse is identical.
//!
//! ICS is fiddly: lines are folded (RFC 5545 §3.1), times carry timezones (`TZID`,
//! `Z`, or floating), and events recur (`RRULE`). We unfold by hand, resolve times to
//! UTC with `chrono`/`chrono-tz`, and expand recurrences with the `rrule` crate,
//! bounded to the agenda window so a years-old weekly meeting doesn't blow up.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, TimeZone, Utc};
use chrono_tz::Tz as ChronoTz;

use crate::calendar::{Attendee, CalendarEvent};
use crate::calendar_alarms::{self, KEPT};
use crate::calendar_recur::{spec::describe_lines, SeriesStart};

/// Defensive caps for a hostile or oversized feed: bound how many VEVENT blocks we
/// parse and how many expanded occurrences we keep. The 10 MiB body cap (see
/// `calendar::read_capped`) already bounds the input; these bound the work and the
/// memory the parse produces. Far above any real personal calendar.
pub(crate) const MAX_VEVENTS: usize = 50_000;
const MAX_EVENTS: usize = 100_000;

/// The window-pure core keeping only the events — a thin wrapper over
/// [`parse_feed_within_reporting`], exercised by the unit tests (recurrence expansion is testable
/// without `now`). Production code goes through the reporting form: anything that WRITES the mirror
/// needs the completeness verdict, because a silently clamped parse that reaps rows breaks I-09.3.
#[cfg(test)]
fn parse_feed_within(
    text: &str,
    feed_id: &str,
    win_start: DateTime<Utc>,
    win_end: DateTime<Utc>,
    tz: ChronoTz,
) -> Vec<CalendarEvent> {
    parse_feed_within_reporting(text, feed_id, win_start, win_end, tz).0
}

/// [`parse_feed_within`], also reporting whether the parse saw the WHOLE feed. `false` means events
/// were dropped without anything failing: the body was cut mid-`VEVENT` (a truncated download still
/// reads as a clean 200), there were more blocks than [`MAX_VEVENTS`], or the expansion hit
/// [`MAX_EVENTS`]. The mirror write then withholds its delete half — "we never saw it" is not "the
/// user deleted it" (I-09.3).
pub fn parse_feed_within_reporting(
    text: &str,
    feed_id: &str,
    win_start: DateTime<Utc>,
    win_end: DateTime<Utc>,
    tz: ChronoTz,
) -> (Vec<CalendarEvent>, bool) {
    parse_within_capped(
        text,
        feed_id,
        win_start,
        win_end,
        tz,
        MAX_VEVENTS,
        MAX_EVENTS,
    )
}

/// [`parse_feed_within_reporting`] with the defensive caps injected, so both clamp paths are
/// exercisable without generating a 100k-event feed.
fn parse_within_capped(
    text: &str,
    feed_id: &str,
    win_start: DateTime<Utc>,
    win_end: DateTime<Utc>,
    tz: ChronoTz,
    max_vevents: usize,
    max_events: usize,
) -> (Vec<CalendarEvent>, bool) {
    let lines = unfold(text);
    let (parsed, terminated) = vevents(&lines);
    let blocks_seen = parsed.len();
    let blocks: Vec<Vec<String>> = parsed.into_iter().take(max_vevents).collect();

    // A VEVENT carrying RECURRENCE-ID is a per-instance override (moved or cancelled)
    // of the series with the same UID (RFC 5545 §3.8.4.4). Collect those overridden
    // instants keyed by UID so the master's RRULE expansion skips them — otherwise a
    // cancelled instance still shows and a moved one renders twice (its new slot plus
    // the master's original slot). The override VEVENT itself still renders normally
    // (or, if STATUS:CANCELLED, drops out in `expand_vevent`).
    let overrides = overridden(&blocks, tz);

    let mut out = Vec::new();
    for block in &blocks {
        if out.len() >= max_events {
            break;
        }
        out.extend(expand_vevent(
            block, feed_id, win_start, win_end, tz, &overrides,
        ));
    }
    out.truncate(max_events);
    // A feed landing exactly ON the occurrence cap counts as clamped: the loop can't tell "the last
    // block fit" from "the next block was never tried". Over-reporting incompleteness only costs a
    // withheld delete for one sync; under-reporting reaps rows that are still live upstream.
    let complete = terminated && blocks_seen <= max_vevents && out.len() < max_events;
    (out, complete)
}

/// Undo RFC 5545 line folding: a line starting with a space or tab continues the
/// previous one. Also strips trailing CR from CRLF feeds.
pub(crate) fn unfold(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if (line.starts_with(' ') || line.starts_with('\t')) && !lines.is_empty() {
            lines.last_mut().unwrap().push_str(&line[1..]);
        } else {
            lines.push(line.to_string());
        }
    }
    lines
}

/// Collect the property lines of each `VEVENT` block, and report whether every block was
/// TERMINATED. A block still open at the end of the body is dropped by the `cur.take()` below, so
/// an unterminated tail is the one signal that a cut-off feed leaves behind — the events it lost
/// can't even be counted.
///
/// A component inside the event (a `VALARM`) is left out: its lines are the alarm's, not the
/// event's, and Apple gives each alarm its own `UID`, `DESCRIPTION` and sometimes `ATTENDEE`, which
/// would otherwise be read as the event's whenever the alarm comes first.
pub(crate) fn vevents(lines: &[String]) -> (Vec<Vec<String>>, bool) {
    let mut blocks = Vec::new();
    let mut cur: Option<Vec<String>> = None;
    let mut nested = 0usize;
    for l in lines {
        match l.as_str() {
            "BEGIN:VEVENT" => {
                cur = Some(Vec::new());
                nested = 0;
            }
            "END:VEVENT" => {
                if let Some(b) = cur.take() {
                    blocks.push(b);
                }
            }
            l if cur.is_some() && is_prop(l, "BEGIN") => nested += 1,
            l if cur.is_some() && is_prop(l, "END") => nested = nested.saturating_sub(1),
            _ => {
                if let Some(b) = cur.as_mut() {
                    if nested == 0 {
                        b.push(l.clone());
                    }
                }
            }
        }
    }
    (blocks, cur.is_none())
}

/// What a stored calendar object is to PM: whether it can be read at all, and its event's UID. Not
/// readable means cut short (no `END:VCALENDAR`, or an event left open), not a calendar, or an event
/// whose start PM can't parse: PM keeps the version it has rather than take the event for gone. An
/// object with no event in it (a to-do) is readable, and simply mirrors nothing.
pub struct ObjectFacts {
    pub uid: Option<String>,
    /// Event starts and ends that name a zone PM doesn't know, which are read in the user's zone.
    pub unknown_zones: usize,
    /// Repeating events whose rule PM can't follow: only their first occurrence is shown.
    pub unread_rules: usize,
}

pub fn read_object(text: &str, tz: ChronoTz) -> Option<ObjectFacts> {
    let lines = unfold(text);
    let has = |name: &str| lines.iter().any(|l| l.eq_ignore_ascii_case(name));
    let (blocks, terminated) = vevents(&lines);
    if !has("BEGIN:VCALENDAR") || !has("END:VCALENDAR") || !terminated {
        return None;
    }
    let starts_read = blocks.iter().all(|block| {
        find_prop(block, "DTSTART").is_some_and(|(params, value)| {
            let all_day = param(params, "VALUE") == Some("DATE")
                || (!value.contains('T') && value.trim().len() == 8);
            parse_any(value, param(params, "TZID"), all_day, tz).is_some()
        })
    });
    if !starts_read {
        return None;
    }
    let uid = blocks
        .iter()
        .find_map(|b| find(b, "UID"))
        .filter(|u| !u.is_empty())
        .map(str::to_string);
    let unknown_zones = blocks
        .iter()
        .flat_map(|b| [find_prop(b, "DTSTART"), find_prop(b, "DTEND")])
        .filter_map(|p| param(p?.0, "TZID"))
        .filter(|zone| zone.parse::<ChronoTz>().is_err())
        .count();
    let unread_rules = blocks
        .iter()
        .filter(|b| b.iter().any(|l| is_prop(l, "RRULE")))
        .filter(|b| {
            find_prop(b, "DTSTART").is_some_and(|(params, value)| {
                let all_day = param(params, "VALUE") == Some("DATE")
                    || (!value.contains('T') && value.trim().len() == 8);
                rule_set(b, tz, all_day).is_none()
            })
        })
        .count();
    Some(ObjectFacts {
        uid,
        unknown_zones,
        unread_rules,
    })
}

/// The events of many calendar objects (each a whole `VCALENDAR` of one event and its changed
/// occurrences) with its version, between `win_start` and `win_end`, as one calendar's listing: what a
/// CalDAV calendar mirrors. The same caps as a feed's apply **across** the objects, and `false` says
/// something was left out. Your own entry on a guest list is marked `is_self` when its address is one
/// of `own_addresses` (lowercased, without `mailto:`), which a feed never knows.
///
/// Unlike a feed's, these events can be changed, so each row keeps one id for as long as the event is
/// the same one, wherever it is moved to ([`settle_identity`]).
pub fn parse_objects<'a>(
    objects: impl IntoIterator<Item = (&'a str, &'a str)>,
    calendar_id: &str,
    win_start: DateTime<Utc>,
    win_end: DateTime<Utc>,
    tz: ChronoTz,
    own_addresses: &[String],
) -> (Vec<CalendarEvent>, bool) {
    let mut out: Vec<CalendarEvent> = Vec::new();
    let mut blocks_seen = 0usize;
    let mut complete = true;
    for (text, etag) in objects {
        let lines = unfold(text);
        let (blocks, terminated) = vevents(&lines);
        let mut alarms = match KEPT {
            true => calendar_alarms::of_apple(&lines),
            false => Vec::new(),
        }
        .into_iter();
        complete &= terminated;
        blocks_seen += blocks.len();
        if blocks_seen > MAX_VEVENTS || out.len() >= MAX_EVENTS {
            complete = false;
            break;
        }
        let blocks: Vec<Vec<String>> = blocks.into_iter().map(mailto_attendees).collect();
        let overrides = overridden(&blocks, tz);
        for block in &blocks {
            let mut events = expand_vevent(block, calendar_id, win_start, win_end, tz, &overrides);
            let mine = organised_by(block, own_addresses);
            let own_alarms = alarms.next();
            for event in &mut events {
                settle_identity(event, etag);
                event.organizer_self = mine;
                event.alarms.clone_from(&own_alarms);
            }
            out.extend(events);
            if out.len() >= MAX_EVENTS {
                break;
            }
        }
    }
    if out.len() >= MAX_EVENTS {
        out.truncate(MAX_EVENTS);
        complete = false;
    }
    for event in &mut out {
        for guest in &mut event.attendees {
            guest.is_self = guest.email.as_deref().is_some_and(|e| {
                let e = e.trim().to_lowercase();
                own_addresses.contains(&e)
            });
        }
    }
    (out, complete)
}

/// A calendar object's event as a row of its own: an id that stays when the event moves (its UID, and
/// for an occurrence the start it has in its series), the series it is of, its version, and its times
/// of change in the form every provider's are in.
fn settle_identity(event: &mut CalendarEvent, etag: &str) {
    event.etag = (!etag.is_empty()).then(|| etag.to_string());
    for time in [&mut event.created, &mut event.updated] {
        *time = time.take().map(|t| stamp_of(&t).unwrap_or(t));
    }
    let Some(uid) = event.uid.clone() else {
        return;
    };
    event.id = if event.recurring {
        let place = event
            .original_start
            .get_or_insert_with(|| event.start.clone());
        format!("{}:{uid}:{place}", event.calendar_id)
    } else {
        format!("{}:{uid}", event.calendar_id)
    };
    event.series_id = event.recurring.then_some(uid);
}

/// An iCalendar UTC time (`20261012T090000Z`) as `2026-10-12T09:00:00Z`.
pub(crate) fn stamp_of(value: &str) -> Option<String> {
    let at = NaiveDateTime::parse_from_str(value.trim(), "%Y%m%dT%H%M%SZ").ok()?;
    Some(at.format("%Y-%m-%dT%H:%M:%SZ").to_string())
}

/// Whether one of `own` organises the event: its `ORGANIZER` is one of those addresses, or it names
/// none, as an event with no guests does.
pub(crate) fn organised_by(block: &[String], own: &[String]) -> bool {
    find_prop(block, "ORGANIZER").is_none_or(|(params, value)| {
        [Some(value), param(params, "EMAIL")]
            .into_iter()
            .flatten()
            .any(|address| own.contains(&bare_address(address)))
    })
}

/// An address without its `mailto:`, in lower case.
pub(crate) fn bare_address(value: &str) -> String {
    let address = value.trim().to_lowercase();
    address
        .strip_prefix("mailto:")
        .map(str::to_string)
        .unwrap_or(address)
}

/// An `ATTENDEE` whose value is a server's own address for the person (`urn:uuid:…`, a principal
/// path), with the email in `EMAIL=`, written as a `mailto:` one so the guest has an address.
pub(crate) fn mailto_attendees(block: Vec<String>) -> Vec<String> {
    block
        .into_iter()
        .map(|line| {
            if !is_prop(&line, "ATTENDEE") {
                return line;
            }
            let Some(at) = value_colon(&line) else {
                return line;
            };
            let (head, value) = (&line[..at], &line[at + 1..]);
            if value.to_ascii_lowercase().starts_with("mailto:") {
                return line;
            }
            let params = head.split_once(';').map_or("", |(_, p)| p);
            match param(params, "EMAIL") {
                Some(email) => format!("{head}:mailto:{email}"),
                None => line,
            }
        })
        .collect()
}

/// The instants each UID's `RECURRENCE-ID` blocks override, for [`expand_vevent`] to skip on the
/// series master.
fn overridden(blocks: &[Vec<String>], tz: ChronoTz) -> HashMap<String, HashSet<i64>> {
    let mut overrides: HashMap<String, HashSet<i64>> = HashMap::new();
    for block in blocks {
        let Some((params, value)) = find_prop(block, "RECURRENCE-ID") else {
            continue;
        };
        let uid = find(block, "UID").unwrap_or("").to_string();
        let all_day = param(params, "VALUE") == Some("DATE")
            || (!value.contains('T') && value.trim().len() == 8);
        if let Some(inst) = parse_any(value, param(params, "TZID"), all_day, tz) {
            overrides.entry(uid).or_default().insert(inst.timestamp());
        }
    }
    overrides
}

/// Turn one VEVENT into its in-window occurrences (one for a single event, many for a
/// recurring one).
fn expand_vevent(
    block: &[String],
    feed_id: &str,
    win_start: DateTime<Utc>,
    win_end: DateTime<Utc>,
    tz: ChronoTz,
    overrides: &HashMap<String, HashSet<i64>>,
) -> Vec<CalendarEvent> {
    if find(block, "STATUS") == Some("CANCELLED") {
        return Vec::new();
    }
    let Some((start_params, start_val)) = find_prop(block, "DTSTART") else {
        return Vec::new();
    };
    let all_day = param(start_params, "VALUE") == Some("DATE")
        || (!start_val.contains('T') && start_val.trim().len() == 8);

    let summary = find(block, "SUMMARY")
        .map(unescape)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "(no title)".to_string());
    let location = find(block, "LOCATION")
        .map(unescape)
        .filter(|s| !s.is_empty());
    let description = find(block, "DESCRIPTION")
        .map(unescape)
        .filter(|s| !s.is_empty());
    let uid = find(block, "UID").unwrap_or("").to_string();

    let Some(start_anchor) = parse_any(start_val, param(start_params, "TZID"), all_day, tz) else {
        return Vec::new();
    };
    // Duration comes from DTEND if present, else the mutually-exclusive DURATION
    // property (RFC 5545 §3.8.2 — common in CalDAV/recurring exports). Without the
    // DURATION fallback such events would render as zero-length points and, worse, a
    // long DURATION-only event predating the window would be wrongly excluded below.
    let end_anchor =
        find_prop(block, "DTEND").and_then(|(p, v)| parse_any(v, param(p, "TZID"), all_day, tz));
    let dur = end_anchor
        .map(|e| e - start_anchor)
        .or_else(|| find(block, "DURATION").and_then(parse_duration));
    let effective_end = end_anchor
        .or_else(|| dur.and_then(|d| start_anchor.checked_add_signed(d)))
        .unwrap_or(start_anchor);

    // A series PM can't expand still shows its first occurrence, which DTSTART always names.
    let expanded = if block.iter().any(|l| is_prop(l, "RRULE")) {
        match rule_set(block, tz, all_day) {
            Some(set) => Some(occurrences(set, win_start, win_end, tz, all_day)),
            None => first_is_out(block, start_anchor, tz, all_day).then(Vec::new),
        }
    } else {
        None
    };
    let mut starts: Vec<DateTime<Utc>> = match expanded {
        Some(starts) => starts,
        None if start_anchor <= win_end && effective_end >= win_start => vec![start_anchor],
        None => Vec::new(),
    };

    // Drop occurrences the series' own RECURRENCE-ID overrides have moved/cancelled — but only
    // from the series MASTER. A block that itself carries RECURRENCE-ID *is* an override: it
    // defines exactly one instance and its own RECURRENCE-ID is in the skip set, so applying the
    // skip here deleted every override that did NOT move in time — the ordinary "change just this
    // one" edit (new title, room or end time). The master's occurrence at that instant is still
    // removed below, so the override replaces it rather than doubling it.
    if let Some(skip) = overrides
        .get(&uid)
        .filter(|_| find_prop(block, "RECURRENCE-ID").is_none())
    {
        starts.retain(|s| !skip.contains(&s.timestamp()));
    }

    // v40 detail fields for the event popup — parsed once from the VEVENT block (constant across a
    // recurring series' occurrences), then stamped on each event below.
    let show_as = Some(
        if find(block, "TRANSP") == Some("TRANSPARENT") {
            "free"
        } else {
            "busy"
        }
        .to_string(),
    );
    let organizer = find_prop(block, "ORGANIZER").and_then(|(params, val)| {
        let address = val
            .trim_start_matches("mailto:")
            .trim_start_matches("MAILTO:");
        // A server's own address for the person (iCloud's principal path, a `urn:uuid:`) names nobody
        // to a reader; their email may be beside it.
        let servers_own = address.starts_with('/')
            || ["urn:", "http:", "https:"].iter().any(|scheme| {
                address
                    .get(..scheme.len())
                    .is_some_and(|head| head.eq_ignore_ascii_case(scheme))
            });
        param(params, "CN")
            .map(unescape)
            .filter(|name| !name.trim().is_empty())
            .or_else(|| (!servers_own).then(|| address.to_string()))
            .or_else(|| param(params, "EMAIL").map(str::to_string))
    });
    let attendees = ics_attendees(block);
    let has_rrule = block.iter().any(|l| is_prop(l, "RRULE"));
    // A RECURRENCE-ID block is one occurrence of a series edited on its own (RFC 5545): still part of
    // the series, so it says "Repeats". Its RECURRENCE-ID is the start the occurrence had in the
    // series, kept as its `original_start` like Google's originalStartTime, in the value space the
    // series' own starts are stored in: the flag layer knows a moved occurrence by it (#884, F6).
    let recurrence_id = find_prop(block, "RECURRENCE-ID");
    let recurring = has_rrule || recurrence_id.is_some();
    let original_start = recurrence_id.and_then(|(params, value)| place_of(params, value, tz));
    let recurrence_summary = if has_rrule {
        series_start(start_params, start_val, all_day, tz).map(|start| {
            let lines: Vec<&String> = block
                .iter()
                .filter(|l| {
                    ["RRULE", "EXRULE", "RDATE", "EXDATE"]
                        .iter()
                        .any(|p| is_prop(l, p))
                })
                .collect();
            describe_lines(&lines, &start)
        })
    } else {
        None
    };
    let status = find(block, "STATUS").map(str::to_string);
    let visibility = find(block, "CLASS").map(str::to_string);
    let created = find(block, "CREATED").map(str::to_string);
    let updated = find(block, "LAST-MODIFIED")
        .or_else(|| find(block, "DTSTAMP"))
        .map(str::to_string);

    starts
        .into_iter()
        .map(|s| {
            let mut ev = make_event(
                feed_id,
                &uid,
                &summary,
                &location,
                &description,
                s,
                dur,
                all_day,
                tz,
            );
            ev.show_as = show_as.clone();
            ev.organizer = organizer.clone();
            ev.attendees = attendees.clone();
            ev.recurring = recurring;
            // A RECURRENCE-ID names one occurrence, the block's own DTSTART. Any further starts an
            // RRULE in the same block expands ("this and following") are their own occurrences,
            // known by their starts.
            ev.original_start = original_start.clone().filter(|_| s == start_anchor);
            ev.recurrence_summary = recurrence_summary.clone();
            ev.status = status.clone();
            ev.visibility = visibility.clone();
            ev.created = created.clone();
            ev.updated = updated.clone();
            ev
        })
        .collect()
}

/// A date or time as a row's `start` and `original_start` are written: `2026-10-12`, or the instant in
/// UTC.
pub(crate) fn place_of(params: &str, value: &str, tz: ChronoTz) -> Option<String> {
    let all_day = is_day(params, value);
    let at = parse_any(value, param(params, "TZID"), all_day, tz)?;
    Some(if all_day {
        at.with_timezone(&tz).format("%Y-%m-%d").to_string()
    } else {
        at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
    })
}

/// Whether a date property's value is a day rather than a time.
pub(crate) fn is_day(params: &str, value: &str) -> bool {
    param(params, "VALUE") == Some("DATE") || (!value.contains('T') && value.trim().len() == 8)
}

/// A repeating block's rule as `rrule` takes it, or `None` for one PM can't follow (the caller then
/// shows its first occurrence). The lines go through [`rrule_spec`], so the crate meets no zone or
/// date form of the block's own; a spec it still refuses is retried with the DTSTART pinned to its
/// UTC instant, for a DTSTART in a DST gap or overlap, which the crate won't place.
pub(crate) fn rule_set(block: &[String], tz: ChronoTz, all_day: bool) -> Option<rrule::RRuleSet> {
    // Only expand a day-or-coarser FREQ. Sub-daily frequencies (SECONDLY/MINUTELY/
    // HOURLY) — or an unrecognisable rule — force the iterator to walk a huge number
    // of pre-window occurrences before reaching the agenda window (a CPU hang on sync
    // from one crafted feed line; `.all(..)` caps results, not the walk), and are
    // meaningless in a day-level agenda. Allowlist, not denylist, so an unknown or
    // future sub-daily pattern is refused rather than risked.
    if !rrule_freq_is_expandable(block) {
        return None;
    }

    // With the block's EXRULEs when they're safe to walk, then without: EXRULEs the crate can't take
    // cost the series only the dates they'd exclude, never the whole series.
    let exrule_choices: &[bool] = if exrules_are_walkable(block) {
        &[true, false]
    } else {
        &[false]
    };
    exrule_choices.iter().find_map(|&with_exrules| {
        [false, true].iter().find_map(|&pinned| {
            rrule_spec(block, tz, all_day, with_exrules, pinned)?
                .parse()
                .ok()
        })
    })
}

/// A rule's UTC occurrence-starts within the window. An `all_day` series is re-anchored on the way
/// out, so its occurrences land in the same value space as every other all-day start (see the
/// mapping at the tail).
fn occurrences(
    set: rrule::RRuleSet,
    win_start: DateTime<Utc>,
    win_end: DateTime<Utc>,
    tz: ChronoTz,
    all_day: bool,
) -> Vec<DateTime<Utc>> {
    let after = win_start.with_timezone(&rrule::Tz::UTC);
    let before = win_end.with_timezone(&rrule::Tz::UTC);
    // Cap returned occurrences by the window span with generous headroom for a daily
    // (or multi-time daily) series, bounded well under MAX_EVENTS. The old fixed 366
    // silently dropped ~2 months of any daily series in the −1..+13-month mirror.
    let window_days = (win_end - win_start).num_days().max(1);
    let limit = window_days.saturating_mul(24).clamp(366, u16::MAX as i64) as u16;
    set.after(after)
        .before(before)
        .all(limit)
        .dates
        .into_iter()
        // An all-day occurrence comes back as a midnight in whatever zone `rrule` resolved the
        // `VALUE=DATE` DTSTART in — the machine's local zone, since a DATE carries no TZID — so
        // its UTC instant is NOT the noon-in-`tz` anchor `parse_any` builds for the same civil
        // date, and the two can even name different days. Read the civil date out of `rrule`'s
        // own frame (never out of the UTC instant, which is a day out east or west of that zone)
        // and re-anchor it: the date then renders identically in every zone, and a
        // RECURRENCE-ID's instant compares equal to the master occurrence it replaces.
        .filter_map(|d| {
            if all_day {
                all_day_anchor(d.date_naive(), tz)
            } else {
                Some(d.with_timezone(&Utc))
            }
        })
        .collect()
}

/// The most RRULE lines, and separately EXRULE lines, a block may hand the crate.
pub(crate) const MAX_RULE_LINES: usize = 4;
/// The most start times one rule may make in a day. BYHOUR × BYMINUTE × BYSECOND can make a DAILY rule
/// as slow to walk as a SECONDLY one (86,400 a day).
const MAX_TIMES_PER_DAY: usize = 24;

/// Whether one RRULE or EXRULE line is safe to walk from a DTSTART far before the window: a
/// day-or-coarser FREQ (DAILY/WEEKLY/MONTHLY/YEARLY) making at most [`MAX_TIMES_PER_DAY`] starts a
/// day. See `rule_set` for why this is an allowlist.
pub(crate) fn rule_is_walkable(line: &str) -> bool {
    // Read where the expansion reads it: a rule hidden behind a quoted ":" would pass as another one.
    let value = value_colon(line).map_or("", |at| &line[at + 1..]);
    let part = |name: &str| {
        value.split(';').find_map(|p| {
            let (k, v) = p.split_once('=')?;
            k.trim().eq_ignore_ascii_case(name).then(|| v.trim())
        })
    };
    let day_or_coarser = part("FREQ").is_some_and(|f| {
        ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]
            .iter()
            .any(|ok| f.eq_ignore_ascii_case(ok))
    });
    let times_per_day = ["BYHOUR", "BYMINUTE", "BYSECOND"]
        .iter()
        .fold(1usize, |n, p| {
            n.saturating_mul(part(p).map_or(1, |v| v.split(',').count()))
        });
    day_or_coarser && times_per_day <= MAX_TIMES_PER_DAY
}

/// True only if the block has an `RRULE`, few enough of them, and every one is walkable: a block
/// pairing a daily rule with a SECONDLY one is the same hang as the SECONDLY one alone.
fn rrule_freq_is_expandable(block: &[String]) -> bool {
    let rules: Vec<&String> = block.iter().filter(|l| is_prop(l, "RRULE")).collect();
    !rules.is_empty() && rules.len() <= MAX_RULE_LINES && rules.iter().all(|l| rule_is_walkable(l))
}

/// Whether the block has EXRULEs PM can hand the crate: few enough, each walkable. The crate keeps
/// every date an EXRULE walks past, so an unbounded one is a large allocation as well as a hang.
fn exrules_are_walkable(block: &[String]) -> bool {
    let exrules: Vec<&String> = block.iter().filter(|l| is_prop(l, "EXRULE")).collect();
    !exrules.is_empty()
        && exrules.len() <= MAX_RULE_LINES
        && exrules.iter().all(|l| rule_is_walkable(l))
}

/// The block's repeat, written again for `rrule` (its DTSTART, RRULE, EXDATE and RDATE lines, and the
/// EXRULEs when `with_exrules`) with every date in it already read by PM's own rules
/// ([`parse_any`]). The crate refuses a whole rule over one zone name it doesn't know, a quoted one,
/// or an UNTIL that isn't in UTC, and reads a time with no zone in this computer's zone rather than
/// the user's; so it is never handed the block's own words for a date:
///
/// - **DTSTART** keeps its wall time and its zone, so a series stays at 09:00 across a clock change:
///   the user's zone for a floating time or a zone PM doesn't know. `pinned` writes it as its UTC
///   instant instead (see [`rule_set`]), which loses that but keeps the series.
/// - **EXDATE, RDATE and UNTIL** are instants, or dates for an all-day series ([`rule_date`]).
fn rrule_spec(
    block: &[String],
    tz: ChronoTz,
    all_day: bool,
    with_exrules: bool,
    pinned: bool,
) -> Option<String> {
    let (params, value) = find_prop(block, "DTSTART")?;
    let value = value.trim();
    let zone = series_zone(params, value, all_day, tz);
    let written = |at: DateTime<Utc>| {
        if all_day {
            at.with_timezone(&tz).format("%Y%m%d").to_string()
        } else {
            at.format("%Y%m%dT%H%M%SZ").to_string()
        }
    };
    let mut lines = vec![if all_day || pinned || value.ends_with('Z') {
        let anchor = written(parse_any(value, None, all_day, zone)?);
        let kind = if all_day { ";VALUE=DATE" } else { "" };
        format!("DTSTART{kind}:{anchor}")
    } else {
        format!("DTSTART;TZID={}:{value}", zone.name())
    }];
    for name in ["RRULE", "EXRULE"] {
        if name == "EXRULE" && !with_exrules {
            continue;
        }
        for (_, rule) in find_props(block, name) {
            let parts: Vec<String> = rule
                .split(';')
                .map(|part| match until_of(part, all_day, zone) {
                    Some(until) => format!("UNTIL={}", written(until)),
                    None => part.to_string(),
                })
                .collect();
            lines.push(format!("{name}:{}", parts.join(";")));
        }
    }
    for name in ["EXDATE", "RDATE"] {
        let dates: Vec<String> = rule_dates(block, name, all_day, zone)
            .into_iter()
            .map(written)
            .collect();
        if !dates.is_empty() {
            lines.push(format!("{name}:{}", dates.join(",")));
        }
    }
    Some(lines.join("\n"))
}

/// The zone a series' wall times are in: its DTSTART's, or the user's for an all-day or floating one
/// and for a zone PM doesn't know, as [`parse_any`] reads them.
pub(crate) fn series_zone(params: &str, value: &str, all_day: bool, tz: ChronoTz) -> ChronoTz {
    if all_day {
        tz
    } else if value.trim().ends_with('Z') {
        ChronoTz::UTC
    } else {
        param(params, "TZID")
            .and_then(|t| t.parse().ok())
            .unwrap_or(tz)
    }
}

/// One date of an EXDATE, RDATE or UNTIL, in a series whose own times are in `zone`: as
/// [`parse_any`] reads it, with the series' zone for a date that names none PM knows. An all-day
/// series takes the day out of whatever form it is given in, a timed one a bare date as its midnight,
/// and a PERIOD counts from its start.
fn rule_date(
    value: &str,
    tzid: Option<&str>,
    all_day: bool,
    zone: ChronoTz,
) -> Option<DateTime<Utc>> {
    let v = value.split('/').next()?.trim();
    if !all_day {
        return if v.contains('T') {
            parse_any(v, tzid, false, zone)
        } else {
            parse_any(&format!("{v}T000000"), tzid, false, zone)
        };
    }
    // Midnight UTC is how some calendars write a bare date, so its day is the day it says; any other
    // instant is a local midnight in UTC, and its day is the user's.
    if v.contains('T') && v.ends_with('Z') && !v.ends_with("T000000Z") {
        let at = parse_any(v, None, false, zone)?;
        return all_day_anchor(at.with_timezone(&zone).date_naive(), zone);
    }
    parse_any(v.get(..8)?, None, true, zone)
}

/// Every date the block's `name` lines (EXDATE or RDATE) hold; one PM can't read is left out.
pub(crate) fn rule_dates(
    block: &[String],
    name: &str,
    all_day: bool,
    zone: ChronoTz,
) -> Vec<DateTime<Utc>> {
    find_props(block, name)
        .into_iter()
        .flat_map(|(params, value)| {
            let tzid = param(params, "TZID");
            value
                .split(',')
                .filter_map(|v| rule_date(v, tzid, all_day, zone))
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The occurrences a series' `EXDATE`s leave out, each as its place ([`place_of`]).
pub(crate) fn left_out(block: &[String], tz: ChronoTz) -> Vec<String> {
    let Some((params, value)) = find_prop(block, "DTSTART") else {
        return Vec::new();
    };
    let all_day = is_day(params, value);
    let zone = series_zone(params, value, all_day, tz);
    rule_dates(block, "EXDATE", all_day, zone)
        .into_iter()
        .map(|at| {
            if all_day {
                at.with_timezone(&zone).format("%Y-%m-%d").to_string()
            } else {
                at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
            }
        })
        .collect()
}

/// The end an `UNTIL=…` part of a rule names (`None` for another part, or one PM can't read). RFC
/// 5545 has it in UTC for a timed series; a file that gives a bare date means the whole of that day.
pub(crate) fn until_of(part: &str, all_day: bool, zone: ChronoTz) -> Option<DateTime<Utc>> {
    let (key, value) = part.split_once('=')?;
    if !key.trim().eq_ignore_ascii_case("UNTIL") {
        return None;
    }
    let value = value.trim();
    if all_day || value.contains('T') {
        rule_date(value, None, all_day, zone)
    } else {
        parse_any(&format!("{value}T235959"), None, false, zone)
    }
}

/// Whether a series whose rule PM can't follow has no first occurrence to show either: it was taken
/// out, or the rule ends before it starts (which the crate refuses, and is a series with nothing in
/// it).
fn first_is_out(block: &[String], start: DateTime<Utc>, tz: ChronoTz, all_day: bool) -> bool {
    let zone = find_prop(block, "DTSTART").map_or(tz, |(p, v)| series_zone(p, v, all_day, tz));
    rule_dates(block, "EXDATE", all_day, zone).contains(&start)
        || find_props(block, "RRULE")
            .iter()
            .flat_map(|(_, rule)| rule.split(';'))
            .filter_map(|part| until_of(part, all_day, zone))
            .any(|until| until < start)
}

/// Parse an RFC 5545 DURATION value (`P1DT2H`, `-PT30M`, `P2W`) to a `chrono::Duration`.
///
/// Every unit is folded in with checked arithmetic and the total is bounded, so an extreme or
/// malformed value is treated as malformed (`None`) rather than pushing the accumulation — or the
/// later instant math — out of range.
pub(crate) fn parse_duration(value: &str) -> Option<Duration> {
    // No real calendar event runs a century; a larger (or overflowing) value is treated as malformed.
    const MAX_DURATION_SECS: i64 = 100 * 366 * 86_400;

    let v = value.trim();
    let (sign, rest) = match v.strip_prefix('-') {
        Some(r) => (-1i64, r),
        None => (1, v.strip_prefix('+').unwrap_or(v)),
    };
    let rest = rest.strip_prefix('P')?;
    let mut secs: i64 = 0;
    let mut num = String::new();
    let mut in_time = false;
    let mut saw_any = false;
    // Fold `<num><unit>` into `secs` without ever overflowing i64.
    let acc = |secs: i64, num: &str, unit_secs: i64| -> Option<i64> {
        let n = num.parse::<i64>().ok()?;
        secs.checked_add(n.checked_mul(unit_secs)?)
    };
    for c in rest.chars() {
        match c {
            'T' => in_time = true,
            '0'..='9' => num.push(c),
            'W' => {
                secs = acc(secs, &num, 7 * 86_400)?;
                num.clear();
                saw_any = true;
            }
            'D' => {
                secs = acc(secs, &num, 86_400)?;
                num.clear();
                saw_any = true;
            }
            'H' if in_time => {
                secs = acc(secs, &num, 3_600)?;
                num.clear();
                saw_any = true;
            }
            'M' if in_time => {
                secs = acc(secs, &num, 60)?;
                num.clear();
                saw_any = true;
            }
            'S' if in_time => {
                secs = acc(secs, &num, 1)?;
                num.clear();
                saw_any = true;
            }
            _ => return None,
        }
    }
    // Trailing digits with no unit, or a bare `P`, are malformed.
    if !num.is_empty() || !saw_any {
        return None;
    }
    if secs > MAX_DURATION_SECS {
        return None;
    }
    Duration::try_seconds(sign * secs)
}

// Builds a CalendarEvent from its already-parsed parts; the many fields are the
// event's columns, not a sign the function should be split.
#[allow(clippy::too_many_arguments)]
fn make_event(
    feed_id: &str,
    uid: &str,
    summary: &str,
    location: &Option<String>,
    description: &Option<String>,
    start_utc: DateTime<Utc>,
    dur: Option<Duration>,
    all_day: bool,
    tz: ChronoTz,
) -> CalendarEvent {
    let (start, end) = if all_day {
        // The anchor is the user-zone midnight as a UTC instant; convert it *back* to
        // that zone before formatting the date, so an all-day event reads as the same
        // calendar day in every zone (UTC formatting would drift it east of UTC).
        let s = start_utc.with_timezone(&tz).format("%Y-%m-%d").to_string();
        let e = dur.and_then(|d| {
            start_utc
                .checked_add_signed(d)
                .map(|end| end.with_timezone(&tz).format("%Y-%m-%d").to_string())
        });
        (s, e)
    } else {
        let s = start_utc.format("%Y-%m-%dT%H:%M:%SZ").to_string();
        let e = dur.and_then(|d| {
            start_utc
                .checked_add_signed(d)
                .map(|end| end.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        });
        (s, e)
    };
    CalendarEvent {
        id: format!("{feed_id}:{uid}:{start}"),
        calendar_id: feed_id.to_string(),
        summary: summary.to_string(),
        description: description.clone(),
        location: location.clone(),
        start,
        end,
        all_day,
        html_link: None,
        // The iCal UID is the durable cross-provider anchor; an empty UID stores as None.
        uid: (!uid.is_empty()).then(|| uid.to_string()),
        // The v40 detail fields (show_as / organizer / recurrence / …) are the same for every
        // occurrence of a recurring VEVENT, so `expand_vevent` computes them once and sets them on
        // each returned event rather than threading them through this per-occurrence builder.
        ..Default::default()
    }
}

/// Resolve an ICS date/datetime value to a UTC instant. All-day values anchor to the
/// user's zone midnight; floating times (no TZID, no `Z`) resolve in the user's zone
/// too (an explicit `TZID`, or a trailing `Z`, always wins and keeps its exact
/// instant). See `make_event` for how all-day dates are formatted back from `tz`.
pub(crate) fn parse_any(
    value: &str,
    tzid: Option<&str>,
    all_day: bool,
    tz: ChronoTz,
) -> Option<DateTime<Utc>> {
    let v = value.trim();
    if all_day {
        return all_day_anchor(NaiveDate::parse_from_str(v, "%Y%m%d").ok()?, tz);
    }
    if let Some(stripped) = v.strip_suffix('Z') {
        let naive = NaiveDateTime::parse_from_str(stripped, "%Y%m%dT%H%M%S").ok()?;
        return Some(Utc.from_utc_datetime(&naive));
    }
    let naive = NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M%S").ok()?;
    match tzid.and_then(|t| t.parse::<ChronoTz>().ok()) {
        Some(explicit) => resolve_local(explicit, naive),
        // Floating time (no TZID, no Z): RFC 5545 says interpret it in the viewer's
        // zone — use the user's chosen IANA zone (not the machine's), so the event
        // lands on the same instant no matter which machine syncs the feed.
        None => resolve_local(tz, naive),
    }
}

/// A recurring VEVENT's DTSTART as the start its rule repeats from, for describing the rule: a date,
/// a wall time in its TZID's zone (or the user's, for a floating time or a zone PM doesn't know, as
/// [`parse_any`] reads it), or a UTC time, which repeats in UTC.
pub(crate) fn series_start(
    params: &str,
    value: &str,
    all_day: bool,
    tz: ChronoTz,
) -> Option<SeriesStart> {
    let v = value.trim();
    if all_day {
        return NaiveDate::parse_from_str(v, "%Y%m%d")
            .ok()
            .map(SeriesStart::AllDay);
    }
    let zone = series_zone(params, v, false, tz);
    let wall = v.strip_suffix('Z').unwrap_or(v);
    let local = NaiveDateTime::parse_from_str(wall, "%Y%m%dT%H%M%S").ok()?;
    Some(SeriesStart::Timed { local, zone })
}

/// The instant an all-day civil date anchors to: NOON in the user's zone, not midnight. A zone
/// whose DST spring-forward lands exactly at 00:00 (e.g. America/Havana, Africa/Cairo) has no
/// local midnight that day, so a midnight anchor is a `None` gap and the event silently vanishes.
/// Noon is never inside a 1-hour gap; `make_event` formats date-only, so the offset is truncated
/// and the stored civil date is unchanged in every zone.
///
/// Every all-day start goes through here — a lone `VALUE=DATE`, an expanded RRULE occurrence and a
/// `RECURRENCE-ID` alike — so they share one value space and an override's instant compares equal
/// to the master occurrence it replaces.
fn all_day_anchor(date: NaiveDate, tz: ChronoTz) -> Option<DateTime<Utc>> {
    tz.from_local_datetime(&date.and_hms_opt(12, 0, 0)?)
        .earliest()
        .map(|d| d.with_timezone(&Utc))
}

/// Resolve a naive local datetime in `zone` to a UTC instant, tolerating a DST
/// spring-forward gap: a local time inside the skipped hour has no instant
/// (`LocalResult::None`), so nudge forward past the gap rather than dropping the event
/// (a 1-hour shift covers essentially every zone). A fall-back (ambiguous) time takes
/// the earliest of the two candidates.
fn resolve_local(zone: ChronoTz, naive: NaiveDateTime) -> Option<DateTime<Utc>> {
    if let Some(dt) = zone.from_local_datetime(&naive).earliest() {
        return Some(dt.with_timezone(&Utc));
    }
    zone.from_local_datetime(&(naive + Duration::hours(1)))
        .earliest()
        .map(|d| d.with_timezone(&Utc))
}

/// The value of property `name`, ignoring its parameters.
pub(crate) fn find<'a>(block: &'a [String], name: &str) -> Option<&'a str> {
    find_prop(block, name).map(|(_, v)| v)
}

/// Every (parameters, value) pair for property `name`, in feed order.
///
/// [`find_prop`] stops at the first match, which is right for the single-valued properties but wrong
/// for `ATTENDEE`: RFC 5545 allows one line per attendee, so taking only the first would report a
/// twelve-person meeting as having one guest.
pub(crate) fn find_props<'a>(block: &'a [String], name: &str) -> Vec<(&'a str, &'a str)> {
    block
        .iter()
        .filter_map(|line| {
            let colon = value_colon(line)?;
            let (head, value) = (&line[..colon], &line[colon + 1..]);
            let (prop, params) = match head.find(';') {
                Some(i) => (&head[..i], &head[i + 1..]),
                None => (head, ""),
            };
            prop.eq_ignore_ascii_case(name).then_some((params, value))
        })
        .collect()
}

/// Where `wanted` first stands outside a quoted parameter value. Quotes that never close are no
/// quotes: the first `wanted` anywhere is the one.
fn unquoted(s: &str, wanted: char) -> Option<usize> {
    let mut quoted = false;
    for (i, c) in s.char_indices() {
        if c == '"' {
            quoted = !quoted;
        } else if c == wanted && !quoted {
            return Some(i);
        }
    }
    s.find(wanted).filter(|_| quoted)
}

/// Where a property's value starts: the first `:` outside a quoted parameter (`CN="Me: home"`), or
/// the first of all when every one is inside quotes.
pub(crate) fn value_colon(line: &str) -> Option<usize> {
    unquoted(line, ':').or_else(|| line.find(':'))
}

/// The (parameters, value) of property `name`: `NAME;p=v:value` → `("p=v", "value")`.
pub(crate) fn find_prop<'a>(block: &'a [String], name: &str) -> Option<(&'a str, &'a str)> {
    block.iter().find_map(|line| {
        let colon = value_colon(line)?;
        let (head, value) = (&line[..colon], &line[colon + 1..]);
        let (prop, params) = match head.find(';') {
            Some(i) => (&head[..i], &head[i + 1..]),
            None => (head, ""),
        };
        // RFC 5545 property names are case-INSENSITIVE (3.1: "property names ... are case
        // insensitive"). Matching them exactly meant a feed emitting `dtstart:` had no DTSTART at
        // all as far as this parser was concerned, so every one of its events was silently
        // skipped — the feed simply appeared empty. `param` already compares this way.
        prop.eq_ignore_ascii_case(name).then_some((params, value))
    })
}

/// Does `line` carry the named property? Case-insensitive per RFC 5545, and the name must end at a
/// `;` (parameters) or `:` (value), so `RDATE` can never match an unrelated `RDATEX`.
pub(crate) fn is_prop(line: &str, name: &str) -> bool {
    match line.as_bytes().get(name.len()) {
        Some(b';') | Some(b':') => line
            .get(..name.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(name)),
        _ => false,
    }
}

/// A named parameter from a property's parameter string (`TZID=Europe/London`), without the quotes a
/// value with a `;`, `:` or `,` in it is wrapped in (and any other value may be).
pub(crate) fn param<'a>(params: &'a str, key: &str) -> Option<&'a str> {
    let mut rest = params;
    loop {
        let end = unquoted(rest, ';');
        let one = &rest[..end.unwrap_or(rest.len())];
        if let Some((k, v)) = one.split_once('=') {
            if k.eq_ignore_ascii_case(key) {
                return Some(match v.strip_prefix('"') {
                    Some(inner) => inner.split('"').next().unwrap_or(inner),
                    None => v,
                });
            }
        }
        rest = &rest[end? + 1..];
    }
}

/// ICS `ATTENDEE` lines → the shared [`Attendee`] shape (empty when the VEVENT lists none).
///
/// One line per attendee, e.g.
/// `ATTENDEE;CN=Ada Lovelace;ROLE=OPT-PARTICIPANT;PARTSTAT=ACCEPTED:mailto:ada@example.com`.
///
/// Every field is optional because feeds vary wildly in what they emit — a bare
/// `ATTENDEE:mailto:x@y` is valid and common, so an entry with only an email still round-trips.
/// `PARTSTAT` is normalised to the same vocabulary Google and Graph are mapped onto, so the popup
/// renders one set of terms whatever the source.
fn ics_attendees(block: &[String]) -> Vec<Attendee> {
    find_props(block, "ATTENDEE")
        .into_iter()
        .map(|(params, value)| {
            let email = value
                .trim()
                .strip_prefix("mailto:")
                .or_else(|| value.trim().strip_prefix("MAILTO:"))
                .unwrap_or(value.trim());
            Attendee {
                name: param(params, "CN").map(unescape).filter(|s| !s.is_empty()),
                email: (!email.is_empty()).then(|| email.to_string()),
                response: param(params, "PARTSTAT").map(partstat),
                // RFC 5545 §3.2.16: OPT-PARTICIPANT is the optional role; everything else is
                // required or non-participating, neither of which is "optional" in the UI's sense.
                optional: param(params, "ROLE")
                    .is_some_and(|r| r.eq_ignore_ascii_case("OPT-PARTICIPANT")),
                // An ICS feed carries no notion of "this is the connected account", and CHAIR is a
                // role rather than a claim of organisership — ORGANIZER is its own property and is
                // parsed separately. Leaving both false is honest; guessing would mislabel guests.
                organizer: false,
                is_self: false,
            }
        })
        .collect()
}

/// ICS `PARTSTAT` → the response vocabulary Google/Graph are normalised onto, so one set of terms
/// reaches the UI. An unrecognised value is passed through lowercased rather than dropped: a feed
/// using an `X-` extension still says something, and inventing "needsAction" for it would not.
pub(crate) fn partstat(v: &str) -> String {
    match v.to_ascii_uppercase().as_str() {
        "ACCEPTED" => "accepted".to_string(),
        "DECLINED" => "declined".to_string(),
        "TENTATIVE" => "tentative".to_string(),
        "NEEDS-ACTION" => "needsAction".to_string(),
        other => other.to_ascii_lowercase(),
    }
}

/// Unescape ICS text (`\n`, `\,`, `\;`, `\\`).
pub(crate) fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') | Some('N') => out.push('\n'),
                Some(other) => out.push(other),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window() -> (DateTime<Utc>, DateTime<Utc>) {
        (
            Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap(),
            Utc.with_ymd_and_hms(2026, 7, 1, 0, 0, 0).unwrap(),
        )
    }

    #[test]
    fn property_names_are_case_insensitive() {
        // RFC 5545 §3.1: property names are case-insensitive. Matching them exactly meant a feed
        // emitting lowercase names had no DTSTART as far as this parser was concerned, so every
        // event was skipped and the feed simply looked EMPTY — no error, no clue.
        let feed = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nuid:a\r\nsummary:Standup\r\n\
                    dtstart:20260615T090000Z\r\ndtend:20260615T093000Z\r\nEND:VEVENT\r\n\
                    END:VCALENDAR";
        let (s, e) = window();
        let events = parse_feed_within(feed, "feed1", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 1, "a lowercase feed must not read as empty");
        assert_eq!(events[0].summary, "Standup");
        assert_eq!(events[0].start, "2026-06-15T09:00:00Z");
        assert_eq!(events[0].end.as_deref(), Some("2026-06-15T09:30:00Z"));
    }

    #[test]
    fn a_lowercase_rrule_still_expands() {
        // Recognising a lowercase `rrule:` is only half of it: the `rrule` crate parses the spec we
        // hand it and does NOT share RFC 5545's case-insensitivity, so finding the property and
        // handing it over under the feed's own name would just trade a dropped event for a rejected
        // spec — one instance instead of the series, which is the quieter of the two failures.
        let feed = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nuid:r\r\nsummary:Weekly\r\n\
                    dtstart:20260601T090000Z\r\nrrule:FREQ=WEEKLY;COUNT=3\r\nEND:VEVENT\r\n\
                    END:VCALENDAR";
        let (s, e) = window();
        let events = parse_feed_within(feed, "feed1", s, e, ChronoTz::UTC);
        assert_eq!(
            events.len(),
            3,
            "the series must expand, not collapse to one"
        );
        assert_eq!(events[0].start, "2026-06-01T09:00:00Z");
        assert_eq!(events[2].start, "2026-06-15T09:00:00Z");
    }

    #[test]
    fn a_property_name_is_matched_whole() {
        // `is_prop` must not treat a longer name as its prefix, or an unrelated X-DTSTARTISH
        // property could be parsed as the event's start.
        assert!(is_prop("DTSTART:20260601", "DTSTART"));
        assert!(is_prop(
            "dtstart;TZID=Europe/London:20260601T090000",
            "DTSTART"
        ));
        assert!(!is_prop("DTSTARTX:20260601", "DTSTART"));
        assert!(!is_prop("DTSTART", "DTSTART"), "a bare name has no value");
        // What the crate is handed has the names as it knows them (it doesn't fold their case).
        let lines = block(&[
            "dtstart;tzid=Europe/London:20260601T090000",
            "rrule:FREQ=DAILY",
        ]);
        assert_eq!(
            rrule_spec(&lines, ChronoTz::UTC, false, true, false).as_deref(),
            Some("DTSTART;TZID=Europe/London:20260601T090000\nRRULE:FREQ=DAILY")
        );
    }

    #[test]
    fn parses_a_timed_event_and_skips_cancelled() {
        let feed = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Standup\r\n\
                    DTSTART:20260615T090000Z\r\nDTEND:20260615T093000Z\r\nEND:VEVENT\r\n\
                    BEGIN:VEVENT\r\nUID:b\r\nSTATUS:CANCELLED\r\nSUMMARY:Off\r\n\
                    DTSTART:20260616T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR";
        let (s, e) = window();
        let events = parse_feed_within(feed, "feed1", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].summary, "Standup");
        assert_eq!(events[0].start, "2026-06-15T09:00:00Z");
        assert_eq!(events[0].end.as_deref(), Some("2026-06-15T09:30:00Z"));
        assert!(!events[0].all_day);
        assert_eq!(events[0].calendar_id, "feed1");
    }

    #[test]
    fn an_overflowing_duration_is_dropped_not_panicked() {
        // A DURATION whose magnitude overflows the unit accumulation (here i64::MAX days) must be
        // treated as malformed, never crash the whole calendar sync. The event still parses; with no
        // usable duration it renders as a zero-length point (no end).
        let feed = "BEGIN:VEVENT\nUID:e\nSUMMARY:Evil\n\
                    DTSTART:20260615T090000Z\nDURATION:P9223372036854775807D\nEND:VEVENT";
        let (s, e) = window();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].start, "2026-06-15T09:00:00Z");
        assert_eq!(events[0].end, None);
    }

    #[test]
    fn parses_all_day_and_unfolds_long_summaries() {
        let feed = "BEGIN:VEVENT\nUID:c\nSUMMARY:Quarterly planning\n offsite day\n\
                    DTSTART;VALUE=DATE:20260620\nDTEND;VALUE=DATE:20260621\nEND:VEVENT";
        let (s, e) = window();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 1);
        assert!(events[0].all_day);
        assert_eq!(events[0].start, "2026-06-20");
        // The folded continuation line joins onto the summary.
        assert_eq!(events[0].summary, "Quarterly planningoffsite day");
    }

    #[test]
    fn resolves_tzid_to_utc() {
        // 09:00 in Europe/London (BST, +01:00) is 08:00 UTC.
        let feed = "BEGIN:VEVENT\nUID:d\nSUMMARY:Call\n\
                    DTSTART;TZID=Europe/London:20260615T090000\nEND:VEVENT";
        let (s, e) = window();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        assert_eq!(events[0].start, "2026-06-15T08:00:00Z");
    }

    #[test]
    fn expands_a_weekly_recurrence_within_the_window() {
        // Weekly on Mondays from 2026-06-01; the window spans June (5 Mondays).
        let feed = "BEGIN:VEVENT\nUID:e\nSUMMARY:Weekly sync\n\
                    DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        // Mondays in [Jun 1, Jun 30): 1, 8, 15, 22, 29.
        assert_eq!(events.len(), 5);
        assert!(events.iter().all(|ev| ev.summary == "Weekly sync"));
        assert_eq!(events[0].start, "2026-06-01T10:00:00Z");
    }

    #[test]
    fn sub_daily_recurrence_far_in_the_past_is_skipped_without_hanging() {
        // FREQ=SECONDLY from 26 years before the window, unbounded: expanding it
        // naively walks ~8e8 occurrences (a sync hang). It must be skipped — and
        // this test completing at all is the regression guard (F6).
        let feed = "BEGIN:VEVENT\nUID:bomb\nSUMMARY:tick\n\
                    DTSTART:20000101T000000Z\nRRULE:FREQ=SECONDLY\nEND:VEVENT";
        let (s, e) = window();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        assert!(events.is_empty(), "sub-daily recurrence should be skipped");
        // The same rule behind a quoted parameter that spells a harmless one: the guard and the
        // expansion must read the same value.
        let hidden = feed.replace(
            "RRULE:FREQ=SECONDLY",
            "RRULE;X-A=\"a:FREQ=DAILY;\":FREQ=SECONDLY",
        );
        assert!(parse_feed_within(&hidden, "f", s, e, ChronoTz::UTC).is_empty());
    }

    /// An all-day series whose EXDATE or UNTIL is midnight UTC means the day written, wherever the user
    /// is; a local midnight written in UTC means the user's day.
    #[test]
    fn an_all_day_series_reads_midnight_utc_as_the_day_it_says() {
        use chrono_tz::America::New_York;
        let days = |rule: &str, exdate: &str| {
            let feed = format!(
                "BEGIN:VEVENT\nUID:x\nSUMMARY:Leave\nDTSTART;VALUE=DATE:20261102\n\
                 DTEND;VALUE=DATE:20261103\n{rule}\n{exdate}\nEND:VEVENT"
            );
            let (s, e) = (
                Utc.with_ymd_and_hms(2026, 11, 1, 0, 0, 0).unwrap(),
                Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap(),
            );
            let events = parse_feed_within(&feed, "f", s, e, New_York);
            events
                .into_iter()
                .map(|ev| ev.start[..10].to_string())
                .collect::<Vec<_>>()
        };
        let four = ["2026-11-02", "2026-11-03", "2026-11-05", "2026-11-06"];
        for exdate in ["EXDATE:20261104T000000Z", "EXDATE:20261104T050000Z"] {
            assert_eq!(days("RRULE:FREQ=DAILY;COUNT=5", exdate), four, "{exdate}");
            let until = "RRULE:FREQ=DAILY;UNTIL=20261106T000000Z";
            assert_eq!(days(until, exdate), four, "{exdate}, UNTIL");
        }
    }

    #[test]
    fn floating_time_resolves_to_user_zone_not_machine() {
        // A floating DTSTART (no Z, no TZID) is the viewer's zone — the user's chosen
        // IANA zone, NOT the machine's. 09:00 floating in Asia/Tokyo (+09) = 00:00 UTC.
        // Guard against regressing to UTC or the machine's local zone.
        use chrono_tz::Asia::Tokyo;
        let got = parse_any("20260615T090000", None, false, Tokyo).unwrap();
        assert_eq!(got, Utc.with_ymd_and_hms(2026, 6, 15, 0, 0, 0).unwrap());
    }

    #[test]
    fn all_day_keeps_its_calendar_date_across_zones() {
        // An all-day VALUE=DATE event is a civil date with no instant; it must read as
        // the same calendar day in every zone. `make_event` formats the user-zone
        // midnight anchor back in that zone, so an east-of-UTC zone doesn't drift it a
        // day (without that fix, Tokyo would render 2026-06-19).
        let feed = "BEGIN:VEVENT\nUID:c\nSUMMARY:Offsite\n\
                    DTSTART;VALUE=DATE:20260620\nDTEND;VALUE=DATE:20260621\nEND:VEVENT";
        let (s, e) = window();
        let east = parse_feed_within(feed, "f", s, e, chrono_tz::Asia::Tokyo);
        let west = parse_feed_within(feed, "f", s, e, chrono_tz::America::Los_Angeles);
        assert_eq!(east[0].start, "2026-06-20");
        assert_eq!(west[0].start, "2026-06-20");
        assert_eq!(east[0].end.as_deref(), Some("2026-06-21"));
    }

    #[test]
    fn all_day_survives_a_midnight_dst_gap() {
        // America/Havana springs forward at 00:00 on 2026-03-08, so local midnight
        // that day does not exist. An all-day event must still parse (anchored at
        // noon, never inside the gap) instead of silently vanishing.
        let feed = "BEGIN:VEVENT\nUID:h\nSUMMARY:Holiday\nDTSTART;VALUE=DATE:20260308\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 3, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 3, 31, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, chrono_tz::America::Havana);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].start, "2026-03-08");
    }

    #[test]
    fn daily_recurrence_is_not_truncated_across_a_14_month_mirror() {
        // Regression for the `.all(366)` cap: a daily series over a −1..+13-month
        // window (~425 days) must yield every in-window day, not stop at 366.
        let feed = "BEGIN:VEVENT\nUID:daily\nSUMMARY:Standup\n\
                    DTSTART:20260101T090000Z\nDTEND:20260101T091500Z\n\
                    RRULE:FREQ=DAILY\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 1, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2027, 2, 1, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        // Days in [2026-01-01, 2027-02-01): 365 (2026) + 31 (Jan 2027) = 396.
        assert_eq!(events.len(), 396);
        assert!(events.len() > 366, "must exceed the old fixed cap");
    }

    #[test]
    fn floating_recurrence_resolves_in_user_zone_not_machine() {
        // A floating (no Z, no TZID) recurring DTSTART must expand in the user's zone,
        // matching the non-recurring floating path. 09:00 floating in Asia/Tokyo (+09)
        // is 00:00 UTC, so each weekly occurrence is a UTC midnight.
        let feed = "BEGIN:VEVENT\nUID:fl\nSUMMARY:Sync\n\
                    DTSTART:20260601T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, chrono_tz::Asia::Tokyo);
        assert!(!events.is_empty());
        assert_eq!(events[0].start, "2026-06-01T00:00:00Z");
    }

    #[test]
    fn recurrence_id_cancellation_removes_only_that_instance() {
        // A weekly series with one instance cancelled via a RECURRENCE-ID override:
        // that Monday drops out, the rest survive.
        let feed = "BEGIN:VEVENT\nUID:s1\nSUMMARY:Weekly\n\
                    DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:s1\nRECURRENCE-ID:20260608T100000Z\n\
                    STATUS:CANCELLED\nDTSTART:20260608T100000Z\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        // Mondays Jun 1,8,15,22,29 minus the cancelled Jun 8 → 4.
        assert_eq!(events.len(), 4);
        assert!(!events.iter().any(|ev| ev.start == "2026-06-08T10:00:00Z"));
    }

    #[test]
    fn recurrence_id_reschedule_is_not_duplicated() {
        // A moved instance (override DTSTART differs from RECURRENCE-ID) renders once
        // at its new time, not twice.
        let feed = "BEGIN:VEVENT\nUID:s2\nSUMMARY:Weekly\n\
                    DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:s2\nRECURRENCE-ID:20260608T100000Z\n\
                    SUMMARY:Weekly (moved)\nDTSTART:20260608T140000Z\n\
                    DTEND:20260608T143000Z\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        // 5 Mondays, but Jun 8 10:00 replaced by Jun 8 14:00 → still 5 total.
        assert_eq!(events.len(), 5);
        assert!(!events.iter().any(|ev| ev.start == "2026-06-08T10:00:00Z"));
        assert!(events.iter().any(|ev| ev.start == "2026-06-08T14:00:00Z"));
    }

    /// A moved occurrence is still part of its series (#884, F6): it repeats, though its own block
    /// has no RRULE to describe how, so it has no summary of its own; and it keeps the start it had
    /// in the series, written as the series' own starts are.
    #[test]
    fn a_recurrence_id_override_is_a_recurring_occurrence() {
        let feed = "BEGIN:VEVENT\nUID:s3\nSUMMARY:Weekly\n\
                    DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:s3\nRECURRENCE-ID:20260608T100000Z\n\
                    SUMMARY:Weekly (moved)\nDTSTART:20260608T140000Z\n\
                    DTEND:20260608T143000Z\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:once\nSUMMARY:Once\n\
                    DTSTART:20260610T100000Z\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        let moved = events
            .iter()
            .find(|ev| ev.start == "2026-06-08T14:00:00Z")
            .unwrap();
        assert!(moved.recurring);
        assert_eq!(moved.recurrence_summary, None);
        assert_eq!(
            moved.original_start.as_deref(),
            Some("2026-06-08T10:00:00Z")
        );
        let master = events
            .iter()
            .find(|ev| ev.start == "2026-06-15T10:00:00Z")
            .unwrap();
        assert!(master.recurring && master.recurrence_summary.is_some());
        assert_eq!(master.original_start, None);
        let once = events.iter().find(|ev| ev.summary == "Once").unwrap();
        assert!(!once.recurring);
    }

    /// An all-day override's place in the series is its civil date, as the series' starts are.
    #[test]
    fn an_all_day_override_keeps_its_date_in_the_series() {
        let feed = "BEGIN:VEVENT\nUID:d1\nSUMMARY:Bins\n\
                    DTSTART;VALUE=DATE:20260601\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:d1\nRECURRENCE-ID;VALUE=DATE:20260608\n\
                    SUMMARY:Bins\nDTSTART;VALUE=DATE:20260609\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let tz: ChronoTz = "Pacific/Auckland".parse().unwrap();
        let events = parse_feed_within(feed, "f", s, e, tz);
        let moved = events.iter().find(|ev| ev.start == "2026-06-09").unwrap();
        assert_eq!(moved.original_start.as_deref(), Some("2026-06-08"));
        assert!(events.iter().all(|ev| ev.start != "2026-06-08"));
    }

    /// An override with a rule of its own ("this and following"): only its first occurrence is the
    /// one its RECURRENCE-ID names; the rest are known by their own starts.
    #[test]
    fn only_the_named_occurrence_of_an_override_with_a_rule_keeps_its_place() {
        let feed = "BEGIN:VEVENT\nUID:s4\nSUMMARY:Weekly\n\
                    DTSTART:20261005T100000Z\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:s4\nRECURRENCE-ID;RANGE=THISANDFUTURE:20261012T100000Z\n\
                    SUMMARY:Weekly\nDTSTART:20261012T090000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 10, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 10, 31, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        let at = |start: &str| events.iter().find(|ev| ev.start == start).unwrap();
        assert_eq!(
            at("2026-10-12T09:00:00Z").original_start.as_deref(),
            Some("2026-10-12T10:00:00Z")
        );
        assert_eq!(at("2026-10-19T09:00:00Z").original_start, None);
    }

    // --- occurrence identity: RECURRENCE-ID overrides and the all-day value space (D8) ---------
    //
    // The skip set built in `parse_feed_within` prunes the series MASTER; applying it to the
    // override block deleted the override itself, and all-day starts lived in two different value
    // spaces so the skip never matched them at all.

    /// A 5-day all-day banner series, plus a window with headroom on both sides.
    ///
    /// The headroom is load-bearing: `rrule` resolves a `VALUE=DATE` DTSTART at midnight in the
    /// MACHINE's zone, so the first occurrence's instant sits up to 14 hours either side of UTC
    /// midnight and a window starting on the series' own first day would admit or drop it
    /// depending on where the test runs. What is under test is the civil date each admitted
    /// occurrence renders as, not which instants the window admits.
    const ALL_DAY_SERIES: &str = "BEGIN:VEVENT\nUID:s5\nSUMMARY:Daily banner\n\
                                  DTSTART;VALUE=DATE:20260601\nDTEND;VALUE=DATE:20260602\n\
                                  RRULE:FREQ=DAILY;COUNT=5\nEND:VEVENT";

    fn wide_window() -> (DateTime<Utc>, DateTime<Utc>) {
        (
            Utc.with_ymd_and_hms(2026, 5, 25, 0, 0, 0).unwrap(),
            Utc.with_ymd_and_hms(2026, 7, 1, 0, 0, 0).unwrap(),
        )
    }

    /// The three zones that expose an all-day drift: UTC and one on each side of it.
    fn zones() -> [ChronoTz; 3] {
        [
            ChronoTz::UTC,
            chrono_tz::Asia::Tokyo,
            chrono_tz::America::Los_Angeles,
        ]
    }

    #[test]
    fn recurrence_id_override_that_does_not_move_still_renders() {
        // The commonest override by far: "change just this one" edits the title or the room and
        // leaves the time alone, so the override's DTSTART equals its own RECURRENCE-ID. Applying
        // the series' skip set to the override block deleted it — and the master's occurrence at
        // that instant is (correctly) removed too, so the occurrence vanished from the calendar
        // altogether rather than merely losing its edit.
        let feed = "BEGIN:VEVENT\nUID:s3\nSUMMARY:Weekly\n\
                    DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:s3\nRECURRENCE-ID:20260608T100000Z\n\
                    SUMMARY:Weekly (new room)\nLOCATION:Room 5\n\
                    DTSTART:20260608T100000Z\nDTEND:20260608T110000Z\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        // 5 Mondays; Jun 8 is the override's, not the master's.
        assert_eq!(events.len(), 5);
        let edited: Vec<&CalendarEvent> = events
            .iter()
            .filter(|ev| ev.start == "2026-06-08T10:00:00Z")
            .collect();
        assert_eq!(
            edited.len(),
            1,
            "the edited occurrence renders exactly once"
        );
        assert_eq!(edited[0].summary, "Weekly (new room)");
        assert_eq!(edited[0].location.as_deref(), Some("Room 5"));
    }

    #[test]
    fn an_override_never_collides_with_the_master_row_id() {
        // The mirror keeps one row per id (`calendar::replace_band` keeps the last copy of a
        // repeated one). Two events at one id would overwrite each other on every poll — one of them
        // never shown, and the row rewritten each time — so an override must never share its
        // master's.
        let timed = "BEGIN:VEVENT\nUID:s3\nSUMMARY:Weekly\n\
                     DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                     RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                     BEGIN:VEVENT\nUID:s3\nRECURRENCE-ID:20260608T100000Z\n\
                     SUMMARY:Weekly (new room)\nDTSTART:20260608T100000Z\nEND:VEVENT"
            .to_string();
        let all_day = format!(
            "{ALL_DAY_SERIES}\nBEGIN:VEVENT\nUID:s5\nRECURRENCE-ID;VALUE=DATE:20260603\n\
             SUMMARY:Banner (renamed)\nDTSTART;VALUE=DATE:20260603\n\
             DTEND;VALUE=DATE:20260604\nEND:VEVENT"
        );
        let (s, e) = wide_window();
        for tz in zones() {
            for feed in [&timed, &all_day] {
                let events = parse_feed_within(feed, "f", s, e, tz);
                let ids: HashSet<&String> = events.iter().map(|ev| &ev.id).collect();
                assert_eq!(ids.len(), events.len(), "duplicate row id in {tz}");
            }
        }
    }

    #[test]
    fn an_all_day_cancellation_override_removes_that_day() {
        // An all-day RECURRENCE-ID resolves through `parse_any`'s noon anchor while the master's
        // occurrences came back as raw midnights from `rrule`, so the skip set could never match
        // and a cancelled day still rendered. One value space is what makes the cancellation land.
        let feed = format!(
            "{ALL_DAY_SERIES}\nBEGIN:VEVENT\nUID:s5\nRECURRENCE-ID;VALUE=DATE:20260603\n\
             STATUS:CANCELLED\nDTSTART;VALUE=DATE:20260603\nEND:VEVENT"
        );
        let (s, e) = wide_window();
        for tz in zones() {
            let events = parse_feed_within(&feed, "f", s, e, tz);
            assert_eq!(events.len(), 4, "cancelled day still present in {tz}");
            assert!(!events.iter().any(|ev| ev.start == "2026-06-03"));
        }
    }

    #[test]
    fn an_all_day_override_replaces_only_that_day() {
        // The all-day twin of the headline: the override renders in place of the master's day,
        // once, carrying its own title — in every zone, since both sides of the comparison are
        // now civil dates anchored the same way.
        let feed = format!(
            "{ALL_DAY_SERIES}\nBEGIN:VEVENT\nUID:s5\nRECURRENCE-ID;VALUE=DATE:20260603\n\
             SUMMARY:Banner (renamed)\nDTSTART;VALUE=DATE:20260603\n\
             DTEND;VALUE=DATE:20260604\nEND:VEVENT"
        );
        let (s, e) = wide_window();
        for tz in zones() {
            let events = parse_feed_within(&feed, "f", s, e, tz);
            assert_eq!(events.len(), 5, "wrong occurrence count in {tz}");
            let on_day: Vec<&CalendarEvent> = events
                .iter()
                .filter(|ev| ev.start == "2026-06-03")
                .collect();
            assert_eq!(on_day.len(), 1, "the overridden day doubled in {tz}");
            assert_eq!(on_day[0].summary, "Banner (renamed)");
            assert!(events.iter().any(|ev| ev.start == "2026-06-02"));
        }
    }

    #[test]
    fn an_all_day_series_keeps_its_civil_date_across_zones() {
        // The recurring analogue of `all_day_keeps_its_calendar_date_across_zones`. An expanded
        // all-day occurrence is a civil date with no instant, so it must read as the day the feed
        // names in every zone; rendering `rrule`'s raw instant drifted the whole series a day.
        let (s, e) = wide_window();
        for tz in zones() {
            let events = parse_feed_within(ALL_DAY_SERIES, "f", s, e, tz);
            let dates: Vec<&str> = events.iter().map(|ev| ev.start.as_str()).collect();
            assert_eq!(
                dates,
                [
                    "2026-06-01",
                    "2026-06-02",
                    "2026-06-03",
                    "2026-06-04",
                    "2026-06-05"
                ],
                "all-day series drifted in {tz}"
            );
            assert!(events.iter().all(|ev| ev.all_day));
        }
    }

    #[test]
    fn chained_recurrence_id_overrides_each_keep_their_new_slot() {
        // Two overrides that swap Mondays: A takes B's slot and B takes A's. Both instants are in
        // the series' skip set, so the master vacates both and each override renders at its own
        // new start. This is the shape that discriminates the fix from "exclude only the block's
        // own RECURRENCE-ID from the skip set" — under that rule A's new start is still B's
        // RECURRENCE-ID, so A would be deleted anyway.
        let feed = "BEGIN:VEVENT\nUID:s4\nSUMMARY:Weekly\n\
                    DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:s4\nRECURRENCE-ID:20260608T100000Z\n\
                    SUMMARY:A moved to Jun 15\nDTSTART:20260615T100000Z\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:s4\nRECURRENCE-ID:20260615T100000Z\n\
                    SUMMARY:B moved to Jun 8\nDTSTART:20260608T100000Z\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 5);
        let at = |start: &str| {
            events
                .iter()
                .find(|ev| ev.start == start)
                .map(|ev| ev.summary.as_str())
        };
        assert_eq!(at("2026-06-15T10:00:00Z"), Some("A moved to Jun 15"));
        assert_eq!(at("2026-06-08T10:00:00Z"), Some("B moved to Jun 8"));
        let ids: HashSet<&String> = events.iter().map(|ev| &ev.id).collect();
        assert_eq!(ids.len(), events.len());
    }

    #[test]
    fn a_weekly_series_shares_one_uid_and_varies_only_the_start() {
        // The premise the mirror's occurrence key rests on (INVARIANTS I-04, and the (uid, start)
        // dedup in `calendar::agenda_query`): every expanded occurrence carries the SERIES uid, so
        // the uid alone names the series and only uid + instant names one occurrence. If
        // `make_event` ever minted a per-occurrence uid, that dedup would quietly become a no-op.
        let feed = "BEGIN:VEVENT\nUID:e\nSUMMARY:Weekly sync\n\
                    DTSTART:20260601T100000Z\nDTEND:20260601T103000Z\n\
                    RRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT";
        let s = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 5);
        assert!(events.iter().all(|ev| ev.uid.as_deref() == Some("e")));
        let starts: HashSet<&str> = events.iter().map(|ev| ev.start.as_str()).collect();
        assert_eq!(starts.len(), 5, "occurrences must differ only by start");
    }

    /// The summary of the first occurrence a one-VEVENT feed expands to, for a user in `tz`.
    fn summary_of(vevent_lines: &str, tz: ChronoTz) -> Option<String> {
        let feed = format!("BEGIN:VEVENT\nUID:r\nSUMMARY:Series\n{vevent_lines}\nEND:VEVENT");
        let s = Utc.with_ymd_and_hms(2026, 1, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2027, 12, 31, 0, 0, 0).unwrap();
        let events = parse_feed_within(&feed, "f", s, e, tz);
        events.first().unwrap().recurrence_summary.clone()
    }

    /// The popover's repeat line reads like Google's ("Weekly on Monday"), never the raw rule.
    #[test]
    fn a_series_says_how_it_repeats_in_words() {
        let london = chrono_tz::Europe::London;
        assert_eq!(
            summary_of(
                "DTSTART;TZID=Europe/London:20261012T090000\nRRULE:FREQ=WEEKLY;BYDAY=MO",
                london
            )
            .as_deref(),
            Some("Weekly on Monday")
        );
        // The rule's implied day comes from the start in its own zone: 09:00 on Tuesday in Auckland
        // is still Monday in UTC and in London.
        assert_eq!(
            summary_of(
                "DTSTART;TZID=Pacific/Auckland:20261013T090000\nrrule:freq=weekly",
                london
            )
            .as_deref(),
            Some("Weekly on Tuesday")
        );
        // A floating start repeats in the user's zone, and its UNTIL is shown there: 21:00 UTC on
        // 31-12 is already 10:00 on 01-01 in Auckland, after that day's 09:00.
        let floating = "DTSTART:20261013T090000\nRRULE:FREQ=DAILY;UNTIL=20261231T210000Z\n\
                        EXDATE:20261015T090000";
        assert_eq!(
            summary_of(floating, chrono_tz::Pacific::Auckland).as_deref(),
            Some("Daily, until 01-01-2027")
        );
        assert_eq!(
            summary_of(floating, london).as_deref(),
            Some("Daily, until 31-12-2026")
        );
        assert_eq!(
            summary_of("DTSTART;VALUE=DATE:20261013\nRRULE:FREQ=YEARLY", london).as_deref(),
            Some("Annually on 13 October")
        );
        assert_eq!(
            summary_of(
                "DTSTART:20261013T090000Z\nRRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2",
                london
            )
            .as_deref(),
            Some(crate::calendar_recur::spec::CUSTOM_RULE)
        );
        // A one-off event has no summary at all.
        assert_eq!(summary_of("DTSTART:20261013T090000Z", london), None);
    }

    /// An EXRULE's occurrences stay out of the calendar (the crate dropped the line before its
    /// `exrule` feature was turned on). One PM can't walk safely, or that the crate refuses, costs
    /// only the dates it would exclude, never the series.
    #[test]
    fn an_exrule_takes_its_occurrences_out() {
        let feed = "BEGIN:VEVENT\nUID:x\nSUMMARY:Weekdays\n\
                    DTSTART:20261005T090000Z\nRRULE:FREQ=DAILY;COUNT=14\n\
                    EXRULE:FREQ=WEEKLY;BYDAY=SA,SU\nEND:VEVENT";
        let (s, e) = (
            Utc.with_ymd_and_hms(2026, 10, 1, 0, 0, 0).unwrap(),
            Utc.with_ymd_and_hms(2026, 10, 31, 0, 0, 0).unwrap(),
        );
        let count = |feed: &str| parse_feed_within(feed, "f", s, e, ChronoTz::UTC).len();
        // 05-10 to 18-10 is two weeks; the four weekend days go.
        assert_eq!(count(feed), 10);
        assert!(!parse_feed_within(feed, "f", s, e, ChronoTz::UTC)
            .iter()
            .any(|ev| ev.start.starts_with("2026-10-10")));
        let every_minute = (0..60).map(|n| n.to_string()).collect::<Vec<_>>().join(",");
        for unwalkable in [
            "EXRULE:FREQ=SECONDLY".to_string(),
            "EXRULE;X-A=\"a:FREQ=DAILY;\":FREQ=SECONDLY".to_string(),
            format!("EXRULE:FREQ=DAILY;BYHOUR=0,1,2,3;BYMINUTE={every_minute}"),
            "EXRULE:FREQ=WEEKLY;BYDAY=XX".to_string(),
        ] {
            let feed = feed.replace("EXRULE:FREQ=WEEKLY;BYDAY=SA,SU", &unwalkable);
            assert_eq!(count(&feed), 14, "{unwalkable}");
        }
        // A floating UNTIL on a floating start is RFC 5545's own form. The crate refuses it, so PM
        // writes it as an instant.
        let floating = feed
            .replace("BYDAY=SA,SU", "BYDAY=SA,SU;UNTIL=20261231T090000")
            .replace("DTSTART:20261005T090000Z", "DTSTART:20261005T090000");
        assert_eq!(count(&floating), 10);
    }

    /// The starts a one-VEVENT feed expands to in November and December 2026, for a user in `tz`.
    fn starts_of(lines: &[&str], tz: ChronoTz) -> Vec<String> {
        let feed = format!("BEGIN:VEVENT\nUID:q\n{}\nEND:VEVENT", lines.join("\n"));
        let s = Utc.with_ymd_and_hms(2026, 11, 1, 0, 0, 0).unwrap();
        let e = Utc.with_ymd_and_hms(2026, 12, 31, 0, 0, 0).unwrap();
        parse_feed_within(&feed, "f", s, e, tz)
            .into_iter()
            .map(|ev| ev.start)
            .collect()
    }

    /// A repeating event whose dates PM reads another way than the `rrule` crate does still shows:
    /// a zone that isn't IANA's (Outlook and Exchange write Windows names), a quoted one, an
    /// exception in another zone's name. Each used to make the crate refuse the rule, and the whole
    /// series vanished from a listing that called itself complete.
    #[test]
    fn a_series_with_a_zone_pm_does_not_know_keeps_its_occurrences() {
        let berlin = chrono_tz::Europe::Berlin;
        // 09:00 in Berlin's winter is 08:00 UTC. The second of three is taken out.
        let want = ["2026-11-02T08:00:00Z", "2026-11-16T08:00:00Z"];
        for (start, exception) in [
            (
                "DTSTART;TZID=W. Europe Standard Time:20261102T090000",
                "EXDATE;TZID=W. Europe Standard Time:20261109T090000",
            ),
            (
                "DTSTART;TZID=Europe/Berlin:20261102T090000",
                "EXDATE;TZID=W. Europe Standard Time:20261109T090000",
            ),
            (
                "DTSTART;TZID=\"Europe/Berlin\":20261102T090000",
                "EXDATE;TZID=\"Europe/Berlin\":20261109T090000",
            ),
            (
                "DTSTART;TZID=\"W. Europe Standard Time\":20261102T090000",
                "EXDATE:20261109T080000Z",
            ),
            // No zone at all: the user's, for the exception as for the start, whatever this
            // computer's is.
            ("DTSTART:20261102T090000", "EXDATE:20261109T090000"),
        ] {
            assert_eq!(
                starts_of(&[start, "RRULE:FREQ=WEEKLY;COUNT=3", exception], berlin),
                want,
                "{start} {exception}"
            );
        }
        // An exception with no zone is read in the series' own, not the user's.
        assert_eq!(
            starts_of(
                &[
                    "DTSTART;TZID=Asia/Tokyo:20261102T090000",
                    "RRULE:FREQ=WEEKLY;COUNT=2",
                    "EXDATE:20261109T090000"
                ],
                berlin
            ),
            ["2026-11-02T00:00:00Z"]
        );
        // The series keeps its wall time when the clocks change: 09:00 in Berlin's summer is 07:00
        // UTC, and it starts there.
        assert_eq!(
            starts_of(
                &[
                    "DTSTART;TZID=W. Europe Standard Time:20261019T090000",
                    "RRULE:FREQ=WEEKLY;COUNT=3"
                ],
                berlin
            ),
            ["2026-11-02T08:00:00Z"]
        );
        // An added date in such a zone is kept too, and one given as a period by its start.
        assert_eq!(
            starts_of(
                &[
                    "DTSTART;TZID=W. Europe Standard Time:20261102T090000",
                    "RRULE:FREQ=WEEKLY;COUNT=1",
                    "RDATE;TZID=W. Europe Standard Time:20261104T090000",
                    "RDATE;VALUE=PERIOD:20261105T080000Z/PT1H"
                ],
                berlin
            ),
            [
                "2026-11-02T08:00:00Z",
                "2026-11-04T08:00:00Z",
                "2026-11-05T08:00:00Z"
            ]
        );
    }

    /// RFC 5545 wants a timed series' UNTIL in UTC, and the crate insists; real files write a date
    /// (that whole day counts) or a time with no `Z` (the series' own zone).
    #[test]
    fn an_until_that_is_a_date_or_has_no_z_ends_the_series_where_it_says() {
        let paris = chrono_tz::Europe::Paris;
        let start = "DTSTART;TZID=Europe/Paris:20261102T090000";
        for until in ["20261104", "20261104T090000", "20261104T080000Z"] {
            let rule = format!("RRULE:FREQ=DAILY;UNTIL={until}");
            assert_eq!(
                starts_of(&[start, &rule], paris),
                [
                    "2026-11-02T08:00:00Z",
                    "2026-11-03T08:00:00Z",
                    "2026-11-04T08:00:00Z"
                ],
                "{until}"
            );
        }
        // An all-day series ends on its date, whatever form that is given in.
        for until in ["20261104", "20261104T000000Z", "20261104T235959"] {
            let rule = format!("RRULE:FREQ=DAILY;UNTIL={until}");
            assert_eq!(
                starts_of(
                    &[
                        "DTSTART;VALUE=DATE:20261102",
                        &rule,
                        "EXDATE;VALUE=DATE:20261103"
                    ],
                    paris
                ),
                ["2026-11-02", "2026-11-04"],
                "{until}"
            );
        }
        // One that ends before it starts has no occurrence, and isn't given one.
        assert!(starts_of(&[start, "RRULE:FREQ=DAILY;UNTIL=20261001T000000Z"], paris).is_empty());
    }

    /// A rule PM can't follow still has its first occurrence, which is shown (and counted for the
    /// log); before, the event was silently missing.
    #[test]
    fn a_rule_pm_cannot_follow_shows_the_first_occurrence() {
        let start = "DTSTART:20261102T090000Z";
        let first = ["2026-11-02T09:00:00Z"];
        for rule in [
            "RRULE:FREQ=WEEKLY;BYDAY=XX",
            "RRULE:FREQ=WEEKLY;X-ODD=1",
            "RRULE:FREQ=HOURLY",
        ] {
            assert_eq!(
                starts_of(&[start, rule], ChronoTz::UTC),
                first,
                "{rule} shows its first"
            );
            let object = format!(
                "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:q\n{start}\n{rule}\nEND:VEVENT\nEND:VCALENDAR"
            );
            let facts = read_object(&object, ChronoTz::UTC).unwrap();
            assert_eq!(facts.unread_rules, 1, "{rule} is counted");
        }
        // Unless that one was taken out.
        assert!(starts_of(
            &[
                start,
                "RRULE:FREQ=WEEKLY;BYDAY=XX",
                "EXDATE:20261102T090000Z"
            ],
            ChronoTz::UTC
        )
        .is_empty());
        let fine = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:q\nDTSTART:20261102T090000Z\n\
                    RRULE:FREQ=WEEKLY\nEND:VEVENT\nEND:VCALENDAR";
        assert_eq!(
            read_object(fine, ChronoTz::UTC).unwrap().unread_rules,
            0,
            "an ordinary rule isn't"
        );
    }

    /// A parameter's quotes are its wrapping: they aren't part of the value, and a `;` or `:` inside
    /// them ends nothing.
    #[test]
    fn a_quoted_parameter_is_read_whole_and_without_its_quotes() {
        assert_eq!(
            param("CN=\"Smith; Jo\";PARTSTAT=ACCEPTED", "PARTSTAT"),
            Some("ACCEPTED")
        );
        assert_eq!(
            param("CN=\"Smith; Jo\";PARTSTAT=ACCEPTED", "CN"),
            Some("Smith; Jo")
        );
        assert_eq!(param("TZID=\"Europe/Paris\"", "tzid"), Some("Europe/Paris"));
        assert_eq!(param("CN=Ada Lovelace", "CN"), Some("Ada Lovelace"));
        // Quotes that never close are read as they were: nothing after them is lost.
        assert_eq!(param("CN=\"Jo;ROLE=CHAIR", "ROLE"), Some("CHAIR"));
        assert_eq!(param("CN=Jo", "ROLE"), None);

        let guests = ics_attendees(&block(&[
            "ATTENDEE;CN=\"Jo: home\";PARTSTAT=DECLINED:mailto:jo@example.org",
        ]));
        assert_eq!(guests[0].name.as_deref(), Some("Jo: home"));
        assert_eq!(guests[0].email.as_deref(), Some("jo@example.org"));
        assert_eq!(guests[0].response.as_deref(), Some("declined"));
        // 09:00 in Paris, whoever is reading.
        assert_eq!(
            starts_of(
                &["DTSTART;TZID=\"Europe/Paris\":20261102T090000"],
                ChronoTz::UTC
            ),
            ["2026-11-02T08:00:00Z"]
        );
    }

    /// The organiser is a name or an address, never a server's own path for the person.
    #[test]
    fn an_organizer_known_only_by_a_server_path_is_not_shown_as_one() {
        let organizer = |line: &str| {
            let feed = format!("BEGIN:VEVENT\nUID:o\nDTSTART:20260615T090000Z\n{line}\nEND:VEVENT");
            let (s, e) = window();
            parse_feed_within(&feed, "f", s, e, ChronoTz::UTC)
                .remove(0)
                .organizer
        };
        for (line, want) in [
            (
                "ORGANIZER;CN=\"Jo: home\":mailto:jo@example.org",
                Some("Jo: home"),
            ),
            ("ORGANIZER:mailto:jo@example.org", Some("jo@example.org")),
            ("ORGANIZER:jo@example.org", Some("jo@example.org")),
            (
                "ORGANIZER;EMAIL=jo@example.org:/1234/principal/",
                Some("jo@example.org"),
            ),
            (
                "ORGANIZER;CN=\"\":mailto:jo@example.org",
                Some("jo@example.org"),
            ),
            ("ORGANIZER:/1234/principal/", None),
            ("ORGANIZER:urn:uuid:1234", None),
        ] {
            assert_eq!(organizer(line).as_deref(), want, "{line}");
        }
    }

    /// A rule too costly to walk from its start isn't walked, whatever else the block holds.
    #[test]
    fn a_rule_making_too_many_starts_is_not_walked() {
        let (s, e) = (
            Utc.with_ymd_and_hms(2026, 10, 1, 0, 0, 0).unwrap(),
            Utc.with_ymd_and_hms(2026, 10, 31, 0, 0, 0).unwrap(),
        );
        let every_minute = (0..60).map(|n| n.to_string()).collect::<Vec<_>>().join(",");
        for rules in [
            "RRULE:FREQ=DAILY\nRRULE:FREQ=SECONDLY".to_string(),
            format!("RRULE:FREQ=DAILY;BYMINUTE={every_minute}"),
        ] {
            let feed = format!(
                "BEGIN:VEVENT\nUID:y\nSUMMARY:Busy\nDTSTART:20000101T000000Z\n{rules}\nEND:VEVENT"
            );
            assert!(
                parse_feed_within(&feed, "f", s, e, ChronoTz::UTC).is_empty(),
                "{rules}"
            );
        }
        // Twice a day is an ordinary rule.
        let twice = "BEGIN:VEVENT\nUID:z\nSUMMARY:Pills\nDTSTART:20261001T090000Z\n\
                     RRULE:FREQ=DAILY;BYHOUR=9,21;COUNT=4\nEND:VEVENT";
        assert_eq!(parse_feed_within(twice, "f", s, e, ChronoTz::UTC).len(), 4);
    }

    #[test]
    fn a_feed_cut_mid_vevent_reports_the_parse_incomplete() {
        // A body that stops partway through a VEVENT (a truncated transfer that still reads as a
        // clean 200) loses that block silently — `vevents` drops the unclosed `cur`. The events it
        // DID parse are still good, so they're kept; what must not happen is the mirror treating
        // them as the whole picture and reaping the tail.
        let cut = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nSUMMARY:Standup\n\
                   DTSTART:20260615T090000Z\nEND:VEVENT\n\
                   BEGIN:VEVENT\nUID:b\nDTSTART:20260616T090000Z";
        let whole = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nSUMMARY:Standup\n\
                     DTSTART:20260615T090000Z\nEND:VEVENT\n\
                     BEGIN:VEVENT\nUID:b\nDTSTART:20260616T090000Z\nEND:VEVENT\n\
                     END:VCALENDAR";
        let (s, e) = window();
        let (events, complete) = parse_feed_within_reporting(cut, "f", s, e, ChronoTz::UTC);
        assert!(!complete, "an unterminated block is an incomplete parse");
        assert_eq!(events.len(), 1, "the terminated block still parses");
        let ids = |evs: &[CalendarEvent]| evs.iter().map(|ev| ev.id.clone()).collect::<Vec<_>>();
        assert_eq!(
            ids(&events),
            ids(&parse_feed_within(cut, "f", s, e, ChronoTz::UTC)),
            "the thin wrapper must parse identically"
        );

        let (events, complete) = parse_feed_within_reporting(whole, "f", s, e, ChronoTz::UTC);
        assert!(complete, "a properly terminated feed is complete");
        assert_eq!(events.len(), 2);
    }

    #[test]
    fn hitting_the_expanded_event_cap_reports_incomplete() {
        // Both defensive caps drop events without failing, so both must report incompleteness — and
        // a feed comfortably inside them must not, or every sync would withhold every deletion
        // forever. Driven through the cap-injected core rather than a synthesised 100k-event feed.
        let feed = "BEGIN:VEVENT\nUID:a\nDTSTART:20260615T090000Z\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:b\nDTSTART:20260616T090000Z\nEND:VEVENT\n\
                    BEGIN:VEVENT\nUID:c\nDTSTART:20260617T090000Z\nEND:VEVENT";
        let (s, e) = window();
        let capped = |max_vevents, max_events| {
            let (events, complete) =
                parse_within_capped(feed, "f", s, e, ChronoTz::UTC, max_vevents, max_events);
            (events.len(), complete)
        };
        assert_eq!(capped(10, 10), (3, true), "well inside both caps");
        assert_eq!(capped(2, 10), (2, false), "a block past the VEVENT cap");
        assert_eq!(
            capped(10, 2),
            (2, false),
            "an occurrence past the event cap"
        );
        // Exactly on the occurrence cap reads as clamped: nothing distinguishes it from a feed that
        // had one more event to give.
        assert_eq!(capped(10, 3), (3, false), "landing exactly on the cap");
    }

    #[test]
    fn duration_property_supplies_the_end_time() {
        // DTSTART + DURATION (no DTEND) must yield a real end, not a zero-length point.
        let feed = "BEGIN:VEVENT\nUID:dur\nSUMMARY:Workshop\n\
                    DTSTART:20260615T090000Z\nDURATION:PT2H30M\nEND:VEVENT";
        let (s, e) = window();
        let events = parse_feed_within(feed, "f", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].start, "2026-06-15T09:00:00Z");
        assert_eq!(events[0].end.as_deref(), Some("2026-06-15T11:30:00Z"));
    }

    #[test]
    fn parses_duration_forms() {
        assert_eq!(parse_duration("PT1H"), Some(Duration::hours(1)));
        assert_eq!(parse_duration("P2W"), Some(Duration::weeks(2)));
        assert_eq!(
            parse_duration("P1DT2H30M"),
            Some(Duration::minutes(24 * 60 + 150))
        );
        assert_eq!(parse_duration("-PT30M"), Some(Duration::minutes(-30)));
        assert_eq!(parse_duration("P"), None);
        assert_eq!(parse_duration("PT1X"), None);
    }

    // --- ATTENDEE parsing (card 11 audit) -------------------------------------------------------
    //
    // Google and Graph have populated attendees since v40; ICS did not, so every Apple/ICS
    // subscription mirrored an empty guest list. These pin the gap closed.

    fn block(lines: &[&str]) -> Vec<String> {
        lines.iter().map(|s| s.to_string()).collect()
    }

    /// One ATTENDEE line per guest — taking only the first would report a meeting as having one.
    #[test]
    fn every_attendee_line_is_parsed() {
        let b = block(&[
            "ATTENDEE;CN=Ada Lovelace;PARTSTAT=ACCEPTED:mailto:ada@example.com",
            "ATTENDEE;CN=Alan Turing;ROLE=OPT-PARTICIPANT;PARTSTAT=TENTATIVE:mailto:alan@example.com",
            "ATTENDEE:mailto:bare@example.com",
        ]);
        let got = ics_attendees(&b);
        assert_eq!(got.len(), 3);

        assert_eq!(got[0].name.as_deref(), Some("Ada Lovelace"));
        assert_eq!(got[0].email.as_deref(), Some("ada@example.com"));
        assert_eq!(got[0].response.as_deref(), Some("accepted"));
        assert!(!got[0].optional);

        assert_eq!(got[1].response.as_deref(), Some("tentative"));
        assert!(got[1].optional, "OPT-PARTICIPANT is the optional role");

        // A bare `ATTENDEE:mailto:…` is valid and common — it must still round-trip.
        assert_eq!(got[2].email.as_deref(), Some("bare@example.com"));
        assert_eq!(got[2].name, None);
        assert_eq!(got[2].response, None);
    }

    /// PARTSTAT lands in the same vocabulary Google/Graph are mapped onto, and an unknown value is
    /// passed through rather than silently becoming "needsAction".
    #[test]
    fn partstat_normalises_to_the_shared_vocabulary() {
        assert_eq!(partstat("NEEDS-ACTION"), "needsAction");
        assert_eq!(partstat("declined"), "declined");
        assert_eq!(partstat("X-WEIRD"), "x-weird");
    }

    /// Property names are case-insensitive per RFC 5545, and a VEVENT with no guests is empty
    /// rather than a phantom entry.
    #[test]
    fn attendee_matching_is_case_insensitive_and_absence_is_empty() {
        let b = block(&["attendee;cn=Grace:MAILTO:grace@example.com"]);
        let got = ics_attendees(&b);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].name.as_deref(), Some("Grace"));
        assert_eq!(got[0].email.as_deref(), Some("grace@example.com"));

        assert!(ics_attendees(&block(&["SUMMARY:Solo work"])).is_empty());
    }

    /// An ICS feed can't say which guest is the connected account, and CHAIR is a role rather than
    /// a claim of organisership — guessing either would mislabel real people in the popup.
    #[test]
    fn ics_never_claims_self_or_organizer() {
        let b = block(&["ATTENDEE;CN=Chair;ROLE=CHAIR:mailto:chair@example.com"]);
        let got = ics_attendees(&b);
        assert!(!got[0].is_self);
        assert!(!got[0].organizer);
        assert!(!got[0].optional, "CHAIR is required, not optional");
    }

    /// An alarm's lines are the alarm's: Apple writes a UID, a description and sometimes a guest on
    /// each, and one listed before the event's own properties must not be read as the event's.
    #[test]
    fn an_alarm_inside_an_event_is_not_the_event() {
        let text = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nBEGIN:VALARM\r\nUID:alarm-1\r\n\
                    DESCRIPTION:Reminder\r\nDURATION:PT5M\r\nATTENDEE:mailto:alarm@example.org\r\n\
                    END:VALARM\r\nUID:event-1\r\nSUMMARY:Dentist\r\nDTSTART:20260615T090000Z\r\n\
                    END:VEVENT\r\nEND:VCALENDAR\r\n";
        let (s, e) = window();
        let events = parse_feed_within(text, "f", s, e, ChronoTz::UTC);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].uid.as_deref(), Some("event-1"));
        assert_eq!(events[0].description, None);
        assert_eq!(events[0].end, None);
        assert!(events[0].attendees.is_empty());
        assert_eq!(
            read_object(text, ChronoTz::UTC).unwrap().uid.as_deref(),
            Some("event-1")
        );
    }

    #[test]
    fn many_objects_are_one_listing_with_your_own_entry_marked() {
        let object = |uid: &str, extra: &str| {
            format!(
                "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{uid}\r\n\
                 DTSTART:20260615T090000Z\r\n{extra}END:VEVENT\r\nEND:VCALENDAR\r\n"
            )
        };
        let a = object("a", "ATTENDEE:mailto:Me@Example.org\r\n");
        let b = object(
            "b",
            "ATTENDEE;CN=\"Me: home\";EMAIL=me@example.org:urn:uuid:1234\r\n\
             ATTENDEE:mailto:other@example.org\r\n",
        );
        let (s, e) = window();
        let own = ["me@example.org".to_string()];
        let (events, complete) = parse_objects(
            [(a.as_str(), "\"1\""), (&b, "\"2\"")],
            "c",
            s,
            e,
            ChronoTz::UTC,
            &own,
        );
        assert!(complete);
        let guests: Vec<(Option<&str>, bool)> = events
            .iter()
            .flat_map(|ev| ev.attendees.iter())
            .map(|g| (g.email.as_deref(), g.is_self))
            .collect();
        assert_eq!(
            guests,
            [
                (Some("Me@Example.org"), true),
                (Some("me@example.org"), true),
                (Some("other@example.org"), false)
            ]
        );
        assert_eq!(events[0].calendar_id, "c");
        assert_eq!(events[0].etag.as_deref(), Some("\"1\""));
        // A file cut short says the listing isn't the whole.
        let (_, complete) = parse_objects(
            [("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:z\r\n", "")],
            "c",
            s,
            e,
            ChronoTz::UTC,
            &[],
        );
        assert!(!complete);
    }

    /// An event in an account's own calendar keeps its row wherever it is moved to, and so does one
    /// occurrence of a series; a feed's rows keep the names they always had.
    #[test]
    fn an_objects_rows_are_named_by_the_event_and_not_by_its_time() {
        let file = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:one\r\nDTSTART:20260615T090000Z\r\n\
                    LAST-MODIFIED:20260601T080000Z\r\nORGANIZER:mailto:Me@example.org\r\n\
                    END:VEVENT\r\nEND:VCALENDAR\r\n";
        let series = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:s\r\nDTSTART:20260601T090000Z\r\n\
                      RRULE:FREQ=WEEKLY;COUNT=3\r\nEXDATE:20260608T090000Z\r\nEND:VEVENT\r\n\
                      BEGIN:VEVENT\r\nUID:s\r\nRECURRENCE-ID:20260615T090000Z\r\n\
                      ORGANIZER:mailto:other@example.org\r\n\
                      DTSTART:20260616T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let (s, e) = window();
        let own = ["me@example.org".to_string()];
        let objects = [(file, "\"1\""), (series, "\"2\"")];
        let (events, _) = parse_objects(objects, "c", s, e, ChronoTz::UTC, &own);
        let ids: Vec<&str> = events.iter().map(|ev| ev.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "c:one",
                "c:s:2026-06-01T09:00:00Z",
                "c:s:2026-06-15T09:00:00Z"
            ]
        );
        assert_eq!(events[0].updated.as_deref(), Some("2026-06-01T08:00:00Z"));
        assert_eq!(events[0].series_id, None);
        assert_eq!(events[2].series_id.as_deref(), Some("s"));
        assert_eq!(events[2].start, "2026-06-16T10:00:00Z");
        let mine: Vec<bool> = events.iter().map(|ev| ev.organizer_self).collect();
        assert_eq!(mine, [true, true, false]);
        let feed = parse_feed_within(file, "f", s, e, ChronoTz::UTC);
        assert_eq!(feed[0].id, "f:one:2026-06-15T09:00:00Z");
        assert_eq!(feed[0].series_id, None);
    }

    /// The occurrence cap is one for the whole calendar, not one per file.
    #[test]
    fn the_event_cap_runs_across_objects() {
        let daily = |uid: &str| {
            format!(
                "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nDTSTART:19000101T090000Z\r\n\
                 RRULE:FREQ=DAILY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
            )
        };
        let files = [daily("a"), daily("b"), daily("c")];
        let from = Utc.with_ymd_and_hms(1900, 1, 1, 0, 0, 0).unwrap();
        let to = Utc.with_ymd_and_hms(2030, 1, 1, 0, 0, 0).unwrap();
        let (events, complete) = parse_objects(
            files.iter().map(|file| (file.as_str(), "")),
            "c",
            from,
            to,
            ChronoTz::UTC,
            &[],
        );
        assert_eq!(events.len(), MAX_EVENTS);
        assert!(!complete);
    }

    #[test]
    fn an_object_pm_cannot_read_is_told_apart_from_one_with_nothing_to_show() {
        let wrap = |body: &str| format!("BEGIN:VCALENDAR\r\n{body}END:VCALENDAR\r\n");
        let event = |lines: &str| wrap(&format!("BEGIN:VEVENT\r\nUID:u\r\n{lines}END:VEVENT\r\n"));
        let tz = ChronoTz::UTC;
        assert!(read_object(&wrap("BEGIN:VTODO\r\nEND:VTODO\r\n"), tz).is_some());
        assert!(read_object(&event("DTSTART:20260615T090000Z\r\n"), tz).is_some());
        let odd = read_object(&event("DTSTART;TZID=Custom:20260615T090000\r\n"), tz).unwrap();
        assert_eq!(odd.unknown_zones, 1);
        for unreadable in [
            "<html/>".to_string(),
            "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u\r\n".to_string(),
            event(""),
            event("DTSTART:soon\r\n"),
        ] {
            assert!(read_object(&unreadable, tz).is_none(), "{unreadable:?}");
        }
    }
}
