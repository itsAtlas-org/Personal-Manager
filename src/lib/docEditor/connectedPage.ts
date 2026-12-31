// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A Word file or a Google Doc as the editor's page, and the page back again as the document engine wants
// it (`sidecar/pm_edit.py`). The engine changes only what differs between the page that was opened and the
// page as it is now, so what goes back has to say exactly the same of everything nobody touched. That is
// why both halves of a save are written by `toBlocks`: whatever it can't tell apart, it says twice.
//
// Each paragraph, table, row, cell and kept thing has a number of the engine's (`k`), which is its place in
// the file as it was read. After a save the numbers are others. So a key on the page is the number and which
// reading it is from, `3:17`: one that Undo brings back from before a save is never taken for another.

import { Fragment, type Mark, type Node as PMNode } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

import { color, link, pictureUrl, within, type Picture } from "../docView";
import type { Side } from "../markdownTags";
import { HIGHLIGHT } from "../textColour";
import type { EditBlock, EditParagraph, EditRun, EditTable, Look } from "./connectedTypes";
import { type CellParagraph, docSchema as S, type Facts, type ListPlace } from "./schema";
import { say } from "../../kit/lib/words";

/** What can't be saved, in words for the person. */
export class CantSay extends Error {}

const GONE = say(
  "Something that came back with Undo (a picture, a note or a table of contents) isn't in the file any more, so PM can't save it. Take it out again to save the rest.",
);

// --- the file as a page ----------------------------------------------------------------------------------

const HEADING = /^h([1-6])$/;
const LOOKS = new Set(["title", "subtitle", "caption", "code", "quote"]);

/** What a kept thing is called where nothing of it can be shown. */
const KEPT: Record<string, string> = {
  picture: say("Picture"),
  box: say("Text box"),
  page: say("Page break"),
  rule: "",
  formula: say("Formula"),
  note: "*",
  symbol: "•",
  table: say("Table"),
  contents: say("Table of contents"),
};

const isParagraph = (b: EditBlock): b is EditParagraph => b.t === "p";

export class Reading {
  private static count = 0;
  private readonly of = ++Reading.count;

  constructor(private readonly pictures: Picture[]) {}

  private key(k: number | undefined): string | null {
    return k == null ? null : `${this.of}:${k}`;
  }

  /** The number of a key, or null for one of another reading. */
  number(key: string | null): number | null {
    const [of, k] = key?.split(":") ?? [];
    return of === String(this.of) ? Number(k) : null;
  }

  page(blocks: EditBlock[]): PMNode {
    const out = this.blocks(blocks);
    return S.nodes.doc.createChecked(null, out.length ? out : S.nodes.paragraph.create());
  }

  private blocks(blocks: EditBlock[]): PMNode[] {
    const out: PMNode[] = [];
    const inList = (b: EditBlock): b is EditParagraph =>
      isParagraph(b) && !!b.li && !HEADING.test(b.s ?? "");
    const quoted = (b: EditBlock) => isParagraph(b) && b.s === "quote" && !b.li;
    for (let i = 0; i < blocks.length;) {
      const kind = [inList, quoted].find((is) => is(blocks[i]));
      let to = i + 1;
      while (kind && to < blocks.length && kind(blocks[to])) to++;
      const some = blocks.slice(i, to);
      if (kind === inList) out.push(...this.lists(some as EditParagraph[], 0));
      else if (kind) {
        out.push(
          S.nodes.blockquote.create(
            null,
            some.map((b) => this.paragraph(b as EditParagraph)),
          ),
        );
      } else out.push(this.block(blocks[i]));
      i = to;
    }
    return out;
  }

  private block(b: EditBlock): PMNode {
    if (b.t === "p") return this.paragraph(b);
    if (b.t === "table") return this.table(b);
    const key = this.key(b.k);
    if (b.t === "rule") return S.nodes.horizontal_rule.create({ key });
    return S.nodes.kept_block.create({ key, what: b.what ?? say("contents"), lines: linesOf(b) });
  }

