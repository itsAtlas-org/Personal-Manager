// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The few headlines News puts on PM's Focus. PM draws them, and only takes a set in which every line
// keeps its rules (`mods/api/limits.rs`): one it would refuse is made to fit here, or left out, so that a
// single odd headline can't cost the panel the rest.

import type { FocusLine } from "../lib/pm";
import { inTurns } from "./arrange";
import { groupStories } from "./groups";
import { sourceOf } from "./sources";
import { clip } from "./text";
import { DAY, type Story } from "./types";

/** How many are shown: a look at the day, not the paper. PM would take 10. */
export const FOCUS_MOST = 6;
/** The longest text, and the longest id, that PM takes. */
export const FOCUS_CHARS = 200;

/** What a person can't see: controls, and whatever Unicode says is not drawn. The joiner and the
 *  selectors of an emoji stay. (`plain` keeps a few more, for the page's own type.) */
const HIDDEN =
  /(?!\u200d|[\ufe00-\ufe0f])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\ufff0-\ufffb]/gu;
/** What is left of an emoji without its parts. */
const GLUE = /\u200d|[\ufe00-\ufe0f]/g;
/** Marks stacked on one letter, after the fourth. */
const STACKED = /(\p{M}{4})\p{M}+/gu;

const line = (title: string): string =>
  clip(title.replace(HIDDEN, "").replace(STACKED, "$1").trim(), FOCUS_CHARS).trim();

/**
 * The latest headlines, the sources in turns as on the page: by time alone, one that publishes its whole
 * list at midnight would be all there is. From the last day, or, when that brought nothing, from what is
 * kept of the week.
 */
export function focusLines(stories: readonly Story[], now: number): FocusLine[] {
  const today = stories.filter((story) => now - story.time < DAY);
  return inTurns(groupStories(today.length > 0 ? today : stories))
    .map(({ lead }) => ({
      id: lead.id,
      text: line(lead.title),
      detail: sourceOf(lead.source).name,
      url: lead.url,
    }))
    .filter(({ id, text }) => text.replace(GLUE, "") !== "" && id.length <= FOCUS_CHARS)
    .slice(0, FOCUS_MOST);
}
