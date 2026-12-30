// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The few words more than one part of the page writes.

import { formatDateOnly } from "../../../../src/kit/lib/format";
import { daysBetween } from "../money/recur";
import type { Day, Unit } from "../money/types";

export interface Rhythm {
  every: number;
  unit: Unit;
}

/** How often, as the form offers it. */
export const RHYTHMS: readonly Rhythm[] = [
  { every: 1, unit: "week" },
  { every: 2, unit: "week" },
  { every: 4, unit: "week" },
  { every: 1, unit: "month" },
  { every: 2, unit: "month" },
  { every: 3, unit: "month" },
  { every: 6, unit: "month" },
  { every: 1, unit: "year" },
  { every: 2, unit: "year" },
];

/** "Every month", "Every 3 months". */
export const rhythmText = ({ every, unit }: Rhythm): string =>
  every === 1 ? `Every ${unit}` : `Every ${every} ${unit}s`;

export const rhythmKey = ({ every, unit }: Rhythm): string => `${every}-${unit}`;

/** "today", "tomorrow", "in 12 days". */
export function awayText(day: Day, today: Day): string {
  const days = daysBetween(today, day);
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

/** "14-02, in 12 days". */
export const dayText = (day: Day, today: Day): string =>
  `${formatDateOnly(day)}, ${awayText(day, today)}`;

/** "1 payment", "1,204 payments". */
export const countText = (n: number, one: string): string =>
  `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

const MONTH = new Intl.DateTimeFormat(undefined, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** "November 2026", from "2026-11". */
export const monthText = (month: string): string => MONTH.format(new Date(`${month}-01T00:00:00Z`));
