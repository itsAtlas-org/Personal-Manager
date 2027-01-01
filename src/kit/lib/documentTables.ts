// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Lists in a document that PM handed to a mod (`document.text`): its tables as plain cells, and its words without
// the marks of Markdown. So a list a person kept elsewhere, such as a table that came from Notion or a spreadsheet,
// can go where it belongs without a model reading it.

/** A document PM handed over, as `document.text` carries it. */
export interface HandedDocument {
  title: string;
  /** Markdown, for a document written in PM or brought into it. */
  text: string;
  /** There was more than PM hands over. */
  cut: boolean;
}

/** What `document.text` carries, or null for anything else. */
export function readHanded(raw: unknown): HandedDocument | null {
  const { title, text, cut } = (raw ?? {}) as Partial<Record<keyof HandedDocument, unknown>>;
  if (typeof title !== "string" || typeof text !== "string" || typeof cut !== "boolean")
    return null;
  return { title, text, cut };
}

export interface DocumentTable {
  /** The heading above it, or "". */
  title: string;
  columns: string[];
  /** Each as long as `columns`. */
  rows: string[][];
}

type Block = { line: string } | { table: DocumentTable };

/** Characters that mean themselves are moved here while the marks are taken off. */
const AWAY = 0xe000;
const away = (c: string): string => {
  const code = c.codePointAt(0) ?? 0;
  return code < 0x80 ? String.fromCharCode(AWAY + code) : c;
};
const back = (text: string): string =>
  text.replace(/[\ue000-\ue07f]/g, (c) => String.fromCharCode(c.charCodeAt(0) - AWAY));

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
function entity(name: string): string | null {
  const number = /^#(?:x([0-9a-f]{1,6})|(\d{1,7}))$/i.exec(name);
  if (!number) return NAMED[name.toLowerCase()] ?? null;
  const code = number[1] ? parseInt(number[1], 16) : Number(number[2]);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null;
}

