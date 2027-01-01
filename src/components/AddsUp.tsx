// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What adds up (#148): reminders that each put several facts together, such as "No reply yet from Sam to
// Cups. Order the cups is due on Friday." The backend finds the facts by fixed rules
// (`src-tauri/src/adds_up.rs`), and this words them: no model writes or reads a line. Each fact links to what
// it is about, so that the person can see where PM is wrong.

import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { dayWords } from "../lib/dayWords";
import { formatClockIso } from "../lib/format";
import {
  onCalendarSynced,
  onEventKeptChanged,
  onEventProjectsChanged,
  onMailChanged,
  onPeopleChanged,
  onTasksChanged,
  putAwayWhatAddsUp,
  whatAddsUp,
} from "../lib/ipc";
import { subjectWords } from "../lib/mail";
import { subscribeUntilCleanup } from "../lib/subscribe";
import { onTargetClick, personHref } from "../lib/targets";
import type { AddsUp as Reminder, AddsUpFact, AddsUpWho } from "../lib/types";
import { UndoStrip, useUndoNotices } from "./people/UndoStrip";
import { Button, Callout, Card } from "./ui";
import { say, sayCount, sayCountWith, sayWith } from "../kit/lib/words";

/** How often it looks again without a change: a day that turned, a meeting that began. */
const LOOK_MS = 5 * 60_000;
/** Changes come in bursts, a mailbox being read above all. */
const SETTLE_MS = 1_000;
/** More than this is a list, and nobody reads one before their day. */
const SHOWN = 3;

type Going = "today" | "as_it_is";

export function AddsUp() {
  const [found, setFound] = useState<readonly Reminder[]>([]);
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = useUndoNotices();
  const latest = useRef(0);
  const read = useRef(() => {});

  useEffect(() => {
    let alive = true;
    let soon: ReturnType<typeof setTimeout> | undefined;
    read.current = () => {
      const asked = ++latest.current;
      whatAddsUp()
        .then((got) => {
          if (alive && asked === latest.current) setFound(got);
        })
        // What is on screen stays; the next look asks again.
        .catch(() => {});
    };
    const changed = () => {
      clearTimeout(soon);
      soon = setTimeout(() => read.current(), SETTLE_MS);
    };
    read.current();
    const every = setInterval(() => read.current(), LOOK_MS);
    const off = [
      onTasksChanged,
      onMailChanged,
      onPeopleChanged,
      onCalendarSynced,
      onEventKeptChanged,
      onEventProjectsChanged,
    ].map((on) => subscribeUntilCleanup(() => on(changed)));
    return () => {
      alive = false;
      clearTimeout(soon);
      clearInterval(every);
      off.forEach((stop) => stop());
    };
  }, []);

  async function putAway(key: string, going: Going) {
    setError(null);
    try {
      await putAwayWhatAddsUp(key, going);
      // A look that is under way may still have it.
      latest.current += 1;
      setFound((was) => was.filter((r) => r.key !== key));
      undo.push(
        going === "today"
          ? say("It comes back tomorrow, if it is still so.")
          : say("It won't come back unless something about it changes."),
        () =>
          putAwayWhatAddsUp(key, "back").then(
            () => read.current(),
            (e) => setError(String(e)),
          ),
        undefined,
        "adds-up",
      );
    } catch (e) {
      setError(String(e));
    }
  }

  const shown = all ? found : found.slice(0, SHOWN);
  return (
    <>
      {(found.length > 0 || error) && (
        <section aria-label={say("What adds up")} className="mb-4 w-full" data-help="adds-up">
          {error && <Callout className="mb-2">{error}</Callout>}
          {found.length > 0 && (
            <Card className="px-4 py-1">
              <ul className="m-0 list-none divide-y divide-border p-0" onClick={onTargetClick}>
                {shown.map((r) => (
                  <Line
                    key={r.key}
                    facts={r.facts}
                    onAway={(going) => void putAway(r.key, going)}
                  />
                ))}
              </ul>
              {found.length > SHOWN && (
                <Button
                  variant="tertiary"
                  size="sm"
                  className="-ml-2 mb-1"
                  aria-expanded={all}
                  onClick={() => setAll((v) => !v)}
                >
                  {all ? say("Show less") : say("Show {n} more", { n: found.length - SHOWN })}
                </Button>
              )}
            </Card>
          )}
        </section>
      )}
      <UndoStrip notices={undo.notices} onUndo={undo.undo} onDismiss={undo.dismiss} />
    </>
  );
}

function Line({ facts, onAway }: { facts: readonly AddsUpFact[]; onAway: (going: Going) => void }) {
  const words = useId();
  const button = (going: Going, label: string) => (
    <Button variant="tertiary" size="sm" aria-describedby={words} onClick={() => onAway(going)}>
      {label}
    </Button>
  );
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 py-2">
      <p id={words} className="min-w-0 flex-1 basis-80 text-sm text-ink [overflow-wrap:anywhere]">
        {facts.map((fact, n) => (
          <Fragment key={n}>
            {n > 0 && " "}
            {factWords(fact, facts)}
          </Fragment>
        ))}
      </p>
      <div className="-mr-2 flex shrink-0">
        {button("today", say("Not today"))}
        {button("as_it_is", say("Got it"))}
      </div>
    </li>
  );
}

const open = (href: string, words: string, title?: string) => (
  <a href={href} title={title} className="text-accent-text hover:underline">
    {words}
  </a>
);
const person = (who: AddsUpWho) => open(personHref(who.uid), who.name);

/** One fact as a sentence. What the others are decides what has to be said: whom a task is for beside a meeting
 *  with them, that it isn't started beside a full calendar. */
function factWords(fact: AddsUpFact, facts: readonly AddsUpFact[]): ReactNode {
  switch (fact.kind) {
    case "letter": {
      const parts = {
        who: person(fact.who),
        mail: open(fact.href, subjectWords(fact.subject)),
        when: dayWords(fact.days, fact.on),
      };
      return fact.waits === "them"
        ? sayWith("No reply yet from {who} to {mail}, sent {when}.", parts)
        : sayWith("{who} still waits for your reply to {mail}, sent {when}.", parts);
    }
    case "due": {
      const parts = {
        task: open(fact.href, fact.title, fact.project ?? undefined),
        when: dayWords(fact.days, fact.on),
      };
      if (facts[0].kind === "meeting") {
        return fact.days < 0
          ? sayWith("You have a task for them: {task}, which was due {when}.", parts)
          : sayWith("You have a task for them: {task}, due {when}.", parts);
      }
      if (fact.days < 0) return sayWith("{task} was due {when}.", parts);
      return !fact.begun && facts.some((f) => f.kind === "booked")
        ? sayWith("{task} is due {when} and not started.", parts)
        : sayWith("{task} is due {when}.", parts);
    }
    case "open":
      return sayWith("You have a task for them: {task}.", { task: open(fact.href, fact.title) });
    case "meeting": {
      const parts = {
        who: person(fact.who),
        when: dayWords(fact.days, fact.on),
        event: open(fact.href, fact.title),
      };
      return fact.all_day
        ? sayWith("You meet {who} {when}: {event}.", parts)
        : sayWith("You meet {who} {when} at {time}: {event}.", {
            ...parts,
            time: formatClockIso(fact.start),
          });
    }
    case "more":
      return sayCountWith(
        fact.count,
        "{n} more thing is due by then and not started.",
        "{n} more things are due by then and not started.",
      );
    case "booked":
      return sayCount(
        Math.round(fact.minutes / 60),
        "Events take {n} hour of your working time until then.",
        "Events take {n} hours of your working time until then.",
      );
  }
}
