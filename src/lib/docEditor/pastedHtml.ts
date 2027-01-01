// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The formatted half of a paste into the document editor: what Google Docs, Word, a web page or a
// spreadsheet put on the clipboard beside the words.
//
// It is HTML, and no parser is asked to read it (INVARIANTS.md I-23). The character scanner the calendar
// reads Google's descriptions with (calendarEdit/descriptionTokens.ts) says what is a tag and what is
// text, and this file makes the editor's own nodes out of the tags on its lists. Nothing else of the page
// comes along: no element, attribute, style or address but a link the editor opens. Pictures are left out.
//
// Colours and sides are only taken from an app documents are written in. A web page's own are how the site
// looks, on every word of it.

import { Fragment, type Mark, type Node as PMNode } from "prosemirror-model";

import { oklabLCH } from "../../kit/design/oklab";
import { asciiLower, BLOCKS, tokens, VOID } from "../calendarEdit/descriptionTokens";
import type { Side } from "../markdownTags";
import { hexColour, shownColour } from "../textColour";
import { canOpenLink } from "./links";
import { hasHeavyBlock } from "./open";
import { TABLE_ROWS } from "./parse";
import { isPicture } from "./picture";
import { docSchema as S } from "./schema";

/** More than this is read as words alone. A long report with its styles is a tenth of it. */
const MOST = 8 * 1024 * 1024;
/** Deeper than any app writes, and shallow enough to walk. */
const DEEPEST = 200;
const MOST_COLUMNS = 60;

// --- the elements ---------------------------------------------------------------------------------------

interface El {
  name: string;
  attrs: ReadonlyMap<string, string>;
  style: ReadonlyMap<string, string>;
  kids: (El | string)[];
}

const isEl = (n: El | string): n is El => typeof n !== "string";

/** The declarations of a `style` attribute. A later one wins, as in a browser. */
function styleOf(text: string | undefined): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const line of text?.split(";") ?? []) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    out.set(asciiLower(line.slice(0, colon).trim()), asciiLower(line.slice(colon + 1).trim()));
  }
  return out;
}

/** What an open element of the left kind ends at when one of the right starts, up to the element that
 *  holds both. */
const ENDS: Record<string, { ends: ReadonlySet<string>; within: ReadonlySet<string> }> = {
  li: { ends: new Set(["li"]), within: new Set(["ul", "ol"]) },
  tr: { ends: new Set(["tr"]), within: new Set(["table"]) },
  td: { ends: new Set(["td", "th"]), within: new Set(["tr", "table"]) },
  th: { ends: new Set(["td", "th"]), within: new Set(["tr", "table"]) },
};

/** The elements of `html`, or null for one that is nested too deep to read. */
function elements(html: string): El | null {
  const root: El = { name: "", attrs: new Map(), style: new Map(), kids: [] };
  const open = [root];
  /** Close the nearest of `names`, unless one of `within` is in between. */
  const close = (names: ReadonlySet<string>, within: ReadonlySet<string>) => {
    for (let i = open.length - 1; i > 0 && !within.has(open[i].name); i--) {
      if (!names.has(open[i].name)) continue;
      open.length = i;
      return;
    }
  };
  for (const t of tokens(html)) {
    const top = open[open.length - 1];
    if (t.kind === "text" || t.kind === "literal") top.kids.push(t.text);
    else if (t.kind === "end") {
      // What is in a table doesn't close what is round it.
      const within = t.name === "table" ? NONE : TABLE;
      close(new Set([t.name]), within);
    } else if (t.kind === "start") {
      const ends = ENDS[t.name];
      if (ends) close(ends.ends, ends.within);
      const attrs = new Map(t.attrs.map((a) => [a.name, a.value]));
      const el: El = { name: t.name, attrs, style: styleOf(attrs.get("style")), kids: [] };
      open[open.length - 1].kids.push(el);
      if (VOID.has(t.name) || t.name === "br") continue;
      if (open.length > DEEPEST) return null;
      open.push(el);
    }
  }
  return root;
}
const NONE: ReadonlySet<string> = new Set();
const TABLE: ReadonlySet<string> = new Set(["table"]);

