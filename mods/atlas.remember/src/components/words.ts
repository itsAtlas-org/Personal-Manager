// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The few words more than one part of the page writes.

import { dateToIso, isoToDate, todayIso } from "../../../../src/kit/lib/dateField";
import { dayInWords, formatClock, formatEventWhen } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { daysBetween } from "../recall/dates";
import type { Day, Deck } from "../recall/types";

/** "today", "tomorrow", "in 12 days", or a day further on by its name. */
export function awayText(day: Day, now: number): string {
  const days = daysBetween(todayIso(new Date(now)), day);
  if (days <= 0) return say("today");
  if (days === 1) return say("tomorrow");
  return sayCount(days, "in {n} day", "in {n} days");
}

/** When a question comes next: "now", "today at 18:30", "tomorrow", "in 12 days". */
export function nextText(due: number, now: number): string {
  if (due <= now) return say("now");
  const at = new Date(due);
  if (at.toDateString() === new Date(now).toDateString()) {
    return say("today at {time}", { time: formatClock(at) });
  }
  return awayText(dateToIso(at), now);
}

export const dayText = (day: Day): string => {
  const date = isoToDate(day);
  return date === null ? day : dayInWords(date);
};

/** An answer of several lines, where there is room for one. */
export const inOneLine = (text: string): string =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .join(" · ");

export const whenText = ({ when }: Deck): string =>
  when === null ? "" : formatEventWhen(when.start, when.allDay);
