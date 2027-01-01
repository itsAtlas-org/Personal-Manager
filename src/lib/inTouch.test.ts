// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  everyWords,
  laterWords,
  lastTouchLine,
  nextTouchLine,
  touchEvery,
  touchParts,
} from "./inTouch";
import { formatDateOnly } from "./format";

/** A day as PM writes it: without its year in the current one. */
const d = formatDateOnly;
const TODAY = new Date(2027, 0, 1, 15, 30);

describe("how often", () => {
  it("is said in words, and a period this build can't read stays as it is", () => {
    expect(everyWords("P1D")).toBe("every day");
    expect(everyWords("P1W")).toBe("every week");
    expect(everyWords("P6W")).toBe("every 6 weeks");
    expect(everyWords("P3M")).toBe("every 3 months");
    expect(everyWords("P1Y")).toBe("every year");
    expect(everyWords("P1M15D")).toBe("P1M15D");
    expect(laterWords("P1W")).toBe("In a week");
    expect(laterWords("P2W")).toBe("In 2 weeks");
    expect(laterWords("P1M")).toBe("In a month");
  });

  it("takes a whole number from 1 to 365 and nothing else", () => {
    expect(touchEvery(" 10 ", "D")).toBe("P10D");
    expect(touchEvery("365", "D")).toBe("P365D");
    for (const typed of ["", "0", "366", "1.5", "-1", "six", "1e2"]) {
      expect(touchEvery(typed, "W"), typed).toBeNull();
    }
    expect(touchParts("P10D")).toEqual({ n: 10, unit: "D" });
    expect(touchParts("P0D")).toBeNull();
  });
});

describe("the lines", () => {
  it("say when you last were in touch", () => {
    expect(lastTouchLine({ last: null, mail: false }, TODAY)).toBe("Nothing logged yet");
    expect(lastTouchLine({ last: "2026-11-13", mail: false }, TODAY)).toBe(
      `Last in touch ${d("2026-11-13")} (7 weeks ago)`,
    );
    expect(lastTouchLine({ last: "2026-11-13", mail: true }, TODAY)).toBe(
      `Last in touch by mail ${d("2026-11-13")} (7 weeks ago)`,
    );
    // An entry dated ahead has no "ago".
    expect(lastTouchLine({ last: "2027-01-05", mail: false }, TODAY)).toBe(
      `Last in touch ${d("2027-01-05")}`,
    );
  });

  it("say when it is time again, from the day itself on", () => {
    expect(nextTouchLine({ due: "2027-01-02" }, TODAY)).toBe(`Next by ${d("2027-01-02")}`);
    expect(nextTouchLine({ due: "2027-01-01" }, TODAY)).toBe(`It was time on ${d("2027-01-01")}`);
    expect(nextTouchLine({ due: "2026-12-24" }, TODAY)).toBe(`It was time on ${d("2026-12-24")}`);
  });
});