// --- how words look -------------------------------------------------------------------------------------

interface Look {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  shift: "sub" | "sup" | null;
  code: boolean;
  /** `#rrggbb`, or null for none. */
  colour: string | null;
  /** The same, and "usual" for the usual yellow. */
  highlight: string | null;
  href: string | null;
  side: Side | null;
  /** Spaces and line ends are what they are, as in `<pre>`. */
  spaces: boolean;
  /** The words are a heading's, whose own weight and grey are not formatting. */
  heading: boolean;
}

const PLAIN: Look = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  shift: null,
  code: false,
  colour: null,
  highlight: null,
  href: null,
  side: null,
  spaces: false,
  heading: false,
};

/** The names Word writes a colour by: the first sixteen of the web, and its highlighters. */
const NAMED: Record<string, string> = {
  aqua: "#00ffff",
  cyan: "#00ffff",
  black: "#000000",
  blue: "#0000ff",
  fuchsia: "#ff00ff",
  magenta: "#ff00ff",
  gray: "#808080",
  grey: "#808080",
  green: "#008000",
  lime: "#00ff00",
  maroon: "#800000",
  navy: "#000080",
  olive: "#808000",
  orange: "#ffa500",
  purple: "#800080",
  red: "#ff0000",
  silver: "#c0c0c0",
  teal: "#008080",
  white: "#ffffff",
  yellow: "#ffff00",
};

/** `#rrggbb` for a colour written any of the ways apps do; null for none, and for one hardly there. */
export function cssColour(value: string | undefined): string | null {
  if (!value) return null;
  const word = asciiLower(value.trim());
  if (Object.prototype.hasOwnProperty.call(NAMED, word)) return NAMED[word];
  const rgb =
    /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+)(%?))?\s*\)$/.exec(word);
  if (!rgb) return hexColour(word);
  if (rgb[4] !== undefined && Number(rgb[4]) / (rgb[5] ? 100 : 1) < 0.1) return null;
  const two = (n: string) => Math.min(Number(n), 255).toString(16).padStart(2, "0");
  return `#${two(rgb[1])}${two(rgb[2])}${two(rgb[3])}`;
}

/** The colour of words, unless it is only the ink of a page: black, white, or a heading's grey. */
function wordsColour(value: string | undefined, heading: boolean): string | null {
  const hex = cssColour(value);
  if (!hex || !shownColour(hex)) return null;
  return heading && oklabLCH(hex).C < 0.03 ? null : hex;
}

/** What is behind words, unless it is the paper. */
function paperColour(value: string | undefined): string | null {
  const hex = cssColour(value);
  if (!hex) return null;
  const { L, C } = oklabLCH(hex);
  return L > 0.97 && C < 0.02 ? null : hex;
}

const isBlock = (name: string) =>
  BLOCKS.has(name) || /^(?:body|html|center|td|th|tbody|thead|tfoot|details|summary)$/.test(name);

