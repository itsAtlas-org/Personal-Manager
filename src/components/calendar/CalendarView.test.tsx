// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The Calendar tab's wiring for a new event (#884, C10c), over a mocked backend: `c` opens the full
// editor and Shift+C quick create; while quick create is open a click on any event comes back to it
// (an overlay's jump would switch tabs, and an event's details would be a second box); More options
// and then Cancel gives focus back to the add button; a saved event's ghost stays until a read that
// started after the save lands, and a click on it opens nothing; the ghost shows on a hidden calendar
// and only in the views that draw it; and a titled draft that went with the tab opens again when the
// calendar comes back. Each test loads the view afresh: its caches and that draft live in the module.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { EventAsk } from "../../lib/calendarAsk";
import type {
  Calendar,
  CalendarAccount,
  CalendarEvent,
  CalendarOverview,
  DeleteSettled,
  EditLoad,
  EventForEdit,
  GuestForEdit,
  GuestNotice,
  Milestone,
  NewEventDraft,
  Task,
  WriteOutcome,
} from "../../lib/types";
import { addDays, dayKey, startOfDay, startOfWeek } from "../../lib/calendar-layout";
import { A11_NOTE } from "../../lib/calendarEdit/editReasons";
import { COPY_CALL_OFF_NOTE } from "../../lib/calendarEdit/eventDraft";
import { isoToDisplay } from "../../lib/dateField";
import { resetKeyboardPrefs, writeCharacterShortcuts } from "../../lib/keyboardPrefs";
import { formatDateLocal, formatDateOnly, pad2 } from "../../lib/format";

// The sources, read as text, for the one test that checks the pop-out wiring.
const sources = import.meta.glob(["../../CalendarWindow.tsx", "./CalendarView.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const ipc = vi.hoisted(() => ({
  calendarOverview: vi.fn(),
  listAllCalendarEvents: vi.fn(),
  loadCalendarMonths: vi.fn(),
  listAllMilestones: vi.fn(),
  moveMilestone: vi.fn(),
  calendarOverlays: vi.fn(),
  calendarBirthdays: vi.fn(),
  moodDays: vi.fn(),
  onHealthChanged: vi.fn(),
  onCalendarOverlaysChanged: vi.fn(),
  getPref: vi.fn(),
  setPref: vi.fn(),
  getSettings: vi.fn(),
  onCalendarSynced: vi.fn(),
  onCalendarWriteLanded: vi.fn(),
  syncCalendar: vi.fn(),
  createCalendarEvent: vi.fn(),
  deleteCalendarEvent: vi.fn(),
  cancelCalendarDelete: vi.fn(),
  getCalendarEventForEdit: vi.fn(),
  listHeldDeletes: vi.fn(),
  listWaitingCalendarChanges: vi.fn(),
  answerWaitingCalendarChange: vi.fn(),
  onCalendarDeleteSettled: vi.fn(),
  seriesChoices: vi.fn(),
  settleSeriesSplit: vi.fn(),
  updateCalendarEvent: vi.fn(),
  rescheduleCalendarEvent: vi.fn(),
  noteEventChange: vi.fn(),
  setEventUndone: vi.fn(),
  respondToCalendarEvent: vi.fn(),
  getSeriesSummary: vi.fn(),
  eventFlags: vi.fn(),
  eventProject: vi.fn(),
  setEventProject: vi.fn(),
  onEventProjectsChanged: vi.fn(),
  // Who is on it in PM (PeopleOnEvent.test.tsx): no answer, so nothing shows.
  eventKept: () => new Promise(() => {}),
  onEventKeptChanged: async () => () => {},
  onPeopleChanged: async () => () => {},
  eventGuests: vi.fn(),
  owedMeetings: vi.fn(),
  answerMeeting: vi.fn(),
  searchPeople: vi.fn(),
  peopleGuestMatches: vi.fn(),
  expectedGuests: vi.fn(),
  getPerson: vi.fn(),
  openUrl: vi.fn(),
  requestCalendarAccess: vi.fn(),
  recurrencePresets: vi.fn(),
  describeRecurrence: vi.fn(),
  // The tasks the Runway and the tasks overlay read (PA-1/PA-2), and what the task editor and the
  // Runway write through.
  listTasks: vi.fn(),
  listTaskStacks: vi.fn(),
  listArchivedProjects: vi.fn(),
  onTasksChanged: vi.fn(),
  planTask: vi.fn(),
  reorderTasks: vi.fn(),
  changeTaskStatus: vi.fn(),
  addTask: vi.fn(),
  changePeopleOnTask: vi.fn(),
  peopleOnTasks: vi.fn(async () => ({})),
  updateTask: vi.fn(),
  deleteTask: vi.fn(),
  addTaskStack: vi.fn(),
  listProjects: vi.fn(),
}));
// What the views and the header are shown: the System, the hidden calendars, and what the Year view
// was handed (it lays nothing out without a measured pane, so it's a stand-in that keeps its events).
const env = vi.hoisted(() => ({
  system: "daybook",
  hidden: new Set<string>(),
  written: [] as string[][],
  yearEvents: null as CalendarEvent[] | null,
  monthEvents: null as CalendarEvent[] | null,
  // The Runway's named windows, as the stored prefs cache holds them (read again on the app-wide
  // settings signal, as the other window's change arrives).
  windows: [] as { id: string; label: string; start: string; end: string }[],
  // This computer's zone as the shared time context reports it (null: not tracked, as before #1172).
  deviceZone: null as string | null,
  // What the zone strip reads from the shared context (null: no provider, as on its own): set for
  // the keep-home offer's tests.
  userTime: null as {
    notice: unknown;
    zoneChange: { prev: string; next: string; home: string } | null;
    settleZoneChange: () => void;
    silenceLeg?: (legId: string) => void;
  } | null,
}));

vi.mock("../../lib/ipc", () => ipc);

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: env.system, depth: "standard", accent: "ink", colorblind: false }),
}));

vi.mock("../../theme/UserTimeContext", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUserTime: () => ({ timeZone: "Europe/London", coords: null, deviceZone: env.deviceZone }),
  useOptionalUserTime: () => env.userTime,
}));

vi.mock("../../theme/timezones", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deviceTimeZoneOrNull: () => "Europe/London",
}));

vi.mock("../../lib/calendarPrefs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readHidden: () => new Set(env.hidden),
  readRunwayWindows: () => env.windows.map((w) => ({ ...w })),
  // What the pop-out's Calendars list writes: kept, and announced as the real one does, so the grid
  // re-reads it.
  writeHidden: (hidden: Set<string>) => {
    env.written.push([...hidden]);
    env.hidden = new Set(hidden);
    window.dispatchEvent(new Event("pm:settings-changed"));
  },
}));

vi.mock("./views/YearView", () => ({
  YearView: ({ events }: { events: CalendarEvent[] }) => {
    env.yearEvents = events;
    return null;
  },
}));

// Month is the real one (jsdom lays out none of its weeks, so its chips can't be looked at), with
// what it was handed kept beside it, as the Year stand-in keeps its own.
vi.mock("./views/MonthView", async (importOriginal) => {
  const real = await importOriginal<typeof import("./views/MonthView")>();
  const { createElement } = await import("react");
  return {
    ...real,
    MonthView: (props: Parameters<typeof real.MonthView>[0]) => {
      env.monthEvents = props.events;
      return createElement(real.MonthView, props);
    },
  };
});

const ME = "gcal:me@x.com";
const PERSONAL = `${ME}:me@x.com`;
const WORK_CAL = `${ME}:work`;

const account: CalendarAccount = {
  id: ME,
  provider: "google",
  email: "me@x.com",
  label: "me@x.com",
  state: "ok",
  last_synced_at: null,
};

function calendar(remote: string, over: Partial<Calendar>): Calendar {
  return {
    id: `${ME}:${remote}`,
    source_id: ME,
    provider: "google",
    remote_id: remote,
    name: remote,
    color: null,
    selected: true,
    is_primary: false,
    quiet: false,
    kind: null,
    access_role: "owner",
    time_zone: "Europe/London",
    default_reminders: [],
    conference_types: [],
    data_owner: null,
    ...over,
  };
}

const overview: CalendarOverview = {
  google_client_configured: true,
  microsoft_client_configured: false,
  accounts: [account],
  calendars: [
    calendar("me@x.com", { name: "Personal", is_primary: true }),
    calendar("work", { name: "Work" }),
  ],
  last_sync: null,
  window_days: 7,
  mirror_start: "2020-01-01T00:00:00Z",
  mirror_end: "2040-01-01T00:00:00Z",
  history_ready: true,
  editing: { [ME]: "on" },
  default_length: {},
  auto_meet: {},
  ask_access: {},
};

const today = dayKey(startOfDay(new Date()));

/** For a describe whose tests open quick create: the clock reads the middle of the hours that are
 *  `today` both here and in London, before 23:00 there. The file gives the device Europe/London, and
 *  the box opens on London's today, or from 23:30 there on tomorrow (the next half hour is 00:00, as
 *  Google's does), while `today` and the fixtures are this machine's. So the box opened on a day the
 *  tests didn't expect when London was past 23:30 (CI at 23:35 UTC, 2026-11-16), and just after
 *  London's midnight on a machine at UTC-10 or further west. Those hours overlap for at least nine
 *  hours on any machine from UTC-12 to UTC+14. Only Date is faked, so waitFor's timers still run.
 *  newEventSeed's own tests cover the rollover. */
function clockMidTodayHereAndInLondon() {
  const london = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const fits = (at: number) => {
    const p = Object.fromEntries(london.formatToParts(at).map((part) => [part.type, part.value]));
    return (
      dayKey(new Date(at)) === today &&
      `${p.year}-${p.month}-${p.day}` === today &&
      `${p.hour}:${p.minute}` < "23:00"
    );
  };
  // Every half hour from 14 hours before today's UTC midnight to 14 after its end.
  const first = Date.parse(`${today}T00:00:00Z`) - 14 * 3_600_000;
  const fitting = Array.from({ length: 105 }, (_, i) => first + i * 1_800_000).filter(fits);
  const at = fitting[Math.floor(fitting.length / 2)];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
  });
  afterEach(() => vi.useRealTimers());
}

const row = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: "e1",
  calendar_id: PERSONAL,
  summary: "Standup",
  description: null,
  location: null,
  start: `${today}T07:00:00`,
  end: `${today}T07:30:00`,
  all_day: false,
  html_link: null,
  uid: "u1",
  // What the list says PM may offer on it (C14): yours, so Edit and Delete, and nobody invited.
  edit_block: null,
  can_delete: true,
  can_respond: false,
  ...over,
});
const standup = row({});

const milestone: Milestone = {
  id: 1,
  project_name: "Garden",
  label: "Plant bulbs",
  due_date: today,
  event_uid: null,
  calendar_linked: false,
  event_missing: false,
  state: null,
  status: null,
  source_type: null,
  external_id: null,
  sort_order: 0,
  madeBy: null,
};

const saved: WriteOutcome = { outcome: "saved", warnings: [], left_behind: [] };

/** The mirror's reads, each answered when the test says (`reads[n]`), or all at once with `rows`. */
let reads: ((rows: CalendarEvent[]) => void)[] = [];
let held = false;
let rows: CalendarEvent[] = [standup];
// What the backend's "a write landed" event calls.
/** Who listens for a landed write: the view, and the list of changes that wait. */
const landedTo = new Set<() => void>();
const writeLanded = () => landedTo.forEach((tell) => tell());
// The global task list as the backend holds it, and what its "tasks changed" event calls.
let tasks: Task[] = [];
let tasksChanged: () => void = () => {};
/** Fires `calendar://overlays-changed`, as the backend does when a mod publishes, pauses or goes. */
let overlaysChanged: () => void = () => {};

// jsdom ships no ResizeObserver; the box and the pickers' popovers build one.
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
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("pm.calendar.view", "agenda");
  // The Agenda opens on the Runway; these suites read its dated list. The Runway's own are below.
  localStorage.setItem("pm.calendar.agendaMode", "list");
  env.system = "daybook";
  env.hidden = new Set();
  env.written = [];
  env.yearEvents = null;
  env.monthEvents = null;
  env.windows = [];
  env.deviceZone = null;
  env.userTime = null;
  reads = [];
  held = false;
  rows = [standup];
  ipc.calendarOverview.mockResolvedValue(overview);
  ipc.listAllCalendarEvents.mockImplementation(() =>
    held ? new Promise<CalendarEvent[]>((r) => reads.push(r)) : Promise.resolve(rows),
  );
  ipc.loadCalendarMonths.mockResolvedValue(0);
  ipc.listAllMilestones.mockResolvedValue([milestone]);
  ipc.getPref.mockResolvedValue(null);
  ipc.calendarOverlays.mockResolvedValue([]);
  ipc.calendarBirthdays.mockResolvedValue({ people: [], asks: [] });
  ipc.moodDays.mockResolvedValue([]);
  ipc.onHealthChanged.mockResolvedValue(() => {});
  ipc.onCalendarOverlaysChanged.mockImplementation((cb: () => void) => {
    overlaysChanged = cb;
    return Promise.resolve(() => {});
  });
  ipc.onCalendarSynced.mockResolvedValue(() => {});
  ipc.onCalendarWriteLanded.mockImplementation((cb: () => void) => {
    landedTo.add(cb);
    return Promise.resolve(() => void landedTo.delete(cb));
  });
  ipc.listHeldDeletes.mockResolvedValue([]);
  ipc.listWaitingCalendarChanges.mockResolvedValue([]);
  ipc.answerWaitingCalendarChange.mockResolvedValue(undefined);
  ipc.onCalendarDeleteSettled.mockResolvedValue(() => {});
  ipc.eventFlags.mockResolvedValue([]);
  // No answer by default: the details pop-up's Project line has its own tests.
  ipc.eventProject.mockReturnValue(new Promise(() => {}));
  ipc.onEventProjectsChanged.mockResolvedValue(() => {});
  ipc.owedMeetings.mockResolvedValue([]);
  ipc.peopleGuestMatches.mockResolvedValue([]);
  ipc.expectedGuests.mockResolvedValue([]);
  // The Repeat row in quick create and the full editor: no ready-made rules, so just its own rows.
  ipc.recurrencePresets.mockResolvedValue([]);
  tasks = [];
  ipc.listTasks.mockImplementation(() => Promise.resolve(tasks));
  ipc.listTaskStacks.mockResolvedValue([]);
  ipc.listArchivedProjects.mockResolvedValue([]);
  ipc.onTasksChanged.mockImplementation((cb: () => void) => {
    tasksChanged = cb;
    return Promise.resolve(() => {});
  });
  ipc.planTask.mockResolvedValue(undefined);
  ipc.reorderTasks.mockResolvedValue(undefined);
  ipc.changeTaskStatus.mockResolvedValue(undefined);
  ipc.listProjects.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

/** The Calendar tab, fresh, once its first reads have landed. `Calendar` mounts it again (the same
 *  module, as switching back to the tab does). The events and the calendars are read side by side:
 *  the rest of those reads, and the effects that rebind the keys to the calendars, are let finish
 *  too, since a key pressed before them would reach a handler with no calendars yet and open
 *  nothing (the source of an occasional failure here). */
async function mount(
  Calendar?: typeof import("./CalendarView").CalendarView,
  props: { onOpenPerson?: (uid: string) => void } = {},
) {
  const View = Calendar ?? (await import("./CalendarView")).CalendarView;
  const onOpenProject = vi.fn();
  const onOpenMod = vi.fn();
  const view = render(<View onOpenProject={onOpenProject} onOpenMod={onOpenMod} {...props} />);
  await screen.findByRole("button", { name: /Standup/ });
  await act(async () => {});
  return { onOpenProject, onOpenMod, unmount: view.unmount, View };
}

/** The top bar's add button, whatever it makes in this view ("+ New task" in the Agenda). Quick create
 *  opens under it and gives focus back to it. */
const addButton = () =>
  within(screen.getByRole("group", { name: "Add" })).getAllByRole("button")[0];
/** What its arrow lists, opened first if it isn't. */
const addMenu = () => {
  if (!screen.queryByRole("group", { name: "More to add" }))
    fireEvent.click(screen.getByRole("button", { name: "More to add" }));
  return within(screen.getByRole("group", { name: "More to add" }));
};
/** The top bar's Options, opened first if it isn't (it stays open while its rows are changed). */
const optionsButton = () => screen.getByRole("button", { name: /Options/ });
const options = () => {
  if (!screen.queryByRole("group", { name: "Options" })) fireEvent.click(optionsButton());
  return within(screen.getByRole("group", { name: "Options" }));
};
/** The Agenda's other layout, from Options. */
const pickLayout = (name: "Runway" | "List") =>
  fireEvent.click(options().getByRole("button", { name }));
const quick = () => screen.getByRole("dialog", { name: "New event" });
const title = () => within(quick()).getByLabelText<HTMLInputElement>("Title");
const ghost = () => document.querySelector<HTMLElement>("[data-draft-event]");
const press = (key: string, shiftKey = false) =>
  act(() => void fireEvent.keyDown(document.body, { key, shiftKey }));

/** Shift+C, and a title typed. */
function quickCreate(summary: string) {
  press("C", true);
  fireEvent.change(title(), { target: { value: summary } });
}

// #1047: PM keeps every event. The view reads the months around the cursor, loads the months after
// the live band as it reaches them, and says so meanwhile; before the band, it says while a
// calendar's history is still downloading.
describe("CalendarView: the whole calendar", () => {
  const now = new Date();
  const monthStartUtc = (months: number) =>
    new Date(Date.UTC(now.getFullYear(), now.getMonth() + months, 1)).toISOString();

  it("reads the months around the cursor, not every event kept", async () => {
    await mount();
    const [range] = ipc.listAllCalendarEvents.mock.calls[0] as [{ from: string; to: string }];
    const from = new Date(range.from);
    const to = new Date(range.to);
    // Eighteen months either side, a day of slack each way.
    expect(to.getTime() - from.getTime()).toBeGreaterThan(36 * 28 * 86_400_000);
    expect(to.getTime() - from.getTime()).toBeLessThan(38 * 31 * 86_400_000);
  });

  it("loads the months after the live band as the view reaches them, and says so meanwhile", async () => {
    // The live band ended a month ago, so the day on show is past it on the 1st too.
    ipc.calendarOverview.mockResolvedValue({ ...overview, mirror_end: monthStartUtc(-1) });
    let answer: (n: number) => void = () => {};
    ipc.loadCalendarMonths.mockImplementation(() => new Promise<number>((r) => (answer = r)));
    await mount();
    // Asked for and said once the calendars are in, a moment after the events on a busy computer.
    expect(await screen.findByText(/Loading these months from your calendars/)).toBeTruthy();
    expect(ipc.loadCalendarMonths).toHaveBeenCalledTimes(1);
    const [from, to] = ipc.loadCalendarMonths.mock.calls[0] as [string, string];
    expect(from).toBe(monthStartUtc(-1));
    expect(new Date(to).getTime()).toBeGreaterThan(new Date(monthStartUtc(2)).getTime());
    await act(async () => answer(3));
    expect(screen.queryByText(/Loading these months/)).toBeNull();
    // A save may have put an event there, so it forgets them, and they load again.
    await act(async () => writeLanded());
    expect(ipc.loadCalendarMonths).toHaveBeenCalledTimes(2);
  });

  it("says when the months after the live band couldn't be loaded", async () => {
    ipc.calendarOverview.mockResolvedValue({ ...overview, mirror_end: monthStartUtc(-1) });
    ipc.loadCalendarMonths.mockRejectedValue(new Error("offline"));
    await mount();
    expect(await screen.findByText(/Couldn't load these months/)).toBeTruthy();
  });

  it("says while older events are still downloading, before the live band", async () => {
    ipc.calendarOverview.mockResolvedValue({
      ...overview,
      mirror_start: monthStartUtc(1),
      history_ready: false,
    });
    await mount();
    expect(screen.getByText(/older events are still downloading/)).toBeTruthy();
  });

  it("says nothing of history once it's in", async () => {
    ipc.calendarOverview.mockResolvedValue({ ...overview, mirror_start: monthStartUtc(1) });
    await mount();
    expect(screen.queryByText(/older events are still downloading/)).toBeNull();
  });

  /** The view's ranged read, answered as Rust does: only the rows touching `[from, to)`. */
  function readByRange() {
    ipc.listAllCalendarEvents.mockImplementation((range: { from?: string; to?: string }) =>
      Promise.resolve(
        rows.filter(
          (e) =>
            (!range.from || new Date(e.end ?? e.start) > new Date(range.from)) &&
            (!range.to || new Date(e.start) < new Date(range.to)),
        ),
      ),
    );
  }
  const pieceOf = (id: string) =>
    [...document.querySelectorAll<HTMLElement>(`[data-piece-of="${id}"]`)].find(
      (el) => el.tabIndex === 0,
    );
  /** Escape closes the details and hands focus to the event's piece, not the sidebar's Search. */
  async function escapeLandsOn(details: HTMLElement, piece: HTMLElement | undefined) {
    expect(piece).toBeDefined();
    await waitFor(() => expect(details.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(details.isConnected).toBe(false);
    expect(document.activeElement).toBe(piece);
  }

  it("shows a search hit: reads around its day and opens its details, once", async () => {
    // The palette's hit, more than two years back, outside the first read: the view moves there,
    // so its read reaches the event, and the event's details open on its Agenda row. The owner then
    // drops the reveal, and nothing jumps again.
    readByRange();
    const year = now.getFullYear() - 2;
    const old = row({
      id: "old",
      summary: "Dentist",
      start: `${year}-01-04T09:00:00`,
      end: `${year}-01-04T09:30:00`,
    });
    rows = [standup, old];
    const onRevealTaken = vi.fn();
    const { CalendarView } = await import("./CalendarView");
    const view = render(<CalendarView onRevealTaken={onRevealTaken} />);
    await screen.findByRole("button", { name: /Standup/ });
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /Dentist/ })).toBeNull();
    view.rerender(<CalendarView reveal={{ event: old, nonce: 1 }} onRevealTaken={onRevealTaken} />);
    const details = await screen.findByRole("dialog", { name: "Dentist" });
    expect(onRevealTaken).toHaveBeenCalledTimes(1);
    await escapeLandsOn(details, pieceOf("old"));
    view.rerender(<CalendarView reveal={null} onRevealTaken={onRevealTaken} />);
    await act(async () => {});
    expect(onRevealTaken).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Dentist" })).toBeNull();
  });

  it("opens a read-only search hit's details on its own piece in Week, focused", async () => {
    // Editing off and no milestone, so nothing drags and no piece carries the drag's id: the jump
    // finds it anyway. Week, since jsdom has no layout for Month to lay its days out by.
    localStorage.setItem("pm.calendar.view", "week");
    ipc.listAllMilestones.mockResolvedValue([]);
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    const year = now.getFullYear() - 2;
    const old = row({
      id: "old",
      summary: "Dentist",
      start: `${year}-03-04T09:00:00`,
      end: `${year}-03-04T09:30:00`,
    });
    rows = [standup, old];
    const { CalendarView } = await import("./CalendarView");
    const view = render(<CalendarView />);
    await screen.findByRole("button", { name: "+ New event" });
    await act(async () => {});
    view.rerender(<CalendarView reveal={{ event: old, nonce: 1 }} />);
    const details = await screen.findByRole("dialog", { name: "Dentist" });
    expect(document.querySelector('[data-event-id="old"]')).toBeNull();
    await escapeLandsOn(details, pieceOf("old"));
  });

  it("lands a hit on the copy the view kept when the event is on two calendars", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    const copy = (id: string, calendar_id: string) =>
      row({
        id,
        calendar_id,
        uid: "u-dentist",
        summary: "Dentist",
        start: `${today}T09:00:00`,
        end: `${today}T09:30:00`,
      });
    rows = [standup, copy("on-personal", PERSONAL), copy("on-work", WORK_CAL)];
    const { CalendarView } = await import("./CalendarView");
    const view = render(<CalendarView />);
    await screen.findByRole("button", { name: "+ New event" });
    await act(async () => {});
    const kept = pieceOf("on-personal") ? "on-personal" : "on-work";
    const other = rows.find((e) => e.uid === "u-dentist" && e.id !== kept)!;
    expect(pieceOf(other.id)).toBeUndefined();
    view.rerender(<CalendarView reveal={{ event: other, nonce: 1 }} />);
    const details = await screen.findByRole("dialog", { name: "Dentist" });
    await escapeLandsOn(details, pieceOf(kept));
  });

  it("lands a hit on its piece in the Terminal look too", async () => {
    // The table of text draws its own lists and tables, which marked no pieces at first.
    localStorage.setItem("pm.calendar.textTable", "true");
    localStorage.setItem("pm.calendar.view", "week");
    const year = now.getFullYear() - 2;
    const old = row({
      id: "old",
      summary: "Dentist",
      start: `${year}-03-04T09:00:00`,
      end: `${year}-03-04T09:30:00`,
    });
    rows = [standup, old];
    const { CalendarView } = await import("./CalendarView");
    const view = render(<CalendarView />);
    await waitFor(() => expect(pieceOf(standup.id)).toBeDefined());
    await act(async () => {});
    view.rerender(<CalendarView reveal={{ event: old, nonce: 1 }} />);
    const details = await screen.findByRole("dialog", { name: "Dentist" });
    await escapeLandsOn(details, pieceOf("old"));
  });
});

