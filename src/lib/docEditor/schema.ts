// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The document editor's model (#1135): what a GitHub-flavoured Markdown document is while it is being
// edited. Forked from the Pinboard's note schema (mods/atlas.pinboard, richNote.ts), whose dialect is
// the board's own shorthand; this one holds real paragraphs, lists nested by the marker's width, and
// items that can hold more than a line.
//
// Two things here exist only to give text back as it was written. The `src` mark is a piece of text
// whose Markdown is not itself: an escape (`\*`), an entity (`&copy;`), a line that was wrapped in the
// file. The `raw` mark and the `raw_block` node are Markdown the editor shows as its own text instead of
// drawing it (images, HTML, footnotes, reference links): what you see is what the file says.

import {
  Schema,
  type DOMOutputSpec,
  type Mark,
  type Node as PMNode,
  type NodeSpec,
} from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";

import { sideTags, tagsFor, type Side, type TextTagName } from "../markdownTags";
import { highlightVars, textColourVars } from "../textColour";
import { documentLinkName } from "../documentLinks";
import { say } from "../../kit/lib/words";
import { canOpenLink } from "./links";

/** What a block is in the file it came from: a Word file or a Google Doc being edited where it lives
 *  (connected.ts). Null for everything else, and for what was made here. */
const KEY = { key: { default: null } };

/** A paragraph of such a file that starts inside a table's cell, which holds one line of the page: what
 *  the paragraph is there. */
export interface CellParagraph {
  key: string | null;
  s?: string;
  a?: Side;
  li?: ListPlace;
}

/** Its place in a list: the marker it had when it was read, its level, and whether it counts. */
export interface ListPlace {
  m: string;
  l: number;
  o: boolean;
}

const marker = (place: ListPlace | undefined | null): Record<string, string> =>
  place?.m ? { "data-marker": place.m } : {};

const tables = tableNodes({
  tableGroup: "block",
  cellContent: "inline*",
  cellAttributes: {
    ...KEY,
    para: {
      default: null,
      setDOMAttr: (value, attrs) => {
        const para = value as CellParagraph | null;
        if (para?.a) attrs.align = para.a;
        if (para?.li?.m) attrs["data-marker"] = para.li.m;
      },
    },
    // What a cell of a connected file is filled with. Only shown.
    behind: { default: null },
  },
});

/** A cell as the table's own spec draws it, with its colour put on where it has one. */
function cellDom(n: PMNode, spec: NodeSpec, make: () => HTMLElement): DOMOutputSpec {
  const drawn = spec.toDOM!(n) as readonly [string, Record<string, string | null>, 0];
  if (!n.attrs.behind) return drawn;
  const dom = make();
  for (const [name, value] of Object.entries(drawn[1])) {
    if (value != null) dom.setAttribute(name, value);
  }
  return coloured(dom, "pm-highlight", highlightVars(n.attrs.behind as string));
}

/** Which kind of Markdown a `raw` run is. A typed image or footnote mark is left to be one. */
export type RawKind = "image" | "html" | "ref" | "note";

/** How a link was written: `[text](address)`, `<address>`, or the bare address in the text. */
export type LinkKind = "inline" | "angle" | "literal";

/** The side a paragraph or a heading is set to. Null is the left, where text starts. */
const ALIGN = { align: { default: null } };
const side = (n: PMNode) => (n.attrs.align ? { align: n.attrs.align as Side } : {});

/** An element with these variables on it. Set one by one: a `style` in the markup is what PM's content
 *  security policy refuses. */
function coloured(dom: HTMLElement, className: string, vars: Record<string, string>) {
  dom.className = className;
  for (const [name, value] of Object.entries(vars)) dom.style.setProperty(name, value);
  return { dom, contentDOM: dom };
}

/** How a block or a stretch of a connected file looks beyond what the editor can change. Only shown:
 *  saving leaves it as it is in the file. Sizes are times the text around, lengths in points. */
export interface Facts {
  size?: number;
  font?: "mono" | "serif";
  smallCaps?: boolean;
  bold?: boolean;
  italic?: boolean;
  colour?: string;
  behind?: string;
  indent?: number;
  first?: number;
  before?: number;
  after?: number;
}

