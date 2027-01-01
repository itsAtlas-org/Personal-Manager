// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a document says, apart from how its Markdown spells it: which blocks, which characters, which
// formatting. Two texts that read the same have the same shape. The serialiser uses it to check that
// an edited paragraph will be read back as it stands, and the tests to check whole documents.

import type { Mark, Node as PMNode } from "prosemirror-model";

import { LINK, linkedWords } from "./parse";
import { spelled } from "./picture";
import { docSchema as S, markName } from "./schema";

/** One character and the formatting on it. A run of space is one plain space, as it is drawn. */
export interface Glyph {
  ch: string;
  marks: string;
  /** Set for a character of Markdown shown as text: which kind it is. */
  raw: string;
  /** The first one of such a piece. */
  first?: boolean;
  /** Set in a link that says its own address, instead of among the marks. */
  own?: string;
}

const SPACE: Glyph = { ch: " ", marks: "", raw: "" };
const BREAK: Glyph = { ch: "\n", marks: "", raw: "" };

const CODE = /^(`+)(?!`)([\s\S]*[^`])\1$/;

/** The piece of Markdown shown as text that `n` is of. */
export const rawOf = (n: PMNode | undefined): Mark | undefined =>
  n?.marks.find((m) => m.type === S.marks.raw);

/** `node`'s children, with what is shown as it is written in the one way there is to say it. Code and a
 *  link that run over a line end are drawn when they are written on one line, and `[words][]` is another
 *  way to write `[words]`. */
function pieces(node: PMNode): readonly PMNode[] {
  const kids = spelled(node).children;
  const other = (k: PMNode) => {
    const kind = rawOf(k)?.attrs.kind as string | undefined;
    return kind === "ref" || (kind === "html" && !!k.text?.startsWith("`"));
  };
  if (!kids.some(other)) return kids;
  const out: PMNode[] = [];
  for (let i = 0; i < kids.length; i++) {
    const mark = rawOf(kids[i]);
    let to = i + 1;
    while (mark && rawOf(kids[to])?.eq(mark)) to++;
    const run = kids.slice(i, to);
    const text = run.map((k) => k.text ?? "\n").join("");
    const marks = kids[i].marks.filter((m) => m !== mark && m.type !== S.marks.src);
    const code = mark && CODE.exec(text);
    const link = mark?.attrs.kind === "ref" && LINK.test(text) && linkedWords(text);
    const last = run[run.length - 1];
    if (code) out.push(S.text(code[2], S.marks.code.create().addToSet(marks)));
    else if (link) {
      out.push(...link.map((k) => k.mark(marks.reduce((all, m) => m.addToSet(all), k.marks))));
    } else if (mark?.attrs.kind === "ref" && /\]\[\]$/.test(text) && last.text!.length > 2) {
      out.push(...run.slice(0, -1), last.cut(0, last.text!.length - 2));
    } else out.push(...run);
    i = to - 1;
  }
  return out;
}

/** Whether the link round the piece at `i` says its own address. The reader makes that link of a bare one
 *  too, so they are the same to whoever reads it. */
function isOwnAddress(kids: readonly PMNode[], i: number, link: Mark): boolean {
  let from = i;
  let to = i;
  while (from > 0 && link.isInSet(kids[from - 1].marks)) from--;
  while (to < kids.length && link.isInSet(kids[to].marks)) to++;
  const words = kids.slice(from, to).map((k) => k.text ?? "\n");
  const said = words.join("");
  return !link.attrs.title && [said, `http://${said}`, `mailto:${said}`].includes(link.attrs.href);
}

