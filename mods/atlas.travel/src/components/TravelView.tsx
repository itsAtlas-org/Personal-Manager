// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page: the trips to come, and where somebody has been, year by year.

import { useId, useMemo, useState } from "react";
import { Button, Callout, ConfirmDialog, Select } from "../../../../src/kit";
import { todayIso } from "../../../../src/kit/lib/dateField";
import { formatNumber } from "../../../../src/kit/lib/format";
import { useNowTick } from "../../../../src/kit/lib/useNowTick";
import { byContinent, continentName, shareOfWorld } from "../places/continents";
import { countries, countryName } from "../places/world";
import { been, isIn, years } from "../trips/been";
import { isOver, tripName } from "../trips/trip";
import type { Seen } from "../exports/seen";
import type { Day, Rates, TravelStore, Trip } from "../trips/types";
import { AddForm } from "./AddForm";
import { CostForm, RatesForm } from "./CostForm";
import { CategoryLines, costText } from "./Costs";
import { Field } from "./Field";
import { ImportDialog } from "./ImportDialog";
import { JourneyForm, StayForm, TripForm } from "./forms";
import { PictureDialog } from "./PictureDialog";
import { Section } from "./Section";
import { TicketsDialog } from "./TicketsDialog";
import { TripRow, type Opened } from "./TripRow";
import { useTravel } from "./useTravel";
import { countText, dayText, distanceText, endText, hoursText } from "./words";
import { WorldPicture } from "./WorldPicture";
import { say, sayCommas, sayCount } from "../../../../src/kit/lib/words";

const LOCKED = say(
  "Travel couldn't read your trips, so it has left them as they are. Open this tab again, or update Travel, to try again.",
);

type Open = Opened | { form: "new" } | { form: "import" };

