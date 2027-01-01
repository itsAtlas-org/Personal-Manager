// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The same typing for every library: a made-up document and edits that come out alike each time.

import type { EditorView } from "prosemirror-view";

const WORDS =
  "the plan for the garden needs water light and time before spring so we start early with seeds and small pots then move the strong ones outside when nights stay warm while tools paths and beds wait for their turn".split(
    " ",
  );

/** A small generator of numbers that gives the same row for the same seed. */
export function numbers(seed: number): (below: number) => number {
  let x = seed >>> 0 || 1;
  return (below) => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x % below;
  };
}

export function sampleText(count: number, seed: number): string[] {
  const next = numbers(seed);
  return Array.from({ length: count }, () => {
    const words = Array.from({ length: 14 + next(30) }, () => WORDS[next(WORDS.length)]);
    const text = words.join(" ");
    return `${text[0].toUpperCase()}${text.slice(1)}.`;
  });
}

/** Types like a person: runs of letters in one place, some deleting, now and then a new paragraph or a
 *  word in bold. Each call is one keystroke, so one change to send. */
export function typist(view: EditorView, seed: number): () => void {
  const next = numbers(seed);
  let left = 0;
  let deleting = false;
  // From the end, so that it stays right when the other side types further up. A place that the other
  // side removed is found again at the start of the next run.
  let fromEnd = 0;
  return () => {
    const { state } = view;
    const size = state.doc.content.size;
    let at = size - fromEnd;
    if (left <= 0 || at < 1 || !state.doc.resolve(at).parent.isTextblock) {
      left = 5 + next(35);
      deleting = next(5) === 0;
      for (at = 1 + next(Math.max(1, size - 2)); ; at = (at % (size - 1)) + 1)
        if (state.doc.resolve(at).parent.isTextblock) break;
    }
    left -= 1;
    const place = state.doc.resolve(at);
    const tr = state.tr;
    const dice = next(200);
    if (deleting && place.parentOffset > 0) {
      tr.delete(at - 1, at);
      at -= 1;
    } else if (dice === 0) {
      tr.split(at);
      at += 2;
    } else if (dice === 1 && place.parentOffset > 5) {
      tr.addMark(at - 5, at, state.schema.marks.strong.create());
    } else {
      const word = WORDS[next(WORDS.length)];
      tr.insertText(next(6) === 0 ? " " : word[next(word.length)], at);
      at += 1;
    }
    view.dispatch(tr);
    fromEnd = view.state.doc.content.size - at;
  };
}
