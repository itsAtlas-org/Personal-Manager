// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The editor's document → Markdown. A block nobody touched is copied out of the text it was read from,
// byte for byte, and so is the space between two of them. A container (a list, a quote, a table) that
// was edited is written item by item and row by row the same way, so ticking one box in a long list
// changes that one line. Only a block whose own content changed is written afresh (inline.ts).

import type { Node as PMNode } from "prosemirror-model";

import { inlineMarkdown, type InlinePlace } from "./inline";
import {
  type Definitions,
  headerEnd,
  indentAt,
  type Origin,
  quoteSpace,
  type Source,
} from "./parse";
import { docSchema as S, onSide } from "./schema";
import { alignsOf } from "./shape";

interface Ctx {
  source: Source | null;
  definitions: Definitions;
  /** The whole page as it was read, also where nothing of it is to be copied. */
  page: PMNode | null;
  /** What each further line starts with where this is being written. */
  prefix: string;
  /** Whether that is still what it started with in the source: text can be copied as it is. */
  same: boolean;
  /** Something else comes after this than did in the source, which a fence nothing closes would take in. */
  parted: boolean;
}

/** One child to write: the block it came from (null for a new one), and whether it is unchanged. */
interface Slot {
  node: PMNode;
  from: Origin | null;
  intact: boolean;
}

/** A paragraph with nothing in it but space and line breaks, neither of which Markdown can say alone. (A
 *  space the file writes as an entity, `&#32;`, it can.) */
const isBlank = (n: PMNode) =>
  n.type === S.nodes.paragraph &&
  n.children.every(
    (c) =>
      c.type === S.nodes.hard_break ||
      (c.isText && /^[ \t\n]*$/.test(c.text!) && !c.marks.some((m) => m.type === S.marks.src)),
  );

/** Match a container's children with the ones it was read with. The same object is the same block
 *  wherever it now stands. The rest are paired up, in order, between the ones that matched: equal to
 *  one of them (typed and undone), or one of the same kind (the block that was edited). */
function slots(nodes: PMNode[], container: Origin | null, ctx: Ctx): Slot[] {
  const olds = container?.children ?? [];
  const used = new Set<Origin>();
  const out = nodes.map((node): Slot => {
    const from = ctx.source?.origins.get(node) ?? null;
    if (!from || used.has(from)) return { node, from: null, intact: false };
    used.add(from);
    return { node, from, intact: true };
  });
  for (let i = 0; i < out.length; i++) {
    if (out[i].from) continue;
    let to = i;
    while (to < out.length && !out[to].from) to++;
    const place = (s: Slot | undefined, other: number) => {
      return s?.from && s.from.parent === container ? s.from.index : other;
    };
    const free = olds
      .slice(place(out[i - 1], -1) + 1, Math.max(0, place(out[to], olds.length)))
      .filter((o) => !used.has(o));
    let next = 0;
    for (let k = i; k < to; k++) {
      const equal = free.findIndex((o, f) => f >= next && o.node.eq(out[k].node));
      if (equal >= 0) {
        out[k] = { ...out[k], from: free[equal], intact: true };
        next = equal + 1;
      }
    }
    next = 0;
    for (let k = i; k < to; k++) {
      const from = out[k].from;
      if (from) {
        next = free.indexOf(from) + 1;
        continue;
      }
      const kin = free.findIndex(
        (o, f) => f >= next && !out.some((s) => s.from === o) && o.node.type === out[k].node.type,
      );
      if (kin >= 0) {
        out[k] = { ...out[k], from: free[kin] };
        next = kin + 1;
      }
    }
    i = to;
  }
  return out;
}

/** The block's own text, moved from under one line prefix to another; null when a line in it doesn't
 *  start with the old one, so it can't be moved as it is. */
function moved(o: Origin, was: string, now: string, source: Source): string | null {
  const text = source.text.slice(o.start, o.end);
  // How wide a tab is depends on where it stands: under another prefix it sets in something else.
  if (was.length !== now.length && /^[ >\d.)*+-]*\t/m.test(text)) return null;
  const [head, ...rest] = text.split("\n");
  const out = [head];
  for (const line of rest) {
    if (line.startsWith(was)) {
      const words = line.slice(was.length);
      out.push(quoteSpace(was) && words.startsWith(" ") ? words.slice(1) : words);
    } else if (/^[ \t>]*$/.test(line) && was.startsWith(line.trimEnd())) out.push("");
    else return null;
  }
  return under(out, now);
}

