// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Holding a sidebar tab for a second picks it up; dragging it and letting go puts it there (Bobby:
// "Give it a second of holding before dragging so theres no accidents"). The rules of where it
// lands, pinning and unpinning included, are lib/nav's (`moveEntry`); this is only the gesture, in
// the shape of the Runway's (`useRunwayDrag`):
//
//   - no HTML5 drag and drop (Tauri's native file-drop handler swallows in-page HTML5 drags on
//     Windows): pointer events, with the listeners on `window` for the gesture's life;
//   - the hold is the threshold. A release before it is a click, and the pointer straying more than
//     a few pixels first gives the press back (it was a slip, or the start of a scroll), so a click
//     on a tab still only ever navigates. While it runs, a bar under the held tab fills toward the
//     pick-up (SidebarNav draws it), so the second is seen to run: the outline it replaced looked
//     like the pick-up's own, and a hand that moved on seeing it lost the press, with nothing on
//     screen to say so, every time (Bobby, 18 Dec: "it worked once then i cant get it to work
//     anymore");
//   - where the tab would land is decided by GEOMETRY, every move: the rows' `[data-nav-id]` boxes,
//     never the element the event hit, and nothing reorders under the pointer until the drop (rows
//     rebuilt under a moving pointer lose the gesture: the #698 lesson). A line drawn over the list
//     shows the place instead;
//   - Escape, pointercancel and the window losing focus put the tab back, with nothing written;
//   - a pick-up let go without moving is still the click it began as, so it navigates.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  dropSlot,
  moveEntry,
  navMoveFrame,
  navSlotAt,
  resolveNav,
  type NavContext,
  type NavEntryDef,
  type NavMoveFrame,
  type NavPlacement,
  type NavSlot,
} from "../lib/nav";
import { DRAG_THRESHOLD_PX, edgeScrollStep } from "./calendar/views/useRunwayDrag";

/** How long a tab is held before it is picked up. */
export const NAV_HOLD_MS = 1000;
/** When the held tab starts to show it is being held, so a deliberate hold isn't a guess. */
export const NAV_HOLD_HINT_MS = 300;
/** How far the pointer may stray during the hold before the press is just a press again. A hand
 *  kept still for a whole second still creeps: with real input through the compositor, 8 px of
 *  creep over the second lost the press at the 6 px this was. 10 is about what a desktop lets a
 *  press wander before it calls it a drag. */
export const NAV_SLIP_PX = 10;

/** Presses that never pick a tab up: a control of its own on a tab's row (Chats' "+ New"). */
const NO_DRAG = "[data-nav-nodrag]";

export interface NavDragInput {
  entries: readonly NavEntryDef[];
  placement: NavPlacement;
  ctx: NavContext;
  /** Whether the installed mods have been read. Until they have, a mod's tab is unknown rather than
   *  gone, and a drop would place the rest with no slot kept for it: nothing is picked up. */
  ready: boolean;
  /** What a hold that picks nothing up says when `ready` is false (`navMovesBlocked`), so a hold
   *  that does nothing isn't silent. */
  notReady?: string | null;
  /** Persist a move (the caller's `writeNavPlacement`), with the id of the tab that was dragged so
   *  the caller can give its button the keyboard focus a reorder can take away. */
  onMove: (next: NavPlacement, moved: string) => void;
}

export interface NavDrag {
  /** The tab being held, and its group mates, from the hint until it is picked up or let go. */
  pressing: readonly string[];
  /** The tab picked up, and its group mates. */
  dragging: readonly string[];
  /** Where the drop line goes, in px from the top of the list; null with no drop to show. */
  line: number | null;
  /** Where the line between the pinned tabs and the rest goes while a tab is picked up, in px from
   *  the top of the list; null when nothing is pinned. */
  boundary: number | null;
  /** What the live region says. */
  said: string;
  /** The list's `onPointerDown`. */
  onPointerDown: (e: ReactPointerEvent) => void;
}

interface Row {
  id: string;
  top: number;
  bottom: number;
}

