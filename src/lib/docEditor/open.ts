// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a document opens in the editor or in the plain Markdown box, and with what.

import type { Node as PMNode } from "prosemirror-model";

import { misreadBlocks } from "./check";
import { isHeavy } from "./inline";
import { hasHeavyParagraph, hasLongTables, parseMarkdown, type Parsed } from "./parse";
import { isCode, docSchema as S } from "./schema";
import { serializeMarkdown, writeMarkdown } from "./serialize";

/** The most text a document can be saved with: `ingest::edit::MAX_TEXT_BYTES`. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** Longer than this opens in the plain box: laying out every paragraph of it as a page is slow. */
export const RICH_TEXT_BYTES = 300 * 1024;

export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** The blocks the editor would write back as something else if they were edited. They are shown as
 *  their own Markdown instead. */
function misread({ doc, source }: Parsed): Set<number> {
  const wrong = (page: PMNode) => {
    const afresh = new Map(page.children.map((_, i) => [i, "text"] as const));
    const { text, pieces } = writeMarkdown(page, source, afresh);
    return misreadBlocks(text, pieces, source.definitions);
  };
  // One that is misread can look as if it were its neighbour, so each is looked at on its own too.
  const alone = (i: number) => wrong(S.nodes.doc.create(null, doc.child(i))).size > 0;
  return new Set([...wrong(doc)].filter(alone));
}

/** Why the page would be too slow with this text, when it would be: for the line that says so. */
export function tooLongFor(text: string): "text" | "tables" | "paragraph" | null {
  if (byteLength(text) > RICH_TEXT_BYTES) return "text";
  if (hasLongTables(text)) return "tables";
  return hasHeavyParagraph(text) ? "paragraph" : null;
}

/** Whether a paragraph has grown past what `tooLongFor` lets a page open with. */
export function hasHeavyBlock(doc: PMNode): boolean {
  let heavy = false;
  doc.descendants((n) => {
    if (n.isTextblock && !isCode(n) && isHeavy(n)) heavy = true;
    return !heavy && !n.isTextblock;
  });
  return heavy;
}

/** The text as the editor's document, or null when only the plain box can hold it: it is very long, or
 *  it would not come back exactly as it is. */
export function openRich(text: string): Parsed | null {
  if (tooLongFor(text)) return null;
  try {
    let parsed = parseMarkdown(text);
    const wrong = misread(parsed);
    if (wrong.size) parsed = parseMarkdown(text, (i) => wrong.has(i));
    // The document a load ends with has to give the text back; a copy of it, so the shortcut for "it is
    // the very same document" isn't what answers.
    const copy = S.nodes.doc.create(null, parsed.doc.content);
    return serializeMarkdown(copy, parsed.source) === text ? parsed : null;
  } catch {
    // Not a parser this code can trust with somebody's words.
    return null;
  }
}
