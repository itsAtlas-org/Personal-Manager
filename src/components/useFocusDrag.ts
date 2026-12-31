// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Dragging one of Focus's sections by its heading, or by the handle beside it, to another place on
// the tab. Where it may land is lib/focusPrefs' business; this is only the gesture, on the same
// terms as the sidebar's (`useNavDrag`) and the Runway's: pointer events with the listeners on
// `window`, never HTML5 drag and drop; the place decided from the sections' boxes at every move;
// nothing rearranged until the drop, only a line drawn where it would go; and Escape, a cancelled
// pointer or a window that loses focus puts it back.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { FocusColumn, FocusPanel } from "../lib/focusPrefs";
import { DRAG_THRESHOLD_PX, edgeScrollStep } from "./calendar/views/useRunwayDrag";
import { scrollerOf, swallowNextClick } from "./useNavDrag";
import { say } from "../kit/lib/words";

export interface FocusDrop {
  column: FocusColumn;
  /** The section it would land above, or null for the end of the column. */
  before: FocusPanel | null;
}

/** The line that shows the drop, in px from the page's own corner. */
export interface FocusDropLine {
  left: number;
  top: number;
  width: number;
}

export interface FocusDrag {
  dragging: FocusPanel | null;
  line: FocusDropLine | null;
  onPointerDown: (e: ReactPointerEvent, id: FocusPanel) => void;
}

interface Box {
  id: FocusPanel;
  column: FocusColumn;
  rect: DOMRect;
}

/** The sections with something in them, in the order they are drawn. */
function boxesIn(page: HTMLElement): Box[] {
  return [...page.querySelectorAll<HTMLElement>("[data-focus-panel]")]
    .map((el) => ({
      id: el.dataset.focusPanel as FocusPanel,
      column: el.dataset.focusColumn as FocusColumn,
      rect: el.getBoundingClientRect(),
    }))
    .filter((b) => b.rect.height > 1);
}

/** Where a section let go at `x`, `y` lands, and the line for it. The columns are the
 *  `[data-focus-drop]` boxes: side by side the pointer picks one, and on the one-column page there is
 *  a single box whose sections still belong to either. */
export function focusDropAt(
  page: HTMLElement,
  dragged: FocusPanel,
  x: number,
  y: number,
): { drop: FocusDrop; line: FocusDropLine } | null {
  const origin = page.getBoundingClientRect();
  const zones = [...page.querySelectorAll<HTMLElement>("[data-focus-drop]")].map((el) => ({
    column: el.dataset.focusDrop as FocusColumn | "both",
    rect: el.getBoundingClientRect(),
  }));
  if (zones.length === 0) return null;
  const off = (r: DOMRect) => Math.max(r.left - x, x - r.right, 0);
  // The strip offered in place of an empty column lies over the full one, so the narrower wins.
  const [zone] = zones.sort((a, b) => off(a.rect) - off(b.rect) || a.rect.width - b.rect.width);
  const here = boxesIn(page).filter((b) => zone.column === "both" || b.column === zone.column);
  const others = here.filter((b) => b.id !== dragged);
  const next = others.find((b) => y < b.rect.top + b.rect.height / 2);
  const last = others[others.length - 1];
  // The line sits in the gap, held clear of the sections either side of it.
  const top = next
    ? next.rect.top - 12
    : last
      ? last.rect.bottom + 10
      : Math.max(zone.rect.top, origin.top);
  return {
    drop: {
      column: (next ?? last)?.column ?? (zone.column === "both" ? "left" : zone.column),
      before: next?.id ?? null,
    },
    line: {
      left: zone.rect.left - origin.left,
      top: Math.max(0, top - origin.top),
      width: zone.rect.width,
    },
  };
}

export function useFocusDrag(
  pageRef: { current: HTMLElement | null },
  opts: {
    name: (id: FocusPanel) => string;
    onDrop: (id: FocusPanel, drop: FocusDrop) => void;
    say: (text: string) => void;
  },
): FocusDrag {
  const [dragging, setDragging] = useState<FocusPanel | null>(null);
  const [line, setLine] = useState<FocusDropLine | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent, id: FocusPanel) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      stopRef.current?.();
      const start = { x: e.clientX, y: e.clientY };
      let last = start;
      let phase: "pressed" | "dragging" | "abandoned" = "pressed";
      let drop: FocusDrop | null = null;
      let frame = 0;

      const locate = () => {
        const at = pageRef.current && focusDropAt(pageRef.current, id, last.x, last.y);
        drop = at ? at.drop : null;
        setLine(at ? at.line : null);
      };
      const stopScroll = () => {
        if (frame !== 0) cancelAnimationFrame(frame);
        frame = 0;
      };
      const scrollTick = () => {
        frame = 0;
        const scroller = pageRef.current && scrollerOf(pageRef.current);
        if (phase !== "dragging" || !scroller) return;
        const step = edgeScrollStep(last.x, last.y, scroller.getBoundingClientRect());
        const before = scroller.scrollTop;
        scroller.scrollTop = before + step;
        if (step === 0 || scroller.scrollTop === before) return;
        locate();
        frame = requestAnimationFrame(scrollTick);
      };
      const clearView = () => {
        stopScroll();
        setDragging(null);
        setLine(null);
      };
      const end = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("selectstart", onSelectStart, true);
        stopRef.current = null;
        clearView();
      };
      const onMove = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        if (phase === "abandoned") return;
        if (phase === "pressed") {
          if (Math.hypot(last.x - start.x, last.y - start.y) < DRAG_THRESHOLD_PX) return;
          phase = "dragging";
          window.getSelection?.()?.removeAllRanges();
          setDragging(id);
          optsRef.current.say(
            say("{name} picked up. Release to drop, Escape to cancel.", {
              name: optsRef.current.name(id),
            }),
          );
        }
        locate();
        if (frame === 0) frame = requestAnimationFrame(scrollTick);
      };
      const onUp = (ev: PointerEvent) => {
        const was = phase;
        last = { x: ev.clientX, y: ev.clientY };
        if (was === "dragging") locate();
        const at = drop;
        end();
        if (was === "pressed") return;
        swallowNextClick();
        if (was === "dragging" && at) optsRef.current.onDrop(id, at);
      };
      const putBack = () =>
        optsRef.current.say(say("{name} put back.", { name: optsRef.current.name(id) }));
      const onCancel = () => {
        const was = phase;
        end();
        if (was === "dragging") putBack();
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || phase === "abandoned") return;
        if (phase === "pressed") return end();
        ev.preventDefault();
        ev.stopPropagation();
        // The listeners stay until the button comes up, for the click that follows it.
        phase = "abandoned";
        clearView();
        putBack();
      };
      const onSelectStart = (ev: Event) => ev.preventDefault();

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("selectstart", onSelectStart, true);
      stopRef.current = end;
    },
    [pageRef],
  );

  return { dragging, line, onPointerDown };
}
