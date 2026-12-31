// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a calendar's events say about flights, trains and stays: "Flight to Athens (XY 304)" at "London LHR",
// "LHR-ATH", "Train from Leeds to York", "Stay at The Old Mill" at an address. A calendar says it in many
// ways, so what isn't plain is left open: the person sees each of them before it is kept, and fills in the rest.
// A booking in a mail says each thing by itself, so there is little to guess.

import { airport, fold } from "../places/airports";
import { endFrom, NOTHING, type Typed } from "../places/typed";
import { daysBetween } from "../trips/days";
import type { Day, End, Journey, JourneyDraft, StayDraft, Ticket, Trip } from "../trips/types";
import type { Picked, Stop } from "./picked";
import { airportAt, codesIn, townAt, townOf } from "./where";

export interface FoundJourney extends Omit<JourneyDraft, "from" | "to"> {
  is: "journey";
  /** The event's own title. */
  said: string;
  from: Typed;
  to: Typed;
}

export interface FoundStay extends Omit<StayDraft, "town" | "country"> {
  is: "stay";
  said: string;
  place: Typed;
}

export type Found = FoundJourney | FoundStay;

// ---- the title --------------------------------------------------------------------------------------

/** "XY 304", "2B41", "XYZ304". Two letters or a letter and a figure of the airline, and the flight's figures. */
const NUMBER = /(?<![\p{L}\p{N}])([A-Z]{2}|[A-Z]\d|\d[A-Z])[\s-]?(\d{1,4})(?![\p{L}\p{N}])/u;
const LONG_NUMBER = /(?<![\p{L}\p{N}])([A-Z]{3})(\d{1,4})[A-Z]?(?![\p{L}\p{N}])/u;

interface Words {
  /** The word for a flight or a train, which says in which language the title is. */
  names: string;
  from: string;
  to: string;
}
const WORDS: readonly Words[] = [
  { names: "flights?|trains?|eurostar", from: "from", to: "to" },
  { names: "(?:hin|rück)?flug|flüge|zug|bahn", from: "von|ab", to: "nach" },
  { names: "vol|train", from: "de|depuis", to: "à|vers|pour" },
  { names: "vuelo|tren", from: "de|desde", to: "a|para|hacia" },
  { names: "volo|treno", from: "da", to: "a|per" },
  { names: "voo|trem|comboio", from: "de", to: "para|a" },
  { names: "vlucht|trein", from: "van", to: "naar" },
];

const word = (of: string) => `(?<![\\p{L}\\p{N}])(?:${of})(?![\\p{L}\\p{N}])`;
const pattern = (source: string) => new RegExp(source, "iu");
/** "from A to B", "to B from A", "to B", "from A", and "A to B" after the word for a flight. */
const READERS = WORDS.map(({ names, from, to }) => ({
  names: pattern(word(names)),
  shapes: [
    pattern(`${word(from)}(?<from>.+?)${word(to)}(?<to>.+)`),
    pattern(`${word(to)}(?<to>.+?)${word(from)}(?<from>.+)`),
    pattern(`${word(names)}[\\s:,-]+(?<from>\\p{L}.*?)${word(to)}(?<to>.+)`),
    pattern(`${word(to)}(?<to>.+)`),
    pattern(`${word(from)}(?<from>.+)`),
  ],
}));
/** "London - Athens", with a dash (U+2013, U+2014) or an arrow (U+2192, U+2794) as well. */
const DASHED =
  /^(?<from>[^\u2192\u2794>\u2013\u2014-]+?)\s*(?:\u2192|\u2794|->|>|\s[-\u2013\u2014]\s)\s*(?<to>[^\u2192\u2794>\u2013\u2014-]+)$/u;

/** Where a title says it goes from and to, as words. */
function waysIn(title: string): { from: string; to: string } {
  const codes = codesIn(title);
  if (codes.length === 2) {
    const [a, b] = codes;
    const backwards = WORDS.some(({ to, from }) =>
      pattern(`${word(to)}.*${a}.*${word(from)}.*${b}`).test(title),
    );
    return backwards ? { from: b, to: a } : { from: a, to: b };
  }
  for (const { names, shapes } of READERS) {
    if (!names.test(title)) continue;
    for (const shape of shapes) {
      const got = shape.exec(title)?.groups;
      if (got) return { from: got.from?.trim() ?? "", to: got.to?.trim() ?? "" };
    }
  }
  const bare = READERS.reduce((left, { names }) => left.replace(names, " "), title);
  const got = DASHED.exec(bare.replace(/^[\s:,-]+/u, "").trim())?.groups;
  return { from: got?.from.trim() ?? "", to: got?.to.trim() ?? "" };
}

// ---- all of them ------------------------------------------------------------------------------------

function journeyOf({ kind, title, place, from: day, time, booked }: Picked): {
  said: { from: Stop; to: Stop };
  rest: Omit<FoundJourney, "from" | "to">;
} {
  const by = kind === "train" ? "train" : "flight";
  if (booked !== null) {
    const { start, end, number, reference } = booked;
    return {
      said: { from: start, to: end },
      rest: { is: "journey", said: title, by, day, time, number, reference },
    };
  }
  const number = NUMBER.exec(title) ?? LONG_NUMBER.exec(title);
  const said = waysIn(number ? title.replace(number[0], " ").replace(/\(\s*\)/u, " ") : title);
  return {
    said: {
      from: { name: said.from === "" ? place : said.from, code: "" },
      to: { name: said.to, code: "" },
    },
    rest: {
      is: "journey",
      said: title,
      by,
      day,
      time,
      number: number ? `${number[1]} ${number[2]}` : "",
      reference: "",
    },
  };
}

