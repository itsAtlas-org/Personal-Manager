// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The travel check's pure parts (docs: travel-check spec, 28-11-2026). This first slice is "keep
// home as an extra zone": when this computer's zone changes, the Calendar offers to keep your home
// zone as an extra column. It also holds the helpers the flight warning reuses: whether and how a
// zone can be added as a column within the 3-column limit (`addZonePlan`, `applyZoneAdd`), and the
// zones PM added itself (`pm.timeZone.tripExtras`), which take themselves away again once this
// computer is on their clocks.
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

import { isValidTimeZone } from "../theme/timezones";
import { MAX_EXTRA_ZONES, gutterZones } from "./calendarPrefs";
import { clocksDiffer } from "./timeZoneMode";
import type { Calendar, CalendarAccount } from "./types";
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
