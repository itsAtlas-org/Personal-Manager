// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What tells Day from Everything on Focus (Atlas, 31-12-2026: "seems to be exactly the same?"). Day has today
// and tomorrow, and the projects that come first, with the rest a press away; Everything has all of it.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { projects, event, near } = vi.hoisted(() => ({
  projects: ["A", "B", "C", "D", "E", "F", "G", "H"].map((name) => ({
    name,
    status: "on_track",
    doc_count: 1,
    last_activity: null,
    size: null,
    blocked_by: null,
    importance: null,
    auto_importance: null,
    calendar_event: null,
    next_meeting: null,
    milestones: [],
    governing_milestone: null,
    standing_still: null,
    archived: false,
  })),
  event: { id: "1", calendar_id: "c", summary: "Dentist", start: "2026-12-31", all_day: true },
  near: { last: undefined as boolean | undefined },
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    listProjectOverviews: vi.fn(async () => projects),
    calendarOverview: vi.fn(async () => ({
      calendars: [{ id: "c", selected: true }],
      accounts: [{}],
    })),
    listCalendarEvents: vi.fn(async () => [event]),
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
vi.mock("./FocusUpcoming", () => ({
  FocusUpcoming: (p: { near?: boolean }) => {
    near.last = p.near;
    return null;
  },
}));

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

const names = () =>
  [...document.querySelectorAll(".pm-proj-name")].map((el) => el.firstChild?.textContent);
const level = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("Day and Everything on Focus", () => {
  it("differ in how many projects show, and in how far ahead Upcoming goes", async () => {
    await mount();
    level("Day");
    expect(names()).toHaveLength(5);
    expect(near.last).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show all 8 projects" }));
    expect(names()).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(names()).toHaveLength(5);
    level("Everything");
    expect(names()).toHaveLength(8);
    expect(near.last).toBe(false);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });
});
