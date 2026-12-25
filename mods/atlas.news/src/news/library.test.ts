// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is kept of a source after each reading, and what a view covers. The case to watch is a feed
// without dates: what this page noted when it first saw a story is the only time there is.

import { describe, expect, it } from "vitest";
import { KEEP_DAYS, KEEP_MOST, mergeStories, withinSpan } from "./library";
import { DAY, HOUR, MINUTE, type FeedStory, type SourceId, type Story } from "./types";

const NOW = Date.UTC(2026, 11, 24, 12);

const words = (name: string) => ({
  id: `pib|https://pib.gov.in/${name}`,
  source: "pib" as SourceId,
  title: name,
  url: `https://pib.gov.in/${name}`,
  excerpt: "",
  shortened: false,
  author: "",
});

const listed = (name: string, at: number | null, more: Partial<FeedStory> = {}): FeedStory => ({
  ...words(name),
  at,
  atKind: "published",
  ...more,
});

const kept = (name: string, time: number, more: Partial<Story> = {}): Story => ({
  ...words(name),
  time,
  timeKind: "published",
  ...more,
});

const titles = (stories: readonly Story[]) => stories.map((s) => s.title);

describe("mergeStories", () => {
  it("sorts new stories newest first, each with its feed's own time", () => {
    const got = [
      listed("older", NOW - 2 * HOUR),
      listed("newer", NOW - HOUR, { atKind: "updated" }),
    ];
    const stories = mergeStories([], got, NOW);
    expect(stories.map((s) => [s.title, s.time, s.timeKind])).toEqual([
      ["newer", NOW - HOUR, "updated"],
      ["older", NOW - 2 * HOUR, "published"],
    ]);
    // A kept story has a time, and none of the feed's own time fields.
    expect(Object.keys(stories[0])).not.toContain("at");
    expect(Object.keys(stories[0])).not.toContain("atKind");
  });

  it("gives undated stories the time of the reading, and keeps the feed's order", () => {
    const got = ["a", "b", "c"].map((name) => listed(name, null));
    const stories = mergeStories([], got, NOW);
    expect(titles(stories)).toEqual(["a", "b", "c"]);
    expect(stories.every((s) => s.timeKind === "seen" && NOW - s.time < MINUTE)).toBe(true);
    // Whatever order they are handed on in, sorting by time gives the feed's order back.
    expect(titles([...stories].reverse().sort((x, y) => y.time - x.time))).toEqual(["a", "b", "c"]);
  });

  it("keeps the first-seen time of an undated story, with the feed's newer words", () => {
    const first = mergeStories([], [listed("a", null, { excerpt: "Old words." })], NOW);
    const again = listed("a", null, { title: "A, corrected", excerpt: "New words." });
    const [story] = mergeStories(first, [again], NOW + 5 * HOUR);
    expect(story).toMatchObject({
      title: "A, corrected",
      excerpt: "New words.",
      time: NOW,
      timeKind: "seen",
    });
  });

  it("takes the feed's time when it gives one, and keeps the excerpt when it gives none", () => {
    const have = [kept("a", NOW, { timeKind: "seen", excerpt: "The start of", shortened: true })];
    const [story] = mergeStories(have, [listed("a", NOW - 3 * HOUR)], NOW + HOUR);
    expect(story).toMatchObject({
      time: NOW - 3 * HOUR,
      timeKind: "published",
      excerpt: "The start of",
      shortened: true,
    });
  });

  it("keeps a story that left the feed until it is too old", () => {
    const have = [kept("a", NOW)];
    expect(titles(mergeStories(have, [], NOW + KEEP_DAYS * DAY))).toEqual(["a"]);
    expect(mergeStories(have, [], NOW + KEEP_DAYS * DAY + 1)).toEqual([]);
  });

  it("never brings an undated story back as new while the feed still lists it", () => {
    let stories: Story[] = [];
    for (let day = 0; day <= KEEP_DAYS + 5; day++) {
      const now = NOW + day * DAY;
      stories = mergeStories(stories, [listed(`day ${day}`, null), listed("slow", null)], now);
      expect(stories.find((s) => s.title === "slow")?.time).toBe(NOW - 1);
      // It is kept only to be known again: after a week no view shows it.
      expect(titles(withinSpan(stories, "week", now)).includes("slow")).toBe(day < 7);
    }
    // Once the feed drops it, it goes like any other old story.
    const later = NOW + (KEEP_DAYS + 6) * DAY;
    expect(titles(mergeStories(stories, [], later))).not.toContain("slow");
  });

  it("keeps no story whose own time is too old, one it already had included", () => {
    const old = NOW - KEEP_DAYS * DAY - 1;
    const have = [kept("had", NOW - HOUR, { timeKind: "seen" })];
    expect(mergeStories(have, [listed("had", old), listed("new", old)], NOW)).toEqual([]);
  });

  it("keeps the newest 200, and never drops a listed undated story to make room", () => {
    const have = [
      kept("undated", NOW - 7 * DAY, { timeKind: "seen" }),
      ...Array.from({ length: KEEP_MOST + 20 }, (_, i) => kept(`s${i}`, NOW - i * MINUTE)),
    ];
    const stories = mergeStories(have, [listed("undated", null)], NOW);
    expect(stories).toHaveLength(KEEP_MOST);
    expect(stories[0].title).toBe("s0");
    expect(stories[KEEP_MOST - 2].title).toBe(`s${KEEP_MOST - 2}`);
    expect(stories[KEEP_MOST - 1]).toMatchObject({ title: "undated", time: NOW - 7 * DAY });
  });

  it("does not let a time that hasn't come yet hold the top of the page", () => {
    const ahead = NOW + 5 * DAY;
    let stories: Story[] = [];
    // As the feed gives it, and as feeds.ts hands it on: never later than the reading.
    for (const now of [NOW, NOW + HOUR, NOW + 2 * HOUR]) {
      stories = mergeStories(stories, [listed("raw", ahead), listed("held", now)], now);
      expect(stories.map((s) => [s.title, s.time, s.timeKind])).toEqual([
        ["raw", NOW, "seen"],
        ["held", NOW - 1, "seen"],
      ]);
    }
    // Once the time has come, it is the story's own.
    const [come] = mergeStories(stories, [listed("raw", ahead)], ahead + HOUR);
    expect(come).toMatchObject({ time: ahead, timeKind: "published" });
    // Kept while this computer's clock ran a day ahead, then put right.
    const [back] = mergeStories([kept("b", NOW + DAY, { timeKind: "seen" })], [], NOW);
    expect(back.time).toBe(NOW);
  });

  it("takes a story the feed lists twice once", () => {
    const got = [listed("a", NOW - HOUR), listed("a", NOW - 2 * HOUR)];
    expect(mergeStories([], got, NOW).map((s) => s.time)).toEqual([NOW - HOUR]);
  });
});

