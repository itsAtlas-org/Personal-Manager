// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which outlets' articles are shown as one. Most of these are pairs that must stay apart: two events
// under one headline would hide one of them.

import { describe, expect, it } from "vitest";
import { groupStories } from "./groups";
import { DAY, HOUR, type SourceId, type Story } from "./types";

const NOW = Date.UTC(2026, 11, 24, 12);

let made = 0;
const story = (source: SourceId, title: string, time = NOW): Story => ({
  id: `${source}|${(made += 1)}`,
  source,
  title,
  url: `https://example.org/${made}`,
  excerpt: "",
  author: "",
  time,
  timeKind: "published",
});

/** The groups as their titles, the lead first. */
const grouped = (...stories: Story[]) =>
  groupStories(stories).map((g) => [g.lead, ...g.others].map((s) => s.title));

/** Whether two titles from two outlets, an hour apart, become one group. */
const alike = (a: string, b: string) =>
  groupStories([story("global-voices", a), story("eff", b, NOW - HOUR)]).length === 1;

describe("groupStories", () => {
  it("puts two outlets' articles about one thing together, the newest leading", () => {
    const old = story("gov-uk", "Flood warnings for the Severn valley", NOW - 5 * HOUR);
    const other = story("eff", "Court rules on phone searches", NOW - 2 * HOUR);
    const fresh = story("global-voices", "Severn valley flood warnings issued", NOW - HOUR);
    expect(groupStories([old, other, fresh])).toEqual([
      { lead: fresh, others: [old] },
      { lead: other, others: [] },
    ]);
  });

  // Three words each, so every one of them has to match.
  it.each([
    ["case", "Harbour Strike ENDS", "harbour strike ends"],
    ["accents", "Café owner strike", "Cafe owner strike"],
    ["punctuation", "Harbour: strike, ends!", "Harbour strike ends"],
    ["small words", "The harbour strike ends", "Harbour strike ends for now"],
    ["a plural", "Harbour strikes end", "Harbour strike ends"],
    ["a plural in -ies", "Library budget fight", "Libraries budget fight"],
    ["a plural in -es", "Tax protest grows", "Taxes protest grows"],
    ["whose it is", "Lagos\u2019s harbour strike", "Lagos harbour strike"],
    ["an apostrophe in a name", "O\u2019Neill harbour strike", "ONeill harbour strike"],
  ])("sees past %s", (_, a, b) => {
    expect(alike(a, b)).toBe(true);
  });

  it("works for titles in other scripts", () => {
    expect(alike("Наводнение закрыло порт Одессы", "Порт Одессы закрыло наводнение")).toBe(true);
    expect(alike("दिल्ली मेट्रो नई लाइन शुरू", "नई लाइन दिल्ली मेट्रो शुरू")).toBe(true);
    // The same consonants with other vowel signs are other words.
    expect(alike("दिल्ली मेला किताब शुरू", "दल्ला मूल कातिब शोर")).toBe(false);
  });

  it("asks for three shared words and half of all the words", () => {
    expect(alike("Harbour strike", "Harbour strike")).toBe(false);
    expect(alike("Harbour strike ends", "Harbour strike ends")).toBe(true);
    // Three of seven.
    expect(
      alike("Harbour strike ends quietly tonight", "Harbour strike ends after union vote"),
    ).toBe(false);
  });

  it("does not count the words every press office uses", () => {
    expect(
      alike(
        "Prime Minister meets the President of Norway",
        "Prime Minister meets the President of Kenya",
      ),
    ).toBe(false);
    expect(
      alike(
        "Ministers visit: press releases and statements, Oslo",
        "Ministers visit: press releases and statements, Lima",
      ),
    ).toBe(false);
  });

  it("keeps apart titles whose numbers disagree", () => {
    expect(alike("Ferry fire kills 3 near harbour", "Ferry fire kills 40 near harbour")).toBe(
      false,
    );
    expect(alike("Ferry fire kills 1,200 near harbour", "Ferry fire near harbour kills 1200")).toBe(
      true,
    );
    expect(alike("Ferry fire kills 3 near harbour", "Ferry fire near harbour kills three")).toBe(
      true,
    );
    // One number in common is agreement; the year alone is no shared word.
    expect(alike("Harbour budget vote 2026: 12 against", "Harbour budget vote 2026")).toBe(true);
    expect(alike("Harbour vote 2026", "Harbour vote 2026")).toBe(false);
  });

  it("never joins one outlet's own articles, directly or through another's", () => {
    const title = "Harbour strike ends";
    expect(grouped(story("eff", title), story("eff", title))).toHaveLength(2);
    const groups = groupStories([
      story("eff", title, NOW),
      story("gov-uk", title, NOW - HOUR),
      story("gov-uk", title, NOW - 2 * HOUR),
    ]);
    expect(groups.map((g) => g.others.length)).toEqual([1, 0]);
  });

  it("leaves newsletters and papers alone", () => {
    const title = "Harbour strike ends";
    const all = (["eff", "tldr-tech", "tldr-ai", "arxiv-ai"] as const).map((s) => story(s, title));
    expect(groupStories(all)).toHaveLength(4);
  });

  it("joins articles up to 3 days apart", () => {
    const title = "Harbour strike ends";
    const lead = story("eff", title);
    expect(groupStories([lead, story("pib", title, NOW - 3 * DAY)])).toHaveLength(1);
    expect(groupStories([lead, story("pib", title, NOW - 3 * DAY - 1)])).toHaveLength(2);
  });

  it("matches every member with the lead, not with another member", () => {
    const a = "amber birch cedar dogwood";
    const b = "birch cedar dogwood elder";
    const c = "cedar dogwood elder fir";
    expect(alike(a, b) && alike(b, c) && !alike(a, c)).toBe(true);
    expect(
      grouped(story("eff", a), story("gov-uk", b, NOW - HOUR), story("pib", c, NOW - 2 * HOUR)),
    ).toEqual([[a, b], [c]]);
  });

  it("joins the closest of two leads, whichever of them is newer", () => {
    // The two leads share three words of six, and stay apart only because their numbers disagree.
    const near = "amber birch cedar dogwood 2";
    const far = "amber birch cedar hazel larch 1";
    const late = story("pib", "amber birch cedar dogwood", NOW - 2 * HOUR);
    for (const [newer, older] of [
      [far, near],
      [near, far],
    ]) {
      const leads = [story("eff", newer), story("global-voices", older, NOW - HOUR)];
      const joined = groupStories([...leads, late]).find((g) => g.others.includes(late));
      expect(joined?.lead.title).toBe(near);
    }
  });

  it("loses no story and gives the same groups each time, for a full week of every source", () => {
    const words = "harbour strike flood court budget metro school energy rail forest".split(" ");
    const sources: SourceId[] = ["global-voices", "gov-uk", "pib", "eff", "tldr-tech", "tldr-ai"];
    const week = Array.from({ length: 1400 }, (_, i) =>
      story(
        sources[i % sources.length],
        `${words[i % 10]} ${words[(i * 3 + 1) % 10]} ${words[(i * 7 + 2) % 10]} place${i % 97}`,
        NOW - ((i * 7919) % ((7 * DAY) / 1000)) * 1000,
      ),
    );
    const groups = groupStories(week);
    const ids = groups.flatMap((g) => [g.lead, ...g.others]).map((s) => s.id);
    expect(new Set(ids).size).toBe(1400);
    expect(ids).toHaveLength(1400);
    expect(groups.some((g) => g.others.length > 0)).toBe(true);
    const times = groups.map((g) => g.lead.time);
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(groupStories(week)).toEqual(groups);
  });
});
