// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import source from "./usual.ts?raw";
import { addDays } from "./days";
import { changeOf, DAYS_NEEDED, dayToShow, placeOf, usualOn, type DayValue } from "./usual";

const DAY = "2026-03-29";
/** `values` on the days before `DAY`, the last of them the day before it. */
const before = (values: readonly number[]): DayValue[] =>
  values.map((value, i) => ({ day: addDays(DAY, i - values.length), value }));
const same = (n: number, value: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => value(i));

it("stands alone, for PM's page on the phone uses the file as it is", () => {
  expect(source).not.toMatch(/^import |\bimport\(|\bsay\(/m);
});

describe("what is usual", () => {
  it("is the middle 80 per cent of the thirty days before, without the day itself", () => {
    const all = [...before(same(11, (i) => i * 10)), { day: DAY, value: 9999 }];
    expect(usualOn(all, DAY)).toEqual({ from: 10, to: 90, average: 50, days: 11 });
    // Between two days where no day is at the place: a tenth of the way through 1, 2, … 8.
    const eight = usualOn(before([8, 1, 7, 2, 6, 3, 5, 4]), DAY);
    expect(eight?.from).toBeCloseTo(1.7);
    expect(eight?.to).toBeCloseTo(7.3);
  });

  it("reaches back thirty days and no further, over the night the clocks change too", () => {
    const first = { day: "2026-02-27", value: 1 };
    const older = { day: "2026-02-26", value: 1000 };
    const usual = usualOn([older, first, ...before(same(6, () => 1))], DAY);
    expect(usual).toEqual({ from: 1, to: 1, average: 1, days: 7 });
  });

  it("isn't said of fewer than seven days", () => {
    expect(usualOn(before(same(6, () => 5)), DAY)).toBeNull();
    expect(usualOn([], DAY)).toBeNull();
  });

  it("holds a value that reads the same as its edge", () => {
    const usual = { from: 54.4, to: 59.4, average: 57, days: 30 };
    expect([53.4, 53.6, 54.4, 57, 59.4, 59.5].map((v) => placeOf(v, usual))).toEqual([
      "below",
      "inside",
      "inside",
      "inside",
      "inside",
      "above",
    ]);
    expect(placeOf(14.16, { from: 12, to: 14.1, average: 13, days: 30 }, 0.1)).toBe("above");
  });
});

describe("what changed", () => {
  const last = addDays(DAY, -1);
  /** 84 days that go up and down by 10 round 100, and 28 round `now`. */
  const days = (now: number) => before(same(112, (i) => (i < 84 ? 100 : now) + (i % 2 ? 10 : -10)));

  it("is the last four weeks beside the twelve before, from half of how far the days lie apart", () => {
    expect(changeOf(days(105), last)).toEqual({ lately: 105, earlier: 100, changed: true });
    expect(changeOf(days(104), last)).toMatchObject({ lately: 104, changed: false });
    expect(changeOf(days(95), last)).toMatchObject({ lately: 95, changed: true });
  });

  it("is nothing the page couldn't show, however regular the days are", () => {
    const flat = before(same(112, (i) => (i < 84 ? 97 : 97.3)));
    expect(changeOf(flat, last)?.changed).toBe(false);
    expect(changeOf(flat, last, 0.1)?.changed).toBe(true);
  });

  it("needs fourteen days of the one and twenty-eight of the other", () => {
    const all = days(200);
    expect(changeOf(all.slice(84 - 28, 84 + 14), all[84 + 27].day)).not.toBeNull();
    expect(changeOf(all.slice(84 - 27), last)).toBeNull();
    expect(changeOf([...all.slice(0, 84), ...all.slice(84, 97)], last)).toBeNull();
  });

  it("takes no more days than the page asks PM for", () => {
    expect(addDays(DAY, -DAYS_NEEDED)).toBe(days(1)[0].day);
  });
});

it("opens with today, or the newest day there is something of", () => {
  expect(dayToShow(["2026-03-01", "2026-03-04", "2026-03-02"], "2026-03-05")).toBe("2026-03-04");
  // A watch in a zone that is a day ahead.
  expect(dayToShow(["2026-03-05", "2026-03-06"], "2026-03-05")).toBe("2026-03-05");
  expect(dayToShow([], "2026-03-05")).toBe("2026-03-05");
});
