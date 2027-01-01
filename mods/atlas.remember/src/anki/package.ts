// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A deck as Anki exports it (.apkg, or a whole collection as .colpkg): a zip with a database in it, and the pictures and
// sounds beside that, by numbers. There are three ages of it, and the file `meta` says which. Older ones still carry
// every table Anki needs, newer ones are packed with zstd, and their kinds of notes stand in tables instead of JSON.
//
// The facts are from Anki's own source: rslib/src/import_export/package/{meta,media}.rs, rslib/src/storage/, and
// proto/anki/{import_export,notetypes}.proto.

import { Decompress } from "fzstd";
import { zipBytes, zipEntries, ZipError, type ZipEntry } from "../../../../src/kit/lib/zip";
import { numberIn, partsOf, textIn } from "./protobuf";
import { openDatabase, SqliteError, type Database, type Row, type Value } from "./sqlite";

export type Fault = "damaged" | "too-big" | "not-anki";
export class AnkiError extends Error {
  constructor(readonly fault: Fault) {
    super(fault);
  }
}

export interface Template {
  ord: number;
  question: string;
  answer: string;
}
export interface NoteType {
  name: string;
  isCloze: boolean;
  /** A picture with hidden parts. */
  isOcclusion: boolean;
  /** The names of its fields, in their order. */
  fields: string[];
  templates: Template[];
}
export interface Note {
  id: number;
  type: number;
  fields: string[];
  tags: string;
}
export interface AnkiCard {
  id: number;
  note: number;
  deck: number;
  ord: number;
  /** 0 new, 1 being learnt, 2 learnt, 3 forgotten and being learnt again. */
  type: number;
  isSuspended: boolean;
  /** For a learnt one a day, counted from the collection's first. */
  due: number;
  days: number;
  ease: number;
  lapses: number;
  stability: number | null;
  difficulty: number | null;
}
export interface Collection {
  /** Its first day, in milliseconds. */
  began: number;
  types: Map<number, NoteType>;
  decks: Map<number, string>;
  notes: Map<number, Note>;
  cards: AnkiCard[];
}

/** The biggest database that is read, and the biggest picture. */
const DATABASE_MOST = 400 * 1024 * 1024;
const LIST_MOST = 20 * 1024 * 1024;
export const MEDIA_MOST = 40 * 1024 * 1024;

const ZSTD = [0x28, 0xb5, 0x2f, 0xfd];
const isZstd = (bytes: Uint8Array): boolean => ZSTD.every((byte, at) => bytes[at] === byte);

function unzstd(bytes: Uint8Array, most: number): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const out = new Decompress((part) => {
    size += part.length;
    if (size > most) throw new AnkiError("too-big");
    parts.push(part.slice());
  });
  try {
    // In pieces, so that one that unpacks to too much is stopped on the way.
    const STEP = 1 << 20;
    for (let at = 0; at < bytes.length; at += STEP) {
      out.push(bytes.subarray(at, at + STEP), at + STEP >= bytes.length);
    }
  } catch (error) {
    throw error instanceof AnkiError ? error : new AnkiError("damaged");
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

const num = (value: Value | undefined): number => (typeof value === "number" ? value : 0);
const str = (value: Value | undefined): string =>
  typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
const raw = (value: Value | undefined): Uint8Array =>
  value instanceof Uint8Array ? value : new Uint8Array(0);

const fieldsOf = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const jsonOf = (text: string): Record<string, unknown> => {
  try {
    return fieldsOf(JSON.parse(text));
  } catch {
    return {};
  }
};
const listOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(fieldsOf) : []);

