// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One day: how the night was, what was done, and each figure beside what is usual for the person. It says in, above
// or below their usual and never which is better: that is for them and their doctor.

import type { HealthFigure } from "../../../../src/kit/healthData";
import { formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import { addDays, dayName, stepsOf } from "../health/days";
import {
  BODY,
  figuresIn,
  isMovement,
  LASTS_DAYS,
  latestOn,
  minutesOf,
  MOVEMENT,
  nightIn,
  seriesOf,
  sleepSeries,
  stepOf,
  workoutsIn,
  type Movement,
} from "../health/figures";
import { changeOf, LATELY_DAYS, placeOf, usualOn, type Change, type Usual } from "../health/usual";
import { figureName, figureText, timeText } from "../health/words";
import { Bedtimes, LastNight } from "./LastNight";
import { Card, Table } from "./Card";
import { Figures, type Looked } from "./Figures";
import { Strip } from "./Strip";
import { Tile } from "./Tile";
import { Workouts } from "./Workouts";

/** How many days the charts of this page go back. */
const BACK = 14;

/** A figure of the day beside its usual, asleep among them. */
interface Row {
  key: HealthFigure | "sleep";
  name: string;
  value: number;
  /** When it was measured, if that was an earlier day. */
  measured: string | null;
  usual: Usual | null;
  step: number;
  text: (value: number) => string;
}

const placeText = ({ value, usual, step }: Row): string | null => {
  if (!usual) return null;
  const place = placeOf(value, usual, step);
  if (place === "inside") return say("In your usual range");
  return place === "above" ? say("Above your usual range") : say("Below your usual range");
};
const rangeText = ({ usual, text }: Row): string | null =>
  usual && say("Usually {from} to {to}", { from: text(usual.from), to: text(usual.to) });

export function DayView({
  look,
  movement,
  onMovement,
}: {
  look: Looked;
  movement: Movement;
  onMovement: (figure: Movement) => void;
}) {
  const { answer, of, today, as } = look;
  const day = of.from;
  const goesOn = day === today;
  const back = { from: addDays(day, 1 - BACK), to: of.to };
  const lately: Looked = { ...look, of: back, steps: stepsOf("month", back), months: false };

  const row = (figure: HealthFigure): Row | null => {
    const all = seriesOf(answer, figure, today);
    const has = latestOn(all, figure, day, addDays(day, -LASTS_DAYS));
    return (
      has && {
        key: figure,
        name: figureName(figure),
        value: has.value,
        measured: has.day === day ? null : has.day,
        usual: usualOn(all, has.day),
        step: stepOf(figure),
        text: (value) => figureText(figure, value),
      }
    );
  };
  const night = nightIn(answer, of);
  const asleep = sleepSeries(answer);
  const slept: Row | null = night && {
    key: "sleep",
    name: say("Time asleep"),
    value: night.asleep,
    measured: null,
    usual: usualOn(asleep, day),
    step: 1,
    text: timeText,
  };
  const rows = [slept, ...BODY.map(row), ...MOVEMENT.map(row)].filter((r) => r !== null);

  /** What was counted so far of a day that goes on, and how much a whole one usually has. */
  const counted = (figure: Movement) => {
    const value = answer.days.find((d) => d.day === day)?.figures[figure];
    const usual = usualOn(seriesOf(answer, figure, today), day);
    const has = rows.find((r) => r.key === figure);
    return {
      value: value === undefined ? null : figureText(figure, value),
      more: goesOn && value !== undefined ? say("so far") : undefined,
      before: goesOn
        ? usual &&
          say("usually {value} in a whole day", { value: figureText(figure, usual.average) })
        : has
          ? placeText(has)
          : null,
    };
  };
  const trained = workoutsIn(answer, of);
  const week = { from: addDays(day, -6), to: of.to };
  const ofWeek = workoutsIn(answer, week).length;

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <dl
        aria-label={say("In short")}
        className="grid grid-cols-2 gap-4 lg:grid-cols-4"
        data-help="health-day"
      >
        <Tile
          name={say("Asleep")}
          value={night && timeText(night.asleep)}
          before={slept && placeText(slept)}
        />
        <Tile name={figureName("steps")} {...counted("steps")} />
        <Tile name={figureName("active_minutes")} {...counted("active_minutes")} />
        <Tile
          name={say("Workouts")}
          value={trained.length > 0 ? formatNumber(trained.length) : null}
          more={
            trained.length > 0
              ? timeText(trained.reduce((sum, w) => sum + minutesOf(w), 0))
              : undefined
          }
          before={
            ofWeek > 0
              ? goesOn
                ? say("{n} in the last 7 days", { n: formatNumber(ofWeek) })
                : say("{n} in these 7 days", { n: formatNumber(ofWeek) })
              : null
          }
        />
      </dl>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 gap-4">
          <LastNight night={night} look={look} />
          <Bedtimes look={lately} />
          <Figures
            title={say("Movement")}
            help="health-movement"
            kind="bars"
            from={MOVEMENT}
            chosen={movement}
            onChoose={onMovement}
            look={lately}
          />
          <Workouts
            look={{ ...look, of: week }}
            title={goesOn ? say("Workouts of the last 7 days") : say("Workouts of these 7 days")}
          />
        </div>
        <div className="grid min-w-0 gap-4">
          {rows.length > 0 && <Compared rows={rows} as={as} />}
          <Changed look={look} last={goesOn ? addDays(day, -1) : day} />
        </div>
      </div>
    </div>
  );
}

