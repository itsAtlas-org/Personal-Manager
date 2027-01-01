// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Quotes out of a table of a document: which column has them is the person's to say, and guessed here.

import type { DocumentTable } from "../../../../src/kit/lib/documentTables";
import { lineOf, problemOf, split, tidy, type Pasted } from "./read";

/** No column has the author: a quote may name one itself, after a dash. */
export const NO_COLUMN = -1;

export interface Columns {
  quote: number;
  author: number;
}

/** What such a column is called in the languages PM speaks, and a few more. */
const QUOTE =
  /quote|quotation|saying|zitat|spruch|cita|citation|उद्धरण|कथन|सुविचार|名言|语录|引用|引文|句子/i;
const AUTHOR =
  /author|writer|speaker|said by|\bby\b|\bwho\b|person|autor|verfasser|\bvon\b|\bwer\b|auteur|लेखक|वक्ता|किसने|作者|出处|谁/i;

/** The columns that most likely have the quote and its author: by name, and the quote else where the most is written. */
export function guessColumns({ columns, rows }: DocumentTable): Columns {
  const written = columns.map((_, n) => rows.reduce((sum, row) => sum + row[n].length, 0));
  const named = columns.findIndex((name, n) => QUOTE.test(name) && written[n] > 0);
  const quote = named >= 0 ? named : written.indexOf(Math.max(...written));
  const author = columns.findIndex((name, n) => n !== quote && AUTHOR.test(name));
  return { quote, author };
}

/** The quotes in those columns. What doesn't fit comes back as lines for the box. */
export function quotesIn({ rows }: DocumentTable, { quote, author }: Columns): Pasted {
  const quotes: Pasted["quotes"] = [];
  const left: string[] = [];
  for (const row of rows) {
    const text = tidy(row[quote] ?? "");
    if (text === "") continue;
    const by = tidy(row[author] ?? "");
    const one = by === "" ? split(text) : { text, author: by };
    if (problemOf(one) === null) quotes.push(one);
    else left.push(lineOf(one));
  }
  return { quotes, left };
}
