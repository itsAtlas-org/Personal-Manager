// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Markdown → the editor's document, remembering where every block came from.
//
// The memory is what keeps untouched text untouched. ProseMirror's nodes never change: an edit makes
// new nodes for the blocks it touched and their containers, and every other block stays the very same
// object. So each block read here is kept beside its place in the text (`Origin`), and `serialize.ts`
// copies the text back for each block still in the document. Only what was edited is written afresh.
//
// Anything the editor can't show faithfully throws `Unsupported`, and the whole top-level block it is
// in becomes a `raw_block`: its Markdown, shown and edited as text.

import type { Mark, Node as PMNode } from "prosemirror-model";

import { pictureIn } from "../pictures";
import { docSchema as S, MARK_OF, type RawKind } from "./schema";
import { endOf, markdownTree, startOf, type MdNode } from "./tree";

/** Where a block came from. Offsets are into the text it was read from. */
export interface Origin {
  node: PMNode;
  start: number;
  end: number;
  parent: Origin | null;
  /** Its place among its parent's children. */
  index: number;
  children: Origin[];
  /** What each further line inside this block starts with: `> `, or the spaces under an item's text. */
  prefix: string;
  item?: ItemOrigin;
  /** A code block's lines as they stand in the file, after `prefix`. */
  lines?: string[];
  /** A fence that was never closed: it runs to the end, so nothing can follow it as it is. */
  open?: boolean;
  table?: { delimiter: string };
  /** A row's cells: each cell's own stretch of the line, and where its content is inside that. */
  cells?: { raw: string; from: number; to: number }[];
}

export interface ItemOrigin {
  /** Spaces in front of the marker, past the container's own prefix. */
  indent: string;
  /** `-`, `*`, `+`, or the number without what follows it. */
  marker: string;
  /** The space after the marker, and the checkbox with the space after it. */
  gap: string;
  check: string;
}

export interface Source {
  text: string;
  root: Origin;
  origins: Map<PMNode, Origin>;
  definitions: Definitions;
}

/** The names of the definitions, which decide whether `[words]` is a link and `[^1]` a footnote's mark, each
 *  with a line that defines it. A footnote's name has its `^`. */
export type Definitions = ReadonlyMap<string, string>;

export interface Parsed {
  doc: PMNode;
  source: Source;
}

class Unsupported extends Error {}

const TAB = 4;

/** How wide `s` is when it starts at column `from`. */
function widthOf(s: string, from = 0): number {
  let col = from;
  for (const ch of s) col = ch === "\t" ? col + TAB - (col % TAB) : col + 1;
  return col - from;
}

