// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Options ▾: the rows each view gets, what each one changes, that the panel stays open while they're
// changed, and that anything left out of the calendar is said on the button (a count, a dot, and the
// words in its name and its tooltip). That a row moves the real preference is CalendarView.test's.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ system: "daybook" }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: env.system, depth: "standard" }),
}));

import { readSwipeDays, writeSwipeDays } from "../../lib/calendarPrefs";
import { CalendarOptions, type CalendarOptionsProps } from "./CalendarOptions";

// jsdom ships no ResizeObserver; the popover builds one to keep its panel placed.
beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
beforeEach(() => {
  env.system = "daybook";
});
afterEach(cleanup);

function element(over: Partial<CalendarOptionsProps> = {}) {
  const props: CalendarOptionsProps = {
    view: "agenda",
    range: "day",
    onRangeChange: vi.fn(),
    dayCount: 3,
    onDayCountChange: vi.fn(),
    customBounds: {},
    onBoundsChange: vi.fn(),
    coords: null,
    cursor: new Date(2026, 9, 12),
    textTable: false,
    onTextTableChange: vi.fn(),
    agendaMode: "runway",
    onAgendaModeChange: vi.fn(),
    showEvents: true,
    onToggleEvents: vi.fn(),
    hideDone: false,
    hiddenCount: 0,
    onToggleHideDone: vi.fn(),
    eventKinds: "all",
    onEventKindsChange: vi.fn(),
    showMoods: null,
    onToggleMoods: vi.fn(),
    ...over,
  };
  return <CalendarOptions {...props} />;
}
const options = (over: Partial<CalendarOptionsProps> = {}) => render(element(over));

const trigger = () => screen.getByRole("button", { name: /Options/ });
const open = () => fireEvent.click(trigger());
const panel = () => screen.getByRole("group", { name: "Options" });
const group = (name: string) => within(panel()).queryByRole("group", { name });
const tick = (name: string) => within(panel()).queryByRole<HTMLInputElement>("checkbox", { name });

/** How far ← → and a side scroll go. */
const STEP = "← → and side scroll move";

/** The rows on the panel, by what each is called. */
function rows(): string[] {
  const at = panel();
  const found: [string, Element | null][] = [
    ["Days shown", within(at).queryByRole("combobox", { name: "Days shown" })],
    [STEP, within(at).queryByRole("combobox", { name: STEP })],
    ["Hours", group("Time-grid hours")],
    ["Layout", group("Agenda layout")],
    ["Event kinds", group("Which events")],
    ["Show events", tick("Show events")],
    ["Show done", within(at).queryByRole("checkbox", { name: /^Show done/ })],
  ];
  return found.filter(([, el]) => el !== null).map(([name]) => name);
}

describe("CalendarOptions: the rows of each view", () => {
  it.each([
    ["Day", { view: "day" }, ["Days shown", STEP, "Hours"]],
    ["Week", { view: "week" }, [STEP, "Hours"]],
    ["Month", { view: "month" }, ["Event kinds"]],
    ["Year", { view: "year" }, ["Event kinds"]],
    ["the Runway", { agendaMode: "runway" }, ["Layout", "Event kinds", "Show events", "Show done"]],
    ["the List", { agendaMode: "list" }, ["Layout", "Event kinds", "Show done"]],
  ] as const)("%s", (_, over, expected) => {
    options(over);
    open();
    expect(rows()).toEqual(expected);
  });

  it("a text grid has no hours to scale: Day keeps its width, and both how far the arrows go", () => {
    options({ view: "day", textTable: true });
    open();
    expect(rows()).toEqual(["Days shown", STEP]);
    cleanup();
    options({ view: "week", textTable: true });
    open();
    expect(rows()).toEqual([STEP]);
    expect(group("Show the calendar as")).toBeTruthy();
    cleanup();
    options({ agendaMode: "runway", textTable: true });
    open();
    expect(rows()).toEqual(["Layout", "Event kinds", "Show events", "Show done"]);
  });
});

