// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A Focus card's next meeting (#1333): its 📅 line beside the deadline's, said once when they're
// the same event, and the cards read again when an event's project changes anywhere.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextMeeting, ProjectOverview } from "../lib/types";

const data = vi.hoisted(() => ({
  projects: [] as unknown[],
  heard: [] as (() => void)[],
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    calendarBirthdays: vi.fn(async () => ({ people: [], asks: [] })),
    listProjectOverviews: vi.fn(async () => data.projects),
    calendarOverview: vi.fn(async () => ({ calendars: [], accounts: [] })),
    listCalendarEvents: vi.fn(async () => []),
    onEventProjectsChanged: vi.fn(async (handler: () => void) => {
      data.heard.push(handler);
      return () => {};
    }),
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
  useBriefing: () => ({ briefing: null, busy: false, refresh: async () => {} }),
}));
vi.mock("./Briefing", () => ({ Briefing: () => null }));
vi.mock("./FocusUpcoming", () => ({ FocusUpcoming: () => null }));

import { FocusView } from "./FocusView";
import { ThemeProvider } from "../theme";
import { formatEventWhen } from "../lib/format";

const meeting = (summary: string, start = "2027-01-12T10:00:00"): NextMeeting => ({
  summary,
  start,
  soon: false,
});

const project = (name: string, over: Partial<ProjectOverview> = {}) =>
  ({
    name,
    status: "on_track",
    doc_count: 1,
    last_activity: null,
    deadline: null,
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
    ...over,
  }) as ProjectOverview;

async function mount(...projects: ProjectOverview[]) {
  data.projects = projects;
  render(
    <ThemeProvider>
      <FocusView onOpenProject={() => {}} onAsk={() => {}} />
    </ThemeProvider>,
  );
  await act(async () => {});
}

const lines = () => screen.queryAllByText(/📅/).map((el) => el.textContent);
const line = (m: { summary: string; start: string }) =>
  `📅 ${m.summary} · ${formatEventWhen(m.start)}`;

beforeEach(() => {
  data.heard.length = 0;
  localStorage.clear();
  // jsdom has no matchMedia; the view reads the wide-screen breakpoint with it.
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

describe("a Focus card's next meeting", () => {
  it("has a line of its own, under the deadline's event when they differ", async () => {
    const due = meeting("Launch", "2027-01-20T09:00:00");
    const next = meeting("Weekly");
    await mount(project("Atlas", { calendar_event: due, next_meeting: next }));
    expect(lines()).toEqual([line(due), line(next)]);
  });

  it("is said once when it is the deadline's event", async () => {
    const both = meeting("Launch");
    await mount(project("Atlas", { calendar_event: both, next_meeting: meeting("Launch") }));
    expect(lines()).toEqual([line(both)]);
  });

  it("shows the same title again at another time", async () => {
    const due = meeting("Sync", "2027-01-12T10:00:00");
    const next = meeting("Sync", "2027-01-13T10:00:00");
    await mount(project("Atlas", { calendar_event: due, next_meeting: next }));
    expect(lines()).toEqual([line(due), line(next)]);
  });

  it("appears when an event is put in the project", async () => {
    await mount(project("Atlas"));
    expect(lines()).toEqual([]);
    data.projects = [project("Atlas", { next_meeting: meeting("Kick-off") })];
    await act(async () => data.heard.forEach((heard) => heard()));
    expect(lines()).toEqual([line(meeting("Kick-off"))]);
  });
});

describe("a Focus card whose project is standing still", () => {
  const still = (days: number | null) =>
    project("Atlas", {
      status: "due_soon",
      last_activity: "2026-12-14T10:00:00Z",
      standing_still: days,
    });

  it.each(["min", "standard"])(
    "says so at Depth %s, in place of the active date",
    async (depth) => {
      localStorage.setItem("pm:theme:depth", depth);
      await mount(still(12));
      const line = screen.getByText("Nothing has moved for 12 days");
      expect(line.closest("button")?.textContent).toContain("Due soon");
      expect(screen.queryByText(/^active /)).toBeNull();
    },
  );

  it("writes one day as one", async () => {
    await mount(still(1));
    expect(screen.getByText("Nothing has moved for 1 day")).toBeTruthy();
  });

  it("is unchanged without it", async () => {
    await mount(still(null));
    expect(screen.queryByText(/Nothing has moved/)).toBeNull();
    expect(screen.getByText(/^active /)).toBeTruthy();
  });
});
