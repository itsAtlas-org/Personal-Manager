// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The toolbar and the keys for the Markdown view of the document editor: each writes the marks a person
// would type. Pure: text and selection in, one replacement out. No DOM: docEditor/PlainDocEditor.tsx puts
// it in the box. What the text means is decided by the codec (parse.ts) when it goes back to the page;
// this only has to know the marks it writes itself, line by line.

import {
  type Side,
  sideTags,
  tagsFor,
  textTag,
  type TextTag,
  type TextTagName,
} from "../markdownTags";
import { pictureMarkdown } from "../pictures";
import type { FormatKey, FormatState } from "./editing";
import type { ListKind } from "./lists";

/** Replace `from` to `to` with `insert`, then select `select`. */
export interface PlainEdit {
  from: number;
  to: number;
  insert: string;
  select: readonly [number, number];
}

// --- lines ---------------------------------------------------------------------------------------

const lineStart = (text: string, at: number) => text.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (text: string, at: number) => {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
};

/** One line's marks, in the order they stand. They and `words` make up the line again. */
interface Line {
  /** Its quote marks, each with the space after it. */
  quote: string;
  indent: string;
  /** "- " or "1. ", with the space after it, and "[ ] " after that. */
  marker: string;
  box: string;
  /** "## ". */
  heading: string;
  words: string;
}

const QUOTE = /^(?:[ \t]{0,3}> ?)*/;
const MARKER = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;
const BOX = /^\[[ xX]\](?:[ \t]+|$)/;
const HEADING = /^#{1,6}(?:[ \t]+|$)/;
const RULE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;

function readLine(line: string): Line {
  const quote = QUOTE.exec(line)![0];
  let rest = line.slice(quote.length);
  const take = (re: RegExp): string => {
    const found = re.exec(rest)?.[0] ?? "";
    rest = rest.slice(found.length);
    return found;
  };
  const indent = take(/^[ \t]*/);
  const marker = RULE.test(rest) ? "" : take(MARKER);
  const box = marker ? take(BOX) : "";
  const heading = take(HEADING);
  return { quote, indent, marker, box, heading, words: rest };
}

const written = (l: Line): string => l.quote + l.indent + l.marker + l.box + l.heading + l.words;
const isBlank = (l: Line): boolean => l.indent + l.marker + l.heading + l.words === l.indent;

function kindOf(l: Line): ListKind | null {
  if (!l.marker) return null;
  return l.box ? "checkbox" : /^\d/.test(l.marker) ? "number" : "bullet";
}
const levelOf = (l: Line): number => l.heading.trim().length;

// --- code ----------------------------------------------------------------------------------------

/** A code block between its fences. */
interface Fence {
  from: number;
  to: number;
  /** The lines between the fences. Equal where there are none. */
  bodyFrom: number;
  bodyTo: number;
}

let read: { text: string; fences: Fence[] } | null = null;

/** Every fenced block, in order. One that is never closed goes on to the end. Kept for the text it was
 *  read from: the toolbar asks at every move of the cursor. */
