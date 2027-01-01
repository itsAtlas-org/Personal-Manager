// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The Month view draws the event being made (#884, C10c) as its ghost: a chip, or a band across days,
// dashed and in its calendar's colour, never greyed as past, named as the new event, beside synced
// events drawn as ever; never folded into "+N more" on a busy day; and at Glance, a dashed
// ring among the dots. On a calendar that drags (C16c) it marks what the drag measures and what a
// press must never create on, draws the ghost over the days it would land on, and stops snapping
// while a drag scrolls it; without that, nothing changes.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../../../lib/types";
import { dayKey, DRAFT_EVENT_ID } from "../../../lib/calendar-layout";
import { ghostEvent } from "../../../lib/calendarDrag";
import { formatClock } from "../../../lib/format";
import type { MonthInteraction } from "./MonthView";

let depth = "standard";

vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth }),
}));

import { MonthView } from "./MonthView";

// A jump lands where it was sent, as in a browser; a glide (`smooth`) is left for the test to play.
// The guard looks at where a scroll ended, so a first paint that stayed at 0 would read as cut short.
function landsAtOnce(this: Element, o?: ScrollToOptions | number) {
  if (typeof o === "object" && o.top !== undefined && o.behavior !== "smooth") {
    this.scrollTop = o.top;
  }
}

// jsdom lays nothing out and ships no ResizeObserver, and the view draws its weeks only once it has
// measured its pane: give every element a height, and the pane a scrollTo, then put them back.
let restore: (() => void) | null = null;
beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  const height = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight");
  const scrollTo = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
  const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
  Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 600 });
  // Far more than the stream's 1,045 rows of 100 px: a scroll to any row of it is reachable, as in a
  // browser (the guard looks at whether a scroll has arrived, which a clamped one does at the end).
  Object.defineProperty(Element.prototype, "scrollHeight", {
    configurable: true,
    get: () => 1_000_000,
  });
  Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: landsAtOnce });
  restore = () => {
    if (scrollHeight) Object.defineProperty(Element.prototype, "scrollHeight", scrollHeight);
    if (height) Object.defineProperty(Element.prototype, "clientHeight", height);
    if (scrollTo) Object.defineProperty(Element.prototype, "scrollTo", scrollTo);
    else delete (Element.prototype as { scrollTo?: unknown }).scrollTo;
  };
});
afterAll(() => restore?.());

afterEach(cleanup);

const ev = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: "e1",
  calendar_id: "home",
  summary: "Synced",
  description: null,
  location: null,
  start: "2026-10-12T09:00:00",
  end: "2026-10-12T10:00:00",
  all_day: false,
  html_link: null,
  uid: null,
  ...over,
});

// A chip says its time in the reader's own clock (09:00 here, 09:00 AM on CI's runner), so the names
// are built with the helper the view uses and hold in any locale.
const clock = (h: number) => formatClock(new Date(2026, 9, 13, h));

function month(events: CalendarEvent[], interaction?: MonthInteraction) {
  const view = (i?: MonthInteraction) => (
    <MonthView
      cursor={new Date(2026, 9, 1)}
      events={events}
      colorOf={(id) => (id === "work" ? "#336699" : "#993366")}
      onFocusDate={() => {}}
      // Every event here is over by now: a synced one greys, the ghost doesn't.
      now={new Date(2026, 9, 20)}
      onEventClick={vi.fn()}
      interaction={i}
    />
  );
  const utils = render(view(interaction));
  return { rerender: (i?: MonthInteraction) => utils.rerender(view(i)) };
}

const still: MonthInteraction = {
  originId: null,
  ghost: null,
  pendingIds: new Set(),
  live: false,
};
const stream = () => document.querySelector<HTMLElement>(".overflow-y-auto")!;
// The stream's one child holds the drawn weeks, each placed at its own row.
const drawnRows = () => [...stream().firstElementChild!.children] as HTMLElement[];

