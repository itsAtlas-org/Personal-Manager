// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a Google Doc or a Word file has that a document of PM's can't hold, in words.

import type { DocumentElsewhere, FileHeld, FileHolds } from "../types";
import { say, sayCount } from "../../kit/lib/words";

const WORDS: Record<FileHeld, (n: number) => string> = {
  comments: (n) => sayCount(n, "{n} comment", "{n} comments"),
  maybe_comments: () => say("Comments, if there are any: PM couldn’t ask for them"),
  suggestions: (n) =>
    sayCount(n, "{n} suggested or recorded change", "{n} suggested or recorded changes"),
  pictures: (n) =>
    sayCount(n, "{n} drawing or picture PM can’t take", "{n} drawings and pictures PM can’t take"),
  joined: (n) => sayCount(n, "{n} table with joined cells", "{n} tables with joined cells"),
  nested: (n) => sayCount(n, "{n} table inside a table", "{n} tables inside a table"),
  margins: (n) => sayCount(n, "{n} header or footer", "{n} headers and footers"),
  notes: (n) => sayCount(n, "{n} footnote", "{n} footnotes"),
  formulas: (n) => sayCount(n, "{n} formula", "{n} formulas"),
  fields: (n) =>
    sayCount(n, "{n} field, such as a date or a person", "{n} fields, such as dates or people"),
  boxes: (n) => sayCount(n, "{n} text box or chart", "{n} text boxes and charts"),
  contents: (n) => sayCount(n, "{n} table of contents", "{n} tables of contents"),
  tabs: (n) => sayCount(n, "{n} further tab", "{n} further tabs"),
};

/** One line for each, the ones with somebody's words first. */
export function holdsWords(holds: FileHolds): string[] {
  const held = Object.keys(WORDS) as FileHeld[];
  return held.flatMap((what) => (holds[what] ? [WORDS[what](holds[what])] : []));
}

/** Whether a file of this kind, there, can become a document of PM's own. */
export const canTurn = (at: DocumentElsewhere | undefined): at is DocumentElsewhere =>
  at != null && at.home !== "computer" && (at.kind === "google_doc" || at.kind === "word");
