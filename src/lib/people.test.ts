// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The People tab's pure helpers: initials, the circle's token colour, the strip's next-30-days pick
// (across the year turn and 29 February), the sort preference and Starred first. Invented people only.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  birthdayText,
  errorWords,
  foldName,
  idsBetween,
  labelCoverage,
  labelWords,
  parseBornOn,
  PERSON_TOKENS,
  personCircleBackground,
  personInitials,
  personToken,
  readPeopleSort,
  readStarredFirst,
  secondaryLine,
  starredFirst,
  upcomingBirthdays,
  visibleLabels,
  writePeopleSort,
  writeStarredFirst,
} from "./people";
import type { LeapDay, PersonRow } from "./types";

function row(id: number, name: string, birthday: string | null, over: Partial<PersonRow> = {}) {
  return {
    id,
    uid: `uid${id}`.padEnd(32, "0"),
    display_name: name,
    primary: null,
    company: null,
    labels: [],
    starred: false,
    last_met: null,
    link_states: {},
    trashed_at: null,
    birthday,
    leap_day: null,
    ...over,
  } satisfies PersonRow;
}

afterEach(() => localStorage.clear());

describe("personInitials", () => {
  it("takes the first and last words' letters", () => {
    expect(personInitials("Ada Lovelace")).toBe("AL");
    expect(personInitials("ada byron lovelace")).toBe("AL");
  });

  it("gives one letter for a one-word name", () => {
    expect(personInitials("Cher")).toBe("C");
    expect(personInitials("Example Ltd")).toBe("EL");
  });

  it("keeps a whole character of a script without spaces or outside the BMP", () => {
    expect(personInitials("山田太郎")).toBe("山");
    expect(personInitials("Éloïse Ñandú")).toBe("ÉÑ");
    expect(personInitials("𠮷野")).toBe("𠮷");
  });

  it("skips leading punctuation and falls back to ? with no letter at all", () => {
    expect(personInitials('"Bea" Quinn')).toBe("BQ");
    expect(personInitials("  ")).toBe("?");
    expect(personInitials("+++")).toBe("?");
  });
});

describe("the circle's colour", () => {
  it("is a token from the fixed palette, the same for the same uid", () => {
    const a = personToken("0123456789abcdef0123456789abcdef");
    expect(PERSON_TOKENS).toContain(a);
    expect(personToken("0123456789abcdef0123456789abcdef")).toBe(a);
  });

  it("spreads people over the palette", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) seen.add(personToken(`uid-${i}`));
    expect(seen.size).toBeGreaterThan(3);
  });

  it("holds no hex anywhere: every token is a custom property and the background a token mix", () => {
    for (const t of PERSON_TOKENS) expect(t).toMatch(/^--[a-z-]+$/);
    expect(personCircleBackground("uid-1")).toMatch(
      /^color-mix\(in oklab, var\(--[a-z-]+\) \d+%, var\(--bg\)\)$/,
    );
    expect(personCircleBackground("uid-1")).not.toMatch(/#[0-9a-f]{3,8}/i);
  });
});

describe("what a row says", () => {
  it("prefers the company, then the primary email or phone", () => {
    expect(secondaryLine({ company: "Example Ltd", primary: "ada@example.com" })).toBe(
      "Example Ltd",
    );
    expect(secondaryLine({ company: null, primary: "ada@example.com" })).toBe("ada@example.com");
    expect(secondaryLine({ company: "  ", primary: null })).toBe("");
  });

  it("shows three chips and counts the rest", () => {
    const labels = [1, 2, 3, 4, 5].map((id) => ({ id, name: `L${id}` }));
    expect(visibleLabels(labels)).toEqual({ shown: labels.slice(0, 3), more: 2 });
    expect(visibleLabels(labels.slice(0, 2))).toEqual({ shown: labels.slice(0, 2), more: 0 });
  });
});

describe("birthdayText", () => {
  const today = new Date(2026, 10, 26);
  it("words a year-less birthday as day and month", () => {
    expect(birthdayText("--04-15", today)).toBe("Birthday 15 April");
    expect(birthdayText("--02-29", today)).toBe("Birthday 29 February");
  });

  it("words a full one as DD-MM-YYYY with the age", () => {
    expect(birthdayText("1990-04-15", today)).toBe("Birthday 15-04-1990 (36)");
    // Not yet had this year: one younger.
    expect(birthdayText("1990-12-25", today)).toBe("Birthday 25-12-1990 (35)");
    // The day itself counts as had.
    expect(birthdayText("1990-11-26", today)).toBe("Birthday 26-11-1990 (36)");
  });

  it("says nothing for no birthday or one that isn't a date", () => {
    expect(birthdayText(null, today)).toBeNull();
    expect(birthdayText("1990-04", today)).toBeNull();
    expect(birthdayText("--13-01", today)).toBeNull();
    expect(birthdayText("1991-02-29", today)).toBeNull();
  });
});

