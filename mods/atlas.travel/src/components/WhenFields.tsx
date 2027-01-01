// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// When a trip was: its days, or only the month or the year that is left of a trip from long ago, or nothing.

import { Input, Select } from "../../../../src/kit";
import { monthName } from "../../../../src/kit/lib/format";
import { isDay, later, wholeOf } from "../trips/days";
import type { Day, Known } from "../trips/types";
import { DayField } from "./DayField";
import { Field } from "./Field";
import { say } from "../../../../src/kit/lib/words";

/** What the fields hold, which can be half filled in. */
export interface When {
  known: Known;
  from: Day | "";
  to: Day | "";
  /** From 1, and "" for none. */
  month: string;
  year: string;
  /** The month or the year that a trip had before, which can be several of them. It stands until it is changed. */
  span: { from: Day | ""; to: Day | "" } | null;
}

export const whenOf = (trip: { from: Day | ""; to: Day | ""; known: Known } | null): When => {
  const { from, to, known } = trip ?? { from: "", to: "", known: "day" as const };
  const exact = known === "day";
  return {
    known,
    ...(exact ? { from, to } : { from: "", to: "" }),
    month: from === "" ? "" : String(Number(from.slice(5, 7))),
    year: from.slice(0, 4),
    span: exact ? null : { from, to },
  };
};

const firstOf = ({ known, month, year }: When): Day =>
  `${year.trim()}-${known === "year" ? "01" : month.padStart(2, "0")}-01`;

/** The days that are meant, or null when something is missing or isn't one. */
export function daysOf(when: When): { from: Day | ""; to: Day | ""; known: Known } | null {
  const { known, from, to, span } = when;
  if (known === "none") return { known, from: "", to: "" };
  if (known === "day") return from === "" || to === "" ? null : { known, from, to };
  if (span !== null && span.from !== "") return { known, ...span };
  const first = firstOf(when);
  return isDay(first) ? { known, ...wholeOf(first, known) } : null;
}

const MONTHS = Array.from({ length: 12 }, (_, n) => n + 1);

export function WhenFields({
  value,
  tried,
  endAbout,
  endNeeded = true,
  onChange,
}: {
  value: When;
  tried: boolean;
  /** What leaving out the last day means, where it can be. */
  endAbout?: string;
  endNeeded?: boolean;
  onChange: (value: When) => void;
}) {
  const { known, from, to, month, year } = value;
  const put = (change: Partial<When>) => onChange({ ...value, ...change });
  const options: [Known, string][] = [
    ["day", say("On these days")],
    ["month", say("Some time in a month")],
    ["year", say("Some time in a year")],
    ["none", say("I don't know any more")],
  ];
  const missing = tried && daysOf(value) === null;
  return (
    <>
      <Field label={say("When")}>
        {(field) => (
          <Select
            {...field}
            className="w-full"
            value={known}
            onChange={(e) => {
              const next = options.find(([k]) => k === e.target.value);
              if (next) put({ known: next[0], span: null });
            }}
          >
            {options.map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {known === "day" && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <DayField
            label={say("First day")}
            value={from}
            tried={tried}
            onChange={(day) =>
              put({ from: day, to: day !== "" && to !== "" ? later(day, to) : to })
            }
          />
          <DayField
            label={say("Last day")}
            value={to}
            min={from === "" ? undefined : from}
            tried={tried && endNeeded}
            about={endAbout}
            onChange={(day) => put({ to: day })}
          />
        </div>
      )}
      {(known === "month" || known === "year") && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {known === "month" && (
            <Field
              label={say("Month")}
              fault={missing && month === "" ? say("Choose a month.") : null}
            >
              {(field) => (
                <Select
                  {...field}
                  className="w-full"
                  value={month}
                  onChange={(e) => put({ month: e.target.value, span: null })}
                >
                  <option value="">{say("Choose one")}</option>
                  {MONTHS.map((m) => (
                    <option key={m} value={m}>
                      {monthName(new Date(2026, m - 1, 1))}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field
            label={say("Year")}
            fault={
              missing && !isDay(`${year.trim()}-01-01`) ? say("Type a year, such as 2009.") : null
            }
          >
            {(field) => (
              <Input
                {...field}
                className="font-num"
                inputMode="numeric"
                value={year}
                maxLength={4}
                autoComplete="off"
                onChange={(e) => put({ year: e.target.value, span: null })}
              />
            )}
          </Field>
        </div>
      )}
    </>
  );
}