/** What the lines of block `o` started with where it was read. */
const prefixOf = (o: Origin): string => o.parent?.prefix ?? "";
/** The space block `o` was set in by, where it was read. */
const indentOf = (o: Origin, ctx: Ctx): string =>
  ctx.source ? indentAt(o.start, prefixOf(o), ctx.source.text) : "";

/** A block's lines, all but the first with the container's prefix in front. */
const under = (all: string[], prefix: string): string =>
  all
    .map((l, i) => {
      if (i === 0) return l;
      if (l === "") return prefix.trimEnd();
      return prefix + (/^[ \t]/.test(l) ? quoteSpace(prefix) : "") + l;
    })
    .join("\n");

/** New lines for a code block: the ones it still has at the top and the bottom stay as they stood. */
function codeLines(
  now: string[],
  was: string[],
  stood: string[],
  fresh: (l: string, i: number) => string,
) {
  let top = 0;
  while (top < now.length && top < was.length && now[top] === was[top]) top++;
  let end = 0;
  while (
    end < now.length - top &&
    end < was.length - top &&
    now[now.length - 1 - end] === was[was.length - 1 - end]
  ) {
    end++;
  }
  return now.map((l, i) => {
    if (i < top) return stood[i];
    const fromEnd = now.length - 1 - i;
    return fromEnd < end ? stood[stood.length - 1 - fromEnd] : fresh(l, i);
  });
}

/** `indent` is what the opening fence is set in by: its lines have to be too, or lose that much of their
 *  own space. */
