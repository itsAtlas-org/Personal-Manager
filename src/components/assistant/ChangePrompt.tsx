// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one way PM asks before it changes what it stores (#1445, #1713; INVARIANTS.md I-58): what will change, the old
// side beside the new one, why, and Yes, Edit or No; after a yes, Undo. Under the Focus box, with the day's plan,
// in a chat, in Teach and in Settings. The words are PM's own, made of what is stored: a model's are only ever the
// quoted reason. After the first yes to a small one it asks once what to do with small ones from now on (Atlas,
// 29-12-2026). The small briefing window (#1446) has it too, so it may only bring along what that has already.
//
// Mount it with a `key` for each new suggestion: it keeps what happened to the one it was given.

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  assistantLog,
  decideAssistantChanges,
  notAboutMe,
  onAssistantChanged,
  reviseAssistantChange,
  setAssistantSmall,
  undoAssistantChanges,
} from "../../lib/ipc";
import type {
  AssistantChange,
  AssistantEntry,
  AssistantOutcome,
  AssistantProposed,
} from "../../lib/types";
import { Button, Callout } from "../ui";
import { ChangeFrame } from "./ChangeFrame";
import { canEdit, ChangeEditor } from "./ChangeEditor";
import { ChangeText, MovedOn } from "./ChangeText";
import { heading, isNewMemory, origin, verb } from "./changeWords";
import { say, sayCommas, sayCount } from "../../kit/lib/words";

/** A press that was meant: not Enter still held down from before, and not the second half of a double click, which
 *  could be on what moved up into the place of the one before. */
export const onPurpose = (act: () => void) => ({
  onKeyDown: (e: KeyboardEvent) => e.repeat && e.preventDefault(),
  onClick: (e: MouseEvent) => {
    if (e.detail < 2) act();
  },
});

/** How far down the log what was just said yes to can be. */
const LOG_ROWS = 50;

type Held = { action: "yes" | "undo"; outcome: AssistantOutcome };

