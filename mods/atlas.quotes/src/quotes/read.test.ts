// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading a pasted list, and that what comes out of it keeps the rules PM holds a line to.

import { describe, expect, it } from "vitest";
import limitsRs from "../../../../src-tauri/src/mods/api/limits.rs?raw";
import {
  AUTHOR_MOST,
  QUOTES_MOST,
  TEXT_MOST,
  problemOf,
  readPasted,
  readQuotes,
  tidy,
  writeQuotes,
} from "./read";

const read = (raw: string) => readPasted(raw).quotes.map((q) => [q.text, q.author]);

describe("readPasted", () => {
  it("takes one on each line, with the author after any kind of dash", () => {
    expect(
      read(
        [
          "Small steps count. \u2014 A. Walker",
          "Rest is work too \u2013 Someone Else",
          "",
          "Begin - Mx. Example",
          "Ask twice -- Old saying",
          "\u201cNo space\u201d\u2014Anon",
          "Nobody said this",
        ].join("\r\n"),
      ),
    ).toEqual([
      ["Small steps count.", "A. Walker"],
      ["Rest is work too", "Someone Else"],
      ["Begin", "Mx. Example"],
      ["Ask twice", "Old saying"],
      ["\u201cNo space\u201d", "Anon"],
      ["Nobody said this", ""],
    ]);
  });

  it("leaves a dash that is part of the quote alone", () => {
    for (const line of [
      "Be bold \u2014 always.",
      "Well-made things last",
      "One thing \u2014 and only one",
      "Do it \u2014 Then do it again.",
    ]) {
      expect(read(line)).toEqual([[line, ""]]);
    }
    // The last dash is the author's.
    expect(read("Go \u2014 or stay \u2014 Someone")).toEqual([["Go \u2014 or stay", "Someone"]]);
    expect(read("Keep going \u2014 Martin Example Jr.")).toEqual([
      ["Keep going", "Martin Example Jr."],
    ]);
  });

  it("takes a list's marks off, and an author on the next line", () => {
    expect(
      read("1. First\n\u2014 Someone\n- Second\n\u2022 Third\n\u2014 One\n\u2014 Two"),
    ).toEqual([
      ["First", "Someone"],
      ["Second", ""],
      ["Third", "One"],
      ["\u2014 Two", ""],
    ]);
  });

  it("gives a line back that is too long, as it was", () => {
    const long = `${"word ".repeat(50)}end`;
    expect(readPasted(`Short\n${long}\nAlso short`)).toEqual({
      quotes: [
        { text: "Short", author: "" },
        { text: "Also short", author: "" },
      ],
      left: [long],
    });
  });
});

describe("one line", () => {
  it("is what PM would keep of it", () => {
    expect(tidy(" a\tb\u200bc\u202e d\u{e0041} \u{1f469}\u200d\u{1f4bb}\u00a0")).toBe(
      "a bc d \u{1f469}\u200d\u{1f4bb}",
    );
    expect(tidy(`a${"\u0301".repeat(9)}b`)).toBe(`a${"\u0301".repeat(4)}b`);
    expect(tidy("\u3164\u200d")).toBe("");
  });

  it("is counted as PM counts it", () => {
    const text = "\u{1f642}".repeat(TEXT_MOST);
    expect(problemOf({ text, author: "" })).toBeNull();
    expect(problemOf({ text: `${text}x`, author: "" })).toMatch(/200/);
    expect(problemOf({ text: "x", author: "y".repeat(AUTHOR_MOST + 1) })).toMatch(/80/);
    expect(problemOf({ text: "", author: "y" })).toBeTruthy();
  });

  it("is held to PM's own limits", () => {
    const limit = (name: string) =>
      Number(new RegExp(`${name}: usize = (\\d+);`).exec(limitsRs)?.[1]);
    expect(TEXT_MOST).toBe(limit("FOCUS_TEXT_MAX_CHARS"));
    expect(AUTHOR_MOST).toBe(limit("FOCUS_DETAIL_MAX_CHARS"));
    expect(QUOTES_MOST).toBe(limit("FOCUS_STRIP_MAX_LINES"));
  });
});

describe("the kept list", () => {
  const quotes = [{ id: "a-1", text: "One", author: "Someone" }];

  it("comes back as it was written, and nothing kept is an empty list", () => {
    expect(readQuotes(JSON.parse(JSON.stringify(writeQuotes(quotes))))).toEqual(quotes);
    expect(readQuotes(null)).toEqual([]);
  });

  it("is not guessed at when it is another version's", () => {
    for (const raw of [{ v: 2, quotes }, { v: 1 }, [], "x", 3, { quotes }]) {
      expect(readQuotes(raw)).toBeNull();
    }
  });

  it("leaves out what PM would refuse the whole list for", () => {
    const raw = [
      ...quotes,
      { id: "a-1", text: "The same id" },
      { id: "", text: "No id" },
      { id: "b", text: "x".repeat(TEXT_MOST + 1) },
      { id: "c" },
      null,
      { id: "d", text: "No\u200b author" },
    ];
    expect(readQuotes({ v: 1, quotes: raw })).toEqual([
      ...quotes,
      { id: "d", text: "No author", author: "" },
    ]);
  });
});
