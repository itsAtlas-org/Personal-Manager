// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The figures of one day, each beside what is usual for the person: what the day's page is made of.

import type { HealthAnswer, HealthFigure } from "../../../../src/kit/healthData";
import { say } from "../../../../src/kit/lib/words";
import { usualAtHome, isNightAway, type Away } from "./away";
import { addDays } from "./days";
import {
  BODY,
  LASTS_DAYS,
  latestOn,
  MOVEMENT,
  seriesOf,
  sleepSeries,
  stepOf,
  type Night,
} from "./figures";
import { placeOf, type Place, type Usual } from "./usual";
import { figureName, figureText, timeText } from "./words";

export interface Row {
  key: HealthFigure | "sleep";
  name: string;
  value: number;
  /** When it was measured, if that was an earlier day. */
  measured: string | null;
  usual: Usual | null;
  /** Null without a usual. */
  place: Place | null;
  text: (value: number) => string;
}

/** Asleep first, then what was measured, then what was done. Of a day that goes on, what is still counted is left
 *  out: a morning has fewer steps than a day. What is usual goes by the days at home, where the trips are known. */
export function rowsOf(
  answer: HealthAnswer,
  night: Night | null,
  day: string,
  today: string,
  away: Away | null = null,
): Row[] {
  const row = (figure: HealthFigure): Row | null => {
    const all = seriesOf(answer, figure, today);
    const has = latestOn(all, figure, day, addDays(day, -LASTS_DAYS));
    if (!has) return null;
    const usual = usualAtHome(all, has.day, away);
    return {
      key: figure,
      name: figureName(figure),
      value: has.value,
      measured: has.day === day ? null : has.day,
      usual,
      place: usual && placeOf(has.value, usual, stepOf(figure)),
      text: (value) => figureText(figure, value),
    };
  };
  const usual = usualAtHome(sleepSeries(answer), day, away, isNightAway);
  const slept: Row | null = night && {
    key: "sleep",
    name: say("Time asleep"),
    value: night.asleep,
    measured: null,
    usual,
    place: usual && placeOf(night.asleep, usual),
    text: timeText,
  };
  return [slept, ...BODY.map(row), ...MOVEMENT.map(row)].filter((r) => r !== null);
}
