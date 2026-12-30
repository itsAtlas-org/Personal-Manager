// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The project page's meetings (#1333), in the real ProjectView: when the panel shows at all, what a
// row says, the suggestions under it, the reads that keep it current, the details pop-up a row opens
// (which outlives the panel), and where focus goes as rows leave.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventProject, ProjectMeeting, ProjectMeetings } from "../lib/types";

/** A command's mock: whatever it's asked, whatever it answers. */
type Command = import("vitest").Mock<(...args: never[]) => unknown>;

const ipc = vi.hoisted(() => {
  const known: Record<string, Command> = {};
  // Any other command a mounted view asks for answers with an empty list; a subscription (`onX`)
  // answers with an unlisten function.
  const proxy = new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
  return { known, proxy };
});
vi.mock("../lib/ipc", () => ipc.proxy);

import { ProjectView } from "./ProjectView";
import { ReaderProvider } from "../lib/reader";
import { BriefingProvider } from "../lib/briefing";
import { CapabilityProvider } from "../lib/capabilities";
import { ThemeProvider } from "../theme";
import type { ProjectChat } from "../lib/useProjectChat";
import { whenText } from "./calendar/parts/whenText";

const meeting = (id: string, over: Partial<ProjectMeeting> = {}): ProjectMeeting => ({
  id: `google-home:${id}`,
  calendar_id: "google-home",
  summary: `Meeting ${id}`,
  description: null,
  location: null,
  start: "2027-01-12T10:00:00",
  end: "2027-01-12T11:00:00",
  all_day: false,
  html_link: null,
  uid: `${id}@example.org`,
  ended: false,
  declined: false,
  repeats: false,
  ...over,
});

let page: ProjectMeetings;
/** The handlers PM's two events reach the page through. */
let changed: (() => void)[];
let synced: (() => void)[];
let landed: (() => void)[];

const listens = (into: () => (() => void)[]) =>
  vi.fn(async (handler: () => void) => {
    into().push(handler);
    return () => {};
  });

beforeEach(() => {
  for (const key of Object.keys(ipc.known)) delete ipc.known[key];
  page = { upcoming: [], suggested: [] };
  changed = [];
  synced = [];
  landed = [];
  ipc.known.onCalendarWriteLanded = listens(() => landed);
  ipc.known.projectMeetings = vi.fn(async () => page);
  ipc.known.onEventProjectsChanged = listens(() => changed);
  ipc.known.onCalendarSynced = listens(() => synced);
  ipc.known.setEventProject = vi.fn(async () => ({}));
  // Who is on it in PM has its own tests (PeopleOnEvent.test.tsx): no answer, so nothing shows.
  ipc.known.eventKept = vi.fn(() => new Promise(() => {}));
  ipc.known.calendarOverview = vi.fn(async () => ({
    calendars: [{ id: "google-home", name: "Home", provider: "google" }],
  }));
  ipc.known.getPref = vi.fn(async () => null);
  ipc.known.vaultStatus = vi.fn(async () => null);
});

afterEach(cleanup);

// The scoped chat session App owns, as an empty thread: only what ProjectView reads.
const chat = {
  convId: null,
  messages: [],
  prompts: [],
  confidences: [],
  providers: [],
  thoughts: [],
  thoughtFold: {},
  streaming: null,
  streamingThought: null,
  error: null,
  fallback: null,
  sending: false,
  dismissedIdleFor: null,
  queue: {
    queued: [],
    stalled: false,
    failedId: null,
    full: false,
    remove: () => {},
    edit: () => {},
    hold: () => {},
    resume: () => {},
    enqueue: () => {},
  },
  setError: () => {},
  noteLiveFold: () => {},
  noteThoughtFold: () => {},
} as unknown as ProjectChat;

beforeAll(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Element.prototype.scrollIntoView ??= () => {};
});

async function open() {
  const view = render(
    <ThemeProvider>
      <CapabilityProvider>
        <BriefingProvider>
          <ReaderProvider view="project:Atlas">
            <ProjectView
              project="Atlas"
              chat={chat}
              localAi={null}
              onUpgrade={() => {}}
              onBack={() => {}}
            />
          </ReaderProvider>
        </BriefingProvider>
      </CapabilityProvider>
    </ThemeProvider>,
  );
  await act(async () => {});
  return view;
}

