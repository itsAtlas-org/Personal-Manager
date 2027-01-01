// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The map of where somebody has been, as large as the window, with its numbers beside it.

import { useMemo, useState } from "react";
import { Button } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";
import type { Home } from "../exports/homes";
import type { Seen } from "../exports/seen";
import type { Spot } from "../map/flat";
import { outlineOf } from "../map/outlines";
import { shareOfWorld } from "../places/continents";
import { countryName, middleOf, type Position } from "../places/world";
import { been, type Been, isIn, years } from "../trips/been";
import { mapped, marks, placeSpot, tripsTo, wishesOn } from "../trips/mapped";
import { tripName } from "../trips/trip";
import type { Day, LineEnds, TravelStore, Trip, Wish } from "../trips/types";
import { cornersOf, flats } from "./canvas";
import { MapPanel } from "./MapPanel";
import { PictureDialog } from "./PictureDialog";
import { countText, distanceText, hoursText, placeText, whenText } from "./words";
import { WorldMap, type Chosen, type MapDot } from "./WorldMap";

/** What a year, or all of them, comes to. */
export const numbersOf = (found: Been): [string, string][] => [
  [say("Countries"), formatNumber(found.countries.length)],
  [say("Of the world"), say("{n}%", { n: formatNumber(shareOfWorld(found.countries)) })],
  [say("Towns"), formatNumber(found.towns.length)],
  [say("Nights away"), formatNumber(found.nights)],
  [say("Flights"), formatNumber(found.flights)],
  [say("Flown"), distanceText(found.flown)],
  [say("In the air"), hoursText(found.hours)],
];

/** What is drawn over the countries. */
type Layer = "ways" | "hot" | "towns" | "wishes";

export function MapTab({
  trips,
  seen,
  homes,
  wishes,
  home,
  today,
  lines,
  store,
  chosen,
  onChoose,
  onTrip,
}: {
  trips: readonly Trip[];
  seen: Seen;
  homes: readonly Home[] | null;
  wishes: readonly Wish[];
  home: string | null;
  today: Day;
  lines: LineEnds;
  store: TravelStore;
  chosen: Chosen | null;
  onChoose: (chosen: Chosen | null) => void;
  onTrip: (id: string) => void;
}) {
  const offered = years(trips, seen, today);
  /** Null is every year, and so it is at first: the map of a whole life is the one worth opening. */
  const [asked, setYear] = useState<number | null>(null);
  const year = asked !== null && offered.includes(asked) ? asked : null;
  const [picturing, setPicturing] = useState(false);
  const [on, setOn] = useState<ReadonlySet<Layer>>(new Set(["ways", "towns", "wishes"]));
  const found = useMemo(
    () => been(trips, seen, year, home, today, homes),
    [trips, seen, year, home, today, homes],
  );
  const shown = useMemo(
    () => mapped(trips, seen, year, today, lines),
    [trips, seen, year, today, lines],
  );
  const open = useMemo(
    () =>
      wishesOn(wishes, been(trips, seen, null, home, today, homes), home)
        .filter(({ done }) => !done)
        .flatMap(({ wish }): { wish: Wish; at: Position }[] => {
          const at = wish.town === "" ? middleOf(wish.country) : placeSpot(wish);
          return at === null ? [] : [{ wish, at }];
        }),
    [wishes, trips, seen, home, today, homes],
  );
  const plain = useMemo(
    (): MapDot[] => [
      ...(on.has("towns")
        ? shown.towns.map(({ at, town, country }) => ({ at, name: town, place: { town, country } }))
        : []),
      ...(on.has("wishes")
        ? open.map(({ at, wish }) => ({
            ...{ at, hollow: true, place: { town: wish.town, country: wish.country } },
            name: wish.town === "" ? countryName(wish.country) : wish.town,
          }))
        : []),
    ],
    [on, shown, open],
  );
  /** What stands at the ends of the lines, and the dots, which grow over their airports. */
  const { dots, ports, ends } = useMemo(
    () => marks(on.has("ways") ? shown : { ways: [], ports: [] }, plain),
    [on, shown, plain],
  );
  const drawing = useMemo(
    () => ({
      ...{ seen: new Set(found.countries), strength: on.has("hot") ? 0.28 : 0.55, home },
      ...{
        ways: on.has("ways") ? shown.ways : [],
        ...{ ports, ends },
        hot: on.has("hot") ? shown.hot : [],
        names: true,
      },
    }),
    [found, shown, on, home, ports, ends],
  );
  const fit = useMemo(
    (): readonly Spot[] =>
      shown.towns.length > 0
        ? flats(shown.towns)
        : found.countries.flatMap((country) => {
            const outline = outlineOf(country);
            return outline ? cornersOf(outline) : [];
          }),
    [shown, found],
  );
  const numbers = numbersOf(found);
  const layers: [Layer, string, boolean][] = [
    ["ways", say("Routes"), shown.ways.length > 0],
    ["hot", say("Hotspots"), shown.hot.length > 0],
    ["towns", say("Towns"), shown.towns.length > 0],
    ["wishes", say("Wishes"), open.length > 0],
  ];
  const turn = (layer: Layer) => {
    const next = new Set(on);
    if (!next.delete(layer)) next.add(layer);
    setOn(next);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
      <div
        data-help="travel-map"
        className="relative h-[60vh] shrink-0 md:h-auto md:flex-1 md:shrink"
      >
        <WorldMap drawing={drawing} dots={dots} fit={fit} chosen={chosen} onChoose={onChoose} />
        <div
          role="group"
          aria-label={say("On the map")}
          className="absolute left-3 top-3 flex max-w-[calc(100%-1.5rem)] flex-wrap gap-1"
        >
          {layers.map(
            ([layer, name, there]) =>
              there && (
                <button
                  key={layer}
                  type="button"
                  aria-pressed={on.has(layer)}
                  className="rounded-full border border-ink4 bg-panel px-3 py-1 text-xs text-ink3 shadow transition hover:text-ink aria-pressed:border-accent-text aria-pressed:font-semibold aria-pressed:text-ink"
                  onClick={() => turn(layer)}
                >
                  {name}
                </button>
              ),
          )}
        </div>
        {chosen !== null && (
          <ChosenCard
            chosen={chosen}
            trips={trips.filter((trip) => isIn(trip, null, today))}
            been={found.countries.includes(chosen.country)}
            isHome={chosen.country === home}
            isWish={wishes.some(
              (w) => w.country === chosen.country && w.town === (chosen.town ?? ""),
            )}
            onWish={() =>
              store.addWish({ town: chosen.town ?? "", country: chosen.country, note: "" })
            }
            onTrip={onTrip}
            onClose={() => onChoose(null)}
          />
        )}
      </div>
      <div className="pm-scrollbars shrink-0 border-rule bg-bg md:w-80 md:overflow-y-auto md:border-l">
        <MapPanel
          year={year}
          offered={offered}
          onYear={setYear}
          numbers={numbers}
          been={found}
          seen={seen}
          homes={homes}
          home={home}
          lines={lines}
          chosen={chosen}
          store={store}
          onChoose={onChoose}
          onPicture={() => setPicturing(true)}
        />
      </div>
      {picturing && (
        <PictureDialog
          year={year}
          been={found}
          numbers={numbers}
          onClose={() => setPicturing(false)}
        />
      )}
    </div>
  );
}

