// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Another text of the document that is open, brought onto the page: what came from its original while
// somebody reads or types here. Only what is different is replaced, so the cursor, the selection and Undo
// stay where they were.

import type { Node as PMNode } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

import type { Origin, Parsed } from "./parse";

/** The most comparisons of one block with another; past that the middle is replaced as a whole. */
const MOST = 1_000_000;

/** Which blocks of `a` and `b` are the same, in order: pairs of places. */
function pairs(a: readonly PMNode[], b: readonly PMNode[]): [number, number][] {
  const out: [number, number][] = [];
  let head = 0;
  while (head < a.length && head < b.length && a[head].eq(b[head])) out.push([head, head++]);
  let tail = 0;
  const left = () => Math.min(a.length, b.length) - head - tail;
  while (left() > 0 && a[a.length - 1 - tail].eq(b[b.length - 1 - tail])) tail++;
  const [n, m] = [a.length - head - tail, b.length - head - tail];
  if (n && m && n * m <= MOST) {
    // The longest run of blocks both have.
    const long = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        long[i][j] = a[head + i].eq(b[head + j])
          ? long[i + 1][j + 1] + 1
          : Math.max(long[i + 1][j], long[i][j + 1]);
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[head + i].eq(b[head + j])) out.push([head + i++, head + j++]);
      else if (long[i + 1][j] >= long[i][j + 1]) i++;
      else j++;
    }
  }
  for (let t = tail; t > 0; t--) out.push([a.length - t, b.length - t]);
  return out;
}

/** Make `old`, which starts at `pos`, say what `now` says, by its one stretch that is different. */
function within(tr: Transaction, old: PMNode, now: PMNode, pos: number): void {
  const from = old.content.findDiffStart(now.content);
  const end = old.content.findDiffEnd(now.content);
  if (from == null || !end) return;
  // "aa" after "a" can be found to end before it starts.
  const over = Math.max(0, from - Math.min(end.a, end.b));
  const at = pos + 1;
  tr.replace(at + from, at + end.a + over, now.slice(from, end.b + over));
}

/** `state` with the page of `fresh`, or null when it can't be had that way. The nodes of its page are the
 *  ones the text was read from, for the one that writes it out again (`Source.origins`). */
export function bringTo(state: EditorState, fresh: Parsed): EditorState | null {
  try {
    const { tr } = state;
    const a = state.doc.children;
    const b = fresh.doc.children;
    const starts: number[] = [];
    a.reduce((pos, node) => (starts.push(pos), pos + node.nodeSize), 0);
    const same = [...pairs(a, b), [a.length, b.length] as [number, number]];
    // From the end, so that the places before stay as they are.
    for (let k = same.length - 1; k >= 0; k--) {
      const [i, j] = same[k];
      const [i0, j0] = k ? [same[k - 1][0] + 1, same[k - 1][1] + 1] : [0, 0];
      const gone = a.slice(i0, i);
      const come = b.slice(j0, j);
      const alike =
        gone.length === come.length &&
        gone.every((old, n) => old.isTextblock && old.type === come[n].type);
      if (alike && gone.every((old, n) => old.hasMarkup(come[n].type, come[n].attrs))) {
        for (let n = gone.length - 1; n >= 0; n--) within(tr, gone[n], come[n], starts[i0 + n]);
      } else if (gone.length || come.length) {
        const from = starts[i0] ?? state.doc.content.size;
        tr.replaceWith(from, starts[i] ?? state.doc.content.size, come);
      }
    }
    const next = state.apply(tr.setMeta("addToHistory", false));
    if (!next.doc.eq(fresh.doc)) return null;
    tell(next.doc, fresh.doc, fresh.source.origins);
    return next;
  } catch {
    return null;
  }
}

/** Two equal pages: what is known of each node of `of` is so of the same one of `page`. */
function tell(page: PMNode, of: PMNode, origins: Map<PMNode, Origin>): void {
  const known = origins.get(of);
  if (known) origins.set(page, known);
  page.children.forEach((child, i) => tell(child, of.child(i), origins));
}
