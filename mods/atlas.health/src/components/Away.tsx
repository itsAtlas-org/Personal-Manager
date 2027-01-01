// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The person's trips on the page: where the day was spent, the days away beside those at home, and each trip in short.
// They are here only when the person turned them on. It says what was more or less, and never why or which is better.

import { formatDateOnly, formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCommas } from "../../../../src/kit/lib/words";
import {
  besideHome,
  beforeTrip,
  daysAwayIn,
  tripsIn,
  whereOn,
  type Away,
  type Beside,
  type Compared,
} from "../health/away";
import { addDays } from "../health/days";
import { colourOf, PLAIN } from "../health/palette";
import { USUAL_DAYS } from "../health/usual";
import { figureName, figureText, timeText } from "../health/words";
import { Card, Table } from "./Card";
import type { Looked } from "./Figures";
import { Badge } from "./Icon";
import { clockText } from "./LastNight";

/** Where the day was spent, and that the usual beside it goes by the days at home. Null for neither. */
export function Whereabouts({ away, day }: { away: Away; day: string }) {
  const where = whereOn(away, day);
  const gone = daysAwayIn(away, { from: addDays(day, -USUAL_DAYS), to: day });
  if (where === null && gone === 0) return null;
  const trip = where?.trip;
  const first = where?.town ?? trip?.name;
  return (
    <div data-help="health-trips" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      {where && (
        <p data-where className="flex min-w-0 items-center gap-2.5 text-ink">
          <Badge of="away" area="away" small />
          <span className="min-w-0 break-words">
            <span className="font-medium">{first}</span>
            {trip && (
              <span className="text-ink2">
                {" · "}
                {/* A trip that is called by its town needs the name once. */}
                {trip.name === first
                  ? say("day {n} of {all}", {
                      n: formatNumber(trip.day),
                      all: formatNumber(trip.days),
                    })
                  : say("{trip}, day {n} of {all}", {
                      trip: trip.name,
                      n: formatNumber(trip.day),
                      all: formatNumber(trip.days),
                    })}
              </span>
            )}
          </span>
        </p>
      )}
      {gone > 0 && (
        <p className="text-xs text-ink3">
          {say("Your usual leaves out the days away, where there are enough at home.")}
        </p>
      )}
    </div>
  );
}

const NAMES: Partial<Record<Compared, string>> = {
  sleep: say("Time asleep"),
  bed: say("To bed"),
  up: say("Up"),
};
const nameOf = (key: Compared): string =>
  key === "sleep" || key === "bed" || key === "up" ? (NAMES[key] ?? key) : figureName(key);
const textOf = (key: Compared, value: number): string => {
  if (key === "sleep") return timeText(value);
  return key === "bed" || key === "up" ? clockText(value) : figureText(key, value);
};
/** A time of day is no length. */
const hasBars = (key: Compared): boolean => key !== "bed" && key !== "up";

const VALUE = "font-num text-sm font-semibold text-ink";

