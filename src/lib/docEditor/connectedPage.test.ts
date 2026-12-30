// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { undo } from "prosemirror-history";
import type { Node as PMNode } from "prosemirror-model";
import { type Command, type EditorState, TextSelection } from "prosemirror-state";
import { describe, expect, it } from "vitest";

import { adopt, CantSay, outline, Reading, toBlocks, withoutFile } from "./connectedPage";
import type { EditBlock, EditParagraph, EditTable } from "./connectedTypes";
import { COMMANDS, editorState } from "./editing";
import { docSchema as S } from "./schema";
import { insertTable, TABLE_COMMANDS } from "./tables";

const p = (k: number, x: string, more: Partial<EditParagraph> = {}): EditParagraph => ({
  t: "p",
  k,
  r: x ? [{ x }] : [],
  ...more,
});
const item = (k: number, x: string, l = 0, o = false, m = "•") => p(k, x, { li: { m, l, o } });
const table = (first: number, rows: string[][], more: Partial<EditTable> = {}): EditTable => {
  let k = first;
  return {
    t: "table",
    k: k++,
    rows: rows.map((row) => ({
      k: k++,
      c: row.map((x) => ({ k: k++, b: [p(k++, x)] })),
    })),
    ...more,
  };
};

/** A file open in the editor. */
function open(blocks: EditBlock[], no = {}) {
  const reading = new Reading([]);
  const page = reading.page(blocks);
  page.check();
  let state = editorState(page, { markdown: false });
  const say = (doc: PMNode) => toBlocks(doc, page, (key) => reading.number(key), no);
  return {
    page,
    was: say(page),
    now: () => say(state.doc),
    get state() {
      return state;
    },
    set state(next: EditorState) {
      state = next;
    },
    /** Put the cursor in the words, or choose them. */
    at(words: string, whole = false) {
      let from = -1;
      state.doc.descendants((n, pos) => {
        if (from < 0 && n.isText && n.text!.includes(words)) from = pos + n.text!.indexOf(words);
      });
      const to = from + words.length;
      state = state.apply(
        state.tr.setSelection(TextSelection.create(state.doc, whole ? from : to, to)),
      );
      return this;
    },
    run(command: Command) {
      command(state, (tr) => (state = state.apply(tr)));
      return this;
    },
    type(words: string) {
      state = state.apply(state.tr.insertText(words));
      return this;
    },
  };
}

