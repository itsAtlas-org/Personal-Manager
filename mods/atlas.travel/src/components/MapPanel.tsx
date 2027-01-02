// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the map shows, in words and numbers: for a year, or for all of them.

import { useId, useState } from "react";
import { Button, ConfirmDialog, Select } from "../../../../src/kit";
import { todayIso } from "../../../../src/kit/lib/dateField";
import { formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { livedIn, type Home } from "../exports/homes";
import { oftenAt } from "../exports/often";
import type { Seen } from "../exports/seen";
import { offerPlaces, PmError } from "../lib/pm";
import { byContinent, continentName } from "../places/continents";
import { countries, countryName } from "../places/world";
import type { Been } from "../trips/been";
import type { LineEnds, TravelStore } from "../trips/types";
import { Field } from "./Field";
import { HomesDialog } from "./HomesStep";
import type { Chosen } from "./WorldMap";
import { countText, dayText, endText } from "./words";

const ALL = "all";

export function MapPanel({
  year,
  offered,
  onYear,
  numbers,
  been: found,
  seen,
  homes,
  home,
  lines,
  chosen,
  store,
  onChoose,
  onPicture,
}: {
  /** Null is every year. */
  year: number | null;
  offered: readonly number[];
  onYear: (year: number | null) => void;
  numbers: readonly (readonly [string, string])[];
  been: Been;
  seen: Seen;
  homes: readonly Home[] | null;
  home: string | null;
  lines: LineEnds;
  chosen: Chosen | null;
  store: TravelStore;
  onChoose: (chosen: Chosen) => void;
  onPicture: () => void;
}) {
  return (
    <section
      aria-label={say("Where you've been")}
      data-help="travel-been"
      className="space-y-5 p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <Select
          compact
          aria-label={say("Year")}
          value={year ?? ALL}
          onChange={(e) => onYear(e.target.value === ALL ? null : Number(e.target.value))}
        >
          {offered.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
          <option value={ALL}>{say("All years")}</option>
        </Select>
        <Button size="sm" onClick={onPicture}>
          {say("Make a picture")}
        </Button>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        {numbers.map(([name, value]) => (
          <div key={name} className="min-w-0">
            <dt className="text-xs text-ink3">{name}</dt>
            <dd className="break-words font-num text-xl font-semibold text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      {found.countries.length === 0 ? (
        <p className="text-sm text-ink2">{say("No other countries.")}</p>
      ) : (
        <dl className="space-y-3 border-t border-rule pt-4 text-sm">
          {byContinent(found.countries).map(({ continent, countries: here, counted, of }) => (
            <div key={continent}>
              <dt className="text-xs text-ink3">
                {counted === 0
                  ? continentName(continent)
                  : say("{continent}, {n} of {of}", {
                      continent: continentName(continent),
                      n: formatNumber(counted),
                      of: formatNumber(of),
                    })}
              </dt>
              <dd className="mt-1 flex flex-wrap gap-1">
                {here.map((country) => (
                  <button
                    key={country}
                    type="button"
                    aria-pressed={chosen?.country === country}
                    className="rounded-full border border-border2 px-2 py-0.5 text-xs text-ink2 transition hover:border-ink4 hover:text-ink aria-pressed:border-accent-text aria-pressed:bg-accent-soft aria-pressed:text-ink"
                    onClick={() => onChoose({ country, town: null })}
                  >
                    {countryName(country)}
                  </button>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {found.flights > 0 && (
        // Another year's lists begin short again.
        <div key={year ?? ALL} className="space-y-4 border-t border-rule pt-4">
          <Most
            one="airport"
            rows={found.airports.map(({ what, flights }) => [endText(what), flights])}
          />
          <Most
            one="airline"
            rows={found.airlines.map(({ what, flights }) => [what, flights])}
            note={
              found.unnamed > 0
                ? sayCount(
                    found.unnamed,
                    "{n} flight without a flight number.",
                    "{n} flights without a flight number.",
                    { n: formatNumber(found.unnamed) },
                  )
                : undefined
            }
          />
        </div>
      )}
      <div className="space-y-4 border-t border-rule pt-4">
        <Field label={say("Where you live, which isn't counted")}>
          {(field) => (
            <Select
              {...field}
              compact
              className="max-w-full"
              value={home ?? ""}
              onChange={(e) => store.setHome(e.target.value === "" ? null : e.target.value)}
            >
              <option value="">{say("Count every country")}</option>
              {countries().map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={say("Where the lines of flights end")}>
          {(field) => (
            <Select
              {...field}
              compact
              className="max-w-full"
              value={lines}
              onChange={(e) => store.setLines(e.target.value as LineEnds)}
            >
              <option value="airports">{say("At the airports")}</option>
              <option value="towns">{say("On the towns' dots")}</option>
            </Select>
          )}
        </Field>
        {seen.size > 0 && <Kept {...{ seen, homes, home, store }} />}
      </div>
    </section>
  );
}

/** How many of a list show before the person asks for the rest. */
const FIRST = 5;

/** The airports or the airlines, by how many flights they had. */
function Most({
  one,
  rows,
  note,
}: {
  one: "airport" | "airline";
  rows: readonly (readonly [string, number])[];
  note?: string;
}) {
  const [all, setAll] = useState(false);
  const id = useId();
  if (rows.length === 0 && note === undefined) return null;
  return (
    <div className="min-w-0">
      <h3 id={id} className="text-xs text-ink3">
        {rows.length === 0 ? say("Airlines") : countText(rows.length, one)}
      </h3>
      <ul aria-labelledby={id} className="mt-1 text-sm">
        {(all ? rows : rows.slice(0, FIRST)).map(([name, flights]) => (
          <li key={name} className="flex items-baseline justify-between gap-4 py-0.5">
            <span className="min-w-0 break-words text-ink">{name}</span>
            <span className="shrink-0 text-ink3">{countText(flights, "flight")}</span>
          </li>
        ))}
      </ul>
      {rows.length > FIRST && (
        <Button size="sm" variant="tertiary" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? say("Show fewer") : say("Show all {n}", { n: formatNumber(rows.length) })}
        </Button>
      )}
      {note !== undefined && <p className="mt-1 text-xs text-ink3">{note}</p>}
    </div>
  );
}

/** What was brought in from Google, and the way to be rid of it. */
function Kept({
  seen,
  homes,
  home,
  store,
}: {
  seen: Seen;
  homes: readonly Home[] | null;
  home: string | null;
  store: TravelStore;
}) {
  const [housing, setHousing] = useState(false);
  const [told, setTold] = useState<string | null>(null);
  const [asked, setAsked] = useState<"spots" | "all" | null>(null);
  /** PM shows them in a window of its own, and the person ticks there. */
  const offer = async () => {
    setTold(null);
    const places = oftenAt(seen, livedIn(homes, seen, home), todayIso());
    if (places.length === 0) {
      setTold(say("Travel hasn't found a place yet where you were often."));
      return;
    }
    try {
      await offerPlaces(places);
    } catch (error) {
      setTold(error instanceof PmError ? error.message : say("PM didn't answer."));
    }
  };
  const days = [...seen.keys()].sort();
  const exact = [...seen.values()].some((spots) => spots.some((s) => s.at !== null));
  return (
    <div className="space-y-2 text-xs text-ink3">
      <p>
        {exact
          ? say("From your files: {n}, {dayText} to {dayText2}, with the exact spots.", {
              n: countText(days.length, "day"),
              dayText: dayText(days[0]),
              dayText2: dayText(days[days.length - 1]),
            })
          : say("From your files: {n}, {dayText} to {dayText2}, only the towns.", {
              n: countText(days.length, "day"),
              dayText: dayText(days[0]),
              dayText2: dayText(days[days.length - 1]),
            })}
      </p>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="tertiary" onClick={() => setHousing(true)}>
          {say("Where you lived")}
        </Button>
        <Button size="sm" variant="tertiary" onClick={() => void offer()}>
          {say("Tell PM your places")}
        </Button>
        {exact && (
          <Button size="sm" variant="tertiary" onClick={() => setAsked("spots")}>
            {say("Keep only the towns")}
          </Button>
        )}
        <Button size="sm" variant="tertiary" onClick={() => setAsked("all")}>
          {say("Delete these days")}
        </Button>
      </div>
      {told !== null && (
        <p role="status" className="text-sm text-ink2">
          {told}
        </p>
      )}
      {housing && (
        <HomesDialog
          homes={livedIn(homes, seen, home)}
          store={store}
          onClose={() => setHousing(false)}
        />
      )}
      <ConfirmDialog
        open={asked !== null}
        title={asked === "spots" ? say("Forget the exact spots?") : say("Delete these days?")}
        confirmLabel={asked === "spots" ? say("Forget them") : say("Delete")}
        danger
        initialFocus="cancel"
        onClose={() => setAsked(null)}
        onConfirm={() => {
          if (asked === "spots") store.forgetSpots();
          else store.forgetSeen();
          setAsked(null);
        }}
      >
        {asked === "spots"
          ? say(
              "Travel keeps the day and the town. To have the spots again, bring the export in again.",
            )
          : say(
              "Your trips stay. What Travel knows of where you lived goes with the days. To have them again, bring the export in again.",
            )}
      </ConfirmDialog>
    </div>
  );
}
