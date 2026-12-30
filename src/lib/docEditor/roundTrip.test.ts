// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's first rule (#1135): text you didn't touch comes back byte for byte. Checked on
// the documents in ./corpus (READMEs, notes, tables, nested lists, HTML in Markdown, footnotes, wiki
// and reference links, front matter, text out of a PDF, …): opened and written back, with one letter
// typed into every block, and after every command the editor has.

import { Transform } from "prosemirror-transform";
import { type Command, type EditorState, TextSelection } from "prosemirror-state";
import type { Node as PMNode } from "prosemirror-model";
import { describe, expect, it } from "vitest";

import { COMMANDS, editorState, setLink } from "./editing";
import { enterInList, liftItem, sinkItem, toggleTick } from "./lists";
import { byteLength, MAX_TEXT_BYTES, openRich, RICH_TEXT_BYTES } from "./open";
import { parseMarkdown } from "./parse";
import { docSchema as S } from "./schema";
import { serializeMarkdown } from "./serialize";
import { shape } from "./shape";
import { insertTable, TABLE_COMMANDS } from "./tables";

const FILES = import.meta.glob<string>("./corpus/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** As the backend hands a body over: "\n" line ends, no blank lines at either end. */
const CORPUS = Object.entries(FILES).map(
  ([path, raw]) =>
    [
      path.slice("./corpus/".length),
      raw.replace(/\r\n?/g, "\n").replace(/^[\ufeff\n]+|\n+$/g, ""),
    ] as const,
);

/** Every text block's place, and a position inside it. */
function textBlocks(doc: PMNode): { pos: number; node: PMNode }[] {
  const out: { pos: number; node: PMNode }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) out.push({ pos: pos + 1 + Math.floor(node.content.size / 2), node });
    return !node.isTextblock;
  });
  return out;
}

const hasRaw = (node: PMNode): boolean =>
  node.type === S.nodes.raw_block ||
  node.children.some((c) => c.marks.some((m) => m.type === S.marks.raw));

describe("the corpus", () => {
  it("is all there", () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(29);
  });

  it.each(CORPUS)("%s opens as a page and comes back as it was", (_name, text) => {
    const opened = openRich(text);
    expect(opened).not.toBeNull();
    // A copy of the document, so "it is the very same one" isn't what answers.
    const copy = S.nodes.doc.create(null, opened!.doc.content);
    expect(serializeMarkdown(copy, opened!.source)).toBe(text);
  });

  it.each(CORPUS)("%s: a letter typed in a block changes only that block's lines", (_n, text) => {
    const { doc, source } = openRich(text)!;
    for (const { pos, node } of textBlocks(doc)) {
      const typed = new Transform(doc).insert(pos, S.text("x", doc.resolve(pos).marks())).doc;
      const out = serializeMarkdown(typed, source);
      let head = 0;
      while (head < text.length && text[head] === out[head]) head++;
      let tail = 0;
      const most = Math.min(text.length, out.length) - head;
      while (tail < most && text[text.length - 1 - tail] === out[out.length - 1 - tail]) tail++;
      const top = doc.resolve(pos).node(1);
      const at = source.origins.get(top);
      const where = `in ${node.type.name} "${node.textContent.slice(0, 40)}"`;
      // What differs lies inside the block typed in, wherever the text of that one block is known.
      if (at && at.parent === source.root) {
        expect(head, where).toBeGreaterThanOrEqual(at.start);
        expect(text.length - tail, where).toBeLessThanOrEqual(at.end);
      }
      if (hasRaw(node)) continue;
      const back = openRich(out)?.doc;
      expect(back && shape(back), where).toEqual(shape(typed));
    }
  });
});

// --- every command, at places picked by a fixed seed -----------------------------------------------

function random(seed: number) {
  let n = seed;
  return () => {
    n = (n * 1103515245 + 12345) & 0x7fffffff;
    return n / 0x7fffffff;
  };
}

const typing =
  (words: string): Command =>
  (state, dispatch) => {
    dispatch?.(state.tr.insertText(words));
    return true;
  };

const DOING: Record<string, Command> = {
  ...COMMANDS,
  ...TABLE_COMMANDS,
  enterInList,
  liftItem,
  sinkItem,
  toggleTick,
  table: insertTable(2, 2),
  link: setLink("words", "https://example.org/a(b)"),
  "type *": typing("*"),
  "type # ": typing("# "),
  "type 1. ": typing("1. "),
  "type - ": typing("- "),
  "type <b>": typing("<b>"),
  "type |": typing("|"),
  "type `": typing("`"),
  "type &amp;": typing("&amp;"),
  "type \\": typing("\\"),
};
// History has nothing to undo on a document just opened.
delete DOING.undo;
delete DOING.redo;

