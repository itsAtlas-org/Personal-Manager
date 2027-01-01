// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import { measureSpace } from "./measure";
import { BOARD_EDGE, CELL, SCROLLBAR_PX } from "./grid";

// In the document, as the real scroller is: jsdom 31 gives a detached element no computed style
// (empty strings), so `measureSpace` would read no padding at all.
function scroller(width: number, height: number, padding: string): HTMLElement {
  const el = document.createElement("div");
  el.style.padding = padding;
  el.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("measureSpace", () => {
  it("leaves the scrollbar its room at the right, whether or not one shows", () => {
    // 1000 less 12 at the left and the bar's 12: 976, so 40 cells. 600 less 12 and 12: 576, so 23.
    expect(measureSpace(scroller(1000, 600, "12px 0px 12px 12px"))).toEqual({ cols: 40, rows: 23 });
  });

  it("takes the padding as rendered, so the board never asks for more than there is", () => {
    for (const pad of [12, 13.8, 27.6]) {
      const { cols, rows } = measureSpace(scroller(960, 600, `${pad}px 0px ${pad}px ${pad}px`));
      expect(cols * CELL + BOARD_EDGE + pad + SCROLLBAR_PX).toBeLessThanOrEqual(960);
      expect(rows * CELL + BOARD_EDGE + pad * 2).toBeLessThanOrEqual(600);
    }
  });
});
