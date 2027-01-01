// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Help mode as the title bar sees it. The bar is above App (main.tsx), and App holds the switch, so App's
// overlay tells here whether there is a help mode to turn on and what it is now. Without an overlay
// (loading, setup, the locked screen, the pop-out Calendar) there is nothing to explain, and no button.

import { useEffect, useSyncExternalStore } from "react";
import type { HelpState } from "./help";

let shown: HelpState | null = null;
const listeners = new Set<() => void>();

function show(next: HelpState | null) {
  shown = next;
  listeners.forEach((tell) => tell());
}

/** For the overlay that explains: the title bar has its button while this is mounted. */
export function useOfferHelpMode({ enabled, setEnabled }: HelpState): void {
  useEffect(() => {
    show({ enabled, setEnabled });
  }, [enabled, setEnabled]);
  useEffect(() => () => show(null), []);
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

/** Help mode and its switch, or null where nothing can be explained. */
export const useOfferedHelpMode = (): HelpState | null =>
  useSyncExternalStore(subscribe, () => shown);
