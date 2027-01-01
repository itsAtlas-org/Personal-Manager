// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Travel has already, as PM's list of tickets is told it (`ui.pickBookings`), so that the list doesn't offer
// it again. PM only compares: Travel isn't told which it found.

import { airport } from "../places/airports";
import { countryName } from "../places/world";
import type { Day, End, Trip } from "../trips/types";

export interface Had {
  kind: "flight" | "train" | "stay";
  from: Day;
  to: Day;
  time: string | null;
  number: string | null;
  start: string[];
  end: string[];
}

/** How many PM takes, and how large the call may be, in bytes. */
const HAVE_MOST = 5000;
const BYTES_MOST = 900_000;

/** What a place may be called in a title: the town, the airport and its letters. */
const words = ({ town, airport: code }: End): string[] => {
  const name = airport(code)?.name ?? town;
  return [town, ...(name === town ? [] : [name]), ...(code === null ? [] : [code])];
};

const some = (text: string): string | null => (text === "" ? null : text);

/** The latest first, since a person asks for those most. */
export function haveOf(trips: readonly Trip[]): Had[] {
  const all = trips.flatMap(({ journeys, stays }): Had[] => [
    ...journeys.flatMap(({ by, day, time, number, from, to }): Had[] =>
      day !== "" && (by === "flight" || by === "train")
        ? [
            {
              ...{ kind: by, from: day, to: day, time: some(time), number: some(number) },
              start: words(from),
              // A title often has the country alone: "Flight to China".
              end: [...words(to), countryName(to.country)],
            },
          ]
        : [],
    ),
    ...stays.flatMap(({ from, to, town, where }): Had[] =>
      from === "" || to === ""
        ? []
        : [
            {
              ...{ kind: "stay", from, to, time: null, number: null, start: [] },
              end: [town, ...(where === "" ? [] : [where])],
            },
          ],
    ),
  ]);
  all.sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0));
  const encoder = new TextEncoder();
  let bytes = 0;
  const fits = all.findIndex((one) => {
    bytes += encoder.encode(JSON.stringify(one)).length + 1;
    return bytes > BYTES_MOST;
  });
  return all.slice(0, Math.min(HAVE_MOST, fits < 0 ? all.length : fits));
}
