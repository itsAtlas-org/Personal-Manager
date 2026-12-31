// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The places somebody saved in Google Maps, out of an export from Google (Takeout). An app can't ask Google for
// them, so a file is the only way. There are two kinds:
//
// - "Saved Places.json", under Maps (your places): the starred ones, as GeoJSON, with where each is. 0/0 is a place
//   Google doesn't know the position of. Older exports have the same with other names for the fields.
// - A table (.csv) for each list, under Saved: a title, a note and a link. A list's own description can stand over
//   the table, and the names of the columns can be in any language, so a row is known by its link to Google Maps.
//
// The link has no position, but the place's id, `0x…:0x…`. Its first half is a square of the S2 grid, which is in
// the neighbourhood of the place: a few hundred metres off as a rule, and up to a few kilometres. Such a place is
// shown as being about there. A link to a spot without a place has the position itself.
//
// The files' names are in the person's language too. So every table in a zip is looked at, and every .json that
// isn't beside a photo; reviews, and the places labelled Home and Work, are left alone.

import { cells } from "../../../../src/kit/lib/csv";
import { ZipError, zipEntries, zipText } from "../../../../src/kit/lib/zip";
import { say } from "../../../../src/kit/lib/words";

export interface SavedPlace {
  /** Empty when Google gave none. */
  name: string;
  /** The list it is in, as the person called it. Empty for the starred ones. */
  list: string;
  lat: number;
  lon: number;
  /** It is there, and not only about there. */
  isExact: boolean;
}

export interface Found {
  places: SavedPlace[];
  /** How many had no position at all. */
  unplaced: number;
}

/** Something about the file, in words for the person. */
export class SavedError extends Error {}

const BROKEN = say("That zip file is damaged or wasn't downloaded completely. Download it again.");
const NOTHING = say(
  "There are no saved places in that file. Choose the zip from Google Takeout, with Saved and Maps (your places) in it.",
);
const TGZ = say("World Map can't open .tgz files. When you make the export, choose .zip.");

/** As many as are kept, and how long a name or a list's may be: together less than one call to PM can carry. */
export const PLACES_MOST = 4000;
const NAME_MOST = 60;
const LIST_MOST = 40;
/** A file larger than this isn't a list of saved places. */
const FILE_MOST = 20 * 1024 * 1024;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const line = (v: unknown, most: number): string =>
  typeof v === "string" ? [...v.replace(/\s+/g, " ").trim()].slice(0, most).join("").trim() : "";

interface At {
  lat: number;
  lon: number;
}
const placeAt = (lat: number, lon: number): At | null =>
  Number.isFinite(lat) &&
  Number.isFinite(lon) &&
  Math.abs(lat) <= 90 &&
  Math.abs(lon) <= 180 &&
  (lat !== 0 || lon !== 0)
    ? { lat, lon }
    : null;

// The order in which the grid goes through the four quarters of a square, for each way that the square is turned,
// and how that turns the quarter.
const QUARTERS = [
  [0, 1, 3, 2],
  [0, 2, 3, 1],
  [3, 2, 0, 1],
  [3, 1, 0, 2],
];
const TURNS = [1, 0, 0, 3];

/** The middle of a square of the S2 grid (s2geometry.io), by its id in hexadecimal digits. */
export function squareMiddle(id: string): At | null {
  const bits = [...id.padStart(16, "0")]
    .map((digit) => Number.parseInt(digit, 16).toString(2).padStart(4, "0"))
    .join("");
  const face = Number.parseInt(bits.slice(0, 3), 2);
  // The last 1 ends the way down through the quarters, two digits for each.
  const end = bits.lastIndexOf("1");
  if (face > 5 || end < 3 || (end - 3) % 2 !== 0) return null;
  let [i, j, turn] = [0, 0, face & 1];
  for (let at = 3; at < end; at += 2) {
    const step = Number.parseInt(bits.slice(at, at + 2), 2);
    const quarter = QUARTERS[turn][step];
    i = i * 2 + (quarter >> 1);
    j = j * 2 + (quarter & 1);
    turn ^= TURNS[step];
  }
  const across = 2 ** ((end - 3) / 2);
  const onFace = (n: number) => {
    const s = (n + 0.5) / across;
    return s >= 0.5 ? (4 * s * s - 1) / 3 : (1 - 4 * (1 - s) * (1 - s)) / 3;
  };
  const [u, v] = [onFace(i), onFace(j)];
  const [x, y, z] = [
    [1, u, v],
    [-u, 1, v],
    [-u, -v, 1],
    [-1, -v, -u],
    [v, -1, -u],
    [v, u, -1],
  ][face];
  const degrees = 180 / Math.PI;
  return placeAt(Math.atan2(z, Math.hypot(x, y)) * degrees, Math.atan2(y, x) * degrees);
}

