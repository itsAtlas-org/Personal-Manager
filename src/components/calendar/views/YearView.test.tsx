// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The Year view is a stream of mini-months, 25 years each side of an anchor, only the rows near the
// viewport drawn, so scrolling never reaches an edge (the wall was two years out), and a jump past
// the range re-anchors. jsdom lays out nothing, so the pane is given a size and its scrollTop is set
// by hand.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { YearView } from "./YearView";

// A jump lands where it was sent, as in a browser; a glide (`smooth`) is left for the test to play.
// The guard looks at where a scroll ended, so a first paint that stayed at 0 would read as cut short.
function landsAtOnce(this: Element, o?: ScrollToOptions | number) {
  if (typeof o === "object" && o.top !== undefined && o.behavior !== "smooth") {
    this.scrollTop = o.top;
  }
}

let restore: (() => void) | null = null;
beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  const h = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight");
  const w = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");
  const scrollTo = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
  const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
  // 700 px wide is two columns; 600 tall.
  Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 600 });
  Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => 700 });
  // Far more than the stream's 301 rows of 302 px: a scroll to any row of it is reachable, as in a
  // browser (the guard looks at whether a scroll has arrived, which a clamped one does at the end).
  Object.defineProperty(Element.prototype, "scrollHeight", {
    configurable: true,
    get: () => 1_000_000,
  });
  Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: landsAtOnce });
  restore = () => {
    for (const [name, d] of [
      ["clientHeight", h],
      ["clientWidth", w],
      ["scrollHeight", scrollHeight],
      ["scrollTo", scrollTo],
    ] as const) {
      if (d) Object.defineProperty(Element.prototype, name, d);
      else delete (Element.prototype as unknown as Record<string, unknown>)[name];
    }
  };
});
afterAll(() => restore?.());

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"],
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Two columns of 40 px cells: a month is 26 + 16 + 6 × 40 + 4 = 286 px, and a row 302 with its gap.
const ROW = 302;
const COLS = 2;
// The scroller's padding: the snap markers sit this far below a row's offset, and a glide ends there.
const PAD = 16;
// Anchor October 2026: 300 months before it is the first of the stream, so October is month 300.
const OCT = 300;

function mountAt(cursor: Date, onFocusDate: (d: Date) => void = () => {}) {
  const view = (c: Date) => (
    <YearView cursor={c} events={[]} onSelectDay={() => {}} onFocusDate={onFocusDate} />
  );
  const utils = render(view(cursor));
  return { rerender: (c: Date) => utils.rerender(view(c)) };
}
const stream = () => document.querySelector<HTMLElement>(".overflow-y-auto")!;
const settle = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
/** The year labels of the drawn months (each mini-month's title carries its year). */
const years = () =>
  [...document.querySelectorAll<HTMLElement>("span.font-num")]
    .map((el) => el.textContent ?? "")
    .filter((t) => /^\d{4}$/.test(t));
const drawn = () => stream().firstElementChild!.children.length;

it("gives a day its mood's wash and says it in the day's name, in its own month only", () => {
  const tintOf = (d: Date) =>
    d.getMonth() === 9 && d.getDate() === 31
      ? { background: "rgb(1, 2, 3)", words: "Mood 4 of 5" }
      : undefined;
  render(
    <YearView
      cursor={new Date(2026, 9, 1)}
      events={[]}
      onSelectDay={() => {}}
      onFocusDate={() => {}}
      tintOf={tintOf}
    />,
  );
  // 31 October 2026 is a Saturday: November's first week draws it too, without its mood.
  const days = screen
    .getAllByRole("button", { name: /Mood 4 of 5$/ })
    .map((b) => b.parentElement as HTMLElement);
  // Each October that is drawn has it once.
  expect(days.length).toBeGreaterThan(0);
  expect(new Set(days.map((d) => d.closest(".absolute"))).size).toBe(days.length);
  for (const day of days) {
    expect(day.style.background).toBe("rgb(1, 2, 3)");
    expect(day.title).toBe("Mood 4 of 5");
  }
});

