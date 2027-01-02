// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Keeping in touch (#1689), the parts that need no screen: how often in words, and the line that says
// when you last were. When it is time is the backend's to say (`people::in_touch`); nothing here works
// out a day.

import { formatDateOnly } from "./format";
import { agoText } from "./personRecord";
import type { InTouch, TouchEvery } from "./types";
import { say, sayAs, sayCount } from "../kit/lib/words";

export type TouchUnit = "D" | "W" | "M" | "Y";

/** The choices a menu lists; anything else is "Something else…". */
export const TOUCH_CHOICES: readonly TouchEvery[] = [
  "P1W",
  "P2W",
  "P1M",
  "P6W",
  "P3M",
  "P6M",
  "P1Y",
];

/** How long "Later" can wait. */
export const LATER_CHOICES: readonly TouchEvery[] = ["P1W", "P2W", "P1M"];

/** The most of one unit, as the backend holds it. */
export const TOUCH_MOST = 365;

export const TOUCH_UNITS: readonly { unit: TouchUnit; label: string }[] = [
  { unit: "D", label: say("days") },
  { unit: "W", label: say("weeks") },
  { unit: "M", label: say("months") },
  { unit: "Y", label: say("years") },
];

/** A period's number and unit, or null for one this build can't read. */
export function touchParts(every: TouchEvery): { n: number; unit: TouchUnit } | null {
  const m = /^P(\d{1,3})([DWMY])$/.exec(every);
  return m && Number(m[1]) > 0 ? { n: Number(m[1]), unit: m[2] as TouchUnit } : null;
}

/** The period of a typed number, or null when it is no whole number from 1 to {@link TOUCH_MOST}. */
export function touchEvery(typed: string, unit: TouchUnit): TouchEvery | null {
  const n = /^\d{1,3}$/.test(typed.trim()) ? Number(typed) : 0;
  return n >= 1 && n <= TOUCH_MOST ? `P${n}${unit}` : null;
}

/** "every week", "every 6 weeks". */
export function everyWords(every: TouchEvery): string {
  const p = touchParts(every);
  if (!p) return every;
  if (p.unit === "D") return sayCount(p.n, "every day", "every {n} days");
  if (p.unit === "W") return sayCount(p.n, "every week", "every {n} weeks");
  if (p.unit === "M") return sayCount(p.n, "every month", "every {n} months");
  return sayCount(p.n, "every year", "every {n} years");
}

/** "in a week", "in 2 weeks": how long "Later" waits. */
export function laterWords(wait: TouchEvery): string {
  const p = touchParts(wait);
  if (!p) return wait;
  return p.unit === "M"
    ? sayCount(p.n, "In a month", "In {n} months")
    : sayCount(p.n, "In a week", "In {n} weeks");
}

/** A `YYYY-MM-DD` as a day of this computer's calendar. */
function localDay(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** "Last in touch 12-11 (7 weeks ago)", or that nothing is logged. */
export function lastTouchLine(touch: Pick<InTouch, "last" | "mail">, today: Date): string {
  if (!touch.last) return say("Nothing logged yet");
  const day = localDay(touch.last);
  const date = formatDateOnly(touch.last);
  const ago = day && agoText(day, today);
  if (touch.mail && ago) return say("Last in touch by mail {date} ({ago})", { date, ago });
  return ago
    ? say("Last in touch {date} ({ago})", { date, ago })
    : say("Last in touch {date}", { date });
}

/** When it is time again, for the record: "Next by 24-12-2026", or that it is time. */
export function nextTouchLine(touch: Pick<InTouch, "due">, today: Date): string {
  const day = localDay(touch.due);
  const date = formatDateOnly(touch.due);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return day && day <= start
    ? sayAs("somebody to be in touch with", "It was time on {date}", { date })
    : sayAs("somebody to be in touch with", "Next by {date}", { date });
}
