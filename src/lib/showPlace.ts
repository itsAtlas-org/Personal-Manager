// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Show on map" on somebody's record in People (#1397): which mod it opens, and the one request PM holds
// while that mod's tab is still opening.
//
// The button is there only where it works: a mod whose row says it `showsPlaces` (it runs, may know where
// people are, has a tab and knows the event `map.showPlace`). No such mod, no button and no hint of one.
//
// An event reaches only a frame that is there to hear it, and pressing the button is what opens the tab. So
// the press is held here, the newest one alone, until the mod's frame has asked for its port (ModFrame), and
// goes with it then. It is dropped as soon as it could mean something else: the tab was left, the mod was
// paused, removed or may no longer know where people are, PM locked, or the vault closed or changed (every
// row is forgotten then, ModRowsProvider). It is kept in memory and nowhere else, and it is three keys of
// PM's own: no name, no address and no position.

import { useCallback, useState } from "react";

import type { View } from "./nav";
import { useModRows } from "./modRows";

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
  taken: (press: HeldPlace) => void;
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
  const [held, setHeld] = useState<HeldPlace | null>(null);
  const maps = open ? rows.filter((row) => row.showsPlaces).map((row) => row.id) : [];
  const [mapId] = maps;

  // Dropped before anything of this render reaches a frame.
  if (held !== null && !(view === `mod:${held.modId}` && maps.includes(held.modId))) setHeld(null);

  const show = (place: PlaceKeys) => {
    if (mapId === undefined) return;
    setHeld({ modId: mapId, place });
    onOpen(`mod:${mapId}`);
  };
  const taken = useCallback(
    (press: HeldPlace) => setHeld((now) => (now === press ? null : now)),
    [],
  );
  return { show: mapId === undefined ? undefined : show, held, taken };
}
