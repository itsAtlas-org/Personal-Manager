// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The moods of an app that logs them, beside everything else on the page: day by day or month by month, how they are
// spread, and by weekday. In the person's own words for them. A low day is pale and never red, and the page says
// nothing about why.

import { MOOD_STEPS, type MoodEntry, type MoodStep } from "../../../../src/kit/healthData";
import { formatClock, formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCommas, sayCount } from "../../../../src/kit/lib/words";
import { dateOf, inside, weekdayName } from "../health/days";
import { along } from "../health/figures";
import { moodIn, moodsIn, spreadOf, weekdaysOf, wordFor, type Share } from "../health/moods";
import { moodColour } from "../health/palette";
import { Card, Table } from "./Card";
import { Chart, Dotted } from "./Chart";
import { Value, type Looked } from "./Figures";

/** "3.6 of 5". */
const moodText = (mood: number): string =>
  say("{n} of 5", { n: formatNumber(Number(mood.toFixed(1))) });

const Dot = ({ step }: { step: MoodStep }) => (
  <span
    aria-hidden
    className="size-3 shrink-0 rounded-full"
    style={{ background: moodColour(step) }}
  />
);

/** Each day's mood, or each month's average. Above it, on the page of one day, what was written on that day. */
export function Moods({ look, focus, lines }: { look: Looked; focus?: string; lines?: 2 | 3 }) {
  const { answer, of, steps, months, as } = look;
  const average = moodIn(answer, of);
  if (average === null) return null;
  const title = say("Mood");
  const places = along(steps, (step) => ({
    mood: moodIn(answer, step),
    entries: moodsIn(answer, step),
  }));
  const said = (mood: number) =>
    months ? say("{value} on average", { value: moodText(mood) }) : moodText(mood);
  return (
    <Card title={title} help="health-mood" icon="mood" area="mood">
      {focus !== undefined && <Entries moods={answer.moods.filter(({ day }) => day === focus)} />}
      {as === "table" ? (
        <Table
          name={title}
          heads={[months ? say("Month") : say("Day"), title, say("Entries")]}
          rows={places.map(({ step, has: { mood, entries } }) => ({
            key: step.from,
            cells: [
              step.name,
              mood === null ? null : said(mood),
              entries.length === 0 ? null : formatNumber(entries.length),
            ],
          }))}
          average={[moodText(average), null]}
        />
      ) : (
        <Chart
          name={title}
          kind="line"
          area="mood"
          focus={focus}
          lines={lines}
          scale={{ at: MOOD_STEPS, text: (step) => wordFor(answer, step) ?? formatNumber(step) }}
          wordy
          averages={[{ value: average, text: formatNumber(Number(average.toFixed(1))) }]}
          places={places.map(({ step, has: { mood, entries } }) => ({
            step,
            value: mood,
            says: mood !== null && (
              <div className="flex flex-wrap gap-x-3">
                <Value>{said(mood)}</Value>
                {!months && (
                  <p className="min-w-0 truncate">
                    {sayCommas([...new Set(entries.map(({ name }) => name))])}
                  </p>
                )}
              </div>
            ),
          }))}
          whole={
            <div>
              <Dotted>{say("Average of a day")}</Dotted>
              <Value>{moodText(average)}</Value>
            </div>
          }
        />
      )}
    </Card>
  );
}

function Entries({ moods }: { moods: readonly MoodEntry[] }) {
  if (moods.length === 0)
    return <p className="text-sm text-ink2">{say("No mood was logged on this day.")}</p>;
  return (
    <ul className="divide-y divide-rule">
      {moods.map(({ day, time, name, step, activities, title, note }, i) => (
        <li key={i} data-mood={step} className="space-y-1 py-2 text-sm first:pt-0 last:pb-0">
          <div className="flex items-center gap-2">
            <Dot step={step} />
            <p className="min-w-0 break-words font-medium text-ink">{name}</p>
            {time !== undefined && (
              <p className="ml-auto shrink-0 font-num text-xs text-ink3">{atClock(day, time)}</p>
            )}
          </div>
          {activities.length > 0 && (
            <p className="break-words text-xs text-ink3">{sayCommas(activities)}</p>
          )}
          {title !== undefined && <p className="break-words text-ink">{title}</p>}
          {note !== undefined && (
            <p className="whitespace-pre-line break-words text-ink2">{note}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

function atClock(day: string, time: string): string {
  const at = dateOf(day);
  const [hours, minutes] = time.split(":").map(Number);
  at.setHours(hours, minutes);
  return formatClock(at);
}

/** How often each mood was logged, and how the weekdays differ. For a month or a year: a week is read off its chart. */
export function MoodSpread({ look: { answer, of } }: { look: Looked }) {
  const moods = answer.moods.filter(({ day }) => inside(day, of));
  if (moods.length === 0) return null;
  const spread = spreadOf(moods);
  const most = Math.max(...spread.map(({ entries }) => entries));
  const weekdays = weekdaysOf(answer, of);
  return (
    <Card title={say("How your moods are spread")} help="health-mood" icon="mood" area="mood">
      <div className={`grid gap-x-10 gap-y-6 ${weekdays ? "lg:grid-cols-2" : ""}`}>
        <div className="space-y-3">
          <p className="text-xs text-ink3">{sayCount(moods.length, "{n} entry", "{n} entries")}</p>
          <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5">
            {spread.map(({ step, names, entries }) => (
              <div key={step} data-spread={step} className="contents">
                <dt className="max-w-40 break-words text-sm text-ink2">
                  {names.length > 0
                    ? sayCommas(names)
                    : (wordFor(answer, step) ?? formatNumber(step))}
                </dt>
                <dd aria-hidden className="h-3">
                  {entries > 0 && (
                    <div
                      className="h-full min-w-[3px] rounded-[4px]"
                      style={{ width: `${(entries / most) * 100}%`, background: moodColour(step) }}
                    />
                  )}
                </dd>
                <dd className="text-right font-num text-sm font-semibold text-ink">
                  {formatNumber(entries)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        {weekdays && (
          <div className="space-y-3">
            <p className="text-xs text-ink3">{say("By weekday, with the average of a day")}</p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5">
              {weekdays.map(({ day, mood, spread }) => (
                <div key={day} data-weekday={day} className="contents">
                  <dt className="text-sm text-ink2">{weekdayName(day)}</dt>
                  <dd aria-hidden>
                    <Shares spread={spread} />
                  </dd>
                  <dd className="text-right font-num text-sm font-semibold text-ink">
                    {mood === null ? (
                      <span className="sr-only">{say("Nothing known")}</span>
                    ) : (
                      formatNumber(Number(mood.toFixed(1)))
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </Card>
  );
}

/** One bar in parts, the lowest mood at its left. Each part's colour is named in the list beside it. */
const Shares = ({ spread }: { spread: readonly Share[] }) => (
  <div className="flex h-3 gap-[2px] overflow-hidden rounded-[4px]">
    {[...spread]
      .reverse()
      .filter(({ entries }) => entries > 0)
      .map(({ step, entries }) => (
        <div key={step} style={{ flex: `${entries} 1 0%`, background: moodColour(step) }} />
      ))}
  </div>
);
