// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading back what PM's storage holds. It can be from another version of this mod, or from a backup
// that was changed, so nothing in it is trusted: a value whose outside is wrong, or an item that isn't
// what it should be, makes the whole of it "unreadable", and the store then leaves it alone. Dropping only
// the bad item would lose it at the next save.

import { AMOUNT_MOST, isCurrency } from "../../../../src/kit/lib/money";
import { isCountry } from "../places/world";
import { isCategory } from "./costs";
import { isDay, isTime, wholeOf } from "./days";
import { kindFrom } from "./kinds";
import { tidyLine, tidyLines } from "./line";
import type {
  Cost,
  CostDraft,
  Day,
  Detail,
  End,
  Journey,
  JourneyDraft,
  Known,
  Means,
  Paper,
  Place,
  Rates,
  Stay,
  StayDraft,
  Trip,
  TripDraft,
} from "./types";

export type Read<T> = { kind: "none" } | { kind: "ok"; value: T } | { kind: "unreadable" };

export const NAME_MOST = 80;
/** A few pages, over several lines. */
export const NOTE_MOST = 10_000;
export const KIND_MOST = 40;
export const PEOPLE_MOST = 9999;
export const NUMBER_MOST = 20;
export const REFERENCE_MOST = 40;
/** More than a lifetime of them, and few enough for one value of PM's storage. */
export const TRIPS_MOST = 1000;
/** Of journeys, and of places, in one trip. */
export const PARTS_MOST = 100;
/** Of documents in one trip. */
export const PAPERS_MOST = 100;
/** Of costs in one trip. */
export const COSTS_MOST = 500;
/** What a cost was for, in words. */
export const WHAT_MOST = 200;
/** Of details in one trip, and how long the name and the value of one may be. */
export const DETAILS_MOST = 50;
export const DETAIL_NAME_MOST = 60;
export const DETAIL_VALUE_MOST = 300;
const TITLE_MOST = 200;

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const MEANS: ReadonlySet<unknown> = new Set<Means>(["flight", "train", "coach", "ferry", "car"]);
const isMeans = (v: unknown): v is Means => MEANS.has(v);

/** A line of the person's own words, tidied. Null when it isn't text. */
const line = (v: unknown, most: number): string | null =>
  typeof v === "string" ? tidyLine(v, most) : null;

const isDayOrNone = (v: unknown): v is Day | "" => v === "" || isDay(v);

/** Two days, the second not before the first, or neither. */
const isSpan = (from: unknown, to: unknown): boolean =>
  isDayOrNone(from) && isDayOrNone(to) && (from === "") === (to === "") && from <= to;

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
  if (!isFields(raw) || !isMeans(raw.by) || !isDayOrNone(raw.day) || !isTime(raw.time)) return null;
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
  const { from, to } = raw as { from: Day | ""; to: Day | "" };
  const where = line(raw.where, NAME_MOST);
  const reference = line(raw.reference, REFERENCE_MOST);
  if (!isSpan(from, to) || where === null || reference === null) return null;
  return { ...place, from, to, where, reference };
}

const KNOWN: ReadonlySet<unknown> = new Set<Known>(["day", "month", "year", "none"]);
const isKnown = (v: unknown): v is Known => KNOWN.has(v);

export const isPeople = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= PEOPLE_MOST;

export function readDetail(raw: unknown): Detail | null {
  if (!isFields(raw)) return null;
  const name = line(raw.name, DETAIL_NAME_MOST);
  const value = line(raw.value, DETAIL_VALUE_MOST);
  return name === null || value === null || (name === "" && value === "") ? null : { name, value };
}

function readDetails(raw: unknown): Detail[] | null {
  if (!Array.isArray(raw) || raw.length > DETAILS_MOST) return null;
  const details = raw.flatMap((item: unknown) => readDetail(item) ?? []);
  return details.length === raw.length ? details : null;
}

