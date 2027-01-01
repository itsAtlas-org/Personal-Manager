// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Making, naming, colouring and sharing a Google calendar (#1724): which accounts offer it, and what it
// is called on screen. Only an account whose editing is on shows it, so one that said no sees nothing new.

import type {
  Calendar,
  CalendarAccess,
  CalendarAccount,
  CalendarOverview,
  CalendarShared,
} from "../types";
import { say } from "../../kit/lib/words";

/** What the window is for: a calendar, or without one a new calendar on that account. */
export interface Managed {
  account: CalendarAccount;
  calendar?: Calendar;
}

export const manageable = (
  account: CalendarAccount,
  editing: CalendarOverview["editing"] | undefined,
): boolean => account.provider === "google" && !!account.email && editing?.[account.id] === "on";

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