const panel = () => document.querySelector<HTMLElement>('[data-help="project-meetings"]');
const inPanel = () => within(panel()!);
const rows = (list: "upcoming" | "suggested") => [
  ...panel()!.querySelectorAll<HTMLElement>(`[data-${list}] button[data-meeting]`),
];
const aside = () => document.querySelector<HTMLElement>('[data-help="project-sidebar"]')!;

async function press(element: HTMLElement) {
  element.focus();
  await act(async () => {
    fireEvent.click(element);
  });
}

describe("the project page's meetings", () => {
  it("has no panel with nothing to list", async () => {
    await open();
    expect(ipc.known.projectMeetings).toHaveBeenCalledWith("Atlas");
    expect(panel()).toBeNull();
    expect(screen.queryByText("Meetings")).toBeNull();
  });

  // A save or delete made in the pop-out Calendar, which no sync has to report.
  it("reads them again when one of PM's own calendar writes lands", async () => {
    await open();
    page = { upcoming: [meeting("a")], suggested: [] };
    await act(async () => landed.forEach((heard) => heard()));
    expect(rows("upcoming")).toHaveLength(1);
  });

  // With no milestones or tasks, the first meeting is what splits the side panel in two.
  it("never loses a half-typed task or milestone when the meetings come or go", async () => {
    await open();
    const boxes = [
      ...aside().querySelectorAll<HTMLInputElement>(
        '[data-help="project-milestones"] input[type="text"], [data-help="project-tasks"] input',
      ),
    ];
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    boxes.forEach((box, i) => fireEvent.change(box, { target: { value: `half ${i}` } }));
    const last = boxes[boxes.length - 1];
    last.focus();
    const held = () => {
      expect(boxes.map((box) => box.isConnected)).toEqual(boxes.map(() => true));
      expect(boxes.map((box) => box.value)).toEqual(boxes.map((_, i) => `half ${i}`));
      expect(document.activeElement).toBe(last);
    };
    page = { upcoming: [meeting("a")], suggested: [] };
    await act(async () => synced.forEach((heard) => heard()));
    expect(panel()).not.toBeNull();
    held();
    page = { upcoming: [], suggested: [] };
    await act(async () => synced.forEach((heard) => heard()));
    expect(panel()).toBeNull();
    held();
  });

  it("lists each as its title, its time and whether it repeats, under Milestones and Tasks", async () => {
    const weekly = meeting("a", { repeats: true });
    page = { upcoming: [weekly, meeting("b", { summary: "**Plain** text" })], suggested: [] };
    await open();
    const [first, second] = rows("upcoming");
    expect(first.textContent).toBe(`Meeting a ${whenText(weekly)} · repeats`);
    expect(second.textContent).toContain("**Plain** text");
    expect(second.textContent).not.toContain("repeats");
    expect(inPanel().queryByText("Might belong here")).toBeNull();
    const order = [...aside().querySelectorAll("[data-help]")].map((el) =>
      el.getAttribute("data-help"),
    );
    const at = (id: string) => order.indexOf(id);
    expect(at("project-milestones")).toBeLessThan(at("project-tasks"));
    expect(at("project-tasks")).toBeLessThan(at("project-meetings"));
  });

  it("shows three, then all of them, moving focus to the first it brings out", async () => {
    page = {
      upcoming: Array.from({ length: 14 }, (_, i) => meeting(`m${i}`)),
      suggested: [],
    };
    await open();
    expect(rows("upcoming")).toHaveLength(3);
    await press(inPanel().getByRole("button", { name: "Show all 14" }));
    expect(rows("upcoming")).toHaveLength(14);
    expect(document.activeElement).toBe(rows("upcoming")[3]);
    expect(inPanel().queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("reads again when a link changes and when the calendar syncs", async () => {
    await open();
    page = { upcoming: [meeting("a")], suggested: [] };
    await act(async () => changed.forEach((heard) => heard()));
    expect(rows("upcoming")).toHaveLength(1);
    page = { upcoming: [meeting("a"), meeting("b")], suggested: [] };
    await act(async () => synced.forEach((heard) => heard()));
    expect(rows("upcoming")).toHaveLength(2);
  });

  it("offers each guess to link or turn down, named for the event", async () => {
    page = { upcoming: [], suggested: [meeting("s"), meeting("t")] };
    await open();
    expect(inPanel().getByText("Might belong here")).toBeTruthy();
    expect(inPanel().getByRole("button", { name: "Link Meeting s" }).textContent).toBe("Link");
    inPanel().getByRole("button", { name: "Not this project: Meeting t" });
  });

  it("Link links every time it repeats, and focus follows the event up the list", async () => {
    const guessed = meeting("s", { repeats: true });
    page = { upcoming: [meeting("a")], suggested: [guessed] };
    await open();
    ipc.known.setEventProject.mockImplementation(async () => {
      page = { upcoming: [meeting("a"), guessed], suggested: [] };
      return {};
    });
    await press(inPanel().getByRole("button", { name: "Link Meeting s" }));
    expect(ipc.known.setEventProject).toHaveBeenCalledWith("google-home:s", "Atlas", "every");
    expect(document.activeElement).toBe(rows("upcoming")[1]);
  });

  it("shows the rest when the event linked lands further down than three", async () => {
    const upcoming = Array.from({ length: 9 }, (_, i) => meeting(`m${i}`));
    const guessed = meeting("s");
    page = { upcoming, suggested: [guessed] };
    await open();
    ipc.known.setEventProject.mockImplementation(async () => {
      page = { upcoming: [...upcoming, guessed], suggested: [] };
      return {};
    });
    await press(inPanel().getByRole("button", { name: "Link Meeting s" }));
    expect(document.activeElement).toBe(rows("upcoming")[9]);
  });

  it("Not this project sends none, and focus moves to the next guess", async () => {
    page = { upcoming: [], suggested: [meeting("s"), meeting("t")] };
    await open();
    ipc.known.setEventProject.mockImplementation(async () => {
      page = { upcoming: [], suggested: [meeting("t")] };
      return {};
    });
    await press(inPanel().getByRole("button", { name: "Not this project: Meeting s" }));
    expect(ipc.known.setEventProject).toHaveBeenCalledWith("google-home:s", null, "every");
    expect(document.activeElement).toBe(inPanel().getByRole("button", { name: "Link Meeting t" }));
  });

  it("goes when the last guess is turned down, leaving focus in the side panel", async () => {
    page = { upcoming: [], suggested: [meeting("s")] };
    await open();
    ipc.known.setEventProject.mockImplementation(async () => {
      page = { upcoming: [], suggested: [] };
      return {};
    });
    await press(inPanel().getByRole("button", { name: "Not this project: Meeting s" }));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(aside());
  });

  it("says why an answer failed", async () => {
    page = { upcoming: [], suggested: [meeting("s")] };
    await open();
    ipc.known.setEventProject.mockRejectedValue("That event isn't in PM's calendar any more.");
    await press(inPanel().getByRole("button", { name: "Link Meeting s" }));
    expect(inPanel().getByRole("status").textContent).toBe(
      "That event isn't in PM's calendar any more.",
    );
  });
});

describe("a meeting's details", () => {
  const linked: EventProject = {
    linkable: true,
    repeats: false,
    project: "Atlas",
    only_this: false,
    dismissed: false,
    suggestion: null,
    projects: ["Atlas"],
    milestone: null,
  };

  /** Open a suggested meeting's details and accept the guess there, the page's lists following. */
  async function linkFromDetails(upcoming: ProjectMeeting[]) {
    const guessed = meeting("s");
    page = { upcoming, suggested: [guessed] };
    ipc.known.eventProject = vi.fn(async () => ({ ...linked, project: null, suggestion: "Atlas" }));
    ipc.known.eventFlags = vi.fn(async () => []);
    await open();
    await press(rows("suggested")[0]);
    await act(async () => {});
    const dialog = screen.getByRole("dialog", { name: "Meeting s" });
    ipc.known.setEventProject.mockImplementation(async () => {
      page = { upcoming: [...upcoming, guessed], suggested: [] };
      changed.forEach((heard) => heard());
      return linked;
    });
    await press(within(dialog).getByRole("button", { name: "Yes, link it" }));
    await act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  }

  it("puts focus on the new row after a suggestion is linked from inside it", async () => {
    await linkFromDetails([meeting("a")]);
    expect(document.activeElement).toBe(rows("upcoming")[1]);
  });

  it("shows the rest when that row is further down than three", async () => {
    await linkFromDetails(Array.from({ length: 9 }, (_, i) => meeting(`m${i}`)));
    expect(document.activeElement).toBe(rows("upcoming")[9]);
  });

  async function openRow() {
    page = { upcoming: [meeting("a")], suggested: [] };
    ipc.known.eventProject = vi.fn(async () => linked);
    ipc.known.eventFlags = vi.fn(async () => []);
    await open();
    await press(rows("upcoming")[0]);
    await act(async () => {});
    return screen.getByRole("dialog", { name: "Meeting a" });
  }

  it("opens the Calendar's pop-up, with its calendar, and no jump to this same project", async () => {
    const dialog = await openRow();
    expect(ipc.known.eventProject).toHaveBeenCalledWith("google-home:a");
    expect(within(dialog).getByText("Home")).toBeTruthy();
    expect(within(dialog).getByText("Atlas")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Open in Project" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("hands focus back to its row on Escape", async () => {
    await openRow();
    await act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(rows("upcoming")[0]);
  });

  /** Open the row at `at`, take its project off there, leaving `left` listed, and close. */
  async function unlinkFromDetails(upcoming: ProjectMeeting[], at: number) {
    page = { upcoming, suggested: [] };
    ipc.known.eventProject = vi.fn(async () => linked);
    ipc.known.eventFlags = vi.fn(async () => []);
    await open();
    const all = inPanel().queryByRole("button", { name: /Show all/ });
    if (at >= 3 && all) await press(all);
    await press(rows("upcoming")[at]);
    await act(async () => {});
    const dialog = screen.getByRole("dialog");
    ipc.known.setEventProject.mockImplementation(async () => {
      page = { upcoming: upcoming.filter((_, i) => i !== at), suggested: [] };
      changed.forEach((heard) => heard());
      return { ...linked, project: null, dismissed: true };
    });
    ipc.known.eventProject.mockImplementation(async () => ({
      ...linked,
      project: null,
      dismissed: true,
    }));
    await press(within(dialog).getByRole("button", { name: "Change project" }));
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Project" }), {
      target: { value: "" },
    });
    await press(within(dialog).getByRole("button", { name: "Save" }));
    await press(within(dialog).getByRole("button", { name: "Close" }));
  }

  it("puts focus on the next meeting after one is unlinked from its details", async () => {
    await unlinkFromDetails([meeting("a"), meeting("b"), meeting("c")], 1);
    expect(document.activeElement).toBe(rows("upcoming")[1]);
    expect(rows("upcoming")[1].textContent).toContain("Meeting c");
  });

  it("puts focus on the Meetings heading when no meeting follows the one unlinked", async () => {
    await unlinkFromDetails([meeting("a"), meeting("b")], 1);
    expect(document.activeElement).toBe(inPanel().getByRole("heading", { name: "Meetings" }));
  });

  it("stays open when unlinking empties the panel, and leaves focus in the side panel", async () => {
    const dialog = await openRow();
    ipc.known.setEventProject.mockImplementation(async () => {
      page = { upcoming: [], suggested: [] };
      changed.forEach((heard) => heard());
      return { ...linked, project: null, dismissed: true };
    });
    ipc.known.eventProject.mockImplementation(async () => ({
      ...linked,
      project: null,
      dismissed: true,
    }));
    await press(within(dialog).getByRole("button", { name: "Change project" }));
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Project" }), {
      target: { value: "" },
    });
    await press(within(dialog).getByRole("button", { name: "Save" }));
    expect(panel()).toBeNull();
    expect(screen.getByRole("dialog", { name: "Meeting a" })).toBeTruthy();
    await press(within(dialog).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(aside());
  });
});
