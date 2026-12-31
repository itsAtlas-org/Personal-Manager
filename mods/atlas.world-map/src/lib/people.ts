// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The people on the map: reading their places from PM, and what the page calls each of them. PM is asked
// afresh each time and nothing here is ever stored: a name, an address and a position live as long as the
// page shows them.
//
// Names, labels and addresses are other people's words. They are only ever drawn as plain text.

import { PAUSE_MS, type Clock } from "../map/tiles";
import { CODE, PmAnswerError, PmError, peoplePlaces, type Place, type PlaceKey } from "./pm";
import { appLanguage, say, sayCommas, sayCount } from "../../../../src/kit/lib/words";

/** What the person can turn on and off, in the order it is shown. */
export const KINDS = ["home", "work", "other", "now"] as const;
export type Kind = (typeof KINDS)[number];

/** A place as the page holds it. */
export interface Spot extends Place {
  /** The page's own number for it: the same one for as long as PM names the same row. It is all of a person
   *  that the drawing library is given, beside where the pin goes. */
  n: number;
  group: Kind;
}

/** How often a page is asked for again because PM said "too fast". */
const MOST_PAUSES = 5;

const keyOf = ({ person, kind, id }: PlaceKey): string => `${person} ${kind} ${id}`;

/** The place that PM means by its keys, if it is still there. */
export function findSpot(spots: readonly Spot[], key: PlaceKey): Spot | undefined {
  const wanted = keyOf(key);
  return spots.find((spot) => keyOf(spot) === wanted);
}

/** Every place, page by page, each row once. Null as soon as nobody wants them any more. `onFirst` hears that PM
 *  has answered once. */
export async function readPlaces(
  isWanted: () => boolean,
  clock: Clock,
  onFirst: () => void = () => {},
): Promise<Place[] | null> {
  const found = new Map<string, Place>();
  let cursor: string | null = null;
  let pauses = 0;
  for (;;) {
    try {
      const { places, next } = await peoplePlaces(cursor);
      onFirst();
      if (!isWanted()) return null;
      for (const place of places) found.set(keyOf(place), place);
      if (next === null) return [...found.values()];
      // A list that leads back to where it is would never end.
      if (next === cursor) throw new PmAnswerError("people.places");
      cursor = next;
    } catch (error) {
      if (!(error instanceof PmError) || error.code !== CODE.tooFast || pauses === MOST_PAUSES) {
        throw error;
      }
      pauses += 1;
      await new Promise<void>((done) => clock.set(done, PAUSE_MS));
      if (!isWanted()) return null;
    }
  }
}

function groupOf({ kind, label }: Place): Kind {
  if (kind === "now") return "now";
  const word = label.trim().toLowerCase();
  return word === "home" || word === "work" ? word : "other";
}

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Gives places their numbers, and keeps the ones that stay on theirs. */
export class Numbering {
  private numbers = new Map<string, number>();
  private last = 0;

  /** The places in the order they are listed in: by name, a person's own together. */
  give(places: readonly Place[]): Spot[] {
    const before = this.numbers;
    this.numbers = new Map();
    return places
      .map((place): Spot => {
        const key = keyOf(place);
        const n = before.get(key) ?? (this.last += 1);
        this.numbers.set(key, n);
        return { ...place, n, group: groupOf(place) };
      })
      .sort(
        (a, b) =>
          byName.compare(a.name, b.name) ||
          (a.person < b.person ? -1 : a.person > b.person ? 1 : 0) ||
          KINDS.indexOf(a.group) - KINDS.indexOf(b.group) ||
          a.n - b.n,
      );
  }

  forget(): void {
    this.numbers.clear();
  }
}

// --- words ----------------------------------------------------------------------------------------

export const KIND_WORDS: Record<Kind, string> = {
  home: say("Home"),
  work: say("Work"),
  other: say("Other"),
  now: say("Now"),
};

/** What a place is to its person: "Home", "Work" or their own word for it, and whether they are there now. */
export function labelOf({ label, group }: Spot): string {
  const words = label.trim();
  if (group === "now") return words === "" ? KIND_WORDS.now : `${KIND_WORDS.now}: ${words}`;
  if (group === "other") return words || say("Address");
  return KIND_WORDS[group];
}

/** How many these are. Where somebody is now is a place, and no address. */
export const countPlaces = (spots: readonly Spot[]): string =>
  spots.every(({ kind }) => kind === "address")
    ? sayCount(spots.length, "{n} address", "{n} addresses")
    : sayCount(spots.length, "{n} place", "{n} places");

/** How many people these are of: "5 people", or "3 people, 5 addresses" where somebody has more than one. */
export function whoseWords(spots: readonly Spot[]): string {
  const people = new Set(spots.map(({ person }) => person)).size;
  const who = sayCount(people, "{n} person", "{n} people");
  return people === spots.length
    ? who
    : say("{name}, {text}", { name: who, text: countPlaces(spots) });
}

/** An address on one line. */
export const lineOf = ({ text }: Place): string =>
  sayCommas(text.split(/\s*\n\s*/).filter((part) => part !== ""));

/** "Since 24-11-2026", or as much of the date as there is. */
export const sinceOf = ({ since }: Place): string | null =>
  since === null ? null : say("Since {join}", { join: since.split("-").reverse().join("-") });

/** How exactly the pin stands. */
export const PRECISION_WORDS = {
  building: say("Pinned to the building."),
  street: say("Pinned to the street, not the door."),
  postcode: say("Pinned to the postcode area, not the address."),
  town: say("Pinned to the town, not the address."),
} as const;

let regionNames: Intl.DisplayNames | null = null;

/** A country's name, or its code where there is none. */
export function countryName(code: string): string {
  try {
    regionNames ??= new Intl.DisplayNames([appLanguage()], { type: "region" });
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The places PM couldn't put on the map, by the country whose postcode list would help, the largest number
 *  first. The ones no list would help come last, under null. */
export function unplaced(spots: readonly Spot[]): { country: string | null; spots: Spot[] }[] {
  const by = new Map<string | null, Spot[]>();
  for (const spot of spots) {
    if (spot.position !== null) continue;
    const list = by.get(spot.needs);
    if (list) list.push(spot);
    else by.set(spot.needs, [spot]);
  }
  return [...by]
    .map(([country, list]) => ({ country, spots: list }))
    .sort(
      (a, b) =>
        Number(a.country === null) - Number(b.country === null) || b.spots.length - a.spots.length,
    );
}
