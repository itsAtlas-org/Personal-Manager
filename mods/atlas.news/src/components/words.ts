// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The few sentences and list words more than one screen writes.

import { SOURCES } from "../news/sources";
import type { Span } from "../news/types";

/** What the header switches between. */
export type View = Span | "saved" | "sources";

export const VIEWS: readonly { value: View; label: string }[] = [
  { value: "day", label: "Today" },
  { value: "week", label: "This week" },
  { value: "saved", label: "Saved" },
  { value: "sources", label: "Sources" },
];

/** "a, b and c" (or "a, b or c"). */
export function listOf(items: readonly string[], last: "and" | "or" = "and"): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}`;
}

/** "1 story", "2 stories". */
export const count = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/** What a view covers, as the end of a sentence. */
export const LAST: Readonly<Record<Span, string>> = {
  day: "in the last 24 hours",
  week: "in the last 7 days",
};

const BRIEFED = SOURCES.filter((s) => s.briefings).map((s) => s.name);

/** The sources a briefing may be written from, in a sentence that ends "... and arXiv". */
export const BRIEFING_SOURCES = listOf(BRIEFED);
export const ANY_BRIEFING_SOURCE = listOf(BRIEFED, "or");

/** Who writes a briefing and from what, wherever briefings are turned on. */
export const ABOUT_BRIEFINGS = `Written by your Background model (Settings > AI & Models), from ${BRIEFING_SOURCES} only.`;

/** The stored choices can't be used: another version wrote them, or PM wouldn't hand them over. */
export const SETTINGS_LOCKED =
  "News couldn't read your choices, so it has left them as they are. They can't be changed here for now. Open this tab again, or update News, to try again.";
