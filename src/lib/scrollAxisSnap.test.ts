// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// A wheel over a scroller that SNAPS (the Month and Year streams: one marker per row of the whole
// stream, `SnapMarkers`). The normaliser writes the scroll offset itself, and the engine answers a
// write by settling on the nearest snap point, so a write of less than half a row goes straight back
// to where it was. A mouse notch is 120 to 150 px on WebKitGTK and a Year row is up to 302: half of
// it is 151, and the notch was thrown away, ten notches moved nothing (#1231). Month's rows are 144,
// so its notch always cleared half a row, and one notch moves a week: that stays exactly as it was.
// A touchpad's events are smaller still, and are added up and written in whole rows (#1245).
//
// jsdom lays nothing out, so the scroller is given extents, and the wheel is dispatched on it.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GESTURE_PAUSE_MS,
  installAxisScrollNormalizer,
  MIN_NOTCH_PX,
  SNAP_IDLE,
  snapStride,
  snapWheel,
  snapWheelPixels,
} from "./scrollAxis";

describe("snapWheelPixels: a notch moves at least to the next row", () => {
  const ROW = 302; // a Year row at its tallest; half a row is 151, so 152 is the least a snap keeps

  it("steps a notch that is under half a row to the next row", () => {
    expect(snapWheelPixels(148.5, ROW)).toBe(152);
    expect(snapWheelPixels(120, ROW)).toBe(152);
    expect(snapWheelPixels(-148.5, ROW)).toBe(-152);
  });

  it("steps a line-mode notch's few pixels too", () => {
    expect(snapWheelPixels(3 * 16, ROW)).toBe(152); // 3 lines of 16px
    expect(snapWheelPixels(-3 * 16, ROW)).toBe(-152);
  });

  it("leaves what already clears half a row exactly as it was", () => {
    // Month's notch against a 144px row, and a touchpad stream's big deltas against Year's.
    expect(snapWheelPixels(148.5, 144)).toBe(148.5);
    expect(snapWheelPixels(100, 144)).toBe(100);
    expect(snapWheelPixels(297, ROW)).toBe(297);
    expect(snapWheelPixels(-240, ROW)).toBe(-240);
  });

  it("steps to just past half a row, whatever the row: a write of exactly half snaps back", () => {
    expect(snapWheelPixels(130, 260)).toBe(131); // half of 260 is 130, a write of 130 snaps back
    expect(snapWheelPixels(130, 400)).toBe(201);
  });
});

