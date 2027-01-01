// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The passport: a stamp for each country, how much of each continent there is, the regions of a country, what there is
// to collect, and the places the person still wants to see.

import { useMemo, useState } from "react";
import { Button, cn, Select } from "../../../../src/kit";
import { formatNumber, monthAndYear } from "../../../../src/kit/lib/format";
import { say, sayCount, sayList } from "../../../../src/kit/lib/words";
import type { Home } from "../exports/homes";
import type { Seen } from "../exports/seen";
import { byContinent, continentName, PLACED, type Continent } from "../places/continents";
import { counts, regionsOf } from "../places/regions";
import { endFrom, NOTHING } from "../places/typed";
import { countries, countryName } from "../places/world";
import { been } from "../trips/been";
import { wishesOn } from "../trips/mapped";
import { challenges, inRegions, stamps, type Challenge, type Stamp } from "../trips/passport";
import { WHAT_MOST } from "../trips/stored";
import type { Day, TravelStore, Trip, Wish } from "../trips/types";
import { Bar } from "./Bar";
import { Field } from "./Field";
import { FormDialog, TextField } from "./FormDialog";
import { MeansIcon, TickIcon } from "./icons";
import { PlaceField } from "./PlaceField";
import { Section } from "./Section";
import { RegionMap } from "./SmallMap";
import type { Chosen } from "./WorldMap";
import { countText, dayText, distanceText, placeText } from "./words";

