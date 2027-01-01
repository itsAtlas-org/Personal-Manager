// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is asked, and what stands under it.

import { beforeAll, describe, expect, it } from "vitest";
import { BRITISH, setRegionLocale } from "../../../../src/kit/lib/region";
import { answerOf, cardsOf, dueNow, hintsOf, kindsOf, progressOf, questionOf } from "./cards";
import { dayOf, nextTime, reminders } from "./dates";
import { at, date, deck, fact, NOW, person, point } from "./testing";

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
  expect(progressOf(set)).toEqual({ sure: 0, all: 3 });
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
