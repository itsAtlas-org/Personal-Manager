// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A memory walk: points put at places somebody knows by heart, in the order they come by. To remember the points, they
// walk the way in their head. The oldest trick there is, and a good one for a talk.

import { say } from "../../../../src/kit/lib/words";
import type { Deck, Point } from "./types";

export interface Way {
  id: string;
  name: string;
  places: readonly string[];
}

/** Ways most people have. They are only a start: each place can be called something else. */
export const WAYS: readonly Way[] = [
  {
    id: "home",
    name: say("Through your home"),
    places: [
      say("Front door"),
      say("Hall"),
      say("Kitchen"),
      say("Table"),
      say("Sofa"),
      say("Window"),
      say("Stairs"),
      say("Bathroom"),
      say("Bed"),
      say("Balcony or garden"),
    ],
  },
  {
    id: "work",
    name: say("On the way to work or school"),
    places: [
      say("Your doorstep"),
      say("The corner of your street"),
      say("The shop"),
      say("The crossing"),
      say("The stop or station"),
      say("Your seat on the way"),
      say("The bridge or the park"),
      say("The gate"),
      say("The stairs inside"),
      say("Your desk"),
    ],
  },
  {
    id: "body",
    name: say("From your feet to your head"),
    places: [
      say("Feet"),
      say("Knees"),
      say("Pockets"),
      say("Stomach"),
      say("Hands"),
      say("Elbows"),
      say("Shoulders"),
      say("Mouth"),
      say("Ears"),
      say("Hair"),
    ],
  },
];

export const pointsOf = (deck: Deck): Point[] =>
  deck.items.filter((item): item is Point => item.kind === "point");

export const stopsOf = (deck: Deck): Point[] => pointsOf(deck).filter(({ place }) => place !== "");

/** Points that could stand somewhere and don't yet. */
export const unplaced = (deck: Deck): Point[] =>
  pointsOf(deck).filter(({ place, front }) => place === "" && front !== "");

/** The next places of a way that nothing stands at yet. */
export const freePlaces = (way: Way, deck: Deck | undefined): string[] => {
  const taken = new Set((deck === undefined ? [] : stopsOf(deck)).map(({ place }) => place));
  return way.places.filter((place) => !taken.has(place));
};
