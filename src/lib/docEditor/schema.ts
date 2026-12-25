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

import { Schema, type Node as PMNode } from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";

import { canOpenLink } from "./links";

const tables = tableNodes({ tableGroup: "block", cellContent: "inline*", cellAttributes: {} });

/** Which kind of Markdown a `raw` run is. A typed image or footnote mark is left to be one. */
export type RawKind = "image" | "html" | "ref" | "note";

/** How a link was written: `[text](address)`, `<address>`, or the bare address in the text. */
export type LinkKind = "inline" | "angle" | "literal";

export const docSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      group: "block",
      content: "inline*",
      parseDOM: [{ tag: "p" }],
      toDOM: () => ["p", 0],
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
      },
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
      toDOM: (n) => [`h${n.attrs.level as number}`, 0],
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
      attrs: { raw: { default: "---" } },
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
          ? ["ol", { class: "pm-doc-list", start: String(n.attrs.start) }, 0]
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
    table: { ...tables.table, attrs: { aligns: { default: [] } } },
    table_row: tables.table_row,
    table_cell: tables.table_cell,
    table_header: tables.table_header,
    text: { group: "inline" },
    hard_break: {
      group: "inline",
      inline: true,
      selectable: false,
      // What the file has at the end of the line: two spaces or more, or a backslash.
      attrs: { src: { default: "\\" } },
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
    },
  },
  marks: {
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
        canOpenLink(m.attrs.href as string)
          ? ["span", { class: "pm-doc-link", "data-href": m.attrs.href, title: m.attrs.href }, 0]
          : ["span", { title: m.attrs.href }, 0],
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
