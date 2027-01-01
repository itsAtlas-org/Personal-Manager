// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the map in Travel shows of a year, or of all of them: where the person was, how often, and the ways they went.

import type { Seen } from "../exports/seen";
import { spotAt, TOGETHER_KM } from "../exports/nights";
import { flat } from "../map/flat";
import { say } from "../../../../src/kit/lib/words";
import { airport, airportsNamed, fold, townsOfAirports } from "../places/airports";
import { townSpot } from "../places/towns";
import { distance, type Position } from "../places/world";
import { isIn } from "./been";
import { earlier } from "./days";
import { parts, visits } from "./trip";
import type { Day, End, JourneyDraft, LineEnds, Place, Trip, Wish } from "./types";

/** The airports of a town by its own name, and then by the other names it goes by. */
const airportsFor = (words: string) => [
  ...airportsNamed(words).filter(({ town }) => fold(town) === words),
  ...townsOfAirports(words),
];

/** Where a town is: by the list of towns, or else by its airport. Null for a place Travel doesn't know. */
export const placeSpot = (place: Place): Position | null =>
  townSpot(place) ??
  airportsFor(fold(place.town)).find((one) => one.country === place.country)?.at ??
  null;

export interface Town extends Place {
  at: Position;
  /** Days of a trip or of the person's photos that were there. */
  times: number;
}
export interface Way {
  from: Position;
  to: Position;
  times: number;
  /** Nobody said how they got there, only that they were in the one place and then in the other. */
  guessed: boolean;
}
/** An airport where a line ends, and the spot of the town it is for. */
export interface Port {
  at: Position;
  name: string;
  of: Position;
}
/** Where somebody was, for the hotspots: as exactly as they chose to keep it. */
export interface Hot {
  at: Position;
  times: number;
}
export interface Mapped {
  /** The ones with the most first. */
  towns: readonly Town[];
  ways: readonly Way[];
  ports: readonly Port[];
  hot: readonly Hot[];
}

const keyOf = ({ country, town }: Place): string => `${country}:${town}`;

/** An airport this near to a place of the trip is the one for it. */
const AIRPORT_KM = 100;

/** Where a journey begins or ends. */
interface Stop {
  /** The spot of the town it is for, which says what follows on what. */
  at: Position;
  /** Where its line ends: there, or at the airport. */
  drawn: Position;
  /** The town is one of the trip's places. */
  isPlace: boolean;
  port: Port | null;
}

/** Where a journey of the trip begins or ends on the map. A flight does at its airport, unless the person wants all
 *  lines on the dots, and any other journey at the dot: where its station is, nobody said. */
function endsOn(trip: Trip, lines: LineEnds): (end: End, by: JourneyDraft["by"]) => Stop | null {
  const places = visits(trip).flatMap((visit) => {
    const at = placeSpot(visit);
    return at === null ? [] : [{ key: keyOf(visit), at }];
  });
  const dotOf = (end: End, by: JourneyDraft["by"]): [Position, boolean] | null => {
    const same = places.find(({ key }) => key === keyOf(end));
    if (same) return [same.at, true];
    const own = airport(end.airport)?.at ?? placeSpot(end);
    if (own === null) return null;
    let [best, least]: [Position | null, number] = [
      null,
      by === "flight" ? AIRPORT_KM : TOGETHER_KM,
    ];
    for (const { at } of places) {
      const far = distance(own, at);
      if (far <= least) [best, least] = [at, far];
    }
    return best ? [best, true] : [placeSpot(end) ?? own, false];
  };
  return (end, by) => {
    const dot = dotOf(end, by);
    if (dot === null) return null;
    const [at, isPlace] = dot;
    const known = by === "flight" && lines === "airports" ? airport(end.airport) : null;
    if (known === null) return { at, drawn: at, isPlace, port: null };
    const name = say("{name} airport ({code})", { name: known.name, code: known.code });
    return { at, drawn: known.at, isPlace, port: { at: known.at, name, of: at } };
  };
}

const isSpot = (a: Position, b: Position): boolean => a[0] === b[0] && a[1] === b[1];

