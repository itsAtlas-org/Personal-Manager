// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who is linked to a project (#1506), for its page. The page holds them, not their panel, as it does the
// meetings: whether there is anybody decides how its side panel is laid out. The link is the one a
// person's own record shows (`PersonProjects`), from the other side.

import { useCallback, useEffect, useRef, useState } from "react";
import { listPeople, onPeopleChanged } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { PersonRow } from "./types";

const NOBODY: PersonRow[] = [];

/** `project`'s people by first name, nobody in Trash, read again on any change in People. Empty until the
 *  first read; a failed read keeps the last. */
export function useProjectPeople(project: string) {
  const [read, setRead] = useState<{ project: string; people: PersonRow[] } | null>(null);
  // The newest read wins: an older one arriving late, or another project's, changes nothing.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const asked = ++latest.current;
    try {
      const people = await listPeople({ Project: project }, null, "First");
      if (asked === latest.current) setRead({ project, people });
    } catch {
      // A list beside the project's own work: not worth a message, and the next change reads it again.
    }
  }, [project]);

  useEffect(() => {
    void refresh();
    const off = subscribeUntilCleanup(() => onPeopleChanged(() => void refresh()));
    return () => {
      // What is still on its way is another project's by then.
      latest.current += 1;
      off();
    };
  }, [refresh]);

  return { people: read?.project === project ? read.people : NOBODY, refresh };
}