describe("parseBornOn", () => {
  it("accepts a year-less 29 February and refuses a common year's", () => {
    expect(parseBornOn("--02-29")).toEqual({ year: null, month: 2, day: 29 });
    expect(parseBornOn("2000-02-29")).toEqual({ year: 2000, month: 2, day: 29 });
    expect(parseBornOn("2001-02-29")).toBeNull();
    expect(parseBornOn("--04-31")).toBeNull();
  });
});

describe("upcomingBirthdays", () => {
  const names = (list: ReturnType<typeof upcomingBirthdays>) => list.map((u) => u.row.display_name);

  it("picks the next 30 days, today included, soonest first", () => {
    const today = new Date(2026, 3, 1);
    const list = upcomingBirthdays(
      [
        row(1, "Cara", "--05-01"), // 30 days: in
        row(2, "Ben", "--04-01"), // today: in
        row(3, "Dee", "--05-02"), // 31 days: out
        row(4, "Abe", "--04-10"),
        row(5, "Eli", "--03-31"), // yesterday: nearly a year off
        row(6, "Fay", null),
      ],
      today,
    );
    expect(names(list)).toEqual(["Ben", "Abe", "Cara"]);
    expect(list.map((u) => u.inDays)).toEqual([0, 9, 30]);
    expect(list[1].text).toBe("Birthday 10 April");
  });

  it("carries over the year turn", () => {
    const today = new Date(2026, 11, 20);
    const list = upcomingBirthdays(
      [row(1, "Gus", "--01-05"), row(2, "Hal", "1985-12-31"), row(3, "Ivy", "--01-25")],
      today,
    );
    expect(names(list)).toEqual(["Hal", "Gus"]);
    expect(list[0].text).toBe("Birthday 31 December, turns 41");
    expect(list[1].inDays).toBe(16);
  });

  it("says no age for a birth year that has not happened yet", () => {
    const list = upcomingBirthdays([row(1, "Kit", "2999-04-15")], new Date(2026, 3, 1));
    expect(list.map((u) => u.text)).toEqual(["Birthday 15 April"]);
  });

  it("marks a 29 February on the day its person chose in a common year, and on itself in a leap one", () => {
    const jo = (leap: LeapDay | null) => row(1, "Jo", "--02-29", { leap_day: leap });
    const days = (leap: LeapDay | null, on: Date) =>
      upcomingBirthdays([jo(leap)], on).map((u) => u.inDays);
    // 2027 is a common year. Someone who has not answered is marked on 28 February.
    expect(days(null, new Date(2027, 1, 20))).toEqual([8]);
    expect(days("feb28", new Date(2027, 1, 20))).toEqual([8]);
    expect(days("mar1", new Date(2027, 1, 20))).toEqual([9]);
    // On the day itself.
    expect(days(null, new Date(2027, 1, 28))).toEqual([0]);
    expect(days("mar1", new Date(2027, 1, 28))).toEqual([1]);
    expect(days("mar1", new Date(2027, 2, 1))).toEqual([0]);
    // A day later the 28 February birthday is a year off, and the strip shows nothing.
    expect(days(null, new Date(2027, 2, 1))).toEqual([]);
    expect(days("mar1", new Date(2027, 2, 2))).toEqual([]);
    // In a leap year all three land on 29 February.
    for (const leap of [null, "feb28", "mar1"] as const) {
      expect(days(leap, new Date(2028, 1, 20))).toEqual([9]);
    }
  });

  it("words the day it falls on and the age it brings, per the choice", () => {
    const born = (leap: LeapDay | null) => row(1, "Jo", "2000-02-29", { leap_day: leap });
    const on = new Date(2027, 1, 28);
    expect(upcomingBirthdays([born(null)], on)[0].text).toBe("Birthday 28 February, turns 27");
    expect(upcomingBirthdays([born("feb28")], on)[0].text).toBe("Birthday 28 February, turns 27");
    expect(upcomingBirthdays([born("mar1")], on)[0].text).toBe("Birthday 1 March, turns 27");
    // Across the year turn from a leap year's 29 February.
    expect(upcomingBirthdays([born("mar1")], new Date(2026, 1, 10))[0].text).toBe(
      "Birthday 1 March, turns 26",
    );
  });

  it("never lists anyone in Trash", () => {
    const today = new Date(2026, 3, 1);
    expect(
      upcomingBirthdays([row(1, "Kit", "--04-02", { trashed_at: "2026-03-30" })], today),
    ).toEqual([]);
  });
});

