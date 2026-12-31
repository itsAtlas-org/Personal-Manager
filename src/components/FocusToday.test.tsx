// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus tab's "Today's tasks" panel (2026-12-16, Bobby: "add in the Today list from Agenda into
// the focus tab"): the Runway's Today column, read from the task lists. It lists today's plan, the
// work that rolled over (with the Runway's "planned 2d ago" mark) and late milestones, leaves
// tomorrow's alone, ticks a task through the task IPC, opens the one TaskEditor on a title or on
// + New task, says so quietly on an empty day, and reads again on every `tasks://changed`.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Milestone, Task } from "../lib/types";

const ipc = vi.hoisted(() => ({
  tasks: [] as unknown[],
  milestones: [] as unknown[],
  failTasks: false,
  changed: null as null | (() => void),
  listTasks: vi.fn(),
  changeTaskStatus: vi.fn(async () => {}),
}));
vi.mock("../lib/ipc", () => {
  ipc.listTasks.mockImplementation(async () => {
    if (ipc.failTasks) throw new Error("unreadable");
    return ipc.tasks;
  });
  const known: Record<string, unknown> = {
    listTasks: ipc.listTasks,
    listTaskStacks: vi.fn(async () => []),
    listAllMilestones: vi.fn(async () => ipc.milestones),
    listArchivedProjects: vi.fn(async () => []),
    changeTaskStatus: ipc.changeTaskStatus,
    onTasksChanged: vi.fn(async (handler: () => void) => {
      ipc.changed = handler;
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
// The editor itself has its own tests: here it only says what it was opened on.
vi.mock("./tasks/TaskEditor", () => ({
  TaskEditor: ({
    open,
    task,
    defaults,
  }: {
    open: boolean;
    task?: Task | null;
    defaults?: { doStart?: string };
  }) =>
    open ? (
      <div role="dialog" aria-label="Task editor">
        {task ? `edit ${task.title}` : `new on ${defaults?.doStart}`}
      </div>
    ) : null,
}));

import { writeAgendaHideDone } from "../lib/calendarPrefs";
import { FocusToday } from "./FocusToday";
import { ThemeProvider } from "../theme";

/** A Wednesday, the Runway tests' own (src/lib/runway.test.ts). */
const WED = "2026-11-04";

function task(over: Partial<Task> = {}): Task {
  return {
    id: 1,
    title: "Task",
    why: null,
    project_name: null,
    project_archived: false,
    milestone_id: null,
    event_uid: null,
    do_start: null,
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
    ordinal: over.id ?? 1,
    source: "user",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    madeBy: null,
    ...over,
  };
}

function milestone(over: Partial<Milestone> = {}): Milestone {
  return {
    id: 1,
    project_name: "Atlas",
    label: "Pitch",
    due_date: null,
    event_uid: null,
    calendar_linked: false,
    event_missing: false,
    state: null,
    status: null,
    source_type: null,
    external_id: null,
    sort_order: 0,
    madeBy: null,
    ...over,
  };
}

async function mount(onOpenProject = vi.fn()) {
  render(
    <ThemeProvider>
      <FocusToday onOpenProject={onOpenProject} />
    </ThemeProvider>,
  );
  await act(async () => {});
  return onOpenProject;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 4, 10, 30));
  ipc.tasks = [];
  ipc.milestones = [];
  ipc.changed = null;
  ipc.failTasks = false;
  ipc.listTasks.mockClear();
  ipc.changeTaskStatus.mockClear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

describe("Today's tasks on Focus", () => {
  it("lists the Runway's Today column: today's plan, rolled-over work and late milestones", async () => {
    ipc.tasks = [
      task({ id: 1, title: "Write the brief", do_start: WED, project_name: "Atlas" }),
      task({ id: 2, title: "Planned Monday", do_start: "2026-11-02" }),
      task({ id: 3, title: "Due last week", effective_deadline: "2026-10-30" }),
      task({ id: 4, title: "Tomorrow's", do_start: "2026-11-05" }),
      task({ id: 5, title: "Quietly", do_start: WED, lane: "background" }),
    ];
    ipc.milestones = [
      milestone({ id: 1, label: "Pitch", due_date: "2026-11-02" }),
      milestone({ id: 2, label: "Launch", due_date: "2026-11-20" }),
    ];
    await mount();
    const list = screen.getAllByRole("list")[0];
    expect(list.textContent).toContain("Write the brief");
    expect(list.textContent).toContain("Planned Monday");
    // The Runway's rolled-over mark for a plan that passed; a missed deadline says it on its chip.
    expect(list.textContent).toContain("planned 2d ago");
    expect(list.textContent).toContain("Due last week");
    expect(list.textContent).toContain("5d late");
    // A late milestone sits in today, as on the Runway; a later one doesn't.
    expect(list.textContent).toContain("◆ Pitch · Atlas");
    expect(screen.queryByText(/Launch/)).toBeNull();
    expect(screen.queryByText("Tomorrow's")).toBeNull();
    expect(
      screen.getByRole("list", { name: "Today's tasks in the background" }).textContent,
    ).toContain("Quietly");
  });

  it("ticks a task on through the task IPC, as the Runway's tick does", async () => {
    ipc.tasks = [
      task({ id: 1, title: "Write the brief", do_start: WED }),
      task({ id: 2, title: "Send it", do_start: WED, status: "doing" }),
    ];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Doing: mark as done" }));
    expect(ipc.changeTaskStatus).toHaveBeenCalledWith(2, "done");
    fireEvent.click(screen.getByRole("button", { name: "To do: mark as doing" }));
    expect(ipc.changeTaskStatus).toHaveBeenCalledWith(1, "doing");
  });

  it("opens the editor on a title, and on + New task for a new one today", async () => {
    ipc.tasks = [task({ id: 1, title: "Write the brief", do_start: WED })];
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Write the brief" }));
    expect(screen.getByRole("dialog", { name: "Task editor" }).textContent).toBe(
      "edit Write the brief",
    );
    cleanup();
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "+ New task" }));
    expect(screen.getByRole("dialog", { name: "Task editor" }).textContent).toBe(`new on ${WED}`);
  });

  it("hands a task on, and makes no new one, where there is no editor", async () => {
    ipc.tasks = [task({ id: 5, title: "Write the brief", do_start: WED })];
    const onOpenTask = vi.fn();
    render(
      <ThemeProvider>
        <FocusToday onOpenTask={onOpenTask} />
      </ThemeProvider>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Write the brief" }));
    expect(onOpenTask).toHaveBeenCalledWith(5);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "+ New task" })).toBeNull();
  });

  it("opens a task's project, and a milestone's", async () => {
    ipc.tasks = [task({ id: 1, title: "Write the brief", do_start: WED, project_name: "Atlas" })];
    ipc.milestones = [milestone({ id: 1, label: "Pitch", project_name: "Orbit", due_date: WED })];
    const open = await mount();
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    fireEvent.click(screen.getByRole("button", { name: "Pitch · Orbit" }));
    expect(open.mock.calls).toEqual([["Atlas"], ["Orbit"]]);
  });

  it("says so quietly when nothing is planned for today", async () => {
    ipc.tasks = [task({ id: 4, title: "Tomorrow's", do_start: "2026-11-05" })];
    await mount();
    expect(screen.getByText("Nothing planned for today.")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    // + New task is still there: an empty day is the moment to add one.
    expect(screen.getByRole("button", { name: "+ New task" })).toBeTruthy();
  });

  it("hides what is done as the Calendar does, and turns it for both", async () => {
    localStorage.setItem("pm.calendar.agendaHideDone", "true");
    const done = (id: number, title: string, at: string) =>
      task({ id, title, do_start: WED, status: "done", completed_at: at });
    ipc.tasks = [
      task({ id: 1, title: "Still open", do_start: WED }),
      done(2, "Ticked early", new Date(2026, 10, 4, 8).toISOString()),
    ];
    await mount();
    expect(screen.queryByText("Ticked early")).toBeNull();
    // Ticked while they are hidden: it stays, struck through, and isn't taken from under the pointer.
    ipc.tasks = [
      done(1, "Still open", new Date(2026, 10, 4, 10, 31).toISOString()),
      done(2, "Ticked early", new Date(2026, 10, 4, 8).toISOString()),
    ];
    await act(async () => ipc.changed!());
    expect(screen.getByText("Still open").className).toContain("line-through");
    // Back on the tab later, it is gone too.
    cleanup();
    vi.setSystemTime(new Date(2026, 10, 4, 11));
    await mount();
    expect(screen.getByText("All done for today.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 completed" }));
    expect(screen.getByText("Ticked early")).toBeTruthy();
    expect(localStorage.getItem("pm.calendar.agendaHideDone")).toBe("false");
    // And the Calendar's Options, in this window or the other, turn it here.
    act(() => writeAgendaHideDone(true));
    expect(screen.queryByText("Ticked early")).toBeNull();
    act(() => writeAgendaHideDone(false));
    fireEvent.click(screen.getByRole("button", { name: "Hide completed" }));
    expect(screen.getByText("All done for today.")).toBeTruthy();
  });

  it("reads again when the task list changes anywhere", async () => {
    await mount();
    expect(screen.getByText("Nothing planned for today.")).toBeTruthy();
    ipc.tasks = [task({ id: 1, title: "Added elsewhere", do_start: WED })];
    await act(async () => ipc.changed?.());
    expect(screen.getByText("Added elsewhere")).toBeTruthy();
    expect(screen.queryByText("Nothing planned for today.")).toBeNull();
  });

  it("says when the first read fails, offers Try again, and keeps the rows when a later read fails", async () => {
    ipc.failTasks = true;
    await mount();
    expect(screen.getByText("Couldn't read your tasks.")).toBeTruthy();
    expect(screen.queryByText("Nothing planned for today.")).toBeNull();
    ipc.failTasks = false;
    ipc.tasks = [task({ id: 1, title: "Write the brief", do_start: WED })];
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(screen.getByText("Write the brief")).toBeTruthy();
    expect(screen.queryByText("Couldn't read your tasks.")).toBeNull();
    // A later failed read leaves the last good rows up rather than blanking the panel.
    ipc.failTasks = true;
    await act(async () => ipc.changed?.());
    expect(screen.getByText("Write the brief")).toBeTruthy();
    expect(screen.queryByText("Couldn't read your tasks.")).toBeNull();
  });

  it("starts empty on a remount instead of painting the last mount's tasks", async () => {
    ipc.tasks = [task({ id: 1, title: "Private title", do_start: WED })];
    await mount();
    expect(screen.getByText("Private title")).toBeTruthy();
    cleanup();
    ipc.failTasks = true;
    await mount();
    expect(screen.queryByText("Private title")).toBeNull();
    expect(screen.getByText("Couldn't read your tasks.")).toBeTruthy();
  });
});