const LINK =
  /^https?:\/\/(?:(?:www\.|maps\.)?google\.[a-z.]+\/(?:maps\b|\?)|maps\.app\.goo\.gl\/|goo\.gl\/maps\/)/i;
const NUMBER = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const EXACT = [
  new RegExp(`!3d${NUMBER}!4d${NUMBER}`),
  new RegExp(String.raw`/maps/(?:search|place)/${NUMBER},[\s+]*${NUMBER}(?=[/?&]|$)`),
  new RegExp(String.raw`[?&](?:q|query)=${NUMBER},[\s+]*${NUMBER}(?=&|$)`),
];
const ABOUT = new RegExp(`/@${NUMBER},${NUMBER},`);
const ID = /0x([0-9a-f]{1,16}):0x[0-9a-f]+/i;

/** Where a link to Google Maps leads to, as far as it says. */
export function linkPlace(link: string): (At & { isExact: boolean }) | null {
  let url = link;
  try {
    url = decodeURIComponent(link);
  } catch {
    // A sign that isn't one: as it is, then.
  }
  const at = (form: RegExp): At | null => {
    const found = form.exec(url);
    return found && placeAt(Number(found[1]), Number(found[2]));
  };
  for (const form of EXACT) {
    const exact = at(form);
    if (exact) return { ...exact, isExact: true };
  }
  const id = ID.exec(url);
  const about = (id && squareMiddle(id[1])) ?? at(ABOUT);
  return about && { ...about, isExact: false };
}

/** The places of a list's table; null when no row of it has a link to Google Maps. */
export function readList(text: string, list: string): Found | null {
  const rows = cells(text.replace(/^\uFEFF/, ""), ",").flatMap((row) => {
    const link = row.find((cell, n) => n > 0 && LINK.test(cell));
    return link === undefined ? [] : [{ name: line(row[0], NAME_MOST), at: linkPlace(link) }];
  });
  if (rows.length === 0) return null;
  const name = line(list, LIST_MOST);
  return {
    places: rows.flatMap(({ name: title, at }) => (at ? [{ name: title, list: name, ...at }] : [])),
    unplaced: rows.filter(({ at }) => at === null).length,
  };
}

/** The starred places; null when the file is something else. */
export function readStarred(raw: unknown): Found | null {
  if (!isRecord(raw) || !Array.isArray(raw.features)) return null;
  const found: Found = { places: [], unplaced: 0 };
  for (const one of raw.features as unknown[]) {
    if (!isRecord(one) || !isRecord(one.properties)) continue;
    const of = one.properties;
    const link = of.google_maps_url ?? of["Google Maps URL"];
    const isReview = Object.keys(of).some((key) => /review|rating/i.test(key));
    if (typeof link !== "string" || isReview) continue;
    const told = of.location ?? of.Location;
    // Google says that this is a list, and gives one alone.
    const about: unknown = Array.isArray(told) ? told[0] : told;
    const known = isRecord(about) ? about : {};
    const spot = isRecord(one.geometry) ? one.geometry.coordinates : null;
    const [lon, lat] = Array.isArray(spot) ? (spot as unknown[]).map(Number) : [];
    const exact = placeAt(lat, lon);
    const at = exact ? { ...exact, isExact: true } : linkPlace(link);
    if (!at) {
      found.unplaced += 1;
      continue;
    }
    const names = [known.name, known["Business Name"], of.Title, known.address, known.Address];
    const name = names.map((n) => line(n, NAME_MOST)).find((n) => n !== "") ?? "";
    found.places.push({ name, list: "", ...at });
  }
  return found.places.length + found.unplaced > 0 ? found : null;
}