/** The rows as laid out now, top to bottom. */
function measure(nav: HTMLElement): Row[] {
  return [...nav.querySelectorAll<HTMLElement>("[data-nav-id]")].map((el) => {
    const r = el.getBoundingClientRect();
    return { id: el.dataset.navId ?? "", top: r.top, bottom: r.bottom };
  });
}

/** The marks a drop counts (`navSlotAt` says what they are) and where the line between the pinned
 *  group and the rest sits, from the rows' boxes; null when a row the frame names isn't drawn. */
function geometry(
  frame: NavMoveFrame,
  rows: readonly Row[],
): { marks: number[]; boundary: number | null } | null {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const rowOf = (e: NavEntryDef) => byId.get(e.id);
  if ([...frame.pinned, ...frame.rest].some((e) => !rowOf(e))) return null;
  const mids: number[] = [];
  for (const list of [frame.pinned, frame.rest]) {
    let i = 0;
    while (i < list.length) {
      // Group mates side by side (Review and Teach) are one block to drop around, never between:
      // every mark of the run sits at the run's middle, so a drop goes to whichever end of the pair
      // is nearer (lib/nav's `clampSlot` keeps the same rule for every other way in).
      let j = i + 1;
      while (j < list.length && list[i].group !== undefined && list[j].group === list[i].group) j++;
      const mid = ((rowOf(list[i])?.top ?? 0) + (rowOf(list[j - 1])?.bottom ?? 0)) / 2;
      for (let k = i; k < j; k++) mids.push(mid);
      i = j;
    }
  }
  if (!frame.pinGroup) return { marks: mids, boundary: null };
  // Between the last row of the pinned group and the first of the rest as drawn now: the tab being
  // moved sits in its own group until it is dropped.
  const unit = new Set<string>(frame.unit.map((e) => e.id));
  const isPinnedRow = (r: Row) =>
    unit.has(r.id) ? frame.from.pinned : frame.pinned.some((e) => e.id === r.id);
  const pinnedRows = rows.filter(isPinnedRow);
  const restRows = rows.filter((r) => !isPinnedRow(r));
  const lastPinned = pinnedRows[pinnedRows.length - 1];
  const firstRest = restRows[0];
  const boundary = lastPinned
    ? firstRest
      ? (lastPinned.bottom + firstRest.top) / 2
      : lastPinned.bottom + 2
    : firstRest
      ? firstRest.top - 2
      : null;
  const p = frame.pinned.length;
  return {
    marks: boundary === null ? mids : [...mids.slice(0, p), boundary, ...mids.slice(p)],
    boundary,
  };
}

/** Where the drop line for `slot` goes: in the gap before the tab it would land above, or after the
 *  last tab of its group. Either side of the line between the groups, never on it, so a drop just
 *  above that line (the end of the pinned group) and just below it (the top of the rest) look
 *  different. */
function lineAt(
  frame: NavMoveFrame,
  slot: NavSlot,
  rows: readonly Row[],
  boundary: number | null,
): number {
  const list = slot.pinned ? frame.pinned : frame.rest;
  const at = (id: string) => rows.findIndex((r) => r.id === id);
  let y: number;
  if (slot.index < list.length) {
    const i = at(list[slot.index].id);
    const prev = rows[i - 1];
    y = prev ? (prev.bottom + rows[i].top) / 2 : rows[i].top;
  } else if (list.length > 0) {
    const i = at(list[list.length - 1].id);
    const next = rows[i + 1];
    y = next ? (rows[i].bottom + next.top) / 2 : rows[i].bottom;
  } else {
    y = boundary ?? rows[0]?.top ?? 0;
  }
  if (boundary !== null) y = slot.pinned ? Math.min(y, boundary - 2) : Math.max(y, boundary + 2);
  return y;
}

/** The nearest box around `el` that scrolls: the sidebar's, which a drag scrolls near its edges. */
export function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}

