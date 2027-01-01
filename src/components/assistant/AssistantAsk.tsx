// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The small version of the review (#1445): one or two changes, under the line that asked for them. What
// will change, then Yes, Edit or No; after a yes, Undo. After the first yes to a small one it asks once
// what to do with small ones from now on (Atlas, 29-12-2026). For the Focus box, on the Focus tab and in
// the small briefing window (#1446), so it may only bring along what that window has already.
//
// Mount it with a `key` for each new suggestion: it keeps what happened to the one it was given.

import { useEffect, useState } from "react";
import {
  assistantLog,
  decideAssistantChanges,
  onAssistantChanged,
  setAssistantSmall,
  undoAssistantChanges,
} from "../../lib/ipc";
import type { AssistantEntry, AssistantOutcome, AssistantProposed } from "../../lib/types";
import { Button, Callout } from "../ui";
import { canEdit, ChangeEditor } from "./ChangeEditor";
import { ChangeText, MovedOn } from "./ChangeText";
import { cameToNothing } from "./changeWords";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

/** How far down the log what was just said yes to can be. */
const LOG_ROWS = 50;

type Held = { action: "yes" | "undo"; outcome: AssistantOutcome };

export function AssistantAsk({
  proposed,
  onYes,
  onNow,
  onDone,
  spoken = false,
}: {
  proposed: AssistantProposed;
  /** How it stands after each press, for a host that has to show it again later. */
  onNow?: (now: AssistantProposed) => void;
  /** The person says yes. Called first, for a host that lists what waits: these stop waiting. */
  onYes?: () => void;
  /** The person said no, or put away what is done: the strip can go. */
  onDone: () => void;
  /** PM reads it out itself, in a talk: a screen reader would say it into the microphone. */
  spoken?: boolean;
}) {
  const [entries, setEntries] = useState(proposed.entries);
  const [offer, setOffer] = useState(proposed.offer);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stands = (entries: AssistantEntry[], offer: boolean) => {
    setEntries(entries);
    setOffer(offer);
    onNow?.({ ...proposed, entries, offer });
  };
  // A mod makes its changes itself, a moment later where its page is open: how far it is stands in the log.
  const byMod = entries.some((e) => e.carrier !== null && e.state !== "proposed");
  useEffect(() => {
    if (!byMod) return;
    let here = true;
    const read = async () => {
      const log = (await assistantLog(0, LOG_ROWS).catch(() => null))?.entries ?? [];
      if (here) setEntries((was) => was.map((e) => log.find((l) => l.id === e.id) ?? e));
    };
    void read();
    const stop = onAssistantChanged(() => void read());
    return () => {
      here = false;
      void stop.then((off) => off());
    };
  }, [byMod]);
  /** What didn't go through, by the change's id. */
  const [held, setHeld] = useState<Record<number, Held>>({});

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const act = (action: Held["action"], ids: number[], anyway = false) =>
    run(async () => {
      if (action === "yes") onYes?.();
      const outcomes =
        action === "yes"
          ? await decideAssistantChanges(ids, true, anyway)
          : await undoAssistantChanges(ids, anyway);
      const state = action === "yes" ? "applied" : "undone";
      const done = new Set(outcomes.filter((o) => o.result === "done").map((o) => o.id));
      stands(
        entries.map((e) => (done.has(e.id) ? { ...e, state } : e)),
        offer,
      );
      setHeld(
        Object.fromEntries(
          outcomes.filter((o) => o.result !== "done").map((o) => [o.id, { action, outcome: o }]),
        ),
      );
    });

  const waits = entries.filter((e) => e.state === "proposed");
  const made = entries.filter((e) => e.state === "applied");
  const ids = (of: AssistantEntry[]) => of.map((e) => e.id);
  if (entries.length === 0) return null;

  return (
    <div
      className="mt-2"
      role="group"
      // With its name: several can stand in one list, each with the same buttons.
      aria-label={say("The assistant's change: {join}", {
        join: sayCommas(entries.map((e) => e.about)),
      })}
      aria-busy={busy}
    >
      {/* In a talk it is read out, and answered by voice (lib/talk/screen.ts). */}
      <ul
        className="flex flex-col gap-2"
        role="status"
        aria-live={spoken ? "off" : undefined}
        data-aloud=""
      >
        {entries.map((entry) => {
          const stop = held[entry.id];
          return (
            <li key={entry.id}>
              <ChangeText entry={entry} why={entry.state === "proposed"} />
              {entry.state === "undone" && !cameToNothing(entry) && (
                <p className="text-xs text-ink3">{say("Undone.")}</p>
              )}
              {stop?.outcome.result === "changed" && (
                <MovedOn
                  since={stop.outcome.since}
                  goAhead={stop.action === "yes" ? say("Do it anyway") : say("Undo anyway")}
                  busy={busy}
                  onGoAhead={() => void act(stop.action, [entry.id], true)}
                />
              )}
              {stop?.outcome.result === "refused" && (
                <Callout className="mt-1">{stop.outcome.why}</Callout>
              )}
            </li>
          );
        })}
      </ul>

      {editing && entries.length === 1 ? (
        <ChangeEditor
          entry={entries[0]}
          onCancel={() => setEditing(false)}
          onSaved={(entry) => {
            stands([entry], offer);
            setHeld({});
            setEditing(false);
          }}
        />
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {waits.length > 0 && (
            <>
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                data-say="yes"
                data-ask={sayCount(waits.length, "Shall I do that?", "Shall I do all of that?")}
                onClick={() => void act("yes", ids(waits))}
              >
                {sayCount(waits.length, "Yes", "Yes, all")}
              </Button>
              {entries.length === 1 && canEdit(entries[0]) && (
                <Button size="sm" disabled={busy} onClick={() => setEditing(true)}>
                  {say("Edit")}
                </Button>
              )}
              <Button
                variant="tertiary"
                size="sm"
                disabled={busy}
                data-say="no"
                onClick={() =>
                  void run(async () => {
                    await decideAssistantChanges(ids(waits), false);
                    onDone();
                  })
                }
              >
                {say("No")}
              </Button>
            </>
          )}
          {waits.length === 0 && made.length > 0 && (
            <Button
              size="sm"
              disabled={busy}
              data-say="undo"
              onClick={() => void act("undo", ids(made))}
            >
              {say("Undo")}
            </Button>
          )}
          {waits.length === 0 && (
            <Button variant="tertiary" size="sm" disabled={busy} onClick={onDone}>
              {say("Close")}
            </Button>
          )}
        </div>
      )}

      {offer && made.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink2">
          <span>{say("For small things like this, from now on:")}</span>
          {[
            { label: say("Don't ask again"), atOnce: true },
            { label: say("Ask every time"), atOnce: false },
          ].map(({ label, atOnce }) => (
            <Button
              key={label}
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await setAssistantSmall(atOnce);
                  stands(entries, false);
                })
              }
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      {error && (
        <Callout className="mt-2" data-aloud="">
          {error}
        </Callout>
      )}
    </div>
  );
}
