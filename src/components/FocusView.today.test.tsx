// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where "Today's tasks" sits on Focus (2026-12-16): straight under the briefing, so the day reads
// briefing, then today's work, then the rest; listed in the Panels popover, which counts it; and
// switched off and staying off like every other panel. It needs no calendar account: the mock below
// has none.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    listProjectOverviews: vi.fn(async () => []),
    calendarOverview: vi.fn(async () => ({ calendars: [], accounts: [] })),
    listCalendarEvents: vi.fn(async () => []),
    calendarBirthdays: vi.fn(async () => ({ people: [], asks: [] })),
    checkGoogleCalendars: vi.fn(async () => {}),
    checkIcloudCalendars: vi.fn(async () => {}),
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
vi.mock("./Briefing", () => ({ Briefing: () => <section aria-label="Briefing stand-in" /> }));
vi.mock("./FocusUpcoming", () => ({ FocusUpcoming: () => null }));

import { FocusView } from "./FocusView";
import { ThemeProvider } from "../theme";

async function mount() {
  render(
    <ThemeProvider>
      <FocusView onOpenProject={() => {}} onAsk={() => {}} zone="Etc/UTC" />
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

describe("Today's tasks on the Focus tab", () => {
  it("ships visible, directly under the briefing", async () => {
    await mount();
    const briefing = screen.getByRole("region", { name: "Briefing stand-in" });
    const today = screen.getByRole("heading", { name: "Today's tasks" });
    // The section the heading is in comes straight after the briefing's.
    const section = briefing.closest("[data-focus-panel]");
    expect(section?.nextElementSibling?.contains(today)).toBe(true);
    expect(screen.getByText("Nothing planned for today.")).toBeTruthy();
  });

  it("is listed in Panels with the count, switches off and stays off", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /Panels/ }));
    expect(screen.getByText("7/7")).toBeTruthy();
    const box = screen.getByRole("checkbox", { name: "Today's tasks" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(screen.queryByRole("heading", { name: "Today's tasks" })).toBeNull();
    expect(screen.getByText("6/7")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("pm.focus.hidden") ?? "[]")).toEqual(["today"]);
    cleanup();
    await mount();
    expect(screen.queryByRole("heading", { name: "Today's tasks" })).toBeNull();
  });
});