/** The days away beside those at home. */
function SideBySide({
  title,
  about,
  rows,
  as,
}: {
  title: string;
  about: string;
  rows: readonly Beside[];
  as: Looked["as"];
}) {
  if (rows.length === 0) return null;
  return (
    <Card title={title} help="health-trips" icon="away" area="away" className="lg:col-span-2">
      <p className="text-xs text-ink3">{about}</p>
      {as === "table" ? (
        <Table
          name={title}
          heads={[say("Figure"), say("Away"), say("At home")]}
          rows={rows.map(({ key, home, away }) => ({
            key,
            cells: [nameOf(key), textOf(key, away), textOf(key, home)],
          }))}
        />
      ) : (
        <dl className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
          {rows.map(({ key, home, away }) => {
            const most = Math.max(home, away) || 1;
            const both = [
              { name: say("Away"), value: away, colour: colourOf("away") },
              { name: say("At home"), value: home, colour: PLAIN },
            ];
            return (
              <div key={key} data-beside={key} className="space-y-1.5">
                <dt className="text-sm text-ink2">{nameOf(key)}</dt>
                {hasBars(key) ? (
                  both.map(({ name, value, colour }) => (
                    <dd
                      key={name}
                      className="grid grid-cols-[5rem_minmax(0,1fr)_5.5rem] items-center gap-x-3 text-xs text-ink3"
                    >
                      <span>{name}</span>
                      <span aria-hidden className="h-2.5">
                        <span
                          className="block h-full min-w-[3px] rounded-[4px]"
                          style={{ width: `${(value / most) * 100}%`, background: colour }}
                        />
                      </span>
                      <span className={`text-right ${VALUE}`}>{textOf(key, value)}</span>
                    </dd>
                  ))
                ) : (
                  <div className="flex flex-wrap gap-x-8 gap-y-1">
                    {both.map(({ name, value, colour }) => (
                      <dd key={name} className="flex items-center gap-2 text-xs text-ink3">
                        <span
                          aria-hidden
                          className="h-2.5 w-[3px]"
                          style={{ background: colour }}
                        />
                        {name}
                        <span className={VALUE}>{textOf(key, value)}</span>
                      </dd>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </dl>
      )}
    </Card>
  );
}

/** Of a week, a month or a year: its days away beside its days at home. */
export function AwayAndHome({ look, away }: { look: Looked; away: Away }) {
  const { answer, of, today, as } = look;
  const rows = besideHome(answer, away, of, of, today);
  // A figure that wasn't measured every day has fewer, but the first one says how the days were spent.
  const days = rows[0]?.days ?? { away: 0, home: 0 };
  return (
    <SideBySide
      title={say("Away and at home")}
      about={say("An average day, of {n} days away and {m} at home.", {
        n: formatNumber(days.away),
        m: formatNumber(days.home),
      })}
      rows={rows}
      as={as}
    />
  );
}

/** Of a day on a trip: the trip up to it beside the days at home before. */
export function ThisTrip({ look, away }: { look: Looked; away: Away }) {
  const { answer, of, today, as } = look;
  const trip = whereOn(away, of.from)?.trip;
  if (!trip) return null;
  const rows = besideHome(answer, away, { from: trip.from, to: of.to }, beforeTrip(trip), today);
  return (
    <SideBySide
      title={trip.name}
      about={say(
        "An average day of the trip so far, beside your days at home in the month before.",
      )}
      rows={rows}
      as={as}
    />
  );
}

/** The trips of the days, each in short. A press on one looks at its first week. */
export function Trips({
  look,
  away,
  onOpen,
}: {
  look: Looked;
  away: Away;
  onOpen: (day: string) => void;
}) {
  const { answer, of, today } = look;
  const all = tripsIn(answer, away, of, today);
  if (all.length === 0) return null;
  return (
    <Card title={say("Your trips")} help="health-trips" icon="away" area="away">
      <ul className="pm-scrollbars max-h-96 divide-y divide-rule overflow-y-auto">
        {all.map(({ name, from, to, days, towns, steps, asleep }) => (
          <li key={`${from} ${to} ${name}`} className="py-2.5 text-sm first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <button
                type="button"
                className="min-w-0 cursor-pointer break-words rounded-sm text-left font-medium text-ink underline-offset-2 hover:underline"
                onClick={() => onOpen(from)}
              >
                {name}
              </button>
              <p className="font-num text-xs text-ink3">
                {from === to
                  ? formatDateOnly(from)
                  : say("{from} to {to}", { from: formatDateOnly(from), to: formatDateOnly(to) })}
              </p>
            </div>
            <p className="break-words text-xs text-ink3">
              {sayCommas([
                days === 1 ? say("1 day") : say("{n} days", { n: formatNumber(days) }),
                ...towns.filter((town) => town !== name),
              ])}
            </p>
            <p className="break-words font-num text-ink2">
              {sayCommas([
                ...(steps === null
                  ? []
                  : [say("{n} steps a day", { n: figureText("steps", steps) })]),
                ...(asleep === null
                  ? []
                  : [say("{time} asleep a night", { time: timeText(asleep) })]),
              ])}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
