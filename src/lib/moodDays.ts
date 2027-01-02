// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The days of the calendar in the colour of how they felt (#1729): off until somebody ticks it in Options, and
// not offered while PM has no moods. The engine gives a day and its average and nothing else, so neither the
// mood's name nor what was written with it reaches the calendar.

import { useEffect, useMemo, useState } from "react";

import { say } from "../kit/lib/words";
import { dayKey } from "./calendar-layout";
import { formatNumber } from "./format";
import { moodDays, onHealthChanged } from "./ipc";
import { keepSame } from "./keepSame";
import { subscribeUntilCleanup } from "./subscribe";
import type { MoodDay } from "./types";
import { moodTint } from "../theme/moodTint";

const KEY = "pm.calendar.moodDays";

export function readShowMoods(): boolean {
  try {
    return localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
}

export function writeShowMoods(on: boolean): void {
  try {
    localStorage.setItem(KEY, String(on));
  } catch {
    // Best-effort; a failed write just means the choice isn't remembered.
  }
}

/** What a day of the calendar gets: its wash, and the same in words. */
export interface DayTint {
  background: string;
  words: string;
}
export type TintOf = (day: Date) => DayTint | undefined;

/** Every day with a mood, kept fresh: read when the calendar opens and when PM's health data changes. A failed
 *  read leaves the calendar as it is. */
export function useMoodDays(): MoodDay[] {
  const [days, setDays] = useState<MoodDay[]>([]);
  useEffect(() => {
    let alive = true;
    const read = () =>
      void moodDays()
        .then((now) => alive && setDays((was) => keepSame(was, now)))
        .catch(() => {});
    read();
    const stop = subscribeUntilCleanup(() => onHealthChanged(read));
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return days;
}

/** The wash of each day, or undefined when none is to be drawn. The same function while nothing changed, so
 *  the calendar's weeks aren't drawn anew. */
export function useMoodTint(days: readonly MoodDay[], on: boolean): TintOf | undefined {
  return useMemo(() => {
    if (!on || days.length === 0) return undefined;
    const known = tintsOf(days);
    return (day: Date) => known.get(dayKey(day));
  }, [days, on]);
}

function tintsOf(days: readonly MoodDay[]): Map<string, DayTint> {
  return new Map(
    days.map(({ day, average }) => [
      day,
      {
        background: moodTint(average),
        words: say("Mood {average} of 5", {
          average: formatNumber(Math.round(average * 10) / 10),
        }),
      },
    ]),
  );
}
