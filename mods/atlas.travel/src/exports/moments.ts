// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Google's exports say about where somebody was. Nobody promises what is in them, so each reader takes
// what it knows and leaves the rest: a file it can't make sense of gives nothing.
//
// - Google Photos (Takeout): a small JSON file beside each picture, with `photoTakenTime` in seconds and
//   `geoData`, or `geoDataExif` when only the camera knew the place. 0, 0 stands for no place.
// - Timeline from an Android phone: `semanticSegments`, with places as "38.7100000°, -9.1400000°".
// - Timeline from an iPhone: a list of the same things, with places as "geo:38.710000,-9.140000".
// - Timeline from Takeout, until 2024: `timelineObjects`, with places in ten millionths of a degree.

import type { Position } from "../places/world";
import { addDays, isDay } from "../trips/days";
import type { Day, Means } from "../trips/types";

/** Somebody was here on this day. */
export interface Moment {
  day: Day;
  /** The clock there, as `HH:MM`. Left out when only the day says something. */
  time?: string;
  at: Position;
  /** What it was counted from, so that the same one in two files counts once. */
  key: string;
}

/** Somebody flew. */
export interface Flown {
  day: Day;
  /** When it left, `HH:MM`, or "". */
  time: string;
  from: Position;
  to: Position;
}

/** Where somebody was in most of a night, the one that begins on `day`: only Timeline knows that. */
export interface Slept {
  day: Day;
  /** Null for on the way, in the air or on a train. */
  at: Position | null;
  minutes: number;
}

/** Somebody went by something other than a plane. Both times are minutes on the clock there. */
export interface Move {
  by: Exclude<Means, "flight">;
  from: Position;
  to: Position;
  left: number;
  came: number;
}

export interface Found {
  moments: Moment[];
  flights: Flown[];
  nights?: Slept[];
  moves?: Move[];
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const fields = (v: unknown): Fields => (isFields(v) ? v : {});

function position(north: unknown, east: unknown): Position | null {
  if (typeof north !== "number" || typeof east !== "number") return null;
  if (!(Math.abs(north) <= 90) || !(Math.abs(east) <= 180)) return null;
  return north === 0 && east === 0 ? null : [east, north];
}

// ---- photos ------------------------------------------------------------------------------------------

/** The day and time at a place, from a moment in UTC. By the sun, so it can be an hour or two off a
 *  country's clock: only what was around midnight can land on the day beside it. */
export function clockAt(seconds: number, east: number): { day: Day; time: string } | null {
  const time = (seconds + Math.round(east / 15) * 3600) * 1000;
  // `Date` throws at what it can't hold.
  if (!(Math.abs(time) < 8e15)) return null;
  const text = new Date(time).toISOString();
  const day = text.slice(0, 10);
  return isDay(day) ? { day, time: text.slice(11, 16) } : null;
}

/** The place and day of one picture, or null when its file doesn't say both. */
export function photoMoment(raw: unknown): Moment | null {
  if (!isFields(raw)) return null;
  const stamp = fields(raw.photoTakenTime).timestamp;
  const seconds = typeof stamp === "string" || typeof stamp === "number" ? Number(stamp) : NaN;
  if (!Number.isFinite(seconds)) return null;
  for (const place of [fields(raw.geoData), fields(raw.geoDataExif)]) {
    const at = position(place.latitude, place.longitude);
    if (at === null) continue;
    const taken = clockAt(seconds, at[0]);
    return taken === null ? null : { ...taken, at, key: `${seconds} ${at.join(" ")}` };
  }
  return null;
}

// ---- Timeline ----------------------------------------------------------------------------------------

const HOUR = 60;
const DAY = 24 * HOUR;
/** A clock's offset is never this far from the sun's: such a one is the clock of where the phone was later. */
const OFF_MOST = 4 * HOUR;

/** The minute on the clock there, counted from 1970: as it is written, or from the offset beside it, or by the
 *  sun when it is UTC. */
function minuteOf(raw: unknown, at: Position, offset: unknown): number | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(raw);
  if (!m || !isDay(m[1])) return null;
  const sun = Math.round(at[0] / 15) * HOUR;
  const real = Date.parse(raw) / 60_000;
  if (!Number.isFinite(real)) return null;
  if (typeof offset === "number" && Number.isFinite(offset)) return real + offset;
  if (raw.endsWith("Z")) return real + sun;
  const there = Date.parse(`${m[1]}T${m[2]}:00Z`) / 60_000;
  const off = Math.abs(there - Math.floor(real) - sun) % DAY;
  return Math.min(off, DAY - off) > OFF_MOST ? real + sun : there;
}

/** The day and time of such a minute. */
export function dayAndTime(minute: number): { day: Day; time: string } | null {
  return clockAt(minute * 60, 0);
}

/** "38.71°, -9.14°" or "geo:38.71,-9.14". */
function written(raw: unknown): Position | null {
  const text = isFields(raw) ? raw.latLng : raw;
  if (typeof text !== "string") return null;
  const m = /^(?:geo:)?\s*(-?\d+(?:\.\d+)?)\s*°?\s*,\s*(-?\d+(?:\.\d+)?)\s*°?/.exec(text);
  return m ? position(Number(m[1]), Number(m[2])) : null;
}

