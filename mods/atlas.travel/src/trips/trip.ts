// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a trip is made of, worked out from its parts: what it is called, where it goes, how long it takes,
// and which trip a new journey belongs to.

import { mayJoin } from "./cut";
import { addDays, daysBetween, earlier, later, wholeOf } from "./days";
import type { Day, Journey, JourneyDraft, Place, Stay, StayDraft, Trip } from "./types";
import { say, sayList } from "../../../../src/kit/lib/words";

/** A trip with nothing in it but its days. */
export const bareTrip = (from: Day | "", to: Day | ""): Omit<Trip, "id"> => ({
  ...{ name: "", from, to, known: from === "" ? "none" : "day", kind: "", people: null, note: "" },
  ...{ details: [], stays: [], journeys: [], papers: [], costs: [] },
  ...{ budget: null, diary: [], todos: [], cover: "" },
});

const order = (a: Journey, b: Journey): number =>
  a.day < b.day ? -1 : a.day > b.day ? 1 : a.time < b.time ? -1 : a.time > b.time ? 1 : 0;

/** In the order they are made. Those of one day without a time stay as they were added. */
export const inOrder = (journeys: readonly Journey[]): Journey[] => [...journeys].sort(order);

export const staysInOrder = (stays: readonly Stay[]): Stay[] =>
  [...stays].sort((a, b) =>
    a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0,
  );

export type Part =
  | { kind: "journey"; day: Day | ""; journey: Journey }
  | { kind: "stay"; day: Day | ""; stay: Stay };

/** Whether a trip has begun. One that nobody knows the days of is over. */
export const hasBegun = (trip: Pick<Trip, "from">, today: Day): boolean => trip.from <= today;

/** Whether it is over. Of a month or a year there is no saying when in it, so that counts once it begins. */
export const isOver = (trip: Pick<Trip, "from" | "to" | "known">, today: Day): boolean =>
  trip.known === "day" ? trip.to < today : hasBegun(trip, today);

/** All of a trip as it goes: day by day, and the way to a place before the place. */
export function parts(trip: Trip): Part[] {
  const journeys = inOrder(trip.journeys).map((journey): Part => ({
    kind: "journey",
    day: journey.day,
    journey,
  }));
  const stays = staysInOrder(trip.stays).map((stay): Part => ({
    kind: "stay",
    day: stay.from,
    stay,
  }));
  return [...journeys, ...stays].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/** The day of a journey, or the first that its trip may have begun on. */
export const dayOf = (trip: Pick<Trip, "from">, { day }: Pick<Journey, "day">): Day | "" =>
  day === "" ? trip.from : day;

const samePlace = (a: Place, b: Place): boolean => a.country === b.country && a.town === b.town;

export interface Visit extends Place {
  /** The day they got there, and the last one there. "" for both when the trip has no days at all. */
  day: Day | "";
  until: Day | "";
}

/** Where a trip went. The places the person wrote down say it. Without any, it is where the journeys end,
 *  but not where they only changed, and not where they set out from. */
export function visits(trip: Trip): Visit[] {
  if (trip.stays.length > 0) {
    return staysInOrder(trip.stays).map(({ town, country, from, to }) => ({
      town,
      country,
      day: from === "" ? trip.from : from,
      until: to === "" ? trip.to : to,
    }));
  }
  const journeys = inOrder(trip.journeys);
  if (journeys.length === 0) return [];
  const start = journeys[0].from;
  const after = (n: number): Journey | undefined => journeys[n + 1];
  return journeys.flatMap(({ from, to, day }, n) => {
    if (samePlace(to, start)) return [];
    const next = after(n);
    const goesOn =
      next !== undefined &&
      day !== "" &&
      next.day === day &&
      samePlace(next.from, to) &&
      !samePlace(next.to, from);
    const on = dayOf(trip, { day });
    return goesOn ? [] : [{ town: to.town, country: to.country, day: on, until: on }];
  });
}

/** The places of a trip, each town once. */
export function towns(trip: Trip): Place[] {
  const found: Place[] = [];
  for (const { town, country } of visits(trip)) {
    if (!found.some((place) => samePlace(place, { town, country }))) found.push({ town, country });
  }
  return found;
}

/** What it is called: by the person, or by where it goes. */
export function tripName(trip: Trip): string {
  if (trip.name !== "") return trip.name;
  const names = towns(trip).map((p) => p.town);
  if (names.length === 0) return say("A trip");
  if (names.length <= 2) return sayList(names);
  return say("{x}, {x2} and {x3} more", { x: names[0], x2: names[1], x3: names.length - 2 });
}

export const nights = ({ from, to }: { from: string; to: string }): number => daysBetween(from, to);

/** The trip with its days wide enough for all that is in it. One without any has them from what is in it, and one of
 *  a month or a year still has whole ones. */
export function widened(trip: Trip): Trip {
  const { known } = trip;
  const days = [
    ...trip.stays.flatMap((s) => [s.from, s.to]),
    ...trip.journeys.map((j) => j.day),
  ].filter((day) => day !== "");
  if (days.length === 0) return trip;
  const [first, last] = [days.reduce(earlier), days.reduce(later)];
  if (known === "none") return { ...trip, known: "day", from: first, to: last };
  const [from, to] = [earlier(first, trip.from), later(last, trip.to)];
  if (known === "day") return { ...trip, from, to };
  return { ...trip, from: wholeOf(from, known).from, to: wholeOf(to, known).to };
}

/** What days say is only known of a trip that has them. */
export const isExact = (trip: Pick<Trip, "known">): boolean => trip.known === "day";

/** Whether it can be split: it has places one after the other, and all of them have days. */
export const isCuttable = (trip: Trip): boolean =>
  isExact(trip) && trip.stays.length > 1 && trip.stays.every((stay) => stay.from !== "");

/** The trips with days just before and after one, to join it with. */
export function besides(all: readonly Trip[], trip: Trip): Trip[] {
  if (!isExact(trip)) return [];
  const sorted = all
    .filter(isExact)
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1));
  const n = sorted.findIndex(({ id }) => id === trip.id);
  const [before, after] = [sorted[n - 1], sorted[n + 1]] as (Trip | undefined)[];
  return [
    ...(before !== undefined && mayJoin(before, trip) ? [before] : []),
    ...(after !== undefined && mayJoin(trip, after) ? [after] : []),
  ];
}

