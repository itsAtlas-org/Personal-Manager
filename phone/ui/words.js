// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Puts together what is heard. Android's recogniser says a sentence over and over while it listens
// (`partial`), says it a last time when it stops at a pause (`piece`), and then begins again at nothing.
// Some phones begin again without saying so, or go on with the last few sentences and leave out those before
// them. Nothing that was heard once may go away because of that, and nothing may stand there twice.
//
// A word is `{s, k, gap}`: as it is written, as it is compared, and whether a pause came after it.

/** Sounds that aren't words. In other languages some of them are. */
const HUMS = new Set(["um", "umm", "uh", "uhh", "uhm", "erm", "er", "hmm", "mm", "mhm"]);
const cap = (s) => s && s[0].toUpperCase() + s.slice(1);

function take(text, hums) {
  const out = [];
  let big = false;
  for (const s of (text ?? "").trim().split(/\s+/)) {
    const k = s
      .toLowerCase()
      .replace(/’/g, "'")
      .replace(/[^\p{L}\p{M}\p{N}']+/gu, "");
    if (!k) {
      if (s && out.length) out.at(-1).s += /^[,.;:!?]+$/.test(s) ? s : ` ${s}`;
      continue;
    }
    if (hums?.has(k)) {
      big ||= /^\p{Lu}/u.test(s);
      // "milk, um, bread": the comma before it does. "milk um. Bread": the full stop is the sentence's.
      const end = /[.!?]$/.exec(s);
      if (end && out.length && !/[.!?,;:]$/.test(out.at(-1).s)) out.at(-1).s += end[0];
      continue;
    }
    out.push({ s: big ? cap(s) : s, k });
    big = false;
  }
  return out;
}
const write = (list) => list.map((w) => w.s).join(" ");
const keys = (list) => list.map((w) => w.k);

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

/** Two ways to hear one long word. Short words and numbers are different words: "Ben" isn't "Ann". */
function close(a, b) {
  if (Math.min(a.length, b.length) < 5 || /\d/.test(a + b) || COUNT.includes(a)) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= Math.max(a.length, b.length) / 4;
}

/**
 * Where in `a` the words begin that `b` says again from there on, or -1. The last of them may have been
 * half a word. At least `least` words, since one word alone is easily said twice.
 */
function again(a, b, least = 2) {
  for (let i = Math.max(0, a.length - 80); i <= a.length - least; i++) {
    const n = a.length - i;
    if (n > b.length || a[i].k !== b[0].k) continue;
    let other = 0;
    let j = 0;
    for (; j < n; j++) {
      const [x, y] = [a[i + j].k, b[j].k];
      if (x === y || (j === n - 1 && j > 1 && x.length > 2 && y.startsWith(x))) continue;
      if (!close(x, y) || ++other > n / 4) break;
    }
    if (j === n) return i;
  }
  return -1;
}

/** The pauses of `old` at the same words of `next`. */
function carry(old, next) {
  if (!old.some((w) => w.gap)) return next;
  const [n, m] = [old.length, next.length];
  const t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      t[i][j] = old[i].k === next[j].k ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  for (let i = 0, j = 0; i < n && j < m;)
    if (old[i].k === next[j].k) {
      next[j].gap ||= old[i].gap;
      i++;
      j++;
    } else if (t[i + 1][j] >= t[i][j + 1]) i++;
    else j++;
  return next;
}

/** `b` after `a`, with what it says again only once. */
function meld(a, b, least) {
  if (!a.length || !b.length) return a.length ? a : b;
  const i = again(a, b, least);
  return i < 0 ? [...a, ...b] : [...a.slice(0, i), ...carry(a.slice(i), b)];
}

/** Whether `next` begins something new, rather than saying `now` again with more or better words. When it
 *  isn't clear, it does: a word too many can be taken out, a lost one can't be said for the person. */
function fresh(now, next, pause) {
  const [a, b] = [keys(now), keys(next)];
  if (!a.length || !b.length) return false;
  if (b.length <= a.length / 2 && a.length - b.length >= 2) return true;
  if (!pause) return false;
  const same = alike(a, b);
  return same === b.length ? b.length < a.length : same === 0 && share(a, b) < 0.34;
}

/** So long without a new word is a pause. Somebody who speaks on is heard every quarter of a second. */
const PAUSE = 750;

export function listener(language = "en") {
  const hums = /^en\b/i.test(language) ? HUMS : null;
  let done = [];
  // What the recogniser has settled since it last began: its last word on it may come for all of it.
  let since = [];
  let now = [];
  let at = 0;
  let grew = 0;
  const all = () => meld(meld(done, since, 3), now, since.length ? 2 : 3);
  return {
    /** Take what Android said. Gives back all the words so far. */
    hear(e, when = Date.now()) {
      if (e.kind === "partial" && e.text) {
        const next = take(e.text, hums);
        if (!next.length) return write(all());
        const more = keys(next).join(" ") !== keys(now).join(" ");
        if (more && now.length && when - grew > PAUSE) now.at(-1).gap = true;
        const i = again(now, next);
        if (i > 0) {
          since = meld(since, now.slice(0, i));
          now = now.slice(i);
        } else if (i < 0 && fresh(now, next, when - at > 900)) {
          since = meld(since, now);
          now = [];
        }
        now = carry(now, next);
        at = when;
        if (more) grew = when;
      } else if (e.kind === "piece") {
        const heard = meld(since, now);
        const last = take(e.text, hums);
        const i = again(heard, last);
        let whole = heard;
        if (i > 0) whole = meld(heard, last);
        else if (last.length && share(keys(heard), keys(last)) >= 0.7) whole = carry(heard, last);
        else if (last.length && share(keys(now), keys(last)) >= 0.4)
          whole = meld(since, carry(now, last));
        else if (last.length) whole = meld(heard, last);
        if (whole.length) {
          whole.at(-1).gap = true;
          done = meld(done, whole, 3);
        }
        since = [];
        now = [];
      }
      return write(all());
    },
    text: () => write(all()),
    /** What is certain, and what may still change. */
    parts() {
      const sure = meld(done, since, 3);
      const i = now.length ? again(sure, now, since.length ? 2 : 3) : -1;
      return [write(i < 0 ? sure : sure.slice(0, i)), write(now)];
    },
    /** As a list (`listOf`). */
    list: (o) => listOf(all(), o),
  };
}

/** Spoken words as a sentence: a capital at the start, a full stop at the end. */
export function sentence(t) {
  const s = t.trim().replace(/\s+/g, " ");
  if (!s) return "";
  return cap(s) + (/[.!?…]$/.test(s) ? "" : ".");
}

// --- a list out of what was said ------------------------------------------------------------------------

const COUNT =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(
    " ",
  );
const ORDER = "- first second third fourth fifth sixth seventh eighth ninth tenth".split(" ");
/** What "number two" is heard as. */
const SOUNDS = { won: 1, to: 2, too: 2, tree: 3, for: 4, fore: 4, ate: 8 };
const LABEL = new Set(["number", "item", "point", "step", "no"]);
/** What only leads to the next thing. */
const LEAD = new Set(["and", "then", "so", "also", "plus", "okay", "ok", "next", "the", "finally"]);
const ends = (w) => !w || w.gap || /[,.;:!?]$/.test(w.s);

const count = (k) => (/^\d{1,2}$/.test(k ?? "") ? +k : COUNT.indexOf(k));
const order = (k) => ORDER.indexOf((k ?? "").replace(/ly$/, ""));

/** "Number one … number two …", or "first … second …": where each begins, and its first word. */
function numbered(list) {
  const from = (i) => {
    while (i > 0 && LEAD.has(list[i - 1].k)) i--;
    return i;
  };
  const marks = [];
  let n = 0;
  for (let i = 0; i < list.length - 1; i++) {
    const v = LABEL.has(list[i].k) ? (SOUNDS[list[i + 1].k] ?? count(list[i + 1].k)) : -1;
    if (v <= n || v > n + 2 || (!n && v !== 1)) continue;
    // One was heard without its "number": "um, the three, we do this".
    if (v === n + 2)
      for (let j = marks.at(-1).to + 1; j < i; j++)
        if (count(list[j].k) === n + 1 && (ends(list[j - 1]) || LEAD.has(list[j - 1].k))) {
          marks.push({ from: from(j), to: j + 1 });
          break;
        }
    marks.push({ from: from(i), to: i + 2 });
    n = v;
  }
  if (marks.length > 1) return marks;
  marks.length = n = 0;
  for (let i = 0; i < list.length - 1; i++) {
    const last = n > 1 && ["lastly", "finally"].includes(list[i].k);
    if (!last && order(list[i].k) !== n + 1) continue;
    const at = from(i);
    if (at === i && !ends(list[i - 1])) continue;
    const to = list[i + 1].k === "of" && list[i + 2]?.k === "all" ? i + 3 : i + 1;
    marks.push({ from: at, to });
    n++;
  }
  return marks.length > 1 ? marks : null;
}

/** Words that go on with what was before them, whatever pause or stop was heard. */
const GOES_ON = new Set(
  "like for because with without which who such including except from or of as until unless".split(
    " ",
  ),
);
/** Words that nothing ends with. */
const OPEN = new Set(
  "a an the and or of for to with like my your our his her their some any in on at from by is are i we you it's i'm need get buy than about".split(
    " ",
  ),
);
const PAIRS =
  /^(salt and (pepper|vinegar)|bread and butter|fish and chips|mac(aroni)? and cheese|peanut butter and|oil and vinegar|cream and|pen and paper|gin and tonic|black and|research and|terms and|hide and|washing and|drag and|cut and|arts and|knife and fork|knives and forks|bed and breakfast)/i;

/** The words between the pauses and the stops. */
function pieces(list) {
  const out = [[]];
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const [k, k2] = [w.k, list[i + 1]?.k];
    // "Next item", "new line": said for the list, not for the person.
    if (
      (k === "next" && ["item", "one", "line"].includes(k2)) ||
      (k === "new" && ["item", "line"].includes(k2))
    ) {
      out.push([]);
      i++;
      continue;
    }
    const last = out.at(-1);
    if (last.length) {
      const before = last.at(-1);
      const stop = /[,.;:!?]$/.test(before.s);
      const then = k === "and" && k2 === "then";
      if (GOES_ON.has(k) && !then) {
        if (stop) {
          last.splice(-1, 1, { ...before, s: before.s.replace(/[,.;:]+$/, "") });
          last.push({ ...w, s: w.s[0].toLowerCase() + w.s.slice(1) });
          continue;
        }
      } else if (then || stop || (before.gap && !OPEN.has(before.k))) {
        out.push([w]);
        continue;
      }
    }
    last.push(w);
  }
  return out;
}

/** As an item: without "and then" before it, and without the stop after it. */
function item(words) {
  let i = 0;
  while (i < words.length - 1 && LEAD.has(words[i].k) && words[i].k !== "the") i++;
  return cap(write(words.slice(i)).replace(/[,.;:]+$/, ""));
}

/** "Here's a shopping list" names the list, and isn't a thing on it. */
const NAMES = /\b(list|checklist|to-?dos?|things to \w+)$/i;
const named = (s) =>
  cap(
    s
      .replace(
        /^((ok|okay|so|right|here's|here is|here are|this is|these are|let's (do|make|start|have)|make|create|start|add|new|it's|i need|i want|me) )+/i,
        "",
      )
      .replace(/^(a|an|my|the|some) /i, ""),
  );

/**
 * What was said, as a list: `{title, items, sure}`. Spoken numbers come first, then pauses, commas and
 * sentences. `sure`: whoever said it meant a list. Without `title` nothing is taken for the list's name.
 */
export function listOf(said, { title = true } = {}) {
  const list = typeof said === "string" ? take(said) : said;
  if (!list.length) return { title: "", items: [], sure: false };
  const marks = numbered(list);
  if (marks) {
    const items = marks.map((m, i) => item(list.slice(m.to, marks[i + 1]?.from)));
    const before = item(list.slice(0, marks[0].from));
    const short = title && before.split(" ").length <= 8;
    return {
      title: short ? named(before) : "",
      items: [...(short ? [] : [before]), ...items].filter(Boolean),
      sure: true,
    };
  }
  let name = "";
  let rest = list;
  // "My shopping list is eggs, milk": the name ends with "list", also where nobody paused.
  const at = list
    .slice(0, 7)
    .findIndex((w, i, a) => NAMES.test(write(a.slice(0, i + 1)).replace(/[,.;:]+$/, "")));
  if (title && at >= 0 && !(GOES_ON.has(list[at + 1]?.k) && !ends(list[at]))) {
    name = named(write(list.slice(0, at + 1)).replace(/[,.;:]+$/, ""));
    rest = list.slice(at + 1);
    if (["is", "are", "has"].includes(rest[0]?.k)) rest = rest.slice(1);
  }
  const items = pieces(rest).map(item).filter(Boolean);
  // "Eggs, milk and bread" are three.
  const two = /^(\S+(?: \S+)?) and (\S+(?: \S+)?)$/i.exec(items.at(-1) ?? "");
  if (two && items.length > 1 && !PAIRS.test(items.at(-1)))
    items.splice(-1, 1, two[1], cap(two[2]));
  // Somebody who only says "call Ben about the list" has no list.
  if (name && !items.length) return { title: "", items: [item(list)], sure: false };
  return { title: name, items, sure: !!name && items.length > 1 };
}
