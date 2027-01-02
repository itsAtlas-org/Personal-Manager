// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A paragraph, heading or table cell that was edited, written back as Markdown.
//
// What was read from the file carries how it was written (the delimiters, an escape, a wrapped line),
// so the part of a paragraph you didn't touch comes back as it was. What you typed is written as it is,
// then read back by the parser: only where it would be read as something else (`*` opening italics, `1.`
// opening a list) does it get a backslash.

import type { Mark, Node as PMNode } from "prosemirror-model";

import {
  type Definitions,
  definitionsFor,
  LINK,
  marksIn,
  PARAGRAPH_MARKS,
  parseMarkdown,
} from "./parse";
import { spelled } from "./picture";
import { sayable } from "./sayable";
import { docSchema as S, isTagged, markName, tagsOf } from "./schema";
import { type Glyph, glyphs, isAllHtml, rawOf, sameGlyph } from "./shape";

/** Where the text goes, which decides what has to be escaped in it. */
export type InlinePlace = "paragraph" | "item" | "box" | "heading" | "underlined" | "cell";

export interface InlineOptions {
  place: InlinePlace;
  /** What a further line starts with. */
  prefix: string;
  definitions: Definitions;
  /** The page as it was read, null for text that comes from nowhere. */
  page: PMNode | null;
}

interface Run {
  text: string;
  marks: readonly Mark[];
}

/** A stretch of output. `at` is the glyph it stands for, for text that may be escaped; null for a
 *  delimiter and for Markdown kept as it was written. */
interface Token {
  out: string;
  at: number | null;
  /** The characters round one that may be escaped (`around`). */
  among?: string;
  /** In the words of a link. */
  linked?: boolean;
  /** Opens bold, italic or struck text: a space must not come straight after it. */
  opens?: boolean;
  /** Closes it. */
  closes?: boolean;
  /** A space or a line end. */
  space?: boolean;
  /** Ends a reference that is only its name, `[name]`. */
  named?: boolean;
}

const has = (marks: readonly Mark[], name: string) => marks.find((m) => m.type.name === name);

/** The marks that wrap text in delimiters, and what makes two of them one. */
const isWrap = (m: Mark) => ["link", "strong", "em", "strike"].includes(m.type.name) || isTagged(m);
const wrapKey = (m: Mark) =>
  m.type === S.marks.link
    ? `link ${m.attrs.href as string} ${m.attrs.title as string}`
    : markName(m);
const wrapsOf = (marks: readonly Mark[]) =>
  marks.filter((m) => isWrap(m) && !(m.type === S.marks.link && isLiteral(m)));
const isLiteral = (m: Mark) => m.attrs.kind === "literal";

/** A link's address as it goes between the brackets. */
export function linkTail(href: string, title: string | null): string {
  const plain = !/[\s<>()\\&]/.test(href) && href !== "";
  const address = plain
    ? href
    : `<${href.replace(/\n/g, "%0A").replace(/[<>\\]|&(?=#?\w+;)/g, "\\$&")}>`;
  return `](${address}${title ? ` "${title.replace(/["\\]|&(?=#?\w+;)/g, "\\$&")}"` : ""})`;
}

/** The runs of a text block, with the space at both ends gone, and the space at the edge of bold,
 *  italic or struck text moved outside it (Markdown can't open or close those against a space). Space
 *  is what Markdown calls that: a hard space, or the wide one a Chinese or Japanese paragraph starts
 *  with, is a character like any other. */