describe("snapWheel: a touchpad's small deltas are added up", () => {
  const ROW = 135; // the Month rows of the recording (#1245)

  /** Feed a gesture through, pixel events 8 ms apart, and return what each one writes. */
  const feed = (deltas: number[], stride = ROW) => {
    let state = SNAP_IDLE;
    return deltas.map((px, i) => {
      const at = 1000 + i * 8;
      const next = snapWheel(state, { px, discrete: false, raisedAt: at, seenAt: at }, stride);
      state = next.state;
      return next.px;
    });
  };
  const total = (deltas: number[]) => feed(deltas).reduce((a, b) => a + b, 0);
  /** The rows the screen moves: it settles each write on the nearest row. */
  const rowsMoved = (deltas: number[]) =>
    feed(deltas).reduce((sum, px) => sum + Math.round(px / ROW), 0);
  /** Two events of 60 px, the second raised and handled this much later than the first. */
  const apart = (raised: number, seen: number) => {
    const at = (raisedAt: number, seenAt: number) => ({
      px: 60,
      discrete: false,
      raisedAt,
      seenAt,
    });
    const first = snapWheel(SNAP_IDLE, at(1000, 1000), ROW);
    const second = snapWheel(first.state, at(1000 + raised, 1000 + seen), ROW);
    return [first.px, second.px];
  };

  it("writes the first row at half a row of travel", () => {
    expect(feed([60])).toEqual([0]);
    expect(feed([60, 10])).toEqual([0, ROW]);
    expect(feed([-60, -10])).toEqual([0, -ROW]);
  });

  it("then writes one row for each further row of travel", () => {
    const out = feed(Array<number>(30).fill(10));
    expect(out).toEqual(out.map((_, i) => (i === 6 || i === 20 ? ROW : 0)));
  });

  it("moves all of a long slow swipe", () => {
    expect(total(Array<number>(380).fill(12))).toBe(34 * ROW); // 4,560 px of travel
  });

  it("keeps an event under half a row to itself", () => {
    expect(feed([40])).toEqual([0]);
    expect(feed([66])).toEqual([0]);
  });

  it("writes an event that moves a row by itself as before, and starts the sum afresh", () => {
    expect(feed([70])).toEqual([70]);
    expect(feed([90])).toEqual([90]);
    expect(feed([150])).toEqual([150]);
    expect(feed([70, 60])).toEqual([70, 0]);
    expect(feed([40, 150, 40])).toEqual([0, 150, 0]);
  });

  it("starts afresh when the swipe turns round", () => {
    expect(feed([60, 10, -10])).toEqual([0, ROW, 0]);
    const at = (px: number) => ({ px, discrete: false, raisedAt: 1000, seenAt: 1000 });
    const forward = snapWheel(SNAP_IDLE, at(60), ROW);
    expect(snapWheel(forward.state, at(-10), ROW).state.carry).toBe(-10);
  });

  it("starts afresh after a pause, which shows on both clocks", () => {
    expect(apart(GESTURE_PAUSE_MS, GESTURE_PAUSE_MS)).toEqual([0, ROW]);
    expect(apart(GESTURE_PAUSE_MS + 1, GESTURE_PAUSE_MS + 1)).toEqual([0, 0]);
  });

  it("takes a delay on one clock alone for the same swipe", () => {
    expect(apart(8, 300)).toEqual([0, ROW]); // a redraw held the event back
    expect(apart(300, 5)).toEqual([0, ROW]); // a backlog handled in a burst
  });

  it("takes a notch to be MIN_NOTCH_PX or more", () => {
    expect(feed([MIN_NOTCH_PX], 302)).toEqual([152]);
    expect(feed([MIN_NOTCH_PX - 1], 302)).toEqual([0]);
  });

  it("goes by the row: a tall Year row, a row under a notch, a short pane", () => {
    expect(feed([120], 302)).toEqual([152]);
    expect(feed([60], 302)).toEqual([0]);
    const line = { px: 48, discrete: true, raisedAt: 1000, seenAt: 1000 };
    expect(snapWheel(SNAP_IDLE, line, 302).px).toBe(152);
    expect(feed([148.5], 144)).toEqual([148.5]);
    expect(feed([81, 81], 76)).toEqual([81, 81]);
  });

  it("writes a plain 0 upwards too, never -0", () => {
    expect(feed([-10])[0]).toBe(0);
  });

  // Four swipes as the touchpad sent them (#1245). Before, the first two moved nothing and
  // the third one row.
  it.each([
    {
      name: "a slow swipe down",
      rows: 3,
      deltas: [
        19.0, 21.7, 27.8, 31.2, 39.4, 43.4, 43.4, 47.5, 44.1, 38.7, 29.9, 21.7, 14.3, 9.5, 8.8,
        10.9, 14.9,
      ],
    },
    {
      name: "a medium swipe up",
      rows: -6,
      deltas: [
        -51.6, -57.0, -56.3, -59.7, -58.4, -56.3, -54.3, -48.2, -43.4, -35.3, -31.2, -27.8, -23.1,
        -20.4, -17.7, -14.9, -14.3, -13.6, -12.9, -11.5, -10.9, -8.8, -8.1, -6.8, -5.4, -5.4, -4.8,
      ],
    },
    {
      name: "a long swipe up",
      rows: -11,
      deltas: [
        -65.8, -67.9, -65.8, -62.5, -57.0, -53.0, -51.6, -51.6, -48.9, -47.5, -50.2, -51.6, -50.2,
        -51.6, -50.9, -48.2, -47.5, -47.5, -46.2, -43.4, -40.7, -41.4, -37.3, -37.3, -38.7, -35.3,
        -35.3, -31.9, -33.3, -29.2, -25.1, -19.0, -14.3, -9.5, -6.8, -4.8, -4.1, -4.1, -4.1,
      ],
    },
    {
      name: "a fast swipe up",
      rows: -8,
      deltas: [
        -92.3, -91.6, -89.6, -82.1, -74.0, -61.8, -51.6, -42.8, -37.3, -31.9, -31.2, -30.5, -26.5,
        -23.8, -19.0, -14.3, -9.5, -7.5, -4.8, -4.1, -4.1, -2.0, -2.0, -2.0, -2.0,
      ],
    },
  ])("moves $name by $rows rows", ({ deltas, rows }) => {
    expect(rowsMoved(deltas)).toBe(rows);
  });
});

