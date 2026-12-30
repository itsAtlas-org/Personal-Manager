// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A button of PM's that opens a mod's tab and has something to hand to it: "Show on map" on a record in
// People (showPlace.ts), "Add to Finances" on an event in the Calendar (addToMod.ts).
//
// An event reaches only a frame that is there to hear it, and pressing the button is what opens the tab. So
// the press is held here, the newest one alone, until the mod's frame has asked for its port (ModFrame), and
// goes with it then. It is dropped as soon as it could mean something else: the tab was left, the mod was
// paused, removed or may no longer have it, PM locked, or the vault closed or changed (every row is
// forgotten then, ModRowsProvider). It is kept in memory and nowhere else.

import { useCallback, useState } from "react";

import type { HeldEvent } from "./addToMod";
import type { View } from "./nav";
import type { HeldPlace } from "./showPlace";

/** What a frame can be handed. Another press is another object, also for the same thing. */
export type HeldPress = HeldPlace | HeldEvent;

export function useHeldPress<T extends HeldPress>(
  view: View,
  /** The mods that may be handed one now. */
  mods: readonly string[],
  onOpen: (view: View) => void,
): { held: T | null; press: (press: T) => void; taken: (press: HeldPress) => void } {
  const [held, setHeld] = useState<T | null>(null);
  // Dropped before anything of this render reaches a frame.
  if (held !== null && !(view === `mod:${held.modId}` && mods.includes(held.modId))) setHeld(null);
  const press = (press: T) => {
    setHeld(press);
    onOpen(`mod:${press.modId}`);
  };
  const taken = useCallback(
    (press: HeldPress) => setHeld((now) => (now === press ? null : now)),
    [],
  );
  return { held, press, taken };
}
