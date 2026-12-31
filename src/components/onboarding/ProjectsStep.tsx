// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "what PM has found": the projects a vault in use already holds. A first run on an empty vault has
// none, so it skips this page. It only shows them: nothing here can change a project.

import { useState } from "react";
import { formatDateOnly } from "../../lib/format";
import { milestoneName } from "../../lib/milestoneName";
import type { ProjectOverview } from "../../lib/types";
import { Button } from "../ui";
import { foundProjects, isInbox } from "./foundProjects";
import { say, sayCount } from "../../kit/lib/words";

/** How many are listed before "Show all". */
const FIRST = 8;
const files = (n: number) => sayCount(n, "{n} file", "{n} files");

function dateLine(p: ProjectOverview): string | null {
  const m = p.governing_milestone;
  if (!m) return null;
  return m.due_date
    ? say("{name}, {text}", { name: milestoneName(m.label), text: formatDateOnly(m.due_date) })
    : milestoneName(m.label);
}

export function ProjectsStep({ projects }: { projects: ProjectOverview[] }) {
  const [all, setAll] = useState(false);
  const found = foundProjects(projects);
  const shown = all ? found : found.slice(0, FIRST);
  const unsorted = projects.find(isInbox)?.doc_count ?? 0;
  const archived = projects.filter((p) => p.archived).length;

  return (
    <div className="space-y-4">
      {found.length === 0 ? (
        <p className="text-sm text-ink2">
          {say(
            "No projects yet. PM suggests one for each file it reads, and you confirm it in Documents.",
          )}
        </p>
      ) : (
        <>
          <p className="text-sm text-ink3">
            {say("This is how your things are grouped now. Setup leaves them as they are.")}
          </p>
          <ul className="divide-y divide-rule border-y border-rule">
            {shown.map((p) => (
              <li key={p.name} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block break-words text-ink">{p.name}</span>
                  {dateLine(p) && (
                    <span className="block text-ink3">{say("Next: {p}", { p: dateLine(p) })}</span>
                  )}
                </span>
                <span className="shrink-0 font-num text-ink3">{files(p.doc_count)}</span>
              </li>
            ))}
          </ul>
          {found.length > shown.length && (
            <Button variant="tertiary" size="sm" onClick={() => setAll(true)}>
              {say("Show all {n}", { n: found.length })}
            </Button>
          )}
        </>
      )}
      {unsorted > 0 && (
        <p className="text-sm text-ink3">
          {sayCount(
            unsorted,
            "{unsorted} is not in a project yet. Sort them in Documents, under To review.",
            "{unsorted} are not in a project yet. Sort them in Documents, under To review.",
            { unsorted: files(unsorted) },
          )}
        </p>
      )}
      {archived > 0 && (
        <p className="text-sm text-ink3">
          {sayCount(
            archived,
            "{n} more is in Focus’s Archive folder.",
            "{n} more are in Focus’s Archive folder.",
          )}
        </p>
      )}
      {found.length > 0 && (
        <p className="text-sm text-ink3">
          {say("Rename or merge projects in Teach. Archive one from its own page.")}
        </p>
      )}
    </div>
  );
}
