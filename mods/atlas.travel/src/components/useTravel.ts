// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store's state for React: a component that reads it is drawn again whenever anything changed.

import { useCallback, useSyncExternalStore } from "react";
import type { TravelState, TravelStore } from "../trips/types";

export function useTravel(store: TravelStore): TravelState {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  return useSyncExternalStore(subscribe, () => store.get());
}