interface Gone {
  day: Day | "";
  from: Position;
  to: Position;
  guessed: boolean;
  ports: readonly Port[];
}

/** All the ways of a trip, one after the other, with the ones in between that nobody wrote down. None is made up
 *  from home or back: that they came from there by themselves isn't said anywhere. */
function waysOf(trip: Trip, lines: LineEnds): Gone[] {
  const ends = endsOn(trip, lines);
  const ways: Gone[] = [];
  let here: { stop: Stop; day: Day | "" } | null = null;
  const go = (day: Day | "", from: Position, to: Position, ports: readonly (Port | null)[]) => {
    if (isSpot(from, to)) return;
    const guessed = ports.length === 0;
    ways.push({ day, from, to, guessed, ports: ports.flatMap((port) => port ?? []) });
  };
  // Between an airport and its own town nothing is drawn, so what goes on from there begins at the town's dot.
  const spotOf = (stop: Stop): Position => (stop.isPlace ? stop.at : stop.drawn);
  const left = parts(trip);
  while (left.length > 0) {
    // Of several on one day without a time, the one that sets out from here is next.
    const [first] = left;
    const at = here?.stop.at;
    const next = left.findIndex((part) => {
      if (part.kind !== "journey" || part.day !== first.day) return false;
      const from = ends(part.journey.from, part.journey.by);
      return at !== undefined && from !== null && isSpot(from.at, at);
    });
    const [part] = left.splice(first.kind === "journey" && next > 0 ? next : 0, 1);
    const { day } = part;
    const reach = (to: Stop | null) => {
      if (here === null || to === null || here.day === "" || day === "") return;
      if (!isSpot(here.stop.at, to.at)) go(day, spotOf(here.stop), spotOf(to), []);
    };
    if (part.kind === "stay") {
      const at = placeSpot(part.stay);
      const to = at && { at, drawn: at, isPlace: true, port: null };
      reach(to);
      here = to && { stop: to, day };
      continue;
    }
    const { from, to, by } = part.journey;
    const [a, b] = [ends(from, by), ends(to, by)];
    reach(a);
    if (a !== null && b !== null && !isSpot(a.at, b.at))
      go(day, a.drawn, b.drawn, [a.port, b.port]);
    here = b && { stop: b, day };
  }
  return ways;
}

/** The same way there and back, or on several trips, is one line. */
function gatherWays(all: readonly Gone[]): Way[] {
  const ways = new Map<string, Way>();
  for (const { from, to, guessed } of all) {
    const key = [from.join(","), to.join(",")].sort().join(" ");
    const have = ways.get(key);
    if (have) {
      have.times += 1;
      have.guessed &&= guessed;
    } else ways.set(key, { from, to, guessed, times: 1 });
  }
  return [...ways.values()];
}

/** Their airports, each once for each town it is for. */
function gatherPorts(all: readonly Gone[]): Port[] {
  const ports = new Map<string, Port>();
  for (const port of all.flatMap((way) => way.ports)) {
    ports.set(`${port.at.join(",")} ${port.of.join(",")}`, port);
  }
  return [...ports.values()];
}

/** What stands at the ends of the lines, so that none of them ends in nothing: the dots themselves, the airports,
 *  and a small dot where there is neither. */
export function marks<D extends { at: Position }>(
  { ways, ports }: { ways: readonly Way[]; ports: readonly Port[] },
  dots: readonly D[],
): {
  /** With how far away the airports are that belong to it. */
  dots: (D & { ports: readonly number[] })[];
  /** With how far away its dot is, or null when that isn't there. */
  ports: { at: Position; name: string; away: number | null }[];
  ends: Position[];
} {
  const key = (at: Position): string => at.join(",");
  const there = new Set(dots.map(({ at }) => key(at)));
  const reach = new Map<string, number[]>();
  const placed = ports.map(({ at, name, of }) => {
    if (!there.has(key(of))) return { at, name, away: null };
    const [a, b] = [flat(at), flat(of)];
    const across = Math.abs(a[0] - b[0]);
    const away = Math.hypot(Math.min(across, 1 - across), a[1] - b[1]);
    reach.set(key(of), [...(reach.get(key(of)) ?? []), away]);
    return { at, name, away };
  });
  const have = new Set([...there, ...ports.map(({ at }) => key(at))]);
  return {
    dots: dots.map((dot) => ({ ...dot, ports: reach.get(key(dot.at)) ?? [] })),
    ports: placed,
    ends: ways
      .flatMap(({ from, to }) => [from, to])
      .filter((at) => !have.has(key(at)) && have.add(key(at))),
  };
}

