// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store's state for React: a component that reads it is drawn again whenever anything changed.

import { useSyncExternalStore } from "react";
import type { RememberState, RememberStore } from "../recall/store";

export const useRemember = (store: RememberStore): RememberState =>
  useSyncExternalStore(store.subscribe, store.get);
