// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A second opinion on what was saved, for the fuzzer (fuzz.ts). Test-only. The check a save makes
// (check.ts) reads the text with the editor's own parser and compares with `glyphs`, so what those two
// get wrong it can't see. This uses neither: it takes the tree PM's reader draws a document from, and
// walks the page's nodes on its own, and says where the two differ.
//
// Both sides become plain lists. Space is one space, a blank paragraph is nothing, and Markdown the page
// shows as text is what that text alone is read as. An image, a footnote mark and a reference show as the
// characters they are written with on both sides, so each of those characters says what it is part of:
// without that, one that became plain words looked the same.

import type { Mark, Node as PMNode } from "prosemirror-model";
import ReactMarkdown from "react-markdown";

import { REMARK_PLUGINS } from "../markdown";
import { headerEnd } from "./parse";

interface Tree {
  type: string;
  children?: Tree[];
  value?: string;
  position?: { start: { offset: number }; end: { offset: number } };
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  align?: (string | null)[] | string | null;
  tag?: string;
  colour?: string | null;
  url?: string;
  title?: string | null;
  identifier?: string;
  alt?: string | null;
  /** Set on everything in a table's cell. */
  inCell?: boolean;
  lang?: string | null;
  meta?: string | null;
}

/** A character and the formatting on it. */
type Char = [ch: string, marks: string];
export type Seen = (string | number | boolean | null | Seen)[];

function readerTree(text: string): Tree {
  let tree: Tree = { type: "root", children: [] };
  const take = () => (root: unknown) => {
    tree = root as Tree;
    return { type: "root" as const, children: [] };
  };
  ReactMarkdown({ children: text, remarkPlugins: [...(REMARK_PLUGINS ?? []), take] });
  return tree;
}

const isLink = (mark: string) => /^(?:link |own:)/.test(mark);
/** `marks` and one more. Of a link inside a link the inner one is what a click opens. */
const marked = (marks: string[], more: string) => [
  ...marks.filter((m) => !(isLink(more) && isLink(m)) && kindOf(m) !== kindOf(more)),
  more,
];
/** Of two colours the inner one shows, and words are above the line or under it. */
const kindOf = (mark: string) =>
  /^(?:mark|colour)(?=:)|^su[bp]$/.exec(mark)?.[0].replace("p", "b") ?? mark;
const TAGS: Record<string, string> = { u: "underline", mark: "mark:", span: "colour:" };
const chars = (text: string, marks: string[]): Char[] =>
  [...text].map((ch) => [ch, [...new Set(marks)].sort().join()]);
/** What a character is part of: `what` it is, and which one. */
const partOf = (what: "own" | "image" | "note" | "ref", which: unknown) =>
  // (A line end in an image's words is as good as a space.)
  `${what}:${encodeURIComponent(JSON.stringify(which).replace(/\\n/g, " "))}`;
/** A link round `words`. One that says its own address is told apart: see `agree`. (Two of them side by side
 *  are one to the page, which says it twice.) */
const linkMark = (words: string, href: string, title: string | null | undefined) => {
  const says = (address: string) => !!words && !!address && !words.split(address).join("");
  const own = /^(?:http:\/\/|mailto:)?(.*)$/s.exec(href)![1];
  if (!title && (says(href) || says(own))) return partOf("own", href);
  return `link ${JSON.stringify([href, title ?? null])}`;
};
/** The words of `n`. (Any do for an image or a footnote mark among them: an address has none.) */
const saidBy = (n: Tree): string =>
  /^(?:image|footnote)/.test(n.type) ? "[]" : (n.value ?? (n.children ?? []).map(saidBy).join(""));

/** Whether `read` says what `page` does. Two things that are only words on the page may be more to the
 *  reader: a bare address, which it makes a link of by itself, so written as a link it is the same; and an
 *  image or a footnote mark someone typed, which is left to be one. Never the other way round. */
