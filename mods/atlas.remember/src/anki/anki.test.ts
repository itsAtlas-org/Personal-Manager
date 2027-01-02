// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Decks that Anki itself wrote (26.11, with made-up words), in its older shape and in the one of today, and its table of
// words. Both decks hold the same, so both have to become the same.

import { beforeAll, describe, expect, it } from "vitest";
import { makeZip } from "../../../../src/kit/lib/testZip";
import { foundIn, gapsOf } from "./cards";
import { inParts, signatureOf, type Found } from "./found";
import { AnkiError, openAnki } from "./package";
import { openDatabase } from "./sqlite";
import { foundInTable, wordsOf } from "./table";
import { render } from "./template";

const FILES = import.meta.glob("./testdata/*.apkg", {
  query: "?url&inline",
  import: "default",
  eager: true,
}) as Record<string, string>;
const fileOf = (name: string): Blob => {
  const [, data] = FILES[`./testdata/${name}`].split(",");
  return new Blob([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))]);
};
/** The day the decks were written. */
const NOW = new Date(2027, 0, 1, 12).getTime();

async function foundOf(name: string): Promise<Found> {
  let n = 0;
  const found = await foundIn(await openAnki(fileOf(name)), {
    now: NOW,
    newId: () => `pic${(n += 1)}`,
    onProgress: () => {},
    stopped: () => false,
  });
  if (found === null) throw new Error("stopped");
  return found;
}

describe.each(["old.apkg", "new.apkg"])("a deck from Anki, %s", (name) => {
  let found: Found;
  beforeAll(async () => {
    found = await foundOf(name);
  });
  const cards = (title: string) => found.sets.find((set) => set.title === title)?.cards ?? [];

  it("becomes a set for each deck, with its cards as plain words", () => {
    expect(found.sets.map(({ title, cards }) => [title, cards.length])).toEqual([
      ["Portuguese", 4],
      ["School: Biology", 6],
    ]);
    expect(cards("School: Biology")[0].draft).toMatchObject({
      kind: "point",
      front: "What does the mitochondrion do?",
      back: "It makes the energy\nthe cell uses & needs",
      both: false,
    });
    expect(cards("Portuguese").map(({ draft }) => draft)).toMatchObject([
      // Two cards that are each other's other way round are one, asked both ways.
      { front: "a casa", back: "the house", both: true },
      { front: "Listen", back: "hello" },
      { front: "two", back: "dois" },
      { front: "the dog", back: "o cão", both: true },
    ]);
  });

  it("keeps a sentence with gaps as one, and takes gaps in gaps card by card", () => {
    const [, gap, one, two] = cards("School: Biology").map(({ draft }) => draft);
    expect(gap).toMatchObject({
      kind: "gap",
      text: "Plants take in [[1#carbon dioxide|a gas]] and [[2#water]].",
      hook: "Think of a greenhouse",
    });
    expect([one, two]).toMatchObject([
      { front: "Nested […]", back: "Nested one two" },
      { front: "Nested one […]", back: "Nested one two" },
    ]);
  });

  it("brings pictures, and what is hidden in them", async () => {
    const [, , , , cell, leaf] = cards("School: Biology").map(({ draft }) => draft);
    expect(cell).toMatchObject({ kind: "point", front: "", back: "A red blood cell" });
    if (cell.kind !== "point" || leaf.kind !== "hidden") throw new Error("other kinds");
    const names = [cell.frontPicture ?? "", leaf.picture].map((id) => found.pictures.get(id));
    expect(names).toEqual(["réd cell.png", "leaf.png"]);
    const file = await openAnki(fileOf(name));
    for (const one of names) {
      const bytes = await file.media(one ?? "");
      expect(Array.from(bytes?.subarray(1, 4) ?? [])).toEqual([0x50, 0x4e, 0x47]);
    }
    expect(await file.media("another.png")).toBe(null);
    expect(leaf).toMatchObject({
      title: "Parts of a leaf",
      hook: "From the outside in",
      all: true,
    });
    expect(
      leaf.boxes.map(({ n, x, y, w, h }) => [n, x, y, w, h].map((v) => +v.toFixed(3))),
    ).toEqual([
      [1, 0.1, 0.2, 0.3, 0.4],
      [2, 0.5, 0.5, 0.2, 0.4],
      [3, 0.7, 0.1, 0.2, 0.2],
    ]);
  });

  it("says what stays behind: a card that is only a sound", () => {
    expect(found).toMatchObject({ onlySound: 1, noSound: 1, empty: 0, noPicture: 0 });
  });

  it("knows when each comes back, and what was set aside", () => {
    const [mitochondrion, plants] = cards("School: Biology");
    expect(mitochondrion.asks.back).toMatchObject({
      step: 3,
      due: new Date(2027, 0, 5, 7).getTime(),
      missed: 2,
      trace: { stability: 10 },
    });
    expect(plants.stopped).toBe(true);
    const [casa] = cards("Portuguese");
    expect(casa.stopped).toBe(false);
    expect(casa.asks.back?.trace).toMatchObject({ stability: 42.5, difficulty: 6.25 });
    // The other way round was never learnt there.
    expect(casa.asks.front).toBe(undefined);
  });
});

