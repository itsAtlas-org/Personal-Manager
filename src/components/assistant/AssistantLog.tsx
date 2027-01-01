// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the assistant changed (#1445), the newest first, kept for good. "Undo last" takes back the newest one
// that stands, and pressed again the one before it; ticking some undoes just those. It is here whether the
// assistant is on or off: what it did stays the person's to take back. An event goes back through the Calendar
// tab (#1447), one at a time, as only that may change a calendar.

import { useCallback, useEffect, useRef, useState } from "react";
import { useKeepRead, useLastRead } from "../../lib/kept";
import {
  assistantLog,
  onAssistantChanged,
  undoAssistantChanges,
  undoLastAssistantChange,
} from "../../lib/ipc";
import { formatDateTime } from "../../lib/format";
import type { CalendarAsk } from "../../lib/calendarAsk";
import type { AssistantEntry, AssistantLog as Log, AssistantOutcome } from "../../lib/types";
import { Button, Callout, SectionLabel } from "../ui";
import { ChangeText, MovedOn } from "./ChangeText";
import { cameToNothing, isEvent, origin, verb } from "./changeWords";
import { useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";

const PAGE = 20;
/** The most the backend gives in one read. */
const MOST = 100;

export function AssistantLog({ onCalendar }: { onCalendar?: (ask: CalendarAsk) => void }) {
  const [log, setLog] = useState<Log | null>(useLastRead("assistant.log", null));
  useKeepRead("assistant.log", log);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [held, setHeld] = useState<Record<number, AssistantOutcome>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(true);
  // How many rows are open, for a read that isn't a press of "Show more".
  const open = useRef(PAGE);

  /** Reads what is open, and further down when one of `wanted` is there. */
  const read = useCallback(async (wanted: number[] = []) => {
    try {
      const entries: AssistantEntry[] = [];
      let standing = 0;
      let end = false;
      const missing = () => wanted.some((id) => !entries.some((e) => e.id === id));
      while (!end && (entries.length < open.current || missing())) {
        if (entries.length >= open.current) open.current += PAGE;
        const most = Math.min(open.current - entries.length, MOST);
        const page = await assistantLog(entries.length, most);
        entries.push(...page.entries);
        standing = page.standing;
        end = page.entries.length < most;
      }
      setLog({ entries, standing });
      setMore(!end);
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

  async function undo(work: Promise<AssistantOutcome[]>) {
    setBusy(true);
    try {
      const outcomes = await work;
      for (const o of outcomes) {
        if (o.result !== "in_calendar") continue;
        const { id: log, event, back } = o;
        onCalendar?.(
          back ? { kind: "back", event, to: back, log } : { kind: "remove", event, log },
        );
        return;
      }
      setHeld(Object.fromEntries(outcomes.map((o) => [o.id, o])));
      setPicked(new Set());
      await read(outcomes.map((o) => o.id));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const pick = (ids: readonly number[], on: boolean) =>
    setPicked((was) => {
      const next = new Set(was);
      for (const id of ids)
        if (on) next.add(id);
        else next.delete(id);
      return next;
    });

  const entries = log?.entries ?? [];
  const run = useTickRun(
    entries.filter((e) => e.state === "applied" && !isEvent(e)).map((e) => e.id),
    pick,
  );
  const chosen = entries.filter((e) => e.state === "applied" && picked.has(e.id)).map((e) => e.id);
  return (
    <section
      id="sec-assistant-log"
      data-settings-section
      aria-labelledby="assistant-log"
      aria-busy={busy}
      data-help="assistant-log"
    >
      <SectionLabel
        id="assistant-log"
        action={
          entries.length > 0 && (
            <div className="flex gap-2">
              {chosen.length > 0 && (
                <Button variant="tertiary" disabled={busy} onClick={() => setPicked(new Set())}>
                  {say("Clear selection")}
                </Button>
              )}
              <Button
                disabled={busy || log?.standing === 0}
                onClick={() =>
                  void undo(
                    chosen.length ? undoAssistantChanges(chosen) : undoLastAssistantChange(),
                  )
                }
              >
                {chosen.length ? say("Undo {n} selected", { n: chosen.length }) : say("Undo last")}
              </Button>
            </div>
          )
        }
      >
        {say("What it changed")}
      </SectionLabel>
      {error && <Callout className="mt-3">{error}</Callout>}
      {log && entries.length === 0 && (
        <p className="mt-2 text-sm text-ink3">
          {say(
            "Nothing yet. Everything it changes is listed here, and you can undo it at any time.",
          )}
        </p>
      )}
      {entries.length > 0 && (
        <div className="mt-3">
          <ul className="divide-y divide-rule">
            {entries.map((entry) => {
              const stands = entry.state === "applied";
              const stop = held[entry.id];
              return (
                <li key={entry.id} className="py-2.5">
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      // An event goes back by itself, so it can't be ticked with others.
                      className={`mt-1 accent-accent ${isEvent(entry) ? "invisible" : ""}`}
                      aria-label={say("Select: {entry} {about}", {
                        entry: verb(entry),
                        about: entry.about,
                      })}
                      checked={stands && picked.has(entry.id)}
                      disabled={!stands || busy || isEvent(entry)}
                      onChange={(e) => run.tick(e, entry.id, e.target.checked)}
                    />
                    <div className="min-w-0 flex-1">
                      <ChangeText entry={entry} />
                      <p className="mt-1 text-xs text-ink3 [overflow-wrap:anywhere]">
                        <span className="font-num">{formatDateTime(entry.at)}</span> ·{" "}
                        {origin(entry)}
                        {entry.undone_at && !cameToNothing(entry) && (
                          <>
                            {" "}
                            {say("· Undone")}{" "}
                            <span className="font-num">{formatDateTime(entry.undone_at)}</span>
                          </>
                        )}
                      </p>
                    </div>
                    {stands && (
                      <Button
                        size="sm"
                        variant="tertiary"
                        disabled={busy}
                        aria-label={
                          isEvent(entry)
                            ? say("Undo in the Calendar: {entry} {about}", {
                                entry: verb(entry),
                                about: entry.about,
                              })
                            : say("Undo: {entry} {about}", {
                                entry: verb(entry),
                                about: entry.about,
                              })
                        }
                        onClick={() => void undo(undoAssistantChanges([entry.id]))}
                      >
                        {isEvent(entry) ? say("Undo in the Calendar") : say("Undo")}
                      </Button>
                    )}
                  </div>
                  {stands && stop?.result === "changed" && (
                    <MovedOn
                      since={stop.since}
                      goAhead={say("Undo anyway")}
                      leave={say("Leave it")}
                      busy={busy}
                      onGoAhead={() => void undo(undoAssistantChanges([entry.id], true))}
                      onLeave={() => setHeld({})}
                    />
                  )}
                  {stands && stop?.result === "refused" && (
                    <Callout className="mt-2">{stop.why}</Callout>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {more && entries.length > 0 && (
        <Button
          variant="tertiary"
          className="mt-2"
          disabled={busy}
          onClick={() => {
            open.current += PAGE;
            void read();
          }}
        >
          {say("Show more")}
        </Button>
      )}
    </section>
  );
}