export function agree(page: unknown, read: unknown): boolean {
  if (Array.isArray(page) && Array.isArray(read)) {
    return page.length === read.length && page.every((p, i) => agree(p, read[i]));
  }
  if (page === read || typeof read !== "string") return page === read;
  const [, ch, marks] = /^(.)\{(.*)\}$/su.exec(read) ?? [];
  if (!ch) return false;
  // A link is one to that address whatever part of it says so: one in or beside another link to the same
  // place is one with it on the page.
  const links = (all: string) =>
    all
      .replace(/own:([^,]*)/g, (_, to: string) => {
        const href = decodeURIComponent(to);
        return `link [${href.startsWith('"') ? href : JSON.stringify(href)},null]`;
      })
      .split(",")
      .sort()
      .join();
  if (typeof page === "string" && page.startsWith(`${ch}{`)) {
    if (links(page.slice(ch.length + 1, -1)) === links(marks)) return true;
  }
  const left = marks.split(",").filter((m) => !/^(?:own|image|note):/.test(m));
  return page === (left.length ? `${ch}{${left.join()}}` : ch);
}

/** Without the space at the ends of code. Where a quote's or an item's next line starts some other way the
 *  parser leaves the line end there, which it takes off anywhere else. */
function trimmedCode(all: Char[]): Char[] {
  const coded = (c: Char | undefined) => !!c && /(?:^|,)code(?:,|$)/.test(c[1]);
  const blank = (c: Char | undefined) => coded(c) && /[ \t\n]/.test(c![0]);
  return all.filter((c, i) => {
    if (!blank(c)) return true;
    let from = i;
    let to = i;
    while (blank(all[from])) from--;
    while (blank(all[to])) to++;
    return coded(all[from]) && coded(all[to]);
  });
}

/** Runs of space as one, without marks, and none at the ends or beside a line break. */
function line(all: Char[]): string[] {
  const out: string[] = [];
  let space = false;
  for (const [ch, marks] of trimmedCode(all)) {
    if (/[ \t]/.test(ch)) space = true;
    else if (ch === "\n") {
      if (out.length) out.push("\n");
      space = false;
    } else {
      if (space && out.length && out[out.length - 1] !== "\n") out.push(" ");
      space = false;
      out.push(marks ? `${ch}{${marks}}` : ch);
    }
  }
  while (out[out.length - 1] === "\n") out.pop();
  return out;
}

// --- the text, as the reader has it ----------------------------------------------------------------

const written = (n: Tree, text: string) =>
  text.slice(n.position!.start.offset, n.position!.end.offset).replace(/[ \t]*\n[ \t]*/g, " ");

/** `text` with a space for each `>` that makes `n` a quote. Any other is one of the words. */
function unquoted(n: Tree, text: string): string {
  const from = n.position!.start.offset;
  const to = n.position!.end.offset;
  const own = text.slice(from, to).replace(/^[ \t]*>/gm, (mark) => " ".repeat(mark.length));
  return text.slice(0, from) + own + text.slice(to);
}

