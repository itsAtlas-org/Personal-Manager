// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every per-device view pref for the Focus tab: the layout, the "Upcoming" section's display mode /
// hour window / day count, and which panels the tab shows. Display-only with no backend consumer, so
// they live in localStorage — never a backend Setting (as chatPrefs and calendarPrefs do).
//
// All of these are SET ON THE FOCUS TAB, beside the thing they change. Settings used to mirror the
// first four; the mirrors are gone (they were a second place to keep in step, and the layout one had
// drifted out of step already). What Settings keeps is `focusViewPrefsAreDefault` /
// `resetFocusViewPrefs`, so "Reset Focus" still reaches everything — the defaults live here once.
//
// Every writer announces on the app-wide `pm:settings-changed` signal. Settings renders as an overlay
// over a still-mounted Focus tab, so both sides have to be able to follow the other's writes rather
// than trusting a read taken at mount.

import { useSyncExternalStore } from "react";
import { parseRangeBounds, type CalendarRange, type RangeBounds } from "./calendarPrefs";
import { MOD_ID, type ModView } from "./nav";
import { say } from "../kit/lib/words";

export type FocusLayout = "split" | "vertical";

export const FOCUS_LAYOUT_KEY = "pm.focus.layout";

/** The app-wide "a setting changed" signal (also used for the panel set below). */
const CHANGED_EVENT = "pm:settings-changed";

function announce(): void {
  try {
    window.dispatchEvent(new Event(CHANGED_EVENT));
  } catch {
    /* non-browser context (tests) */
  }
}

/** The stored layout; anything but "vertical" (including absent) is the split default. */
export function readFocusLayout(): FocusLayout {
  try {
    return localStorage.getItem(FOCUS_LAYOUT_KEY) === "vertical" ? "vertical" : "split";
  } catch {
    return "split";
  }
}

export function writeFocusLayout(layout: FocusLayout): void {
  try {
    localStorage.setItem(FOCUS_LAYOUT_KEY, layout);
  } catch {
    /* best-effort — a private-mode / quota failure just means it won't persist */
  }
  announce();
}

// --- how the assistant's answers show at the Focus box (#1446) -------------------------------------
// Chosen in the Assistant page in Settings, and it holds for the small briefing window too, which is a window of its
// own: that one hears of a change through the browser's `storage` event.

/** "one": the last answer, under the box. "texting": all of them above it, like messages. */
export type FocusReplies = "one" | "texting";

const REPLIES_KEY = "pm.focus.replies";

export function readFocusReplies(): FocusReplies {
  try {
    return localStorage.getItem(REPLIES_KEY) === "texting" ? "texting" : "one";
  } catch {
    return "one";
  }
}

export function writeFocusReplies(replies: FocusReplies): void {
  try {
    localStorage.setItem(REPLIES_KEY, replies);
  } catch {
    /* best-effort */
  }
  announce();
}

// --- the briefing, short or whole ----------------------------------------------------------------
// "Show more" under it stays as it was left (Atlas, 31-12-2026), on this device.

const BRIEFING_OPEN_KEY = "pm.focus.briefing.open";

export function readBriefingOpen(): boolean {
  try {
    return localStorage.getItem(BRIEFING_OPEN_KEY) === "on";
  } catch {
    return false;
  }
}

export function writeBriefingOpen(open: boolean): void {
  try {
    if (open) localStorage.setItem(BRIEFING_OPEN_KEY, "on");
    else localStorage.removeItem(BRIEFING_OPEN_KEY);
  } catch {
    /* best-effort */
  }
  announce();
}

const follow = (changed: () => void) => {
  window.addEventListener(CHANGED_EVENT, changed);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(CHANGED_EVENT, changed);
    window.removeEventListener("storage", changed);
  };
};

export const useFocusReplies = (): FocusReplies => useSyncExternalStore(follow, readFocusReplies);

export const useBriefingOpen = (): boolean => useSyncExternalStore(follow, readBriefingOpen);

