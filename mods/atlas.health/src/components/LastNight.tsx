// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The night of one day, and when the person went to bed and got up in the days before.

import { useTheme } from "../../../../src/kit";
import { formatClock } from "../../../../src/kit/lib/format";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import { addDays, dateOf } from "../health/days";
import { along, bedOf, bedSeries, napsIn, nightIn, STAGES, type Night } from "../health/figures";
import { stageColour } from "../health/palette";
import { usualOn } from "../health/usual";
import { STAGE_NAMES, timeText } from "../health/words";
import { Card, Table } from "./Card";
import { Chart } from "./Chart";
import { Value, type Looked } from "./Figures";
import { bedText } from "./Sleep";

export function LastNight({ night, look }: { night: Night | null; look: Looked }) {
  const { mode } = useTheme();
  const naps = napsIn(look.answer, look.of);
  if (night === null && naps === 0) return null;
  const stages = night?.stages ?? null;
  const all = stages ? STAGES.reduce((sum, s) => sum + stages[s], 0) : 0;
  return (
    <Card title={say("The night")} help="health-night">
      {night && (
        <div>
          <p className="break-words font-num text-lg font-semibold text-ink">{bedText(night)}</p>
          <p className="text-sm text-ink2">
            {sayCommas([
              say("Asleep {time}", { time: timeText(night.asleep) }),
              ...(night.awake === null
                ? []
                : [say("awake {time}", { time: timeText(night.awake) })]),
            ])}
          </p>
        </div>
      )}
      {stages && all > 0 && (
        <>
          <div aria-hidden className="flex h-4 gap-[2px] overflow-hidden rounded-[4px]">
            {STAGES.filter((s) => stages[s] > 0).map((s) => (
              <div
                key={s}
                data-stage={s}
                style={{ flex: `${stages[s]} 1 0%`, background: stageColour(s, mode) }}
              />
            ))}
          </div>
          <dl className="grid grid-cols-3 gap-2">
            {STAGES.map((s) => (
              <div key={s} className="min-w-0">
                <dt className="flex items-center gap-1.5 text-xs text-ink2">
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-[2px]"
                    style={{ background: stageColour(s, mode) }}
                  />
                  {STAGE_NAMES[s]}
                </dt>
                <dd className="font-num text-sm font-semibold text-ink">{timeText(stages[s])}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {naps > 0 && (
        <p className="text-sm text-ink2">{say("naps {time}", { time: timeText(naps) })}</p>
      )}
    </Card>
  );
}

/** A time of day from its minutes after midnight, or before for less than 0. */
function clockText(minutes: number): string {
  const d = dateOf("2026-01-02");
  return formatClock(new Date(d.getFullYear(), 0, 2, 0, Math.round(minutes)));
}

/** Bedtimes: how regular they are is easier seen than said. */
export function Bedtimes({ look }: { look: Looked }) {
  const { answer, of, steps, as } = look;
  const places = along(steps, (step) => {
    const night = nightIn(answer, step);
    return { night, bed: bedOf(night, step.from) };
  });
  const beds = places.flatMap(({ has: { bed } }) => (bed ? [bed] : []));
  if (beds.length < 2) return null;
  const title = say("When you slept");
  if (as === "table") {
    return (
      <Card title={title} help="health-bed">
        <Table
          name={title}
          heads={[say("Day"), say("To bed"), say("Up")]}
          rows={places.map(({ step, has: { bed } }) => ({
            key: step.from,
            cells: [step.name, bed && clockText(bed.from), bed && clockText(bed.to)],
          }))}
        />
      </Card>
    );
  }
  // A line every two hours, or every four where the days differ that much.
  const [first, last] = [Math.min(...beds.map((b) => b.from)), Math.max(...beds.map((b) => b.to))];
  const every = last - first > 14 * 60 ? 240 : 120;
  const lines = [Math.floor(first / every) * every];
  while (lines[lines.length - 1] < last) lines.push(lines[lines.length - 1] + every);
  const series = bedSeries(answer);
  const day = addDays(of.to, -1);
  const usual = { from: usualOn(series.from, day), to: usualOn(series.to, day) };
  return (
    <Card title={title} help="health-bed">
      <Chart
        name={title}
        kind="spans"
        scale={{ at: lines, text: clockText }}
        places={places.map(({ step, has: { night, bed } }) => ({
          step,
          value: bed && bed.to,
          from: bed?.from,
          says: night && <Value>{bedText(night) ?? ""}</Value>,
        }))}
        whole={
          usual.from && usual.to ? (
            <>
              <p className="text-xs text-ink3">{say("Usually, on average")}</p>
              <Value>
                {say("{from} to {to}", {
                  from: clockText(usual.from.average),
                  to: clockText(usual.to.average),
                })}
              </Value>
            </>
          ) : null
        }
      />
    </Card>
  );
}
