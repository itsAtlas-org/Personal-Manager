// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the person ticked in PM's list of flights, trains and stays, as `bookings.picked` carries it. It is a
// calendar's or a mail's own text, so nothing in it is taken for more than text here; `guess.ts` makes sense
// of it.

import { isDay, isTime } from "../trips/days";
import type { Day } from "../trips/types";

/** What a mail said of its booking, each "" where it said nothing. */
export interface Booked {
  number: string;
  reference: string;
  start: Stop;
  end: Stop;
  hotel: string;
  town: string;
  country: string;
}

export interface Stop {
  name: string;
  /** An airport's three letters. */
  code: string;
}

export interface Picked {
  kind: "flight" | "train" | "stay";
  title: string;
  /** The event's place, "" when it has none. For a flight that Gmail made that is where it leaves from. */
  place: string;
  from: Day;
  to: Day;
  /** When it leaves, there, as `HH:MM`, or "" for an event of whole days. */
  time: string;
  /** Null for one out of the calendar, which has only its words. */
  booked: Booked | null;
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const words = (v: unknown): string => (typeof v === "string" ? v : "");
const stop = (v: unknown): Stop =>
  isFields(v) ? { name: words(v.name), code: words(v.code) } : { name: "", code: "" };

function readBooked(raw: unknown): Booked | null {
  if (!isFields(raw)) return null;
  const { number, reference, start, end, hotel, town, country } = raw;
  return {
    ...{ number: words(number), reference: words(reference) },
    ...{ start: stop(start), end: stop(end) },
    ...{ hotel: words(hotel), town: words(town), country: words(country) },
  };
}

function readOne(raw: unknown): Picked | null {
  if (!isFields(raw) || !isFields(raw.from) || !isFields(raw.to)) return null;
  const { kind, title, place } = raw;
  if (kind !== "flight" && kind !== "train" && kind !== "stay") return null;
  const [from, to] = [raw.from.day, raw.to.day];
  if (typeof title !== "string" || !isDay(from) || !isDay(to) || to < from) return null;
  return {
    kind,
    title,
    place: words(place),
    from,
    to,
    time: isTime(raw.from.time) ? raw.from.time : "",
    booked: readBooked(raw.booked),
  };
}

/** One message of them, without what isn't one, and whether it was the last. */
export function readPicked(payload: unknown): { picked: Picked[]; last: boolean } {
  if (!isFields(payload) || !Array.isArray(payload.bookings)) return { picked: [], last: true };
  return {
    picked: payload.bookings.flatMap((raw: unknown) => readOne(raw) ?? []),
    last: payload.last !== false,
  };
}
