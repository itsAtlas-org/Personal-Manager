// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What one source's kept stories become after a reading, and which of them a view covers. A feed
// lists only its latest stories, so the page keeps its own week of them. Pure: the store reads and
// writes (news/stored.ts), this only decides.

import { isSourceId, sourceOf } from "./sources";
import { DAY, HOUR, type FeedStory, type Span, type Story } from "./types";

/** A day more than the longest view, so "This week" never misses its first hours. */
export const KEEP_DAYS = 8;
/** The most stories kept for one source. */
export const KEEP_MOST = 200;

/**
 * One source's kept stories after its feed was read. `got` is the whole of that reading: a story that
 * is not in it has left the feed. So when the publisher answers "nothing new", hand back the kept
 * stories that have no date of their own as `got`, not an empty list (news/fetchFeed.ts does).
 */
export function mergeStories(
  have: readonly Story[],
  got: readonly FeedStory[],
  now: number,
): Story[] {
  const before = new Map(have.map((s) => [s.id, s]));
  const oldest = now - KEEP_DAYS * DAY;
  const listed = new Set<string>();
  // Stories the feed lists without a time. The time this page first saw them is written down nowhere
  // else, so they stay for as long as they are listed, whatever their age and however many there are:
  // one that was dropped would be back as new at the next reading.
  const undated = new Set<string>();
  const kept: Story[] = [];
  let firstSeen = 0;

  for (const { at, atKind, ...story } of got.slice(0, KEEP_MOST)) {
    if (listed.has(story.id)) continue;
    listed.add(story.id);
    const old = before.get(story.id);
    if (old && story.excerpt === "") {
      story.excerpt = old.excerpt;
      story.shortened = old.shortened;
    }
    // A time that hasn't come yet can't be when the story came out. It would hold the top of the
    // page until then, so it counts as no time. That goes for "now" itself: news/feeds.ts brings a
    // time ahead of the clock back to now, and does so again at every reading.
    if (at !== null && at < now) {
      if (at >= oldest) kept.push({ ...story, time: at, timeKind: atKind });
      continue;
    }
    undated.add(story.id);
    if (old) {
      // `min`: a time taken while the computer's clock ran ahead comes back to now.
      kept.push({ ...story, time: Math.min(old.time, now), timeKind: old.timeKind });
    } else {
      // Each a millisecond older than the one before, so the feed's own order outlives any sort.
      kept.push({ ...story, time: now - firstSeen, timeKind: "seen" });
      firstSeen += 1;
    }
  }

  for (const old of have) {
    const time = Math.min(old.time, now);
    if (!listed.has(old.id) && time >= oldest) kept.push({ ...old, time });
  }

  let room = KEEP_MOST - undated.size;
  return kept.sort((a, b) => b.time - a.time).filter((s) => undated.has(s.id) || room-- > 0);
}

/** The story's time is a day its feed named, stamped at some midnight, and not a moment. A time this
 *  page noted itself is always a moment. A saved story's source may have left the catalogue, so its
 *  id is checked before it is looked up. */
export function hasDayOnly(story: Story): boolean {
  return story.timeKind !== "seen" && isSourceId(story.source) && sourceOf(story.source).dateOnly;
}

/** The stories a view covers, in the order they came. */
export function withinSpan(stories: readonly Story[], span: Span, now: number): Story[] {
  if (span === "week") return stories.filter((s) => s.time > now - 7 * DAY);
  // A story with only a day is stamped at a midnight, though it came out some hours later. By the
  // 24 hour rule this morning's issue would be gone at midnight, half a day after it was sent. So it
  // counts on its own UTC day and through the next morning, 36 hours from its stamp at most.
  const yesterday = Math.floor(now / DAY) - 1;
  return stories.filter((s) =>
    hasDayOnly(s)
      ? Math.floor(s.time / DAY) >= yesterday && s.time > now - 36 * HOUR
      : s.time > now - DAY,
  );
}