function json(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function readOne(path: string, text: string): Found | null {
  const name = fileName(path);
  return /\.csv$/i.test(name)
    ? readList(text, name.replace(/\.csv$/i, ""))
    : readStarred(json(text));
}

/** Beside a photo its file is called after it, "IMG_1.jpg.json". */
const isWanted = (path: string): boolean => /^[^.]+\.json$|\.csv$/i.test(fileName(path));

/** The saved places in the files a person chose, or in words (`SavedError`) why there are none. */
export async function readSaved(files: readonly File[]): Promise<Found> {
  const parts: Found[] = [];
  const take = (found: Found | null) => {
    if (found) parts.push(found);
  };
  for (const file of files) {
    if (/\.t(?:ar\.)?gz$/i.test(file.name)) throw new SavedError(TGZ);
    if (!/\.zip$/i.test(file.name)) {
      if (file.size <= FILE_MOST) take(readOne(file.name, await file.text()));
      continue;
    }
    try {
      for (const entry of await zipEntries(file, isWanted)) {
        const text = await zipText(file, entry, FILE_MOST);
        if (text !== null) take(readOne(entry.name, text));
      }
    } catch (error) {
      throw error instanceof ZipError ? new SavedError(BROKEN) : error;
    }
  }
  if (parts.length === 0) throw new SavedError(NOTHING);
  return {
    places: parts.flatMap(({ places }) => places),
    unplaced: parts.reduce((sum, { unplaced }) => sum + unplaced, 0),
  };
}

/** What there was with what was found: a list that is in the files takes the place of the one from before. */
export function withFound(
  before: readonly SavedPlace[],
  found: readonly SavedPlace[],
): SavedPlace[] {
  const lists = new Set(found.map(({ list }) => list));
  const all = new Map<string, SavedPlace>();
  for (const one of [...before.filter(({ list }) => !lists.has(list)), ...found]) {
    all.set([one.list, one.name, one.lat, one.lon].join("\n"), one);
  }
  return [...all.values()];
}

/** The lists there are, the starred places first and then by their names. */
export const listsOf = (places: readonly SavedPlace[]): string[] =>
  [...new Set(places.map(({ list }) => list))].sort((a, b) => a.localeCompare(b));

export const listName = (list: string): string => (list === "" ? say("Starred places") : list);

// --- how they are kept ------------------------------------------------------------------------------

// Each list's name once, and a place as five short values: thousands of them have to fit in one call to PM.

/** To a metre. */
const rounded = (n: number): number => Math.round(n * 1e5) / 1e5;

export function toStored(places: readonly SavedPlace[]): unknown {
  const lists = listsOf(places);
  const number = new Map(lists.map((list, n) => [list, n]));
  return {
    v: 1,
    lists,
    places: places.map(({ name, list, lat, lon, isExact }) => [
      name,
      number.get(list),
      rounded(lat),
      rounded(lon),
      isExact ? 1 : 0,
    ]),
  };
}

export function fromStored(raw: unknown): SavedPlace[] {
  if (!isRecord(raw) || !Array.isArray(raw.lists) || !Array.isArray(raw.places)) return [];
  const lists = raw.lists as unknown[];
  return (raw.places as unknown[]).slice(0, PLACES_MOST).flatMap((one) => {
    if (!Array.isArray(one)) return [];
    const [name, list, lat, lon, exact] = one as unknown[];
    const at = typeof lat === "number" && typeof lon === "number" ? placeAt(lat, lon) : null;
    const listed = typeof list === "number" ? lists[list] : undefined;
    return at && typeof name === "string" && typeof listed === "string"
      ? [{ name, list: listed, ...at, isExact: exact === 1 }]
      : [];
  });
}
