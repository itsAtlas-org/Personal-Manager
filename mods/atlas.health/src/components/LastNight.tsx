// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The night of one day, and when the person went to bed and got up in the days before.

import { formatClock } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";
import { isNightAway, usualAtHome } from "../health/away";
import { dateOf } from "../health/days";
import {
  along,
  bedIn,
  bedOf,
  bedSeries,
  napsIn,
  STAGES,
  stageSeries,
  type Night,
  type Stage,
} from "../health/figures";
import { colourOf, PLAIN, washOf } from "../health/palette";
import type { Row } from "../health/usualDay";
import { STAGE_NAMES, timeText } from "../health/words";
import { Card, Table } from "./Card";
import { Chart, Dotted } from "./Chart";
import { Mark } from "./Icon";
import { Value, type Looked } from "./Figures";
import { bedText } from "./Sleep";
import { placeText } from "./usualText";

/** A time of day from its minutes after midnight, or before for less than 0. */
export function clockText(minutes: number): string {
  const d = dateOf("2026-01-02");
  return formatClock(new Date(d.getFullYear(), 0, 2, 0, Math.round(minutes)));
}

/** The lines of a clock that holds all of it: one every two hours, or every four where it is that long. */
function hoursOf(first: number, last: number): number[] {
  const every = last - first > 14 * 60 ? 240 : 120;
  const lines = [Math.floor(first / every) * every];
  while (lines[lines.length - 1] < last) lines.push(lines[lines.length - 1] + every);
  return lines;
}

interface Bed {
  from: number;
  to: number;
}

/** The night of the day, the page's first card: how long, when, and of which stages, each beside the usual. */
export function LastNight({ night, row, look }: { night: Night | null; row?: Row; look: Looked }) {
  const { answer, of, away } = look;
  const naps = napsIn(answer, of);
  const bed = bedOf(night, of.from);
  const series = bedSeries(answer);
  const [from, to] = [series.from, series.to].map((all) =>
    usualAtHome(all, of.from, away, isNightAway),
  );
  const usualBed = from && to ? { from: from.average, to: to.average } : null;
  return (
    <Card
      title={say("The night")}
      help="health-night"
      icon="night"
      area="sleep"
      className="lg:col-span-7"
    >
      {night ? (
        <>
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
            <div>
              <p className="break-words font-num text-4xl font-semibold leading-none text-ink">
                {timeText(night.asleep)}
              </p>
              <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-ink2">
                {say("Asleep")}
                {row?.place && (
                  <span className="flex items-center gap-1.5">
                    <span style={{ color: row.place === "inside" ? PLAIN : colourOf("sleep") }}>
                      <Mark place={row.place} />
                    </span>
                    {placeText(row.place)}
                  </span>
                )}
              </p>
            </div>
            {row?.usual && (
              <p className="text-xs text-ink3">
                {say("Usually {from} to {to}", {
                  from: row.text(row.usual.from),
                  to: row.text(row.usual.to),
                })}
              </p>
            )}
          </div>
          {bed && <Clock bed={bed} usual={usualBed} text={bedText(night) ?? ""} />}
          <Stages night={night} look={look} />
        </>
      ) : (
        <p className="text-sm text-ink2">
          {say("PM knows nothing of this night. A watch hands its figures on late sometimes.")}
        </p>
      )}
      {naps > 0 && (
        <p className="text-sm text-ink2">{say("naps {time}", { time: timeText(naps) })}</p>
      )}
    </Card>
  );
}