describe("snapStride: the row a snapping scroller settles on", () => {
  let el: HTMLElement;
  beforeEach(() => {
    el = document.createElement("div");
    document.body.appendChild(el);
  });
  afterEach(() => el.remove());
  const marker = (stride: string) => {
    const m = document.createElement("div");
    m.setAttribute("data-snap-stride", stride);
    el.appendChild(m);
  };

  it("is the stride its markers announce, on a scroller that snaps", () => {
    el.style.setProperty("scroll-snap-type", "y proximity");
    marker("302");
    expect(snapStride(el)).toBe(302);
  });

  it("is null while snapping is off (Month during a drag)", () => {
    el.style.setProperty("scroll-snap-type", "none");
    marker("302");
    expect(snapStride(el)).toBeNull();
  });

  it("is null for a scroller that snaps with no markers to say how far apart", () => {
    el.style.setProperty("scroll-snap-type", "y proximity");
    expect(snapStride(el)).toBeNull();
    marker("0");
    expect(snapStride(el)).toBeNull();
  });

  it("is null for a scroller that doesn't snap at all", () => {
    marker("302");
    expect(snapStride(el)).toBeNull();
  });
});

describe("the wheel over a snapping scroller", () => {
  let dispose: () => void;
  let el: HTMLElement;
  beforeEach(() => {
    dispose = installAxisScrollNormalizer();
    el = document.createElement("div");
    el.style.overflowY = "auto";
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 600 });
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: 100_000 });
    document.body.appendChild(el);
  });
  afterEach(() => {
    dispose();
    el.remove();
  });
  const snapping = (stride: number) => {
    el.style.setProperty("scroll-snap-type", "y proximity");
    const m = document.createElement("div");
    m.setAttribute("data-snap-stride", String(stride));
    el.appendChild(m);
  };
  const wheel = (deltaY: number, deltaMode = 0) => {
    const e = new WheelEvent("wheel", { deltaY, deltaMode, bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e;
  };

  it("moves a Year notch (148.5 px, a 302 px row) to the next row, not nowhere", () => {
    snapping(302);
    el.scrollTop = 1000;
    const e = wheel(148.5);
    expect(el.scrollTop).toBe(1152);
    expect(e.defaultPrevented).toBe(true);
  });

  it("moves it the other way for a notch up", () => {
    snapping(302);
    el.scrollTop = 1000;
    wheel(-120);
    expect(el.scrollTop).toBe(848);
  });

  it("moves a line-mode notch a row", () => {
    snapping(302);
    el.scrollTop = 1000;
    wheel(3, 1);
    expect(el.scrollTop).toBe(1152);
  });

  it("moves a Month notch (148.5 px, a 144 px row) by the delta, exactly as before", () => {
    snapping(144);
    el.scrollTop = 1000;
    wheel(148.5);
    expect(el.scrollTop).toBe(1148.5);
  });

  it("adds up a touchpad's small deltas, keeping the event while nothing is written", () => {
    snapping(135);
    el.scrollTop = 1000;
    const e = wheel(40);
    expect(el.scrollTop).toBe(1000);
    expect(e.defaultPrevented).toBe(true);
    wheel(40);
    expect(el.scrollTop).toBe(1135);
  });

  it("gives each scroller its own sum", () => {
    snapping(135);
    const other = el.cloneNode(true) as HTMLElement;
    Object.defineProperty(other, "clientHeight", { configurable: true, value: 600 });
    Object.defineProperty(other, "scrollHeight", { configurable: true, value: 100_000 });
    document.body.appendChild(other);
    el.scrollTop = 1000;
    other.scrollTop = 1000;
    for (let i = 0; i < 2; i++) {
      wheel(40);
      other.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true, cancelable: true }));
    }
    expect([el.scrollTop, other.scrollTop]).toEqual([1135, 1135]);
    other.remove();
  });

  it("moves a scroller that doesn't snap by a small delta as it is", () => {
    el.scrollTop = 1000;
    wheel(40);
    expect(el.scrollTop).toBe(1040);
  });

  it("moves a scroller that doesn't snap by the delta, whatever its size", () => {
    el.scrollTop = 1000;
    wheel(120);
    expect(el.scrollTop).toBe(1120);
  });

  it("moves a snapping scroller by the delta while snapping is off", () => {
    snapping(302);
    el.style.setProperty("scroll-snap-type", "none");
    el.scrollTop = 1000;
    wheel(120);
    expect(el.scrollTop).toBe(1120);
  });
});