function readInline(nodes: Tree[], text: string, marks: string[]): Char[] {
  return nodes.flatMap((n): Char[] => {
    const kids = n.children ?? [];
    switch (n.type) {
      case "text":
        return chars(n.value!.replace(/\n/g, " "), marks);
      case "strong":
        return readInline(kids, text, marked(marks, "strong"));
      case "emphasis":
        return readInline(kids, text, marked(marks, "em"));
      case "delete":
        return readInline(kids, text, marked(marks, "strike"));
      case "textTag": {
        const what = TAGS[n.tag!] ?? n.tag!;
        const more = what.endsWith(":") ? what + (n.colour ?? "") : what;
        return readInline(kids, text, marked(marks, more));
      }
      case "inlineCode":
        return chars(n.value!.replace(/\n/g, " "), marked(marks, "code"));
      case "break":
        return [["\n", ""]];
      case "link": {
        // An address found in the text (`www.…`) is the text it is.
        const opener = n.position && text[n.position.start.offset];
        if (opener !== "[" && opener !== "<") return readInline(kids, text, marks);
        const said = readInline(kids, text, marked(marks, linkMark(saidBy(n), n.url!, n.title)));
        return said.length ? said : chars(written(n, text), marks);
      }
      case "html":
        return chars(n.value!.replace(/[ \t]*\n[ \t]*/g, " "), marked(marks, "html"));
      // The page shows these as they are written.
      case "image":
        return chars(
          // (In a table the bar in front of a picture's width has a backslash, as every bar there.)
          n.inCell && /^pictures\//.test(n.url!)
            ? written(n, text).replace(/\\\|/g, "|")
            : written(n, text),
          marked(marks, partOf("image", [n.url, n.title, n.alt])),
        );
      case "footnoteReference":
        return chars(written(n, text), marked(marks, partOf("note", n.identifier)));
      case "linkReference":
      case "imageReference":
        // `[words][]` is another way to write `[words]`.
        return chars(
          written(n, text).replace(/\]\[\]$/, "]"),
          marked(marks, partOf("ref", [n.type, n.identifier])),
        );
      default:
        return chars(written(n, text), marks);
    }
  });
}

const paragraph = (all: Char[]): Seen[] => {
  const said = line(all);
  return said.length ? [["p", ...said]] : [];
};

