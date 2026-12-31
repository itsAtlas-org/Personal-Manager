// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Dragging the sign that says PM is listening, when it lies on something the user wants to see.

import { type RefCallback, useCallback, useEffect, useRef, useState } from "react";

import type { Field } from "./field";

/** Where the user has put it: from the side of the window it is nearer to, so that it has room to grow. */
export interface Place {
  side: "left" | "right";
  x: number;
  top: number;
}

const MARGIN = 8;
/** Less than this is a hand that shook. */
const STARTS = 3;

/** Where something of this size may go, all of it in the window. */
export function placeFor(left: number, top: number, width: number, height: number): Place {
  const within = (at: number, room: number) => Math.max(MARGIN, Math.min(at, room - MARGIN));
  const x = within(left, window.innerWidth - width);
  const right = window.innerWidth - width - x;
  return {
    ...(x <= right ? { side: "left", x } : { side: "right", x: Math.max(MARGIN, right) }),
    top: within(top, window.innerHeight - height),
  };
}

/** `place` is null until it is dragged, and again for another box or another size of the window. `handle` goes
 *  on the sign: all of it moves it but its buttons. */
export function useMoving(field: Field | null): {
  place: Place | null;
  handle: RefCallback<HTMLElement>;
} {
  const [place, setPlace] = useState<Place | null>(null);
  useEffect(() => setPlace(null), [field]);
  useEffect(() => {
    const back = () => setPlace(null);
    window.addEventListener("resize", back);
    return () => window.removeEventListener("resize", back);
  }, []);

  const letGo = useRef<() => void>(undefined);
  // On the element itself: its host keeps presses from the page, and so from React.
  const handle = useCallback((el: HTMLElement | null) => {
    letGo.current?.();
    letGo.current = undefined;
    if (!el) return;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target instanceof Element && e.target.closest("button"))) return;
      const from = el.getBoundingClientRect();
      let moved = false;
      const move = (to: PointerEvent) => {
        const [x, y] = [to.clientX - e.clientX, to.clientY - e.clientY];
        moved ||= Math.hypot(x, y) >= STARTS;
        if (moved) setPlace(placeFor(from.left + x, from.top + y, from.width, from.height));
      };
      const end = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", end);
        el.removeEventListener("pointercancel", end);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
      letGo.current = () => {
        end();
        el.removeEventListener("pointerdown", down);
      };
      el.setPointerCapture(e.pointerId);
    };
    el.addEventListener("pointerdown", down);
    letGo.current = () => el.removeEventListener("pointerdown", down);
  }, []);
  return { place, handle };
}
