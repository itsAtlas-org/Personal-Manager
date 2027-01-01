// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus tab's "Who did you meet?" panel (#1224): drawn from the App's owed list, listed in the
// Panels popover (which counts it), switched off and staying off, drawn as nothing when nothing is
// owed, and optional so a FocusView mounted without the list still works.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwedMeeting } from "../lib/types";

const ipc = vi.hoisted(() => ({
  answerMeeting: vi.fn(async () => ({})),
  getPerson: vi.fn(),
  searchPeople: vi.fn(async () => []),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    listProjectOverviews: vi.fn(async () => []),
    calendarOverview: vi.fn(async () => ({ calendars: [] })),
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
vi.mock("./Briefing", () => ({ Briefing: () => null }));
vi.mock("./FocusUpcoming", () => ({ FocusUpcoming: () => null }));

import { FocusView } from "./FocusView";
import { FOCUS_PANELS } from "../lib/focusPrefs";
import { ThemeProvider } from "../theme";

const owed: OwedMeeting[] = [
  {
    uid: "evt-1@example.com",
    start: "2026-11-26T08:00:00Z",
    end: null,
    title: "Roadmap chat",
    all_day: false,
    recurs: false,
    known: [{ id: 3, display_name: "Ann Able", email: "ann@example.com", reply: "yes" }],
    unknown: [],
    you_listed: true,
  },
];

async function mount(props: Partial<React.ComponentProps<typeof FocusView>> = {}) {
  render(
    <ThemeProvider>
      <FocusView onOpenProject={() => {}} onAsk={() => {}} zone="Etc/UTC" {...props} />
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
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

describe("the Who did you meet? panel on Focus", () => {
  it("is a panel that ships visible, after the briefing and today's tasks", () => {
    expect(FOCUS_PANELS.map((p) => p.id)).toEqual([
      "lead",
      "briefing",
      "actions",
      "today",
      "meetings",
      "upcoming",
      "projects",
    ]);
    expect(FOCUS_PANELS[4].label).toBe("Who did you meet?");
  });

  it("draws the owed meetings it is given, with the answer ready to press", async () => {
    await mount({ owed });
    expect(screen.getByRole("region", { name: "Meeting Roadmap chat" })).toBeTruthy();
    const ann = screen.getByRole("checkbox", { name: "Ann Able was there" }) as HTMLInputElement;
    expect(ann.checked).toBe(true);
  });

  it("draws nothing when nothing is owed, and mounts with no list at all", async () => {
    await mount({ owed: [] });
    expect(screen.queryByRole("region", { name: /Meeting/ })).toBeNull();
    cleanup();
    await mount();
    expect(screen.queryByRole("region", { name: /Meeting/ })).toBeNull();
  });

  it("is listed in Panels with the count, switches off and stays off", async () => {
    await mount({ owed });
    fireEvent.click(screen.getByRole("button", { name: /Panels/ }));
    expect(screen.getByText("7/7")).toBeTruthy();
    const box = screen.getByRole("checkbox", { name: "Who did you meet?" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(screen.queryByRole("region", { name: "Meeting Roadmap chat" })).toBeNull();
    expect(screen.getByText("6/7")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("pm.focus.hidden") ?? "[]")).toEqual(["meetings"]);
    cleanup();
    // A later visit: still off.
    await mount({ owed });
    expect(screen.queryByRole("region", { name: "Meeting Roadmap chat" })).toBeNull();
  });

  it("passes the owner an answer, and a guest's record", async () => {
    const onMeetingAnswered = vi.fn();
    await mount({ owed, onMeetingAnswered });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(ipc.answerMeeting).toHaveBeenCalled();
    expect(onMeetingAnswered).toHaveBeenCalledOnce();
  });
});
