// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The trips that were found, to tick, and to split and join before they are kept.

import { useState } from "react";
import { Button } from "../../../../src/kit";
import { useTickRun } from "../../../../src/kit/lib/useTickRun";
import { say } from "../../../../src/kit/lib/words";
import { mayJoin, reasons } from "../trips/cut";
import { bareTrip, tripName } from "../trips/trip";
import type { FoundTrip } from "../trips/types";
import { Choice, RunHint } from "./Choice";
import { CutList, mayBeText } from "./CutList";
import { countText, daysText } from "./words";

export const named = ({ from, to, stays, journeys }: FoundTrip): string =>
  tripName({
    ...bareTrip(from, to),
    id: "",
    stays: stays.map((s) => ({ id: "", ...s })),
    journeys: journeys.map((j) => ({ id: "", ...j })),
  });

function aboutTrip(trip: FoundTrip): string {
  const { length } = trip.journeys;
  const flown = trip.journeys.every(({ by }) => by === "flight");
  return [daysText(trip), length === 0 ? "" : countText(length, flown ? "flight" : "journey")]
    .filter((part) => part !== "")
    .join(" · ");
}

export function FoundTrips({
  trips,
  isOn,
  onTick,
  onSplit,
  onJoin,
}: {
  /** The newest first. */
  trips: readonly FoundTrip[];
  isOn: (trip: FoundTrip) => boolean;
  onTick: (some: readonly FoundTrip[], on: boolean) => void;
  onSplit: (trip: FoundTrip, places: readonly number[]) => void;
  /** With the one before it in time. */
  onJoin: (trip: FoundTrip) => void;
}) {
  const { tick } = useTickRun(trips, onTick);
  /** By its first day and not by itself: what becomes of one that is split or joined stays open. */
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  if (trips.length === 0) return null;
  const turn = (from: string) => {
    const next = new Set(open);
    if (!next.delete(from)) next.add(from);
    setOpen(next);
  };
  return (
    <fieldset data-help="travel-finding">
      <legend className="mb-1 text-xs font-medium text-ink2">{say("Trips")}</legend>
      <RunHint of={trips.length} />
      <ul className="pm-scrollbars max-h-96 space-y-2 overflow-y-auto">
        {trips.map((trip, n) => {
          const why = reasons(trip);
          const name = named(trip);
          const isOpen = open.has(trip.from);
          const before = trips[n + 1] as FoundTrip | undefined;
          const after = trips[n - 1] as FoundTrip | undefined;
          const joins = [
            ...(before && mayJoin(before, trip)
              ? [{ other: before, first: before, last: trip }]
              : []),
            ...(after && mayJoin(trip, after) ? [{ other: after, first: trip, last: after }] : []),
          ].map(({ other, first, last }) => ({
            name: named(other),
            about: daysText(other),
            onJoin: () => {
              onJoin(last);
              setOpen(new Set([...open].filter((from) => from !== last.from).concat(first.from)));
            },
          }));
          return (
            <li key={`${trip.from} ${trip.to} ${n}`} className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <Choice
                  kind="checkbox"
                  checked={isOn(trip)}
                  onChange={(event) => tick(event, trip, event.target.checked)}
                  title={name}
                  about={aboutTrip(trip)}
                />
                {(trip.stays.length > 1 || joins.length > 0) && (
                  <Button
                    size="sm"
                    variant={mayBeText(why) === null ? "tertiary" : "secondary"}
                    className="shrink-0"
                    aria-expanded={isOpen}
                    aria-label={say("Split or join {name}", { name })}
                    onClick={() => turn(trip.from)}
                  >
                    {mayBeText(why) ?? say("Split or join")}
                  </Button>
                )}
              </div>
              {isOpen && (
                <div className="pl-5">
                  <CutList
                    stays={trip.stays}
                    reasons={why}
                    joins={joins}
                    onSplit={(places) => onSplit(trip, places)}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
