// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The ticks of the tasks that the briefing names: the Runway's own, which steps through to do, doing and done.
// Only what is on screen decides whether the tasks are read at all.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { TaskStatusButton } from "../kit/tasks/TaskBits";
import { Callout } from "./ui";
import { changeTaskStatus, listTasks, onTasksChanged } from "../lib/ipc";
import { runMutation } from "../lib/runMutation";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { TaskStatus } from "../lib/types";

export interface TaskTicks {
  /** The tick of a task, or null for no task, or one that is gone. */
  of: (id: number | undefined) => ReactNode;
  /** Whether it is done; undefined while that isn't known. */
  done: (id: number | undefined) => boolean | undefined;
  /** Why the last tick didn't take. */
  failure: ReactNode;
}

export function useTaskTicks(ids: readonly number[]): TaskTicks {
  const [status, setStatus] = useState<ReadonlyMap<number, TaskStatus>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const any = ids.length > 0;
  const load = useCallback(
    () =>
      listTasks(null)
        .then((all) => setStatus(new Map(all.map((t) => [t.id, t.status]))))
        .catch(() => {
          /* the last good ones stay */
        }),
    [],
  );
  useEffect(() => {
    if (!any) return;
    void load();
    const again = () => void load();
    window.addEventListener("focus", again);
    const stop = subscribeUntilCleanup(() => onTasksChanged(again));
    return () => {
      window.removeEventListener("focus", again);
      stop();
    };
  }, [any, load]);

  const now = (id: number | undefined) => (id === undefined ? undefined : status.get(id));
  return {
    of: (id) => {
      const is = now(id);
      if (id === undefined || is === undefined) return null;
      return (
        <TaskStatusButton
          status={is}
          className="pm-plan-tick"
          onCycle={(next) => void runMutation(() => changeTaskStatus(id, next), setError)}
        />
      );
    },
    done: (id) => {
      const is = now(id);
      return is === undefined ? undefined : is === "done";
    },
    failure: error && <Callout className="mt-2">{error}</Callout>,
  };
}
