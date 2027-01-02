// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The Calendar's top bar: the same things in the same order in every view, Refresh last and in a cell
// of its own, and the keys each button names. What Options lists is CalendarOptions.test's, and what
// the add button offers is CalendarAddButton.test's.

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ system: "daybook" }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: env.system, depth: "standard" }),
}));

import { CalendarHeader } from "./CalendarHeader";
import type { AgendaMode, CalendarViewMode } from "../../lib/calendarPrefs";
import { refreshDescription, refreshTip } from "../../lib/calendarRefresh";
import { formatClock } from "../../lib/format";
import { resetKeyboardPrefs, writeCharacterShortcuts } from "../../lib/keyboardPrefs";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  env.system = "daybook";
});

// The tooltip shows on KEYBOARD focus only (`:focus-visible`: a click's focus doesn't count), and
// jsdom's idea of that is its own, so a test that Tabs onto a control says so.
function tabbing() {
  const real = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
    return sel === ":focus-visible" ? true : real.call(this, sel);
  });
}

const REASON = "None of your calendars can take new events.";

interface Over {
  /** A Google account is connected: on unless a test says otherwise. */
  google?: boolean;
  createReason?: string | null;
  view?: CalendarViewMode;
  agendaMode?: AgendaMode;
  textTable?: boolean;
  dayCount?: number;
  onPopOut?: () => void;
  roster?: ReactNode;
  onRefresh?: () => void;
  syncing?: boolean;
  lastSync?: string | null;
}

function header(over: Over = {}) {
  return render(element(over));
}

function element({
  google = true,
  createReason = null,
  view = "week",
  agendaMode = "list",
  textTable = false,
  dayCount = 3,
  ...rest
}: Over = {}) {
  return (
    <CalendarHeader
      view={view}
      availableViews={["year", "month", "week", "day", "agenda"]}
      onViewChange={vi.fn()}
      label="October 2026"
      cursor={new Date(2026, 9, 12)}
      onPickDate={vi.fn()}
      onPrev={vi.fn()}
      onNext={vi.fn()}
      onToday={vi.fn()}
      onRefresh={vi.fn()}
      syncing={false}
      lastSync={null}
      options={{
        range: "day",
        onRangeChange: vi.fn(),
        dayCount,
        onDayCountChange: vi.fn(),
        customBounds: {},
        onBoundsChange: vi.fn(),
        coords: null,
        textTable,
        onTextTableChange: vi.fn(),
        agendaMode,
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
      }}
      add={{
        google,
        createReason,
        onCreate: vi.fn(),
        onQuickCreate: vi.fn(),
        onBringIn: vi.fn(),
        onCreateTask: vi.fn(),
        onNewWindow: view === "agenda" && agendaMode === "runway" ? vi.fn() : undefined,
        onNewZone: view === "week" || view === "day" ? vi.fn() : undefined,
      }}
      {...rest}
    />
  );
}

const VIEWS: [CalendarViewMode, AgendaMode][] = [
  ["year", "list"],
  ["month", "list"],
  ["week", "list"],
  ["day", "list"],
  ["agenda", "list"],
  ["agenda", "runway"],
];

/** A button's name: its label, or its words without the ones drawn only for the eye. */
function nameOf(button: HTMLElement): string {
  const words = button.cloneNode(true) as HTMLElement;
  for (const el of words.querySelectorAll('[aria-hidden="true"]')) el.remove();
  return button.getAttribute("aria-label") ?? words.textContent ?? "";
}

/** Every button's name, in the order Tab meets them; the view switcher's five as one word. */
function bar(): string[] {
  const switcher = screen.getByRole("group", { name: "Calendar view" });
  const names = screen
    .getAllByRole("button")
    .map((b) => (switcher.contains(b) ? "(views)" : nameOf(b)));
  return names.filter((name, i) => name !== "(views)" || names[i - 1] !== "(views)");
}

