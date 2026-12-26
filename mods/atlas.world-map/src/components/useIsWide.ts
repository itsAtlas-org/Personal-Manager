// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether the window has room for the list beside the map, at PM's text size. Where it hasn't, the list lies
// over the map until the person picks somebody or hides it.

import { useSyncExternalStore } from "react";

/** The least width for both, in the page's own letter size (rem). */
export const WIDE_REM = 44;

const subscribe = (listener: () => void): (() => void) => {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
};

export const useIsWide = (textScale: number): boolean =>
  useSyncExternalStore(subscribe, () => window.innerWidth >= WIDE_REM * 16 * textScale);
