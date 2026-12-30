// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a copy from the document editor says to Google Docs, Word and the rest.

import { describe, expect, it } from "vitest";

import { copySerializer } from "./clipboard";
import { openRich } from "./open";

const copied = (markdown: string): HTMLElement => {
  const box = document.createElement("div");
  box.append(copySerializer.serializeFragment(openRich(markdown)!.doc.content));
  return box;
};

describe("the formatted half of a copy", () => {
  it("has the colours themselves, which the page draws its own way", () => {
    const box = copied(
      '<span style="color:#c5221f">red</span> <mark>yellow</mark> <mark style="background-color:#a8dab5">green</mark>',
    );
    const [red, yellow, green] = box.querySelectorAll("span");
    expect(red.style.color).toBe("rgb(197, 34, 31)");
    expect(yellow.style.backgroundColor).toBe("rgb(255, 241, 118)");
    expect(green.style.backgroundColor).toBe("rgb(168, 218, 181)");
  });

  it("has the side, the rest of the formatting, and links that open", () => {
    const box = copied(
      '<div align="center">\n\n<u>a</u> H<sub>2</sub>O x<sup>2</sup> [b](https://x.org) [c](javascript:x)\n\n</div>',
    );
    expect(box.querySelector("p")!.getAttribute("align")).toBe("center");
    expect(["u", "sub", "sup"].map((t) => box.querySelectorAll(t).length)).toEqual([1, 1, 1]);
    expect([...box.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "https://x.org",
    ]);
  });
});