function withFacts(dom: HTMLElement, facts: Facts | null, contentDOM = dom) {
  const { style } = dom;
  const em = (points: number) => `${Math.round((points / 11) * 1000) / 1000}em`;
  if (facts?.size) style.fontSize = `${facts.size}em`;
  if (facts?.font) dom.classList.add(`pm-view-${facts.font}`);
  if (facts?.smallCaps) dom.classList.add("pm-view-small-caps");
  if (facts?.bold != null) style.fontWeight = facts.bold ? "bold" : "normal";
  if (facts?.italic != null) style.fontStyle = facts.italic ? "italic" : "normal";
  const vars = {
    ...(facts?.colour && textColourVars(facts.colour)),
    ...(facts?.behind && highlightVars(facts.behind)),
  };
  if (facts?.colour) dom.classList.add("pm-text-colour");
  if (facts?.behind) dom.classList.add("pm-highlight");
  for (const [name, value] of Object.entries(vars)) style.setProperty(name, value);
  if (facts?.indent) style.marginLeft = em(facts.indent);
  if (facts?.first) style.textIndent = em(facts.first);
  if (facts?.before != null) style.marginTop = em(facts.before);
  if (facts?.after != null) style.marginBottom = em(facts.after);
  return { dom, contentDOM };
}

/** Each by its own name, which is what the linter can check. */
function headingElement(level: number): HTMLElement {
  if (level === 1) return document.createElement("h1");
  if (level === 2) return document.createElement("h2");
  if (level === 3) return document.createElement("h3");
  if (level === 4) return document.createElement("h4");
  return level === 5 ? document.createElement("h5") : document.createElement("h6");
}

/** `open` and `close` are the tags as the file has them; null for formatting put on here. */
const TAGGED = { open: { default: null }, close: { default: null }, depth: { default: 9 } };

