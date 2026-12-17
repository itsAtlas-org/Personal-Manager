// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The split button: a main part that does the usual thing, an arrow that lists the others, the
// keyboard between them, and the one pair of brackets Terminal draws round both.

import { createRef } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ system: "slate" }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: env.system, depth: "standard" }),
}));

import { Button } from "./Button";
import { SplitButton, type SplitButtonProps } from "./SplitButton";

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
  env.system = "slate";
});
afterEach(cleanup);

function mount(over: Partial<SplitButtonProps> = {}) {
  const onMain = vi.fn();
  const onTask = vi.fn();
  const onZone = vi.fn();
  const mainRef = createRef<HTMLButtonElement>();
  render(
    <>
      <SplitButton
        label="Add"
        menuLabel="More to add"
        main={{ label: "+ New event", tip: "New event · c", shortcuts: "c", onClick: onMain }}
        mainRef={mainRef}
        rows={[
          { id: "task", label: "New task", onSelect: onTask },
          { id: "quick", label: "Quick", onSelect: vi.fn(), hint: "⇧C", shortcuts: "Shift+C" },
          { id: "zone", label: "New time zone…", onSelect: onZone, separated: true },
        ]}
        {...over}
      />
      <button type="button">After</button>
    </>,
  );
  return { onMain, onTask, onZone, mainRef };
}

const main = () => screen.getByRole("button", { name: "+ New event" });
const arrow = () => screen.getByRole("button", { name: "More to add" });
const list = () => screen.queryByRole("group", { name: "More to add" });
const row = (name: string) => within(list()!).getByRole("button", { name });
/** A press of the pointer, which says how many clicks it was; the keyboard's says none. */
const click = (el: HTMLElement) => {
  fireEvent.mouseDown(el);
  fireEvent.click(el, { detail: 1 });
};