/** The click that follows a drag's release is the drag's, not the tab's. */
export function swallowNextClick(): void {
  const swallow = (c: MouseEvent) => {
    c.stopPropagation();
    c.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
}

const NO_MARKS = { line: null, boundary: null };

export function useNavDrag(navRef: { current: HTMLElement | null }, input: NavDragInput): NavDrag {
  const [pressing, setPressing] = useState<readonly string[]>([]);
  const [dragging, setDragging] = useState<readonly string[]>([]);
  const [marks, setMarks] = useState<{ line: number | null; boundary: number | null }>(NO_MARKS);
  const [said, setSaid] = useState("");
  const inputRef = useRef(input);
  inputRef.current = input;
  // The live gesture's teardown, so an unmount mid-hold or mid-drag leaves nothing behind.
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      // The main button of the primary pointer, with no modifier: a Mac's Ctrl-click is a
      // right-click, and Shift or Alt with a click mean something else wherever they mean anything.
      if (e.button !== 0 || e.isPrimary === false) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const target = e.target instanceof Element ? e.target : null;
      const nav = navRef.current;
      if (!target || !nav || target.closest(NO_DRAG)) return;
      const row = target.closest<HTMLElement>("[data-nav-id]");
      const id = row && nav.contains(row) ? row.dataset.navId : undefined;
      if (!id) return;
      stopRef.current?.();
      // Cleared first, so the same words said twice running (two Escapes) are two announcements.
      setSaid("");

      const start = { x: e.clientX, y: e.clientY };
      let last = start;
      let pickedAt = start;
      // "holding" until the hold fires, then "dragging"; "abandoned" after Escape, until the
      // button comes up (so the click that follows can still be swallowed).
      let phase: "holding" | "dragging" | "abandoned" = "holding";
      let moved = false;
      let slot: NavSlot | null = null;
      let name = "";
      let unitIds: string[] = [];
      let frame = 0;
      // The held tab's name once the hold has shown (the hint), else "".
      let hinted = "";

      const current = () => {
        const { entries, placement, ctx } = inputRef.current;
        return navMoveFrame(entries, placement, ctx, id);
      };

      // Where a drop at the pointer would land, and the lines that show it. Off the list to either
      // side there is no drop: letting go there puts the tab back. `drop` false draws only the line
      // between the groups (at the pick-up, when a release would still be a click).
      const locate = (drop = true) => {
        const el = navRef.current;
        const f = current();
        const box = el?.getBoundingClientRect();
        const rows = el ? measure(el) : [];
        const geo = f ? geometry(f, rows) : null;
        slot = null;
        if (!el || !f || !box || !geo) return setMarks(NO_MARKS);
        // Both lines are held inside the list's box: the sidebar's scroller clips what is outside.
        const inBox = (y: number, h: number) => Math.max(0, Math.min(box.height - h, y));
        const boundary = geo.boundary === null ? null : inBox(geo.boundary - box.top, 1);
        if (!drop || last.x < box.left || last.x > box.right) {
          return setMarks({ line: null, boundary });
        }
        slot = navSlotAt(f, dropSlot(geo.marks, last.y));
        const y = lineAt(f, slot, rows, geo.boundary) - box.top;
        setMarks({ line: inBox(y - 1, 2), boundary });
      };

      // Near the sidebar's top or bottom edge it scrolls, a step a frame, so a tab can be taken
      // past the rows in view; the drop is measured again after each step.
      const scrollTick = () => {
        frame = 0;
        const el = navRef.current;
        const scroller = el ? scrollerOf(el) : null;
        if (phase !== "dragging" || !scroller) return;
        const step = edgeScrollStep(last.x, last.y, scroller.getBoundingClientRect());
        if (step === 0) return;
        const before = scroller.scrollTop;
        scroller.scrollTop = before + step;
        if (scroller.scrollTop === before) return;
        locate();
        frame = requestAnimationFrame(scrollTick);
      };
      const startScroll = () => {
        if (frame !== 0 || typeof requestAnimationFrame === "undefined") return;
        frame = requestAnimationFrame(scrollTick);
      };

      const clearView = () => {
        setPressing([]);
        setDragging([]);
        setMarks(NO_MARKS);
      };
      const end = () => {
        clearTimeout(hint);
        clearTimeout(hold);
        if (frame !== 0 && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(frame);
        frame = 0;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("blur", onCancel);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("selectstart", onSelectStart, true);
        stopRef.current = null;
        clearView();
      };

      const pickUp = () => {
        const f = current();
        if (!f) return end();
        if (!inputRef.current.ready) {
          // Nothing is picked up yet; the press is still a click. Say why the hold did nothing.
          end();
          const why = inputRef.current.notReady;
          if (why) setSaid(why);
          return;
        }
        phase = "dragging";
        pickedAt = last;
        name = f.name;
        unitIds = f.unit.map((u) => u.id);
        window.getSelection?.()?.removeAllRanges();
        setPressing([]);
        setDragging(f.unit.map((u) => u.id));
        setSaid(`${name} picked up. Move to place it, release to drop, Escape to cancel.`);
        // The line between the groups shows from the pick-up; the drop line waits for a move,
        // since a release before one is a click.
        locate(false);
      };
      const hint = setTimeout(() => {
        const f = current();
        if (!f || !inputRef.current.ready) return;
        hinted = f.name;
        setPressing(f.unit.map((u) => u.id));
      }, NAV_HOLD_HINT_MS);
      const hold = setTimeout(pickUp, NAV_HOLD_MS);

      const onMove = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        if (phase === "holding") {
          if (Math.hypot(last.x - start.x, last.y - start.y) <= NAV_SLIP_PX) return;
          end();
          // Once the hold showed, the press was meant as one: say why nothing lifted. (The bar
          // going away is what a sighted user sees.)
          if (hinted) setSaid(`${hinted} wasn't picked up: hold it still for a second.`);
          return;
        }
        if (phase !== "dragging") return;
        if (!moved && Math.hypot(last.x - pickedAt.x, last.y - pickedAt.y) < DRAG_THRESHOLD_PX) {
          return;
        }
        moved = true;
        locate();
        startScroll();
      };
      const onUp = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        const was = phase;
        if (was === "dragging" && moved) locate();
        const at = slot;
        end();
        // Let go before the hold: a click.
        if (was === "holding") return;
        // Put back with Escape: the release is the drag's, not a click on the tab.
        if (was === "abandoned") return swallowNextClick();
        // Picked up and let go without moving: still the click it began as, so it navigates.
        if (!moved) return setSaid("");
        swallowNextClick();
        const { entries, placement, ctx, ready, onMove: persist } = inputRef.current;
        const next = at && ready ? moveEntry(placement, entries, ctx, id, at) : placement;
        if (next === placement) {
          setSaid(`${name} put back.`);
          return;
        }
        persist(next, id);
        // Where it went, so a drop is heard as well as seen: its place in the list, and a pin or
        // an unpin when it crossed the line between the groups.
        const { shown } = resolveNav(entries, next, ctx);
        const place = shown.findIndex((e) => e.id === unitIds[0]);
        const wasPinned = placement.pinned.includes(id);
        const now = next.pinned.includes(id);
        const how = wasPinned === now ? "" : now ? ", pinned" : ", unpinned";
        setSaid(
          place < 0
            ? `${name} moved.`
            : `${name} moved to position ${place + 1} of ${shown.length}${how}.`,
        );
      };
      const onCancel = () => {
        const was = phase;
        end();
        if (was === "dragging") setSaid(`${name} put back.`);
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        if (phase === "holding") return end();
        if (phase !== "dragging") return;
        ev.preventDefault();
        ev.stopPropagation();
        // Put back now; the listeners stay until the button comes up, for its click.
        phase = "abandoned";
        if (frame !== 0 && typeof cancelAnimationFrame !== "undefined") cancelAnimationFrame(frame);
        frame = 0;
        clearView();
        setSaid(`${name} put back.`);
      };
      // A scroll under a held tab moves another row under the pointer: give the press back. During
      // a drag, measure again where the drop would land.
      const onScroll = (ev: Event) => {
        if (phase === "holding") {
          const el = navRef.current;
          if (el && ev.target instanceof Node && ev.target.contains(el)) end();
        } else if (phase === "dragging" && moved) {
          locate();
        }
      };
      // A tab carried over the page beside the sidebar must not select its text on the way.
      const onSelectStart = (ev: Event) => {
        if (phase !== "holding") ev.preventDefault();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", onCancel);
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("selectstart", onSelectStart, true);
      stopRef.current = end;
    },
    [navRef],
  );

  return { pressing, dragging, line: marks.line, boundary: marks.boundary, said, onPointerDown };
}