// C16a: the box the drag gesture will hold the pointer in (C16b), which the LD1 probe finds by its
// attribute: the swipe's own box, holding the event the view draws.
describe("CalendarView: the grid's box", () => {
  it("marks the swipe's box, around the events, for the drag and its probe", async () => {
    await mount();
    const grids = document.querySelectorAll("[data-calendar-grid]");
    expect(grids).toHaveLength(1);
    expect(grids[0].contains(screen.getByRole("button", { name: /Standup/ }))).toBe(true);
  });
});

// C16b: Day and Week drag once a Google account has editing on. A drop is drawn where it went at once
// (dashed, and not dragged again until Google has it), and another account's copy of the event hides
// until that account's own read catches up, so it never shows at the old time meanwhile.
describe("CalendarView: dragging in Week", () => {
  const cards = (id: string) =>
    document.querySelectorAll<HTMLElement>(`[data-time-body] [data-event-id="${id}"]`);
  // Yours, and the list says its time can change.
  const movable = row({ can_retime: true });
  // A milestone drags with editing off too (its own describe, below): none here.
  beforeEach(() => ipc.listAllMilestones.mockResolvedValue([]));

  it("marks the grid for the drag only where events can be dragged", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    rows = [movable];
    const first = await mount();
    expect(document.querySelector("[data-time-body]")).not.toBeNull();
    // A half-hour card at the unmeasured row height has room for its bottom edge only.
    expect(cards("e1")[0].querySelector('[data-edge="end"]')).not.toBeNull();
    first.unmount();
    // Editing off: the same Week, drawn as it always was.
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    await mount();
    expect(screen.getByRole("button", { name: /Standup/ })).toBeTruthy();
    expect(document.querySelector("[data-time-body], [data-event-id]")).toBeNull();
  });

  it("a drop shows where it went at once, and hides another account's copy meanwhile", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    const copy = row({ id: "e2", calendar_id: WORK_CAL });
    rows = [movable, copy];
    await mount();
    // One occurrence, two copies: one drawn.
    expect(cards("e1")).toHaveLength(1);
    expect(cards("e2")).toHaveLength(0);
    expect(cards("e1")[0].querySelector('[data-edge="end"]')).not.toBeNull();
    const top = parseFloat(cards("e1")[0].style.top);
    const writes = await import("./edit/useEventWrites");
    const from = {
      kind: "timed" as const,
      start: { day: today, min: 420 },
      end: { day: today, min: 450 },
    };
    const to = {
      kind: "timed" as const,
      start: { day: today, min: 540 },
      end: { day: today, min: 570 },
    };
    act(() => void writes.beginMove(writes.dropOf(movable, from, to, false)));
    const moved = cards("e1")[0];
    expect(parseFloat(moved.style.top)).toBeGreaterThan(top);
    expect(moved.className).toContain("opacity-70");
    // "Saving…": no edge to take until it lands.
    expect(moved.querySelectorAll("[data-edge]")).toHaveLength(0);
    // Google has the move on this account; the other account's copy is still at the old time.
    rows = [{ ...movable, start: `${today}T09:00:00`, end: `${today}T09:30:00` }, copy];
    await act(async () => writeLanded());
    expect(cards("e1")).toHaveLength(1);
    expect(cards("e2")).toHaveLength(0);
  });

  // C16c: Month drags on the same terms.
  // jsdom lays out no weeks, so the stream is looked at, not the events in it.
  it("marks Month's weeks for the drag only where events can be dragged", async () => {
    localStorage.setItem("pm.calendar.view", "month");
    rows = [movable];
    const { CalendarView } = await import("./CalendarView");
    const first = render(<CalendarView />);
    await screen.findByRole("button", { name: "+ New event" });
    await act(async () => {});
    expect(document.querySelector('[data-surface="month"]')).not.toBeNull();
    first.unmount();
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    render(<CalendarView />);
    await act(async () => {});
    await act(async () => {});
    expect(document.querySelector("[data-calendar-grid] .overflow-y-auto")).not.toBeNull();
    expect(document.querySelector("[data-surface]")).toBeNull();
  });
});

/** Month draws its weeks only in a pane with a height, which jsdom has not got. For this test alone. */
const layOutMonth = () => {
  const stub = (key: string, value: PropertyDescriptor) => {
    const was = Object.getOwnPropertyDescriptor(Element.prototype, key);
    Object.defineProperty(Element.prototype, key, { configurable: true, ...value });
    onTestFinished(() => {
      if (was) Object.defineProperty(Element.prototype, key, was);
      else delete (Element.prototype as unknown as Record<string, unknown>)[key];
    });
  };
  stub("clientHeight", { get: () => 600 });
  stub("scrollHeight", { get: () => 1_000_000 });
  stub("scrollTo", {
    value(this: Element, o?: ScrollToOptions) {
      if (o?.top !== undefined) this.scrollTop = o.top;
    },
  });
};

// #1362: a milestone's overlay drags to another day, which changes its due date in PM. Its own narrow
// write, never Google's; drawn at once, put back when refused, with the calendar's own Undo.
describe("CalendarView: dragging a milestone", () => {
  // The milestones as the backend holds them, and its rule: only from the date it still has.
  let stored: Milestone[] = [];
  let restore: (() => void)[] = [];
  const stub = (on: object, key: string, value: PropertyDescriptor) => {
    const was = Object.getOwnPropertyDescriptor(on, key);
    Object.defineProperty(on, key, { configurable: true, ...value });
    restore.push(() => {
      if (was) Object.defineProperty(on, key, was);
      else delete (on as Record<string, unknown>)[key];
    });
  };
  beforeEach(() => {
    localStorage.setItem("pm.calendar.view", "week");
    stored = [milestone];
    ipc.listAllMilestones.mockImplementation(() => Promise.resolve(stored.map((m) => ({ ...m }))));
    ipc.moveMilestone.mockImplementation((id: number, from: string, to: string) => {
      const m = stored.find((x) => x.id === id);
      if (!m || m.due_date !== from || m.event_uid) {
        return Promise.reject(new Error("Its date was changed somewhere else meanwhile."));
      }
      stored = stored.map((x) => (x.id === id ? { ...x, due_date: to } : x));
      return Promise.resolve();
    });
    for (const key of ["setPointerCapture", "releasePointerCapture"]) {
      stub(HTMLElement.prototype, key, { value: () => {}, writable: true });
    }
    stub(HTMLElement.prototype, "hasPointerCapture", { value: () => false, writable: true });
  });
  afterEach(() => {
    for (const undo of restore) undo();
    restore = [];
  });

  const place = (el: Element, left: number, top: number, right: number, bottom: number) => {
    el.getBoundingClientRect = () => new DOMRect(left, top, right - left, bottom - top);
  };
  const one = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const bar = () => one('[data-event-id="milestone:1"]');
  /** The Week's days, and where each one's column is: 100 px wide, from x 100, the all-day row at y
   *  50 to 70 and the hours under it. */
  const layOutWeek = () => {
    place(one("[data-calendar-grid]"), 0, 0, 800, 700);
    place(one('[data-surface="band"]'), 100, 50, 800, 70);
    place(one("[data-time-body]"), 0, 100, 800, 700);
    document
      .querySelectorAll('[data-surface="grid"]')
      .forEach((c, i) => place(c, 100 + i * 100, 100, 200 + i * 100, 700));
    const days = one('[data-surface="band"]').dataset.days!.split(",");
    const from = days.indexOf(today);
    const to = from === 6 ? 5 : from + 1;
    return { days, x: (i: number) => 150 + i * 100, from, to, day: days[to] };
  };
  const at = (x: number, y: number) => ({
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: x,
    clientY: y,
  });
  const press = (el: Element, x: number, y: number) =>
    act(() => void fireEvent.pointerDown(el, at(x, y)));
  const letGo = (x: number, y: number) =>
    act(async () => void fireEvent.pointerUp(document.body, at(x, y)));
  /** The pointer moved, and the frame that sees it. */
  const moveTo = (x: number, y: number) =>
    act(async () => {
      fireEvent.pointerMove(document.body, at(x, y));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
  /** The day the milestone's bar is drawn on in Week. */
  const drawnOn = (days: string[]) => days[Math.round(parseFloat(bar().style.left) / (100 / 7))];
  const undoButton = () => screen.queryByRole("button", { name: "Undo moving “Plant bulbs”" });

  it("moves its date along the all-day row, drawn there before PM has saved it, and Undo is the same move back", async () => {
    let save!: () => void;
    const write = ipc.moveMilestone.getMockImplementation()!;
    ipc.moveMilestone.mockImplementationOnce(async (...a: unknown[]) => {
      await new Promise<void>((r) => (save = r));
      return write(...a);
    });
    const { onOpenProject } = await mount();
    const { days, x, from, to, day } = layOutWeek();
    expect(drawnOn(days)).toBe(today);
    expect(bar().querySelector("[data-edge]")).toBeNull();
    press(bar(), x(from), 60);
    await letGo(x(to), 60);
    expect(ipc.moveMilestone.mock.calls).toEqual([[1, today, day]]);
    expect(drawnOn(days)).toBe(day);
    expect(bar().className).toContain("opacity-70");
    expect(undoButton()).toBeNull();
    await act(async () => save());
    expect(drawnOn(days)).toBe(day);
    expect(bar().className).not.toContain("opacity-70");
    expect(screen.getByText(`Moved “Plant bulbs” to ${formatDateOnly(day)}.`)).toBeTruthy();
    // Ctrl+Z, as for an event.
    await act(async () => void fireEvent.keyDown(document.body, { key: "z", ctrlKey: true }));
    expect(ipc.moveMilestone.mock.calls[1]).toEqual([1, day, today]);
    expect(drawnOn(days)).toBe(today);
    expect(screen.getByText(`Moved “Plant bulbs” back to ${formatDateOnly(today)}.`)).toBeTruthy();
    expect(undoButton()).toBeNull();
    expect(onOpenProject).not.toHaveBeenCalled();
  });

  it("over the hours, that column's day counts, and the ghost is an all-day bar", async () => {
    await mount();
    const { x, from, to, day } = layOutWeek();
    press(bar(), x(from), 60);
    await moveTo(x(to), 400);
    expect(one('[data-surface="band"] [data-drag-ghost]').textContent).toContain(
      formatDateOnly(day),
    );
    expect(document.querySelector("[data-time-body] [data-drag-ghost]")).toBeNull();
    await letGo(x(to), 400);
    expect(ipc.moveMilestone.mock.calls).toEqual([[1, today, day]]);
  });

  it("writes nothing on its own day, beside the calendar, or after Escape", async () => {
    await mount();
    const { x, from, to } = layOutWeek();
    press(bar(), x(from), 60);
    await letGo(x(from) + 20, 300);
    press(bar(), x(from), 60);
    await letGo(900, 60);
    press(bar(), x(from), 60);
    await moveTo(x(to), 60);
    act(() => void fireEvent.keyDown(document.body, { key: "Escape" }));
    await letGo(x(to), 60);
    expect(ipc.moveMilestone).not.toHaveBeenCalled();
  });

  it("one an event dates says so by the pointer, and stays", async () => {
    stored = [{ ...milestone, event_uid: "gone", calendar_linked: true, event_missing: true }];
    await mount();
    const { x, from, to } = layOutWeek();
    press(bar(), x(from), 60);
    await moveTo(x(to), 60);
    expect(one("[data-drag-reason]").textContent).toBe(
      "This date comes from a calendar event. Unlink it on the project's page to move it here.",
    );
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    await letGo(x(to), 60);
    expect(ipc.moveMilestone).not.toHaveBeenCalled();
  });

  it("says so when its date changed meanwhile, and draws the one it has now", async () => {
    await mount();
    const { days, x, from, to } = layOutWeek();
    const now = days.findIndex((_, i) => i !== from && i !== to);
    stored = [{ ...milestone, due_date: days[now] }];
    press(bar(), x(from), 60);
    await letGo(x(to), 60);
    expect(
      screen.getByText(
        "“Plant bulbs” wasn't moved. Its date was changed somewhere else meanwhile.",
      ),
    ).toBeTruthy();
    expect(drawnOn(days)).toBe(days[now]);
    expect(undoButton()).toBeNull();
  });

  it("goes back at once when the write fails, before the milestones are read again", async () => {
    await mount();
    const { days, x, from, to } = layOutWeek();
    ipc.moveMilestone.mockRejectedValueOnce(new Error("The store is locked."));
    ipc.listAllMilestones.mockReturnValue(new Promise(() => {}));
    press(bar(), x(from), 60);
    await letGo(x(to), 60);
    expect(screen.getByText("“Plant bulbs” wasn't moved. The store is locked.")).toBeTruthy();
    expect(drawnOn(days)).toBe(today);
  });

  it("draws the new day of one moved in another window, on PM's word that tasks changed", async () => {
    await mount();
    const { days, to, day } = layOutWeek();
    expect(drawnOn(days)).toBe(today);
    stored = [{ ...milestone, due_date: days[to] }];
    await act(async () => tasksChanged());
    expect(drawnOn(days)).toBe(day);
  });

  it("a read that began before the move landed doesn't put the old day back", async () => {
    await mount();
    const { days, x, from, to, day } = layOutWeek();
    const old = stored;
    let answer!: (ms: Milestone[]) => void;
    ipc.listAllMilestones.mockReturnValueOnce(new Promise<Milestone[]>((r) => (answer = r)));
    act(() => void window.dispatchEvent(new Event("focus")));
    // The read the landing starts never answers, so only the early one does.
    ipc.listAllMilestones.mockReturnValue(new Promise(() => {}));
    press(bar(), x(from), 60);
    await letGo(x(to), 60);
    await act(async () => answer(old));
    expect(drawnOn(days)).toBe(day);
  });

  it("drags with no Google account's editing on, when an event still doesn't", async () => {
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    rows = [row({ start: today, end: dayKey(addDays(startOfDay(new Date()), 1)), all_day: true })];
    await mount();
    const { x, from, to, day } = layOutWeek();
    press(one('[data-event-id="e1"]'), x(from), 60);
    await moveTo(x(to), 60);
    expect(document.querySelector("[data-drag-reason], [data-drag-ghost]")).toBeNull();
    await letGo(x(to), 60);
    press(bar(), x(from), 60);
    await letGo(x(to), 60);
    expect(ipc.moveMilestone.mock.calls).toEqual([[1, today, day]]);
  });

  it("a met one moves too, and in Month by its cell", async () => {
    localStorage.setItem("pm.calendar.view", "month");
    stored = [{ ...milestone, state: "met", status: "done" }];
    // Month lays its weeks out only once it has a height, and jumps to today's.
    stub(Element.prototype, "clientHeight", { get: () => 600 });
    stub(Element.prototype, "scrollHeight", { get: () => 1_000_000 });
    stub(Element.prototype, "scrollTo", {
      value(this: Element, o?: ScrollToOptions) {
        if (o?.top !== undefined) this.scrollTop = o.top;
      },
    });
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView />);
    await waitFor(() => expect(bar()).not.toBeNull());
    await act(async () => {});
    const stream = one('[data-surface="month"]');
    place(one("[data-calendar-grid]"), 0, 0, 700, 600);
    place(stream, 0, 0, 700, 600);
    const [y, m, d] = stream.dataset.gridStart!.split("-").map(Number);
    const start = new Date(y, m - 1, d);
    const i = Math.round((startOfDay(new Date()).getTime() - start.getTime()) / 86_400_000);
    const cellY = Math.floor(i / 7) * Number(stream.dataset.weekH) - stream.scrollTop + 20;
    const col = i % 7;
    const other = col === 6 ? 5 : col + 1;
    press(bar(), col * 100 + 50, cellY);
    await letGo(other * 100 + 50, cellY);
    const day = dayKey(addDays(start, i - col + other));
    expect(ipc.moveMilestone.mock.calls).toEqual([[1, today, day]]);
    expect(stored[0]).toMatchObject({ due_date: day, state: "met", status: "done" });
    expect(bar().textContent).toContain("✓ Plant bulbs");
  });
});

describe("CalendarView: a new event", () => {
  clockMidTodayHereAndInLondon();

  // C16 critique C2-M9: a date typed in quick create that the view doesn't show moves the view to
  // it, as Google's does; the box opening on a day already shown moves nothing.
  it("a date typed in quick create off screen moves the week to it", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    await mount();
    const week = (d: Date) => `${formatDateLocal(d)} – ${formatDateLocal(addDays(d, 6))}`;
    const now = startOfWeek(new Date());
    quickCreate("Dentist");
    expect(screen.getByText(week(now))).toBeTruthy();
    const later = addDays(now, 21);
    const date = within(quick()).getByLabelText<HTMLInputElement>("Date");
    date.focus();
    fireEvent.change(date, {
      target: {
        value: `${pad2(later.getDate())}-${pad2(later.getMonth() + 1)}-${later.getFullYear()}`,
      },
    });
    fireEvent.blur(date);
    await act(async () => {});
    expect(screen.getByText(week(later))).toBeTruthy();
    expect(quick()).toBeTruthy();
  });

  // One home, the same in every view: the top bar. The Week and Day grid's corner holds only the
  // time zones.
  it("the add button is in the top bar in every view, once, and not on the grid", async () => {
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView />);
    await screen.findByRole("group", { name: "Calendar view" });
    await act(async () => {});
    for (const [view, label] of [
      ["Week", "+ New event"],
      ["Day", "+ New event"],
      ["Month", "+ New event"],
      ["Year", "+ New event"],
      ["Agenda", "+ New task"],
    ]) {
      fireEvent.click(
        within(screen.getByRole("group", { name: "Calendar view" })).getByRole("button", {
          name: view,
        }),
      );
      expect(addButton()).toBe(screen.getByRole("button", { name: label }));
      expect(screen.getAllByRole("button", { name: /^\+ New/ })).toHaveLength(1);
      expect(addButton().closest("header")).not.toBeNull();
      const grid = document.querySelector<HTMLElement>("[data-calendar-grid]")!;
      expect(within(grid).queryByRole("button", { name: /New/ })).toBeNull();
    }
  });

  // The pop-out and the main window each keep their own copy of the zones: one added in the other
  // window reaches this one through the `storage` event, so this window's next change can't erase it.
  it("a zone added in the other window appears here, and goes when it is removed there", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    await mount();
    const zoneRow = () =>
      screen.getByRole("button", { name: /change time zones|Add a time zone|Zone/ });
    expect(zoneRow().textContent).toContain("+ Zone");
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Kolkata"]));
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pm.calendar.zones" }));
    });
    expect(zoneRow().textContent).toContain("Kolkata");
    // Another key's change leaves it alone.
    localStorage.setItem("pm.calendar.zones", JSON.stringify([]));
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pm.calendar.view" }));
    });
    expect(zoneRow().textContent).toContain("Kolkata");
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "pm.calendar.zones" }));
    });
    expect(zoneRow().textContent).toContain("+ Zone");
  });

  // A webview that never delivers `storage` between windows still catches up when the window is
  // looked at again.
  it("re-reads the zones when the window regains focus", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    await mount();
    const zoneRow = () =>
      screen.getByRole("button", { name: /change time zones|Add a time zone|Zone/ });
    expect(zoneRow().textContent).toContain("+ Zone");
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Kolkata"]));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(zoneRow().textContent).toContain("Kolkata");
  });

  it("Shift+C opens quick create, non-modal, under the add button; c the full editor", async () => {
    await mount();
    press("C", true);
    expect(quick().getAttribute("aria-modal")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(title()));
    fireEvent.click(within(quick()).getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(document.activeElement).toBe(addButton());
    press("c");
    const editor = screen.getByRole("dialog", { name: "New event" });
    expect(editor.getAttribute("aria-modal")).toBe("true");
    expect(within(editor).getByRole("button", { name: "Save" })).toBeTruthy();
  });

  // Atlas, 30-12-2026: with the mouse over nothing, an hour from the next quarter.
  it("Shift+C with the mouse off the grid starts an hour at the next quarter", async () => {
    await mount();
    const from = Date.now();
    press("C", true);
    const quarter = 15 * 60_000;
    const starts = [from, Date.now()].map((t) => (Math.floor(t / quarter) + 1) * quarter);
    const hhmm = (t: number) => {
      const d = new Date(t);
      return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
    };
    const shown = ["Start time", "End time"].map(
      (name) => within(quick()).getByLabelText<HTMLSelectElement>(name).value,
    );
    expect(starts.map((t) => [hhmm(t), hhmm(t + 60 * 60_000)])).toContainEqual(shown);
  });

  // In the Agenda the add button makes a task, so an event is behind its arrow; both its ways of
  // making one do what the keys do, and the box still opens under the button.
  it("New event and Quick event or task in the add menu are c and Shift+C", async () => {
    await mount();
    expect(addButton()).toBe(screen.getByRole("button", { name: "+ New task" }));
    const at = { left: 700, top: 10, right: 800, bottom: 40, width: 100, height: 30 } as DOMRect;
    vi.spyOn(addButton(), "getBoundingClientRect").mockReturnValue(at);
    fireEvent.click(addMenu().getByRole("button", { name: "Quick event or task" }));
    expect(quick().getAttribute("aria-modal")).toBeNull();
    expect(parseFloat(quick().style.top)).toBeGreaterThanOrEqual(at.bottom);
    fireEvent.click(within(quick()).getByRole("button", { name: "Discard" }));
    expect(document.activeElement).toBe(addButton());
    fireEvent.click(addMenu().getByRole("button", { name: "New event" }));
    expect(screen.getByRole("dialog", { name: "New event" }).getAttribute("aria-modal")).toBe(
      "true",
    );
  });

  // The list of rows is open over the calendar, so a letter is for it, not for the view behind it.
  it("the keys stand down while one of the top bar's lists is open", async () => {
    await mount();
    for (const opened of [addMenu, options]) {
      opened();
      press("c");
      press("C", true);
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    }
    press("C", true);
    expect(quick()).toBeTruthy();
  });

  it("with a Google account but nowhere to put an event, the button and its rows say so", async () => {
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    await mount();
    const why = addMenu().getByRole("button", { name: "New event" });
    expect(why.getAttribute("aria-disabled")).toBe("true");
    const reason = document.getElementById(why.getAttribute("aria-describedby")!)!.textContent!;
    expect(reason).not.toBe("");
    fireEvent.click(why);
    expect(screen.queryByRole("dialog")).toBeNull();
    // In the views whose button makes an event, the button says the same, and New task still works.
    fireEvent.click(
      within(screen.getByRole("group", { name: "Calendar view" })).getByRole("button", {
        name: "Month",
      }),
    );
    expect(addButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(addButton());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain(reason);
    fireEvent.click(addMenu().getByRole("button", { name: "New task" }));
    expect(await screen.findByRole("dialog", { name: "New task" })).toBeTruthy();
  });

  it("New time zone… opens the zone menu over the hours, ready to type, and Escape ends on the hours", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    await mount();
    fireEvent.click(addMenu().getByRole("button", { name: "New time zone…" }));
    const menu = screen.getByRole("group", { name: "Time zones" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(menu).getByRole("textbox", { name: "Filter timezones" }),
      ),
    );
    expect(screen.queryByRole("group", { name: "More to add" })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Time zones" })).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("[data-zone-row]"));
  });

  it("New time zone… says when there is no room for another, and isn't offered off the hours", async () => {
    localStorage.setItem("pm.calendar.view", "week");
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Kolkata", "Asia/Tokyo"]));
    await mount();
    const zone = addMenu().getByRole("button", { name: "New time zone…" });
    expect(zone.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(zone.getAttribute("aria-describedby")!)?.textContent).toMatch(
      /^Up to 2 extra time zones/,
    );
    fireEvent.click(zone);
    expect(screen.queryByRole("group", { name: "Time zones" })).toBeNull();
    fireEvent.click(
      within(screen.getByRole("group", { name: "Calendar view" })).getByRole("button", {
        name: "Month",
      }),
    );
    expect(addMenu().queryByRole("button", { name: "New time zone…" })).toBeNull();
  });

  // Quick create's box is non-modal: the grid stays live. A milestone's jump would switch tabs and
  // take the draft with it, and an event's details would be a second box with a second primary
  // button, so a click on any event (the ghost too) goes back to the box instead.
  it("with quick create open, a click on any event comes back to it", async () => {
    const { onOpenProject } = await mount();
    quickCreate("Dentist");
    const drawn = ghost()!;
    expect(drawn.getAttribute("aria-label")).toMatch(/^New event, not saved yet: .*Dentist$/);
    for (const name of [/Plant bulbs · Garden/, /Standup/]) {
      const target = screen.getByRole("button", { name });
      target.focus();
      fireEvent.click(target);
      expect(document.activeElement).toBe(title());
    }
    drawn.focus();
    fireEvent.click(drawn);
    expect(document.activeElement).toBe(title());
    expect(onOpenProject).not.toHaveBeenCalled();
    // No details opened: the one dialog is the box.
    expect(screen.getAllByRole("dialog")).toEqual([quick()]);
    // With the box gone, an overlay's jump is back.
    fireEvent.click(within(quick()).getByRole("button", { name: "Discard" }));
    fireEvent.click(screen.getByRole("button", { name: /Plant bulbs · Garden/ }));
    expect(onOpenProject).toHaveBeenCalledWith("Garden");
  });

  // More options blurs what it reads, so the full editor's focus trap remembers the page, not the
  // box: closing it puts focus back on the add button, as the box's own close would have.
  it("More options and then Cancel gives focus back to the add button", async () => {
    await mount();
    quickCreate("Dentist");
    fireEvent.click(within(quick()).getByRole("button", { name: "More options" }));
    const editor = screen.getByRole("dialog", { name: "New event" });
    expect(editor.getAttribute("aria-modal")).toBe("true");
    expect(within(editor).getByLabelText<HTMLInputElement>("Title").value).toBe("Dentist");
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(addButton());
    expect(ipc.createCalendarEvent).not.toHaveBeenCalled();
  });

  // The save's own read of the mirror (the backend's "a write landed") can begin before its answer,
  // so it may not hold the new row: the ghost stays for a read begun after the save, which closing
  // the box starts. A click on the ghost meanwhile opens nothing: it isn't an event in the calendar.
  it("a saved event's ghost stays until a read begun after the save lands", async () => {
    const { onOpenProject } = await mount();
    quickCreate("Dentist");
    let answer: (o: WriteOutcome) => void = () => {};
    ipc.createCalendarEvent.mockReturnValue(new Promise<WriteOutcome>((r) => (answer = r)));
    held = true;
    fireEvent.keyDown(title(), { key: "Enter" });
    // While it's out, it may be made: never "not saved".
    expect(ghost()!.getAttribute("aria-label")).toMatch(/^New event, saving: .*Dentist$/);
    // The backend's read for the write starts before the answer.
    act(() => writeLanded());
    await act(async () => answer(saved));
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    const drawn = ghost()!;
    expect(drawn.getAttribute("aria-label")).toMatch(/^New event, saved: .*Dentist$/);
    // A click on it opens no details, and jumps nowhere.
    fireEvent.click(drawn);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onOpenProject).not.toHaveBeenCalled();
    // Two reads out: the write's, and the one closing started. The first can't clear the ghost.
    expect(reads).toHaveLength(2);
    const made = row({ id: "e2", uid: "u2", summary: "Dentist", start: `${today}T23:00:00` });
    await act(async () => reads[0]([standup, made]));
    expect(ghost()).not.toBeNull();
    // The newer read lands: the row is the calendar's own now, and the ghost has gone.
    await act(async () => reads[1]([standup, made]));
    expect(ghost()).toBeNull();
    expect(screen.getByRole("button", { name: /Dentist/ }).hasAttribute("data-draft-event")).toBe(
      false,
    );
  });

  // The ghost joins after the hide filter (the box says the calendar is hidden), and only the views
  // that draw it get it: the Year overview and the text tables show what's in the calendar.
  it("the ghost shows on a hidden calendar, and only in the views that draw it", async () => {
    env.hidden = new Set([WORK_CAL]);
    await mount();
    quickCreate("Dentist");
    fireEvent.click(within(quick()).getByRole("button", { name: "Calendar: Personal" }));
    fireEvent.click(screen.getByRole("radio", { name: /^Work/ }), { detail: 1 });
    expect(ghost()?.getAttribute("aria-label")).toMatch(/Dentist$/);
    fireEvent.click(screen.getByRole("button", { name: "Year" }));
    expect(env.yearEvents?.map((e) => e.id)).toContain("e1");
    expect(env.yearEvents?.some((e) => e.summary === "Dentist")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    expect(ghost()).not.toBeNull();
  });

  it("the Terminal look draws no ghost", async () => {
    localStorage.setItem("pm.calendar.textTable", "true");
    await mount();
    quickCreate("Dentist");
    expect(ghost()).toBeNull();
    expect(screen.queryByText("Dentist")).toBeNull();
  });

  // A click in the sidebar switches tabs (a titled box stays through a click), which takes the box
  // with it: back on the calendar, it opens again on the same draft, nothing having been sent.
  it("a titled quick create that went with the tab opens again when the calendar comes back", async () => {
    const first = await mount();
    quickCreate("Dentist");
    first.unmount();
    await act(async () => {});
    await mount(first.View);
    await waitFor(() => expect(title().value).toBe("Dentist"));
    expect(ghost()?.getAttribute("aria-label")).toMatch(/^New event, not saved yet: .*Dentist$/);
    expect(ipc.createCalendarEvent).not.toHaveBeenCalled();
    // Once only: closed, it stays closed the next time.
    fireEvent.click(within(quick()).getByRole("button", { name: "Discard" }));
    cleanup();
    await act(async () => {});
    await mount(first.View);
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
  });
});