  /** Items that follow each other, at `level` and deeper, as lists in lists. */
  private lists(items: EditParagraph[], level: number): PMNode[] {
    const out: PMNode[] = [];
    let open: { first: ListPlace; items: PMNode[] } | null = null;
    const close = () => {
      if (open) out.push(S.nodes.list.create(countingOf(open.first), open.items));
      open = null;
    };
    for (let i = 0; i < items.length;) {
      const place = placeOf(items[i])!;
      const own = place.l <= level;
      let to = own ? i + 1 : i;
      while (to < items.length && items[to].li!.l > level) to++;
      if (open && (open as { first: ListPlace }).first.o !== place.o) close();
      open ??= { first: place, items: [] };
      open.items.push(
        S.nodes.list_item.create(null, [
          ...(own ? [this.paragraph(items[i])] : []),
          ...this.lists(items.slice(own ? i + 1 : i, to), level + 1),
        ]),
      );
      i = to;
    }
    close();
    return out;
  }

  private paragraph(b: EditParagraph): PMNode {
    const level = HEADING.exec(b.s ?? "")?.[1];
    const facts = blockFacts(b, !b.li || !!level);
    const base = { key: this.key(b.k), align: sideOf(b.a), facts };
    const words = this.inline(b, null);
    if (level) {
      return S.nodes.heading.create({ ...base, level: Number(level), li: placeOf(b) }, words);
    }
    const look = LOOKS.has(b.s ?? "") && (b.s !== "quote" || b.li) ? b.s : null;
    return S.nodes.paragraph.create({ ...base, look }, words);
  }

  /** `cell`: what the paragraph's own style looks like, for one in a cell, whose words are all there is
   *  to show it on. */
  private inline(b: EditParagraph, cell: Look | null): PMNode[] {
    const size = b.look?.f ?? 11;
    return b.r.flatMap((run): PMNode[] => {
      if (run.at != null) return [this.kept(run)];
      const facts = runFacts(run.look, size, cell);
      const marks = marksOf(run, facts);
      return (run.x ?? "")
        .split("\n")
        .flatMap((words, i) => [
          ...(i ? [S.nodes.hard_break.create(null, null, marks)] : []),
          ...(words ? [S.text(words, marks)] : []),
        ]);
    });
  }

  private kept(run: EditRun): PMNode {
    const what = run.what ?? "field";
    const src = run.img == null ? null : pictureUrl(this.pictures[run.img]);
    return S.nodes.kept.create({
      key: this.key(run.at),
      what,
      text: run.x || run.alt || (KEPT[what] ?? "…"),
      src,
      width: within(run.w, 1, 2000) ?? null,
    });
  }

  private table(b: EditTable): PMNode {
    const rows = b.rows.map((row) =>
      S.nodes.table_row.create(
        { key: this.key(row.k) },
        row.c.map((cell) => {
          const type = row.h ? S.nodes.table_header : S.nodes.table_cell;
          const { para, words } = this.cell(cell.b);
          const spans = { colspan: cell.cs ?? 1, rowspan: cell.rs ?? 1 };
          const behind = color(cell.bg) ?? null;
          return type.create({ key: this.key(cell.k), para, behind, ...spans }, words);
        }),
      ),
    );
    return S.nodes.table.create({ key: this.key(b.k), fixed: !!b.fixed }, rows);
  }

  /** A cell holds one line of words here. Its paragraphs are joined, and the break between two of them
   *  says what the second one is. */
  private cell(blocks: EditBlock[]): { para: CellParagraph | null; words: PMNode[] } {
    let first: CellParagraph | null = null;
    const words: PMNode[] = [];
    blocks.forEach((b, i) => {
      const para: CellParagraph = { key: null };
      if (b.t === "p") {
        para.key = this.key(b.k);
        if (b.s) para.s = b.s;
        const side = sideOf(b.a);
        if (side) para.a = side;
        const li = placeOf(b);
        if (li) para.li = li;
      }
      if (i) words.push(S.nodes.hard_break.create({ para }));
      else first = para;
      if (b.t === "p") words.push(...this.inline(b, { ...styleLook(b.s), ...b.look }));
      else {
        const what = b.t === "keep" ? (b.what ?? say("contents")) : b.t;
        words.push(
          S.nodes.kept.create({
            key: this.key(b.k),
            what,
            text: b.t === "table" ? tableText(b) : (KEPT[what] ?? "…"),
            block: b,
          }),
        );
      }
    });
    return { para: first, words };
  }
}

