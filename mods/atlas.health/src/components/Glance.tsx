// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The day in one line: which of its figures lie outside what is usual for the person, and that the others don't.

import { formatNumber } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";
import { areaOf, colourOf, washOf } from "../health/palette";
import type { Row } from "../health/usualDay";
import { Card, Table } from "./Card";
import { Mark } from "./Icon";
import { placeText } from "./usualText";

export function Glance({ rows, as }: { rows: readonly Row[]; as: "chart" | "table" }) {
  const title = say("Beside your usual");
  // What was measured last week says nothing about this day.
  const known = rows.filter(({ place, measured }) => place && !measured);
  if (rows.length === 0) return null;
  if (as === "table") {
    return (
      <Card title={title} help="health-usual" icon="change" area="body">
        <Table
          name={title}
          heads={[say("Figure"), say("This day"), say("Your usual range")]}
          rows={rows.map(({ key, name, value, usual, text }) => ({
            key,
            cells: [
              name,
              text(value),
              usual && say("{from} to {to}", { from: text(usual.from), to: text(usual.to) }),
            ],
          }))}
        />
      </Card>
    );
  }
  const out = known.filter(({ place }) => place !== "inside");
  return (
    <section
      aria-label={title}
      data-help="health-usual"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink2"
    >
      {known.length === 0 ? (
        <p>{say("PM says what is usual for you once it knows 7 days of a figure.")}</p>
      ) : out.length === 0 ? (
        <p>{say("Everything PM knows of this day is in your usual range.")}</p>
      ) : (
        <>
          <p>{say("Outside your usual range")}</p>
          <ul className="flex flex-wrap gap-2">
            {out.map(({ key, name, value, place, text }) => (
              <li
                key={key}
                data-out={key}
                className="flex items-center gap-1.5 rounded-full px-3 py-1 text-ink"
                style={{ background: washOf(areaOf(key)) }}
              >
                <span style={{ color: colourOf(areaOf(key)) }}>
                  {place && <Mark place={place} />}
                </span>
                <span>{name}</span>
                <span className="font-num font-semibold">{text(value)}</span>
                <span className="sr-only">{place && placeText(place)}</span>
              </li>
            ))}
          </ul>
          {known.length > out.length && (
            <p className="text-ink3">
              {say("In your usual range: {n} of {all}", {
                n: formatNumber(known.length - out.length),
                all: formatNumber(known.length),
              })}
            </p>
          )}
        </>
      )}
    </section>
  );
}
