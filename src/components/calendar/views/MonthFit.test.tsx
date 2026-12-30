// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Both Months draw only what a day has room for (`parts/monthRoom`), count the rest in "+N more",
// keep the new event's ghost, and follow the pane and the Text size.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../../../lib/types";
import { DRAFT_EVENT_ID } from "../../../lib/calendar-layout";
import { longDay } from "../parts/useMonthGrid";

let depth = "standard";
let paneH = 600;
let paneW = 0; // not laid out, unless a test says so
const observers = new Set<ResizeObserverCallback>();

vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth }),
}));

import { MonthView } from "./MonthView";

const kept: [object, string, PropertyDescriptor | undefined][] = [];
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: ResizeObserverCallback) {}
      observe() {
        observers.add(this.cb);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.cb);
      }
    },
  );
  const define = (on: object, name: string, d: PropertyDescriptor) => {
    kept.push([on, name, Object.getOwnPropertyDescriptor(on, name)]);
    Object.defineProperty(on, name, { configurable: true, ...d });
  };
  define(Element.prototype, "clientHeight", { get: () => paneH });
  define(Element.prototype, "clientWidth", { get: () => paneW });
  define(Element.prototype, "scrollHeight", { get: () => 1_000_000 });
  // A scrollbar that takes room.
  define(HTMLElement.prototype, "offsetWidth", { get: () => 15 });
  define(Element.prototype, "scrollTo", {
    value(this: Element, o: ScrollToOptions) {
      if (o.behavior !== "smooth") this.scrollTop = o.top!;
    },
  });
});
afterAll(() => {
  for (const [on, name, d] of kept) {
    if (d) Object.defineProperty(on, name, d);
    else delete (on as Record<string, unknown>)[name];
  }
  vi.unstubAllGlobals();
});
beforeEach(() => {
  paneH = 600;
  paneW = 0;
  depth = "standard";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.style.fontSize = "";
});

function resize(height: number) {
  paneH = height;
  act(() => {
    for (const cb of observers) {
      cb([{ contentRect: { height, width: paneW } } as ResizeObserverEntry], {} as ResizeObserver);
    }
  });
}

const ev = (id: string, start: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  calendar_id: "home",
  summary: id,
  description: null,
  location: null,
  start,
  end: null,
  all_day: start.length === 10,
  html_link: null,
  uid: null,
  ...over,
});
const five = [8, 9, 10, 11, 12].map((h) =>
  ev(`At ${h}`, `2026-10-13T${String(h).padStart(2, "0")}:00:00`),
);
const trips = ["A", "B", "C", "D"].map((id) => ev(id, "2026-10-12", { end: "2026-10-15" }));
const draft = ev(DRAFT_EVENT_ID, "2026-10-13T22:00:00", { summary: "Dentist" });

const TUE = longDay(new Date(2026, 9, 13));
const more = () => screen.getByRole("button", { name: new RegExp(`more on ${TUE}$`) }).textContent;
const chips = () => document.querySelectorAll('[data-piece-of^="At "]').length;

const shared = (events: CalendarEvent[]) =>
  render(
    <MonthView
      cursor={new Date(2026, 9, 1)}
      events={events}
      colorOf={() => "#336699"}
      onFocusDate={() => {}}
    />,
  );

describe("MonthView shows what fits", () => {
  it("counts chips and bands it has no room for, and follows the pane", () => {
    shared([...five, ...trips]);
    // Rows of 100 px: three lanes and no chip.
    expect([chips(), more()]).toEqual([0, "+6 more"]);
    // Rows of 61, the least: one lane.
    resize(100);
    expect([chips(), more()]).toEqual([0, "+8 more"]);
    expect(document.querySelectorAll('[data-piece-of="B"]')).toHaveLength(0);
    // Rows of 150.
    resize(900);
    expect([chips(), more()]).toEqual([3, "+3 more"]);
  });

  it("keeps the new event's ghost where no chip fits", () => {
    paneH = 366;
    shared([...five, draft]);
    expect(document.querySelectorAll("[data-draft-event]")).toHaveLength(1);
    // No chip fits, so the count is beside the day number and not under the ghost.
    expect([chips(), more()]).toEqual([0, "+5"]);
    const button = screen.getByRole("button", { name: `5 more on ${TUE}` });
    expect(button.previousElementSibling?.textContent).toBe("13");
    resize(720);
    expect(document.querySelectorAll("[data-draft-event]")).toHaveLength(1);
    expect([chips(), more()]).toEqual([3, "+2 more"]);
  });

  it("draws every event of a busy day in a row with the room for them", () => {
    paneH = 1000;
    shared(five);
    expect(chips()).toBe(5);
    expect(screen.queryByRole("button", { name: new RegExp(`more on ${TUE}$`) })).toBeNull();
  });

  it("follows the Text size while it is open", () => {
    shared(five);
    expect([chips(), more()]).toEqual([3, "+2 more"]);
    document.documentElement.style.fontSize = "20.8px";
    resize(599); // the weekday header grew
    expect([chips(), more()]).toEqual([1, "+4 more"]);
  });

  it("keeps the button on one line, its word only where the day is wide enough", () => {
    shared(five);
    const button = screen.getByRole("button", { name: `2 more on ${TUE}` });
    expect(button.className).toContain("whitespace-nowrap");
    expect(button.querySelector("span")!.className).toBe("hidden @min-[3.25rem]:inline");
    expect(button.closest("[data-month-cell]")!.className).toContain("@container");
  });

  it("draws the whole dots a narrow day holds, counts the rest, and keeps the ghost's", () => {
    depth = "min";
    paneW = 350; // days of 50 px
    shared(five);
    const dots = () => screen.getByRole("button", { name: /more on/ }).previousElementSibling!;
    expect([dots().childElementCount, more()]).toEqual([3, "+2"]);
    cleanup();
    paneW = 140; // too narrow for any dot beside "+5"
    shared([...five, draft]);
    expect([dots().childElementCount, more()]).toEqual([1, "+5"]);
    expect(dots().querySelector("[data-draft-event]")).not.toBeNull();
    resize(600);
    paneW = 700;
    resize(600);
    expect([dots().childElementCount, more()]).toEqual([5, "+1"]);
  });
});

describe("MonthView as text", () => {
  it("is the same stream, with the same count of what a week has no room for", () => {
    paneH = 540;
    shared(five);
    const [fit, rest] = [chips(), more()];
    const tall = document.querySelector<HTMLElement>(".overflow-y-auto > div")!.style.height;
    cleanup();
    render(
      <MonthView
        text
        cursor={new Date(2026, 9, 1)}
        events={five}
        colorOf={() => "#336699"}
        onFocusDate={() => {}}
      />,
    );
    expect([chips(), more()]).toEqual([fit, rest]);
    expect(document.querySelector<HTMLElement>(".overflow-y-auto > div")!.style.height).toBe(tall);
    // Flat, and out of reach of the looks' own rules for the grid.
    expect(document.querySelector("[class*='pm-cal-'], .pm-ev")).toBeNull();
  });
});
