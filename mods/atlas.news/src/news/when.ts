// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Times as the page says them: how long ago for the last day, a date before that. Dates are PM's own
// (src/kit/lib/format.ts), which leaves this year's year out.

import { formatDateLocal, formatDateOnly, pad2 } from "../../../../src/kit/lib/format";
import { hasDayOnly } from "./library";
import { DAY, HOUR, MINUTE, type Story } from "./types";

function agoText(time: number, now: number): string {
  const ago = now - time;
  // A little ahead is two clocks that disagree. Far ahead is a clock that was wrong: show the date.
  if (Math.abs(ago) < MINUTE) return "just now";
  if (ago > 0 && ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago > 0 && ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  return formatDateLocal(new Date(time));
}

/** The day a feed named, read in UTC: its midnight is still the evening before west of Greenwich. */
function dayText(time: number, now: number): string {
  const day = new Date(time).toISOString();
  const here = new Date(now);
  const today = `${here.getFullYear()}-${pad2(here.getMonth() + 1)}-${pad2(here.getDate())}`;
  return day.startsWith(today) ? "Today" : formatDateOnly(day);
}

/** What a story's line says about its time. */
export function whenText(story: Story, now: number): string {
  const text = hasDayOnly(story) ? dayText(story.time, now) : agoText(story.time, now);
  if (story.timeKind === "published") return text;
  return `${story.timeKind === "updated" ? "Updated" : "First seen"} ${text.toLowerCase()}`;
}

/** When a source's feed was last read. */
export function checkedText(at: number | null, now: number): string {
  return at === null ? "Not checked yet" : `Checked ${agoText(at, now)}`;
}