describe("a file that is no deck", () => {
  const faultOf = async (bytes: BlobPart): Promise<unknown> =>
    openAnki(new Blob([bytes])).then(
      () => null,
      (error: unknown) => (error instanceof AnkiError ? error.fault : error),
    );

  const zip = (files: Record<string, string>) => makeZip(files, { stored: true });
  it("is told from a damaged one", async () => {
    expect(await faultOf("words")).toBe("not-anki");
    expect(await faultOf(await zip({ "a.txt": "words" }))).toBe("not-anki");
    expect(await faultOf(await zip({ "collection.anki2": "words" }))).toBe("damaged");
  });

  it("ends in an error wherever it is damaged, and never in a loop", async () => {
    const file = fileOf("old.apkg");
    const { zipBytes, zipEntries } = await import("../../../../src/kit/lib/zip");
    const [entry] = await zipEntries(file, (one) => one === "collection.anki21");
    const whole = await zipBytes(file, entry, 1e9);
    if (whole === null) throw new Error("no database");
    const readAll = (bytes: Uint8Array) => {
      const db = openDatabase(bytes);
      return ["col", "notes", "cards"].map((table) => [...db.rows(table)].length);
    };
    expect(readAll(whole)).toEqual([1, 10, 16]);
    let seed = 7;
    for (let round = 0; round < 400; round += 1) {
      const bytes = whole.slice(
        0,
        round % 5 === 0 ? whole.length - 4096 * (round % 30) : undefined,
      );
      for (let n = 0; n < 20; n += 1) {
        seed = (seed * 48_271) % 2_147_483_647;
        bytes[seed % bytes.length] = seed >> 8;
      }
      try {
        readAll(bytes);
      } catch (error) {
        expect((error as Error).message).toBe("damaged");
      }
    }
  });
});

describe("templates", () => {
  const fields = new Map([
    ["Front", "cat"],
    ["Note", "<br>"],
    ["Text", "{{c1::one}} and {{c2::two::hint}}"],
  ]);
  it("show a part only when its field says something", () => {
    const show = (text: string) => render(text, { fields, cloze: null }, false);
    expect(show("{{#Front}}a{{/Front}}{{#Note}}b{{/Note}}{{^Note}}c{{/Note}}")).toBe("ac");
    expect(show("{{#Note}}{{#Front}}x{{/Front}}{{/Note}}{{ Front }}{{type:Front}}")).toBe("cat");
    expect(show("<!-- {{Front}} -->{{hint:Front}}")).toBe("cat");
  });
  it("hide the gap that is asked", () => {
    const side = (isAnswer: boolean) => render("{{cloze:Text}}", { fields, cloze: 2 }, isAnswer);
    expect([side(false), side(true)]).toEqual(["one and [hint]", "one and two"]);
  });
  it("leave a gap to the cards where Remember couldn't write it", () => {
    expect(gapsOf("{{c1::a}} {{c1::b}}")).toBe("[[1#a]] [[1#b]]");
    expect(gapsOf("{{c1::list[0]}}")).toBe(null);
    expect(gapsOf("{{c1,2::a}}")).toBe(null);
    expect(gapsOf("no gap")).toBe(null);
  });
});