export function mapped(
  trips: readonly Trip[],
  seen: Seen,
  year: number | null,
  today: Day,
  lines: LineEnds = "airports",
): Mapped {
  const first = year === null ? "" : `${year}-01-01`;
  const last = earlier(year === null ? "9999-12-31" : `${year}-12-31`, today);
  const towns = new Map<string, Town>();
  const visited = (place: Place, at: Position, times: number) => {
    const have = towns.get(keyOf(place));
    if (have) have.times += times;
    else towns.set(keyOf(place), { town: place.town, country: place.country, at, times });
  };
  const hot = new Map<string, Hot>();
  const warm = (at: Position, times: number) => {
    const key = at.join(",");
    const have = hot.get(key);
    if (have) have.times += times;
    else hot.set(key, { at, times });
  };
  /** The towns that the photos know: a trip adds no second spot to those. */
  const known = new Set<string>();
  for (const [day, spots] of seen) {
    if (day < first || day > last) continue;
    for (const spot of spots) {
      const at = spotAt(spot);
      if (at === null || spot.count < 1) continue;
      known.add(keyOf(spot));
      warm(at, spot.count);
      visited(spot, townSpot(spot) ?? at, 1);
    }
  }
  const ways: Gone[] = [];
  for (const trip of trips) {
    if (!isIn(trip, year, today)) continue;
    for (const visit of visits(trip)) {
      if (visit.day > last || visit.until < first) continue;
      const at = placeSpot(visit);
      if (at === null) continue;
      visited(visit, at, 1);
      if (!known.has(keyOf(visit))) warm(at, 1);
    }
    for (const way of waysOf(trip, lines)) {
      const day = way.day === "" ? trip.from : way.day;
      if (day >= first && day <= last) ways.push(way);
    }
  }
  const most = (a: { times: number }, b: { times: number }) => b.times - a.times;
  return {
    towns: [...towns.values()].sort(most),
    ways: gatherWays(ways),
    ports: gatherPorts(ways),
    hot: [...hot.values()].sort(most),
  };
}

/** One trip on a map of its own, whether it has begun or not: its places in order, and each way between two. */
export function route(
  trip: Trip,
  lines: LineEnds = "airports",
): { towns: Town[]; ways: Way[]; ports: Port[]; countries: string[] } {
  const towns: Town[] = [];
  const countries = new Set<string>();
  for (const visit of visits(trip)) {
    countries.add(visit.country);
    const at = placeSpot(visit);
    if (at === null || towns.some((one) => keyOf(one) === keyOf(visit))) continue;
    towns.push({ town: visit.town, country: visit.country, at, times: 1 });
  }
  // Each once is enough here: how often they went there and back says the page.
  const gone = waysOf(trip, lines);
  const ways = gatherWays(gone).map((way) => ({ ...way, times: 1 }));
  return { towns, ways, ports: gatherPorts(gone), countries: [...countries] };
}

/** The trips that went to a country, or to one town of it, the newest first. */
export const tripsTo = (
  trips: readonly Trip[],
  { country, town }: { country: string; town: string | null },
): Trip[] =>
  trips
    .filter((trip) =>
      visits(trip).some((v) => v.country === country && (town === null || v.town === town)),
    )
    .sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0));

/** The wishes, each with where it is and whether the person has been there. */
export const wishesOn = (
  wishes: readonly Wish[],
  been: { countries: readonly string[]; towns: readonly Place[] },
  home: string | null,
): { wish: Wish; done: boolean }[] =>
  wishes.map((wish) => ({
    wish,
    done:
      wish.town === ""
        ? wish.country === home || been.countries.includes(wish.country)
        : been.towns.some((t) => t.country === wish.country && fold(t.town) === fold(wish.town)),
  }));
