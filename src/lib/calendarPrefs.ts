// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Local, per-device VIEW state for the unified calendar (card 8) — deliberately NOT feature state.
// Which calendars *sync* into the mirror is `calendars.selected` (owned by Connectors settings);
// this only remembers the view the user last had open and which of those synced calendars they've
// hidden from the aggregator. Hiding is instant and never re-syncs or purges. Mirrors the
// `pm.focus.sort` localStorage pattern in FocusView.

import { useSyncExternalStore } from "react";
import { isValidTimeZone } from "../theme/timezones";
import type { EventKinds } from "./calendarFilters";
import { readStored, writeStored } from "./storedPrefs";
import type { Calendar } from "./types";
import { sameZone } from "./wallTime";
import { say } from "../kit/lib/words";

/** The calendar's view modes. Day = the N-day time grid with N=1 (see PR2). */
export type CalendarViewMode = "month" | "week" | "day" | "year" | "agenda";

/** The time-grid vertical scale (Week/Day only): the visible hour band + row height. The grid always
 *  spans a scrollable full 24h — `work` opens tall and scrolled to 08:00 (business hours), `day`
 *  opens framed on 08:00–20:00 with rows stretched to fill the body exactly (a daytime-only *default
 *  view*, not a hard clip — scroll reaches the rest), `full` stretches all 24h to fill the body with
 *  no scroll needed. Maps to a px-per-hour + a fill window in TimeGridView. */
export type CalendarRange = "work" | "day" | "full";

export const CALENDAR_RANGES: readonly CalendarRange[] = ["work", "day", "full"];

/** The hours choices as Options and the Focus tab's range control name them, and whether each has a
 *  window of its own to set (24h is the whole day). Here, not in a component file, so both can share it. */
export const RANGE_CHOICES: ReadonlyArray<{
  value: CalendarRange;
  label: string;
  editable: boolean;
}> = [
  { value: "work", label: say("Work"), editable: true },
  { value: "day", label: say("Day"), editable: true },
  { value: "full", label: "24h", editable: false },
];

/** What the hours of a range are called, for a screen reader. */
export const RANGE_HOURS: Record<CalendarRange, string> = {
  work: say("work hours"),
  day: say("day hours"),
  full: say("full hours"),
};
/** The button that sets them. */
export const SET_RANGE_HOURS: Record<CalendarRange, string> = {
  work: say("Set work hours"),
  day: say("Set day hours"),
  full: say("Set full hours"),
};

const VIEW_KEY = "pm.calendar.view";
const RANGE_KEY = "pm.calendar.range";
/** The encrypted store's home for the hidden set, the last calendar an event was created in and the
 *  Runway's named windows — NOT a localStorage key. */
const PREF_KEY = "calendar_ui";

/** The last view the user had open, clamped to `allowed` (so a value from a newer build that isn't
 *  available yet falls back to the first allowed mode). */
export function readView(
  allowed: readonly CalendarViewMode[],
  fallback: CalendarViewMode,
): CalendarViewMode {
  try {
    const raw = localStorage.getItem(VIEW_KEY);
    if (raw && (allowed as readonly string[]).includes(raw)) {
      return raw as CalendarViewMode;
    }
  } catch {
    // localStorage can be unavailable (private mode / disabled) — fall through to the default.
  }
  return fallback;
}

export function writeView(view: CalendarViewMode): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Best-effort; a failed write just means the preference isn't remembered.
  }
}

/** The set of calendar ids the user has hidden from the aggregator (visibility, not sync).
 *
 *  One of the three keys in this module that are user content, not view state (the others are the
 *  last calendar an event was created in, `readLastCreate`, and the Runway's named windows,
 *  `readRunwayWindows`): a Google/Outlook calendar id is routinely the account's email address, and a
 *  window's name is the user's own words ("Lisbon trip"). All three therefore live in the encrypted
 *  `settings` table under `calendar_ui` (see storedPrefs.ts) while the other fifteen keys here —
 *  view, range, roster fold, zones, bounds, day count, openOn, the cursor, the swipe distance, the
 *  agenda layout, the Runway's "Before today" fold, its events switch and its other folded columns,
 *  the Agenda's Show done tick (stored as Hide done) and the All | All-day filter — stay in localStorage, which is what they
 *  are for. */
