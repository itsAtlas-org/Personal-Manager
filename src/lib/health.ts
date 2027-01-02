// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Settings says about health data and where it came from.

import { say, sayCount, sayList } from "../kit/lib/words";
import { formatDateOnly, formatNumber, formatWhen } from "./format";
import { inEnglish } from "./said";
import type { HealthAccount, HealthFile, HealthHeld, HealthSource } from "./types";

/** Whether a read failed because the person's Google project hasn't the API on (`Trouble::ApiOff`). */
export const healthApiOff = (error: string | null | undefined) =>
  /Google Health API isn.t turned on/i.test(inEnglish(error ?? ""));

/** One account's state on its row. */
export function healthState(a: HealthAccount): string {
  if (a.needs_reconnect) return say("PM is signed out. What is already here is kept.");
  if (a.reading && !a.whole)
    return a.back_to
      ? say("Copying your health data, back to {day} so far", { day: formatDateOnly(a.back_to) })
      : say("Copying your health data…");
  if (a.error) return a.error;
  return a.last_synced_at
    ? say("Last read {lastSyncedAt}", { lastSyncedAt: formatWhen(a.last_synced_at) })
    : say("Not read yet");
}

/** The kinds of data the person left out on Google's page, or null for none. */
export function missingParts(a: Pick<HealthAccount, "parts">): string | null {
  const { activity, sleep, body } = a.parts;
  const names = [
    !activity && say("activity"),
    !sleep && say("sleep"),
    !body && say("body measurements"),
  ].filter((n): n is string => n !== false);
  return names.length > 0 ? sayList(names) : null;
}

/** "412 days, 38 workouts and 390 nights, from 05-01-2025 to today's date". */
export function healthParts(h: Omit<HealthHeld, "read_at">): string {
  const some = (n: number, one: string) => (n > 0 ? [one] : []);
  const parts = [
    ...some(h.days, sayCount(h.days, "{n} day", "{n} days", { n: formatNumber(h.days) })),
    ...some(
      h.workouts,
      sayCount(h.workouts, "{n} workout", "{n} workouts", { n: formatNumber(h.workouts) }),
    ),
    ...some(h.sleeps, sayCount(h.sleeps, "{n} sleep", "{n} sleeps", { n: formatNumber(h.sleeps) })),
    ...some(h.moods, sayCount(h.moods, "{n} mood", "{n} moods", { n: formatNumber(h.moods) })),
  ];
  if (parts.length === 0 || h.first === null || h.last === null)
    return say("There is no health data in it yet.");
  return say("{parts}, from {first} to {last}", {
    parts: sayList(parts),
    first: formatDateOnly(h.first),
    last: formatDateOnly(h.last),
  });
}

/** Whose data it is, as the person knows it. */
export const sourceName = (kind: HealthSource): string =>
  ({
    google: "Google Health",
    health_connect: "Health Connect",
    strava: "Strava",
    daylio: "Daylio",
    whoop: "Whoop",
    google_export: say("Google Fit and Fitbit"),
    pm: "PM",
  })[kind];

/** What keeping a file would change, before the person says yes. */
export function newInFile(f: HealthFile): string {
  if (f.kind === "daylio") return newMoods(f.taken);
  const records = f.taken.new + f.taken.changed;
  const some = (n: number, one: string) => (n > 0 ? [one] : []);
  const parts = [
    ...some(
      records,
      sayCount(records, "{n} workout or sleep", "{n} workouts and sleeps", {
        n: formatNumber(records),
      }),
    ),
    ...some(
      f.taken.days,
      sayCount(f.taken.days, "{n} day", "{n} days", { n: formatNumber(f.taken.days) }),
    ),
  ];
  return parts.length === 0
    ? say("PM has all of it already.")
    : say("New to PM: {parts}.", { parts: sayList(parts) });
}

/** An export of moods is everything the app has, so an entry can also have been changed or deleted there. */
function newMoods({ new: added, changed, gone }: HealthFile["taken"]): string {
  const lines = [
    added > 0 &&
      sayCount(added, "New to PM: {n} mood.", "New to PM: {n} moods.", { n: formatNumber(added) }),
    changed > 0 &&
      sayCount(changed, "{n} was changed since.", "{n} were changed since.", {
        n: formatNumber(changed),
      }),
    gone > 0 &&
      sayCount(
        gone,
        "{n} isn’t in Daylio any more, so PM takes it out too.",
        "{n} aren’t in Daylio any more, so PM takes them out too.",
        { n: formatNumber(gone) },
      ),
  ].filter((line): line is string => line !== false);
  return lines.length === 0 ? say("PM has all of it already.") : lines.join(" ");
}

/** Whether keeping a file would change nothing. */
export const hasAll = ({ taken }: Pick<HealthFile, "taken">): boolean =>
  taken.new + taken.changed + taken.gone + taken.days === 0;