describe("withinSpan", () => {
  const at = (source: SourceId, time: number, timeKind: Story["timeKind"] = "published") =>
    kept("x", time, { source, timeKind });
  const covers = (story: Story, span: "day" | "week", now: number) =>
    withinSpan([story], span, now).length === 1;

  it("covers the last 24 hours, and the last 7 days", () => {
    expect(covers(at("eff", NOW - DAY + 1), "day", NOW)).toBe(true);
    expect(covers(at("eff", NOW - DAY), "day", NOW)).toBe(false);
    expect(covers(at("eff", NOW - 7 * DAY + 1), "week", NOW)).toBe(true);
    expect(covers(at("eff", NOW - 7 * DAY), "week", NOW)).toBe(false);
  });

  it("counts a story with only a day through the next morning", () => {
    const issue = at("tldr-tech", Date.UTC(2026, 11, 23));
    expect(covers(issue, "day", Date.UTC(2026, 11, 23, 23, 59))).toBe(true);
    expect(covers(issue, "day", Date.UTC(2026, 11, 24, 11, 59))).toBe(true);
    expect(covers(issue, "day", Date.UTC(2026, 11, 24, 12))).toBe(false);
    // A midnight that falls late in the day before in UTC: 35 hours ago, but two dates back.
    const evening = at("arxiv-ai", Date.UTC(2026, 11, 22, 18, 30));
    expect(covers(evening, "day", Date.UTC(2026, 11, 23, 23))).toBe(true);
    expect(covers(evening, "day", Date.UTC(2026, 11, 24, 5, 30))).toBe(false);
  });

  it("goes by the moment when this page noted the time itself", () => {
    const seen = at("tldr-tech", NOW - 25 * HOUR, "seen");
    expect(covers(seen, "day", NOW)).toBe(false);
  });
});