function runsOf(node: PMNode): Run[] {
  const runs: Run[] = [];
  node.forEach((child) => {
    if (child.type === S.nodes.hard_break) runs.push({ text: "\n", marks: [breakMark(child)] });
    else if (has(child.marks, "code")) {
      // Code says its characters as they are, so an escape or an entity in it would show. And two
      // pieces of code with nothing between them are one piece. A bare address in code is no link.
      const marks = child.marks.filter(
        (m) => m.type !== S.marks.src && !(m.type === S.marks.link && isLiteral(m)),
      );
      const last = runs[runs.length - 1];
      const all = (of: readonly Mark[]) => of.map(wrapKey).sort().join("\n");
      if (last && has(last.marks, "code") && all(last.marks) === all(marks))
        last.text += child.text ?? "";
      else runs.push({ text: child.text ?? "", marks });
    } else runs.push({ text: child.text ?? "", marks: child.marks });
  });
  const isSpace = (r: Run) => /^[ \t\n]*$/.test(r.text) && !has(r.marks, "code");
  while (runs.length && isSpace(runs[0])) runs.shift();
  while (runs.length && isSpace(runs[runs.length - 1])) runs.pop();
  const loose = (r: Run) => !has(r.marks, "code") && !has(r.marks, "src");
  const trim = (k: number, edge: RegExp) => {
    if (runs[k] && loose(runs[k])) runs[k] = { ...runs[k], text: runs[k].text.replace(edge, "") };
  };
  trim(0, /^[ \t\n]+/);
  trim(runs.length - 1, /[ \t\n]+$/);

  const out: Run[] = [];
  runs.forEach((run, k) => {
    const edge = (other: Run | undefined) =>
      run.marks.filter(
        (m) =>
          ["strong", "em", "strike"].includes(m.type.name) &&
          !(other && other.marks.some((o) => o.type === m.type)),
      );
    const opening = edge(runs[k - 1]);
    const closing = edge(runs[k + 1]);
    if (has(run.marks, "code") || (!opening.length && !closing.length)) {
      out.push(run);
      return;
    }
    const [, lead, body, trail] = /^([ \t\n]*)([\s\S]*?)([ \t\n]*)$/.exec(run.text)!;
    const without = (gone: readonly Mark[]) => run.marks.filter((m) => !gone.includes(m));
    if (!body) {
      out.push({ text: run.text, marks: without([...opening, ...closing]) });
      return;
    }
    if (lead) out.push({ text: lead, marks: opening.length ? without(opening) : run.marks });
    out.push({ text: body, marks: run.marks });
    if (trail) out.push({ text: trail, marks: closing.length ? without(closing) : run.marks });
  });
  return out;
}

const breakMark = (br: PMNode) => S.marks.src.create({ md: br.attrs.src as string, text: "\n" });

/** The last bare address in `word`, when it would take in what is put after the word: it runs on to the
 *  next space or `<`. (An email address ends by itself.) */
function openAddress(word: string): { at: number; text: string; href: string } | null {
  if (!/https?:\/\/|www\./i.test(word)) return null;
  let link: Mark | undefined;
  let text = "";
  parseMarkdown(`x ${word}`).doc.firstChild!.forEach((k) => {
    const found = k.marks.find((m) => m.type === S.marks.link && isLiteral(m));
    if (!found) return;
    text = link?.eq(found) ? text + k.text! : k.text!;
    link = found;
  });
  const at = word.lastIndexOf(text);
  if (!link || at < 0 || word.slice(at + text.length).includes("<")) return null;
  const href = link.attrs.href as string;
  return href.startsWith("mailto:") ? null : { at, text, href };
}

/** The runs with an end to each bare address that an image, a footnote mark or a reference comes straight
 *  after, or the address would take that in and it would be lost: it is written as the link the reader
 *  makes of it, `<address>`. */
function endAddresses(runs: Run[]): Run[] {
  const drawn = (r: Run) => !["html", undefined].includes(has(r.marks, "raw")?.attrs.kind);
  const isWords = (r: Run) =>
    !has(r.marks, "raw") &&
    !has(r.marks, "code") &&
    !wrapsOf(r.marks).some((m) => m.type === S.marks.link);
  const out: Run[] = [];
  for (const run of runs) {
    if (drawn(run)) {
      // The word in front of it, over all the pieces it is in.
      let from = out.length;
      let word = "";
      while (from > 0 && isWords(out[from - 1]) && !/\s/.test(word)) word = out[--from].text + word;
      let start = word.length;
      while (start > 0 && !/\s/.test(word[start - 1])) start--;
      const found = openAddress(word.slice(start));
      const apart = found && linkedAt(out.slice(from), start + found.at, found.text, found.href);
      if (apart) out.splice(from, out.length - from, ...apart);
    }
    out.push(run);
  }
  return out;
}

/** `runs` with a link to `href` round `text`, which is at `at` in them; null when only part of it is bold
 *  or the like. */
function linkedAt(runs: Run[], at: number, text: string, href: string): Run[] | null {
  const kind = text === href && !text.includes(">") ? "angle" : "inline";
  const link = S.marks.link.create({ href, kind });
  const alike = (marks: readonly Mark[]) => wrapsOf(marks).map(wrapKey).sort().join();
  const out: Run[] = [];
  let made: Run | null = null;
  let pos = 0;
  for (const run of runs) {
    const from = Math.max(0, at - pos);
    const to = Math.min(run.text.length, at + text.length - pos);
    pos += run.text.length;
    if (to <= from) {
      out.push(run);
      continue;
    }
    if (from > 0) out.push({ ...run, text: run.text.slice(0, from) });
    if (!made) {
      made = { text: "", marks: wrapsOf(run.marks) };
      out.push(made);
    } else if (alike(made.marks) !== alike(run.marks)) return null;
    made.text += run.text.slice(from, to);
    if (to < run.text.length) out.push({ ...run, text: run.text.slice(to) });
  }
  if (made) made.marks = link.addToSet(made.marks);
  return out;
}

