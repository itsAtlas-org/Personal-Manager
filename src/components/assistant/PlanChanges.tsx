// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the day's plan would change (#1444), shown with the plan: the same Yes, Edit, No and Undo as under the
// Focus box (AssistantAsk), one for each. All of it also waits in the Assistant page in Settings (AssistantWaiting), so
// nothing is lost when the plan isn't in sight. Seen in the small briefing window as well.

import { useEffect, useState } from "react";
import { assistantWaiting, onAssistantChanged } from "../../lib/ipc";
import type { AssistantEntry } from "../../lib/types";
import { AssistantAsk } from "./AssistantAsk";

/** What the plan suggests and still waits, plus what was answered here, until it is put away. */
export function usePlanChanges(shown: boolean) {
  const [waits, setWaits] = useState<AssistantEntry[]>([]);
  const [kept, setKept] = useState<AssistantEntry[]>([]);
  useEffect(() => {
    if (!shown) return setWaits([]);
    let gone = false;
    // The plan is good without them, so a read that fails says nothing here: the Assistant page in Settings does.
    const read = () =>
      assistantWaiting().then(
        (all) => gone || setWaits(all.filter((e) => e.origin.from === "report")),
        () => gone || setWaits([]),
      );
    void read();
    const stop = onAssistantChanged(() => void read());
    return () => {
      gone = true;
      stop.then(
        (off) => off(),
        () => {},
      );
    };
  }, [shown]);

  const entries = [...kept, ...waits.filter((w) => !kept.some((k) => k.id === w.id))];
  return {
    entries: entries.sort((a, b) => a.id - b.id),
    /** It was said yes to here: it stays in sight for its Undo, though it no longer waits. */
    keep: (entry: AssistantEntry) =>
      setKept((all) => (all.some((k) => k.id === entry.id) ? all : [...all, entry])),
    putAway: (id: number) => {
      setKept((all) => all.filter((k) => k.id !== id));
      setWaits((all) => all.filter((w) => w.id !== id));
    },
  };
}

export type PlanChangesState = ReturnType<typeof usePlanChanges>;

/** The rows of the list. */
export function PlanChanges({ entries, keep, putAway }: PlanChangesState) {
  return entries.map((entry) => (
    <li key={entry.id} className="pm-plan-row">
      <div className="-mt-2 min-w-0 flex-1 pb-1.5">
        <AssistantAsk
          proposed={{ entries: [entry], dropped: 0, offer: false }}
          onYes={() => keep(entry)}
          onDone={() => putAway(entry.id)}
        />
      </div>
    </li>
  ));
}