/** How the words in `el` look, inside something that looks like `out`. `app`: written in a document app. */
function lookIn(el: El, out: Look, app: boolean): Look {
  const look = { ...out };
  const { name, attrs, style } = el;
  switch (name) {
    case "b":
    case "strong":
      look.bold = true;
      break;
    case "i":
    case "em":
    case "cite":
      look.italic = true;
      break;
    case "u":
    case "ins":
      look.underline = true;
      break;
    case "s":
    case "strike":
    case "del":
      look.strike = true;
      break;
    case "sub":
    case "sup":
      look.shift = name;
      break;
    case "code":
    case "kbd":
    case "samp":
    case "tt":
      look.code = true;
      break;
    case "mark":
      look.highlight = "usual";
      break;
    case "pre":
      look.spaces = true;
      break;
    case "a": {
      const href = (attrs.get("href") ?? "").trim().replace(/[\n\t]/g, "");
      if (canOpenLink(href)) look.href = href;
      break;
    }
  }
  const weight = style.get("font-weight");
  if (weight) look.bold = weight.startsWith("bold") || Number(weight) >= 600;
  const slant = style.get("font-style");
  if (slant) look.italic = /^(?:italic|oblique)/.test(slant);
  const lines = `${style.get("text-decoration") ?? ""} ${style.get("text-decoration-line") ?? ""}`;
  if (lines.includes("underline")) look.underline = true;
  if (lines.includes("line-through")) look.strike = true;
  const height = style.get("vertical-align");
  if (!isBlock(name) && height) {
    look.shift = height === "super" ? "sup" : height === "sub" ? "sub" : look.shift;
  }
  const spaces = style.get("white-space") ?? style.get("white-space-collapse");
  if (spaces) look.spaces = /^(?:pre(?!-line)|break-spaces|preserve)/.test(spaces);
  if (app) {
    const colour = style.get("color") ?? (name === "font" ? attrs.get("color") : undefined);
    if (colour) look.colour = wordsColour(colour, look.heading);
    if (isBlock(name)) {
      const side = style.get("text-align") ?? asciiLower(attrs.get("align") ?? "");
      if (side)
        look.side = side === "center" || side === "right" || side === "justify" ? side : null;
      if (name === "center") look.side = "center";
    } else {
      const paper = style.get("background-color") ?? style.get("background");
      if (paper) look.highlight = paperColour(paper);
    }
  }
  // A link is drawn as one. What the other app drew it with says nothing more.
  if (look.href) {
    look.underline = false;
    look.colour = null;
  }
  if (look.heading) look.bold = false;
  return look;
}

function marksOf(look: Look): readonly Mark[] {
  const m = S.marks;
  const all: (Mark | false | null | "")[] = [
    look.bold && m.strong.create(),
    look.italic && m.em.create(),
    look.underline && m.underline.create(),
    look.strike && m.strike.create(),
    look.shift && m[look.shift].create(),
    look.code && m.code.create(),
    look.colour && m.colour.create({ colour: look.colour }),
    look.highlight &&
      m.highlight.create({ colour: look.highlight === "usual" ? null : look.highlight }),
    look.href && m.link.create({ href: look.href }),
  ];
  return all.reduce<readonly Mark[]>((set, mark) => (mark ? mark.addToSet(set) : set), []);
}

// --- words ----------------------------------------------------------------------------------------------

/** A piece of a line: words, or a line's end. */
type Run = { text: string; marks: readonly Mark[] } | "break";

/** What a line of `runs` is in the document: one space where the page had any number, and none at either
 *  end or beside a line break. */
function inline(runs: readonly Run[]): PMNode[] {
  const out: PMNode[] = [];
  let line: { text: string; marks: readonly Mark[] }[] = [];
  const flush = () => {
    while (line.length) {
      const last = line[line.length - 1];
      last.text = last.text.replace(/[ \xa0]+$/, "");
      if (last.text) break;
      line.pop();
    }
    for (const { text, marks } of line) out.push(S.text(text, marks));
    line = [];
  };
  let gap = true;
  for (const run of runs) {
    if (run === "break") {
      flush();
      out.push(S.nodes.hard_break.create());
      gap = true;
      continue;
    }
    // A space that doesn't break is kept between two words, and is any other beside a space.
    let text = run.text.replace(/[ \xa0]{2,}/g, " ");
    if (gap) text = text.replace(/^[ \xa0]/, "");
    if (!text) continue;
    gap = /[ \xa0]$/.test(text);
    line.push({ text, marks: run.marks });
  }
  flush();
  while (out[0]?.type === S.nodes.hard_break) out.shift();
  while (out[out.length - 1]?.type === S.nodes.hard_break) out.pop();
  return out;
}