function code(node: PMNode, from: Origin | null, ctx: Ctx, indent: string): string {
  const space = quoteSpace(ctx.prefix);
  // The lines that stood in the file bring what they need with them.
  const under = (all: string[]) =>
    all.map((l, i) => (i === 0 ? l : l === "" ? ctx.prefix.trimEnd() : ctx.prefix + l)).join("\n");
  const text = node.textContent;
  const now = text.split("\n");
  const old = from?.lines && from.node.type === S.nodes.code_block ? from : null;
  // Code set in by four spaces can't start or end with a blank line; a fence can.
  if (node.attrs.fence === null && now[0].trim() !== "" && now[now.length - 1].trim() !== "") {
    const was = old && old.node.attrs.fence === null ? old.node.textContent.split("\n") : [];
    const stood = was.length === old?.lines?.length ? old.lines : [];
    const fresh = (l: string, i: number) => (l ? `${i > 0 ? space : ""}    ${l}` : "");
    return under(codeLines(now, stood.length ? was : [], stood, fresh));
  }
  const wanted = (node.attrs.fence as string | null) ?? "```";
  const longest = Math.max(
    0,
    ...(text.match(wanted[0] === "~" ? /~{3,}/g : /`{3,}/g) ?? []).map((r) => r.length),
  );
  const fence = wanted[0].repeat(Math.max(wanted.length, longest + 1, 3));
  const info = node.attrs.info as string;
  const kept = old && old.node.attrs.fence === fence ? old : null;
  const body = kept?.lines?.slice(1, kept.open ? undefined : -1) ?? [];
  const was = kept && body.length ? kept.node.textContent.split("\n") : [];
  const open = kept && kept.node.attrs.info === info ? kept.lines![0] : fence + (info ? info : "");
  const close = kept && !kept.open ? kept.lines![kept.lines!.length - 1] : fence;
  // The space that belongs to a quote's `>` is counted in with `indent`, and there it does its work.
  const setIn = indent.slice(space.length);
  const fresh = (l: string) => (/^[ \t]/.test(setIn + l) ? space : "") + (l && setIn) + l;
  return under([open, ...(text ? codeLines(now, was, body, fresh) : []), close]);
}

function heading(node: PMNode, ctx: Ctx, inline: (place: InlinePlace) => string): string {
  const level = node.attrs.level as number;
  const under = node.attrs.under as string | null;
  if (under && level === (under[0] === "=" ? 1 : 2)) {
    const text = inline("underlined");
    if (text) return `${text}\n${ctx.prefix}${under}`;
  }
  const text = inline("heading");
  const hashes = "#".repeat(level);
  const close = node.attrs.close as string;
  if (!text) return hashes;
  return `${hashes}${node.attrs.gap as string}${text}${close.trim() === hashes ? close : ""}`;
}

const NUMBERED = /^\d+$/;

/** The number each item gets. Untouched ones keep what the file says while the list still has the same
 *  items; otherwise the file's own way of numbering goes on (counting up, or the same number for all). */
function numbers(list: PMNode, items: Slot[], from: Origin | null): string[] {
  const start = list.attrs.start as number;
  const olds = from?.children.map((c) => c.item?.marker ?? "") ?? [];
  const wasNumbered = olds.length > 0 && olds.every((m) => NUMBERED.test(m));
  const sameItems =
    items.length === olds.length && items.every((s, i) => s.from && s.from === from!.children[i]);
  if (wasNumbered && Number(olds[0]) === start) {
    if (sameItems) return olds;
    if (olds.length > 1 && olds.every((m) => Number(m) === start)) return items.map(() => olds[0]);
  }
  return items.map((_, i) => String(start + i));
}

const MARKER = /^(?:\d+([.)])|([-*+]))(?:[ \t\n]|$)/;

/** Whether a block is a list. One the page shows as text is a list to its neighbours all the same. */
const hasItems = (n: PMNode): boolean =>
  n.type === S.nodes.list || (n.type === S.nodes.raw_block && MARKER.test(n.textContent));

/** The bullet, or what follows a number, that each list in `all` is written with. Two lists that meet
 *  have to be marked differently or they are read as one: a new one gives way to one that was there,
 *  and otherwise the second to the first. */
function listMarks(all: Slot[], container: Origin | null): (string | null)[] {
  const out: (string | null)[] = [];
  const says = ({ node }: Slot) => {
    if (node.type === S.nodes.list) return node.attrs.delim as string;
    const m = hasItems(node) && MARKER.exec(node.textContent);
    return m ? (m[1] ?? m[2]) : null;
  };
  all.forEach((slot, i) => {
    const own = says(slot);
    const choices = [
      [".", ")"],
      ["-", "*", "+"],
    ].find((all) => !!own && all.includes(own));
    if (!own || !choices || slot.node.type !== S.nodes.list) {
      out.push(own);
      return;
    }
    const kin = (mark: string | null) => (mark && choices.includes(mark) ? mark : null);
    const next = all[i + 1];
    const before = kin(out[i - 1] ?? null);
    const wasHere = (s: Slot) => s.intact && s.from!.parent === container;
    const stays =
      next?.node.type === S.nodes.raw_block || (next && wasHere(next) && !wasHere(slot));
    const after = stays ? kin(says(next)) : null;
    const free = choices.filter((c) => c !== before && c !== after);
    out.push(
      own !== before && own !== after ? own : (free[0] ?? choices.find((c) => c !== before)!),
    );
  });
  return out;
}

function list(node: PMNode, from: Origin | null, ctx: Ctx, delim: string): string {
  const ordered = node.attrs.ordered as boolean;
  const items = slots(childrenOf(node), from, ctx);
  const nums = ordered ? numbers(node, items, from) : null;
  const home = ctx.same && from ? (from.children[0].item?.indent ?? "") : "";
  let out = "";
  // Items may be set in unevenly, and are still one list because of the ones before them. So an item
  // keeps its own indent only straight after the one it always followed; any other starts where the one
  // above it does. (The caller has written the first one's.)
  let indent = home;
  let settled = items[0].from === from?.children[0];
  items.forEach((slot, i) => {
    const old = slot.from?.item ? slot.from : null;
    const ours = !!old && ctx.same && old.parent === from;
    const before = items[i - 1];
    if (i > 0) {
      const kept =
        ours && settled && before.from && adjacent(before.from, old!)
          ? ctx.source!.text.slice(before.from.end, old!.start)
          : null;
      if (kept != null) {
        out += kept;
        indent = old!.item!.indent;
      } else {
        out += `\n${node.attrs.tight ? "" : `${ctx.prefix.trimEnd()}\n`}${ctx.prefix}${indent}`;
      }
      settled = kept != null || (ours && old!.item!.indent === indent);
    }
    const marker = nums ? nums[i] : delim;
    const next = items[i + 1]?.from;
    const parted = items[i + 1]
      ? !(ours && settled && next?.parent === from && adjacent(old!, next!))
      : ctx.parted;
    const here = { ...ctx, parted };
    out += item(slot, marker, ordered ? delim : "", indent, ours, here, node.attrs.tight);
  });
  return out;
}

/** Whether a block ends in a fence nothing closes. */
const endsOpen = (o: Origin): boolean =>
  !!o.open || (o.children.length > 0 && endsOpen(o.children[o.children.length - 1]));

const adjacent = (a: Origin, b: Origin) => a.parent === b.parent && a.index + 1 === b.index;

function item(
  slot: Slot,
  marker: string,
  dot: string,
  indent: string,
  ours: boolean,
  ctx: Ctx,
  tight: boolean,
): string {
  const { node, from } = slot;
  const old = from?.item;
  const sameMarker =
    !!old && old.marker === marker && from!.parent?.node.attrs.delim === (dot || marker);
  const sealed = !ctx.parted || (!!from && !endsOpen(from));
  if (slot.intact && ours && sameMarker && old!.indent === indent && sealed) {
    return ctx.source!.text.slice(from!.start, from!.end);
  }
  const checked = node.attrs.checked as boolean | null;
  const oldCheck = from?.node.attrs.checked as boolean | null | undefined;
  let check = "";
  if (checked != null) {
    if (old?.check && oldCheck === checked) check = old.check;
    else check = `[${checked ? "x" : " "}]${old?.check.slice(3) || " "}`;
    if (check.length === 3) check += " ";
  }
  const gap = old?.gap || " ";
  const width = marker.length + dot.length;
  const plainGap = /^ {1,4}$/.test(gap) ? gap.length : 1;
  // While the marker is as wide as it was, the lines under it start with what they did.
  const oldWidth = old ? old.marker.length + (NUMBERED.test(old.marker) ? 1 : 0) : -1;
  const same = ours && old!.indent === indent && oldWidth === width;
  const prefix = same
    ? from!.prefix
    : ctx.prefix +
      (indent ? "" : quoteSpace(ctx.prefix)) +
      " ".repeat(indent.length + width + plainGap);
  const inner: Ctx = { ...ctx, prefix, same };
  const kids = childrenOf(node);
  // An empty first line is only a place to type, unless it has a checkbox.
  const text = kids.findIndex((k) => !isBlank(k));
  if (text > 0 && !check) kids.splice(0, text);
  const first = kids[0];
  const lead = `${marker}${dot}`;
  // An item whose text starts on the line under its marker.
  const at = from ? from.start + width : 0;
  const low =
    same && !old!.gap && ctx.source!.text.slice(at, from!.children[0].start).includes("\n");
  const body = blocks(kids, from, inner, {
    tight,
    item: true,
    plain: checked == null,
    bullet: dot ? "" : marker,
    ...(low && !check && !isBlank(first) && { lead: at, opener: `\n${prefix}` }),
  });
  if (low && !check && !isBlank(first)) return lead + body;
  const beside = (same ? gap : " ".repeat(plainGap)) + check;
  if (isBlank(first)) {
    const head = `${lead}${check && beside}`.trimEnd();
    if (!body) return head;
    // Straight under the box, only what can stand straight under words.
    const next = check && kids.find((k) => !isBlank(k))!;
    const { heading, blockquote, code_block, list } = S.nodes;
    const blank =
      next &&
      (![heading, blockquote, code_block, list].includes(next.type) ||
        isSetIn(next) ||
        needsBlankLine(S.nodes.paragraph.create(), next));
    return `${head}\n${blank ? `${ctx.prefix.trimEnd()}\n` : ""}${prefix}${body}`;
  }
  return lead + beside + body;
}

function row(node: PMNode, from: Origin | null, cells: string[]): string {
  const olds = from?.cells;
  // A row can be written short: the cells it leaves out are empty.
  const same = from?.node.childCount === node.childCount;
  // One without a bar in front reads as whatever its first word looks like: a list, a heading.
  const bare = !!olds && !olds[0].raw.startsWith("|") && !/^[\p{L}"“'(£$€]/u.test(cells[0]);
  if (!olds || !same || bare || cells.slice(olds.length).some((text) => text !== "")) {
    return `| ${cells.join(" | ")} |`;
  }
  return olds
    .map(({ raw, from: a, to: b }, c) => {
      const text = cells[c];
      if (node.child(c).eq(from!.node.child(c))) return raw;
      const bar = raw.startsWith("|") ? "|" : "";
      const last = c === olds.length - 1;
      const closed = raw.length > 1 && /(^|[^\\])\|$/.test(raw.slice(bar.length));
      const room = raw.length - bar.length - (closed ? 1 : 0);
      const left = a >= 0 ? raw.slice(bar.length, a) : " ";
      const right = b >= 0 ? raw.slice(b, raw.length - (closed ? 1 : 0)) : " ";
      // Nothing after a bar is no cell at all, unless another bar ends it.
      const end = closed || (last && text === "") ? "|" : "";
      // Keep the column's width where there is room, so a lined-up table stays lined up.
      const spare = room - left.length - text.length;
      const pad = " ".repeat(Math.max(spare, right.length || /\\$/.test(text) ? 1 : 0));
      return `${bar}${left}${text}${!last || end ? pad : ""}${end}`;
    })
    .join("");
}

const DELIMITER: Record<string, (n: number) => string> = {
  none: (n) => "-".repeat(n),
  left: (n) => `:${"-".repeat(n - 1)}`,
  right: (n) => `${"-".repeat(n - 1)}:`,
  center: (n) => `:${"-".repeat(n - 2)}:`,
};

function table(node: PMNode, from: Origin | null, ctx: Ctx): string {
  const cols = node.firstChild!.childCount;
  const aligns = alignsOf(node);
  const rows = slots(childrenOf(node), from, ctx);
  const sameColumns = !!from && from.node.firstChild!.childCount === cols;
  const cells = (r: Slot) =>
    childrenOf(r.node).map((cell) =>
      inlineMarkdown(cell, {
        place: "cell",
        prefix: ctx.prefix,
        definitions: ctx.definitions,
        page: ctx.page,
      }),
    );
  if (!sameColumns) {
    const texts = rows.map(cells);
    const width = aligns.map((_, c) => Math.min(40, Math.max(3, ...texts.map((t) => t[c].length))));
    const out = texts.map((t) => `| ${t.map((x, c) => x.padEnd(width[c])).join(" | ")} |`);
    out.splice(1, 0, `| ${aligns.map((a, c) => DELIMITER[a](width[c])).join(" | ")} |`);
    return under(out, ctx.prefix);
  }
  const out = rows.map((r) => {
    // The header is the first row, whichever row that now is.
    const whole = r.intact && ctx.same && r.from!.parent === from;
    return whole
      ? ctx.source!.text.slice(r.from!.start, r.from!.end)
      : row(r.node, r.from, cells(r));
  });
  const sameAligns = JSON.stringify(from.node.attrs.aligns) === JSON.stringify(aligns);
  out.splice(
    1,
    0,
    sameAligns ? from.table!.delimiter : `| ${aligns.map((a) => DELIMITER[a](3)).join(" | ")} |`,
  );
  return under(out, ctx.prefix);
}

function childrenOf(node: PMNode): PMNode[] {
  const out: PMNode[] = [];
  node.forEach((c) => out.push(c));
  return out;
}

interface Where {
  /** In a list item: lists go straight under the text when the list is a tight one. */
  tight?: boolean;
  item?: boolean;
  /** The item has no checkbox, so text that starts with `[ ]` has to be kept from making one. */
  plain?: boolean;
  /** The bullet of the item this is in. */
  bullet?: string;
  /** Where the container's own text starts in the source: what stands between there and its first block
   *  is kept while that block is still first. `opener` is what goes there otherwise. */
  lead?: number;
  opener?: string;
  /** For the document itself: what not to copy, and where each block ends up. */
  distrust?: Distrust;
  pieces?: Piece[];
}

/** Where a block stands among those it is written with. */
interface Among {
  first: boolean;
  /** A list's bullet, or what follows its numbers, from `listMarks`. */
  mark: string | null;
  after: PMNode | null;
  /** What is in front of it is what always was. */
  kept: boolean;
  /** The space already written in front of it. */
  indent: string;
}

/** What a paragraph is the first thing after, which decides what its first words can be read as: a
 *  bullet or a number, a checkbox, or nothing. */
const placeOf = (item: boolean, first: boolean, box: boolean): InlinePlace =>
  !item || !first ? "paragraph" : box ? "box" : "item";

/** Words that start another block, but not straight under a paragraph: a list that counts from anything
 *  but 1, an empty item, a tag, a definition. */
const NOT_UNDER_WORDS =
  /^(?:(?:\d+[.)]|[-+*])(?:\s|$)|<\/?[a-z][\w-]*(?:\s[^>]*)?>[ \t]*(?:\n|$)|\[[^\]]*\]:)/i;

const isSetIn = (n: PMNode | null) => n?.type === S.nodes.code_block && n.attrs.fence === null;

function one(slot: Slot, ctx: Ctx, where: Where, among: Among): string {
  const { from } = slot;
  let { node } = slot;
  const { first, mark, after, kept } = among;
  const opensItem = !!where.item && first;
  const place = placeOf(!!where.item, first, !where.plain);
  if (isSetIn(node) && !kept && (opensItem || (after && (hasItems(after) || isSetIn(after))))) {
    // Straight after a bullet, a list or another of its kind, code set in by four spaces is read as
    // something else, or as more of the same.
    node = S.nodes.code_block.create(null, node.content);
  } else if (where.item && !where.plain && node.type === S.nodes.heading && node.attrs.under) {
    // Under a checkbox, an underlined heading would take in the checkbox's line.
    node = S.nodes.heading.create({ ...node.attrs, under: null }, node.content);
  }
  const read = from?.parent;
  const words = from && ctx.source ? ctx.source.text.slice(from.start, from.end) : "";
  const asItWas =
    node === slot.node &&
    // Straight after a bullet the same character three more times is one long rule, and no list.
    !(node.type === S.nodes.horizontal_rule && opensItem && words[0] === where.bullet) &&
    (mark == null || mark === node.attrs.delim) &&
    // Words that couldn't be a marker where they stood can be one here: beside a bullet or away from it,
    // or with a blank line above where there was none.
    (node.type !== S.nodes.paragraph ||
      (place === placeOf(!!read?.item, from?.index === 0, !!read?.item?.check) &&
        (kept || !!node.attrs.align || !NOT_UNDER_WORDS.test(words))));
  if (slot.intact && from && ctx.source && asItWas && !(ctx.parted && endsOpen(from))) {
    const was = prefixOf(from);
    if (ctx.same && was === ctx.prefix) return words;
    const text = moved(from, was + indentOf(from, ctx), ctx.prefix, ctx.source);
    if (text != null) return text;
  }
  const inline = (place: InlinePlace) =>
    inlineMarkdown(node, {
      place,
      prefix: ctx.prefix,
      definitions: ctx.definitions,
      page: ctx.page,
    });
  switch (node.type) {
    case S.nodes.paragraph:
      return onSide(node, ctx.prefix, inline(place));
    case S.nodes.heading:
      return onSide(node, ctx.prefix, heading(node, ctx, inline));
    case S.nodes.horizontal_rule:
      return !where.bullet ? (node.attrs.raw as string) : where.bullet === "*" ? "---" : "***";
    case S.nodes.code_block:
      return code(node, ctx.same ? from : null, ctx, among.indent);
    case S.nodes.raw_block:
      return under(node.textContent.split("\n"), ctx.prefix);
    case S.nodes.blockquote: {
      const old = from && ctx.same && from.prefix.startsWith(ctx.prefix) ? from.prefix : null;
      const prefix = old ?? `${ctx.prefix}> `;
      const opener = prefix.slice(ctx.prefix.length);
      const inner = { ...ctx, prefix, same: old != null };
      const body = blocks(childrenOf(node), from, inner, { lead: from?.start, opener });
      // The empty lines a quote can end with, while its last block is still the last.
      const end = from?.children[from.children.length - 1];
      const tail =
        old != null && end && ctx.source?.origins.get(node.lastChild!) === end
          ? ctx.source.text.slice(end.end, from.end)
          : "";
      return body ? body + tail : opener.trimEnd();
    }
    case S.nodes.list:
      return list(node, from, ctx, mark ?? "-");
    case S.nodes.table:
      return table(node, from, ctx);
  }
  return "";
}

/** Whether a list needs a blank line between it and a paragraph above. */
const needsBlankLine = (above: PMNode, node: PMNode): boolean =>
  above.type === S.nodes.paragraph && opensWeakly(node);

/** Whether this is a list that opens with an empty item, or counts from anything but 1. Straight under
 *  words it is read as more of them. After code set in by four spaces it is too, blank line or not. */
function opensWeakly(node: PMNode): boolean {
  if (node.type !== S.nodes.list) return false;
  let first = node.firstChild!;
  // (An item that opens with an empty one of a list inside it counts as empty too.)
  while (first.attrs.checked == null && first.firstChild?.type === S.nodes.list) {
    first = first.firstChild.firstChild!;
  }
  const empty = first.attrs.checked == null && isBlank(first.firstChild!);
  return empty || (!!node.attrs.ordered && node.attrs.start !== 1);
}

/** A definition, or a footnote, that is whole on its one line: whatever its words are, the next line isn't
 *  part of it. */
const DEFINES =
  /^\[(?!\^)(?:[^[\]\\\n]|\\.)+\]:[ \t]*(?:<[^<>\n]*>|[^\s<]\S*)([ \t]+(?:"[^"\n]*"|'[^'\n]*'))?[ \t]*$/;
const NOTES = /^\[\^[^\]\s]+\]:[ \t]+[\p{L}\p{N}][^\n]*$/u;

/** What Markdown shown as text is to the lines around it. Edited, it can be anything now. */
function kindOfRaw(text: string): string {
  const defines = DEFINES.exec(text);
  if (defines) return defines[1] ? "titled" : "defines";
  if (NOTES.test(text)) return "notes";
  return headerEnd(text) === text.length ? "header" : text;
}

/** What a block starts with, or ends with, as far as it decides whether the next can stand straight
 *  under it: an item with nothing in it can have a paragraph on the line below, one with words can't. */
function edge(node: PMNode, end: boolean): string {
  let path = "";
  for (let n: PMNode | undefined = node; n;) {
    path += `${n.type.name}${isBlank(n) ? " empty" : ""}${isSetIn(n) ? " set in" : ""} `;
    // Its last line is a tag, which runs on to the next blank one.
    if (n.attrs.align) path += "to a side ";
    if (n.type === S.nodes.raw_block) path += kindOfRaw(n.textContent);
    const kids: PMNode[] = n.isTextblock ? [] : childrenOf(n);
    const said = kids.filter((k) => !isBlank(k));
    n = end ? (said[said.length - 1] ?? kids[0]) : kids[0];
  }
  return path;
}

/** What stood between two blocks in the source, where it still does its work between them. */
function gapKept(before: Slot, slot: Slot, container: Origin | null, ctx: Ctx): string | null {
  const a = before.from;
  const b = slot.from;
  if (!ctx.same || !a || !b || a.parent !== container || !adjacent(a, b)) return null;
  const gap = ctx.source!.text.slice(a.end, b.start);
  if (!gap.includes("\n")) return null;
  if (before.intact && slot.intact) return gap;
  const blankLine = /\n[ \t>]*\n/.test(gap);
  if (!blankLine && needsBlankLine(before.node, slot.node)) return null;
  // A list that changed may take in what is set in under it now.
  const setIn = isDeep(b, ctx) || isSetIn(b.node);
  if (!before.intact && hasItems(before.node) && setIn) return null;
  // A blank line keeps any other two apart. Without one, they have to end and start the way they did.
  const alike =
    edge(a.node, true) === edge(before.node, true) &&
    edge(b.node, false) === edge(slot.node, false);
  return blankLine || alike ? gap : null;
}

/** Whether block `o` was set in far enough for an item above it to take it in: two spaces at least, not
 *  counting the one that belongs to a quote's `>`. */
const isDeep = (o: Origin, ctx: Ctx): boolean => {
  const indent = indentOf(o, ctx).slice(quoteSpace(prefixOf(o)).length);
  return indent.length > 1 || indent.includes("\t");
};

/** A run of blocks, with what goes between them. */
function blocks(nodes: PMNode[], container: Origin | null, ctx: Ctx, where: Where): string {
  // An empty paragraph is a place to type, not something Markdown can say.
  const all = slots(nodes, container, ctx)
    .map((s, index) => {
      const how = where.distrust?.get(index);
      // Markdown shown as text isn't set in by what it was any more when a fence was typed into it, which
      // takes its own indent off the lines under it, or when its first line has gone: the next one brings
      // its own.
      const own =
        !s.intact &&
        s.node.type === S.nodes.raw_block &&
        /^(?:```|~~~|[ \t])/.test(s.node.textContent);
      const anew = how === "text" || own;
      return { ...s, ...(anew && { from: null, intact: false }), index, how };
    })
    .filter((s) => !isBlank(s.node));
  const skipped = nodes.length > 0 && isBlank(nodes[0]);
  const marks = listMarks(all, container);
  let out = "";
  /** The block above is a list that is no longer set in by what it was. */
  let outdented = false;
  all.forEach((slot, i) => {
    const before = all[i - 1];
    const next = all[i + 1];
    const b = slot.from;
    // The space the block was set in by, and how much of that it still is.
    const was = b ? indentOf(b, ctx) : "";
    let indent = "";
    let kept = true;
    if (i > 0) {
      // A list that moved out can take in one that stays set in.
      const shifted = outdented && !!b && isDeep(b, ctx);
      const gap = before.how || slot.how || shifted ? null : gapKept(before, slot, container, ctx);
      if (gap != null) {
        out += gap;
        indent = was;
      } else {
        const close =
          where.item &&
          where.tight &&
          slot.node.type === S.nodes.list &&
          before.node.type === S.nodes.paragraph &&
          !needsBlankLine(before.node, slot.node);
        const takenIn = hasItems(before.node) && b && isDeep(b, ctx);
        if (ctx.same && b?.parent === container && !takenIn) indent = was;
        kept = false;
        out += `\n${close ? "" : `${ctx.prefix.trimEnd()}\n`}${ctx.prefix}${indent}`;
      }
    } else {
      // Still the first, after whatever the container opens with.
      kept = ctx.same && b != null && b === container?.children[0] && !slot.how;
      if (kept && where.lead != null && b!.node.type === slot.node.type && !isBlank(b!.node)) {
        out = ctx.source!.text.slice(where.lead, b!.start);
        indent = was;
      } else {
        if (where.lead != null && ctx.same && b?.parent === container) indent = was;
        out = (where.opener ?? "") + indent;
      }
    }
    outdented = slot.node.type === S.nodes.list && indent !== was;
    const here = {
      ...ctx,
      source: slot.how === "text" ? null : ctx.source,
      same:
        ctx.same &&
        slot.how !== "text" &&
        indent === was &&
        (!b || prefixOf(b) === (container?.prefix ?? "")),
      parted: next ? !!next.how || gapKept(slot, next, container, ctx) == null : ctx.parted,
    };
    const stood = slot.intact && next?.intact && !here.parted;
    const weak = isSetIn(slot.node) && next && opensWeakly(next.node) && !stood;
    const node = weak ? S.nodes.code_block.create(null, slot.node.content) : slot.node;
    const text = one(weak ? { node, from: null, intact: false } : slot, here, where, {
      first: i === 0 && !skipped,
      mark: slot.node.type === S.nodes.list ? marks[i] : null,
      after: before?.node ?? null,
      kept,
      indent,
    });
    if (!kept && !indent && /^[ \t]/.test(text)) out += quoteSpace(ctx.prefix);
    where.pieces?.push({
      node: slot.node,
      index: slot.index,
      start: out.length,
      end: out.length + text.length,
    });
    out += text;
  });
  return out;
}

