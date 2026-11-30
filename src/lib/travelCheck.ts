// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel check's pure parts (docs: travel-check spec, 28-11-2026). "Keep home as an extra zone":
// when this computer's zone changes, the Calendar offers to keep your home zone as an extra column.
// The helpers both lines use: whether and how a zone can be added as a column within the 3-column
// limit (`addZonePlan`, `applyZoneAdd`), and the zones PM added itself (`pm.timeZone.tripExtras`),
// which take themselves away again once this computer is on their clocks. And the flight warning:
// where the calendar's flights say you should be (`whereYouShouldBe`), whether that disagrees with
// this computer (`fuseTravel`), the line's words, and putting it away.
//
// Every clock comparison goes through `clocksDiffer` (timeZoneMode.ts, over `zonesAgree`), so this
// file adds no second rule for "the same time". The columns drawn come from `gutterZones`.
//
// Per device, in localStorage (SYNC-SET.md's Frontend localStorage row):
//   • pm.timeZone.lastDevice          the zone this computer was last seen on, by either window.
//   • pm.timeZone.moved               the change the keep-home offer is about, for this visit.
//   • pm.timeZone.tripHome            the home of this trip (the zone left on its first move) and
//                                     when it started, until the computer is back on its clocks or
//                                     60 days have passed.
//   • pm.timeZone.homeOfferDismissed  the (home, new zone) pairs answered "No thanks".
//   • pm.timeZone.tripExtras          the extra zones PM added, never the person's own.
//   • pm.timeZone.travelDismissed     the travel line put away ("Not now"), and until when.
//   • pm.timeZone.travelNotThere      the legs answered "Not on this flight", as hashes.

import { isValidTimeZone } from "../theme/timezones";
import { MAX_EXTRA_ZONES, gutterZones } from "./calendarPrefs";
import { formatClock, formatDateFull } from "./format";
import { clocksDiffer } from "./timeZoneMode";
import type { Calendar, CalendarAccount, FlightLeg, FlightLegKind } from "./types";
import { sameZone, wallTimeOf } from "./wallTime";
import { cityOf } from "./zoneLabel";

// --- the columns, and adding one within the limit -------------------------------------------------

/** The time-zone columns the Week and Day grids draw: the extras `gutterZones` keeps (an extra that
 *  is this computer's own zone has no column), then this computer's own. Just the extras when the
 *  webview can't name this computer's zone. */
export function drawnColumns(extras: readonly string[], local: string | null): string[] {
  const shown = gutterZones([...extras], local);
  return local ? [...shown, local] : shown;
}

/** What adding `zone` as a column takes: nothing (a column already keeps its clocks), a plain add
 *  (a free slot, or a saved extra nobody can see), or a choice of which visible extra to replace. */
export type ZoneAddPlan =
  { kind: "none" } | { kind: "add" } | { kind: "replace"; choices: string[] };

/** How `zone` would join the columns, given the whole saved list of `extras` and this computer's
 *  zone, `local` (the columns on screen are `drawnColumns(extras, local)`). A column with `zone`'s
 *  clocks already says what a new one would, so: none. A saved extra that isn't drawn (it is this
 *  computer's own zone) is a free slot, since the person can't see it, and it is never offered for
 *  replacing: the choices are the visible extras only, and nothing visible goes without a click. */
export function addZonePlan(
  zone: string,
  extras: readonly string[],
  local: string | null,
  at: Date = new Date(),
): ZoneAddPlan {
  if (drawnColumns(extras, local).some((c) => !clocksDiffer(zone, c, at))) return { kind: "none" };
  const visible = gutterZones([...extras], local);
  if (visible.length < MAX_EXTRA_ZONES) return { kind: "add" };
  return { kind: "replace", choices: visible };
}

/** The saved extras once `zone` joins them: in place of `replace` when the person picked one, in a
 *  free slot when there is one, else in place of the first extra that isn't drawn. Never drops a
 *  drawn extra unasked: with no room and nothing hidden, the list comes back as it was. */
