// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a document goes with the project name typed in a box: an existing project, one by another of its
// names, a new one, or none. For the editor's own box and the Save as form.

import { useEffect, useState } from "react";

import { isUnsorted } from "../../lib/docEditor/session";
import { listEntities, listProjects } from "../../lib/ipc";
import { say } from "../../kit/lib/words";

export interface ProjectPlace {
  /** The names to suggest, or null while they aren't known. */
  projects: string[] | null;
  /** The project the name stands for, when there is one. */
  known: string | undefined;
  /** What is out of the ordinary about the name: PM would make a project, or knows it as another's. */
  note: string | null;
}

/** `filed` is the project the document is in: one just made for it is among them from then on. */
export function useProjectPlace(typed: string, filed?: string): ProjectPlace {
  const [projects, setProjects] = useState<string[] | null>(null);
  /** Other names a project goes by, taught or learned, each with the project's own. */
  const [aliases, setAliases] = useState<ReadonlyMap<string, string> | null>(null);

  useEffect(() => {
    let gone = false;
    // Each on its own, and without either a project can still be typed.
    listProjects()
      .then((all) => !gone && setProjects(all.filter((p) => p !== "Unsorted")))
      .catch(() => {});
    listEntities("project")
      .then((all) => {
        const named = all.flatMap((e) => e.aliases.map((a) => [a, e.canonical_name] as const));
        if (!gone) setAliases(new Map(named));
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [filed]);

  const name = typed.trim();
  // In the backend's order (`tasks::lookup_project`): the name itself, a name it also goes by, then the
  // name in other capitals.
  const known = projects?.includes(name)
    ? name
    : (aliases?.get(name) ?? projects?.find((p) => p.toLowerCase() === name.toLowerCase()));
  const note = isUnsorted(name)
    ? null
    : projects && aliases && !known
      ? say("PM makes a new project called “{name}”.", { name })
      : known && known.toLowerCase() !== name.toLowerCase()
        ? say("“{name}” is another name for “{known}”, so it goes there.", { name, known })
        : null;
  return { projects, known, note };
}
