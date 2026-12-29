// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sidebar's briefing strip with nothing stored yet. `Briefing` has its own tests; this is the
// wiring: the sidebar passes `hideWhenEmpty` (and its divider class) through, so an enabled-but-empty
// briefing leaves no heading, Refresh or stray border above the footer, while a stored one shows.

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  listProjects: vi.fn(async () => [] as string[]),
  listArchivedProjects: vi.fn(async () => [] as string[]),
  calendarOverview: vi.fn(async () => null),
  onCalendarSynced: vi.fn(async () => () => {}),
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
const state = vi.hoisted(() => ({ text: null as string | null }));
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({
    briefing: state.text === null ? null : { briefing: state.text, updated_at: null, stale: false },
    busy: false,
    error: null,
    requestRefresh: vi.fn(),
  }),
}));
vi.mock("./SidebarNav", () => ({ SidebarNav: () => null }));

import { writeBriefingInSidebar } from "../lib/briefingPrefs";
import { ThemeProvider } from "../theme";
import { Sidebar } from "./Sidebar";

function mount() {
  const noop = vi.fn();
  return render(
    <ThemeProvider>
      <Sidebar
        view="chat"
        onNavigate={noop}
        conversations={[]}
        activeId={null}
        reviewCount={0}
        onSelect={noop}
        onDelete={noop}
        onMove={noop}
        onNew={noop}
        onNewProjectChat={noop}
        onOpenProject={noop}
        onOpenSettings={noop}
        onOpenModels={noop}
        onOpenWhatsNew={noop}
        onOpenPalette={noop}
        onStartResize={noop}
        betterFit={false}
        sheetsNudge={false}
        chatModel={null}
        backgroundModel={null}
        chatFallbacks={0}
        backgroundFallbacks={0}
        localAi={null}
        width={240}
        resizing={false}
      />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  writeBriefingInSidebar(true);
  state.text = null;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("the sidebar's briefing strip", () => {
  it("draws nothing while no briefing is stored, however it is enabled", async () => {
    const { container } = mount();
    await act(async () => {});
    expect(container.querySelector('[data-help="focus-briefing"]')).toBeNull();
    expect(container.textContent).not.toMatch(/No briefing yet/);
    expect(container.querySelector(".border-b.border-border.px-1.pb-2")).toBeNull();
  });

  it("shows the stored briefing once there is one", async () => {
    state.text = "Nothing needs you today.";
    const { container } = mount();
    await act(async () => {});
    expect(container.querySelector('[data-help="focus-briefing"]')).not.toBeNull();
    expect(container.textContent).toContain("Nothing needs you today.");
  });
});