/** `{ latitudeE7, longitudeE7 }`. */
function scaled(raw: unknown): Position | null {
  const { latitudeE7: north, longitudeE7: east } = fields(raw);
  if (typeof north !== "number" || typeof east !== "number") return null;
  return position(north / 1e7, east / 1e7);
}

/** What Timeline calls each way of travelling, in capitals and without `IN_`. */
const MEANS: Readonly<Record<string, Means | undefined>> = {
  FLYING: "flight",
  TRAIN: "train",
  RAIL: "train",
  BUS: "coach",
  FERRY: "ferry",
  BOATING: "ferry",
  PASSENGER_VEHICLE: "car",
  VEHICLE: "car",
  CAR: "car",
  TAXI: "car",
  MOTORCYCLING: "car",
};

const meansOf = (type: unknown): Means | null =>
  typeof type === "string"
    ? (MEANS[type.toUpperCase().replace(/\s+/g, "_").replace(/^IN_/, "")] ?? null)
    : null;

/** A long stay is a day in each of its places, up to a year of them. */
const DAYS_MOST = 366;
/** A night is from ten to six. */
const NIGHT_FROM = 22 * HOUR;
const NIGHT_TO = DAY + 6 * HOUR;
/** Somebody who was there for less of it only passed through. */
const SLEPT_LEAST = 2 * HOUR;

/** Say where the nights between two minutes were spent. */
function nights(into: Required<Found>, at: Position | null, from: number, to: number) {
  const first = Math.floor((from - NIGHT_TO) / DAY) + 1;
  for (let n = first; n < first + DAYS_MOST && n * DAY + NIGHT_FROM < to; n += 1) {
    const minutes = Math.min(to, n * DAY + NIGHT_TO) - Math.max(from, n * DAY + NIGHT_FROM);
    const day = dayAndTime(n * DAY)?.day;
    if (minutes >= SLEPT_LEAST && day !== undefined) into.nights.push({ day, at, minutes });
  }
}

interface Times {
  from: unknown;
  to: unknown;
  /** Minutes before or after UTC, where the file says it beside the time. */
  offsets?: readonly [unknown, unknown];
}

function stayed(into: Required<Found>, at: Position | null, { from, to, offsets }: Times) {
  if (at === null) return;
  const [start, end] = [minuteOf(from, at, offsets?.[0]), minuteOf(to, at, offsets?.[1])];
  const first = start === null ? null : dayAndTime(start);
  if (start === null || first === null) return;
  if (end !== null) nights(into, at, start, end);
  const last = end === null ? null : dayAndTime(end);
  let { day } = first;
  for (let n = 0; n < DAYS_MOST; n += 1) {
    into.moments.push({ day, at, key: `${day} ${at.join(" ")}` });
    if (last === null || day >= last.day) return;
    day = addDays(day, 1);
  }
}

function moved(
  into: Required<Found>,
  type: unknown,
  a: Position | null,
  b: Position | null,
  { from, to, offsets }: Times,
) {
  const by = meansOf(type);
  if (by === null || a === null || b === null) return;
  const left = minuteOf(from, a, offsets?.[0]);
  const start = left === null ? null : dayAndTime(left);
  if (left === null || start === null) return;
  const came = minuteOf(to, b, offsets?.[1]);
  if (came !== null) nights(into, null, left, came);
  if (by === "flight") into.flights.push({ ...start, from: a, to: b });
  else into.moves.push({ by, from: a, to: b, left, came: came ?? left });
}

/** Whatever a Timeline file holds, or null when it is none. */
export function timeline(raw: unknown): Required<Found> | null {
  const found: Required<Found> = { moments: [], flights: [], nights: [], moves: [] };
  const old = isFields(raw) ? raw.timelineObjects : undefined;
  if (Array.isArray(old)) {
    const timesOf = (span: unknown): Times => {
      const { startTimestamp: from, endTimestamp: to } = fields(span);
      return { from, to };
    };
    for (const item of old as unknown[]) {
      const visit = fields(fields(item).placeVisit);
      stayed(found, scaled(visit.location), timesOf(visit.duration));
      const move = fields(fields(item).activitySegment);
      const [a, b] = [scaled(move.startLocation), scaled(move.endLocation)];
      moved(found, move.activityType, a, b, timesOf(move.duration));
    }
    return found;
  }
  const segments = isFields(raw) ? raw.semanticSegments : raw;
  if (!Array.isArray(segments)) return null;
  let known = isFields(raw);
  for (const item of segments as unknown[]) {
    const one = fields(item);
    const { startTime: from, endTime: to, visit, activity } = one;
    const offsets = [
      one.startTimeTimezoneUtcOffsetMinutes,
      one.endTimeTimezoneUtcOffsetMinutes,
    ] as const;
    if (isFields(visit)) {
      known = true;
      stayed(found, written(fields(visit.topCandidate).placeLocation), { from, to, offsets });
    } else if (isFields(activity)) {
      known = true;
      const type = fields(activity.topCandidate).type;
      moved(found, type, written(activity.start), written(activity.end), { from, to, offsets });
    }
  }
  return known || segments.length === 0 ? found : null;
}
