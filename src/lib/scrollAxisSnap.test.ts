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
//
// jsdom lays nothing out, so the scroller is given extents, and the wheel is dispatched on it.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installAxisScrollNormalizer,
  MIN_NOTCH_PX,
  snapStride,
  snapWheelPixels,
} from "./scrollAxis";

describe("snapWheelPixels: a notch moves at least to the next row", () => {
  const ROW = 302; // a Year row at its tallest; half a row is 151, so 152 is the least a snap keeps

  it("steps a notch that is under half a row to the next row", () => {
    expect(snapWheelPixels(148.5, false, ROW)).toBe(152);
    expect(snapWheelPixels(120, false, ROW)).toBe(152);
    expect(snapWheelPixels(-148.5, false, ROW)).toBe(-152);
  });

  it("steps a line-mode notch, however few pixels its lines make", () => {
    expect(snapWheelPixels(3 * 16, true, ROW)).toBe(152); // 3 lines of 16px
    expect(snapWheelPixels(-3 * 16, true, ROW)).toBe(-152);
  });

  it("leaves what already clears half a row exactly as it was", () => {
    // Month's notch against a 144px row, and a touchpad stream's big deltas against Year's.
    expect(snapWheelPixels(148.5, false, 144)).toBe(148.5);
    expect(snapWheelPixels(100, false, 144)).toBe(100);
    expect(snapWheelPixels(297, false, ROW)).toBe(297);
    expect(snapWheelPixels(-240, false, ROW)).toBe(-240);
  });

  it("leaves a touchpad's small deltas alone, so a swipe isn't a row per frame", () => {
    expect(snapWheelPixels(20, false, ROW)).toBe(20);
    expect(snapWheelPixels(-MIN_NOTCH_PX + 1, false, ROW)).toBe(-MIN_NOTCH_PX + 1);
  });

  it("takes a notch to be MIN_NOTCH_PX or more", () => {
    expect(snapWheelPixels(MIN_NOTCH_PX, false, ROW)).toBe(152);
  });

  it("steps to just past half a row, whatever the row: a write of exactly half snaps back", () => {
    expect(snapWheelPixels(130, false, 260)).toBe(131); // half of 260 is 130, a write of 130 snaps back
    expect(snapWheelPixels(130, false, 400)).toBe(201);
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
