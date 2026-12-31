// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The few sentences and list words more than one screen writes.

import { SOURCES } from "../news/sources";
import type { Span } from "../news/types";
import { say, sayEither, sayList } from "../../../../src/kit/lib/words";

/** What the header switches between. */
export type View = Span | "saved" | "sources";

export const VIEWS: readonly { value: View; label: string }[] = [
  { value: "day", label: say("Today") },
  { value: "week", label: say("This week") },
  { value: "saved", label: say("Saved") },
  { value: "sources", label: say("Sources") },
];

/** "a, b and c" (or "a, b or c"). */
export function listOf(items: readonly string[], last: "and" | "or" = "and"): string {
  return last === "or" ? sayEither(items) : sayList(items);
}

/** "1 story", "2 stories". */

/** What a view covers, as the end of a sentence. */
export const LAST: Readonly<Record<Span, string>> = {
  day: say("in the last 24 hours"),
  week: say("in the last 7 days"),
};

const BRIEFED = SOURCES.filter((s) => s.briefings).map((s) => s.name);

/** The sources a briefing may be written from, in a sentence that ends "... and arXiv". */
export const BRIEFING_SOURCES = listOf(BRIEFED);
export const ANY_BRIEFING_SOURCE = listOf(BRIEFED, "or");

/** Who writes a briefing and from what, wherever briefings are turned on. */
export const ABOUT_BRIEFINGS = say(
  "Written by your Background model (Settings > AI & Models), from {briefingsources} only.",
  { briefingsources: BRIEFING_SOURCES },
);

/** The stored choices can't be used: another version wrote them, or PM wouldn't hand them over. */
export const SETTINGS_LOCKED = say(
  "News couldn't read your choices, so it has left them as they are. They can't be changed here for now. Open this tab again, or update News, to try again.",
);