export function readHidden(): Set<string> {
  const arr = readStored(PREF_KEY).hidden;
  if (Array.isArray(arr)) {
    return new Set(arr.filter((x): x is string => typeof x === "string"));
  }
  return new Set();
}

export function writeHidden(hidden: Set<string>): void {
  writeStored(PREF_KEY, { hidden: [...hidden] });
  // Two surfaces render this set at once — the sidebar block and the calendar grid — and the sidebar
  // never unmounts, so a tick in one has to reach the other. The repo's established cross-surface
  // signal rather than a second bespoke one (mirrors focusPrefs / briefingPrefs).
  try {
    window.dispatchEvent(new Event("pm:settings-changed"));
  } catch {
    /* non-browser context (tests) */
  }
}

/** `hidden` once `ids` are shown, or hidden. A new set, never the one
 *  passed in, so a state setter sees a change. The sidebar's list and the pop-out's header popover
 *  both toggle through this, so the two windows can't disagree about what a tick does. */
export function withShown(
  hidden: ReadonlySet<string>,
  ids: readonly string[],
  shown: boolean,
): Set<string> {
  const next = new Set(hidden);
  for (const id of ids)
    if (shown) next.delete(id);
    else next.add(id);
  return next;
}

/** The "5/7" beside "Calendars": how many of the calendars that sync (the selected ones: an
 *  unselected one mirrors no events and is never listed) are showing, out of how many. The overlays
 *  (Milestones, Tasks, Pinboard) are not counted. */
export function rosterCount(
  calendars: readonly Calendar[],
  hidden: ReadonlySet<string>,
): { shown: number; total: number } {
  const synced = calendars.filter((c) => c.selected);
  return { shown: synced.filter((c) => !hidden.has(c.id)).length, total: synced.length };
}

/** The calendar the user last created an event in (its PM id), or null: where the next new event
 *  starts, while it can still take one (`defaultTarget` checks). In `calendar_ui` beside `hidden`,
 *  for the same reason: a calendar id is routinely an email address. */
export function readLastCreate(): string | null {
  const id = readStored(PREF_KEY).last_create;
  return typeof id === "string" && id !== "" ? id : null;
}

/** Remember the calendar an event was just created in. Only a create Google holds moves it. */
export function writeLastCreate(calendarId: string): void {
  writeStored(PREF_KEY, { last_create: calendarId });
}

// --- the Agenda's two layouts, and the Runway's windows (PA-2) -----------------------------------

/** How the Agenda view lays out: the Runway board (tasks in columns from today) or the dated list
 *  of events it always was. */
export type AgendaMode = "runway" | "list";

const AGENDA_MODE_KEY = "pm.calendar.agendaMode";
export const RUNWAY_PAST_OPEN_KEY = "pm.calendar.runwayPastOpen";
export const RUNWAY_EVENTS_KEY = "pm.calendar.runwayEvents";
/** The Runway's other folded columns (every column but "Before today", which has its own key above
 *  and is folded by default). Exported for the `storage` event that tells the other window. */
export const RUNWAY_FOLDED_KEY = "pm.calendar.runwayFolded";
/** How many folded columns are remembered: the newest. Window ids are random and never reused, so
 *  an old window's fold is dead weight; this keeps the key from growing for ever. */
const RUNWAY_FOLDED_MAX = 64;

/** The Agenda layout last chosen on this device. Defaults to the Runway. View state, so
 *  localStorage, like the view itself. */
export function readAgendaMode(): AgendaMode {
  try {
    return localStorage.getItem(AGENDA_MODE_KEY) === "list" ? "list" : "runway";
  } catch {
    return "runway";
  }
}