export function TravelView({ store }: { store: TravelStore }) {
  const { ready, trips, seen, home, rates, picked, locked } = useTravel(store);
  const today = todayIso(useNowTick());
  const [open, setOpen] = useState<Open | null>(null);
  const [deleting, setDeleting] = useState<Trip | null>(null);

  const ahead = trips
    .filter((t) => !isOver(t, today))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));

  const page = () => {
    if (!ready) return <p className="text-sm text-ink3">{say("Opening your trips…")}</p>;
    if (locked) {
      return (
        <Callout tone="warning" size="md">
          {LOCKED}
        </Callout>
      );
    }
    const add = (
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setOpen({ form: "new" })}>
          {say("Add a trip")}
        </Button>
        <Button data-help="travel-google" onClick={() => setOpen({ form: "import" })}>
          {say("Bring in trips")}
        </Button>
        {trips.length > 0 && (
          <Button
            variant="tertiary"
            data-help="travel-file"
            onClick={() => void store.saveToFile()}
          >
            {say("Save all trips to a file")}
          </Button>
        )}
      </div>
    );
    if (trips.length === 0 && seen.size === 0) {
      return (
        <div data-help="travel-trips" className="space-y-4">
          <h2 className="pm-h2 font-head text-xl font-semibold text-ink">{say("No trips yet")}</h2>
          <p className="max-w-prose text-sm leading-relaxed text-ink3">
            {say(
              "Add a trip you have planned, or one you have been on. Travel keeps its flights, places and booking references together, puts the dates on PM's Calendar, and counts where you have been each year. It can also find your past trips in an export from Google Photos, Timeline, OpenFlights or myFlightradar24, and the flights, trains and hotels in your calendar and your mail.",
            )}
          </p>
          {add}
        </div>
      );
    }
    return (
      <div className="space-y-10">
        {add}
        <Section title={say("Coming up")} help="travel-trips">
          {ahead.length === 0 ? (
            <p className="py-4 text-sm text-ink3">{say("Nothing planned at the moment.")}</p>
          ) : (
            <ul className="divide-y divide-rule">
              {ahead.map((trip) => (
                <TripRow
                  key={trip.id}
                  trip={trip}
                  today={today}
                  rates={rates}
                  store={store}
                  onOpen={setOpen}
                />
              ))}
            </ul>
          )}
        </Section>
        <WhereYouHaveBeen
          trips={trips}
          seen={seen}
          store={store}
          home={home}
          today={today}
          rates={rates}
          onHome={store.setHome}
          onRates={() => setOpen({ form: "rates" })}
          onOpen={setOpen}
        />
      </div>
    );
  };

  const close = () => setOpen(null);
  const form = () => {
    if (open === null) return null;
    switch (open.form) {
      case "import":
        return <ImportDialog store={store} onClose={close} />;
      case "new":
        return (
          <AddForm
            onClose={close}
            onTrip={(draft, place, journeys) => {
              store.addTrip(draft, place, journeys);
              close();
            }}
            onJourney={(draft) => {
              store.addJourney(null, draft);
              close();
            }}
          />
        );
      case "rates":
        return (
          <RatesForm
            trips={trips}
            rates={rates}
            onClose={close}
            onSave={(next) => {
              store.setRates(next);
              close();
            }}
          />
        );
      case "cost": {
        const { trip, cost } = open;
        return (
          <CostForm
            cost={cost}
            trip={trip}
            rates={rates}
            onClose={close}
            onSave={(draft) => {
              if (cost) store.changeCost(trip.id, cost.id, draft);
              else store.addCost(trip.id, draft);
              close();
            }}
            onDelete={
              cost
                ? () => {
                    store.removeCost(trip.id, cost.id);
                    close();
                  }
                : undefined
            }
          />
        );
      }
      case "trip":
        return (
          <TripForm
            trip={open.trip}
            onClose={close}
            onSave={(draft) => {
              store.changeTrip(open.trip.id, draft);
              close();
            }}
            onDelete={() => {
              setDeleting(open.trip);
              close();
            }}
          />
        );
      case "journey": {
        const { trip, journey } = open;
        return (
          <JourneyForm
            journey={journey}
            start={trip.known === "day" ? trip.from : ""}
            dayNeeded={trip.known === "day"}
            onClose={close}
            onSave={(draft) => {
              if (journey) store.changeJourney(trip.id, journey.id, draft);
              else store.addJourney(trip.id, draft);
              close();
            }}
            onDelete={
              journey
                ? () => {
                    store.removeJourney(trip.id, journey.id);
                    close();
                  }
                : undefined
            }
          />
        );
      }
      case "stay": {
        const { trip, stay } = open;
        return (
          <StayForm
            stay={stay}
            trip={trip}
            onClose={close}
            onSave={(draft) => {
              if (stay) store.changeStay(trip.id, stay.id, draft);
              else store.addStay(trip.id, draft);
              close();
            }}
            onDelete={
              stay
                ? () => {
                    store.removeStay(trip.id, stay.id);
                    close();
                  }
                : undefined
            }
          />
        );
      }
    }
  };

  return (
    <main
      aria-label={say("Travel")}
      className="pm-page pm-scrollbars min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
    >
      <div className="mx-auto max-w-[46rem] px-4 pb-12 pt-5">{page()}</div>
      {form()}
      {picked !== null && ready && !locked && (
        <TicketsDialog
          picked={picked}
          trips={trips}
          onDone={(tickets) => store.addTickets(tickets)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={say("Delete {x}?", { x: deleting ? tripName(deleting) : "" })}
        confirmLabel={say("Delete")}
        danger
        initialFocus="cancel"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) store.removeTrip(deleting.id);
          setDeleting(null);
        }}
      >
        {say("The trip goes for good, with its journeys and places. Its documents stay in PM.")}
      </ConfirmDialog>
    </main>
  );
}

const ALL = "all";

