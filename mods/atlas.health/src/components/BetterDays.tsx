// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What goes with better days, for a year: each thing with the average mood of the days with it and of those without.
// It says what goes together and never why, names nothing that goes with lower days, and says so when there is nothing
// to name or too little to look at (better.ts).

import { useMemo } from "react";

import { MOOD_STEPS, type HealthAnswer } from "../../../../src/kit/healthData";
import { formatDateOnly, formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { betterDays, DAYS_NEED, type Better } from "../health/better";
import { colourOf } from "../health/palette";
import { timeText } from "../health/words";
import { Card, Table } from "./Card";

const [LOWEST, BEST] = [MOOD_STEPS[0], MOOD_STEPS[MOOD_STEPS.length - 1]];
const moodText = (mood: number) => formatNumber(Number(mood.toFixed(1)));
const nameOf = ({ what }: Better): string =>
  "activity" in what
    ? what.activity
    : say("The night before at least {time} long", { time: timeText(what.asleep) });

export function BetterDays({
  answer,
  from,
  to,
  as,
}: {
  answer: HealthAnswer;
  /** The year on the page and the one before: in January there would be nothing to go by. */
  from: string;
  to: string;
  as: "chart" | "table";
}) {
  const { days, first, looked, found } = useMemo(
    () => betterDays(answer, { from, to }),
    [answer, from, to],
  );
  if (first === null) return null;
  const title = say("What goes with better days");
  return (
    <Card title={title} help="health-goes-with" icon="mood" area="mood">
      {looked === 0 ? (
        <p className="text-sm text-ink2">
          {say(
            "There isn't enough to compare yet: PM needs at least {n} days with something and {n} without it.",
            { n: formatNumber(DAYS_NEED) },
          )}
        </p>
      ) : found.length === 0 ? (
        <p className="text-sm text-ink2">
          {sayCount(
            looked,
            "PM compared {n} thing that has enough days. It doesn't stand out from chance.",
            "PM compared {n} things that have enough days. None of them stands out from chance.",
          )}
        </p>
      ) : as === "table" ? (
        <Table
          name={title}
          heads={[title, say("Mood with it"), say("Mood without it"), say("Days with it")]}
          rows={found.map((b) => ({
            key: nameOf(b),
            cells: [
              nameOf(b),
              moodText(b.with.mood),
              moodText(b.without.mood),
              formatNumber(b.with.days),
            ],
          }))}
        />
      ) : (
        <ul className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
          {found.map((b) => (
            <li key={nameOf(b)} data-better="" className="min-w-0 space-y-1.5">
              <p className="break-words text-sm font-medium text-ink">{nameOf(b)}</p>
              <Between from={b.without.mood} to={b.with.mood} />
              <p className="text-xs text-ink2">
                {sayCount(
                  b.with.days,
                  "{with} of 5 on {n} day with it, {without} on the others",
                  "{with} of 5 on {n} days with it, {without} on the others",
                  { with: moodText(b.with.mood), without: moodText(b.without.mood) },
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-ink3">
        {sayCount(
          days,
          "From {n} day with a mood since {day}. Things that go together needn't cause each other: a free day can bring both.",
          "From {n} days with a mood since {day}. Things that go together needn't cause each other: a free day can bring both.",
          { day: formatDateOnly(first) },
        )}
      </p>
    </Card>
  );
}

/** The two averages on the line of the five steps: a ring for the days without, a full dot for those with. */
function Between({ from, to }: { from: number; to: number }) {
  const at = (mood: number) => `${((mood - LOWEST) / (BEST - LOWEST)) * 100}%`;
  return (
    <div aria-hidden className="relative mx-1.5 h-3">
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
      {MOOD_STEPS.map((step) => (
        <div
          key={step}
          className="absolute top-1/2 h-1.5 w-px -translate-y-1/2 bg-border"
          style={{ left: at(step) }}
        />
      ))}
      <div
        className="absolute top-1/2 h-0.5 -translate-y-1/2"
        style={{
          left: at(from),
          width: `calc(${at(to)} - ${at(from)})`,
          background: colourOf("mood"),
        }}
      />
      <div
        className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-surface"
        style={{ left: at(from), borderColor: colourOf("mood") }}
      />
      <div
        className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{ left: at(to), background: colourOf("mood") }}
      />
    </div>
  );
}
