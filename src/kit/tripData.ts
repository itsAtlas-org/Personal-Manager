// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// When the person was away and in which town, from one mod of Atlas's to another (mod API 1.22): the names, the shapes
// and the strict reader. Travel leaves it, Health puts their days beside it. First-party only, and outside the mod
// API's stability promise. `tests/trip-data-fixtures.json` holds the examples that the reader here and PM's Rust side
// (`src-tauri/src/mods/api/trip_calls.rs`) must both agree with.
//
// Towns and days, never an exact place, and no day at home.

/** To leave the trips, and to read what was left. Neither gives the other. */
export const TRIPS_SHARE_PERMISSION = "trips.share";
export const TRIPS_READ_PERMISSION = "trips.read";

export const TRIP_CALL = {
  /** Leave them, in place of the ones before ([`TripsLeft`]). Empty lists take them away. */
  set: "trips.set",
  /** What the person's other mods left. */
  read: "trips.read",
} as const;

/** PM refuses more than this whole. */
export const TRIP_LIMITS = { trips: 1000, towns: 5000, nameChars: 120 } as const;

/** Days are `2026-03-01`, and `to` is the last one, in it. */
export interface TripDays {
  name: string;
  from: string;
  to: string;
}

/** Days in a row that were spent mostly in one town away from home. */
export interface TownDays {
  town: string;
  /** An ISO 3166 code of two letters. */
  country: string;
  from: string;
  to: string;
}

export interface TripsLeft {
  trips: readonly TripDays[];
  /** In the order of their days, and never two for one day. */
  towns: readonly TownDays[];
}

/** One of `trips.read`, and which mod left it. */
export interface TripsOfMod extends TripsLeft {
  mod: string;
}

/** PM answered, but not in the shape above. Its text repeats nothing of the answer. */
export class TripsAnswerError extends Error {
  constructor() {
    super("PM's answer to trips.read wasn't in the shape it promises");
    this.name = "TripsAnswerError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v);

function readStretch(raw: unknown): { raw: Record<string, unknown>; from: string; to: string } {
  if (!isRecord(raw) || !isDay(raw.from) || !isDay(raw.to) || raw.to < raw.from) {
    throw new TripsAnswerError();
  }
  return { raw, from: raw.from, to: raw.to };
}

function readTrip(value: unknown): TripDays {
  const { raw, from, to } = readStretch(value);
  if (typeof raw.name !== "string") throw new TripsAnswerError();
  return { name: raw.name, from, to };
}

function readTown(value: unknown): TownDays {
  const { raw, from, to } = readStretch(value);
  if (typeof raw.town !== "string" || typeof raw.country !== "string") throw new TripsAnswerError();
  return { town: raw.town, country: raw.country, from, to };
}

/** `trips.read`'s answer. */
export function readTripsAnswer(value: unknown): TripsOfMod[] {
  if (!isRecord(value) || !Array.isArray(value.left)) throw new TripsAnswerError();
  return value.left.map((one: unknown): TripsOfMod => {
    if (!isRecord(one) || typeof one.mod !== "string") throw new TripsAnswerError();
    if (!Array.isArray(one.trips) || !Array.isArray(one.towns)) throw new TripsAnswerError();
    return { mod: one.mod, trips: one.trips.map(readTrip), towns: one.towns.map(readTown) };
  });
}
