// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The places where somebody spent many nights or days, to offer for the list of their own places that PM keeps. It is
// worked out from the days Travel has already, so nothing is read again, and it says where no more exactly than they
// let Travel remember. Everything here is a guess: PM shows the list, and the person ticks what is right.

import { OFFER_LIMITS, type PlaceOffered } from "../../../../src/kit/mapData";
import { say } from "../../../../src/kit/lib/words";
import { townSpot } from "../places/towns";
import { distance, type Position } from "../places/world";
import type { Day, Place } from "../trips/types";
import type { Home } from "./homes";
import { isNear, nightsOf, TOGETHER_KM, type Spotted } from "./nights";
import type { Seen } from "./seen";

/** So many nights somewhere that isn't home, over the years: a week away is fewer. */
const NIGHTS_LEAST = 14;
/** So many days at one spot, or in one town where only the towns are known. */
const DAYS_LEAST = 20;
const TOWN_DAYS_LEAST = 30;
/** Work is where they were on so many days, and hardly ever at a weekend. */
const WORK_DAYS_LEAST = 30;
const WORK_SHARE = 0.85;
/** From fewer days than this one spot of a town isn't the one that stands for it. */
const SPOT_DAYS_LEAST = 5;
/** Spots this near to each other are one place, and ones this near to home are home. In kilometres. */
const SPOT_KM = 0.25;
const HOME_KM = 0.5;
const PLACES_MOST = 60;

/** One spot and the days somebody was there. */
interface Often {
  town: Place;
  at: Position;
  days: ReadonlySet<Day>;
}

const isWeekend = (day: Day): boolean => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
const weekends = (days: Iterable<Day>): number => [...days].filter(isWeekend).length;

/** A square of about 100 metres. It is narrower near the poles, which does no harm. */
const SQUARE = 1000;
const squareOf = ([lon, lat]: Position): [number, number] => [
  Math.round(lon * SQUARE),
  Math.round(lat * SQUARE),
];

/** The exact spots by how many days there were at each, the most first. */
function spotsOf(seen: Seen): Often[] {
  interface Square {
    town: Place;
    lon: number;
    lat: number;
    count: number;
    days: Set<Day>;
  }
  const squares = new Map<string, Square>();
  for (const [day, spots] of seen) {
    for (const { town, country, at, count } of spots) {
      if (at === null) continue;
      const key = squareOf(at).join(" ");
      let square = squares.get(key);
      if (!square) {
        square = { town: { town, country }, lon: 0, lat: 0, count: 0, days: new Set() };
        squares.set(key, square);
      }
      const times = Math.max(1, count);
      square.lon += at[0] * times;
      square.lat += at[1] * times;
      square.count += times;
      square.days.add(day);
    }
  }
  const middle = ({ lon, lat, count }: Square): Position => [lon / count, lat / count];
  const left = new Map(squares);
  const found: Often[] = [];
  const sorted = [...squares].sort(([, a], [, b]) => b.days.size - a.days.size);
  for (const [key, square] of sorted) {
    if (!left.has(key)) continue;
    const at = middle(square);
    const days = new Set<Day>();
    const [x, y] = squareOf(at);
    const high = Math.ceil((SPOT_KM / 111) * SQUARE) + 1;
    const wide = Math.ceil(high / Math.max(0.1, Math.cos((at[1] * Math.PI) / 180)));
    for (let dx = -wide; dx <= wide; dx += 1) {
      for (let dy = -high; dy <= high; dy += 1) {
        const near = `${x + dx} ${y + dy}`;
        const other = left.get(near);
        if (!other || distance(at, middle(other)) > SPOT_KM) continue;
        for (const day of other.days) days.add(day);
        left.delete(near);
      }
    }
    found.push({ town: square.town, at, days });
  }
  return found.sort((a, b) => b.days.size - a.days.size);
}

/** Where they slept, by town, without the nights nobody can be sure of. */
function sleptOf(seen: Seen, today: Day): { middle: Spotted; nights: Day[] }[] {
  const towns: { middle: Spotted; nights: Day[] }[] = [];
  const names = new Map<string, (typeof towns)[number]>();
  for (const [day, { at, how }] of nightsOf(seen)) {
    if (at === null || day > today || (how !== "sure" && how !== "likely")) continue;
    const key = `${at.country}:${at.town}`;
    let town = names.get(key);
    if (!town) {
      const middle = { ...at, at: townSpot(at) ?? at.at };
      names.set(key, (town = { middle, nights: [] }));
      towns.push(town);
    }
    town.nights.push(day);
  }
  const whole: typeof towns = [];
  for (const town of towns.sort((a, b) => b.nights.length - a.nights.length)) {
    const around = whole.find((one) => isNear(one.middle, town.middle));
    if (around) around.nights.push(...town.nights);
    else whole.push(town);
  }
  return whole;
}

