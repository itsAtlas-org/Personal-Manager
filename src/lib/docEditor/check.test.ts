// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The look a save takes at its own text (#1135): it sees what would be read back as something else, puts
// right what it can, says what it can't, and doesn't take long over it.

import { Transform } from "prosemirror-transform";
import { beforeEach, describe, expect, it, vi } from "vitest";

const slip = vi.hoisted(() => ({ in: "", from: "", to: "" }));
// A writer with a fault in it: what is copied loses the blank lines round it ("gaps"), or two of the
// letters of a certain word come out as Markdown ("words"), or `from` comes out as `to` ("other").
vi.mock("./serialize", async (original) => {
  const real = await original<typeof import("./serialize")>();
  return {
    ...real,
    writeMarkdown: (...[doc, source, distrust]: Parameters<typeof real.writeMarkdown>) => {
      const { text, pieces } = real.writeMarkdown(doc, source, distrust);
      if (slip.in === "words") return { text: text.replace("[slip]", "`slip`"), pieces };
      if (slip.in === "other") return { text: text.replace(slip.from, slip.to), pieces };
      if (slip.in !== "gaps" || distrust?.size) return { text, pieces };
      let gone = 0;
      return {
        text: text.replace(/\n\n/g, "\n"),
        pieces: pieces.map((p) => {
          const at = { ...p, start: p.start - gone, end: p.end - gone };
          gone++;
          return at;
        }),
      };
    },
  };
});

import { misreadBlocks, writeChecked } from "./check";
import { openRich, tooLongFor } from "./open";
import { parseMarkdown, type Source } from "./parse";
import { docSchema as S } from "./schema";

const none = new Map<string, string>();

/** The page with `words` typed at the start of its block `index`. */
function typed(text: string, words: string, index = 0): { doc: Transform["doc"]; source: Source } {
  const { doc, source } = openRich(text)!;
  let pos = 1;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  return { doc: new Transform(doc).insert(pos, S.text(words)).doc, source };
}

/** `work` takes less than five seconds, or, on a machine that is busy with something else, less than
 *  `times` as long as only reading `text` does there. */
function isQuick(text: string, times: number, work: () => void): void {
  const took = (what: () => void) => {
    const start = performance.now();
    what();
    return performance.now() - start;
  };
  const all = took(work);
  if (all > 5000) expect(all).toBeLessThan(times * took(() => parseMarkdown(text)));
}
/** What such a test is given, with a page to open first. */
const LONG = 60_000;

beforeEach(() => {
  slip.in = "";
});

describe("the check", () => {
  it("writes afresh what would be read as something else", () => {
    const { doc, source } = typed("One\n\nTwo\n\n* three", "x");
    slip.in = "gaps";
    expect(writeChecked(doc, source)).toEqual({ text: "xOne\n\nTwo\n\n* three", misread: null });
  });

  it("sees words that were only words because of what stood above them", () => {
    // Straight after code set in by four spaces, a number alone starts no list. After any other it does.
    const { doc, source } = openRich("Intro\n\n    code\n\n1.")!;
    expect(doc.lastChild!.type.name).toBe("paragraph");
    const gone = new Transform(doc).delete(7, 7 + doc.child(1).nodeSize).doc;
    expect(writeChecked(gone, source)).toEqual({ text: "Intro\n\n1\\.", misread: null });
  });

  it("says which block it can't put right", () => {
    const { doc, source } = typed("One\n\nTwo [slip]", "x");
    slip.in = "words";
    expect(writeChecked(doc, source).misread).toBe(doc.child(1));
  });

  // The page shows them as the words they are written with, so the same words aren't enough.
  it.each([
    ["an image made words", "![a](b.png)", "\\![a](b.png)"],
    ["a footnote mark made words", "[^1]", "\\[^1]"],
    ["a reference made words", "[c d][r]", "\\[c d][r]"],
  ])("says so of %s", (_what, from, to) => {
    const text = "One\n\nSee ![a](b.png)[^1] and [c d][r].\n\n[^1]: n\n\n[r]: u";
    const { doc, source } = typed(text, "x");
    expect(writeChecked(doc, source)).toEqual({ text: `x${text}`, misread: null });
    Object.assign(slip, { in: "other", from, to });
    expect(writeChecked(doc, source).misread).toBe(doc.child(1));
  });

  it.each([
    ["a footnote mark in an address", "See https://e.org [^1]", "<https://e.org>", "https://e.org"],
    ["two references made one", "See [r] [s]", "[r][][s]", "[r][s]"],
  ])("says so of %s, for want of a space that was there", (_what, text, to, slipped) => {
    const { doc, source } = openRich(`[^1]: n\n\n[r]: u\n\n[s]: v\n\n${text}`)!;
    // The last space in the last paragraph.
    const at = doc.content.size - (text.length - text.lastIndexOf(" ")) - 1;
    const joined = new Transform(doc).delete(at, at + 1).doc;
    expect(writeChecked(joined, source).text).toContain(to);
    expect(writeChecked(joined, source).misread).toBeNull();
    Object.assign(slip, { in: "other", from: to, to: slipped });
    expect(writeChecked(joined, source).misread).toBe(joined.lastChild);
  });

  it("knows which block it is", () => {
    const { doc } = openRich("One\n\n1. two\n\nThree")!;
    const pieces = [
      { node: doc.child(0), index: 0, start: 0, end: 3 },
      { node: doc.child(1), index: 1, start: 5, end: 11 },
      { node: doc.child(2), index: 2, start: 13, end: 18 },
    ];
    expect([...misreadBlocks("One\n\n1. two\n\nThree", pieces, none)]).toEqual([]);
    expect([...misreadBlocks("One\n\n2. two\n\nThree", pieces, none)]).toEqual([1]);
    expect([...misreadBlocks("One\n\n1. *wo\n\nThree", pieces, none)]).toEqual([1]);
    // The last two have run together.
    expect([...misreadBlocks("One\n\n1. two \nThree", pieces, none)]).toEqual([1, 2]);
  });

  it("says what Markdown shown as text now takes in", () => {
    const { doc, source } = typed("<!-- note -->\n\nAfter", "x", 1);
    const open = new Transform(doc).delete(11, 14).doc;
    expect(open.firstChild!.textContent).toBe("<!-- note ");
    const { text, misread } = writeChecked(open, source);
    expect(misread).toBe(open.firstChild);
    expect(text).toContain("xAfter");
  });

  it("sees what the page takes off by itself, should it still be there", () => {
    const { doc, source } = openRich("- [ ] a\n\n# T")!;
    const item = doc.firstChild!.firstChild!;
    const heading = S.nodes.heading.create({ level: 2 }, S.text("a"));
    const boxed = new Transform(doc).replaceWith(2, 2 + item.content.size, heading).doc;
    expect(boxed.firstChild!.firstChild!.attrs.checked).toBe(false);
    expect(writeChecked(boxed, source).misread).toBe(boxed.firstChild);
    const end = doc.content.size - 1;
    const two = new Transform(doc).insert(end, [S.nodes.hard_break.create(), S.text("b")]).doc;
    expect(writeChecked(two, source).misread).toBe(two.child(1));
  });

  it("takes a reference for what it was, whatever became of its definition", () => {
    const text = "See [the *notes*][n] here.\n\n[n]: https://example.org/n";
    const { doc, source } = openRich(text)!;
    const at = doc.content.size - 1;
    const gone = new Transform(doc).delete(doc.firstChild!.nodeSize, at + 1).doc;
    expect(writeChecked(gone, source)).toEqual({
      text: "See [the *notes*][n] here.",
      misread: null,
    });
  });

  it(
    "is quick on the longest document a page takes",
    () => {
      const part =
        "Some **bold** words, [a link](https://example.org) and `code`.\n\n- one\n- [ ] two\n\n";
      const text = part.repeat(3400).trimEnd();
      const { doc, source } = typed(text, "x");
      // It reads what it wrote once, and that is most of it.
      isQuick(text, 10, () => expect(writeChecked(doc, source).misread).toBeNull());
    },
    LONG,
  );
});

