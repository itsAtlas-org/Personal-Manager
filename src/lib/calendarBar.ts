// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Calendar's top bar offers in each view, as pure decisions: what its one add button makes
// and what its arrow lists, and what the Options button has to say about anything left out of the
// view. The bar looks the same in every view; these are where it differs. The header draws them.

import { say, sayCommas, sayCount } from "../kit/lib/words";

/** Something the add button can make. "quick" is the small box, which makes an event or a task. */
export type AddAction = "event" | "task" | "window" | "quick" | "file" | "zone";

export interface AddOffer {
  /** What the button itself makes. */
  main: "event" | "task";
  /** What its arrow lists, in order. Empty: there's no arrow. */
  menu: AddAction[];
}

/** The add button of a view. The Agenda is where tasks live, so it makes a task there and an event
 *  everywhere else, and the arrow has the other. Without a Google account nothing can make an event,
 *  so it makes a task in every view and nothing that makes an event is listed. A window is a column of
 *  the Runway, and a time zone a column of Day and Week's grid, so each is listed only there. */
export function addOffer(on: {
  agenda: boolean;
  runway: boolean;
  google: boolean;
  /** Day and Week's time-zone columns are on screen. */
  zones: boolean;
}): AddOffer {
  const main = on.google && !on.agenda ? "event" : "task";
  const menu: AddAction[] = [];
  if (main === "event") menu.push("task");
  else if (on.google) menu.push("event");
  if (on.runway) menu.push("window");
  if (on.google) menu.push("quick", "file");
  if (on.zones) menu.push("zone");
  return { main, menu };
}

export interface LeftOut {
  /** How many done items are hidden now: the number on the Options button (0: none). */
  count: number;
  /** Something is being left out that the number doesn't say: a dot, beside the number when there is one. */
  dot: boolean;
  /** Everything left out, in words, for the tooltip and the button's accessible name; null when the
   *  view shows it all. */
  words: string | null;
}

/** What a view is leaving out. The switches that hide things sit inside Options, so its button has to
 *  say when one is on: a control that hides your data must not do it out of sight. */
export function leftOut(on: {
  hideDone: boolean;
  hiddenDone: number;
  /** Only all-day events are drawn. */
  allDayOnly: boolean;
  /** The Runway's events are hidden. */
  eventsHidden: boolean;
}): LeftOut {
  const count = on.hideDone ? on.hiddenDone : 0;
  // Show done unticked with nothing to hide yet hides nothing, so it is said as the setting it is.
  const done =
    count > 0
      ? sayCount(count, "{n} done item hidden", "{n} done items hidden")
      : on.hideDone && say("Show done is off");
  const others = [
    on.allDayOnly && say("only all-day events shown"),
    on.eventsHidden && say("events hidden"),
  ].filter((s): s is string => typeof s === "string");
  const said = [done, ...others].filter((s): s is string => typeof s === "string");
  return {
    count,
    // The number says only the done items, so anything else left out gets its own mark beside it.
    dot: said.length > (count > 0 ? 1 : 0),
    words: said.length > 0 ? sayCommas(said) : null,
  };
}