// Bobby: "text and function differs but design the same across the whole calendar tab".
describe("CalendarHeader: one bar in every view", () => {
  it("has the same controls in the same order, Refresh last, whatever the view", () => {
    for (const [view, agendaMode] of VIEWS) {
      header({ view, agendaMode, onPopOut: vi.fn() });
      const add = view === "agenda" ? "+ New task" : "+ New event";
      const right = ["(views)", "Options", add, "More to add", "Pop out", "Refresh"];
      // The Runway always starts today, so it has nothing to page: everything after that is the same.
      const left =
        agendaMode === "runway" ? [] : ["Previous", "Today", "Next", expect.stringMatching(/2026/)];
      expect(bar(), `${view}, ${agendaMode}`).toEqual([...left, ...right]);
      cleanup();
    }
  });

  it("the pop-out has its Calendars button where the main window has Pop out", () => {
    const roster = (
      <button type="button" aria-label="Calendars 2/3">
        Calendars 2/3
      </button>
    );
    for (const [view, agendaMode] of VIEWS) {
      header({ view, agendaMode, roster });
      expect(bar().slice(-3)).toEqual(["More to add", "Calendars 2/3", "Refresh"]);
      cleanup();
    }
  });

  it("the controls that change the view sit in Options, not on the bar", () => {
    for (const [view, agendaMode] of VIEWS) {
      header({ view, agendaMode });
      for (const name of ["Agenda layout", "Which events", "Time-grid hours"])
        expect(screen.queryByRole("group", { name })).toBeNull();
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      cleanup();
    }
  });

  it("the add button is the bar's one primary; the rest stay quiet", () => {
    header({ view: "month", onPopOut: vi.fn() });
    const primary = screen
      .getAllByRole("button")
      .filter((b) => b.getAttribute("data-variant") === "primary");
    expect(primary).toEqual([screen.getByRole("button", { name: "+ New event" })]);
    expect(screen.getByRole("button", { name: "Options" }).getAttribute("data-variant")).toBe(
      "secondary",
    );
  });

  // Show as is a row in every view, so the way back from the text table is never out of reach.
  it("the text table keeps Options in every view, the Week included", () => {
    for (const [view, agendaMode] of VIEWS) {
      header({ view, agendaMode, textTable: true });
      expect(screen.getByRole("button", { name: /Options/ })).toBeTruthy();
      cleanup();
    }
  });
});

