// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which section a group stands in, and in what order.

import { describe, expect, it } from "vitest";
import { arrange } from "./arrange";
import { HOUR, type SourceId, type Story, type StoryGroup, type TopicId } from "./types";

const NOW = Date.UTC(2026, 11, 24, 12);

const story = (source: SourceId, title: string, hoursAgo: number): Story => ({
  id: `${source}|${title}`,
  source,
  title,
  url: `https://example.org/${title}`,
  excerpt: "",
  shortened: false,
  author: "",
  time: NOW - hoursAgo * HOUR,
  timeKind: "published",
});

const alone = (source: SourceId, title: string, hoursAgo: number): StoryGroup => ({
  lead: story(source, title, hoursAgo),
  others: [],
});

const drawn = (groups: readonly StoryGroup[], topic: TopicId | "all") =>
  arrange(groups, topic).map((s) => [s.topic, s.groups.map((g) => g.lead.title)]);

describe("arrange", () => {
  it("draws the topics in the catalogue's order, without the empty ones", () => {
    const groups = [alone("arxiv-ai", "ai", 1), alone("pib", "india", 2), alone("eff", "tech", 3)];
    groups.push(alone("global-voices", "world", 4));
    expect(drawn(groups, "all")).toEqual([
      ["world", ["world"]],
      ["india", ["india"]],
      ["tech", ["tech"]],
      ["ai", ["ai"]],
    ]);
    expect(drawn(groups, "uk")).toEqual([]);
    expect(drawn([], "all")).toEqual([]);
  });

  it("shows a group once under all, and under each topic a member of it belongs to", () => {
    const both: StoryGroup = { lead: story("eff", "both", 1), others: [story("gov-uk", "b", 2)] };
    expect(drawn([both], "all")).toEqual([["tech", ["both"]]]);
    expect(drawn([both], "tech")).toEqual([["tech", ["both"]]]);
    expect(drawn([both], "uk")).toEqual([["uk", ["both"]]]);
    expect(drawn([both], "world")).toEqual([]);
  });

  it("lets the sources take turns, so a long list can't bury one newsletter", () => {
    const papers = Array.from({ length: 25 }, (_, i) => alone("arxiv-ai", `paper ${i}`, 1));
    const groups = [...papers, alone("tldr-ai", "issue", 5), alone("tldr-ai", "last issue", 29)];
    const [[, titles]] = drawn(groups, "ai");
    expect(titles.slice(0, 5)).toEqual(["paper 0", "issue", "paper 1", "last issue", "paper 2"]);
    expect(titles).toHaveLength(27);
    expect(new Set(titles).size).toBe(27);
  });

  it("starts with the source whose newest story is the newest", () => {
    const groups = [alone("tldr-tech", "issue", 1), alone("eff", "e1", 2), alone("eff", "e2", 3)];
    expect(drawn(groups, "tech")).toEqual([["tech", ["issue", "e1", "e2"]]]);
  });
});
