// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A global, app-wide wheel normaliser so vertical and horizontal scrolling always do the intuitive
// thing — installed ONCE at app scope (see App.tsx) so every current and future table, list, or
// scroll region gets it for free, with no per-surface wiring.
//
// The rule this enforces:
//   • Find the nearest scroller under the pointer (either axis).
//   • A vertical wheel drives it up/down when it scrolls vertically — until that scroller is
//     EXHAUSTED in the wheel's own direction, where we hand the event back untouched so the
//     browser's native scroll chaining moves an ancestor (and honours any overscroll-behavior).
//     Cancelling there instead is what stopped the page dead under an exhausted nested list.
//   • When that nearest scroller can ONLY scroll horizontally (a wide table / row with no vertical
//     scroll of its own), the vertical wheel PANS it sideways instead — so a plain mouse with no
//     tilt/side wheel can still reach the far columns. At the horizontal edge we hand back to a
//     vertical scroller further up, MANUALLY, so the page keeps moving past the table.
//   • The asymmetry between those two is deliberate: we hand back to the browser only where the
//     browser's own axis mapping is already right (a vertical wheel over a vertical scroller). The
//     sideways-panning case is precisely the mapping it gets wrong — WebKit flips it, Blink does
//     not — so there we stay authoritative all the way up.
//   • A horizontal wheel (a tilt wheel / MX-Master side-scroll, |deltaX| ≥ |deltaY|) drives the
//     nearest horizontal scroller left/right.
//   • Ctrl+wheel (zoom) and Shift+wheel (the native "wheel scrolls horizontally" convention) are left
//     entirely alone — a canvas that binds these for zoom & pan itself owns them.
//
// Why it's authoritative (finds the scroller and moves it itself, rather than trusting the browser):
// the browser's own axis mapping is exactly what's wrong here, so we can't rely on it. We only ever
// act when we FIND a scroller under the pointer; if there's none (e.g. the pointer is over the
// zoom/pan canvas, which owns its wheel for zoom/pan), we do nothing and let that element's own
// handler run — we never preventDefault or stopPropagation in that case.

const SCROLLABLE_OVERFLOW = /(auto|scroll|overlay)/;

/** Whether `el` can actually scroll on the given axis right now (scrollable overflow + real overflow). */
function canScroll(el: HTMLElement, axis: "x" | "y"): boolean {
  const style = getComputedStyle(el);
  if (axis === "y") {
    return SCROLLABLE_OVERFLOW.test(style.overflowY) && el.scrollHeight - el.clientHeight > 1;
  }
  return SCROLLABLE_OVERFLOW.test(style.overflowX) && el.scrollWidth - el.clientWidth > 1;
}

/**
 * The nearest ancestor (inclusive of `start`) that can currently scroll on `axis`, or null. Note we
 * deliberately DON'T fall back to the document root: this app keeps its shell fixed and scrolls inside
 * each view's own overflow container, and skipping the root fallback keeps us clear of the Map/Graph
 * canvas (returning null there lets its own wheel handler zoom/pan instead of us hijacking it).
 */