const isPunctuation = (ch: string | undefined) => !!ch && /^[!-/:-@[-`{-~]$/.test(ch);

// --- inline --------------------------------------------------------------------------------------

interface InlineAt {
  text: string;
  /** The container's line prefix. */
  prefix: string;
  cell: boolean;
  /** How many pieces of Markdown shown as text there have been. */
  count: { raw: number };
}

const srcMark = (md: string, text: string) => S.marks.src.create({ md, text });

/** The start of a wrapped line: what is left of its leading space once the container's prefix is off. */
function wrapped(raw: string, prefix: string): string {
  const cut = raw.indexOf("\n");
  const rest = raw.slice(cut + 1);
  return `${raw.slice(0, cut)}\n${rest.startsWith(prefix) ? rest.slice(prefix.length) : ""}`;
}

/** Text that stands for itself, except that a line end in it is a wrapped line. */
function verbatim(raw: string, at: InlineAt, marks: readonly Mark[], out: PMNode[]): void {
  // (A `>` that isn't the quote's is a character of the text: `    > ` can go on with the line above it.)
  const quotes = at.prefix.split(">").length - 1;
  const re = new RegExp(`[ \\t]*\\n(?:[ \\t]*>){0,${quotes}}[ \\t]*`, "g");
  let last = 0;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    if (m.index > last) out.push(S.text(raw.slice(last, m.index), marks));
    out.push(S.text(" ", srcMark(wrapped(m[0], at.prefix), " ").addToSet(marks)));
    last = m.index + m[0].length;
  }
  if (last < raw.length) out.push(S.text(raw.slice(last), marks));
}

/** A text node: its value lined up with the source it was read from, character by character. Where the
 *  two differ (an escape, an entity, a line end) the difference is kept as a `src` mark. */
function textNodes(n: MdNode, at: InlineAt, marks: readonly Mark[], out: PMNode[]): void {
  const raw = at.text.slice(startOf(n), endOf(n));
  const value = n.value ?? "";
  let plain = "";
  const flush = () => {
    if (plain) out.push(S.text(plain, marks));
    plain = "";
  };
  const special = (md: string, text: string) => {
    flush();
    out.push(S.text(text, srcMark(md, text).addToSet(marks)));
  };
  let p = 0;
  let v = 0;
  while (p < raw.length) {
    const ch = raw[p];
    if (ch === "\\" && isPunctuation(raw[p + 1]) && value[v] === raw[p + 1]) {
      special(raw.slice(p, p + 2), value[v]);
      p += 2;
      v += 1;
      continue;
    }
    if (ch === "&") {
      const entity = /^&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/.exec(
        raw.slice(p, p + 40),
      );
      // An entity the parser decoded: the text after it says whether that took one character or two.
      if (entity && !value.startsWith(entity[0], v)) {
        const left = raw.length - p - entity[0].length;
        const size = left === 0 ? value.length - v : value.charCodeAt(v) >> 10 === 54 ? 2 : 1;
        if (size < 1 || size > 2) throw new Unsupported();
        special(entity[0], value.slice(v, v + size));
        p += entity[0].length;
        v += size;
        continue;
      }
    }
    const line = /^[ \t]*\n[ \t>]*/.exec(raw.slice(p));
    if (line && value[v] === "\n") {
      special(wrapped(line[0], at.prefix), " ");
      p += line[0].length;
      v += 1;
      continue;
    }
    if (ch !== value[v]) throw new Unsupported();
    plain += ch;
    p += 1;
    v += 1;
  }
  if (v !== value.length) throw new Unsupported();
  flush();
}

function inlineCode(n: MdNode, at: InlineAt, marks: readonly Mark[], out: PMNode[]): void {
  const raw = at.text.slice(startOf(n), endOf(n));
  const ticks = /^`+/.exec(raw)?.[0] ?? "";
  const whole = raw.slice(ticks.length, raw.length - ticks.length);
  // Over a line end, without what the next line starts with in a list or a quote.
  const lines = at.prefix ? whole.split(`\n${at.prefix}`).join("\n") : whole;
  const inner = at.cell ? lines.replace(/\\\|/g, "|") : lines;
  const value = n.value ?? "";
  for (const pad of ["", " "]) {
    if (ticks && value && inner === pad + value + pad) {
      out.push(S.text(value, S.marks.code.create({ ticks, pad }).addToSet(marks)));
      return;
    }
  }
  // Code whose next line starts some other way, or that is nothing but spaces.
  rawNodes(n, "html", at, marks, out);
}

function rawNodes(
  n: MdNode,
  kind: RawKind,
  at: InlineAt,
  marks: readonly Mark[],
  out: PMNode[],
): void {
  const raw = at.text.slice(startOf(n), endOf(n));
  verbatim(raw, at, S.marks.raw.create({ kind, n: at.count.raw++ }).addToSet(marks), out);
}

function inlineNodes(
  nodes: MdNode[],
  at: InlineAt,
  marks: readonly Mark[],
  depth: number,
  out: PMNode[],
): PMNode[] {
  for (const n of nodes) {
    const opener = at.text.slice(startOf(n), startOf(n) + 2);
    const kids = n.children ?? [];
    switch (n.type) {
      case "text":
        textNodes(n, at, marks, out);
        break;
      case "strong":
        inlineNodes(
          kids,
          at,
          S.marks.strong.create({ delim: opener, depth }).addToSet(marks),
          depth + 1,
          out,
        );
        break;
      case "emphasis":
        inlineNodes(
          kids,
          at,
          S.marks.em.create({ delim: opener[0], depth }).addToSet(marks),
          depth + 1,
          out,
        );
        break;
      case "delete":
        inlineNodes(
          kids,
          at,
          S.marks.strike.create({ delim: opener === "~~" ? "~~" : "~", depth }).addToSet(marks),
          depth + 1,
          out,
        );
        break;
      case "textTag": {
        const { open, close, colour } = n;
        const attrs = { open, close, depth, ...(colour && { colour }) };
        inlineNodes(kids, at, MARK_OF[n.tag!].create(attrs).addToSet(marks), depth + 1, out);
        break;
      }
      case "inlineCode":
        inlineCode(n, at, marks, out);
        break;
      case "break": {
        // Now and then the parser counts in what the next line starts with.
        const src = /^( {2,}|\\)\n[ \t>]*$/.exec(at.text.slice(startOf(n), endOf(n)))?.[1];
        if (at.cell || !src) throw new Unsupported();
        out.push(S.nodes.hard_break.create({ src }));
        break;
      }
      case "link": {
        const last = kids[kids.length - 1];
        const attrs = { href: n.url ?? "", title: n.title ?? null, depth };
        if (opener[0] === "[" && last) {
          const tail = at.text.slice(endOf(last), endOf(n));
          if (tail.includes("\n") || !tail.startsWith("](")) {
            rawNodes(n, "ref", at, marks, out);
            break;
          }
          inlineNodes(
            kids,
            at,
            S.marks.link.create({ ...attrs, kind: "inline", tail }).addToSet(marks),
            depth + 1,
            out,
          );
        } else if (opener[0] !== "[" && last) {
          const kind = opener[0] === "<" ? "angle" : "literal";
          inlineNodes(
            kids,
            at,
            S.marks.link.create({ ...attrs, kind }).addToSet(marks),
            depth,
            out,
          );
        } else rawNodes(n, "ref", at, marks, out);
        break;
      }
      case "image": {
        const md = at.text.slice(startOf(n), endOf(n));
        const picture = pictureIn(at.cell ? md.replace(/\\\|/g, "|") : md);
        if (picture) out.push(S.nodes.picture.create(picture, null, marks));
        else rawNodes(n, "image", at, marks, out);
        break;
      }
      case "footnoteReference":
        rawNodes(n, "note", at, marks, out);
        break;
      case "linkReference":
      case "imageReference":
        rawNodes(n, "ref", at, marks, out);
        break;
      case "html":
        rawNodes(n, "html", at, marks, out);
        break;
      default:
        throw new Unsupported();
    }
  }
  return out;
}

/** `inlineNodes`, without the space a paragraph's first line can still start with after a checkbox. */
function inlineOf(kids: MdNode[], at: InlineAt): PMNode[] {
  const out = inlineNodes(kids, at, [], 0, []);
  const first = out[0];
  if (first?.isText && /^[ \t]/.test(first.text ?? "") && !S.marks.src.isInSet(first.marks)) {
    const text = first.text!.replace(/^[ \t]+/, "");
    if (text) out[0] = S.text(text, first.marks);
    else out.shift();
  }
  return out;
}

// --- blocks --------------------------------------------------------------------------------------

interface Ctx {
  text: string;
  origins: Map<PMNode, Origin>;
  count: InlineAt["count"];
}

function origin(node: PMNode, start: number, end: number, extra: Partial<Origin> = {}): Origin {
  const o: Origin = {
    node,
    start,
    end,
    parent: null,
    index: 0,
    children: [],
    prefix: "",
    ...extra,
  };
  o.children.forEach((child, i) => {
    child.parent = o;
    child.index = i;
  });
  return o;
}

/** The lines of a stretch of text with the container's prefix off each line but the first. */
function dedent(raw: string, prefix: string): string[] {
  return raw.split("\n").map((line, i) => {
    if (i === 0) return line;
    if (line.startsWith(prefix)) return line.slice(prefix.length);
    if (isEmpty(line) || line.replace(/[ \t]+$/, "") === prefix.trimEnd()) return "";
    throw new Unsupported();
  });
}

/** Whether there is nothing on a line, as Markdown has it. A hard space is something. */
const isEmpty = (line: string): boolean => /^[ \t]*$/.test(line);

/** A quote's `>` takes the space after it for its own. Where the quote is written without one, what
 *  starts with space of its own needs one more in front. */
export const quoteSpace = (prefix: string): string => (prefix.endsWith(">") ? " " : "");

function rawBlock(start: number, end: number, prefix: string, ctx: Ctx): Origin {
  const space = quoteSpace(prefix);
  // What it is set in by is no part of it.
  start += /^(?: {1,3}(?! ))?/.exec(ctx.text.slice(start, end))![0].length;
  const lines = dedent(ctx.text.slice(start, end), prefix).map((line, i) =>
    i > 0 && space && line.startsWith(space) ? line.slice(1) : line,
  );
  while (lines.length > 1 && isEmpty(lines[lines.length - 1])) {
    end = ctx.text.lastIndexOf("\n", end - 1);
    lines.pop();
  }
  return origin(S.nodes.raw_block.create(null, S.text(lines.join("\n"))), start, end);
}

function codeBlock(n: MdNode, prefix: string, ctx: Ctx): Origin {
  const start = startOf(n);
  let end = endOf(n);
  while (end > start && ctx.text[end - 1] === "\n") end--;
  const value = n.value ?? "";
  const lines = dedent(ctx.text.slice(start, end), prefix);
  const open = /^(`{3,}|~{3,})[ \t]*(.*)$/.exec(lines[0]);
  if (!open) {
    const content = value ? S.text(value) : [];
    if (
      lines
        .map((l) => l.replace(/^ {1,4}|^\t/, ""))
        .join("\n")
        .trimEnd() !== value.trimEnd()
    ) {
      throw new Unsupported();
    }
    return origin(S.nodes.code_block.create({ fence: null }, content), start, end, { lines });
  }
  const fence = open[1];
  const tail = lines[lines.length - 1].trim();
  const closed = lines.length > 1 && tail.startsWith(fence) && /^(`+|~+)$/.test(tail);
  const now = value === "" && lines.length === (closed ? 2 : 1) ? [] : value.split("\n");
  if (!closed) {
    // One nothing closes runs on over the empty lines after it, which are nobody's code.
    while (lines.length > 1 && isEmpty(lines[lines.length - 1])) {
      end = ctx.text.lastIndexOf("\n", end - 1);
      lines.pop();
    }
    now.length = Math.min(now.length, lines.length - 1);
  }
  const body = lines.slice(1, closed ? -1 : undefined);
  if (body.length !== now.length) throw new Unsupported();
  const words = now.join("\n");
  const attrs = { fence, info: open[2].trimEnd() };
  const node = S.nodes.code_block.create(attrs, words ? S.text(words) : []);
  // The fence may be set in by a few spaces, and its lines with it.
  return origin(node, start, end, { lines, open: !closed });
}

const align = (a: string | null | undefined) => a ?? "none";

function tableBlock(n: MdNode, prefix: string, ctx: Ctx): Origin {
  const at: InlineAt = { text: ctx.text, prefix, cell: true, count: ctx.count };
  const aligns = ((n.align ?? []) as (string | null)[]).map(align);
  const rows = (n.children ?? []).map((row, r) => {
    const cells = row.children ?? [];
    if (cells.length > aligns.length) throw new Unsupported();
    const type = r === 0 ? S.nodes.table_header : S.nodes.table_cell;
    const spans: NonNullable<Origin["cells"]> = [];
    const nodes = Array.from({ length: aligns.length }, (_, c) => {
      const cell = cells[c];
      if (!cell) return type.create();
      const kids = cell.children ?? [];
      const raw = ctx.text.slice(startOf(cell), endOf(cell));
      const from = kids.length ? startOf(kids[0]) - startOf(cell) : -1;
      const to = kids.length ? endOf(kids[kids.length - 1]) - startOf(cell) : -1;
      spans.push({ raw, from, to });
      return type.create(null, inlineNodes(kids, at, [], 0, []));
    });
    return origin(S.nodes.table_row.create(null, nodes), startOf(row), endOf(row), {
      cells: spans,
    });
  });
  const delimiter = dedent(ctx.text.slice(startOf(n), endOf(n)), prefix)[1];
  return origin(
    S.nodes.table.create(
      { aligns },
      rows.map((r) => r.node),
    ),
    startOf(n),
    endOf(n),
    { children: rows, table: { delimiter } },
  );
}

/** The text of the line in front of `pos`, past the container's prefix: what the block there is set in
 *  by. Empty when something other than space is there (an item that opens inside another's first line). */
export function indentAt(pos: number, prefix: string, text: string): string {
  const line = pos > 0 ? text.slice(text.lastIndexOf("\n", pos - 1) + 1, pos) : "";
  if (!line.startsWith(prefix)) return "";
  const rest = line.slice(prefix.length);
  return /^[ \t]*$/.test(rest) ? rest : "";
}

function listBlock(n: MdNode, prefix: string, ctx: Ctx): Origin {
  const ordered = !!n.ordered;
  let delim = "";
  const items = (n.children ?? []).map((li) => {
    const start = startOf(li);
    const end = endOf(li);
    const raw = ctx.text.slice(start, end);
    const m = /^(?:(\d+)([.)])|([-*+]))([ \t]*)/.exec(raw);
    if (!m) throw new Unsupported();
    delim = m[2] ?? m[3];
    const marker = m[1] ?? m[3];
    const indent = indentAt(start, prefix, ctx.text);
    const markerWidth = marker.length + (m[1] ? 1 : 0);
    const kids = li.children ?? [];
    const startsLow = /^\s*(\n|$)/.test(raw.slice(markerWidth));
    const before = widthOf(prefix + indent);
    const gapWidth = startsLow ? 1 : widthOf(m[4], before + markerWidth);
    // Five spaces or more after a marker is one space and a code block set in by the rest.
    if (gapWidth > TAB) throw new Unsupported();
    const inner =
      prefix +
      (indent ? "" : quoteSpace(prefix)) +
      " ".repeat(widthOf(indent, widthOf(prefix)) + markerWidth + gapWidth);
    const gap = startsLow ? "" : m[4];

    let check = "";
    let checked: boolean | null = li.checked ?? null;
    let rest = kids;
    const blocks: Origin[] = [];
    const box = /^\[([ xX])\]([ \t]*)/.exec(raw.slice(markerWidth + gap.length));
    const first = kids[0];
    // A checkbox with nothing after it is not one to the parser, but it is what a new empty item is
    // saved as, so it opens as the box it was.
    const empty =
      checked == null &&
      first?.type === "paragraph" &&
      /^\[[ xX]\][ \t]*$/.test(ctx.text.slice(startOf(first), endOf(first)));
    if (box && (checked != null || empty)) {
      check = box[0];
      if (empty) {
        checked = box[1] !== " ";
        const at = start + markerWidth + gap.length + check.length;
        blocks.push(origin(S.nodes.paragraph.create(), at, at));
        rest = kids.slice(1);
      }
    }
    blocks.push(...blockList(rest, inner, ctx));
    if (blocks.length === 0) {
      blocks.push(origin(S.nodes.paragraph.create(), end, end));
    } else if (blocks[0].node.type === S.nodes.code_block && blocks[0].node.attrs.fence === null) {
      throw new Unsupported();
    }
    return origin(
      S.nodes.list_item.create(
        { checked },
        blocks.map((b) => b.node),
      ),
      start,
      // What stands between its last block and whatever comes after the item is no part of it: the blank
      // line that ends a list in a quote, or the line end after a code block nothing closes.
      blocks[blocks.length - 1].end,
      { children: blocks, prefix: inner, item: { indent, marker, gap, check } },
    );
  });
  const between = items
    .slice(1)
    .some((it, i) => /\n[ \t>]*\n/.test(ctx.text.slice(items[i].end, it.start)));
  return origin(
    S.nodes.list.create(
      { ordered, start: ordered ? (n.start ?? 1) : 1, delim, tight: !between },
      items.map((i) => i.node),
    ),
    startOf(n),
    items[items.length - 1].end,
    { children: items },
  );
}