// The Calendar tab's guest wiring (#884, C12c review): the editor gets the people already in the
// user's calendars for its guest box, and a delete the backend asks about guests reopens its dialog
// with the backend's numbers and the account Google sends the emails from, not the row's own count.
describe("CalendarView: guests", () => {
  const ann = {
    name: "Ann",
    email: "ann@x.org",
    response: "accepted",
    optional: false,
    organizer: false,
    self: false,
  } as const;

  // A guest PM knows is a link to their record (spec 3.1): the main window opens it, the pop-out
  // Calendar passes its own hand-off to the main window (CalendarWindow), and the details close.
  it("a known guest in the details opens their record through onOpenPerson, and closes them", async () => {
    rows = [row({ id: "e1", uid: "u1", summary: "Standup", attendees: [ann] })];
    ipc.eventGuests.mockResolvedValue({
      known: [{ id: 3, display_name: "Ann Able", email: "ann@x.org" }],
      unknown: [],
    });
    ipc.getPerson.mockResolvedValue({ uid: "0123456789abcdef0123456789abcdef" });
    const onOpenPerson = vi.fn();
    await mount(undefined, { onOpenPerson });
    fireEvent.click(screen.getByRole("button", { name: /Standup/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Open Ann Able" }));
    await waitFor(() =>
      expect(onOpenPerson).toHaveBeenCalledExactlyOnceWith("0123456789abcdef0123456789abcdef"),
    );
    expect(screen.queryByRole("dialog", { name: "Standup" })).toBeNull();
  });

  it("asks nothing about guests where the Calendar can't open a record", async () => {
    rows = [row({ id: "e1", uid: "u1", summary: "Standup", attendees: [ann] })];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /Standup/ }));
    await screen.findByRole("dialog", { name: "Standup" });
    expect(ipc.eventGuests).not.toHaveBeenCalled();
  });

  /** Click the Standup chip, then a button of its details. */
  async function fromPopover(button: "Edit" | "Delete") {
    fireEvent.click(screen.getByRole("button", { name: /Standup/ }));
    fireEvent.click(await screen.findByRole("button", { name: button }));
  }

  it("suggests people from the user's calendars in the editor's guest box", async () => {
    rows = [standup, row({ id: "e2", uid: "u2", summary: "Lunch", attendees: [ann] })];
    const editable: EventForEdit = {
      summary: "Standup",
      location: "",
      description: "",
      time: {
        kind: "timed",
        start_date: today,
        start_time: "07:00",
        start_zone: "Europe/London",
        end_date: today,
        end_time: "07:30",
        end_zone: "Europe/London",
      },
      start_at: `${today}T06:00:00Z`,
      end_at: `${today}T06:30:00Z`,
      show_as: "busy",
      visibility: "default",
      attachments: [],
      html_link: null,
      guests: [],
      guests_can_modify: false,
      guests_can_invite_others: true,
      guests_can_see_other_guests: true,
      guests_omitted: false,
      organizer_email: "me@x.com",
      reminders: { use_default: true, overrides: [] },
      color_id: null,
      label_id: null,
      reply: null,
      organizer_self: true,
      call: null,
      meet_offered: false,
    };
    const load: EditLoad = {
      outcome: "ready",
      session: "s1",
      event: editable,
      permissions: {
        summary: true,
        time: true,
        repeat: true,
        location: true,
        description: true,
        show_as: true,
        visibility: true,
        guests: true,
        reminders: true,
        colour: true,
        meet: false,
        calendar: true,
        delete: true,
        respond: false,
        one_day: false,
        reasons: [],
      },
      seen: null,
      series: null,
    };
    ipc.getCalendarEventForEdit.mockResolvedValue(load);
    await mount();
    await fromPopover("Edit");
    const editor = await screen.findByRole("dialog", { name: "Edit event" });
    const box = await within(editor).findByRole("combobox", { name: "Add guests" });
    fireEvent.change(box, { target: { value: "ann" } });
    const option = within(within(editor).getByRole("listbox", { name: "Suggestions" })).getByRole(
      "option",
    );
    expect(option.textContent).toContain("Ann");
    expect(option.textContent).toContain("ann@x.org");
    // People is asked too (#1224): its row comes first, name over address, once two characters are in.
    ipc.peopleGuestMatches.mockResolvedValue([
      { id: 9, name: "Ada Lovelace", email: "ada@example.com", label: "work", primary: true },
    ]);
    fireEvent.change(box, { target: { value: "ad" } });
    await waitFor(() => expect(ipc.peopleGuestMatches).toHaveBeenCalledWith("ad", 6));
    await waitFor(() =>
      expect(
        within(within(editor).getByRole("listbox", { name: "Suggestions" }))
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toContain("Ada Lovelaceada@example.com · work"),
    );
  });

  // The list decides Delete, as the backend's gate does (C14): a row it marks undeletable (a locked
  // copy, an invitation) offers Edit and no Delete, whatever the webview could guess from the row.
  it("offers Delete only where the list says it can be deleted", async () => {
    rows = [row({ can_delete: false })];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /Standup/ }));
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("reopens a delete the backend asks about guests with its numbers and the sending account", async () => {
    const told: GuestNotice = {
      updated: 1,
      invited: 0,
      removed: 0,
      told_cancelled: 0,
      cancelled: true,
      people: 1,
      emails: 1,
      complete: true,
    };
    ipc.deleteCalendarEvent.mockResolvedValue({
      outcome: "refused",
      result: { outcome: "needs_choice", scope: false, guests: told },
    });
    await mount();
    await fromPopover("Delete");
    const first = screen.getByRole("dialog", { name: "Delete this event?" });
    // The row shows no guests: nothing to ask yet.
    expect(within(first).queryByRole("radio")).toBeNull();
    fireEvent.click(within(first).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("1 guest will be told it's cancelled.")).toBeTruthy();
    const again = screen.getByRole("dialog", { name: "Delete this event?" });
    expect(within(again).getByText("Google sends the emails from me@x.com.")).toBeTruthy();
    expect(
      within(again).getByText(
        "It wasn't deleted. PM found guests who would be told. Choose whether Google emails them.",
      ),
    ).toBeTruthy();
    const del = within(again).getByRole<HTMLButtonElement>("button", { name: "Delete" });
    expect(del.disabled).toBe(true);
    fireEvent.click(within(again).getByRole("radio", { name: /^Send/ }));
    fireEvent.click(del);
    await waitFor(() => expect(ipc.deleteCalendarEvent).toHaveBeenCalledTimes(2));
    expect(ipc.deleteCalendarEvent).toHaveBeenLastCalledWith(
      standup.id,
      expect.anything(),
      null,
      null,
      "all",
      told,
    );
  });
});

