// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Show on map" on somebody's record in People (#1397): which mod it opens, and the one request PM holds
// while that mod's tab is still opening.
//
// The button is there only where it works: a mod whose row says it `showsPlaces` (it runs, may know where
// people are, has a tab and knows the event `map.showPlace`). No such mod, no button and no hint of one.
//
// The press waits for the map's frame as heldPress.ts says. It is three keys of PM's own: no name, no address
// and no position.

import { useHeldPress, type HeldPress } from "./heldPress";
import { useModRows } from "./modRows";
import type { View } from "./nav";

/** One of somebody's places, by the keys `people.places` gives it. */
export interface PlaceKeys {
  /** `people.uid`. */
  person: string;
  kind: "address" | "now";
  /** The detail's id. */
  id: string;
}

/** One press of the button. Another press is another object, also for the same place. */
export interface HeldPlace {
  modId: string;
  place: PlaceKeys;
}

export interface ShowPlace {
  /** Open the map on this place; undefined where there is no map to open. */
  show: ((place: PlaceKeys) => void) | undefined;
  /** The press that waits for its frame. */
  held: HeldPlace | null;
  /** The frame was handed `press`. */
  taken: (press: HeldPress) => void;
}

export function useShowPlace({
  view,
  open,
  onOpen,
}: {
  view: View;
  /** The store is open past every gate, and PM isn't locked. */
  open: boolean;
  onOpen: (view: View) => void;
}): ShowPlace {
  const { rows } = useModRows();
  const maps = open ? rows.filter((row) => row.showsPlaces).map((row) => row.id) : [];
  const [mapId] = maps;
  const { held, press, taken } = useHeldPress<HeldPlace>(view, maps, onOpen);
  const show =
    mapId === undefined ? undefined : (place: PlaceKeys) => press({ modId: mapId, place });
  return { show, held, taken };
}
