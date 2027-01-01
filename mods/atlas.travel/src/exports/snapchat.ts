// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where somebody was, out of Snapchat's data export ("My Data", with "Export JSON Files" on). Snapchat doesn't
// say what is in it, so this takes what it knows and leaves the rest.
//
// - `location_history.json`: `Location History`, each a pair of a time and a place, or an object with the two
//   as `Time` and `Latitude, Longitude`. A place can be written with how sure it is, "38.71 ± 12.5, -9.14 ± 12.5".
// - `memories_history.json`: `Saved Media`, each with its `Date` and, when it was kept, its `Location`,
//   "Latitude, Longitude: 38.71, -9.14". 0, 0 stands for no place.
//
// The towns it lists without a day ("Frequent Locations") say nothing about when, so they aren't read.

import type { Position } from "../places/world";
import { clockAt, type Moment } from "./moments";

/** What a Snapchat export's two files with places say. */
export interface SnapchatPlaces {
  moments: Moment[];
  /** How many memories there were, with or without a place. */
  memories: number;
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether a file of a zip is one of the two. */
export const isSnapchatFile = (name: string): boolean =>
  /(?:^|\/)(?:location|memories)_history\.json$/i.test(name);

/** "2026-12-01 10:00:00 UTC", or with slashes, in seconds. */
function seconds(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const m =
    /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?\s*(?:UTC|Z)?$/.exec(
      raw.trim(),
    );
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  // `Date` makes the 31st of June the 1st of July.
  const real = time.getUTCMonth() === month - 1 && time.getUTCDate() === day && hour < 24;
  return real ? time.getTime() / 1000 : null;
}

const NUMBER = String.raw`(-?\d+(?:\.\d+)?)\s*°?(?:\s*±\s*\d+(?:\.\d+)?)?`;
const PLACE = new RegExp(
  String.raw`^(?:Latitude,\s*Longitude:)?\s*${NUMBER}\s*,\s*${NUMBER}\s*$`,
  "i",
);

function position(raw: unknown): Position | null {
  const m = typeof raw === "string" ? PLACE.exec(raw.trim()) : null;
  if (!m) return null;
  const [north, east] = [Number(m[1]), Number(m[2])];
  if (Math.abs(north) > 90 || Math.abs(east) > 180) return null;
  return north === 0 && east === 0 ? null : [east, north];
}

/** The key is the moment itself, so the same one in two exports counts once. */
function moment(time: unknown, place: unknown): Moment | null {
  const [at, when] = [position(place), seconds(time)];
  if (at === null || when === null) return null;
  const there = clockAt(when, at[0]);
  return there && { day: there.day, at, key: `${when} ${at.join(" ")}` };
}

const list = (raw: unknown): unknown[] => (Array.isArray(raw) ? (raw as unknown[]) : []);

/** The places of one of the two files, or null when it is something else. */
export function snapchatPlaces(raw: unknown): SnapchatPlaces | null {
  if (!isFields(raw)) return null;
  const [visits, media] = [raw["Location History"], raw["Saved Media"]];
  if (!Array.isArray(visits) && !Array.isArray(media)) return null;
  const moments = [
    ...list(visits).map((v) =>
      Array.isArray(v)
        ? moment(v[0], v[1])
        : isFields(v)
          ? moment(v.Time ?? v.Date, v["Latitude, Longitude"] ?? v.Location)
          : null,
    ),
    ...list(media).map((m) => (isFields(m) ? moment(m.Date, m.Location) : null)),
  ];
  return {
    moments: moments.filter((m): m is Moment => m !== null),
    memories: list(media).length,
  };
}