const sideOf = (a: string | undefined): Side | null =>
  a === "center" || a === "right" || a === "justify" ? a : null;

const placeOf = (b: EditParagraph): ListPlace | null =>
  b.li ? { m: b.li.m ?? "", l: b.li.l, o: !!b.li.o } : null;

const textOf = (b: EditBlock): string =>
  b.t === "p" ? b.r.map((run) => run.x ?? "").join("") : "";

function linesOf(b: Extract<EditBlock, { t: "keep" }>): string[] {
  if (b.x) return [b.x];
  const lines = (b.b ?? []).map(textOf).filter((line) => line.trim());
  return lines.length ? lines : [KEPT[b.what ?? say("contents")] ?? say("Part of the document")];
}

const tableText = (b: EditTable): string =>
  b.rows
    .map((row) => row.c.map((cell) => cell.b.map(textOf).join(" ")).join(" | "))
    .join("\n")
    .trim() || KEPT.table;

/** A heading in a cell is only its words, larger and bold. */
const styleLook = (s: string | undefined): Look =>
  HEADING.test(s ?? "") || s === "title" ? { b: true } : {};

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };

/** How a numbered list counts, and from where, by the marker of its first item. */
function countingOf({ m, o }: ListPlace) {
  if (!o) return { ordered: false, delim: "-" };
  const found = /([a-z]+|\d+)([^a-z\d]*)$/i.exec(m);
  const at = found?.[1] ?? "1";
  const base = { ordered: true, delim: found?.[2].includes(")") ? ")" : "." };
  if (/^\d/.test(at)) return { ...base, start: Math.min(Number(at), 999_999_999) };
  const low = at.toLowerCase();
  const capital = at !== low;
  if (/^[ivxlc]+$/.test(low) && (low.length > 1 || low === "i")) {
    const digits = [...low].map((c) => ROMAN[c]);
    const start = digits.reduce((sum, d, i) => sum + (d < (digits[i + 1] ?? 0) ? -d : d), 0);
    return { ...base, start, count: capital ? "I" : "i" };
  }
  const start = low.length === 1 ? low.charCodeAt(0) - 96 : 1;
  return { ...base, start, count: capital ? "A" : "a" };
}

const tidy = (facts: Facts): Facts | null => {
  const kept = Object.entries(facts).filter(([, value]) => value != null);
  return kept.length ? (Object.fromEntries(kept) as Facts) : null;
};

const ratio = (of: number, to: number) => Math.round((of / to) * 1000) / 1000;

const fontOf = (ff: unknown): Facts["font"] => (ff === "mono" || ff === "serif" ? ff : undefined);
const onOff = (value: boolean | "none" | undefined) =>
  value == null ? undefined : value !== "none" && !!value;

/** How the whole paragraph looks. In a list the item has its place already. */
function blockFacts(b: EditParagraph, placed: boolean): Facts | null {
  const { look = {} } = b;
  const size = within(look.f, 1, 200);
  return tidy({
    size: size ? ratio(size, 11) : undefined,
    font: fontOf(look.ff),
    bold: HEADING.test(b.s ?? "") ? (onOff(look.b) ?? false) : onOff(look.b),
    italic: onOff(look.i),
    colour: color(look.c),
    behind: color(look.h) ?? color(b.bg),
    ...(placed && {
      indent: within(b.in, -40, 600) || undefined,
      first: within(b.fi, -200, 400) || undefined,
    }),
    before: within(b.sb, 0, 200),
    after: within(b.sa, 0, 200),
  });
}

function runFacts(run: Look | undefined, base: number, cell: Look | null): Facts | null {
  const look: Look = { ...cell, ...run };
  const size = within(look.f, 1, 200);
  return tidy({
    // In a cell nothing round the words has the paragraph's own size.
    size: size && size !== (cell ? 11 : base) ? ratio(size, cell ? 11 : base) : undefined,
    font: fontOf(look.ff),
    smallCaps: look.small || look.caps ? true : undefined,
    bold: onOff(look.b),
    italic: onOff(look.i),
    colour: color(look.c),
    behind: color(look.h),
  });
}