/** From going to bed to getting up along the hours, and the usual night as a band behind it. */
function Clock({ bed, usual, text }: { bed: Bed; usual: Bed | null; text: string }) {
  const lines = hoursOf(
    Math.min(bed.from, usual?.from ?? bed.from),
    Math.max(bed.to, usual?.to ?? bed.to),
  );
  const [first, last] = [lines[0], lines[lines.length - 1]];
  const at = (minutes: number) => `${((minutes - first) / (last - first)) * 100}%`;
  const wide = (b: Bed) => `${((b.to - b.from) / (last - first)) * 100}%`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap justify-between gap-x-4 text-sm">
        <p className="font-num font-semibold text-ink">{text}</p>
        {usual && (
          <p className="flex items-center gap-1.5 font-num text-xs text-ink3">
            <span
              aria-hidden
              className="h-2.5 w-4 rounded-[3px]"
              style={{ background: washOf("sleep", 22) }}
            />
            {say("usually {from} to {to}", {
              from: clockText(usual.from),
              to: clockText(usual.to),
            })}
          </p>
        )}
      </div>
      <div aria-hidden className="mx-4">
        <div className="relative h-9">
          {lines.map((line) => (
            <div
              key={line}
              className="absolute inset-y-0 border-l border-rule"
              style={{ left: at(line) }}
            />
          ))}
          {usual && (
            <div
              className="absolute inset-y-0 rounded-[6px]"
              style={{ left: at(usual.from), width: wide(usual), background: washOf("sleep", 22) }}
            />
          )}
          <div
            data-night
            className="absolute inset-y-2.5 rounded-full"
            style={{ left: at(bed.from), width: wide(bed), background: colourOf("sleep") }}
          />
        </div>
        <div className="relative mt-1 h-4 font-num text-xs text-ink3">
          {lines.map((line) => (
            <span
              key={line}
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: at(line) }}
            >
              {clockText(line)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** A bar for each stage and for lying awake, with a line where the person's average is. */
function Stages({ night, look: { answer, of, away } }: { night: Night; look: Looked }) {
  const { stages, awake } = night;
  if (!stages && awake === null) return null;
  const all = [
    ...(stages
      ? STAGES.map((stage) => ({
          key: stage as Stage | "awake",
          name: STAGE_NAMES[stage],
          minutes: stages[stage],
          usual:
            usualAtHome(stageSeries(answer, stage), of.from, away, isNightAway)?.average ?? null,
          colour: colourOf(stage),
        }))
      : []),
    ...(awake === null
      ? []
      : [
          {
            key: "awake" as const,
            name: say("Awake"),
            minutes: awake,
            usual: null,
            colour: PLAIN,
          },
        ]),
  ];
  const most = Math.max(...all.flatMap(({ minutes, usual }) => [minutes, usual ?? 0]), 1);
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
      {all.map(({ key, name, minutes, usual, colour }) => (
        <div key={key} data-stage={key} className="contents">
          <dt className="text-sm text-ink2">{name}</dt>
          <dd aria-hidden className="relative mr-1 h-3">
            <div
              className="h-full min-w-[3px] rounded-[4px]"
              style={{ width: `${(minutes / most) * 100}%`, background: colour }}
            />
            {usual !== null && (
              <div
                className="absolute -inset-y-1 w-[3px] -translate-x-1/2 rounded-full bg-ink ring-2 ring-surface"
                style={{ left: `${(usual / most) * 100}%` }}
              />
            )}
          </dd>
          <dd className="text-right font-num text-sm font-semibold text-ink">
            {timeText(minutes)}
          </dd>
          <dd className="hidden items-center justify-end gap-1.5 font-num text-xs text-ink3 sm:flex">
            {usual !== null && (
              <>
                <span aria-hidden className="h-3 w-[3px] rounded-full bg-ink" />
                {say("usually {value}", { value: timeText(usual) })}
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Bedtimes: how regular they are is easier seen than said. In a year, each month's on average. */
export function Bedtimes({ look, focus, lines }: { look: Looked; focus?: string; lines?: 2 | 3 }) {
  const { answer, of, steps, months, as } = look;
  const places = along(steps, (step) => bedIn(answer, step));
  const beds = places.flatMap(({ has }) => has ?? []);
  const average = bedIn(answer, of);
  if (beds.length < 2 || average === null) return null;
  const title = say("When you slept");
  const spanText = ({ from, to }: Bed) => {
    const words = { from: clockText(from), to: clockText(to) };
    return months ? say("{from} to {to} on average", words) : say("{from} to {to}", words);
  };
  if (as === "table") {
    return (
      <Card title={title} help="health-bed" icon="clock" area="sleep">
        <Table
          name={title}
          heads={[months ? say("Month") : say("Day"), say("To bed"), say("Up")]}
          rows={places.map(({ step, has: bed }) => ({
            key: step.from,
            cells: [step.name, bed && clockText(bed.from), bed && clockText(bed.to)],
          }))}
          average={[clockText(average.from), clockText(average.to)]}
        />
      </Card>
    );
  }
  return (
    <Card title={title} help="health-bed" icon="clock" area="sleep">
      <Chart
        name={title}
        kind="spans"
        area="sleep"
        focus={focus}
        lines={lines}
        scale={{
          at: hoursOf(Math.min(...beds.map((b) => b.from)), Math.max(...beds.map((b) => b.to))),
          text: clockText,
        }}
        averages={[average.from, average.to].map((value) => ({ value, text: clockText(value) }))}
        places={places.map(({ step, has: bed }) => ({
          step,
          value: bed && bed.to,
          from: bed?.from,
          says: bed && <Value>{spanText(bed)}</Value>,
        }))}
        whole={
          <div className="flex flex-wrap gap-x-6">
            <div>
              <Dotted>{say("To bed, on average")}</Dotted>
              <Value>{clockText(average.from)}</Value>
            </div>
            <div>
              <Dotted>{say("Up, on average")}</Dotted>
              <Value>{clockText(average.to)}</Value>
            </div>
          </div>
        }
      />
    </Card>
  );
}