// The Runway always runs from today, so it has no paging or date label to show.
describe("CalendarHeader: the Runway's left side", () => {
  it("hides the paging and the date label, and says it runs from today", () => {
    header({ view: "agenda", agendaMode: "runway" });
    expect(screen.queryByRole("button", { name: "Previous" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Today" })).toBeNull();
    expect(screen.queryByText("October 2026")).toBeNull();
    expect(screen.getByText("From today")).toBeTruthy();
  });

  it("the List keeps them", () => {
    header({ view: "agenda", agendaMode: "list" });
    expect(screen.getByRole("button", { name: "Previous" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Today" })).toBeTruthy();
    expect(screen.queryByText("From today")).toBeNull();
  });
});

describe("CalendarHeader: Pop out and Calendars", () => {
  it("offers Pop out where it's given, and not in the pop-out itself", () => {
    const onPopOut = vi.fn();
    const { unmount } = header({ onPopOut });
    fireEvent.click(screen.getByRole("button", { name: "Pop out" }));
    expect(onPopOut).toHaveBeenCalledOnce();
    unmount();
    header();
    expect(screen.queryByRole("button", { name: "Pop out" })).toBeNull();
  });

  it("Pop out is an icon named Pop out, just before Refresh", () => {
    header({ onPopOut: vi.fn() });
    const popOut = screen.getByRole("button", { name: "Pop out" });
    // An icon: no words on it, and the drawing is hidden from assistive technology.
    expect(popOut.textContent).toBe("");
    expect(popOut.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(popOut.getAttribute("data-help")).toBe("calendar-popout");
    expect(popOut.nextElementSibling).toBeNull();
    const buttons = screen.getAllByRole("button");
    expect(buttons[buttons.indexOf(popOut) + 1]).toBe(
      screen.getByRole("button", { name: "Refresh" }),
    );
  });
});

// Refresh is an icon in the header's corner (Bobby: "i instinctively click top right for refresh"),
// with a constant name and the last sync as a description and a tooltip.
describe("CalendarHeader: Refresh", () => {
  const refresh = () => screen.getByRole("button", { name: "Refresh" });
  const SYNCED = new Date().toISOString();

  it("is the header's last control, named Refresh, and described by the last sync", () => {
    header({ onPopOut: vi.fn(), lastSync: SYNCED });
    const buttons = screen.getAllByRole("button");
    expect(buttons[buttons.length - 1]).toBe(refresh());
    // Icon only, at every Depth: no words on it, and no native title beside the JS tooltip.
    expect(refresh().textContent).toBe("");
    expect(refresh().getAttribute("title")).toBeNull();
    const described = document.getElementById(refresh().getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe(refreshDescription(SYNCED, false));
    expect(described?.textContent).toMatch(/^Last synced /);
  });

  it("sits in a cell of its own, first row, apart from the controls that wrap", () => {
    // jsdom has no layout, so this pins the structure that keeps the corner: Refresh's cell is
    // pinned to row 1 and shares no wrapping container with the view switcher, Options, the add
    // button, Pop out or Calendars.
    header({
      onPopOut: vi.fn(),
      roster: <button type="button">Calendars 1/2</button>,
    });
    const cell = refresh().closest("span")?.parentElement as HTMLElement;
    expect(cell.className).toContain("row-start-1");
    expect(within(cell).getAllByRole("button")).toEqual([refresh()]);
    const controls = screen.getByRole("group", { name: "Calendar view" })
      .parentElement as HTMLElement;
    expect(controls.contains(refresh())).toBe(false);
    expect(controls.className).toContain("flex-wrap");
  });

  it("keeps its name when it has never synced, and says so as the description", () => {
    header({ lastSync: null });
    const described = document.getElementById(refresh().getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe("Never synced");
  });

  it("calls onRefresh when pressed", () => {
    const onRefresh = vi.fn();
    header({ onRefresh });
    fireEvent.click(refresh());
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("while syncing is aria-busy and aria-disabled, stays focused, and ignores clicks", () => {
    const onRefresh = vi.fn();
    header({ onRefresh, syncing: true });
    const button = refresh();
    button.focus();
    // Marked, not disabled: a focused button that turns disabled would drop keyboard focus.
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(onRefresh).not.toHaveBeenCalled();
    // The icon turns, but not under reduced motion; the description still says why.
    expect(button.querySelector("svg")?.getAttribute("class")).toContain(
      "motion-reduce:animate-none",
    );
    expect(button.querySelector("svg")?.getAttribute("class")).toContain("animate-spin");
    const described = document.getElementById(button.getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe("Refreshing…");
  });

  it("is neither busy nor disabled while idle", () => {
    header({ syncing: false });
    expect(refresh().getAttribute("aria-busy")).toBeNull();
    expect(refresh().getAttribute("aria-disabled")).toBeNull();
    expect(refresh().querySelector("svg")?.getAttribute("class")).not.toContain("animate-spin");
  });

  // The JS tooltip, which a keyboard user gets on focus as a mouse user does on hover.
  it("shows 'Refresh · last synced …' on focus and 'Refreshing…' while syncing", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = header({ lastSync: SYNCED });
      tabbing();
      fireEvent.focus(refresh());
      act(() => void vi.advanceTimersByTime(200));
      expect(screen.getByRole("tooltip").textContent).toBe(refreshTip(SYNCED, false));
      expect(screen.getByRole("tooltip").textContent).toBe(
        `Refresh · last synced ${formatClock(new Date(SYNCED))}`,
      );
      rerender(element({ lastSync: SYNCED, syncing: true }));
      expect(screen.getByRole("tooltip").textContent).toBe("Refreshing…");
    } finally {
      vi.useRealTimers();
    }
  });
});

// The keys that page the calendar are findable: ‹ › and Today say them in the tooltip (the repo's
// "label · key" form, which shows on focus too) and in aria-keyshortcuts, while their names stay
// "Previous", "Next" and "Today".
describe("CalendarHeader: the keys", () => {
  const prev = () => screen.getByRole("button", { name: "Previous" });
  const next = () => screen.getByRole("button", { name: "Next" });
  const today = () => screen.getByRole("button", { name: "Today" });

  it("names the arrows on ‹ › and t on Today", () => {
    header({ view: "agenda" });
    expect(prev().getAttribute("aria-keyshortcuts")).toBe("ArrowLeft");
    expect(next().getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
    expect(today().getAttribute("aria-keyshortcuts")).toBe("t");
  });

  it("adds ↑ and ↓ in Month and Year only", () => {
    for (const view of ["month", "year"] as const) {
      header({ view });
      expect(prev().getAttribute("aria-keyshortcuts")).toBe("ArrowLeft ArrowUp");
      expect(next().getAttribute("aria-keyshortcuts")).toBe("ArrowRight ArrowDown");
      cleanup();
    }
    header({ view: "agenda" });
    expect(prev().getAttribute("aria-keyshortcuts")).toBe("ArrowLeft");
    expect(next().getAttribute("aria-keyshortcuts")).toBe("ArrowRight");
  });

  // There ← and → go as far as Options says and the buttons all that's on screen, so no key is named.
  it("names no key on ‹ › in Day and Week, whose arrows go their own distance", () => {
    for (const view of ["week", "day"] as const) {
      header({ view });
      expect(prev().hasAttribute("aria-keyshortcuts")).toBe(false);
      expect(next().hasAttribute("aria-keyshortcuts")).toBe(false);
      cleanup();
    }
  });

  it("keeps the buttons' names, whatever the tooltip says", () => {
    header({ view: "month" });
    expect(prev().getAttribute("aria-label")).toBe("Previous");
    expect(next().getAttribute("aria-label")).toBe("Next");
    expect(today().textContent).toBe("Today");
  });

  // The tooltip is the JS one, which a keyboard user gets on focus as a mouse user does on hover.
  it("shows the keys in the tooltip on focus", () => {
    vi.useFakeTimers();
    try {
      header({ view: "month" });
      tabbing();
      const shown = (button: HTMLElement) => {
        fireEvent.focus(button);
        act(() => void vi.advanceTimersByTime(200));
        const text = screen.getByRole("tooltip").textContent;
        fireEvent.blur(button);
        return text;
      };
      expect(shown(prev())).toBe("Previous · ← or ↑");
      expect(shown(next())).toBe("Next · → or ↓");
      expect(shown(today())).toBe("Jump to today · t");
      cleanup();
      header({ view: "week" });
      expect(shown(prev())).toBe("Back 7 days");
      expect(shown(next())).toBe("Forward 7 days");
      cleanup();
      header({ view: "day", dayCount: 1 });
      expect(shown(prev())).toBe("Back a day");
    } finally {
      vi.useRealTimers();
    }
  });
});

// WCAG 2.2 SC 2.1.4: while Settings → Accessibility → Keyboard has single-key shortcuts off, nothing
// advertises the letters (tooltip or aria-keyshortcuts), the arrows stay, and a flip is followed
// while the header is mounted, as it is when made from Settings or the other window.
describe("CalendarHeader: the keys with single-key shortcuts off", () => {
  const prev = () => screen.getByRole("button", { name: "Previous" });
  const next = () => screen.getByRole("button", { name: "Next" });
  const today = () => screen.getByRole("button", { name: "Today" });
  const newEvent = () => screen.getByRole("button", { name: "+ New event" });

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  function tip(button: HTMLElement): string | null {
    fireEvent.focus(button);
    act(() => void vi.advanceTimersByTime(200));
    const text = screen.queryByRole("tooltip")?.textContent ?? null;
    fireEvent.blur(button);
    return text;
  }

  it("names only the arrows on ‹ ›, and nothing on Today and + New event", () => {
    writeCharacterShortcuts(false);
    header({ view: "month", createReason: null });
    expect(prev().getAttribute("aria-keyshortcuts")).toBe("ArrowLeft ArrowUp");
    expect(next().getAttribute("aria-keyshortcuts")).toBe("ArrowRight ArrowDown");
    expect(today().hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(newEvent().hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("says no letters in the tooltips", () => {
    vi.useFakeTimers();
    try {
      writeCharacterShortcuts(false);
      header({ view: "month", createReason: null });
      tabbing();
      expect(tip(prev())).toBe("Previous · ← or ↑");
      expect(tip(next())).toBe("Next · → or ↓");
      expect(tip(today())).toBe("Jump to today");
      expect(tip(newEvent())).toBe("New event");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the letters again when the switch is on", () => {
    vi.useFakeTimers();
    try {
      header({ view: "month", createReason: null });
      tabbing();
      expect(tip(prev())).toBe("Previous · ← or ↑");
      expect(tip(today())).toBe("Jump to today · t");
      expect(tip(newEvent())).toBe("New event · c, or Shift+C for a quick event or task");
      expect(newEvent().getAttribute("aria-keyshortcuts")).toBe("c");
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows a flip while mounted, both ways", () => {
    header({ view: "month", createReason: null });
    expect(today().getAttribute("aria-keyshortcuts")).toBe("t");
    expect(next().getAttribute("aria-keyshortcuts")).toBe("ArrowRight ArrowDown");
    act(() => writeCharacterShortcuts(false));
    expect(today().hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(newEvent().hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(next().getAttribute("aria-keyshortcuts")).toBe("ArrowRight ArrowDown");
    act(() => resetKeyboardPrefs());
    expect(today().getAttribute("aria-keyshortcuts")).toBe("t");
    expect(newEvent().getAttribute("aria-keyshortcuts")).toBe("c");
    expect(next().getAttribute("aria-keyshortcuts")).toBe("ArrowRight ArrowDown");
  });

  it("follows the other window's change, which arrives as a storage event", () => {
    header({ view: "week", createReason: null });
    localStorage.setItem("pm:a11y:characterShortcuts", "false");
    act(
      () =>
        void window.dispatchEvent(
          new StorageEvent("storage", { key: "pm:a11y:characterShortcuts" }),
        ),
    );
    expect(today().hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("keeps the reason when no event can be made, whatever the switch says", () => {
    vi.useFakeTimers();
    try {
      writeCharacterShortcuts(false);
      header({ view: "week", createReason: REASON });
      tabbing();
      expect(tip(newEvent())).toBe(REASON);
    } finally {
      vi.useRealTimers();
    }
  });
});