export const docSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      // `look` is a style of the file's that Markdown has no block for: title, subtitle, caption, code,
      // or quote for one in a list.
      attrs: { ...ALIGN, ...KEY, look: { default: null }, facts: { default: null } },
      parseDOM: [{ tag: "p" }],
      toDOM: (n) => {
        if (!n.attrs.facts && !n.attrs.look) return ["p", side(n), 0];
        const dom = document.createElement("p");
        if (n.attrs.align) dom.setAttribute("align", n.attrs.align as string);
        if (n.attrs.look) dom.classList.add(`pm-doc-is-${n.attrs.look as string}`);
        return withFacts(dom, n.attrs.facts as Facts | null);
      },
    },
    heading: {
      group: "block",
      content: "inline*",
      defining: true,
      // `under` is the line of an underlined heading (`Title\n---`), null for the `#` kind; `close` the
      // closing `##` some people write; `gap` the space after the opening ones.
      attrs: {
        level: { default: 1 },
        under: { default: null },
        gap: { default: " " },
        close: { default: "" },
        ...ALIGN,
        ...KEY,
        // A heading that is numbered in the file. Its number is the file's, and only shown.
        li: { default: null },
        facts: { default: null },
      },
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
      toDOM: (n) => {
        const { level, li, facts } = n.attrs as { level: number; li: ListPlace; facts: Facts };
        if (!facts) return [`h${level}`, { ...side(n), ...marker(li) }, 0];
        const dom = headingElement(level);
        for (const [name, value] of Object.entries({ ...side(n), ...marker(li) })) {
          dom.setAttribute(name, value);
        }
        return withFacts(dom, facts);
      },
    },
    blockquote: {
      group: "block",
      content: "block+",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => ["blockquote", 0],
    },
    code_block: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      // `fence` is null for the kind written with four spaces in front.
      attrs: { fence: { default: "```" }, info: { default: "" } },
      parseDOM: [{ tag: "pre", preserveWhitespace: "full" }],
      toDOM: (n) => ["pre", { "data-info": n.attrs.info as string }, ["code", 0]],
    },
    raw_block: {
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      defining: true,
      toDOM: () => ["pre", { class: "pm-doc-raw-block" }, ["code", 0]],
    },
    horizontal_rule: {
      group: "block",
      attrs: { raw: { default: "---" }, ...KEY },
      parseDOM: [{ tag: "hr" }],
      toDOM: () => ["hr"],
    },
    list: {
      group: "block",
      content: "list_item+",
      // `delim` is the bullet itself, or what follows a number. `tight` is whether a new item goes
      // straight under the last one or after a blank line.
      attrs: {
        ordered: { default: false },
        start: { default: 1 },
        delim: { default: "-" },
        tight: { default: true },
        // How a connected file counts: `a`, `A`, `i` or `I`. Only shown.
        count: { default: null },
      },
      parseDOM: [
        { tag: "ul", attrs: { ordered: false, delim: "-" } },
        {
          tag: "ol",
          getAttrs: (el) => {
            const start = Number(el.getAttribute("start") ?? 1);
            return {
              ordered: true,
              delim: ".",
              start: Number.isInteger(start) && start >= 0 && start < 1e9 ? start : 1,
            };
          },
        },
      ],
      toDOM: (n) =>
        n.attrs.ordered
          ? [
              "ol",
              {
                class: "pm-doc-list",
                start: String(n.attrs.start),
                ...(n.attrs.count && { type: n.attrs.count as string }),
              },
              0,
            ]
          : ["ul", { class: "pm-doc-list" }, 0],
    },
    list_item: {
      content: "block+",
      defining: true,
      // null: an ordinary item. true or false: one with a checkbox.
      attrs: { checked: { default: null } },
      parseDOM: [{ tag: "li" }],
      toDOM: () => ["li", 0],
    },
    // `fixed`: some of its cells are joined, so its rows and columns stay as they are.
    table: {
      ...tables.table,
      attrs: { aligns: { default: [] }, ...KEY, fixed: { default: false } },
    },
    table_row: { ...tables.table_row, attrs: KEY },
    table_cell: {
      ...tables.table_cell,
      toDOM: (n) => cellDom(n, tables.table_cell, () => document.createElement("td")),
    },
    table_header: {
      ...tables.table_header,
      toDOM: (n) => cellDom(n, tables.table_header, () => document.createElement("th")),
    },
    text: { group: "inline" },
    hard_break: {
      group: "inline",
      inline: true,
      selectable: false,
      // What the file has at the end of the line: two spaces or more, or a backslash.
      // `para` is only in a cell of a connected file: the paragraph that starts after it.
      attrs: { src: { default: "\\" }, para: { default: null } },
      parseDOM: [{ tag: "br" }],
      toDOM: (n) => {
        const mark = marker((n.attrs.para as CellParagraph | null)?.li);
        return mark["data-marker"]
          ? ["span", { class: "pm-doc-new-item", ...mark }, ["br"]]
          : ["br"];
      },
    },
    // A picture of PM's own (picture.ts). The view draws it, and fetches it from the vault.
    picture: {
      group: "inline",
      inline: true,
      draggable: true,
      attrs: { name: {}, alt: { default: "" }, width: { default: null } },
      leafText: (n) => (n.attrs.alt as string) || say("Picture"),
      toDOM: (n) => [
        "span",
        { class: "pm-doc-picture", "data-picture": n.attrs.name as string },
        (n.attrs.alt as string) || say("Picture"),
      ],
    },
    // Something in a connected file that PM keeps and can't edit: a picture, a note's number, a table in a
    // table. It can be deleted, and moved where the file allows it.
    kept: {
      group: "inline",
      inline: true,
      // `block` is the whole thing for one that stands on its own in a cell.
      attrs: {
        ...KEY,
        what: { default: "field" },
        text: { default: "" },
        src: { default: null },
        width: { default: null },
        block: { default: null },
      },
      toDOM: (n) => {
        const { what, text, src, width } = n.attrs as Record<string, string | null>;
        const className = `pm-doc-kept pm-doc-kept-${what}`;
        if (!src) return ["span", { class: className }, text ?? ""];
        const dom = document.createElement("img");
        dom.className = className;
        dom.src = src;
        dom.alt = text ?? "";
        if (width) dom.style.width = `${Number(width) / 11}em`;
        return dom;
      },
    },
    /** The same for whole blocks: a table of contents, the name of a tab. */
    kept_block: {
      group: "block",
      atom: true,
      attrs: { ...KEY, what: { default: "" }, lines: { default: [] } },
      toDOM: (n) => [
        "div",
        { class: `pm-doc-kept-block pm-doc-kept-${n.attrs.what as string}` },
        ...(n.attrs.lines as string[]).map((line) => ["p", line] as const),
      ],
    },
  },
  marks: {
    // In front of the rest, so it is round them: what is on it takes its ink from it. `colour` is
    // `#rrggbb`, null for the usual yellow.
    highlight: {
      attrs: { colour: { default: null }, ...TAGGED },
      toDOM: (m) =>
        coloured(
          document.createElement("mark"),
          "pm-highlight",
          highlightVars(m.attrs.colour as string | null),
        ),
    },
    link: {
      // `tail` is everything after the text as it was written, `](address "title")`; null for a link
      // made here.
      attrs: {
        href: {},
        title: { default: null },
        kind: { default: "inline" },
        tail: { default: null },
        depth: { default: 9 },
      },
      inclusive: false,
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs: (el) => {
            const href = el.getAttribute("href") ?? "";
            return canOpenLink(href) ? { href } : false;
          },
        },
      ],
      // Never a real link: a click in the editor must not navigate. The editor opens web addresses
      // itself, on Ctrl or Cmd and a click; one PM would not open is drawn as plain text.
      toDOM: (m) =>
        canOpenLink(m.attrs.href as string) || documentLinkName(m.attrs.href as string) !== null
          ? ["span", { class: "pm-doc-link", "data-href": m.attrs.href, title: m.attrs.href }, 0]
          : ["span", { title: m.attrs.href }, 0],
    },
    colour: {
      attrs: { colour: {}, ...TAGGED },
      toDOM: (m) =>
        coloured(
          document.createElement("span"),
          "pm-text-colour",
          textColourVars(m.attrs.colour as string),
        ),
    },
    underline: {
      attrs: TAGGED,
      parseDOM: [{ tag: "u" }],
      toDOM: () => ["u", 0],
    },
    sub: {
      attrs: TAGGED,
      excludes: "sub sup",
      parseDOM: [{ tag: "sub" }],
      toDOM: () => ["sub", 0],
    },
    sup: {
      attrs: TAGGED,
      excludes: "sub sup",
      parseDOM: [{ tag: "sup" }],
      toDOM: () => ["sup", 0],
    },
    // `depth` is how deep the mark sat when it was read, so `**[a](b)**` isn't turned inside out.
    strong: {
      attrs: { delim: { default: "**" }, depth: { default: 9 } },
      parseDOM: [{ tag: "strong" }, { tag: "b" }],
      toDOM: () => ["strong", 0],
    },
    em: {
      attrs: { delim: { default: "*" }, depth: { default: 9 } },
      parseDOM: [{ tag: "em" }, { tag: "i" }],
      toDOM: () => ["em", 0],
    },
    strike: {
      attrs: { delim: { default: "~~" }, depth: { default: 9 } },
      parseDOM: [{ tag: "s" }, { tag: "del" }],
      toDOM: () => ["s", 0],
    },
    code: {
      attrs: { ticks: { default: "`" }, pad: { default: "" } },
      parseDOM: [{ tag: "code" }],
      toDOM: () => ["code", 0],
    },
    raw: {
      // `n` counts the pieces of one text as it was read, so that two that stand side by side, or come to,
      // each stay a piece.
      attrs: { kind: { default: "html" }, n: { default: 0 } },
      inclusive: false,
      toDOM: () => ["span", { class: "pm-doc-raw" }, 0],
    },
    look: {
      // How a stretch of a connected file looks beyond what the editor can change.
      attrs: { facts: { default: null } },
      toDOM: (m) => withFacts(document.createElement("span"), m.attrs.facts as Facts),
    },
    src: {
      // `text` is what the mark covered when it was read: once that is edited the mark says nothing.
      attrs: { md: {}, text: {} },
      inclusive: false,
      toDOM: () => ["span", 0],
    },
  },
});