function WhereYouHaveBeen({
  trips,
  seen,
  store,
  home,
  today,
  rates,
  onHome,
  onRates,
  onOpen,
}: {
  trips: readonly Trip[];
  seen: Seen;
  store: TravelStore;
  home: string | null;
  today: Day;
  rates: Rates | null;
  onHome: (country: string | null) => void;
  onRates: () => void;
  onOpen: (opened: Opened) => void;
}) {
  const offered = years(trips, seen, today);
  /** Null is every year. */
  const [chosen, setChosen] = useState<number | null | undefined>(undefined);
  const [picturing, setPicturing] = useState(false);
  // Where no trip has a year, there is still everything to see together.
  const newest = offered.length > 0 ? offered[0] : null;
  const none = newest === null && !trips.some((t) => isIn(t, null, today));
  const year =
    chosen === undefined || (chosen !== null && !offered.includes(chosen)) ? newest : chosen;
  const found = useMemo(
    () => been(trips, seen, year, home, today),
    [trips, seen, year, home, today],
  );
  if (none) return null;

  const past = trips
    .filter((t) => isOver(t, today) && isIn(t, year, today))
    .sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0));
  // A trip over New Year is paid for in the year it began.
  const costs = trips
    .filter((t) => isIn(t, year, today) && (year === null || t.from.startsWith(`${year}-`)))
    .flatMap((t) => t.costs);
  const numbers: [string, string][] = [
    [say("Countries"), formatNumber(found.countries.length)],
    [say("Of the world"), say("{n}%", { n: formatNumber(shareOfWorld(found.countries)) })],
    [say("Towns"), formatNumber(found.towns.length)],
    [say("Nights away"), formatNumber(found.nights)],
    [say("Flights"), formatNumber(found.flights)],
    [say("Flown"), distanceText(found.flown)],
    [say("In the air"), hoursText(found.hours)],
  ];
  return (
    <Section
      title={say("Where you've been")}
      help="travel-been"
      beside={
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => setPicturing(true)}>
            {say("Make a picture")}
          </Button>
          <Select
            compact
            aria-label={say("Year")}
            value={year ?? ALL}
            onChange={(e) => setChosen(e.target.value === ALL ? null : Number(e.target.value))}
          >
            {offered.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
            <option value={ALL}>{say("All years")}</option>
          </Select>
        </div>
      }
    >
      <dl className="flex flex-wrap gap-x-10 gap-y-3 py-4">
        {numbers.map(([name, value]) => (
          <div key={name}>
            <dt className="text-xs text-ink3">{name}</dt>
            <dd className="font-num text-2xl font-semibold text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      <WorldPicture been={found} />
      <div className="mt-3 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        {found.countries.length === 0 ? (
          <p className="min-w-0 flex-1 basis-56 text-sm text-ink2">{say("No other countries.")}</p>
        ) : (
          <dl className="min-w-0 flex-1 basis-56 space-y-2 text-sm">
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
                <dd className="text-ink2">{sayCommas(here.map(countryName))}</dd>
              </div>
            ))}
          </dl>
        )}
        <Field label={say("Where you live, which isn't counted")}>
          {(field) => (
            <Select
              {...field}
              compact
              value={home ?? ""}
              onChange={(e) => onHome(e.target.value === "" ? null : e.target.value)}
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
      </div>
      {found.flights > 0 && (
        // Another year's lists begin short again.
        <div
          key={year ?? ALL}
          className="mt-4 flex flex-wrap gap-x-10 gap-y-4 border-t border-rule pt-4"
        >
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
      {costs.length > 0 && (
        <div data-help="travel-costs" className="mt-4 max-w-md border-t border-rule pt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 className="text-xs text-ink3">
              {year === null
                ? say("What the trips cost")
                : say("What the trips that began in {year} cost", { year })}
            </h3>
            <Button size="sm" variant="tertiary" onClick={onRates}>
              {rates === null ? say("Show in one currency") : say("Change the rates")}
            </Button>
          </div>
          <p className="font-num text-2xl font-semibold text-ink">{costText(costs, rates)}</p>
          <CategoryLines costs={costs} rates={rates} />
        </div>
      )}
      {seen.size > 0 && <Kept seen={seen} store={store} />}
      {past.length > 0 && (
        <ul
          aria-label={say("Past trips")}
          className="mt-4 divide-y divide-rule border-t border-rule"
        >
          {past.map((trip) => (
            <TripRow
              key={trip.id}
              trip={trip}
              today={today}
              rates={rates}
              store={store}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
      {picturing && (
        <PictureDialog
          year={year}
          been={found}
          numbers={numbers}
          onClose={() => setPicturing(false)}
        />
      )}
    </Section>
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
    <div className="min-w-0 flex-1 basis-64">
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
function Kept({ seen, store }: { seen: Seen; store: TravelStore }) {
  const [asked, setAsked] = useState<"spots" | "all" | null>(null);
  const days = [...seen.keys()].sort();
  const exact = [...seen.values()].some((spots) => spots.some((s) => s.at !== null));
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-ink3">
      <p className="min-w-0 flex-1 basis-56">
        {exact
          ? say("From Google: {n}, {dayText} to {dayText2}, with the exact spots.", {
              n: countText(days.length, "day"),
              dayText: dayText(days[0]),
              dayText2: dayText(days[days.length - 1]),
            })
          : say("From Google: {n}, {dayText} to {dayText2}, only the towns.", {
              n: countText(days.length, "day"),
              dayText: dayText(days[0]),
              dayText2: dayText(days[days.length - 1]),
            })}
      </p>
      <div className="flex flex-wrap gap-1">
        {exact && (
          <Button size="sm" variant="tertiary" onClick={() => setAsked("spots")}>
            {say("Keep only the towns")}
          </Button>
        )}
        <Button size="sm" variant="tertiary" onClick={() => setAsked("all")}>
          {say("Delete these days")}
        </Button>
      </div>
      <ConfirmDialog
        open={asked !== null}
        title={
          asked === "spots" ? say("Forget the exact spots?") : say("Delete the days from Google?")
        }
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
          : say("Your trips stay. To have the days again, bring the export in again.")}
      </ConfirmDialog>
    </div>
  );
}
