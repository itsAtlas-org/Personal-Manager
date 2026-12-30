// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import { hexContrast, mixHex } from "../kit/design/oklab";
import { hexColour, HIGHLIGHT, HIGHLIGHTS, inkOn, shownColour, TEXT_COLOURS } from "./textColour";

describe("colours in a document", () => {
  it("knows a colour, and nothing else", () => {
    expect(hexColour("#ABC")).toBe("#aabbcc");
    expect(hexColour("#C5221F")).toBe("#c5221f");
    for (const no of ["red", "#ab", "#abcd", "c5221f", "#c5221f;", "var(--x)"]) {
      expect(hexColour(no), no).toBeNull();
    }
  });

  it("can be read on a light page and on a dark one, whatever the document says", () => {
    const any = ["#ffff00", "#fffffe", "#00ff00", "#000080", "#f0ebdd", "#352f28", "#777777"];
    for (const hex of [...TEXT_COLOURS.map((c) => c.hex), ...any]) {
      const shown = shownColour(hex);
      if (!shown) continue;
      // (The stylesheet mixes in OKLab, which comes out a little nearer the ink than this.)
      expect(hexContrast(mixHex(shown, "#1a2541", 0.4), "#f0ebdd"), hex).toBeGreaterThan(4.5);
      expect(hexContrast(mixHex(shown, "#eee7d8", 0.4), "#352f28"), hex).toBeGreaterThan(4.4);
    }
  });

  it("draws black and white as the page's own ink", () => {
    expect(["#000000", "#111111", "#ffffff"].map(shownColour)).toEqual([null, null, null]);
  });

  it("puts words on a highlight that can be read", () => {
    for (const hex of [...HIGHLIGHTS.map((h) => h.hex ?? HIGHLIGHT), "#000080", "#777777"]) {
      expect(hexContrast(hex, inkOn(hex)), hex).toBeGreaterThan(4);
    }
  });
});
