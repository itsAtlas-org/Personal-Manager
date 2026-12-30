// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The order the page shows its groups in: a section for each topic, and inside one the sources in
// turn. By time alone, 25 papers stamped at one midnight would bury the day's one newsletter.

import { TOPICS, sourceOf } from "./sources";
import type { SourceId, Story, StoryGroup, TopicId } from "./types";

export interface Section {
  topic: TopicId;
  groups: StoryGroup[];
}

const topicOf = (story: Story): TopicId => sourceOf(story.source).topic;

/** Each source's newest group, then each one's next, and so on. Newest first in, so a source's first
 *  group is its newest and the sources come in the order of theirs. A group counts as its lead's. */
export function inTurns(groups: readonly StoryGroup[]): StoryGroup[] {
  const bySource = new Map<SourceId, StoryGroup[]>();
  for (const group of groups) {
    const own = bySource.get(group.lead.source);
    if (own) own.push(group);
    else bySource.set(group.lead.source, [group]);
  }
  const out: StoryGroup[] = [];
  for (let round = 0; out.length < groups.length; round += 1) {
    for (const own of bySource.values()) if (round < own.length) out.push(own[round]);
  }
  return out;
}

/**
 * The sections to draw, in the catalogue's order, without the empty ones. `groups` comes newest first,
 * as `groupStories` gives it. For "all" a group sits once, under its lead's topic; for one topic every
 * group with a story of that topic is there, whoever leads it.
 */
export function arrange(groups: readonly StoryGroup[], topic: TopicId | "all"): Section[] {
  const holds = (group: StoryGroup, id: TopicId): boolean =>
    topicOf(group.lead) === id || (topic !== "all" && group.others.some((s) => topicOf(s) === id));
  return TOPICS.filter((t) => topic === "all" || t.id === topic)
    .map((t) => ({ topic: t.id, groups: inTurns(groups.filter((g) => holds(g, t.id))) }))
    .filter((section) => section.groups.length > 0);
}
