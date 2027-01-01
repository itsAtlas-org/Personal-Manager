// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading the rows of a table out of an SQLite file, which is what Anki keeps a collection in. Reading only, and only
// whole tables: no SQL, no index, no lock. Nothing in the file is trusted: every offset is held to its page, and a page
// is read once, so a damaged file ends in an error and never in a loop.
//
// The format is https://www.sqlite.org/fileformat2.html; the section each part is from stands beside it.

/** The file is damaged, or isn't what it says it is. */
export class SqliteError extends Error {}

export type Value = string | number | null | Uint8Array;
/** A row by the names of its columns. */
export type Row = Record<string, Value>;

const odd = (): never => {
  throw new SqliteError("damaged");
};

const MAGIC = "SQLite format 3\0";
const INDEX_INNER = 0x02;
const TABLE_INNER = 0x05;
const INDEX_LEAF = 0x0a;
const TABLE_LEAF = 0x0d;

interface Table {
  root: number;
  columns: string[];
  /** Which column is the row's own number, which stands outside the row. */
  rowid: number;
}

/** The names of the columns in the order they are kept, out of the words that made the table. A table without row
 *  numbers keeps its primary key first, which is how Anki writes its own anyway. */
function tableOf(sql: string, root: number): Table {
  const bare = sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  const inside = bare.slice(bare.indexOf("(") + 1, bare.lastIndexOf(")"));
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at <= inside.length; at += 1) {
    const sign = inside[at];
    if (sign === "(") depth += 1;
    if (sign === ")") depth -= 1;
    if (at === inside.length || (sign === "," && depth === 0)) {
      parts.push(inside.slice(from, at).trim());
      from = at + 1;
    }
  }
  const all = parts.filter(
    (part) => !/^(?:primary\s+key|unique|check|foreign\s+key|constraint)\b/i.test(part),
  );
  return {
    root,
    columns: all.map((part) => (/^["'`[]?(\w+)/.exec(part)?.[1] ?? "").toLowerCase()),
    rowid: /without\s+rowid\s*;?\s*$/i.test(bare)
      ? -1
      : all.findIndex((part) => /^\S+\s+integer\b.*\bprimary\s+key\b/is.test(part)),
  };
}

export interface Database {
  has(table: string): boolean;
  rows(table: string): Generator<Row>;
}

export function openDatabase(bytes: Uint8Array): Database {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 512 || new TextDecoder("latin1").decode(bytes.subarray(0, 16)) !== MAGIC) {
    return odd();
  }
  // 1.3: the header of the file.
  const size = view.getUint16(16) === 1 ? 65_536 : view.getUint16(16);
  const usable = size - bytes[20];
  if (size < 512 || (size & (size - 1)) !== 0 || usable < 480) odd();
  const pages = Math.floor(bytes.length / size);
  const words = new TextDecoder(
    view.getUint32(56) === 2 ? "utf-16le" : view.getUint32(56) === 3 ? "utf-16be" : "utf-8",
  );

  const startOf = (page: number): number =>
    Number.isInteger(page) && page >= 1 && page <= pages ? (page - 1) * size : odd();

  /** 1.5, "varint": a number in up to 9 bytes, and where it ends. */
  const varint = (from: number, end: number, data = bytes): [number, number] => {
    let value = 0;
    for (let n = 0; n < 9; n += 1) {
      const at = from + n;
      if (at >= end) return odd();
      const byte = data[at];
      if (n === 8) return [value * 256 + byte, at + 1];
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return [value, at + 1];
    }
    return odd();
  };

  /** 1.6: what a cell holds, with what stands on other pages after it. */
  const payload = (at: number, end: number, length: number, isTable: boolean): Uint8Array => {
    if (length > bytes.length) return odd();
    const most = isTable ? usable - 35 : Math.floor(((usable - 12) * 64) / 255) - 23;
    if (length <= most) return at + length <= end ? bytes.subarray(at, at + length) : odd();
    const least = Math.floor(((usable - 12) * 32) / 255) - 23;
    const some = least + ((length - least) % (usable - 4));
    const here = some <= most ? some : least;
    if (at + here + 4 > end) return odd();
    const all = new Uint8Array(length);
    all.set(bytes.subarray(at, at + here));
    let have = here;
    let next = view.getUint32(at + here);
    while (have < length) {
      const start = startOf(next);
      const part = Math.min(usable - 4, length - have);
      all.set(bytes.subarray(start + 4, start + 4 + part), have);
      have += part;
      next = view.getUint32(start);
    }
    return all;
  };

  /** 2.1: a row out of its bytes. */
  const record = (data: Uint8Array): Value[] => {
    const into = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const [head, first] = varint(0, data.length, data);
    if (head > data.length) return odd();
    const values: Value[] = [];
    let at = first;
    let body = head;
    while (at < head) {
      const [type, next] = varint(at, head, data);
      at = next;
      const length =
        type >= 12 ? Math.floor((type - 12) / 2) : [0, 1, 2, 3, 4, 6, 8, 8, 0, 0, 0, 0][type];
      if (body + length > data.length) return odd();
      const part = data.subarray(body, body + length);
      if (type >= 12) values.push(type % 2 === 0 ? part : words.decode(part));
      else if (type === 0) values.push(null);
      else if (type === 7) values.push(into.getFloat64(body));
      else if (type >= 8) values.push(type - 8);
      else {
        let value = length === 0 ? 0 : into.getInt8(body);
        for (let n = 1; n < length; n += 1) value = value * 256 + part[n];
        values.push(value);
      }
      body += length;
    }
    return values;
  };

  /** 1.6: every row of the tree under that page, in its order. */
  function* walk(root: number): Generator<{ rowid: number; values: Value[] }> {
    const seen = new Set<number>();
    // The pages still to read, and rows that stand between two of them, the next one last.
    const left: (number | { rowid: number; values: Value[] })[] = [root];
    while (left.length > 0) {
      const next = left.pop() as (typeof left)[number];
      if (typeof next !== "number") {
        yield next;
        continue;
      }
      if (seen.has(next)) odd();
      seen.add(next);
      const start = startOf(next);
      const end = start + usable;
      // The first page begins with the header of the file.
      const head = next === 1 ? start + 100 : start;
      const kind = bytes[head];
      const isInner = kind === TABLE_INNER || kind === INDEX_INNER;
      const isTable = kind === TABLE_INNER || kind === TABLE_LEAF;
      if (!isInner && kind !== TABLE_LEAF && kind !== INDEX_LEAF) odd();
      const count = view.getUint16(head + 3);
      const list = head + (isInner ? 12 : 8);
      if (list + count * 2 > end) odd();
      const found: (typeof left)[number][] = [];
      for (let n = 0; n < count; n += 1) {
        let at = start + view.getUint16(list + n * 2);
        if (at + 4 > end) odd();
        if (isInner) {
          found.push(view.getUint32(at));
          at += 4;
          if (isTable) continue;
        }
        const [length, after] = varint(at, end);
        const [rowid, from] = isTable ? varint(after, end) : [0, after];
        found.push({ rowid, values: record(payload(from, end, length, isTable)) });
      }
      if (isInner) found.push(view.getUint32(head + 8));
      left.push(...found.reverse());
    }
  }

  // 2.6: the first tree names all the others.
  const tables = new Map<string, Table>();
  for (const { values } of walk(1)) {
    const [type, name, , root, sql] = values;
    if (type !== "table" || typeof name !== "string") continue;
    if (typeof root === "number" && typeof sql === "string") {
      tables.set(name.toLowerCase(), tableOf(sql, root));
    }
  }

  return {
    has: (table) => tables.has(table),
    *rows(table) {
      const { root, columns, rowid } = tables.get(table) ?? odd();
      for (const row of walk(root)) {
        yield Object.fromEntries(
          columns.map((name, at) => [name, at === rowid ? row.rowid : (row.values[at] ?? null)]),
        );
      }
    },
  };
}
