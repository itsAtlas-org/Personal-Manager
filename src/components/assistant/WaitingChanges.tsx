// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What waits for a yes, in the place it belongs to: with the day's plan what the plan would change (#1444) and what
// PM noticed in the Focus box, in a chat what it noticed there, in Teach what it may remember (#1713, #1715). Each
// is the one prompt (ChangePrompt). All of it also waits in the Assistant page in Settings (AssistantWaiting), so
// nothing is lost when its place isn't in sight. What PM saved without asking stands here too, with Undo, until the
// person puts it away. Seen in the small briefing window as well.

import { useEffect, useRef, useState } from "react";
import { assistantWaiting, onAssistantChanged, sawAssistantChange } from "../../lib/ipc";
import type { AssistantEntry } from "../../lib/types";
import { ChangePrompt } from "./ChangePrompt";

/** Those of what waits and was saved that `has` picks, plus what was answered here, until it is put away. */
export function useWaitingChanges(shown: boolean, has: (entry: AssistantEntry) => boolean) {
  const [waits, setWaits] = useState<AssistantEntry[]>([]);
  const [kept, setKept] = useState<AssistantEntry[]>([]);
  useEffect(() => {
    if (!shown) return setWaits([]);
    let gone = false;
    // Its place is good without them, so a read that fails says nothing here: the Assistant page in Settings does.
    const read = () =>
      assistantWaiting().then(
        (all) => gone || setWaits(all),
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
    entries: entries.filter(has).sort((a, b) => a.id - b.id),
    /** It was answered here: it stays in sight for its Undo, or to say that it is undone. */
    keep: (entry: AssistantEntry) =>
      setKept((all) => (all.some((k) => k.id === entry.id) ? all : [...all, entry])),
    putAway: ({ id, state }: AssistantEntry) => {
      // One that fails is only shown once more.
      if (state === "applied") sawAssistantChange(id).catch(() => {});
      setKept((all) => all.filter((k) => k.id !== id));
      setWaits((all) => all.filter((w) => w.id !== id));
    },
  };
}

/** PM noticed it in the Focus box. It is shown with the day's plan, where its words alone wouldn't say that. */
export const typedInFocus = ({ origin }: AssistantEntry) =>
  origin.from === "noticed" && origin.conversation === null;

export type WaitingChangesState = ReturnType<typeof useWaitingChanges>;

/** The rows of a list. */
export function WaitingChanges({
  entries,
  keep,
  putAway,
  from,
  className,
}: WaitingChangesState & { from?: boolean; className?: string }) {
  // What is there when the list is first shown is no news. What comes while it is in sight is.
  const begun = useRef(Date.now());
  return entries.map((entry) => (
    <li key={entry.id} className={className}>
      <div className="min-w-0 flex-1">
        <ChangePrompt
          proposed={{ entries: [entry], dropped: 0, offer: false }}
          arrives={Date.parse(entry.at) > begun.current}
          from={from || typedInFocus(entry)}
          onYes={() => keep(entry)}
          onDone={() => putAway(entry)}
        />
      </div>
    </li>
  ));
}
