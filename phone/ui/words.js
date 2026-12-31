// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Puts together what is heard. Android's recogniser says a sentence over and over while it listens
// (`partial`), says it a last time when it stops at a pause (`piece`), and then begins again at nothing.
// Some phones begin again without saying so. Nothing that was heard once may go away because of that.

const words = (t) => t.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];

/** How many words at the start of both are the same. */
const alike = (a, b) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/** The share of the words of `a` that `b` has too. */
const share = (a, b) => {
  if (!a.length) return 1;
  const left = new Map();
  for (const w of b) left.set(w, (left.get(w) ?? 0) + 1);
  let n = 0;
  for (const w of a) {
    const have = left.get(w) ?? 0;
    if (have) {
      left.set(w, have - 1);
      n++;
    }
  }
  return n / a.length;
};

const join = (a, b) => (a && b ? `${a.trimEnd()} ${b.trimStart()}` : a || b);

/** Whether `next` begins something new, rather than saying `now` again with more or better words. When it
 *  isn't clear, it does: a word too many can be taken out, a lost one can't be said for the person. */
function fresh(now, next, pause) {
  const [a, b] = [words(now), words(next)];
  if (!a.length || !b.length) return false;
  if (b.length <= a.length / 2 && a.length - b.length >= 2) return true;
  if (!pause) return false;
  const same = alike(a, b);
  return same === b.length ? b.length < a.length : same === 0 && share(a, b) < 0.34;
}

export function listener() {
  let done = "";
  // What the recogniser has settled since it last began: its last word on it may come for all of it.
  let since = "";
  let now = "";
  let at = 0;
  const text = () => join(join(done, since), now);
  return {
    /** Take what Android said. Gives back all the words so far. */
    hear(e, when = Date.now()) {
      if (e.kind === "partial" && e.text) {
        if (fresh(now, e.text, when - at > 900)) {
          since = join(since, now);
          now = "";
        }
        now = e.text;
        at = when;
      } else if (e.kind === "piece") {
        const all = join(since, now);
        if (!e.text) done = join(done, all);
        else if (share(words(all), words(e.text)) >= 0.7) done = join(done, e.text);
        else
          done = join(
            join(done, since),
            share(words(now), words(e.text)) >= 0.4 ? e.text : join(now, e.text),
          );
        since = now = "";
      }
      return text();
    },
    text,
    /** What is certain, and what may still change. */
    parts: () => [join(done, since), now],
  };
}

/** Spoken words as a sentence: a capital at the start, a full stop at the end. */
export function sentence(t) {
  const s = t.trim().replace(/\s+/g, " ");
  if (!s) return "";
  return s[0].toUpperCase() + s.slice(1) + (/[.!?…]$/.test(s) ? "" : ".");
}
