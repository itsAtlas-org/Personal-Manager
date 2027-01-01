// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One day: how the night was, what was done, and each figure beside what is usual for the person. It says in, above
// or below their usual and never which is better: that is for them and their doctor.

import type { HealthFigure } from "../../../../src/kit/healthData";
import { formatNumber } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";
import { daysAwayIn, usualAtHome, withPlaces } from "../health/away";
import { addDays, stepsOf } from "../health/days";
import {
  BODY,
  figuresIn,
  isMovement,
  MOVEMENT,
  nightIn,
  seriesOf,
  sleepSeries,
  stepOf,
  type Body,
  type Movement,
} from "../health/figures";
import { areaOf, colourOf, washOf } from "../health/palette";
import { changeOf, EARLIER_DAYS, LATELY_DAYS, type Change } from "../health/usual";
import { rowsOf } from "../health/usualDay";
import { figureName, figureText, placed, timeText } from "../health/words";
import { ThisTrip, Whereabouts } from "./Away";
import { BodyCard, type Measured } from "./Body";
import { Card } from "./Card";
import { Figures, type Looked } from "./Figures";
import { Glance } from "./Glance";
import { Mark } from "./Icon";
import { Bedtimes, LastNight } from "./LastNight";
import { Moods } from "./Moods";
import { DayMovement } from "./Movement";
import { Workouts } from "./Workouts";

/** How many days the charts of this page go back. */
const BACK = 14;

export function DayView({
  look,
  movement,
  onMovement,
  body,
  onBody,
}: {
  look: Looked;
  movement: Movement;
  onMovement: (figure: Movement) => void;
  body: Body;
  onBody: (figure: Body) => void;
}) {
  const { answer, of, today, as, away } = look;
  const day = of.from;
  const goesOn = day === today;
  const back = { from: addDays(day, 1 - BACK), to: of.to };
  const lately: Looked = {
    ...look,
    of: back,
    steps: withPlaces(stepsOf("month", back), away, placed),
    months: false,
  };
  const night = nightIn(answer, of);
  const rows = rowsOf(answer, night, day, today, away);
  const measured = rows.filter((row): row is Measured =>
    (BODY as readonly string[]).includes(row.key),
  );

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      {away && <Whereabouts away={away} day={day} />}
      {as === "chart" && <Glance rows={rows} as={as} />}
      <div className="grid gap-4 lg:grid-cols-12">
        <LastNight night={night} row={rows.find(({ key }) => key === "sleep")} look={look} />
        <DayMovement look={look} rows={rows} />
      </div>
      {as === "table" ? (
        <Glance rows={rows} as={as} />
      ) : (
        <BodyCard all={measured} chosen={body} onChoose={onBody} look={lately} focus={day} />
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Bedtimes look={lately} focus={day} />
        <Figures
          title={say("Movement")}
          help="health-movement"
          from={MOVEMENT}
          chosen={movement}
          onChoose={onMovement}
          look={lately}
          focus={day}
          usualOf={(figure) => usualAtHome(seriesOf(answer, figure, today), day, away)}
        />
        <Moods look={lately} focus={day} />
        {away && <ThisTrip look={look} away={away} />}
        <Changed look={look} last={goesOn ? addDays(day, -1) : day} />
        <Workouts
          look={{ ...look, of: { from: addDays(day, -6), to: of.to } }}
          title={goesOn ? say("Workouts of the last 7 days") : say("Workouts of these 7 days")}
        />
      </div>
    </div>
  );
}

/** The last four weeks beside the twelve before them. */
function Changed({ look, last }: { look: Looked; last: string }) {
  const { answer, today, away } = look;
  const of = { from: addDays(last, 1 - LATELY_DAYS), to: addDays(last, 1) };
  const all: {
    key: HealthFigure | "sleep";
    name: string;
    text: (n: number) => string;
    has: Change | null;
  }[] = [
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
  const before = { from: addDays(of.from, -EARLIER_DAYS), to: of.from };
  const gone = away && { now: daysAwayIn(away, of), then: daysAwayIn(away, before) };
  return (
    <Card title={say("What changed")} help="health-change" icon="change" area="body">
      <p className="text-xs text-ink3">{say("The last 4 weeks beside the 12 weeks before.")}</p>
      {gone && gone.now + gone.then > 0 && (
        <p data-gone className="text-xs text-ink2">
          {say("Days you were away: {n} of the last 28, and {m} of the 84 before.", {
            n: formatNumber(gone.now),
            m: formatNumber(gone.then),
          })}
        </p>
      )}
      {changed.length === 0 ? (
        <p className="text-sm text-ink2">
          {say("Nothing differs by more than your days do anyway.")}
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {changed.map(({ key, name, text, has: { lately, earlier } }) => (
            <li key={key} data-change={key} className="flex items-start gap-3 text-sm">
              <span
                className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full"
                style={{ background: washOf(areaOf(key)), color: colourOf(areaOf(key)) }}
              >
                <Mark place={lately > earlier ? "above" : "below"} />
              </span>
              <div className="min-w-0">
                <p className="font-medium text-ink">
                  {lately > earlier
                    ? say("{figure} went up", { figure: name })
                    : say("{figure} went down", { figure: name })}
                </p>
                <p className="font-num text-ink2">
                  {say("{now} on average, {then} before", {
                    now: text(lately),
                    then: text(earlier),
                  })}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
