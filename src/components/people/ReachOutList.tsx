// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who it is time to be in touch with (#1689), at the top of the People tab's All view, under the
// meetings. A row opens the person, logs what happened (which is what takes them off it) or puts them
// off for a while. The longest overdue come first, and a long list starts short.

import { useState } from "react";
import { everyWords, laterWords, lastTouchLine, LATER_CHOICES } from "../../lib/inTouch";
import type { ReachOut, TouchEvery } from "../../lib/types";
import { Button, Select } from "../ui";
import { say, sayCount } from "../../kit/lib/words";

/** How many show before "Show n more". */
const AT_FIRST = 5;

interface Props {
  people: readonly ReachOut[];
  today: Date;
  onOpen: (person: ReachOut) => void;
  onLog: (person: ReachOut) => void;
  onLater: (person: ReachOut, wait: TouchEvery) => void;
}

export function ReachOutList({ people, today, onOpen, onLog, onLater }: Props) {
  const [all, setAll] = useState(false);
  if (people.length === 0) return null;
  const shown = all ? people : people.slice(0, AT_FIRST);
  const more = people.length - shown.length;
  return (
    <section
      aria-label={say("People to be in touch with")}
      data-help="people-in-touch"
      className="flex flex-col gap-1.5 border-b border-border px-4 py-3"
    >
      <h3 className="text-xs font-semibold text-ink2">
        {sayCount(
          people.length,
          "Time to be in touch with someone",
          "Time to be in touch with {n} people",
        )}
      </h3>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {shown.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="min-w-0 flex-1 basis-48 text-sm">
              <button
                type="button"
                onClick={() => onOpen(p)}
                className="break-words text-left font-semibold text-ink hover:underline"
              >
                {p.display_name}
              </button>
              <span className="block text-xs text-ink3">
                {lastTouchLine(p, today)} · {everyWords(p.every)}
              </span>
            </span>
            <span className="flex items-center gap-1">
              <Button
                variant="secondary"
                size="xs"
                aria-label={say("Log something with {displayName}", {
                  displayName: p.display_name,
                })}
                onClick={() => onLog(p)}
              >
                {say("+ Log")}
              </Button>
              <Select
                compact
                aria-label={say("Ask again about {displayName}", { displayName: p.display_name })}
                value=""
                onChange={(e) => e.target.value !== "" && onLater(p, e.target.value)}
              >
                <option value="">{say("Later")}</option>
                {LATER_CHOICES.map((w) => (
                  <option key={w} value={w}>
                    {laterWords(w)}
                  </option>
                ))}
              </Select>
            </span>
          </li>
        ))}
      </ul>
      {people.length > AT_FIRST && (
        <div>
          <Button variant="tertiary" size="xs" onClick={() => setAll(!all)}>
            {all ? say("Show fewer") : say("Show {x} more", { x: more })}
          </Button>
        </div>
      )}
    </section>
  );
}
