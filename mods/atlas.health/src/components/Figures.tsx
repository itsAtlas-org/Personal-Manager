// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A card with one of several figures: what the person did (bars), or what was measured of them (a line).

import { Select } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import type { HealthAnswer, HealthFigure } from "../../../../src/kit/healthData";
import type { Stretch, Step } from "../health/days";
import { along, figureIn, figuresIn } from "../health/figures";
import { figureName, figureText, inChart } from "../health/words";
import { Card, Table } from "./Card";
import { Chart } from "./Chart";

export interface Looked {
  answer: HealthAnswer;
  of: Stretch;
  steps: readonly Step[];
  /** Whether a step is a month, so that its figure is an average. */
  months: boolean;
  today: string;
  as: "chart" | "table";
}

export function Figures<F extends HealthFigure>({
  title,
  help,
  kind,
  from,
  chosen,
  onChoose,
  look,
}: {
  title: string;
  help: string;
  kind: "bars" | "line";
  from: readonly F[];
  chosen: F;
  onChoose: (figure: F) => void;
  look: Looked;
}) {
  const { answer, of, steps, months, today, as } = look;
  const there = figuresIn(from, answer, of);
  if (there.length === 0) return null;
  // What was chosen last may be missing from these days; it is shown again where it isn't.
  const figure = there.find((f) => f === chosen) ?? there[0];
  const places = along(steps, (step) => figureIn(answer, figure, step, today));
  const average = figureIn(answer, figure, of, today);
  const text = (value: number) =>
    months
      ? say("{value} on average", { value: figureText(figure, value) })
      : figureText(figure, value);
  return (
    <Card
      title={title}
      help={help}
      beside={
        there.length > 1 ? (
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
          rows={places.map(({ step, has }) => ({
            key: step.from,
            cells: [step.name, has === null ? null : figureText(figure, has)],
          }))}
        />
      ) : (
        <Chart
          name={figureName(figure)}
          kind={kind}
          places={places.map(({ step, has }) => ({
            step,
            value: has === null ? null : inChart(figure, has),
            says: has === null ? null : <Value>{text(has)}</Value>,
          }))}
          whole={
            average !== null && (
              <>
                <p className="text-xs text-ink3">{say("Average of a day")}</p>
                <Value>{figureText(figure, average)}</Value>
              </>
            )
          }
        />
      )}
    </Card>
  );
}

export const Value = ({ children }: { children: string }) => (
  <p className="font-num font-semibold text-ink">{children}</p>
);