function block(n: MdNode, prefix: string, ctx: Ctx): Origin {
  const start = startOf(n);
  let end = endOf(n);
  // One that ends in a fence nothing closes is read as running over the line end after it.
  while (end > start && ctx.text[end - 1] === "\n") end--;
  const raw = ctx.text.slice(start, end);
  const kids = n.children ?? [];
  const at: InlineAt = { text: ctx.text, prefix, cell: false, count: ctx.count };
  switch (n.type) {
    case "paragraph": {
      // After a checkbox the parser starts the paragraph at its words only when the first of them is
      // plain text. In front of bold, a link or code it still counts the checkbox in.
      const from = kids.length ? startOf(kids[0]) : start;
      const lead = /^[ \t]*/.exec(ctx.text.slice(from, end))![0].length;
      return origin(S.nodes.paragraph.create(null, inlineOf(kids, at)), from + lead, end);
    }
    case "heading": {
      const hash = /^#{1,6}/.test(raw);
      const last = kids[kids.length - 1];
      const after = last ? raw.slice(endOf(last) - start) : "";
      const under = hash ? null : dedent(raw, prefix).pop()!.trim();
      const attrs = {
        level: n.depth ?? 1,
        under,
        gap: /^#+([ \t]+)[^\s]/.exec(raw)?.[1] ?? " ",
        close: hash && last ? after.trimEnd() : "",
      };
      return origin(S.nodes.heading.create(attrs, inlineOf(kids, at)), start, end);
    }
    case "sidedBlock": {
      const { node } = block(kids[0], prefix, ctx);
      const attrs = { ...node.attrs, align: n.align };
      return origin(node.type.create(attrs, node.content), start, end);
    }
    case "thematicBreak":
      return origin(S.nodes.horizontal_rule.create({ raw }), start, end);
    case "blockquote": {
      // One line without a space after its `>` is enough for it to be a quote written without.
      const [head, ...rest] = raw.split("\n");
      const own = rest.filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length));
      const inner = prefix + ([head, ...own].some((l) => /^ {0,3}>[^ ]/.test(l)) ? ">" : "> ");
      const children = blockList(kids, inner, ctx);
      if (children.length === 0) children.push(origin(S.nodes.paragraph.create(), end, end));
      return origin(
        S.nodes.blockquote.create(
          null,
          children.map((c) => c.node),
        ),
        start,
        end,
        { children, prefix: inner },
      );
    }
    case "code":
      return codeBlock(n, prefix, ctx);
    case "list":
      return listBlock(n, prefix, ctx);
    case "table":
      return tableBlock(n, prefix, ctx);
    case "html":
    case "definition":
    case "footnoteDefinition":
      return rawBlock(start, end, prefix, ctx);
    default:
      throw new Unsupported();
  }
}

