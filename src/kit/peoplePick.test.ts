// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM tells a mod of the people somebody picked: read strictly, and said in words. Every person is invented.

import { afterEach, beforeEach, expect, it } from "vitest";

import { BRITISH, setRegionLocale } from "./lib/region";
import {
  factWords,
  type FactKind,
  partialDay,
  PeoplePickedError,
  type PickedFact,
  readPeoplePicked,
} from "./peoplePick";

beforeEach(() => setRegionLocale(BRITISH));
afterEach(() => setRegionLocale(null));

const fact = (kind: FactKind, over: Partial<PickedFact> = {}): PickedFact => ({
  ...{ kind, label: "", value: "", title: null, on: null },
  ...over,
});

it("reads what was picked, and leaves out what it doesn't know", () => {
  const work = fact("work", { value: "Fennel Bikes", title: "Product lead" });
  const ada = { key: "0f".repeat(16), name: "Ada Quist", facts: [work] };
  const tom = { key: null, name: "Tom Reed", facts: [] };
  expect(
    readPeoplePicked({
      people: [
        {
          ...ada,
          later: 1,
          facts: [
            { ...work, later: 1 },
            { ...work, kind: "star sign" },
          ],
        },
        tom,
      ],
      last: true,
    }),
  ).toEqual({ people: [ada, tom], last: true });
  for (const wrong of [
    null,
    { people: [ada] },
    { people: "x", last: true },
    { people: [{ ...ada, name: "" }], last: true },
    { people: [{ ...ada, key: 7 }], last: true },
    { people: [{ ...ada, facts: [{ kind: "work" }] }], last: true },
    { people: [{ ...ada, facts: [null] }], last: true },
  ]) {
    expect(() => readPeoplePicked(wrong)).toThrow(PeoplePickedError);
  }
});

it("says each thing by what it is about", () => {
  const said = (f: PickedFact) => {
    const { about, said } = factWords(f);
    return `${about}: ${said}`;
  };
  expect(
    [
      fact("work", { value: "Fennel Bikes", title: "Product lead" }),
      fact("work", { value: "Fennel Bikes" }),
      fact("toYou", { value: "close friend" }),
      fact("toYou", { value: "my old boss" }),
      fact("relation", { label: "sister", value: "Mara Quist" }),
      fact("relation", { value: "Mara Quist" }),
      fact("relationOf", { label: "Cousin", value: "Tom Reed" }),
      fact("nickname", { value: "Addie" }),
      fact("met", { value: "A boat trip", on: "2024-07" }),
      fact("met", { on: "2024" }),
      fact("lastMet", { value: "Design review", on: "2026-10-02" }),
      fact("location", { value: "Lisbon", on: "2026-05" }),
      fact("location", { value: "Lisbon" }),
      fact("school", { value: "Northgate College" }),
      fact("birthday", { on: "--02-29" }),
      fact("notes", { value: "Runs marathons." }),
    ].map(said),
  ).toEqual([
    "Work: Product lead, Fennel Bikes",
    "Work: Fennel Bikes",
    "To you: Close friend",
    "To you: my old boss",
    "Sister: Mara Quist",
    "Related to: Mara Quist",
    "To others: Cousin of Tom Reed",
    "Also called: Addie",
    "How you met: A boat trip, July 2024",
    "How you met: 2024",
    "You last met: 2 October 2026, Design review",
    "Lives in: Lisbon, since May 2026",
    "Lives in: Lisbon",
    "School: Northgate College",
    "Birthday: 29 February",
    "Your notes: Runs marathons.",
  ]);
  expect(partialDay("soon")).toBe("soon");
  expect(partialDay("1990-05-14")).toBe("14 May 1990");
});
