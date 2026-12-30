// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Find and replace in the document editor. On the page the words are looked for in each block's own text,
// so bold in the middle of a word doesn't hide it; in the Markdown view, in the text as it is.

import type { Node as PMNode } from "prosemirror-model";
import { type Command, Plugin, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

export interface Query {
  words: string;
  matchCase: boolean;
}

export interface Spot {
  from: number;
  to: number;
}

/** Everywhere `text` has the words, in order. */
export function spotsIn(text: string, { words, matchCase }: Query): Spot[] {
  if (!words) return [];
  // (Not by lowering both: some letters are longer in small than in capital.)
  const re = new RegExp(words.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), matchCase ? "gu" : "giu");
  return Array.from(text.matchAll(re), (m) => ({ from: m.index, to: m.index + m[0].length }));
}

function spotsOn(doc: PMNode, query: Query): Spot[] {
  const out: Spot[] = [];
  if (!query.words) return out;
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    // Every break is one position long, as it is one character here.
    const text = block.textBetween(0, block.content.size, "", "\n");
    for (const s of spotsIn(text, query)) out.push({ from: pos + 1 + s.from, to: pos + 1 + s.to });
    return false;
  });
  return out;
}

/** Which of `spots` is the one selected, or -1. */
export const spotAt = (spots: readonly Spot[], at: Spot): number =>
  spots.findIndex((s) => s.from === at.from && s.to === at.to);

/** The spot to go to from what is selected now: the next one, the one before, or the first from here on
 *  (0). Round the end and on. */
export function spotFrom(spots: readonly Spot[], at: Spot, dir: 1 | -1 | 0): Spot | null {
  if (!spots.length) return null;
  if (dir < 0) return [...spots].reverse().find((s) => s.to <= at.from) ?? spots[spots.length - 1];
  const from = dir ? at.to : at.from;
  return spots.find((s) => s.from >= from) ?? spots[0];
}

interface Found {
  query: Query;
  spots: Spot[];
}

/** More places than this are counted, and only the one it is on is marked: drawing them all would hold up
 *  every key press. */
export const MOST_MARKED = 2000;

export const finding: Plugin<Found | null> = new Plugin<Found | null>({
  state: {
    init: () => null,
    apply(tr, was) {
      const query = tr.getMeta(finding) as Query | null | undefined;
      if (query !== undefined) return query && { query, spots: spotsOn(tr.doc, query) };
      return was && tr.docChanged ? { query: was.query, spots: spotsOn(tr.doc, was.query) } : was;
    },
  },
  props: {
    decorations(state) {
      const found = finding.getState(state);
      if (!found?.spots.length) return null;
      const now = spotAt(found.spots, state.selection);
      const mark = ({ from, to }: Spot, name: string) =>
        Decoration.inline(from, to, { class: name });
      const marks =
        found.spots.length > MOST_MARKED ? [] : found.spots.map((s) => mark(s, "pm-doc-found"));
      if (now >= 0) marks.push(mark(found.spots[now], "pm-doc-found-now"));
      return DecorationSet.create(state.doc, marks);
    },
  },
});

/** Look for `query` on the page, or stop looking. */
export const setQuery =
  (query: Query | null): Command =>
  (state, dispatch) => {
    dispatch?.(state.tr.setMeta(finding, query));
    return true;
  };

export const goToSpot =
  (dir: 1 | -1 | 0): Command =>
  (state, dispatch) => {
    const spot = spotFrom(finding.getState(state)?.spots ?? [], state.selection, dir);
    if (!spot) return false;
    const { tr, doc } = state;
    dispatch?.(tr.setSelection(TextSelection.create(doc, spot.from, spot.to)).scrollIntoView());
    return true;
  };

/** Put `words` in the place of the spot that is selected, or of every one. They look like what was there. */
export const replaceSpots =
  (words: string, all: boolean): Command =>
  (state, dispatch) => {
    const spots = finding.getState(state)?.spots ?? [];
    const now = all ? spots : spots.filter((_, i) => i === spotAt(spots, state.selection));
    if (!now.length) return false;
    if (!dispatch) return true;
    const { tr } = state;
    for (const { from, to } of [...now].reverse()) {
      if (words) tr.insertText(words, from, to);
      else tr.delete(from, to);
    }
    if (!all) {
      const end = now[0].from + words.length;
      tr.setSelection(TextSelection.create(tr.doc, end));
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