/** Whether a node's text is Markdown source, or code: no formatting, and Enter is a new line. */
export const isCode = (n: PMNode): boolean => !!n.type.spec.code;

/** The marks Markdown has no signs for, which are written as tags (markdownTags.ts). */
const TAG_OF: Record<string, TextTagName> = {
  highlight: "mark",
  colour: "span",
  underline: "u",
  sub: "sub",
  sup: "sup",
};
export const MARK_OF = Object.fromEntries(
  Object.entries(TAG_OF).map(([mark, tag]) => [tag, docSchema.marks[mark]]),
) as Record<TextTagName, (typeof docSchema.marks)[string]>;

export const isTagged = (m: Mark): boolean => m.type.name in TAG_OF;

/** The two tags round words with this mark, as the file has them or as PM writes them. */
export function tagsOf(m: Mark): readonly [string, string] {
  const { open, close, colour = null } = m.attrs as Record<string, string | null>;
  const [first, last] = tagsFor({ tag: TAG_OF[m.type.name], colour });
  return [open ?? first, close ?? last];
}

/** What makes two of them the same formatting. */
export const markName = (m: Mark): string =>
  m.attrs.colour === undefined ? m.type.name : `${m.type.name}:${m.attrs.colour ?? "usual"}`;

/** A paragraph or heading's text between the tags of its side, if it has one. */
export function onSide(block: PMNode, prefix: string, text: string): string {
  const align = block.attrs.align as Side | null;
  if (!align || !text) return text;
  const [open, close] = sideTags(align);
  const blank = `\n${prefix.trimEnd()}\n${prefix}`;
  return open + blank + text + blank + close;
}
