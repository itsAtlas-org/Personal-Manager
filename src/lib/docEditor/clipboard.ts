// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Copy and paste in the document editor, as text only (INVARIANTS.md I-23). ProseMirror's own paste
// hands the clipboard's HTML to the page's parser, and nothing in PM may do that, so the editor takes
// every paste and drop over and asks this file what the words mean: Markdown is read as Markdown, and
// what was copied here goes back in exactly as it was. The view's half is docEditor/RichDocEditor.tsx.

import { DOMSerializer, Fragment, type Node as PMNode, Slice } from "prosemirror-model";

import { HIGHLIGHT } from "../textColour";
import { canOpenLink } from "./links";
import { withoutFile } from "./connectedPage";
import { hasLongTables, parseMarkdown } from "./parse";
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
  const words = slice.content.textBetween(0, slice.content.size, "\n\n", "\n");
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
function literal(text: string): Slice {
  const lines = text
    .split("\n")
    .filter((line, i, all) => line !== "" || all.length === 1 || i === 0);
  return new Slice(Fragment.from(lines.map(paragraph)), 1, 1);
}

/** Everything in one line, for a table's cell. */
function inOneLine(blocks: Fragment): Slice {
  const out: PMNode[] = [];
  const text = (words: string, marks: PMNode["marks"] = []) => {
    if (words) out.push(S.text(words, marks));
  };
  blocks.descendants((node) => {
    if (!node.isTextblock) return true;
    if (out.length) text(" ");
    node.forEach((child) => {
      if (!child.isText) text(" ");
      else {
        // A line end kept in a `src` mark is not a line end here.
        const marks = child.marks.filter((m) => m.type !== S.marks.src);
        text(child.text!.replace(/\s*\n\s*/g, " "), marks);
      }
    });
    return false;
  });
  return new Slice(Fragment.from(out), 0, 0);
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
}

/** What pasted text puts in the document. */
export function pastedSlice(raw: string, into: PasteInto): Slice {
  // Neither a byte-order mark nor a null can be seen, and Markdown drops the one and replaces the other.
  const text = raw.replace(/\r\n?/g, "\n").replace(/[\0\ufeff]/g, "");
  if (!into.plain && last && last.text === text) {
    // Words selected from the middle of one cell to the middle of another are not cells to put in:
    // prosemirror-tables can't make a rectangle of them, and throws.
    const { openStart, openEnd } = last.slice;
    const slice =
      last.from === (into.to ?? null)
        ? last.slice
        : new Slice(withoutFile(last.slice.content), openStart, openEnd);
    const { content } = slice;
    const cells = content.firstChild?.type === S.nodes.table && openStart < 2 && openEnd < 2;
    return into.cell && !cells ? inOneLine(content) : slice;
  }
  // A table longer than a page takes would freeze it, so its lines come in as they are.
  if (into.plain || hasLongTables(text)) {
    const slice = literal(text);
    return into.cell ? inOneLine(slice.content) : slice;
  }
  let blocks: Fragment;
  try {
    blocks = parseMarkdown(text.trim()).doc.content;
  } catch {
    return literal(text);
  }
  const only = blocks.childCount === 1 ? blocks.child(0) : null;
  if (into.cell) return only?.type === S.nodes.table ? new Slice(blocks, 0, 0) : inOneLine(blocks);
  if (!text.includes("\n")) {
    // One line: its spaces at either end are kept, and "- " or "# " in a sentence is only that.
    if (only?.type === S.nodes.paragraph) {
      const lead = /^\s*/.exec(text)![0];
      const tail = text.trim() ? /\s*$/.exec(text)![0] : "";
      const inline = [
        ...(lead ? [S.text(lead)] : []),
        ...only.children,
        ...(tail ? [S.text(tail)] : []),
      ];
      return new Slice(Fragment.from(S.nodes.paragraph.create(null, inline)), 1, 1);
    }
    if (into.among) return literal(text);
  }
  const open = (n: PMNode | null) => (n?.type === S.nodes.paragraph ? 1 : 0);
  return new Slice(blocks, open(blocks.firstChild), open(blocks.lastChild));
}