/** The longest somebody is away between two journeys that are taken for one trip. */
export const AWAY_MOST = 60;

/** The trip a new journey belongs to: the one it falls in, or the day before or after; or else the last one
 *  that ended where it sets out from and hasn't come home yet. Null when it begins a trip of its own. */
export function tripOf(all: readonly Trip[], { day, from }: JourneyDraft): Trip | null {
  if (day === "") return null;
  const trips = all.filter(isExact);
  const near = trips.filter((t) => addDays(t.from, -1) <= day && day <= addDays(t.to, 1));
  // Of two that touch, the one whose days it is in.
  const inside = near.find((t) => t.from <= day && day <= t.to);
  if (inside) return inside;
  if (near.length > 0) return near[0];
  const open = trips.filter((t) => {
    const journeys = inOrder(t.journeys);
    if (journeys.length === 0) return false;
    const last = journeys[journeys.length - 1];
    return (
      t.to < day && daysBetween(t.to, day) <= AWAY_MOST && samePlace(last.to, from) && isAway(t)
    );
  });
  return open.reduce<Trip | null>((best, t) => (best === null || t.to > best.to ? t : best), null);
}

/** Its last journey ended somewhere else than its first began. */
function isAway(trip: Trip): boolean {
  const journeys = inOrder(trip.journeys);
  return journeys.length > 0 && !samePlace(journeys[journeys.length - 1].to, journeys[0].from);
}

/** The trip a new stay belongs to: the one it shares a night with; or one that hadn't come home when the stay
 *  began, on its last day or the day after; or one that sets out from it. Null when it is a trip of its own. */
export function tripOfStay(all: readonly Trip[], { from, to }: StayDraft): Trip | null {
  if (from === "" || to === "") return null;
  const trips = all.filter(isExact);
  return (
    trips.find((t) => t.from < to && from < t.to) ??
    trips.find((t) => t.to <= from && from <= addDays(t.to, 1) && isAway(t)) ??
    trips.find((t) => to <= t.from && t.from <= addDays(to, 1)) ??
    null
  );
}
