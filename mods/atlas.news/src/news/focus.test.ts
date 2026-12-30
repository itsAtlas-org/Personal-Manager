// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The headlines on PM's Focus: which ones, and that each keeps the rules PM holds a line to.

import { describe, expect, it } from "vitest";
import limitsRs from "../../../../src-tauri/src/mods/api/limits.rs?raw";
import { FOCUS_CHARS, FOCUS_MOST, focusLines } from "./focus";
import { SOURCES } from "./sources";
import { DAY, HOUR, type SourceId, type Story } from "./types";

const NOW = Date.UTC(2026, 11, 24, 12);
let n = 0;
const story = (source: SourceId, title: string, ago = HOUR, more: Partial<Story> = {}): Story => {
  const url = `https://example.org/${(n += 1)}`;
  return {
    id: `${source}|${url}`,
    source,
    title,
    url,
    excerpt: "",
    author: "",
    time: NOW - ago,
    timeKind: "published",
    ...more,
  };
};
const texts = (stories: Story[]) => focusLines(stories, NOW).map((l) => l.text);

describe("focusLines", () => {
  it("takes the sources in turns, newest first, and no more than a few", () => {
    const papers = Array.from({ length: 20 }, (_, i) => story("arxiv-ai", `Paper ${i}`, HOUR + i));
    const got = focusLines([...papers, story("gov-uk", "A new timetable", 5 * HOUR)], NOW);
    expect(got).toHaveLength(FOCUS_MOST);
    expect(got.slice(0, 3).map((l) => l.text)).toEqual(["Paper 0", "A new timetable", "Paper 1"]);
    expect(got[1]).toMatchObject({ detail: "GOV.UK", url: expect.stringMatching(/^https:/) });
  });

  it("falls back to the week when the last day brought nothing", () => {
    const old = story("eff", "From Monday", 3 * DAY);
    expect(texts([old, story("eff", "From today")])).toEqual(["From today"]);
    expect(texts([old])).toEqual(["From Monday"]);
    expect(texts([])).toEqual([]);
  });

  it("makes a headline fit what PM takes, and leaves out one that can't", () => {
    expect(
      texts([story("eff", "Ab\u200cc\u3164 d\u{e0041}\u202e \u{1f469}\u200d\u{1f4bb}")]),
    ).toEqual(["Abc d \u{1f469}\u200d\u{1f4bb}"]);
    expect(texts([story("eff", `a${"\u0301".repeat(9)}b`)])).toEqual([`a${"\u0301".repeat(4)}b`]);
    const [long] = texts([story("eff", "word ".repeat(80).trim())]);
    expect(long.length).toBeLessThanOrEqual(FOCUS_CHARS);
    expect(long.endsWith("word…")).toBe(true);
    expect(texts([story("eff", "\u3164\u200d")])).toEqual([]);
    expect(texts([story("eff", "Long id", HOUR, { id: "x".repeat(FOCUS_CHARS + 1) })])).toEqual([]);
  });

  it("stays inside PM's own limits", () => {
    const limit = (name: string) =>
      Number(new RegExp(`${name}: usize = (\\d+);`).exec(limitsRs)?.[1]);
    expect(FOCUS_MOST).toBeLessThanOrEqual(limit("FOCUS_MAX_LINES"));
    expect(FOCUS_CHARS).toBe(limit("FOCUS_TEXT_MAX_CHARS"));
    expect(FOCUS_CHARS).toBe(limit("FOCUS_ID_MAX_CHARS"));
    for (const { name } of SOURCES) {
      expect(name.length).toBeLessThanOrEqual(limit("FOCUS_DETAIL_MAX_CHARS"));
    }
  });
});
