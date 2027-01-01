// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The trips: what is coming up, and the past ones by year, each as a card that opens its page.

import { useId, useMemo, useState } from "react";
import { cn, Input, Select } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { fold } from "../places/airports";
import { countryName } from "../places/world";
import { isListed, kinds, kindText } from "../trips/kinds";
import { isExact, isOver, nights, towns, tripName } from "../trips/trip";
import type { Day, Rates, TravelStore, Trip } from "../trips/types";
import { Cover } from "./Cover";
import { costText } from "./Costs";
import { Section } from "./Section";
import { agoText, awayText, countText, placeText, whenText } from "./words";

/** The colour of a kind's dot. It only helps the eye: the kind's name is beside it. */
const DOTS: Readonly<Record<string, string>> = {
  city: "bg-accent",
  beach: "bg-st-look",
  nature: "bg-st-quick",
  hiking: "bg-st-quick",
  road: "bg-st-part",
  cruise: "bg-accent-text",
  ski: "bg-st-track",
  festival: "bg-st-blocked",
  family: "bg-st-blocked",
  work: "bg-ink4",
  conference: "bg-ink4",
};

export function Kind({ of }: { of: string }) {
  if (of === "") return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden
        className={cn("h-2 w-2 shrink-0 rounded-full", isListed(of) ? DOTS[of] : "bg-ink3")}
      />
      <span className="min-w-0 break-words">{kindText(of)}</span>
    </span>
  );
}

export const peopleText = (people: number): string =>
  sayCount(people, "{n} person", "{n} people", { n: formatNumber(people) });

/** What is in a trip, in a few words: "9 nights", "2 flights". */
export function factsOf(trip: Trip, rates: Rates | null): string[] {
  const flights = trip.journeys.filter(({ by }) => by === "flight").length;
  const others = trip.journeys.length - flights;
  return [
    isExact(trip) && nights({ from: trip.from, to: trip.to }) > 0
      ? countText(nights({ from: trip.from, to: trip.to }), "night")
      : "",
    flights > 0 ? countText(flights, "flight") : "",
    flights === 0 && others > 0 ? countText(others, "journey") : "",
    trip.people === null ? "" : peopleText(trip.people),
    trip.costs.length > 0 ? costText(trip.costs, rates) : "",
  ].filter((fact) => fact !== "");
}