describe("MonthView", () => {
  it("draws a day's mood behind its number and says it, and leaves the other days alone", () => {
    render(
      <MonthView
        cursor={new Date(2026, 9, 1)}
        events={[]}
        colorOf={() => "#336699"}
        onFocusDate={() => {}}
        tintOf={(d) =>
          d.getMonth() === 9 && d.getDate() === 13
            ? { background: "rgb(1, 2, 3)", words: "Mood 2.5 of 5" }
            : undefined
        }
      />,
    );
    const said = screen.getByText("Mood 2.5 of 5");
    const cell = said.closest<HTMLElement>("[data-month-cell]")!;
    expect(cell.style.backgroundImage).toContain("rgb(1, 2, 3)");
    const washed = [...document.querySelectorAll<HTMLElement>("[data-month-cell]")];
    expect(washed.filter((c) => c.style.backgroundImage)).toEqual([cell]);
  });

  it("draws a mod's entry that opens nothing as plain words, beside one that opens a tab", () => {
    const day = { start: "2026-10-13", end: null, all_day: true };
    month([
      ev({ ...day, id: "a", calendar_id: "mod:acme.habits", summary: "Run 5k", inert: false }),
      ev({ ...day, id: "b", calendar_id: "mod:acme.bins", summary: "Recycling", inert: true }),
    ]);
    const goes = document.querySelector<HTMLElement>('[data-piece-of="a"]')!;
    expect(goes.getAttribute("role")).toBe("button");
    expect(goes.className).toContain("cursor-pointer");
    const stays = document.querySelector<HTMLElement>('[data-piece-of="b"]')!;
    expect(stays.getAttribute("role")).toBeNull();
    expect(stays.hasAttribute("tabindex")).toBe(false);
    expect(stays.className).not.toMatch(/cursor-pointer|hover:/);
  });

  it("draws the new event's ghost dashed in its calendar's colour, as a chip or a band", () => {
    month([
      ev({}),
      ev({
        id: DRAFT_EVENT_ID,
        calendar_id: "work",
        summary: "Dentist",
        start: "2026-10-13T11:00:00",
      }),
    ]);
    // Named as the new event, not yet saved, so it isn't heard as one that's in the calendar.
    const chip = screen.getByRole("button", {
      name: `New event, not saved yet: ${clock(11)}, Dentist`,
    });
    // Dashed inside its edge: a cell's list clips its chips, and would take an outer dash away.
    expect(chip.className).toContain("outline-dashed");
    expect(chip.className).toContain("-outline-offset-1");
    expect(chip.className).not.toContain("opacity-60");
    expect(chip.hasAttribute("data-draft-event")).toBe(true);
    expect(chip.style.borderLeftColor).toBe("rgb(51, 102, 153)");
    const synced = screen.getByRole("button", { name: `${clock(9)}, Synced` });
    expect(synced.className).not.toContain("outline-dashed");
    expect(synced.className).toContain("opacity-60");
    cleanup();
    month([
      {
        ...ev({
          id: DRAFT_EVENT_ID,
          calendar_id: "work",
          summary: "Away",
          start: "2026-10-13",
          end: "2026-10-16",
          all_day: true,
        }),
        draft_state: "saving",
      } as CalendarEvent,
    ]);
    const band = screen.getByRole("button", { name: "New event, saving: Away" });
    expect(band.className).toContain("outline-dashed");
    expect(band.className).toContain("-outline-offset-1");
    expect(band.className).not.toContain("opacity-60");
    expect(band.hasAttribute("data-draft-event")).toBe(true);
  });

  // Three events earlier in the day fill the cell: the ghost, later than all of them, still shows as
  // it's typed, in the last place, and the count stays honest.
  it("keeps the ghost on a busy day, in the last place, rather than in +N more", () => {
    month([
      ev({ id: "a", summary: "One", start: "2026-10-13T08:00:00" }),
      ev({ id: "b", summary: "Two", start: "2026-10-13T09:00:00" }),
      ev({ id: "c", summary: "Three", start: "2026-10-13T10:00:00" }),
      ev({ id: DRAFT_EVENT_ID, summary: "Dentist", start: "2026-10-13T15:00:00" }),
    ]);
    expect(
      screen.getByRole("button", { name: `New event, not saved yet: ${clock(15)}, Dentist` }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: `${clock(10)}, Three` })).toBeNull();
    // (The word is its own span, hidden in a narrow day.)
    expect(screen.getByRole("button", { name: /^1 more on/ }).textContent).toBe("+1 more");
  });

  // Glance draws dots: the ghost's is a dashed ring, not a fill, carries the mark that keeps a
  // click on it from closing quick create, and is the one dot with a name. On a day with more dots
  // than fit, it takes the last place rather than folding into the count.
  it("draws the ghost as a dashed ring among the dots at Minimal depth", () => {
    depth = "min";
    try {
      month([
        ...[8, 9, 10, 11, 12].map((h) =>
          ev({ id: `s${h}`, start: `2026-10-12T${String(h).padStart(2, "0")}:00:00` }),
        ),
        ev({
          id: DRAFT_EVENT_ID,
          calendar_id: "work",
          summary: "Dentist",
          start: "2026-10-12T15:00:00",
        }),
      ]);
      const ghost = document.querySelector("[data-draft-event]");
      expect(ghost).not.toBeNull();
      const ring = ghost!.querySelector<HTMLElement>("[aria-hidden]")!;
      expect(ring.className).toContain("border-dashed");
      expect(ring.style.borderColor).toBe("rgb(51, 102, 153)");
      expect(ring.style.backgroundColor).toBe("");
      expect(ghost!.textContent).toBe("New event, not saved yet: Dentist");
      // A synced event's dot is filled, as ever, and has no mark: four of five, and one counted.
      const dots = document.querySelectorAll<HTMLElement>("span[aria-hidden]");
      const filled = [...dots].filter((d) => d.style.backgroundColor === "rgb(153, 51, 102)");
      expect(filled).toHaveLength(4);
      expect(filled.every((d) => d.closest("[data-draft-event]") === null)).toBe(true);
      expect(screen.getByText("+1")).toBeTruthy();
    } finally {
      depth = "standard";
    }
  });

  // #884 C14b: an event the user declined (the calendar marks it, `markDeclined`) is struck
  // through, as Google draws it, and its name says so; any other is drawn as ever.
  it("strikes through an event the user declined, as a chip or a band, and says so", () => {
    const declined = (e: CalendarEvent) => ({ ...e, declined: true }) as CalendarEvent;
    month([
      declined(ev({ id: "c", summary: "Review", start: "2026-10-13T09:00:00" })),
      ev({ id: "p", summary: "Plain", start: "2026-10-14T09:00:00" }),
      declined(
        ev({ id: "b", summary: "Away", start: "2026-10-20", end: "2026-10-23", all_day: true }),
      ),
    ]);
    const chip = screen.getByRole("button", { name: `${clock(9)}, Review, declined` });
    expect(within(chip).getByText("Review").className).toContain("line-through");
    const plain = screen.getByRole("button", { name: `${clock(9)}, Plain` });
    expect(within(plain).getByText("Plain").className).not.toContain("line-through");
    const band = screen.getByRole("button", { name: "Away, declined" });
    expect(within(band).getByText("Away").className).toContain("line-through");
  });
});

