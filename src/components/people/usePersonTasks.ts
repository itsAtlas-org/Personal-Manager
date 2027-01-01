// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is open with somebody (#1506), for their record: the tasks the user put them on that aren't done.

import { useEffect, useState } from "react";
import { onTasksChanged, openTasksOfPerson } from "../../lib/ipc";
import { subscribeUntilCleanup } from "../../lib/subscribe";
import type { Task } from "../../lib/types";

/** `person`'s open tasks, read again on any change to a task. Empty until the first read, and for
 *  somebody in Trash; a failed read keeps the last. */
export function usePersonTasks(person: number, trashed: boolean): readonly Task[] {
  const [read, setRead] = useState<{ person: number; tasks: Task[] } | null>(null);
  useEffect(() => {
    if (trashed) return;
    // The newest read wins: an older one arriving late, or another person's, changes nothing.
    let latest = 0;
    const again = async () => {
      const asked = ++latest;
      try {
        const tasks = await openTasksOfPerson(person);
        if (asked === latest) setRead({ person, tasks });
      } catch {
        // Beside the record: not worth a message, and the next change reads them again.
      }
    };
    void again();
    const off = subscribeUntilCleanup(() => onTasksChanged(() => void again()));
    return () => {
      latest = -1;
      off();
    };
  }, [person, trashed]);
  return !trashed && read?.person === person ? read.tasks : [];
}
