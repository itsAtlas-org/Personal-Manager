// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Did two people change the same paragraph while they were apart? The libraries never say: they join both
// edits into one text, and nobody is told. So each side works out which paragraphs it changed since the two
// last had the same document, they swap those lists, and the same paragraph in both is a clash.

/** One paragraph that was changed on one side. `now` is null if it was removed. */
export interface Edit {
  at: number;
  was: string;
  now: string | null;
}

export interface Clash {
  at: number;
  was: string;
  mine: string | null;
  theirs: string | null;
}

/** What changed from one list of paragraphs to another. New paragraphs are left out: they clash with
 *  nothing. */
export function edits(before: string[], after: string[]): Edit[] {
  const out: Edit[] = [];
  let [b, a] = [0, 0];
  for (const [nextB, nextA] of [...kept(before, after), [before.length, after.length]]) {
    // Between two paragraphs that stayed, what stands at the same place is the same paragraph, changed.
    // With fewer left than there were, each goes to the one it is most like, in order.
    const [gone, come] = [before.slice(b, nextB), after.slice(a, nextA)];
    let from = 0;
    gone.forEach((was, n) => {
      const spare = come.length - from - (gone.length - n);
      const choice = come.slice(from, from + Math.max(1, spare + 1));
      const best = choice.reduce(
        (top, text, i) => {
          const like = alike(was, text);
          return like > top.like ? { like, i } : top;
        },
        { like: gone.length === come.length ? -1 : 0.2, i: -1 },
      );
      out.push({ at: b + n, was, now: best.i < 0 ? null : choice[best.i] });
      if (best.i >= 0) from += best.i + 1;
    });
    [b, a] = [nextB + 1, nextA + 1];
  }
  return out;
}

export function clashes(mine: Edit[], theirs: Edit[]): Clash[] {
  return mine.flatMap((m) => {
    const t = theirs.find((other) => other.at === m.at && other.was === m.was);
    return t && t.now !== m.now ? [{ at: m.at, was: m.was, mine: m.now, theirs: t.now }] : [];
  });
}

/** Pairs of places with the same text in both, as many as can be had in order. */
function kept(before: string[], after: string[]): [number, number][] {
  const best = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let b = before.length - 1; b >= 0; b--)
    for (let a = after.length - 1; a >= 0; a--)
      best[b][a] =
        before[b] === after[a] ? best[b + 1][a + 1] + 1 : Math.max(best[b + 1][a], best[b][a + 1]);
  const out: [number, number][] = [];
  for (let b = 0, a = 0; b < before.length && a < after.length;) {
    if (before[b] === after[a]) out.push([b++, a++]);
    else if (best[b + 1][a] >= best[b][a + 1]) b++;
    else a++;
  }
  return out;
}

/** From 0 to 1: how much of their words two texts share. */
export function alike(one: string, two: string): number {
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const [a, b] = [words(one), words(two)];
  if (!a.length || !b.length) return one === two ? 1 : 0;
  const left = new Map<string, number>();
  for (const word of a) left.set(word, (left.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of b) {
    const n = left.get(word) ?? 0;
    if (n) shared += 1;
    left.set(word, n - 1);
  }
  return (2 * shared) / (a.length + b.length);
}