describe("CalendarOptions: the colour of a day's mood", () => {
  const NAME = "Colour days by mood";

  it("is offered in Month and Year, once PM has moods", () => {
    for (const view of ["month", "year"] as const) {
      options({ view, showMoods: null });
      open();
      expect(tick(NAME)).toBeNull();
      cleanup();
      options({ view, showMoods: false });
      open();
      expect(tick(NAME)!.checked).toBe(false);
      cleanup();
    }
    for (const view of ["day", "week", "agenda"] as const) {
      options({ view, showMoods: true });
      open();
      expect(tick(NAME)).toBeNull();
      cleanup();
    }
  });

  it("hides nothing, so the button has no mark for it", () => {
    const onToggleMoods = vi.fn();
    options({ view: "month", showMoods: true, onToggleMoods });
    expect(trigger().getAttribute("aria-label")).toBeNull();
    open();
    fireEvent.click(tick(NAME)!);
    expect(onToggleMoods).toHaveBeenCalledOnce();
  });
});

describe("CalendarOptions: what the rows change", () => {
  // The same setting as Settings → General's, which the calendar reads at each step.
  it("sets how far ← → and a side scroll go, and shows what Settings set since", () => {
    localStorage.clear();
    options({ view: "week" });
    const step = () => within(panel()).getByRole<HTMLSelectElement>("combobox", { name: STEP });
    open();
    expect(step().value).toBe("1");
    fireEvent.change(step(), { target: { value: "3" } });
    expect(step().value).toBe("3");
    expect(readSwipeDays()).toBe(3);
    fireEvent.click(trigger());
    writeSwipeDays("view");
    open();
    expect(step().selectedOptions[0].textContent).toBe("All the days on screen");
    localStorage.clear();
  });

  it("stays open while they're changed, and closes on Escape with focus back on the button", () => {
    const onAgendaModeChange = vi.fn();
    const onEventKindsChange = vi.fn();
    const onToggleHideDone = vi.fn();
    options({ onAgendaModeChange, onEventKindsChange, onToggleHideDone });
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    open();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(group("Agenda layout")!).getByRole("button", { name: "List" }));
    expect(onAgendaModeChange).toHaveBeenCalledWith("list");
    fireEvent.click(within(group("Which events")!).getByRole("button", { name: "All-day" }));
    expect(onEventKindsChange).toHaveBeenCalledWith("all-day");
    fireEvent.click(tick("Show done")!);
    expect(onToggleHideDone).toHaveBeenCalledTimes(1);
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Options" })).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it("Show events and Show done are ticks whose names never change", () => {
    const onToggleEvents = vi.fn();
    const view = options({ onToggleEvents });
    open();
    expect(tick("Show events")!.checked).toBe(true);
    expect(tick("Show done")!.checked).toBe(true);
    fireEvent.click(tick("Show events")!);
    expect(onToggleEvents).toHaveBeenCalledTimes(1);
    view.rerender(element({ showEvents: false, hideDone: true }));
    expect(tick("Show events")!.checked).toBe(false);
    expect(tick("Show done")!.checked).toBe(false);
  });

  it("with the Runway's events off, Event kinds stays where it is, greyed", () => {
    const onEventKindsChange = vi.fn();
    options({ showEvents: false, onEventKindsChange });
    open();
    expect(rows()).toEqual(["Layout", "Event kinds", "Show events", "Show done"]);
    // Named apart from the tick above it, which hides the Runway's events rather than thinning them.
    expect(within(panel()).getByText("Event kinds")).toBeTruthy();
    const allDay = within(group("Which events")!).getByRole<HTMLButtonElement>("button", {
      name: "All-day",
    });
    expect(allDay.disabled).toBe(true);
    cleanup();
    // The List has its events whatever the Runway's switch says.
    options({ agendaMode: "list", showEvents: false });
    open();
    expect(
      within(group("Which events")!).getByRole<HTMLButtonElement>("button", { name: "All-day" })
        .disabled,
    ).toBe(false);
  });

  it("Day's width and the hours say what was picked", () => {
    const onDayCountChange = vi.fn();
    const onRangeChange = vi.fn();
    options({ view: "day", onDayCountChange, onRangeChange });
    open();
    const days = within(panel()).getByRole("combobox", { name: "Days shown" });
    expect(within(days).getAllByRole("option")).toHaveLength(6);
    fireEvent.change(days, { target: { value: "5" } });
    expect(onDayCountChange).toHaveBeenCalledWith(5);
    fireEvent.click(within(group("Time-grid hours")!).getByRole("button", { name: "Work" }));
    expect(onRangeChange).toHaveBeenCalledWith("work");
  });

  it("Set the hours… folds a range's start and end under it; 24h has none to set", () => {
    const onBoundsChange = vi.fn();
    const view = options({ view: "week", range: "work", onBoundsChange });
    open();
    const set = within(panel()).getByRole("button", { name: /Set the hours/ });
    expect(set.getAttribute("aria-expanded")).toBe("false");
    expect(group("work hours")).toBeNull();
    fireEvent.click(set);
    expect(set.getAttribute("aria-expanded")).toBe("true");
    expect(group("work hours")).not.toBeNull();
    view.rerender(element({ view: "week", range: "full", onBoundsChange }));
    expect(within(panel()).queryByRole("button", { name: /Set the hours/ })).toBeNull();
  });
});