const HOTEL_WORDS = /^\s*(?:stay at|stay in|hotel booking:?|hotel:|check[- ]?in:?(?: at)?)\s+/iu;

/** "Hotel in Lisbon". Any other word of a hotel's name can be a town's somewhere. */
const IN_TOWN = /\bin\s+(\p{Lu}.*)$/u;

/** "Hotel" alone names none. */
const isOnlyHotel = (name: string): boolean =>
  /^(?:h[oô]tel|hostel|airbnb|motel|albergo)$/iu.test(name);

/** Whether somebody who got here on `day` may be sleeping there from `from` on. */
const justBefore = (day: Day, from: Day): boolean => {
  const days = daysBetween(day, from);
  return days >= 0 && days <= 1;
};

/** What was ticked, the earliest first. `trips` help to know which airport, or which town, is meant. */
export function guess(picked: readonly Picked[], trips: readonly Trip[]): Found[] {
  const ways = new Map(
    picked.flatMap((p): [Picked, ReturnType<typeof journeyOf>][] =>
      p.kind === "stay" ? [] : [[p, journeyOf(p)]],
    ),
  );
  // The airports they use: the ones in their trips, and the ones that these events spell out.
  const known = new Set<string>();
  for (const trip of trips) {
    for (const { from, to } of trip.journeys) {
      if (from.airport !== null) known.add(from.airport);
      if (to.airport !== null) known.add(to.airport);
    }
  }
  for (const { said } of ways.values()) {
    for (const { name, code } of [said.from, said.to]) {
      for (const one of [code, ...codesIn(name)]) if (airport(one) !== null) known.add(one);
    }
  }

  const journeys = new Map<Picked, FoundJourney>();
  for (const [one, { said, rest }] of ways) {
    const read = (stop: Stop): Typed =>
      stop.name === "" && stop.code === ""
        ? NOTHING
        : rest.by === "flight"
          ? airportAt(stop, known)
          : townOf(stop.name, []);
    journeys.set(one, { ...rest, from: read(said.from), to: read(said.to) });
  }

  const arrivals = [
    ...[...journeys.values()].flatMap((j) => (j.to.end === null ? [] : { ...j, to: j.to.end })),
    ...trips.flatMap((t) => t.journeys),
  ];
  const stayOf = ({ title, place, from, to, booked }: Picked): FoundStay => {
    const there = arrivals.filter((a) => justBefore(a.day, from)).map((a) => a.to);
    const likely = there.map((t) => t.country);
    const named = booked === null ? title.replace(HOTEL_WORDS, "").trim() : booked.hotel;
    const town = place === "" ? IN_TOWN.exec(named) : null;
    const hotel = town && booked === null ? named.slice(0, town.index).trim() : named;
    let at =
      booked !== null && booked.town !== ""
        ? townAt(booked.town, booked.country, likely)
        : townOf(place === "" ? (town?.[1] ?? "") : place, likely);
    if (at.end === null && at.country === "" && there.length > 0) {
      const { town, country } = there[there.length - 1];
      at = { text: town, end: { airport: null, town, country }, country };
    }
    return {
      is: "stay",
      said: title,
      place: at,
      from,
      to,
      where: isOnlyHotel(hotel) ? "" : hotel,
      reference: booked?.reference ?? "",
    };
  };
  // Of one day the flight before the hotel.
  const order = ({ kind, from, time }: Picked) => `${from}${kind === "stay" ? "~" : time}`;
  return [...picked]
    .sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))
    .map((one) => journeys.get(one) ?? stayOf(one));
}

// ---- what is kept of it -----------------------------------------------------------------------------

/** What goes in a trip, or null while a place is missing. */
export function ticketOf(found: Found): Ticket | null {
  if (found.is === "stay") {
    const end = endFrom(found.place);
    if (end === null) return null;
    const { from, to, where, reference } = found;
    return { stay: { town: end.town, country: end.country, from, to, where, reference } };
  }
  const { by, day, time, number, reference } = found;
  const [from, to] = [endFrom(found.from), endFrom(found.to)];
  if (from === null || to === null) return null;
  return { journey: { by, day, time, from, to, number, reference } };
}

const same = (a: string, b: string): boolean => a !== "" && fold(a) === fold(b);
const bare = (number: string): string => number.replace(/\s/gu, "");

/** Whether a trip has it already, also when a place is missing here that the person filled in there. The same
 *  number on the same day is the same flight, whatever its towns. */
export function isKnown(found: Found, trips: readonly Trip[]): boolean {
  if (found.is === "stay") {
    const { from, to, where } = found;
    const end = endFrom(found.place);
    return trips.some((t) =>
      t.stays.some(
        (s) =>
          s.from < to &&
          from < s.to &&
          (same(s.where, where) || (s.country === end?.country && same(s.town, end.town))),
      ),
    );
  }
  const { by, day, time, number } = found;
  const [from, to] = [endFrom(found.from), endFrom(found.to)];
  const isSame = (j: Journey): boolean => {
    if (same(bare(j.number), bare(number))) return true;
    if (from === null && to === null) return time !== "" && j.time === time;
    const agrees = (here: End | null, there: End) => here === null || same(here.town, there.town);
    return agrees(from, j.from) && agrees(to, j.to);
  };
  return trips.some((t) => t.journeys.some((j) => j.by === by && j.day === day && isSame(j)));
}

/** A flight that is known by its town alone, which has several airports. */
export const lacksAirport = ({ by, from, to }: JourneyDraft): boolean =>
  by === "flight" && [from, to].some((end) => airport(end.airport) === null);