/** What stands for itself (code, an escaped character, an entity), and tags, which go. */
const FIRST =
  /(`+)([^`]|[^`].*?[^`])\1(?!`)|\\([!-/:-@[-`{-~])|&(#?\w{1,8});|<(https?:\/\/[^\s>]+)>|<br\s*\/?>|<!--.*?-->|<\/?[a-z][^<>]*>/gi;
const TO = String.raw`\((?:<[^<>]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+"[^"]*")?\)`;
const PICTURE = new RegExp(String.raw`!\[[^\]]*\]${TO}`, "g");
const LINK = new RegExp(String.raw`\[([^\]]*)\]${TO}`, "g");
const MARKED = /(\*\*\*|\*\*|\*|~~)(\S|\S.*?\S)\1/g;
/** An underscore within a word is only an underscore. */
const UNDERLINED = /(^|[^\p{L}\p{N}_])(__|_)(\S|\S.*?\S)\2(?![\p{L}\p{N}_])/gu;

/** One line without its marks: of a link its label, of a picture nothing. */
export function plainWords(markdown: string): string {
  let text = markdown.replace(
    FIRST,
    (all: string, _ticks, code?: string, self?: string, name?: string, address?: string) => {
      const own = code ?? self ?? address ?? (name === undefined ? undefined : entity(name));
      if (own === null) return all;
      if (own !== undefined) return [...own].map(away).join("");
      return /^<br/i.test(all) ? " " : "";
    },
  );
  text = text.replace(PICTURE, "").replace(LINK, "$1");
  // One within another takes another look.
  for (let before = ""; before !== text;) {
    before = text;
    text = text.replace(MARKED, "$2").replace(UNDERLINED, "$1$3");
  }
  return back(text).replace(/\s+/g, " ").trim();
}

/** The cells of a table's line. A pipe with a backslash is only a pipe. */
function cellsOf(line: string): string[] {
  const cells = [""];
  const row = line.trim().replace(/^\|/, "");
  for (let at = 0; at < row.length; at += 1) {
    const c = row[at];
    if (c === "|") cells.push("");
    else if (c === "\\" && at + 1 < row.length) {
      at += 1;
      // The pipe's own backslash is the table's; any other is the words'.
      cells[cells.length - 1] += row[at] === "|" ? "&#124;" : c + row[at];
    } else cells[cells.length - 1] += c;
  }
  if (cells.length > 1 && cells[cells.length - 1].trim() === "") cells.pop();
  return cells;
}

const UNDER_HEAD = /^\s{0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
/** What ends a table without an empty line. */
const ANOTHER = /^\s{0,3}(?:#{1,6}\s|>|```|~~~)/;

const fitted = (cells: readonly string[], to: number): string[] =>
  Array.from({ length: to }, (_, n) => cells[n] ?? "");

/** PM writes the rows of a long spreadsheet with the column's name before each cell (`spreadsheets.rs`):
 *  "Place: Oslo | Year: 2019". */
const ROWS_OF_SHEET = "### Rows";
const SHEET = /^## Sheet: (.*)$/;
function sheetTable(title: string, lines: readonly string[]): DocumentTable | null {
  const splits = lines.map((line) => line.split(" | "));
  const columns = (splits[0] ?? [])
    .map((cell) => /^(.+?):(?: |$)/.exec(cell)?.[1] ?? "")
    .filter((name) => name !== "");
  // A column is in every row; what only looks like one is a cell with a pipe in it.
  const names = columns.filter((name) =>
    splits.every((cells) => cells.some((cell) => cell.startsWith(`${name}:`))),
  );
  if (names.length === 0) return null;
  const rows = splits.map((cells) => {
    const row = names.map(() => "");
    let at = -1;
    for (const cell of cells) {
      if (at + 1 < names.length && cell.startsWith(`${names[at + 1]}:`)) {
        at += 1;
        row[at] = cell.slice(names[at].length + 1);
      } else if (at >= 0) row[at] += ` | ${cell}`;
    }
    return row.map((cell) => cell.replace(/\s+/g, " ").trim());
  });
  return { title, columns: names, rows };
}

function blocksOf(markdown: string): Block[] {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  const blocks: Block[] = [];
  let title = "";
  let sheet: string | null = null;
  let fence: string | null = null;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    const mark = FENCE.exec(line)?.[1];
    if (fence !== null || mark !== undefined) {
      if (fence === null) fence = mark ?? null;
      else if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
      else blocks.push({ line });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      sheet = SHEET.exec(line)?.[1] ?? (/^\s*#{1,2}\s/.test(line) ? null : sheet);
      if (sheet === null) title = plainWords(heading[1]);
      else title = sheet;
      if (sheet !== null && line.trim() === ROWS_OF_SHEET) {
        let begin = at + 1;
        while (lines[begin]?.trim() === "") begin += 1;
        let end = begin;
        while (end < lines.length && lines[end].trim() !== "" && !lines[end].startsWith("|"))
          end += 1;
        const table = sheetTable(sheet, lines.slice(begin, end));
        if (table) {
          blocks.push({ table });
          at = end - 1;
        }
        continue;
      }
      blocks.push({ line });
      continue;
    }
    const columns = line.includes("|") ? cellsOf(line) : [];
    const under = lines[at + 1] ?? "";
    if (columns.length > 0 && UNDER_HEAD.test(under) && cellsOf(under).length === columns.length) {
      const rows: string[][] = [];
      let end = at + 2;
      for (; end < lines.length && lines[end].trim() !== "" && !ANOTHER.test(lines[end]); end += 1)
        rows.push(fitted(cellsOf(lines[end]), columns.length).map(plainWords));
      blocks.push({ table: { title, columns: columns.map(plainWords), rows } });
      at = end - 1;
      continue;
    }
    blocks.push({ line });
  }
  return blocks;
}

const filled = (cells: readonly string[]): boolean => cells.some((cell) => cell !== "");

/** Without the last line, when PM had to stop somewhere in it (`cut`). */
export const wholeLines = (text: string, cut: boolean): string =>
  cut ? text.slice(0, Math.max(text.lastIndexOf("\n"), 0)) : text;

/** The tables of a document that have a row, with plain words in their cells. One that goes on in another with the
 *  same columns, as the import of a long one writes it, is one. */
export function tablesIn(markdown: string): DocumentTable[] {
  const tables: DocumentTable[] = [];
  let isNext = false;
  for (const block of blocksOf(markdown)) {
    if ("line" in block) {
      if (block.line.trim() !== "") isNext = false;
      continue;
    }
    const { title, columns, rows } = block.table;
    const last = tables[tables.length - 1];
    const some = rows.filter(filled);
    if (some.length === 0) continue;
    if (isNext && columns.join("\n") === last.columns.join("\n")) last.rows.push(...some);
    else tables.push({ title, columns, rows: some });
    isNext = true;
  }
  return tables;
}

/** The document's words, a line for each paragraph, item and row, headings with their marks. Without the tables when
 *  those are taken another way. */
export function wordsIn(markdown: string, withTables = true): string {
  const row = (cells: readonly string[]) => cells.map((c) => c.replace(/\|/g, "/")).join(" | ");
  const lines = blocksOf(markdown).flatMap((block) => {
    if ("table" in block) {
      const { columns, rows } = block.table;
      return withTables ? [columns, ...rows].filter(filled).map(row) : [];
    }
    const lead = /^\s*(?:#{1,6}\s+|(?:>\s*)+)?/.exec(block.line)?.[0] ?? "";
    const words = plainWords(block.line.slice(lead.length).replace(/\\$/, ""));
    return [words === "" ? "" : `${lead.includes("#") ? `${lead.trim()} ` : ""}${words}`];
  });
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
