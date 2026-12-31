// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import { panelOfTarget, panelTitle, readPanel, targetOfPanel, writePanel } from "./panelParts";

describe("the pieces of the small window", () => {
  it.each([
    ["briefing", "briefing"],
    ["assistant+briefing", "briefing+assistant"],
    ["assistant-texting+upcoming+tasks", "tasks+upcoming+assistant-texting"],
    ["assistant-one", "assistant-one"],
  ])("%s reads, and is written in one order", (words, written) => {
    expect(writePanel(readPanel(words)!)).toBe(written);
  });

  it.each(["", "briefing+", "briefing+briefing", "assistant+assistant-one", "mail", "Briefing"])(
    "%j is nothing PM knows",
    (words) => expect(readPanel(words)).toBeNull(),
  );

  it("is a choice for the key like any other", () => {
    const panel = panelOfTarget("panel:briefing+assistant-one")!;
    expect([...panel.parts]).toEqual(["briefing", "assistant"]);
    expect(targetOfPanel(panel)).toBe("panel:briefing+assistant-one");
    expect(panelOfTarget("calendar")).toBeNull();
  });

  it.each([
    ["briefing+assistant", "Today's briefing"],
    ["tasks", "Today's tasks"],
    ["upcoming+assistant", "Upcoming"],
    ["assistant-one", "Assistant"],
    ["briefing+upcoming", "Today"],
  ])("%s is called %s", (words, title) => expect(panelTitle(readPanel(words)!)).toBe(title));
});
