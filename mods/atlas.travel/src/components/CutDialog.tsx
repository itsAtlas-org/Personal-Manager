// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Splitting a trip that is written down, or joining it with the one before or after it.

import { Button, Dialog } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { reasons } from "../trips/cut";
import { besides, isCuttable, staysInOrder, tripName } from "../trips/trip";
import type { TravelStore, Trip } from "../trips/types";
import { CutList } from "./CutList";
import { daysText } from "./words";

export function CutDialog({
  trip,
  trips,
  store,
  onJoined,
  onClose,
}: {
  trip: Trip;
  trips: readonly Trip[];
  store: TravelStore;
  /** Told which trip is both of them now. */
  onJoined: (id: string) => void;
  onClose: () => void;
}) {
  const stays = staysInOrder(trip.stays);
  const near = besides(trips, trip);
  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Split or join {name}", { name: tripName(trip) })}
      footer={
        <Button variant="tertiary" onClick={onClose}>
          {say("Close")}
        </Button>
      }
    >
      <div className="mt-4 space-y-4 text-sm leading-relaxed text-ink2">
        <p>
          {isCuttable(trip)
            ? say(
                "Each journey and each day of the diary goes with its own part. The name, the costs, the checklist, the documents and the picture stay with the first.",
              )
            : say("A trip can be split when it has two places with days.")}
        </p>
        <CutList
          stays={stays}
          reasons={isCuttable(trip) ? reasons({ ...trip, stays }) : []}
          canSplit={isCuttable(trip)}
          joins={near.map((other) => ({
            name: tripName(other),
            about: daysText(other),
            onJoin: () => {
              const both = store.joinTrips(trip.id, other.id);
              if (both === null) onClose();
              else onJoined(both);
            },
          }))}
          onSplit={(places) => {
            store.splitTrip(
              trip.id,
              places.map((n) => stays[n].id),
            );
            onClose();
          }}
        />
      </div>
    </Dialog>
  );
}