/** Everything in `blocks` as one line, for a table's cell or a heading. */
export function oneLine(blocks: Fragment): PMNode[] {
  const out: PMNode[] = [];
  const text = (words: string, marks: readonly Mark[] = []) => {
    if (words) out.push(S.text(words, marks));
  };
  blocks.descendants((node) => {
    if (!node.isTextblock) return true;
    if (out.length && node.content.size) text(" ");
    node.forEach((child) => {
      if (isPicture(child)) out.push(child);
      else if (!child.isText) text(" ");
      else {
        // A line end kept in a `src` mark is not a line end here.
        const marks = child.marks.filter((m) => m.type !== S.marks.src);
        text(child.text!.replace(/\s*\n\s*/g, " "), marks);
      }
    });
    return false;
  });
  return out;
}

// --- blocks ---------------------------------------------------------------------------------------------

/** Elements with nothing in them to read. (The scanner has left out scripts, styles and titles.) */
const LEFT_OUT = new Set(
  "audio button canvas datalist math object option select svg textarea video xml".split(" "),
);
const notShown = ({ name, style, attrs }: El): boolean =>
  LEFT_OUT.has(name) ||
  style.get("display") === "none" ||
  style.get("mso-hide") === "all" ||
  !!style.get("mso-element")?.startsWith("comment") ||
  /\bMsoCommentReference\b/.test(attrs.get("class") ?? "");

const allText = (el: El): string =>
  el.kids.map((k) => (isEl(k) ? (notShown(k) ? "" : allText(k)) : k)).join("");

/** One of Word's list items, which are paragraphs with the bullet or number as words in front. */
interface WordItem {
  el: El;
  level: number;
  marker: string;
  kids: readonly (El | string)[];
}

const isMarker = (el: El) => el.style.get("mso-list") === "ignore";
/** The gap after a marker, which Word sets in tiny spaces. */
const isGap = (el: El): boolean =>
  /\b7(?:\.0)?pt\b/.test(el.style.get("font-size") ?? el.style.get("font") ?? "") &&
  !/\S/.test(allText(el));
const within = (el: El, found: (el: El) => boolean): El | undefined => {
  for (const kid of el.kids) {
    const hit = isEl(kid) ? (found(kid) ? kid : within(kid, found)) : undefined;
    if (hit) return hit;
  }
  return undefined;
};

const POINTS: Record<string, number> = { pt: 1, px: 0.75, in: 72, cm: 28.35, mm: 2.835 };
/** How far in from the left a paragraph is, in points. */
function indentOf({ style }: El): number {
  const sides = style.get("margin")?.split(/\s+/) ?? [];
  const left = style.get("margin-left") ?? sides[3] ?? sides[1] ?? sides[0] ?? "";
  const size = /^(-?[\d.]+)(pt|px|in|cm|mm)$/.exec(left);
  return size ? Number(size[1]) * POINTS[size[2]] : 0;
}

function wordItem(el: El | string): WordItem | null {
  if (!isEl(el) || (el.name !== "p" && el.name !== "div")) return null;
  const words = (marker: El | undefined) => (marker ? allText(marker).replace(/\s+/g, "") : "");
  const level = /\blevel([1-9])\b/.exec(el.style.get("mso-list") ?? "")?.[1];
  if (level)
    return { el, level: Number(level), marker: words(within(el, isMarker)), kids: el.kids };
  // The engine PM has on a Mac and on Linux can take Word's own words out of a paste. What is left is
  // the class, how far in it is, and the gap.
  if (!/\bMsoList/.test(el.attrs.get("class") ?? "")) return null;
  const first = el.kids.findIndex((k) => (isEl(k) ? /\S/.test(allText(k)) : /\S/.test(k)));
  const marker = el.kids[first];
  if (marker === undefined || !isEl(marker) || !within(marker, isGap)) return null;
  if (words(marker).length > 8) return null;
  const deep = Math.min(Math.max(Math.round(indentOf(el) / 36), 1), 9);
  return { el, level: deep, marker: words(marker), kids: el.kids.slice(first + 1) };
}

/** The items as a list, or nothing when there is nothing in them. An item with only a list in it is a
 *  level that was skipped. */