describe("a file as a page and back", () => {
  const blocks: EditBlock[] = [
    p(1, "Garden plan", { s: "title", look: { f: 26 } }),
    p(2, "Beds", { s: "h1", li: { m: "1.", l: 0, o: true }, look: { b: true } }),
    {
      t: "p",
      k: 3,
      a: "center",
      r: [
        { x: "Dig ", b: true },
        { x: "over\nthe\tsoil", c: "#ff0000", h: "#ffff00", look: { f: 14, ff: "mono" } },
        { at: 1, what: "picture", img: null, alt: "A spade" },
        { x: "2", v: "sup", href: "https://example.com/" },
      ],
    },
    item(4, "Peas"),
    item(5, "Early", 2),
    item(6, "Beans"),
    item(7, "First", 0, true, "c)"),
    p(8, "Slow and steady", { s: "quote" }),
    p(9, ""),
    { t: "keep", k: 10, what: "contents", b: [p(0, "Beds 1")] },
    { t: "rule", k: 11 },
    {
      t: "table",
      k: 12,
      fixed: true,
      rows: [
        {
          k: 13,
          h: true,
          c: [{ k: 14, cs: 2, b: [p(15, "Spring", { s: "h3", a: "right" }), item(16, "Sow")] }],
        },
        {
          k: 17,
          c: [
            { k: 18, b: [p(19, "a"), table(20, [["in"]]), p(25, "")] },
            { k: 26, b: [p(27, "")] },
          ],
        },
      ],
    },
  ];

  it("says the same text and the same places", () => {
    const { was } = open(blocks);
    expect(outline(was)).toEqual(outline(blocks));
    const places = (list: EditBlock[]): unknown[] =>
      list.map((b) =>
        b.t === "table" ? [b.k, b.rows.map((r) => [r.k, r.c.map((c) => [c.k, places(c.b)])])] : b.k,
      );
    expect(places(was)).toEqual(places(blocks));
  });

  it("says each paragraph's style, side, list and formatting", () => {
    const { was } = open(blocks);
    expect(was[0]).toEqual({ t: "p", k: 1, s: "title", r: [{ x: "Garden plan" }] });
    expect(was[1]).toEqual({ t: "p", k: 2, s: "h1", li: { l: 0, o: true }, r: [{ x: "Beds" }] });
    expect(was[2]).toEqual({
      t: "p",
      k: 3,
      a: "center",
      r: [
        { x: "Dig ", b: true },
        { x: "over\nthe\tsoil", c: "#ff0000", h: "#ffff00" },
        { at: 1 },
        { x: "2", v: "sup", href: "https://example.com/" },
      ],
    });
    expect(was[4]).toMatchObject({ li: { l: 2, o: false } });
    expect(was[7]).toMatchObject({ k: 8, s: "quote" });
    expect((was[11] as EditTable).rows[0].c[0].b).toEqual([
      { t: "p", k: 15, s: "h3", a: "right", r: [{ x: "Spring" }] },
      { t: "p", k: 16, li: { l: 0, o: false }, r: [{ x: "Sow" }] },
    ]);
  });

  it("shows lists as lists, counting as the file does", () => {
    const { page } = open(blocks);
    const lists = page.children.filter((n) => n.type === S.nodes.list);
    expect(lists.map((n) => [n.attrs.ordered, n.attrs.start, n.attrs.count])).toEqual([
      [false, 1, null],
      [true, 3, "a"],
    ]);
    const roman = open([item(1, "x", 0, true, "iv.")]).page.child(0).attrs;
    expect([roman.start, roman.count]).toEqual([4, "i"]);
  });
});

describe("an edit", () => {
  it("keeps the numbers of what it is made on", () => {
    const doc = open([p(1, "One"), p(2, "Two")]);
    doc.at("One").type("!").run(COMMANDS.h2);
    expect(doc.now()).toEqual([
      { t: "p", k: 1, s: "h2", r: [{ x: "One!" }] },
      { t: "p", k: 2, r: [{ x: "Two" }] },
    ]);
  });

  it("gives what is new no number, and a new table none at all", () => {
    const doc = open([p(1, "One")]);
    doc.at("One").run(insertTable(1, 2)).type("New");
    expect(doc.now()[1]).toEqual({
      t: "table",
      rows: [
        { h: true, c: [{ b: [{ t: "p", r: [{ x: "New" }] }] }] },
        { c: [{ b: [{ t: "p", r: [] }] }] },
      ],
    });
  });

  it("keeps a table's columns apart when one comes and one goes", () => {
    const rows = [
      ["a", "b", "c"],
      ["d", "e", "f"],
    ];
    const doc = open([table(1, rows), p(40, "")]);
    doc.at("b").run(TABLE_COMMANDS.deleteCol).at("a").run(TABLE_COMMANDS.colLeft);
    const keys = (b: EditBlock) => (b as EditTable).rows.map((r) => r.c.map((c) => c.k));
    const [had] = [keys(doc.was[0])];
    expect(keys(doc.now()[0])).toEqual(had.map(([a, , c]) => [undefined, a, c]));
  });

  it("knows a cell by its column when others were pasted over it", () => {
    const doc = open([
      table(1, [
        ["a", "b"],
        ["c", "d"],
      ]),
      p(40, ""),
    ]);
    const grid = doc.page.child(0);
    // The first row's cells over the second's, numbers and all.
    const second = grid.child(1);
    const at = 1 + grid.child(0).nodeSize + 1;
    doc.state = doc.state.apply(
      doc.state.tr.replaceWith(at, at + second.content.size, grid.child(0).content),
    );
    const now = doc.now()[0] as EditTable;
    const was = doc.was[0] as EditTable;
    expect(now.rows.map((r) => r.c.map((c) => c.k))).toEqual(
      was.rows.map((r) => r.c.map((c) => c.k)),
    );
  });

  it("leaves the rows and columns of a table with joined cells alone", () => {
    const { state } = open([table(1, [["a", "b"]], { fixed: true })]).at("a");
    expect(TABLE_COMMANDS.rowBelow(state)).toBe(false);
    expect(TABLE_COMMANDS.deleteCol(state)).toBe(false);
  });

  it("writes what Google Docs has no style for as plain text", () => {
    const doc = open([p(1, "One")], { styles: true });
    doc.at("One").run(COMMANDS.codeBlock);
    expect(doc.now()).toEqual([{ t: "p", r: [{ x: "One", code: true }] }]);
  });

  it("writes a checkbox that was pasted as a sign", () => {
    const doc = open([p(1, "")]);
    const box = S.nodes.list_item.create(
      { checked: true },
      S.nodes.paragraph.create(null, S.text("Water")),
    );
    doc.state = doc.state.apply(doc.state.tr.insert(0, S.nodes.list.create(null, box)));
    expect(doc.now()[0]).toEqual({
      t: "p",
      li: { o: false, l: 0 },
      r: [{ x: "☑ " }, { x: "Water" }],
    });
  });
});