describe("SplitButton", () => {
  it("is one named group of two buttons, and never the start of a drag on the grid", () => {
    const { mainRef } = mount();
    const group = screen.getByRole("group", { name: "Add" });
    expect(within(group).getAllByRole("button")).toEqual([main(), arrow()]);
    expect(group.hasAttribute("data-no-create")).toBe(true);
    expect(mainRef.current).toBe(main());
    expect(main().getAttribute("data-variant")).toBe("primary");
    expect(main().getAttribute("aria-keyshortcuts")).toBe("c");
    // No aria-haspopup: "true" announces a menu, and the list is a group of buttons.
    expect(arrow().hasAttribute("aria-haspopup")).toBe(false);
    expect(arrow().getAttribute("aria-expanded")).toBe("false");
  });

  it("the main part does its own thing, and opens nothing", () => {
    const { onMain } = mount();
    click(main());
    expect(onMain).toHaveBeenCalledTimes(1);
    expect(list()).toBeNull();
  });

  it("the arrow opens the list and closes it again", () => {
    mount();
    click(arrow());
    expect(arrow().getAttribute("aria-expanded")).toBe("true");
    expect(
      within(list()!)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["New task", "Quick⇧C", "New time zone…"]);
    click(arrow());
    expect(list()).toBeNull();
    expect(arrow().getAttribute("aria-expanded")).toBe("false");
  });

  it("a pick closes the list, hands focus to the arrow, and then does it", () => {
    const { onTask, onMain } = mount();
    const at: (Element | null)[] = [];
    onTask.mockImplementation(() => at.push(document.activeElement));
    click(arrow());
    click(row("New task"));
    expect(onTask).toHaveBeenCalledTimes(1);
    // What the pick opens gives focus back to what had it, so that must not be a row that has gone.
    expect(at).toEqual([arrow()]);
    expect(list()).toBeNull();
    expect(onMain).not.toHaveBeenCalled();
  });

  it("pressing the main part with the list open closes it", () => {
    const { onMain } = mount();
    click(arrow());
    click(main());
    expect(onMain).toHaveBeenCalledTimes(1);
    expect(list()).toBeNull();
  });

  it("names a row by its words, with its key drawn and said apart", () => {
    mount();
    click(arrow());
    const quick = row("Quick");
    expect(quick.getAttribute("aria-keyshortcuts")).toBe("Shift+C");
    expect(within(quick).getByText("⇧C").getAttribute("aria-hidden")).toBe("true");
    expect(row("New task").hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("a row that can't be chosen stays, focusable, and says why; two with one reason say it once", () => {
    const onEvent = vi.fn();
    const WHY = "None of your calendars can take new events.";
    mount({
      rows: [
        { id: "event", label: "New event", onSelect: onEvent, reason: WHY },
        { id: "quick", label: "Quick", onSelect: onEvent, reason: WHY },
        { id: "window", label: "New window", onSelect: vi.fn(), reason: null },
      ],
    });
    click(arrow());
    expect(screen.getAllByText(WHY)).toHaveLength(1);
    for (const name of ["New event", "Quick"]) {
      const el = row(name) as HTMLButtonElement;
      expect(el.disabled).toBe(false);
      expect(el.getAttribute("aria-disabled")).toBe("true");
      expect(document.getElementById(el.getAttribute("aria-describedby")!)?.textContent).toBe(WHY);
      click(el);
    }
    expect(onEvent).not.toHaveBeenCalled();
    expect(list()).not.toBeNull();
    expect(row("New window").hasAttribute("aria-disabled")).toBe(false);
  });

  it("with nothing to list there is no arrow, and the main part is rounded at both ends", () => {
    mount({ rows: [] });
    expect(screen.queryByRole("button", { name: "More to add" })).toBeNull();
    expect(main().className).toContain("rounded-[var(--radius-sm)]");
    expect(main().className).not.toContain("rounded-l-");
  });

  it("an unavailable main part is marked, not disabled, and a click still reaches it", () => {
    const onClick = vi.fn();
    mount({ main: { label: "+ New event", tip: "Why", onClick, unavailable: true } });
    expect((main() as HTMLButtonElement).disabled).toBe(false);
    expect(main().getAttribute("aria-disabled")).toBe("true");
    expect(main().className).not.toContain("bg-accent");
    // The arrow still works, and joins the grey part in one neutral shape rather than staying orange.
    expect(arrow().className).not.toContain("bg-accent");
    expect(arrow().className).toContain("bg-surface");
    expect(main().className).not.toContain("cursor-not-allowed");
    click(arrow());
    expect(list()).not.toBeNull();
    click(arrow());
    click(main());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps room for its widest label without saying it", () => {
    mount({ main: { label: "+ New task", widest: "+ New event", tip: "t", onClick: vi.fn() } });
    const button = screen.getByRole("button", { name: "+ New task" });
    const room = within(button).getByText("+ New event");
    expect(room.getAttribute("aria-hidden")).toBe("true");
    expect(room.className).toContain("invisible");
  });
});

describe("SplitButton from the keyboard", () => {
  const key = (el: Element, k: string, shiftKey = false) =>
    fireEvent.keyDown(el, { key: k, shiftKey });

  it("Enter on the arrow opens the list on its first row; the pointer leaves focus on the arrow", () => {
    mount();
    fireEvent.click(arrow(), { detail: 0 });
    expect(document.activeElement).toBe(row("New task"));
    cleanup();
    mount();
    click(arrow());
    expect(document.activeElement).toBe(arrow());
  });

  it("↓ on the closed arrow opens the list on its first row, as on any menu button", () => {
    mount();
    arrow().focus();
    key(arrow(), "ArrowDown");
    expect(list()).not.toBeNull();
    expect(document.activeElement).toBe(row("New task"));
    // A key that isn't the opening one does nothing to a closed list.
    key(row("New task"), "Escape");
    key(arrow(), "ArrowUp");
    expect(list()).toBeNull();
  });

  it("draws its focus ring inside each part, so neither is painted over at the joint", () => {
    mount();
    for (const part of [main(), arrow()]) {
      expect(part.className).toContain("focus-visible:-outline-offset-3!");
    }
  });

  it("↑ and ↓ walk the rows, round both ends, with Home and End", () => {
    mount();
    fireEvent.click(arrow(), { detail: 0 });
    const at = () => document.activeElement as HTMLElement;
    key(at(), "ArrowDown");
    expect(at()).toBe(row("Quick"));
    key(at(), "End");
    expect(at()).toBe(row("New time zone…"));
    key(at(), "ArrowDown");
    expect(at()).toBe(row("New task"));
    key(at(), "ArrowUp");
    expect(at()).toBe(row("New time zone…"));
    key(at(), "Home");
    expect(at()).toBe(row("New task"));
  });

  it("Escape closes it with focus back on the arrow, from a row or the arrow itself", () => {
    mount();
    fireEvent.click(arrow(), { detail: 0 });
    key(document.activeElement!, "Escape");
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(arrow());
    click(arrow());
    key(arrow(), "Escape");
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(arrow());
  });

  // The list is portalled to the end of the page, so Tab is steered: in from the arrow, and out of
  // either end back to it.
  it("Tab goes from the arrow into an open list, and off its ends back to the arrow", () => {
    mount();
    click(arrow());
    expect(key(arrow(), "Tab")).toBe(false);
    expect(document.activeElement).toBe(row("New task"));
    // Off the last row: focus is on the arrow and the key carries on from there, to what follows it.
    row("New time zone…").focus();
    expect(key(document.activeElement!, "Tab")).toBe(true);
    expect(document.activeElement).toBe(arrow());
    expect(list()).toBeNull();
    // Backwards off the first: the arrow is where it was going.
    click(arrow());
    row("New task").focus();
    expect(key(document.activeElement!, "Tab", true)).toBe(false);
    expect(document.activeElement).toBe(arrow());
    expect(list()).toBeNull();
    // Closed, Tab on the arrow is just Tab.
    expect(key(arrow(), "Tab")).toBe(true);
  });
});

describe("SplitButton's look", () => {
  /** Its height: the one `min-h` class. */
  const floor = (el: HTMLElement) => el.className.split(/\s+/).filter((c) => c.startsWith("min-h"));

  it("both parts are the height of a bar button", () => {
    mount();
    render(<Button size="bar">Bar</Button>);
    const bar = floor(screen.getByRole("button", { name: "Bar" }));
    expect(bar).toHaveLength(1);
    expect(floor(main())).toEqual(bar);
    expect(floor(arrow())).toEqual(bar);
  });

  // cn() is a plain joiner, so a part that carried two radius classes would leave the winner to
  // stylesheet order.
  it("each part carries one radius class", () => {
    mount();
    const radii = (el: HTMLElement) => el.className.split(/\s+/).filter((c) => /^rounded/.test(c));
    expect(radii(main())).toEqual(["rounded-l-[var(--radius-sm)]"]);
    expect(radii(arrow())).toEqual(["rounded-r-[var(--radius-sm)]"]);
  });

  it("the open arrow is a step darker and carries no lighter hover or press class to fight it", () => {
    mount();
    const tones = () =>
      arrow()
        .className.split(/\s+/)
        .filter((c) => /brightness/.test(c));
    expect(tones()).toEqual(["group-hover/split:brightness-105", "active:brightness-95"]);
    click(arrow());
    expect(tones()).toEqual(["brightness-90"]);
    click(arrow());
    expect(tones()).toEqual(["group-hover/split:brightness-105", "active:brightness-95"]);
    // Greyed beside an unavailable main part, it still darkens when open, with nothing to fight.
    cleanup();
    mount({ main: { label: "+ New event", tip: "Why", onClick: vi.fn(), unavailable: true } });
    click(arrow());
    expect(tones()).toEqual(["brightness-90"]);
  });

  it("in Terminal one pair of brackets goes round both parts, and out of their names", () => {
    env.system = "terminal";
    mount();
    expect(main().textContent).toBe("[\u00a0+ New event");
    expect(arrow().textContent).toBe("\u00a0]");
    expect(main().className).toContain("font-mono");
    cleanup();
    mount({ rows: [] });
    expect(main().textContent).toBe("[\u00a0+ New event\u00a0]");
  });
});
