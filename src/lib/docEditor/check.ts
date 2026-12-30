// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The last look before a document's text is written over the old one: is it read back as what the page
// shows? `serialize.ts` copies what it can and works out the rest, and its rules for that are many. This
// knows none of them: it reads the whole text again and compares, block by block. Whatever differs is
// written afresh, with nothing copied, and what still differs then is said, never quietly saved.

import type { Node as PMNode } from "prosemirror-model";

import { asRead } from "./inline";
import { type Definitions, definitionsFor, type Origin, parseMarkdown, type Source } from "./parse";
import { docSchema as S } from "./schema";
import { type Piece, writeMarkdown } from "./serialize";
import { alignsOf, type Glyph, glyphs, isAllHtml, sameGlyph } from "./shape";

interface Rules {
  definitions: Definitions;
  /** Someone wrote a new definition, so `[words]` typed as text may have become a link by it. */
  defined: boolean;
}

/** The blocks `text` is read as where `definitions` hold. */
function readUnder(text: string, definitions: Definitions): Origin[] {
  const under = definitionsFor(text, definitions);
  const { root } = parseMarkdown(under ? `${text}\n\n${under}` : text).source;
  return root.children.filter((o) => o.start < text.length);
}

/** Whether `got`, read from the text, says what `want` shows on the page. */
function readsAs(want: PMNode, got: PMNode, rules: Rules): boolean {
  if (want.type !== got.type) {
    // A tag or a comment alone in its paragraph is a block of them, and shown the same.
    const both = want.type === S.nodes.paragraph && got.type === S.nodes.raw_block;
    return both && isAllHtml(glyphs(want)) && want.textContent.trim() === got.textContent;
  }
  if (want.isTextblock && !want.type.spec.code) {
    if (want.type === S.nodes.heading && want.attrs.level !== got.attrs.level) return false;
    if (want.attrs.align !== got.attrs.align) return false;
    const a = glyphs(asRead(want, rules.definitions));
    const b = glyphs(got);
    const same = (g: Glyph, h: Glyph) =>
      sameGlyph(g, h) || (rules.defined && h.raw === "ref" && sameGlyph(g, { ...h, raw: "" }));
    return a.length === b.length && a.every((g, i) => same(g, b[i]));
  }
  switch (want.type) {
    case S.nodes.code_block:
      return want.attrs.info === got.attrs.info && want.textContent === got.textContent;
    case S.nodes.raw_block:
      return want.textContent === got.textContent;
    case S.nodes.list:
      if (want.attrs.ordered !== got.attrs.ordered) return false;
      if (want.attrs.ordered && want.attrs.start !== got.attrs.start) return false;
      break;
    case S.nodes.list_item:
      if (want.attrs.checked !== got.attrs.checked) return false;
      // The reader draws a checkbox in front of words only.
      if (want.attrs.checked != null && want.firstChild!.type !== S.nodes.paragraph) return false;
      break;
    case S.nodes.table:
      if (alignsOf(want).join() !== alignsOf(got).join()) return false;
      break;
  }
  // An empty paragraph is a place to type: Markdown has no way to say it.
  const shown = (all: readonly PMNode[]) =>
    all.filter((c) => c.type !== S.nodes.paragraph || glyphs(c).length > 0);
  const theirs = shown(got.children);
  const ours = shown(want.children).flatMap((c, i) => {
    // Markdown shown as text, edited into something the page can draw.
    const edited = c.type === S.nodes.raw_block && !(theirs[i] && readsAs(c, theirs[i], rules));
    return edited ? shown(readUnder(c.textContent, rules.definitions).map((o) => o.node)) : [c];
  });
  return ours.length === theirs.length && ours.every((c, i) => readsAs(c, theirs[i], rules));
}

/** The top-level blocks of a page, by their place in it, that `text` would not be read back as.
 *  `definitions` are those the page was read under. */
export function misreadBlocks(
  text: string,
  pieces: Piece[],
  definitions: Definitions,
): Set<number> {
  const wrong = new Set<number>();
  const back = parseMarkdown(text).source;
  const has = (a: Definitions, b: Definitions) => [...b.keys()].every((name) => a.has(name));
  const rules = { definitions, defined: !has(definitions, back.definitions) };
  // With a definition edited or taken away, what was read under it is still on the page as it was read.
  const all = has(back.definitions, definitions)
    ? back.root.children
    : readUnder(text, definitions);
  const read: Origin[][] = pieces.map(() => []);
  let from = 0;
  for (const o of all) {
    while (from < pieces.length && pieces[from].end < o.start) from++;
    let to = from;
    while (to < pieces.length && pieces[to].start <= o.end) to++;
    if (to === from + 1) read[from].push(o);
    // One that runs on takes in what comes after it: which of them is at fault isn't known here.
    else {
      const near = pieces.slice(to === from ? Math.max(0, from - 1) : from, Math.max(to, from + 1));
      near.forEach((p) => wrong.add(p.index));
    }
  }
  pieces.forEach(({ node, index }, i) => {
    // Markdown shown as text says what it says, as long as it keeps to itself.
    if (node.type === S.nodes.raw_block) return;
    if (read[i].length !== 1 || !readsAs(node, read[i][0].node, rules)) wrong.add(index);
  });
  return wrong;
}

export interface Written {
  text: string;
  /** The first block that would be read back as something else than it is on the page, or null when the
   *  text says what the page shows. */
  misread: PMNode | null;
}

/** How often the text is written and read before what is still wrong is said to be. */
const ROUNDS = 4;

/** The page as Markdown, checked. */
export function writeChecked(doc: PMNode, source: Source): Written {
  if (doc === source.root.node) return { text: source.text, misread: null };
  const distrust = new Map<number, "gaps" | "text">();
  for (let round = 1; ; round++) {
    const { text, pieces } = writeMarkdown(doc, source, distrust);
    const wrong = [...misreadBlocks(text, pieces, source.definitions)];
    if (!wrong.length) return { text, misread: null };
    if (round === ROUNDS || wrong.every((i) => distrust.get(i) === "text")) {
      // Markdown edited as text is what most often takes in or changes the blocks around it.
      const blocks = wrong.sort((a, b) => a - b).map((i) => doc.child(i));
      return { text, misread: blocks.find((b) => b.type === S.nodes.raw_block) ?? blocks[0] };
    }
    // A block nobody touched is more likely to be misread for what now stands beside it than for its
    // own text, which stays as it was if that can be helped.
    for (const i of wrong) {
      distrust.set(i, source.origins.has(doc.child(i)) && !distrust.has(i) ? "gaps" : "text");
    }
  }
}