// --- the split layout's column balance ------------------------------------------------------------
// How the split layout divides its width between the left column (briefing / focus box / Upcoming)
// and the project list, as the LEFT column's share. Stored as a fraction of the row rather than a
// pixel width so it stays proportional when the window resizes (the same reasoning as useResizable).
//
// The bounds are a fraction AND a pixel floor, applied at drag time: a fraction alone would let a
// narrow window squeeze a column down to nothing, and a pixel floor alone would stop making sense on
// a very wide one.

const FOCUS_SPLIT_KEY = "pm.focus.split";
/** Neither column may take less than this share of the row. */
export const FOCUS_SPLIT_MIN = 0.25;
export const FOCUS_SPLIT_MAX = 0.75;
/** …nor be drawn narrower than this, whatever the fraction says. */
export const FOCUS_SPLIT_MIN_PX = 260;
const FOCUS_SPLIT_DEFAULT = 0.5;

export function clampFocusSplit(frac: number): number {
  if (!Number.isFinite(frac)) return FOCUS_SPLIT_DEFAULT;
  return Math.min(FOCUS_SPLIT_MAX, Math.max(FOCUS_SPLIT_MIN, frac));
}

/** The left column's share of the split row (0.25–0.75). Defaults to an even 50/50. */
export function readFocusSplit(): number {
  try {
    const raw = localStorage.getItem(FOCUS_SPLIT_KEY);
    if (raw !== null) return clampFocusSplit(Number(raw));
  } catch {
    /* fall through to the default */
  }
  return FOCUS_SPLIT_DEFAULT;
}

export function writeFocusSplit(frac: number): void {
  try {
    localStorage.setItem(FOCUS_SPLIT_KEY, String(clampFocusSplit(frac)));
  } catch {
    /* best-effort */
  }
  announce();
}

// --- "Upcoming" section: agenda list vs a small few-day calendar grid ----------------------------
// The Focus "Upcoming" card can render either the plain agenda list (the default) or a compact
// day-by-day time grid — the same engine the Calendar tab's Week view uses, capped to a few days so
// it fits the Focus column at the same width. The `range` reuses the calendar's Work/Day vocabulary
// (imported at the top), and so do its editable hour windows — but the STORE is this card's own
// (UPCOMING_BOUNDS_KEY): a ~26rem pane wants a tighter Work window than a full-page week grid, so
// narrowing one here must not narrow the Calendar tab too.

/** How the Upcoming section is drawn. "week" is the few-day grid; "list" (default) is the agenda. */
export type FocusUpcomingMode = "list" | "week";

const UPCOMING_MODE_KEY = "pm.focus.upcoming.mode";
const UPCOMING_RANGE_KEY = "pm.focus.upcoming.range";
const UPCOMING_DAYS_KEY = "pm.focus.upcoming.days";
const UPCOMING_BOUNDS_KEY = "pm.focus.upcoming.bounds";

/** Narrowest / widest day-grid the Upcoming section will draw — kept small so the columns stay legible
 *  at the Focus column width. */
export const FOCUS_UPCOMING_MIN_DAYS = 1;
export const FOCUS_UPCOMING_MAX_DAYS = 4;
const FOCUS_UPCOMING_DEFAULT_DAYS = 3;

/** The stored Upcoming display mode; anything but "week" (including absent) is the list default. */
export function readFocusUpcomingMode(): FocusUpcomingMode {
  try {
    return localStorage.getItem(UPCOMING_MODE_KEY) === "week" ? "week" : "list";
  } catch {
    return "list";
  }
}

export function writeFocusUpcomingMode(mode: FocusUpcomingMode): void {
  try {
    localStorage.setItem(UPCOMING_MODE_KEY, mode);
  } catch {
    /* best-effort */
  }
  announce();
}

/** The hour windows the Upcoming grid offers. The calendar's 24h is deliberately absent: this pane is
 *  ~26rem tall, so a whole day's rows can't hold a legible event card. Nothing becomes unreachable —
 *  the grid always spans the full 24h and scrolls to the rest. */
export const FOCUS_UPCOMING_RANGES: readonly CalendarRange[] = ["work", "day"];

