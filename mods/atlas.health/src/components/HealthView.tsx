// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: which days, then one day beside what is usual (DayView.tsx), or a week, month or year in numbers and a card
// each for movement, sleep, workouts and what was measured. Only what there is something of.

import { useId, useSyncExternalStore } from "react";
import { Button, SegmentedControl, Toggle, useTheme } from "../../../../src/kit";
import { formatDateOnly, formatNumber } from "../../../../src/kit/lib/format";
import { useRegionLocale } from "../../../../src/kit/lib/region";
import { say, sayList } from "../../../../src/kit/lib/words";
import { withPlaces } from "../health/away";
import { movedBy, stepsOf, titleOf } from "../health/days";
import {
  BODY,
  figureIn,
  figuresIn,
  hasAnything,
  minutesOf,
  MOVEMENT,
  nightIn,
  workoutsIn,
} from "../health/figures";
import { colourVars } from "../health/palette";
import type { HealthStore } from "../health/store";
import { figureName, figureText, placed, sourceName, timeText } from "../health/words";
import { AwayAndHome, Trips } from "./Away";
import { BetterDays } from "./BetterDays";
import { BodyCard, type Measured } from "./Body";
import { DayView } from "./DayView";
import { Figures, type Looked } from "./Figures";
import { Bedtimes } from "./LastNight";
import { Moods, MoodSpread } from "./Moods";
import { Sleep } from "./Sleep";
import { Tile } from "./Tile";
import { Workouts } from "./Workouts";

