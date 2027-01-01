// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Ticking many boxes of a list at once: after a click on one, Shift and a click on another gives everything
// between the two what that one gets, as in any list of files or mails.

import { useRef, type MouseEvent, type SyntheticEvent } from "react";

export interface TickRun<K> {
  /** For the box of `key`, in its `onChange`: `on` is what it is to be. */
  tick: (event: SyntheticEvent, key: K, on: boolean) => void;
}

/** `keys` are the list's as it is shown, from the top; `put` ticks some of them or unticks them. */
export function useTickRun<K>(
  keys: readonly K[],
  put: (keys: readonly K[], on: boolean) => void,
): TickRun<K> {
  /** The one that was clicked last. */
  const last = useRef<K | null>(null);
  return {
    tick(event, key, on) {
      // A box changes by a click, also when its label or the space bar did it, and that says whether Shift was held.
      const { shiftKey } = event.nativeEvent as unknown as { shiftKey?: boolean };
      const [here, there] = [
        keys.indexOf(key),
        last.current === null ? -1 : keys.indexOf(last.current),
      ];
      last.current = key;
      if (shiftKey !== true || here < 0 || there < 0) put([key], on);
      else put(keys.slice(Math.min(here, there), Math.max(here, there) + 1), on);
    },
  };
}

/** For the box's label, in its `onMouseDown`: Shift and a click would mark the text between as well. */
export const keepUnmarked = (event: MouseEvent): void => {
  if (event.shiftKey) event.preventDefault();
};
