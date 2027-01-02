// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Somebody's notes as a page and back: the plain words an address book gets, the Markdown kept beside
// them, and that notes without formatting come back letter for letter.

import { describe, expect, it } from "vitest";

import { madeUpCase } from "./docEditor/fuzz";
import { parseMarkdown } from "./docEditor/parse";
import { blockNodes, blocksOf, NotesSession, type WrittenNotes, writeNotes } from "./personNotes";
import type { NoteBlock } from "./types";

const page = (notes: string, blocks: readonly NoteBlock[] = []) =>
  new NotesSession(notes, blocks, () => {}).rich.state.doc;
const read = (md: string) => parseMarkdown(md).doc;
const again = ({ notes, blocks }: WrittenNotes) => writeNotes(page(notes, blocks));

describe("the plain words of a note", () => {
  it.each([
    ["**Likes** tea", "Likes tea"],
    ["## Family", "Family"],
    ["- tea\n- **rain**\n  - warm", "- tea\n- rain\n  - warm"],
    ["3. one\n4. two", "3. one\n4. two"],
    ["- [x] paid\n- [ ] sent", "- [x] paid\n- [ ] sent"],
    ["> said so", "> said so"],
    ["[The club](https://example.com/club)", "The club (https://example.com/club)"],
    ["[**The** club](https://example.com) now", "The club (https://example.com) now"],
    ["[example.com](https://example.com/)", "example.com"],
    ["[a@example.com](mailto:a@example.com)", "a@example.com"],
    ["[Ada](mailto:a@example.com)", "Ada (a@example.com)"],
    ["| A | B |\n| --- | --- |\n| 1 | **2** |", "A | B\n1 | 2"],
    ["one\\\ntwo", "one\ntwo"],
    ["```\na  b\n```", "a  b"],
    ["---", "---"],
  ])("%j reads %j", (md, words) => {
    const out = writeNotes(read(md));
    expect(out.notes).toBe(words);
    expect(again(out)).toEqual(out);
  });
});

describe("notes without formatting", () => {
  it.each([
    "",
    "One line",
    "Line one\nline two\n\n\nafter two blank ones",
    "- not a list\n# nor a heading\n**nor** bold\n1. nor _this_",
    "  spaces  in front\n\ttab",
    "https://example.com/a_b_c & <b>x</b> \\* &amp; 🙂",
  ])("%j comes back as it was", (notes) => {
    expect(writeNotes(page(notes))).toEqual({ notes, blocks: [] });
  });
});

describe("blocks", () => {
  const blocks: NoteBlock[] = [
    { text: "Likes", md: "## Likes" },
    { text: "- tea\n- rain", md: "- tea\n- **rain**" },
    { text: "\nplain\nwords" },
  ];
  const notes = "Likes\n- tea\n- rain\n\nplain\nwords";

  it("make the page, and the page makes them", () => {
    const doc = page(notes, blocks);
    expect(doc.children.map((n) => n.type.name)).toEqual([
      "heading",
      "list",
      "paragraph",
      "paragraph",
      "paragraph",
    ]);
    expect(writeNotes(doc)).toEqual({ notes, blocks });
  });

  it("are not believed when they say something else than the notes", () => {
    expect(blocksOf("Other words", blocks)).toEqual([{ text: "Other words" }]);
    // A file can hold anything: words that say one thing and Markdown that says another.
    expect(blockNodes({ text: "Likes tea", md: "**Owes** money" })).toBeNull();
    expect(blockNodes({ text: "The club", md: "[The club](https://example.com)" })).toBeNull();
    expect(writeNotes(page("Likes tea", [{ text: "Likes tea", md: "Owes money" }]))).toEqual({
      notes: "Likes tea",
      blocks: [],
    });
  });

  it("forgive the spaces a stored note has none of", () => {
    expect(blockNodes({ text: "Likes tea", md: "**Likes** tea" })).not.toBeNull();
    expect(blockNodes({ text: "Likes  ", md: "## Likes" })).not.toBeNull();
  });
});

describe("any page", () => {
  it("comes back from what is stored with the same words and formatting", () => {
    let formatted = 0;
    const lost: NoteBlock[] = [];
    for (let seed = 1; seed <= 100; seed++) {
      const { text } = madeUpCase(seed);
      const out = writeNotes(read(text));
      const back = again(out);
      expect(back.notes, text).toBe(out.notes);
      for (const block of out.blocks.filter((b) => b.md)) {
        formatted++;
        if (!blockNodes(block)) lost.push(block);
      }
    }
    expect(formatted).toBeGreaterThan(200);
    expect(lost).toEqual([]);
  });
});
