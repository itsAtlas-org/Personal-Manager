// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgendaEvent, ProjectOverview } from "../lib/types";

const env = vi.hoisted(() => ({
  zone: "UTC",
  system: "daybook",
  coords: null as readonly [number, number] | null,
}));
vi.mock("../theme", async (original) => ({
  ...(await original<typeof import("../theme")>()),
  useTheme: () => ({ system: env.system, accent: "ink", colorblind: false }),
  useOptionalUserTime: () => ({ timeZone: env.zone, coords: env.coords }),
}));

import { FocusLead } from "./FocusLead";

/** A project due soon, dated by `over`. */
function project(over: Partial<ProjectOverview>): ProjectOverview {
  return {
    name: "Harbour",
    status: "due_soon",
    doc_count: 1,
    last_activity: null,
    deadline: null,
    size: "medium",
    blocked_by: null,
    importance: "auto",
    auto_importance: null,
    calendar_event: null,
    next_meeting: null,
    milestones: [],
    governing_milestone: null,
    standing_still: null,
    archived: false,
    ...over,
  } as ProjectOverview;
}
const meeting = (start: string) =>
  project({ calendar_event: { summary: "Review", start } as ProjectOverview["calendar_event"] });

function lead(projects: ProjectOverview[], events: AgendaEvent[] = []) {
  render(<FocusLead projects={projects} events={events} calendars={[]} onOpenProject={() => {}} />);
  return () => screen.getByRole("region", { name: "What needs you first" }).textContent;
}

beforeEach(() => {
  vi.useFakeTimers();
  env.system = "daybook";
  env.coords = null;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("FocusLead due words", () => {
  it("dates a timed event in the person's zone, early morning east of UTC", () => {
    env.zone = "Asia/Singapore";
    vi.setSystemTime("2026-11-03T22:00:00Z"); // 4th, 06:00 there
    // 07:00 on the 4th there, still the 3rd in the text.
    expect(lead([meeting("2026-11-03T23:00:00Z")])()).toContain("Review is due today.");
  });

  it("dates a timed event in the person's zone, evening west of UTC", () => {
    env.zone = "America/Los_Angeles";
    vi.setSystemTime("2026-11-04T18:00:00Z"); // 4th, 10:00 there
    // 19:00 on the 4th there, the 5th in the text.
    expect(lead([meeting("2026-11-05T03:00:00Z")])()).toContain("Review is due today.");
  });

  it("leaves an all-day date as it is, in either direction", () => {
    for (const zone of ["Asia/Singapore", "America/Los_Angeles"]) {
      env.zone = zone;
      vi.setSystemTime("2026-11-04T12:00:00Z");
      expect(lead([meeting("2026-11-05")])()).toContain("Review is due tomorrow.");
      cleanup();
    }
  });

  it("says how late an overdue milestone is, and turns over at midnight there", () => {
    env.zone = "Asia/Singapore";
    vi.setSystemTime("2026-11-04T15:59:30Z"); // 23:59:30 on the 4th there
    const due = { label: "Sign-off", due_date: "2026-11-04" };
    const text = lead([
      project({ governing_milestone: due as ProjectOverview["governing_milestone"] }),
    ]);
    expect(text()).toContain("Sign-off is due today.");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(text()).toContain("Sign-off was due yesterday.");
  });
});

describe("FocusLead sky caption", () => {
  it("names the events still to come ahead of ended ones, and keeps all of them in the title", () => {
    env.zone = "UTC";
    env.system = "sky";
    vi.setSystemTime(new Date(2026, 10, 4, 12, 0));
    const events = [8, 9, 10, 11, 13, 14].map(
      (h) =>
        ({
          id: h,
          summary: `At ${h}`,
          start: new Date(2026, 10, 4, h).toISOString(),
          end: new Date(2026, 10, 4, h, 30).toISOString(),
          all_day: false,
          ended: h < 12,
          declined: false,
        }) as unknown as AgendaEvent,
    );
    lead([], events);
    const caption = document.querySelector(".pm-lead-sky span.truncate")!;
    expect(caption.textContent).toContain("At 13");
    expect(caption.textContent).toContain("At 14");
    expect(caption.textContent).not.toContain("At 8");
    expect(caption.getAttribute("title")).toContain("At 8");
  });
});

describe("FocusLead sky arc", () => {
  const ends = () =>
    [...document.querySelectorAll(".pm-lead-sky span.font-num")].map((e) => e.textContent);
  const body = () => document.querySelector<HTMLElement>(".pm-lead-sky")!.dataset.body;
  const sky = (at: string) => {
    env.system = "sky";
    vi.setSystemTime(at);
    lead([]);
  };

  it("runs over the hours the Calendar shows", () => {
    localStorage.setItem("pm.calendar.range", "work");
    sky("2026-11-04T12:00:00Z");
    expect(ends()).toEqual(["08:30", "17:30"]);
    cleanup();

    localStorage.setItem("pm.calendar.rangeBounds", '{"work":{"startHour":10,"endHour":16}}');
    sky("2026-11-04T12:00:00Z");
    expect(ends()).toEqual(["10:00", "16:00"]);
    cleanup();

    localStorage.setItem("pm.calendar.range", "full");
    sky("2026-11-04T12:00:00Z");
    expect(ends()).toEqual(["00:00", "24:00"]);
  });

  it("has the sun by day, the moon by night and half a sun between them, where the person is", () => {
    env.coords = [51.51, -0.13]; // sunrise about 07:00 and sunset about 16:30 on this day
    for (const [at, kind] of [
      ["2026-11-04T07:05:00Z", "sunrise"],
      ["2026-11-04T12:00:00Z", "sun"],
      ["2026-11-04T16:20:00Z", "sunset"],
      ["2026-11-04T22:00:00Z", "moon"],
      ["2026-11-04T03:00:00Z", "moon"],
    ]) {
      sky(at);
      expect(body(), at).toBe(kind);
      cleanup();
    }
  });
});
