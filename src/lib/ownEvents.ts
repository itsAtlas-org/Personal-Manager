// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An event of the person's own that belongs to a mod (#1405): a subscription they brought into Finances
// from their calendar, or one PM keeps in Google for it. The mod's own entry for that day is left out then
// (`modOverlayEvents`), so the event has to say whose it is, and it does what the entry would have: the
// mod's words for the day, the mod's name and the mod's colour. PM reads which events those are from the
// mod's list (`calendar_overlays`, `events`).
//
// It stays the person's event in everything else: its details, its rights, a drag, an edit. So the mark
// is a field of its own on the copy the views draw, and its title, which an editor would save, is never
// touched.

import { BIRTHDAY_CALENDAR_ID, dayKey, parseLocal } from "../kit/lib/calendar-layout";
import { isGoogleBirthday } from "./birthdays";
import type { CalendarEvent, CalendarOverlay, EventModMark } from "./types";

/** Which mod an event belongs to, if any, for the groups in `overlays` whose source isn't in `hidden`. */
export function modMarks(
  overlays: readonly CalendarOverlay[],
  hidden: ReadonlySet<string>,
): (ev: CalendarEvent) => EventModMark | undefined {
  const byUid = new Map<string, { mod: CalendarOverlay; key: string; title: string }>();
  const words = new Map<string, string>();
  for (const mod of overlays) {
    if (hidden.has(mod.source) || !mod.events?.length) continue;
    for (const { uid, key, title } of mod.events) {
      if (!byUid.has(uid)) byUid.set(uid, { mod, key, title });
    }
    for (const e of mod.entries) words.set(`${mod.source} ${e.id}`, e.label);
  }
  return (ev) => {
    const own = ev.uid && ev.recurring ? byUid.get(ev.uid) : undefined;
    const start = own && parseLocal(ev.start, ev.all_day);
    if (!own || !start) return undefined;
    const { mod, key, title } = own;
    return {
      source: mod.source,
      label: mod.label,
      tab: mod.tab,
      title,
      today: words.get(`${mod.source} ${key}:${dayKey(start)}`) ?? null,
    };
  };
}

/** `events`, those that belong to a mod with their mark. */
export function markOwnEvents(
  events: CalendarEvent[],
  markOf: (ev: CalendarEvent) => EventModMark | undefined,
): CalendarEvent[] {
  return events.map((ev) => {
    const mark = markOf(ev);
    return mark ? { ...ev, mod_mark: mark } : ev;
  });
}

/** What a view writes on `ev`: its title, or the mod's words for that day, with the mod's name after it as
 *  on the mod's own entries. */
export function drawnTitle(ev: CalendarEvent): string {
  const mark = ev.mod_mark;
  if (!mark) return ev.summary;
  return `${mark.today ?? (ev.summary.trim() || mark.title)} · ${mark.label}`;
}

/** The calendar whose colour a view draws `ev` in: a birthday has the birthdays', whichever it is on. */
export function drawnSource(ev: CalendarEvent): string {
  return ev.mod_mark?.source ?? (isGoogleBirthday(ev) ? BIRTHDAY_CALENDAR_ID : ev.calendar_id);
}
