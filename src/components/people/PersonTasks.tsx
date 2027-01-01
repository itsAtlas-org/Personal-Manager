// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The open tasks somebody is on (#1506), on their record: the ones the user put them on, in the order every
// task list has. A click opens the task in the one task editor, where people are put on it and taken off.

import { useState } from "react";
import { changeTaskStatus } from "../../lib/ipc";
import type { Task } from "../../lib/types";
import { DeadlineChip, ProjectChip, TaskStatusButton } from "../../kit/tasks/TaskBits";
import { TaskEditor } from "../tasks/TaskEditor";
import { say } from "../../kit/lib/words";

export function PersonTasks({
  tasks,
  today,
  run,
  onOpenProject,
}: {
  tasks: readonly Task[];
  today: Date;
  /** One write, with its failure said by the tab; resolves to whether it worked. */
  run: (write: () => Promise<unknown>) => Promise<boolean>;
  onOpenProject?: (project: string) => void;
}) {
  const [editing, setEditing] = useState<Task | null>(null);
  return (
    <div data-help="person-tasks">
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {tasks.map((t) => (
          <li key={t.id} className="flex min-w-0 items-start gap-1.5">
            <TaskStatusButton
              status={t.status}
              onCycle={(next) => void run(() => changeTaskStatus(t.id, next))}
            />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 py-1">
              <button
                type="button"
                title={say("Edit task")}
                onClick={() => setEditing(t)}
                className="min-w-0 break-words text-left text-xs text-ink2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent-text"
              >
                {t.title}
              </button>
              <DeadlineChip task={t} today={today} />
              {t.parked && (
                <span className="shrink-0 text-[0.6875rem] text-ink4">{say("Parked")}</span>
              )}
              {t.project_name && <ProjectChip project={t.project_name} onOpen={onOpenProject} />}
            </div>
          </li>
        ))}
      </ul>
      <TaskEditor open={editing !== null} task={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
