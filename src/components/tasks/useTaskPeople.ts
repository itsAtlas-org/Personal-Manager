// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who each task is for, or about (#1506), for a list of PM's own. Read beside the tasks and never with them:
// a task carries no person, so a mod's list and a connected app can't get one (INVARIANTS.md I-40).

import { useEffect, useState } from "react";
import { onPeopleChanged, onTasksChanged, peopleOnTasks } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { TaskPerson } from "../../lib/types";

export type TaskPeople = Readonly<Record<string, readonly TaskPerson[]>>;

const NOBODY: TaskPeople = {};

/** The people by task id, read again on any change to a task or a person. A failed read keeps the last. */
export function useTaskPeople(): TaskPeople {
  const [people, setPeople] = useState(NOBODY);
  useEffect(() => {
    // The newest read wins: an older one arriving late changes nothing.
    let latest = 0;
    const read = async () => {
      const asked = ++latest;
      try {
        const now = await peopleOnTasks();
        if (asked === latest) setPeople(now ?? NOBODY);
      } catch {
        // Names beside the tasks: not worth a message, and the next change reads them again.
      }
    };
    void read();
    const offs = [
      subscribeUntilCleanup(() => onTasksChanged(() => void read())),
      subscribeUntilCleanup(() => onPeopleChanged(() => void read())),
    ];
    return () => {
      latest = -1;
      for (const off of offs) off();
    };
  }, []);
  return people;
}