function marksOf(run: EditRun, facts: Facts | null): readonly Mark[] {
  const { marks: M } = S;
  const colour = color(run.c);
  const behind = color(run.h);
  const href = link(run.href);
  const out = [
    run.b && M.strong.create(),
    run.i && M.em.create(),
    run.u && M.underline.create(),
    run.s && M.strike.create(),
    run.v && M[run.v].create(),
    run.code && M.code.create(),
    colour && M.colour.create({ colour }),
    behind && M.highlight.create({ colour: behind }),
    href && M.link.create({ href }),
    facts && M.look.create({ facts }),
  ];
  return out.reduce<readonly Mark[]>((all, m) => (m ? m.addToSet(all) : all), []);
}

// --- the page as the engine wants it -----------------------------------------------------------------------

/** Characters no file can hold: controls, and halves of a pair. */
// eslint-disable-next-line no-control-regex
const UNFIT = /[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|\p{Cs}/gu;
const fit = (text: string) => text.replace(/\r\n?/g, "\n").replace(UNFIT, "");

/** The numbers of what is on a page. */
export type NumberOf = (key: string | null) => number | null;

/** What the file's own kind has no way to say. */
export interface Unsayable {
  /** Google Docs has no quote and no code style. */
  styles?: boolean;
}

/** `opened` is the page as it was read from the file. */
export function toBlocks(
  doc: PMNode,
  opened: PMNode,
  number: NumberOf,
  no: Unsayable = {},
): EditBlock[] {
  const out: EditBlock[] = [];
  const grids = gridsOf(opened, number);
  // Two of the same table or picture can't be the same one. (Two halves of a paragraph can: the engine
  // sorts those out by their words.)
  const used = new Set<number>();
  const once = (key: string | null): { k?: number } => {
    const k = number(key);
    if (k == null || used.has(k)) return {};
    used.add(k);
    return { k };
  };
  const numbered = (key: string | null): { k?: number } => {
    const k = number(key);
    return k == null ? {} : { k };
  };

  interface Place {
    level: number;
    quote: boolean;
  }
  /** What the next paragraph is the start of. */
  let item: { li: { o: boolean; l: number }; box: string } | null = null;

  const push = (p: EditParagraph) => {
    if (item && !p.li) {
      p.li = item.li;
      if (item.box) p.r = [{ x: item.box }, ...p.r];
      item = null;
    }
    if (no.styles && (p.s === "quote" || p.s === "code")) delete p.s;
    out.push(p);
  };

  const walk = (parent: PMNode, at: Place): void =>
    parent.forEach((n) => {
      const { key, align, look, li } = n.attrs as Record<string, string | null> & {
        li?: ListPlace | null;
      };
      const side = align ? { a: align } : {};
      switch (n.type) {
        case S.nodes.paragraph: {
          const s = look ?? (at.quote ? "quote" : null);
          push({ t: "p", ...numbered(key), ...(s && { s }), ...side, r: runs(n.children, number) });
          break;
        }
        case S.nodes.heading: {
          const s = `h${n.attrs.level as number}`;
          const place = li ? { li: { o: li.o, l: li.l } } : {};
          push({ t: "p", ...numbered(key), s, ...side, ...place, r: runs(n.children, number) });
          break;
        }
        case S.nodes.code_block:
        case S.nodes.raw_block:
          for (const line of fit(n.textContent).split("\n")) {
            const code = n.type === S.nodes.code_block;
            const run: EditRun = { x: line, ...(code && no.styles && { code: true }) };
            push({ t: "p", ...(code && { s: "code" }), r: line ? [run] : [] });
          }
          break;
        case S.nodes.blockquote:
          walk(n, { ...at, quote: true });
          break;
        case S.nodes.list:
          n.forEach((one) => {
            const { checked } = one.attrs as { checked: boolean | null };
            const box = checked == null ? "" : checked ? "☑ " : "☐ ";
            const l = Math.min(at.level, 8);
            item =
              one.firstChild?.type === S.nodes.list
                ? null
                : { li: { o: !!n.attrs.ordered, l }, box };
            walk(one, { ...at, level: at.level + 1 });
            item = null;
          });
          break;
        case S.nodes.table:
          item = null;
          out.push(tableOf(n));
          break;
        case S.nodes.horizontal_rule:
          item = null;
          out.push({ t: "rule", ...once(key) });
          break;
        case S.nodes.kept_block: {
          const { k } = once(key);
          if (k == null) throw new CantSay(GONE);
          out.push({ t: "keep", k });
          break;
        }
      }
    });

  const tableOf = (n: PMNode): EditTable => {
    const own = once(n.attrs.key as string | null);
    const grid = own.k == null ? undefined : grids.get(own.k);
    const keys = n.children.map((row) => {
      const k = grid && once(row.attrs.key as string | null).k;
      return k != null && grid!.has(k) ? k : null;
    });
    // Nothing of it is left but the lines round it: it is a new table.
    const kept = keys.some((k) => k != null);
    const had = keys.map((k) => (k == null ? null : grid!.get(k)!));
    const columns = kept ? columnsOf(n.children, had, number) : [];
    const fixed = kept && !!n.attrs.fixed;
    return {
      t: "table",
      ...(kept && own),
      ...(fixed && { fixed }),
      rows: n.children.map((row, r) => ({
        ...(keys[r] != null && { k: keys[r] }),
        ...(row.firstChild?.type === S.nodes.table_header && { h: true }),
        c: row.children.map((cell, c) => {
          const at = fixed ? c : columns[c];
          const k = at == null ? undefined : had[r]?.[at];
          return { ...(k != null && { k }), b: cellBlocks(cell) };
        }),
      })),
    };
  };

  const cellBlocks = (cell: PMNode): EditBlock[] => {
    const all: EditBlock[] = [];
    let para = cell.attrs.para as CellParagraph | null;
    let words: PMNode[] = [];
    let held = false;
    const end = () => {
      // Beside a table there needn't be a paragraph; alone there always is one.
      if (words.length || !held) {
        const s = para?.s && !(no.styles && (para.s === "quote" || para.s === "code")) && para.s;
        all.push({
          t: "p",
          ...numbered(para?.key ?? null),
          ...(s && { s }),
          ...(para?.a && { a: para.a }),
          ...(para?.li && { li: { o: para.li.o, l: para.li.l } }),
          r: runs(words, number),
        });
        para = null;
      }
      words = [];
    };
    cell.forEach((n) => {
      const next = n.type === S.nodes.hard_break && (n.attrs.para as CellParagraph | null);
      if (next) {
        end();
        para = next;
        held = false;
      } else if (n.type === S.nodes.kept && n.attrs.block) {
        if (words.length) end();
        held = true;
        const { k } = once(n.attrs.key as string | null);
        if (k == null) throw new CantSay(GONE);
        all.push({ ...(n.attrs.block as EditBlock), k } as EditBlock);
      } else words.push(n);
    });
    end();
    return all;
  };

  walk(doc, { level: 0, quote: false });
  return out;
}

/** The numbers a table's rows and their cells had when it was opened. */
type Grid = Map<number, number[]>;

function gridsOf(page: PMNode, number: NumberOf): Map<number, Grid> {
  const out = new Map<number, Grid>();
  const own = (n: PMNode) => number(n.attrs.key as string | null) ?? -1;
  page.descendants((n) => {
    if (n.type !== S.nodes.table) return !n.isTextblock;
    out.set(own(n), new Map(n.children.map((row) => [own(row), row.children.map(own)])));
    return false;
  });
  return out;
}

/** Which column of the file each column of a table is, null for a new one. Most cells say it themselves.
 *  But cells pasted over others bring numbers from elsewhere with them, and a column has to be the same one
 *  in every row: so each is what most of its cells say. */
function columnsOf(rows: readonly PMNode[], had: (number[] | null)[], number: NumberOf) {
  const width = Math.max(...rows.map((row) => row.childCount));
  let last = -1;
  const out = Array.from({ length: width }, (_, c) => {
    const votes = new Map<number, number>();
    rows.forEach((row, r) => {
      const k = number((row.maybeChild(c)?.attrs.key as string | null) ?? null);
      const at = k == null ? -1 : (had[r]?.indexOf(k) ?? -1);
      if (at > last) votes.set(at, (votes.get(at) ?? 0) + 1);
    });
    const [best] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [null];
    if (best != null) last = best;
    return best;
  });
  const wide = had.find((cells) => cells)?.length ?? 0;
  // Every cell was pasted over: the columns are still the columns.
  return out.every((c) => c == null) ? out.map((_, c) => (c < wide ? c : null)) : out;
}

function runs(nodes: readonly PMNode[], number: NumberOf): EditRun[] {
  const out: EditRun[] = [];
  for (const n of nodes) {
    if (n.type === S.nodes.kept) {
      const at = n.attrs.block ? null : number(n.attrs.key as string | null);
      if (at == null) throw new CantSay(GONE);
      out.push({ at });
      continue;
    }
    const x = n.isText ? fit(n.text!) : "\n";
    if (!x) continue;
    const run = { x, ...said(n.marks) };
    const last = out[out.length - 1] as EditRun | undefined;
    if (last && last.at == null && sameLook(last, run)) last.x += x;
    else out.push(run);
  }
  return out;
}

const SAID = ["b", "i", "u", "s", "v", "c", "h", "code", "href"] as const;
const sameLook = (a: EditRun, b: EditRun) => SAID.every((name) => a[name] === b[name]);

function said(marks: readonly Mark[]): EditRun {
  const out: EditRun = {};
  for (const m of marks) {
    const { colour, href } = m.attrs as { colour?: string | null; href?: string };
    switch (m.type) {
      case S.marks.strong:
        out.b = true;
        break;
      case S.marks.em:
        out.i = true;
        break;
      case S.marks.underline:
        out.u = true;
        break;
      case S.marks.strike:
        out.s = true;
        break;
      case S.marks.sup:
      case S.marks.sub:
        out.v = m.type === S.marks.sup ? "sup" : "sub";
        break;
      case S.marks.code:
        out.code = true;
        break;
      case S.marks.colour:
        out.c = colour!.toLowerCase();
        break;
      case S.marks.highlight:
        out.h = (colour ?? HIGHLIGHT).toLowerCase();
        break;
      case S.marks.link:
        out.href = href;
        break;
    }
  }
  return out;
}

/** The text and the shape of a page's blocks, as the engine compares them (`pm_edit.outline`). */
export function outline(blocks: EditBlock[]): unknown[] {
  return blocks.map((b) => {
    if (b.t === "p") return b.r.map((run) => (run.at != null ? "\0" : (run.x ?? ""))).join("");
    if (b.t === "table") return b.rows.map((row) => row.c.map((cell) => outline(cell.b)));
    return [b.t];
  });
}

// --- after a save --------------------------------------------------------------------------------------------

const NAMES = ["key", "para"];

/** Whether two pieces of a page read and look the same, whatever numbers they have. */
function alike(a: PMNode, b: PMNode): boolean {
  if (a.type !== b.type || a.text !== b.text || a.childCount !== b.childCount) return false;
  if (a.marks.length !== b.marks.length || a.marks.some((m, i) => !m.eq(b.marks[i]))) return false;
  return a.children.every((child, i) => alike(child, b.child(i)));
}

/** The page in the editor after a save, brought to what the file says now: its new numbers, and whatever
 *  came back another way. `saved` is the page that was saved and `fresh` the same file read again. What was
 *  typed meanwhile stays, and none of it is a step of Undo. `renamed` is told which number each old one is. */
export function adopt(
  state: EditorState,
  saved: PMNode,
  fresh: PMNode,
  renamed: (from: string, to: string) => void,
): Transaction | null {
  const { tr } = state;
  const from = saved.content.findDiffStart(state.doc.content);
  let end = saved.content.findDiffEnd(state.doc.content);
  if (from != null && end) {
    // Something typed twice ("aa" after "a") can be found to end before it starts.
    const over = from - Math.min(end.a, end.b);
    if (over > 0) end = { a: end.a + over, b: end.b + over };
  }
  /** A place on the saved page, on the page as it is now; null for one in what was typed. */
  const now = (pos: number, side: "start" | "end"): number | null => {
    if (from == null || !end) return pos;
    if (side === "start" ? pos < from : pos <= from) return pos;
    return pos >= end.a ? pos + end.b - end.a : null;
  };
  const replace = (a: number, b: number, nodes: readonly PMNode[]) => {
    const start = now(a, "start") ?? (a === from ? a : null);
    const stop = now(b, "end");
    if (start == null || stop == null || stop < start) return;
    // All of it is on one side of what was typed.
    if (from != null && end && a < end.a && b > from) return;
    tr.replaceWith(tr.mapping.map(start), tr.mapping.map(stop), nodes);
  };
  const name = (old: PMNode, node: PMNode) => {
    const keys = (n: PMNode) => [n.attrs.key, (n.attrs.para as CellParagraph | null)?.key];
    keys(old).forEach((key, i) => {
      const to = keys(node)[i] as string | null | undefined;
      if (key && to) renamed(key as string, to);
    });
  };
  const pair = (old: PMNode, node: PMNode, pos: number): void => {
    const fits = old.type === node.type && (!old.isTextblock || alike(old, node));
    if (!fits || (old.isInline && !alike(old, node))) {
      replace(pos, pos + old.nodeSize, [node]);
      return;
    }
    name(old, node);
    if (old.isText) return;
    const at = now(pos, "start");
    const there = at == null ? null : state.doc.nodeAt(at);
    if (at != null && there?.type === old.type) {
      for (const [attr, value] of Object.entries(node.attrs)) {
        const own: unknown = there.attrs[attr];
        // What was changed since is the person's.
        const changed = JSON.stringify(own) !== JSON.stringify(old.attrs[attr]);
        if (JSON.stringify(own) === JSON.stringify(value) || changed) continue;
        tr.setNodeAttribute(tr.mapping.map(at), attr, value);
      }
    }
    inside(old, node, pos + 1);
  };
  const inside = (old: PMNode, node: PMNode, start: number): void => {
    const a = old.children;
    const b = node.children;
    let head = 0;
    let tail = 0;
    if (a.length === b.length) head = a.length;
    else {
      while (head < Math.min(a.length, b.length) && alike(a[head], b[head])) head++;
      const most = Math.min(a.length, b.length) - head;
      while (tail < most && alike(a[a.length - 1 - tail], b[b.length - 1 - tail])) tail++;
    }
    let pos = start;
    a.forEach((child, i) => {
      if (i === head && head + tail < a.length + (a.length === b.length ? 0 : 1)) {
        const gone = a.slice(head, a.length - tail).reduce((size, n) => size + n.nodeSize, 0);
        replace(pos, pos + gone, b.slice(head, b.length - tail));
      }
      if (i < head) pair(child, b[i], pos);
      else if (i >= a.length - tail) pair(child, b[b.length - a.length + i], pos);
      pos += child.nodeSize;
    });
    if (head === a.length && b.length > a.length) replace(pos, pos, b.slice(head));
  };
  inside(saved, fresh, 0);
  return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
}

// --- where Markdown is wanted --------------------------------------------------------------------------------

/** The page with nothing on it that only its own file knows: for Markdown, and for another document. */
export function withoutFile(content: Fragment): Fragment {
  const out: PMNode[] = [];
  content.forEach((n) => {
    if (n.type === S.nodes.kept) {
      const text = (n.attrs.text as string).replace(/\s+/g, " ").trim();
      if (text && n.attrs.what !== "page") out.push(S.text(text));
    } else if (n.type === S.nodes.kept_block) {
      const lines = n.attrs.lines as string[];
      out.push(...lines.map((line) => S.nodes.paragraph.create(null, line ? S.text(line) : null)));
    } else if (n.isText) out.push(n.mark(S.marks.look.removeFromSet(n.marks)));
    else {
      const attrs = { ...n.attrs };
      for (const name of [...NAMES, "facts", "look", "li", "count", "behind"])
        if (name in attrs) attrs[name] = null;
      if ("fixed" in attrs) attrs.fixed = false;
      out.push(n.type.create(attrs, withoutFile(n.content), S.marks.look.removeFromSet(n.marks)));
    }
  });
  return Fragment.from(out);
}
