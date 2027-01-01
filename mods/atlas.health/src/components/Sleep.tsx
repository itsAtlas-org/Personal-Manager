// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The nights: how long, and of which stages where the watch told them apart.

import { formatClock } from "../../../../src/kit/lib/format";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import { clockOf } from "../health/days";
import { along, napsIn, nightIn, STAGES, type Night } from "../health/figures";
import { colourOf, PLAIN } from "../health/palette";
import { STAGE_NAMES, timeText } from "../health/words";
import { Card, Table } from "./Card";
import { Chart, Dotted } from "./Chart";
import { Value, type Looked } from "./Figures";

export const bedText = ({ bed }: Night): string | null =>
  bed &&
  say("{from} to {to}", {
    from: formatClock(clockOf(bed.start, bed.offset)),
    to: formatClock(clockOf(bed.end, bed.offset)),
  });

const stagesText = ({ stages, awake }: Night): string =>
  sayCommas([
    ...(stages
      ? STAGES.map((s) =>
          say("{stage} {time}", { stage: STAGE_NAMES[s], time: timeText(stages[s]) }),
        )
      : []),
    ...(awake === null ? [] : [say("awake {time}", { time: timeText(awake) })]),
  ]);

export function Sleep({ look }: { look: Looked }) {
  const { answer, of, steps, months, as } = look;
  const places = along(steps, (step) => ({
    night: nightIn(answer, step),
    naps: napsIn(answer, step),
  }));
  const average = nightIn(answer, of);
  const naps = napsIn(answer, of);
  if (average === null && naps === 0) return null;
  const nights = places.flatMap(({ has }) => (has.night ? [has.night] : []));
  const staged = nights.some((n) => n.stages);
  const withNaps = naps > 0;

  return (
    <Card
      title={say("Sleep")}
      help="health-sleep"
      icon="night"
      area="sleep"
      beside={
        as === "chart" && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink2">
            {staged &&
              STAGES.map((s) => (
                <Key key={s} colour={colourOf(s)}>
                  {STAGE_NAMES[s]}
                </Key>
              ))}
            {nights.some((n) => !n.stages) && (
              <Key colour={PLAIN}>{say("Asleep, stages not known")}</Key>
            )}
            <li className="text-ink3">{say("Hours")}</li>
          </ul>
        )
      }
    >
      {as === "table" ? (
        <Table
          name={say("Sleep")}
          heads={[
            months ? say("Month") : say("Day"),
            say("Asleep"),
            ...(staged ? STAGES.map((s) => STAGE_NAMES[s]) : []),
            say("Awake"),
            ...(months ? [] : [say("In bed")]),
            ...(withNaps ? [say("Naps")] : []),
          ]}
          rows={places.map(({ step, has: { night, naps } }) => ({
            key: step.from,
            cells: [
              step.name,
              night && timeText(night.asleep),
              ...(staged ? STAGES.map((s) => night?.stages && timeText(night.stages[s])) : []),
              night?.awake == null ? null : timeText(night.awake),
              ...(months ? [] : [night && bedText(night)]),
              ...(withNaps ? [naps > 0 ? timeText(naps) : null] : []),
            ],
          }))}
          average={
            average
              ? [
                  timeText(average.asleep),
                  ...(staged
                    ? STAGES.map((s) => average.stages && timeText(average.stages[s]))
                    : []),
                  average.awake === null ? null : timeText(average.awake),
                  ...(months ? [] : [null]),
                  ...(withNaps ? [null] : []),
                ]
              : undefined
          }
        />
      ) : (
        <Chart
          name={say("Sleep")}
          kind="bars"
          area="sleep"
          lines={3}
          averages={average ? [{ value: average.asleep / 60, text: timeText(average.asleep) }] : []}
          places={places.map(({ step, has: { night, naps } }) => ({
            step,
            value: night && night.asleep / 60,
            parts: night?.stages
              ? STAGES.map((s) => ({
                  key: s,
                  share: night.stages?.[s] ?? 0,
                  colour: colourOf(s),
                }))
              : [{ key: "all", share: 1, colour: PLAIN }],
            says: night && (
              <>
                <Value>
                  {sayCommas([
                    timeText(night.asleep),
                    ...[bedText(night)].filter((t) => t !== null),
                    ...(naps > 0 ? [say("naps {time}", { time: timeText(naps) })] : []),
                  ])}
                </Value>
                <p className="text-xs">{stagesText(night)}</p>
              </>
            ),
          }))}
          whole={
            average && (
              <>
                <Dotted>{say("Average of a night")}</Dotted>
                <Value>{timeText(average.asleep)}</Value>
                <p className="text-xs">{stagesText(average)}</p>
              </>
            )
          }
        />
      )}
    </Card>
  );
}

const Key = ({ colour, children }: { colour: string; children: string }) => (
  <li className="flex items-center gap-1.5">
    <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: colour }} />
    {children}
  </li>
);
