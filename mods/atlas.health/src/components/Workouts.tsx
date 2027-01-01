// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The workouts of the days, newest first, each with what its source says of it.

import { useState } from "react";
import { Button } from "../../../../src/kit";
import type { WorkoutSession } from "../../../../src/kit/healthData";
import { formatClock, formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import { clockOf, dayName } from "../health/days";
import { minutesOf, workoutsIn } from "../health/figures";
import { activityName, distanceText, figureText, sourceName, timeText } from "../health/words";
import { Card } from "./Card";
import type { Looked } from "./Figures";

/** A year of them is a long list, and the first ones are the newest. */
const AT_FIRST = 20;

function aboutText(w: WorkoutSession): string {
  return sayCommas([
    timeText(minutesOf(w)),
    ...(w.distance === undefined ? [] : [distanceText(w.distance)]),
    ...(w.average_heart_rate === undefined
      ? []
      : [
          say("{rate} on average", {
            rate: figureText("resting_heart_rate", w.average_heart_rate),
          }),
        ]),
    ...(w.energy === undefined ? [] : [figureText("energy", w.energy)]),
    ...(w.strain === undefined ? [] : [say("strain {n}", { n: figureText("strain", w.strain) })]),
  ]);
}

/** `title` where the days aren't the page's own. */
export function Workouts({ look, title = say("Workouts") }: { look: Looked; title?: string }) {
  const all = workoutsIn(look.answer, look.of);
  // Another week begins with the short list again.
  const [whole, setWhole] = useState<string | null>(null);
  if (all.length === 0) return null;
  const shown = whole === look.of.from ? all : all.slice(0, AT_FIRST);
  return (
    <Card title={title} help="health-workouts" icon="weights" area="movement">
      <ul className="divide-y divide-rule">
        {shown.map((w) => {
          const name = activityName(w);
          return (
            <li key={`${w.start}-${w.activity}`} className="py-2 text-sm first:pt-0 last:pb-0">
              <div className="flex flex-wrap justify-between gap-x-3">
                <p className="break-words font-medium text-ink">{w.title ?? name}</p>
                <p className="font-num text-xs text-ink3">
                  {sayCommas([dayName(w.day), formatClock(clockOf(w.start, w.offset))])}
                </p>
              </div>
              <p className="break-words font-num text-ink2">
                {w.title ? sayCommas([name, aboutText(w)]) : aboutText(w)}
              </p>
              <p className="text-xs text-ink3">{sayCommas(w.from.map(sourceName))}</p>
            </li>
          );
        })}
      </ul>
      {shown.length < all.length && (
        <Button variant="secondary" size="sm" onClick={() => setWhole(look.of.from)}>
          {say("Show all {n}", { n: formatNumber(all.length) })}
        </Button>
      )}
    </Card>
  );
}
