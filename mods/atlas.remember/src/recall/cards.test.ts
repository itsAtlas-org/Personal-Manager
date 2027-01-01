// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is asked, and what stands under it.

import { beforeAll, describe, expect, it } from "vitest";
import { BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import {
  answerOf,
  cardsOf,
  dueNow,
  hintsOf,
  kindsOf,
  missedOften,
  nameOf,
  progressOf,
  questionOf,
  shownOf,
  timesOf,
} from "./cards";
import { dayOf, nextTime, reminders } from "./dates";
import { outlook } from "./outlook";
import { at, date, deck, fact, gap, hidden, NOW, person, point, steps } from "./testing";
import { answered } from "./timing";
import type { Item } from "./types";

beforeAll(() => setRegionLocale(BRITISH));

const born = fact("birthday", "", { on: "1990-05-14" });
const asked = (set: ReturnType<typeof deck>) =>
  cardsOf(set).map((card) => [
    questionOf(card),
    answerOf(card)
      .map(({ said }) => said)
      .join("; "),
  ]);

describe("the questions", () => {
  it("asks about a person both ways, and for a birthday", () => {
    const ada = person("a", {
      facts: [fact("work", "Fennel Bikes", { title: "Product lead" }), born],
      note: "Keeps bees",
    });
    expect(asked(deck("s", [ada]))).toEqual([
      ["Who is Ada Quist?", "Product lead, Fennel Bikes; Keeps bees"],
      ["Who is this?", "Ada Quist"],
      ["When is Ada Quist's birthday?", "14 May 1990"],
    ]);
    const name = cardsOf(deck("s", [ada]))[1];
    expect(hintsOf(name).map(({ said }) => said)).toEqual([
      "Product lead, Fennel Bikes",
      "Keeps bees",
    ]);
    // The name alone is no question, and the birthday isn't given away by the others.
    expect(kindsOf(person("b", { facts: [] }))).toEqual([]);
    expect(kindsOf(person("b", { facts: [born] }))).toEqual(["birthday"]);
  });

  it("asks a point for what it says, or for its place in the talk", () => {
    const talk = deck(
      "t",
      [point("1", "Why now"), point("2", "The plan"), point("3", "Cost", "40")],
      {
        title: "Garden plan",
      },
    );
    expect(asked(talk)).toEqual([
      ["What comes first in “Garden plan”?", "Why now"],
      ["What comes after “Why now”?", "The plan"],
      ["Cost", "40"],
    ]);
  });

  it("asks a word both ways, a sentence by each gap, and a list as one", () => {
    const set = deck("s", [
      point("1", "a casa", "the house", { both: true }),
      gap("2", "[[Lima]] is in [[Peru|a country]]."),
      steps("3", "Mitosis, in order", ["Prophase", "Metaphase"]),
      point("4", "Repairs take three weeks", "", { place: "Front door" }),
    ]);
    expect(asked(set)).toEqual([
      ["a casa", "the house"],
      ["the house", "a casa"],
      ["____ is in Peru.", "Lima"],
      ["Lima is in ____ (a country).", "Peru"],
      ["Mitosis, in order", "1. Prophase; 2. Metaphase"],
      ["What stands here: Front door?", "Repairs take three weeks"],
    ]);
    // In a list, a sentence gives none of its words away.
    expect(nameOf(set.items[1])).toBe("____ is in ____.");
  });

  it("covers the part of a picture that is asked, and the others when they would tell", () => {
    const shown = (all: boolean, answered: boolean) => {
      const [, second] = cardsOf(deck("s", [hidden("1", ["Stem", "Leaf", "Root"], { all })]));
      const picture = shownOf(second, answered);
      return [picture?.asked?.label, picture?.covered.map(({ label }) => label).sort()];
    };
    expect(shown(false, false)).toEqual(["Leaf", ["Leaf"]]);
    expect(shown(false, true)).toEqual(["Leaf", []]);
    expect(shown(true, false)).toEqual(["Leaf", ["Leaf", "Root", "Stem"]]);
    expect(shown(true, true)).toEqual(["Leaf", ["Root", "Stem"]]);
  });

  it("asks when a day is", () => {
    expect(asked(deck("d", [date("1", "Passport runs out", "2028-01-31")]))).toEqual([
      ["When is it: Passport runs out?", "31 January 2028"],
    ]);
  });
});

it("what is due leaves out what was stopped and sets that are over, and keeps the two ways apart", () => {
  const gone = deck("old", [point("9", "Old")], { when: { start: "2027-02-01", allDay: true } });
  const set = deck("a", [
    person("p"),
    point("1", "One", "1"),
    point("2", "Two", "2", { stopped: true }),
  ]);
  expect(dueNow([gone, set], NOW).map(({ item, kind }) => `${item.id} ${kind}`)).toEqual([
    "p who",
    "1 back",
    "p name",
  ]);
  expect(progressOf(set)).toEqual({ sure: 0, some: 0, none: 3, all: 3 });
});

it("of what waits, asks first what is needed within a week", () => {
  const on = (day: string) => ({ when: { start: day, allDay: true } });
  const sets = [
    deck("far", [point("1", "One", "1")], on("2027-05-01")),
    deck("good", [point("2", "Two", "2")]),
    deck("friday", [point("3", "Three", "3")], on("2027-03-05")),
    deck("thursday", [point("4", "Four", "4")], on("2027-03-04")),
  ];
  expect(dueNow(sets, NOW).map(({ item }) => item.id)).toEqual(["4", "3", "1", "2"]);
});

describe("new questions", () => {
  const many = (count: number, more = {}) =>
    deck(
      "a",
      Array.from({ length: count }, (_, n) => point(`p${n}`, `Q${n}`, `A${n}`)),
      {
        perDay: 3,
        ...more,
      },
    );
  /** How many come on each of the next days, today first. */
  const byDay = (set: ReturnType<typeof deck>, now = NOW) =>
    outlook(timesOf(set, now), [set], now).map(({ count }) => count);

  it("come only so many a day, and the others on the mornings after", () => {
    expect(byDay(many(8)).slice(0, 4)).toEqual([3, 3, 2, 0]);
    expect(dueNow([many(8)], NOW).map(({ item }) => item.id)).toEqual(["p0", "p1", "p2"]);
  });

  it("count those that were begun today already", () => {
    const set = many(8);
    const [first, ...rest] = set.items as [Item, ...Item[]];
    const ask = answered(first.asks.back as NonNullable<typeof first.asks.back>, "knew", NOW);
    const begun = { ...set, items: [{ ...first, asks: { back: ask } } as Item, ...rest] };
    expect(dueNow([begun], NOW).map(({ item }) => item.id)).toEqual(["p1", "p2"]);
    expect(dueNow([begun], at(3, 8)).filter(({ item }) => item.id !== "p0")).toHaveLength(3);
  });

  it("come faster when the day they are for would be there first", () => {
    const test = { start: new Date(at(5, 9)).toISOString(), allDay: false };
    // The last look is on the evening of the 4th: three days for eight.
    expect(byDay(many(8, { when: test })).slice(0, 4)).toEqual([3, 3, 2, 0]);
    expect(byDay(many(30, { when: test })).slice(0, 4)).toEqual([10, 10, 10, 0]);
  });

  it("begin with one of each thing, before the other way round", () => {
    const both = ["a", "b"].map((id) => point(id, id, `${id}!`, { both: true }));
    const set = deck("s", [...both, point("c", "c", "c!")], { perDay: 3 });
    expect(dueNow([set], NOW).map(({ item, kind }) => item.id + kind)).toEqual([
      "aback",
      "bback",
      "cback",
    ]);
  });

  it("leave room for the other way round in a set that is needed soon", () => {
    const test = { start: new Date(at(5, 9)).toISOString(), allDay: false };
    const soon = deck("s", [point("a", "a", "a!", { both: true })], { when: test });
    const some = many(2);
    expect(dueNow([some, soon], NOW).map(({ item, kind }) => item.id + kind)).toEqual([
      "aback",
      "afront",
      "p0back",
      "p1back",
    ]);
  });
});

it("the next two weeks count each question once, and name the sets that get a last look", () => {
  const test = { start: "2027-03-06", allDay: true };
  const set = deck("t", [point("1", "a", "b"), point("2", "c", "d")], {
    when: test,
    title: "Test",
  });
  const days = outlook(timesOf(set, NOW), [set], NOW);
  expect(days).toHaveLength(14);
  expect(days[0]).toEqual({ day: "2027-03-02", count: 2, last: [] });
  expect(days.filter(({ last }) => last.length > 0)).toEqual([
    { day: "2027-03-05", count: 0, last: ["Test"] },
  ]);
});

it("what was forgotten eight times is pointed out", () => {
  const often = (missed: number) => {
    const item = point("1", "a", "b");
    const ask = item.asks.back as NonNullable<typeof item.asks.back>;
    return missedOften([deck("s", [{ ...item, asks: { back: { ...ask, missed } } } as Item])]);
  };
  expect(often(7)).toEqual([]);
  expect(often(8)).toHaveLength(1);
});

describe("the days", () => {
  it("finds the next time a day comes round", () => {
    expect(nextTime("1990-05-14", true, "2027-03-02")).toBe("2027-05-14");
    expect(nextTime("--03-02", true, "2027-03-02")).toBe("2027-03-02");
    expect(nextTime("--03-01", true, "2027-03-02")).toBe("2028-03-01");
    expect(nextTime("2000-02-29", true, "2027-01-02")).toBe("2027-02-28");
    expect(nextTime("2000-02-29", true, "2028-01-02")).toBe("2028-02-29");
    expect(nextTime("2027-03-01", false, "2027-03-02")).toBe(null);
    expect(nextTime("1990-05", true, "2027-03-02")).toBe(null);
  });

  it("lists them soonest first, without the one that was put away", () => {
    const ada = person("a", { facts: [born] });
    const set = deck("s", [
      ada,
      date("1", "Fair", "2027-03-20"),
      date("2", "Gone", "2027-01-01"),
      date("3", "Seen", "2027-03-10", { seen: "2027-03-10" }),
      point("4", "Not a day"),
    ]);
    expect(reminders([set], NOW).map(({ item, day }) => [item.id, day])).toEqual([
      ["1", "2027-03-20"],
      ["a", "2027-05-14"],
    ]);
    // Put away for this year, it is there again for the next.
    const seen = { ...ada, seen: "2027-05-14" } as typeof ada;
    expect(reminders([deck("s", [seen])], at(1, 7, 6))[0].day).toBe(dayOf(ada, "2027-06-01"));
  });
});