// Replying to invitations (#884, C14b): "Going?" in the popover from each copy the user can reply
// from (with both accounts shown, the dedup keeps the organiser's copy, and the invitation's copy
// would otherwise have no surface); the line under someone else's event; the popover reading its
// row afresh; a declined event struck through only when every copy with the user's entry says so;
// and a reply's answer said as a notice once the popover has closed (C14 critique C2-M1).
describe("CalendarView: invitations", () => {
  const own = (email: string, response: string, organizer = false) => ({
    name: null,
    email,
    response,
    optional: false,
    organizer,
    self: true,
  });
  /** Bobby's copy of someone else's invitation, on his main calendar: editable for his own
   *  settings since C14c, and removable from his calendar since C14d. */
  const invite = (response = "needsAction") =>
    row({
      id: "i1",
      edit_block: null,
      can_delete: true,
      can_respond: true,
      organizer_self: false,
      attendees: [own("me@x.com", response)],
    });
  /** The organiser's copy of the same occurrence, on another calendar he can see. */
  const organiser = (response = "accepted") =>
    row({
      id: "o1",
      calendar_id: WORK_CAL,
      can_respond: true,
      organizer_self: true,
      attendees: [own("work", response, true)],
    });
  const chip = () => screen.getByRole("button", { name: /Standup/ });
  /** The event's chip, and not a notice's Undo, which names the event too. */
  const EVENT_CHIP = /^(?!Undo).*Standup/;

  it("offers Going? from every copy of the occurrence, the one shown first, each named", async () => {
    rows = [invite(), organiser()];
    ipc.respondToCalendarEvent.mockResolvedValue(saved);
    await mount();
    fireEvent.click(chip());
    // The organiser's copy is the one shown (it can be deleted); the invitation's is offered too.
    const groups = screen.getAllByRole("group", { name: /^Going\?/ });
    expect(groups).toHaveLength(2);
    expect(groups[0]).toBe(screen.getByRole("group", { name: "Going? Replying for Work." }));
    const personal = screen.getByRole("group", { name: "Going? Replying for Personal." });
    expect(groups[1]).toBe(personal);
    await act(async () => fireEvent.click(within(personal).getByRole("button", { name: "No" })));
    expect(ipc.respondToCalendarEvent).toHaveBeenCalledWith("i1", "no", null, null);
  });

  // C14 §10.2, §10.4: Remove asks, says who hears, and sends no answer about emails; the row goes
  // while Undo stands.
  it("removes an invitation from the popover, after asking", async () => {
    rows = [invite()];
    ipc.deleteCalendarEvent.mockResolvedValue({
      outcome: "held",
      undo_token: "t1",
      undo_seconds: 8,
    });
    await mount();
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    const asked = screen.getByRole("dialog", { name: "Remove “Standup” from your calendar?" });
    expect(within(asked).queryByRole("radio")).toBeNull();
    fireEvent.click(within(asked).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(ipc.deleteCalendarEvent).toHaveBeenCalledTimes(1));
    expect(ipc.deleteCalendarEvent).toHaveBeenCalledWith(
      "i1",
      expect.objectContaining({ removal: true }),
      null,
      null,
      null,
      null,
    );
    expect(await screen.findByText("Removing “Standup”.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: EVENT_CHIP })).toBeNull();
  });

  // A calendar shared with the user is the guest: it declines, not "you". Its question and its
  // notice say so, as the reply strip does.
  it("names a calendar that isn't the account's main one when removing from it", async () => {
    rows = [{ ...invite(), calendar_id: WORK_CAL }];
    ipc.deleteCalendarEvent.mockResolvedValue({
      outcome: "held",
      undo_token: "t1",
      undo_seconds: 8,
    });
    let settle: (settled: DeleteSettled) => void = () => {};
    ipc.onCalendarDeleteSettled.mockImplementation((cb: (settled: DeleteSettled) => void) => {
      settle = cb;
      return Promise.resolve(() => {});
    });
    await mount();
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    const asked = screen.getByRole("dialog", { name: "Remove “Standup” from Work?" });
    expect(asked.textContent).toContain("Google Calendar tells the organiser Work declined.");
    fireEvent.click(within(asked).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Removing “Standup”.")).toBeTruthy();
    act(() =>
      settle({
        undo_token: "t1",
        event_id: "i1",
        result: { outcome: "saved", warnings: [] },
      }),
    );
    expect(await screen.findByText("Removed “Standup” from Work.")).toBeTruthy();
  });

  // Two invited copies: Remove acts on the kept one and the other stays, so it says which, even on
  // a main calendar. A copy on a hidden calendar isn't there to tell it from (L-I4's setup).
  it("names the calendar when another copy of the occurrence is on screen", async () => {
    rows = [invite(), { ...invite(), id: "i2", calendar_id: WORK_CAL }];
    await mount();
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    const asked = screen.getByRole("dialog", { name: "Remove “Standup” from Personal?" });
    expect(asked.textContent).toContain("Google Calendar tells the organiser Personal declined.");
  });

  it("keeps “your calendar” when the other copy is on its way off", async () => {
    rows = [invite(), { ...invite(), id: "i2", calendar_id: WORK_CAL }];
    ipc.deleteCalendarEvent.mockResolvedValue({
      outcome: "held",
      undo_token: "t1",
      undo_seconds: 8,
    });
    await mount();
    const { startDelete } = await import("./edit/useEventWrites");
    await act(() => startDelete(rows[1]));
    fireEvent.click(screen.getByRole("button", { name: EVENT_CHIP }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(
      screen.getByRole("dialog", { name: "Remove “Standup” from your calendar?" }),
    ).toBeTruthy();
  });

  it("keeps “your calendar” when the other copy is on a hidden calendar", async () => {
    env.hidden = new Set([WORK_CAL]);
    rows = [invite(), organiser()];
    await mount();
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(
      screen.getByRole("dialog", { name: "Remove “Standup” from your calendar?" }),
    ).toBeTruthy();
  });

  // C14 critique C1-M5: a removal takes one calendar's copy off. The organiser's copy of the
  // occurrence is still there in Google, so it shows, where a delete would hide every copy. Its
  // reply strip no longer offers the copy on its way off the calendar.
  it("leaves the organiser's copy showing while a removal is held", async () => {
    rows = [invite(), organiser()];
    ipc.deleteCalendarEvent.mockResolvedValue({
      outcome: "held",
      undo_token: "t1",
      undo_seconds: 8,
    });
    await mount();
    const { startDelete } = await import("./edit/useEventWrites");
    await act(() => startDelete(rows[0]));
    fireEvent.click(screen.getByRole("button", { name: EVENT_CHIP }));
    expect(screen.getAllByRole("group", { name: /^Going\?/ })).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Going? Replying for Work." })).toBeTruthy();
  });

  // The same two rows with a delete: every copy goes, as ever.
  it("hides every copy while a delete of your own is held", async () => {
    rows = [organiser(), invite()];
    ipc.deleteCalendarEvent.mockResolvedValue({
      outcome: "held",
      undo_token: "t1",
      undo_seconds: 8,
    });
    await mount();
    const { startDelete } = await import("./edit/useEventWrites");
    await act(() => startDelete(rows[0]));
    expect(screen.queryByRole("button", { name: EVENT_CHIP })).toBeNull();
  });

  // C20 §0.4 item 11: Google fixes the organiser of a birthday or a Gmail event, so its button
  // says Delete, whoever's name is on it, and its delete sends no decline.
  it("a birthday or a Gmail event in someone else's name says Delete", async () => {
    for (const event_type of ["birthday", "fromGmail"]) {
      rows = [{ ...invite(), event_type }];
      await mount();
      fireEvent.click(chip());
      expect(await screen.findByRole("button", { name: "Delete" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
      cleanup();
    }
  });

  it("says under an invitation what the user may still do, and how with editing off", async () => {
    rows = [invite()];
    await mount();
    fireEvent.click(chip());
    expect(
      screen.getByText(
        "Someone else organises this event, so only they can change its title, time, place, description, visibility, guests, video call and calendar. Your reply, notifications, colour and busy or free are yours to change.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("group", { name: "Going?" })).toBeTruthy();
    // C14c: Edit, for the user's own settings. C14d: Delete is Remove.
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    cleanup();
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    await mount();
    fireEvent.click(chip());
    expect(
      screen.getByText(
        "Someone else organises this event. Turn on editing for this account to reply and change your own settings from PM.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("group", { name: /^Going\?/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  // C14c: where the organiser lets guests change it, the line is Google's warning; with no entry of
  // the user's own, it never offers the reply.
  it("says Google's warning where guests may change it, and never a reply it can't send", async () => {
    rows = [row({ ...invite(), guests_can_modify: true })];
    await mount();
    fireEvent.click(chip());
    expect(screen.getByText(A11_NOTE)).toBeTruthy();
    cleanup();
    rows = [row({ ...invite(), can_respond: false, attendees: [] })];
    await mount();
    fireEvent.click(chip());
    expect(
      screen.getByText(
        "Someone else organises this event, so only they can change its title, time, place, description, visibility, guests, video call and calendar. Your notifications, colour and busy or free are yours to change.",
      ),
    ).toBeTruthy();
  });

  // C14 §9.5: an invitation can be changed now (its own settings), so "can be changed" no longer
  // means "yours": the organiser's copy is kept, even one that can't be deleted (locked), over an
  // editable invitation listed first.
  it("keeps the organiser's copy over an editable invitation of the same occurrence", async () => {
    rows = [invite(), row({ ...organiser(), locked: true, can_delete: false })];
    await mount();
    fireEvent.click(chip());
    const groups = screen.getAllByRole("group", { name: /^Going\?/ });
    expect(groups[0]).toBe(screen.getByRole("group", { name: "Going? Replying for Work." }));
    expect(
      screen.getByText(
        "Google has locked this event's title, time, place and description, so PM also keeps it on its calendar.",
      ),
    ).toBeTruthy();
    // An invitation still wins over a copy that can't be changed at all.
    cleanup();
    rows = [row({ ...organiser(), edit_block: "calendar_read_only", can_delete: false }), invite()];
    await mount();
    fireEvent.click(chip());
    expect(screen.getAllByRole("group", { name: /^Going\?/ })[0]).toBe(
      screen.getByRole("group", { name: "Going? Replying for Personal." }),
    );
    // Two invitations' copies rank the same: the first listed is kept.
    for (const [first, name] of [
      [PERSONAL, "Personal"],
      [WORK_CAL, "Work"],
    ] as const) {
      cleanup();
      const other = first === PERSONAL ? WORK_CAL : PERSONAL;
      rows = [
        row({ ...invite(), id: "i1", calendar_id: first }),
        row({ ...invite(), id: "i2", calendar_id: other }),
      ];
      await mount();
      fireEvent.click(chip());
      expect(screen.getAllByRole("group", { name: /^Going\?/ })[0]).toBe(
        screen.getByRole("group", { name: `Going? Replying for ${name}.` }),
      );
    }
  });

  it("after a reply lands, the popover shows it, and the event is struck through", async () => {
    rows = [invite()];
    ipc.respondToCalendarEvent.mockResolvedValue(saved);
    await mount();
    fireEvent.click(chip());
    const dialog = screen.getByRole("dialog", { name: "Standup" });
    expect(dialog.textContent).toContain("no reply");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "No" })));
    // The backend landed Google's copy and says so; the list is read again.
    rows = [invite("declined")];
    await act(async () => writeLanded());
    expect(screen.getByRole("dialog", { name: "Standup" }).textContent).toContain("declined");
    expect(screen.getByRole("button", { name: "No" }).getAttribute("aria-pressed")).toBe("true");
    const struck = screen.getByRole("button", { name: /Standup, declined$/ });
    expect(within(struck).getByText("Standup").className).toContain("line-through");
  });

  // C14 critiques C1-M4, C2-H3: the kept copy may be the organiser's, which the reply doesn't
  // change; Google draws each calendar's copy apart.
  it("strikes a merged event through only when every copy with the user's entry declined", async () => {
    rows = [invite("declined"), organiser("accepted")];
    await mount();
    expect(chip().getAttribute("aria-label") ?? "").not.toMatch(/declined/);
    expect(within(chip()).getByText("Standup").className).not.toContain("line-through");
    cleanup();
    rows = [invite("declined"), organiser("declined")];
    await mount();
    expect(screen.getByRole("button", { name: /Standup, declined$/ })).toBeTruthy();
    // Hiding the organiser's calendar leaves the invitation's copy to say it, and the only one to
    // reply from (on the main calendar, so unnamed).
    cleanup();
    env.hidden = new Set([WORK_CAL]);
    rows = [invite("declined"), organiser("accepted")];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /Standup, declined$/ }));
    expect(screen.getAllByRole("group", { name: /^Going\?/ })).toEqual([
      screen.getByRole("group", { name: "Going?" }),
    ]);
  });

  // Two entries marked as the calendar (an alias): its own address is the user's, as the backend
  // reads it, for the strike-through and for the reply shown.
  it("reads the calendar's own entry when an alias is marked too", async () => {
    rows = [
      row({
        ...invite(),
        attendees: [own("Me+pm@x.com", "declined"), own("ME@x.com", "accepted")],
      }),
    ];
    await mount();
    expect(chip().getAttribute("aria-label") ?? "").not.toMatch(/declined/);
    fireEvent.click(chip());
    expect(screen.getByRole("button", { name: "Yes" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("asks which occurrences first on a repeating invitation", async () => {
    rows = [row({ ...invite(), series_id: "s1", recurring: true })];
    ipc.respondToCalendarEvent.mockResolvedValue(saved);
    // The popover asks how it repeats; PM can't say here.
    ipc.getSeriesSummary.mockResolvedValue(null);
    await mount();
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    expect(screen.getByRole("group", { name: "Reply Yes to which occurrences?" })).toBeTruthy();
    expect(ipc.respondToCalendarEvent).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "All events" })));
    expect(ipc.respondToCalendarEvent).toHaveBeenCalledWith("i1", "yes", null, "all");
  });

  // PR B review round 1: the occurrence clicked kept its own No when Yes went to all events, and
  // its row lands still declined: "Going?" says No, as the guest list and the struck-through chip do.
  it("an occurrence that kept its own answer for all events keeps it in the popover", async () => {
    const declined = () => row({ ...invite("declined"), series_id: "s1", recurring: true });
    rows = [declined()];
    ipc.respondToCalendarEvent.mockResolvedValue({
      outcome: "saved",
      warnings: ["kept_own_reply"],
      left_behind: [today],
    });
    ipc.getSeriesSummary.mockResolvedValue(null);
    await mount();
    fireEvent.click(chip());
    const going = () =>
      ["Yes", "No", "Maybe"].filter(
        (name) => screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true",
      );
    expect(going()).toEqual(["No"]);
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "All events" })));
    expect(ipc.respondToCalendarEvent).toHaveBeenCalledWith("i1", "yes", null, "all");
    expect(going()).toEqual(["No"]);
    rows = [declined()];
    await act(async () => writeLanded());
    expect(screen.getByRole("dialog", { name: "Standup" }).textContent).toContain("declined");
    expect(going()).toEqual(["No"]);
  });

  // PR B review round 2: an all-events reply PM couldn't read back yet may not have reached the
  // occurrence clicked (answered No on its own): "Going?" keeps No, as the guest list and the
  // struck-through chip do, through the next refresh that finds Google kept it.
  it("an all-events reply not read back yet keeps the occurrence's own answer in the popover", async () => {
    const declined = () => row({ ...invite("declined"), series_id: "s1", recurring: true });
    rows = [declined()];
    let synced: () => void = () => {};
    ipc.onCalendarSynced.mockImplementation((cb: () => void) => {
      synced = cb;
      return Promise.resolve(() => {});
    });
    ipc.respondToCalendarEvent.mockResolvedValue({
      outcome: "saved",
      warnings: ["mirror_refresh_pending"],
      left_behind: [],
    });
    ipc.getSeriesSummary.mockResolvedValue(null);
    await mount();
    fireEvent.click(chip());
    const going = () =>
      ["Yes", "No", "Maybe"].filter(
        (name) => screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true",
      );
    fireEvent.click(screen.getByRole("button", { name: "Yes" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "All events" })));
    expect(ipc.respondToCalendarEvent).toHaveBeenCalledWith("i1", "yes", null, "all");
    expect(going()).toEqual(["No"]);
    rows = [declined()];
    await act(async () => synced());
    expect(screen.getByRole("dialog", { name: "Standup" }).textContent).toContain("declined");
    expect(going()).toEqual(["No"]);
  });

  // C14 critiques C1-L7, C2-L7: the text table's agenda (also its Day and Week) and month table.
  it("the Terminal look strikes it through too, and says so", async () => {
    layOutMonth();
    localStorage.setItem("pm.calendar.textTable", "true");
    rows = [invite("declined")];
    await mount();
    const line = screen.getByRole("button", { name: /Standup, declined/ });
    expect(within(line).getByText("Standup").className).toContain("line-through");
    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    const cell = await screen.findByRole("button", { name: /Standup, declined/ });
    expect(within(cell).getByText("Standup").className).toContain("line-through");
  });

  it("a reply that fails after the popover closed shows a notice", async () => {
    rows = [invite()];
    let answer: (o: WriteOutcome) => void = () => {};
    ipc.respondToCalendarEvent.mockReturnValue(new Promise<WriteOutcome>((r) => (answer = r)));
    await mount();
    fireEvent.click(chip());
    fireEvent.click(screen.getByRole("button", { name: "Maybe" }));
    press("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => answer({ outcome: "busy" }));
    expect(
      screen.getByText(
        "Your reply to “Standup”: Google is busy right now. Reply again in a moment.",
      ),
    ).toBeTruthy();
  });
});

// Duplicate (#884, C18c): from the details, the original is read from Google afresh and the full
// editor opens on its copy; closing it puts focus back on the original's chip.
describe("CalendarView: Duplicate", () => {
  const chip = () => screen.getByRole("button", { name: /Standup/ });
  const original: EventForEdit = {
    summary: "Standup",
    location: "Room 2",
    description: "",
    time: {
      kind: "timed",
      start_date: today,
      start_time: "07:00",
      start_zone: "Europe/London",
      end_date: today,
      end_time: "07:30",
      end_zone: "Europe/London",
    },
    start_at: `${today}T06:00:00Z`,
    end_at: `${today}T06:30:00Z`,
    show_as: "busy",
    visibility: "default",
    attachments: [],
    html_link: null,
    guests: [],
    guests_can_modify: false,
    guests_can_invite_others: true,
    guests_can_see_other_guests: true,
    guests_omitted: false,
    organizer_email: "me@x.com",
    reminders: { use_default: true, overrides: [] },
    color_id: null,
    label_id: null,
    reply: null,
    organizer_self: true,
    call: { kind: "meet", name: "Google Meet", join: "https://meet.google.com/x", state: "ready" },
    meet_offered: true,
  };
  const load: EditLoad = {
    outcome: "ready",
    session: "s1",
    event: original,
    permissions: {
      summary: true,
      time: true,
      repeat: true,
      location: true,
      description: true,
      show_as: true,
      visibility: true,
      guests: true,
      reminders: true,
      colour: true,
      meet: true,
      calendar: true,
      delete: true,
      respond: false,
      one_day: false,
      reasons: [],
    },
    seen: null,
    series: null,
  };

  it("opens the full editor on a copy, which says what it leaves out, and focus goes back to the original", async () => {
    // The original has a linked milestone, which stays with it.
    ipc.listAllMilestones.mockResolvedValue([{ ...milestone, event_uid: "u1" }]);
    ipc.getCalendarEventForEdit.mockResolvedValue(load);
    await mount();
    // A click focuses the chip, as the app's webviews do; the details hand focus back to it.
    act(() => chip().focus());
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole("button", { name: "Duplicate" }));
    const editor = await screen.findByRole("dialog", { name: "New event" });
    expect(ipc.getCalendarEventForEdit).toHaveBeenCalledOnce();
    expect(within(editor).getByText("A copy of “Standup”.")).toBeTruthy();
    expect(
      within(editor).getByText("The “Plant bulbs” milestone stays linked to the original."),
    ).toBeTruthy();
    // Personal offers no Meet here, so the note asks for no new call (review round 1 of PR 1).
    expect(within(editor).getByText(COPY_CALL_OFF_NOTE)).toBeTruthy();
    expect(within(editor).getByLabelText<HTMLInputElement>("Title").value).toBe("Standup");
    // On the original's calendar, which takes new events.
    expect(within(editor).getByRole("button", { name: "Calendar: Personal" })).toBeTruthy();
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(ipc.createCalendarEvent).not.toHaveBeenCalled();
    // Critique C2-M9: the copy's editor opened from the copying dialog, which is gone.
    await waitFor(() => expect(document.activeElement).toBe(chip()));
  });

  it("is offered on a calendar that's only read, onto one that takes new events", async () => {
    rows = [row({ calendar_id: `${ME}:holidays` })];
    const withHolidays: CalendarOverview = {
      ...overview,
      calendars: [
        ...overview.calendars,
        calendar("holidays", { name: "Holidays", access_role: "reader" }),
      ],
    };
    ipc.calendarOverview.mockResolvedValue(withHolidays);
    ipc.getCalendarEventForEdit.mockResolvedValue(load);
    await mount();
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole("button", { name: "Duplicate" }));
    const editor = await screen.findByRole("dialog", { name: "New event" });
    // A reader calendar takes no new event: the copy starts where a new one would.
    expect(within(editor).getByRole("button", { name: "Calendar: Personal" })).toBeTruthy();
  });

  it("isn't offered without a calendar to put the copy on", async () => {
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    await mount();
    fireEvent.click(chip());
    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Duplicate" })).toBeNull();
  });

  // Critique C1-L9, review round 1 of PR 1: a copy that starts on a calendar other than the
  // original's (its account has editing off) never invites that calendar to its own event: the
  // calendar organises it.
  it("a copy started on another account's calendar leaves that calendar off its guests", async () => {
    const OTHER = "gcal:other@x.com";
    const theirs: CalendarOverview = {
      ...overview,
      accounts: [...overview.accounts, { ...account, id: OTHER, email: "other@x.com" }],
      calendars: [
        ...overview.calendars,
        {
          ...calendar("other@x.com", { name: "Other", is_primary: true }),
          id: `${OTHER}:other@x.com`,
          source_id: OTHER,
        },
      ],
      editing: { [ME]: "off", [OTHER]: "on" },
    };
    const guest = { name: null, response: null, optional: false, room: false };
    const guests: GuestForEdit[] = [
      { ...guest, email: "me@x.com", organizer: true, self: true },
      { ...guest, email: "other@x.com", organizer: false, self: false },
      { ...guest, email: "b@x.org", organizer: false, self: false },
    ];
    ipc.calendarOverview.mockResolvedValue(theirs);
    ipc.getCalendarEventForEdit.mockResolvedValue({ ...load, event: { ...original, guests } });
    ipc.createCalendarEvent.mockResolvedValue({ outcome: "saved", warnings: [] });
    await mount();
    fireEvent.click(chip());
    fireEvent.click(await screen.findByRole("button", { name: "Duplicate" }));
    const editor = await screen.findByRole("dialog", { name: "New event" });
    expect(within(editor).getByRole("button", { name: "Calendar: Other" })).toBeTruthy();
    fireEvent.click(within(editor).getByRole("button", { name: "Save" }));
    const prompt = await screen.findByRole("dialog", { name: "Send invitation emails to guests?" });
    fireEvent.click(within(prompt).getByRole("radio", { name: /^Don't send/ }));
    fireEvent.click(within(prompt).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(ipc.createCalendarEvent).toHaveBeenCalled());
    const [on, sent] = ipc.createCalendarEvent.mock.calls[0] as [string, NewEventDraft];
    expect(on).toBe(`${OTHER}:other@x.com`);
    expect(sent.guests).toEqual([{ email: "b@x.org", optional: false }]);
  });
});

// Asking for edit access (#884, C20b): the details of an event on a calendar shared with the user to
// view only offer to ask its owner, whom the overview names; the email is the backend's, from PM's
// calendar id alone.
describe("CalendarView: asking a calendar's owner for edit access", () => {
  const SHARED = `${ME}:team@group.calendar.google.com`;
  const shared: CalendarOverview = {
    ...overview,
    calendars: [
      ...overview.calendars,
      calendar("team@group.calendar.google.com", { name: "Team", access_role: "reader" }),
    ],
    ask_access: { [SHARED]: { owner: "boss@x.org", connected: false } },
  };
  const chip = () => screen.getByRole("button", { name: /Standup/ });

  it("the popover of an event on a view-only calendar asks its owner", async () => {
    rows = [row({ calendar_id: SHARED, edit_block: "calendar_read_only", can_delete: false })];
    ipc.calendarOverview.mockResolvedValue(shared);
    ipc.requestCalendarAccess.mockResolvedValue({ outcome: "opened", owner: "boss@x.org" });
    await mount();
    fireEvent.click(chip());
    const dialog = await screen.findByRole("dialog", { name: "Standup" });
    expect(
      within(dialog).getByText(
        /^This calendar is shared with you to view only, so its events can't be changed here\./,
      ),
    ).toBeTruthy();
    await act(async () =>
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Ask boss@x.org for edit access" }),
      ),
    );
    // The calendar's id, and nothing the webview could make up: no address, no link.
    expect(ipc.requestCalendarAccess).toHaveBeenCalledExactlyOnceWith(SHARED);
    expect(within(dialog).getByRole("status").textContent).toBe(
      "PM asked your system to open an email to boss@x.org in your mail app. If nothing opened, write to boss@x.org and ask for “Make changes and see event details”.",
    );
  });

  it("no mail app names the calendar the event is on", async () => {
    rows = [row({ calendar_id: SHARED, edit_block: "calendar_read_only", can_delete: false })];
    ipc.calendarOverview.mockResolvedValue(shared);
    ipc.requestCalendarAccess.mockResolvedValue({ outcome: "no_mail_app", owner: "boss@x.org" });
    await mount();
    fireEvent.click(chip());
    const dialog = await screen.findByRole("dialog", { name: "Standup" });
    await act(async () =>
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Ask boss@x.org for edit access" }),
      ),
    );
    expect(within(dialog).getByRole("status").textContent).toBe(
      "PM couldn't open your mail app. Write to boss@x.org and ask for “Make changes and see event details” on “Team”.",
    );
  });

  it("a connected owner gets how to share it from there, with this account's address", async () => {
    rows = [row({ calendar_id: SHARED, edit_block: "calendar_read_only", can_delete: false })];
    ipc.calendarOverview.mockResolvedValue({
      ...shared,
      ask_access: { [SHARED]: { owner: "boss@x.org", connected: true } },
    });
    await mount();
    fireEvent.click(chip());
    const dialog = await screen.findByRole("dialog", { name: "Standup" });
    expect(within(dialog).queryByRole("button", { name: /^Ask / })).toBeNull();
    expect(dialog.textContent).toContain(
      "boss@x.org is connected to PM too: open Google Calendar as boss@x.org and share this calendar with me@x.com, choosing “Make changes and see event details”.",
    );
  });

  it("offers nothing on a calendar the overview names no owner for", async () => {
    rows = [row({ calendar_id: SHARED, edit_block: "calendar_read_only", can_delete: false })];
    ipc.calendarOverview.mockResolvedValue({ ...shared, ask_access: {} });
    await mount();
    fireEvent.click(chip());
    const dialog = await screen.findByRole("dialog", { name: "Standup" });
    expect(within(dialog).queryByRole("button", { name: /^Ask / })).toBeNull();
    expect(within(dialog).queryAllByRole("status")).toHaveLength(0);
  });

  it("offers nothing on a calendar the overview doesn't list", async () => {
    rows = [row({ calendar_id: SHARED, edit_block: "calendar_read_only", can_delete: false })];
    ipc.calendarOverview.mockResolvedValue({ ...shared, calendars: overview.calendars });
    await mount();
    fireEvent.click(chip());
    const dialog = await screen.findByRole("dialog", { name: "Standup" });
    expect(within(dialog).queryByRole("button", { name: /^Ask / })).toBeNull();
  });
});

// Tasks on the Calendar tab (PA-1/PA-2): the Agenda opens on the Runway, the header switches it to
// the dated list and back, open tasks ride the grids and the list as their own overlay (hidden like
// a calendar), a click on one opens the task editor, and any task write anywhere redraws them.
describe("CalendarView: tasks", () => {
  const task = (over: Partial<Task>): Task => ({
    id: 1,
    title: "Draft the deck",
    why: null,
    project_name: null,
    project_archived: false,
    milestone_id: null,
    event_uid: null,
    do_start: today,
    do_end: null,
    deadline: null,
    deadline_kind: "hard",
    deadline_from: "date",
    effective_deadline: null,
    deadline_missing: false,
    milestone_label: null,
    event_title: null,
    status: "todo",
    completed_at: null,
    lane: "foreground",
    stack_id: null,
    parked: false,
    ordinal: 0,
    source: "user",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    madeBy: null,
    ...over,
  });

  it("opens the Agenda on the Runway, and the header switches it to the list and back", async () => {
    localStorage.removeItem("pm.calendar.agendaMode");
    tasks = [task({})];
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    const board = await screen.findByRole("region", { name: "Today" });
    expect(within(board).getByText("Draft the deck")).toBeTruthy();
    // The board's own root: the header's buttons carry the Runway's help id too.
    expect(board.closest('[data-help="calendar-runway"]')).not.toBeNull();
    // The Runway runs from today: no paging.
    expect(screen.queryByRole("button", { name: "Previous" })).toBeNull();
    expect(screen.getByText("From today")).toBeTruthy();

    pickLayout("List");
    await screen.findByRole("button", { name: /Standup/ });
    expect(screen.queryByRole("region", { name: "Today" })).toBeNull();
    // The board's own root has gone (Options' Layout row carries the Runway's help id too).
    expect(document.querySelector('[data-calendar-grid] [data-help="calendar-runway"]')).toBeNull();
    expect(localStorage.getItem("pm.calendar.agendaMode")).toBe("list");
    pickLayout("Runway");
    await screen.findByRole("region", { name: "Today" });
    expect(localStorage.getItem("pm.calendar.agendaMode")).toBe("runway");
  });

  /** The Agenda on its Runway, once its reads have landed. */
  async function runway() {
    localStorage.removeItem("pm.calendar.agendaMode");
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    const board = await screen.findByRole("region", { name: "Today" });
    await act(async () => {});
    return board;
  }
  /** Another view, from the view switcher. */
  const pickView = (name: string) =>
    fireEvent.click(
      within(screen.getByRole("group", { name: "Calendar view" })).getByRole("button", { name }),
    );
  /** The new-task editor's start day, once it opens; closed again. */
  async function startsOn(): Promise<string> {
    const editor = await screen.findByRole("dialog", { name: "New task" });
    const day = within(editor).getByLabelText<HTMLInputElement>("Start doing it on").value;
    // One editor, not two: the board's own stays closed.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return day;
  }

  it("the Runway's own switches and New window are in the top bar's menus, and gone in the List", async () => {
    tasks = [
      task({ id: 1, status: "done" }),
      task({ id: 2, title: "Send the deck", effective_deadline: today }),
    ];
    // The suite's milestone counts as planned work from today.
    ipc.listAllMilestones.mockResolvedValue([]);
    const board = await runway();
    const header = document.querySelector<HTMLElement>("header")!;
    // The count and next up that once sat up there are gone, from the bar and the board.
    const root = board.closest<HTMLElement>('[data-help="calendar-runway"]')!;
    for (const place of [header, root]) {
      expect(within(place).queryByText(/\d+\/\d+ done/)).toBeNull();
      expect(within(place).queryByText(/Next up/)).toBeNull();
      expect(within(place).queryByRole("progressbar")).toBeNull();
    }
    expect(within(root).queryByRole("button", { name: /New task|New window/ })).toBeNull();
    expect(addMenu().getByRole("button", { name: "New window" })).toBeTruthy();
    expect(options().getByRole("checkbox", { name: "Show events" })).toBeTruthy();

    pickLayout("List");
    await screen.findByRole("button", { name: /Standup/ });
    expect(options().queryByRole("checkbox", { name: "Show events" })).toBeNull();
    expect(addMenu().queryByRole("button", { name: "New window" })).toBeNull();
  });

  it("New task starts today while today is on screen, else on the day the view is on", async () => {
    await mount();
    // The List, whose main part it is.
    fireEvent.click(addButton());
    expect(await startsOn()).toBe(isoToDisplay(today));
    // Month, from behind the arrow: this month has today in it, the next one starts on its own day.
    pickView("Month");
    fireEvent.click(addMenu().getByRole("button", { name: "New task" }));
    expect(await startsOn()).toBe(isoToDisplay(today));
    press("ArrowRight");
    fireEvent.click(addMenu().getByRole("button", { name: "New task" }));
    const n = new Date();
    const next = new Date(n.getFullYear(), n.getMonth() + 1, 1);
    expect((await startsOn()).slice(3)).toBe(`${pad2(next.getMonth() + 1)}-${next.getFullYear()}`);
    // The Runway always runs from today, whatever month the hidden cursor was left on.
    pickView("Agenda");
    pickLayout("Runway");
    await screen.findByRole("region", { name: "Today" });
    fireEvent.click(screen.getByRole("button", { name: "+ New task" }));
    expect(await startsOn()).toBe(isoToDisplay(today));
  });

  it("New task gives focus back to what it was opened from: the button, or its arrow", async () => {
    await runway();
    addButton().focus();
    fireEvent.click(addButton());
    await startsOn();
    expect(document.activeElement).toBe(addButton());
    pickView("Week");
    fireEvent.click(addMenu().getByRole("button", { name: "New task" }));
    await startsOn();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More to add" }));
  });

  it("New window in the add menu and a column's heading open the one dialog", async () => {
    await runway();
    fireEvent.click(addMenu().getByRole("button", { name: "New window" }));
    const fresh = screen.getByRole("dialog", { name: "New window" });
    fireEvent.change(within(fresh).getByLabelText("Name"), { target: { value: "Lisbon" } });
    const end = within(fresh).getByLabelText<HTMLInputElement>("Last day");
    end.focus();
    fireEvent.change(end, { target: { value: isoToDisplay(today) } });
    fireEvent.blur(end);
    fireEvent.click(within(fresh).getByRole("button", { name: "Add window" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("region", { name: "Lisbon" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit the window Lisbon" }));
    const edit = screen.getByRole("dialog", { name: "Edit window" });
    expect(within(edit).getByLabelText<HTMLInputElement>("Name").value).toBe("Lisbon");
    fireEvent.change(within(edit).getByLabelText("Name"), { target: { value: "Porto" } });
    fireEvent.click(within(edit).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("region", { name: "Porto" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Lisbon" })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Edit the window/ })).toHaveLength(1);
  });

  it("the Terminal's Runway opens the same dialog, from the same two places", async () => {
    localStorage.setItem("pm.calendar.textTable", "true");
    const tomorrow = dayKey(addDays(startOfDay(new Date()), 1));
    env.windows = [{ id: "w1", label: "Lisbon", start: tomorrow, end: tomorrow }];
    await runway();
    fireEvent.click(screen.getByRole("button", { name: "Edit the window Lisbon" }));
    const edit = screen.getByRole("dialog", { name: "Edit window" });
    fireEvent.click(within(edit).getByRole("button", { name: /Cancel/ }));
    fireEvent.click(addMenu().getByRole("button", { name: "New window" }));
    expect(screen.getByRole("dialog", { name: "New window" })).toBeTruthy();
  });

  it("a window the other window made shows on the Runway when the settings signal comes, not only on focus", async () => {
    localStorage.removeItem("pm.calendar.agendaMode");
    tasks = [task({})];
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    await screen.findByRole("region", { name: "Today" });
    expect(screen.queryByRole("region", { name: "Lisbon" })).toBeNull();
    env.windows = [{ id: "w1", label: "Lisbon", start: today, end: today }];
    act(() => {
      window.dispatchEvent(new Event("pm:settings-changed"));
    });
    expect(await screen.findByRole("region", { name: "Lisbon" })).toBeTruthy();
  });

  it("a folded column stays folded across Runway to List to Runway", async () => {
    localStorage.removeItem("pm.calendar.agendaMode");
    tasks = [task({})];
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    await screen.findByRole("region", { name: "Today" });
    fireEvent.click(screen.getByRole("button", { name: "Fold Tomorrow" }));
    pickLayout("List");
    await screen.findByRole("button", { name: /Standup/ });
    pickLayout("Runway");
    await screen.findByRole("region", { name: "Today" });
    // The body remounted (its key changed), and the fold came back from storage.
    expect(screen.getByRole("button", { name: "Show Tomorrow" })).toBeTruthy();
  });

  it("draws an open task in the list, and a click on it opens the task editor", async () => {
    tasks = [task({})];
    await mount();
    fireEvent.click(await screen.findByRole("button", { name: /Draft the deck/ }));
    const editor = await screen.findByRole("dialog", { name: "Edit task" });
    expect(within(editor).getByLabelText<HTMLInputElement>("Title").value).toBe("Draft the deck");
    // Not an event: no event details opened, no calendar write wired.
    expect(screen.queryByRole("dialog", { name: "Draft the deck" })).toBeNull();
  });

  it("draws a task with only a deadline as due, and leaves done and parked ones off", async () => {
    tasks = [
      task({ id: 1, title: "Send it", do_start: null, effective_deadline: today }),
      task({ id: 2, title: "Finished", status: "done" }),
      task({ id: 3, title: "Someday", parked: true }),
    ];
    await mount();
    expect(await screen.findByRole("button", { name: /Due: Send it/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Finished/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Someday/ })).toBeNull();
  });

  it("hides the overlay with the Tasks calendar hidden", async () => {
    tasks = [task({})];
    env.hidden = new Set(["pm:tasks"]);
    await mount();
    expect(screen.queryByRole("button", { name: /Draft the deck/ })).toBeNull();
  });

  it("reads the tasks again when any task changes", async () => {
    await mount();
    expect(screen.queryByRole("button", { name: /Draft the deck/ })).toBeNull();
    tasks = [task({})];
    await act(async () => tasksChanged());
    expect(await screen.findByRole("button", { name: /Draft the deck/ })).toBeTruthy();
  });

  it("the Terminal look runs the Runway as text, and its strip says so", async () => {
    localStorage.removeItem("pm.calendar.agendaMode");
    localStorage.setItem("pm.calendar.textTable", "true");
    tasks = [task({})];
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    await screen.findByText("Draft the deck");
    expect(screen.getByText("cal --runway")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^── Today \(\d+\) ▾ ──$/ })).toBeTruthy();
  });

  // R1: the Runway heads its columns with what the calendar shows on their days, read-only.
  // What `calendar_overlays` answers with the Pinboard alone, its entries' ids `<widgetId>:<itemId>`.
  const board = (id: string, label: string) => ({
    source: "pm:pinboard",
    label: "Pinboard",
    tab: "Pinboard",
    entries: [{ id, date: today, label }],
  });
  const pinboard = [board("w1:i1", "Seed order")];
  // Two mods beside it (#1274): one with a tab, and one with none to open.
  const habits = {
    source: "mod:acme.habits",
    label: "Habits",
    tab: "My habits",
    entries: [{ id: "h1", date: today, label: "Run 5k" }],
  };
  const bins = {
    source: "mod:acme.bins",
    label: "Bin days",
    tab: null,
    entries: [{ id: "h1", date: today, label: "Recycling" }],
  };

  it("the Runway's columns show the events and pinboard entries, not the task or milestone overlays", async () => {
    localStorage.removeItem("pm.calendar.agendaMode");
    tasks = [task({})];
    ipc.calendarOverlays.mockResolvedValue(pinboard);
    const View = (await import("./CalendarView")).CalendarView;
    const onOpenMod = vi.fn();
    render(<View onOpenMod={onOpenMod} />);
    const todayCol = await screen.findByRole("region", { name: "Today" });
    const strip = await within(todayCol).findByRole("group", { name: "Events, Today" });
    await within(strip).findByRole("button", { name: /Seed order/ });
    expect(await within(strip).findByRole("button", { name: /Standup/ })).toBeTruthy();
    // The task and the milestone are the board's own cards, not events in the strip.
    expect(within(strip).queryByRole("button", { name: /Draft the deck|Plant bulbs/ })).toBeNull();
    expect(within(todayCol).getByText("Draft the deck")).toBeTruthy();
    expect(within(todayCol).getByRole("button", { name: "◆ Plant bulbs · Garden" })).toBeTruthy();
    // A pinboard entry opens the Pinboard, as it does on the grids.
    fireEvent.click(within(strip).getByRole("button", { name: /Seed order/ }));
    expect(onOpenMod).toHaveBeenCalledWith("mod:atlas.pinboard");
  });

  it("the Runway's events strip honours the hidden calendars and overlays", async () => {
    localStorage.removeItem("pm.calendar.agendaMode");
    tasks = [task({})];
    env.hidden = new Set([PERSONAL, "pm:pinboard", "mod:acme.habits"]);
    ipc.calendarOverlays.mockResolvedValue([...pinboard, habits]);
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    const todayCol = await screen.findByRole("region", { name: "Today" });
    await within(todayCol).findByText("Draft the deck");
    await act(async () => {});
    expect(within(todayCol).queryByRole("group", { name: "Events, Today" })).toBeNull();
    expect(screen.queryByText("Standup")).toBeNull();
    expect(screen.queryByText("Seed order")).toBeNull();
    expect(screen.queryByText(/Run 5k/)).toBeNull();
  });

  it("a mod with forty entries today leaves the person's own events first, and one line for the rest", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `h${i}`, date: today, label: "Run" }));
    ipc.calendarOverlays.mockResolvedValue([...pinboard, { ...habits, entries: many }]);
    const todayCol = await mountForPinboard();
    const strip = await within(todayCol).findByRole("group", { name: "Events, Today" });
    const titles = within(strip)
      .getAllByRole("listitem")
      .map((li) => li.querySelector("[title]")!.getAttribute("title"));
    expect(titles).toEqual([
      "Seed order",
      "Standup",
      ...Array(5).fill("Run · Habits"),
      "35 more from mods: Habits (35)",
    ]);
    expect(
      within(strip)
        .getByText(/35 more/)
        .closest("button"),
    ).toBeNull();
  });

  it("draws every mod's entries, one with a tab to open as a button and one without as plain words", async () => {
    ipc.calendarOverlays.mockResolvedValue([...pinboard, habits, bins]);
    const onOpenMod = vi.fn();
    const todayCol = await mountForPinboard(onOpenMod);
    fireEvent.click(await within(todayCol).findByRole("button", { name: /Run 5k/ }));
    expect(onOpenMod.mock.calls).toEqual([["mod:acme.habits"]]);
    // The two mods use one id for their entries, and each is still its own event.
    const plain = within(todayCol).getByText("Recycling · Bin days");
    expect(plain.closest("button")).toBeNull();
    fireEvent.click(plain);
    expect(onOpenMod).toHaveBeenCalledTimes(1);
  });

  // Every other view that draws a day's entry, in both looks. The Year view draws days, not entries,
  // and the pixel Month needs a measured pane (MonthView.test.tsx has its case).
  it.each([
    ["daybook", "week"],
    ["daybook", "agenda"],
    ["strip", "month"],
    ["strip", "week"],
    ["strip", "agenda"],
  ])("%s %s: an entry with nowhere to go is not a button, beside one that is", async (sys, v) => {
    env.system = sys;
    // "strip" here stands for the text table, which any look may now draw.
    if (v === "month") layOutMonth();
    if (sys === "strip") localStorage.setItem("pm.calendar.textTable", "true");
    localStorage.setItem("pm.calendar.view", v);
    localStorage.setItem("pm.calendar.agendaMode", "list");
    ipc.calendarOverlays.mockResolvedValue([habits, bins]);
    // Nothing else on the day: a Month cell draws only so many chips.
    rows = [];
    ipc.listAllMilestones.mockResolvedValue([]);
    const onOpenMod = vi.fn();
    const View = (await import("./CalendarView")).CalendarView;
    render(<View onOpenMod={onOpenMod} />);
    // Each says whose it is, in every one of these views.
    await screen.findByText("Recycling · Bin days");
    expect(screen.getByText("Run 5k · Habits")).toBeTruthy();
    await act(async () => {});
    const piece = (id: string) =>
      document.querySelector<HTMLElement>(`[data-piece-of="mod:${id}:h1"]`)!;
    const goes = piece("acme.habits");
    expect(goes.getAttribute("role")).toBe("button");
    expect(goes.className).toContain("cursor-pointer");
    const stays = piece("acme.bins");
    expect(stays.getAttribute("role")).toBeNull();
    expect(stays.hasAttribute("tabindex")).toBe(false);
    expect(stays.className).not.toMatch(/cursor-pointer|hover:/);
    fireEvent.click(stays);
    expect(onOpenMod).not.toHaveBeenCalled();
    fireEvent.click(goes);
    expect(onOpenMod).toHaveBeenCalledWith("mod:acme.habits");
  });

  it("an event that is in a mod's list is drawn as the mod's, and its details open the mod", async () => {
    rows = [{ ...standup, uid: "film@google.com", recurring: true, summary: "Film box renews" }];
    ipc.calendarOverlays.mockResolvedValue([
      {
        source: "mod:atlas.finances",
        label: "Finances",
        tab: "Finances",
        entries: [
          { id: "a1:" + today, date: today, label: "Film box: 9.99", twin: standup.calendar_id },
        ],
        events: [{ uid: "film@google.com", key: "a1", title: "Film box" }],
      },
    ]);
    const onOpenMod = vi.fn();
    const todayCol = await mountForPinboard(onOpenMod);
    // Once: the event stands for the entry.
    const drawn = await within(todayCol).findAllByText("Film box: 9.99 · Finances");
    expect(drawn).toHaveLength(1);
    fireEvent.click(drawn[0]);
    // Its details are still those of the person's own event.
    const details = await screen.findByRole("dialog", { name: "Film box renews" });
    expect(within(details).getByText("Film box: 9.99")).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "Open in Finances" }));
    expect(onOpenMod).toHaveBeenCalledWith("mod:atlas.finances");
  });

  it("a repeating event that is in no mod's list can be added to one, from its details", async () => {
    rows = [{ ...standup, recurring: true }];
    const add = vi.fn();
    const View = (await import("./CalendarView")).CalendarView;
    localStorage.removeItem("pm.calendar.agendaMode");
    render(<View addToMod={{ mods: [{ id: "atlas.finances", name: "Finances" }], add }} />);
    const todayCol = await screen.findByRole("region", { name: "Today" });
    fireEvent.click(await within(todayCol).findByRole("button", { name: /Standup/ }));
    const details = await screen.findByRole("dialog", { name: "Standup" });
    fireEvent.click(within(details).getByRole("button", { name: "Add to Finances" }));
    expect(add.mock.calls).toEqual([["atlas.finances", rows[0]]]);
    expect(screen.queryByRole("dialog", { name: "Standup" })).toBeNull();
  });

  it("the pop-out's list has a row for each mod, and a tick hides that mod's entries alone", async () => {
    ipc.calendarOverlays.mockResolvedValue([...pinboard, habits, bins]);
    const View = (await import("./CalendarView")).CalendarView;
    localStorage.removeItem("pm.calendar.agendaMode");
    render(<View rosterInHeader onOpenMod={vi.fn()} />);
    const todayCol = await screen.findByRole("region", { name: "Today" });
    await within(todayCol).findByText("Run 5k · Habits");
    fireEvent.click(screen.getByRole("button", { name: /^Calendars / }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Habits" }));
    expect(env.written).toEqual([["mod:acme.habits"]]);
    expect(within(todayCol).queryByText(/Run 5k/)).toBeNull();
    expect(within(todayCol).getByText("Recycling · Bin days")).toBeTruthy();
    expect(within(todayCol).getByText("Seed order")).toBeTruthy();
  });

  it("reads again when PM says a mod published, was paused or went, with no focus change", async () => {
    ipc.calendarOverlays.mockResolvedValue([habits]);
    const todayCol = await mountForPinboard();
    await within(todayCol).findByText("Run 5k · Habits");
    ipc.calendarOverlays.mockResolvedValue([
      { ...habits, entries: [{ id: "h1", date: today, label: "Rest day" }] },
    ]);
    await act(async () => overlaysChanged());
    expect(within(todayCol).getByText("Rest day · Habits")).toBeTruthy();
    expect(within(todayCol).queryByText(/Run 5k/)).toBeNull();
    // Paused, or uninstalled: no group, so nothing of it is left.
    ipc.calendarOverlays.mockResolvedValue([]);
    await act(async () => overlaysChanged());
    expect(within(todayCol).queryByText(/Rest day/)).toBeNull();
  });

  // K4: the mods' dots come from `calendar_overlays` alone, in the main window and the pop-out (the
  // same component), on mount and on the focus refresh.
  async function mountForPinboard(onOpenMod?: (view: string) => void) {
    localStorage.removeItem("pm.calendar.agendaMode");
    tasks = [task({})];
    const View = (await import("./CalendarView")).CalendarView;
    render(<View onOpenMod={onOpenMod ?? vi.fn()} />);
    const todayCol = await screen.findByRole("region", { name: "Today" });
    await within(todayCol).findByText("Draft the deck");
    await act(async () => {});
    return todayCol;
  }

  it("reads the Pinboard's dots through the command, never the stored board", async () => {
    ipc.calendarOverlays.mockResolvedValue(pinboard);
    // A stored board the old reader would have drawn: it must be ignored.
    ipc.getPref.mockResolvedValue(
      JSON.stringify({
        version: 1,
        widgets: [
          {
            id: "old",
            kind: "timeline",
            items: [{ id: "x", date: today, label: "From the old row" }],
          },
        ],
      }),
    );
    const todayCol = await mountForPinboard();
    expect(await within(todayCol).findByRole("button", { name: /Seed order/ })).toBeTruthy();
    expect(screen.queryByText("From the old row")).toBeNull();
    expect(ipc.calendarOverlays).toHaveBeenCalled();
    expect(ipc.getPref.mock.calls.map((c) => c[0])).not.toContain("pinboard");
  });

  it("an empty answer draws no dots", async () => {
    ipc.calendarOverlays.mockResolvedValue([]);
    await mountForPinboard();
    expect(screen.queryByText("Seed order")).toBeNull();
  });

  it("the focus refresh asks the command again, and a failed read keeps the last dots", async () => {
    ipc.calendarOverlays.mockResolvedValue(pinboard);
    const todayCol = await mountForPinboard();
    await within(todayCol).findByRole("button", { name: /Seed order/ });
    const before = ipc.calendarOverlays.mock.calls.length;

    ipc.calendarOverlays.mockResolvedValue([board("w1:i9", "Moved by the mod")]);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(ipc.calendarOverlays.mock.calls.length).toBeGreaterThan(before);
    await within(todayCol).findByRole("button", { name: /Moved by the mod/ });
    expect(screen.queryByText("Seed order")).toBeNull();

    ipc.calendarOverlays.mockRejectedValue(new Error("locked"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(within(todayCol).getByRole("button", { name: /Moved by the mod/ })).toBeTruthy();
  });

  it("the pop-out Calendar is this same component, so it reads the same command", () => {
    const popout = sources["../../CalendarWindow.tsx"];
    expect(popout).toMatch(/from "\.\/components\/calendar\/CalendarView"/);
    expect(popout).not.toMatch(/getPref|calendarEntries|PINBOARD_PREF_KEY/);
    const view = sources["./CalendarView.tsx"];
    expect(view).toContain("useCalendarOverlays()");
    expect(view).not.toMatch(/PINBOARD_PREF_KEY|getPref\(/);
  });
});

// The keys that page the calendar: ← → everywhere, ↑ ↓ too where the periods run down the screen
// (Month and Year). Elsewhere ↑ ↓ scroll. They stand down behind anything open over the grid.
describe("CalendarView: the paging keys", () => {
  async function mountIn(view: string) {
    localStorage.setItem("pm.calendar.view", view);
    const { CalendarView } = await import("./CalendarView");
    const utils = render(<CalendarView />);
    // The label is the header's, in every look (the text table's strip has no "+ New event").
    await screen.findByTitle("Pick a date");
    await act(async () => {});
    return utils;
  }
  const label = () => screen.getByTitle("Pick a date").textContent ?? "";
  const monthName = (offset: number) => {
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth() + offset, 1).toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });
  };

  it("pages a month with ↓ and ↑ in Month, as ← and → do", async () => {
    await mountIn("month");
    expect(label()).toContain(monthName(0));
    press("ArrowDown");
    expect(label()).toContain(monthName(1));
    press("ArrowUp");
    expect(label()).toContain(monthName(0));
    press("ArrowRight");
    expect(label()).toContain(monthName(1));
    press("ArrowLeft");
    expect(label()).toContain(monthName(0));
  });

  // Atlas, 30-12-2026: the arrow keys abide by how far a side scroll goes. ‹ and › page the screen.
  it("steps Week and Day with ← and → by the days Options sets, and ‹ › by the whole view", async () => {
    localStorage.setItem("pm.calendar.dayCount", "3");
    for (const view of ["week", "day"]) {
      localStorage.removeItem("pm.calendar.swipeDays");
      const { unmount } = await mountIn(view);
      const cursor = () => {
        const [y, m, d] = localStorage.getItem("pm.calendar.cursor")!.split("-").map(Number);
        return Date.UTC(y, m - 1, d) / 86_400_000;
      };
      // The day is written down from the first move on.
      press("ArrowRight");
      press("ArrowLeft");
      const start = cursor();
      press("ArrowRight");
      expect(cursor() - start, view).toBe(1);
      press("ArrowLeft");
      expect(cursor() - start, view).toBe(0);
      // Read at the press, so a change made in Options or Settings needs no telling.
      localStorage.setItem("pm.calendar.swipeDays", "2");
      press("ArrowRight");
      expect(cursor() - start, view).toBe(2);
      localStorage.setItem("pm.calendar.swipeDays", "view");
      press("ArrowLeft");
      expect(cursor() - start, view).toBe(2 - (view === "week" ? 7 : 3));
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(cursor() - start, view).toBe(2);
      unmount();
    }
  });

  // The paging keys take the press for themselves: left alone, ↑ ↓ would also nudge a focused Month or
  // Year scroller natively, on top of the page. A press that stands down stays the page's to ignore.
  it("takes the press it pages with, and leaves one it stands down for", async () => {
    await mountIn("month");
    // fireEvent returns false when the handler called preventDefault.
    for (const key of ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"]) {
      expect(fireEvent.keyDown(document.body, { key }), key).toBe(false);
    }
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      expect(fireEvent.keyDown(field, { key: "ArrowDown" })).toBe(true);
    } finally {
      field.remove();
    }
    const menu = document.createElement("div");
    menu.setAttribute("data-popover-panel", "");
    document.body.appendChild(menu);
    try {
      expect(fireEvent.keyDown(document.body, { key: "ArrowDown" })).toBe(true);
    } finally {
      menu.remove();
    }
  });

  // Atlas: they moved the calendar under stray key presses, and the arrows do the same.
  it("does nothing on j, n, k and p", async () => {
    await mountIn("month");
    for (const key of ["j", "n", "k", "p", "J", "N", "K", "P"]) {
      expect(fireEvent.keyDown(document.body, { key }), key).toBe(true);
      expect(label(), key).toContain(monthName(0));
    }
  });

  it("scrolls the hours with ↑ and ↓ in Day and Week, wherever focus is", async () => {
    for (const view of ["day", "week"]) {
      const { container, unmount } = await mountIn(view);
      const was = label();
      const body = container.querySelector<HTMLElement>("[data-key-scroll]")!;
      const hour = Number(body.dataset.keyScroll);
      expect(hour).toBeGreaterThan(0);
      body.scrollTop = hour * 3;
      expect(fireEvent.keyDown(document.body, { key: "ArrowDown" })).toBe(false);
      expect(body.scrollTop).toBe(hour * 4);
      press("ArrowUp");
      press("ArrowUp");
      expect(body.scrollTop).toBe(hour * 2);
      // Nothing was paged, and a field keeps its own arrows.
      expect(label()).toBe(was);
      const field = document.createElement("input");
      document.body.appendChild(field);
      expect(fireEvent.keyDown(field, { key: "ArrowDown" })).toBe(true);
      field.remove();
      expect(body.scrollTop).toBe(hour * 2);
      unmount();
    }
  });

  it("scrolls the list with ↑ and ↓ in Agenda", async () => {
    localStorage.setItem("pm.calendar.agendaMode", "list");
    const { container } = await mountIn("agenda");
    const body = container.querySelector<HTMLElement>("[data-key-scroll]");
    if (!body) throw new Error("no list");
    press("ArrowDown");
    expect(body.scrollTop).toBeGreaterThan(0);
  });

  // WCAG 2.2 SC 2.1.4: Settings → Accessibility → Keyboard turns the single-letter shortcuts off. The
  // switch is read at the press, so it takes effect without a remount, and the arrows stay.
  it("with single-key shortcuts off, t, c and Shift+C do nothing and the arrows still page", async () => {
    await mountIn("month");
    act(() => writeCharacterShortcuts(false));
    press("ArrowRight");
    expect(label()).toContain(monthName(1));
    for (const key of ["t", "c"]) {
      // Not taken: a press that does something is `preventDefault`ed (`t` is the one that isn't).
      expect(fireEvent.keyDown(document.body, { key }), key).toBe(true);
      expect(label(), key).toContain(monthName(1));
    }
    expect(fireEvent.keyDown(document.body, { key: "C", shiftKey: true })).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    press("ArrowLeft");
    expect(label()).toContain(monthName(0));
    press("ArrowDown");
    expect(label()).toContain(monthName(1));
    // Turned back on, the letters work again with no remount.
    act(() => resetKeyboardPrefs());
    press("t");
    expect(label()).toContain(monthName(0));
    press("c");
    expect(screen.getByRole("dialog", { name: "New event" })).toBeTruthy();
  });

  it("with single-key shortcuts off, the buttons say no letters, and still work", async () => {
    await mountIn("month");
    act(() => writeCharacterShortcuts(false));
    const today = screen.getByRole("button", { name: "Today" });
    const next = screen.getByRole("button", { name: "Next" });
    expect(today.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(next.getAttribute("aria-keyshortcuts")).toBe("ArrowRight ArrowDown");
    fireEvent.click(next);
    expect(label()).toContain(monthName(1));
    fireEvent.click(today);
    expect(label()).toContain(monthName(0));
  });

  it("pages a year with ↓ and ↑ in Year", async () => {
    await mountIn("year");
    const year = new Date().getFullYear();
    expect(label()).toContain(String(year));
    press("ArrowDown");
    expect(label()).toContain(String(year + 1));
    press("ArrowUp");
    press("ArrowUp");
    expect(label()).toContain(String(year - 1));
    press("ArrowDown");
    expect(label()).toContain(String(year));
  });

  it("keeps ↑ and ↓ from paging the Agenda list, and pages the table of text's Month", async () => {
    await mountIn("agenda");
    const was = label();
    press("ArrowDown");
    expect(label()).toBe(was);
    cleanup();
    localStorage.setItem("pm.calendar.textTable", "true");
    await mountIn("month");
    press("ArrowDown");
    expect(label()).toContain(monthName(1));
  });

  it("stands down behind a mini-calendar, a right-click menu or any popover, as clicks do", async () => {
    await mountIn("month");
    // The mini-calendar: a Popover, which is no dialog.
    fireEvent.click(screen.getByTitle("Pick a date"));
    expect(document.querySelector("[data-popover-panel]")).not.toBeNull();
    for (const k of ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"]) {
      press(k);
      expect(label()).toContain(monthName(0));
    }
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.querySelector("[data-popover-panel]")).toBeNull();
    press("ArrowDown");
    expect(label()).toContain(monthName(1));
    // The right-click menu marks its panel the same way: it moves its own focus with the arrows.
    const menu = document.createElement("div");
    menu.setAttribute("data-popover-panel", "");
    document.body.appendChild(menu);
    try {
      press("ArrowDown");
      press("t");
      expect(label()).toContain(monthName(1));
    } finally {
      menu.remove();
    }
    press("ArrowDown");
    expect(label()).toContain(monthName(2));
  });

  it("stands down in a field, with a modifier held, and behind a dialog", async () => {
    await mountIn("month");
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      act(() => void fireEvent.keyDown(field, { key: "ArrowDown" }));
      expect(label()).toContain(monthName(0));
    } finally {
      field.remove();
    }
    act(() => void fireEvent.keyDown(document.body, { key: "ArrowDown", ctrlKey: true }));
    act(() => void fireEvent.keyDown(document.body, { key: "ArrowRight", metaKey: true }));
    expect(label()).toContain(monthName(0));
    // Quick create is a dialog.
    press("C", true);
    await screen.findByRole("dialog", { name: "New event" });
    act(() => void fireEvent.keyDown(document.body, { key: "ArrowDown" }));
    expect(label()).toContain(monthName(0));
  });

  it("has no keys for the Runway, which runs from today", async () => {
    localStorage.removeItem("pm.calendar.agendaMode");
    localStorage.setItem("pm.calendar.view", "agenda");
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView />);
    await screen.findByText("From today");
    await act(async () => {});
    press("j");
    press("ArrowRight");
    press("n");
    // Switched to the list, the cursor is where it was: this month.
    pickLayout("List");
    expect(label()).toContain(monthName(0));
  });
});

// A fling or a held key moves the cursor through many months: what loads, and what the strips say,
// follows it only once it holds still (the first move of a burst at once).
describe("CalendarView: loads follow the cursor once it settles", () => {
  const monthStartUtc = (months: number) => {
    const n = new Date();
    return new Date(Date.UTC(n.getFullYear(), n.getMonth() + months, 1)).toISOString();
  };
  async function mountMonth() {
    localStorage.setItem("pm.calendar.view", "month");
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView />);
    await screen.findByRole("button", { name: "+ New event" });
    await act(async () => {});
  }

  it("makes one load for a burst of months past the live band, not one per month", async () => {
    // The live band ended at the start of this month.
    ipc.calendarOverview.mockResolvedValue({ ...overview, mirror_end: monthStartUtc(0) });
    await mountMonth();
    // The calendars come in a moment after the view on a busy computer.
    await waitFor(() => expect(ipc.loadCalendarMonths).toHaveBeenCalledTimes(1));
    // Six months on, a keystroke each: the first passes at once and asks for what it needs.
    for (let i = 0; i < 6; i++) press("ArrowDown");
    expect(ipc.loadCalendarMonths).toHaveBeenCalledTimes(2);
    // The rest wait for the cursor to hold still, then make one call for where it ended.
    await waitFor(() => expect(ipc.loadCalendarMonths).toHaveBeenCalledTimes(3), { timeout: 2000 });
    const [, to] = ipc.loadCalendarMonths.mock.calls[2] as [string, string];
    expect(new Date(to).getTime()).toBeGreaterThan(new Date(monthStartUtc(7)).getTime());
    await new Promise((r) => setTimeout(r, 400));
    expect(ipc.loadCalendarMonths).toHaveBeenCalledTimes(3);
  });

  it("changes the range hint only after the cursor holds still, the label following at once", async () => {
    // History starts two months back and is still downloading: the hint is for months before it.
    ipc.calendarOverview.mockResolvedValue({
      ...overview,
      mirror_start: monthStartUtc(-2),
      history_ready: false,
    });
    await mountMonth();
    const hint = () => screen.queryByText(/older events are still downloading/);
    expect(hint()).toBeNull();
    // Three months back: the first (a month back) is inside the history and passes at once; the
    // third is before it, and its hint waits.
    for (let i = 0; i < 3; i++) press("ArrowUp");
    const n = new Date();
    expect(screen.getByTitle("Pick a date").textContent).toContain(
      new Date(n.getFullYear(), n.getMonth() - 3, 1).toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      }),
    );
    expect(hint()).toBeNull();
    expect(await screen.findByText(/older events are still downloading/)).toBeTruthy();
  });
});

