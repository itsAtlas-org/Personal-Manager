// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own scrolls of the Month and Year streams (a cursor move from outside: ‹ ›, a key, Today, the
// mini-calendar). While one runs, the stream's scroll events are PM's, and must not be reported back
// as the user moving the cursor, or the view chases its own glide. `programmaticRef` is that guard.
//
// Latest wins: a held key starts a new scroll before the last has ended, and the guard belongs to the
// newest. An older call's 700 ms safety timer used to free it mid-glide, and the month the glide was
// passing then overwrote the one the key had stepped to.

import { useCallback, useEffect, useRef } from "react";
import { scrollBehavior } from "../../../theme";

/** How long to wait for `scrollend` before freeing the guard anyway (it doesn't fire when the scroll
 *  is already at its target). */
const SAFETY_MS = 700;

/** How near its target a scroll must end to have arrived: `scrollTop` is fractional and snaps to the
 *  device pixel grid, and the target is clamped to what the scroller can reach. */
const ARRIVED_PX = 2;

/**
 * `onCut` runs when the safety timer, not an arrival, frees the guard with the scroll somewhere other
 * than where it was sent: the user took the scroller over mid-glide. Nothing else would report where
 * the view now sits (the scroll events in between were taken for PM's own, and none follows), so the
 * header would keep the glide's target until the next scroll. Not run on an arrival: the cursor the
 * glide was sent to is already right, and a report there would replace it (#1233).
 */
export function useProgrammaticScroll(onCut?: () => void) {
  const programmaticRef = useRef(false);
  const tokenRef = useRef(0);
  // Drops the last call's `scrollend` listener and timer, leaving the guard as it is.
  const dropRef = useRef<(() => void) | null>(null);
  const onCutRef = useRef(onCut);
  onCutRef.current = onCut;

  /** `slack`: how far past `top` the engine may settle on purpose, where the scroller snaps to a
   *  point that isn't `top` (the Year stream's markers sit below its padding). */
  const scrollTo = useCallback((el: HTMLElement, top: number, smooth: boolean, slack = 0) => {
    dropRef.current?.();
    const token = ++tokenRef.current;
    programmaticRef.current = true;
    el.scrollTo({ top, behavior: scrollBehavior(smooth) });
    let timer = 0;
    const drop = () => {
      el.removeEventListener("scrollend", onEnd);
      window.clearTimeout(timer);
    };
    const arrived = () => {
      const reachable = Math.max(0, el.scrollHeight - el.clientHeight);
      return Math.abs(el.scrollTop - Math.min(top, reachable)) <= ARRIVED_PX + slack;
    };
    const release = () => {
      drop();
      // Only the newest scroll frees the guard.
      if (tokenRef.current === token) programmaticRef.current = false;
    };
    const onTimer = () => {
      const newest = tokenRef.current === token;
      release();
      if (newest && !arrived()) onCutRef.current?.();
    };
    // A `scrollend` is this scroll's only if the scroll has got where it was sent. Restarting a smooth
    // scroll (a held key) ends the interrupted one with a `scrollend` of its own, delivered a few
    // pixels into the new glide: taken for the end of it, it freed the guard, the month the glide was
    // passing was reported as the user's, and the cursor stepped back (#1232). The look comes BEFORE
    // `drop`: a stray one must leave the listener and the timer where they are, so the real end, or
    // the timer, still frees the guard. The timer frees it wherever the scroll is: one that began at
    // its target raises no `scrollend`, and one the user cut short ends nowhere near it (`onCut`).
    const onEnd = () => {
      if (arrived()) release();
    };
    el.addEventListener("scrollend", onEnd);
    timer = window.setTimeout(onTimer, SAFETY_MS);
    dropRef.current = drop;
  }, []);

  useEffect(() => () => dropRef.current?.(), []);

  return { programmaticRef, scrollTo };
}