/** A text block's content as glyphs, with the space at its ends and beside its line breaks gone. */
export function glyphs(node: PMNode): Glyph[] {
  const out: Glyph[] = [];
  let piece: Mark | undefined;
  pieces(node).forEach((child, i, all) => {
    const mark = rawOf(child);
    let first = !!mark && !piece?.eq(mark);
    piece = mark;
    if (child.type === S.nodes.hard_break) {
      if (out[out.length - 1] === SPACE) out.pop();
      if (out.length) out.push(BREAK);
      return;
    }
    let own: string | undefined;
    const marks: string[] = [];
    for (const m of child.marks) {
      if (m.type === S.marks.raw || m.type === S.marks.src) continue;
      if (m.type !== S.marks.link) marks.push(markName(m));
      else if (m.attrs.kind === "literal") continue;
      else if (isOwnAddress(all, i, m)) own = m.attrs.href as string;
      else marks.push(`link ${JSON.stringify([m.attrs.href, m.attrs.title])}`);
    }
    const key = marks.sort().join(",");
    for (const ch of child.text ?? "") {
      if (/[ \t\n]/.test(ch)) {
        const last = out[out.length - 1];
        if (last && last !== SPACE && last !== BREAK) out.push(SPACE);
        continue;
      }
      const glyph: Glyph = { ch, marks: key, raw: (mark?.attrs.kind as string | undefined) ?? "" };
      if (own != null) glyph.own = own;
      if (first) glyph.first = true;
      first = false;
      out.push(glyph);
    }
  });
  while (out.length && (out[out.length - 1] === SPACE || out[out.length - 1] === BREAK)) out.pop();
  return out;
}

/** Whether there is nothing but HTML, shown as text. */
export const isAllHtml = (all: Glyph[]): boolean =>
  all.length > 0 && all.every((g) => g.raw === "html" || g === SPACE);

/** Whether a character that should read as `want` reading as `got` is as good. An image, a footnote mark
 *  and a reference look the same on the page as the words they are written with, and are nothing like them
 *  to the reader: they have to come back as what they are, each on its own. HTML may become the words it
 *  says. The other way round is only wanted for an image or a footnote mark someone typed, never for HTML,
 *  which the reader leaves out. And a bare address may be written as the link the reader makes of it. */
export function sameGlyph(want: Glyph | undefined, got: Glyph | undefined): boolean {
  if (!want || !got) return want === got;
  if (want.ch !== got.ch || want.marks !== got.marks) return false;
  if (want.own != null && want.own !== got.own) return false;
  if (want.raw === "") return got.raw === "" || got.raw === "image" || got.raw === "note";
  if (want.raw === "html") return got.raw === "" || got.raw === "html";
  return want.raw === got.raw && want.first === got.first;
}

/** The side each of a table's columns is set to. The attribute can be a column out, after a paste or a
 *  delete that prosemirror-tables did on its own. */
export const alignsOf = (table: PMNode): string[] =>
  Array.from(
    { length: table.firstChild!.childCount },
    (_, c) => (table.attrs.aligns as string[])[c] ?? "none",
  );

/** The document as nested lists of what each block is. Blank paragraphs are left out: Markdown has no
 *  way to say them. */
export function shape(node: PMNode): unknown {
  const kids = () => {
    const out: unknown[] = [];
    node.forEach((child) => {
      const blank = child.type === S.nodes.paragraph && glyphs(child).length === 0;
      if (!blank) out.push(shape(child));
    });
    return out;
  };
  const text = () =>
    glyphs(node).map((g) => {
      const own = g.own != null ? [`own:${encodeURIComponent(g.own)}`] : [];
      const marks = [...(g.marks ? [g.marks] : []), ...own].join();
      return marks ? `${g.ch}{${marks}}` : g.ch;
    });
  const side = node.attrs.align ? [`to the ${node.attrs.align as string}`] : [];
  switch (node.type.name) {
    case "heading":
      return ["heading", node.attrs.level, ...side, ...text()];
    case "paragraph":
      return ["paragraph", ...side, ...text()];
    case "table_cell":
    case "table_header":
      return [node.type.name, ...text()];
    case "code_block":
      return ["code", node.attrs.info, node.textContent];
    case "raw_block":
      return ["raw", node.textContent];
    case "horizontal_rule":
      return ["rule"];
    case "list":
      return ["list", node.attrs.ordered, node.attrs.ordered ? node.attrs.start : 0, ...kids()];
    case "list_item":
      return ["item", node.attrs.checked, ...kids()];
    case "table":
      return ["table", alignsOf(node), ...kids()];
    default:
      return [node.type.name, ...kids()];
  }
}
