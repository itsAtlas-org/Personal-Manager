// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! The travel check's flight evidence (docs: travel-check spec 1.3, PR 2). Bobby: "lets do flights
//! in my calendar, or just keyword "flight" maybe".
//!
//! A **leg** is one mirrored event PM trusts to say "you left zone A and landed in zone B at T". It
//! is built only from an event's own start and end zones (v65, [`crate::calendar::parse_zone`]),
//! never from a city name in a title. Three rules make one, each named by [`LegKind`] so the page
//! and the Developer probe can say which matched:
//!
//! 1. [`LegKind::Gmail`]: Gmail made it (`eventType = fromGmail`) and its title has the English
//!    word "flight" or "flights". The two zones may be the same (a flight inside one zone still
//!    says where you landed).
//! 2. [`LegKind::GmailZones`] (Bobby's yes to question 3, 29-11-2026): Gmail made it and its two
//!    zones keep different clocks, whatever the title says. It catches "Vol pour Paris" and trains.
//! 3. [`LegKind::Keyword`]: any other event with the word, two zones that keep different clocks
//!    (how someone types a flight by hand in Google's editor), organised by the calendar it is on,
//!    and no phrase from [`DENY_NEXT`] ("flight lesson", "flight of stairs").
//!
//! Every rule also needs: the event is on the main calendar of one of the user's own connected
//! accounts (a colleague's shared calendar saying "Flight to Paris" is about where THEY are), it is
//! timed (never all-day), not cancelled, not declined by the user, both zones are names `chrono_tz`
//! knows, and it lasts [`MIN_LEG_MINUTES`] to [`MAX_LEG_HOURS`]. Hotels and restaurants Gmail makes
//! are all-day or carry one zone, so rule 2 leaves them out.
//!
//! The **hint** (question 1) is weaker: one of the user's own Google events with the word in its
//! title started in the last [`HINT_HOURS`]. It names no zone; it only lets one location read start
//! a warning once location exists (PR 3b).
//!
//! Which zone the user should be in, layovers and grace periods are decided in TypeScript
//! (`whereYouShouldBe`); this module only says which events are legs. Pure apart from
//! [`rows_starting_between`].

use chrono::{DateTime, Datelike, NaiveDate, Offset, TimeDelta, TimeZone, Utc};
use chrono_tz::Tz;
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::{Error, Result};

/// The shortest event that can be a leg. Shorter is a reminder or a placeholder.
pub const MIN_LEG_MINUTES: i64 = 20;
/// The longest event that can be a leg. Longer is a trip, a "flight week", or a stay.
pub const MAX_LEG_HOURS: i64 = 24;
/// How far back and ahead of now the legs are listed (spec 1.4: `[now - 3 days, now + 2 days]`).
pub const LEGS_BACK_DAYS: i64 = 3;
pub const LEGS_AHEAD_DAYS: i64 = 2;
/// How recently a plain "flight" event must have started to count as a hint.
pub const HINT_HOURS: i64 = 48;

/// The words that, straight after "flight" or "flights", mean it isn't a journey: "flight lesson",
/// "flight school", "flight simulator", "flight test", "flight club". Singular and plural.
pub const DENY_NEXT: &[&str] = &[
    "lesson",
    "lessons",
    "training",
    "school",
    "schools",
    "simulator",
    "simulators",
    "test",
    "tests",
    "club",
    "clubs",
];
/// After "flight of": a flight of stairs or steps.
const DENY_AFTER_OF: &[&str] = &["stairs", "steps"];

/// Which rule made a leg (see the module docs).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LegKind {
    Gmail,
    GmailZones,
    Keyword,
}

/// One flight (or train) the calendar says the user is taking: from `from_zone` at `depart` to
/// `to_zone` at `arrive`. Times are UTC, `YYYY-MM-DDTHH:MM:SSZ`. `id` is the mirror row's id,
/// stable across syncs, so the page can silence one leg for good ("Not on this flight").
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FlightLeg {
    pub id: String,
    pub from_zone: String,
    pub to_zone: String,
    pub depart: String,
    pub arrive: String,
    pub kind: LegKind,
}

/// What the page asks for, about now: the legs around now and the hint.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FlightEvidence {
    pub legs: Vec<FlightLeg>,
    pub hint: bool,
}

