// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Month's "+N more" is a button that lists everything on its day (`parts/DayListPanel`): what it is
// called, how the list opens, closes and hands focus back, where its rows and its date go, how it
// follows the events while open, and that a press on it starts nothing on the grid.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "../../../lib/types";
import { formatClock } from "../../../lib/format";
import { CalendarEventPopover } from "../parts/CalendarEventPopover";
import { TerminalMonthTable } from "../terminal/TerminalMonthTable";
import { longDay } from "../parts/useMonthGrid";

let depth = "standard";

vi.mock("../../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth }),
}));

import { MonthView, type MonthInteraction } from "./MonthView";

// jsdom lays nothing out: a pane 600 px high (rows of 100), as MonthView.test does it.
const kept: [string, PropertyDescriptor | undefined][] = [];
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const define = (name: string, d: PropertyDescriptor) => {
    kept.push([name, Object.getOwnPropertyDescriptor(Element.prototype, name)]);
    Object.defineProperty(Element.prototype, name, { configurable: true, ...d });
  };
  define("clientHeight", { get: () => 600 });
  define("scrollHeight", { get: () => 1_000_000 });
  define("scrollTo", {
    value(this: Element, o: ScrollToOptions) {
      if (o.behavior !== "smooth") this.scrollTop = o.top!;
    },
  });
});
afterAll(() => {
  for (const [name, d] of kept) {
    if (d) Object.defineProperty(Element.prototype, name, d);
    else delete (Element.prototype as unknown as Record<string, unknown>)[name];
  }
  vi.unstubAllGlobals();
});
afterEach(() => {
  cleanup();
  depth = "standard";
});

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

// Tuesday 13 October 2026, five events: three chips and "+2 more".
const five = [8, 9, 10, 11, 12].map((h) =>
  ev(`At ${h}`, `2026-10-13T${String(h).padStart(2, "0")}:00:00`),
);
const TUE = longDay(new Date(2026, 9, 13));
const WED = longDay(new Date(2026, 9, 14));
const rowName = (h: number) => `${formatClock(new Date(2026, 9, 13, h))}, At ${h}`;

const onEventClick = vi.fn();
const onSelectDay = vi.fn();

function month(events: CalendarEvent[], interaction?: MonthInteraction) {
  const view = (list: CalendarEvent[], cursor = new Date(2026, 9, 1)) => (
    <MonthView
      cursor={cursor}
      events={list}
      colorOf={() => "#336699"}
      onFocusDate={() => {}}
      now={new Date(2026, 9, 1)}
      onEventClick={onEventClick}
      onSelectDay={onSelectDay}
      interaction={interaction}
    />
  );
  const utils = render(view(events));
  return {
    rerender: (list: CalendarEvent[], cursor?: Date) => utils.rerender(view(list, cursor)),
  };
}

const more = (n: number, day = TUE) => screen.getByRole("button", { name: `${n} more on ${day}` });
const list = (day = TUE) => screen.queryByRole("dialog", { name: day });
const open = (n = 2, day = TUE) => {
  fireEvent.click(more(n, day));
  return within(list(day)!);
};
const rows = () => within(list()!).getAllByRole("listitem");

