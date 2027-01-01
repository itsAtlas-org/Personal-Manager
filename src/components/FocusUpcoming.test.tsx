// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The Focus tab's "Upcoming" card strikes through an event the user declined, as the Calendar tab
// and Google do (#884, C14b): in the list, as the backend's agenda says (its rows carry no guest
// list); in the days grid, read from the mirror's copies like the Calendar tab, so an occurrence
// mirrored on two calendars is struck through only when every copy with the user's entry declined.
//
// And it shows the open tasks, milestones and mods' dates the Calendar tab lays over the events, in
// both modes, each opening where it lives.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgendaEvent, Attendee, Calendar, CalendarEvent } from "../lib/types";

const ipc = vi.hoisted(() => ({
  listAllCalendarEvents: vi.fn(),
  onCalendarSynced: vi.fn(),
  eventFlags: vi.fn(),
  openUrl: vi.fn(),
  // The pop-up's Project line never answers here; it has its own tests.
  eventProject: () => new Promise(() => {}),
  onEventProjectsChanged: async () => () => {},
  // Who is on it in PM (PeopleOnEvent.test.tsx): no answer, so nothing shows.
  eventKept: () => new Promise(() => {}),
  onEventKeptChanged: async () => () => {},
  onPeopleChanged: async () => () => {},
}));
vi.mock("../lib/ipc", () => ipc);

vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard", accent: "ink", colorblind: false }),
}));

vi.mock("../theme/UserTimeContext", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUserTime: () => ({ timeZone: "Europe/London", coords: null }),
}));

import { writeFocusUpcomingMode } from "../lib/focusPrefs";
import { addDays, dayKey, startOfDay } from "../lib/calendar-layout";
import { milestoneOverlayEvents, taskOverlayEvents } from "../lib/runway";
import { upcomingRows, type UpcomingOverlays } from "../lib/upcoming";
import { modOverlayEvents } from "../lib/calendarOverlays";
import type { CalendarOverlay, Milestone, Task } from "../lib/types";
import { onTargetClick } from "../lib/targets";
import { FocusUpcoming } from "./FocusUpcoming";

// Its own tests; here only that a task opens in it.
vi.mock("./tasks/TaskEditor", () => ({
  TaskEditor: ({ open, task }: { open: boolean; task: Task | null }) =>
    open ? <div role="dialog" aria-label={`Edit ${task?.title}`} /> : null,
}));

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

