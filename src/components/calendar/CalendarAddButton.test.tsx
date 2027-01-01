// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The add button, view by view: what its main part makes, what its arrow lists, the keys both name,
// and what it says when no calendar can take an event (#884, C10: it stays focusable and says why
// rather than going grey and silent).

import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { CalendarAddButton, type CalendarAddProps } from "./CalendarAddButton";
import { resetKeyboardPrefs, writeCharacterShortcuts } from "../../lib/keyboardPrefs";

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
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

const REASON = "None of your calendars can take new events.";

/** The views, as CalendarView hands them over: a window only on the Runway, a zone only where the
 *  hours have their zone row. */
const VIEW = {
  Week: { agenda: false, zone: true, window: false },
  Month: { agenda: false, zone: false, window: false },
  List: { agenda: true, zone: false, window: false },
  Runway: { agenda: true, zone: false, window: true },
} as const;

function element(view: keyof typeof VIEW, over: Partial<CalendarAddProps> = {}) {
  const { agenda, zone, window } = VIEW[view];
  const on = {
    onCreate: vi.fn(),
    onQuickCreate: vi.fn(),
    onCreateTask: vi.fn(),
    onBringIn: vi.fn(),
    onNewWindow: window ? vi.fn() : undefined,
    onNewZone: zone ? vi.fn() : undefined,
  };
  const props = { google: true, createReason: null, ...on, ...over };
  return { on, ui: <CalendarAddButton agenda={agenda} {...props} /> };
}

function add(view: keyof typeof VIEW, over: Partial<CalendarAddProps> = {}) {
  const { on, ui } = element(view, over);
  return { on, ...render(ui) };
}

const main = () => within(screen.getByRole("group", { name: "Add" })).getAllByRole("button")[0];
const newEvent = () => screen.getByRole("button", { name: "+ New event" });
const arrow = () => screen.queryByRole("button", { name: "More to add" });
const open = () => fireEvent.click(arrow()!);
const rows = () =>
  within(screen.getByRole("group", { name: "More to add" })).getAllByRole<HTMLButtonElement>(
    "button",
  );
const row = (name: string) =>
  within(screen.getByRole("group", { name: "More to add" })).getByRole("button", { name });

const FILE = "Bring in a calendar file…";

describe("CalendarAddButton: what each view offers", () => {
  it.each([
    ["Week", "+ New event", ["New task", "Quick event or task⇧C", FILE, "New time zone…"]],
    ["Month", "+ New event", ["New task", "Quick event or task⇧C", FILE]],
    ["List", "+ New task", ["New eventC", "Quick event or task⇧C", FILE]],
    ["Runway", "+ New task", ["New eventC", "New window", "Quick event or task⇧C", FILE]],
  ] as const)("%s: %s, and the rest behind the arrow", (view, label, menu) => {
    const { on } = add(view);
    expect(main()).toBe(screen.getByRole("button", { name: label }));
    fireEvent.click(main());
    expect(label === "+ New event" ? on.onCreate : on.onCreateTask).toHaveBeenCalledTimes(1);
    open();
    expect(rows().map((r) => r.textContent)).toEqual(menu);
  });

  it("each row does its own thing", () => {
    const { on } = add("Runway");
    open();
    fireEvent.click(row("New event"));
    expect(on.onCreate).toHaveBeenCalledTimes(1);
    open();
    fireEvent.click(row("New window"));
    expect(on.onNewWindow).toHaveBeenCalledTimes(1);
    open();
    fireEvent.click(row("Quick event or task"));
    expect(on.onQuickCreate).toHaveBeenCalledTimes(1);
    open();
    fireEvent.click(row(FILE));
    expect(on.onBringIn).toHaveBeenCalledTimes(1);
    cleanup();
    const week = add("Week").on;
    open();
    fireEvent.click(row("New task"));
    expect(week.onCreateTask).toHaveBeenCalledTimes(1);
    open();
    fireEvent.click(row("New time zone…"));
    expect(week.onNewZone).toHaveBeenCalledTimes(1);
  });

  it("without a Google account it makes tasks, in the same place, and nothing says event", () => {
    for (const view of ["Month", "List"] as const) {
      const { on, container } = add(view, { google: false });
      expect(main()).toBe(screen.getByRole("button", { name: "+ New task" }));
      expect(container.textContent).not.toMatch(/event/i);
      fireEvent.click(main());
      expect(on.onCreateTask).toHaveBeenCalledTimes(1);
      // Nothing else to add there, so no arrow that would open an empty list.
      expect(arrow()).toBeNull();
      cleanup();
    }
    for (const [view, only] of [
      ["Week", "New time zone…"],
      ["Runway", "New window"],
    ] as const) {
      add(view, { google: false });
      expect(main()).toBe(screen.getByRole("button", { name: "+ New task" }));
      open();
      expect(rows().map((r) => r.textContent)).toEqual([only]);
      cleanup();
    }
  });

  it("says how many zones is the limit, on the row that can't add another", () => {
    const limit = "Up to 2 extra time zones.";
    const { on } = add("Week", { zoneReason: limit });
    open();
    expect(row("New time zone…").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(limit)).toBeTruthy();
    fireEvent.click(row("New time zone…"));
    expect(on.onNewZone).not.toHaveBeenCalled();
  });

  it("each part has the help that is about it", () => {
    add("Runway");
    const helpOf = (el: HTMLElement) => el.closest("[data-help]")?.getAttribute("data-help");
    expect(helpOf(main())).toBe("calendar-new-task");
    open();
    expect(helpOf(row("New event"))).toBe("calendar-new-event");
    expect(helpOf(row("New window"))).toBe("calendar-runway");
    cleanup();
    add("Week");
    expect(helpOf(main())).toBe("calendar-new-event");
    open();
    expect(helpOf(row("New task"))).toBe("calendar-new-task");
    expect(helpOf(row("New time zone…"))).toBe("calendar-zones");
  });
});

