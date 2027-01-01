// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What was done on one day: steps as a ring, the other figures beside it, and the day's workouts.

import type { HealthAnswer } from "../../../../src/kit/healthData";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import { minutesOf, MOVEMENT, seriesOf, workoutsIn, type Movement } from "../health/figures";
import { usualAtHome, type Away } from "../health/away";
import type { Row } from "../health/usualDay";
import { activityName, figureName, figureText, timeText } from "../health/words";
import { Card } from "./Card";
import type { Looked } from "./Figures";
import { Badge } from "./Icon";
import { Meter, Ring } from "./Ring";
import { placeText } from "./usualText";

interface Done {
  figure: Movement;
  value: number;
  /** What a whole day usually has. */
  usual: number | null;
}

const doneOn = (answer: HealthAnswer, day: string, today: string, away: Away | null): Done[] => {
  const figures = answer.days.find((d) => d.day === day)?.figures ?? {};
  return MOVEMENT.flatMap((figure) => {
    const value = figures[figure];
    if (value === undefined) return [];
    return [
      {
        figure,
        value,
        usual: usualAtHome(seriesOf(answer, figure, today), day, away)?.average ?? null,
      },
    ];
  });
};
const shareOf = ({ value, usual }: Done): number => (usual ? value / usual : 0);
const usualText = ({ figure, usual }: Done): string | null =>
  usual === null
    ? null
    : say("usually {value} in a whole day", { value: figureText(figure, usual) });

export function DayMovement({ look, rows }: { look: Looked; rows: readonly Row[] }) {
  const { answer, of, today, away } = look;
  const goesOn = of.from === today;
  const [first, ...others] = doneOn(answer, of.from, today, away);
  const workouts = workoutsIn(answer, of);
  const place = rows.find(({ key }) => key === first?.figure)?.place;
  return (
    <Card
      title={goesOn ? say("The day so far") : say("The day")}
      help="health-day"
      icon="steps"
      area="movement"
      className="flex flex-col lg:col-span-5"
    >
      {first ? (
        <div className="flex flex-1 flex-wrap items-center justify-center gap-x-6 gap-y-4">
          <div className="flex flex-col items-center gap-2 text-center">
            <Ring share={shareOf(first)}>
              <p className="font-num text-2xl font-semibold leading-tight text-ink">
                {figureText(first.figure, first.value)}
              </p>
              <p className="text-xs text-ink2">{figureName(first.figure)}</p>
            </Ring>
            <p className="max-w-44 text-xs text-ink2">
              {place ? placeText(place) : usualText(first)}
            </p>
          </div>
          {others.length > 0 && (
            <dl className="min-w-44 flex-1 space-y-4">
              {others.map((done) => (
                <div key={done.figure} data-done={done.figure} className="space-y-1.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <dt className="text-sm text-ink2">{figureName(done.figure)}</dt>
                    <dd className="font-num text-base font-semibold text-ink">
                      {figureText(done.figure, done.value)}
                    </dd>
                  </div>
                  {done.usual !== null && (
                    <>
                      <Meter share={shareOf(done)} />
                      <dd className="text-xs text-ink3">
                        {say("usually {value}", { value: figureText(done.figure, done.usual) })}
                      </dd>
                    </>
                  )}
                </div>
              ))}
            </dl>
          )}
        </div>
      ) : (
        <p className="text-sm text-ink2">
          {goesOn
            ? say("Nothing counted yet today. A watch hands its figures on late sometimes.")
            : say("PM knows of no steps on this day.")}
        </p>
      )}
      {workouts.length > 0 && (
        <ul className="space-y-2 border-t border-rule pt-3">
          {workouts.map((w) => (
            <li
              key={`${w.start}-${w.activity}`}
              className="flex items-center gap-2 text-sm text-ink"
            >
              <Badge of="weights" area="movement" small />
              <span className="min-w-0 break-words">
                {sayCommas([w.title ?? activityName(w), timeText(minutesOf(w))])}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
