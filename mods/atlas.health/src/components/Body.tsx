// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What was measured of the body: a tile for each figure with its last days as a small line, and under them the one
// that is chosen, day by day. A tile says more than a list to choose from would, and is as quick to press.

import type { HealthFigure } from "../../../../src/kit/healthData";
import { say } from "../../../../src/kit/lib/words";
import { dayName } from "../health/days";
import { along, figureIn, type Body } from "../health/figures";
import { washOf } from "../health/palette";
import { inChart } from "../health/words";
import type { Row } from "../health/usualDay";
import { Card } from "./Card";
import { FigureChart, type Looked } from "./Figures";
import { Mark } from "./Icon";
import { Spark } from "./Spark";
import { placeText } from "./usualText";

/** A figure of one day with its usual, or the average of more days and what it was before them. */
export interface Measured extends Row {
  key: Body;
  before?: string | null;
}

export function BodyCard({
  all,
  chosen,
  onChoose,
  look,
  focus,
}: {
  all: readonly Measured[];
  chosen: Body;
  onChoose: (figure: Body) => void;
  /** The days of the small lines and of the chart. */
  look: Looked;
  focus?: string;
}) {
  if (all.length === 0) return null;
  const shown = all.find(({ key }) => key === chosen) ?? all[0];
  const points = (figure: HealthFigure) =>
    along(look.steps, (step) => figureIn(look.answer, figure, step, look.today)).map(({ has }) =>
      has === null ? null : inChart(figure, has),
    );
  return (
    <Card title={say("Body")} help="health-body" icon="heart" area="body">
      <div
        role="group"
        aria-label={say("What is shown of it")}
        className="grid grid-cols-[repeat(auto-fill,minmax(15.5rem,1fr))] gap-3"
      >
        {all.map(({ key, name, value, text, usual, measured, before, place }) => (
          <button
            key={key}
            type="button"
            data-row={key}
            aria-pressed={key === shown.key}
            onClick={() => onChoose(key)}
            style={key === shown.key ? { background: washOf("body", 8) } : undefined}
            className="grid cursor-pointer grid-cols-[minmax(0,1fr)_minmax(0,6rem)] items-center gap-x-3 rounded-[var(--radius-sm)] border border-border p-3 text-left transition-colors hover:bg-ink/5 aria-pressed:border-transparent aria-pressed:outline-2 aria-pressed:outline-offset-[-2px] aria-pressed:outline-[var(--health-body)]"
          >
            <span className="min-w-0">
              <span className="block break-words text-xs text-ink2">{name}</span>
              <span className="block break-words font-num text-xl font-semibold text-ink">
                {text(value)}
              </span>
            </span>
            <Spark
              values={points(key)}
              band={usual && { from: inChart(key, usual.from), to: inChart(key, usual.to) }}
              area="body"
            />
            <span className="col-span-2 mt-1 flex items-center gap-1.5 text-xs text-ink2">
              {place && (
                <span className={place === "inside" ? "text-ink4" : "text-[var(--health-body)]"}>
                  <Mark place={place} />
                </span>
              )}
              {measured
                ? say("Measured on {day}", { day: dayName(measured) })
                : (before ?? (place && placeText(place)) ?? say("No usual range yet"))}
            </span>
          </button>
        ))}
      </div>
      <div className="border-t border-rule pt-4">
        <p className="mb-1 text-sm font-medium text-ink">{shown.name}</p>
        <FigureChart figure={shown.key} look={look} usual={shown.usual} focus={focus} />
      </div>
    </Card>
  );
}
