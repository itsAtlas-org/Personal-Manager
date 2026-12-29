// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The main window's calendar list has a row for each mod that puts dates on the Calendar (#1274):
// ticked or not as the person left it, in the colour the grid draws it in, and gone with the mod.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarOverlay } from "../lib/types";

const ipc = vi.hoisted(() => ({
  calendarOverview: vi.fn(async () => ({
    accounts: [],
    calendars: [{ id: "gcal:work", source_id: "g", name: "Work", selected: true }],
  })),
  calendarOverlays: vi.fn(),
  onCalendarOverlaysChanged: vi.fn(),
}));
vi.mock(
  "../lib/ipc",
  () =>
    new Proxy(ipc, {
      has: () => true,
      get(target, prop: string) {
        if (prop === "then") return undefined;
        if (!(prop in target)) {
          (target as Record<string, unknown>)[prop] = /^on[A-Z]/.test(prop)
            ? vi.fn(async () => () => {})
            : vi.fn(async () => []);
        }
        return (target as Record<string, unknown>)[prop];
      },
    }),
);
const prefs = vi.hoisted(() => ({ hidden: ["mod:acme.bins"], written: [] as string[][] }));
vi.mock("../lib/calendarPrefs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readHidden: () => new Set(prefs.hidden),
  writeHidden: (hidden: Set<string>) => prefs.written.push([...hidden]),
}));
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({ briefing: null, busy: false, refresh: vi.fn(async () => {}) }),
}));
vi.mock("./Briefing", () => ({ Briefing: () => null }));
vi.mock("./SidebarNav", () => ({ SidebarNav: () => null }));

import { Sidebar } from "./Sidebar";
import { ThemeProvider } from "../theme";

const mod = (source: string, label: string): CalendarOverlay => ({
  source,
  label,
  tab: null,
  entries: [],
});
let changed: () => void = () => {};

beforeEach(() => {
  prefs.written = [];
  ipc.onCalendarOverlaysChanged.mockImplementation(async (cb: () => void) => {
    changed = cb;
    return () => {};
  });
});
afterEach(cleanup);

it("lists, ticks and colours each mod's row, and drops it when the mod goes", async () => {
  ipc.calendarOverlays.mockResolvedValue([
    mod("mod:acme.bins", "Bin days"),
    mod("mod:acme.habits", "Habits"),
  ]);
  const noop = vi.fn();
  render(
    <ThemeProvider>
      <Sidebar
        view="calendar"
        conversations={[]}
        activeId={null}
        reviewCount={0}
        betterFit={false}
        sheetsNudge={false}
        chatModel={null}
        backgroundModel={null}
        chatFallbacks={0}
        backgroundFallbacks={0}
        localAi={null}
        width={240}
        resizing={false}
        onNavigate={noop}
        onSelect={noop}
        onDelete={noop}
        onMove={noop}
        onRename={noop}
        onNew={noop}
        onNewProjectChat={noop}
        onOpenProject={noop}
        onOpenSettings={noop}
        onOpenModels={noop}
        onOpenWhatsNew={noop}
        onOpenPalette={noop}
        onStartResize={noop}
      />
    </ThemeProvider>,
  );
  await act(async () => {});
  const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
  const colour = (name: string) =>
    box(name).parentElement!.querySelector<HTMLElement>("[aria-hidden]")!.style.backgroundColor;
  // Hidden before, hidden still.
  expect(box("Bin days").checked).toBe(false);
  expect(box("Habits").checked).toBe(true);
  // A colour of its own each, the synced calendar's not among them, and never the grey of a calendar
  // nobody knows.
  const colours = ["Milestones", "Tasks", "Bin days", "Habits", "Work"].map(colour);
  expect(new Set(colours).size).toBe(5);
  expect(colours.join()).not.toContain("var(");
  expect(screen.queryByRole("checkbox", { name: "Pinboard" })).toBeNull();

  fireEvent.click(box("Habits"));
  expect(prefs.written).toEqual([["mod:acme.bins", "mod:acme.habits"]]);

  ipc.calendarOverlays.mockResolvedValue([mod("mod:acme.bins", "Bin days")]);
  await act(async () => changed());
  expect(screen.queryByRole("checkbox", { name: "Habits" })).toBeNull();
  expect(box("Bin days")).toBeTruthy();
});