function blockList(nodes: MdNode[], prefix: string, ctx: Ctx): Origin[] {
  return nodes.map((n) => block(n, prefix, ctx));
}

const HEADER = /^---[ \t]*\n((?:(?!---[ \t]*(?:\n|$))[^\n]*\n)+)---[ \t]*(?=\n|$)/;
const COMMENT = /^#.*\n/gm;
/** `key:`, and what can stand on the lines under it: more of the value, a comment, nothing. */
const SETTING = /^["'\w][^\n:]*:(?:\s|$)/;
const UNDER_SETTING = /^(?:[ \t#\]}].*|-(?:[ \t].*)?)?$/;

/** Where the settings some apps keep at the top of a file end (`---`, `title: x`, `---`), 0 when there are
 *  none. The rest of Markdown reads them as a rule and a heading, or a list, and edited as those they
 *  are no settings any more. So they are shown as they are written. */
export function headerEnd(text: string): number {
  const m = text.startsWith("---") && HEADER.exec(text);
  if (!m || !SETTING.test(m[1].replace(COMMENT, ""))) return 0;
  const lines = m[1].split("\n");
  return lines.every((l) => SETTING.test(l) || UNDER_SETTING.test(l)) ? m[0].length : 0;
}

/** The top-level blocks of `text`, each one the editor can't hold as its own Markdown. */
function topBlocks(ctx: Ctx, tree: MdNode, header: number, asText: (index: number) => boolean) {
  const head = header ? [rawBlock(0, header, "", ctx)] : [];
  const rest = (tree.children ?? []).map((n, i) => {
    if (!asText(i + head.length)) {
      try {
        return block(n, "", ctx);
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
      }
    }
    let end = endOf(n);
    while (end > startOf(n) && ctx.text[end - 1] === "\n") end--;
    return rawBlock(startOf(n), end, "", ctx);
  });
  return [...head, ...rest];
}

/** The most table rows a page is made of. The parser takes four times as long for twice as many: about
 *  a second to open this many, and half a minute for eight times that. */
export const TABLE_ROWS = 1000;

const UNDER_HEADER = /^[ \t>]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** Whether the tables in `text` are too long to be read as a page. Told from the lines alone, before the
 *  parser is asked. */
export function hasLongTables(text: string): boolean {
  if (!text.includes("|")) return false;
  let rows = 0;
  let inside = false;
  for (const line of text.split("\n")) {
    if (/^[ \t>]*$/.test(line)) inside = false;
    else if (inside) rows++;
    else inside = line.includes("|") && UNDER_HEADER.test(line);
  }
  return rows > TABLE_ROWS;
}

/** The most characters in one paragraph that can be formatting. No paragraph someone wrote comes near it;
 *  a file that is one long line of tags does, and past this the parser takes seconds each time. */
export const PARAGRAPH_MARKS = 4000;

/** How many characters of `text` can be formatting. */
export const marksIn = (text: string): number => (text.match(/[*_[\]<&\\`~]/g) ?? []).length;

/** Whether a paragraph of `text` has more of them than a page takes. Told from the lines, like the tables. */
export function hasHeavyParagraph(text: string): boolean {
  if (marksIn(text) <= PARAGRAPH_MARKS) return false;
  let marks = 0;
  let code = false;
  for (const line of text.split("\n")) {
    if (/^[ \t>]*(?:```|~~~)/.test(line)) code = !code;
    // Where another block can start. An item, a quoted line, a row and a line of HTML are each their own.
    if (/^(?:\t| {4}|[ \t]*(?:$|[-+*>#|<]|\d+[.)]))/.test(line)) marks = 0;
    if (!code) marks += marksIn(line);
    if (marks > PARAGRAPH_MARKS) return true;
  }
  return false;
}

/** Read `text`. `asText` names top-level blocks to keep as their own Markdown whatever they are. */
export function parseMarkdown(
  text: string,
  asText: (index: number) => boolean = () => false,
): Parsed {
  const ctx: Ctx = { text, origins: new Map(), count: { raw: 0 } };
  // The parser is given empty lines in the header's place, so that everything after it is where it was.
  const header = headerEnd(text);
  const tree = markdownTree(
    header ? text.slice(0, header).replace(/[^\n]/g, " ") + text.slice(header) : text,
  );
  const children = topBlocks(ctx, tree, header, asText);
  const nodes = children.length ? children.map((c) => c.node) : [S.nodes.paragraph.create()];
  const doc = S.nodes.doc.create(null, nodes);
  const root = origin(doc, 0, text.length, { children });
  const note = (o: Origin) => {
    ctx.origins.set(o.node, o);
    o.children.forEach(note);
  };
  note(root);
  const definitions = new Map<string, string>();
  const define = (n: MdNode) => {
    const name = { definition: "", footnoteDefinition: "^" }[n.type];
    if (name != null && !definitions.has(name + n.identifier!)) {
      const label = LABEL.exec(text.slice(startOf(n), endOf(n)))?.[0];
      if (label) definitions.set(name + n.identifier!, `${label}: x`);
    }
    n.children?.forEach(define);
  };
  define(tree);
  return { doc, source: { text, root, origins: ctx.origins, definitions } };
}

const LABEL = /^\[(?:[^[\]\\]|\\[\s\S])+\]/;

/** The definitions to put under a piece of the document for it to be read as it is among the rest: those
 *  it has the names of. */
export function definitionsFor(text: string, definitions: Definitions): string {
  if (!definitions.size || !text.includes("[")) return "";
  const used = new Set<string>();
  for (const [label] of text.matchAll(new RegExp(LABEL.source.slice(1), "g"))) {
    // The parser's own way of telling two names apart (`normalizeIdentifier`).
    const name = label
      .slice(1, -1)
      .replace(/[\t\n\r ]+/g, " ")
      .replace(/^ | $/g, "");
    const found = definitions.get(name.toLowerCase().toUpperCase().toLowerCase());
    if (found) used.add(found);
  }
  // Apart: straight under a footnote's, a line is more of its words.
  return [...used].join("\n\n");
}

/** A link with its address in it (`[words](address)`), so no reference. */
export const LINK = /^\[[\s\S]*\]\([\s\S]*\)$/;

/** What a link shows that the page has as it is written: one with a line end in its address (`[words](…)`),
 *  or a reference to a definition (`[words][name]`). Null when that is nothing, or `md` is no such link. */
export function linkedWords(md: string): readonly PMNode[] | null {
  const name = /\[(?:[^[\]\\]|\\[\s\S])*\]$/.exec(md);
  const words = name && name.index > 0 ? md.slice(0, name.index) : md;
  const { firstChild, childCount } = parseMarkdown(LINK.test(md) ? md : `${words}(x)`).doc;
  const link = firstChild!.firstChild?.marks.find((m) => m.type === S.marks.link);
  const all =
    !!link && childCount === 1 && firstChild!.children.every((k) => link.isInSet(k.marks));
  return all && link.attrs.kind === "inline" ? firstChild!.children : null;
}
