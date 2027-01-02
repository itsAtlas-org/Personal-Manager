// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether and when PM asks how the day was (`mood_reminder.rs`). Off until somebody turns it on.

import { useEffect, useState } from "react";

import { moodReminder, setMoodReminder } from "../../lib/ipc";
import { say } from "../../kit/lib/words";
import { TimeField } from "../TimeField";
import { Toggle } from "../ui";

/** What is offered first. */
const USUAL = "20:00";

export function MoodReminder() {
  // Undefined until it was read.
  const [at, setAt] = useState<string | null | undefined>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    moodReminder().then(
      (now) => alive && setAt(now),
      (e) => alive && setError(String(e)),
    );
    return () => void (alive = false);
  }, []);
  const change = (to: string | null) => {
    const was = at;
    setAt(to);
    setError(null);
    setMoodReminder(to).catch((e) => {
      setAt(was);
      setError(String(e));
    });
  };
  return (
    <section
      data-help="mood-reminder"
      className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-border p-3"
    >
      <div className="flex min-h-8 flex-wrap items-center gap-3">
        <h3 className="text-sm font-medium text-ink">{say("Ask me every day")}</h3>
        {at != null && (
          <TimeField
            compact
            ariaLabel={say("When PM asks how your day was")}
            value={at}
            onChange={change}
          />
        )}
        <span className="ml-auto">
          <Toggle
            checked={at != null}
            disabled={at === undefined}
            ariaLabel={say("Ask me every day")}
            onChange={(on) => change(on ? USUAL : null)}
          />
        </span>
      </div>
      <p className="text-xs text-ink3">
        {say("A small window with the five faces, while PM is running. One press is enough.")}
      </p>
      {error !== null && (
        <p role="alert" className="text-xs text-st-due">
          {error}
        </p>
      )}
    </section>
  );
}