// Refresh is an icon in the header's corner, so what it does is said in the tab's live region
// (WCAG 4.1.3): the start and the finish. A failure is said by the alert strip.
describe("CalendarView: Refresh", () => {
  const refresh = () => screen.getByRole("button", { name: "Refresh" });

  it("says so in the status region when it starts and when it finishes", async () => {
    let finish: () => void = () => {};
    ipc.syncCalendar.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    await mount();
    fireEvent.click(refresh());
    expect(await screen.findByText(/Refreshing your calendars…/)).toBeTruthy();
    expect(refresh().getAttribute("aria-busy")).toBe("true");
    // A second press while it runs is ignored.
    fireEvent.click(refresh());
    expect(ipc.syncCalendar).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(await screen.findByText(/Calendars refreshed/)).toBeTruthy();
    expect(refresh().getAttribute("aria-busy")).toBeNull();
  });

  it("still shows a failed sync in the alert strip, and does not say it finished", async () => {
    ipc.syncCalendar.mockRejectedValue(new Error("Google can't be reached"));
    await mount();
    fireEvent.click(refresh());
    expect((await screen.findByRole("alert")).textContent).toContain("Google can't be reached");
    expect(screen.queryByText(/Calendars refreshed/)).toBeNull();
    expect(refresh().getAttribute("aria-busy")).toBeNull();
  });
});