/** The hour-window preset for the Upcoming grid (Work / Day). Defaults to the everyday Day — as does
 *  a stored "full" from when this pane still offered 24h, so an existing choice lands somewhere
 *  sensible instead of on a control with nothing selected. */
export function readFocusUpcomingRange(): CalendarRange {
  try {
    const raw = localStorage.getItem(UPCOMING_RANGE_KEY);
    if (FOCUS_UPCOMING_RANGES.some((r) => r === raw)) return raw as CalendarRange;
  } catch {
    /* fall through to the default */
  }
  return "day";
}

export function writeFocusUpcomingRange(range: CalendarRange): void {
  try {
    localStorage.setItem(UPCOMING_RANGE_KEY, range);
  } catch {
    /* best-effort */
  }
  announce();
}

/** The Upcoming grid's OWN custom Work/Day hour windows — the Calendar tab's editor, its own store
 *  (see UPCOMING_BOUNDS_KEY). An absent key falls back to the computed default (Work 08:30–17:30,
 *  Day = local sunrise/sunset), exactly as the Calendar tab's does. */
export function readFocusUpcomingBounds(): Partial<Record<CalendarRange, RangeBounds>> {
  try {
    return parseRangeBounds(localStorage.getItem(UPCOMING_BOUNDS_KEY));
  } catch {
    return {};
  }
}

export function writeFocusUpcomingBounds(map: Partial<Record<CalendarRange, RangeBounds>>): void {
  try {
    localStorage.setItem(UPCOMING_BOUNDS_KEY, JSON.stringify(map));
  } catch {
    /* best-effort */
  }
  announce();
}

/** Every day-count the Upcoming grid offers, in order — the control and the clamp below read the same
 *  list, so an offered count can never be one the clamp rejects. */
export const FOCUS_UPCOMING_DAY_CHOICES: number[] = Array.from(
  { length: FOCUS_UPCOMING_MAX_DAYS - FOCUS_UPCOMING_MIN_DAYS + 1 },
  (_, i) => FOCUS_UPCOMING_MIN_DAYS + i,
);

/** Clamp a candidate day-count into the supported 1–4 window. */
export function clampFocusUpcomingDays(days: number): number {
  return Math.min(FOCUS_UPCOMING_MAX_DAYS, Math.max(FOCUS_UPCOMING_MIN_DAYS, Math.round(days)));
}

/** How many days the Upcoming grid shows (1–4). Defaults to 3. */
export function readFocusUpcomingDays(): number {
  try {
    const n = Number(localStorage.getItem(UPCOMING_DAYS_KEY));
    if (Number.isFinite(n) && n >= FOCUS_UPCOMING_MIN_DAYS && n <= FOCUS_UPCOMING_MAX_DAYS) {
      return Math.round(n);
    }
  } catch {
    /* fall through to the default */
  }
  return FOCUS_UPCOMING_DEFAULT_DAYS;
}

export function writeFocusUpcomingDays(days: number): void {
  try {
    localStorage.setItem(UPCOMING_DAYS_KEY, String(clampFocusUpcomingDays(days)));
  } catch {
    /* best-effort */
  }
  announce();
}

// --- which panels the Focus tab shows -----------------------------------------------------------
// The Focus tab is a stack of self-contained panels, and not everyone wants all of them. This is the
// user's choice of which to show, in the same "widget" spirit as the calendar's per-calendar
// visibility — and it borrows that module's shape deliberately (calendarPrefs readHidden/writeHidden).
//
// We store what is HIDDEN, not what is visible. That way the default is "everything shows" with no
// stored state to migrate, and any panel added later ships visible rather than silently absent for
// everyone who already has a stored preference.

/** The Focus panels a user can switch off. The header is deliberately absent: it carries the control
 *  that brings a panel back, so hiding it would strand the user with no way to undo. */
export type CoreFocusPanel =
  "lead" | "briefing" | "today" | "meetings" | "actions" | "upcoming" | "projects";

