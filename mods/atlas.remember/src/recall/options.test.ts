// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The answers to choose from: the right one once, wrong ones of the same kind, and none of it given away.

import { describe, expect, it } from "vitest";
import { partialDay } from "../../../../src/kit/peoplePick";
import { cardsOf, type Card } from "./cards";
import { daysNear, optionsFor, OPTIONS_MOST } from "./options";
import { date, deck, fact, gap, hidden, person, point, steps } from "./testing";
import type { AskKind, Deck } from "./types";

const cardOf = (decks: readonly Deck[], id: string, kind: AskKind): Card =>
  decks.flatMap(cardsOf).find((card) => card.item.id === id && card.kind === kind) as Card;
const options = (decks: readonly Deck[], id: string, kind: AskKind = "back") =>
  optionsFor(cardOf(decks, id, kind), decks);

describe("options", () => {
  it("has the right one once, among others of the same set, and the same ones each time it is drawn", () => {
    const many = Array.from({ length: 12 }, (_, n) => point(`p${n}`, `Q${n}`, `Answer ${n}`));
    const decks = [deck("a", many)];
    const all = many.map(({ id }) => options(decks, id));
    for (const [at, some] of all.entries()) {
      expect(some).toHaveLength(OPTIONS_MOST);
      expect(some?.filter((one) => one === `Answer ${at}`)).toHaveLength(1);
      expect(new Set(some).size).toBe(OPTIONS_MOST);
    }
    expect(all).toEqual(many.map(({ id }) => options(decks, id)));
    // The right one has no place of its own.
    expect(new Set(all.map((some, at) => some?.indexOf(`Answer ${at}`))).size).toBeGreaterThan(2);
  });

  it("takes from other sets what its own lacks, and never the same answer twice", () => {
    const own = deck("a", [point("p1", "2 + 2", "Four"), point("p2", "3 + 1", "four ")]);
    expect(options([own], "p1")).toBe(null);
    const other = deck("b", [
      point("p3", "1 + 1", "Two"),
      point("p4", "Talk"),
      point("p5", "5", "5"),
    ]);
    expect(options([own, other], "p1")?.sort()).toEqual(["5", "Four", "Two"]);
  });

  it("leaves other sets out while its own has enough", () => {
    const own = ["A", "B", "C", "D", "E"].map((back, n) => point(`p${n}`, `Q${n}`, back));
    const other = Array.from({ length: 9 }, (_, n) => point(`x${n}`, `X${n}`, `${n}`));
    const decks = [deck("a", own), deck("b", other)];
    for (const { id } of own) expect(options(decks, id)?.join("")).toMatch(/^[A-E]{4}$/);
  });

  it("asks for a place in a talk among its points, without the one the question names", () => {
    const talk = deck(
      "a",
      ["Hello", "Why", "How", "Thanks"].map((front, n) => point(`p${n}`, front)),
    );
    const other = deck("b", [point("x", "Elsewhere")]);
    expect(options([talk, other], "p2")?.sort()).toEqual(["Hello", "How", "Thanks"]);
  });

  it("gives other names for a name, and nothing for all there is to know of somebody", () => {
    const named = ["Ada Quist", "Ben Moor", "Cleo Park"].map((name, n) =>
      person(`h${n}`, { name }),
    );
    const decks = [deck("a", [...named, point("p1", "Q", "A")])];
    expect(options(decks, "h0", "name")?.sort()).toEqual(["Ada Quist", "Ben Moor", "Cleo Park"]);
    expect(options(decks, "h0", "who")).toBe(null);
  });

  it("takes gaps for a gap, parts for a part, and questions for the other way round", () => {
    const set = deck("a", [
      gap("g1", "[[Lima]] is in [[Peru]]."),
      gap("g2", "[[Quito]] is in [[Ecuador]]."),
      hidden("h1", ["Stem", "Leaf", "Root", ""]),
      steps("s1", "In order", ["One", "Two"]),
      ...["casa", "gato", "rua"].map((word, n) =>
        point(`p${n}`, word, `English ${n}`, { both: true }),
      ),
    ]);
    // The other gap of the same sentence stands in the question.
    expect(options([set], "g1", "gap-1")?.sort()).toEqual(["Ecuador", "Lima", "Quito"]);
    expect(options([set], "h1", "box-2")?.sort()).toEqual(["Leaf", "Root", "Stem"]);
    expect(options([set], "h1", "box-4")).toBe(null);
    expect(options([set], "s1", "steps")).toBe(null);
    expect(options([set], "p0", "front")?.sort()).toEqual(["casa", "gato", "rua"]);
  });

  it("gives days near a day, with as much of them known", () => {
    const born = person("h1", { facts: [fact("birthday", "", { on: "--02-29" })] });
    const decks = [deck("a", [born, date("d1", "Spring fair", "2027-03-05")])];
    for (const [id, kind, on] of [
      ["h1", "birthday", "--02-29"],
      ["d1", "when", "2027-03-05"],
    ] as const) {
      const some = options(decks, id, kind);
      expect(some).toHaveLength(OPTIONS_MOST);
      expect(some).toContain(partialDay(on));
    }
    expect(daysNear("--02-29")).toContain("--03-04");
    expect(daysNear("2027-03-05")).toContain("2027-02-28");
    expect(daysNear("1990")).toContain("1989");
    expect(daysNear("1990-01")).toContain("1989-12");
    expect(daysNear("soon")).toEqual([]);
  });
});
