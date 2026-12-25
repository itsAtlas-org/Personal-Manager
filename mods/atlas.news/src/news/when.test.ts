// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a line says about its time, at the edges of each wording and on both sides of Greenwich.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY, HOUR, MINUTE, type SourceId, type Story } from "./types";
import { checkedText, whenText } from "./when";

const NOW = Date.UTC(2026, 11, 24, 12);

// The date format asks the clock which year it is; Node reads TZ again whenever it is set.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubEnv("TZ", "Europe/London");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const story = (
  time: number,
  timeKind: Story["timeKind"] = "published",
  source: SourceId = "eff",
): Story => ({
  id: `${source}|https://example.org/a`,
  source,
  title: "A",
  url: "https://example.org/a",
  excerpt: "",
  shortened: false,
  author: "",
  time,
  timeKind,
});

describe("whenText", () => {
  it.each([
    [0, "just now"],
    [MINUTE - 1, "just now"],
    [MINUTE, "1 min ago"],
    [HOUR - 1, "59 min ago"],
    [HOUR, "1 h ago"],
    [DAY - 1, "23 h ago"],
    [DAY, "23-12"],
    [358 * DAY, "31-12-2025"],
  ])("%i ms ago reads %s", (ago, text) => {
    expect(whenText(story(NOW - ago), NOW)).toBe(text);
  });

  it("is not fooled by a clock that ran ahead", () => {
    expect(whenText(story(NOW + 20_000), NOW)).toBe("just now");
    expect(whenText(story(NOW + 3 * DAY), NOW)).toBe("27-12");
  });

  it("says when a time is not the day the story came out", () => {
    expect(whenText(story(NOW - 3 * HOUR, "updated"), NOW)).toBe("Updated 3 h ago");
    expect(whenText(story(NOW - 3 * HOUR, "seen"), NOW)).toBe("First seen 3 h ago");
    expect(whenText(story(NOW - 2 * DAY, "seen"), NOW)).toBe("First seen 22-12");
    // This page's own note is a moment, whatever the feed's times are.
    expect(whenText(story(NOW - 3 * HOUR, "seen", "tldr-ai"), NOW)).toBe("First seen 3 h ago");
  });

  it.each(["America/Los_Angeles", "Europe/London", "Pacific/Auckland"])(
    "gives a day the same date in %s",
    (zone) => {
      vi.stubEnv("TZ", zone);
      expect(whenText(story(Date.UTC(2026, 11, 22), "published", "tldr-tech"), NOW)).toBe("22-12");
    },
  );

  it("calls it Today only on the reader's own today", () => {
    const issue = story(Date.UTC(2026, 11, 24), "published", "tldr-tech");
    expect(whenText(issue, NOW)).toBe("Today");
    // Half past midnight in Greenwich is still the 23rd in New York, and the 25th comes early in Auckland.
    vi.stubEnv("TZ", "America/New_York");
    expect(whenText(issue, Date.UTC(2026, 11, 24, 0, 30))).toBe("24-12");
    expect(whenText(issue, NOW)).toBe("Today");
    vi.stubEnv("TZ", "Pacific/Auckland");
    expect(whenText(issue, NOW)).toBe("24-12");
  });

  it("has words for a saved story whose source has left the catalogue", () => {
    const gone = story(NOW - 3 * HOUR, "published", "gone-away" as SourceId);
    expect(whenText(gone, NOW)).toBe("3 h ago");
  });
});

describe("checkedText", () => {
  it("says when, or that it hasn't been", () => {
    expect(checkedText(null, NOW)).toBe("Not checked yet");
    expect(checkedText(NOW, NOW)).toBe("Checked just now");
    expect(checkedText(NOW - 5 * MINUTE, NOW)).toBe("Checked 5 min ago");
    expect(checkedText(NOW - 2 * DAY, NOW)).toBe("Checked 22-12");
  });
});
