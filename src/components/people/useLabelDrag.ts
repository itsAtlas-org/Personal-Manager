// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Dragging a label in the People sidebar: onto another label to put it under that one, onto All or an
// empty part of the sidebar to take it out to the top level. In the shape of PM's other drags
// (`useNavDrag`, `useRunwayDrag`): pointer events with the listeners on `window` for the gesture's life,
// never HTML5 drag and drop; what is under the pointer is found by geometry on every move, from the rows'
// `[data-label-drop]` boxes; nothing moves until the drop; and Escape, a cancelled pointer or the window
// losing focus calls it off.
//
// The rows are small and a hand slips, so a press has to move as far as a sidebar tab may stray in its hold
// before it picks a label up, and one let go again close by (`CLICK_REACH_PX`) is still the click it began
// as, where it could do nothing, or is asked about, where it could move the label. A drop changes nothing by
// itself: `onDrop` also asks when more than the label would be renamed. There is no keyboard twin: the
// label's menu has Put under….

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { labelsToGoUnder } from "../../lib/peopleLabels";
import type { PersonLabel } from "../../lib/types";
import { edgeScrollStep } from "../calendar/views/useRunwayDrag";
import { NAV_SLIP_PX, scrollerOf, swallowNextClick } from "../useNavDrag";
import { say } from "../../kit/lib/words";

/** A drag that never got this far from where it began may have been a click: about two thirds of a row. */
const CLICK_REACH_PX = 24;

/** Presses that never pick a label up: its fold and its ⋯ button. */
const NO_DRAG = "[data-label-nodrag]";

/** What a row takes, in its `data-label-drop`: a label's id, All (the top level), or nothing at all. */
export const DROP_ON_TOP = "top";
export const DROP_ON_NOTHING = "none";

/** Where a drop would put the label: under this one, or `null` for the top level. */
export interface LabelDropAt {
  parentId: number | null;
}

export interface LabelDrag {
  /** The label picked up. */
  dragging: number | null;
  /** Where letting go now would put it; null when it would go nowhere. */
  over: LabelDropAt | null;
  /** What the live region says. */
  said: string;
  onPointerDown: (e: ReactPointerEvent) => void;
}

interface Handlers {
  /** `ask`: it moved so little that it may have been meant as a click. */
  onDrop: (label: PersonLabel, parentId: number | null, ask: boolean) => void;
  /** The label was clicked, with a slip in it. */
  onPick: (label: PersonLabel) => void;
}

/** Where a drop at `x`, `y` would put `label`, or null for nowhere: off the sidebar, on a row that takes
 *  nothing, on itself or one below it, or where it already is. */
function dropAt(
  nav: HTMLElement,
  labels: readonly PersonLabel[],
  label: PersonLabel,
  x: number,
  y: number,
): LabelDropAt | null {
  const box = nav.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
  // The first row that ends under the pointer, so the hair between two rows belongs to the second. Past the
  // last of them is the empty part.
  const row = [...nav.querySelectorAll<HTMLElement>("[data-label-drop]")].find(
    (el) => y < el.getBoundingClientRect().bottom,
  );
  const on = row?.dataset.labelDrop ?? DROP_ON_TOP;
  if (on === DROP_ON_NOTHING) return null;
  if (on === DROP_ON_TOP) return label.parent_id === null ? null : { parentId: null };
  const parentId = Number(on);
  return labelsToGoUnder(labels, label.id).some((l) => l.id === parentId) ? { parentId } : null;
}

