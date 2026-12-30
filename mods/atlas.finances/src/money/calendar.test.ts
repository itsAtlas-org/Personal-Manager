// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import limitsRs from "../../../../src-tauri/src/mods/api/limits.rs?raw";
import { sub } from "../testing";
import { calendarEntries, ENTRIES_MOST, LABEL_MOST } from "./calendar";
import { tidyLine } from "./line";

const TODAY = "2026-12-20";

it("holds to PM's own limits", () => {
  const rust = (name: string) => new RegExp(`${name}: usize = (\\d+);`).exec(limitsRs)?.[1];
  expect(rust("OVERLAY_MAX_ENTRIES")).toBe(String(ENTRIES_MOST));
  expect(rust("OVERLAY_LABEL_MAX_CHARS")).toBe(String(LABEL_MOST));
});

describe("the dates on the Calendar", () => {
  it("are each charge from this month to two years ahead, with its price", () => {
    const entries = calendarEntries([sub()], TODAY);
    expect(entries).toHaveLength(25);
    expect(entries[0]).toEqual({
      id: "a1:2026-12-15",
      date: "2026-12-15",
      label: expect.stringMatching(/^Example Music: .*10\.99/),
    });
    expect(entries[24].date).toBe("2028-12-15");
  });

  it("have the last day to cancel, before that day's charges", () => {
    const entries = calendarEntries(
      [
        sub({ id: "b", name: "Example Gym", from: "2027-01-01" }),
        sub({ id: "a", from: "2027-01-31", every: 1, unit: "year", cancelDays: 30 }),
      ],
      TODAY,
    );
    expect(entries.slice(0, 3).map((e) => [e.id, e.date])).toEqual([
      ["a:cancel:2027-01-01", "2027-01-01"],
      ["b:2027-01-01", "2027-01-01"],
      ["a:2027-01-31", "2027-01-31"],
    ]);
    expect(entries[0].label).toBe("Last day to cancel Example Music");
  });

  it("leave out what was stopped", () => {
    expect(calendarEntries([sub({ stopped: "2026-12-01" })], TODAY)).toEqual([]);
  });

  it("drop the furthest away when there are more than PM takes, and never use an id twice", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      sub({ id: `s${i}`, every: 1, unit: "week", from: "2026-12-01", cancelDays: 0 }),
    );
    const entries = calendarEntries(many, TODAY);
    expect(entries).toHaveLength(ENTRIES_MOST);
    expect(new Set(entries.map((e) => e.id)).size).toBe(ENTRIES_MOST);
    expect(entries[0].date).toBe("2026-12-01");
    expect(entries[ENTRIES_MOST - 1].date < "2027-09-01").toBe(true);
  });

  it("have labels PM takes: one tidy line, not too long", () => {
    const [entry] = calendarEntries([sub({ name: "é".repeat(200) })], TODAY);
    expect(Array.from(entry.label)).toHaveLength(LABEL_MOST);
  });
});

describe("a tidy line", () => {
  it("has no line break, hidden character or space at an end, and keeps an emoji whole", () => {
    expect(tidyLine(" a\tb\u200b\u200f\nc ", 80)).toBe("a b c");
    expect(tidyLine("👩‍💻 tools", 80)).toBe("👩‍💻 tools");
    expect(tidyLine("\u200d", 80)).toBe("");
    expect(tidyLine("ab cd", 3)).toBe("ab");
    expect(tidyLine(`a${"\u0301".repeat(9)}`, 80)).toBe(`a${"\u0301".repeat(4)}`);
  });
});
