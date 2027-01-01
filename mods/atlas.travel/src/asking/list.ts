// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A list of trips as somebody kept it: a table, a page of notes, a Notion export. Here it becomes numbered lines, in
// parts that a small model can hold, so that afterwards every line is known to be in a trip or not.

import { cells } from "../../../../src/kit/lib/csv";
import { say } from "../../../../src/kit/lib/words";
import { ZipError, zipEntries, zipText, type ZipEntry } from "../../../../src/kit/lib/zip";
import { ExportError } from "../exports/read";

/** As many letters as are read in one go: about 2,000 trips. */
export const LIST_MOST = 200_000;
const FILE_MOST = 2_000_000;

const BROKEN = say("That zip file is damaged or wasn't downloaded completely. Download it again.");
const NO_TEXT = say("There is no text in that file that Travel can read.");
const TOO_LONG = say("That is more than Travel can read at once. Bring it in in parts.");
const SHEET = say(
  "Travel can't open that file. Save the table as .csv, or copy its cells and paste them here.",
);

const BETWEEN = " | ";
/** A table with a line for each row, whatever is in its cells. */
const tableText = (rows: readonly (readonly string[])[]): string =>
  rows
    .map((row) =>
      row
        .map((cell) => cell.replace(/\s*\n\s*/g, " / "))
        .join(BETWEEN)
        .trimEnd(),
    )
    .join("\n");

function rowsOf(text: string): string[][] {
  const [first] = text.split("\n", 1);
  const count = (c: string) => first.split(c).length;
  const separator = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0];
  return cells(text, separator);
}

const endingOf = (name: string): string => /\.[a-z0-9]+$/.exec(name.toLowerCase())?.[0] ?? "";
const TEXTS = [".txt", ".md", ".markdown", ".csv", ".tsv"];

const readable = (name: string, text: string): string => {
  const plain = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  return [".csv", ".tsv"].includes(endingOf(name)) ? tableText(rowsOf(plain)) : plain;
};

/** What Notion puts at the end of a file's name to tell two alike apart. */
const withoutMark = (name: string): string =>
  name.replace(/\.[a-z]+$/i, "").replace(/ [0-9a-f]{32}(?=(_all)?$)/, "");

/** The words of a page below its title and the cells of its row, which stand in the table too. */
function bodyOf(page: string, columns: readonly string[]): { title: string; body: string } {
  const lines = page.split("\n").map((line) => line.trim());
  const at = lines.findIndex((line) => line.startsWith("# "));
  const isCell = (line: string) => columns.some((column) => line.startsWith(`${column}:`));
  const body = lines.slice(at + 1).filter((line) => line !== "" && !isCell(line));
  return { title: at < 0 ? "" : lines[at].slice(2).trim(), body: body.join(" / ") };
}

interface Text {
  name: string;
  text: string;
}

/** Notion gives a table twice: as it was shown, and as "_all" with every column. Each of its rows is a page as
 *  well, in a folder of the table's name. What is written on a page goes to its row, so nothing is asked twice. */
function fromZip(texts: readonly Text[]): string[] {
  const isTable = ({ name }: Text) => [".csv", ".tsv"].includes(endingOf(name));
  const whole = new Set(texts.filter(isTable).map(({ name }) => withoutMark(name)));
  const used = new Set<Text>();
  const tables = texts.filter(isTable).flatMap((table) => {
    const name = withoutMark(table.name);
    if (!name.endsWith("_all") && whole.has(`${name}_all`)) return [];
    const folder = `${name.replace(/_all$/, "")}/`;
    const rows = rowsOf(table.text);
    const pages = texts.filter(
      (one) =>
        !isTable(one) && (one.name.startsWith(folder) || one.name.startsWith(marked(table.name))),
    );
    for (const page of pages) {
      const { title, body } = bodyOf(page.text, rows[0] ?? []);
      const row = rows.find((cells, n) => n > 0 && title !== "" && cells.includes(title));
      if (row === undefined) continue;
      used.add(page);
      if (body !== "") row.push(body);
    }
    return [tableText(rows)];
  });
  return [...tables, ...texts.filter((one) => !isTable(one) && !used.has(one)).map((t) => t.text)];
}
/** Older exports have the mark in the folder's name too. */
const marked = (name: string): string => `${name.replace(/(_all)?\.[a-z]+$/i, "")}/`;

/** As large as a zip within a zip may be: only texts are wanted out of it. */
const INNER_MOST = 500_000_000;