beforeEach(() => {
  localStorage.clear();
  ipc.onCalendarSynced.mockResolvedValue(() => {});
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const calendar = (id: string, remote: string): Calendar => ({
  id,
  source_id: "gcal:me@x.org",
  provider: "google",
  remote_id: remote,
  name: id,
  color: null,
  selected: true,
  is_primary: false,
  quiet: false,
  kind: null,
  access_role: "owner",
  time_zone: null,
  default_reminders: [],
  conference_types: [],
  data_owner: null,
});
const CALENDARS = [calendar("mine", "me@x.org"), calendar("theirs", "them@x.org")];

const own = (email: string, response: string): Attendee => ({
  name: null,
  email,
  response,
  optional: false,
  organizer: false,
  self: true,
});

/** Today at `hour`, local, as the mirror would hold it. */
function at(hour: number): string {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

const row = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: "e1",
  calendar_id: "mine",
  summary: "Review",
  description: null,
  location: null,
  start: at(23),
  end: null,
  all_day: false,
  html_link: null,
  uid: "u1",
  ...over,
});

const TODAY = startOfDay(new Date());
const inDays = (n: number) => dayKey(addDays(TODAY, n));
const NONE: UpcomingOverlays = { events: [], tasks: [], milestones: [], mods: [], today: TODAY };

const task = (id: number, title: string, over: Partial<Task>) =>
  ({
    id,
    title,
    status: "todo",
    parked: false,
    project: null,
    do_start: null,
    effective_deadline: null,
    ...over,
  }) as Task;
const milestone = (id: number, label: string, due: string, over: Partial<Milestone> = {}) =>
  ({
    id,
    label,
    project_name: "Garden",
    due_date: due,
    event_uid: null,
    event_missing: false,
    ...over,
  }) as Milestone;

function laid(tasks: Task[], milestones: Milestone[], mods: CalendarOverlay[]): UpcomingOverlays {
  return {
    events: [
      ...milestoneOverlayEvents(milestones),
      ...taskOverlayEvents(tasks, new Set(), TODAY),
      ...modOverlayEvents(mods, true, new Set()),
    ],
    tasks,
    milestones,
    mods,
    today: TODAY,
  };
}
const BOARD = (date: string): CalendarOverlay =>
  ({
    source: "pm:pinboard",
    label: "Pinboard",
    tab: "Pinboard",
    entries: [{ id: "x1", label: "Seeds arrive", date }],
  }) as unknown as CalendarOverlay;

describe("FocusUpcoming: tasks, milestones and mods' dates", () => {
  const overlays = laid(
    [
      task(1, "Call the plumber", { do_start: inDays(0) }),
      task(2, "Send the form", { effective_deadline: inDays(1) }),
    ],
    [milestone(7, "First harvest", inDays(1))],
    [BOARD(inDays(2))],
  );

  it("lists them by day after that day's events, and says what each is", () => {
    const listEvents: AgendaEvent[] = [{ ...row({}), ended: false, declined: false }];
    render(<FocusUpcoming listEvents={listEvents} calendars={CALENDARS} overlays={overlays} />);
    const said = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(said).toHaveLength(5);
    expect(said[0]).toContain("Review");
    expect(said[1]).toMatch(/Call the plumber.*Task/);
    expect(said[2]).toMatch(/First harvest · Garden.*Milestone/);
    expect(said[3]).toMatch(/Due: Send the form.*Task/);
    expect(said[4]).toMatch(/Seeds arrive.*Pinboard/);
  });

  it("opens each where it lives, in the list and in the days", async () => {
    ipc.listAllCalendarEvents.mockResolvedValue([]);
    const onOpenProject = vi.fn();
    const onOpenMod = vi.fn();
    const props = { listEvents: [], calendars: CALENDARS, overlays, onOpenProject, onOpenMod };
    const open = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
    for (const mode of ["list", "week"] as const) {
      writeFocusUpcomingMode(mode);
      render(<FocusUpcoming {...props} />);
      await act(async () => {});
      open(/Call the plumber/);
      expect(screen.getByRole("dialog", { name: "Edit Call the plumber" })).toBeTruthy();
      open(/First harvest/);
      expect(onOpenProject).toHaveBeenLastCalledWith("Garden");
      open(/Seeds arrive/);
      expect(onOpenMod).toHaveBeenLastCalledWith("mod:atlas.pinboard");
      cleanup();
    }
    expect(onOpenProject).toHaveBeenCalledTimes(2);
    expect(onOpenMod).toHaveBeenCalledTimes(2);
  });

  it("hands an event and a task on where they open somewhere else", () => {
    const onOpenElsewhere = vi.fn();
    const listEvents: AgendaEvent[] = [{ ...row({}), ended: false, declined: false }];
    const props = { listEvents, calendars: CALENDARS, overlays, onOpenElsewhere };
    render(<FocusUpcoming {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /Review/ }));
    fireEvent.click(screen.getByRole("button", { name: /Call the plumber/ }));
    expect(onOpenElsewhere.mock.calls).toEqual([[{ event: "e1" }], [{ task: 1 }]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows ten rows, and the rest when asked", () => {
    const many = Array.from({ length: 13 }, (_, i) =>
      task(i + 1, `Job ${i + 1}`, { do_start: inDays(i) }),
    );
    render(<FocusUpcoming listEvents={[]} calendars={CALENDARS} overlays={laid(many, [], [])} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(13);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(10);
  });

  it("begins with today and tomorrow where only what is near is wanted", () => {
    const list = (tasks: Task[]) => (
      <FocusUpcoming near listEvents={[]} calendars={CALENDARS} overlays={laid(tasks, [], [])} />
    );
    const on = (days: number[]) =>
      days.map((d, i) => task(i + 1, `Job ${i + 1}`, { do_start: inDays(d) }));
    const { rerender } = render(list(on([0, 0, 1, 1, 1, 2, 3])));
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(7);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    // Two free days still show the next three rows.
    rerender(list(on([3, 4, 5, 6])));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });
});

describe("upcomingRows", () => {
  const names = (events: AgendaEvent[], o: UpcomingOverlays) =>
    upcomingRows(events, o.events, TODAY).map((e) => e.summary);

  it("leaves out what is over, met or past the days the events are read for", () => {
    const o = laid(
      [
        task(1, "Late", { effective_deadline: inDays(-1) }),
        task(2, "Last day", { do_start: inDays(21) }),
        task(3, "Far off", { do_start: inDays(22) }),
      ],
      [milestone(7, "Met", inDays(3), { state: "met" })],
      [],
    );
    expect(names([], o)).toEqual(["Last day"]);
  });

  it("puts an event that began before today first", () => {
    const trip: AgendaEvent = {
      ...row({ summary: "Trip", start: inDays(-2), end: inDays(3), all_day: true }),
      ended: false,
      declined: false,
    };
    const o = laid([task(1, "Pack", { do_start: inDays(0) })], [], []);
    expect(names([trip], o)).toEqual(["Trip", "Pack"]);
  });
});

describe("FocusUpcoming: declined events", () => {
  it("strikes a row through in the list as the agenda says", () => {
    const listEvents: AgendaEvent[] = [
      { ...row({}), ended: false, declined: true },
      { ...row({ id: "e2", uid: "u2", summary: "Plain" }), ended: false, declined: false },
    ];
    render(<FocusUpcoming listEvents={listEvents} calendars={CALENDARS} overlays={NONE} />);
    const struck = screen.getByRole("button", { name: /Review, declined/ });
    expect(within(struck).getByText("Review").className).toContain("line-through");
    const plain = screen.getByRole("button", { name: /Plain/ });
    expect(plain.textContent).not.toContain("declined");
    expect(within(plain).getByText("Plain").className).not.toContain("line-through");
  });

  it("strikes a row through in the days grid only when every copy with the user's entry declined", async () => {
    writeFocusUpcomingMode("week");
    ipc.listAllCalendarEvents.mockResolvedValue([
      row({ attendees: [own("me@x.org", "declined")] }),
      row({ id: "e2", calendar_id: "theirs", attendees: [own("them@x.org", "accepted")] }),
      row({ id: "e3", uid: "u3", summary: "Dentist", attendees: [own("me@x.org", "declined")] }),
    ]);
    render(<FocusUpcoming listEvents={[]} calendars={CALENDARS} overlays={NONE} />);
    await act(async () => {});
    expect(screen.getByRole("button", { name: /^Dentist, .*, declined$/ })).toBeTruthy();
    const merged = screen.getByRole("button", { name: /^Review, / });
    expect(merged.getAttribute("aria-label")).not.toMatch(/declined/);
  });
});

describe("FocusUpcoming: an event pressed in the briefing beside it", () => {
  const day = (n: number, hour = 12) => {
    const d = addDays(TODAY, n);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString().replace(/\.\d{3}Z$/, "Z");
  };
  const events = Array.from({ length: 20 }, (_, n) => ({
    ...row({ id: `e${n}`, uid: `u${n}`, summary: `Call ${n}`, start: day(n) }),
    ended: false,
    declined: false,
  }));
  const shownBeside = () =>
    render(
      <>
        <div onClick={onTargetClick}>
          <a href="#pm-open/event/e1">near</a>
          <a href="#pm-open/event/e15">far</a>
        </div>
        <FocusUpcoming listEvents={events} calendars={CALENDARS} overlays={NONE} />
      </>,
    );
  const ringed = () => document.querySelector<HTMLElement>("[data-ringed]");

  it("is ringed in the list, with its own day where it is further on", () => {
    shownBeside();
    fireEvent.click(screen.getByText("near"));
    expect(ringed()?.textContent).toContain("Call 1");
    expect(document.activeElement).toBe(ringed());
    expect(screen.queryByText("Call 15")).toBeNull();
    fireEvent.click(screen.getByText("far"));
    expect(screen.getByText("Call 15").closest("[data-ringed]")).not.toBeNull();
    expect(screen.queryByText("Call 14")).toBeNull();
    expect(screen.getByRole("button", { name: "Show 9 more" })).toBeTruthy();
  });

  it("brings the grid to its day", async () => {
    ipc.listAllCalendarEvents.mockResolvedValue(events);
    writeFocusUpcomingMode("week");
    shownBeside();
    await screen.findByText("Call 0");
    expect(screen.queryByText("Call 15")).toBeNull();
    fireEvent.click(screen.getByText("far"));
    expect(screen.getByText("Call 15")).toBeTruthy();
    expect(ringed()?.dataset.pieceOf).toBe("e15");
  });
});
