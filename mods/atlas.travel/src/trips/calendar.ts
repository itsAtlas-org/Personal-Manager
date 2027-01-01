// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the trips put on PM's Calendar. PM draws the dates from the last set it was sent, whether or not this
// page is open.

import { formatHM } from "../../../../src/kit/lib/format";
import { addDays } from "./days";
import { tidyLine } from "./line";
import { inOrder, isExact, tripName } from "./trip";
import type { Day, Journey, Means, Trip } from "./types";
import { say } from "../../../../src/kit/lib/words";

export interface Entry {
  id: string;
  date: Day;
  label: string;
}

/** What PM takes in one set, and in one label (`limits.rs`; calendar.test.ts compares them). */
export const ENTRIES_MOST = 2000;
export const LABEL_MOST = 140;

/** How far back the Calendar still shows them. */
const DAYS_BACK = 366;

const MEANS: Readonly<Record<Means, string>> = {
  flight: say("Flight"),
  train: say("Train"),
  coach: say("Coach"),
  ferry: say("Ferry"),
  car: say("Drive"),
};

/** "Flight to Lisbon", or "Drive to Porto". */
export const journeyName = ({ by, to }: Pick<Journey, "by" | "to">): string =>
  say("{by} to {town}", { by: MEANS[by], town: to.town });

export const meansName = (by: Means): string => MEANS[by];

/** The dates, soonest first: each journey, and the first and the last day of a trip where no journey says
 *  it. When there are too many, the furthest away are left out. */
export function calendarEntries(trips: readonly Trip[], today: Day): Entry[] {
  const first = addDays(today, -DAYS_BACK);
  const found: Entry[] = [];
  const add = (id: string, date: Day, label: string) => {
    if (date >= first) found.push({ id, date, label: tidyLine(label, LABEL_MOST) });
  };
  for (const trip of trips) {
    const journeys = inOrder(trip.journeys);
    for (const journey of journeys) {
      if (journey.day === "") continue;
      const more = [journey.number, journey.time === "" ? "" : formatHM(journey.time)];
      const said = more.filter((part) => part !== "").join(", ");
      const name = journeyName(journey);
      add(`${trip.id}:${journey.id}`, journey.day, said === "" ? name : `${name}: ${said}`);
    }
    // Of a month or a year there is no first day to show.
    if (!isExact(trip) || trip.from === "" || trip.to === "") continue;
    const name = tripName(trip);
    const travels = (day: Day) => journeys.some((j) => j.day === day);
    if (trip.from === trip.to) {
      if (!travels(trip.from)) add(`${trip.id}:from`, trip.from, name);
      continue;
    }
    if (!travels(trip.from)) add(`${trip.id}:from`, trip.from, say("{name}: first day", { name }));
    if (!travels(trip.to)) add(`${trip.id}:to`, trip.to, say("{name}: last day", { name }));
  }
  // A sort keeps the order of those on one day, so the journeys of a day stay as they are made.
  found.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return found.slice(0, ENTRIES_MOST);
}
