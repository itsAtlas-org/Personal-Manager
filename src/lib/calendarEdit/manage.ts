// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Making, naming, colouring and sharing a calendar (#1724): which ones offer what, and what it is called on
// screen. A Google calendar of the account's own can be changed whole; any other one can have another colour,
// which is the account's own at every service. Only an account whose editing is on shows it, so one that said
// no sees nothing new. A subscription has no account, and its colour is only PM's.

import type {
  Calendar,
  CalendarAccess,
  CalendarAccount,
  CalendarOverview,
  CalendarShared,
} from "../types";
import { say } from "../../kit/lib/words";
import { eventColour, PICKER_ORDER } from "../../theme/eventPalette";

/** What the window is for: a calendar, or without one a new calendar on that account. */
export interface Managed {
  account: CalendarAccount;
  calendar?: Calendar;
  /** What of it may be changed ({@link changeable}); a new one is made whole. */
  only?: "all" | "colour";
}

/** Whether calendars can be made on the account. */
export const manageable = (
  account: CalendarAccount,
  editing: CalendarOverview["editing"] | undefined,
): boolean => account.provider === "google" && !!account.email && editing?.[account.id] === "on";

/** What may be changed of a calendar: all of it, only its colour, or nothing. */
export function changeable(
  account: CalendarAccount,
  calendar: Calendar,
  editing: CalendarOverview["editing"] | undefined,
): "all" | "colour" | null {
  if (isSubscription(calendar)) return "colour";
  if (editing?.[account.id] !== "on") return null;
  return manageable(account, editing) && calendar.access_role === "owner" ? "all" : "colour";
}

/** A calendar PM reads from a link, with no account behind it. */
export const isSubscription = (calendar: Calendar): boolean =>
  calendar.source_id.startsWith("ics:");

/** One colour to pick: how it is sent, how it looks, and its name. */
export interface Pick {
  value: string;
  hex: string;
  name: string;
}

/** The colours offered for a calendar at `provider`: Google's eleven, or the nine Outlook has (the same ones
 *  as `calendar_colours::OUTLOOK`, where the shade is only near Outlook's own). */
export function coloursFor(provider: string): Pick[] {
  if (provider === "microsoft")
    return [
      { value: "lightRed", hex: "#f88c9b", name: say("Red") },
      { value: "lightOrange", hex: "#fcab73", name: say("Orange") },
      { value: "lightYellow", hex: "#f0e16d", name: say("Yellow") },
      { value: "lightGreen", hex: "#87d28e", name: say("Green") },
      { value: "lightTeal", hex: "#4adacc", name: say("Teal") },
      { value: "lightBlue", hex: "#a6d1f5", name: say("Blue") },
      { value: "lightPink", hex: "#f08cc0", name: say("Pink") },
      { value: "lightBrown", hex: "#cba287", name: say("Brown") },
      { value: "lightGray", hex: "#b0b0b0", name: say("Grey") },
    ];
  return PICKER_ORDER.flatMap((id) => {
    const c = eventColour(id);
    return c ? [{ value: c.hex, hex: c.hex, name: c.name }] : [];
  });
}

/** Where else a new colour shows. */
export function colourText(account: CalendarAccount, calendar?: Calendar): string {
  if (calendar && isSubscription(calendar))
    return say("PM keeps this colour itself, because this calendar comes from a link.");
  switch (account.provider) {
    case "microsoft":
      return say("It changes in Outlook too, which has only these nine. Only you see it there.");
    case "icloud":
      return say("It changes in Apple's Calendar too. Only you see it there.");
    default:
      return say("It changes in Google Calendar too. Only you see it there.");
  }
}

/** The three things PM gives somebody, in the order the list shows them. */
export const ACCESS: readonly CalendarAccess[] = ["busy", "see", "change"];

const ROLES: Readonly<Record<CalendarAccess, string>> = {
  busy: "freeBusyReader",
  see: "reader",
  change: "writer",
};

/** PM's word for Google's role; null for one PM only shows. */
export const accessOf = (role: string): CalendarAccess | null =>
  ACCESS.find((a) => ROLES[a] === role) ?? null;

export const accessText = (access: CalendarAccess): string =>
  ({
    busy: say("Sees only when you're busy"),
    see: say("Sees every event"),
    change: say("Sees and changes events"),
  })[access];

/** What a line may do, in words. */
export function roleText(role: string): string {
  const access = accessOf(role);
  if (access) return accessText(access);
  if (role === "owner") return say("Owner");
  if (role === "writerWithoutPrivateAccess") return say("Changes events, but not private ones");
  return say("Something PM doesn't know");
}

/** Who a line is about. */
export function whoText(line: CalendarShared): string {
  switch (line.whom) {
    case "everyone":
      return say("Everyone on the internet");
    case "domain":
      return say("Everyone at {domain}", { domain: line.who });
    default:
      return line.who;
  }
}

/** What happens if the person says yes, whole: who, which calendar, and what they get to see. */
export function shareText(who: string, calendar: string, access: CalendarAccess): string {
  switch (access) {
    case "busy":
      return say(
        "{who} will see when you're busy in {calendar}, but not what the events are, and Google emails them about it.",
        { who, calendar },
      );
    case "see":
      return say(
        "{who} will see every event in {calendar}, past ones too, with its details. Events marked private only show as busy. Google emails them about it.",
        { who, calendar },
      );
    case "change":
      return say(
        "{who} will see every event in {calendar}, past ones and private ones too, and can add, change and delete events there. Google emails them about it.",
        { who, calendar },
      );
  }
}