describe("a table of words", () => {
  const drafts = (found: Found) => found.sets.flatMap(({ cards }) => cards.map((one) => one.draft));

  it("is Anki's, with its decks and kinds", () => {
    const text = [
      "#separator:tab",
      "#html:true",
      "#guid column:1",
      "#notetype column:2",
      "#deck column:3",
      "#tags column:6",
      "#a\tBasic (and reversed card)\tPortuguese\ta casa\t<b>the</b> house\twords",
      'b\tCloze\tSchool::Biology\tPlants need {{c1::water}}.\t"Think of ""a desert"""\t',
      "c\tBasic\tPortuguese\t[sound:x.mp3]\tbye\t",
    ].join("\n");
    const found = foundInTable(text, "notes");
    expect(found.sets.map(({ title }) => title)).toEqual(["Portuguese", "School: Biology"]);
    expect(drafts(found)).toMatchObject([
      { kind: "point", front: "a casa", back: "the house", both: true },
      { kind: "gap", text: "Plants need [[1#water]].", hook: 'Think of "a desert"' },
    ]);
    expect(found.onlySound).toBe(1);
  });

  it("is anybody else's, whatever stands between the two sides", () => {
    for (const sign of ["\t", ";", ","]) {
      const found = foundInTable(
        `\uFEFFdog${sign}o c\u00e3o${sign}an animal\r\ncat${sign}o gato\r\nalone`,
        "Words",
      );
      expect(found.sets[0].title).toBe("Words");
      expect(drafts(found)).toMatchObject([
        { front: "dog", back: "o c\u00e3o", hook: "an animal" },
        { front: "cat", back: "o gato" },
      ]);
      expect(found.empty).toBe(1);
    }
    expect(drafts(foundInTable("1 < 2\ttrue", "x"))).toMatchObject([{ front: "1 < 2" }]);
  });

  it("is read however it was written, and a picture is none", () => {
    const bytes = (...all: number[]) => Uint8Array.from(all);
    expect(wordsOf(bytes(0xff, 0xfe, 0xe3, 0, 9, 0))).toBe("\u00e3\t");
    expect(wordsOf(bytes(0xfe, 0xff, 0, 0xe3, 0, 9))).toBe("\u00e3\t");
    expect(wordsOf(bytes(0xc3, 0xa3, 9))).toBe("\u00e3\t");
    expect(wordsOf(bytes(0xe3, 9))).toBe("\u00e3\t");
    expect(wordsOf(bytes(0x89, 0x50, 0x4e, 0x47, 0, 0))).toBeNull();
  });

  it("comes as several sets when it has more cards than one holds", () => {
    const lines = Array.from({ length: 20_001 }, (_, n) => `q${n}\ta${n}`).join("\n");
    const { sets } = foundInTable(lines, "Words");
    const parts = inParts(sets);
    expect(parts.map(({ title, cards }) => [title, cards.length])).toEqual([
      ["Words (1)", 9000],
      ["Words (2)", 9000],
      ["Words (3)", 2001],
    ]);
    expect(parts.flatMap(({ cards }) => cards)).toEqual(sets[0].cards);
    expect(inParts(parts)).toEqual(parts);
  });

  it("knows a card that is here already by what it says", () => {
    const [one, same, other] = drafts(foundInTable("a\tb\na\tb\na\tc", "x")).map(signatureOf);
    expect(same).toBe(one);
    expect(other).not.toBe(one);
  });
});
