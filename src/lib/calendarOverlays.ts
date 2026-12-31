// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Calendar draws for mods (#1274): each mod's dated entries as all-day events, and the row
// each has in the calendar list. PM reads them from what the mods published (`calendar_overlays`), so
// no mod runs for it and the pop-out Calendar draws the same.
//
// Used by both homes of the list, the main window's sidebar and the Calendar tab itself, each with a
// read of its own as they do for the calendars. Fresh the same way in both windows: on mount, when the
// window regains focus, and whenever PM says a mod published, arrived, left, was paused or resumed.

import { useEffect, useState } from "react";
import {
  isModEvent,
  MODS_MORE_CALENDAR_ID,
  PINBOARD_CALENDAR_ID,
} from "../kit/lib/calendar-layout";
import { calendarOverlays, onCalendarOverlaysChanged, onCalendarSynced } from "./ipc";
import { modTabLabel, PINBOARD_VIEW, type ModView } from "./nav";
import { keepSame } from "./keepSame";
import { subscribeUntilCleanup } from "./subscribe";
import type { CalendarEvent, CalendarOverlay } from "./types";
import { say, sayCommas } from "../kit/lib/words";

// Last-good, in module scope, so returning to the tab doesn't draw it without them first.
let cached: CalendarOverlay[] = [];

/** The mods' groups, kept fresh while `active`. A failed read keeps the last good ones. One read is on
 *  its way at a time, and however many changes come meanwhile, one more follows it: so a mod that
 *  publishes in a loop can't pile reads up, an older answer can't land last, and every answer is drawn
 *  as it comes (waiting for a quiet moment, a mod that never stops would keep it from coming). */
export function useCalendarOverlays(active = true): CalendarOverlay[] {
  const [overlays, setOverlays] = useState(cached);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let reading = false;
    let again = false;
    const read = async () => {
      try {
        const got = await calendarOverlays();
        // The names are the mods' own words: cleaned and cut as their tabs' are.
        const clean = got.map((o) => ({
          ...o,
          label: modTabLabel(o.label, ""),
          tab: o.tab === null ? null : modTabLabel(o.tab, o.label),
        }));
        if (!alive) return;
        cached = keepSame(cached, clean);
        setOverlays(cached);
      } catch {
        // Transient, and the overlays are not the calendar: keep what is drawn.
      }
    };
    const load = async () => {
      again = true;
      if (reading) return;
      reading = true;
      while (again && alive) {
        again = false;
        await read();
      }
      reading = false;
    };
    const refresh = () => void load();
    refresh();
    const stop = subscribeUntilCleanup(() => onCalendarOverlaysChanged(refresh));
    // Which days a calendar shows already is read with them.
    const stopSynced = subscribeUntilCleanup(() => onCalendarSynced(refresh));
    window.addEventListener("focus", refresh);
    return () => {
      alive = false;
      stop();
      stopSynced();
      window.removeEventListener("focus", refresh);
    };
  }, [active]);
  return overlays;
}

/** The groups drawn beside the Pinboard's, which has a row and a colour of its own. */
export function otherMods(overlays: readonly CalendarOverlay[]): CalendarOverlay[] {
  return overlays.filter((o) => o.source !== PINBOARD_CALENDAR_ID);
}

/** The calendar source a mod's entries are drawn under (`ledger::overlay_source`): `mod:<id>`, and
 *  the Pinboard's from before it was a mod, so a calendar somebody hid then stays hidden. */
export function overlaySource(modId: string): string {
  const view: ModView = `mod:${modId}`;
  return view === PINBOARD_VIEW ? PINBOARD_CALENDAR_ID : view;
}

/** The most entries drawn on one day of all mods but the Pinboard together. Any mod may publish up to
 *  2,000, on one day if it likes, and the day is the person's. */
export const MOD_ENTRIES_A_DAY = 5;

