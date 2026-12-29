// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Moving Focus's sections: dragged by the heading, stepped from the Panels list or the section's own
// menu, and kept on this device.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    listProjectOverviews: vi.fn(async () => []),
    calendarOverview: vi.fn(async () => ({ calendars: [], accounts: [] })),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ briefing: null, busy: false, refresh: vi.fn(async () => {}) }),
}));

import { FocusView } from "./FocusView";
import { ThemeProvider } from "../theme";
import { closeContextMenu, currentContextMenu } from "../lib/contextMenu";
import { readFocusArrangement } from "../lib/focusPrefs";

const mount = async () => {
  render(
    <ThemeProvider>
      <FocusView
        onOpenProject={() => {}}
        onAsk={() => {}}
        onConnectCalendar={() => {}}
        zone="Etc/UTC"
      />
    </ThemeProvider>,
  );
  await act(async () => {});
};
const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-focus-panel]")]
    .map((el) => `${el.dataset.focusColumn}:${el.dataset.focusPanel}`)
    .filter((x) => !x.endsWith("meetings"));
const section = (id: string) =>
  document.querySelector<HTMLElement>(`[data-focus-panel="${id}"]`) as HTMLElement;
const row = (name: string) => screen.getByRole("checkbox", { name });
/** jsdom lays nothing out: two 500px columns, each section 100px tall under the last. */
const layOut = () => {
  const y = { left: 0, right: 0 };
  for (const el of document.querySelectorAll<HTMLElement>("[data-focus-panel]")) {
    const side = el.dataset.focusColumn as "left" | "right";
    const rect = new DOMRect(side === "left" ? 0 : 500, y[side], 500, 100);
    if (el.dataset.focusPanel === "meetings") rect.height = 0;
    else y[side] += 100;
    el.getBoundingClientRect = () => rect;
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-focus-drop]")) {
    const rect = new DOMRect(el.dataset.focusDrop === "right" ? 500 : 0, 0, 500, 600);
    el.getBoundingClientRect = () => rect;
  }
};
const pointer = (type: string, x: number, y: number) =>
  act(() => void window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y })));

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  closeContextMenu();
  cleanup();
});

describe("Focus's sections", () => {
  it("start with Upcoming at the head of the right column", async () => {
    await mount();
    expect(order()).toEqual([
      "left:briefing",
      "left:today",
      "left:actions",
      "right:upcoming",
      "right:projects",
    ]);
  });

  it("can be dragged by the heading to the other column, and stay there", async () => {
    await mount();
    layOut();
    fireEvent.pointerDown(screen.getByRole("heading", { name: "Projects" }), {
      button: 0,
      isPrimary: true,
      clientX: 510,
      clientY: 105,
    });
    pointer("pointermove", 200, 120);
    expect(document.querySelector("[data-focus-line]")).not.toBeNull();
    pointer("pointerup", 200, 120);
    expect(order().slice(0, 3)).toEqual(["left:briefing", "left:projects", "left:today"]);
    expect(readFocusArrangement("day")?.right).toEqual(["upcoming"]);
    cleanup();
    await mount();
    expect(order()[1]).toBe("left:projects");
  });

  it("go back where they were on Escape", async () => {
    await mount();
    layOut();
    fireEvent.pointerDown(screen.getByRole("heading", { name: "Projects" }), {
      button: 0,
      isPrimary: true,
      clientX: 510,
      clientY: 105,
    });
    pointer("pointermove", 200, 120);
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    pointer("pointerup", 200, 120);
    expect(readFocusArrangement("day")).toBeNull();
    expect(screen.getByText("Projects put back.")).toBeTruthy();
  });

  it("move with Alt and the arrows in Panels, which keeps the focus and can put them back", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /Panels/ }));
    row("Projects").focus();
    fireEvent.keyDown(row("Projects"), { key: "ArrowUp", altKey: true });
    expect(order().slice(3)).toEqual(["right:projects", "right:upcoming"]);
    expect(document.activeElement).toBe(row("Projects"));
    fireEvent.keyDown(row("Projects"), { key: "ArrowLeft", altKey: true });
    expect(order()[0]).toBe("left:projects");
    expect(document.activeElement).toBe(row("Projects"));
    fireEvent.keyDown(row("Projects"), { key: "ArrowUp", altKey: true });
    expect(screen.getByText(/can.t go further/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Put them back" }));
    expect(readFocusArrangement("day")).toBeNull();
    expect(order()[0]).toBe("left:briefing");
  });

  it("move from the heading's own menu", async () => {
    await mount();
    fireEvent.contextMenu(section("upcoming").querySelector("h2") as Element);
    const items = currentContextMenu()?.items ?? [];
    const item = items.find((i) => "label" in i && i.label === "Move to the left column");
    act(() => {
      if (item && "onSelect" in item) item.onSelect();
    });
    expect(order()[0]).toBe("left:upcoming");
  });

  it("keep a place of their own at Everything", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Everything" }));
    expect(order()[0]).toBe("left:projects");
    fireEvent.click(screen.getByRole("button", { name: /Panels/ }));
    fireEvent.keyDown(row("Upcoming"), { key: "ArrowLeft", altKey: true });
    expect(readFocusArrangement("table")?.left).toEqual(["upcoming", "projects"]);
    expect(readFocusArrangement("day")).toBeNull();
  });
});