function Compared({ rows, as }: { rows: readonly Row[]; as: Looked["as"] }) {
  const title = say("Beside your usual");
  const value = (row: Row) =>
    row.measured ? sayCommas([row.text(row.value), dayName(row.measured)]) : row.text(row.value);
  return (
    <Card title={title} help="health-usual">
      {as === "table" ? (
        <Table
          name={title}
          heads={[say("Figure"), say("This day"), say("Your usual range")]}
          rows={rows.map((row) => ({
            key: row.key,
            cells: [
              row.name,
              value(row),
              row.usual &&
                say("{from} to {to}", {
                  from: row.text(row.usual.from),
                  to: row.text(row.usual.to),
                }),
            ],
          }))}
        />
      ) : (
        <ul className="divide-y divide-rule">
          {rows.map((row) => (
            <li
              key={row.key}
              data-row={row.key}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,12rem)] items-center gap-x-4 py-2 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <p className="break-words text-xs text-ink3">{row.name}</p>
                <p className="break-words font-num text-sm font-semibold text-ink">{value(row)}</p>
              </div>
              <div className="min-w-0">
                {row.usual && <Strip value={row.value} usual={row.usual} />}
                <p className="break-words text-xs text-ink2">{placeText(row)}</p>
                <p className="break-words text-xs text-ink3">{rangeText(row)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.every(({ usual }) => usual === null) && (
        <p className="text-xs text-ink3">
          {say("PM says what is usual for you once it knows 7 days of a figure.")}
        </p>
      )}
    </Card>
  );
}

/** The last four weeks beside the twelve before them. */
function Changed({ look, last }: { look: Looked; last: string }) {
  const { answer, today } = look;
  const of = { from: addDays(last, 1 - LATELY_DAYS), to: addDays(last, 1) };
  const all: { key: string; name: string; text: (n: number) => string; has: Change | null }[] = [
    {
      key: "sleep",
      name: say("Time asleep"),
      text: timeText,
      has: changeOf(sleepSeries(answer), last),
    },
    ...[...figuresIn(BODY, answer, of), ...figuresIn(MOVEMENT, answer, of)].map((figure) => ({
      key: figure,
      name: figureName(figure),
      text: (value: number) => figureText(figure, value),
      has: changeOf(
        seriesOf(answer, figure, isMovement(figure) ? today : ""),
        last,
        stepOf(figure),
      ),
    })),
  ];
  const known = all.flatMap(({ has, ...one }) => (has ? [{ ...one, has }] : []));
  if (known.length === 0) return null;
  const changed = known.filter(({ has }) => has.changed);
  return (
    <Card title={say("What changed")} help="health-change">
      <p className="text-xs text-ink3">{say("The last 4 weeks beside the 12 weeks before.")}</p>
      {changed.length === 0 ? (
        <p className="text-sm text-ink2">
          {say("Nothing differs by more than your days do anyway.")}
        </p>
      ) : (
        <ul className="space-y-2">
          {changed.map(({ key, name, text, has: { lately, earlier } }) => (
            <li key={key} data-change={key} className="text-sm">
              <p className="text-ink">
                {lately > earlier
                  ? say("{figure} went up", { figure: name })
                  : say("{figure} went down", { figure: name })}
              </p>
              <p className="font-num text-ink2">
                {say("{now} on average, {then} before", { now: text(lately), then: text(earlier) })}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