// #884 C16c: Month on a calendar that drags. Each row's text is checked through the attributes and
// classes the drag and the eye read, since jsdom lays nothing out.
describe("MonthView: dragging", () => {
  const busy = [
    ev({ id: "a", summary: "One", start: "2026-10-13T08:00:00" }),
    ev({ id: "b", summary: "Two", start: "2026-10-13T09:00:00" }),
    ev({ id: "c", summary: "Three", start: "2026-10-13T10:00:00" }),
    ev({ id: "d", summary: "Four", start: "2026-10-13T11:00:00" }),
    ev({ id: "w", summary: "Away", start: "2026-10-20", end: "2026-10-23", all_day: true }),
  ];

  it("without interaction nothing changes: no marks, and the weeks snap", () => {
    month(busy);
    expect(
      document.querySelector("[data-surface], [data-event-id], [data-no-create], [data-day]"),
    ).toBeNull();
    expect(stream().className).toContain("snap-y");
    expect(stream().className).not.toContain("select-none");
    // What they snap onto is a marker per week of the whole stream, not the few weeks drawn.
    expect(stream().querySelectorAll(".snap-start").length).toBeGreaterThan(1000);
    expect(drawnRows().some((w) => w.className.includes("snap-start"))).toBe(false);
  });

  it("marks the weeks, each day, and each chip and band with its event", async () => {
    month(busy, still);
    const s = stream();
    expect(s.dataset.surface).toBe("month");
    // 120 months before October 2026 (1-10-2016 is a Saturday), from its Monday; a sixth of the
    // 600 px pane a week.
    expect(s.dataset.gridStart).toBe("2016-09-26");
    expect(s.dataset.weekH).toBe("100");
    // One row a week over ten years each side, and the drag knows how many; only the rows near
    // the viewport are drawn: the six in view and one more each side as the tab opens, twelve more
    // right after.
    expect(Number(s.dataset.weeks)).toBeGreaterThan(1000);
    expect(drawnRows()).toHaveLength(6 + 2 * 1);
    await waitFor(() => expect(drawnRows()).toHaveLength(6 + 2 * 12));
    expect(s.className).toContain("select-none");
    expect(document.querySelector("[data-day='2026-10-13']")).not.toBeNull();
    const chip = screen.getByRole("button", { name: `${clock(8)}, One` });
    expect(chip.dataset.eventId).toBe("a");
    const band = screen.getByRole("button", { name: "Away" });
    expect(band.dataset.eventId).toBe("w");
  });

  it("day numbers, month names, more and the counts never create", () => {
    const marked = () =>
      [...document.querySelectorAll<HTMLElement>("[data-no-create]")].map((el) => el.textContent);
    const inCell = (day: string) =>
      [...document.querySelectorAll<HTMLElement>(`[data-day='${day}'] [data-no-create]`)].map(
        (el) => el.textContent,
      );
    month(busy, still);
    expect(inCell("2026-10-13")).toEqual(["13", "+1 more"]);
    const first = new Date(2026, 9, 1).toLocaleDateString(undefined, { month: "short" });
    expect(inCell("2026-10-01")).toEqual([first, "1"]);
    cleanup();
    for (const [d, count] of [
      ["power", "4"],
      ["min", "+1"],
    ] as const) {
      depth = d;
      try {
        month(
          d === "min"
            ? [8, 9, 10, 11, 12, 13].map((h) =>
                ev({ id: `s${h}`, start: `2026-10-13T${String(h).padStart(2, "0")}:00:00` }),
              )
            : busy,
          still,
        );
        expect(inCell("2026-10-13")).toContain(count);
        expect(marked().length).toBeGreaterThan(0);
      } finally {
        depth = "standard";
        cleanup();
      }
    }
  });

  it("a live drag turns snapping off, and it comes back after", () => {
    const { rerender } = month(busy, still);
    expect(stream().className).toContain("snap-y");
    const markers = stream().querySelectorAll(".snap-start").length;
    rerender({ ...still, live: true });
    expect(stream().className).toContain("snap-none");
    expect(stream().className).not.toContain("snap-y");
    // The markers stay where they are: only the scroller's snapping is off, so nothing is redrawn.
    expect(stream().querySelectorAll(".snap-start")).toHaveLength(markers);
    rerender(still);
    expect(stream().className).toContain("snap-y");
    expect(stream().className).not.toContain("snap-none");
  });

  it("draws the ghost over the days it would land on, in each week it touches", () => {
    const away = busy[4];
    // Moved to Saturday 17-10 to Tuesday 20-10: two days in each of two weeks.
    const event = ghostEvent(away, { kind: "all_day", first: "2026-10-17", last: "2026-10-20" });
    month(busy, {
      ...still,
      live: true,
      originId: away.id,
      ghost: { event, kind: "move", invalid: null, label: "17-10 – 20-10" },
    });
    const ghosts = [...document.querySelectorAll<HTMLElement>("[data-drag-ghost]")];
    expect(ghosts).toHaveLength(2);
    // Compared to a few decimals: jsdom 31 writes a percentage out to six digits (71.4286), not the
    // full double.
    const placed = ghosts.map((g) => [parseFloat(g.style.left), parseFloat(g.style.width)]);
    const want = [
      [(5 / 7) * 100, (2 / 7) * 100],
      [0, (2 / 7) * 100],
    ];
    expect(placed).toHaveLength(want.length);
    placed.forEach((got, i) => {
      expect(got[0]).toBeCloseTo(want[i][0], 3);
      expect(got[1]).toBeCloseTo(want[i][1], 3);
    });
    expect(ghosts[0].getAttribute("aria-hidden")).toBe("true");
    expect(ghosts[0].textContent).toBe("Away · 17-10 – 20-10");
  });

  it("the dragged event dims where it was, and one being saved is dashed", () => {
    month(busy, { ...still, live: true, originId: "a", pendingIds: new Set(["w"]) });
    const dragged = screen.getByRole("button", { name: `${clock(8)}, One` });
    expect(dragged.className).toContain("opacity-40");
    expect(dragged.className).not.toContain("opacity-60");
    const saving = screen.getByRole("button", { name: "Away" });
    expect(saving.className).toContain("opacity-70");
    expect(saving.className).toContain("outline-dashed");
    expect(saving.className).not.toContain("opacity-60");
    // Everything else as ever: past, so greyed.
    expect(screen.getByRole("button", { name: `${clock(9)}, Two` }).className).toContain(
      "opacity-60",
    );
  });
});