export function HealthView({ store }: { store: HealthStore }) {
  useRegionLocale();
  const { mode } = useTheme();
  const tripsId = useId();
  const { settings, today, shown, answer, problem, away, awayProblem } = useSyncExternalStore(
    store.subscribe,
    store.get,
  );
  const { span, as, movement, body, trips } = settings;

  if (answer === null) {
    return (
      <main className="flex-1 p-4" aria-busy={problem === null} aria-label={say("Health")}>
        {problem && (
          <div role="alert" className="max-w-prose space-y-3 text-sm text-ink2">
            <p>{problem.text}</p>
            <Button variant="secondary" size="sm" onClick={() => void store.refresh()}>
              {say("Try again")}
            </Button>
          </div>
        )}
      </main>
    );
  }

  const { said, of } = answer;
  if (said.first === null || said.last === null) {
    return (
      <main className="flex-1 p-4" aria-label={say("Health")}>
        <div className="max-w-prose space-y-2 text-sm text-ink2">
          <p>{say("PM has no steps, sleep, workouts or moods of yours yet.")}</p>
          <p>
            {say(
              "Open Settings, then Connectors. Connect Google Health there, or choose a file you exported from Strava, Whoop, Google Fit, Fitbit or Daylio.",
            )}
          </p>
        </div>
      </main>
    );
  }

  const look: Looked = {
    answer: said,
    of,
    steps:
      answer.span === "year"
        ? stepsOf(answer.span, of)
        : withPlaces(stepsOf(answer.span, of), away, placed),
    months: answer.span === "year",
    today,
    as,
    away,
  };
  const inIt = today >= shown.from && today < shown.to;
  const before = movedBy(answer.span, of, -1);
  const then = (value: string | null | undefined): string | null => {
    if (!value) return null;
    if (answer.span === "week") return say("{value} the week before", { value });
    return answer.span === "month"
      ? say("{value} the month before", { value })
      : say("{value} the year before", { value });
  };
  const average = (figure: "steps" | "resting_heart_rate", when: typeof of) => {
    const value = figureIn(said, figure, when, today);
    return value === null ? null : figureText(figure, value);
  };
  const measured = figuresIn(BODY, said, of).flatMap((key): Measured[] => {
    const value = figureIn(said, key, of, today);
    if (value === null) return [];
    const text = (n: number) => figureText(key, n);
    const earlier = figureIn(said, key, before, today);
    return [
      {
        key,
        name: figureName(key),
        value,
        text,
        before: then(earlier === null ? null : text(earlier)) ?? say("Average of these days"),
        measured: null,
        usual: null,
        place: null,
      },
    ];
  });
  const sleep = (when: typeof of) => {
    const night = nightIn(said, when);
    return night && timeText(night.asleep);
  };
  const workouts = (when: typeof of) => {
    const all = workoutsIn(said, when);
    return all.length === 0
      ? null
      : {
          n: formatNumber(all.length),
          time: timeText(all.reduce((sum, w) => sum + minutesOf(w), 0)),
        };
  };
  const [trained, trainedBefore] = [workouts(of), workouts(before)];

  return (
    <main
      className="flex min-h-0 flex-1 flex-col"
      style={colourVars(mode)}
      aria-label={say("Health")}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-rule px-4 py-2">
        <SegmentedControl
          ariaLabel={say("How much at once")}
          value={span}
          options={[
            { value: "day", label: say("Day") },
            { value: "week", label: say("Week") },
            { value: "month", label: say("Month") },
            { value: "year", label: say("Year") },
          ]}
          onChange={(span) => store.change({ span })}
        />
        <div className="flex items-center gap-1">
          <Button
            variant="secondary"
            size="sm"
            disabled={shown.from <= said.first}
            onClick={() => store.move(-1)}
          >
            {say("Earlier")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={shown.to > today}
            onClick={() => store.move(1)}
          >
            {say("Later")}
          </Button>
          {!inIt && (
            <Button variant="secondary" size="sm" onClick={() => store.goTo(today)}>
              {say("Today")}
            </Button>
          )}
        </div>
        <h1 aria-live="polite" className="font-head text-base font-semibold text-ink">
          {titleOf(span, shown)}
        </h1>
        <div className="ml-auto flex items-center gap-2 text-xs text-ink2" data-help="health-trips">
          <label id={`${tripsId}-label`} htmlFor={tripsId}>
            {say("Show my trips")}
          </label>
          <Toggle
            id={tripsId}
            aria-labelledby={`${tripsId}-label`}
            checked={trips}
            onChange={(trips) => store.change({ trips })}
          />
        </div>
        <SegmentedControl
          ariaLabel={say("Show as")}
          value={as}
          options={[
            { value: "chart", label: say("Charts") },
            { value: "table", label: say("Tables") },
          ]}
          onChange={(as) => store.change({ as })}
        />
      </div>
      {problem && (
        <p role="alert" className="shrink-0 px-4 py-2 text-xs text-hot-text">
          {problem.text}
        </p>
      )}
      {trips && (awayProblem ?? (away && away.stretches.length === 0)) && (
        <p role="status" className="shrink-0 px-4 py-2 text-xs text-ink2">
          {awayProblem ??
            say(
              "Your trips come from the Travel mod. Add some there, or open it once if you have.",
            )}
        </p>
      )}
      <div className="pm-scrollbars min-h-0 flex-1 overflow-y-auto p-4">
        {hasAnything(said, of) && answer.span === "day" ? (
          <DayView
            look={look}
            movement={movement}
            onMovement={(movement) => store.change({ movement })}
            body={body}
            onBody={(body) => store.change({ body })}
          />
        ) : hasAnything(said, of) ? (
          <div className="mx-auto max-w-6xl space-y-4">
            <dl
              aria-label={say("In short")}
              className="grid grid-cols-2 gap-4 lg:grid-cols-4"
              data-help="health-short"
            >
              <Tile
                name={say("Steps a day")}
                icon="steps"
                area="movement"
                value={average("steps", of)}
                before={then(average("steps", before))}
              />
              <Tile
                name={say("Sleep a night")}
                icon="night"
                area="sleep"
                value={sleep(of)}
                before={then(sleep(before))}
              />
              <Tile
                name={say("Workouts")}
                icon="weights"
                area="movement"
                value={trained && trained.n}
                more={trained?.time}
                before={then(trainedBefore?.n)}
              />
              <Tile
                name={figureName("resting_heart_rate")}
                icon="heart"
                area="body"
                value={average("resting_heart_rate", of)}
                before={then(average("resting_heart_rate", before))}
              />
            </dl>
            <div className="grid gap-4 lg:grid-cols-2 lg:[&>:last-child:nth-child(odd)]:col-span-2">
              <Sleep look={look} />
              <Bedtimes look={look} lines={3} />
              <Figures
                title={say("Movement")}
                help="health-movement"
                from={MOVEMENT}
                chosen={movement}
                onChoose={(movement) => store.change({ movement })}
                look={look}
                lines={3}
              />
              <Moods look={look} lines={3} />
            </div>
            {answer.span !== "week" && <MoodSpread look={look} />}
            {answer.span === "year" && (
              <BetterDays answer={said} from={before.from} to={of.to} as={as} />
            )}
            {as === "table" ? (
              <Figures
                title={say("Body")}
                help="health-body"
                from={BODY}
                chosen={body}
                onChoose={(body) => store.change({ body })}
                look={look}
              />
            ) : (
              <BodyCard
                all={measured}
                chosen={body}
                onChoose={(body) => store.change({ body })}
                look={look}
              />
            )}
            {away && (
              <>
                <AwayAndHome look={look} away={away} />
                <Trips
                  look={look}
                  away={away}
                  onOpen={(day) => {
                    store.change({ span: "week" });
                    store.goTo(day);
                  }}
                />
              </>
            )}
            <Workouts look={look} />
          </div>
        ) : (
          <div className="max-w-prose space-y-3 text-sm text-ink2">
            <p>{say("PM knows nothing of these days.")}</p>
            <Button variant="secondary" size="sm" onClick={() => store.goTo(said.last ?? today)}>
              {say("Go to {day}", { day: formatDateOnly(said.last) })}
            </Button>
          </div>
        )}
        <p className="mx-auto mt-4 max-w-6xl text-xs text-ink3">
          {say("From {sources}. These are your sources' own figures, and no medical advice.", {
            sources: sayList(said.sources.map(sourceName)),
          })}
        </p>
      </div>
    </main>
  );
}