export function ChangePrompt({
  proposed,
  onYes,
  onNow,
  onDone,
  spoken = false,
  arrives = true,
  from = false,
  warning,
}: {
  proposed: AssistantProposed;
  /** How it stands after each press, for a host that has to show it again later. */
  onNow?: (now: AssistantProposed) => void;
  /** The person says yes, or takes it back. Called first, for a host that lists them: they leave its list. */
  onYes?: () => void;
  /** The person said no, or put away what is done: the strip can go. */
  onDone: () => void;
  /** PM reads it out itself, in a talk: a screen reader would say it into the microphone. */
  spoken?: boolean;
  /** It came up by itself or after a line: a screen reader says so. Not for one that was there already. */
  arrives?: boolean;
  /** Say where it came from, where that isn't plain from where it stands. */
  from?: boolean;
  /** One line that warns about it, in PM's own words. */
  warning?: string;
}) {
  const [entries, setEntries] = useState(proposed.entries);
  const [offer, setOffer] = useState(proposed.offer);
  /** PM saved it without asking, so the person may say that PM got it wrong altogether. */
  const [atOnce] = useState(proposed.entries.every((e) => e.state === "applied"));
  // One that waits can change while it is shown, when something else does.
  const fresh = JSON.stringify(proposed.entries);
  const [seen, setSeen] = useState(fresh);
  if (fresh !== seen) {
    setSeen(fresh);
    setEntries((all) =>
      all.map((e) =>
        e.state === "proposed" ? (proposed.entries.find((p) => p.id === e.id) ?? e) : e,
      ),
    );
  }
  const frame = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState<string | null>(null);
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

  const line = (e: AssistantEntry) => `${verb(e)} ${e.about}`;

  async function run(work: () => Promise<void>) {
    // The button that was pressed goes, and the keyboard with it: back to the frame, not on to another button.
    if (frame.current?.contains(document.activeElement)) frame.current.focus();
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
      onYes?.();
      const outcomes =
        action === "yes"
          ? await decideAssistantChanges(ids, true, anyway)
          : await undoAssistantChanges(ids, anyway);
      const state = action === "yes" ? "applied" : "undone";
      const done = new Set(outcomes.filter((o) => o.result === "done").map((o) => o.id));
      const now = entries.map((e) => (done.has(e.id) ? { ...e, state } : e) as AssistantEntry);
      stands(now, offer);
      if (done.size > 0) setSaid(heading(now));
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

  /** What is different since it was suggested, or since it was made. The choice then stands at that one. */
  const since = (e: AssistantEntry) => {
    const outcome = held[e.id]?.outcome;
    if (outcome?.result === "changed") return outcome.since;
    return e.state === "proposed" ? e.since : [];
  };
  const asks = waits.filter((e) => since(e).length === 0);
  /** The name in it fits several contacts, and only the person knows which. */
  const unclear = asks.some((e) => e.which?.length);
  const choose = (entry: AssistantEntry, person: number | null) =>
    run(async () => {
      const next = { ...entry.change, person, which: [] } as AssistantChange;
      const now = await reviseAssistantChange(entry.id, next);
      stands(
        entries.map((e) => (e.id === now.id ? now : e)),
        offer,
      );
    });
  const notMe = (entry: AssistantEntry) =>
    run(async () => {
      onYes?.();
      const outcome = (await notAboutMe(entry.id))[0];
      if (outcome?.result !== "done") {
        if (outcome) setHeld({ [entry.id]: { action: "undo", outcome } });
        return;
      }
      const now = entries.map((e) => (e.id === entry.id ? { ...e, state: "undone" as const } : e));
      stands(now, offer);
      setSaid(heading(now));
    });
  const refuse = (of: AssistantEntry[]) =>
    run(async () => {
      await decideAssistantChanges(ids(of), false);
      const left = entries.filter((e) => !of.includes(e));
      if (left.length > 0) stands(left, offer);
      else onDone();
    });
  const title = heading(entries);
  return (
    <ChangeFrame
      ref={frame}
      title={title}
      name={sayCommas(entries.map((e) => e.about))}
      done={waits.length === 0}
      busy={busy}
      said={spoken ? "" : (said ?? (arrives ? sayCommas([title, ...entries.map(line)]) : ""))}
    >
      {/* In a talk it is read out, and answered by voice (lib/talk/screen.ts). */}
      <ul className="flex flex-col gap-2" data-aloud="">
        {entries.map((entry) => {
          const stop = held[entry.id];
          const waiting = entry.state === "proposed";
          return (
            <li key={entry.id}>
              <ChangeText entry={entry} asks />
              {waiting && !!entry.which?.length && (
                <div className="mt-2" role="group" aria-label={say("Who is it about?")}>
                  <p className="text-sm text-ink2">{say("Who is it about?")}</p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {entry.which.map((p) => (
                      <Button
                        key={p.id}
                        size="sm"
                        disabled={busy}
                        onClick={() => void choose(entry, p.id)}
                      >
                        {p.hint ? `${p.name} (${p.hint})` : p.name}
                      </Button>
                    ))}
                    <Button
                      size="sm"
                      variant="tertiary"
                      disabled={busy}
                      onClick={() => void choose(entry, null)}
                    >
                      {say("Somebody else")}
                    </Button>
                  </div>
                </div>
              )}
              {from && (
                <p data-origin="" className="mt-1 text-xs text-ink3 [overflow-wrap:anywhere]">
                  {origin(entry)}
                </p>
              )}
              {since(entry).length > 0 && (
                <MovedOn
                  since={since(entry)}
                  goAhead={waiting ? say("Do it anyway") : say("Undo anyway")}
                  leave={say("No")}
                  busy={busy}
                  onGoAhead={() => void act(waiting ? "yes" : "undo", [entry.id], true)}
                  onLeave={waiting ? () => void refuse([entry]) : undefined}
                />
              )}
              {stop?.outcome.result === "refused" && (
                <Callout className="mt-1">{stop.outcome.why}</Callout>
              )}
            </li>
          );
        })}
      </ul>
      {warning && waits.length > 0 && (
        <Callout tone="warning" body="ink" className="mt-2" data-aloud="">
          {warning}
        </Callout>
      )}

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
          {asks.length > 0 && (
            <>
              {!unclear && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  data-say="yes"
                  data-ask={sayCount(asks.length, "Shall I do that?", "Shall I do all of that?")}
                  {...onPurpose(() => void act("yes", ids(asks)))}
                >
                  {sayCount(asks.length, "Yes", "Yes, all")}
                </Button>
              )}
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
                onClick={() => void refuse(asks)}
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
          {atOnce && made.length === 1 && isNewMemory(made[0]) && (
            <Button
              variant="tertiary"
              size="sm"
              disabled={busy}
              onClick={() => void notMe(made[0])}
            >
              {say("That isn't about me")}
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
    </ChangeFrame>
  );
}