export function applyZoneAdd(
  zone: string,
  extras: readonly string[],
  local: string | null,
  replace?: string,
): string[] {
  if (extras.includes(zone)) return [...extras];
  if (replace && extras.includes(replace)) return extras.map((z) => (z === replace ? zone : z));
  if (extras.length < MAX_EXTRA_ZONES) return [...extras, zone];
  const visible = gutterZones([...extras], local);
  const hidden = extras.findIndex((z) => !visible.includes(z));
  if (hidden < 0) return [...extras];
  return extras.map((z, i) => (i === hidden ? zone : z));
}

// --- the zones PM added (trip extras) -------------------------------------------------------------

/** Per device (localStorage): the extra zones the travel check added, as IANA names. A zone the
 *  person added in the zone menu is never in it, so it is never taken away by itself. */
export const TRIP_EXTRAS_KEY = "pm.timeZone.tripExtras";

/** A stored list of zone names: valid, each once, at most `cap`. Junk reads as an empty list. */
function readZoneList(key: string, cap: number): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: string[] = [];
    for (const z of arr) {
      if (typeof z === "string" && isValidTimeZone(z) && !out.includes(z)) out.push(z);
    }
    return out.slice(-cap);
  } catch {
    return [];
  }
}

/** The extra zones PM added (never more than there are extra columns). */
export function readTripExtras(): string[] {
  return readZoneList(TRIP_EXTRAS_KEY, MAX_EXTRA_ZONES);
}

export function writeTripExtras(zones: readonly string[]): void {
  try {
    localStorage.setItem(TRIP_EXTRAS_KEY, JSON.stringify(zones.slice(-MAX_EXTRA_ZONES)));
  } catch {
    /* storage unavailable: the zone just stays until the person removes it */
  }
}

/** The trip extras after the saved extras became `extras`: only those still saved (one removed in
 *  the zone menu, or replaced, is forgotten, so adding it again by hand makes it the person's own),
 *  plus `added` when PM has just added it. Saved extras first, then the new one. */
export function tripExtrasAfter(
  trip: readonly string[],
  extras: readonly string[],
  added?: string,
): string[] {
  const kept = trip.filter((z) => extras.includes(z) && z !== added);
  return added && extras.includes(added) ? [...kept, added] : kept;
}

/** The trip extras' expiry: each one this computer's zone (`device`) now keeps the clocks of (you
 *  switched the computer to Paris) leaves the saved extras and the trip list, so it doesn't sit
 *  hidden in a slot and come back as a surprise column on the way home. Trip entries no longer
 *  saved are forgotten too. The person's own extras are never touched. `null` when nothing changes,
 *  so a caller writes nothing. */
export function expireTripExtras(
  extras: readonly string[],
  trip: readonly string[],
  device: string | null,
  at: Date = new Date(),
): { extras: string[]; trip: string[] } | null {
  const saved = tripExtrasAfter(trip, extras);
  const gone = device ? saved.filter((z) => !clocksDiffer(z, device, at)) : [];
  const nextExtras = extras.filter((z) => !gone.includes(z));
  const nextTrip = saved.filter((z) => !gone.includes(z));
  if (nextExtras.length === extras.length && nextTrip.length === trip.length) return null;
  return { extras: nextExtras, trip: nextTrip };
}

// --- noticing that the computer moved -------------------------------------------------------------

/** Per device (localStorage): the zone this computer was last seen on. Written by both windows
 *  whenever they read a zone they can trust; PM's own saved zone isn't used, because the follow
 *  write can land before the first read. */
export const LAST_DEVICE_KEY = "pm.timeZone.lastDevice";

export function readLastDevice(): string | null {
  try {
    const z = localStorage.getItem(LAST_DEVICE_KEY);
    return z && isValidTimeZone(z) ? z : null;
  } catch {
    return null;
  }
}

export function writeLastDevice(zone: string): void {
  try {
    if (localStorage.getItem(LAST_DEVICE_KEY) !== zone) localStorage.setItem(LAST_DEVICE_KEY, zone);
  } catch {
    /* storage unavailable: a change made while PM is closed goes unnoticed */
  }
}

/** This computer's zone changed from `prev` to `next`, two zones with different clocks. `home` is
 *  this trip's home as it stood when the move was noticed: the stored trip home, else `prev` (the
 *  first move of a trip leaves home). */