// The pop-out has no sidebar, so its view holds the calendar list in the header (`rosterInHeader`);
// the main window keeps the sidebar's and gets no such button.
describe("CalendarView: the calendar list in the header", () => {
  async function mountWith(rosterInHeader: boolean) {
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView rosterInHeader={rosterInHeader} />);
    await screen.findByRole("button", { name: /Standup/ });
    await act(async () => {});
  }

  it("offers Calendars with its count in the pop-out, and not in the main window", async () => {
    await mountWith(true);
    expect(screen.getByRole("button", { name: "Calendars 2/2" })).toBeTruthy();
    cleanup();
    await mountWith(false);
    expect(screen.queryByRole("button", { name: /^Calendars/ })).toBeNull();
  });

  it("ticking a calendar hides its events and writes the hidden set", async () => {
    await mountWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Calendars 2/2" }));
    const list = within(screen.getByRole("group", { name: "Calendars to show" }));
    fireEvent.click(list.getByRole("checkbox", { name: "Personal" }));
    expect(env.written).toEqual([[PERSONAL]]);
    expect(screen.queryByRole("button", { name: /Standup/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Calendars 1/2" })).toBeTruthy();
    // Ticked again: it comes back.
    fireEvent.click(list.getByRole("checkbox", { name: "Personal" }));
    expect(env.written).toEqual([[PERSONAL], []]);
    expect(await screen.findByRole("button", { name: /Standup/ })).toBeTruthy();
  });

  it("follows a change made in the other window, as the sidebar does", async () => {
    await mountWith(true);
    // The other window hid Personal: followStoredPrefs re-reads the store and fires the signal.
    env.hidden = new Set([PERSONAL]);
    act(() => void window.dispatchEvent(new Event("pm:settings-changed")));
    expect(screen.getByRole("button", { name: "Calendars 1/2" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Standup/ })).toBeNull();
  });
});

// What Options can leave out: done items (the Agenda's Runway and List), timed events (All | All-day)
// and the Runway's events. Each is applied to the views' own props, never to what search, the drag
// and a task's link read, and Options says on its button what is left out.
describe("CalendarView: the filters", () => {
  const HIDE = "pm.calendar.agendaHideDone";
  const KINDS = "pm.calendar.eventKinds";
  const EVENTS = "pm.calendar.runwayEvents";
  const at = (daysFromToday: number, time: string) =>
    `${dayKey(addDays(startOfDay(new Date()), daysFromToday))}T${time}`;
  const allDay = (id: string, summary: string, daysFromToday = 0): CalendarEvent =>
    row({
      id,
      summary,
      uid: id,
      all_day: true,
      start: dayKey(addDays(startOfDay(new Date()), daysFromToday)),
      end: dayKey(addDays(startOfDay(new Date()), daysFromToday + 1)),
    });
  const timedRow = (
    id: string,
    summary: string,
    daysFromToday: number,
    from = "09:00:00",
    to = "10:00:00",
  ) => row({ id, summary, uid: id, start: at(daysFromToday, from), end: at(daysFromToday, to) });
  const hour = 3_600_000;
  const iso = (ms: number) => {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
  };
  /** An event running now: an hour ago to an hour ahead. */
  const runningNow = (summary: string) =>
    row({
      id: "running",
      summary,
      uid: "running",
      start: iso(Date.now() - hour),
      end: iso(Date.now() + hour),
    });
  const task = (over: Partial<Task>): Task => ({
    id: 1,
    title: "Draft the deck",
    why: null,
    project_name: null,
    project_archived: false,
    milestone_id: null,
    event_uid: null,
    do_start: today,
    do_end: null,
    deadline: null,
    deadline_kind: "hard",
    deadline_from: "date",
    effective_deadline: null,
    deadline_missing: false,
    milestone_label: null,
    event_title: null,
    status: "todo",
    completed_at: null,
    lane: "foreground",
    stack_id: null,
    parked: false,
    ordinal: 0,
    source: "user",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    madeBy: null,
    ...over,
  });
  /** The Calendar tab, fresh, once its reads have landed: the header is drawn once the calendars
   *  are read, and the events, milestones and tasks land beside them. (Some of these tests leave no
   *  row on screen, so `mount`'s wait for a Standup row can't be the signal.) */
  async function open() {
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    await screen.findByRole("group", { name: "Calendar view" });
    await act(async () => {});
    await act(async () => {});
  }
  /** A view, picked from the view switcher (Options' Hours has a "Day" of its own). */
  const pickView = (name: string) =>
    fireEvent.click(
      within(screen.getByRole("group", { name: "Calendar view" })).getByRole("button", { name }),
    );
  /** Options' Show done, which is off while done items are hidden, and Show events. */
  const showDone = () =>
    options().queryByRole<HTMLInputElement>("checkbox", { name: /^Show done/ })!;
  const showEvents = () =>
    options().queryByRole<HTMLInputElement>("checkbox", { name: "Show events" })!;
  /** What the Options button says is left out, as a screen reader hears it ("Options" when nothing
   *  is), and the number on it. */
  const said = () => optionsButton().getAttribute("aria-label") ?? "Options";
  const badge = () => /\d+/.exec(optionsButton().textContent ?? "")?.[0] ?? null;
  const status = () =>
    screen
      .getAllByRole("status")
      .map((s) => s.textContent)
      .join("|");
  const kinds = () => options().queryByRole("group", { name: "Which events" });
  const kindsButton = (name: string) =>
    within(kinds()!).getByRole<HTMLButtonElement>("button", { name });
  const seen = (summary: RegExp) => screen.queryAllByRole("button", { name: summary }).length > 0;

  describe("Hide done in the List", () => {
    beforeEach(() => {
      // From the 1st of last month, as the List opens after paging back: both days are drawn.
      rows = [
        timedRow("old", "Standup last week", -3),
        runningNow("Standup running"),
        timedRow("later", "Standup tomorrow", 1),
        allDay("yesterday", "Standup holiday", -1),
      ];
    });

    it("drops ended events on every day the List draws, never one running now or later", async () => {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Previous" }));
      expect(seen(/last week/)).toBe(true);
      expect(seen(/holiday/)).toBe(true);
      expect(showDone().checked).toBe(true);
      expect(said()).toBe("Options");
      fireEvent.click(showDone());
      expect(seen(/last week/)).toBe(false);
      expect(seen(/holiday/)).toBe(false);
      expect(seen(/running/)).toBe(true);
      expect(seen(/tomorrow/)).toBe(true);
      // Options says how many it took off the screen, and the tick is said in the live region.
      expect(showDone().checked).toBe(false);
      expect(badge()).toBe("2");
      expect(said()).toBe("Options, 2 done items hidden");
      expect(status()).toContain("2 done items hidden");
      fireEvent.click(showDone());
      expect(seen(/last week/)).toBe(true);
      expect(badge()).toBeNull();
      expect(status()).toContain("Done items shown");
    });

    it("remembers the choice across a remount, and the pop-out reads it when it opens", async () => {
      await open();
      fireEvent.click(showDone());
      expect(localStorage.getItem(HIDE)).toBe("true");
      cleanup();
      await open();
      expect(showDone().checked).toBe(false);
    });

    it("says how many are hidden when nothing is left", async () => {
      rows = [timedRow("old", "Standup last week", -3)];
      // No milestone due today either: the default one would be the List's one row left.
      ipc.listAllMilestones.mockResolvedValue([]);
      localStorage.setItem(HIDE, "true");
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Previous" }));
      expect(
        await screen.findByText(
          "Nothing left in view — 1 done hidden. Tick Show done in Options to see them.",
        ),
      ).toBeTruthy();
    });

    it("takes a met milestone's overlay off the List, never an unmet one", async () => {
      rows = [timedRow("later", "Standup tomorrow", 1)];
      ipc.listAllMilestones.mockResolvedValue([
        { ...milestone, id: 2, label: "Opened", state: "met" },
        {
          ...milestone,
          id: 3,
          label: "Still owed",
          due_date: dayKey(addDays(startOfDay(new Date()), -2)),
        },
      ]);
      localStorage.setItem(HIDE, "true");
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Previous" }));
      expect(screen.queryByText(/Opened/)).toBeNull();
      expect(screen.getByText(/Still owed/)).toBeTruthy();
    });

    it("an overdue task chip and a late milestone are not greyed as if finished, in any view", async () => {
      rows = [timedRow("later", "Standup tomorrow", 1)];
      const twoDaysAgo = dayKey(addDays(startOfDay(new Date()), -2));
      tasks = [
        task({ id: 5, title: "Send the deck", do_start: null, effective_deadline: twoDaysAgo }),
      ];
      ipc.listAllMilestones.mockResolvedValue([
        { ...milestone, id: 3, label: "Still owed", due_date: twoDaysAgo },
        { ...milestone, id: 4, label: "Opened", due_date: twoDaysAgo, state: "met" },
      ]);
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Previous" }));
      const row = (name: RegExp) => screen.getByText(name).closest("li")!;
      expect(row(/Due: Send the deck/).className).not.toContain("opacity-60");
      expect(row(/Still owed/).className).not.toContain("opacity-60");
      // A met milestone still recedes.
      expect(row(/Opened/).className).toContain("opacity-60");
    });
  });

  describe("Hide done on the Runway", () => {
    beforeEach(() => {
      localStorage.removeItem("pm.calendar.agendaMode");
      ipc.listAllMilestones.mockResolvedValue([]);
    });

    it("hides a task done before the Agenda opened, and keeps one ticked since", async () => {
      const doneBefore = task({
        id: 2,
        title: "Done before",
        status: "done",
        completed_at: new Date(Date.now() - 3 * hour).toISOString(),
      });
      tasks = [task({ id: 1, title: "Open one" }), doneBefore];
      // No events: the default Standup (07:00 to 07:30 today) has ended once the clock passes
      // 07:30, and Hide done would count it as well, so this test failed after 07:30.
      rows = [];
      await open();
      const todayCol = await screen.findByRole("region", { name: "Today" });
      expect(within(todayCol).getByText("Done before")).toBeTruthy();
      fireEvent.click(showDone());
      expect(within(todayCol).queryByText("Done before")).toBeNull();
      expect(within(todayCol).getByText("Open one")).toBeTruthy();
      expect(badge()).toBe("1");
      expect(said()).toBe("Options, 1 done item hidden");
      expect(status()).toContain("1 done item hidden");
      // Ticked now, after Hide done went on (the editor's status select or the other window reach
      // it the same way, as a fresh `completed_at`): it stays, struck through, until the toggle flips.
      tasks = [
        task({ id: 1, title: "Open one", status: "done", completed_at: new Date().toISOString() }),
        doneBefore,
      ];
      await act(async () => tasksChanged());
      expect(within(todayCol).getByText("Open one")).toBeTruthy();
      expect(within(todayCol).queryByText("Done before")).toBeNull();
      // A moment on, Show done ticked, then unticked again: the cutoff is fresh, so now both were
      // done before it.
      await act(() => new Promise((r) => setTimeout(r, 5)));
      fireEvent.click(showDone());
      expect(within(todayCol).getByText("Done before")).toBeTruthy();
      fireEvent.click(showDone());
      expect(within(todayCol).queryByText("Open one")).toBeNull();
      expect(within(todayCol).queryByText("Done before")).toBeNull();
    });
    it("drops the strips' events that have ended, keeps the one running now, and counts them", async () => {
      // Noon, so that the event of the day's first minute is over whenever this runs.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(`${today}T12:00:00`));
      onTestFinished(() => void vi.useRealTimers());
      rows = [
        timedRow("old", "Standup earlier", 0, "00:00:00", "00:01:00"),
        runningNow("Standup running"),
      ];
      await open();
      const todayCol = await screen.findByRole("region", { name: "Today" });
      expect(within(todayCol).getByRole("button", { name: /Standup earlier/ })).toBeTruthy();
      fireEvent.click(showDone());
      expect(within(todayCol).queryByRole("button", { name: /Standup earlier/ })).toBeNull();
      expect(within(todayCol).getByRole("button", { name: /Standup running/ })).toBeTruthy();
      // No task is done, so the one hidden is the event.
      expect(badge()).toBe("1");
    });

    it("sits with the layout in Options, in the List too, and in no other view", async () => {
      await open();
      expect(showDone()).not.toBeNull();
      pickLayout("List");
      expect(showDone()).not.toBeNull();
      for (const view of ["Month", "Week", "Day", "Year"]) {
        pickView(view);
        expect(showDone(), view).toBeNull();
      }
    });

    it("General → Reset puts everything back, the Runway's events too, and the open Calendar follows", async () => {
      localStorage.setItem(HIDE, "true");
      localStorage.setItem(KINDS, "all-day");
      localStorage.setItem(EVENTS, "hidden");
      await open();
      expect(showDone().checked).toBe(false);
      expect(showEvents().checked).toBe(false);
      const { resetCalendarFilters } = await import("../../lib/calendarPrefs");
      act(() => resetCalendarFilters());
      expect(showDone().checked).toBe(true);
      expect(showEvents().checked).toBe(true);
      expect(said()).toBe("Options");
      expect(localStorage.getItem(HIDE)).toBe("false");
      expect(localStorage.getItem(KINDS)).toBe("all");
      expect(localStorage.getItem(EVENTS)).toBe("shown");
    });

    // The pop-out and the main window share the keys but each keeps its own state: a Reset or a
    // change in the other window reaches an already-open one through `storage`, or when this window
    // is next focused, so its own next change can't write a stale value back.
    it("follows Show done, Show events and All | All-day changed in the other window", async () => {
      localStorage.setItem("pm.calendar.view", "month");
      await open();
      expect(kindsButton("All").getAttribute("aria-pressed")).toBe("true");
      localStorage.setItem(KINDS, "all-day");
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: KINDS }));
      });
      expect(kindsButton("All-day").getAttribute("aria-pressed")).toBe("true");
      // Another key's change leaves it alone; a focus re-reads it.
      localStorage.setItem(KINDS, "all");
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: "pm.calendar.view" }));
      });
      expect(kindsButton("All-day").getAttribute("aria-pressed")).toBe("true");
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(kindsButton("All").getAttribute("aria-pressed")).toBe("true");
      pickView("Agenda");
      expect(showDone().checked).toBe(true);
      localStorage.setItem(HIDE, "true");
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: HIDE }));
      });
      expect(showDone().checked).toBe(false);
      expect(showEvents().checked).toBe(true);
      localStorage.setItem(EVENTS, "hidden");
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: EVENTS }));
      });
      expect(showEvents().checked).toBe(false);
      localStorage.setItem(EVENTS, "shown");
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(showEvents().checked).toBe(true);
    });

    it("Show events takes every column's events off the Runway, and is remembered", async () => {
      rows = [allDay("holiday", "Standup holiday")];
      await open();
      const strip = () => screen.queryByRole("group", { name: "Events, Today" });
      expect(strip()).not.toBeNull();
      fireEvent.click(showEvents());
      expect(strip()).toBeNull();
      expect(said()).toBe("Options, events hidden");
      expect(localStorage.getItem(EVENTS)).toBe("hidden");
      cleanup();
      await open();
      expect(strip()).toBeNull();
      // The List isn't the Runway's to change.
      pickLayout("List");
      expect(seen(/Standup holiday/)).toBe(true);
      expect(said()).toBe("Options");
      pickLayout("Runway");
      fireEvent.click(showEvents());
      expect(strip()).not.toBeNull();
    });

    it("the Terminal look says it on its strip and leaves the same cards out", async () => {
      localStorage.setItem("pm.calendar.textTable", "true");
      localStorage.setItem(HIDE, "true");
      tasks = [
        task({ id: 1, title: "Open one" }),
        task({
          id: 2,
          title: "Done before",
          status: "done",
          completed_at: new Date(Date.now() - 3 * hour).toISOString(),
        }),
      ];
      await open();
      await screen.findByText("Open one");
      expect(screen.queryByText("Done before")).toBeNull();
      expect(screen.getByText("cal --runway --hide-done")).toBeTruthy();
    });
  });

  describe("All | All-day", () => {
    beforeEach(() => {
      localStorage.setItem("pm.calendar.view", "month");
      rows = [
        allDay("holiday", "Standup holiday"),
        timedRow("lunch", "Standup lunch", 0, "12:00:00", "13:00:00"),
        { ...timedRow("review", "Standup review", 0, "14:00:00", "15:00:00"), uid: "review-uid" },
      ];
      tasks = [task({ id: 5, title: "Draft the deck" })];
      ipc.listAllMilestones.mockResolvedValue([
        { ...milestone, id: 9, label: "Ship it", event_uid: "review-uid" },
      ]);
    });

    /** The summaries Month was last handed. */
    const inMonth = () => (env.monthEvents ?? []).map((e) => e.summary);

    it("Month keeps an all-day bar, a task chip and a milestone's linked timed event, and drops other timed chips", async () => {
      await open();
      expect(inMonth()).toContain("Standup lunch");
      fireEvent.click(kindsButton("All-day"));
      expect(localStorage.getItem(KINDS)).toBe("all-day");
      expect(inMonth()).not.toContain("Standup lunch");
      expect(inMonth()).toContain("Standup holiday");
      // The milestone is drawn as the timed event it links to, so that stays.
      expect(inMonth()).toContain("Standup review");
      expect(inMonth()).toContain("Draft the deck");
    });

    it("Week and Day still show the timed event, and have no such control", async () => {
      localStorage.setItem(KINDS, "all-day");
      await open();
      expect(kinds()).not.toBeNull();
      pickView("Week");
      expect(kinds()).toBeNull();
      expect(seen(/Standup lunch/)).toBe(true);
      pickView("Day");
      expect(kinds()).toBeNull();
      expect(seen(/Standup lunch/)).toBe(true);
      // Still remembered for the views that carry it.
      pickView("Month");
      expect(kindsButton("All-day").getAttribute("aria-pressed")).toBe("true");
    });

    it("is remembered across a remount, and shows in Month, Year and the List", async () => {
      await open();
      fireEvent.click(kindsButton("All-day"));
      cleanup();
      await open();
      expect(kindsButton("All-day").getAttribute("aria-pressed")).toBe("true");
      expect(inMonth()).not.toContain("Standup lunch");
      pickView("Year");
      expect(kinds()).not.toBeNull();
      const inYear = (env.yearEvents ?? []).map((e) => e.summary);
      expect(inYear).toContain("Standup holiday");
      expect(inYear).not.toContain("Standup lunch");
      pickView("Agenda");
      expect(kinds()).not.toBeNull();
    });

    it("ANDs with the Calendars list: a hidden calendar's all-day event stays hidden", async () => {
      localStorage.setItem(KINDS, "all-day");
      env.hidden = new Set([PERSONAL]);
      rows = [
        allDay("holiday", "Standup holiday"),
        { ...allDay("offsite", "Standup offsite"), calendar_id: WORK_CAL },
        { ...timedRow("lunch", "Standup lunch", 0, "12:00:00", "13:00:00"), calendar_id: WORK_CAL },
      ];
      await open();
      expect(inMonth()).toContain("Standup offsite");
      expect(inMonth()).not.toContain("Standup holiday");
      expect(inMonth()).not.toContain("Standup lunch");
    });

    it("the Terminal's month table honours it, and its strip echoes it", async () => {
      layOutMonth();
      localStorage.setItem("pm.calendar.textTable", "true");
      localStorage.setItem(KINDS, "all-day");
      await open();
      expect(screen.queryByText(/lunch/)).toBeNull();
      expect(screen.getAllByText(/holiday/).length).toBeGreaterThan(0);
      expect(screen.getByText("cal --month --all-day")).toBeTruthy();
    });

    it("the List says 'No all-day events in view.' when only timed events are left", async () => {
      localStorage.setItem("pm.calendar.view", "agenda");
      localStorage.setItem(KINDS, "all-day");
      rows = [timedRow("lunch", "Standup lunch", 1, "12:00:00", "13:00:00")];
      tasks = [];
      ipc.listAllMilestones.mockResolvedValue([]);
      await open();
      expect(
        await screen.findByText(
          "No all-day events in view. Change Event kinds in Options to see the rest.",
        ),
      ).toBeTruthy();
    });

    it("on the Runway it thins the strips, and is greyed in place while they're off", async () => {
      localStorage.setItem("pm.calendar.view", "agenda");
      localStorage.removeItem("pm.calendar.agendaMode");
      localStorage.setItem(KINDS, "all-day");
      await open();
      const todayCol = await screen.findByRole("region", { name: "Today" });
      expect(kindsButton("All").disabled).toBe(false);
      expect(within(todayCol).queryByRole("button", { name: /Standup lunch/ })).toBeNull();
      expect(within(todayCol).getByRole("button", { name: /Standup holiday/ })).toBeTruthy();
      fireEvent.click(showEvents());
      expect(kindsButton("All").disabled).toBe(true);
    });

    it("a search hit on a timed event the filter hides still opens its details", async () => {
      localStorage.setItem(KINDS, "all-day");
      const View = (await import("./CalendarView")).CalendarView;
      const lunch = rows[1];
      render(<View reveal={{ event: lunch, nonce: 1 }} />);
      expect(await screen.findByRole("dialog", { name: /Standup lunch/ })).toBeTruthy();
    });

    it("says so when a timed event is saved while All-day hides it", async () => {
      localStorage.setItem(KINDS, "all-day");
      ipc.createCalendarEvent.mockResolvedValue(saved);
      await open();
      press("C", true);
      fireEvent.change(title(), { target: { value: "Dentist" } });
      fireEvent.click(within(quick()).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(status()).toContain("Saved. Timed events are hidden while All-day is on."),
      );
    });
  });
});