function nearestScroller(start: HTMLElement | null, axis: "x" | "y"): HTMLElement | null {
  let el = start;
  while (el && el !== document.body && el !== document.documentElement) {
    if (canScroll(el, axis)) return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * The nearest ancestor (inclusive of `start`) that can scroll on EITHER axis, with a flag for each.
 * Same walk and root exclusion as {@link nearestScroller}; used so a vertical wheel over a
 * horizontal-only scroller (a wide table) can be redirected into sideways panning.
 */
function nearestAnyScroller(
  start: HTMLElement | null,
): { el: HTMLElement; x: boolean; y: boolean } | null {
  let el = start;
  while (el && el !== document.body && el !== document.documentElement) {
    const x = canScroll(el, "x");
    const y = canScroll(el, "y");
    if (x || y) return { el, x, y };
    el = el.parentElement;
  }
  return null;
}

/** Convert a wheel delta to pixels regardless of the reported deltaMode (pixel / line / page). */
function deltaToPixels(delta: number, mode: number, viewportExtent: number): number {
  if (mode === 1) return delta * 16; // lines → ~16px each
  if (mode === 2) return delta * viewportExtent; // pages
  return delta; // already pixels
}

/**
 * Slack for the END edge only. `scrollHeight`/`clientHeight` are INTEGERS (rounded from the real,
 * fractional layout box) while `scrollTop`/`scrollLeft` are fractional and snap to the DEVICE pixel
 * grid, so at a non-integer DPR the largest REACHABLE offset sits below `scrollHeight - clientHeight`
 * by up to ~1px of rounding plus ~1/DPR of snapping. Too tight an epsilon means the end edge is never
 * recognised and the wheel stays swallowed for ever — exactly the failure this guards — so 2px, which
 * covers every DPR ≥ 1. The START edge takes NO slack: 0 is both exactly representable and exactly
 * reachable, and slack there would strand the scroller's last pixels.
 */
const EDGE_SLACK_PX = 2;

/**
 * Whether a wheel of this delta has nothing left to consume on this scroller — the moment the event
 * must be left alone so it can chain to an ancestor instead of being swallowed.
 *
 * Pure and exported so the epsilon is pinned by tests: whole-module behaviour is unit-untestable
 * (jsdom reports every extent as 0, so nothing looks scrollable), which makes this predicate the
 * seam — the same choice `wheelShift.ts` and `windowEdge.ts` made.
 */
export function atScrollEdge(
  delta: number,
  offset: number,
  clientExtent: number,
  scrollExtent: number,
): boolean {
  if (delta < 0) return offset <= 0;
  if (delta > 0) return offset + clientExtent >= scrollExtent - EDGE_SLACK_PX;
  return false;
}

/**
 * The least a wheel delta, in pixels, that is a NOTCH rather than a touchpad's frame. A mouse notch is
 * 100 px on Chromium and 120 to 150 on WebKitGTK (1.5 × the pane's height to the ⅔); a touchpad's
 * events are a few pixels to a few tens each, a great many a second. Lines and pages are notches
 * whatever their pixels. (macOS WebKit's 40 px notch can't be told from a touchpad's frame, so a notch
 * there is not stepped: it is added up like a touchpad's travel, see {@link snapWheel}.)
 */
export const MIN_NOTCH_PX = 100;

/**
 * How far a snapping scroller's rows are apart, if it snaps and says so, else null.
 *
 * The Month and Year streams settle (`snap-proximity`) on one marker per row of the whole stream
 * (`SnapMarkers`), which announces the distance in `data-snap-stride`. Computed style, not the class:
 * Month turns snapping off while a drag is under way (`snap-none`), and then the wheel is nobody's
 * business but the scroll's.
 */
export function snapStride(el: HTMLElement): number | null {
  const type = getComputedStyle(el).getPropertyValue("scroll-snap-type");
  if (!type || type.trim() === "none") return null;
  const marker = el.querySelector<HTMLElement>(":scope > [data-snap-stride]");
  const stride = Number(marker?.dataset.snapStride);
  return stride > 0 ? stride : null;
}

/**
 * The pixels to write to a snapping scroller's offset for one wheel event of `px`.
 *
 * The scroller is written to, not scrolled, and the engine settles a write on the nearest snap point:
 * a write of less than half a row goes straight back to where it was. A Year row is up to 302 px, so
 * a notch of 120 to 150 was thrown away and the mouse wheel did nothing (#1231). So a NOTCH that is
 * short of half a row steps to the next row in its direction: just past half (a write of exactly half
 * snaps either way). What already clears half a row is written as it always was (Month's 144 px rows
 * take every notch whole, a week each). A touchpad's small deltas never come here: {@link snapWheel}
 * adds them up, so they are not made a row apiece.
 *
 * Kept as a write, not handed to the browser: Month's one-week-a-notch settling was measured with
 * these writes, and the runaway it had (the drawn rows were the snap points) came when the engine
 * itself scrolled and re-snapped. A pixel notch in Month is written exactly as before; a line-mode
 * notch (3 lines, 48 px), which used to snap back and do nothing, now steps one week like the rest.
 */
export function snapWheelPixels(px: number, stride: number): number {
  const hold = Math.floor(stride / 2) + 1;
  if (Math.abs(px) >= hold) return px;
  return Math.sign(px) * hold;
}

/** A silence longer than this ends a touchpad gesture (the figure of `wheelShift.ts`'s swipe gap). */
export const GESTURE_PAUSE_MS = 150;

/** What one snapping scroller remembers between wheel events. */
export interface SnapGesture {
  /** Travel not yet written, in pixels: under half a row either way. */
  carry: number;
  /** Direction of the last event (-1, 1; 0 before the first). */
  dir: number;
  /** When the last event was raised (`e.timeStamp`) and handled (`performance.now()`). */
  raisedAt: number;
  seenAt: number;
}

export const SNAP_IDLE: SnapGesture = {
  carry: 0,
  dir: 0,
  raisedAt: -Infinity,
  seenAt: -Infinity,
};

/**
 * What one wheel event writes to a snapping scroller, and what is remembered for the next.
 *
 * An event that moves a row by itself (a notch, or half a row and more) is written as
 * {@link snapWheelPixels} says. Anything smaller would be snapped straight back, so it is added up
 * instead and written in whole rows: the first at half a row of travel, then one per further row.
 * A pause or a change of direction starts the sum afresh. So a slow swipe moves too (#1245).
 */
export function snapWheel(
  state: SnapGesture,
  e: { px: number; discrete: boolean; raisedAt: number; seenAt: number },
  stride: number,
): { state: SnapGesture; px: number } {
  const dir = Math.sign(e.px);
  const times = { raisedAt: e.raisedAt, seenAt: e.seenAt };
  if (e.discrete || Math.abs(e.px) >= Math.min(MIN_NOTCH_PX, Math.floor(stride / 2) + 1)) {
    return {
      state: { carry: 0, dir, ...times },
      px: snapWheelPixels(e.px, stride),
    };
  }
  // The smaller of the two gaps: a redraw holds events back, so the handled times alone would show a
  // pause the hand never made, while the raised times show none. A real pause shows on both.
  const paused = Math.min(e.raisedAt - state.raisedAt, e.seenAt - state.seenAt);
  const fresh = paused > GESTURE_PAUSE_MS || dir !== state.dir;
  const travel = (fresh ? 0 : state.carry) + e.px;
  const rows = Math.trunc((travel + (dir * stride) / 2) / stride);
  return {
    state: { carry: travel - rows * stride, dir, ...times },
    px: rows === 0 ? 0 : rows * stride, // never -0
  };
}

/** Each snapping scroller's own gesture, so Month and Year never share one. */
const snapGestures = new WeakMap<HTMLElement, SnapGesture>();

function onWheel(e: WheelEvent): void {
  // Zoom (Ctrl) and the native shift-to-scroll-horizontally convention are left to the browser /
  // the canvas's own handler.
  if (e.ctrlKey || e.shiftKey) return;
  const absX = Math.abs(e.deltaX);
  const absY = Math.abs(e.deltaY);
  if (absX === 0 && absY === 0) return;

  const target = e.target instanceof HTMLElement ? e.target : null;
  if (!target) return;

  // The nearest scroller under the pointer, of either axis. If there's none — the zoom/pan canvas,
  // which owns its wheel for zoom/pan — do nothing so that element's own handler runs.
  const near = nearestAnyScroller(target);
  if (!near) return;

  const wantAxis: "x" | "y" = absY > absX ? "y" : "x";

  if (wantAxis === "y") {
    // Nearest scroller can move vertically → drive it vertically.
    if (near.y) {
      // …unless it has nothing left to give in this direction. Then leave the event entirely alone:
      // the browser chains it to an ancestor itself, which is the one axis mapping it gets right.
      // Applying the clamped, no-op delta and cancelling the default is what swallowed the wheel.
      // Note the `return` — a both-axis scroller at its vertical edge must NOT fall through to the
      // sideways-panning branch below, which exists only for scrollers that cannot scroll vertically
      // at all.
      if (atScrollEdge(e.deltaY, near.el.scrollTop, near.el.clientHeight, near.el.scrollHeight)) {
        return;
      }
      const px = deltaToPixels(e.deltaY, e.deltaMode, near.el.clientHeight);
      const stride = snapStride(near.el);
      let move = px;
      if (stride !== null) {
        const next = snapWheel(
          snapGestures.get(near.el) ?? SNAP_IDLE,
          { px, discrete: e.deltaMode !== 0, raisedAt: e.timeStamp, seenAt: performance.now() },
          stride,
        );
        snapGestures.set(near.el, next.state);
        move = next.px;
      }
      // No write of zero: a write may cut a glide under way. The event is still ours.
      if (move !== 0) near.el.scrollTop += move;
      e.preventDefault();
      return;
    }
    // Nearest scroller is horizontal-only → translate the vertical wheel into sideways panning so a
    // plain mouse (no tilt/side wheel) can reach the far columns. At the horizontal edge, hand back to
    // a vertical scroller further up so the page keeps scrolling past a wide table.
    const el = near.el;
    // The handoff stays MANUAL here (see the header): the browser would chain this wheel vertically
    // on one engine and not the other, so we pick the ancestor ourselves.
    if (atScrollEdge(e.deltaY, el.scrollLeft, el.clientWidth, el.scrollWidth)) {
      const up = nearestScroller(el.parentElement, "y");
      if (up) {
        up.scrollTop += deltaToPixels(e.deltaY, e.deltaMode, up.clientHeight);
        e.preventDefault();
      }
      return; // no vertical scroller above → let the browser's default run
    }
    el.scrollLeft += deltaToPixels(e.deltaY, e.deltaMode, el.clientWidth);
    e.preventDefault();
    return;
  }

  // Horizontal wheel → drive the nearest horizontal scroller, while it still has room. At its edge
  // it is not the owner of this event either, so fall through and look further up rather than
  // swallowing it — the same latent hole as the vertical branch above, one axis over.
  if (
    near.x &&
    !atScrollEdge(e.deltaX, near.el.scrollLeft, near.el.clientWidth, near.el.scrollWidth)
  ) {
    near.el.scrollLeft += deltaToPixels(e.deltaX, e.deltaMode, near.el.clientWidth);
    e.preventDefault();
    return;
  }
  // Nearest scroller is vertical-only (or spent) → look further up for a horizontal one; otherwise
  // leave it.
  const up = nearestScroller(near.el.parentElement, "x");
  if (up) {
    up.scrollLeft += deltaToPixels(e.deltaX, e.deltaMode, up.clientWidth);
    e.preventDefault();
  }
}

/**
 * Install the global wheel-axis normaliser. Returns a disposer. Non-passive + capture so it can both
 * see the event first and cancel the browser's default (mis-)mapping before it happens.
 */
export function installAxisScrollNormalizer(): () => void {
  window.addEventListener("wheel", onWheel, { passive: false, capture: true });
  return () => window.removeEventListener("wheel", onWheel, { capture: true });
}