function readBlocks(nodes: Tree[], text: string): Seen[] {
  return nodes.flatMap((n): Seen[] => {
    const kids = n.children ?? [];
    switch (n.type) {
      case "paragraph":
        return paragraph(readInline(kids, text, []));
      case "heading":
        return [["h", n.depth!, ...line(readInline(kids, text, []))]];
      case "sidedBlock": {
        const [[what, ...rest] = []] = readBlocks(kids, text) as Seen[][];
        return what ? [[what, `to the ${n.align as string}`, ...rest] as Seen] : [];
      }
      case "thematicBreak":
        return [["rule"]];
      case "blockquote":
        return [["quote", ...readBlocks(kids, unquoted(n, text))]];
      case "code": {
        // A fence nothing closes runs on over the empty lines after it, which are nobody's code.
        const own = text.slice(n.position!.start.offset, n.position!.end.offset);
        const open = /^(?:```|~~~)/.test(own) && !/\n[ \t>]*(?:```+|~~~+)[ \t]*$/.test(own);
        const code = open ? n.value!.replace(/\n+$/, "") : n.value!;
        // The page has what is written after the fence, entities and all.
        const info = /^(?:`{3,}|~{3,})([^\n]*)/.exec(own)?.[1] ?? "";
        return [["code", info.replace(/\s+/g, " ").trim(), code]];
      }
      case "list":
        return [
          [
            "list",
            !!n.ordered,
            n.ordered ? n.start! : 0,
            ...kids.map((li): Seen => {
              const [first, ...rest] = readBlocks(li.children ?? [], text);
              const box = Array.isArray(first) && first.join("") === "p[X]";
              const said = first ? [box ? ["p", "[", "x", "]"] : first, ...rest] : [];
              return ["item", li.checked ?? null, ...said];
            }),
          ],
        ];
      case "table": {
        const sides = n.align as (string | null)[];
        const within = (t: Tree) => {
          t.inCell = true;
          t.children?.forEach(within);
        };
        kids.forEach(within);
        const row = (r: Tree): Seen =>
          sides.map((_, c) => line(readInline(r.children?.[c]?.children ?? [], text, [])));
        return [["table", sides.map((a) => a ?? "none"), ...kids.map(row)]];
      }
      case "html":
        // The same tags alone in a paragraph can be that or a block of them.
        return paragraph(chars(written(n, text), ["html"]));
      default:
        // The definition of a reference or a footnote.
        return [["def", written(n, text).replace(/\s+/g, " ").trim()]];
    }
  });
}

/** `text` with `definitions` under it. Code under a fence that nothing closes is closed first, or they would
 *  be more of it. */
export function withDefinitions(text: string, definitions: string[]): string {
  if (!definitions.length) return text;
  const under = (above: string) => {
    const all = [above, ...definitions].join("\n\n");
    const apart = readerTree(all).children!.some((n) => n.position!.start.offset >= text.length);
    return apart ? all : null;
  };
  const [last] = readerTree(text).children!.slice(-1);
  const fence = last && /^(?:`{3,}|~{3,})/.exec(text.slice(last.position!.start.offset))?.[0];
  return under(text) ?? (fence && under(`${text}\n${fence}`)) ?? text;
}

/** What `text` says from `from` on, read under `definitions` as well as its own. A reference to a name that
 *  is none of `known` is only words: it is one by a definition that was written meanwhile. */
export function readerSees(
  text: string,
  definitions: string[],
  from = 0,
  known?: ReadonlySet<string>,
): Seen[] {
  // The page shows the lines a file can open with between two `---` as they are written.
  const head = text.slice(0, headerEnd(text));
  const body = head.replace(/[^\n]/g, " ") + text.slice(head.length);
  const nodes = readerTree(withDefinitions(body, definitions)).children!;
  const forget = (n: Tree) => {
    if (/^(?:link|image)Reference$/.test(n.type) && !known!.has(n.identifier!)) n.type = "words";
    n.children?.forEach(forget);
  };
  if (known) nodes.forEach(forget);
  const start = (n: Tree) => n.position!.start.offset;
  const own = nodes.filter((n) => start(n) >= from && start(n) < text.length);
  return [...(head && !from ? [["header", head]] : []), ...readBlocks(own, body)];
}

// --- the page --------------------------------------------------------------------------------------

function pageInline(block: PMNode, definitions: string[]): Char[] {
  const out: Char[] = [];
  const kids = block.children;
  /** All of the words a link stands round, from the piece at `i` out. */
  const linked = (link: Mark, i: number) => {
    let from = i;
    let to = i;
    while (kids[from - 1] && link.isInSet(kids[from - 1].marks)) from--;
    while (kids[to] && link.isInSet(kids[to].marks)) to++;
    return kids
      .slice(from, to)
      .map((k) => k.text ?? "\n")
      .join("");
  };
  const names = (i: number) =>
    kids[i].marks.flatMap((m) => {
      if (m.type.name === "link") {
        if (m.attrs.kind === "literal") return [];
        return [linkMark(linked(m, i), m.attrs.href as string, m.attrs.title as string | null)];
      }
      if (m.type.name === "highlight") return [`mark:${(m.attrs.colour as string | null) ?? ""}`];
      if (m.type.name === "colour") return [`colour:${m.attrs.colour as string}`];
      return m.type.name === "src" || m.type.name === "raw" ? [] : [m.type.name];
    });
  const rawOf = (n: PMNode | undefined) => n?.marks.find((m) => m.type.name === "raw");
  for (let i = 0; i < kids.length; i++) {
    const raw = rawOf(kids[i]);
    const { name, alt, width } = kids[i].attrs as Record<string, string | number | null>;
    if (kids[i].type.name === "hard_break") out.push(["\n", ""]);
    else if (kids[i].type.name === "picture") {
      const words = width ? `${alt}|${width}` : String(alt);
      const part = partOf("image", [`pictures/${name}`, null, words]);
      out.push(...chars(`![${words}](pictures/${name})`, marked(names(i), part)));
    } else if (!raw) out.push(...chars(kids[i].text!.replace(/\n/g, " "), names(i)));
    else {
      // What it shows, and what that is in the file: a wrapped line is a space here. (A line break typed
      // into it is one more edit to it.)
      let words = "";
      let file = "";
      const marks = names(i);
      // (Half of one with formatting the other half hasn't is no piece of Markdown any more.)
      const alike = (k: number) => rawOf(kids[k])?.eq(raw) && names(k).join() === marks.join();
      const cut = [i - 1, i + 1].some((k) => rawOf(kids[k])?.eq(raw) && !alike(k));
      for (let k = i; alike(k); k++) {
        const src = kids[k].marks.find((m) => m.type.name === "src");
        words += kids[k].text ?? "\n";
        file += (src?.attrs.md as string | undefined)?.replace(/\n/g, " ") ?? kids[k].text ?? "\n";
        i = k;
      }
      const text = `x${file}x`;
      const kin = readerTree([text, ...definitions].join("\n\n")).children![0].children ?? [];
      const read = (more: string[]) => readInline(kin, text, more).slice(1, -1);
      // Code and links that run over a line end are shown as they are written too. Read as anything else,
      // it has been edited, and is only the words it says, or those with an image, a footnote mark or a
      // reference still among them.
      const as = { html: /^(?:html|code)$/, ref: /^(?:ref:|link |own:)/ }[raw.attrs.kind as string];
      const bare = read([]);
      const every = (what: RegExp) => bare.length > 0 && bare.every(([, m]) => what.test(m));
      const among =
        raw.attrs.kind !== "html" &&
        every(/^(?:$|image:|note:|ref:)/) &&
        bare.map(([ch]) => ch).join("") === words.replace(/\n/g, " ");
      // (A line break in one of those is only a line end in the file. Among the words it is a break.)
      const said = [...words];
      if (cut || !(among || (as && every(as)))) out.push(...chars(words, marks));
      else out.push(...read(marks).map(([ch, m], k): Char => [bare[k][1] ? ch : said[k], m]));
    }
  }
  return out;
}

/** The text a block of Markdown shown as text stands for in the file, and what is above it there as far as
 *  that decides how it is read. `before` is what comes before it on the page, null inside another block. */
export type RawText = (
  raw: PMNode,
  before: readonly PMNode[] | null,
) => { above: string; text: string };

function pageBlocks(
  nodes: readonly PMNode[],
  definitions: string[],
  rawText: RawText,
  top = false,
): Seen[] {
  return nodes.flatMap((n, i): Seen[] => {
    const words = () => pageInline(n, definitions);
    const side = n.attrs.align ? [`to the ${n.attrs.align as string}`] : [];
    switch (n.type.name) {
      case "paragraph":
        return paragraph(words()).map(([what, ...rest]) => [what, ...side, ...rest]);
      case "heading":
        return [["h", ...side, n.attrs.level as number, ...line(words())]];
      case "horizontal_rule":
        return [["rule"]];
      case "blockquote":
        return [["quote", ...pageBlocks(n.children, definitions, rawText)]];
      case "code_block":
        return [["code", (n.attrs.info as string).replace(/\s+/g, " ").trim(), n.textContent]];
      case "raw_block": {
        const { above, text } = rawText(n, top ? nodes.slice(0, i) : null);
        return readerSees(above + text, definitions, above.length);
      }
      case "list": {
        const items = n.children.map((li): Seen => {
          const kids = pageBlocks(li.children, definitions, rawText);
          const checked = li.attrs.checked as boolean | null;
          // A box with no words yet is `[ ]`, which the reader shows as that.
          const first = li.firstChild!;
          const empty = first.type.name === "paragraph" && !line(pageInline(first, [])).length;
          if (checked == null || !empty) return ["item", checked, ...kids];
          return ["item", null, ["p", "[", checked ? "x" : " ", "]"], ...kids];
        });
        const ordered = n.attrs.ordered as boolean;
        return [["list", ordered, ordered ? (n.attrs.start as number) : 0, ...items]];
      }
      case "table": {
        const row = (r: PMNode): Seen =>
          r.children.map((cell) => line(pageInline(cell, definitions)));
        const aligns = n.firstChild!.children.map(
          (_, c) => (n.attrs.aligns as string[])[c] ?? "none",
        );
        return [["table", aligns, ...n.children.map(row)]];
      }
      default:
        throw new Error(`The judge doesn't know a ${n.type.name}`);
    }
  });
}

/** What the page shows, in the same words as `readerSees`. */
export const pageSees = (doc: PMNode, definitions: string[], rawText: RawText): Seen[] =>
  pageBlocks(doc.children, definitions, rawText, true);