/// One mirrored event as the rules read it: the row's own facts, plus where it sits.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LegRow {
    pub id: String,
    pub summary: String,
    pub event_type: Option<String>,
    pub start: String,
    pub end: Option<String>,
    pub all_day: bool,
    pub status: Option<String>,
    pub start_zone: Option<String>,
    pub end_zone: Option<String>,
    pub organizer_self: bool,
    /// On the main calendar of one of the user's own connected accounts (Google's primary, or
    /// Outlook's default; an iCal subscription never is).
    pub own_primary: bool,
    /// The user's own reply on the guest list is "declined".
    pub declined: bool,
    /// On a Google calendar: the hint and the Developer probe read only these (a leg needs zones,
    /// which only Google rows carry).
    pub google: bool,
}

/// The words of a title, lowercased: runs of letters, digits and `_`, the characters a regex `\b`
/// counts as part of a word.
fn words(summary: &str) -> Vec<String> {
    summary
        .split(|c: char| !(c.is_alphanumeric() || c == '_'))
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

fn is_flight_word(w: &str) -> bool {
    w == "flight" || w == "flights"
}

/// Whether the title has the word "flight" or "flights" on its own (`\bflights?\b`, any case):
/// "Flight to Paris (BA304)" does, "Inflight wifi" and "Flightless" don't. English only.
pub fn mentions_flight(summary: &str) -> bool {
    words(summary).iter().any(|w| is_flight_word(w))
}

/// Whether the title uses the word in a phrase that isn't a journey ([`DENY_NEXT`], "flight of
/// stairs"). One such phrase anywhere is enough.
pub fn denied_phrase(summary: &str) -> bool {
    let w = words(summary);
    w.iter().enumerate().any(|(i, word)| {
        if !is_flight_word(word) {
            return false;
        }
        match w.get(i + 1).map(String::as_str) {
            Some("of") => w
                .get(i + 2)
                .is_some_and(|after| DENY_AFTER_OF.contains(&after.as_str())),
            Some(next) => DENY_NEXT.contains(&next),
            None => false,
        }
    })
}

/// Whether two zones keep different clocks: their UTC offsets differ at any of `at` or at noon UTC
/// on 15 January and 15 July of each of those instants' years (so a zone that changes its clocks
/// on other dates, or not at all, differs even when the offsets agree right now: Reykjavik and
/// London in winter). The same name, or an alias of the same clocks (`Asia/Calcutta` and
/// `Asia/Kolkata`), is the same. With no instant there is nothing to compare at, and they count as
/// the same (a leg always has two).
pub fn clocks_differ(a: Tz, b: Tz, at: &[DateTime<Utc>]) -> bool {
    if a == b {
        return false;
    }
    let offset = |tz: Tz, t: DateTime<Utc>| {
        tz.offset_from_utc_datetime(&t.naive_utc())
            .fix()
            .local_minus_utc()
    };
    let mut samples: Vec<DateTime<Utc>> = at.to_vec();
    for t in at {
        for month in [1, 7] {
            if let Some(noon) =
                NaiveDate::from_ymd_opt(t.year(), month, 15).and_then(|d| d.and_hms_opt(12, 0, 0))
            {
                samples.push(Utc.from_utc_datetime(&noon));
            }
        }
    }
    samples.iter().any(|&t| offset(a, t) != offset(b, t))
}

/// A mirrored timed value (`…Z`) as an instant; a bare date or anything unreadable is `None`.
fn instant(s: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(s.trim())
        .ok()
        .map(|t| t.with_timezone(&Utc))
}

fn stamp(t: DateTime<Utc>) -> String {
    t.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// What every rule needs (see the module docs), as the row's two zones and its two instants.
struct Shape {
    from: Tz,
    to: Tz,
    from_name: String,
    to_name: String,
    depart: DateTime<Utc>,
    arrive: DateTime<Utc>,
}

impl Shape {
    fn of(row: &LegRow) -> Option<Shape> {
        if !row.own_primary || row.all_day || row.declined {
            return None;
        }
        if row.status.as_deref() == Some("cancelled") {
            return None;
        }
        let zone = |z: &Option<String>| {
            let name = z.as_deref()?.trim();
            name.parse::<Tz>().ok().map(|tz| (tz, name.to_string()))
        };
        let (from, from_name) = zone(&row.start_zone)?;
        let (to, to_name) = zone(&row.end_zone)?;
        let depart = instant(&row.start)?;
        let arrive = instant(row.end.as_deref()?)?;
        let length = arrive - depart;
        if length < TimeDelta::minutes(MIN_LEG_MINUTES) || length > TimeDelta::hours(MAX_LEG_HOURS)
        {
            return None;
        }
        Some(Shape {
            from,
            to,
            from_name,
            to_name,
            depart,
            arrive,
        })
    }

    fn clocks_differ(&self) -> bool {
        clocks_differ(self.from, self.to, &[self.depart, self.arrive])
    }
}

/// Which of the three rules a row meets, each on its own (the probe counts them apart; a leg takes
/// the first, [`classify_leg`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rules {
    pub gmail: bool,
    pub gmail_zones: bool,
    pub keyword: bool,
}

pub fn rules(row: &LegRow) -> Rules {
    Shape::of(row).map_or_else(Rules::default, |shape| rules_of(row, &shape))
}

fn rules_of(row: &LegRow, shape: &Shape) -> Rules {
    let from_gmail = row.event_type.as_deref() == Some("fromGmail");
    let word = mentions_flight(&row.summary);
    let differ = shape.clocks_differ();
    Rules {
        gmail: from_gmail && word,
        gmail_zones: from_gmail && differ,
        keyword: !from_gmail
            && word
            && differ
            && row.organizer_self
            && !denied_phrase(&row.summary),
    }
}

/// The leg a row makes, or `None` (see the module docs). A row that meets several rules is named
/// by the first: the Gmail word rule, then Gmail's two zones, then the keyword.
pub fn classify_leg(row: &LegRow) -> Option<FlightLeg> {
    let shape = Shape::of(row)?;
    let met = rules_of(row, &shape);
    let kind = if met.gmail {
        LegKind::Gmail
    } else if met.gmail_zones {
        LegKind::GmailZones
    } else if met.keyword {
        LegKind::Keyword
    } else {
        return None;
    };
    Some(FlightLeg {
        id: row.id.clone(),
        from_zone: shape.from_name,
        to_zone: shape.to_name,
        depart: stamp(shape.depart),
        arrive: stamp(shape.arrive),
        kind,
    })
}

/// The legs that touch `[from, to)` (land after `from` and leave before `to`), soonest first. The
/// same flight on two of the user's calendars (two accounts, both told by Gmail) is one leg: the
/// copy kept is the one of the first rule, then the smallest id, so the same copy is kept every
/// time and silencing it stays silenced.
pub fn flight_legs(rows: &[LegRow], from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<FlightLeg> {
    let mut legs: Vec<FlightLeg> = rows
        .iter()
        .filter_map(classify_leg)
        .filter(|leg| {
            matches!(
                (instant(&leg.depart), instant(&leg.arrive)),
                (Some(d), Some(a)) if a > from && d < to
            )
        })
        .collect();
    legs.sort_by(|x, y| {
        (
            &x.depart,
            &x.arrive,
            &x.from_zone,
            &x.to_zone,
            x.kind,
            &x.id,
        )
            .cmp(&(
                &y.depart,
                &y.arrive,
                &y.from_zone,
                &y.to_zone,
                y.kind,
                &y.id,
            ))
    });
    legs.dedup_by(|later, kept| {
        (
            &later.depart,
            &later.arrive,
            &later.from_zone,
            &later.to_zone,
        ) == (&kept.depart, &kept.arrive, &kept.from_zone, &kept.to_zone)
    });
    legs
}

/// Whether one of the user's own events with the word "flight" in its title started in the last
/// [`HINT_HOURS`], up to `now`: on the main calendar of one of their Google accounts, timed, not
/// cancelled, not declined, and not a phrase from [`DENY_NEXT`]. No zones needed.
///
/// Google rows only, like the legs (spec: Outlook and iCal flights are not covered). An Outlook
/// guest list never marks which guest is the user (Graph has no `self`), so a declined Outlook
/// invitation would read as accepted and could hint; an iCal row's owner isn't known at all.
pub fn flight_hint(rows: &[LegRow], now: DateTime<Utc>) -> bool {
    let since = now - TimeDelta::hours(HINT_HOURS);
    rows.iter().any(|row| {
        row.google
            && row.own_primary
            && !row.all_day
            && !row.declined
            && row.status.as_deref() != Some("cancelled")
            && mentions_flight(&row.summary)
            && !denied_phrase(&row.summary)
            && instant(&row.start).is_some_and(|t| t >= since && t <= now)
    })
}

/// The rows the page's read needs about `now`: every row that can make a leg touching the window,
/// and every row the hint looks at.
pub fn evidence_window(now: DateTime<Utc>) -> (DateTime<Utc>, DateTime<Utc>) {
    // A leg can leave up to MAX_LEG_HOURS before it lands inside the window.
    let read_from = now - TimeDelta::days(LEGS_BACK_DAYS) - TimeDelta::hours(MAX_LEG_HOURS);
    (read_from, now + TimeDelta::days(LEGS_AHEAD_DAYS))
}

/// The page's answer about `now` from the rows [`evidence_window`] reads.
pub fn evidence(rows: &[LegRow], now: DateTime<Utc>) -> FlightEvidence {
    FlightEvidence {
        legs: flight_legs(
            rows,
            now - TimeDelta::days(LEGS_BACK_DAYS),
            now + TimeDelta::days(LEGS_AHEAD_DAYS),
        ),
        hint: flight_hint(rows, now),
    }
}

/// The read behind [`rows_starting_between`] (`?1` and `?2` are the bounds), one constant so the
/// test of its query plan reads the very statement the app runs.
const LEG_ROWS_SQL: &str = "SELECT e.id, e.summary, e.event_type, e.start, e.end, e.all_day, \
        e.status, e.start_zone, e.end_zone, e.organizer_self, e.attendees, c.remote_id, \
        COALESCE(c.is_primary, 0), c.provider \
     FROM calendar_events e LEFT JOIN calendars c ON c.id = e.calendar_id \
     WHERE e.start >= ?1 AND e.start < ?2 \
     ORDER BY e.start, e.id";

/// The mirrored rows that start in `[from, to)`, as the rules read them, soonest first. The bounds
/// are compared as text, which is chronological for the mirror's `…Z` and bare-date starts, so the
/// read goes through `idx_calendar_events_start` rather than every row; the rules parse each start
/// again. The guest list is read only for the user's own reply, then dropped.
pub fn rows_starting_between(
    conn: &Connection,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<Vec<LegRow>> {
    let mut stmt = conn.prepare(LEG_ROWS_SQL)?;
    let rows = stmt.query_map(params![stamp(from), stamp(to)], |r| {
        let attendees = crate::calendar::text_at(r, 10)?;
        let remote: Option<String> = r.get(11)?;
        let provider: Option<String> = r.get(13)?;
        Ok(LegRow {
            id: r.get(0)?,
            summary: r.get(1)?,
            event_type: r.get(2)?,
            start: r.get(3)?,
            end: r.get(4)?,
            all_day: r.get::<_, i64>(5)? != 0,
            status: r.get(6)?,
            start_zone: r.get(7)?,
            end_zone: r.get(8)?,
            organizer_self: r.get::<_, i64>(9)? != 0,
            own_primary: r.get::<_, i64>(12)? != 0,
            declined: crate::calendar::own_declined(attendees.as_deref(), remote.as_deref())
                == Some(true),
            google: provider.as_deref() == Some("google"),
        })
    })?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(Error::from)
}

// --- the Developer probe (spec section 5, Step 0) ---

/// Counts over one stretch of mirrored Google rows, for the Developer probe: how many Gmail made,
/// how many carry zones, how many say "flight", and what each rule finds. Counts only: no title,
/// place or guest leaves this.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ProbeCounts {
    /// Rows on Google calendars.
    pub google_rows: usize,
    /// Of those, rows with at least one zone: none at all usually means no full sync has run since
    /// PM began keeping zones, not that Google sends none.
    pub google_with_a_zone: usize,
    /// Rows Gmail made (`fromGmail`), and of those: with both zones; with two zones keeping
    /// different clocks; whose title says "flight"; and both of the last two.
    pub gmail: usize,
    pub gmail_both_zones: usize,
    pub gmail_zones_differ: usize,
    pub gmail_flight_word: usize,
    pub gmail_flight_word_both_zones: usize,
    /// Other Google rows whose title says "flight", and of those with two clock-different zones.
    pub other_flight_word: usize,
    pub other_flight_word_zones_differ: usize,
    /// How many rows each rule accepts, each counted on its own (one row can meet two).
    pub rule_gmail: usize,
    pub rule_gmail_zones: usize,
    pub rule_keyword: usize,
}

fn both_zones(row: &LegRow) -> Option<(Tz, Tz)> {
    let parse = |z: &Option<String>| z.as_deref()?.trim().parse::<Tz>().ok();
    Some((parse(&row.start_zone)?, parse(&row.end_zone)?))
}

/// [`ProbeCounts`] over `rows` (pure; the caller picks the stretch).
pub fn probe_counts(rows: &[LegRow]) -> ProbeCounts {
    let mut c = ProbeCounts::default();
    for row in rows.iter().filter(|r| r.google) {
        c.google_rows += 1;
        if row.start_zone.is_some() || row.end_zone.is_some() {
            c.google_with_a_zone += 1;
        }
        let zones = both_zones(row);
        let differ = zones.is_some_and(|(a, b)| {
            let at: Vec<DateTime<Utc>> = [Some(row.start.as_str()), row.end.as_deref()]
                .into_iter()
                .flatten()
                .filter_map(instant)
                .collect();
            clocks_differ(a, b, &at)
        });
        let word = mentions_flight(&row.summary);
        if row.event_type.as_deref() == Some("fromGmail") {
            c.gmail += 1;
            c.gmail_both_zones += usize::from(zones.is_some());
            c.gmail_zones_differ += usize::from(differ);
            c.gmail_flight_word += usize::from(word);
            c.gmail_flight_word_both_zones += usize::from(word && zones.is_some());
        } else if word {
            c.other_flight_word += 1;
            c.other_flight_word_zones_differ += usize::from(differ);
        }
        let met = rules(row);
        c.rule_gmail += usize::from(met.gmail);
        c.rule_gmail_zones += usize::from(met.gmail_zones);
        c.rule_keyword += usize::from(met.keyword);
    }
    c
}

/// One leg as the probe shows it: which rule, the zones and the times. No id (a row id carries the
/// account's address) and no title.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ProbeLeg {
    pub kind: LegKind,
    pub from_zone: String,
    pub to_zone: String,
    pub depart: String,
    pub arrive: String,
}

/// The Developer probe for Step 0 of the travel check: does this vault's Gmail make flight events,
/// do they carry both zones, do their titles say "flight", and what does each rule find.
///
/// It doesn't say which Calendar scope each account's token holds (Step 0's fourth question): the
/// granted scopes are recorded only inside the token, in the keychain, and this probe reads the
/// store alone. PM asks for `calendar.readonly` (`google::CALENDAR_SCOPE`), plus `calendar.events`
/// once editing is turned on; rows Gmail made showing up in `gmail` is itself the answer that the
/// scope returns them. The dev-build `dev_google_grant_report` lists the granted scopes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FlightProbe {
    /// The stretches counted: the last 365 days (`past`) and the next 365 (`upcoming`).
    pub from: String,
    pub now: String,
    pub to: String,
    /// Where the live band starts. Every full sync re-reads rows from here on, so their zones are
    /// current; an older row keeps no zones until Google reports a change to it, so `past` can
    /// undercount and `past_live` is the part to trust.
    pub live_from: String,
    /// When PM last finished a full sync of every calendar, if ever.
    pub last_sync: Option<String>,
    pub past: ProbeCounts,
    pub past_live: ProbeCounts,
    pub upcoming: ProbeCounts,
    /// The legs from 30 days ago to 30 days ahead, soonest first.
    pub legs: Vec<ProbeLeg>,
}

