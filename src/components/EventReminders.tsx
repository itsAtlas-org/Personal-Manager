// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The events PM was asked to remind of, from so many days before until they are over: "Concert with Sam, in
// a week", each name a link to its record. At the top of Focus whatever panels are off, since each one was
// asked for by hand. No model writes or reads these lines. "Got it" quiets one, for a repeating event until
// its next time.

import { useEffect, useRef, useState } from "react";
import { reminderParts, untilText } from "../lib/eventPeople";
import { formatEventWhen } from "../lib/format";
import {
  dismissEventReminder,
  dueEventReminders,
  onCalendarSynced,
  onEventKeptChanged,
  onPeopleChanged,
} from "../lib/ipc";
import { subscribeUntilCleanup } from "../lib/subscribe";
import type { DueEventReminder } from "../lib/types";
import { NamedTitle } from "./calendar/parts/NamedTitle";
import { Button, Callout, Card } from "./ui";
import { say } from "../kit/lib/words";

/** How often it looks again, for a day that turned with Focus open and an event that ended. */
const LOOK_MS = 60_000;

export function EventReminders({ onOpenPerson }: { onOpenPerson?: (uid: string) => void }) {
  const [due, setDue] = useState<readonly DueEventReminder[]>([]);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    let alive = true;
    const read = () => {
      const asked = ++latest.current;
      dueEventReminders()
        .then((got) => {
          if (alive && asked === latest.current) setDue(got);
        })
        // What is on screen stays; the next look asks again.
        .catch(() => {});
    };
    read();
    const every = setInterval(read, LOOK_MS);
    const off = [onEventKeptChanged, onPeopleChanged, onCalendarSynced].map((on) =>
      subscribeUntilCleanup(() => on(read)),
    );
    return () => {
      alive = false;
      clearInterval(every);
      off.forEach((stop) => stop());
    };
  }, []);

  async function gotIt(eventId: string) {
    setError(null);
    try {
      await dismissEventReminder(eventId);
      latest.current += 1;
      setDue((was) => was.filter((d) => d.event_id !== eventId));
    } catch (e) {
      setError(String(e));
    }
  }

  if (due.length === 0 && !error) return null;
  return (
    <section aria-label={say("Reminders")} className="mb-4 w-full" data-help="event-reminders">
      {error && <Callout className="mb-2">{error}</Callout>}
      {due.length > 0 && (
        <Card className="px-4 py-1">
          <ul className="m-0 list-none divide-y divide-border p-0">
            {due.map((d) => (
              <li key={d.event_id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm text-ink [overflow-wrap:anywhere]">
                    <NamedTitle
                      parts={reminderParts(d.title, d.people)}
                      onOpenPerson={onOpenPerson}
                    />
                    , {untilText(d)}
                  </p>
                  <p className="text-xs text-ink3">{formatEventWhen(d.start, d.all_day)}</p>
                </div>
                <Button
                  variant="tertiary"
                  size="sm"
                  aria-label={say("Got it: {title}", { title: d.title })}
                  onClick={() => void gotIt(d.event_id)}
                >
                  {say("Got it")}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}