/** Their homes, where they work, and wherever else they were often. */
export function oftenAt(seen: Seen, homes: readonly Home[], today: Day): PlaceOffered[] {
  const spots = spotsOf(new Map([...seen].filter(([day]) => day <= today)));
  const slept = sleptOf(seen, today);
  const used = new Set<Often>();
  const offered: PlaceOffered[] = [];
  const names = new Set<string>();
  const offer = ({ name, nights = 0, days = 0, ...place }: PlaceOffered) => {
    // Cut at a whole character, and told apart where two would be called the same.
    const short = [...name].slice(0, OFFER_LIMITS.nameChars - 4).join("");
    let own = short;
    for (let n = 2; names.has(own); n += 1) own = `${short} ${n}`;
    names.add(own);
    offered.push({
      ...{ name: own, ...place },
      ...(nights > 0 ? { nights } : {}),
      ...(days > 0 ? { days } : {}),
    });
  };

  const at = (spot: Often) => ({ at: spot.at, exact: "spot" as const });
  const isNow = ({ to }: Home): boolean => to === "" || to >= today;
  const now = homes.filter(isNow);
  /** Where the homes are, so that nothing beside one is offered as well. */
  const lived: Position[] = [];
  const middles: Position[] = [];
  for (const home of [...now, ...homes.filter((home) => !isNow(home))]) {
    const middle = townSpot(home);
    if (middle === null) continue;
    const isThen = (day: Day): boolean =>
      (home.from === "" || day >= home.from) && (home.to === "" || day <= home.to);
    // Somebody is at home at the weekend more often than at work, however many days they are at each.
    const [best] = spots
      .filter((spot) => !used.has(spot) && distance(spot.at, middle) <= TOGETHER_KM)
      .map((spot) => ({ spot, days: [...spot.days].filter(isThen) }))
      .filter(({ days }) => days.length >= SPOT_DAYS_LEAST)
      .sort((a, b) => weekends(b.days) - weekends(a.days) || b.days.length - a.days.length);
    const nights = slept
      .filter((town) => distance(town.middle.at, middle) <= TOGETHER_KM)
      .reduce((n, town) => n + town.nights.filter(isThen).length, 0);
    const isSame =
      !best && middles.some((other) => other[0] === middle[0] && other[1] === middle[1]);
    middles.push(middle);
    // The same town twice, without a spot to tell the two homes apart.
    if (isSame) continue;
    if (best) {
      used.add(best.spot);
      lived.push(best.spot.at);
    }
    const name = !isNow(home)
      ? say("Old home in {town}", { town: home.town })
      : now.length === 1
        ? say("Home")
        : say("Home in {town}", { town: home.town });
    const kind = isNow(home) ? "home" : "other";
    offer({ name, kind, nights, ...(best ? at(best.spot) : { at: middle, exact: "town" }) });
  }
  const isHome = (at: Position): boolean => lived.some((home) => distance(home, at) <= HOME_KM);
  const isByHome = (at: Position): boolean =>
    middles.some((home) => distance(home, at) <= TOGETHER_KM);

  const rest: PlaceOffered[] = [];
  for (const { middle, nights } of slept) {
    if (nights.length < NIGHTS_LEAST || isByHome(middle.at)) continue;
    const spot = spots.find(
      ({ at, days }) => days.size >= SPOT_DAYS_LEAST && distance(at, middle.at) <= TOGETHER_KM,
    );
    if (spot) used.add(spot);
    const where = spot ? at(spot) : { at: middle.at, exact: "town" as const };
    rest.push({ name: middle.town, kind: "other", nights: nights.length, ...where });
  }
  for (const spot of spots) {
    const { days, town } = spot;
    if (days.size < DAYS_LEAST) break;
    if (used.has(spot) || isHome(spot.at)) continue;
    const share = 1 - weekends(days) / days.size;
    const isWork = days.size >= WORK_DAYS_LEAST && share >= WORK_SHARE;
    const name = isWork ? say("Work in {town}", { town: town.town }) : town.town;
    rest.push({ name, kind: isWork ? "work" : "other", days: days.size, ...at(spot) });
  }
  if (spots.length === 0) {
    // Only the towns are known: the ones they were in by day, such as where they work.
    const towns = new Map<string, { town: Place; days: number }>();
    for (const [day, list] of seen) {
      if (day > today) continue;
      for (const key of new Set(list.map(({ country, town }) => `${country}:${town}`))) {
        const have = towns.get(key);
        if (have) have.days += 1;
        else towns.set(key, { town: { country: key.slice(0, 2), town: key.slice(3) }, days: 1 });
      }
    }
    for (const { town, days } of towns.values()) {
      const middle = townSpot(town);
      const isOffered = rest.some(({ name }) => name === town.town);
      if (middle === null || days < TOWN_DAYS_LEAST || isByHome(middle) || isOffered) continue;
      rest.push({ name: town.town, kind: "other", at: middle, exact: "town", days });
    }
  }
  const often = ({ nights = 0, days = 0 }: PlaceOffered) => nights + days;
  const last = ({ kind }: PlaceOffered) => (kind === "work" ? 0 : 1);
  rest.sort((a, b) => last(a) - last(b) || often(b) - often(a));
  for (const one of rest) offer(one);
  return offered.slice(0, PLACES_MOST);
}
