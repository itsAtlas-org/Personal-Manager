// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every day's mood at a glance: a month with a face on each day, or a year in washes. A day with several entries
// shows their average. A day without one is only empty: nothing counts them or asks why.

import { useMemo } from "react";

import { addDays, dayKey, startOfDay } from "../../lib/calendar-layout";
import { dayInWords, formatNumber, localFormat, monthAndYear, monthName } from "../../lib/format";
import { averages, moodWord } from "../../lib/moodDiary";
import { moodTint } from "../../theme/moodTint";
import type { MoodEntry } from "../../lib/types";
import { say, sayCommas } from "../../kit/lib/words";
import { MiniMonth } from "../../kit/ui/MiniMonth";
import { Button, IconButton, SegmentedControl, cn } from "../ui";
import { MoodFace } from "./MoodFace";

const weekdayShort = localFormat({ weekday: "short" });

export type Shown = "month" | "year";

interface Props {
  shown: Shown;
  onShown: (shown: Shown) => void;
  /** Any day of the month or the year that is to be seen. */
  at: Date;
  onAt: (at: Date) => void;
  today: Date;
  selected: Date;
  onSelect: (day: Date) => void;
  entries: readonly MoodEntry[];
  /** The words for the steps 1 to 5. */
  words: readonly string[];
  className?: string;
}

export function MoodCalendar(props: Props) {
  const { shown, onShown, at, onAt, today, onSelect, entries, words } = props;
  const moods = useMemo(() => averages(entries), [entries]);
  const year = at.getFullYear();
  const step = (by: number) =>
    onAt(shown === "year" ? new Date(year + by, 0, 1) : new Date(year, at.getMonth() + by, 1));
  const last = shown === "year" ? new Date(year + 1, 0, 1) : new Date(year, at.getMonth() + 1, 1);
  return (
    <section
      aria-label={say("Your moods in a calendar")}
      className={cn("flex flex-col gap-3", props.className)}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <IconButton
          label={shown === "year" ? say("The year before") : say("The month before")}
          variant="ghost"
          onClick={() => step(-1)}
        >
          ‹
        </IconButton>
        <h2 className="pm-h2 min-w-36 text-center" aria-live="polite">
          {shown === "year" ? String(year) : monthAndYear(at)}
        </h2>
        <IconButton
          label={shown === "year" ? say("The next year") : say("The next month")}
          variant="ghost"
          disabled={last > today}
          onClick={() => step(1)}
        >
          ›
        </IconButton>
        <Button
          variant="tertiary"
          size="sm"
          onClick={() => {
            onAt(today);
            onSelect(today);
          }}
        >
          {say("Today")}
        </Button>
        <SegmentedControl
          className="ml-auto"
          ariaLabel={say("How much to show")}
          value={shown}
          onChange={onShown}
          options={[
            { value: "month", label: say("Month") },
            { value: "year", label: say("Year") },
          ]}
        />
      </div>
      {shown === "month" ? <Month {...props} moods={moods} /> : <Year {...props} moods={moods} />}
      <Counts entries={entries} at={at} shown={shown} words={words} />
    </section>
  );
}

type Of = Props & { moods: ReadonlyMap<string, number> };

function Month({ at, today, selected, onSelect, moods, words }: Of) {
  const weeks = useMemo(() => {
    const first = new Date(at.getFullYear(), at.getMonth(), 1);
    const lead = (first.getDay() + 6) % 7;
    const days = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
    const start = addDays(startOfDay(first), -lead);
    return Array.from({ length: Math.ceil((lead + days) / 7) }, (_, w) =>
      Array.from({ length: 7 }, (_, d) => addDays(start, w * 7 + d)),
    );
  }, [at]);
  const [todayKey, chosen] = [dayKey(today), dayKey(selected)];
  return (
    <div>
      <div aria-hidden className="grid grid-cols-7">
        {weeks[0].map((day) => (
          <span key={day.getDay()} className="pb-1 text-center text-xs text-ink3">
            {weekdayShort(day)}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {weeks.flat().map((day) => {
          const key = dayKey(day);
          if (day.getMonth() !== at.getMonth()) return <span key={key} />;
          const mood = moods.get(key);
          return (
            <button
              key={key}
              type="button"
              data-day={key}
              disabled={key > todayKey}
              aria-pressed={key === chosen}
              aria-current={key === todayKey ? "date" : undefined}
              aria-label={sayCommas([dayInWords(day), moodWord(mood, words)])}
              onClick={() => onSelect(day)}
              className={cn(
                "flex flex-col items-center gap-0.5 rounded-[var(--radius)] border px-0.5 pb-1.5 pt-1 transition-colors enabled:hover:border-ink4 disabled:opacity-40",
                key === chosen ? "border-ink bg-surface" : "border-transparent",
              )}
            >
              <span
                className={cn(
                  "font-num text-xs",
                  key === todayKey ? "font-semibold text-accent-text" : "text-ink3",
                )}
              >
                {day.getDate()}
              </span>
              {mood === undefined ? (
                <span
                  aria-hidden
                  className="size-8 rounded-full border border-dashed border-border2"
                />
              ) : (
                <MoodFace mood={mood} className="size-8" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Year({ at, today, selected, onSelect, onAt, onShown, moods, words }: Of) {
  const year = at.getFullYear();
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-x-5 gap-y-4">
      {Array.from({ length: 12 }, (_, month) => (
        <div key={month}>
          <Button
            variant="tertiary"
            size="sm"
            className="-ml-2"
            disabled={new Date(year, month, 1) > today}
            onClick={() => {
              onAt(new Date(year, month, 1));
              onShown("month");
            }}
          >
            {monthName(new Date(year, month, 1))}
          </Button>
          <MiniMonth
            year={year}
            month={month}
            today={today}
            selected={selected}
            cellPx={22}
            shape="square"
            isDisabled={(day) => day > today}
            onSelectDay={onSelect}
            tintOf={(day) => {
              const mood = moods.get(dayKey(day));
              return mood === undefined
                ? undefined
                : { background: moodTint(mood), words: moodWord(mood, words) };
            }}
          />
        </div>
      ))}
    </div>
  );
}

/** How often each mood is there, the best first. */
function Counts({ entries, at, shown, words }: Pick<Props, "entries" | "at" | "shown" | "words">) {
  const begins = dayKey(new Date(at.getFullYear(), at.getMonth(), 1)).slice(
    0,
    shown === "year" ? 4 : 7,
  );
  const here = entries.filter(({ day }) => day.startsWith(begins));
  if (here.length === 0) return null;
  return (
    <ul
      className="flex flex-wrap gap-x-4 gap-y-1.5"
      aria-label={say("How often each mood is there")}
    >
      {[5, 4, 3, 2, 1].map((step) => (
        <li key={step} className="flex items-center gap-1.5 text-xs text-ink2">
          <MoodFace mood={step} className="size-5" />
          <span className="min-w-0 max-w-32 truncate">{words[step - 1]}</span>
          <span className="font-num font-semibold text-ink">
            {formatNumber(here.filter((e) => e.step === step).length)}
          </span>
        </li>
      ))}
    </ul>
  );
}