describe("Month's +N more", () => {
  it("is a button that says how many more are on which day", () => {
    month(five);
    expect(more(2).textContent).toBe("+2 more");
    expect(more(2).tagName).toBe("BUTTON");
    expect(list()).toBeNull();
  });

  it("opens the day's list with focus in it, and Escape or Close gives focus back", () => {
    month(five);
    const panel = open();
    expect(rows().map((r) => r.textContent)).toHaveLength(5);
    expect(document.activeElement).toBe(list());
    expect(panel.getByRole("button", { name: rowName(12) })).toBeTruthy();
    fireEvent.keyDown(list()!, { key: "Escape" });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(more(2));
    fireEvent.click(open().getByRole("button", { name: "Close" }));
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(more(2));
  });

  it("closes on a press outside, and stays for one inside or on a menu over it", () => {
    month(five);
    open();
    fireEvent.mouseDown(list()!);
    const menu = document.body.appendChild(document.createElement("div"));
    menu.setAttribute("data-popover-panel", "");
    fireEvent.mouseDown(menu);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(list()).toBeTruthy();
    menu.remove();
    fireEvent.mouseDown(document.body);
    expect(list()).toBeNull();
  });

  it("opens an event from its row with the call a chip makes, and the list stays behind", () => {
    onEventClick.mockClear();
    month(five);
    fireEvent.click(open().getByRole("button", { name: rowName(11) }));
    expect(onEventClick).toHaveBeenCalledWith(five[3], expect.anything());
    expect(list()).toBeTruthy();
  });

  it("lets Escape close an event's details first, and then the list", () => {
    function WithDetails() {
      const [at, setAt] = useState<{ ev: CalendarEvent; anchor: DOMRect } | null>(null);
      return (
        <>
          <MonthView
            cursor={new Date(2026, 9, 1)}
            events={five}
            colorOf={() => "#336699"}
            onFocusDate={() => {}}
            onEventClick={(e, anchor) => setAt({ ev: e, anchor })}
          />
          {at && (
            <CalendarEventPopover
              event={at.ev}
              anchor={at.anchor}
              calendar={null}
              color="#336699"
              onClose={() => setAt(null)}
            />
          )}
        </>
      );
    }
    render(<WithDetails />);
    const row = open().getByRole("button", { name: rowName(11) });
    row.focus();
    fireEvent.click(row);
    const details = screen.getByRole("dialog", { name: "At 11" });
    fireEvent.mouseDown(details);
    expect(list()).toBeTruthy();
    fireEvent.keyDown(details, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "At 11" })).toBeNull();
    expect(list()).toBeTruthy();
    expect(document.activeElement).toBe(row);
    fireEvent.keyDown(row, { key: "Escape" });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(more(2));
  });

  it("opens the day in Day from its date", () => {
    month(five);
    fireEvent.click(open().getByRole("button", { name: `Open ${TUE} in Day` }));
    expect(onSelectDay).toHaveBeenCalledWith(new Date(2026, 9, 13));
    expect(list()).toBeNull();
  });

  it("is the +N beside the dots at Minimal depth", () => {
    depth = "min";
    month([...five, ev("At 13", "2026-10-13T13:00:00")]);
    expect(more(1).textContent).toBe("+1");
    open(1);
    expect(rows()).toHaveLength(6);
  });

  it("shows what runs over days, mods' line, moves being saved and declined ones", () => {
    month(
      [
        ...five,
        ev("Away", "2026-10-12", { end: "2026-10-15" }),
        ev("3 more from mods: Bins (3)", "2026-10-13", {
          calendar_id: "pm:mods-more",
          inert: true,
        }),
        ev("No", "2026-10-13T20:00:00", { declined: true } as Partial<CalendarEvent>),
      ],
      { originId: null, ghost: null, pendingIds: new Set(["At 12"]), live: false },
    );
    // A lane of bands in a row of 100 px leaves room for two chips.
    const panel = open(5);
    expect(rows()[0].textContent).toBe("Away");
    // The mods' line opens nothing, as on the grid.
    expect(panel.queryByRole("button", { name: "3 more from mods: Bins (3)" })).toBeNull();
    expect(panel.getByText("3 more from mods: Bins (3)")).toBeTruthy();
    expect(panel.getByRole("button", { name: rowName(12) }).className).toContain("dashed");
    expect(panel.getByRole("button", { name: rowName(11) }).className).not.toContain("dashed");
    expect(panel.getByText("No").className).toContain("line-through");
  });

  it("follows the events while open, and closes when the day has nothing left", () => {
    const { rerender } = month(five);
    open();
    rows()[0].querySelector<HTMLElement>("[tabindex]")!.focus();
    // Down to three: the button is gone, the list stays, and focus stays in it.
    rerender(five.slice(1, 4));
    expect(rows()).toHaveLength(3);
    expect(document.activeElement).toBe(list());
    rerender([ev("Elsewhere", "2026-10-20")]);
    expect(list()).toBeNull();
    // Nor does it come back with the events.
    rerender(five);
    expect(list()).toBeNull();
  });

  it("closes when its week is scrolled out of sight or the month is changed", () => {
    const { rerender } = month(five);
    const stream = document.querySelector<HTMLElement>(".overflow-y-auto")!;
    const at = stream.scrollTop;
    open();
    act(() => {
      stream.scrollTop = at + 100;
      fireEvent.scroll(stream);
    });
    expect(list()).toBeTruthy();
    act(() => {
      stream.scrollTop = at + 1000;
      fireEvent.scroll(stream);
    });
    expect(list()).toBeNull();
    act(() => {
      stream.scrollTop = at;
      fireEvent.scroll(stream);
    });
    rerender(five, new Date(2026, 9, 2)); // the same month: nothing to close
    open();
    rerender(five, new Date(2027, 2, 1));
    expect(list()).toBeNull();
  });

  it("is no place to start a new event or a drag", () => {
    month(five, { originId: null, ghost: null, pendingIds: new Set(), live: false });
    expect(more(2).hasAttribute("data-no-create")).toBe(true);
    expect(more(2).closest("[data-event-id]")).toBeNull();
    const row = open().getByRole("button", { name: rowName(8) });
    expect(row.closest("[data-surface]")).toBeNull();
    expect(row.hasAttribute("data-event-id")).toBe(false);
  });

  it("shows one day's list at a time", () => {
    month([...five, ...five.map((e) => ev(`w${e.id}`, e.start.replace("10-13", "10-14")))]);
    open();
    open(2, WED);
    expect(list()).toBeNull();
    expect(list(WED)).toBeTruthy();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });
});

// The table of text's Month: one month's table, the same button and list.
describe("the Terminal Month's +N more", () => {
  const table = (cursor = new Date(2026, 9, 1)) => (
    <TerminalMonthTable
      cursor={cursor}
      events={five}
      colorOf={() => "#336699"}
      now={new Date(2026, 9, 1)}
      onEventClick={onEventClick}
      onSelectDay={onSelectDay}
    />
  );

  it("opens the day's list, and Escape gives focus back", () => {
    render(table());
    expect(more(2).textContent).toBe("+2 more");
    open();
    expect(rows()).toHaveLength(5);
    fireEvent.keyDown(list()!, { key: "Escape" });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(more(2));
  });

  it("is the +N beside the dots at Minimal depth", () => {
    depth = "min";
    render(
      <TerminalMonthTable
        cursor={new Date(2026, 9, 1)}
        events={[...five, ev("At 13", "2026-10-13T13:00:00")]}
        colorOf={() => "#336699"}
      />,
    );
    expect(more(1).textContent).toBe("+1");
    open(1);
    expect(rows()).toHaveLength(6);
  });

  it("closes when the month is changed, not on another day of it", () => {
    const { rerender } = render(table());
    open();
    rerender(table(new Date(2026, 9, 20)));
    expect(list()).toBeTruthy();
    rerender(table(new Date(2026, 10, 1)));
    expect(list()).toBeNull();
  });

  it("opens the day in Day from its date", () => {
    onSelectDay.mockClear();
    render(table());
    fireEvent.click(open().getByRole("button", { name: `Open ${TUE} in Day` }));
    expect(onSelectDay).toHaveBeenCalledWith(new Date(2026, 9, 13));
    expect(list()).toBeNull();
  });
});
