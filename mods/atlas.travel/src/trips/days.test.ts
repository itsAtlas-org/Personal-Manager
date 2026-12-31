// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Days and times.

import { expect, it } from "vitest";
import { addDays, daysBetween, isDay, isTime, readTime } from "./days";

it("knows a real day", () => {
  expect(isDay("2028-02-29")).toBe(true);
  for (const wrong of ["2027-02-29", "2027-13-01", "1899-12-31", "27-01-01", "", null, 20270101]) {
    expect(isDay(wrong), String(wrong)).toBe(false);
  }
});

it("counts days over months and leap years", () => {
  expect(addDays("2028-02-28", 2)).toBe("2028-03-01");
  expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
});

it.each([
  ["9:40", "09:40"],
  ["0940", "09:40"],
  ["09.40", "09:40"],
  ["9.40 pm", "21:40"],
  ["12:05 am", "00:05"],
  ["12:05 PM", "12:05"],
  ["7 p.m.", "19:00"],
  ["", ""],
  ["  ", ""],
])("reads the time %j", (typed, time) => {
  expect(readTime(typed)).toBe(time);
  expect(isTime(time)).toBe(true);
});

it.each(["9", "24:00", "12:60", "13:00 pm", "noon", "0:10 am"])("refuses %j as a time", (typed) => {
  expect(readTime(typed)).toBeNull();
});
