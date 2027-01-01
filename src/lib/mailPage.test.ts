// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { inTurn, linkOf, mailAddressOf, misleads, propsOf } from "./mailPage";

describe("a link's words and where it goes", () => {
  it.each([
    ["pier4.example", "https://evil.example/pier4.example", true],
    ["https://www.pier4.example/book", "https://evil.example/", true],
    ["www.pier4.example", "http://pier4.example.evil.example", true],
    ["pier4.example", "https://www.pier4.example/x", false],
    ["pier4.example", "https://links.pier4.example/x", false],
    ["Book now", "https://evil.example", false],
    ["Version 2.0", "https://evil.example", false],
    ["pier4.example", "mailto:ann@pier4.example", false],
    ["", "https://pier4.example", false],
  ])("%s to %s", (words, to, odd) => {
    expect(misleads(words, to)).toBe(odd);
  });
});

describe("the address of a mail link", () => {
  it.each([
    ["mailto:ann@pier4.example", "ann@pier4.example"],
    ["MAILTO:ann@pier4.example?subject=Berths", "ann@pier4.example"],
    ["mailto:ann%2Bboat@pier4.example#x", "ann+boat@pier4.example"],
    ["mailto:100%@pier4.example", "100%@pier4.example"],
    ["mailto:?subject=Berths", null],
    ["https://pier4.example/?to=mailto:ann@pier4.example", null],
    [undefined, null],
  ])("%s is %s", (to, address) => expect(mailAddressOf(to)).toBe(address));
});

describe("what React is given", () => {
  it("takes web and mail addresses for a link, and only for a link", () => {
    expect(linkOf("https://a.example")).toBe("https://a.example");
    expect(linkOf("mailto:a@b.example")).toBe("mailto:a@b.example");
    for (const no of ["javascript:x", "//a.example", "file:///x", "", null]) {
      expect(linkOf(no)).toBeNull();
    }
    expect(propsOf({ tag: "p", attrs: [["href", "https://a.example"]] })).toEqual({});
  });

  it("names attributes and styles as React does", () => {
    expect(
      propsOf({
        tag: "td",
        attrs: [
          ["colspan", "2"],
          ["class", "a"],
          ["toString", "x"],
        ],
        style: [["border-left-width", "1px"]],
      }),
    ).toEqual({ colSpan: "2", className: "a", style: { borderLeftWidth: "1px" } });
  });
});

it("works through a list a few at a time, and stops when told", async () => {
  let [now, most, done] = [0, 0, 0];
  const work = async () => {
    most = Math.max(most, ++now);
    await Promise.resolve();
    now--;
    done++;
  };
  await inTurn([1, 2, 3, 4, 5, 6, 7], 3, work, () => false);
  expect([most, done]).toEqual([3, 7]);
  await inTurn([1, 2, 3, 4], 2, work, () => done >= 9);
  expect(done).toBe(9);
});