describe("YearView: the stream has no wall", () => {
  it("draws the cursor's month and the rows around it, not the whole stream", () => {
    mountAt(new Date(2026, 9, 1));
    expect(years()).toContain("2026");
    // 601 months over two columns, but only the rows near the viewport: 2 in view, 6 either side.
    expect(drawn()).toBeGreaterThan(2);
    expect(drawn()).toBeLessThanOrEqual((2 + 2 * 6) * COLS + COLS);
    expect(years()).not.toContain("2001");
  });

  it("sizes the stream for every row, and places each month at its own row and column", () => {
    mountAt(new Date(2026, 9, 1));
    const inner = stream().firstElementChild as HTMLElement;
    const rows = Math.ceil(601 / COLS);
    expect(inner.style.height).toBe(`${rows * ROW - 16}px`);
    const tops = [...inner.children].map((el) => parseInt((el as HTMLElement).style.top, 10));
    expect(tops.every((t) => t % ROW === 0)).toBe(true);
    // October (month 300) is in row 150, as the first column's month.
    expect(tops).toContain(150 * ROW);
  });

  it("scrolls past the old ±24-month edge: those months are drawn, and their year is reported", () => {
    const onFocusDate = vi.fn();
    mountAt(new Date(2026, 9, 1), onFocusDate);
    // The opening scroll is PM's own, and mutes the report until it has ended (700 ms at most).
    settle(700);
    // Five years on: past where the old stream ended (two years).
    const row = (OCT + 60) / COLS;
    stream().scrollTop = row * ROW;
    fireEvent.scroll(stream());
    settle(20);
    expect(years()).toContain("2031");
    expect(years()).not.toContain("2026");
    expect(onFocusDate).toHaveBeenCalledTimes(1);
    expect((onFocusDate.mock.calls[0][0] as Date).getFullYear()).toBe(2031);
  });

  it("draws the stream's far ends", () => {
    mountAt(new Date(2026, 9, 1));
    stream().scrollTop = 0;
    fireEvent.scroll(stream());
    settle(20);
    // 300 months before October 2026 is October 2001.
    expect(years()).toContain("2001");
    const rows = Math.ceil(601 / COLS);
    stream().scrollTop = rows * ROW;
    fireEvent.scroll(stream());
    settle(20);
    // 300 months after: October 2051.
    expect(years()).toContain("2051");
  });

  it("re-anchors for a jump past the range, and draws the cursor's month", () => {
    const { rerender } = mountAt(new Date(2026, 9, 1));
    expect(years()).not.toContain("2090");
    rerender(new Date(2090, 4, 1));
    expect(years()).toContain("2090");
    expect(screen.getAllByText("May").length).toBeGreaterThan(0);
  });

  it("does not re-anchor for a jump inside the range", () => {
    const { rerender } = mountAt(new Date(2026, 9, 1));
    rerender(new Date(2040, 4, 1));
    expect(years()).toContain("2040");
    // Still the same stream: 25 years back of the old anchor is drawn when scrolled to.
    stream().scrollTop = 0;
    fireEvent.scroll(stream());
    settle(20);
    expect(years()).toContain("2001");
  });

  // The same few pixels of row height, or a column more or less, would otherwise slide a 25-year
  // stream by years: the month at the top-left stays at the top.
  it("keeps the month at the top when the columns change count", () => {
    const callbacks: ResizeObserverCallback[] = [];
    const had = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    try {
      mountAt(new Date(2026, 9, 1));
      settle(700); // the opening scroll is PM's own, and isn't the user's until it has ended
      // 80 rows of two columns down: month 160 of the stream at the top-left.
      stream().scrollTop = 80 * ROW;
      fireEvent.scroll(stream());
      // The pane narrows to one column (400 px wide), cells a little smaller.
      act(() => {
        for (const cb of callbacks) {
          cb([{ contentRect: { width: 400, height: 600 } } as ResizeObserverEntry], {} as never);
        }
      });
      // One column of 400 px: cells of floor((400 - 32) / 7.4) = 49, capped at 40: the same
      // 302 px rows. Month 160 (row 80 × 2 columns) is now in row 160.
      expect(stream().scrollTop).toBe(160 * ROW);
    } finally {
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = had;
    }
  });

  // One year is 6 rows at two columns (3 at four): a single ‹ › ↓ step glides at any width; a held key
  // that is years ahead jumps rather than chase a glide.
  it("glides one year at two columns, and jumps when the cursor is far ahead", () => {
    const kept = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
    const scrollTo = vi.fn();
    Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: scrollTo });
    try {
      const { rerender } = mountAt(new Date(2026, 9, 1));
      expect(scrollTo).toHaveBeenLastCalledWith({ top: (OCT / COLS) * ROW, behavior: "auto" });
      stream().scrollTop = (OCT / COLS) * ROW;
      rerender(new Date(2027, 9, 1));
      expect(scrollTo).toHaveBeenLastCalledWith({
        top: ((OCT + 12) / COLS) * ROW,
        behavior: "smooth",
      });
      stream().scrollTop = ((OCT + 12) / COLS) * ROW;
      rerender(new Date(2032, 9, 1)); // five years on
      expect(scrollTo.mock.lastCall![0].behavior).toBe("auto");
    } finally {
      if (kept) Object.defineProperty(Element.prototype, "scrollTo", kept);
    }
  });

  // PM's own glides. The cursor a step sends the view to is the cursor, whatever the glide's last
  // frame reads at the focus row (#1233), and a held key's restarted glide doesn't free the guard
  // with the previous one's `scrollend` (#1232).
  describe("PM's own scrolls", () => {
    let scrollTo: ReturnType<typeof vi.fn>;
    let kept: PropertyDescriptor | undefined;
    beforeEach(() => {
      kept = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
      scrollTo = vi.fn(landsAtOnce);
      Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: scrollTo });
    });
    afterEach(() => {
      if (kept) Object.defineProperty(Element.prototype, "scrollTo", kept);
    });
    const lastTop = () => scrollTo.mock.lastCall![0].top as number;
    const monthOf = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`;

    /** The view with its cursor in state, as CalendarView has it: a scroll's report moves it. */
    type Api = { cursor: Date; set: (d: Date) => void };
    const newApi = (): Api => ({ cursor: new Date(), set: () => {} });
    function Harness({ api }: { api: Api }) {
      const [cursor, setCursor] = useState(new Date(2026, 9, 1));
      api.cursor = cursor;
      api.set = setCursor;
      return (
        <YearView cursor={cursor} events={[]} onSelectDay={() => {}} onFocusDate={setCursor} />
      );
    }
    /** What a glide does as it ends, in the order WebKit does it: its last scroll event, then its
     *  `scrollend` in the same frame, and the frame that the scroll event asked for runs after both. */
    const glideEnds = (top: number) => {
      const s = stream();
      s.scrollTop = top - 100;
      fireEvent.scroll(s);
      // It ends on the snap marker, which sits PAD below the row's offset.
      s.scrollTop = top + PAD;
      fireEvent.scroll(s);
      fireEvent(s, new Event("scrollend"));
      settle(20);
    };

    it("Next then Previous lands on the same place: the glide's last frame doesn't move the cursor", () => {
      const api = newApi();
      render(<Harness api={api} />);
      settle(700);
      const start = (OCT / COLS) * ROW;
      stream().scrollTop = start;
      act(() => api.set(new Date(2027, 9, 1))); // Next: a year on
      expect(lastTop()).toBe(start + 6 * ROW);
      glideEnds(start + 6 * ROW);
      expect(monthOf(api.cursor)).toBe("2027-9");
      act(() => api.set(new Date(api.cursor.getFullYear() - 1, api.cursor.getMonth(), 1))); // Previous
      expect(lastTop()).toBe(start);
      glideEnds(start);
      expect(monthOf(api.cursor)).toBe("2026-9");
    });

    it("each Next is the same six rows on: the cursor isn't 12 months, then 15, from a glide's last frame", () => {
      const api = newApi();
      render(<Harness api={api} />);
      settle(700);
      stream().scrollTop = (OCT / COLS) * ROW;
      const tops: number[] = [];
      for (let i = 0; i < 3; i++) {
        act(() => api.set(new Date(api.cursor.getFullYear() + 1, api.cursor.getMonth(), 1)));
        tops.push(lastTop());
        glideEnds(lastTop());
      }
      // Each Next is the same 6 rows (a year of two-column rows) further on.
      expect(tops.map((t, i) => t - (i === 0 ? (OCT / COLS) * ROW : tops[i - 1]))).toEqual([
        6 * ROW,
        6 * ROW,
        6 * ROW,
      ]);
    });

    it("keeps the guard when a held key's previous glide ends a few pixels into the next", () => {
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      settle(700);
      const s = stream();
      const start = (OCT / COLS) * ROW;
      s.scrollTop = start;
      rerender(new Date(2026, 11, 1)); // a row on: a glide
      s.scrollTop = start + 20;
      rerender(new Date(2027, 1, 1)); // the next repeat: the glide restarts, another row on
      s.scrollTop = start + 36;
      fireEvent(s, new Event("scrollend")); // the first glide's, delivered to the second's listener
      s.scrollTop = start + 60; // a frame of the glide, still reading December: the cursor is February
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
    });

    it("frees the guard when a glide ends on its snap marker, 16 px past the row's offset", () => {
      // The engine settles Year on the marker (the scroller's padding below the offset it was sent
      // to): an arrival that looks 16 px short. A scroll the user makes right after it, inside the
      // safety timer, has to be reported, or the header stays on the glide's month.
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      settle(700);
      const s = stream();
      const start = (OCT / COLS) * ROW;
      s.scrollTop = start;
      rerender(new Date(2027, 9, 1)); // Next: a year on
      s.scrollTop = start + 6 * ROW + PAD;
      fireEvent.scroll(s);
      fireEvent(s, new Event("scrollend"));
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
      s.scrollTop += 6 * ROW; // 100 ms later, well inside the 700 ms timer: the user scrolls on
      settle(80);
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).toHaveBeenCalledTimes(1);
    });

    it("reports where the view sits when the user cut a glide short and the timer freed the guard", () => {
      // Nothing else would: the scroll events in between were taken for PM's own, and none follows.
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      settle(700);
      const s = stream();
      const start = (OCT / COLS) * ROW;
      s.scrollTop = start;
      rerender(new Date(2027, 9, 1)); // Next: the glide's target is 6 rows on
      s.scrollTop = start + 2 * ROW; // the user takes over two rows in
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled(); // the guard is up: it was taken for the glide
      settle(700);
      expect(onFocusDate).toHaveBeenCalledTimes(1);
      expect(monthOf(onFocusDate.mock.calls[0][0])).not.toBe("2027-9");
    });

    it("reports nothing when the timer frees a glide that never moved (it began at its target)", () => {
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      settle(700);
      const s = stream();
      const start = (OCT / COLS) * ROW;
      s.scrollTop = start + 6 * ROW + PAD; // already there: no scroll event, no scrollend
      rerender(new Date(2027, 9, 1));
      settle(800);
      expect(onFocusDate).not.toHaveBeenCalled();
    });
  });

  // The snap points are a marker per row of the whole stream, never the drawn months: a changing list
  // of them is what made Month run away (WebKit keeps the same index in the new list), and at one
  // column, where a row holds a single month, Year had the same flaw. Played here as WebKit does:
  // after each frame the scroller goes back to the same index in the new list of snap points.
  describe("the snap points", () => {
    const snapTops = () =>
      [...stream().querySelectorAll<HTMLElement>(".snap-start")]
        .map((el) => parseInt(el.style.top, 10))
        .sort((a, b) => a - b);
    // A pane 400 px wide is one column; the cells cap at 40 px, so the rows are as tall as ever.
    let width: PropertyDescriptor | undefined;
    beforeEach(() => {
      width = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");
    });
    afterEach(() => {
      if (width) Object.defineProperty(Element.prototype, "clientWidth", width);
    });
    const narrow = () =>
      Object.defineProperty(Element.prototype, "clientWidth", {
        configurable: true,
        get: () => 400,
      });

    it("are a marker per row of the whole stream, level with the months, and no month is one", () => {
      mountAt(new Date(2026, 9, 1));
      const rows = Math.ceil(601 / COLS);
      const tops = snapTops();
      // The months start 16 px in, inside the scroller's padding.
      expect(tops).toEqual(Array.from({ length: rows }, (_, i) => 16 + i * ROW));
      const markers = [...stream().querySelectorAll<HTMLElement>(".snap-start")];
      expect(markers.every((m) => m.style.height === "286px" && m.textContent === "")).toBe(true);
      expect(markers[0].parentElement!.getAttribute("aria-hidden")).toBe("true");
      expect(markers[0].parentElement!.className).toContain("pointer-events-none");
      // The wheel steps a notch to the next row, so it is told how far apart the rows are (#1231).
      expect(markers[0].parentElement!.getAttribute("data-snap-stride")).toBe(String(ROW));
      const inner = stream().firstElementChild as HTMLElement;
      expect(inner.querySelector(".snap-start")).toBeNull();
    });

    it("stay the same when the drawn rows move, so a one-column pane doesn't run away", () => {
      narrow();
      mountAt(new Date(2026, 9, 1));
      settle(700);
      const s = stream();
      // One column: a row is a month, 601 of them, and October is row 300.
      s.scrollTop = 300 * ROW;
      fireEvent.scroll(s);
      settle(20);
      const before = snapTops();
      // Five rows of the user's scrolling: past the two a slice waits for before it moves.
      const index = before.findIndex((t) => t >= 305 * ROW);
      const stopsAt = before[index];
      s.scrollTop = stopsAt;
      fireEvent.scroll(s);
      for (let frame = 0; frame < 12; frame += 1) {
        settle(20); // the frame: the drawn rows follow the scroll
        s.scrollTop = snapTops()[index]; // WebKit's re-snap to the same index
        fireEvent.scroll(s);
      }
      expect(s.scrollTop).toBe(stopsAt);
      expect(snapTops()).toEqual(before);
      expect(before).toHaveLength(601);
      // The drawn months did move on the way, so this isn't a slice that stood still.
      const first = stream().firstElementChild!.firstElementChild as HTMLElement;
      expect(parseInt(first.style.top, 10)).toBe(299 * ROW);
    });
  });

  it("keeps a glide's target month at the top when the columns change mid-glide", () => {
    const callbacks: ResizeObserverCallback[] = [];
    const had = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const kept = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
    Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: vi.fn() });
    try {
      const { rerender } = mountAt(new Date(2026, 9, 1));
      settle(700);
      stream().scrollTop = (OCT / COLS) * ROW;
      rerender(new Date(2027, 9, 1)); // a glide a year on: month OCT + 12
      stream().scrollTop = ((OCT + 6) / COLS) * ROW; // part-way
      fireEvent.scroll(stream());
      act(() => {
        for (const cb of callbacks) {
          cb([{ contentRect: { width: 400, height: 600 } } as ResizeObserverEntry], {} as never);
        }
      });
      // One column now: the target month is in row OCT + 12.
      expect(stream().scrollTop).toBe((OCT + 12) * ROW);
    } finally {
      if (kept) Object.defineProperty(Element.prototype, "scrollTo", kept);
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = had;
    }
  });
});
