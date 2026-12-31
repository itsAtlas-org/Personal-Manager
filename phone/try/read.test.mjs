// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from "node:assert/strict";
import { test } from "node:test";
import { TODAY, dayFrom, mondayOf, wd, year } from "../ui/days.js";
import { guess, read } from "../ui/read.js";

const is = (text, want, base) => {
  const got = read(text, base);
  for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${k} of “${text}”`);
  return got;
};

test("a day, a time and a place", () => {
  const r = is("Dinner with Mira Friday 19:30 at Nonna’s", {
    s: 19.5,
    len: 1.5,
    w: "Nonna’s",
    n: "Dinner with Mira",
    with: "Mira",
  });
  assert.equal(wd(r.day), "Friday");
  assert.ok(r.day > TODAY && r.day <= TODAY + 7);
});

test("ways to say a time", () => {
  is("Coffee tomorrow at three", { day: TODAY + 1, s: 15, n: "Coffee" });
  is("Call Ann at 9", { s: 9, n: "Call Ann" });
  is("Standup 9am", { s: 9, n: "Standup" });
  is("Lunch at noon", { s: 12, n: "Lunch" });
  is("Swim at 7:15 pm", { s: 19.25, n: "Swim" });
  is("Early run 6:00", { s: 6, n: "Early run" });
  is("Tea at half", { s: 15, n: "Tea at half" });
});

test("from when until when", () => {
  is("Workshop from 2 to 4", { s: 14, len: 2, n: "Workshop" });
  is("Workshop 10:00-11:30", { s: 10, len: 1.5, n: "Workshop" });
  is("Review 3-4pm", { s: 15, len: 1, n: "Review" });
  is("Night shift 22:00 to 06:00", { s: 22, len: 8 });
  is("Walk at 14:00 for 45 minutes", { s: 14, len: 0.75, n: "Walk" });
  is("Exam at 10:00 for two hours in Hall B", { s: 10, len: 2, w: "Hall B", n: "Exam" });
});

test("dates", () => {
  const y = year(TODAY);
  const n = (m, d) => {
    const at = dayFrom(y, m, d);
    return at < TODAY ? dayFrom(y + 1, m, d) : at;
  };
  is("Museum 14 March", { day: n(2, 14), n: "Museum" });
  is("Museum on the 3rd of May at 11:00", { day: n(4, 3), s: 11, n: "Museum" });
  is("Museum June 21, 2031", { day: dayFrom(2031, 5, 21), n: "Museum" });
  is("Review next Monday", { day: mondayOf(TODAY) + 7, n: "Review" });
});

test("numbers that are no time stay in the name", () => {
  is("Buy 3 lamps", { n: "Buy 3 lamps", s: 10 }, { s: 10 });
  is("Room 12 to 14 painted", { n: "Room 12 to 14 painted" });
  is("Meet in the garden", { n: "Meet in the garden", w: "" });
});

test("what the calendar said stays when the words say nothing", () => {
  is(
    "Dentist",
    { day: TODAY + 3, s: 11.25, len: 0.5, w: "Harbour", n: "Dentist" },
    { day: TODAY + 3, s: 11.25, len: 0.5, w: "Harbour" },
  );
  is("", { n: "" });
});

test("the marks lie on the words they mean", () => {
  const t = "Dinner tomorrow 19:30 at Nonna’s";
  const { marks } = read(t);
  assert.deepEqual(
    marks.map(([a, b, k]) => [t.slice(a, b), k]),
    [
      ["tomorrow", "t"],
      ["19:30", "t"],
      ["Nonna’s", "w"],
    ],
  );
});

test("where a note could go", () => {
  assert.equal(guess("Coffee with Ann on Friday at three")[0], "cal");
  assert.equal(guess("Ask Tom about the lamp")[0], "task");
  assert.equal(guess("Lisbon in May?")[0], "keep");
});