function list(ordered: boolean, start: number, items: PMNode[]): PMNode[] {
  if (items.every((i) => i.childCount === 1 && !i.child(0).content.size)) return [];
  const all = items.flatMap((i) =>
    i.childCount === 1 && i.child(0).type === S.nodes.list ? i.child(0).children : [i],
  );
  return [S.nodes.list.create(ordered ? { ordered, start, delim: "." } : null, all)];
}
const isNumber = (marker: string) => /^\(?(?:\d+|[a-z]|[ivxlc]+)[.)]/i.test(marker);
const startOf = (text: string | undefined): number => {
  const n = Number(text ?? 1);
  return Number.isInteger(n) && n >= 0 && n < 1e9 ? n : 1;
};

class Reader {
  rows = 0;
  constructor(private app: boolean) {}

  /** The blocks in `kids`, and whether a checkbox stands among them. */
  blocks(kids: readonly (El | string)[], look: Look): { blocks: PMNode[]; tick: boolean | null } {
    const out: PMNode[] = [];
    let tick: boolean | null = null;
    let runs: Run[] = [];
    const flush = ({ side }: Look) => {
      const words = inline(runs);
      runs = [];
      if (words.length) out.push(S.nodes.paragraph.create({ align: side }, words));
    };
    const saying = (words: string, now: Look) => {
      const text = words.replace(/[\0\u200b\ufeff]/g, "");
      const marks = marksOf(now);
      if (!now.spaces) runs.push({ text: text.replace(/[ \t\n\f\r]+/g, " "), marks });
      else {
        text.split("\n").forEach((line, i) => {
          if (i) runs.push("break");
          runs.push({ text: line.replace(/\t/g, " "), marks });
        });
      }
    };
    const walk = (nodes: readonly (El | string)[], out_: Look) => {
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (!isEl(el)) {
          saying(el, out_);
          continue;
        }
        if (notShown(el) || (isMarker(el) && !out_.heading)) continue;
        if (wordItem(el)) {
          flush(out_);
          // The paragraphs of one list, with nothing but white space between them.
          const items: WordItem[] = [];
          let to = i;
          for (; to < nodes.length; to++) {
            const next = nodes[to];
            const item = wordItem(next);
            if (item) items.push(item);
            else if (isEl(next) || /\S/.test(next)) break;
          }
          out.push(...this.wordList(items, out_));
          i = to - 1;
          continue;
        }
        const { name, attrs } = el;
        const now = lookIn(el, out_, this.app);
        const heading = headingOf(el, this.app);
        if (name === "br") runs.push("break");
        else if (name === "img") {
          // Many apps draw an emoji as a picture.
          const alt = attrs.get("alt") ?? "";
          if (alt.length < 16 && /\p{Extended_Pictographic}/u.test(alt)) saying(alt, now);
        } else if (name === "input") {
          if (asciiLower(attrs.get("type") ?? "") === "checkbox") tick ??= attrs.has("checked");
        } else if (heading) {
          flush(out_);
          const title = { ...now, heading: true, bold: false, colour: null };
          const words = oneLine(Fragment.from(this.blocks(el.kids, title).blocks));
          const align = now.side;
          if (words.length) out.push(S.nodes.heading.create({ level: heading, align }, words));
        } else if (name === "ul" || name === "ol") {
          flush(out_);
          out.push(...list(name === "ol", startOf(attrs.get("start")), this.items(el, now)));
        } else if (name === "table") {
          flush(out_);
          out.push(...this.table(el, now));
        } else if (name === "pre") {
          flush(out_);
          const code = allText(el).replace(/^\n|\n$/g, "");
          if (code) out.push(S.nodes.code_block.create(null, S.text(code)));
        } else if (name === "blockquote") {
          flush(out_);
          const { blocks } = this.blocks(el.kids, now);
          if (blocks.length) out.push(S.nodes.blockquote.create(null, blocks));
        } else if (name === "hr") {
          flush(out_);
          out.push(S.nodes.horizontal_rule.create());
        } else if (isBlock(name)) {
          flush(out_);
          walk(el.kids, now);
          flush(now);
        } else walk(el.kids, now);
      }
    };
    walk(kids, look);
    flush(look);
    return { blocks: out, tick };
  }

  private item(kids: readonly (El | string)[], look: Look, ticked: boolean | null): PMNode {
    const { blocks, tick } = this.blocks(kids, look);
    if (!blocks.length) blocks.push(S.nodes.paragraph.create());
    const words = blocks[0].type === S.nodes.paragraph;
    return S.nodes.list_item.create({ checked: words ? (ticked ?? tick) : null }, blocks);
  }

  /** The items of a list. Google Docs puts a list inside another straight into it, beside the items. */
  private items(el: El, look: Look): PMNode[] {
    const out: PMNode[] = [];
    for (const kid of el.kids) {
      if (!isEl(kid)) {
        if (/\S/.test(kid)) out.push(this.item([kid], look, null));
        continue;
      }
      if (notShown(kid)) continue;
      const now = lookIn(kid, look, this.app);
      const inner = kid.name === "ul" || kid.name === "ol";
      if (inner && out.length) {
        const last = out[out.length - 1];
        const start = startOf(kid.attrs.get("start"));
        const under = list(kid.name === "ol", start, this.items(kid, now));
        out[out.length - 1] = last.copy(last.content.append(Fragment.from(under)));
      } else if (inner) out.push(...this.items(kid, now));
      else {
        const box = kid.attrs.get("role") === "checkbox" ? kid.attrs.get("aria-checked") : null;
        out.push(this.item(kid.name === "li" ? kid.kids : [kid], now, box ? box === "true" : null));
      }
    }
    return out;
  }

  /** Word's paragraphs as the lists they are. */
  private wordList(items: readonly WordItem[], look: Look): PMNode[] {
    const out: PMNode[] = [];
    let at = 0;
    const read = (level: number): PMNode[] => {
      const { marker } = items[at];
      const ordered = isNumber(marker);
      const start = startOf(/\d+/.exec(marker)?.[0]);
      const made: PMNode[] = [];
      while (at < items.length && items[at].level >= level) {
        const { el, level: deep, marker: now, kids } = items[at];
        if (deep > level && made.length) {
          const last = made[made.length - 1];
          made[made.length - 1] = last.copy(last.content.append(Fragment.from(read(deep))));
          continue;
        }
        // Another kind of bullet at the same depth is another list.
        if (made.length && isNumber(now) !== ordered) break;
        at++;
        made.push(this.item(kids, { ...lookIn(el, look, this.app), side: null }, null));
      }
      return list(ordered, start, made);
    };
    while (at < items.length) out.push(...read(items[at].level));
    return out;
  }

  /** A table with its first row as the header, which is what Markdown has. One cell alone is a frame round
   *  its text, and a cell over several columns or rows leaves the rest of its place empty. */
  private table(el: El, look: Look): PMNode[] {
    const rows: { el: El; look: Look }[] = [];
    const collect = (kids: readonly (El | string)[], out: Look) => {
      for (const kid of kids) {
        if (!isEl(kid) || notShown(kid)) continue;
        const now = lookIn(kid, out, this.app);
        if (kid.name === "tr") rows.push({ el: kid, look: now });
        else if (/^t(?:head|body|foot)$/.test(kid.name)) collect(kid.kids, now);
      }
    };
    // A table's own place on the page isn't its cells'.
    collect(el.kids, { ...look, side: null });
    this.rows += rows.length;
    if (this.rows > TABLE_ROWS) return [];

    const cells = rows.map((row) =>
      row.el.kids.filter((k): k is El => isEl(k) && (k.name === "td" || k.name === "th")),
    );
    if (cells.length === 1 && cells[0].length === 1) {
      return this.blocks(cells[0][0].kids, look).blocks;
    }
    const span = (cell: El, name: string) =>
      Math.min(Math.max(Math.trunc(Number(cell.attrs.get(name) ?? 1)) || 1, 1), MOST_COLUMNS);
    const grid: (PMNode[] | undefined)[][] = rows.map(() => []);
    const sides: (Side | null)[] = [];
    cells.forEach((row, r) => {
      let c = 0;
      for (const cell of row) {
        while (grid[r][c]) c++;
        const now = { ...lookIn(cell, rows[r].look, this.app), heading: r === 0 };
        const { blocks } = this.blocks(cell.kids, r === 0 ? { ...now, bold: false } : now);
        const side = (blocks[0]?.attrs.align as Side | null | undefined) ?? now.side;
        if (r < 2) sides[c] = side;
        const [wide, high] = [span(cell, "colspan"), span(cell, "rowspan")];
        for (let y = r; y < Math.min(r + high, grid.length); y++) {
          for (let x = c; x < Math.min(c + wide, MOST_COLUMNS); x++) grid[y][x] ??= [];
        }
        if (c < MOST_COLUMNS) grid[r][c] = oneLine(Fragment.from(blocks));
        c += wide;
      }
    });
    const width = Math.max(0, ...grid.map((row) => row.length));
    if (!width) return [];
    const aligns = Array.from({ length: width }, (_, c) => {
      const side = sides[c];
      return side === "center" || side === "right" ? side : "none";
    });
    return [
      S.nodes.table.create(
        { aligns },
        grid.map((row, r) => {
          const type = r === 0 ? S.nodes.table_header : S.nodes.table_cell;
          const all = Array.from({ length: width }, (_, c) => type.create(null, row[c] ?? []));
          return S.nodes.table_row.create(null, all);
        }),
      ),
    ];
  }
}

