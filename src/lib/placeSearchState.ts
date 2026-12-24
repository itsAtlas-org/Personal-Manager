// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The address search's switch, service address and this computer's yes, read once and shared: every
// address row in an open editor, the record's Find on map and Settings → Connectors show the same
// answer, and a change in one reaches the others. Until it has loaded (or if it can't be read) it is
// null, and Find isn't drawn: an address is always plain text first.

import { useEffect, useSyncExternalStore } from "react";
import { getPlaceSearch } from "./ipc";
import type { PlaceSearchState } from "./types";

let current: PlaceSearchState | null = null;
let loading = false;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

/** Read it again from Rust (a failure leaves what is held). */
export function refreshPlaceSearch(): void {
  if (loading) return;
  loading = true;
  // Through a promise, so a call that throws at once (nothing there to call) is a failure too.
  Promise.resolve()
    .then(() => getPlaceSearch())
    .then(
      (state) => {
        loading = false;
        if (state && typeof state === "object" && typeof state.on === "boolean") {
          current = state;
          emit();
        }
      },
      () => {
        loading = false;
      },
    );
}

/** What Rust says now, after a change the caller made (Settings, the disclosure's yes). */
export function setPlaceSearchState(state: PlaceSearchState): void {
  current = state;
  emit();
}

/** Forget what is held, so the next reader asks again. */
export function resetPlaceSearchState(): void {
  current = null;
  loading = false;
  emit();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The shared state, asked for the first time a screen that needs it is shown. */
export function usePlaceSearchState(): PlaceSearchState | null {
  const state = useSyncExternalStore(subscribe, () => current);
  useEffect(() => {
    if (current === null) refreshPlaceSearch();
  }, []);
  return state;
}