// Hiding your own data must not look like having none.
describe("CalendarOptions: what is left out is said on the button", () => {
  const dot = () => trigger().querySelector("[data-options-dot]");

  it("says nothing while everything shows", () => {
    options();
    expect(trigger().textContent).toBe("Options");
    expect(screen.getByRole("button", { name: "Options" })).toBe(trigger());
    expect(dot()).toBeNull();
  });

  it("counts the done items hidden, in a badge, the name and the panel", () => {
    options({ hideDone: true, hiddenCount: 4 });
    expect(trigger().textContent).toBe("Options4");
    expect(screen.getByRole("button", { name: "Options, 4 done items hidden" })).toBe(trigger());
    expect(dot()).toBeNull();
    open();
    expect(within(panel()).getByText("4 hidden")).toBeTruthy();
  });

  it("is a dot when something is left out and there's no number to give", () => {
    for (const [over, words] of [
      [{ hideDone: true }, "Show done is off"],
      [{ showEvents: false }, "events hidden"],
      [{ eventKinds: "all-day" }, "only all-day events shown"],
      [{ view: "month", eventKinds: "all-day" }, "only all-day events shown"],
    ] as const) {
      options(over);
      expect(dot()).not.toBeNull();
      expect(screen.getByRole("button", { name: `Options, ${words}` })).toBe(trigger());
      expect(trigger().textContent).toBe("Options");
      cleanup();
    }
  });

  it("speaks only of what this view leaves out", () => {
    // Every switch on, each in a view it doesn't act on.
    const all = {
      hideDone: true,
      hiddenCount: 3,
      showEvents: false,
      eventKinds: "all-day",
    } as const;
    options({ view: "week", ...all });
    expect(screen.getByRole("button", { name: "Options" })).toBe(trigger());
    cleanup();
    options({ view: "month", ...all });
    expect(screen.getByRole("button", { name: "Options, only all-day events shown" })).toBeTruthy();
    cleanup();
    // The Runway's events are off altogether, so which kind would show is beside the point.
    options(all);
    expect(
      screen.getByRole("button", { name: "Options, 3 done items hidden, events hidden" }),
    ).toBeTruthy();
    // The number is the done items; the events left out get a dot beside it.
    expect(trigger().textContent).toBe("Options3");
    expect(dot()).not.toBeNull();
    cleanup();
    options({ agendaMode: "list", ...all });
    expect(
      screen.getByRole("button", {
        name: "Options, 3 done items hidden, only all-day events shown",
      }),
    ).toBeTruthy();
  });
});
