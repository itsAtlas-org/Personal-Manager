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
import type { Day } from "../trips/types";

/** Somebody was here on this day. */
export interface Moment {
  day: Day;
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

export interface Found {
  moments: Moment[];
  flights: Flown[];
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
    return taken === null ? null : { day: taken.day, at, key: `${seconds} ${at.join(" ")}` };
  }
  return null;
}

// ---- Timeline ----------------------------------------------------------------------------------------

/** The day and time on the clock there: what is written before the offset, or worked out when it is UTC. */
function clock(raw: unknown, at: Position): { day: Day; time: string } | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(raw);
  if (!m) return null;
  if (raw.endsWith("Z")) return clockAt(Date.parse(raw) / 1000, at[0]);
  return isDay(m[1]) ? { day: m[1], time: m[2] } : null;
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

const isFlying = (type: unknown): boolean =>
  typeof type === "string" && type.toUpperCase().replace(/^IN_/, "") === "FLYING";

/** A long stay is a day in each of its places, up to a year of them. */
const DAYS_MOST = 366;

function stayed(into: Found, at: Position | null, from: unknown, to: unknown) {
  if (at === null) return;
  const [first, last] = [clock(from, at), clock(to, at)];
  if (first === null) return;
  let day = first.day;
  for (let n = 0; n < DAYS_MOST; n += 1) {
    into.moments.push({ day, at, key: `${day} ${at.join(" ")}` });
    if (last === null || day >= last.day) return;
    day = addDays(day, 1);
  }
}

function moved(into: Found, type: unknown, a: Position | null, b: Position | null, from: unknown) {
  if (a === null || b === null || !isFlying(type)) return;
  const left = clock(from, a);
  if (left === null) return;
  into.flights.push({ day: left.day, time: left.time, from: a, to: b });
}

/** Whatever a Timeline file holds, or null when it is none. */
export function timeline(raw: unknown): Found | null {
  const found: Found = { moments: [], flights: [] };
  const old = isFields(raw) ? raw.timelineObjects : undefined;
  if (Array.isArray(old)) {
    for (const item of old as unknown[]) {
      const visit = fields(fields(item).placeVisit);
      const span = fields(visit.duration);
      stayed(found, scaled(visit.location), span.startTimestamp, span.endTimestamp);
      const move = fields(fields(item).activitySegment);
      const [a, b] = [scaled(move.startLocation), scaled(move.endLocation)];
      moved(found, move.activityType, a, b, fields(move.duration).startTimestamp);
    }
    return found;
  }
  const segments = isFields(raw) ? raw.semanticSegments : raw;
  if (!Array.isArray(segments)) return null;
  let known = isFields(raw);
  for (const item of segments as unknown[]) {
    const { startTime, endTime, visit, activity } = fields(item);
    if (isFields(visit)) {
      known = true;
      stayed(found, written(fields(visit.topCandidate).placeLocation), startTime, endTime);
    } else if (isFields(activity)) {
      known = true;
      const type = fields(activity.topCandidate).type;
      moved(found, type, written(activity.start), written(activity.end), startTime);
    }
  }
  return known || segments.length === 0 ? found : null;
}
