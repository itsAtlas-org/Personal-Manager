// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// How large a document is shown: by buttons (components/ZoomControl), by Ctrl (Cmd on a Mac) with the
// wheel, + - and 0, and by pinching on a trackpad, which reaches a page as a wheel with Ctrl. What is
// under the pointer stays there, as in any document app.
//
// The page inside grows and shrinks by itself from `zoom`; this only says how much and keeps the place.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const LEAST = 0.25;
const MOST = 4;

/** The next step up or down from any size, or undefined at the end. */
export function zoomStep(zoom: number, by: 1 | -1): number | undefined {
  return by > 0 ? ZOOM_STEPS.find((s) => s > zoom) : ZOOM_STEPS.filter((s) => s < zoom).pop();
}

/** How much one wheel event grows it. A mouse wheel comes in notches of about 100, a pinch in many
 *  small amounts. */
export function wheelFactor(deltaY: number, deltaMode: number): number {
  if (deltaMode !== 0 || Math.abs(deltaY) >= 40) return deltaY < 0 ? 1.1 : 1 / 1.1;
  return Math.exp(-deltaY * 0.01);
}

/** The part of the page that scrolls and holds the pointer: the page's own box, or one inside it that
 *  scrolls by itself, as a spreadsheet does. */
function scrollerAt(host: HTMLElement, from: EventTarget | null): HTMLElement {
  const inner = from instanceof Element ? from.closest<HTMLElement>("[data-zoom-scroll]") : null;
  return inner && host.contains(inner)
    ? inner
    : (host.querySelector<HTMLElement>("[data-zoom-scroll]") ?? host);
}

// The open documents, the last opened at the end: the keys are for that one alone, so an editor over
// the reader doesn't zoom both.
const open: symbol[] = [];

export interface DocZoom {
  zoom: number;
  setZoom: (zoom: number) => void;
  /** For the element that scrolls the page. */
  scroller: (el: HTMLElement | null) => void;
}

/** `of` is what is shown: another document starts at its own size again. */
export function useDocZoom(of: unknown): DocZoom {
  const [zoom, set] = useState(1);
  const [host, setHost] = useState<HTMLElement | null>(null);
  // Not rounded, so that small pinches add up.
  const exact = useRef(1);
  const hold = useRef<{ el: HTMLElement; x: number; y: number; left: number; top: number } | null>(
    null,
  );

  const change = useCallback(
    (next: number, at?: { target: EventTarget | null; x: number; y: number }) => {
      exact.current = Math.min(Math.max(next, LEAST), MOST);
      if (host && !hold.current) {
        const el = scrollerAt(host, at?.target ?? null);
        const box = el.getBoundingClientRect();
        const x = at ? at.x - box.left : 0;
        const y = at ? at.y - box.top : 0;
        hold.current = {
          el,
          x,
          y,
          left: (el.scrollLeft + x) / (el.scrollWidth || 1),
          top: (el.scrollTop + y) / (el.scrollHeight || 1),
        };
      }
      set(Math.round(exact.current * 100) / 100);
    },
    [host],
  );
  const setZoom = useCallback((next: number) => change(next), [change]);

  useLayoutEffect(() => {
    const held = hold.current;
    hold.current = null;
    if (!held) return;
    held.el.scrollLeft = held.left * held.el.scrollWidth - held.x;
    held.el.scrollTop = held.top * held.el.scrollHeight - held.y;
  }, [zoom]);

  useEffect(() => {
    exact.current = 1;
    hold.current = null;
    set(1);
  }, [of]);

  useEffect(() => {
    if (!host) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
      e.preventDefault(); // Needs a listener that isn't passive, which React's own is.
      change(exact.current * wheelFactor(e.deltaY, e.deltaMode), {
        target: e.target,
        x: e.clientX,
        y: e.clientY,
      });
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, [host, change]);

  useEffect(() => {
    const me = Symbol("document");
    open.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return;
      if (open[open.length - 1] !== me) return;
      const by = e.key === "+" || e.key === "=" ? 1 : e.key === "-" || e.key === "_" ? -1 : 0;
      if (by === 0 && e.key !== "0") return;
      e.preventDefault();
      const next = by === 0 ? 1 : zoomStep(exact.current, by);
      if (next !== undefined) change(next);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      open.splice(open.indexOf(me), 1);
      window.removeEventListener("keydown", onKey);
    };
  }, [change]);

  return { zoom, setZoom, scroller: setHost };
}