/** Backticks that `text` doesn't have a run of. */
function ticksFor(text: string, wanted: string): string {
  const runs = new Set((text.match(/`+/g) ?? []).map((r) => r.length));
  let n = wanted.length;
  while (runs.has(n)) n++;
  return "`".repeat(n);
}

/** Whether nothing but space has been written since the last line end. */
function atLineStart(list: Token[]): boolean {
  let i = list.length;
  while (i > 0 && (list[i - 1].opens || /^[ \t]*$/.test(list[i - 1].out))) i--;
  return i === 0 || /\n[ \t>]*$/.test(list[i - 1].out);
}

const cellSafe = (text: string) => text.replace(/\\?\|/g, "\\|");

/** The ways to write a block, tried in turn until one is read back as it should be. */
interface Style {
  /** Which italics to write with underscores, where a `*` would run into another: none but the ones that
   *  were, the new ones too, or all. "never" is none of any. */
  underscores: "never" | "none" | "new" | "all";
  /** On one line, with HTML as the words it says: a tag or a comment at the start of a line can be a
   *  block of its own. */
  flat?: boolean;
}
const STYLES: Style[] = [
  { underscores: "none" },
  { underscores: "new" },
  { underscores: "all" },
  { underscores: "none", flat: true },
  { underscores: "all", flat: true },
];

const MARKS = /[!-/:-@[-`{-~]/g;

/** The character at `i` with the four on each side of it, blank at the ends of the text. */
const around = (text: string, i: number) =>
  `${text.slice(Math.max(0, i - 4), i).padStart(4, "\n")}${text.slice(i, i + 5).padEnd(5, "\n")}`;

/** Every punctuation mark on `page` that stands there as itself, by what is `around` it. Where the same
 *  mark still stands among the same characters nobody touched it, and it needs no backslash now that it
 *  didn't need then. */
const plainMarks = new WeakMap<PMNode, ReadonlySet<string>>();
function plainOn(page: PMNode): ReadonlySet<string> {
  let all = plainMarks.get(page) as Set<string> | undefined;
  if (all) return all;
  all = new Set();
  page.descendants((shown) => {
    if (!shown.isTextblock) return true;
    if (shown.type.spec.code) return false;
    const block = spelled(shown);
    const text = block.textBetween(0, block.content.size, "", "\n");
    block.forEach((child, offset) => {
      if (!child.isText || ["src", "raw", "code"].some((name) => has(child.marks, name))) return;
      for (const m of child.text!.matchAll(MARKS)) all!.add(around(text, offset + m.index));
    });
    return false;
  });
  plainMarks.set(page, all);
  return all;
}

/** The tokens of `runs`. */
function tokens(runs: Run[], opts: InlineOptions, style: Style): Token[] {
  const words = runs.map((r) => r.text).join("");
  let from = 0;
  const cell = opts.place === "cell";
  const oneLine = cell || opts.place === "heading" || !!style.flat;
  const { underscores } = style;
  const out: Token[] = [];
  const open: Mark[] = [];
  let glyph = 0;
  let spaced = true;
  const fixed = (s: string) => out.push({ out: s, at: null });
  /** A space goes in front of a delimiter that has just opened. */
  const space = (s: string, at: number | null) => {
    let i = out.length;
    while (i > 0 && out[i - 1].opens) i--;
    out.splice(i, 0, { out: s, at, space: true });
  };
  const delim = (m: Mark) => {
    if (m.type === S.marks.em) {
      if (underscores === "never") return "*";
      if (underscores === "all" || (underscores === "new" && m.attrs.depth === 9)) return "_";
    }
    return m.attrs.delim as string;
  };
  const close = () => {
    const m = open.pop()!;
    const link = m.type === S.marks.link || isTagged(m);
    // Where two marks overlap, one is closed and opened again in the middle of its text: any space
    // there goes outside the delimiter. A link may end in a space, but not in a line end: closed on the
    // next line of a list or a quote, it would be shown as Markdown.
    let z = out.length;
    while (z > 0 && out[z - 1].space && (!link || out[z - 1].out.includes("\n"))) z--;
    const after = out.splice(z);
    if (!link) out.push({ out: delim(m), at: null, closes: true });
    else if (isTagged(m)) fixed(tagsOf(m)[1]);
    else if (m.attrs.kind === "angle") fixed(">");
    else fixed((m.attrs.tail as string | null) ?? linkTail(m.attrs.href, m.attrs.title));
    out.push(...after);
  };
  const reach = (m: Mark, from: number) => {
    let to = from;
    while (to < runs.length && wrapsOf(runs[to].marks).some((o) => wrapKey(o) === wrapKey(m))) to++;
    return to;
  };
  /** Count `text` along the glyphs, the way `glyphs` does. */
  const count = (ch: string) => {
    const at = glyph;
    if (/[ \t\n]/.test(ch)) {
      if (!spaced) glyph++;
      spaced = true;
    } else {
      glyph++;
      spaced = false;
    }
    return at;
  };

  runs.forEach((run, k) => {
    let pos = from;
    from += run.text.length;
    // `<address>` only while the text still is the address, all of it alike, and with nothing inside.
    const wanted = wrapsOf(run.marks).map((m) => {
      if (m.attrs.kind !== "angle") return m;
      const whole =
        !has(run.marks, "code") &&
        reach(m, k) === k + 1 &&
        run.text === (m.attrs.href as string).replace(/^mailto:/, "");
      return !whole ? S.marks.link.create({ ...m.attrs, kind: "inline" }) : m;
    });
    let keep = 0;
    while (keep < open.length && wanted.some((m) => wrapKey(m) === wrapKey(open[keep]))) keep++;
    while (open.length > keep) close();
    const angle = (m: Mark) => Number(m.attrs.kind === "angle");
    const tagged = (m: Mark) => Number(isTagged(m));
    wanted
      .filter((m) => !open.some((o) => wrapKey(o) === wrapKey(m)))
      .sort(
        (a, b) =>
          angle(a) - angle(b) ||
          reach(b, k) - reach(a, k) ||
          // A tag goes round bold rather than into it: against a letter `**<` opens nothing.
          (a.attrs.depth === 9 || b.attrs.depth === 9 ? tagged(b) - tagged(a) : 0) ||
          (a.attrs.depth as number) - (b.attrs.depth as number),
      )
      .forEach((m) => {
        if (isTagged(m)) fixed(tagsOf(m)[0]);
        else if (m.type !== S.marks.link) out.push({ out: delim(m), at: null, opens: true });
        else fixed(angle(m) ? "<" : "[");
        open.push(m);
      });

    const src = has(run.marks, "src");
    if (src && src.attrs.text === run.text) {
      const md = src.attrs.md as string;
      const line = md.indexOf("\n");
      for (const ch of run.text) count(ch);
      // A second break in a row can't be made with spaces: they'd be a blank line.
      if (run.text === "\n") space(`${atLineStart(out) ? "\\" : md}\n${opts.prefix}`, null);
      else if (line < 0) fixed(cell ? cellSafe(md) : md);
      // A line can only be ended once: a second time makes a blank one, and two paragraphs.
      else if (!atLineStart(out))
        space(oneLine ? " " : `${md.slice(0, line + 1)}${opts.prefix}${md.slice(line + 1)}`, null);
      return;
    }
    const raw = has(run.marks, "raw");
    if (raw && !(style.flat && raw.attrs.kind === "html")) {
      for (const ch of run.text) count(ch);
      fixed(cell ? run.text.replace(/(^|[^\\])\|/g, "$1\\|") : run.text);
      let first = k;
      while (first > 0 && has(runs[first - 1].marks, "raw")?.eq(raw)) first--;
      const whole = runs.slice(first, k + 1).map((r) => r.text);
      out[out.length - 1].named = raw.attrs.kind === "ref" && NAMED.test(whole.join(""));
      return;
    }
    const code = has(run.marks, "code");
    if (code) {
      for (const ch of run.text) count(ch);
      const text = oneLine ? run.text.replace(/\n/g, " ") : run.text;
      const ticks = ticksFor(text, code.attrs.ticks as string);
      const spaced = /^`|`$|^[ \n][\s\S]*[^ \n][\s\S]*[ \n]$/.test(text);
      const pad = (code.attrs.pad as string) || (spaced ? " " : "");
      const lines = text.split("\n").join(`\n${opts.prefix}`);
      fixed(ticks + pad + (cell ? lines.split("|").join("\\|") : lines) + pad + ticks);
      return;
    }
    // An address between angle brackets is the parser's own to read.
    const inAngle = open.some((m) => m.attrs.kind === "angle");
    const link = open.find((m) => m.type === S.marks.link);
    const linked = !!link;
    // Brackets that were only themselves aren't between those of a link made round them.
    const among = (ch: string) =>
      link && link.attrs.tail == null && /[[\]]/.test(ch) ? "new" : around(words, pos);
    for (const ch of run.text) {
      const at = count(ch);
      if (cell && ch === "|") fixed("\\|");
      else if (inAngle) fixed(ch);
      else if (/[ \t\n]/.test(ch)) space(ch === "\n" ? " " : ch, at);
      else if (PUNCTUATION.test(ch)) out.push({ out: ch, at, among: among(ch), linked });
      else out.push({ out: ch, at });
      pos += ch.length;
    }
  });
  while (open.length) close();
  // `[name]` straight in front of another bracket is only words, and `[name][]` says the same.
  out.forEach((t, i) => {
    if (t.named && out[i + 1]?.at === null && out[i + 1].out.startsWith("[")) t.out += "[]";
  });
  return out;
}

const NAMED = /^!?\[(?:[^[\]\\]|\\[\s\S])+\]$/;
const PUNCTUATION = /^[!-/:-@[-`{-~]$/;

function write(list: Token[], fix: Map<number, "escape" | "entity">): string {
  return list
    .map((t, i) => {
      const how = fix.get(i);
      if (how === "escape") return `\\${t.out}`;
      return how === "entity" ? `&#${t.out.codePointAt(0)};` : t.out;
    })
    .join("");
}

/** What `md` is read back as in its place, as far as the first text block goes. */
function readBack(
  md: string,
  opts: InlineOptions,
  tagsOnly: boolean,
): { got: Glyph[]; right: boolean } {
  const item = ["list", "list_item", "paragraph"];
  // What goes in front of it and after it there, and which block it is.
  const [lead, tail, want] = {
    paragraph: ["", "", ["paragraph"]],
    item: ["- ", "", item],
    box: ["- [ ] ", "", item],
    heading: ["# ", "", ["heading"]],
    underlined: ["", "\n===", ["heading"]],
    cell: ["| ", " |\n| --- |", ["table", "table_row", "table_header"]],
  }[opts.place] as [string, string, string[]];
  const inner = want === item ? "  " : "";
  const local = md.split(`\n${opts.prefix}`).join(`\n${inner}`);
  const definitions = definitionsFor(local, opts.definitions);
  const { doc } = parseMarkdown(lead + local + tail + (definitions ? `\n\n${definitions}` : ""));
  let node: PMNode = doc.firstChild!;
  let right = doc.childCount === 1 || (!!definitions && doc.child(1).type === S.nodes.raw_block);
  const path = [node.type.name];
  while (!node.isTextblock && node.firstChild) {
    if (node.type !== S.nodes.table && node.childCount !== 1) right = false;
    if (node.type === S.nodes.list_item) {
      if ((node.attrs.checked != null) !== (opts.place === "box")) right = false;
    }
    node = node.firstChild;
    path.push(node.type.name);
  }
  // A tag or a comment alone in its paragraph is a block of them, and shown the same.
  if (tagsOnly && path[path.length - 1] === "raw_block") path.splice(-1, 1, "paragraph");
  if (path.join() !== want.join()) right = false;
  // Markdown shown as text has every character in it, and unless they are tags none is read as it should be.
  const says = node.isTextblock && (tagsOnly || node.type !== S.nodes.raw_block);
  return { got: says ? glyphs(node) : [], right };
}

/** How far `got` agrees with `want`. Infinity when they are the same and the block is the right kind. */
function agreement(want: Glyph[], md: string, opts: InlineOptions): number {
  const { got, right } = readBack(md, opts, isAllHtml(want));
  let i = 0;
  while (i < want.length && i < got.length && sameGlyph(want[i], got[i])) i++;
  if (i === want.length && i === got.length) return right ? Infinity : 0;
  return i;
}

const TRIES = 60;
const NEAR = 6;

type Fixes = Map<number, "escape" | "entity">;

/** How Markdown sees a character beside a delimiter: space, punctuation, or part of a word. */
type Kind = "space" | "mark" | "word";
const kindOf = (ch: string | undefined): Kind =>
  !ch || /\s/u.test(ch) ? "space" : /[\p{P}\p{S}]/u.test(ch) ? "mark" : "word";

/** The characters beside bold, italic or struck text that would keep it from opening or closing: a
 *  letter against it when a bracket or a quotation mark is inside (`a**(b)**c`), or a hard space just
 *  inside. Written as entities they are punctuation, and it works. Often it takes the one on each side,
 *  so they can't be found by trying one at a time. */
function besideDelimiters(list: Token[]): Fixes {
  const fix: Fixes = new Map();
  const isDelim = (t: Token | undefined) => !!t && (!!t.opens || !!t.closes);
  for (let i = 0; i < list.length; i++) {
    if (!isDelim(list[i])) continue;
    const from = i;
    const char = list[from].out[0];
    while (isDelim(list[i + 1]) && list[i + 1].out[0] === char) i++;
    const group = list.slice(from, i + 1);
    const [opens, closes] = [group.some((t) => t.opens), group.some((t) => t.closes)];
    if (opens && closes) continue;
    // Seen from the text the delimiters are round: what is inside, and what is outside.
    const inner = opens ? i + 1 : from - 1;
    const outer = opens ? from - 1 : i + 1;
    const kind = (k: number): Kind => {
      if (fix.has(k)) return "mark";
      const chars = [...(list[k]?.out ?? "")];
      return kindOf((inner === k) === opens ? chars[0] : chars[chars.length - 1]);
    };
    const entity = (k: number) => {
      if (list[k] && list[k].at != null) fix.set(k, "entity");
    };
    if (kind(inner) === "space") entity(inner);
    // A tilde inside is as good as a letter.
    const free = kind(inner) === "word" || (char !== "~" && /^~|~$/.test(list[inner]?.out ?? ""));
    if (kind(outer) === "word" && (!free || char === "_")) entity(outer);
  }
  return fix;
}

/** How far a text is read back as it should be: `agreement`, counted against the budget. */
type Read = (md: string) => number;

/** How much is read over again to write one block, in characters. Far more than any paragraph someone
 *  wrote needs; it is for the document that is one paragraph, where each try takes a moment. */
const BUDGET = 400_000;

/** Whether the character at `i` can be more than itself where it stands. */
function canMean(list: Token[], i: number): boolean {
  const { out, linked } = list[i];
  const near = (from: number, to: number) =>
    list
      .slice(Math.max(0, from), to)
      .map((t) => t.out)
      .join("");
  /** What is in front of it on its line. */
  const opens = (what: RegExp) => {
    let from = i;
    while (from > 0 && i - from < 12 && !list[from - 1].out.includes("\n")) from--;
    return i - from < 12 && what.test(near(from, i));
  };
  const next = near(i + 1, i + 2);
  const beside = !/^\s*$/.test(next) || !/^\s*$/.test(near(i - 1, i));
  switch (out) {
    case "*":
      return beside || opens(/^[ \t]*$/);
    case "_":
    case "~":
      return beside;
    case "`":
      return true;
    case "[":
      return !!linked || /\][([:]/.test(near(i + 1, i + 200)) || opens(/^[ \t]*$/);
    case "]":
      return !!linked;
    case "<":
      return /^[A-Za-z/!?]/.test(next);
    case "&":
      return /^(?:#\w+|[A-Za-z]\w*);/.test(near(i + 1, i + 40));
    case "\\":
      return !next || next === "\n" || PUNCTUATION.test(next[0]);
    case ".":
    case ")":
      return opens(/^[ \t]*\d+$/);
    case "#":
      return opens(/^[ \t]*#*$/);
    case ">":
    case "+":
    case "-":
    case "=":
    case "|":
    case ":":
      return opens(/^[ \t]*$/);
    default:
      return false;
  }
}

/** Escape what has to be, one character at a time, from the first place the text is misread. `fix` is
 *  what is escaped to begin with. A mark that nobody touched (`old`) comes last: of an asterisk just typed
 *  and the one it pairs up with, the new one gets the backslash. */
function settle(
  list: Token[],
  read: Read,
  more: () => boolean,
  old: (t: Token) => boolean,
  fix: Fixes = new Map(),
): { md: string; far: number } {
  for (const [i, how] of besideDelimiters(list)) fix.set(i, how);
  list.forEach((t, i) => {
    if (t.at == null) return;
    // Two that need no trying: a backslash in front of a mark it would take away, and a mark beside a
    // delimiter of its own kind, which would make a longer one of it.
    const next = list[i + 1]?.out ?? "";
    const before = list[i - 1]?.out ?? "";
    const joined =
      /[*_~`]/.test(t.out) &&
      ((list[i + 1]?.at === null && next.startsWith(t.out)) ||
        (list[i - 1]?.at === null && before.endsWith(t.out)));
    if (joined || (t.out === "\\" && PUNCTUATION.test(next[0]))) fix.set(i, "escape");
  });
  let md = write(list, fix);
  let far = read(md);
  if (far < Infinity) {
    // A stray backtick pairs up with the next one, however far on, and takes everything between.
    const loose = (t: Token, i: number) => t.at != null && t.out === "`" && !fix.has(i) && !old(t);
    const ticks = list.flatMap((t, i) => (loose(t, i) ? [i] : []));
    const text = write(list, new Map([...fix, ...ticks.map((i) => [i, "escape"] as const)]));
    const reach = ticks.length ? read(text) : -1;
    if (reach >= far) {
      ticks.forEach((i) => fix.set(i, "escape"));
      md = text;
      far = reach;
    }
  }
  for (let tries = 0; far < Infinity && tries < TRIES && more();) {
    // The nearest characters to where the reading went wrong: usually that one, else one before it
    // that opened something, else one just after (the dot of `1.`).
    const marks = list
      .map((t, i) => ({ t, i }))
      .filter(({ t, i }) => t.among && !fix.has(i))
      .sort((a, b) => Math.abs(a.t.at! - far) - Math.abs(b.t.at! - far) || a.i - b.i);
    const near = [marks.filter(({ t }) => !old(t)), marks.filter(({ t }) => old(t))]
      .flatMap((some) => some.slice(0, NEAR))
      .map(({ i }) => ({ i, how: "escape" as const }));
    // A letter against bold or italics can keep it from opening or closing; written as an entity it
    // can't.
    const beside = list
      .map((t, i) => ({ t, i }))
      .filter(
        ({ t, i }) =>
          t.at != null &&
          !fix.has(i) &&
          /[^ \t\n!-/:-@[-`{-~]/u.test(t.out) &&
          (list[i - 1]?.at === null || list[i + 1]?.at === null),
      )
      .sort((a, b) => Math.abs(a.t.at! - far) - Math.abs(b.t.at! - far) || a.i - b.i)
      .slice(0, NEAR)
      .map(({ i }) => ({ i, how: "entity" as const }));
    let better = false;
    for (const { i, how } of [...near, ...beside]) {
      tries++;
      const next = new Map(fix).set(i, how);
      const text = write(list, next);
      const reach = read(text);
      if (reach > far) {
        fix.set(i, how);
        md = text;
        far = reach;
        better = true;
        break;
      }
    }
    if (!better) break;
  }
  return { md, far };
}

/** A piece of Markdown shown as text, read again under `definitions`: itself while it is still one, else
 *  what is in it now. Each of those has the text it stands for, and the kind of piece it is, if any. */
function readAgain(
  text: string,
  kind: string,
  definitions: Definitions,
): "itself" | { text: string; kind: string | null }[] {
  const words = [{ text, kind: null }];
  const under = definitionsFor(text, definitions);
  const read = parseMarkdown(`x${text}${under && `\n\n${under}`}`).doc.firstChild!;
  if (!read.isTextblock) return words;
  const now = spelled(read);
  if (kind === "html") {
    // Code that is written over two lines is shown as text too.
    const [, ...rest] = glyphs(now);
    return rest.every((g) => g.raw || g.marks === "code" || g.ch === " ") ? "itself" : words;
  }
  const kids = now.content.cut(1).content;
  // So is a link that is.
  const linked =
    LINK.test(text) && kids.every((k) => has(k.marks, "link")?.attrs.kind === "inline");
  if (linked) return "itself";
  const parts: { text: string; kind: string | null }[] = [];
  let piece: Mark | undefined;
  for (const k of kids) {
    const mark = rawOf(k);
    if (mark && piece?.eq(mark)) parts[parts.length - 1].text += k.text!;
    else parts.push({ text: k.text ?? "\n", kind: (mark?.attrs.kind as string) ?? null });
    piece = mark;
  }
  if (parts.length === 1 && parts[0].kind === kind) return "itself";
  // (A line end in it was read as a space.)
  if (parts.map((p) => p.text).join("") !== text.replace(/\n/g, " ")) return words;
  let at = 0;
  return parts.map((p) => ({ ...p, text: text.slice(at, (at += p.text.length)) }));
}

/** A line break in Markdown shown as text is only where its next line starts. */
const nextLine = (marks: readonly Mark[]) =>
  S.text(" ", S.marks.src.create({ md: "\n", text: " " }).addToSet(marks));

/** `run` with that for each break in it, and nothing for one beside a line end that is there already. */
const onLines = (run: PMNode[]): PMNode[] => {
  const ends = (k: PMNode | undefined) => k?.text === " " && has(k.marks, "src");
  return run.flatMap((k, i) => {
    if (k.isText) return [k];
    return ends(run[i - 1]) || ends(run[i + 1]) ? [] : [nextLine(k.marks)];
  });
};

const again = new WeakMap<PMNode, { definitions: Definitions; now: PMNode }>();

/** A text block with its Markdown shown as text as that is read now. Edited, it may not be the piece it
 *  was any more (`<!-- note -->` that lost its `!`): then it is the words it says, and escaped like any
 *  others. And a copy of one put beside it is another one. */
export function asRead(shown: PMNode, definitions: Definitions): PMNode {
  const block = spelled(shown);
  const kids = block.children;
  if (!kids.some(rawOf)) return block;
  const was = again.get(block);
  if (was?.definitions === definitions) return was.now;
  /** The same tag can stand in a paragraph a thousand times. */
  const known = new Map<string, ReturnType<typeof readAgain>>();
  const out: PMNode[] = [];
  for (let i = 0; i < kids.length;) {
    const mark = rawOf(kids[i]);
    let to = i + 1;
    while (mark && rawOf(kids[to])?.eq(mark)) to++;
    const run = kids.slice(i, to);
    i = to;
    const kind = mark?.attrs.kind as string;
    const text = run.map((k) => k.text ?? "\n").join("");
    const key = `${kind} ${text}`;
    if (mark && !known.has(key)) known.set(key, readAgain(text, kind, definitions));
    const now = mark ? known.get(key)! : "itself";
    if (!mark) out.push(...run);
    else if (now === "itself") out.push(...onLines(run));
    else if (now.every((p) => p.kind === null)) {
      out.push(...run.map((k) => k.mark(k.marks.filter((m) => m !== mark))));
    } else {
      const marks = run[0].marks.filter((m) => m !== mark && m.type !== S.marks.src);
      now.forEach((p, j) => {
        const piece = S.marks.raw.create({ kind: p.kind, n: `${mark.attrs.n}.${j}` });
        const all = p.kind ? piece.addToSet(marks) : marks;
        p.text.split("\n").forEach((line, l) => {
          if (l) out.push(p.kind ? nextLine(all) : S.nodes.hard_break.create(null, null, all));
          if (line) out.push(S.text(line, all));
        });
      });
    }
  }
  const now = block.type.create(block.attrs, out);
  again.set(block, { definitions, now });
  return now;
}

/** What each block was last written as. A node never changes, so the next save, or the check of this one,
 *  needn't work it out again. */
const written = new WeakMap<PMNode, InlineOptions & { md: string }>();

/** A text block's content as Markdown that reads back as the same text. */
export function inlineMarkdown(block: PMNode, opts: InlineOptions): string {
  const was = written.get(block);
  const keys = ["place", "prefix", "definitions", "page"] as const;
  if (was && keys.every((k) => was[k] === opts[k])) return was.md;
  const md = workOut(block, opts);
  written.set(block, { ...opts, md });
  return md;
}

/** Whether a paragraph has so much in it that can be formatting that every look at it takes seconds. A page
 *  doesn't open with one, but one can be pasted in. */
export const isHeavy = (block: PMNode): boolean =>
  marksIn(block.textContent) + block.childCount > PARAGRAPH_MARKS;

function workOut(block: PMNode, opts: InlineOptions): string {
  const node = asRead(sayable(spelled(block)), opts.definitions);
  const runs = endAddresses(runsOf(node));
  if (runs.length === 0) return "";
  const want = glyphs(node);
  const old = (t: Token) => !!t.among && !!opts.page && plainOn(opts.page).has(t.among);
  let left = BUDGET;
  const read: Read = (md) => {
    left -= md.length;
    return agreement(want, md, opts);
  };
  const italics = runs.some((r) => has(r.marks, "em"));
  const lines = runs.some((r) => has(r.marks, "raw") || r.text === " ");
  const ways = STYLES.filter(({ underscores, flat }) =>
    flat ? lines : underscores === "none" || italics,
  ).map((style) => tokens(runs, opts, style));
  // An underscore can't open or close italics against a letter, and an asterisk can.
  const [asWas] = ways;
  const against = [...besideDelimiters(asWas).keys()].some((i) =>
    [asWas[i - 1], asWas[i + 1]].some((t) => t?.out === "_" && (t.opens || t.closes)),
  );
  if (against) ways[0] = tokens(runs, opts, { underscores: "never" });
  let best = { md: "", far: -1 };
  for (const list of isHeavy(node) ? [] : ways) {
    if (left <= 0) break;
    const done = settle(list, read, () => left > 0, old);
    if (done.far === Infinity) return done.md;
    if (done.far > best.far) best = done;
  }
  // Too many to find one by one, or too long a text to look for them in. So every new mark that can mean
  // something is escaped at once; the ones that stood in the file already are still only themselves.
  left = BUDGET;
  for (const list of ways) {
    const fix: Fixes = new Map();
    list.forEach((t, i) => {
      if (t.among && !old(t) && canMean(list, i)) fix.set(i, "escape");
    });
    const done = settle(list, read, () => left > 0, old, fix);
    if (done.far === Infinity) return done.md;
    if (done.far > best.far) best = done;
    if (left <= 0) break;
  }
  return best.md;
}