describe("CalendarAddButton: the keys", () => {
  it("names c on + New event, and on New event's row where that's behind the arrow", () => {
    add("Week");
    expect(newEvent().getAttribute("aria-keyshortcuts")).toBe("c");
    cleanup();
    add("Runway");
    // `c` still makes an event there, so + New task doesn't claim it.
    expect(main().hasAttribute("aria-keyshortcuts")).toBe(false);
    open();
    expect(row("New event").getAttribute("aria-keyshortcuts")).toBe("c");
    expect(row("Quick event or task").getAttribute("aria-keyshortcuts")).toBe("Shift+C");
  });

  it("names none of them while single-key shortcuts are off, and follows the switch", () => {
    writeCharacterShortcuts(false);
    add("Runway");
    open();
    expect(rows().map((r) => r.textContent)).toEqual([
      "New event",
      "New window",
      "Quick event or task",
      FILE,
    ]);
    expect(rows().some((r) => r.hasAttribute("aria-keyshortcuts"))).toBe(false);
    act(() => resetKeyboardPrefs());
    expect(row("New event").getAttribute("aria-keyshortcuts")).toBe("c");
  });
});

describe("CalendarAddButton: what + New task's tooltip promises", () => {
  // The tooltip shows on keyboard focus only, and jsdom's idea of :focus-visible is its own.
  const realMatches = Element.prototype.matches;
  function tipOf(el: Element) {
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (
      this: Element,
      sel: string,
    ) {
      return sel === ":focus-visible" ? true : realMatches.call(this, sel);
    });
    vi.useFakeTimers();
    try {
      fireEvent.focus(el);
      act(() => void vi.advanceTimersByTime(200));
      return screen.getByRole("tooltip").textContent;
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  }

  it("says c makes an event only while a calendar can take one", () => {
    add("Runway");
    expect(tipOf(main())).toBe("New task · c makes an event");
    cleanup();
    // `c` does nothing then (nothing can take the event), so the tip doesn't promise it.
    add("Runway", { createReason: REASON });
    expect(tipOf(main())).toBe("New task");
    cleanup();
    add("Runway", { google: false });
    expect(tipOf(main())).toBe("New task");
  });
});

describe("CalendarAddButton: no calendar can take an event", () => {
  it("+ New event stays, focusable, with its reason", () => {
    const { on } = add("Month", { createReason: REASON });
    // Marked, not disabled, so a keyboard reaches the reason.
    expect((newEvent() as HTMLButtonElement).disabled).toBe(false);
    expect(newEvent().getAttribute("aria-disabled")).toBe("true");
    const described = document.getElementById(newEvent().getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe(REASON);
    expect(screen.getByRole("status").textContent).toBe("");
    // A click says why, and starts nothing.
    fireEvent.click(newEvent());
    expect(on.onCreate).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe(REASON);
  });

  it("New task still works beside it, and Quick event or task says why it can't", () => {
    const { on } = add("Month", { createReason: REASON });
    open();
    expect(row("Quick event or task").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(row("Quick event or task"));
    expect(on.onQuickCreate).not.toHaveBeenCalled();
    fireEvent.click(row("New task"));
    expect(on.onCreateTask).toHaveBeenCalledTimes(1);
  });

  it("in the Agenda + New task is untouched, and New event's row says why", () => {
    const { on } = add("Runway", { createReason: REASON });
    expect(main().hasAttribute("aria-disabled")).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
    open();
    const event = row("New event");
    expect(event.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(event.getAttribute("aria-describedby")!)?.textContent).toBe(
      REASON,
    );
    fireEvent.click(event);
    expect(on.onCreate).not.toHaveBeenCalled();
    fireEvent.click(row("New window"));
    expect(on.onNewWindow).toHaveBeenCalledTimes(1);
  });

  it("+ New event starts one when a calendar can take it", () => {
    const { on } = add("Month");
    expect(newEvent().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(newEvent());
    expect(on.onCreate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says why for six seconds; another click starts over and says it anew", () => {
    vi.useFakeTimers();
    try {
      add("Month", { createReason: REASON });
      const status = () => screen.getByRole("status");
      const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
      fireEvent.click(newEvent());
      const first = status().firstElementChild;
      expect(status().textContent).toBe(REASON);
      pass(4000);
      fireEvent.click(newEvent());
      // New text for a screen reader to say, not the same text left in place.
      expect(status().firstElementChild).not.toBeNull();
      expect(status().firstElementChild).not.toBe(first);
      // Six seconds from the second click, not the first.
      pass(4000);
      expect(status().textContent).toBe(REASON);
      pass(2000);
      expect(status().textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets a reason said once a calendar can take an event, so the next waits for a click", () => {
    const { rerender } = add("Month", { createReason: REASON });
    fireEvent.click(newEvent());
    expect(screen.getByRole("status").textContent).toBe(REASON);
    rerender(element("Month").ui);
    rerender(element("Month", { createReason: REASON }).ui);
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

it("hands quick create the main part in every view, to open under and give focus back to", () => {
  for (const view of ["Week", "Month", "List", "Runway"] as const) {
    const button = createRef<HTMLButtonElement>();
    add(view, { createRef: button });
    expect(button.current).toBe(main());
    cleanup();
  }
});
