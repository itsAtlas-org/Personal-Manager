// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The guard that keeps a Month or Year stream from reporting PM's own glide as the user moving the
// cursor. A held arrow key starts a new glide before the last has ended, and WebKitGTK answers a
// restarted smooth scroll with a `scrollend` for the one it interrupted: that stray event reached the
// newest listener and freed the guard a few pixels into the new glide, so the month the glide was
// passing was reported, the cursor stepped back, and the label flickered (#1232).

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProgrammaticScroll } from "./useProgrammaticScroll";

/** A scroller 1,000 px tall holding 10,000 px: the largest reachable offset is 9,000. */
function scroller() {
  const el = document.createElement("div");
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 10000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 1000 });
  el.scrollTo = vi.fn() as unknown as typeof el.scrollTo;
  el.scrollTop = 0;
  return el;
}
const scrollend = (el: HTMLElement) => act(() => void el.dispatchEvent(new Event("scrollend")));

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

describe("useProgrammaticScroll: the guard is freed when the glide has arrived", () => {
  it("frees the guard on a scrollend that lands on the target", () => {
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    expect(result.current.programmaticRef.current).toBe(true);
    el.scrollTop = 5000;
    scrollend(el);
    expect(result.current.programmaticRef.current).toBe(false);
  });

  it("frees the guard on a scrollend at the end of the stream, where the target is clamped", () => {
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 20000, true));
    el.scrollTop = 9000;
    scrollend(el);
    expect(result.current.programmaticRef.current).toBe(false);
  });

  it("keeps the guard when the previous glide's scrollend arrives at the next one", () => {
    // Held key: the second call restarts the glide; the engine ends the first one, far short of the
    // second one's target.
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    el.scrollTop = 4000;
    act(() => result.current.scrollTo(el, 5302, true));
    el.scrollTop = 4016;
    scrollend(el); // the first glide's, delivered to the second's listener
    expect(result.current.programmaticRef.current).toBe(true);
  });

  it("still frees the guard when the glide that follows a stray scrollend does arrive", () => {
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    el.scrollTop = 4000;
    act(() => result.current.scrollTo(el, 5302, true));
    el.scrollTop = 4016;
    scrollend(el); // stray: must not drop the listener or the timer
    el.scrollTop = 5302;
    scrollend(el);
    expect(result.current.programmaticRef.current).toBe(false);
  });

  it("rejects a scrollend that ends past the target by a snap offset, unless told to allow it", () => {
    // The Year stream's snap markers sit 16 px below the offset it scrolls to, and the engine settles
    // on them. Without the allowance such an arrival is taken for a stray scrollend.
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    el.scrollTop = 5016;
    scrollend(el);
    expect(result.current.programmaticRef.current).toBe(true);
    act(() => result.current.scrollTo(el, 5000, true, 16));
    scrollend(el);
    expect(result.current.programmaticRef.current).toBe(false);
  });

  it("still keeps the guard for a stray scrollend a few pixels into a row's glide, with the allowance", () => {
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true, 16));
    el.scrollTop = 4698 + 20; // a row (302 px) short: the previous glide's end, a few px into this one
    scrollend(el);
    expect(result.current.programmaticRef.current).toBe(true);
  });

  it("frees the guard after 700 ms with no scrollend, wherever the scroll is", () => {
    // It doesn't fire when the scroll is already at its target; and a glide the user interrupted
    // ends far from it. The timer is the fallback for both, and takes no look at the position.
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    el.scrollTop = 1234;
    act(() => void vi.advanceTimersByTime(699));
    expect(result.current.programmaticRef.current).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.programmaticRef.current).toBe(false);
  });

  it("frees the guard after 700 ms even once a stray scrollend has been ignored", () => {
    const { result } = renderHook(() => useProgrammaticScroll());
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    el.scrollTop = 100;
    scrollend(el);
    expect(result.current.programmaticRef.current).toBe(true);
    act(() => void vi.advanceTimersByTime(700));
    expect(result.current.programmaticRef.current).toBe(false);
  });
});

describe("useProgrammaticScroll: a glide the user cut short", () => {
  it("runs onCut when the timer frees a scroll that is nowhere near its target", () => {
    const onCut = vi.fn();
    const { result } = renderHook(() => useProgrammaticScroll(onCut));
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    el.scrollTop = 1234; // the user took the scroller over
    act(() => void vi.advanceTimersByTime(699));
    expect(onCut).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current.programmaticRef.current).toBe(false);
    expect(onCut).toHaveBeenCalledTimes(1);
  });

  it("does not run onCut when the timer frees a scroll that is at its target", () => {
    // One that began there raises no scrollend; a report would replace the cursor it was sent to.
    const onCut = vi.fn();
    const { result } = renderHook(() => useProgrammaticScroll(onCut));
    const el = scroller();
    el.scrollTop = 5000;
    act(() => result.current.scrollTo(el, 5000, true));
    act(() => void vi.advanceTimersByTime(700));
    expect(onCut).not.toHaveBeenCalled();
  });

  it("does not run onCut on an arrival, nor for a scroll a newer one has replaced", () => {
    const onCut = vi.fn();
    const { result } = renderHook(() => useProgrammaticScroll(onCut));
    const el = scroller();
    act(() => result.current.scrollTo(el, 5000, true));
    el.scrollTop = 5000;
    scrollend(el);
    act(() => result.current.scrollTo(el, 6000, true));
    act(() => result.current.scrollTo(el, 7000, true));
    el.scrollTop = 7000;
    scrollend(el);
    act(() => void vi.advanceTimersByTime(1000));
    expect(onCut).not.toHaveBeenCalled();
  });
});