/** The words of a zip's texts, and of the zips in it, which is how Notion packs an export. */
async function zipTexts(file: Blob, isOuter: boolean): Promise<string[]> {
  const texts: Text[] = [];
  for (const entry of await zipEntries(file, (name) => TEXTS.includes(endingOf(name)))) {
    const text = await zipText(file, entry, FILE_MOST);
    if (text === null) throw new ExportError(TOO_LONG);
    texts.push({ name: entry.name, text: text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") });
  }
  if (texts.length > 0 || !isOuter) return fromZip(texts);
  const found: string[] = [];
  for (const entry of await zipEntries(file, (name) => endingOf(name) === ".zip")) {
    found.push(...(await zipTexts(await inner(file, entry), false)));
  }
  return found;
}

async function inner(file: Blob, { at, packed, size, method }: ZipEntry): Promise<Blob> {
  if (size > INNER_MOST) throw new ExportError(TOO_LONG);
  const head = new DataView(await file.slice(at, at + 30).arrayBuffer());
  if (head.byteLength < 30) throw new ZipError("damaged");
  const begin = at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const part = file.slice(begin, begin + packed);
  if (method === 0) return part;
  const open = new DecompressionStream("deflate-raw");
  return new Response(part.stream().pipeThrough(open)).blob();
}

/** The words in these files, to look through before a model sees them. */
export async function textOf(files: readonly File[]): Promise<string> {
  const texts: string[] = [];
  for (const file of files) {
    const ending = endingOf(file.name);
    if ([".xlsx", ".xls", ".ods", ".numbers", ".docx", ".pdf"].includes(ending)) {
      throw new ExportError(SHEET);
    }
    if (ending === ".zip") {
      try {
        texts.push(...(await zipTexts(file, true)));
      } catch (error) {
        throw error instanceof ZipError ? new ExportError(BROKEN) : error;
      }
    } else if (file.size > FILE_MOST) throw new ExportError(TOO_LONG);
    else texts.push(readable(file.name, await file.text()));
  }
  const text = texts
    .map((one) => one.trim())
    .filter((one) => one !== "")
    .join("\n\n");
  if (text === "" || text.includes("\u0000")) throw new ExportError(NO_TEXT);
  if (text.length > LIST_MOST) throw new ExportError(TOO_LONG);
  return text;
}

export interface Line {
  /** From 1, as the model is given it. */
  n: number;
  /** A table's row has the names of its columns in it. */
  text: string;
  /** What stands over it and holds for it too: a year, or the name of a page. */
  over: readonly string[];
  /** Such a line itself, or the names of a table's columns. */
  isHead: boolean;
}

/** Longer than this, a line goes as several. */
const LINE_MOST = 1500;
const isRule = (text: string): boolean => /^[\s|:*_=-]*$/.test(text);
/** "# Italy" is 1, "## Rome" 2, and a year by itself stands over what comes after it as well. */
function levelOf(text: string): number {
  const marks = /^(#{1,6})\s/.exec(text);
  if (marks) return marks[1].length;
  return /^\W*(19|20)\d\d\W*$/.test(text) ? 7 : 0;
}

const cellsOf = (row: string): string[] =>
  row
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/** A row with the name of its column before each cell. What is beyond the columns stays as it is. */
const named = (row: string, columns: readonly string[]): string =>
  cellsOf(row)
    .map((cell, n) => (cell === "" ? "" : n < columns.length ? `${columns[n]}: ${cell}` : cell))
    .filter((cell) => cell !== "")
    .join("; ");

/** The lines of a list that say something. */
export function linesOf(text: string): Line[] {
  const raw = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\t/g, BETWEEN).trim())
    .filter((line) => !isRule(line));
  const isRow = (n: number) => raw[n]?.includes("|") ?? false;
  let heads: { level: number; text: string }[] = [];
  let columns: readonly string[] = [];
  const lines: Omit<Line, "n">[] = [];
  raw.forEach((line, n) => {
    if (!isRow(n)) columns = [];
    // The first row names the columns when there is no number in it: a row with a trip has a date.
    else if (!isRow(n - 1) && isRow(n + 1) && !/\d/.test(line)) {
      columns = cellsOf(line);
      lines.push({ text: line, over: [], isHead: true });
      return;
    }
    const level = isRow(n) ? 0 : levelOf(line);
    if (level > 0) heads = heads.filter((head) => head.level < level);
    const over = heads.map((head) => head.text);
    if (level > 0) heads.push({ level, text: line });
    const whole = columns.length > 0 ? named(line, columns) : line;
    for (const part of whole.match(new RegExp(`.{1,${LINE_MOST}}`, "gsu")) ?? []) {
      lines.push({ text: part, over, isHead: level > 0 });
    }
  });
  return lines.map((line, n) => ({ n: n + 1, ...line }));
}

/** So much in one question: a model on a laptop has to answer within three minutes. */
const LINES_MOST = 14;
const LETTERS_MOST = 3000;

/** The lines in parts for one question each. A part begins with a heading where there is one in time. */
export function partsOf(lines: readonly Line[]): Line[][] {
  const parts: Line[][] = [];
  let [part, letters]: [Line[], number] = [[], 0];
  const close = () => {
    if (part.length > 0) parts.push(part);
    [part, letters] = [[], 0];
  };
  for (const line of lines) {
    const isFull = part.length >= LINES_MOST || letters + line.text.length > LETTERS_MOST;
    if (isFull || (line.isHead && part.length >= LINES_MOST / 2)) close();
    part.push(line);
    letters += line.text.length;
  }
  close();
  return parts;
}

/** The lines no trip was made from, and the headings that were only read with what is under them. */
export function leftOver(
  lines: readonly Line[],
  used: ReadonlySet<number>,
): { left: Line[]; heads: Line[] } {
  const left = lines.filter(({ n }) => !used.has(n));
  const isOver = (line: Line) => lines.find(({ n }) => n === line.n + 1)?.isHead === false;
  return {
    left: left.filter((line) => !(line.isHead && isOver(line))),
    heads: left.filter((line) => line.isHead && isOver(line)),
  };
}