export function useLabelDrag(
  navRef: { current: HTMLElement | null },
  labels: readonly PersonLabel[],
  handlers: Handlers,
): LabelDrag {
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<LabelDropAt | null>(null);
  const [said, setSaid] = useState("");
  const now = useRef({ labels, ...handlers });
  now.current = { labels, ...handlers };
  // The live gesture's teardown, so an unmount in the middle of one leaves no listener behind.
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      // The main button alone: a Mac's Ctrl-click is a right-click.
      if (e.button !== 0 || e.isPrimary === false) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      const nav = navRef.current;
      if (!target || !nav?.contains(target) || target.closest(NO_DRAG)) return;
      const id = Number(target.closest<HTMLElement>("[data-label-drop]")?.dataset.labelDrop);
      const held = () => now.current.labels.find((l) => l.id === id);
      const name = held()?.short;
      if (name === undefined) return;
      stopRef.current?.();
      setSaid("");

      // The label's own button; null for a press beside it, which clicks nothing.
      const pressed = target.closest("[data-label-main]");
      const start = { x: e.clientX, y: e.clientY };
      let last = start;
      // The furthest it has been from there: one taken away and brought back is a drag thought better of.
      let reach = 0;
      const follow = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        reach = Math.max(reach, Math.hypot(last.x - start.x, last.y - start.y));
      };
      // "abandoned" after Escape, until the button comes up: its click is still the drag's.
      let phase: "pressed" | "dragging" | "abandoned" = "pressed";
      let frame = 0;

      const locate = () => {
        const el = navRef.current;
        const label = held();
        const at = el && label ? dropAt(el, now.current.labels, label, last.x, last.y) : null;
        setOver((was) => (was?.parentId === at?.parentId && !was === !at ? was : at));
        return at;
      };
      // Near the sidebar's top or bottom edge it scrolls, a step a frame.
      const scrollTick = () => {
        frame = 0;
        const scroller = navRef.current ? scrollerOf(navRef.current) : null;
        if (phase !== "dragging" || !scroller) return;
        const step = edgeScrollStep(last.x, last.y, scroller.getBoundingClientRect());
        const before = scroller.scrollTop;
        scroller.scrollTop = before + step;
        if (step === 0 || scroller.scrollTop === before) return;
        locate();
        frame = requestAnimationFrame(scrollTick);
      };
      const clearView = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        setDragging(null);
        setOver(null);
      };
      const end = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onCancel);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("selectstart", onSelectStart, true);
        stopRef.current = null;
        clearView();
      };

      const onMove = (ev: PointerEvent) => {
        follow(ev);
        if (phase === "pressed") {
          if (reach < NAV_SLIP_PX) return;
          phase = "dragging";
          window.getSelection?.()?.removeAllRanges();
          setDragging(id);
          setSaid(
            say(
              "{name} picked up. Release it on a label to put it under that one, or press Escape.",
              { name },
            ),
          );
        }
        if (phase !== "dragging") return;
        locate();
        if (frame === 0) frame = requestAnimationFrame(scrollTick);
      };
      const onUp = (ev: PointerEvent) => {
        follow(ev);
        const was = phase;
        const at = was === "dragging" ? locate() : null;
        end();
        const label = held();
        // Never picked up, and let go on the button it was pressed on: the browser makes the click. A few
        // pixels are enough to leave a row, though, and then it makes none.
        if (was === "pressed" && (!pressed || pressed.contains(ev.target as Node))) return;
        swallowNextClick();
        if (was === "abandoned") return;
        const slipped = reach < CLICK_REACH_PX;
        if (!at && label && slipped && pressed) {
          setSaid("");
          now.current.onPick(label);
          return;
        }
        if (!at || !label) return setSaid(say("{name} put back.", { name }));
        setSaid("");
        now.current.onDrop(label, at.parentId, slipped);
      };
      const onCancel = () => {
        const was = phase;
        end();
        if (was === "dragging") setSaid(say("{name} put back.", { name }));
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || phase !== "dragging") return;
        ev.preventDefault();
        ev.stopPropagation();
        phase = "abandoned";
        clearView();
        setSaid(say("{name} put back.", { name }));
      };
      // The wheel moves another row under a pointer that stays where it is.
      const onScroll = () => {
        if (phase === "dragging") locate();
      };
      const onSelectStart = (ev: Event) => {
        if (phase !== "pressed") ev.preventDefault();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("blur", onCancel);
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("selectstart", onSelectStart, true);
      stopRef.current = end;
    },
    [navRef],
  );

  return { dragging, over, said, onPointerDown };
}
