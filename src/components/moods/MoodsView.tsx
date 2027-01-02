// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Moods tab (#1729): one of five moods a day, what was done, and a calendar of all of them. What another app
// wrote and what is entered here are one history.

import { useMemo, useState } from "react";

import { addDays, dayKey, startOfDay } from "../../lib/calendar-layout";
import { takeOverMoods } from "../../lib/ipc";
import {
  putElsewhereAway,
  readElsewhereAway,
  useMoodDiary,
  useMoodEntries,
} from "../../lib/moodDiary";
import type { MoodDiary } from "../../lib/types";
import { useNowTick } from "../../lib/useNowTick";
import { say, sayCommas } from "../../kit/lib/words";
import { Button, Callout, Explain, cn } from "../ui";
import { MoodCalendar, type Shown } from "./MoodCalendar";
import { MoodChoicesDialog } from "./MoodChoicesDialog";
import { MoodDayPanel } from "./MoodDayPanel";
import { MoodReminder } from "./MoodReminder";

export function MoodsView() {
  const todayKey = dayKey(useNowTick());
  // The same Date all day, so that a tick draws nothing again.
  const today = useMemo(() => {
    const [y, m, d] = todayKey.split("-").map(Number);
    return new Date(y, m - 1, d);
  }, [todayKey]);
  const [selected, setSelected] = useState(today);
  const [at, setAt] = useState(today);
  const [shown, setShown] = useState<Shown>("month");
  const [editing, setEditing] = useState(false);

  // Whoever had today open still has today open after midnight.
  const [was, setWas] = useState(today);
  if (was !== today) {
    setWas(today);
    if (dayKey(selected) === dayKey(was)) setSelected(today);
  }

  const year = at.getFullYear();
  const all = useMoodEntries(`${year}-01-01`, `${year + 1}-01-01`);
  const day = useMoodEntries(dayKey(selected), dayKey(addDays(startOfDay(selected), 1)));
  const diary = useMoodDiary();
  const error = diary.error ?? day.error ?? all.error;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-3">
        <div>
          <div className="flex items-center gap-1.5">
            <h1 className="pm-h1">{say("Moods")}</h1>
            <Explain title={say("Who sees your moods?")}>
              <p>
                {say(
                  "Only you. They are kept encrypted on this computer, and in your backups. The assistant may look at them only if you turn that on in Settings, under Assistant, and it never reads your notes.",
                )}
              </p>
              <p>{say("Moods you brought in from Daylio are here too, in the same calendar.")}</p>
            </Explain>
          </div>
          <p className="text-xs text-ink3">{say("Pick a day, then how it was.")}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={diary.data === null}
          onClick={() => setEditing(true)}
        >
          {say("Change what you can pick…")}
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-6xl flex-col gap-5 px-6 py-5">
          {error !== null && (
            <Callout tone="danger" size="sm" role="alert">
              <div className="flex flex-wrap items-center gap-2">
                <span>{error}</span>
                <Button
                  variant="tertiary"
                  size="sm"
                  onClick={() => {
                    diary.reload();
                    day.reload();
                    all.reload();
                  }}
                >
                  {say("Try again")}
                </Button>
              </div>
            </Callout>
          )}
          {diary.data !== null && diary.data.elsewhere.activities.length > 0 && (
            <FromElsewhere names={diary.data.elsewhere.activities} onTaken={diary.put} />
          )}
          <div
            className={cn(
              "grid items-start gap-x-10 gap-y-8",
              // A year needs the width; beside a month the day's page scrolls and the month stays.
              shown === "month" && "lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]",
            )}
          >
            <div className={cn("flex flex-col gap-5", shown === "month" && "lg:sticky lg:top-5")}>
              <MoodCalendar
                shown={shown}
                onShown={setShown}
                at={at}
                onAt={setAt}
                today={today}
                selected={selected}
                onSelect={setSelected}
                entries={all.data ?? []}
                words={diary.data?.choices.words ?? []}
              />
              <MoodReminder />
            </div>
            {diary.data !== null && day.data !== null && (
              <MoodDayPanel
                key={dayKey(selected)}
                day={selected}
                today={today}
                entries={day.data}
                choices={diary.data.choices}
              />
            )}
          </div>
        </div>
      </div>
      {editing && diary.data !== null && (
        <MoodChoicesDialog
          choices={diary.data.choices}
          onChanged={diary.put}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  );
}

/** What the person picked from in another app, offered once for PM's own list. */
function FromElsewhere({
  names,
  onTaken,
}: {
  names: readonly string[];
  onTaken: (diary: MoodDiary) => void;
}) {
  const [away, setAway] = useState(readElsewhereAway);
  const [only, setOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (away) return null;
  const take = async () => {
    setBusy(true);
    try {
      onTaken(await takeOverMoods(only));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  return (
    <Callout tone="info" size="sm" body="ink">
      <div className="flex flex-col items-start gap-2">
        <p className="font-medium text-ink">{say("Pick from what you had in Daylio?")}</p>
        <p className="line-clamp-2 break-words">{sayCommas(names.slice(0, 30))}</p>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={only}
            onChange={(e) => setOnly(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          {say("Only these, without the ones PM comes with")}
        </label>
        {error !== null && <p role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void take()}>
            {say("Use mine")}
          </Button>
          <Button
            variant="tertiary"
            size="sm"
            disabled={busy}
            onClick={() => {
              putElsewhereAway();
              setAway(true);
            }}
          >
            {say("No, thanks")}
          </Button>
        </div>
      </div>
    </Callout>
  );
}
