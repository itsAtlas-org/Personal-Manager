// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading people's places from PM, and what the page calls each. Everybody here is invented.

import { afterEach, describe, expect, it } from "vitest";
import { fakeMapData } from "../../../../src/kit/fakeMapData";
import { PAUSE_MS } from "../map/tiles";
import { memoryPm, place, refuse, spot, testClock } from "../testing";
import {
  Numbering,
  PRECISION_WORDS,
  countryName,
  findSpot,
  labelOf,
  lineOf,
  placeWords,
  readPlaces,
  sinceOf,
  unplaced,
  whoseWords,
} from "./people";
import { CODE, PmAnswerError, connectPm, type Place } from "./pm";

afterEach(() => connectPm(null));

/** So many invented people, one address each. */
const town = (count: number): Place[] =>
  Array.from({ length: count }, (_, i) =>
    place({ person: `p${i}`, id: `a${i}`, name: `Person ${i}` }),
  );

describe("reading everybody's places", () => {
  it("goes through every page PM has, and has each row once", async () => {
    const map = fakeMapData({ places: town(1201) });
    const pm = await memoryPm({ map });
    const places = await readPlaces(() => true, testClock().clock);
    expect(places?.map(({ id }) => id).sort()).toEqual(
      town(1201)
        .map(({ id }) => id)
        .sort(),
    );
    const asked = pm.of("people.places") as { cursor?: string }[];
    expect(asked).toHaveLength(3);
    expect(asked[0]).toEqual({});
    expect(asked.slice(1).every(({ cursor }) => typeof cursor === "string")).toBe(true);
  });

  it("keeps the newer of two that are the same row", async () => {
    const pages = [
      { places: [place(), place({ id: "a2" })], next: "2" },
      { places: [place({ name: "Wren Birch" })], next: null },
    ];
    await memoryPm({ answers: { "people.places": () => pages.shift() } });
    const places = await readPlaces(() => true, testClock().clock);
    expect(places?.map(({ id, name }) => [id, name])).toEqual([
      ["a1", "Wren Birch"],
      ["a2", "Wren Alder"],
    ]);
  });

  it("stops as soon as nobody wants them", async () => {
    let isWanted = true;
    const map = fakeMapData({ places: town(1201) });
    const pm = await memoryPm({ map });
    const reading = readPlaces(
      () => isWanted,
      testClock().clock,
      () => (isWanted = false),
    );
    expect(await reading).toBeNull();
    expect(pm.of("people.places")).toHaveLength(1);
  });

  it("waits a little when PM says it is asked too fast, and gives up in the end", async () => {
    let refusals = 2;
    const pm = await memoryPm({
      answers: {
        "people.places": () =>
          refusals-- > 0 ? refuse(CODE.tooFast) : { places: [place()], next: null },
      },
    });
    const { clock, advance } = testClock();
    const reading = readPlaces(() => true, clock);
    await pm.quiet();
    expect(pm.of("people.places")).toHaveLength(1);
    for (const count of [2, 3]) {
      advance(PAUSE_MS);
      await pm.quiet();
      expect(pm.of("people.places")).toHaveLength(count);
    }
    expect(await reading).toHaveLength(1);

    refusals = 99;
    const never = expect(readPlaces(() => true, clock)).rejects.toMatchObject({
      code: CODE.tooFast,
    });
    for (let i = 0; i < 10; i += 1) {
      await pm.quiet();
      advance(PAUSE_MS);
    }
    await never;
    expect(pm.of("people.places").length).toBeLessThan(12);
  });

  it("refuses an answer it can't use, and a list that leads nowhere but back to itself", async () => {
    const pm = await memoryPm({ answers: { "people.places": { places: [{}], next: null } } });
    await expect(readPlaces(() => true, testClock().clock)).rejects.toBeInstanceOf(PmAnswerError);
    pm.answer("people.places", { places: [place()], next: "same" });
    await expect(readPlaces(() => true, testClock().clock)).rejects.toBeInstanceOf(PmAnswerError);
    expect(pm.of("people.places")).toHaveLength(3);
  });
});

