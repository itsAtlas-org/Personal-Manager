// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A card with one of several figures, chosen from a list, as a chart or as a table. And the chart of one figure by
// itself, which the body's card draws under its tiles (Body.tsx).

import { SegmentedControl, Select } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import type { HealthAnswer, HealthFigure } from "../../../../src/kit/healthData";
import type { Away } from "../health/away";
import type { Stretch, Step } from "../health/days";
import { along, figureIn, figuresIn, isMovement } from "../health/figures";
import { areaOf } from "../health/palette";
import type { Usual } from "../health/usual";
import { figureName, figureText, inChart } from "../health/words";
import { Card, Table } from "./Card";
import { Chart, Dotted } from "./Chart";

export interface Looked {
  answer: HealthAnswer;
  of: Stretch;
  steps: readonly Step[];
  /** Whether a step is a month, so that its figure is an average. */
  months: boolean;
  today: string;
  as: "chart" | "table";
  /** The person's trips, when they want them here. */
  away: Away | null;
}

/** What both ways of drawing a figure need of it. */
interface Drawn {
  look: Looked;
  /** What is usual on the day the page is about. */
  usual?: Usual | null;
  /** That day. */
  focus?: string;
  /** Stands beside a chart that says more, and keeps level with it. */
  lines?: 2 | 3;
}

export function Figures<F extends HealthFigure>({
  title,
  help,
  from,
  chosen,
  onChoose,
  usualOf,
  ...drawn
}: {
  title: string;
  help: string;
  from: readonly F[];
  chosen: F;
  onChoose: (figure: F) => void;
  usualOf?: (figure: F) => Usual | null;
} & Omit<Drawn, "usual">) {
  const { look } = drawn;
  const { answer, of, steps, months, today, as } = look;
  const there = figuresIn(from, answer, of);
  if (there.length === 0) return null;
  // What was chosen last may be missing from these days; it is shown again where it isn't.
  const figure = there.find((f) => f === chosen) ?? there[0];
  const area = areaOf(figure);
  const average = figureIn(answer, figure, of, today);
  return (
    <Card
      title={title}
      help={help}
      icon={area === "movement" ? "steps" : "heart"}
      area={area}
      beside={
        // A few stand side by side, all of them to be seen; only many are a list to open.
        there.length > 1 && there.length <= 4 ? (
          <SegmentedControl
            ariaLabel={say("What is shown of it")}
            value={figure}
            options={there.map((f) => ({ value: f, label: figureName(f) }))}
            onChange={onChoose}
          />
        ) : there.length > 1 ? (
          <Select
            aria-label={say("What is shown of it")}
            value={figure}
            className="w-auto max-w-full text-sm"
            onChange={(e) => {
              const next = there.find((f) => f === e.target.value);
              if (next) onChoose(next);
            }}
          >
            {there.map((f) => (
              <option key={f} value={f}>
                {figureName(f)}
              </option>
            ))}
          </Select>
        ) : (
          <p className="text-sm text-ink2">{figureName(figure)}</p>
        )
      }
    >
      {as === "table" ? (
        <Table
          name={figureName(figure)}
          heads={[
            months ? say("Month") : say("Day"),
            months ? say("Average of a day") : figureName(figure),
          ]}
          rows={along(steps, (step) => figureIn(answer, figure, step, today)).map(
            ({ step, has }) => ({
              key: step.from,
              cells: [step.name, has === null ? null : figureText(figure, has)],
            }),
          )}
          average={[average === null ? null : figureText(figure, average)]}
        />
      ) : (
        <FigureChart figure={figure} {...drawn} usual={usualOf?.(figure)} />
      )}
    </Card>
  );
}

/** One figure along the days or months: bars for what is counted, a line for what is measured. */
export function FigureChart({
  figure,
  look: { answer, of, steps, months, today },
  usual = null,
  focus,
  lines,
}: { figure: HealthFigure } & Drawn) {
  const average = figureIn(answer, figure, of, today);
  const text = (value: number) =>
    months
      ? say("{value} on average", { value: figureText(figure, value) })
      : figureText(figure, value);
  return (
    <Chart
      name={figureName(figure)}
      kind={isMovement(figure) ? "bars" : "line"}
      area={areaOf(figure)}
      focus={focus}
      lines={lines}
      band={usual && { from: inChart(figure, usual.from), to: inChart(figure, usual.to) }}
      places={along(steps, (step) => figureIn(answer, figure, step, today)).map(
        ({ step, has }) => ({
          step,
          value: has === null ? null : inChart(figure, has),
          says: has === null ? null : <Value>{text(has)}</Value>,
        }),
      )}
      averages={
        average === null
          ? []
          : [{ value: inChart(figure, average), text: figureText(figure, average) }]
      }
      whole={
        <div className="flex flex-wrap gap-x-6">
          {average !== null && (
            <div>
              <Dotted>{say("Average of a day")}</Dotted>
              <Value>{figureText(figure, average)}</Value>
            </div>
          )}
          {usual && (
            <div>
              <p className="text-xs text-ink3">{say("Your usual range, the band in the chart")}</p>
              <Value>
                {say("{from} to {to}", {
                  from: figureText(figure, usual.from),
                  to: figureText(figure, usual.to),
                })}
              </Value>
            </div>
          )}
        </div>
      }
    />
  );
}

export const Value = ({ children }: { children: string }) => (
  <p className="font-num font-semibold text-ink">{children}</p>
);
