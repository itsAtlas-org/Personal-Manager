// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { formatDateOnly, weekdayName } from "./format";
import { say, sayAs } from "../kit/lib/words";

/** A day inside a sentence of Focus: "today", "yesterday", "on Thursday", "on 14-02". `days` is how far from
 *  today `date` (`YYYY-MM-DD`) is, in the person's zone. */
export function dayWords(days: number, date: string): string {
  if (days === 0) return say("today");
  if (days === 1) return say("tomorrow");
  if (days === -1) return say("yesterday");
  if (days > 1 && days < 7) {
    return sayAs("a weekday", "on {day}", { day: weekdayName(new Date(`${date}T12:00:00`)) });
  }
  return sayAs("a day", "on {date}", { date: formatDateOnly(date) });
}