export function readCost(raw: unknown): CostDraft | null {
  if (!isFields(raw) || !isCategory(raw.category) || !isCurrency(raw.currency)) return null;
  const { category, currency, amount } = raw;
  const what = line(raw.what, WHAT_MOST);
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || what === null) return null;
  return amount < 0 || amount > AMOUNT_MOST ? null : { category, amount, currency, what };
}

/** Travel before 1.10.0 kept neither a kind nor people nor details, and knew every trip's days. */
export function readTripDraft(raw: unknown): TripDraft | null {
  if (!isFields(raw)) return null;
  const { known = "day", kind: said = "", people = null, details: list = [] } = raw;
  const { from, to } = raw as { from: Day | ""; to: Day | "" };
  const name = line(raw.name, NAME_MOST);
  const note = typeof raw.note === "string" ? tidyLines(raw.note, NOTE_MOST) : null;
  const kind = line(said, KIND_MOST);
  const details = readDetails(list);
  if (name === null || note === null || kind === null || details === null) return null;
  if (!isKnown(known) || !isSpan(from, to) || (from === "") !== (known === "none")) return null;
  if (people !== null && !isPeople(people)) return null;
  const whole = known === "month" || known === "year";
  return {
    name,
    from: whole ? wholeOf(from, known).from : from,
    to: whole ? wholeOf(to, known).to : to,
    known,
    kind: kindFrom(kind),
    people,
    note,
    details,
  };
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

/** All of a trip but its id. */
export function readOne(raw: unknown): Omit<Trip, "id"> | null {
  const draft = readTripDraft(raw);
  if (draft === null || !isFields(raw)) return null;
  const stays: Stay[] | null = readParts(raw.stays, PARTS_MOST, readStay);
  const journeys: Journey[] | null = readParts(raw.journeys, PARTS_MOST, readJourney);
  const papers = readPapers(raw.papers);
  const costs: Cost[] | null = readParts(raw.costs ?? [], COSTS_MOST, readCost);
  if (stays === null || journeys === null || papers === null || costs === null) return null;
  return { ...draft, stays, journeys, papers, costs };
}

export function readTrips(raw: unknown): Read<readonly Trip[]> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || (raw.v !== 1 && raw.v !== 2)) return { kind: "unreadable" };
  const items = readParts(raw.items, TRIPS_MOST, readOne);
  return items === null ? { kind: "unreadable" } : { kind: "ok", value: items };
}

/** Version 2, since Travel before 1.10.0 would drop what it doesn't know at its next change. It leaves this alone. */
export const writeTrips = (items: readonly Trip[]): unknown => ({ v: 2, items });

export interface Settings {
  /** Null for every country counts, and undefined while the person hasn't said. */
  home: string | null | undefined;
  rates: Rates | null;
}

/** More currencies than there are. */
const RATES_MOST = 300;

function readRates(raw: unknown): Rates | null | undefined {
  if (raw === null) return null;
  if (!isFields(raw) || !isCurrency(raw.into) || !isFields(raw.worth)) return undefined;
  const all = Object.entries(raw.worth);
  const good = all.every(
    ([currency, rate]) =>
      isCurrency(currency) && typeof rate === "number" && Number.isFinite(rate) && rate > 0,
  );
  if (!good || all.length > RATES_MOST) return undefined;
  return { into: raw.into, worth: raw.worth as Record<string, number> };
}

export function readSettings(raw: unknown): Read<Settings> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || (raw.v !== 1 && raw.v !== 2)) return { kind: "unreadable" };
  const { home } = raw;
  const rates = readRates(raw.rates ?? null);
  const unsaid = home === undefined && raw.v === 2;
  if ((!unsaid && home !== null && !isCountry(home)) || rates === undefined) {
    return { kind: "unreadable" };
  }
  return { kind: "ok", value: { home: home as string | null | undefined, rates } };
}

export const writeSettings = ({ home, rates }: Settings): unknown => ({
  v: 2,
  ...(home === undefined ? {} : { home }),
  rates,
});
