// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Copy as table": people as the two clipboard forms, an HTML table (Excel, Sheets, Docs, Word and
// a Pinboard note read it) and tab-separated lines (anything else). Pure.
//
// The values come from other people's cards and invites, so nothing in them may run or change
// shape: a cell is one line with no control or hidden characters, the HTML marks every cell as text
// (LibreOffice reads `sdnum`, Sheets `data-sheets-value`, Excel `mso-number-format`), and in both
// forms a cell that a spreadsheet would read as a formula gets an apostrophe in front. WebKit (macOS,
// Linux) strips the `style` from what a page puts on the clipboard, so Excel's mark can't be relied
// on there. A phone number is left alone: digits and punctuation can't run anything, and an
// apostrophe would show wherever it is pasted.

import { formatPartial } from "./partialDate";
import type { PeopleTableRow } from "./types";
import { say } from "../kit/lib/words";

// Control, format (bidirectional overrides, zero-width space) and line or paragraph separators. The
// two joiners stay, since emoji and some scripts are spelled with them, and so do the tag characters
// of a flag (after U+1F3F4). Anywhere else a tag character is text nobody can see.
const HIDDEN =
  /(?!\u200C|\u200D|(?<=\u{1F3F4}[\u{E0020}-\u{E007E}]*)[\u{E0020}-\u{E007F}])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** One value as one line. A tab or a line break is a space; other hidden characters go. */
export function cleanCell(value: string): string {
  return value
    .replace(/[\t\r\n\u0085\u2028\u2029]+/g, " ")
    .replace(HIDDEN, "")
    .replace(/\s+/g, " ")
    .trim();
}

const list = (values: readonly string[], between = ", ") =>
  values.map(cleanCell).filter(Boolean).join(between);

/** An address is written on several lines; in a cell the lines are joined with commas. */
const oneLineAddress = (address: string) =>
  list(address.split(/[\r\n\u2028\u2029]+/).map((l) => l.trim().replace(/,$/, "")));

const COLUMNS: readonly [string, (row: PeopleTableRow) => string][] = [
  [say("Name"), (r) => cleanCell(r.name)],
  [say("Phone"), (r) => list(r.phones)],
  [say("Email"), (r) => list(r.emails)],
  [say("Company"), (r) => list(r.companies)],
  [say("Job title"), (r) => list(r.titles)],
  // Semicolons between two addresses, since each already holds commas.
  [say("Address"), (r) => list(r.addresses.map(oneLineAddress), "; ")],
  [say("Birthday"), (r) => cleanCell(formatPartial(r.birthday))],
  [say("Labels"), (r) => list(r.labels)],
];

/** The header row and one row per person, without the columns nobody has anything in. */
export function tableCells(rows: readonly PeopleTableRow[]): string[][] {
  const columns = COLUMNS.map(([heading, value]) => [heading, rows.map(value)] as const).filter(
    ([, values]) => values.some(Boolean),
  );
  return [
    columns.map(([heading]) => heading),
    ...rows.map((_, i) => columns.map(([, values]) => values[i])),
  ];
}

const PHONE_LIKE = /^[+-][\d\s().,/+-]*$/;

/** A cell as a spreadsheet may be shown it: one it would work out gets an apostrophe. */
const guarded = (cell: string) =>
  /^[=@+-]/.test(cell) && !PHONE_LIKE.test(cell) ? `'${cell}` : cell;

/** A cell of the plain-text form. A leading quote is quoted as a spreadsheet quotes one, or a
 *  pasted `"…` would swallow the cells after it (and could unwrap into a formula). */
function textCell(cell: string): string {
  if (cell.startsWith('"')) return `"${cell.replace(/"/g, '""')}"`;
  return guarded(cell);
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

function htmlCell(tag: "th" | "td", cell: string): string {
  // Sheets' own mark for "this is a string" (type 2), so "+44 …" or "=1" is never worked out.
  const sheets = escapeHtml(JSON.stringify({ 1: 2, 2: cell }));
  const marks = `sdnum="0;0;@" style='mso-number-format:"\\@"' data-sheets-value="${sheets}"`;
  return `<${tag} ${marks}>${escapeHtml(guarded(cell))}</${tag}>`;
}

export interface ClipboardTable {
  html: string;
  text: string;
}

export function clipboardTable(rows: readonly PeopleTableRow[]): ClipboardTable {
  const [head, ...body] = tableCells(rows);
  const tr = (tag: "th" | "td", cells: string[]) =>
    `<tr>${cells.map((c) => htmlCell(tag, c)).join("")}</tr>`;
  return {
    // The charset for readers that assume another one; the wrapper is what makes Sheets read its
    // own marks.
    html: `<meta charset="utf-8"><google-sheets-html-origin><table><tbody>${tr("th", head)}${body
      .map((cells) => tr("td", cells))
      .join("")}</tbody></table></google-sheets-html-origin>`,
    text: [head, ...body].map((cells) => cells.map(textCell).join("\t")).join("\n"),
  };
}
