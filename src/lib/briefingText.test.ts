// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { BRIEFING_GROUPS, briefingText, shortBriefing } from "./briefingText";
import { planningShare } from "./planning";
import type { Planning } from "./types";
import rust from "../../src-tauri/src/briefing.rs?raw";

describe("the written briefing", () => {
  it("is taken apart as Rust lays it out", () => {
    const text = briefingText(
      "Lead [x](#y).\n\n### first\n\n- One\n- Two\n\n### waiting\n\n- Three",
    );
    expect(text).toEqual({
      lead: "Lead [x](#y).",
      groups: [
        { key: "first", lines: ["One", "Two"] },
        { key: "waiting", lines: ["Three"] },
      ],
    });
    expect(shortBriefing(text)).toBe(text);
  });

  it("is short at three lines, with whole groups left out after them", () => {
    const text = briefingText("Lead.\n### first\n- 1\n- 2\n### today\n- 3\n- 4\n### soon\n- 5");
    expect(shortBriefing(text).groups).toEqual([
      { key: "first", lines: ["1", "2"] },
      { key: "today", lines: ["3"] },
    ]);
  });

  it("is all lead without groups, and an unknown heading is just words", () => {
    for (const text of ["- One\n- Two", "### toString\n\n- One", ""])
      expect(briefingText(text)).toEqual({ lead: text, groups: [] });
  });

  it("knows the groups Rust stores", () => {
    const list = /const GROUPS[^=]*= \[([\s\S]*?)\n\];/.exec(rust)![1];
    const keys = [...list.matchAll(/\("[A-Z]+", "(\w+)"\)/g)].map((m) => m[1]);
    expect(keys).toEqual(Object.keys(BRIEFING_GROUPS));
  });
});

describe("the bar while the day is planned", () => {
  const since = "2026-12-31T06:00:00Z";
  const at = (more: Partial<Planning>): Planning => ({
    step: "writing",
    number: 0,
    of: 0,
    project: null,
    since,
    usual_seconds: 60,
    ...more,
  });
  const after = (seconds: number, more: Partial<Planning> = {}) =>
    planningShare(at(more), Date.parse(since) + seconds * 1000);

  it("only ever goes on, and is never full before the plan is there", () => {
    const steps = [
      after(0, { step: "reading" }),
      after(0, { step: "project", number: 1, of: 4 }),
      after(0, { step: "project", number: 4, of: 4 }),
      after(0, { number: 4, of: 4 }),
      after(60, { number: 4, of: 4 }),
      after(6000, { number: 4, of: 4 }),
    ];
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(steps[5]).toBeLessThan(0.98);
  });

  it("is most of the way when the usual time is up", () => {
    expect(after(60)).toBeGreaterThan(0.7);
    expect(after(60)).toBeLessThan(0.9);
    expect(after(-5)).toBe(after(0));
  });
});