describe("one change of every kind", () => {
  it.each(CORPUS)("%s reads back as it stands, the rest untouched", (_name, text) => {
    const opened = openRich(text)!;
    const { source } = opened;
    const rnd = random(1135);
    for (const [name, command] of Object.entries(DOING)) {
      for (let k = 0; k < 4; k++) {
        const start: EditorState = editorState(opened.doc);
        const spots = textBlocks(start.doc).filter((b) => !hasRaw(b.node));
        if (!spots.length) continue;
        const { pos } = spots[Math.floor(rnd() * spots.length)];
        const to = Math.min(start.doc.resolve(pos).end(), pos + Math.floor(rnd() * 8));
        let after = start.apply(start.tr.setSelection(TextSelection.create(start.doc, pos, to)));
        if (!command(after, (tr) => (after = after.apply(tr)))) continue;
        after.doc.check();
        const out = serializeMarkdown(after.doc, source);
        const what = `${name} at ${pos}`;
        const back = openRich(out)?.doc;
        expect(back && shape(back), what).toEqual(shape(after.doc));
        after.doc.forEach((block, _offset, i) => {
          const at = source.origins.get(block);
          if (at?.parent !== source.root) return;
          // Straight after a new list, code set in by four spaces has to become a fenced block.
          if (block.type === S.nodes.code_block && block.attrs.fence === null) return;
          // And what was set in by two would be taken in by it.
          const before = i > 0 && after.doc.child(i - 1).type === S.nodes.list;
          if (before && /(?:^|\n) {2,}$/.test(text.slice(0, at.start))) return;
          expect(out.includes(text.slice(at.start, at.end)), `${what}: another block`).toBe(true);
        });
      }
    }
  });
});

describe("what opens as a page", () => {
  it("is anything up to the page's own limit, and Markdown past it", () => {
    const line = "A line of an ordinary document.\n\n";
    const long = line.repeat(Math.ceil(RICH_TEXT_BYTES / line.length) + 1).trimEnd();
    expect(byteLength(long)).toBeGreaterThan(RICH_TEXT_BYTES);
    expect(openRich(long)).toBeNull();
    expect(openRich(line.repeat(40).trimEnd())).not.toBeNull();
    expect(MAX_TEXT_BYTES).toBe(2 * 1024 * 1024);
  });

  it("shows what it can't draw as its own Markdown, and keeps it", () => {
    const text =
      "Before\n\n<details>\n<summary>More</summary>\n\n</details>\n\n![A cat](cat.png) after";
    const { doc, source } = openRich(text)!;
    const kinds = doc.children.map((n) => n.type.name);
    expect(kinds).toContain("raw_block");
    expect(doc.lastChild!.textContent).toBe("![A cat](cat.png) after");
    expect(serializeMarkdown(S.nodes.doc.create(null, doc.content), source)).toBe(text);
  });
});

describe("a document written here", () => {
  const written = (text: string) => serializeMarkdown(parseMarkdown(text).doc, null);

  it("is ordinary Markdown", () => {
    const text = [
      "# Title",
      "A **bold** word, an *italic* one, `code` and [a link](https://example.org).",
      "- one\n- two\n  - under two\n- [ ] to do\n- [x] done",
      "1. first\n2. second",
      "> A quote",
      "```js\nconst a = 1;\n```",
      "| A   | B   |\n| --- | --- |\n| 1   | 2   |",
      "---",
      "The end.",
    ].join("\n\n");
    expect(written(text)).toBe(text);
  });

  it("escapes what would be read as something else, and only that", () => {
    const p = (words: string) =>
      serializeMarkdown(
        S.nodes.doc.create(null, S.nodes.paragraph.create(null, S.text(words))),
        null,
      );
    expect(p("# not a heading")).toBe("\\# not a heading");
    expect(p("1. not a list")).toBe("1\\. not a list");
    expect(p("2 * 3 * 4, snake_case and a & b")).toBe("2 * 3 * 4, snake_case and a & b");
    expect(p("*stars*")).not.toBe("*stars*");
    expect(parseMarkdown(p("*stars* and <b>tags</b>")).doc.textContent).toBe(
      "*stars* and <b>tags</b>",
    );
  });
});