/** A top-level block and where it stands in the text written. A blank one has no place there. */
export interface Piece {
  node: PMNode;
  /** Its place in the document. */
  index: number;
  start: number;
  end: number;
}

/** What not to copy of a top-level block: the space between it and its neighbours, or that and its own
 *  text as well. */
export type Distrust = ReadonlyMap<number, "gaps" | "text">;

const NONE: Definitions = new Map();

/** The document as Markdown, and where each block of it went. Without `source` every block is written
 *  afresh. */
export function writeMarkdown(
  doc: PMNode,
  source: Source | null,
  distrust?: Distrust,
): { text: string; pieces: Piece[] } {
  const root = source?.root ?? null;
  const pieces: Piece[] = [];
  const definitions = source?.definitions ?? NONE;
  const page = root?.node ?? null;
  const ctx = { source, definitions, page, prefix: "", same: true, parted: false };
  const body = blocks(childrenOf(doc), root, ctx, { lead: 0, distrust, pieces });
  // Space after the last word, when the last block is still the one it came after.
  const last = source?.origins.get(doc.lastChild!);
  const kept =
    last &&
    last === root!.children[root!.children.length - 1] &&
    distrust?.get(doc.childCount - 1) !== "text";
  return { text: source && kept ? body + source.text.slice(last.end) : body, pieces };
}

/** The document as Markdown. Without `source` every block is written afresh. */
export function serializeMarkdown(doc: PMNode, source: Source | null): string {
  if (source && doc === source.root.node) return source.text;
  return writeMarkdown(doc, source).text;
}
