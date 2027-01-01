// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The journeys an export knows of, by plane and on the ground. Timeline cuts one drive into a piece for each stop on
// the way, so the pieces are put together again, and only the long ones are worth writing down.

import { nearestAirport } from "../places/airports";
import { distance, type Position } from "../places/world";
import type { End, JourneyDraft } from "../trips/types";
import { dayAndTime, type Flown, type Move } from "./moments";
import { spotted } from "./nights";

/** From here on a journey is a long one, in kilometres between where it began and ended. */
const LONG_KM: Readonly<Record<Move["by"], number>> = {
  ...{ train: 100, coach: 100, car: 100 },
  // Nobody takes a ferry to work that goes as far as this.
  ferry: 20,
};
/** A stop on the way is over within this, in minutes, and the journey goes on from about there. */
const STOP_MOST = 3 * 60;
const STOP_KM = 30;

function endAt(at: Position, by: JourneyDraft["by"]): End | null {
  const airport = by === "flight" ? nearestAirport(at) : null;
  if (airport !== null) return airport;
  const town = spotted(at);
  return town === null ? null : { airport: null, town: town.town, country: town.country };
}

const between = (from: End, to: End): boolean =>
  from.airport !== null || to.airport !== null
    ? from.airport !== to.airport
    : from.town !== to.town || from.country !== to.country;

export function flightOf(flight: Flown): JourneyDraft | null {
  const [from, to] = [endAt(flight.from, "flight"), endAt(flight.to, "flight")];
  if (from === null || to === null || !between(from, to)) return null;
  const { day, time } = flight;
  return { by: "flight", day, time, from, to, number: "", reference: "" };
}

/** The long ones on the ground and at sea, the first one first. */
export function legsOf(moves: readonly Move[]): JourneyDraft[] {
  const whole: Move[] = [];
  for (const move of [...moves].sort((a, b) => a.left - b.left)) {
    const open = whole[whole.length - 1] as Move | undefined;
    const goesOn =
      open !== undefined &&
      open.by === move.by &&
      move.left - open.came <= STOP_MOST &&
      distance(open.to, move.from) <= STOP_KM &&
      // Back where it came from it is another one, not a longer one.
      distance(open.from, move.to) > distance(open.from, open.to);
    if (goesOn) whole[whole.length - 1] = { ...open, to: move.to, came: move.came };
    else whole.push(move);
  }
  return whole.flatMap((move): JourneyDraft[] => {
    if (distance(move.from, move.to) < LONG_KM[move.by]) return [];
    const [from, to, left] = [
      endAt(move.from, move.by),
      endAt(move.to, move.by),
      dayAndTime(move.left),
    ];
    if (from === null || to === null || left === null || !between(from, to)) return [];
    return [{ by: move.by, ...left, from, to, number: "", reference: "" }];
  });
}
