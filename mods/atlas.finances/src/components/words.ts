// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The few words more than one part of the page writes.

import { formatDateOnly, monthAndYear } from "../../../../src/kit/lib/format";
import { daysBetween } from "../money/recur";
import type { Day, Unit } from "../money/types";
import { say, sayCount } from "../../../../src/kit/lib/words";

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
export function rhythmText({ every, unit }: Rhythm): string {
  if (unit === "week") return sayCount(every, "Every week", "Every {n} weeks");
  if (unit === "month") return sayCount(every, "Every month", "Every {n} months");
  return sayCount(every, "Every year", "Every {n} years");
}

export const rhythmKey = ({ every, unit }: Rhythm): string => `${every}-${unit}`;

/** "today", "tomorrow", "in 12 days". */
export function awayText(day: Day, today: Day): string {
  const days = daysBetween(today, day);
  return days === 0 ? say("today") : days === 1 ? say("tomorrow") : say("in {days} days", { days });
}

/** "14-02, in 12 days". */
export const dayText = (day: Day, today: Day): string =>
  say("{name}, {text}", { name: formatDateOnly(day), text: awayText(day, today) });

/** "1 payment", "1,204 payments". */

/** "November 2026", from "2026-11". */
export const monthText = (month: string): string => monthAndYear(new Date(`${month}-01T00:00`));
