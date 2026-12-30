// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The formatting Markdown has no marks of its own for, written as the few HTML tags other Markdown apps
// read too: `<u>`, `<mark>`, `<sub>`, `<sup>`, a colour (`<span style="color:#c5221f">`), and a paragraph
// or heading set to one side (`<div align="center">`). The document editor writes them and the reader
// draws them.
//
// No HTML is parsed here (INVARIANTS.md I-23). The Markdown parser hands each tag over as a piece of text;
// one that is, letter for letter, on the list below is paired up with its end and becomes a node of its
// own, and everything else stays the text it was, which the renderer drops. What comes out goes through the
// sanitizer like the rest (markdown.tsx), and carries a colour as `data-colour`, never as a style.

import { hexColour } from "./textColour";

/** The parts of an mdast node this reads and writes. */
interface Node {
  type: string;
  value?: string;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hName: string; hProperties?: Record<string, string> };
  tag?: string;
  colour?: string | null;
  align?: unknown;
  open?: string;
  close?: string;
  /** How many of these there are inside each other. */
  deep?: number;
}

export type TextTagName = "u" | "mark" | "sub" | "sup" | "span";
export interface TextTag {
  tag: TextTagName;
  /** `#rrggbb`: the words' own for a `span`, what is behind them for a `mark` (null: the usual yellow). */
  colour: string | null;
}

const PLAIN = /^<(u|mark|sub|sup)>$/i;
const COLOURED =
  /^<(mark|span) style="(background|background-color|color): ?(#[0-9a-f]{3,6});?">$/i;
const CLOSE = /^<\/(u|mark|sub|sup|span)>$/i;

/** What an opening tag says, or null for one that isn't on the list. */
export function textTag(html: string): TextTag | null {
  const plain = PLAIN.exec(html);
  if (plain) return { tag: plain[1].toLowerCase() as TextTagName, colour: null };
  const m = COLOURED.exec(html);
  const colour = m && hexColour(m[3]);
  if (!colour) return null;
  const tag = m[1].toLowerCase() as TextTagName;
  return (tag === "span") === (m[2].toLowerCase() === "color") ? { tag, colour } : null;
}

/** The two ends of a piece of text with that formatting. */
export function tagsFor({ tag, colour }: TextTag): readonly [string, string] {
  if (tag === "span") return [`<span style="color:${colour}">`, "</span>"];
  if (tag === "mark" && colour) return [`<mark style="background-color:${colour}">`, "</mark>"];
  return [`<${tag}>`, `</${tag}>`];
}

/** More inside each other than anyone writes; a file made to bring the page down has thousands. */
const DEEPEST = 12;

/** `kids` with each pair of tags, and what is between them, as one node. */
function paired(kids: Node[]): Node[] {
  if (!kids.some((k) => k.type === "html")) return kids;
  const out: Node[] = [];
  let open: (TextTag & { at: number })[] = [];
  const waiting: Record<string, number> = {};
  for (const kid of kids) {
    out.push(kid);
    if (kid.type !== "html" || !kid.value) continue;
    const starts = textTag(kid.value);
    if (starts) {
      open.push({ ...starts, at: out.length - 1 });
      waiting[starts.tag] = (waiting[starts.tag] ?? 0) + 1;
      continue;
    }
    const tag = CLOSE.exec(kid.value)?.[1].toLowerCase();
    if (!tag || !waiting[tag]) continue;
    // One that isn't closed before the one round it is only text.
    let mate = open.pop()!;
    while (mate.tag !== tag) {
      waiting[mate.tag]--;
      mate = open.pop()!;
    }
    waiting[tag]--;
    const inner = out.slice(mate.at + 1, -1);
    const deep = 1 + inner.reduce((most, k) => Math.max(most, k.deep ?? 0), 0);
    if (!inner.length || deep > DEEPEST) {
      open = [];
      for (const name of Object.keys(waiting)) waiting[name] = 0;
      continue;
    }
    const first = out[mate.at];
    out.length = mate.at;
    out.push({
      type: "textTag",
      tag: mate.tag,
      colour: mate.colour,
      open: first.value,
      close: kid.value,
      deep,
      children: inner,
      position: { start: first.position!.start, end: kid.position!.end },
      data: {
        hName: mate.tag,
        hProperties: mate.colour ? { dataColour: mate.colour } : {},
      },
    });
  }
  return out;
}

export type Side = "center" | "right" | "justify";
const SIDE = /^<div align="(center|right|justify)">$/i;
export const sideTags = (side: Side): readonly [string, string] => [
  `<div align="${side}">`,
  "</div>",
];

/** `kids` with each paragraph or heading that stands alone between the two tags of a side as one node. */
function sided(kids: Node[]): Node[] {
  const out: Node[] = [];
  for (let i = 0; i < kids.length; i++) {
    const [open, block, close] = kids.slice(i, i + 3);
    const side = open.type === "html" && close?.value === "</div>" && SIDE.exec(open.value ?? "");
    if (!side || close.type !== "html" || !["paragraph", "heading"].includes(block.type)) {
      out.push(open);
      continue;
    }
    const align = side[1].toLowerCase();
    out.push({
      type: "sidedBlock",
      align,
      children: [block],
      position: { start: open.position!.start, end: close.position!.end },
      data: { hName: "div", hProperties: { align } },
    });
    i += 2;
  }
  return out;
}

const HOLDS_BLOCKS = new Set(["root", "blockquote", "listItem"]);

/** The remark plugin. */
export function remarkTextTags() {
  const walk = (n: Node): void => {
    if (!n.children) return;
    n.children.forEach(walk);
    n.children = HOLDS_BLOCKS.has(n.type) ? sided(n.children) : paired(n.children);
  };
  return (tree: unknown) => walk(tree as Node);
}