describe("after a save", () => {
  const before: EditBlock[] = [
    { t: "p", k: 1, r: [{ x: "One" }, { at: 1, what: "note", x: "1" }] },
    p(2, "Two"),
  ];

  /** Saved with a paragraph more at the top, so every number is another one. */
  function saved() {
    const doc = open(before);
    doc.state = doc.state.apply(
      doc.state.tr.insert(0, S.nodes.paragraph.create(null, S.text("Zero"))),
    );
    const page = doc.state.doc;
    const next = new Reading([]);
    const fresh = next.page([p(1, "Zero"), { ...before[0], k: 2 } as EditBlock, p(3, "Two")]);
    return { doc, page, fresh, next };
  }

  it("the page has the new numbers, and Undo still goes back", () => {
    const { doc, page, fresh, next } = saved();
    const tr = adopt(doc.state, page, fresh, () => {})!;
    doc.state = doc.state.apply(tr);
    expect(doc.state.doc.eq(fresh)).toBe(true);
    doc.run(undo);
    const now = toBlocks(doc.state.doc, fresh, (key) => next.number(key));
    expect(now.map((b) => b.k)).toEqual([2, 3]);
  });

  it("what was typed meanwhile stays", () => {
    const { doc, page, fresh, next } = saved();
    doc.at("Two").type(" and more");
    doc.state = doc.state.apply(adopt(doc.state, page, fresh, () => {})!);
    const now = toBlocks(doc.state.doc, fresh, (key) => next.number(key)) as EditParagraph[];
    expect(now.map((b) => b.k)).toEqual([1, 2, 3]);
    expect(now[2].r).toEqual([{ x: "Two and more" }]);
  });

  it("the page shows what came back another way", () => {
    const { doc, page } = saved();
    const fresh = new Reading([]).page([p(1, "Zero"), p(2, "One"), p(3, "Two", { s: "h1" })]);
    doc.state = doc.state.apply(adopt(doc.state, page, fresh, () => {})!);
    expect(doc.state.doc.eq(fresh)).toBe(true);
  });

  it("a picture that is gone from the file can't come back with Undo", () => {
    const { page } = open(before);
    const later = new Reading([]);
    expect(() => toBlocks(page, later.page([p(1, "One")]), (key) => later.number(key))).toThrow(
      CantSay,
    );
  });
});

it("leaves what only the file knows behind for Markdown", () => {
  const { page } = open([
    {
      t: "p",
      k: 1,
      s: "title",
      r: [
        { x: "Plan", look: { f: 30 } },
        { at: 1, what: "picture" },
      ],
    },
    { t: "keep", k: 2, what: "contents", b: [p(0, "Beds 1")] },
  ]);
  const doc = S.nodes.doc.create(null, withoutFile(page.content));
  doc.check();
  expect(doc.toString()).toBe('doc(paragraph("PlanPicture"), paragraph("Beds 1"))');
  expect(doc.child(0).attrs.key).toBeNull();
});
