// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is open with somebody, on their record (#1506): read for the person on screen and again on a change,
// nothing for somebody in Trash, and a click opens the one task editor. Invented people only.

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Task } from "../../lib/types";

const heard = vi.hoisted(() => ({ tasks: new Set<() => void>() }));
vi.mock("../../lib/ipc", () => ({
  changeTaskStatus: vi.fn(async () => {}),
  openTasksOfPerson: vi.fn(async () => []),
  onTasksChanged: vi.fn(async (handler: () => void) => {
    heard.tasks.add(handler);
    return () => heard.tasks.delete(handler);
  }),
}));
vi.mock("../tasks/TaskEditor", () => ({
  TaskEditor: ({ open, task }: { open: boolean; task: Task | null }) =>
    open ? <div role="dialog">Editing {task?.title}</div> : null,
}));

import * as ipc from "../../lib/ipc";
import { PersonTasks } from "./PersonTasks";
import { usePersonTasks } from "./usePersonTasks";

const mocked = vi.mocked(ipc);
const task = (over: Partial<Task>) =>
  ({
    id: 1,
    title: "Book the hall",
    project_name: null,
    status: "todo",
    parked: false,
    deadline: null,
    deadline_kind: "hard",
    deadline_from: "date",
    effective_deadline: null,
    deadline_missing: false,
    ...over,
  }) as Task;

beforeEach(() => {
  vi.clearAllMocks();
  heard.tasks.clear();
});
afterEach(cleanup);

it("reads the tasks of whoever is on screen, and again when a task changes", async () => {
  mocked.openTasksOfPerson.mockImplementation(async (person) => [
    task({ id: person, title: `Of ${person}` }),
  ]);
  const { result, rerender } = renderHook(({ id, trashed }) => usePersonTasks(id, trashed), {
    initialProps: { id: 1, trashed: false },
  });
  await waitFor(() => expect(result.current.map((t) => t.title)).toEqual(["Of 1"]));
  rerender({ id: 2, trashed: false });
  expect(result.current).toEqual([]);
  await waitFor(() => expect(result.current.map((t) => t.title)).toEqual(["Of 2"]));

  mocked.openTasksOfPerson.mockResolvedValue([]);
  act(() => heard.tasks.forEach((f) => f()));
  await waitFor(() => expect(result.current).toEqual([]));

  mocked.openTasksOfPerson.mockClear();
  rerender({ id: 3, trashed: true });
  expect(result.current).toEqual([]);
  expect(mocked.openTasksOfPerson).not.toHaveBeenCalled();
});

it("opens a task, its project, and ticks it along", async () => {
  const run = vi.fn(async (write: () => Promise<unknown>) => {
    await write();
    return true;
  });
  const onOpenProject = vi.fn();
  render(
    <PersonTasks
      tasks={[task({ project_name: "Garden", parked: true })]}
      today={new Date(2026, 10, 1)}
      run={run}
      onOpenProject={onOpenProject}
    />,
  );
  expect(screen.getByText("Parked")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Garden" }));
  expect(onOpenProject).toHaveBeenCalledWith("Garden");
  fireEvent.click(screen.getByRole("button", { name: /mark as doing/ }));
  await waitFor(() => expect(mocked.changeTaskStatus).toHaveBeenCalledWith(1, "doing"));
  fireEvent.click(screen.getByRole("button", { name: "Book the hall" }));
  expect(screen.getByRole("dialog").textContent).toBe("Editing Book the hall");
});
