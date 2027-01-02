// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Markdown has no way to write. The page doesn't take it: it would be there until the next time the
// document is opened, and gone then.

import type { Mark, MarkType, Node as PMNode, ResolvedPos } from "prosemirror-model";
import { Plugin } from "prosemirror-state";

import { spelled } from "./picture";
import { docSchema as S } from "./schema";

/** In a table a bar has to be written `\|`, in code too, so code with a backslash in front of a bar can't
 *  be: `\\|` ends the cell. (An even number of them can.) */
const BACKSLASH_BAR = /(?<!\\)(?:\\\\)*\\\|/;

/** Whether a line can break inside this block. A table's cell is one line, and so is a heading unless it
 *  is the kind with a line drawn under it. */
function canBreak(block: PMNode): boolean {
  const { level, under } = block.attrs as { level?: number; under?: string | null };
  if (block.type === S.nodes.heading) return !!under && level === (under[0] === "=" ? 1 : 2);
  return block.type.spec.tableRole == null;
}

const isBreak = (n: PMNode) => n.type === S.nodes.hard_break;

/** A space where a line break was. */
const spaceFor = (br: PMNode) =>
  S.text(
    " ",
    br.marks.filter((m) => m.type !== S.marks.src),
  );

/** What each piece of a text block can keep of its formatting; null when that is all of it. */
function keeps(block: PMNode): (readonly Mark[])[] | null {
  // (A picture can have on it what any image can.)
  const kids = spelled(block).children;
  const mark = (k: PMNode | undefined, type: MarkType) => k?.marks.find((m) => m.type === type);
  const raw = (k: PMNode | undefined) => mark(k, S.marks.raw);
  const code = (k: PMNode | undefined) => !raw(k) && !!mark(k, S.marks.code);
  const cell = block.type.spec.tableRole != null;
  const out = kids.map((k) => k.marks);
  for (let i = 0; i < kids.length;) {
    const shown = raw(kids[i]);
    let to = i + 1;
    while (shown ? raw(kids[to])?.eq(shown) : code(kids[i]) && code(kids[to])) to++;
    const piece = kids.slice(i, to);
    const noCode = !!shown || (cell && BACKSLASH_BAR.test(piece.map((k) => k.text ?? "").join("")));
    for (let j = i; j < to; j++) {
      out[j] = kids[j].marks.filter((m) => {
        if (m.type === S.marks.code) return !noCode;
        if (!shown || m.type === S.marks.raw || m.type === S.marks.src) return true;
        // Bold on half of a footnote's `[^1]` would be written into the middle of it.
        return piece.every((p) => !!mark(p, m.type));
      });
    }
    i = to;
  }
  return out.some((marks, i) => marks.length < kids[i].marks.length) ? out : null;
}

/** Whether a paragraph or heading can be set to a side where it stands. In an item the tags would take the
 *  place of the words its bullet and checkbox go with. */
export const canTakeSide = ($pos: ResolvedPos): boolean => {
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type === S.nodes.list_item) return false;
  return true;
};

/** The block with only what it can be saved with. */
export function sayable(block: PMNode): PMNode {
  const cut = !canBreak(block) && block.children.some(isBreak);
  const marks = keeps(block);
  if (!marks && !cut) return block;
  return block.type.create(
    block.attrs,
    block.children.map((k, i) => {
      if (cut && isBreak(k)) return spaceFor(k);
      return marks ? k.mark(marks[i]) : k;
    }),
  );
}

/** Takes such things off as soon as they are put on, or as what is typed makes them so. */
export const onlySayable = new Plugin({
  appendTransaction(trs, old, state) {
    if (!trs.some((t) => t.docChanged)) return null;
    const from = old.doc.content.findDiffStart(state.doc.content);
    const to = old.doc.content.findDiffEnd(state.doc.content);
    if (from == null || !to) return null;
    const tr = state.tr;
    state.doc.nodesBetween(
      Math.min(from, to.b),
      Math.min(Math.max(from, to.b), state.doc.content.size),
      (block, pos) => {
        // A checkbox goes with words. In front of a heading, a quote or code the reader shows `[ ]`.
        if (block.attrs.checked != null && block.firstChild!.type !== S.nodes.paragraph) {
          tr.setNodeAttribute(pos, "checked", null);
        }
        if (!block.isTextblock) return true;
        if (block.attrs.align && !canTakeSide(state.doc.resolve(pos))) {
          tr.setNodeAttribute(pos, "align", null);
        }
        const marks = keeps(block);
        const whole = canBreak(block);
        block.forEach((k, offset, i) => {
          const at = pos + 1 + offset;
          if (!whole && isBreak(k)) tr.replaceWith(at, at + 1, spaceFor(k));
          for (const m of k.marks) {
            if (marks && !marks[i].includes(m)) tr.removeMark(at, at + k.nodeSize, m);
          }
        });
        return false;
      },
    );
    return tr.docChanged ? tr : null;
  },
});
