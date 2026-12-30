// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A CSV file as rows of cells. Banks agree on nothing: the parting mark, the character set and the lines
// above the table all differ, so each is worked out from the file.

/** The largest file that is read. Years of statements are far smaller. */
export const FILE_MOST = 5_000_000;
export const ROWS_MOST = 20_000;

export interface Row {
  /** Its line in the file, counted from 1, as a spreadsheet shows it. */
  line: number;
  cells: string[];
}

/** The file's text: UTF-8, or UTF-16 when it says so, or the old Windows set for what isn't UTF-8. */
export function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const MARKS = [",", ";", "\t", "|"] as const;

function split(text: string, mark: string, quotes: boolean, most: number): Row[] | null {
  const rows: Row[] = [];
  let cells: string[] = [];
  let cell = "";
  let line = 1;
  let began = 1;
  let quoted = false;
  let started = false;
  const endCell = () => {
    cells.push(cell.trim());
    cell = "";
    started = false;
  };
  const endRow = () => {
    endCell();
    if (cells.some((c) => c !== "")) rows.push({ line: began, cells });
    cells = [];
  };
  for (let i = 0; i < text.length && rows.length < most; i += 1) {
    const c = text[i];
    if (c === "\n") line += 1;
    if (quoted) {
      if (c !== '"') cell += c === "\n" || c === "\r" ? " " : c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && quotes && !started) {
      quoted = true;
      started = true;
      cell = "";
    } else if (c === mark) endCell();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") continue;
      endRow();
      began = line;
    } else {
      cell += c;
      if (c !== " ") started = true;
    }
  }
  if (quoted) return null;
  if (rows.length < most) endRow();
  return rows;
}

/** A quote that is never closed belongs to the words: the file is then read without any. */
const parted = (text: string, mark: string, most: number): Row[] =>
  split(text, mark, true, most) ?? split(text, mark, false, most) ?? [];

/** The number of cells most rows have, and how many rows have it. */
function usual(rows: readonly Row[]): { width: number; count: number } {
  const counts = new Map<number, number>();
  for (const { cells } of rows) counts.set(cells.length, (counts.get(cells.length) ?? 0) + 1);
  let best = { width: 0, count: 0 };
  for (const [width, count] of counts) {
    if (width > 1 && width * count > best.width * best.count) best = { width, count };
  }
  return best;
}

/** The rows of a file, without the empty ones. Nothing in it is a table: no rows. */
export function readCsv(whole: string): Row[] {
  const text = whole.replace(/^\ufeff/, "");
  // A first line some spreadsheets write to say what parts the cells.
  const said = /^"?sep=(.)"?\r?\n/i.exec(text);
  if (said) {
    const rows = parted(text.slice(said[0].length), said[1], ROWS_MOST + 1);
    return rows.map((row) => ({ ...row, line: row.line + 1 }));
  }
  // The start of the file says which mark it is, so a large one isn't read four times. It ends at a line.
  const cut = text.indexOf("\n", 60_000);
  const start = cut === -1 ? text : text.slice(0, cut);
  let mark: string | null = null;
  let most = 0;
  for (const one of MARKS) {
    const { width, count } = usual(parted(start, one, 400));
    if (width * count > most) [mark, most] = [one, width * count];
  }
  return mark === null ? [] : parted(text, mark, ROWS_MOST + 1);
}