/** The Focus box stands in the briefing's window, so it can be switched off but has no place of its own
 *  (Atlas, 31-12-2026). The two move together, and either can be shown without the other. */
export const placeOf = (id: FocusPanel): FocusPanel => (id === "actions" ? "briefing" : id);

/** Any panel: one of PM's, or a mod's (#1309), known here as its tab is, `mod:<mod id>`. What is stored
 *  about a mod's panel outlives a pause; `forgetFocusPanel` drops it with the mod. */
export type FocusPanel = CoreFocusPanel | ModView;

/** Display order + labels, shared by the Focus header control and any other lister. */
export const FOCUS_PANELS: { id: CoreFocusPanel; label: string }[] = [
  { id: "lead", label: say("What needs you first") },
  { id: "briefing", label: say("Today's briefing") },
  { id: "actions", label: say("Focus box") },
  { id: "today", label: say("Today's tasks") },
  { id: "meetings", label: say("Who did you meet?") },
  { id: "upcoming", label: say("Upcoming") },
  { id: "projects", label: say("Projects") },
];

const FOCUS_HIDDEN_KEY = "pm.focus.hidden";
const PANEL_IDS = new Set<string>(FOCUS_PANELS.map((p) => p.id));

/** One of PM's, or a well-formed mod's, installed or not: which mods have one isn't known here. */
const isPanelId = (x: unknown): x is FocusPanel =>
  typeof x === "string" &&
  (PANEL_IDS.has(x) || (x.startsWith("mod:") && MOD_ID.test(x.slice("mod:".length))));

export const isModPanel = (id: FocusPanel): id is ModView => id.startsWith("mod:");

/** The set of panels the user has switched off. Unreadable or absent ⇒ nothing hidden. */
export function readFocusHiddenPanels(): Set<FocusPanel> {
  try {
    const raw = localStorage.getItem(FOCUS_HIDDEN_KEY);
    if (raw) {
      const arr: unknown = JSON.parse(raw);
      if (Array.isArray(arr)) {
        // Filtered against the known ids, so a stale id from an older build can't hide a panel that
        // no longer answers to that name.
        return new Set(arr.filter(isPanelId));
      }
    }
  } catch {
    /* nothing hidden */
  }
  return new Set();
}

export function writeFocusHiddenPanels(hidden: Set<FocusPanel>): void {
  try {
    localStorage.setItem(FOCUS_HIDDEN_KEY, JSON.stringify([...hidden]));
  } catch {
    /* best-effort */
  }
  announce();
}

// --- the line along the top (#1272) ---------------------------------------------------------------
// Not a panel: it has one place, so it can be switched off but not moved.

const STRIP_KEY = "pm.focus.strip";