// Ten years of weeks each side of an anchor, only the ones near the viewport drawn, so scrolling
// never reaches an edge: the wall at ~20 months is gone, and a jump past the ten years re-anchors.
// jsdom lays out nothing, but its scrollTop is a plain field, so a test sets it and fires `scroll`.
describe("MonthView: the stream has no wall", () => {
  const WEEK_MS = 7 * 86_400_000;
  // October 2026's first row: the Monday of the week holding the 1st, 28-9-2026, in a stream that
  // starts on 26-9-2016, 522 weeks on.
  const OCT_ROW = Math.round((Date.UTC(2026, 8, 28) - Date.UTC(2016, 8, 26)) / WEEK_MS);
  const key = (d: Date) => dayKey(d);
  const rowStart = (row: number) => new Date(2026, 8, 28 + (row - OCT_ROW) * 7);

  function mountAt(cursor: Date, onFocusDate: (d: Date) => void = () => {}) {
    const view = (c: Date) => (
      <MonthView
        cursor={c}
        events={[]}
        colorOf={() => "#336699"}
        onFocusDate={onFocusDate}
        now={new Date(2026, 9, 20)}
        interaction={still}
      />
    );
    const utils = render(view(cursor));
    return { rerender: (c: Date) => utils.rerender(view(c)) };
  }
  const settle = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"],
    });
  });
  afterEach(() => vi.useRealTimers());

  it("opens on the cursor's week", () => {
    mountAt(new Date(2026, 9, 1));
    expect(OCT_ROW).toBe(522);
    expect(document.querySelector(`[data-day='${key(rowStart(OCT_ROW))}']`)).not.toBeNull();
    // Ten years back is drawn only once it is scrolled to.
    expect(document.querySelector("[data-day='2016-09-26']")).toBeNull();
  });

  it("scrolls past the old ±20-month edge: those weeks are drawn, the stream doesn't change, the month is reported", () => {
    const onFocusDate = vi.fn();
    mountAt(new Date(2026, 9, 1), onFocusDate);
    // The opening scroll is PM's own, and mutes the report until it has ended (700 ms at most).
    settle(700);
    const s = stream();
    const weeks = s.dataset.weeks;
    const start = s.dataset.gridStart;
    // 150 weeks on: nearly three years, well past where the old stream ended (87 weeks).
    const row = OCT_ROW + 150;
    s.scrollTop = row * 100;
    fireEvent.scroll(s);
    settle(20);
    expect(document.querySelector(`[data-day='${key(rowStart(row))}']`)).not.toBeNull();
    // The old weeks are let go, so the drawn rows stay a few.
    expect(document.querySelector(`[data-day='${key(rowStart(OCT_ROW))}']`)).toBeNull();
    expect(drawnRows().length).toBeLessThanOrEqual(6 + 2 * 12);
    // Scrolling doesn't move the stream: there is no re-anchor to wait for, and no wall.
    expect(s.dataset.weeks).toBe(weeks);
    expect(s.dataset.gridStart).toBe(start);
    // The week 40% down the pane is 152 weeks on; its Thursday's month is the focus.
    const thursday = new Date(2026, 8, 28 + (152 - 0) * 7 + 3);
    expect(onFocusDate).toHaveBeenCalledTimes(1);
    expect(onFocusDate).toHaveBeenCalledWith(
      new Date(thursday.getFullYear(), thursday.getMonth(), 1),
    );
  });

  it("draws the weeks at the very ends of the stream", () => {
    mountAt(new Date(2026, 9, 1));
    const s = stream();
    const rows = Number(s.dataset.weeks);
    s.scrollTop = (rows - 6) * 100;
    fireEvent.scroll(s);
    settle(20);
    // The last row is drawn, right to the bottom of the full-height stream.
    const last = drawnRows()[drawnRows().length - 1];
    expect(last.style.top).toBe(`${(rows - 1) * 100}px`);
    s.scrollTop = 0;
    fireEvent.scroll(s);
    settle(20);
    expect(drawnRows()[0].style.top).toBe("0px");
    expect(document.querySelector("[data-day='2016-09-26']")).not.toBeNull();
  });

  it("places each drawn week at its own row, in a stream of the whole height", () => {
    mountAt(new Date(2026, 9, 1));
    const rows = Number(stream().dataset.weeks);
    const inner = stream().firstElementChild as HTMLElement;
    expect(inner.style.height).toBe(`${rows * 100}px`);
    const tops = drawnRows().map((w) => parseInt(w.style.top, 10));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    expect(tops.every((t) => t % 100 === 0)).toBe(true);
    expect(drawnRows().every((w) => w.style.height === "100px")).toBe(true);
    // Row 522 is October's first week, at 52,200 px.
    expect(tops).toContain(OCT_ROW * 100);
  });

  it("re-anchors for a jump past the ten years, and draws the cursor's week", () => {
    const { rerender } = mountAt(new Date(2026, 9, 1));
    const was = stream().dataset.gridStart;
    rerender(new Date(2050, 0, 1));
    const next = stream().dataset.gridStart;
    expect(next).not.toBe(was);
    // 120 months before January 2050, from its Monday (the 1st of January 2040 is a Sunday).
    expect(next).toBe("2039-12-26");
    expect(document.querySelector("[data-day='2050-01-03']")).not.toBeNull();
  });

  it("does not re-anchor for a jump inside the ten years, and draws that week", () => {
    const { rerender } = mountAt(new Date(2026, 9, 1));
    const was = stream().dataset.gridStart;
    rerender(new Date(2031, 2, 1));
    expect(stream().dataset.gridStart).toBe(was);
    expect(document.querySelector("[data-day='2031-03-05']")).not.toBeNull();
  });

  // The runaway scroll (Bobby, live test of 11-12): the weeks settle onto a row, and when the drawn
  // rows moved, WebKit kept the scroller on the same INDEX of its new list of snap points, which is
  // the rows swapped further on; that scroll moved the rows again, to the end of ten years. This
  // plays WebKit's part: the snap points are the `snap-start` elements in the stream, and after each
  // frame the scroller goes back to the same index in the new list.
  it("a moved slice doesn't carry the scroll with it: the snap points are the same before and after", () => {
    mountAt(new Date(2026, 9, 1));
    settle(700);
    const s = stream();
    const snapTops = () =>
      [...s.querySelectorAll<HTMLElement>(".snap-start")]
        .map((el) => parseInt(el.style.top, 10))
        .sort((a, b) => a - b);
    s.scrollTop = OCT_ROW * 100;
    fireEvent.scroll(s);
    settle(20);
    // Five weeks of the user's scrolling: past the four a slice waits for before it moves.
    const stopsAt = (OCT_ROW + 5) * 100;
    s.scrollTop = stopsAt;
    const index = snapTops().indexOf(stopsAt);
    expect(index).toBeGreaterThanOrEqual(0);
    fireEvent.scroll(s);
    for (let frame = 0; frame < 12; frame += 1) {
      settle(20); // the frame: the drawn rows follow the scroll
      s.scrollTop = snapTops()[index]; // WebKit's re-snap to the same index
      fireEvent.scroll(s);
    }
    expect(s.scrollTop).toBe(stopsAt);
    // And the drawn rows really did move on the way, so this isn't a test of a slice that stood still.
    // (From 12 rows before the week it opened on to 12 before the week it stopped at.)
    expect(drawnRows()[0].style.top).toBe(`${(OCT_ROW + 5 - 12) * 100}px`);
  });

  // The same WebKit re-snap at the ends of the stream, and after a far jump (Today, a search reveal),
  // where the drawn slice moves by far more than a few rows at once.
  it.each([
    ["the first row", () => 0, 5],
    ["the last row", (rows: number) => rows - 6, 5],
    ["a far jump", () => OCT_ROW + 200, 3],
  ])("a moved slice keeps the scroll where it stopped: %s", (_name, from, weeks) => {
    mountAt(new Date(2026, 9, 1));
    settle(700);
    const s = stream();
    const rows = Number(s.dataset.weeks);
    const snapTops = () =>
      [...s.querySelectorAll<HTMLElement>(".snap-start")]
        .map((el) => parseInt(el.style.top, 10))
        .sort((a, b) => a - b);
    const before = snapTops();
    const start = from(rows);
    s.scrollTop = start * 100;
    fireEvent.scroll(s);
    settle(20);
    const stopsAt = (start + weeks) * 100;
    s.scrollTop = stopsAt;
    const index = snapTops().indexOf(stopsAt);
    expect(index).toBe(start + weeks);
    fireEvent.scroll(s);
    for (let frame = 0; frame < 12; frame += 1) {
      settle(20);
      s.scrollTop = snapTops()[index];
      fireEvent.scroll(s);
    }
    expect(s.scrollTop).toBe(stopsAt);
    expect(snapTops()).toEqual(before);
  });

  it("the weeks settle on markers for the whole stream, and no drawn row is a snap point itself", () => {
    mountAt(new Date(2026, 9, 1));
    const rows = Number(stream().dataset.weeks);
    const markers = [...stream().querySelectorAll<HTMLElement>(".snap-start")];
    expect(markers).toHaveLength(rows);
    expect(markers.map((m) => parseInt(m.style.top, 10))).toEqual(
      Array.from({ length: rows }, (_, i) => i * 100),
    );
    expect(markers.every((m) => m.style.height === "100px")).toBe(true);
    // Empty, hidden from a reader, and out of a pointer's way.
    expect(markers.every((m) => m.textContent === "")).toBe(true);
    expect(markers[0].parentElement!.getAttribute("aria-hidden")).toBe("true");
    expect(markers[0].parentElement!.className).toContain("pointer-events-none");
    // The wheel is told how far apart the rows are (#1231): a week.
    expect(markers[0].parentElement!.getAttribute("data-snap-stride")).toBe("100");
    expect(drawnRows().every((w) => !w.className.includes("snap-start"))).toBe(true);
    expect(drawnRows().some((w) => w.querySelector(".snap-start"))).toBe(false);
  });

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

    it("glides to a month that's near, and jumps to one that's far", () => {
      const { rerender } = mountAt(new Date(2026, 9, 1));
      // The first paint is a jump.
      expect(scrollTo).toHaveBeenLastCalledWith({ top: OCT_ROW * 100, behavior: "auto" });
      stream().scrollTop = OCT_ROW * 100;
      // November's first week is 4 rows on.
      rerender(new Date(2026, 10, 1));
      expect(scrollTo).toHaveBeenLastCalledWith({ top: (OCT_ROW + 4) * 100, behavior: "smooth" });
      stream().scrollTop = (OCT_ROW + 4) * 100;
      // June 2027 is 31 rows on: past a quarter, so no glide to chase.
      rerender(new Date(2027, 5, 1));
      expect(scrollTo.mock.lastCall![0].behavior).toBe("auto");
    });

    // A held key steps faster than a glide ends. The first step's safety timer must not free the
    // guard under the second: the month the glide is passing would be reported as the user's.
    it("holds the guard until 700 ms after the latest step, not the first", () => {
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      const s = stream();
      s.scrollTop = OCT_ROW * 100;
      rerender(new Date(2026, 10, 1)); // t = 0
      settle(300);
      rerender(new Date(2026, 11, 1)); // t = 300
      // t = 770: the first step's timer (700) has passed, the second's (1,000) hasn't.
      settle(470);
      s.scrollTop = (OCT_ROW + 30) * 100; // a glide passing through February 2027
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
      // t = 1,040: released. The same position now reads as the user's.
      settle(250);
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).toHaveBeenCalledTimes(1);
    });

    it("frees the guard when the scroll ends", () => {
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      const s = stream();
      s.scrollTop = OCT_ROW * 100;
      rerender(new Date(2026, 10, 1));
      s.scrollTop = (OCT_ROW + 2) * 100; // part-way to November's first week, 4 rows on
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
      s.scrollTop = (OCT_ROW + 4) * 100; // arrived
      fireEvent.scroll(s);
      fireEvent(s, new Event("scrollend"));
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
      // Now the user's: the same position as a scroll of theirs is reported.
      s.scrollTop = (OCT_ROW + 30) * 100;
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).toHaveBeenCalledTimes(1);
    });

    // Held Down in Month: every repeat restarts the glide, and WebKitGTK ends the interrupted one with
    // a `scrollend`, a few pixels into the new one. That freed the guard, the month the glide was
    // passing was reported, and the cursor went back a month for the next repeat to step from: the
    // label read March, April, March, April, and paged a few months a second (#1232).
    it("keeps the guard when a held key's previous glide ends a few pixels into the next", () => {
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      const s = stream();
      s.scrollTop = OCT_ROW * 100;
      rerender(new Date(2026, 10, 1)); // a glide, 4 rows on
      s.scrollTop = (OCT_ROW + 1) * 100;
      rerender(new Date(2026, 11, 1)); // the next repeat: the glide restarts, 8 rows on
      s.scrollTop = (OCT_ROW + 1) * 100 + 4;
      fireEvent(s, new Event("scrollend")); // the first glide's, delivered to the second's listener
      // The glide passes a month the cursor has left behind, as the frames of it arrive.
      s.scrollTop = (OCT_ROW + 5) * 100;
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
    });

    it("reports where the view sits when the user cut a glide short and the timer freed the guard", () => {
      // The scroll events in between were taken for PM's own and none follows the timer, so nothing
      // else would move the header off the glide's target.
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      const s = stream();
      s.scrollTop = OCT_ROW * 100;
      rerender(new Date(2026, 10, 1)); // a glide to November, 4 rows on
      s.scrollTop = (OCT_ROW - 30) * 100; // the user takes over, months back
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
      settle(700);
      expect(onFocusDate).toHaveBeenCalledTimes(1);
      expect(onFocusDate.mock.calls[0][0].getMonth()).not.toBe(10);
    });

    it("reports nothing when the timer frees a glide that arrived without a scrollend", () => {
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      const s = stream();
      s.scrollTop = (OCT_ROW + 4) * 100; // already at November's first week
      rerender(new Date(2026, 10, 1));
      settle(800);
      expect(onFocusDate).not.toHaveBeenCalled();
    });

    it("holds the guard through a scroll event that joins the frame an earlier one asked for", () => {
      // A frame is asked for once; the events after it join it. The guard is read when the frame runs,
      // and by then the glide's own `scrollend` may have freed it: what the frame reports must be
      // decided by the guard at EVERY event that joined it (#1233).
      const onFocusDate = vi.fn();
      const { rerender } = mountAt(new Date(2026, 9, 1), onFocusDate);
      const s = stream();
      s.scrollTop = OCT_ROW * 100;
      rerender(new Date(2026, 10, 1));
      s.scrollTop = (OCT_ROW + 2) * 100;
      fireEvent.scroll(s); // PM's own: asks for the frame
      s.scrollTop = (OCT_ROW + 4) * 100;
      fireEvent(s, new Event("scrollend")); // arrived: the guard is free
      s.scrollTop = (OCT_ROW + 30) * 100;
      fireEvent.scroll(s); // joins the frame, which runs with the guard free
      settle(20);
      expect(onFocusDate).not.toHaveBeenCalled();
      // Past that frame, the same position is the user's.
      fireEvent.scroll(s);
      settle(20);
      expect(onFocusDate).toHaveBeenCalledTimes(1);
    });
  });

  // Ten years out, the same few pixels of row height are months of scroll: the week at the top
  // stays at the top when the rows change height (the strip, a resize, the header wrapping).
  it("keeps the week at the top when the rows change height", () => {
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
      const s = stream();
      s.scrollTop = 50 * 100;
      fireEvent.scroll(s);
      // The pane shrinks to 540 px (a strip appeared above it): 90 px weeks.
      act(() => {
        for (const cb of callbacks) {
          cb([{ contentRect: { height: 540 } } as ResizeObserverEntry], {} as ResizeObserver);
        }
      });
      expect(s.dataset.weekH).toBe("90");
      expect(s.scrollTop).toBe(50 * 90);
      // And back: the same week.
      act(() => {
        for (const cb of callbacks) {
          cb([{ contentRect: { height: 600 } } as ResizeObserverEntry], {} as ResizeObserver);
        }
      });
      expect(s.dataset.weekH).toBe("100");
      expect(s.scrollTop).toBe(50 * 100);
    } finally {
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = had;
    }
  });

  it("keeps a half-scrolled week as it was", () => {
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
      settle(700);
      const s = stream();
      s.scrollTop = 50 * 100 + 50;
      fireEvent.scroll(s);
      act(() => {
        for (const cb of callbacks) {
          cb([{ contentRect: { height: 540 } } as ResizeObserverEntry], {} as ResizeObserver);
        }
      });
      expect(s.scrollTop).toBe(50.5 * 90);
    } finally {
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = had;
    }
  });

  // A glide's own scroll events pass through rows between the start and the target; the week to keep
  // is the target, so a strip appearing mid-glide doesn't stop it between months.
  it("keeps a glide's target week at the top when the rows change height mid-glide", () => {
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
      const s = stream();
      s.scrollTop = OCT_ROW * 100;
      rerender(new Date(2026, 10, 1)); // a glide to November's first week, 4 rows on
      s.scrollTop = (OCT_ROW + 2) * 100; // part-way
      fireEvent.scroll(s);
      act(() => {
        for (const cb of callbacks) {
          cb([{ contentRect: { height: 540 } } as ResizeObserverEntry], {} as ResizeObserver);
        }
      });
      expect(s.scrollTop).toBe((OCT_ROW + 4) * 90);
    } finally {
      if (kept) Object.defineProperty(Element.prototype, "scrollTo", kept);
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = had;
    }
  });
});