// Event | Task in the quick box (Shift+C opens the very box a click or drag on the grid does): a task
// made there is a PM task on the clicked day, shown as the tasks overlay's chip; More options opens
// the one task editor; the box comes back on Task after a tab switch.
describe("CalendarView: Event | Task in quick create", () => {
  const made = (title: string): Task => ({
    id: 9,
    title,
    why: null,
    project_name: null,
    project_archived: false,
    milestone_id: null,
    event_uid: null,
    do_start: today,
    do_end: null,
    deadline: null,
    deadline_kind: "hard",
    deadline_from: "date",
    effective_deadline: null,
    deadline_missing: false,
    milestone_label: null,
    event_title: null,
    status: "todo",
    completed_at: null,
    lane: "foreground",
    stack_id: null,
    parked: false,
    ordinal: 0,
    source: "user",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    madeBy: null,
  });
  // The box's name follows its kind, so these find it on either (they shadow the file's, which are
  // the event's).
  const quick = () => screen.getByRole("dialog", { name: /^New (event|task)$/ });
  const title = () => within(quick()).getByLabelText<HTMLInputElement>("Title");
  const taskSeg = () => within(quick()).getByRole("button", { name: "Task" });
  const said = () => document.querySelector('[role="status"]')?.textContent ?? "";
  clockMidTodayHereAndInLondon();

  it("Shift+C's box has the switch, on Event", async () => {
    await mount();
    press("C", true);
    const group = within(quick()).getByRole("group", { name: "Create" });
    expect(within(group).getByRole("button", { name: "Event" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  /** The next tasks read, held until `release` is called with the list it brings. */
  function holdNextTasksRead() {
    let release: (list: Task[]) => void = () => {};
    let fail: (e: Error) => void = () => {};
    ipc.listTasks.mockImplementationOnce(
      () =>
        new Promise<Task[]>((resolve, reject) => {
          release = resolve;
          fail = reject;
        }),
    );
    return { release: (list: Task[]) => release(list), fail: (e: Error) => fail(e) };
  }
  const savedGhost = () => {
    const g = ghost();
    return g && /^New task, saved: /.test(g.getAttribute("aria-label") ?? "") ? g : null;
  };
  /** The task's real chips (the ghost is a button too, but a draft). */
  const chips = () =>
    screen
      .queryAllByRole("button", { name: /Pay rent/ })
      .filter((el) => !el.hasAttribute("data-draft-event"));
  /** The list's day section the ghost sits in, as its date reads. */
  const ghostDay = () => ghost()?.closest("section")?.textContent ?? "";
  const pickDay = (iso: string) => {
    const day = within(quick()).getByLabelText<HTMLInputElement>("Day");
    // The field commits on blur, so it holds focus while typed into.
    act(() => day.focus());
    fireEvent.change(day, { target: { value: isoToDisplay(iso) } });
    act(() => title().focus());
  };
  /** Save on Task for `Pay rent`, with its tasks read held; returns that hold. */
  async function saveTaskHeld(day?: string) {
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    if (day) pickDay(day);
    ipc.addTask.mockResolvedValue(9);
    const read = holdNextTasksRead();
    fireEvent.keyDown(title(), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The box leaving the DOM is only the commit. The effects that rebind the window's key handler to
    // the calendar without a box open run in the passive flush after it, and a key pressed before
    // that reaches the handler of the box that was open and opens nothing (an occasional failure on
    // a loaded CI runner). Let that flush finish, as `mount` does for the same reason.
    await act(async () => {});
    return read;
  }

  it("a task made from the box lands on its day, leaves no event ghost, and shows as a chip", async () => {
    await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    expect(screen.getByRole("dialog", { name: "New task" })).toBeTruthy();
    // The ghost is the task's chip on the Tasks calendar.
    expect(ghost()?.getAttribute("aria-label")).toMatch(/^New task, not saved yet: .*Pay rent$/);
    ipc.addTask.mockImplementation(() => {
      tasks = [made("Pay rent")];
      return Promise.resolve(9);
    });
    fireEvent.keyDown(title(), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(ipc.addTask).toHaveBeenCalledTimes(1);
    expect(ipc.addTask.mock.calls[0][0]).toMatchObject({
      title: "Pay rent",
      doStart: today,
      doEnd: null,
      deadline: null,
      lane: "foreground",
    });
    expect(ipc.createCalendarEvent).not.toHaveBeenCalled();
    // Once the read lands the chip is there, alone: the ghost never stays beside the real chip.
    await waitFor(() => expect(ghost()).toBeNull());
    await waitFor(() => expect(chips()).toHaveLength(1));
    expect(said()).toBe(`Task added: Pay rent, ${formatDateOnly(today)}.`);
    expect(document.activeElement).toBe(addButton());
  });

  it("keeps a saved task's ghost until the read that follows the save brings its chip", async () => {
    await mount();
    const read = await saveTaskHeld();
    // The box is gone and the read hasn't landed: the task is drawn as a saved ghost, not missing.
    expect(savedGhost()?.getAttribute("aria-label")).toMatch(/^New task, saved: .*Pay rent$/);
    expect(chips()).toHaveLength(0);
    tasks = [made("Pay rent")];
    await act(async () => read.release(tasks));
    // The same update that brings the chip takes the ghost: never both, never neither.
    expect(ghost()).toBeNull();
    expect(chips()).toHaveLength(1);
  });

  it("an older tasks read landing doesn't take the saved ghost: only one begun after the save does", async () => {
    await mount();
    // A read already in flight when the task is saved (a focus refresh, or the write's own event).
    const older = holdNextTasksRead();
    act(() => tasksChanged());
    const read = await saveTaskHeld();
    expect(savedGhost()).not.toBeNull();
    // The older one is superseded by the save's own read and applies nothing; the ghost stays.
    await act(async () => older.release([]));
    expect(savedGhost()).not.toBeNull();
    tasks = [made("Pay rent")];
    await act(async () => read.release(tasks));
    expect(ghost()).toBeNull();
    expect(chips()).toHaveLength(1);
  });

  it("draws the saved ghost on today when the planned day has passed, where the chip will land", async () => {
    await mount();
    const read = await saveTaskHeld("2020-03-04");
    expect(savedGhost()).not.toBeNull();
    expect(ghostDay()).toContain(formatDateLocal(new Date()));
    tasks = [{ ...made("Pay rent"), do_start: "2020-03-04" }];
    await act(async () => read.release(tasks));
    expect(ghost()).toBeNull();
    // The chip is on today too, as the ghost said.
    expect(chips()).toHaveLength(1);
    expect(chips()[0].closest("section")?.textContent).toContain(formatDateLocal(new Date()));
  });

  it("draws the box's own ghost on today for a day that has passed", async () => {
    await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    pickDay("2020-03-04");
    expect(ghost()?.getAttribute("aria-label")).toMatch(/^New task, not saved yet: .*Pay rent$/);
    expect(ghostDay()).toContain(formatDateLocal(new Date()));
  });

  it("draws no saved ghost when Tasks is hidden: nothing would draw the chip", async () => {
    env.hidden = new Set(["pm:tasks"]);
    await mount();
    await saveTaskHeld();
    expect(ghost()).toBeNull();
  });

  it("drops the saved ghost when the read that should bring the chip fails", async () => {
    await mount();
    const read = await saveTaskHeld();
    expect(savedGhost()).not.toBeNull();
    await act(async () => read.fail(new Error("db busy")));
    expect(ghost()).toBeNull();
  });

  it("drops the saved ghost when a new box starts", async () => {
    await mount();
    await saveTaskHeld();
    expect(savedGhost()).not.toBeNull();
    press("C", true);
    expect(screen.getByRole("dialog", { name: "New event" })).toBeTruthy();
    expect(savedGhost()).toBeNull();
  });

  it("never draws a task of an archived project while the archived names are still arriving", async () => {
    let names: (n: string[]) => void = () => {};
    ipc.listArchivedProjects.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          names = resolve;
        }),
    );
    tasks = [{ ...made("Shelved job"), project_name: "Old", do_start: today }];
    const View = (await import("./CalendarView")).CalendarView;
    render(<View />);
    await screen.findByRole("button", { name: /Standup/ });
    await act(async () => {});
    // The tasks read has landed but the archived names haven't: nothing is applied yet.
    expect(screen.queryByRole("button", { name: /Shelved job/ })).toBeNull();
    await act(async () => names(["Old"]));
    expect(screen.queryByRole("button", { name: /Shelved job/ })).toBeNull();
  });

  it("keeps each list's last good value when its own read fails", async () => {
    tasks = [made("Draft the deck")];
    await mount();
    expect(await screen.findByRole("button", { name: /Draft the deck/ })).toBeTruthy();
    ipc.listTasks.mockRejectedValueOnce(new Error("db busy"));
    ipc.listTaskStacks.mockResolvedValueOnce([]);
    act(() => tasksChanged());
    await act(async () => {});
    expect(screen.getByRole("button", { name: /Draft the deck/ })).toBeTruthy();
  });

  it("a task planned on a day that has passed is announced as showing on today", async () => {
    await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    const day = within(quick()).getByLabelText<HTMLInputElement>("Day");
    // The field commits on blur, so it holds focus while typed into.
    act(() => day.focus());
    fireEvent.change(day, { target: { value: isoToDisplay("2020-03-04") } });
    act(() => title().focus());
    ipc.addTask.mockResolvedValue(9);
    fireEvent.keyDown(title(), { key: "Enter" });
    await waitFor(() => expect(said()).toContain("Task added: Pay rent"));
    expect(ipc.addTask.mock.calls[0][0]).toMatchObject({ doStart: "2020-03-04" });
    expect(said()).toBe(
      `Task added: Pay rent, ${formatDateOnly("2020-03-04")}. It shows on today, ${formatDateOnly(today)}, until it's done.`,
    );
  });

  it("a passed day with Tasks hidden doesn't claim the task shows on today", async () => {
    env.hidden = new Set(["pm:tasks"]);
    await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    pickDay("2020-03-04");
    ipc.addTask.mockResolvedValue(9);
    fireEvent.keyDown(title(), { key: "Enter" });
    await waitFor(() => expect(said()).toContain("Task added: Pay rent"));
    expect(said()).toBe(
      `Task added: Pay rent, ${formatDateOnly("2020-03-04")}. Tasks are hidden in your calendar list.`,
    );
    expect(said()).not.toContain("shows on today");
  });

  it("says when Tasks is hidden in the list that the new one won't show", async () => {
    env.hidden = new Set(["pm:tasks"]);
    await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    expect(
      within(quick()).getByText(
        "Tasks are hidden in your calendar list, so the new task won't show until you show Tasks again.",
      ),
    ).toBeTruthy();
    ipc.addTask.mockResolvedValue(9);
    fireEvent.keyDown(title(), { key: "Enter" });
    await waitFor(() => expect(said()).toContain("Tasks are hidden in your calendar list."));
  });

  it("More options on Task opens the task editor on the title and day, and Cancel returns to the add button", async () => {
    await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    fireEvent.click(within(quick()).getByRole("button", { name: "More options" }));
    const editor = await screen.findByRole("dialog", { name: "New task" });
    expect(within(editor).getByLabelText<HTMLInputElement>("Title").value).toBe("Pay rent");
    expect(within(editor).getByLabelText<HTMLInputElement>("Start doing it on").value).toBe(
      isoToDisplay(today),
    );
    // One surface: the box is gone, and nothing was saved.
    expect(screen.getAllByRole("dialog")).toEqual([editor]);
    expect(ghost()).toBeNull();
    expect(ipc.addTask).not.toHaveBeenCalled();
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(addButton());
    expect(ipc.addTask).not.toHaveBeenCalled();
  });

  it("a titled task draft that went with the tab comes back on Task", async () => {
    const first = await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    first.unmount();
    await act(async () => {});
    await mount(first.View);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "New task" })).toBeTruthy());
    expect(title().value).toBe("Pay rent");
    expect(ghost()?.getAttribute("aria-label")).toMatch(/^New task, not saved yet: .*Pay rent$/);
    expect(ipc.addTask).not.toHaveBeenCalled();
    // A new box starts on Event again.
    fireEvent.click(within(quick()).getByRole("button", { name: "Discard" }));
    press("C", true);
    expect(screen.getByRole("dialog", { name: "New event" })).toBeTruthy();
  });

  // The tab's cached overview is what the remounted tab first sees, so editing is turned off on a
  // refresh BEFORE the tab goes, as it would be by the time anyone is back.
  async function editingOffThenLeave(first: Awaited<ReturnType<typeof mount>>) {
    ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    first.unmount();
    await act(async () => {});
  }

  it("a titled task draft isn't dropped when no calendar can take events: the task editor opens on it", async () => {
    const first = await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    await editingOffThenLeave(first);
    await mount(first.View);
    const editor = await screen.findByRole("dialog", { name: "New task" });
    expect(within(editor).getByLabelText<HTMLInputElement>("Title").value).toBe("Pay rent");
    expect(ipc.addTask).not.toHaveBeenCalled();
    // Nothing was made from it: Cancel ends it, and focus lands somewhere on the tab, not the page.
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).not.toBe(document.body);
    expect(
      document.querySelector('[data-help="calendar-view"]')?.contains(document.activeElement),
    ).toBe(true);
  });

  it("with no Google account at all, so nothing that makes an event, focus still lands on the add button", async () => {
    const first = await mount();
    quickCreate("Pay rent");
    fireEvent.click(taskSeg());
    ipc.calendarOverview.mockResolvedValue({
      ...overview,
      accounts: [],
      calendars: [],
      editing: {},
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    first.unmount();
    await act(async () => {});
    const View = first.View;
    render(<View onOpenProject={vi.fn()} onOpenMod={vi.fn()} />);
    const editor = await screen.findByRole("dialog", { name: "New task" });
    expect(screen.queryByRole("button", { name: "+ New event" })).toBeNull();
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // It is there with or without an account, so focus never falls to the page.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ New task" }));
    expect(addButton()).toBe(document.activeElement);
  });

  it("an event draft is kept, with a word to say so, until a calendar can take events again", async () => {
    const first = await mount();
    quickCreate("Dentist");
    await editingOffThenLeave(first);
    const second = await mount(first.View);
    // Not opened, not lost: the polite live region says it is kept.
    expect(screen.queryByRole("dialog")).toBeNull();
    const allSaid = [...document.querySelectorAll('[role="status"]')].map((e) => e.textContent);
    expect(allSaid).toContain("Your unsent event draft is kept until a calendar can take events.");
    // Editing back on, back on the tab: the box opens on the draft.
    second.unmount();
    ipc.calendarOverview.mockResolvedValue(overview);
    cleanup();
    await act(async () => {});
    await mount(first.View);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "New event" })).toBeTruthy());
    expect(title().value).toBe("Dentist");
  });

  it("a task chip's click still opens Edit task", async () => {
    tasks = [made("Draft the deck")];
    await mount();
    fireEvent.click(await screen.findByRole("button", { name: /Draft the deck/ }));
    const editor = await screen.findByRole("dialog", { name: "Edit task" });
    expect(within(editor).getByLabelText<HTMLInputElement>("Title").value).toBe("Draft the deck");
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Not from the quick box: focus isn't sent to the add button.
    expect(document.activeElement).not.toBe(addButton());
  });
});

