// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The next two weeks, a bar for each day: how many questions come. Each bar has its number over it and its day under it,
// and says all of it in words when it is pointed at or read aloud. The day of a last look is marked in words above.

import { Tooltip, cn } from "../../../../src/kit";
import { dayInWords } from "../../../../src/kit/lib/format";
import { isoToDate } from "../../../../src/kit/lib/dateField";
import { say, sayCommas, sayCount } from "../../../../src/kit/lib/words";
import type { Ahead as AheadDay } from "../recall/outlook";

/** As high as the busiest day is, in pixels. */
const HIGH = 96;

export function Ahead({ days }: { days: readonly AheadDay[] }) {
  const most = Math.max(1, ...days.map(({ count }) => count));
  const named = (day: string): string => {
    const date = isoToDate(day);
    return date === null ? day : dayInWords(date);
  };
  const looks = days.filter(({ last }) => last.length > 0);
  return (
    <section
      aria-label={say("What comes in the next two weeks")}
      data-help="remember-ahead"
      className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius)] border border-border bg-panel p-5"
    >
      <div>
        <h2 className="font-head text-lg font-semibold text-ink">
          {say("What comes in the next two weeks")}
        </h2>
        {looks.map(({ day, last }) => (
          <p key={day} className="text-xs text-ink2">
            {say("{day}: last look at {sets}", { day: named(day), sets: sayCommas(last) })}
          </p>
        ))}
      </div>
      <ol className="flex items-end gap-1">
        {days.map(({ day, count, last }, at) => {
          const words = [
            `${at === 0 ? say("Today") : named(day)}: ${
              count === 0 ? say("nothing") : sayCount(count, "{n} question", "{n} questions")
            }`,
            ...(last.length === 0 ? [] : [say("Last look at {sets}", { sets: sayCommas(last) })]),
          ].join(". ");
          return (
            <li key={day} className="min-w-0 flex-1">
              <Tooltip label={words} className="w-full">
                <span className="flex w-full flex-col items-center justify-end gap-1">
                  <span className="sr-only">{words}</span>
                  <span aria-hidden="true" className="font-num text-xs text-ink3">
                    {count === 0 ? "" : count}
                  </span>
                  <span
                    aria-hidden="true"
                    style={{ height: count === 0 ? 2 : Math.max(4, (count / most) * HIGH) }}
                    className={cn(
                      "w-full max-w-8",
                      count === 0
                        ? "bg-border2"
                        : at === 0
                          ? "rounded-t-[4px] bg-accent"
                          : "rounded-t-[4px] bg-[color-mix(in_oklab,var(--accent)_55%,var(--panel))]",
                    )}
                  />
                  <span
                    aria-hidden="true"
                    className={cn(
                      "font-num text-xs",
                      last.length > 0 ? "font-semibold text-ink underline" : "text-ink3",
                    )}
                  >
                    {Number(day.slice(8))}
                  </span>
                </span>
              </Tooltip>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