export function readFocusStripOn(): boolean {
  try {
    return localStorage.getItem(STRIP_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeFocusStripOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(STRIP_KEY);
    else localStorage.setItem(STRIP_KEY, "off");
  } catch {
    /* best-effort */
  }
  announce();
}

// --- where each panel sits ----------------------------------------------------------------------
// Dragged into place on the tab, or stepped there from the keyboard. Stored whole once anything is
// moved, and absent until then, so an untouched tab follows PM's own arrangement as that improves.
// Panels that are off keep their place, so switching one back on returns it to where it was.

export type FocusColumn = "left" | "right";
export type FocusArrangement = Readonly<Record<FocusColumn, readonly FocusPanel[]>>;
export type FocusStep = "up" | "down" | "left" | "right";

/** Two arrangements are kept: the usual page's, and the one for Everything's two columns, where the
 *  projects are a table. Moving something in one leaves the other as it was. */
export type FocusPage = "day" | "table";
const FOCUS_PAGES: readonly FocusPage[] = ["day", "table"];
const arrangementKey = (page: FocusPage) =>
  page === "day" ? "pm.focus.arrangement" : "pm.focus.arrangement.table";

/** PM's own. The day is on the left, under what needs you first; what is coming up heads the right, over the projects, so that a
 *  long briefing or task list can't push the calendar out of view. A table wants the wide side to
 *  itself. */
export const FOCUS_ARRANGEMENTS: Readonly<
  Record<FocusPage, Readonly<Record<FocusColumn, readonly CoreFocusPanel[]>>>
> = {
  day: {
    left: ["lead", "briefing", "today", "meetings"],
    right: ["upcoming", "projects"],
  },
  table: {
    left: ["lead", "projects"],
    right: ["upcoming", "briefing", "today", "meetings"],
  },
};

/** The arrangement the user made, or null while they have made none. */
export function readFocusArrangement(page: FocusPage): FocusArrangement | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(arrangementKey(page)) ?? "null");
    if (!raw || typeof raw !== "object") return null;
    const seen = new Set<FocusPanel>();
    const column = (side: FocusColumn): FocusPanel[] => {
      const list = (raw as Record<string, unknown>)[side];
      if (!Array.isArray(list)) return [];
      return list.filter((x): x is FocusPanel => {
        // Stored with a place of its own before it stood with the briefing.
        if (!isPanelId(x) || placeOf(x) !== x || seen.has(x)) return false;
        seen.add(x);
        return true;
      });
    };
    const next = { left: column("left"), right: column("right") };
    if (seen.size === 0) return null;
    // A panel newer than what was stored goes at the end of its usual column; the lead goes where it
    // stood before it was one, over the left column.
    if (!seen.has("lead")) next.left.unshift("lead");
    seen.add("lead");
    for (const side of ["left", "right"] as const) {
      next[side].push(...FOCUS_ARRANGEMENTS[page][side].filter((id) => !seen.has(id)));
    }
    return next;
  } catch {
    return null;
  }
}

/** Keep an arrangement; null goes back to PM's own. */
export function writeFocusArrangement(page: FocusPage, next: FocusArrangement | null): void {
  try {
    if (next) localStorage.setItem(arrangementKey(page), JSON.stringify(next));
    else localStorage.removeItem(arrangementKey(page));
  } catch {
    /* best-effort */
  }
  announce();
}

/** `a` with a place for each mod's panel that has none yet: last on the side the briefing is on in
 *  PM's own arrangement, which leaves the projects their column. */
export function withModPanels(
  page: FocusPage,
  a: FocusArrangement,
  mods: readonly ModView[],
): FocusArrangement {
  const fresh = mods.filter((id) => !a.left.includes(id) && !a.right.includes(id));
  if (fresh.length === 0) return a;
  const side: FocusColumn = page === "day" ? "left" : "right";
  return { ...a, [side]: [...a[side], ...fresh] };
}

/** Forget a panel that is gone for good (its mod was uninstalled), so that one installed again starts
 *  where a new one does. An arrangement of the person's stays theirs. */
export function forgetFocusPanel(id: ModView): void {
  const hidden = readFocusHiddenPanels();
  if (hidden.delete(id)) writeFocusHiddenPanels(hidden);
  for (const page of FOCUS_PAGES) {
    const a = readFocusArrangement(page);
    if (!a || !(a.left.includes(id) || a.right.includes(id))) continue;
    const without = (list: readonly FocusPanel[]) => list.filter((x) => x !== id);
    writeFocusArrangement(page, { left: without(a.left), right: without(a.right) });
  }
}

export function focusColumnOf(a: FocusArrangement, id: FocusPanel): FocusColumn {
  return a.left.includes(id) ? "left" : "right";
}

/** `id` put in `column` just before `before`, or last there when `before` is null. The same object
 *  comes back when that is where it already is. */
export function placeFocusPanel(
  a: FocusArrangement,
  id: FocusPanel,
  column: FocusColumn,
  before: FocusPanel | null,
): FocusArrangement {
  if (before === id) return a;
  const next = {
    left: a.left.filter((x) => x !== id),
    right: a.right.filter((x) => x !== id),
  };
  const at = before ? next[column].indexOf(before) : -1;
  next[column].splice(at < 0 ? next[column].length : at, 0, id);
  const same = (side: FocusColumn) => next[side].join() === a[side].join();
  return same("left") && same("right") ? a : next;
}