/** The mods' entries as synthetic all-day events, those of the sources in `hidden` left out. `opens`:
 *  this Calendar can open a mod's tab; without it, or for a mod with no tab to open now, the entry is
 *  `inert`. An id is a mod's own, so it is told apart by the source: two mods may use the same one.
 *
 *  All of the Pinboard's are drawn. The other mods share `MOD_ENTRIES_A_DAY` places on a day, dealt one
 *  each in turn in the order they published, so none has more than three while another has some
 *  waiting; the rest are one entry that says how many more each has. An entry is one day long
 *  (`calendar.overlay.set` takes no other), so a day is all there is to count. Each says whose it is,
 *  as a mod may word one like an event of the person's. */
export function modOverlayEvents(
  overlays: readonly CalendarOverlay[],
  opens: boolean,
  hidden: ReadonlySet<string>,
): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const add = (id: string, source: string, summary: string, day: string, inert: boolean) =>
    out.push({
      id,
      calendar_id: source,
      summary,
      description: null,
      location: null,
      start: day,
      end: null,
      all_day: true,
      html_link: null,
      uid: null,
      inert,
    });
  const days = new Map<string, { mod: CalendarOverlay; entries: CalendarOverlay["entries"] }[]>();
  for (const mod of overlays) {
    if (hidden.has(mod.source)) continue;
    for (const e of mod.entries) {
      // PM keeps it in a calendar that is drawn (#1405): it shows once, as that event.
      if (e.twin !== undefined && !hidden.has(e.twin)) continue;
      if (mod.source === PINBOARD_CALENDAR_ID) {
        add(`pinboard:${e.id}`, mod.source, e.label, e.date, !opens || mod.tab === null);
        continue;
      }
      const day = days.get(e.date) ?? [];
      days.set(e.date, day);
      // One mod's entries come together, so its group on this day is the last one if it has one.
      const group = day[day.length - 1];
      if (group?.mod === mod) group.entries.push(e);
      else day.push({ mod, entries: [e] });
    }
  }
  for (const [day, groups] of days) {
    const drawn = groups.map(() => 0);
    let places = MOD_ENTRIES_A_DAY;
    for (let turn = 0; turn < MOD_ENTRIES_A_DAY; turn++) {
      groups.forEach(({ entries }, i) => {
        if (places === 0 || turn >= entries.length) return;
        drawn[i]++;
        places--;
      });
    }
    groups.forEach(({ mod, entries }, i) => {
      for (const e of entries.slice(0, drawn[i])) {
        const inert = !opens || mod.tab === null;
        add(`${mod.source}:${e.id}`, mod.source, `${e.label} · ${mod.label}`, day, inert);
      }
    });
    const left = groups
      .map(({ mod, entries }, i) => ({ label: mod.label, n: entries.length - drawn[i] }))
      .filter(({ n }) => n > 0);
    if (left.length === 0) continue;
    const total = left.reduce((sum, { n }) => sum + n, 0);
    const whose = sayCommas(left.map(({ label, n }) => `${label} (${n})`));
    const summary = say("{total} more from mods: {whose}", { total, whose });
    add(`${MODS_MORE_CALENDAR_ID}:${day}`, MODS_MORE_CALENDAR_ID, summary, day, true);
  }
  return out;
}

/** Where a click on a mod's entry goes: the mod's tab and what it is called, or null when there is
 *  none to open (it has no tab, or isn't running). `label` is the mod's row in the calendar list. */
export function overlayTab(
  overlays: readonly CalendarOverlay[],
  ev: CalendarEvent,
): { view: ModView; tab: string; label: string } | null {
  if (!isModEvent(ev)) return null;
  const from = overlays.find((o) => o.source === ev.calendar_id);
  if (!from || from.tab === null) return null;
  const view = from.source === PINBOARD_CALENDAR_ID ? PINBOARD_VIEW : (from.source as ModView);
  return { view, tab: from.tab, label: from.label };
}
