// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The panels mods put on Focus (#1309): in the page and the Panels list like PM's own, drawn as plain
// text, gone while a mod is paused, and what a press on a line does.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FocusModPanel } from "../lib/types";

const ipc = vi.hoisted(() => ({
  focusPanels: vi.fn(),
  openFocusLine: vi.fn(),
  onFocusPanelsChanged: vi.fn(),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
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

import { FOCUS_PANELS, readFocusArrangement, readFocusHiddenPanels } from "../lib/focusPrefs";
import { ModRowsContext } from "../lib/modRows";
import { ThemeProvider } from "../theme";
import { FocusView } from "./FocusView";
import { mod } from "./mods/modFixtures";
import { PROMPT_GUARD_MS } from "./mods/ModPermissionPrompt";

const news: FocusModPanel = {
  mod_id: "acme.news",
  label: "Headlines",
  tab: "News",
  updated_at: "2026-12-01T09:30:00.000Z",
  lines: [
    { id: "a", text: "A <b>bold</b> headline", detail: "Example Times", site: "example.com" },
    { id: "b", text: "One with no address", detail: null, site: null },
  ],
};
const bins: FocusModPanel = {
  mod_id: "acme.bins",
  label: "Bin days",
  tab: null,
  updated_at: null,
  lines: [],
};

const onOpenMod = vi.fn();
let changed: () => void = () => {};
const mount = async () => {
  const rows = [mod({ id: "acme.news", name: "Acme News", tier: "third" })];
  render(
    <ThemeProvider>
      <ModRowsContext.Provider
        value={{ rows, loaded: true, problem: null, refresh: async () => {} }}
      >
        <FocusView onOpenProject={() => {}} onAsk={() => {}} onOpenMod={onOpenMod} zone="Etc/UTC" />
      </ModRowsContext.Provider>
    </ThemeProvider>,
  );
  await act(async () => {});
};
const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-focus-panel]")].map(
    (el) => `${el.dataset.focusColumn}:${el.dataset.focusPanel}`,
  );
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const panel = () => within(screen.getByRole("region", { name: "Headlines" }));
const now = (panels: FocusModPanel[]) => {
  ipc.focusPanels.mockResolvedValue(panels);
  return act(async () => changed());
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  ipc.focusPanels.mockResolvedValue([news, bins]);
  ipc.onFocusPanelsChanged.mockImplementation(async (h: () => void) => {
    changed = h;
    return () => {};
  });
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("mods' panels on Focus", () => {
  it("come after PM's own on the left, and are told apart from them", async () => {
    await mount();
    expect(
      order()
        .filter((x) => x.startsWith("left:"))
        .slice(-2),
    ).toEqual(["left:mod:acme.news", "left:mod:acme.bins"]);
    // Text, not markup, and whose it is.
    expect(panel().getByText("A <b>bold</b> headline")).toBeTruthy();
    expect(panel().getByText(/^From/).textContent).toMatch(/Acme News.*01-12/);
    expect(
      within(screen.getByRole("region", { name: "Bin days" })).getByText("Nothing here yet."),
    ).toBeTruthy();
  });

  it("are hidden and moved from the Panels list like the others", async () => {
    await mount();
    const n = FOCUS_PANELS.length + 2;
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Panels\\s*${n}/${n}`) }));
    fireEvent.keyDown(box("Headlines"), { key: "ArrowRight", altKey: true });
    expect(readFocusArrangement("day")?.right).toContain("mod:acme.news");
    fireEvent.click(box("Headlines"));
    expect(readFocusHiddenPanels()).toEqual(new Set(["mod:acme.news"]));
    expect(screen.queryByRole("region", { name: "Headlines" })).toBeNull();
    // Paused, it is neither on the page nor in the list; back, it is as it was left.
    await now([bins]);
    expect(screen.queryByRole("checkbox", { name: "Headlines" })).toBeNull();
    await now([news, bins]);
    expect(box("Headlines").checked).toBe(false);
  });

  it("leave the page something to show when the last one goes", async () => {
    localStorage.setItem("pm.focus.hidden", JSON.stringify(FOCUS_PANELS.map((p) => p.id)));
    ipc.focusPanels.mockResolvedValue([news]);
    await mount();
    expect(order()).toEqual(["left:mod:acme.news"]);
    await now([]);
    expect(order()).toEqual(["right:projects"]);
    fireEvent.click(screen.getByRole("button", { name: /^Panels\s*1\// }));
    fireEvent.click(box("Upcoming"));
    expect(box("Projects").checked).toBe(true);
    expect(readFocusHiddenPanels().has("projects")).toBe(false);
  });

  it("open a line's address through PM, which may ask first", async () => {
    vi.useFakeTimers();
    await mount();
    const ask = { address: "https://example.com/a", summary: "Open this?\nhttps://example.com/a" };
    ipc.openFocusLine.mockResolvedValueOnce({ opened: false, ask });
    const line = panel().getByRole("button", { name: /headline/ });
    expect(line.title).toBe("Open on example.com");
    await act(async () => fireEvent.click(line));
    expect(ipc.openFocusLine).toHaveBeenLastCalledWith("acme.news", "a", null);
    const dialog = within(screen.getByRole("alertdialog"));
    expect(dialog.getByText("https://example.com/a")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(PROMPT_GUARD_MS));
    ipc.openFocusLine.mockResolvedValueOnce({ opened: true, ask: null });
    await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Accept" })));
    expect(ipc.openFocusLine).toHaveBeenLastCalledWith("acme.news", "a", ask.address);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("say so when an address didn't open", async () => {
    await mount();
    ipc.openFocusLine.mockRejectedValueOnce({ code: "changed", message: "Nothing to open." });
    await act(async () => fireEvent.click(panel().getByRole("button", { name: /headline/ })));
    expect(panel().getByText("Nothing to open.")).toBeTruthy();
  });

  it("open the mod's tab from a line with no address", async () => {
    await mount();
    fireEvent.click(panel().getByRole("button", { name: "One with no address" }));
    expect(onOpenMod).toHaveBeenCalledWith("mod:acme.news");
    expect(ipc.openFocusLine).not.toHaveBeenCalled();
  });
});