describe("opening", () => {
  it(
    "doesn't read every definition again for every paragraph",
    () => {
      // 74 seconds, when it did: hundreds of times as long as reading it once. Now it is five.
      const n = 1500;
      const all = Array.from({ length: n }, (_, i) => `Paragraph ${i} has [link ${i}][r${i}].`);
      const defs = Array.from({ length: n }, (_, i) => `[r${i}]: https://example.org/${i}`);
      const text = ["A [slip]", ...all, ...defs].join("\n\n");
      slip.in = "words";
      isQuick(text, 50, () => {
        // That one is shown as Markdown, and no other for its sake.
        const { doc } = openRich(text)!;
        expect(doc.children.slice(0, 3).map((n) => n.type.name)).toEqual([
          "raw_block",
          "paragraph",
          "paragraph",
        ]);
      });
    },
    LONG,
  );

  it("shows a table too long to lay out as Markdown", () => {
    const table = (rows: number) => `| A | B |\n|---|---|\n${"| 1 | 2 |\n".repeat(rows)}`.trimEnd();
    expect(tooLongFor(table(1000))).toBeNull();
    expect(tooLongFor(table(1001))).toBe("tables");
    // It is all of them together that take the time.
    expect(tooLongFor(`${table(600)}\n\nText\n\n${table(600)}`)).toBe("tables");
    expect(openRich(table(1001))).toBeNull();
    expect(tooLongFor(`${"a | b\n\n".repeat(3000)}---\n\n${"word\n".repeat(3000)}`)).toBeNull();
  });

  it("shows a paragraph with too much formatting as Markdown, and only that", () => {
    expect(tooLongFor("*a* ".repeat(2001))).toBe("paragraph");
    // As long as it likes, if it is words.
    expect(tooLongFor("Ramit's notes (all of them), a - b. ".repeat(6000))).toBeNull();
    // Many short ones, items, rows, code and HTML are none.
    const many = (line: string) => tooLongFor(line.repeat(5000).trimEnd());
    expect(many("*a*\n\n")).toBeNull();
    expect(many("- [ ] *a*\n")).toBeNull();
    expect(many("<b>a</b>\n")).toBeNull();
    expect(tooLongFor(`\`\`\`\n${'["a"],\n'.repeat(5000)}\`\`\``)).toBeNull();
  });

  it(
    "opens and saves the most there can be in a second or two",
    () => {
      const text = "a <b>b</b> 2\\*3 `c` ".repeat(560).trim();
      const { doc, source } = openRich(text)!;
      const bold = new Transform(doc).addMark(1, doc.content.size - 1, S.marks.strong.create()).doc;
      // 78 seconds, on a longer one: thousands of times as long as reading it. Now it is four.
      isQuick(text, 100, () => expect(writeChecked(bold, source).misread).toBeNull());
    },
    LONG,
  );
});