function fencesIn(text: string): Fence[] {
  if (read?.text === text) return read.fences;
  const fences: Fence[] = [];
  let open: { mark: string; from: number; bodyFrom: number } | null = null;
  for (const m of text.matchAll(/^[ \t>]*(`{3,}|~{3,})(.*)$/gm)) {
    const end = m.index + m[0].length;
    if (!open) {
      if (m[1][0] === "`" && m[2].includes("`")) continue;
      open = { mark: m[1], from: m.index, bodyFrom: Math.min(end + 1, text.length) };
    } else if (m[1].startsWith(open.mark) && m[2].trim() === "") {
      const bodyTo = Math.max(open.bodyFrom, m.index - 1);
      fences.push({ from: open.from, to: end, bodyFrom: open.bodyFrom, bodyTo });
      open = null;
    }
  }
  if (open) {
    const { from, bodyFrom } = open;
    fences.push({ from, to: text.length, bodyFrom, bodyTo: text.length });
  }
  read = { text, fences };
  return fences;
}

const fenceAt = (text: string, at: number): Fence | null =>
  fencesIn(text).find((f) => f.from <= at && at <= f.to) ?? null;

// --- marks inside a line -------------------------------------------------------------------------

type SignKey = "bold" | "italic" | "strike" | "code";
type TagKey = "underline" | "sub" | "sup" | "colour" | "highlight";
type MarkKey = SignKey | TagKey;

const TAG_KEYS: Record<TextTagName, TagKey> = {
  u: "underline",
  sub: "sub",
  sup: "sup",
  span: "colour",
  mark: "highlight",
};
const TAG_OF = Object.fromEntries(
  Object.entries(TAG_KEYS).map(([tag, key]) => [key, tag]),
) as Record<TagKey, TextTagName>;
const MARK_KEYS: readonly MarkKey[] = [
  "code",
  "bold",
  "italic",
  "strike",
  ...Object.values(TAG_KEYS),
];
const isTagKey = (key: string): key is TagKey => key in TAG_OF;

/** A stretch of one line that carries a mark: `from` to `to`, `open` and `close` characters of it at its
 *  ends. */
interface Span {
  from: number;
  to: number;
  open: number;
  close: number;
  /** A tag's colour. */
  colour?: string | null;
}

const both = (size: number) => ({ open: size, close: size });

/** The stretches of a line that carry each mark, by Markdown's rules as far as a toolbar needs them: a
 *  mark opens before a character and closes after one, and an underscore only at the edge of a word. */
function spansIn(line: string): Record<MarkKey, Span[]> {
  const spans = Object.fromEntries(MARK_KEYS.map((k): [string, Span[]] => [k, []])) as Record<
    MarkKey,
    Span[]
  >;
  let open: { run: string; at: number }[] = [];
  let tags: (TextTag & { at: number; end: number })[] = [];
  const RUN = /\\.|`+|\*+|_+|~~|<[^<>]*>/g;
  for (let m = RUN.exec(line); m; m = RUN.exec(line)) {
    const run = m[0];
    const at = m.index;
    const end = at + run.length;
    if (run[0] === "\\") continue;
    if (run[0] === "<") {
      const starts = textTag(run);
      if (starts) tags.push({ ...starts, at, end });
      const closes = /^<\/(\w+)>$/.exec(run)?.[1].toLowerCase();
      const mate = closes ? tags.map((t) => t.tag as string).lastIndexOf(closes) : -1;
      if (mate < 0) continue;
      const { tag, colour, ...from } = tags[mate];
      tags = tags.slice(0, mate);
      const size = { open: from.end - from.at, close: run.length };
      if (from.end < at) spans[TAG_KEYS[tag]].push({ from: from.at, to: end, ...size, colour });
      continue;
    }
    if (run[0] === "`") {
      const close = closingTicks(line, end, run.length);
      if (close < 0) continue;
      spans.code.push({ from: at, to: close + run.length, ...both(run.length) });
      RUN.lastIndex = close + run.length;
      continue;
    }
    if (run.length > 3) continue;
    const before = line[at - 1] ?? " ";
    const after = line[end] ?? " ";
    const word = (c: string) => run[0] === "_" && /[\p{L}\p{N}]/u.test(c);
    const mate = open.map((o) => o.run).lastIndexOf(run);
    if (mate >= 0 && /\S/.test(before) && !word(after)) {
      const from = open[mate].at;
      open = open.slice(0, mate);
      if (run === "~~") spans.strike.push({ from, to: end, ...both(2) });
      else {
        // Three are both: the two outside are the bold's here, whichever way round they are read.
        if (run.length > 1) spans.bold.push({ from, to: end, ...both(2) });
        if (run.length === 1) spans.italic.push({ from, to: end, ...both(1) });
        if (run.length === 3) spans.italic.push({ from: from + 2, to: end - 2, ...both(1) });
      }
    } else if (/\S/.test(after) && !word(before)) open.push({ run, at });
  }
  return spans;
}

/** Where the run of exactly `size` backticks after `at` starts, or -1. */
function closingTicks(line: string, at: number, size: number): number {
  for (const m of line.slice(at).matchAll(/`+/g)) if (m[0].length === size) return at + m.index;
  return -1;
}

const MARKS: Record<Exclude<SignKey, "code">, string> = {
  bold: "**",
  italic: "*",
  strike: "~~",
};

/** `words` with the mark round them, the spaces at either end left outside: a mark beside a space is
 *  just a character. */
function marked(
  words: string,
  key: MarkKey,
  colour: string | null = null,
): { before: string; core: string; after: string } {
  const core = words.trim();
  if (!core) return { before: "", core: words, after: "" };
  const lead = words.slice(0, words.indexOf(core));
  const trail = words.slice(lead.length + core.length);
  if (isTagKey(key)) {
    const [open, close] = tagsFor({ tag: TAG_OF[key], colour });
    return { before: lead + open, core, after: close + trail };
  }
  let mark = key === "code" ? "`" : MARKS[key];
  let pad = "";
  if (key === "code") {
    // A run of a length that isn't among the words.
    const runs = new Set([...core.matchAll(/`+/g)].map((m) => m[0].length));
    while (runs.has(mark.length)) mark += "`";
    if (core.startsWith("`") || core.endsWith("`")) pad = " ";
  }
  return { before: lead + mark + pad, core, after: pad + mark + trail };
}

/** Nothing but other marks and space: no words to carry one. */
const isBare = (words: string) => /^(?:[*_~`\s]|<[^<>]*>)*$/.test(words);

/** Whether all of `from` to `to` of the line carries the mark. */
const carrier = (spans: Span[], from: number, to: number): Span | undefined =>
  spans.find((s) => (s.from <= from && to <= s.to && from < to) || inSpan(s, from, to));
const inSpan = (s: Span, from: number, to: number) =>
  s.from + s.open <= from && to <= s.to - s.close;

/** The part of a line that is chosen, without its marks at the start and the spaces round the words. */
function chosen(line: string, from: number, to: number): [number, number] {
  const l = readLine(line);
  const start = line.length - l.words.length;
  let a = Math.max(from, start);
  let b = Math.max(a, to);
  while (a < b && /\s/.test(line[a])) a++;
  while (a < b && /\s/.test(line[b - 1])) b--;
  return [a, b];
}

/** A line, and where the words chosen in it are. */
interface Chosen {
  line: string;
  from: number;
  to: number;
}

/** The line with the mark taken off `from` to `to`. The words of a stretch on either side of those keep
 *  theirs, but code is taken off whole, and so is a stretch the cursor is only in. */
function takeOff({ line, from, to }: Chosen, key: MarkKey): Chosen {
  const met = spansIn(line)[key].filter((s) =>
    from === to ? inSpan(s, from, to) : s.from < to && from < s.to,
  );
  for (const s of met.sort((x, y) => y.from - x.from)) {
    const [start, end] = [s.from + s.open, s.to - s.close];
    const whole = from === to || key === "code";
    const a = whole ? start : Math.min(Math.max(from, start), end);
    const b = whole ? end : Math.min(Math.max(to, a), end);
    const kept = (words: string) => {
      const core = words.trim();
      if (!core || isBare(core)) return words;
      return words.replace(core, () => line.slice(s.from, start) + core + line.slice(end, s.to));
    };
    const head = kept(line.slice(start, a));
    const now = head + line.slice(a, b) + kept(line.slice(b, end));
    const moved = (at: number) => {
      if (at <= s.from) return at;
      if (at >= s.to) return at + now.length - (s.to - s.from);
      return s.from + head.length + Math.min(Math.max(at, a), b) - a;
    };
    line = line.slice(0, s.from) + now + line.slice(s.to);
    [from, to] = [moved(from), moved(to)];
  }
  return { line, from, to };
}

/** The line with the mark put on `from` to `to`. What carries it already, wholly or in part, is taken in,
 *  or its marks would end the new ones. */
function putOn({ line, from, to }: Chosen, key: MarkKey, colour: string | null = null): Chosen {
  const met = spansIn(line)[key].filter((s) => s.from < to && from < s.to);
  const a = Math.min(from, ...met.map((s) => s.from));
  const b = Math.max(to, ...met.map((s) => s.to));
  let words = line.slice(a, b);
  for (const s of met.sort((x, y) => y.from - x.from)) {
    words =
      words.slice(0, s.from - a) +
      line.slice(s.from + s.open, s.to - s.close) +
      words.slice(s.to - a);
  }
  const { before, core, after } = marked(words, key, colour);
  return {
    line: line.slice(0, a) + before + core + after + line.slice(b),
    from: a + before.length,
    to: a + before.length + core.length,
  };
}

/** The lines `from` to `to` is in, each with what is chosen in it. */
function chosenLines(text: string, from: number, to: number): Chosen[] {
  let at = lineStart(text, from);
  return text
    .slice(at, lineEnd(text, to))
    .split("\n")
    .map((line) => {
      const base = at;
      at += line.length + 1;
      const [a, b] = chosen(line, from - base, Math.min(to - base, line.length));
      return { line, from: a, to: b };
    });
}

/** `edit` done to every line with words chosen in it, or to the one the cursor is in. */
function inLines(
  text: string,
  from: number,
  to: number,
  edit: (c: Chosen) => Chosen,
): PlainEdit | null {
  const start = lineStart(text, from);
  const lines = chosenLines(text, from, to);
  if (from !== to && !lines.some((c) => c.from < c.to)) return null;
  let insert = "";
  let select: [number, number] | null = null;
  lines.forEach((c, i) => {
    if (i > 0) insert += "\n";
    const base = start + insert.length;
    const has = from === to || c.from < c.to;
    const done = has ? edit(c) : c;
    insert += done.line;
    if (has) select = [select ? select[0] : base + done.from, base + done.to];
  });
  return { from: start, to: lineEnd(text, to), insert, select: select! };
}

/** Marks at the cursor, for what is typed next. Pressed again before anything is, they go. */
function marksHere(text: string, at: number, open: string, close: string): PlainEdit {
  if (text.slice(at - open.length, at) === open && text.startsWith(close, at)) {
    const back = at - open.length;
    return { from: back, to: at + close.length, insert: "", select: [back, back] };
  }
  const start = lineStart(text, at);
  const [first] = chosen(text.slice(start, lineEnd(text, at)), at - start, at - start);
  const here = Math.max(at, start + first);
  const inside = here + open.length;
  return { from: here, to: here, insert: open + close, select: [inside, inside] };
}

function toggleMark(text: string, from: number, to: number, key: MarkKey): PlainEdit | null {
  const lines = chosenLines(text, from, to);
  const carried = (c: Chosen) => !!carrier(spansIn(c.line)[key], c.from, c.to);
  if (from === to) {
    if (carried(lines[0])) return inLines(text, from, to, (c) => takeOff(c, key));
    if (isTagKey(key)) return marksHere(text, from, ...tagsFor({ tag: TAG_OF[key], colour: null }));
    const mark = key === "code" ? "`" : MARKS[key];
    return marksHere(text, from, mark, mark);
  }
  const off = lines.every((c) => c.from >= c.to || carried(c));
  // Above the line or under it, not both.
  const other = key === "sub" ? "sup" : key === "sup" ? "sub" : null;
  return inLines(text, from, to, (c) => {
    if (off) return takeOff(c, key);
    return putOn(other ? takeOff(c, other) : c, key);
  });
}

/** Colour what is chosen, or what is typed next: `setColour` in editing.ts, in the Markdown. */
export function plainColour(
  text: string,
  from: number,
  to: number,
  which: "colour" | "highlight",
  colour: string | null,
): PlainEdit | null {
  if (fenceAt(text, from)) return null;
  const none = colour === "none";
  if (from === to) {
    const start = lineStart(text, from);
    const line = text.slice(start, lineEnd(text, from));
    const at = carrier(spansIn(line)[which], from - start, from - start);
    if (at) {
      const [open, close] = none ? ["", ""] : tagsFor({ tag: TAG_OF[which], colour });
      const words = line.slice(at.from + at.open, at.to - at.close);
      const cursor = from - at.open + open.length;
      const insert = open + words + close;
      return { from: start + at.from, to: start + at.to, insert, select: [cursor, cursor] };
    }
    return none ? null : marksHere(text, from, ...tagsFor({ tag: TAG_OF[which], colour }));
  }
  return inLines(text, from, to, (c) => {
    const bare = takeOff(c, which);
    return none ? bare : putOn(bare, which, colour);
  });
}

/** Take every mark off what is chosen, or off the words the cursor is in. */
function clearMarks(text: string, from: number, to: number): PlainEdit | null {
  const any = chosenLines(text, from, to).some(({ line, from, to }) =>
    Object.values(spansIn(line)).some((spans) =>
      spans.some((s) => (from === to ? inSpan(s, from, to) : s.from < to && from < s.to)),
    ),
  );
  return any ? inLines(text, from, to, (c) => MARK_KEYS.reduce(takeOff, c)) : null;
}

// --- whole lines ---------------------------------------------------------------------------------

/** The two lines would be one paragraph (or the second a part of the item or quote above it) without a
 *  blank line between them. */
const runsOn = (above: Line, below: Line): boolean =>
  !isBlank(above) &&
  !isBlank(below) &&
  !above.heading &&
  !below.heading &&
  !below.marker &&
  !RULE.test(above.words) &&
  below.quote.length <= above.quote.length;

/** Change the lines the selection is in, and keep every line its own block, as it is on the page. */
function changeLines(
  text: string,
  from: number,
  to: number,
  change: (lines: Line[], touched: Line[]) => void,
): PlainEdit {
  const start = lineStart(text, from);
  // A selection that ends at the very start of a line doesn't take that line.
  const last = to > from && lineStart(text, to) === to ? to - 1 : to;
  const end = lineEnd(text, last);
  const was = text.slice(start, end).split("\n");
  const lines = was.map(readLine);
  const touched = lines.length === 1 ? lines : lines.filter((l) => !isBlank(l));
  change(lines, touched);
  const now = lines.map(written);
  const above = start > 0 ? text.slice(lineStart(text, start - 1), start - 1) : null;
  const below = end < text.length ? text.slice(end + 1, lineEnd(text, end + 1)) : null;
  const gap = (a: Line, b: Line) => (a.quote === b.quote ? a.quote.trimEnd() : "");

  let insert = "";
  let prior = above == null ? null : readLine(above);
  let changedBefore = false;
  const at: number[] = [];
  now.forEach((line, i) => {
    const changed = line !== was[i];
    if (i > 0) insert += "\n";
    if (prior && (changed || changedBefore) && runsOn(prior, lines[i])) {
      insert += `${gap(prior, lines[i])}\n`;
    }
    at.push(insert.length);
    insert += line;
    prior = lines[i];
    changedBefore = changed;
  });
  const next = below == null ? null : readLine(below);
  const tail = next && changedBefore && runsOn(prior!, next) ? `\n${gap(prior!, next)}` : "";
  const endOfLast = start + insert.length;
  insert += tail;

  if (from !== to) return { from: start, to: end, insert, select: [start + at[0], endOfLast] };
  // The cursor keeps its place among the words.
  const fromEnd = Math.min(was[0].length - (from - start), lines[0].words.length);
  const cursor = start + at[0] + now[0].length - fromEnd;
  return { from: start, to: end, insert, select: [cursor, cursor] };
}

function toggleListLines(text: string, from: number, to: number, kind: ListKind): PlainEdit {
  return changeLines(text, from, to, (_all, lines) => {
    const off = lines.every((l) => kindOf(l) === kind);
    let n = off || kind !== "number" ? 0 : numberAbove(text, from, lines[0]);
    for (const l of lines) {
      if (off) l.marker = l.box = "";
      else {
        const bullet = /^[-*+]/.test(l.marker) ? l.marker : "- ";
        l.marker = kind === "number" ? `${++n}. ` : bullet.trimEnd() + " ";
        l.box = kind === "checkbox" ? l.box || "[ ] " : "";
      }
    }
  });
}

/** The number of the item just above, which one made a numbered item under it goes on from. */
function numberAbove(text: string, from: number, line: Line): number {
  const start = lineStart(text, from);
  if (start === 0) return 0;
  const above = readLine(text.slice(lineStart(text, start - 1), start - 1));
  const same = above.quote === line.quote && above.indent === line.indent;
  return same && kindOf(above) === "number" ? Number.parseInt(above.marker, 10) : 0;
}

const toLevel = (text: string, from: number, to: number, level: number): PlainEdit =>
  changeLines(text, from, to, (_all, lines) => {
    const off = lines.every((l) => levelOf(l) === level);
    for (const l of lines) l.heading = off || !level ? "" : `${"#".repeat(level)} `;
  });

/** A table's row of dashes. */
const DASHES = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** The table the cursor is in: its row of dashes, and which column. */
function columnAt(text: string, at: number) {
  let top = lineStart(text, at);
  while (top > 0 && text.slice(lineStart(text, top - 1), top - 1).includes("|")) {
    top = lineStart(text, top - 1);
  }
  const from = lineEnd(text, top) + 1;
  const dashes = text.slice(from, lineEnd(text, from));
  const head = text.slice(top, from);
  if (!head.includes("|") || !dashes.includes("|") || !DASHES.test(dashes)) return null;
  const before = text.slice(lineStart(text, at), at).replace(/\\./g, "");
  const col = before.trimStart().replace(/^\|/, "").split("|").length - 1;
  return { from, dashes, col };
}

const DASH_SIDE = { left: "---", center: ":---:", right: "---:" };

/** The paragraphs and headings of `text` that some of `from` to `to` is in, each with the side it is on.
 *  Not those in a list, a quote or a table. */
function sidesIn(text: string, from: number, to: number) {
  const out: { from: number; to: number; side: Side | null; outer: [number, number] }[] = [];
  const lineAt = (at: number) => text.slice(at, lineEnd(text, at));
  const alone = (line: string) => /^[ ]{0,3}#{1,6}(?:\s|$)/.test(line);
  /** Whether the line there is of a paragraph with those beside it. */
  const joins = (at: number) =>
    lineAt(at).trim() !== "" && !alone(lineAt(at)) && !fenceAt(text, at);
  let at = lineStart(text, from);
  while (at > 0 && joins(at) && joins(lineStart(text, at - 1))) at = lineStart(text, at - 1);
  while (at <= to && at <= text.length) {
    const first = lineAt(at);
    let end = lineEnd(text, at);
    while (joins(at) && end < text.length && joins(end + 1)) end = lineEnd(text, end + 1);
    const l = readLine(first);
    const words = first.trim() && !l.marker && !l.quote && !RULE.test(first.trim());
    if (
      words &&
      !/^(?:<\/?div\b|[ ]{4}|\t)/i.test(first) &&
      !fenceAt(text, at) &&
      !columnAt(text, at)
    ) {
      const open = /<div align="(center|right|justify)">\n\n+$/i.exec(text.slice(0, at));
      const close = /^\n+\n<\/div>/.exec(text.slice(end));
      const held = open && close;
      out.push({
        from: at,
        to: end,
        side: held ? (open[1].toLowerCase() as Side) : null,
        outer: held ? [open.index, end + close[0].length] : [at, end],
      });
    }
    at = end + 1;
  }
  return out;
}

function toSide(text: string, from: number, to: number, side: "left" | Side): PlainEdit | null {
  const column = columnAt(text, from);
  if (column) {
    if (side === "justify") return null;
    const { dashes, col } = column;
    const bar = /^[ \t]*\|/.exec(dashes)?.[0] ?? "";
    const cells = dashes.slice(bar.length).split("|");
    if (col >= cells.length) return null;
    cells[col] = cells[col].replace(/:?-+:?/, DASH_SIDE[side]);
    const insert = bar + cells.join("|");
    const moved = from > column.from ? insert.length - dashes.length : 0;
    const end = column.from + dashes.length;
    return { from: column.from, to: end, insert, select: [from + moved, to + moved] };
  }
  const blocks = sidesIn(text, from, to);
  if (!blocks.length) return null;
  const start = blocks[0].outer[0];
  const end = blocks[blocks.length - 1].outer[1];
  let insert = "";
  let done = start;
  const select = [from, to];
  for (const b of blocks) {
    insert += text.slice(done, b.outer[0]);
    const above = start + insert.length;
    let lead = "";
    let tail = "";
    if (side !== "left") {
      const [open, close] = sideTags(side);
      const before = insert ? insert : text.slice(0, start);
      if (before && !/\n[ \t]*\n$/.test(before)) lead = "\n";
      lead += `${open}\n\n`;
      tail = `\n\n${close}${/^\n?$|^\n[ \t]*(?:\n|$)/.test(text.slice(b.outer[1])) ? "" : "\n"}`;
    }
    [from, to].forEach((at, i) => {
      if (at >= b.from && at <= b.to) select[i] = above + lead.length + at - b.from;
    });
    insert += lead + text.slice(b.from, b.to) + tail;
    done = b.outer[1];
  }
  return { from: start, to: end, insert, select: [select[0], Math.max(select[0], select[1])] };
}

/** Which side the paragraph or the column the cursor is in is set to. */
function sideNow(text: string, at: number): "left" | Side {
  const column = columnAt(text, at);
  if (!column) return sidesIn(text, at, at)[0]?.side ?? "left";
  const cell =
    column.dashes
      .replace(/^[ \t]*\|/, "")
      .split("|")
      [column.col]?.trim() ?? "";
  if (!cell.endsWith(":")) return "left";
  return cell.startsWith(":") ? "center" : "right";
}

const toggleQuote = (text: string, from: number, to: number): PlainEdit =>
  changeLines(text, from, to, (all, lines) => {
    const off = lines.every((l) => l.quote !== "");
    // The blank lines between them too, or it would be a quote for each.
    for (const l of all) l.quote = off ? l.quote.replace(/[ \t]*> ?$/, "") : `> ${l.quote}`;
    if (!off) for (const l of all) if (isBlank(l)) l.quote = l.quote.trimEnd();
  });

function toggleCode(text: string, from: number, to: number): PlainEdit {
  const fence = fenceAt(text, from);
  if (fence) {
    const body = text.slice(fence.bodyFrom, fence.bodyTo);
    const keep = (at: number) =>
      fence.from + Math.min(Math.max(at - fence.bodyFrom, 0), body.length);
    return { from: fence.from, to: fence.to, insert: body, select: [keep(from), keep(to)] };
  }
  const start = lineStart(text, from);
  const end = lineEnd(text, to);
  const body = text.slice(start, end);
  const longest = Math.max(2, ...[...body.matchAll(/`{3,}/g)].map((m) => m[0].length));
  const mark = "`".repeat(longest + 1);
  const at = start + mark.length + 1;
  const select: [number, number] = [at + from - start, at + to - start];
  return { from: start, to: end, insert: `${mark}\n${body}\n${mark}`, select };
}

/** Put a block of its own under the paragraph, list, table or code the cursor is in. */
function blockUnder(text: string, at: number, block: string, cursor: number): PlainEdit {
  let end = fenceAt(text, at)?.to ?? lineEnd(text, at);
  while (end < text.length && text.slice(end + 1, lineEnd(text, end + 1)).trim() !== "") {
    end = lineEnd(text, end + 1);
  }
  const here = text.slice(lineStart(text, end), end).trim() === "";
  const from = here ? lineStart(text, end) : end;
  const lead = here ? (from > 0 && text[from - 2] !== "\n" && from > 1 ? "\n" : "") : "\n\n";
  const under = text.slice(end + 1, lineEnd(text, end + 1));
  const trail = end < text.length && under.trim() !== "" ? "\n" : "";
  const start = from + lead.length + cursor;
  return { from, to: end, insert: lead + block + trail, select: [start, start] };
}

export function plainTable(text: string, at: number, cols: number, rows: number): PlainEdit {
  const row = (cell: string) => `| ${Array.from({ length: cols }, () => cell).join(" | ")} |`;
  const lines = [row("   "), row("---"), ...Array.from({ length: rows - 1 }, () => row("   "))];
  return blockUnder(text, at, lines.join("\n"), 2);
}

/** What the button does to the text, or null where it has nothing to do. Undo and Redo are the box's own. */
export function plainFormat(
  text: string,
  from: number,
  to: number,
  key: FormatKey,
): PlainEdit | null {
  if (key === "undo" || key === "redo") return null;
  if (key === "codeBlock") return toggleCode(text, from, to);
  if (fenceAt(text, from)) return null;
  switch (key) {
    case "paragraph":
      return toLevel(text, from, to, 0);
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return toLevel(text, from, to, Number(key[1]));
    case "clear":
      return clearMarks(text, from, to);
    case "left":
    case "center":
    case "right":
    case "justify":
      return toSide(text, from, to, key);
    case "indent":
      return plainIndent(text, from, to, 1);
    case "outdent":
      return plainIndent(text, from, to, -1);
    case "bold":
    case "italic":
    case "underline":
    case "strike":
    case "sub":
    case "sup":
    case "code":
      return toggleMark(text, from, to, key);
    case "quote":
      return toggleQuote(text, from, to);
    case "rule":
      return blockUnder(text, to, "---\n\n", 5);
    default:
      return toggleListLines(text, from, to, key);
  }
}

/** What the toolbar shows for the place the cursor is in, or the selection starts in. */
export function plainState(text: string, from: number, to: number): FormatState {
  const start = lineStart(text, from);
  const line = text.slice(start, lineEnd(text, from));
  const code = fenceAt(text, from) != null;
  const l = readLine(line);
  const [a, b] = chosen(line, from - start, Math.min(to - start, line.length));
  const spans = code ? null : spansIn(line);
  const on = (key: MarkKey) => !!spans && !!carrier(spans[key], a, b);
  const level = code ? 0 : levelOf(l);
  const kind = code ? null : kindOf(l);
  const side = code ? "left" : sideNow(text, from);
  const colour = (key: "colour" | "highlight") => {
    const span = spans?.[key].find((s) => (a === b ? inSpan(s, a, b) : s.from < b && a < s.to));
    return span ? (span.colour ?? null) : "none";
  };
  const pressed: Record<FormatKey, boolean> = {
    undo: false,
    redo: false,
    paragraph: !code && level === 0,
    h1: level === 1,
    h2: level === 2,
    h3: level === 3,
    h4: level === 4,
    h5: level === 5,
    h6: level === 6,
    bold: on("bold"),
    italic: on("italic"),
    underline: on("underline"),
    strike: on("strike"),
    sub: on("sub"),
    sup: on("sup"),
    code: on("code"),
    clear: false,
    left: !code && side === "left",
    center: side === "center",
    right: side === "right",
    justify: side === "justify",
    bullet: kind === "bullet",
    number: kind === "number",
    checkbox: kind === "checkbox",
    indent: false,
    outdent: false,
    quote: !code && l.quote !== "",
    codeBlock: code,
    rule: false,
  };
  const enabled = { ...pressed };
  for (const key of Object.keys(enabled) as FormatKey[]) enabled[key] = !code;
  enabled.undo = enabled.redo = enabled.codeBlock = true;
  for (const key of ["clear", "left", "center", "right", "justify", "indent", "outdent"] as const) {
    enabled[key] = plainFormat(text, from, to, key) != null;
  }
  return {
    pressed,
    enabled,
    link: !code && plainLinkAt(text, from, to) != null,
    canLink: !code && !text.slice(from, to).includes("\n"),
    inTable: false,
    colour: colour("colour"),
    highlight: colour("highlight"),
  };
}

// --- links ---------------------------------------------------------------------------------------

/** What the link panel is open on in the Markdown. */
export interface PlainLink {
  from: number;
  to: number;
  /** The words, as the Markdown has them. */
  text: string;
  /** The address, or "" for words that aren't a link yet. */
  href: string;
  /** What is after the address, before the bracket: a title. */
  title: string;
}

const LINK =
  /(!?)\[((?:[^\]\\[\n]|\\.)*)\]\((?:<([^<>\n]*)>|((?:[^()\s\\<]|\\[^\s]|\([^()\s]*\))*))([ \t]+(?:"[^"\n]*"|'[^'\n]*'))?[ \t]*\)|<([a-z][a-z0-9+.-]*:[^\s<>]+|[^\s<>@]+@[^\s<>]+)>/gi;

/** The link the selection is in, which isn't an image. */
function plainLinkAt(text: string, from: number, to: number): PlainLink | null {
  const start = lineStart(text, from);
  for (const m of text.slice(start, lineEnd(text, from)).matchAll(LINK)) {
    const a = start + m.index;
    const b = a + m[0].length;
    if (m[1] || from < a || to > b) continue;
    if (m[6] != null) {
      const href = m[6].includes(":") ? m[6] : `mailto:${m[6]}`;
      return { from: a, to: b, text: m[6], href, title: "" };
    }
    return { from: a, to: b, text: m[2], href: m[3] ?? m[4], title: m[5] ?? "" };
  }
  return null;
}

export const plainLinkTarget = (text: string, from: number, to: number): PlainLink =>
  plainLinkAt(text, from, to) ?? { from, to, text: text.slice(from, to), href: "", title: "" };

export function setPlainLink(at: PlainLink, words: string, href: string): PlainEdit {
  // Words left as they were are Markdown already. Typed ones mustn't end the brackets they go in.
  const shown = words === at.text ? words : words.replace(/[[\]\\]/g, "\\$&");
  // Without words the address is its own, as `<https://…>`.
  const address = href.replace(/^mailto:/i, "");
  const target = /[()<>\s]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href;
  const insert =
    !shown.trim() || (shown === address && !at.title) || shown === href
      ? `<${address}>`
      : `[${shown}](${target}${at.title})`;
  const end = at.from + insert.length;
  return { from: at.from, to: at.to, insert, select: [end, end] };
}

export const removePlainLink = (at: PlainLink): PlainEdit => ({
  from: at.from,
  to: at.to,
  insert: at.text,
  select: [at.from, at.from + at.text.length],
});

/** Pictures of the vault's, in the place of what is chosen. */
export function plainPictures(from: number, to: number, names: readonly string[]): PlainEdit {
  const insert = names.map((name) => pictureMarkdown({ name, alt: "", width: null })).join("");
  const end = from + insert.length;
  return { from, to, insert, select: [end, end] };
}

// --- keys ----------------------------------------------------------------------------------------

/** Enter in a list or a quote starts the next item or line of it, and on an empty one ends it. Null
 *  where it is only a new line. */
export function plainEnter(text: string, at: number): PlainEdit | null {
  if (fenceAt(text, at)) return null;
  const start = lineStart(text, at);
  const line = text.slice(start, lineEnd(text, at));
  const l = readLine(line);
  const marks = l.quote.length + l.indent.length + l.marker.length + l.box.length;
  if (!l.marker && !l.quote) return null;
  if (at - start < marks) return null;
  if (l.heading + l.words === "") {
    // An empty item ends the list, and then the quote.
    const left = l.marker ? l.quote : "";
    const to = start + line.length;
    return { from: start, to, insert: left, select: [start + left.length, start + left.length] };
  }
  const n = Number.parseInt(l.marker, 10);
  const marker = Number.isNaN(n) ? l.marker : l.marker.replace(/^\d+/, String(n + 1));
  const insert = `\n${l.quote}${l.indent}${marker}${l.box && "[ ] "}`;
  return { from: at, to: at, insert, select: [at + insert.length, at + insert.length] };
}

/** Tab (1) puts the item, and what is under it, in the one above; Shift and Tab (-1) takes it out one
 *  step. Null where there is no list to do it in. */
export function plainIndent(text: string, from: number, to: number, dir: 1 | -1): PlainEdit | null {
  if (fenceAt(text, from)) return null;
  const start = lineStart(text, from);
  const first = readLine(text.slice(start, lineEnd(text, from)));
  if (!first.marker) return null;
  const width = (l: Line) => l.indent.replace(/\t/g, "    ").length;
  // The nearest item above that this one could go in, or come out of.
  let step = 0;
  for (let at = start; at > 0 && !step;) {
    at = lineStart(text, at - 1);
    const above = readLine(text.slice(at, lineEnd(text, at)));
    if (above.quote !== first.quote || (!above.marker && !isBlank(above) && !width(above))) break;
    if (!above.marker) continue;
    const by = width(first) - width(above);
    const inside = above.marker.trimEnd().length + 1;
    if (dir > 0 && by < inside) step = inside - by;
    else if (dir < 0 && by > 0) step = by;
    else if (dir > 0) break;
  }
  if (dir < 0 && !step) step = width(first);
  if (!step) return null;
  // The lines chosen, and those under the last of them.
  let end = lineEnd(text, to > from && lineStart(text, to) === to ? to - 1 : to);
  while (end < text.length) {
    const next = lineEnd(text, end + 1);
    const l = readLine(text.slice(end + 1, next));
    if (isBlank(l) || width(l) <= width(first) || l.quote !== first.quote) break;
    end = next;
  }
  const was = text.slice(start, end).split("\n");
  const now = was.map((line) => {
    const l = readLine(line);
    if (isBlank(l)) return line;
    l.indent = " ".repeat(Math.max(0, width(l) + dir * step));
    return written(l);
  });
  const moved = now[0].length - was[0].length;
  const insert = now.join("\n");
  const select: [number, number] =
    from === to
      ? [Math.max(start, from + moved), Math.max(start, from + moved)]
      : [start, start + insert.length];
  return { from: start, to: end, insert, select };
}

/** Tick or untick the checkbox of the line the cursor is in. */
export function plainTick(text: string, at: number): PlainEdit | null {
  if (fenceAt(text, at)) return null;
  const start = lineStart(text, at);
  const l = readLine(text.slice(start, lineEnd(text, at)));
  if (!l.box) return null;
  const mark = start + l.quote.length + l.indent.length + l.marker.length + 1;
  return { from: mark, to: mark + 1, insert: l.box[1] === " " ? "x" : " ", select: [at, at] };
}
