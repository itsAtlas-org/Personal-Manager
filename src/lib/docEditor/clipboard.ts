// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Copy and paste in the document editor. ProseMirror's own paste hands the clipboard's HTML to the page's
// parser, and nothing in PM may do that (INVARIANTS.md I-23), so the editor takes every paste and drop over
// and asks this file what it means: formatting is read by pastedHtml.ts, Markdown as Markdown, and what was
// copied here goes back in exactly as it was. The view's half is docEditor/RichDocEditor.tsx.

import { DOMSerializer, Fragment, type Node as PMNode, Slice } from "prosemirror-model";
import { EditorState } from "prosemirror-state";

import { HIGHLIGHT } from "../textColour";
import { writeChecked } from "./check";
import { canOpenLink } from "./links";
import { withoutFile } from "./connectedPage";
import { hasLongTables, parseMarkdown } from "./parse";
import { oneLine, pastedBlocks } from "./pastedHtml";
import { isPicture } from "./picture";
import { onlySayable } from "./sayable";
import { docSchema as S } from "./schema";
import { serializeMarkdown } from "./serialize";

/** The one text block a slice lies inside, or null when it covers more than that. */
function oneBlock(slice: Slice): PMNode | null {
  let node = slice.content.childCount === 1 ? slice.content.child(0) : null;
  while (node && !node.isTextblock) node = node.childCount === 1 ? node.child(0) : null;
  return node;
}

/** What a copy says to other apps: a few words as they read, anything longer as Markdown, so its lists
 *  and tables arrive as something. */
export function copiedText(slice: Slice): string {
  const words = slice.content.textBetween(0, slice.content.size, "\n\n", (leaf) =>
    isPicture(leaf) ? leaf.textContent : "\n",
  );
  if (oneBlock(slice) && slice.openStart > 0) return words;
  try {
    const content = withoutFile(slice.content);
    return serializeMarkdown(S.nodes.doc.createChecked(null, content), null);
  } catch {
    // Part of a table or a list, which isn't a document on its own.
    return words;
  }
}

/** The formatted half of a copy, for apps that read it. A link is a real one there, which it never is
 *  in the editor. */
export const copySerializer = new DOMSerializer(DOMSerializer.nodesFromSchema(S), {
  ...DOMSerializer.marksFromSchema(S),
  link: (m) =>
    canOpenLink(m.attrs.href as string)
      ? ["a", { href: m.attrs.href as string }, 0]
      : (["span", 0] as const),
  // The colours themselves: other apps know nothing of the page's own classes.
  colour: (m) => {
    const dom = document.createElement("span");
    dom.style.color = m.attrs.colour as string;
    return { dom, contentDOM: dom };
  },
  highlight: (m) => {
    const dom = document.createElement("span");
    dom.style.backgroundColor = (m.attrs.colour as string | null) ?? HIGHLIGHT;
    return { dom, contentDOM: dom };
  },
});

let last: { text: string; slice: Slice; from: unknown } | null = null;

/** Called as a copy or a cut happens. `from` is the document it is from. */
export function rememberCopy(slice: Slice, from: unknown = null): void {
  last = { text: copiedText(slice), slice, from };
}

const paragraph = (words: string): PMNode =>
  S.nodes.paragraph.create(null, words ? S.text(words) : null);

/** Text put in as it is, a paragraph for each line. */
function literal(text: string, blanks = false): Slice {
  const lines = text
    .split("\n")
    .filter((line, i, all) => blanks || line !== "" || all.length === 1 || i === 0);
  return new Slice(Fragment.from(lines.map(paragraph)), 1, 1);
}

/** Everything in one line, for a table's cell. */
const inOneLine = (blocks: Fragment): Slice => new Slice(Fragment.from(oneLine(blocks)), 0, 0);

/** The two halves of a paste. A code editor says that its copy is text, and colours it all the same. */
export function pasted(from: DataTransfer | null): { text: string; html: string } {
  const html = from?.types.includes("vscode-editor-data") ? "" : from?.getData("text/html");
  return { text: from?.getData("text/plain") ?? "", html: html ?? "" };
}

