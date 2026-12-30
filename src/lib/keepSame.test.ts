// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { keepSame, sameData } from "./keepSame";

describe("sameData", () => {
  it("compares by what the values say, all the way down", () => {
    const row = () => ({ id: "a", end: null, attendees: [{ name: "Ada", self: true }] });
    expect(sameData([row()], [row()])).toBe(true);
    expect(sameData([row()], [{ ...row(), attendees: [{ name: "Ada", self: false }] }])).toBe(
      false,
    );
  });

  it("sees a changed order, a longer list and an added or lost field", () => {
    expect(sameData([1, 2], [2, 1])).toBe(false);
    expect(sameData([1], [1, 2])).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameData({ a: 1, b: 2 }, { a: 1 })).toBe(false);
    expect(sameData({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(true);
  });

  it("tells null, an empty list and an empty object apart", () => {
    expect(sameData(null, {})).toBe(false);
    expect(sameData([], {})).toBe(false);
    expect(sameData({}, [])).toBe(false);
    expect(sameData(null, null)).toBe(true);
  });
});

describe("keepSame", () => {
  it("gives back the value it had when nothing changed, and the new one when something did", () => {
    const was = [{ id: "a", start: "2030-01-01" }];
    const same = [{ id: "a", start: "2030-01-01" }];
    const moved = [{ id: "a", start: "2030-01-02" }];
    expect(keepSame(was, same)).toBe(was);
    expect(keepSame(was, moved)).toBe(moved);
  });
});