/** Which heading an element is, or 0. Word and Google Docs write a title as a paragraph. */
function headingOf(el: El, app: boolean): number {
  const level = /^h([1-6])$/.exec(el.name);
  if (level) return Number(level[1]);
  if (!app || el.name !== "p") return 0;
  if (/\bMsoTitle\b/.test(el.attrs.get("class") ?? "")) return 1;
  const words = el.kids.filter(isEl);
  const size = (k: El) => /^([\d.]+)pt$/.exec(k.style.get("font-size") ?? "")?.[1];
  return words.length && words.every((k) => k.name === "br" || Number(size(k)) >= 24) ? 1 : 0;
}

/** An app documents are written in: Google Docs, Word on the computer and on the web, LibreOffice, and a
 *  document of PM's own. */
const DOCUMENT_APP =
  /docs-internal-guid|schemas-microsoft-com|mso-|\bMso[A-Z]|SCXW\d|LibreOffice|data-pm-slice/;

/** Copied from a code editor, where the words are the text itself, Markdown too. Its colours are not
 *  formatting. */
function isCodeEditor(root: El): boolean {
  let kids = root.kids;
  for (;;) {
    const all = kids.filter((k) => (isEl(k) ? k.name !== "meta" : /\S/.test(k)));
    if (all.length !== 1 || !isEl(all[0])) return false;
    const [el] = all;
    if (el.name === "pre" || (isBlock(el.name) && el.style.get("white-space")?.startsWith("pre"))) {
      return true;
    }
    if (el.name !== "html" && el.name !== "body") return false;
    kids = el.kids;
  }
}

/** The formatted text in `html` as the document's blocks. Null when there is no formatting in it, or none
 *  the editor can take: then the words are all there is to a paste. */
export function pastedBlocks(html: string): Fragment | null {
  // PM's own copy says a checklist and the rest better in its words, which are Markdown.
  if (!html || html.length > MOST || html.includes("pm-doc-list")) return null;
  const root = elements(html);
  if (!root || isCodeEditor(root)) return null;
  const reader = new Reader(DOCUMENT_APP.test(html));
  const { blocks } = reader.blocks(root.kids, PLAIN);
  if (reader.rows > TABLE_ROWS) return null;
  const formatted = blocks.some(
    (b) =>
      b.type !== S.nodes.paragraph ||
      b.attrs.align != null ||
      b.children.some((k) => k.marks.length > 0),
  );
  if (!formatted) return null;
  const doc = S.nodes.doc.createChecked(null, blocks);
  return hasHeavyBlock(doc) ? null : doc.content;
}
