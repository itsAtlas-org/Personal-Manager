// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading back what PM's storage holds. It can be from another version of this mod, or from a backup
// that was changed, so nothing in it is trusted: a value whose outside is wrong, or an item that isn't
// what it should be, makes the whole of it "unreadable", and the store then leaves it alone. Dropping only
// the bad item would lose it at the next save.

import { isCountry } from "../places/world";
import { isDay, isTime } from "./days";
import { tidyLine } from "./line";
import type {
  End,
  Journey,
  JourneyDraft,
  Means,
  Paper,
  Place,
  Stay,
  StayDraft,
  Trip,
  TripDraft,
} from "./types";

export type Read<T> = { kind: "none" } | { kind: "ok"; value: T } | { kind: "unreadable" };

export const NAME_MOST = 80;
export const NOTE_MOST = 500;
export const NUMBER_MOST = 20;
export const REFERENCE_MOST = 40;
/** More than a lifetime of them, and few enough for one value of PM's storage. */
export const TRIPS_MOST = 1000;
/** Of journeys, and of places, in one trip. */
export const PARTS_MOST = 100;
/** Of documents in one trip. */
export const PAPERS_MOST = 100;
const TITLE_MOST = 200;

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const MEANS: ReadonlySet<unknown> = new Set<Means>(["flight", "train", "coach", "ferry", "car"]);
const isMeans = (v: unknown): v is Means => MEANS.has(v);

/** A line of the person's own words, tidied. Null when it isn't text. */
const line = (v: unknown, most: number): string | null =>
  typeof v === "string" ? tidyLine(v, most) : null;

function readPlace(raw: unknown): Place | null {
  if (!isFields(raw) || !isCountry(raw.country)) return null;
  const town = line(raw.town, NAME_MOST);
  return town === null || town === "" ? null : { town, country: raw.country };
}

function readEnd(raw: unknown): End | null {
  const place = readPlace(raw);
  if (place === null || !isFields(raw)) return null;
  const code = raw.airport;
  if (code !== null && (typeof code !== "string" || !/^[A-Z0-9]{3}$/.test(code))) return null;
  return { ...place, airport: code };
}

/** A draft with its words tidied, or null when it isn't one to keep. */
export function readJourney(raw: unknown): JourneyDraft | null {
  if (!isFields(raw) || !isMeans(raw.by) || !isDay(raw.day) || !isTime(raw.time)) return null;
  const from = readEnd(raw.from);
  const to = readEnd(raw.to);
  const number = line(raw.number, NUMBER_MOST);
  const reference = line(raw.reference, REFERENCE_MOST);
  if (from === null || to === null || number === null || reference === null) return null;
  return { by: raw.by, day: raw.day, time: raw.time, from, to, number, reference };
}

export function readStay(raw: unknown): StayDraft | null {
  const place = readPlace(raw);
  if (place === null || !isFields(raw)) return null;
  const { from, to } = raw;
  const where = line(raw.where, NAME_MOST);
  const reference = line(raw.reference, REFERENCE_MOST);
  if (!isDay(from) || !isDay(to) || to < from || where === null || reference === null) return null;
  return { ...place, from, to, where, reference };
}

export function readTripDraft(raw: unknown): TripDraft | null {
  if (!isFields(raw)) return null;
  const { from, to } = raw;
  const name = line(raw.name, NAME_MOST);
  const note = line(raw.note, NOTE_MOST);
  if (!isDay(from) || !isDay(to) || to < from || name === null || note === null) return null;
  return { name, from, to, note };
}

/** A document's key and title, or null when it isn't one to keep. */
export function readPaper(raw: unknown): Paper | null {
  if (!isFields(raw) || typeof raw.key !== "string" || !/^[0-9a-f]{32}$/.test(raw.key)) return null;
  const title = line(raw.title, TITLE_MOST);
  return title === null ? null : { key: raw.key, title: title === "" ? "Untitled" : title };
}

function readPapers(raw: unknown): Paper[] | null {
  // Travel before 1.5.0 kept none.
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > PAPERS_MOST) return null;
  const papers = raw.flatMap((item: unknown) => readPaper(item) ?? []);
  const once = new Set(papers.map((paper) => paper.key)).size === raw.length;
  return once ? papers : null;
}

const isId = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9-]{1,64}$/.test(v);

/** A list of things with ids of their own, or null when one of them isn't what it should be. */
function readParts<D>(
  raw: unknown,
  most: number,
  read: (raw: unknown) => D | null,
): (D & { id: string })[] | null {
  if (!Array.isArray(raw) || raw.length > most) return null;
  const ids = new Set<string>();
  const parts: (D & { id: string })[] = [];
  for (const item of raw as unknown[]) {
    const draft = read(item);
    const id = isFields(item) ? item.id : null;
    if (draft === null || !isId(id) || ids.has(id)) return null;
    ids.add(id);
    parts.push({ ...draft, id });
  }
  return parts;
}

function readOne(raw: unknown): Omit<Trip, "id"> | null {
  const draft = readTripDraft(raw);
  if (draft === null || !isFields(raw)) return null;
  const stays: Stay[] | null = readParts(raw.stays, PARTS_MOST, readStay);
  const journeys: Journey[] | null = readParts(raw.journeys, PARTS_MOST, readJourney);
  const papers = readPapers(raw.papers);
  if (stays === null || journeys === null || papers === null) return null;
  return { ...draft, stays, journeys, papers };
}

export function readTrips(raw: unknown): Read<readonly Trip[]> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || raw.v !== 1) return { kind: "unreadable" };
  const items = readParts(raw.items, TRIPS_MOST, readOne);
  return items === null ? { kind: "unreadable" } : { kind: "ok", value: items };
}

export const writeTrips = (items: readonly Trip[]): unknown => ({ v: 1, items });

export interface Settings {
  home: string | null;
}

export function readSettings(raw: unknown): Read<Settings> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || raw.v !== 1) return { kind: "unreadable" };
  if (raw.home !== null && !isCountry(raw.home)) return { kind: "unreadable" };
  return { kind: "ok", value: { home: raw.home } };
}

export const writeSettings = ({ home }: Settings): unknown => ({ v: 1, home });
