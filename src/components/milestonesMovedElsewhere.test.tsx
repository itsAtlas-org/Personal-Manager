// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A milestone's date moved on the pop-out Calendar, while the main window shows its row: the project
// page and Focus's Triage editor read it again on `tasks://changed`, keep a name half typed, and the
// rename that follows says no date, so the old day is never written back.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const data = vi.hoisted(() => ({ due: "2026-08-01", heard: [] as (() => void)[] }));
const ipc = vi.hoisted(() => ({ updateMilestone: vi.fn(async () => {}) }));
vi.mock("../lib/ipc", () => {
  const milestone = () => ({
    id: 1,
    project_name: "Atlas",
    label: "pitch",
    due_date: data.due,
    event_uid: null,
    calendar_linked: false,
    event_missing: false,
    state: "unmet",
    status: "not_started",
    source_type: null,
    external_id: null,
    sort_order: 0,
    madeBy: null,
  });
  const known: Record<string, unknown> = {
    ...ipc,
    onTasksChanged: vi.fn(async (handler: () => void) => {
      data.heard.push(handler);
      return () => {};
    }),
    listMilestones: vi.fn(async () => [milestone()]),
    listProjectOverviews: vi.fn(async () => [
      {
        name: "Atlas",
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
        milestones: [milestone()],
        governing_milestone: null,
        standing_still: null,
        archived: false,
      },
    ]),
    calendarOverview: vi.fn(async () => ({ calendars: [], accounts: [] })),
    calendarBirthdays: vi.fn(async () => ({ people: [], asks: [] })),
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
    vaultStatus: vi.fn(async () => null),
    projectMeetings: vi.fn(async () => ({ upcoming: [], suggested: [] })),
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
vi.mock("../lib/briefing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useBriefing: () => ({ briefing: null, busy: false, refresh: async () => {} }),
}));
vi.mock("./Briefing", () => ({ Briefing: () => null }));
vi.mock("./FocusUpcoming", () => ({ FocusUpcoming: () => null }));

import { FocusView } from "./FocusView";
import { ProjectView } from "./ProjectView";
import { ReaderProvider } from "../lib/reader";
import { CapabilityProvider } from "../lib/capabilities";
import { ThemeProvider } from "../theme";
import type { ProjectChat } from "../lib/useProjectChat";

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
  setDismissedIdleFor: () => {},
  dismissFallback: () => {},
  newChat: () => {},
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

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  data.due = "2026-08-01";
  data.heard.length = 0;
  // jsdom has no matchMedia; Focus reads the wide-screen breakpoint with it.
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

async function mount(ui: ReactElement) {
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <ReaderProvider view="project:Atlas">{ui}</ReaderProvider>
      </CapabilityProvider>
    </ThemeProvider>,
  );
  await act(async () => {});
}

/** Half a new name typed, the date moved in the other window, then the field left. */
async function movedWhileRenaming() {
  const name = screen.getByDisplayValue("pitch") as HTMLInputElement;
  const date = () => (screen.getByDisplayValue(/-2026$/) as HTMLInputElement).value;
  expect(date()).toBe("01-08-2026");
  fireEvent.change(name, { target: { value: "pitch dec" } });
  data.due = "2026-09-01";
  await act(async () => data.heard.forEach((heard) => heard()));
  expect(date()).toBe("01-09-2026");
  expect(name.value).toBe("pitch dec");
  await act(async () => void fireEvent.blur(name));
  expect(ipc.updateMilestone.mock.calls).toEqual([[1, "pitch dec", undefined]]);
}

describe("a milestone moved in another window", () => {
  it("shows its new day on the project page, keeping a name half typed", async () => {
    await mount(
      <ProjectView
        project="Atlas"
        chat={chat}
        localAi={null}
        onUpgrade={() => {}}
        onBack={() => {}}
      />,
    );
    await movedWhileRenaming();
  });

  it("shows its new day in Focus's Triage editor, keeping a name half typed", async () => {
    await mount(<FocusView onOpenProject={() => {}} onAsk={() => {}} />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Triage" })));
    await movedWhileRenaming();
  });
});