describe("the list", () => {
  const PLACES = [
    place({ person: "p2", id: "x", name: "ada Brook", label: "work" }),
    place({ person: "p1", id: "n", name: "Ada brook", kind: "now", label: "" }),
    place({ person: "p1", id: "w", name: "Ada Brook", label: "Work" }),
    place({ person: "p1", id: "h", name: "Ada Brook", label: "HOME " }),
    place({ person: "p1", id: "o", name: "Ada Brook", label: "The boat" }),
    place({ person: "p0", id: "z", name: "Zeb Quill" }),
    place({ person: "p3", id: "e", name: "Émile Alder" }),
  ];

  it("is by name, with each person's own places together, home first and now last", () => {
    expect(new Numbering().give(PLACES).map(({ id }) => id)).toEqual([
      ...["h", "w", "o", "n", "x"],
      ...["e", "z"],
    ]);
  });

  it("tells home and work however they are written, and calls everything else other", () => {
    const groups = new Numbering().give(PLACES).map(({ id, group }) => [id, group]);
    expect(Object.fromEntries(groups)).toEqual({
      ...{ h: "home", w: "work", o: "other", n: "now" },
      ...{ x: "work", z: "home", e: "home" },
    });
  });

  it("has the one that PM means by its three keys, and none for any two of them", () => {
    const key = { person: "p1", kind: "address", id: "7" } as const;
    const others = [{ person: "p2" }, { id: "8" }, { kind: "now" as const }];
    const spots = [...others, {}].map((over, n) => spot({ ...key, ...over, n }));
    expect(findSpot(spots, key)?.n).toBe(3);
    expect(findSpot(spots.slice(0, 3), key)).toBeUndefined();
  });

  it("keeps the number of whoever stays, and gives nobody the number of one who went", () => {
    const numbering = new Numbering();
    const numbers = (places: Place[]) =>
      Object.fromEntries(numbering.give(places).map(({ id, n }) => [id, n]));
    const [a, b, c] = ["a", "b", "c"].map((id) => place({ id }));
    const before = numbers([a, b]);
    const after = numbers([c, b]);
    expect(after.b).toBe(before.b);
    expect(Object.values(before)).not.toContain(after.c);
    // Whoever comes back is somebody new, as is everybody once the page has let go of them.
    expect(numbers([a, b]).a).not.toBe(before.a);
    numbering.forget();
    expect(numbers([b]).b).not.toBe(before.b);
  });
});

describe("the words", () => {
  it("say what a place is to its person", () => {
    const words = (label: string, group: "home" | "work" | "other" | "now") =>
      labelOf(spot({ label, group }));
    expect([
      words("home", "home"),
      words("WORK", "work"),
      words(" The boat ", "other"),
      words("", "other"),
      words("", "now"),
      words("Staying with a friend", "now"),
    ]).toEqual([
      ...["Home", "Work", "The boat", "Address"],
      ...["Now", "Now: Staying with a friend"],
    ]);
  });

  it("count people, and what they have only where somebody has more than one", () => {
    const some = (...rows: [person: string, kind?: Place["kind"]][]) =>
      rows.map(([person, kind = "address"], n) => spot({ n, person, kind }));
    expect(whoseWords(some(["a"]))).toBe("1 person");
    expect(whoseWords(some(["a"], ["b"], ["c"], ["d"], ["e"]))).toBe("5 people");
    const five = some(["a"], ["a"], ["b"], ["c"], ["c"]);
    expect(whoseWords(five)).toBe("3 people, 5 addresses");
    // Where somebody is now is no address.
    expect(whoseWords([...five.slice(1), ...some(["a", "now"])])).toBe("3 people, 5 places");
    expect(whoseWords(some(["a"], ["a", "now"]))).toBe("1 person, 2 places");
    expect(whoseWords(some(["a", "now"], ["b", "now"]))).toBe("2 people");
    expect(placeWords(five)).toEqual(["address", "addresses"]);
  });

  it("have an address on one line where there is room for one", () => {
    expect(lineOf(place({ text: "3 Gull Steps\r\n Larkhaven \n\nMerrow Isle\n" }))).toBe(
      "3 Gull Steps, Larkhaven, Merrow Isle",
    );
  });

  it("have dates the way PM writes them, with as much of them as there is", () => {
    const since = (date: string | null) => sinceOf(place({ kind: "now", since: date }));
    expect([since("2026-11-24"), since("2026-11"), since("2026"), since(null)]).toEqual([
      ...["Since 24-11-2026", "Since 11-2026", "Since 2026"],
      null,
    ]);
  });

  it("say how exact a pin is, each its own way", () => {
    expect(new Set(Object.values(PRECISION_WORDS)).size).toBe(4);
  });

  it("name a country, or say its code where it has no name", () => {
    expect(countryName("GB")).toBe("United Kingdom");
    expect(countryName("no such")).toBe("no such");
  });

  it("group who couldn't be placed by the list that would help, and leave those with none for last", () => {
    const at = (n: number, needs: string | null, position: Place["position"] = null) =>
      spot({ n, needs, position });
    const groups = unplaced([
      ...[at(1, null), at(2, null), at(3, null)],
      ...[at(4, "FR"), at(5, "GB"), at(6, "GB")],
      at(7, null, { lat: 35, lon: -30, precision: "town" }),
    ]);
    expect(groups.map(({ country, spots }) => [country, spots.map(({ n }) => n)])).toEqual([
      ["GB", [5, 6]],
      ["FR", [4]],
      [null, [1, 2, 3]],
    ]);
  });
});