// The right-click menu of an event, through the real view: one handler on the Calendar's root, the
// items the details popover offers, and the keyboard's way to it. A menu item that deletes asks first.
describe("CalendarView: the event's right-click menu", () => {
  // `today` is from when the file was loaded, and the view asks the clock: a run over midnight saw two days.
  clockMidTodayHereAndInLondon();
  // The store is a module, and each test loads the view afresh (resetModules), so the menu's store
  // is read from the same registry the view was.
  let store: typeof import("../../kit/lib/contextMenu");
  const currentContextMenu = () => store.currentContextMenu();
  beforeEach(async () => {
    store = await import("../../kit/lib/contextMenu");
  });
  afterEach(() => act(() => store.closeContextMenu()));
  const made = (title: string): Task => ({
    id: 9,
    title,
    why: null,
    project_name: null,
    project_archived: false,
    milestone_id: null,
    event_uid: null,
    do_start: today,
    do_end: null,
    deadline: null,
    deadline_kind: "hard",
    deadline_from: "date",
    effective_deadline: null,
    deadline_missing: false,
    milestone_label: null,
    event_title: null,
    status: "todo",
    completed_at: null,
    lane: "foreground",
    stack_id: null,
    parked: false,
    ordinal: 0,
    source: "user",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    madeBy: null,
  });
  const chip = () => screen.getByRole("button", { name: /Standup/ });
  const items = () => currentContextMenu()?.items ?? [];
  const labels = () =>
    items().flatMap((i) => (i.kind === "separator" || i.kind === "swatches" ? [] : [i.label]));
  const choose = (label: string) => {
    const hit = items().find(
      (i) => i.kind !== "separator" && i.kind !== "swatches" && i.label === label,
    );
    if (!hit || hit.kind === "separator" || hit.kind === "swatches") throw new Error(`no ${label}`);
    act(() => hit.onSelect());
  };

  it("offers Open details, Edit… and Delete… on an event the user may change", async () => {
    await mount();
    fireEvent.contextMenu(chip());
    expect(currentContextMenu()?.label).toBe("Event Standup");
    expect(labels()).toContain("Open details");
    expect(labels()).toContain("Edit…");
    expect(labels()[labels().length - 1]).toBe("Delete…");
  });

  it("leaves Edit… and Delete… out where editing is off, as the popover does", async () => {
    // Noon today, after the 07:00 Standup has ended: "Log who you met" is offered on any event
    // that is over, editing or not, so the list depends on the clock unless it is pinned.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${today}T12:00:00`));
    try {
      ipc.calendarOverview.mockResolvedValue({ ...overview, editing: { [ME]: "off" } });
      await mount();
      fireEvent.contextMenu(chip());
      // Choosing its project is PM's own, so it stays.
      expect(labels()).toEqual(["Open details", "Log who you met", "Project…"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Open details opens the popover; Delete… opens the question and deletes nothing", async () => {
    await mount();
    fireEvent.contextMenu(chip());
    choose("Open details");
    expect(await screen.findByRole("dialog", { name: "Standup" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.contextMenu(chip());
    choose("Delete…");
    expect(await screen.findByRole("dialog", { name: "Delete this event?" })).toBeTruthy();
    expect(ipc.deleteCalendarEvent).not.toHaveBeenCalled();
  });

  it("Project… opens the details with the project choice open and focused", async () => {
    rows = [{ ...standup, uid: "standup@example.org" }];
    ipc.eventProject.mockResolvedValue({
      linkable: true,
      repeats: false,
      project: null,
      only_this: false,
      dismissed: false,
      suggestion: null,
      projects: ["Atlas"],
    });
    await mount();
    fireEvent.contextMenu(chip());
    choose("Project…");
    const panel = await screen.findByRole("dialog", { name: "Standup" });
    await act(async () => {});
    expect(document.activeElement).toBe(within(panel).getByRole("combobox", { name: "Project" }));
  });

  it("opens a milestone chip's project, and a task chip's status as radios", async () => {
    tasks = [made("Draft the deck")];
    const { onOpenProject } = await mount();
    fireEvent.contextMenu(await screen.findByRole("button", { name: /Plant bulbs/ }));
    expect(labels()).toEqual(["Open project Garden"]);
    choose("Open project Garden");
    expect(onOpenProject).toHaveBeenCalledWith("Garden");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /Draft the deck/ }));
    expect(currentContextMenu()?.label).toBe("Task Draft the deck");
    expect(labels()).toContain("Edit task…");
    expect(
      items().flatMap((i) => (i.kind === "item" || i.kind === undefined ? [i.checked] : [])),
    ).toContain(true);
  });

  // Quick create opens on London's day, so these two need a clock mid-day both here and there.
  describe("with quick create open", () => {
    clockMidTodayHereAndInLondon();

    it("leaves the ghost of a new event alone", async () => {
      await mount();
      quickCreate("Dentist");
      const g = ghost();
      // The ghost must be there, or the empty menu below proves nothing.
      expect(g).toBeTruthy();
      fireEvent.contextMenu(g!);
      expect(currentContextMenu()).toBeNull();
    });

    it("the menu offers only the way back to the box", async () => {
      await mount();
      quickCreate("Dentist");
      fireEvent.contextMenu(chip());
      expect(labels()).toEqual(["Open details"]);
      fireEvent.contextMenu(await screen.findByRole("button", { name: /Plant bulbs/ }));
      expect(labels()).toEqual(["Open details"]);
      choose("Open details");
      expect(document.activeElement).toBe(title());
      expect(screen.getAllByRole("dialog")).toEqual([quick()]);
    });
  });

  it("opens from the keyboard on the focused event, first item focused", async () => {
    const { ContextMenuHost } = await import("../../kit/ui/ContextMenuHost");
    render(<ContextMenuHost />);
    await mount();
    chip().focus();
    fireEvent.keyDown(chip(), { key: "F10", shiftKey: true });
    const first = await screen.findByRole("menuitem", { name: "Open details" });
    expect(document.activeElement).toBe(first);
  });
});

// #1172: this computer's zone changing under the open calendar (a trip), and an extra zone that keeps
// its clocks. The date is fixed (Date only is faked) and the zone set with TZ, so nothing here
// depends on the machine's zone or the time of day; the shared time context's `deviceZone` is
// `env.deviceZone`, moved with TZ.
describe("CalendarView: this computer's time zone", () => {
  // Thursday 15 January 2026, in the week from Monday the 12th.
  const thursday = row({
    id: "thu",
    start: "2026-01-15T07:00:00",
    end: "2026-01-15T07:30:00",
  });
  const piece = () => document.querySelector<HTMLElement>('[data-piece-of="thu"]');
  const zoneRow = () =>
    screen.getByRole("button", { name: /change time zones|Add a time zone|Zone/ });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-15T12:00:00Z"));
    vi.stubEnv("TZ", "Europe/London");
    env.deviceZone = "Europe/London";
    localStorage.setItem("pm.calendar.view", "week");
    rows = [thursday];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  /** The Calendar tab, once its reads have landed, and a way to draw it again after a move. */
  async function open() {
    const { CalendarView } = await import("./CalendarView");
    const view = render(<CalendarView />);
    await screen.findByRole("button", { name: /Standup/ });
    await act(async () => {});
    return async (zone: string) => {
      vi.stubEnv("TZ", zone);
      env.deviceZone = zone;
      view.rerender(<CalendarView />);
      await act(async () => {});
    };
  }

  it("keeps the same week on screen and draws it again when the computer moves west (D3)", async () => {
    const moveTo = await open();
    // Any element of the grid's own that a redraw in place keeps: the gutter's zone row.
    const before = zoneRow();
    // Opening wrote no cursor; only a move does.
    expect(localStorage.getItem("pm.calendar.cursor")).toBeNull();
    // Monday the 12th's midnight in London is 19:00 on Sunday the 11th in New York, which would
    // show the week before. The cursor stays on the same date, at New York's midnight.
    await moveTo("America/New_York");
    expect(localStorage.getItem("pm.calendar.cursor")).toBe("2026-01-12");
    // The body was mounted afresh (new elements), so nothing keeps the old zone's layout.
    expect(before.isConnected).toBe(false);
    expect(piece()).not.toBeNull();
  });

  it("draws no column for an extra zone that is now this computer's own (D5)", async () => {
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Shanghai", "Asia/Tokyo"]));
    const moveTo = await open();
    // At home in London: both extra zones, then London.
    expect(zoneRow().textContent).toMatch(/Shanghai.*Tokyo.*London/);
    await moveTo("Asia/Shanghai");
    // In Shanghai: Tokyo, then this computer's Shanghai, once.
    expect(zoneRow().textContent).toMatch(/Tokyo.*Shanghai/);
    expect(zoneRow().textContent?.match(/Shanghai/g)).toHaveLength(1);
  });

  it("keeps the column of a neighbour on the same time: only the same place is left out (verify V1)", async () => {
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Europe/Berlin"]));
    const moveTo = await open();
    // In Paris, Berlin's clock reads the same all year, but its city is why it was added.
    await moveTo("Europe/Paris");
    expect(zoneRow().textContent).toMatch(/Berlin.*Paris/);
  });

  it("keeps the hidden zone saved through another change, so it comes back on the way home (review m1)", async () => {
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Shanghai", "Asia/Tokyo"]));
    const moveTo = await open();
    await moveTo("Asia/Shanghai");
    fireEvent.click(zoneRow());
    // The menu lists every saved zone, and says why Shanghai has no column.
    expect(screen.getByText(/· this computer’s zone/).textContent).toContain("Shanghai");
    fireEvent.click(screen.getByRole("button", { name: "Remove Tokyo" }));
    await act(async () => {});
    expect(JSON.parse(localStorage.getItem("pm.calendar.zones") ?? "null")).toEqual([
      "Asia/Shanghai",
    ]);
    // Home again: Shanghai's column is back.
    await moveTo("Europe/London");
    expect(zoneRow().textContent).toMatch(/Shanghai.*London/);
  });

  // Travel check §2.2 and §3: zones PM added itself (`pm.timeZone.tripExtras`) take themselves away
  // once the computer keeps their clocks; the person's own never do.
  const saved = () => JSON.parse(localStorage.getItem("pm.calendar.zones") ?? "null");
  const trip = () => JSON.parse(localStorage.getItem("pm.timeZone.tripExtras") ?? "null");

  it("takes a zone PM added away once the computer is on its clocks, and keeps the person's own", async () => {
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Europe/Paris", "Asia/Tokyo"]));
    localStorage.setItem("pm.timeZone.tripExtras", JSON.stringify(["Europe/Paris"]));
    const moveTo = await open();
    expect(zoneRow().textContent).toMatch(/Paris.*Tokyo.*London/);
    // In Tokyo nothing goes: Tokyo is the person's own, and the Paris trip isn't over.
    await moveTo("Asia/Tokyo");
    expect(saved()).toEqual(["Europe/Paris", "Asia/Tokyo"]);
    // The computer set to Paris: PM's Paris goes, the person's Tokyo stays.
    await moveTo("Europe/Paris");
    expect(saved()).toEqual(["Asia/Tokyo"]);
    expect(trip()).toEqual([]);
    // So it doesn't come back as a surprise column on the way home.
    await moveTo("Europe/London");
    expect(zoneRow().textContent).not.toMatch(/Paris/);
  });

  it("forgets a zone PM added when the zone menu removes it", async () => {
    localStorage.setItem("pm.calendar.zones", JSON.stringify(["Europe/Paris", "Asia/Tokyo"]));
    localStorage.setItem("pm.timeZone.tripExtras", JSON.stringify(["Europe/Paris"]));
    await open();
    fireEvent.click(zoneRow());
    fireEvent.click(screen.getByRole("button", { name: "Remove Paris" }));
    await act(async () => {});
    expect(saved()).toEqual(["Asia/Tokyo"]);
    expect(trip()).toEqual([]);
  });

  describe("the keep-home offer", () => {
    // The computer moved from London to Paris; the Google account's primary calendar is London's
    // (the file's overview).
    const settle = vi.fn();
    const moved = (prev: string) => {
      env.userTime = {
        notice: null,
        zoneChange: { prev, next: "Europe/Paris", home: prev },
        settleZoneChange: settle,
      };
    };
    beforeEach(() => {
      vi.stubEnv("TZ", "Europe/Paris");
      env.deviceZone = "Europe/Paris";
      settle.mockReset();
      moved("Europe/London");
    });
    const offer = () => screen.queryByTestId("home-zone-offer");

    it("Keep adds London as a column PM added, which goes once the computer is back", async () => {
      localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Tokyo"]));
      const moveTo = await open();
      expect(offer()?.textContent).toContain(
        "This computer moved to Paris time. Keep London time as an extra column?",
      );
      fireEvent.click(screen.getByRole("button", { name: "Keep London time" }));
      await act(async () => {});
      expect(saved()).toEqual(["Asia/Tokyo", "Europe/London"]);
      expect(trip()).toEqual(["Europe/London"]);
      expect(settle).toHaveBeenCalledTimes(1);
      expect(zoneRow().textContent).toMatch(/Tokyo.*London.*Paris/);
      expect(offer()).toBeNull();
      // Focus went to the zone row, where the answer shows, not to the page.
      expect(document.activeElement).toBe(zoneRow());

      env.userTime = null;
      await moveTo("Europe/London");
      expect(saved()).toEqual(["Asia/Tokyo"]);
      expect(trip()).toEqual([]);
    });

    it("with both columns in use, replaces only the one picked from the visible two", async () => {
      localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Tokyo", "Australia/Sydney"]));
      await open();
      expect(screen.queryByRole("button", { name: "Keep London time" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Replace an extra zone with London…" }));
      fireEvent.click(screen.getByRole("button", { name: "Replace Sydney" }));
      await act(async () => {});
      expect(saved()).toEqual(["Asia/Tokyo", "Europe/London"]);
      expect(trip()).toEqual(["Europe/London"]);
    });

    it("silently takes the slot of a saved zone that has no column (the computer's own)", async () => {
      localStorage.setItem("pm.calendar.zones", JSON.stringify(["Europe/Paris", "Asia/Tokyo"]));
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Keep London time" }));
      await act(async () => {});
      expect(saved()).toEqual(["Europe/London", "Asia/Tokyo"]);
    });

    it("No thanks keeps the zones and hands focus to the zone row", async () => {
      localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Tokyo"]));
      await open();
      fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
      await act(async () => {});
      expect(saved()).toEqual(["Asia/Tokyo"]);
      expect(settle).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(zoneRow());
    });

    it("names the Google account's zone, not the zone left (New York to Paris, home London)", async () => {
      moved("America/New_York");
      await open();
      expect(offer()?.textContent).toContain(
        "This computer moved to Paris time. Keep London time as an extra column?",
      );
      fireEvent.click(screen.getByRole("button", { name: "Keep London time" }));
      await act(async () => {});
      expect(saved()).toEqual(["Europe/London"]);
      expect(trip()).toEqual(["Europe/London"]);
    });

    it("falls back to the trip's home when the primary calendar has no zone", async () => {
      moved("America/New_York");
      ipc.calendarOverview.mockResolvedValue({
        ...overview,
        calendars: overview.calendars.map((c) => (c.is_primary ? { ...c, time_zone: null } : c)),
      });
      await open();
      expect(offer()?.textContent).toContain("Keep New York time");
    });

    it("waits for the calendar list, so it never names the zone left before Google's", async () => {
      moved("America/New_York");
      let land: (o: CalendarOverview) => void = () => {};
      ipc.calendarOverview.mockReturnValue(
        new Promise<CalendarOverview>((resolve) => {
          land = resolve;
        }),
      );
      const { CalendarView } = await import("./CalendarView");
      render(<CalendarView />);
      for (let i = 0; i < 4; i++) await act(async () => {});
      expect(offer()).toBeNull();
      await act(async () => land(overview));
      expect((await screen.findByTestId("home-zone-offer")).textContent).toContain(
        "Keep London time",
      );
    });

    it("shows only in Day and Week, where the zone columns are; it waits in the other views", async () => {
      localStorage.setItem("pm.calendar.view", "month");
      const { CalendarView } = await import("./CalendarView");
      render(<CalendarView />);
      await screen.findByRole("group", { name: "Calendar view" });
      for (let i = 0; i < 4; i++) await act(async () => {});
      expect(screen.getByRole("button", { name: "Month", pressed: true })).toBeTruthy();
      expect(offer()).toBeNull();
      fireEvent.click(
        within(screen.getByRole("group", { name: "Calendar view" })).getByRole("button", {
          name: "Week",
        }),
      );
      await act(async () => {});
      expect(offer()?.textContent).toContain("Keep London time");
      fireEvent.click(
        within(screen.getByRole("group", { name: "Calendar view" })).getByRole("button", {
          name: "Agenda",
        }),
      );
      await act(async () => {});
      expect(offer()).toBeNull();
      expect(settle).not.toHaveBeenCalled();
    });

    it("isn't shown in Week while there is no grid (no calendars, nothing else to draw)", async () => {
      ipc.calendarOverview.mockResolvedValue({ ...overview, accounts: [], calendars: [] });
      ipc.listAllMilestones.mockResolvedValue([]);
      rows = [];
      const { CalendarView } = await import("./CalendarView");
      render(<CalendarView />);
      await screen.findByText("No calendars connected yet.");
      for (let i = 0; i < 4; i++) await act(async () => {});
      expect(offer()).toBeNull();
      expect(settle).not.toHaveBeenCalled();
    });

    it("is shown in Week with no calendars when the grid draws milestones", async () => {
      // The fixture's milestone is an overlay: the grid is drawn, zone row and all.
      ipc.calendarOverview.mockResolvedValue({ ...overview, accounts: [], calendars: [] });
      rows = [];
      const { CalendarView } = await import("./CalendarView");
      render(<CalendarView />);
      expect((await screen.findByTestId("home-zone-offer")).textContent).toContain(
        "Keep London time",
      );
      expect(zoneRow()).toBeTruthy();
    });

    it("hands focus to the header's first control should the zone row be missing", async () => {
      await open();
      zoneRow().removeAttribute("data-zone-row");
      fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
      await act(async () => {});
      const header = document.querySelector("header");
      expect(document.activeElement).toBe(header?.querySelector("button"));
      expect(document.activeElement).not.toBe(document.body);
    });

    it("isn't shown in Terminal's Week, which draws no zone columns", async () => {
      localStorage.setItem("pm.calendar.textTable", "true");
      await open();
      expect(offer()).toBeNull();
    });
  });

  // Travel check §2.2: the travel line's "Show Paris time too" adds Paris as a column PM added, so
  // it takes itself away once the computer is on Paris time; the line stays, the button goes.
  describe("the travel line's Show time too", () => {
    beforeEach(() => {
      env.userTime = {
        notice: {
          kind: "travel",
          device: "Europe/London",
          finding: {
            zone: "Europe/Paris",
            sources: ["flight"],
            landed: { at: "2026-01-15T09:20:00Z", day: "today", kind: "gmail" },
            legId: "gcal:me@x.com:me@x.com:f1",
          },
        },
        zoneChange: null,
        settleZoneChange: vi.fn(),
        silenceLeg: vi.fn(),
      };
    });
    const show = () => screen.queryByRole("button", { name: "Show Paris time too" });

    it("adds Paris as a trip extra; the line stays and the button goes", async () => {
      localStorage.setItem("pm.calendar.zones", JSON.stringify(["Asia/Tokyo"]));
      await open();
      fireEvent.click(show()!);
      await act(async () => {});
      expect(saved()).toEqual(["Asia/Tokyo", "Europe/Paris"]);
      expect(trip()).toEqual(["Europe/Paris"]);
      expect(zoneRow().textContent).toMatch(/Tokyo.*Paris.*London/);
      expect(screen.getByTestId("zone-notice").textContent).toContain("arriving in Paris");
      expect(show()).toBeNull();
      expect(document.activeElement).toBe(zoneRow());
    });

    it("shows the line but no button in Month, which draws no zone columns", async () => {
      localStorage.setItem("pm.calendar.view", "month");
      const { CalendarView } = await import("./CalendarView");
      render(<CalendarView />);
      await act(async () => {});
      await act(async () => {});
      expect(screen.getByTestId("zone-notice").textContent).toContain("arriving in Paris");
      expect(show()).toBeNull();
    });
  });
});

describe("Add an event, asked for from the palette", () => {
  it("opens New event's editor under the title typed, once", async () => {
    const taken = vi.fn();
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView add={{ title: "Dentist", nonce: 1 }} onAddTaken={taken} />);
    const editor = await screen.findByRole("dialog", { name: "New event" });
    expect(within(editor).getByDisplayValue("Dentist")).toBeTruthy();
    expect(taken).toHaveBeenCalledTimes(1);
  });
});

describe("An event the Focus box asks for (#1447)", () => {
  const at = { day: today, start: "10:00", end: null, zone: null, zone_unread: false };
  const said = "move standup to ten";
  const movable = row({ can_retime: true });
  const asks = (ask: EventAsk) => ({ asked: { ask, nonce: 1 } });
  beforeEach(() => {
    rows = [movable];
    ipc.noteEventChange.mockReset().mockResolvedValue(5);
    ipc.setEventUndone.mockReset().mockResolvedValue(undefined);
  });
  const mount = async (props: object) => {
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView {...props} />);
    await act(async () => {});
    await act(async () => {});
  };

  it("moves it as a drop would, once, from the row the Calendar holds", async () => {
    ipc.rescheduleCalendarEvent.mockResolvedValue(saved);
    const taken = vi.fn();
    await mount({ ...asks({ kind: "move", event: movable, at, said }), onAskedTaken: taken });
    await waitFor(() => expect(ipc.rescheduleCalendarEvent).toHaveBeenCalledTimes(1));
    expect(ipc.rescheduleCalendarEvent.mock.calls[0][0]).toMatchObject({
      event_id: "e1",
      seen: { start: movable.start, end: movable.end },
      to: { kind: "timed", start_date: today, start_time: "10:00", end_time: "10:30" },
    });
    expect(taken).toHaveBeenCalledTimes(1);
    // And the assistant's list hears of it, with the line that asked.
    expect(ipc.noteEventChange).toHaveBeenCalledTimes(1);
    expect(ipc.noteEventChange.mock.calls[0]).toMatchObject([
      said,
      movable.summary,
      { kind: "move_event", event: "e1", from: { start: movable.start }, scope: null },
    ]);
  });

  it("puts it back where the assistant's list says it was, and tells the list", async () => {
    ipc.rescheduleCalendarEvent.mockResolvedValue(saved);
    const to = { start: `${today}T08:00:00`, end: `${today}T08:45:00`, all_day: false };
    await mount(asks({ kind: "back", event: movable, to, log: 5 }));
    await waitFor(() => expect(ipc.setEventUndone).toHaveBeenCalledWith(5, true));
    expect(ipc.rescheduleCalendarEvent.mock.calls[0][0]).toMatchObject({
      to: { kind: "timed", start_date: today, start_time: "08:00", end_time: "08:45" },
    });
    expect(ipc.noteEventChange).not.toHaveBeenCalled();
  });

  it("asks before it deletes a new one from the list, and deletes none it may not", async () => {
    await mount(asks({ kind: "remove", event: movable, log: 5 }));
    await screen.findByRole("dialog");
    expect(ipc.deleteCalendarEvent).not.toHaveBeenCalled();
    cleanup();
    rows = [row({ edit_block: "not_google" })];
    await mount(asks({ kind: "remove", event: rows[0], log: 5 }));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ipc.setEventUndone).not.toHaveBeenCalled();
  });

  it("asks which ones first when the event repeats", async () => {
    rows = [row({ can_retime: true, recurring: true, series_id: "s1" })];
    ipc.seriesChoices.mockReturnValue(new Promise(() => {}));
    await mount({ ...asks({ kind: "move", event: rows[0], at, said }) });
    await screen.findByRole("dialog");
    expect(ipc.rescheduleCalendarEvent).not.toHaveBeenCalled();
  });

  it("moves nothing where the event has another time by now, or may not be moved", async () => {
    await mount({
      ...asks({ kind: "move", event: { ...movable, start: `${today}T06:00:00` }, at, said }),
    });
    expect(await screen.findByText(/has another time by now/)).toBeTruthy();
    cleanup();
    rows = [row({ can_retime: false, edit_block: "not_google" })];
    await mount({ ...asks({ kind: "move", event: rows[0], at, said }) });
    await act(async () => {});
    expect(ipc.rescheduleCalendarEvent).not.toHaveBeenCalled();
  });

  it("opens a new one in the editor at the time asked for", async () => {
    await mount({
      add: { title: "Lunch", at: { ...at, day: "2031-01-03", end: "11:30" }, nonce: 1 },
    });
    const editor = await screen.findByRole("dialog", { name: "New event" });
    expect(within(editor).getByDisplayValue("Lunch")).toBeTruthy();
    expect(within(editor).getAllByDisplayValue(/03-01-2031|2031-01-03/).length).toBeGreaterThan(0);
    // What they hold, whichever clock they are shown on.
    expect(within(editor).getByLabelText<HTMLSelectElement>("Start time").value).toBe("10:00");
    expect(within(editor).getByLabelText<HTMLSelectElement>("End time").value).toBe("11:30");
    expect(ipc.createCalendarEvent).not.toHaveBeenCalled();
  });

  it("opens it at the times that were typed, in the time zone the line names", async () => {
    const zone = "America/Argentina/Buenos_Aires";
    const there = { ...at, day: "2031-01-03", start: "14:30", end: "15:00", zone };
    await mount({ add: { title: "Call", at: there, nonce: 1 } });
    const editor = await screen.findByRole("dialog", { name: "New event" });
    expect(within(editor).getByLabelText<HTMLSelectElement>("Start time").value).toBe("14:30");
    expect(within(editor).getByLabelText<HTMLSelectElement>("End time").value).toBe("15:00");
    expect(within(editor).getByText(`Times in ${zone}`)).toBeTruthy();
  });
});

describe("Add an event, asked for from the palette: when it opens", () => {
  const editingOff = () => ({ ...overview, editing: { [ME]: "off" } as const });
  const ask = { title: "Dentist", nonce: 1 };

  /** A visit with editing off, so the overview kept for the next one says nothing takes an event. */
  async function visitWithEditingOff() {
    ipc.calendarOverview.mockResolvedValue(editingOff());
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView />);
    await screen.findByRole("group", { name: "Calendar view" });
    await act(async () => {});
    await act(async () => {});
    cleanup();
    return CalendarView;
  }

  it("waits for its own read when the overview kept from before takes no event", async () => {
    const CalendarView = await visitWithEditingOff();
    let read: (o: typeof overview) => void = () => {};
    ipc.calendarOverview.mockReturnValue(new Promise((r) => (read = r)));
    const taken = vi.fn();
    render(<CalendarView add={ask} onAddTaken={taken} />);
    await act(async () => {});
    expect(taken).not.toHaveBeenCalled();
    await act(async () => read(overview));
    const editor = await screen.findByRole("dialog", { name: "New event" });
    expect(within(editor).getByDisplayValue("Dentist")).toBeTruthy();
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it("says why, and drops the request, when the read still takes none", async () => {
    ipc.calendarOverview.mockResolvedValue(editingOff());
    const taken = vi.fn();
    const { CalendarView } = await import("./CalendarView");
    render(<CalendarView add={ask} onAddTaken={taken} />);
    expect(await screen.findByText(/^Turn on editing for a Google account/)).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "New event" })).toBeNull();
    expect(taken).toHaveBeenCalledTimes(1);
  });
});

// #1375: a day's "+N more" list opens that day in the Day view, from either Month.
describe("CalendarView: Month's day list", () => {
  const restore: (() => void)[] = [];
  const stub = (key: string, value: PropertyDescriptor) => {
    const was = Object.getOwnPropertyDescriptor(Element.prototype, key);
    Object.defineProperty(Element.prototype, key, { configurable: true, ...value });
    restore.push(() => {
      if (was) Object.defineProperty(Element.prototype, key, was);
      else delete (Element.prototype as unknown as Record<string, unknown>)[key];
    });
  };
  // Month lays its weeks out only once it has a height.
  beforeEach(() => {
    stub("clientHeight", { get: () => 600 });
    stub("scrollHeight", { get: () => 1_000_000 });
    stub("scrollTo", {
      value(this: Element, o?: ScrollToOptions) {
        if (o?.top !== undefined) this.scrollTop = o.top;
      },
    });
  });
  afterEach(() => restore.splice(0).forEach((r) => r()));

  it.each(["daybook", "strip"])("%s: the date on the list opens that day", async (system) => {
    env.system = system;
    if (system === "strip") localStorage.setItem("pm.calendar.textTable", "true");
    localStorage.setItem("pm.calendar.view", "month");
    // A day of this month that isn't today, so Day can only have got it from the list.
    const now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() === 15 ? 16 : 15);
    rows = [
      standup,
      ...[8, 9, 10, 11, 12].map((h) =>
        row({
          id: `b${h}`,
          uid: `b${h}`,
          summary: `Busy ${h}`,
          start: `${dayKey(day)}T${pad2(h)}:00:00`,
          end: `${dayKey(day)}T${pad2(h)}:30:00`,
        }),
      ),
    ];
    await mount();
    const name = day.toLocaleDateString(undefined, {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`more on ${name}$`) }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `Open ${name} in Day` }));
    });
    const weekday = day.toLocaleDateString(undefined, { weekday: "long" });
    // The header's label: the text table's strip says it too.
    expect(screen.getByTitle("Pick a date").textContent).toBe(`${weekday} ${formatDateLocal(day)}`);
    expect(localStorage.getItem("pm.calendar.view")).toBe("day");
    expect(screen.queryByRole("dialog", { name })).toBeNull();
  });
});
