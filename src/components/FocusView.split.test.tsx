// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Split Focus: the lead stays when the day's column is empty, and the divider's pixel floor holds
// for the share drawn, which at Everything is not the share stored.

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
import { FOCUS_SPLIT_MIN_PX } from "../lib/focusPrefs";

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

describe("Split Focus", () => {
  it("still says what needs you first with every day panel off", async () => {
    localStorage.setItem(
      "pm.focus.hidden",
      JSON.stringify(["briefing", "today", "meetings", "actions", "upcoming"]),
    );
    await mount();
    expect(screen.getAllByRole("region", { name: "What needs you first" })).toHaveLength(1);
  });

  it("keeps the right column at least its floor wide when dragged to the end at Everything", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Everything" }));
    const divider = screen.getByRole("separator", { name: "Resize the columns" });
    const row = divider.parentElement!;
    const width = 1000;
    row.getBoundingClientRect = () => ({ left: 0, width }) as DOMRect;
    fireEvent.pointerDown(divider);
    act(() => void window.dispatchEvent(new MouseEvent("pointermove", { clientX: width })));
    act(() => void window.dispatchEvent(new MouseEvent("pointerup")));
    const [left, right] = [...row.style.gridTemplateColumns.matchAll(/([\d.]+)fr/g)].map((m) =>
      Number(m[1]),
    );
    expect((right / (left + right)) * width).toBeGreaterThanOrEqual(FOCUS_SPLIT_MIN_PX - 0.5);
  });
});