/** What there is about the country or the town that was pressed. */
function ChosenCard({
  chosen,
  trips,
  been: isBeen,
  isHome,
  isWish,
  onWish,
  onTrip,
  onClose,
}: {
  chosen: Chosen;
  trips: readonly Trip[];
  been: boolean;
  isHome: boolean;
  isWish: boolean;
  onWish: () => void;
  onTrip: (id: string) => void;
  onClose: () => void;
}) {
  const { country, town } = chosen;
  const went = tripsTo(trips, chosen);
  const name = town === null ? countryName(country) : placeText({ town, country });
  return (
    <section
      aria-label={name}
      className="pm-card absolute bottom-3 left-3 flex max-h-[55%] w-72 max-w-[calc(100%-5rem)] flex-col rounded-[var(--radius)] border border-ink4 bg-panel shadow-lg"
    >
      <div className="flex items-start justify-between gap-3 p-3 pb-2">
        <div className="min-w-0">
          <h2 className="break-words font-head text-base font-semibold text-ink">{name}</h2>
          <p role="status" className="text-xs text-ink3">
            {went.length > 0
              ? countText(went.length, "trip")
              : isHome
                ? say("You live here.")
                : isBeen || town !== null
                  ? isWish
                    ? say("On your wish list.")
                    : say("Known from your photos or Timeline.")
                  : isWish
                    ? say("On your wish list.")
                    : say("You haven't been here yet.")}
          </p>
        </div>
        <Button size="xs" variant="tertiary" className="shrink-0" onClick={onClose}>
          {say("Close")}
        </Button>
      </div>
      {went.length > 0 && (
        <ul className="pm-scrollbars min-h-0 overflow-y-auto px-1.5 pb-2">
          {went.map((trip) => (
            <li key={trip.id}>
              <button
                type="button"
                className="w-full rounded-[var(--radius-sm)] px-1.5 py-1 text-left transition hover:bg-surface"
                onClick={() => onTrip(trip.id)}
              >
                <span className="block break-words text-sm text-ink">{tripName(trip)}</span>
                <span className="block font-num text-xs text-ink3">{whenText(trip)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {went.length === 0 && !isHome && !isBeen && !isWish && (
        <div className="px-3 pb-3">
          <Button size="sm" onClick={onWish}>
            {say("Put it on your wish list")}
          </Button>
        </div>
      )}
    </section>
  );
}