const OCCLUSION = /\{\{c\d+::image-occlusion:/;

/** The kinds of notes, where they are in tables. */
function typesIn(db: Database): Map<number, NoteType> {
  const types = new Map<number, NoteType>();
  for (const { id, name, config } of db.rows("notetypes")) {
    types.set(num(id), {
      name: str(name),
      isCloze: numberIn(raw(config), 1) === 1,
      isOcclusion: numberIn(raw(config), 9) === 6,
      fields: [],
      templates: [],
    });
  }
  const inOrder = (table: string): Row[] =>
    [...db.rows(table)].sort((a, b) => num(a.ord) - num(b.ord));
  for (const { ntid, name } of inOrder("fields")) types.get(num(ntid))?.fields.push(str(name));
  for (const { ntid, ord, config } of inOrder("templates")) {
    types.get(num(ntid))?.templates.push({
      ord: num(ord),
      question: textIn(raw(config), 1),
      answer: textIn(raw(config), 2),
    });
  }
  return types;
}

/** And where they are JSON. */
function typesInJson(models: string): Map<number, NoteType> {
  return new Map(
    Object.entries(jsonOf(models)).map(([id, one]) => {
      const { name, type, originalStockKind, flds, tmpls } = fieldsOf(one);
      const ordered = (list: unknown) =>
        listOf(list).sort((a, b) => Number(a.ord ?? 0) - Number(b.ord ?? 0));
      return [
        Number(id),
        {
          name: String(name ?? ""),
          isCloze: type === 1,
          isOcclusion: originalStockKind === 6,
          fields: ordered(flds).map((field) => String(field.name ?? "")),
          templates: ordered(tmpls).map(({ ord, qfmt, afmt }, at) => ({
            ord: Number(ord ?? at),
            question: String(qfmt ?? ""),
            answer: String(afmt ?? ""),
          })),
        },
      ];
    }),
  );
}

/** What FSRS knows of it, when its owner had that switched on. */
function memoryOf(data: string): Pick<AnkiCard, "stability" | "difficulty"> {
  const { s, d } = jsonOf(data);
  return {
    stability: typeof s === "number" && s > 0 ? s : null,
    difficulty: typeof d === "number" && d > 0 ? d : null,
  };
}

function collectionIn(bytes: Uint8Array): Collection {
  const db = openDatabase(bytes);
  if (!["col", "notes", "cards"].every((table) => db.has(table))) throw new AnkiError("not-anki");
  const [col] = db.rows("col");
  if (col === undefined) throw new AnkiError("damaged");
  const isNew = db.has("notetypes");
  const types = isNew ? typesIn(db) : typesInJson(str(col.models));
  // The newer ones have a sign of their own between a deck and the one it is in.
  const decks = isNew
    ? Array.from(db.rows("decks"), ({ id, name }): [number, string] => [
        num(id),
        str(name).split("\x1f").join("::"),
      ])
    : Object.entries(jsonOf(str(col.decks))).map(([id, deck]): [number, string] => [
        Number(id),
        String(fieldsOf(deck).name ?? ""),
      ]);
  const notes = new Map<number, Note>();
  for (const { id, mid, flds, tags } of db.rows("notes")) {
    notes.set(num(id), {
      id: num(id),
      type: num(mid),
      fields: str(flds).split("\x1f"),
      tags: str(tags).trim(),
    });
  }
  const cards: AnkiCard[] = [];
  for (const row of db.rows("cards")) {
    // One that is in a deck made for a while remembers where it was, and when it was due there.
    const isAway = num(row.odid) !== 0;
    cards.push({
      id: num(row.id),
      note: num(row.nid),
      deck: isAway ? num(row.odid) : num(row.did),
      ord: num(row.ord),
      type: num(row.type),
      isSuspended: num(row.queue) === -1,
      due: isAway && num(row.odue) !== 0 ? num(row.odue) : num(row.due),
      days: num(row.ivl),
      ease: num(row.factor) / 1000,
      lapses: num(row.lapses),
      ...memoryOf(str(row.data)),
    });
  }
  // Before its own mark, a picture with hidden parts is known by what stands in it.
  for (const note of notes.values()) {
    const type = types.get(note.type);
    if (type?.isCloze && !type.isOcclusion && note.fields.some((text) => OCCLUSION.test(text))) {
      type.isOcclusion = true;
    }
  }
  return { began: num(col.crt) * 1000, types, decks: new Map(decks), notes, cards };
}

/** What each picture is called, and the file in the zip it is. */
function mediaIn(list: Uint8Array): Map<string, string> {
  const names = new Map<string, string>();
  if (list[0] === 0x7b) {
    for (const [file, name] of Object.entries(jsonOf(new TextDecoder().decode(list)))) {
      if (typeof name === "string") names.set(name.normalize("NFC"), file);
    }
    return names;
  }
  let at = 0;
  for (const { n, bytes } of partsOf(list)) {
    if (n !== 1 || bytes === null) continue;
    names.set(textIn(bytes, 1).normalize("NFC"), String(numberIn(bytes, 255) ?? at));
    at += 1;
  }
  return names;
}

export interface AnkiFile {
  collection: Collection;
  has(name: string): boolean;
  /** The bytes of a picture by its name, or null when it isn't in the file. */
  media(name: string): Promise<Uint8Array<ArrayBuffer> | null>;
}

/** The newest database in the file. The older ones beside it only say that Anki has to be updated. */
const DATABASES = ["collection.anki21b", "collection.anki21", "collection.anki2"];

export async function openAnki(file: Blob): Promise<AnkiFile> {
  try {
    const entries = new Map<string, ZipEntry>(
      (await zipEntries(file, () => true)).map((entry) => [entry.name, entry]),
    );
    const bytesOf = async (name: string, most: number) => {
      const entry = entries.get(name);
      if (entry === undefined) return null;
      if (entry.size > most) throw new AnkiError("too-big");
      const bytes = await zipBytes(file, entry, most);
      if (bytes === null) throw new AnkiError("damaged");
      return isZstd(bytes) ? unzstd(bytes, most) : bytes;
    };
    const name = DATABASES.find((one) => entries.has(one));
    if (name === undefined) throw new AnkiError("not-anki");
    const database = await bytesOf(name, DATABASE_MOST);
    if (database === null) throw new AnkiError("damaged");
    const collection = collectionIn(database);
    const names = mediaIn((await bytesOf("media", LIST_MOST)) ?? new Uint8Array(0));
    return {
      collection,
      has: (wanted) => names.has(wanted.normalize("NFC")),
      async media(wanted) {
        const at = names.get(wanted.normalize("NFC"));
        if (at === undefined) return null;
        try {
          return await bytesOf(at, MEDIA_MOST);
        } catch {
          return null;
        }
      },
    };
  } catch (error) {
    if (error instanceof AnkiError) throw error;
    if (error instanceof ZipError) throw new AnkiError("not-anki");
    if (error instanceof SqliteError) throw new AnkiError("damaged");
    throw error;
  }
}
