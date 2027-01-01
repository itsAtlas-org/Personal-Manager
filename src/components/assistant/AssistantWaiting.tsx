// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The review (#1445): what the assistant wants to change and waits for a yes, grouped by what it is about.
// Each can be approved, edited first or turned down; or all at once. Nothing is shown while nothing waits.

import { useCallback, useEffect, useState } from "react";
import { useKeepRead, useLastRead } from "../../lib/kept";
import { assistantWaiting, decideAssistantChanges, onAssistantChanged } from "../../lib/ipc";
import type { AssistantEntry } from "../../lib/types";
import { Button, Callout, SectionLabel } from "../ui";
import { canEdit, ChangeEditor } from "./ChangeEditor";
import { ChangeText, MovedOn } from "./ChangeText";
import { origin } from "./changeWords";
import { say, sayWith } from "../../kit/lib/words";

const GROUPS: { title: string; has: (e: AssistantEntry) => boolean }[] = [
  {
    title: say("Tasks"),
    has: ({ change }) => change.kind.endsWith("_task") || change.kind === "task_status",
  },
  { title: say("Milestones"), has: ({ change }) => /^(add_)?milestone/.test(change.kind) },
  { title: say("Reminders"), has: ({ change }) => /^(quiet_|resolve_)/.test(change.kind) },
  { title: say("In your mods"), has: ({ carrier }) => carrier !== null },
];

export function AssistantWaiting() {
  const [entries, setEntries] = useState<AssistantEntry[]>(useLastRead("assistant.waiting", []));
  useKeepRead("assistant.waiting", entries);
  const [editing, setEditing] = useState<number | null>(null);
  const [refused, setRefused] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      setEntries(await assistantWaiting());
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

  async function decide(of: AssistantEntry[], yes: boolean, anyway = false) {
    setBusy(true);
    try {
      const ids = of.map((e) => e.id);
      const outcomes = await decideAssistantChanges(ids, yes, anyway);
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
              <Button variant="primary" disabled={busy} onClick={() => void decide(entries, true)}>
                {say("Yes to all")}
              </Button>
              <Button
                variant="tertiary"
                disabled={busy}
                onClick={() => void decide(entries, false)}
              >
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
              <ul className="divide-y divide-rule">
                {group.map((entry) => (
                  <li key={entry.id} className="py-2.5">
                    <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                      <div className="min-w-60 flex-1">
                        <ChangeText entry={entry} why />
                        <p className="mt-1 text-xs text-ink3 [overflow-wrap:anywhere]">
                          {origin(entry)}
                        </p>
                      </div>
                      {editing !== entry.id && entry.since.length === 0 && (
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => void decide([entry], true)}
                          >
                            {say("Yes")}
                          </Button>
                          {canEdit(entry) && (
                            <Button
                              size="sm"
                              variant="tertiary"
                              disabled={busy}
                              onClick={() => setEditing(entry.id)}
                            >
                              {say("Edit")}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="tertiary"
                            disabled={busy}
                            onClick={() => void decide([entry], false)}
                          >
                            {say("No")}
                          </Button>
                        </div>
                      )}
                    </div>
                    {entry.since.length > 0 && (
                      <MovedOn
                        since={entry.since}
                        goAhead={say("Do it anyway")}
                        leave="No"
                        busy={busy}
                        onGoAhead={() => void decide([entry], true, true)}
                        onLeave={() => void decide([entry], false)}
                      />
                    )}
                    {refused[entry.id] && <Callout className="mt-2">{refused[entry.id]}</Callout>}
                    {editing === entry.id && (
                      <ChangeEditor
                        entry={entry}
                        onCancel={() => setEditing(null)}
                        onSaved={() => {
                          setEditing(null);
                          void read();
                        }}
                      />
                    )}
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