export function PassportTab({
  trips,
  seen,
  wishes,
  homes,
  home,
  today,
  store,
  onShow,
}: {
  trips: readonly Trip[];
  seen: Seen;
  wishes: readonly Wish[];
  homes: readonly Home[] | null;
  home: string | null;
  today: Day;
  store: TravelStore;
  /** Show a country or a town on the map. */
  onShow: (chosen: Chosen) => void;
}) {
  const found = useMemo(
    () => been(trips, seen, null, home, today, homes),
    [trips, seen, home, today, homes],
  );
  const all = useMemo(() => stamps(trips, seen, home, today), [trips, seen, home, today]);
  const goals = useMemo(() => challenges(found, home), [found, home]);
  return (
    <div className="grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
      <div className="min-w-0 space-y-10">
        <Section
          title={say("Stamps")}
          help="travel-passport"
          beside={
            <p className="font-num text-sm text-ink3">
              {sayCount(all.length, "{n} country", "{n} countries", {
                n: formatNumber(all.length),
              })}
            </p>
          }
        >
          {all.length === 0 ? (
            <p className="py-4 text-sm text-ink3">
              {say("Your first country gets its stamp when a trip there begins.")}
            </p>
          ) : (
            <ul
              aria-label={say("Stamps")}
              className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-3 gap-y-4 pt-5"
            >
              {all.map((stamp) => (
                <li key={stamp.country} className="flex justify-center">
                  <StampView
                    stamp={stamp}
                    onPress={() => onShow({ country: stamp.country, town: null })}
                  />
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Regions towns={found.towns} home={home} />
        <WishList wishes={wishesOn(wishes, found, home)} store={store} onShow={onShow} />
      </div>
      <div className="min-w-0 space-y-10">
        {found.countries.length > 0 && (
          <Section title={say("Continents")}>
            <ul className="space-y-3 pt-4">
              {byContinent(found.countries)
                .filter(({ counted, of }) => counted > 0 && of > 0)
                .map(({ continent, counted, of }) => (
                  <Progress
                    key={continent}
                    name={continentName(continent)}
                    value={say("{n} of {of}", { n: formatNumber(counted), of: formatNumber(of) })}
                    share={counted / of}
                  />
                ))}
            </ul>
          </Section>
        )}
        <Challenges {...goals} home={home} />
      </div>
    </div>
  );
}

/** The ink a continent's stamps are printed in. The words on a stamp say all of it as well. */
const INKS: Readonly<Record<Continent, string>> = {
  europe: "border-accent-text",
  asia: "border-st-blocked",
  africa: "border-st-look",
  "north-america": "border-st-part",
  "south-america": "border-st-quick",
  oceania: "border-st-track",
  antarctica: "border-ink3",
};

const SHAPES = [
  "rounded-[var(--radius-sm)] h-24 w-32",
  "rounded-full h-28 w-28",
  "rounded-[999px] h-24 w-32",
  "rounded-[1.25rem_0.25rem] h-24 w-32",
];
const TURNS = ["-rotate-6", "rotate-3", "-rotate-2", "rotate-6", "rotate-1", "-rotate-3"];

/** The same country has the same stamp each time. */
const numberOf = (country: string): number =>
  country.charCodeAt(0) * 31 + country.charCodeAt(1) * 7;

function stampDay({ day, known }: Stamp): string {
  if (day === "" || known === "none") return "";
  if (known === "year") return day.slice(0, 4);
  return known === "month" ? monthAndYear(new Date(`${day}T12:00`)) : dayText(day);
}

function StampView({ stamp, onPress }: { stamp: Stamp; onPress: () => void }) {
  const { country, town, by, trips } = stamp;
  const n = numberOf(country);
  const continent = PLACED.get(country)?.continent ?? "europe";
  const name = countryName(country);
  const day = stampDay(stamp);
  return (
    <button
      type="button"
      title={trips > 1 ? say("{town}, {trips}", { town, trips: countText(trips, "trip") }) : town}
      className={cn(
        "flex flex-col items-center justify-center gap-0.5 border-[3px] border-double px-2 py-1.5 text-center transition-transform hover:rotate-0 hover:scale-105 motion-reduce:transition-none",
        INKS[continent],
        SHAPES[n % SHAPES.length],
        TURNS[n % TURNS.length],
      )}
      onClick={onPress}
    >
      {by !== null && <MeansIcon by={by} className="h-3.5 w-3.5 shrink-0 text-ink3" />}
      <span
        className={cn(
          "line-clamp-2 max-w-full break-words font-head font-bold uppercase leading-tight tracking-wide text-ink",
          Math.max(...name.split(" ").map((w) => w.length)) > 9 ? "text-[0.6rem]" : "text-xs",
        )}
      >
        {name}
      </span>
      <span className="max-w-full truncate text-[0.65rem] text-ink2">{town}</span>
      {day !== "" && <span className="font-num text-[0.65rem] text-ink3">{day}</span>}
    </button>
  );
}

function Progress({
  name,
  value,
  share,
  whole = false,
  about,
}: {
  name: string;
  value: string;
  share: number;
  whole?: boolean;
  about?: string;
}) {
  return (
    <li className="space-y-1 text-sm">
      <div className="flex items-baseline justify-between gap-4">
        <span className="flex min-w-0 items-center gap-1.5 text-ink">
          {name}
          {whole && <TickIcon className="h-3.5 w-3.5 shrink-0 text-accent-text" />}
        </span>
        <span className="shrink-0 font-num text-xs text-ink3">{value}</span>
      </div>
      <Bar share={share} />
      {about !== undefined && <p className="text-xs text-ink3">{about}</p>}
    </li>
  );
}

/** The marks, and the groups of countries: the ones somebody has begun, and the others on request. */
function Challenges({
  marks,
  sets,
  home,
}: {
  marks: readonly Challenge[];
  sets: readonly Challenge[];
  home: string | null;
}) {
  const [all, setAll] = useState(false);
  const begun = sets.filter(({ have }) => have > 0);
  const open = sets.filter(({ have }) => have === 0);
  return (
    <Section title={say("Challenges")}>
      <ul aria-label={say("Challenges")} className="space-y-3 pt-4">
        {[...marks, ...begun, ...(all ? open : [])].map((one) => (
          <ChallengeLine key={one.id} challenge={one} home={home} />
        ))}
      </ul>
      {open.length > 0 && (
        <Button
          size="sm"
          variant="tertiary"
          className="mt-2"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all
            ? say("Show fewer")
            : sayCount(open.length, "{n} more to begin", "{n} more to begin", {
                n: formatNumber(open.length),
              })}
        </Button>
      )}
    </Section>
  );
}

/** From how few that are missing on they are named. */
const MISSING_MOST = 5;

function ChallengeLine({
  challenge: { name, have, goal, of, missing },
  home,
}: {
  challenge: Challenge;
  home: string | null;
}) {
  const shown = (n: number) => (of === "km" ? distanceText(n) : formatNumber(n));
  const whole = have >= goal;
  const open = (missing ?? []).filter((country) => country !== home);
  return (
    <Progress
      name={name}
      value={say("{n} of {of}", { n: shown(have), of: shown(goal) })}
      share={have / goal}
      whole={whole}
      about={
        whole
          ? say("Done.")
          : open.length > 0 && open.length <= MISSING_MOST && have > 0
            ? say("Still to see: {countries}.", { countries: sayList(open.map(countryName)) })
            : undefined
      }
    />
  );
}

/** One country at a time, with its regions on a map and by name. */
function Regions({
  towns,
  home,
}: {
  towns: readonly { town: string; country: string }[];
  home: string | null;
}) {
  const found = useMemo(() => inRegions(towns), [towns]);
  const [asked, setAsked] = useState<string | null>(null);
  if (found.length === 0) return null;
  const { country, been: here } =
    found.find((one) => one.country === asked) ??
    found.find((one) => one.country !== home) ??
    found[0];
  return (
    <RegionsOf
      country={country}
      codes={here.map(({ code }) => code)}
      offered={found.map((one) => one.country)}
      onCountry={setAsked}
    />
  );
}

function RegionsOf({
  country,
  codes,
  offered,
  onCountry,
}: {
  country: string;
  codes: readonly string[];
  offered: readonly string[];
  onCountry: (country: string) => void;
}) {
  const regions = regionsOf(country);
  const been = useMemo(() => new Set(codes), [codes]);
  const names = regions.filter(({ code }) => been.has(code)).map(({ name }) => name);
  const all = regions.filter(({ code }) => counts(country, code));
  const have = all.filter(({ code }) => been.has(code)).length;
  return (
    <Section
      title={say("Regions")}
      help="travel-regions"
      beside={
        <Select
          compact
          aria-label={say("Country to see the regions of")}
          value={country}
          onChange={(e) => onCountry(e.target.value)}
        >
          {offered.map((code) => (
            <option key={code} value={code}>
              {countryName(code)}
            </option>
          ))}
        </Select>
      }
    >
      <div className="grid items-start gap-x-8 gap-y-4 pt-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <RegionMap
          country={country}
          regions={regions}
          been={been}
          className="aspect-[4/3] w-full rounded-[var(--radius)] border border-border2 bg-surface"
        />
        <div className="min-w-0 space-y-3">
          <p className="font-num text-2xl font-semibold text-ink">
            {say("{n} of {of}", {
              n: formatNumber(have),
              of: formatNumber(all.length),
            })}
          </p>
          <Bar share={have / all.length} />
          <ul
            aria-label={say("Regions of {country} you've been to", {
              country: countryName(country),
            })}
            className="flex flex-wrap gap-1"
          >
            {names.map((name) => (
              <li
                key={name}
                className="rounded-full border border-border2 px-2 py-0.5 text-xs text-ink2"
              >
                {name}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Section>
  );
}

const wishName = ({ town, country }: Wish): string =>
  town === "" ? countryName(country) : placeText({ town, country });

function WishList({
  wishes,
  store,
  onShow,
}: {
  wishes: readonly { wish: Wish; done: boolean }[];
  store: TravelStore;
  onShow: (chosen: Chosen) => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <Section
      title={say("Wish list")}
      beside={
        <Button size="sm" onClick={() => setAdding(true)}>
          {say("Add a wish")}
        </Button>
      }
    >
      {wishes.length === 0 ? (
        <p className="py-4 text-sm text-ink3">
          {say("Towns and countries you want to see. One ticks itself once you have been there.")}
        </p>
      ) : (
        <ul aria-label={say("Wish list")} className="space-y-2 pt-4">
          {[...wishes]
            .sort((a, b) => Number(a.done) - Number(b.done))
            .map(({ wish, done }) => (
              <li key={wish.id} className="flex items-start gap-2 text-sm">
                <span
                  className={cn(
                    "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                    done ? "border-accent-text text-accent-text" : "border-ink4",
                  )}
                >
                  {done && <TickIcon className="h-3 w-3" />}
                </span>
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className={cn(
                      "break-words text-left underline decoration-rule underline-offset-4 hover:decoration-current",
                      done ? "text-ink3" : "text-ink",
                    )}
                    onClick={() =>
                      onShow({
                        country: wish.country,
                        town: wish.town === "" ? null : wish.town,
                      })
                    }
                  >
                    {wishName(wish)}
                  </button>
                  {done && (
                    <span className="text-xs text-ink3"> · {say("You've been there.")}</span>
                  )}
                  {wish.note !== "" && <p className="break-words text-xs text-ink3">{wish.note}</p>}
                </div>
                <Button
                  size="xs"
                  variant="tertiary"
                  className="shrink-0"
                  aria-label={say("Remove {name} from the wish list", { name: wishName(wish) })}
                  onClick={() => store.removeWish(wish.id)}
                >
                  {say("Remove")}
                </Button>
              </li>
            ))}
        </ul>
      )}
      {adding && <WishForm store={store} onClose={() => setAdding(false)} />}
    </Section>
  );
}

function WishForm({ store, onClose }: { store: TravelStore; onClose: () => void }) {
  const [whole, setWhole] = useState(false);
  const [country, setCountry] = useState("");
  const [place, setPlace] = useState(NOTHING);
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const save = () => {
    setTried(true);
    const end = whole ? null : endFrom(place);
    if (whole ? country === "" : end === null) return;
    store.addWish({
      town: end?.town ?? "",
      country: end?.country ?? country,
      note: note.trim(),
    });
    onClose();
  };
  return (
    <FormDialog title={say("Add a wish")} action={say("Add")} onSubmit={save} onClose={onClose}>
      <div role="group" aria-label={say("What you want to see")} className="flex gap-2">
        {[false, true].map((one) => (
          <Button
            key={String(one)}
            size="sm"
            aria-pressed={whole === one}
            variant={whole === one ? "primary" : "secondary"}
            onClick={() => setWhole(one)}
          >
            {one ? say("A whole country") : say("A town")}
          </Button>
        ))}
      </div>
      {whole ? (
        <Field
          label={say("Country")}
          fault={tried && country === "" ? say("Choose the country.") : null}
        >
          {(field) => (
            <Select
              {...field}
              className="w-full"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
            >
              <option value="" disabled>
                {say("Choose")}
              </option>
              {countries().map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : (
        <PlaceField label={say("Where")} value={place} tried={tried} onChange={setPlace} />
      )}
      <TextField label={say("Note")} value={note} most={WHAT_MOST} onChange={setNote} />
    </FormDialog>
  );
}