describe("the sort preference", () => {
  it("defaults to first name and remembers a choice", () => {
    expect(readPeopleSort()).toBe("First");
    writePeopleSort("RecentlyMet");
    expect(readPeopleSort()).toBe("RecentlyMet");
  });

  it("ignores a stored value it doesn't know", () => {
    localStorage.setItem("pm.people.sort", "Shoe size");
    expect(readPeopleSort()).toBe("First");
  });

  it("survives storage that throws", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readPeopleSort()).toBe("First");
    expect(() => writePeopleSort("Last")).not.toThrow();
    get.mockRestore();
    set.mockRestore();
  });
});

describe("starred first", () => {
  it("puts the starred people first and keeps the order inside each group", () => {
    const rows = [
      { id: 1, starred: false },
      { id: 2, starred: true },
      { id: 3, starred: false },
      { id: 4, starred: true },
      { id: 5, starred: false },
    ];
    expect(starredFirst(rows).map((r) => r.id)).toEqual([2, 4, 1, 3, 5]);
    // A new list: the one it was handed is left as it was.
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
    expect(starredFirst([])).toEqual([]);
  });

  it("is off until ticked, and remembers either answer", () => {
    expect(readStarredFirst()).toBe(false);
    writeStarredFirst(true);
    expect(localStorage.getItem("pm.people.starredFirst")).toBe("true");
    expect(readStarredFirst()).toBe(true);
    writeStarredFirst(false);
    expect(readStarredFirst()).toBe(false);
  });

  it("reads anything it didn't write as off, and survives storage that throws", () => {
    localStorage.setItem("pm.people.starredFirst", "yes");
    expect(readStarredFirst()).toBe(false);
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readStarredFirst()).toBe(false);
    expect(() => writeStarredFirst(true)).not.toThrow();
    get.mockRestore();
    set.mockRestore();
  });
});

describe("selection helpers", () => {
  const rows = [1, 2, 3, 4, 5].map((id) => ({ id }));
  it("takes a range in either direction, ends included", () => {
    expect(idsBetween(rows, 2, 4)).toEqual([2, 3, 4]);
    expect(idsBetween(rows, 4, 2)).toEqual([2, 3, 4]);
  });

  it("falls back to the one clicked with no anchor or a vanished one", () => {
    expect(idsBetween(rows, null, 3)).toEqual([3]);
    expect(idsBetween(rows, 99, 3)).toEqual([3]);
  });

  it("splits labels into those all carry and those only some do", () => {
    const a = row(1, "A", null, {
      labels: [
        { id: 1, name: "x" },
        { id: 2, name: "y" },
      ],
    });
    const b = row(2, "B", null, { labels: [{ id: 1, name: "x" }] });
    const { all, some } = labelCoverage([a, b]);
    expect([...all]).toEqual([1]);
    expect([...some]).toEqual([2]);
  });
});

describe("labelWords", () => {
  it("capitalises a predefined label whatever case it was stored in, and leaves any other alone", () => {
    expect(labelWords("home")).toBe("Home");
    expect(labelWords("Work")).toBe("Work");
    expect(labelWords("MOBILE")).toBe("Mobile");
    expect(labelWords(" mobile ")).toBe("Mobile");
    expect(labelWords("godmother")).toBe("godmother");
    expect(labelWords("Website")).toBe("Website");
    expect(labelWords("homeFax")).toBe("homeFax");
    expect(labelWords("")).toBe("");
  });
});

describe("errorWords", () => {
  it("shows the backend's sentence as it is, and never an Error's own text", () => {
    expect(errorWords("PM couldn't move them just now.")).toBe("PM couldn't move them just now.");
    // An Error could carry anything, a contact's value included: it never reaches the screen.
    expect(errorWords(new Error("ada@example.com"))).toBe("PM couldn't do that. Try again.");
    expect(errorWords("", "PM couldn't make that label. Try again.")).toBe(
      "PM couldn't make that label. Try again.",
    );
    expect(errorWords(undefined)).toBe("PM couldn't do that. Try again.");
  });
});

describe("foldName", () => {
  it("folds accents, case and spacing as the backend's fold_key does", () => {
    expect(foldName("Café")).toBe("cafe");
    expect(foldName("  Close   Friends ")).toBe(foldName("close friends"));
    expect(foldName("Cafe")).toBe(foldName("Café"));
    // A mark that changes the letter is kept, as in Rust: ば never folds into は.
    expect(foldName("ば")).not.toBe(foldName("は"));
  });
});