export interface ZoneChange {
  prev: string;
  next: string;
  home: string;
}

/** Per device (localStorage): the change the keep-home offer is about, so both windows show the same
 *  line and an answer in one clears it in the other (`storage` event). The main window replaces or
 *  clears it at launch, so it lasts for the visit only. */
export const ZONE_CHANGE_KEY = "pm.timeZone.moved";

export function readZoneChange(): ZoneChange | null {
  try {
    const raw = localStorage.getItem(ZONE_CHANGE_KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object") return null;
    const { prev, next, home } = v as Record<string, unknown>;
    if (typeof prev !== "string" || typeof next !== "string") return null;
    if (!isValidTimeZone(prev) || !isValidTimeZone(next)) return null;
    return { prev, next, home: typeof home === "string" && isValidTimeZone(home) ? home : prev };
  } catch {
    return null;
  }
}

export function writeZoneChange(change: ZoneChange | null): void {
  try {
    if (change) localStorage.setItem(ZONE_CHANGE_KEY, JSON.stringify(change));
    else localStorage.removeItem(ZONE_CHANGE_KEY);
  } catch {
    /* storage unavailable: the line is this window's only */
  }
}

/** What a window does with a reading of this computer's zone it can trust, given the last one seen
 *  (`last`, by either window, in any visit) and the stored trip home: a change to offer about, when
 *  the clocks differ; at the main window's launch with no change, "clear" (an offer from an earlier
 *  visit isn't shown again); otherwise nothing (an offer already made stays for the visit; a new
 *  name for the same clocks, London to Lisbon, offers nothing). The first reading ever has nothing
 *  to compare with. */
export function zoneChangeStep(
  last: string | null,
  device: string,
  launch: boolean,
  tripHome: string | null,
  at: Date = new Date(),
): ZoneChange | "clear" | null {
  if (last && clocksDiffer(last, device, at)) {
    return { prev: last, next: device, home: tripHome ?? last };
  }
  return launch ? "clear" : null;
}

// --- this trip's home -----------------------------------------------------------------------------

/** Per device (localStorage): the home of this trip, the zone the computer left on the trip's first
 *  move, and when that was, so a second hop (London, Paris, New York) still offers London when there
 *  is no Google zone to say what home is. Cleared once the computer is back on its clocks, and lapses
 *  after `TRIP_HOME_DAYS`. Stored as JSON `{"zone","since"}` (`since` in ms since the epoch). */
export const TRIP_HOME_KEY = "pm.timeZone.tripHome";

/** A trip this long is a move: its home lapses, and the zone just left is home again. Someone who
 *  went from London to Paris to live, with no Google zone to say otherwise, would else be offered
 *  London on every trip for good. */
export const TRIP_HOME_DAYS = 60;
const DAY_MS = 86_400_000;

/** The home of the trip under way, and when the trip started. */
export interface TripHome {
  zone: string;
  /** When the trip started, in ms since the epoch. */
  since: number;
}

/** The stored trip home. A plain zone name (stored before a trip home kept its start) is taken as
 *  started `now`; so is a start after `now` (a clock that ran fast when it was stored). Junk reads as
 *  none. */
export function readTripHome(now: number = Date.now()): TripHome | null {
  try {
    const raw = localStorage.getItem(TRIP_HOME_KEY);
    if (!raw) return null;
    if (isValidTimeZone(raw)) return { zone: raw, since: now };
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object") return null;
    const { zone, since } = v as Record<string, unknown>;
    if (typeof zone !== "string" || !isValidTimeZone(zone)) return null;
    if (typeof since !== "number" || !Number.isFinite(since)) return null;
    return { zone, since: Math.min(since, now) };
  } catch {
    return null;
  }
}

export function writeTripHome(home: TripHome | null): void {
  try {
    const next = home ? JSON.stringify({ zone: home.zone, since: home.since }) : null;
    if (localStorage.getItem(TRIP_HOME_KEY) === next) return;
    if (next) localStorage.setItem(TRIP_HOME_KEY, next);
    else localStorage.removeItem(TRIP_HOME_KEY);
  } catch {
    /* storage unavailable: each move's home is the zone it left */
  }
}

/** The trip home while it lasts: `null` once `TRIP_HOME_DAYS` have passed since the trip started. */
export function liveTripHome(home: TripHome | null, now: number = Date.now()): TripHome | null {
  return home && now - home.since < TRIP_HOME_DAYS * DAY_MS ? home : null;
}

/** The trip home once `change` is noticed, given the live one before it (`trip`): none once the
 *  computer keeps its clocks (arrived home); the same trip home, with its start, on a later hop; else
 *  a new trip from the zone just left, starting `at`. An offer answered No thanks keeps it all the
 *  same: that answer is about one pair of zones. */
export function tripHomeAfter(
  change: ZoneChange,
  trip: TripHome | null,
  at: Date = new Date(),
): TripHome | null {
  if (!clocksDiffer(change.home, change.next, at)) return null;
  return trip && trip.zone === change.home ? trip : { zone: change.home, since: at.getTime() };
}

// --- the keep-home offer --------------------------------------------------------------------------

/** "Home": the zone of the first connected Google account's primary calendar, in the order Settings
 *  → Connectors lists the accounts (the backend's). Only the first account counts, even when its
 *  primary calendar has no usable zone. `null` with no Google account, or no zone to read. */
export function accountHomeZone(
  accounts: readonly Pick<CalendarAccount, "id" | "provider">[],
  calendars: readonly Pick<Calendar, "source_id" | "is_primary" | "time_zone">[],
): string | null {
  const first = accounts.find((a) => a.provider === "google");
  if (!first) return null;
  const zone = calendars.find((c) => c.source_id === first.id && c.is_primary)?.time_zone;
  return zone && isValidTimeZone(zone) ? zone : null;
}

/** Per device (localStorage): the (home, new zone) pairs answered "No thanks", newest last. */
export const HOME_OFFER_DISMISSED_KEY = "pm.timeZone.homeOfferDismissed";
/** How many answered pairs are remembered: the newest. */
const HOME_OFFER_DISMISSED_MAX = 50;

/** The key an answered offer is remembered under. */
export function homeOfferKey(home: string, next: string): string {
  return JSON.stringify([home, next]);
}

export function readHomeOfferDismissed(): string[] {
  try {
    const raw = localStorage.getItem(HOME_OFFER_DISMISSED_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is string => typeof x === "string").slice(-HOME_OFFER_DISMISSED_MAX);
  } catch {
    return [];
  }
}

/** Remember "No thanks" for this pair. Answered again, it moves to the newest end. */
export function addHomeOfferDismissed(key: string): void {
  const next = [...readHomeOfferDismissed().filter((k) => k !== key), key];
  try {
    localStorage.setItem(
      HOME_OFFER_DISMISSED_KEY,
      JSON.stringify(next.slice(-HOME_OFFER_DISMISSED_MAX)),
    );
  } catch {
    /* storage unavailable: answered for this visit only */
  }
}

export interface HomeOfferInput {
  /** The change this visit noticed, if any. */
  change: ZoneChange | null;
  /** `accountHomeZone`'s answer. */
  accountHome: string | null;
  /** The columns on screen (`drawnColumns`). */
  drawn: readonly string[];
  /** `readHomeOfferDismissed()`. */
  dismissed: readonly string[];
  at?: Date;
}

/** The home zone to offer as an extra column, or `null`. Home is the first Google account's
 *  primary calendar zone when it is a valid zone, else this trip's home (`change.home`: the zone the
 *  trip started from, or the zone just left). Not offered when home keeps the new zone's clocks
 *  (back home: nothing to keep), when a column on screen already keeps home's clocks, or when "No
 *  thanks" was given for this (home, new zone) pair. */
export function homeOffer({
  change,
  accountHome,
  drawn,
  dismissed,
  at = new Date(),
}: HomeOfferInput): string | null {
  if (!change) return null;
  const { prev, next } = change;
  if (!clocksDiffer(prev, next, at)) return null;
  const home = accountHome && isValidTimeZone(accountHome) ? accountHome : change.home;
  if (!clocksDiffer(home, next, at)) return null;
  if (drawn.some((c) => !clocksDiffer(home, c, at))) return null;
  if (dismissed.includes(homeOfferKey(home, next))) return null;
  return home;
}

/** The offer's words. */
export function homeOfferText(next: string, home: string): string {
  return `This computer moved to ${cityOf(next)} time. Keep ${cityOf(home)} time as an extra column?`;
}

// --- flights: where the calendar says you should be (spec 1.4) -------------------------------------

/** How long after a scheduled landing the flight still counts as under way: a scheduled time isn't
 *  an actual one, and a line about the new zone while you queue at passport control is noise. */
export const LANDING_GRACE_HOURS = 2;
/** A next leg leaving this soon after a landing makes the stop a layover, not a stay: London to
 *  Frankfurt to Paris is judged on Paris, never Frankfurt. */
export const CONNECTION_HOURS = 12;
/** How long after a landing the flight is still evidence of where you are. Longer would warn about
 *  Paris for days after a same-day train on to London; location covers the long tail. */
export const FLIGHT_EVIDENCE_HOURS = 48;
const HOUR_MS = 3_600_000;

/** When a landing was, in the arrival zone, seen from now there. */
export type ArrivalDay = "today" | "yesterday" | "older";

/** Where the calendar's flights say you are at an instant. `landed.zone` is the last leg's arrival
 *  zone; `at` its scheduled arrival (UTC), `legId` its id, `kind` the rule that made it. */
export type FlightState =
  | { state: "none" }
  | { state: "in_air"; leg: FlightLeg }
  | { state: "connecting" }
  | {
      state: "landed";
      zone: string;
      at: string;
      legId: string;
      kind: FlightLegKind;
      day: ArrivalDay;
    };

const NO_FLIGHT: FlightState = { state: "none" };

/** A `YYYY-MM-DD` date as a day count, for "yesterday". */
function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** The wall date of `at` in `zone`, or in UTC when this webview doesn't know the zone. */
function wallDate(at: Date, zone: string): string {
  try {
    return wallTimeOf(at, zone).date;
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** Whether a landing at `arrive` was today, yesterday or before, in the arrival zone at `now`. */
export function arrivalDay(arrive: Date, zone: string, now: Date): ArrivalDay {
  const days = dayNumber(wallDate(now, zone)) - dayNumber(wallDate(arrive, zone));
  return days <= 0 ? "today" : days === 1 ? "yesterday" : "older";
}

/**
 * Where the calendar's flights say you should be at `now` (spec 1.4), from the legs the backend
 * listed (`flight_evidence`) minus the ones silenced on this computer ("Not on this flight": the
 * keys `readNotThere` holds), which are ignored entirely, so a silenced leg can't end a layover
 * either.
 *
 * - **In the air** from a leg's departure until `LANDING_GRACE_HOURS` after its scheduled landing.
 * - **Connecting** once the latest landed leg is past its grace and the next leg leaves within
 *   `CONNECTION_HOURS` of that landing: the judgement waits for the end of the itinerary.
 * - **Landed** after the grace, until the next leg leaves or `FLIGHT_EVIDENCE_HOURS` have passed. A
 *   later leg that has landed supersedes an earlier one.
 * - Otherwise **none**.
 */
export function whereYouShouldBe(
  legs: readonly FlightLeg[],
  now: Date,
  silenced: readonly string[] = [],
): FlightState {
  const t = now.getTime();
  const live = legs
    .filter((leg) => !silenced.includes(legKey(leg.id)))
    .map((leg) => ({ leg, depart: Date.parse(leg.depart), arrive: Date.parse(leg.arrive) }))
    .filter((l) => Number.isFinite(l.depart) && Number.isFinite(l.arrive) && l.arrive > l.depart)
    .sort((a, b) => a.depart - b.depart || a.arrive - b.arrive);
  const grace = LANDING_GRACE_HOURS * HOUR_MS;
  const flying = live.filter((l) => l.depart <= t && t < l.arrive + grace);
  if (flying.length > 0) return { state: "in_air", leg: flying[flying.length - 1].leg };
  let last: (typeof live)[number] | null = null;
  for (const l of live) if (l.arrive <= t && (!last || l.arrive >= last.arrive)) last = l;
  if (!last) return NO_FLIGHT;
  const landed = last;
  const next = live.find((l) => l !== landed && l.depart >= landed.arrive);
  if (next && next.depart - landed.arrive <= CONNECTION_HOURS * HOUR_MS) {
    return { state: "connecting" };
  }
  const until = Math.min(next?.depart ?? Infinity, landed.arrive + FLIGHT_EVIDENCE_HOURS * HOUR_MS);
  if (t >= until) return NO_FLIGHT;
  const { leg } = landed;
  return {
    state: "landed",
    zone: leg.to_zone,
    at: leg.arrive,
    legId: leg.id,
    kind: leg.kind,
    day: arrivalDay(new Date(landed.arrive), leg.to_zone, now),
  };
}

// --- fusing the evidence (spec 1.6) ----------------------------------------------------------------

/** What told PM where you seem to be. */
export type TravelSource = "flight" | "location";

/** The zone you seem to be in, and what says so. `landed` and `legId` come with a flight. */
export interface TravelFinding {
  zone: string;
  sources: TravelSource[];
  landed?: { at: string; day: ArrivalDay; kind: FlightLegKind };
  legId?: string;
}

/** The computer's location as zones (the location PR fills it; `null` until then): `confirmed` when
 *  the two newest usable reads, 10 minutes apart, agree; `supporting` for a lone usable read. */
export interface LocationEvidence {
  confirmed?: string;
  supporting?: string;
}

export interface TravelInput {
  /** This computer's zone, or `null` when the webview can't name one PM can trust. */
  device: string | null;
  /** `whereYouShouldBe`'s answer. */
  flight: FlightState;
  location: LocationEvidence | null;
  /** One of your own "flight" events started in the last 48 hours (the backend's hint): lets a lone
   *  location read start a warning. */
  hint: boolean;
  now: Date;
}

/**
 * Where you seem to be, when it isn't where this computer's clock is (spec 1.6), or `null`.
 *
 * No zone to compare (`device` null), or a flight under way or between legs: nothing. Then the
 * believed zone: a confirmed location (a measurement of now beats a plan), naming the flight too when
 * it landed in the same place; else the landed flight, with a lone location read in the same place as
 * a second source; else a lone read, only with the hint. Nothing when that zone keeps this computer's
 * clocks (Dublin for London is no warning). PM's mode doesn't enter: the grid is drawn in this
 * computer's zone in Manual as in Auto, so Manual warns the same (the line replaces Manual's own, in
 * `zoneNotice`). "The same place" is `sameZone` (Madrid isn't Paris, though they keep the same
 * clocks), so the sources say what agreed.
 */
export function fuseTravel({
  device,
  flight,
  location,
  hint,
  now,
}: TravelInput): TravelFinding | null {
  if (!device) return null;
  if (flight.state === "in_air" || flight.state === "connecting") return null;
  const landed = flight.state === "landed" ? flight : null;
  const fromFlight = (zone: string, sources: TravelSource[]): TravelFinding => ({
    zone,
    sources,
    ...(landed
      ? { landed: { at: landed.at, day: landed.day, kind: landed.kind }, legId: landed.legId }
      : {}),
  });
  const confirmed = location?.confirmed;
  const supporting = location?.supporting;
  let finding: TravelFinding | null = null;
  if (confirmed) {
    finding =
      landed && sameZone(landed.zone, confirmed)
        ? fromFlight(confirmed, ["location", "flight"])
        : { zone: confirmed, sources: ["location"] };
  } else if (landed && supporting && sameZone(supporting, landed.zone)) {
    finding = fromFlight(landed.zone, ["flight", "location"]);
  } else if (landed) {
    finding = fromFlight(landed.zone, ["flight"]);
  } else if (supporting && hint) {
    finding = { zone: supporting, sources: ["location"] };
  }
  if (!finding || !clocksDiffer(finding.zone, device, now)) return null;
  return finding;
}

// --- the line's words (spec 2.1) -------------------------------------------------------------------

/** How far `zone` is ahead of UTC at `at`, in minutes, or `null` when this webview doesn't know it. */
function offsetMinutes(zone: string, at: Date): number | null {
  try {
    const { date, time } = wallTimeOf(at, zone);
    const [y, m, d] = date.split("-").map(Number);
    const [hh, mm] = time.split(":").map(Number);
    const minute = Math.floor(at.getTime() / 60_000) * 60_000;
    return Math.round((Date.UTC(y, m - 1, d, hh, mm) - minute) / 60_000);
  } catch {
    return null;
  }
}

/** How many minutes `a` is ahead of `b` at `at` (negative when behind), or `null` when this webview
 *  doesn't know one of them. */
export function offsetDifference(a: string, b: string, at: Date): number | null {
  const x = offsetMinutes(a, at);
  const y = offsetMinutes(b, at);
  return x === null || y === null ? null : x - y;
}

/** A gap between two clocks in words: "1 hour", "5 hours 30 minutes", "1 day 2 hours". */
export function gapText(minutes: number): string {
  const total = Math.abs(Math.round(minutes));
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const mins = total % 60;
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const parts = [
    days ? part(days, "day") : "",
    hours ? part(hours, "hour") : "",
    mins ? part(mins, "minute") : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "0 minutes";
}

/** An instant as the date (DD-MM-YYYY) and clock time (the locale's, through `formatClock`) it reads
 *  in `zone`, or `null` when this webview doesn't know the zone. */
export function wallClockText(iso: string, zone: string): { date: string; time: string } | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  try {
    const { date, time } = wallTimeOf(at, zone);
    const [y, m, d] = date.split("-").map(Number);
    const [hh, mm] = time.split(":").map(Number);
    // Local Dates carrying that wall date and time, so `format.ts` writes them as it writes any date
    // and clock time (12- or 24-hour by locale). The date at noon and the time on a mid-January day,
    // so neither can fall in a gap where this computer's own clocks jump.
    return {
      date: formatDateFull(new Date(y, m - 1, d, 12).toISOString()),
      time: formatClock(new Date(2000, 0, 15, hh, mm)),
    };
  } catch {
    return null;
  }
}

/** What a leg is called: "trip" for one Gmail made that only its two zones made a leg (a train, or a
 *  flight titled in another language: PM can't tell which), else "flight". */
export function legNoun(kind: FlightLegKind): "flight" | "trip" {
  return kind === "gmail_zones" ? "trip" : "flight";
}

const FIX = "Change it in your computer’s date and time settings.";

/** "Your calendar has a flight arriving in Paris at 09:20 Paris time, today." */
function arrivalSentence(zone: string, landed: NonNullable<TravelFinding["landed"]>): string {
  const city = cityOf(zone);
  const lead = `Your calendar has a ${legNoun(landed.kind)} arriving in ${city}`;
  const when = wallClockText(landed.at, zone);
  if (!when) return `${lead}.`;
  const day =
    landed.day === "today" ? "today" : landed.day === "yesterday" ? "yesterday" : when.date;
  return `${lead} at ${when.time} ${city} time, ${day}.`;
}

/**
 * The travel line's words (spec 2.1), for `finding` with this computer on `device`, at `now`. A
 * location among the sources says "You seem to be in…"; a flight alone says what the calendar has,
 * never "you landed". Two zones with the same offset now but different clock changes (Reykjavik and
 * London in winter) say so instead of a gap of nothing. Every line ends with what to do: the fix is
 * the computer's own setting, not PM's.
 */
export function travelNoticeText(finding: TravelFinding, device: string, now: Date): string {
  const city = cityOf(finding.zone);
  const here = cityOf(device);
  const diff = offsetDifference(finding.zone, device, now);
  const located = finding.sources.includes("location") || !finding.landed;
  if (diff === 0) {
    const same = `has the same time as this computer’s ${here} right now, but its clocks change on different dates.`;
    if (located || !finding.landed) return `You seem to be in ${city}. It ${same} ${FIX}`;
    return `${arrivalSentence(finding.zone, finding.landed)} ${city} ${same} ${FIX}`;
  }
  if (located || !finding.landed) {
    const gap =
      diff === null
        ? ""
        : `, ${gapText(diff)} ${diff > 0 ? "ahead of" : "behind"} this computer’s ${here} time`;
    return `You seem to be in ${city}${gap}. ${FIX}`;
  }
  const still =
    diff === null
      ? `This computer is still on ${here} time.`
      : `This computer is still on ${here} time, ${gapText(diff)} ${diff > 0 ? "behind" : "ahead of"} ${city}.`;
  return `${arrivalSentence(finding.zone, finding.landed)} ${still} ${FIX}`;
}

/** The line's tooltip: what told PM, since the sentence stays short. */
export function travelSourcesText(finding: TravelFinding): string {
  const noun = finding.landed ? legNoun(finding.landed.kind) : "flight";
  const flight = `a ${noun} in your calendar`;
  if (finding.sources.includes("location")) {
    return finding.sources.includes("flight")
      ? `Seen from: this computer’s location, and ${flight}`
      : "Seen from: this computer’s location";
  }
  return `Seen from: ${flight}`;
}

// --- putting the travel line away (spec 2.4) -------------------------------------------------------

/** A leg's id as this computer keeps it: a short hash, since the id itself (the mirror row's) carries
 *  the calendar's id and the account's address, which localStorage never holds (SYNC-SET.md). */
export function legKey(id: string): string {
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/** Per device (localStorage): "Not now", as the line's key and when it may show again, JSON
 *  `{"key","until"}` (`until` in ms since the epoch). One at a time: a newer one replaces it. */
export const TRAVEL_DISMISSED_KEY = "pm.timeZone.travelDismissed";
/** How long "Not now" lasts. Then the line comes back if it is still true: not missing anything was
 *  the point. */
export const NOT_NOW_HOURS = 12;

/** The key a travel line is put away under: the zone you seem to be in, this computer's, and the
 *  leg (hashed), so it comes back sooner when any of them changes. */
export function travelDismissKey(finding: TravelFinding, device: string): string {
  return JSON.stringify([finding.zone, device, finding.legId ? legKey(finding.legId) : ""]);
}

export interface TravelDismissal {
  key: string;
  until: number;
}

export function readTravelDismissed(): TravelDismissal | null {
  try {
    const raw = localStorage.getItem(TRAVEL_DISMISSED_KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object") return null;
    const { key, until } = v as Record<string, unknown>;
    if (typeof key !== "string" || typeof until !== "number" || !Number.isFinite(until)) {
      return null;
    }
    return { key, until };
  } catch {
    return null;
  }
}

/** "Not now": put the line with `key` away for `NOT_NOW_HOURS` from `now`. */
export function writeTravelDismissed(key: string, now: number): TravelDismissal {
  const d = { key, until: now + NOT_NOW_HOURS * HOUR_MS };
  try {
    localStorage.setItem(TRAVEL_DISMISSED_KEY, JSON.stringify(d));
  } catch {
    /* storage unavailable: put away for this visit only */
  }
  return d;
}

/** Whether the line with `key` is put away at `now`. */
export function travelDismissed(d: TravelDismissal | null, key: string, now: number): boolean {
  return !!d && d.key === key && now < d.until;
}

/** Per device (localStorage): the legs answered "Not on this flight", as `legKey`s, newest last. */
export const TRAVEL_NOT_THERE_KEY = "pm.timeZone.travelNotThere";
/** How many are remembered: the newest. A leg is at most a few days old when it matters. */
export const NOT_THERE_MAX = 50;

export function readNotThere(): string[] {
  try {
    const raw = localStorage.getItem(TRAVEL_NOT_THERE_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is string => typeof x === "string" && /^[0-9a-f]{16}$/.test(x))
      .slice(-NOT_THERE_MAX);
  } catch {
    return [];
  }
}

/** "Not on this flight": silence leg `legId` for good on this computer. Returns the new list. */
export function addNotThere(legId: string): string[] {
  const k = legKey(legId);
  const next = [...readNotThere().filter((x) => x !== k), k].slice(-NOT_THERE_MAX);
  try {
    localStorage.setItem(TRAVEL_NOT_THERE_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: silenced for this visit only */
  }
  return next;
}