/// How far the probe counts back and ahead, and how far it lists legs.
pub const PROBE_DAYS: i64 = 365;
pub const PROBE_LEG_DAYS: i64 = 30;

/// The probe over `rows` (those starting in `[now - PROBE_DAYS, now + PROBE_DAYS)`), pure.
pub fn probe(
    rows: &[LegRow],
    now: DateTime<Utc>,
    live_from: DateTime<Utc>,
    last_sync: Option<String>,
) -> FlightProbe {
    let from = now - TimeDelta::days(PROBE_DAYS);
    let to = now + TimeDelta::days(PROBE_DAYS);
    let starting = |lo: DateTime<Utc>, hi: DateTime<Utc>| -> Vec<LegRow> {
        rows.iter()
            .filter(|r| {
                crate::calendar_history::start_instant(&r.start).is_some_and(|t| t >= lo && t < hi)
            })
            .cloned()
            .collect()
    };
    let legs = flight_legs(
        rows,
        now - TimeDelta::days(PROBE_LEG_DAYS),
        now + TimeDelta::days(PROBE_LEG_DAYS),
    )
    .into_iter()
    .map(|leg| ProbeLeg {
        kind: leg.kind,
        from_zone: leg.from_zone,
        to_zone: leg.to_zone,
        depart: leg.depart,
        arrive: leg.arrive,
    })
    .collect();
    FlightProbe {
        from: stamp(from),
        now: stamp(now),
        to: stamp(to),
        live_from: stamp(live_from),
        last_sync,
        past: probe_counts(&starting(from, now)),
        past_live: probe_counts(&starting(live_from.max(from), now)),
        upcoming: probe_counts(&starting(now, to)),
        legs,
    }
}

#[cfg(test)]
#[path = "calendar_flights_tests.rs"]
mod tests;