/** One step from the keyboard or the menu, or null when there is nowhere to go. Steps pass over
 *  panels that aren't on screen (`visible`), which would otherwise look like nothing had moved.
 *  `stacked` is the one-column page, where up and down run through both columns in turn. */
export function stepFocusPanel(
  a: FocusArrangement,
  id: FocusPanel,
  step: FocusStep,
  visible: (id: FocusPanel) => boolean,
  stacked: boolean,
): FocusArrangement | null {
  const column = focusColumnOf(a, id);
  const seen = (side: FocusColumn) => a[side].filter((x) => x === id || visible(x));
  if (step === "left" || step === "right") {
    if (stacked || step === column) return null;
    // Across to the same height, as near as counting panels can say.
    const before = seen(step)[seen(column).indexOf(id)] ?? null;
    return placeFocusPanel(a, id, step, before);
  }
  const line = stacked ? [...seen("left"), ...seen("right")] : seen(column);
  const at = line.indexOf(id);
  const past = line[step === "up" ? at - 1 : at + 1];
  if (!past) return null;
  const side = focusColumnOf(a, past);
  if (step === "up") return placeFocusPanel(a, id, side, past);
  const after = a[side].filter((x) => x !== id);
  return placeFocusPanel(a, id, side, after[after.indexOf(past) + 1] ?? null);
}

/** True when no panel is hidden. */
export function focusPanelsAreDefault(): boolean {
  return readFocusHiddenPanels().size === 0;
}

export function resetFocusPanels(): void {
  writeFocusHiddenPanels(new Set());
}

// --- the whole Focus-tab view state, for Settings' "Reset Focus" ---------------------------------
// The controls live on the Focus tab, but Settings still owns the reset — so it needs to ask "is any
// of it non-default?" and "put all of it back" without re-listing the defaults. Both live here, with
// the defaults they compare against, so the two can't drift.

/** True when every Focus-tab view pref (layout, Upcoming mode / hour window / day count, which
 *  panels show and where, the line along the top) is untouched — drives whether Settings offers "Reset Focus". */
// --- what adds up (#148) --------------------------------------------------------------------------------
// The reminders that put facts together, above the panels. Like the line of the day they have one place.

const ADDS_UP_KEY = "pm.focus.addsUp";

export function readFocusAddsUpOn(): boolean {
  try {
    return localStorage.getItem(ADDS_UP_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeFocusAddsUpOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(ADDS_UP_KEY);
    else localStorage.setItem(ADDS_UP_KEY, "off");
  } catch {
    /* best-effort */
  }
  announce();
}

export function focusViewPrefsAreDefault(): boolean {
  return (
    readFocusLayout() === "split" &&
    readFocusSplit() === FOCUS_SPLIT_DEFAULT &&
    readFocusReplies() === "one" &&
    !readBriefingOpen() &&
    readFocusUpcomingMode() === "list" &&
    readFocusUpcomingRange() === "day" &&
    readFocusUpcomingDays() === FOCUS_UPCOMING_DEFAULT_DAYS &&
    Object.keys(readFocusUpcomingBounds()).length === 0 &&
    focusPanelsAreDefault() &&
    readFocusStripOn() &&
    readFocusAddsUpOn() &&
    FOCUS_PAGES.every((page) => readFocusArrangement(page) === null)
  );
}

/** Put every Focus-tab view pref back to its default. */
export function resetFocusViewPrefs(): void {
  writeFocusLayout("split");
  writeFocusSplit(FOCUS_SPLIT_DEFAULT);
  writeFocusReplies("one");
  writeBriefingOpen(false);
  writeFocusUpcomingMode("list");
  writeFocusUpcomingRange("day");
  writeFocusUpcomingDays(FOCUS_UPCOMING_DEFAULT_DAYS);
  writeFocusUpcomingBounds({});
  resetFocusPanels();
  writeFocusStripOn(true);
  writeFocusAddsUpOn(true);
  FOCUS_PAGES.forEach((page) => writeFocusArrangement(page, null));
}