export interface PasteInto {
  /** Asked for as plain text (Ctrl or Cmd, Shift and V): no Markdown in it is read. */
  plain: boolean;
  /** The cursor is in a table's cell, which holds one line. */
  cell: boolean;
  /** The cursor is among other words, where one pasted line stays part of the sentence. */
  among: boolean;
  /** The document it goes into. What only the file it came from knows stays behind in another one. */
  to?: unknown;
  /** What the clipboard has beside the words. */
  html?: string;
  /** The page is words, not Markdown (a person's notes): each line stays one, the blank ones too. */
  lines?: boolean;
}

/** A person's notes hold no pictures: what a document has of them stays there. */
function withoutPictures(content: Fragment): Fragment {
  const kept: PMNode[] = [];
  content.forEach((n) => {
    if (!isPicture(n)) kept.push(n.isLeaf ? n : n.copy(withoutPictures(n.content)));
  });
  return Fragment.from(kept);
}

/** What a paste puts in the document. */
export function pastedSlice(raw: string, into: PasteInto): Slice {
  // Neither a byte-order mark nor a null can be seen, and Markdown drops the one and replaces the other.
  const text = raw.replace(/\r\n?/g, "\n").replace(/[\0\ufeff]/g, "");
  if (!into.plain && last && last.text === text) {
    // Words selected from the middle of one cell to the middle of another are not cells to put in:
    // prosemirror-tables can't make a rectangle of them, and throws.
    const { openStart, openEnd } = last.slice;
    const own = last.from === (into.to ?? null);
    const kept = own ? last.slice.content : withoutFile(last.slice.content);
    const content = into.lines ? withoutPictures(kept) : kept;
    const slice = own && !into.lines ? last.slice : new Slice(content, openStart, openEnd);
    const cells = content.firstChild?.type === S.nodes.table && openStart < 2 && openEnd < 2;
    return into.cell && !cells ? inOneLine(content) : slice;
  }
  const formatted = into.plain ? null : pastedBlocks(into.html ?? "");
  if (formatted) return into.cell ? cellSlice(formatted) : asSlice(formatted, text);
  // A table longer than a page takes would freeze it, so its lines come in as they are.
  if (into.plain || into.lines || hasLongTables(text)) {
    const slice = literal(text, into.lines);
    return into.cell ? inOneLine(slice.content) : slice;
  }
  let blocks: Fragment;
  try {
    blocks = parseMarkdown(text.trim()).doc.content;
  } catch {
    return literal(text);
  }
  const only = blocks.childCount === 1 ? blocks.child(0) : null;
  if (into.cell) return cellSlice(blocks);
  if (!text.includes("\n")) {
    // One line: its spaces at either end are kept, and "- " or "# " in a sentence is only that.
    if (only?.type === S.nodes.paragraph) return asSlice(blocks, text);
    if (into.among) return literal(text);
  }
  return asSlice(blocks);
}

const cellSlice = (blocks: Fragment): Slice =>
  blocks.childCount === 1 && blocks.child(0).type === S.nodes.table
    ? new Slice(blocks, 0, 0)
    : inOneLine(blocks);

/** Blocks that go on in the paragraph they are put in. A single one that `text` is the words of keeps the
 *  spaces at either end of them. */
function asSlice(blocks: Fragment, text = ""): Slice {
  const only = blocks.childCount === 1 ? blocks.child(0) : null;
  if (only?.type === S.nodes.paragraph && !only.attrs.align && !text.includes("\n")) {
    const lead = /^\s*/.exec(text)![0];
    const tail = text.trim() ? /\s*$/.exec(text)![0] : "";
    const inline = [
      ...(lead ? [S.text(lead)] : []),
      ...only.children,
      ...(tail ? [S.text(tail)] : []),
    ];
    return new Slice(Fragment.from(S.nodes.paragraph.create(null, inline)), 1, 1);
  }
  const open = (n: PMNode | null) => (n?.type === S.nodes.paragraph ? 1 : 0);
  return new Slice(blocks, open(blocks.firstChild), open(blocks.lastChild));
}

/** The same for the Markdown view: the formatting as Markdown, or null for a paste that is only words. */
export function pastedMarkdown(html: string): string | null {
  const blocks = pastedBlocks(html);
  if (!blocks) return null;
  const { source } = parseMarkdown("");
  const empty = EditorState.create({ doc: source.root.node, plugins: [onlySayable] });
  const { doc } = empty.apply(empty.tr.replaceWith(0, empty.doc.content.size, blocks));
  const { text, misread } = writeChecked(doc, source);
  return misread ? null : text;
}
