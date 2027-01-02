// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The review (#1445): what the assistant wants to change and waits for a yes, grouped by what it is about.
// Each is the one prompt (ChangePrompt); or all at once. Nothing is shown while nothing waits. What was said yes to
// goes to the log under it.

import { useCallback, useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../../lib/kept";
import { assistantWaiting, decideAssistantChanges, onAssistantChanged } from "../../lib/ipc";
import type { AssistantEntry } from "../../lib/types";
import { Button, Callout, SectionLabel } from "../ui";
import { ChangePrompt, onPurpose } from "./ChangePrompt";
import { isMemory } from "./changeWords";
import { say, sayWith } from "../../kit/lib/words";

const GROUPS: { title: string; has: (e: AssistantEntry) => boolean }[] = [
  {
    title: say("Tasks"),
    has: ({ change }) => change.kind.endsWith("_task") || change.kind === "task_status",
  },
  { title: say("Milestones"), has: ({ change }) => /^(add_)?milestone/.test(change.kind) },
  { title: say("What PM remembers about you"), has: isMemory },
  { title: say("Reminders"), has: ({ change }) => /^(quiet_|resolve_)/.test(change.kind) },
  { title: say("In your mods"), has: ({ carrier }) => carrier !== null },
];

export function AssistantWaiting() {
  const [entries, setEntries] = useState<AssistantEntry[]>(useLastRead("assistant.waiting", []));
  useKeepRead("assistant.waiting", entries);
  const [refused, setRefused] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      // What PM saved by itself stands in the log under it.
      setEntries((await assistantWaiting()).filter((e) => e.state === "proposed"));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void read();
    const stop = onAssistantChanged(() => void read());
    return () => void stop.then((off) => off());
  }, [read]);

  async function decide(yes: boolean) {
    setBusy(true);
    try {
      const outcomes = await decideAssistantChanges(
        entries.map((e) => e.id),
        yes,
      );
      // One that moved on says so itself: the fresh read brings what is different.
      const why = outcomes.flatMap((o) => (o.result === "refused" ? [[o.id, o.why]] : []));
      setRefused(Object.fromEntries(why));
      await read();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (entries.length === 0) return error ? <Callout size="md">{error}</Callout> : null;
  return (
    <section
      id="sec-assistant-waiting"
      data-settings-section
      aria-labelledby="assistant-waiting"
      aria-busy={busy}
      data-help="assistant-waiting"
    >
      <SectionLabel
        id="assistant-waiting"
        action={
          entries.length > 1 && (
            <div className="flex gap-2">
              <Button variant="primary" disabled={busy} {...onPurpose(() => void decide(true))}>
                {say("Yes to all")}
              </Button>
              <Button variant="tertiary" disabled={busy} onClick={() => void decide(false)}>
                {say("No to all")}
              </Button>
            </div>
          )
        }
      >
        {sayWith("Waiting for your yes <span>{n}</span>", {
          span: (c) => <span className="font-num text-ink3">{c}</span>,
          n: entries.length,
        })}
      </SectionLabel>
      {error && <Callout className="mt-3">{error}</Callout>}
      <div className="mt-3 divide-y divide-rule">
        {GROUPS.map(({ title, has }) => {
          const group = entries.filter(has);
          if (group.length === 0) return null;
          return (
            <div key={title} className="py-3">
              <h3 className="font-head text-sm font-semibold text-ink">{title}</h3>
              <ul className="mt-2 flex flex-col gap-2">
                {group.map((entry) => (
                  <li key={entry.id}>
                    <ChangePrompt
                      proposed={{ entries: [entry], dropped: 0, offer: false }}
                      arrives={false}
                      from
                      onDone={() => void read()}
                    />
                    {refused[entry.id] && <Callout className="mt-2">{refused[entry.id]}</Callout>}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
