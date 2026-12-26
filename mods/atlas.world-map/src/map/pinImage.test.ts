// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a pin looks like was seen in a browser. Here: that its picture's name says all there is to know about
// it, and that drawing one asks for no more than the page has.

import { afterEach, describe, expect, it, vi } from "vitest";
import { PIN_OUTLINE, drawPin, pinImage, readPinImage, type PinLook } from "./pinImage";

const LOOK: PinLook = {
  shape: "address",
  isChosen: false,
  scale: 1.15,
  fill: "rgb(1, 2, 3)",
  edge: "rgb(4, 5, 6)",
  mark: "rgb(7, 8, 9)",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the name of a pin's picture", () => {
  it("says all there is to know about it", () => {
    for (const look of [LOOK, { ...LOOK, shape: "now", isChosen: true } as const]) {
      expect(readPinImage(pinImage(look))).toEqual(look);
    }
  });

  it("is another one for whatever looks different", () => {
    const looks: PinLook[] = [
      LOOK,
      { ...LOOK, shape: "now" },
      { ...LOOK, isChosen: true },
      { ...LOOK, scale: 1 },
      { ...LOOK, fill: "rgb(9, 9, 9)" },
      { ...LOOK, edge: "rgb(9, 9, 9)" },
      { ...LOOK, mark: "rgb(9, 9, 9)" },
    ];
    expect(new Set(looks.map(pinImage)).size).toBe(looks.length);
  });

  it.each(["", "marker", "pin|", "pin|group|0|1|a|b|c"])("%j is none of ours", (name) => {
    expect(readPinImage(name)).toBeNull();
  });
});

describe("the two kinds of pin", () => {
  it("have outlines of their own, which stand on the place with the middle of the lower side", () => {
    expect(PIN_OUTLINE.now).not.toBe(PIN_OUTLINE.address);
    expect(PIN_OUTLINE.address.startsWith("M12 22")).toBe(true);
    expect(PIN_OUTLINE.now).toMatch(/^M10\.7 22V.*13\.3.*V22Z$/);
  });

  it("are drawn as large as the text asks for, sharp on the screen, and larger when chosen", () => {
    vi.stubGlobal("Path2D", class {});
    const pen = {
      ...{ scale: vi.fn(), stroke: vi.fn(), fill: vi.fn() },
      getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
    expect(drawPin({ ...LOOK, scale: 1 }, 1)).toEqual({ width: 30, height: 30 });
    expect(drawPin({ ...LOOK, scale: 1.5 }, 2)).toEqual({ width: 90, height: 90 });
    expect(drawPin({ ...LOOK, scale: 1, isChosen: true }, 1)).toEqual({ width: 40, height: 40 });
  });

  it("are left out where the page can't draw at all", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(drawPin(LOOK, 1)).toBeNull();
  });
});