export function writeAgendaMode(mode: AgendaMode): void {
  try {
    localStorage.setItem(AGENDA_MODE_KEY, mode);
  } catch {
    // Best-effort; a failed write just means the layout isn't remembered.
  }
}

const TEXT_TABLE_KEY = "pm.calendar.textTable";

/** Is the Calendar drawn as a table of text, in place of the grid? Once this was how one look (Terminal, since replaced)
 *  drew it; it is a choice of its own now, in any look. */
export function readTextTable(): boolean {
  try {
    return localStorage.getItem(TEXT_TABLE_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeTextTable(on: boolean): void {
  try {
    localStorage.setItem(TEXT_TABLE_KEY, String(on));
  } catch {
    // Best-effort; a failed write just means the choice isn't remembered.
  }
}

/** Someone who wore Terminal keeps the table they had. Run before the theme is read, which writes the
 *  look that took Terminal's place over its name (`LEGACY_SYSTEMS`). Only once: a stored choice stands. */
export function keepTerminalsTable(): void {
  try {
    if (localStorage.getItem("pm:theme:system") !== "terminal") return;
    if (localStorage.getItem(TEXT_TABLE_KEY) === null) writeTextTable(true);
  } catch {
    // No storage, so nothing was stored to keep.
  }
}

/** Is the Runway's "Before today" column folded open? Closed until the user opens it. */
export function readRunwayPastOpen(): boolean {
  try {
    return localStorage.getItem(RUNWAY_PAST_OPEN_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeRunwayPastOpen(open: boolean): void {
  try {
    localStorage.setItem(RUNWAY_PAST_OPEN_KEY, open ? "true" : "false");
  } catch {
    // Best-effort.
  }
}

/** The Runway's folded columns (`foldKey`s), oldest first. A JSON array of strings; a missing key,
 *  junk, or entries that aren't strings read as nothing folded, and a repeat counts once. Only the
 *  newest 64 are kept. View state, so localStorage, which the pop-out shares with the main window. */
export function readRunwayFolded(): Set<string> {
  try {
    const raw = localStorage.getItem(RUNWAY_FOLDED_KEY);
    if (!raw) return new Set();
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Set();
    const keys = arr.filter((x): x is string => typeof x === "string" && x !== "");
    // Dedupe keeping each key's last place, so "newest" means the most recently folded.
    const unique = [...new Set(keys.reverse())].reverse();
    return new Set(unique.slice(-RUNWAY_FOLDED_MAX));
  } catch {
    return new Set();
  }
}

export function writeRunwayFolded(keys: Iterable<string>): void {
  try {
    localStorage.setItem(RUNWAY_FOLDED_KEY, JSON.stringify([...keys].slice(-RUNWAY_FOLDED_MAX)));
  } catch {
    // Best-effort.
  }
}

/** Does the Runway show each column's events strip (calendar events and pinboard entries)? Shown
 *  until the user hides it: a busy calendar can fill a column with events and push its tasks
 *  out of sight. */
export function readRunwayShowEvents(): boolean {
  try {
    return localStorage.getItem(RUNWAY_EVENTS_KEY) !== "hidden";
  } catch {
    return true;
  }
}

export function writeRunwayShowEvents(show: boolean): void {
  try {
    localStorage.setItem(RUNWAY_EVENTS_KEY, show ? "shown" : "hidden");
  } catch {
    // Best-effort.
  }
}

// --- the Agenda's and the views' filters ---------------------------------------------------------

export const HIDE_DONE_KEY = "pm.calendar.agendaHideDone";
export const EVENT_KINDS_KEY = "pm.calendar.eventKinds";

/** Is the Agenda hiding what is done (tasks ticked off, met milestones, events that have ended)?
 *  Shown until the user hides it, one switch for both layouts, the Runway and the List, and for
 *  Today's tasks on Focus. View state,
 *  so localStorage, which the pop-out shares: it reads this when it opens. */
export function readAgendaHideDone(): boolean {
  try {
    return localStorage.getItem(HIDE_DONE_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeAgendaHideDone(hide: boolean): void {
  try {
    localStorage.setItem(HIDE_DONE_KEY, hide ? "true" : "false");
    window.dispatchEvent(new Event("pm:settings-changed"));
  } catch {
    // Best-effort.
  }
}

/** {@link readAgendaHideDone}, live: this window's changes and the other window's. */
export function useAgendaHideDone(): boolean {
  return useSyncExternalStore((changed) => {
    window.addEventListener("pm:settings-changed", changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("pm:settings-changed", changed);
      window.removeEventListener("storage", changed);
    };
  }, readAgendaHideDone);
}

/** Which events Month, Year and the Agenda draw: every one, or only the all-day ones. One setting
 *  for every view that carries the control. Anything but "all-day" (including junk) reads as all,
 *  the default: a filter that hides data must be switched on by a choice. */
export function readEventKinds(): EventKinds {
  try {
    return localStorage.getItem(EVENT_KINDS_KEY) === "all-day" ? "all-day" : "all";
  } catch {
    return "all";
  }
}

export function writeEventKinds(kinds: EventKinds): void {
  try {
    localStorage.setItem(EVENT_KINDS_KEY, kinds);
  } catch {
    // Best-effort.
  }
}

/** Nothing in Options is hiding anything (the defaults): what General → Reset restores. */
export function calendarFiltersAreDefault(): boolean {
  return !readAgendaHideDone() && readEventKinds() === "all" && readRunwayShowEvents();
}

/** Put all three back to showing everything (done items, every kind of event, the Runway's events),
 *  and tell the open Calendar, which re-reads them on the app-wide settings signal (Settings is an
 *  overlay over the still-mounted tab). */
export function resetCalendarFilters(): void {
  writeEventKinds("all");
  writeRunwayShowEvents(true);
  writeAgendaHideDone(false); // announces
}

/** A named stretch of days on the Runway ("Lisbon trip", 10-11 to 14-11): its own column, cut out
 *  of the default ones. Days are `YYYY-MM-DD`, both inclusive. */
export interface RunwayWindow {
  id: string;
  label: string;
  start: string;
  end: string;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The Runway's named windows. User content (a window's name is the user's own words), so they live
 *  in the encrypted `calendar_ui` blob beside `hidden` and `last_create`, never in localStorage. A
 *  stored entry that isn't a whole window (no id or label, a date that isn't a day, an end before
 *  its start) is dropped rather than drawn wrong. */
export function readRunwayWindows(): RunwayWindow[] {
  const arr = readStored(PREF_KEY).runway_windows;
  if (!Array.isArray(arr)) return [];
  const out: RunwayWindow[] = [];
  const seen = new Set<string>();
  for (const w of arr as unknown[]) {
    if (!w || typeof w !== "object") continue;
    const { id, label, start, end } = w as Record<string, unknown>;
    if (typeof id !== "string" || id === "" || seen.has(id)) continue;
    if (typeof label !== "string" || label.trim() === "") continue;
    if (typeof start !== "string" || typeof end !== "string") continue;
    if (!ISO_DAY.test(start) || !ISO_DAY.test(end) || end < start) continue;
    seen.add(id);
    out.push({ id, label, start, end });
  }
  return out;
}

/** Save the Runway's windows (the whole list). */
export function writeRunwayWindows(windows: RunwayWindow[]): void {
  writeStored(PREF_KEY, {
    runway_windows: windows.map(({ id, label, start, end }) => ({ id, label, start, end })),
  });
}

const ROSTER_OPEN_KEY = "pm.calendar.rosterOpen";

/** Is the sidebar's "Calendars" roster folded open? Open until the user says otherwise.
 *
 *  Persisted because that block is gated on `view === "calendar"` and so UNMOUNTS on every tab
 *  switch. Left uncontrolled it reseeded from `defaultOpen` each time it came back, which meant a
 *  collapsed roster silently reopened the moment you looked at anything else — the same
 *  unmount-reseeds-the-fold bug the Chats-tab sections already fixed via lib/chatPrefs.
 *
 *  A plain boolean, not chatPrefs' tri-state: that seed is derived from Depth, so it has to tell
 *  "never chosen" from "chose closed". This one just starts open. */
export function readRosterOpen(): boolean {
  try {
    return localStorage.getItem(ROSTER_OPEN_KEY) !== "false";
  } catch {
    return true;
  }
}

export function writeRosterOpen(open: boolean): void {
  try {
    localStorage.setItem(ROSTER_OPEN_KEY, open ? "true" : "false");
  } catch {
    // Best-effort; a failed write just means the fold isn't remembered on this device.
  }
}

/** The last time-grid range the user chose (Week/Day). Defaults to the everyday whole-day grid. */
export function readRange(): CalendarRange {
  try {
    const raw = localStorage.getItem(RANGE_KEY);
    if (raw && (CALENDAR_RANGES as readonly string[]).includes(raw)) {
      return raw as CalendarRange;
    }
  } catch {
    // Unavailable — fall through to the default.
  }
  return "day";
}

export function writeRange(range: CalendarRange): void {
  try {
    localStorage.setItem(RANGE_KEY, range);
  } catch {
    // Best-effort.
  }
}

// --- extra timezones (Week/Day gutter) -----------------------------------------------------------

/** Exported so a window can follow a `storage` event for it (the pop-out and the main window each hold
 *  their own copy of the zones). */
export const ZONES_KEY = "pm.calendar.zones";
/** Up to this many EXTRA timezone columns beside the local one. */
export const MAX_EXTRA_ZONES = 2;

/** The hour gutter's columns, in rem so they grow with the Text size axis like the text inside them
 *  (px widths clipped the zone codes at Large). 60 px for the local column and 52
 *  px per extra zone at the default size. */
export const LOCAL_COL_REM = 3.75;
export const ZONE_COL_REM = 3.25;

/** One column's width, as a CSS length. */
export const localColWidth = `${LOCAL_COL_REM}rem`;
export const zoneColWidth = `${ZONE_COL_REM}rem`;

/** The whole gutter's width for `extra` extra zones. The hour gutter, the header's ZoneGutter and the
 *  all-day band all take this one string, so they can't drift apart. */
export function gutterWidth(extra: number): string {
  return `${LOCAL_COL_REM + extra * ZONE_COL_REM}rem`;
}

/** The user's chosen extra IANA zones for the gutter (validated, deduped, capped). */
export function readZones(): string[] {
  try {
    const raw = localStorage.getItem(ZONES_KEY);
    if (!raw) return [];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const z of arr) {
      if (typeof z === "string" && isValidTimeZone(z) && !seen.has(z)) {
        seen.add(z);
        out.push(z);
      }
    }
    return out.slice(0, MAX_EXTRA_ZONES);
  } catch {
    return [];
  }
}

/** The extra zones the gutter draws: the chosen ones less any that is this computer's own zone
 *  (`sameZone`: the same name, or another name for the same place such as Asia/Calcutta for
 *  Asia/Kolkata), whose column would repeat the local one, as happens after a trip there (#1172). A
 *  neighbour on the same time (Berlin while in Paris) stays: its city is often why it was added. The
 *  same array back when nothing is dropped. Only the columns drop it: the zone menu edits the whole
 *  saved list, so it comes back on the way home. */
export function gutterZones(zones: string[], local: string | null): string[] {
  if (!local) return zones;
  const shown = zones.filter((z) => !sameZone(z, local));
  return shown.length === zones.length ? zones : shown;
}

export function writeZones(zones: string[]): void {
  try {
    localStorage.setItem(ZONES_KEY, JSON.stringify(zones.slice(0, MAX_EXTRA_ZONES)));
  } catch {
    // Best-effort.
  }
}

// --- custom Work/Day hour bounds -----------------------------------------------------------------

/** A visible hour window as decimal hours (half-hours allowed), e.g. { startHour: 8.5, endHour: 17.5 }. */
export interface RangeBounds {
  startHour: number;
  endHour: number;
}

const RANGE_BOUNDS_KEY = "pm.calendar.rangeBounds";

/** Work defaults to a *display* of 08:30–17:30 — business 9–5 padded so events at 9/5 read clearly. */
export const WORK_DEFAULT: RangeBounds = { startHour: 8.5, endHour: 17.5 };
/** "24h" is fixed to the whole day. */
export const FULL_BOUNDS: RangeBounds = { startHour: 0, endHour: 24 };
/** Day's fallback when sunrise/sunset can't be computed (unknown location / polar day-night). */
export const DAY_FALLBACK: RangeBounds = { startHour: 7, endHour: 19 };

function round05(n: number): number {
  return Math.round(n * 2) / 2;
}
function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Coerce/round/clamp a candidate bound, or null if unusable (non-finite, or a window under 1h). */
export function sanitizeBounds(b: { startHour: unknown; endHour: unknown }): RangeBounds | null {
  const s = Number(b.startHour);
  const e = Number(b.endHour);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  const startHour = clamp(round05(s), 0, 23.5);
  const endHour = clamp(round05(e), 0.5, 24);
  if (endHour - startHour < 1) return null; // too small / inverted — the geometry needs a real window
  return { startHour, endHour };
}

/** Validate a stored bounds blob into a per-range map. Only `work`/`day` are honoured (24h is fixed);
 *  anything unparseable, missing or nonsensical is simply absent, and an absent key falls back to the
 *  computed default (see calendarGeom.resolveRangeBounds).
 *
 *  Key-free so the Focus tab's Upcoming grid can reuse the validator while keeping its OWN windows
 *  under its own key — one definition of "a valid hour window", two independent stores. */
export function parseRangeBounds(raw: string | null): Partial<Record<CalendarRange, RangeBounds>> {
  try {
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Record<CalendarRange, RangeBounds>> = {};
    for (const key of ["work", "day"] as const) {
      const v = parsed[key];
      if (v && typeof v === "object") {
        const b = sanitizeBounds(v as { startHour: unknown; endHour: unknown });
        if (b) out[key] = b;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** The Calendar tab's custom bounds per range. */
export function readRangeBounds(): Partial<Record<CalendarRange, RangeBounds>> {
  try {
    return parseRangeBounds(localStorage.getItem(RANGE_BOUNDS_KEY));
  } catch {
    return {};
  }
}

export function writeRangeBounds(map: Partial<Record<CalendarRange, RangeBounds>>): void {
  try {
    localStorage.setItem(RANGE_BOUNDS_KEY, JSON.stringify(map));
  } catch {
    // Best-effort.
  }
}

// --- the Day view's width, and where the calendar opens ------------------------------------------

const DAY_COUNT_KEY = "pm.calendar.dayCount";
const OPEN_ON_KEY = "pm.calendar.openOn";
const CURSOR_KEY = "pm.calendar.cursor";

/** How many days the Day view may show. Capped at 6 on purpose: 7 IS the Week view, and letting Day
 *  reach it would give two controls that produce the same picture and disagree about what "Today"
 *  means. */
export const DAY_COUNT_MIN = 1;
export const DAY_COUNT_MAX = 6;

export function clampDayCount(n: number): number {
  if (!Number.isFinite(n)) return DAY_COUNT_MIN;
  return Math.max(DAY_COUNT_MIN, Math.min(DAY_COUNT_MAX, Math.trunc(n)));
}

/** How many days the Day view shows. Defaults to 1 — the view's historical behaviour, so nobody's
 *  calendar changes shape on upgrade. */
export function readDayCount(): number {
  try {
    const raw = localStorage.getItem(DAY_COUNT_KEY);
    return raw ? clampDayCount(Number(raw)) : DAY_COUNT_MIN;
  } catch {
    return DAY_COUNT_MIN;
  }
}

export function writeDayCount(n: number): void {
  try {
    localStorage.setItem(DAY_COUNT_KEY, String(clampDayCount(n)));
  } catch {
    // Best-effort.
  }
}

/** Whether the calendar opens on today or wherever it was left.
 *
 *  THIS IS THE ONLY CONTROL FOR REMEMBERING WHERE THE CALENDAR WAS, and that is deliberate. Week
 *  view's leftmost column is simply the cursor's day, so "which weekday the week starts on" is not
 *  separate state — it is one component of the position this setting already governs. A short-lived
 *  `pm.calendar.weekStart` key remembered that component on its own and was removed within a day of
 *  shipping: it re-shaped the week for a user who had deliberately switched remembering OFF, which
 *  is exactly the parallel-memory-beside-an-existing-control that `one control, one home` forbids.
 *  Anything that wants to persist a slice of the cursor belongs here, behind this toggle. */
export type CalendarOpenOn = "today" | "last";

/** Defaults to `today`: opening on a date you last looked at weeks ago, with no memory of having
 *  left it there, reads as the calendar being broken. Opt in from Settings. With it off, Week view
 *  opens on the ordinary Monday-to-Sunday week containing today — the same shape `Today` snaps to. */
export function readOpenOn(): CalendarOpenOn {
  try {
    return localStorage.getItem(OPEN_ON_KEY) === "last" ? "last" : "today";
  } catch {
    return "today";
  }
}

export function writeOpenOn(mode: CalendarOpenOn): void {
  try {
    localStorage.setItem(OPEN_ON_KEY, mode);
  } catch {
    // Best-effort.
  }
}

// --- how far a sideways swipe, and ← →, move -----------------------------------------------------

const SWIPE_DAYS_KEY = "pm.calendar.swipeDays";

/** How far one sideways swipe, or a press of ← or →, moves a day grid: a number of days, or `"view"` for as many days as
 *  are on screen (a week in Week view, the day count in Day view, the Focus tab's Upcoming days).
 *  Bobby, 17-10-2026: "can we add something in settings for choosing how many days side scroll
 *  should scroll at once"; Atlas, 30-12-2026: in Options as well, and the arrow keys abide by it. */
export type SwipeDays = number | "view";

export const SWIPE_DAYS_MIN = 1;
export const SWIPE_DAYS_MAX = 7;

/** Defaults to one day, what a swipe has moved since #721 (one flick used to jump three). */
export function readSwipeDays(): SwipeDays {
  try {
    const raw = localStorage.getItem(SWIPE_DAYS_KEY);
    if (raw === "view") return "view";
    const n = Number(raw);
    if (raw && Number.isInteger(n) && n >= SWIPE_DAYS_MIN && n <= SWIPE_DAYS_MAX) return n;
  } catch {
    // Unavailable — fall through to the default.
  }
  return SWIPE_DAYS_MIN;
}

export function writeSwipeDays(d: SwipeDays): void {
  try {
    localStorage.setItem(SWIPE_DAYS_KEY, String(d));
  } catch {
    // Best-effort.
  }
}

/** How many days one swipe moves a grid showing `shown` days. Read at the moment of the swipe, not
 *  at mount: Settings opens as an overlay over the still-mounted calendar, so a value read once would
 *  ignore a change made there until the tab remounted. */
export function swipeDays(shown: number, pref: SwipeDays = readSwipeDays()): number {
  return pref === "view" ? Math.max(1, shown) : pref;
}

/** The cursor day, stored as `YYYY-MM-DD`. Written on every move regardless of the `openOn` setting
 *  — so turning "where I left off" on starts working immediately rather than after the next move. */
export function readCursorDay(): Date | null {
  try {
    const raw = localStorage.getItem(CURSOR_KEY);
    const m = raw && /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!m) return null;
    // Built from components, not `new Date(raw)`, which reads a bare date as UTC midnight and lands
    // on the previous day west of Greenwich (F-14).
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

export function writeCursorDay(d: Date): void {
  try {
    const p2 = (n: number) => String(n).padStart(2, "0");
    localStorage.setItem(
      CURSOR_KEY,
      `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`,
    );
  } catch {
    // Best-effort.
  }
}