function TripCard({
  trip,
  today,
  rates,
  store,
  large = false,
  onOpen,
}: {
  trip: Trip;
  today: Day;
  rates: Rates | null;
  store: TravelStore;
  /** The next one stands out. */
  large?: boolean;
  onOpen: () => void;
}) {
  const about = useId();
  const over = isOver(trip, today);
  const when = over ? agoText(trip, today) : awayText(trip, today);
  const places = towns(trip).map(placeText).join("; ");
  const done = trip.todos.filter((one) => one.done).length;
  return (
    <li className={cn("min-w-0", large && "sm:col-span-2")}>
      <article
        className={cn(
          "pm-card group relative flex h-full flex-col overflow-hidden rounded-[var(--radius)] border border-border2 bg-panel transition hover:border-ink4",
          large && "sm:flex-row",
        )}
      >
        <Cover
          trip={trip}
          store={store}
          className={cn("h-36 w-full shrink-0", large && "sm:h-auto sm:min-h-52 sm:w-1/2")}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3.5">
          <h3
            className={cn(
              "break-words font-head font-semibold text-ink",
              large ? "text-xl" : "text-base",
            )}
          >
            <button
              type="button"
              aria-describedby={about}
              className="text-left after:absolute after:inset-0 after:content-['']"
              onClick={onOpen}
            >
              {tripName(trip)}
            </button>
          </h3>
          <div id={about} className="flex flex-1 flex-col gap-1.5 text-xs text-ink3">
            <p className="font-num">{whenText(trip)}</p>
            {places !== "" && <p className="line-clamp-2 break-words">{places}</p>}
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-ink2">
              <Kind of={trip.kind} />
              {factsOf(trip, rates).map((fact) => (
                <span key={fact} className="font-num">
                  {fact}
                </span>
              ))}
            </p>
            {!over && trip.todos.length > 0 && (
              <p>
                {say("Checklist: {done} of {all} done", {
                  done: formatNumber(done),
                  all: formatNumber(trip.todos.length),
                })}
              </p>
            )}
            {when !== "" && (
              <p
                className={cn(
                  "mt-auto pt-1 font-num",
                  over ? "text-ink3" : "font-semibold text-accent-text",
                  large && "text-sm",
                )}
              >
                {when}
              </p>
            )}
          </div>
        </div>
      </article>
    </li>
  );
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-4";

/** What a search looks in, folded. */
const wordsOf = (trip: Trip): string =>
  fold(
    [
      tripName(trip),
      trip.kind === "" ? "" : kindText(trip.kind),
      ...towns(trip).flatMap(({ town, country }) => [town, countryName(country)]),
      ...trip.details.flatMap(({ name, value }) => [name, value]),
      trip.note,
      ...trip.diary.map(({ text }) => text),
    ].join(" "),
  );

const ANY = "";
/** From how many past trips on they can be searched. */
const SEARCH_FROM = 6;

export function TripsTab({
  trips,
  today,
  rates,
  store,
  onOpen,
}: {
  trips: readonly Trip[];
  today: Day;
  rates: Rates | null;
  store: TravelStore;
  onOpen: (id: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const [kind, setKind] = useState(ANY);
  const ahead = trips
    .filter((t) => !isOver(t, today))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const past = useMemo(
    () =>
      trips
        .filter((t) => isOver(t, today))
        .sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0)),
    [trips, today],
  );
  const words = useMemo(() => new Map(past.map((trip) => [trip.id, wordsOf(trip)])), [past]);
  const wanted = fold(typed);
  const shown = past.filter(
    (trip) =>
      (kind === ANY || trip.kind === kind) &&
      (wanted === "" || wanted.split(" ").every((w) => words.get(trip.id)?.includes(w))),
  );
  const years = new Map<string, Trip[]>();
  for (const trip of shown) {
    const year = trip.from.slice(0, 4);
    years.set(year, [...(years.get(year) ?? []), trip]);
  }
  const used = [...new Set(past.map((trip) => trip.kind))].filter((one) => one !== "");
  const offered = [
    ...kinds.filter((one) => used.includes(one)),
    ...used.filter((k) => !isListed(k)),
  ];
  const card = (trip: Trip, large = false) => (
    <TripCard
      key={trip.id}
      trip={trip}
      today={today}
      rates={rates}
      store={store}
      large={large}
      onOpen={() => onOpen(trip.id)}
    />
  );
  return (
    <div className="space-y-10">
      <Section title={say("Coming up")} help="travel-trips">
        {ahead.length === 0 ? (
          <p className="py-4 text-sm text-ink3">{say("Nothing planned at the moment.")}</p>
        ) : (
          <ul aria-label={say("Coming up")} className={cn(GRID, "pt-4")}>
            {ahead.map((trip, n) => card(trip, n === 0))}
          </ul>
        )}
      </Section>
      {past.length > 0 && (
        <Section
          title={say("Past trips")}
          beside={
            past.length >= SEARCH_FROM && (
              <div className="flex flex-wrap items-center gap-2">
                {offered.length > 0 && (
                  <Select
                    compact
                    aria-label={say("Kind of trip")}
                    value={offered.includes(kind) ? kind : ANY}
                    onChange={(e) => setKind(e.target.value)}
                  >
                    <option value={ANY}>{say("Every kind")}</option>
                    {offered.map((one) => (
                      <option key={one} value={one}>
                        {kindText(one)}
                      </option>
                    ))}
                  </Select>
                )}
                <div className="w-44">
                  <Input
                    type="search"
                    aria-label={say("Search your trips")}
                    placeholder={say("Search")}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                </div>
              </div>
            )
          }
        >
          {shown.length === 0 && (
            <p role="status" className="py-4 text-sm text-ink3">
              {say("No trip like that.")}
            </p>
          )}
          {[...years].map(([year, some]) => (
            <section key={year} aria-label={year === "" ? say("No date") : year}>
              <h3 className="pb-2 pt-5 font-num text-sm font-semibold text-ink2">
                {year === "" ? say("No date") : year}
              </h3>
              <ul aria-label={say("Past trips")} className={GRID}>
                {some.map((trip) => card(trip))}
              </ul>
            </section>
          ))}
        </Section>
      )}
    </div>
  );
}
