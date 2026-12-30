// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Add to Finances" on a repeating event in the Calendar (#1405): which mods it is offered for, and the
// press held while that mod's tab is opening (heldPress.ts).
//
// It is the pick of `ui.pickCalendarEvents` made from the event itself: the mod is handed the same thing of
// that one event (`calendar.picked`: its title, its next day and how often it repeats) and asks for the
// rest, such as what it costs, in its own tab. Only for a mod whose row says it `takesEvents`: it runs, has a
// tab and may have what the person picks. Rust reads the event again from the row's id; nothing the page
// says about it is passed on.

import { useMemo } from "react";

import { useHeldPress, type HeldPress } from "./heldPress";
import { useModRows } from "./modRows";
import { modTabLabel, type View } from "./nav";
import type { CalendarEvent } from "./types";

/** One press of the button. */
export interface HeldEvent {
  modId: string;
  event: { calendarId: string; id: string };
}

/** A mod that can be handed an event, by its tab's name. */
export interface EventTaker {
  id: string;
  name: string;
}

/** What the Calendar needs to offer it. */
export interface AddToMod {
  mods: readonly EventTaker[];
  add: (modId: string, ev: CalendarEvent) => void;
}

const NONE: readonly EventTaker[] = [];

export function useAddToMod({
  view,
  open,
  onOpen,
}: {
  view: View;
  /** The store is open past every gate, and PM isn't locked. */
  open: boolean;
  onOpen: (view: View) => void;
}): { offer: AddToMod; held: HeldEvent | null; taken: (press: HeldPress) => void } {
  const { rows } = useModRows();
  const mods = useMemo(
    () =>
      open
        ? rows
            .filter((row) => row.takesEvents)
            .map((row) => ({ id: row.id, name: modTabLabel(row.navTab ?? "", row.name) }))
        : NONE,
    [open, rows],
  );
  const { held, press, taken } = useHeldPress<HeldEvent>(
    view,
    mods.map((mod) => mod.id),
    onOpen,
  );
  const add = (modId: string, ev: CalendarEvent) =>
    press({ modId, event: { calendarId: ev.calendar_id, id: ev.id } });
  return { offer: { mods, add }, held, taken };
}

/** The mods `ev` can be added to: a repeating event that isn't one's already. */
export function takersOf(
  ev: CalendarEvent,
  offer: AddToMod | undefined,
  source: string | undefined,
): readonly EventTaker[] {
  if (!offer || !ev.recurring || ev.event_type === "birthday") return NONE;
  return offer.mods.filter((mod) => `mod:${mod.id}` !== source);
}
