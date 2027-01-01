// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The lines for PM's Focus: what stands there, from when to when, and that PM takes them all.

import { expect, it } from "vitest";
import limitsRs from "../../../../src-tauri/src/mods/api/limits.rs?raw";
import { DETAIL_MOST, focusLines, TEXT_MOST } from "./focus";
import { at, date, deck, fact, NOW, person, point } from "./testing";

const iso = (ms: number) => new Date(ms).toISOString();
const SECRET = "Keeps bees in the attic";

it("puts up the last look, the days and the questions, each from its own time", () => {
  const meeting = deck("m", [point("1", "Budget", "12,000")], {
    title: "Garden meeting",
    when: { start: iso(at(4, 10)), allDay: false },
  });
  const general = deck("g", [
    date("2", "Spring fair", "2027-03-20"),
    point("3", "Mitosis", "One cell becomes two", {}),
  ]);
  const lines = focusLines([general, meeting], NOW);
  expect(lines.map(({ id, text, from, until }) => [id, text, from, until])).toEqual([
    ["set:m", "Last look before Garden meeting", iso(at(3, 19)), iso(at(4, 10))],
    ["day:2", "Spring fair", iso(at(13)), iso(at(21))],
    ["1:back", "Budget", undefined, iso(at(4, 10))],
    ["2:when", "When is it: Spring fair?", undefined, undefined],
    ["3:back", "Mitosis", undefined, undefined],
  ]);
});

it("doesn't ask for a day whose own line stands beside the question", () => {
  const soon = date("2", "Spring fair", "2027-03-08");
  const facts = [fact("work", "Fennel Bikes"), fact("birthday", "", { on: "--03-09" })];
  const friend = person("p", { facts });
  const ids = focusLines([deck("g", [soon, friend])], NOW).map(({ id }) => id);
  expect(ids).toEqual(["day:2", "day:p", "p:who"]);
});

it("brings a day that was put away ahead back on the day itself", () => {
  const from = (seen: string | null) =>
    focusLines([deck("g", [date("2", "Spring fair", "2027-03-08", { yearly: true, seen })])], NOW)
      .filter(({ id }) => id === "day:2")
      .map((line) => line.from);
  expect(from(null)).toEqual([undefined]);
  expect(from("2027-03-01")).toEqual([iso(at(8))]);
  // Last year's doesn't count.
  expect(from("2026-03-08")).toEqual([undefined]);
});

it("says nothing on Focus of what is known about a person", () => {
  const facts = [fact("notes", SECRET), fact("birthday", "", { on: "--03-05" })];
  const words = JSON.stringify(
    focusLines([deck("a", [person("p", { facts, note: SECRET })])], NOW),
  );
  expect(words).toContain("Who is Ada Quist?");
  expect(words).not.toContain("bees");
});

it("never sends more, or longer, than PM takes", () => {
  const most = (name: string) =>
    Number(new RegExp(`pub const ${name}: usize = ([\\d_]+)`).exec(limitsRs)?.[1].replace("_", ""));
  expect([most("FOCUS_TEXT_MAX_CHARS"), most("FOCUS_DETAIL_MAX_CHARS")]).toEqual([
    TEXT_MOST,
    DETAIL_MOST,
  ]);
  const many = Array.from({ length: 9 }, (_, n) =>
    deck(
      `d${n}`,
      [
        point(`p${n}`, "word ".repeat(32).trim()),
        date(`t${n}`, "x".repeat(160), "2027-03-09"),
        person(`q${n}`, { name: "N".repeat(160) }),
      ],
      { title: "T".repeat(120), when: { start: iso(at(20 + n, 10)), allDay: false } },
    ),
  );
  const lines = focusLines(many, NOW);
  expect(lines).toHaveLength(most("FOCUS_MAX_LINES"));
  for (const { text, detail } of lines) {
    expect(Array.from(text).length).toBeLessThanOrEqual(TEXT_MOST);
    expect(Array.from(detail ?? "").length).toBeLessThanOrEqual(DETAIL_MOST);
  }
  expect(new Set(lines.map(({ id }) => id)).size).toBe(lines.length);
});
