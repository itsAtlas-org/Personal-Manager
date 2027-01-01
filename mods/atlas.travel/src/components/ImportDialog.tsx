// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in trips. One way is PM's own list of what is in the calendars and the mail. The other is a file: a Google
// Photos or Timeline export, a flight log, or Travel's own. For those it asks how exact, reads them, and shows what was
// found, of which the person ticks what is right. Days in an export become trips only once the person has said where they
// lived. Nothing is kept before they say so.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, Callout, Collapsible, Dialog } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { useTickRun } from "../../../../src/kit/lib/useTickRun";
import type { FlightLog } from "../exports/flightLog";
import { tripsOfLog } from "../exports/logTrips";
import { notThere, type Fault } from "../exports/ownFile";
import { HOLLOW, readExport, type Reading } from "../exports/read";
import { proposeHomes, farFrom, isPlaced, livedIn, type Home } from "../exports/homes";
import { nightsOf, TOGETHER_KM } from "../exports/nights";
import { townSpot } from "../places/towns";
import { merged, seenFrom, type Seen } from "../exports/seen";
import { suggest, type Suggestions } from "../exports/suggest";
import { ExportError, type Exported } from "../exports/read";
import { withJoin, withSplit } from "../trips/cut";
import { tripName } from "../trips/trip";
import { journeyName } from "../trips/calendar";
import type { FoundTrip, JourneyDraft, TravelStore, TripInFile } from "../trips/types";
import { Choice, RunHint } from "./Choice";
import { FoundTrips } from "./FoundTrips";
import { bare, HomesStep, type ShownHome } from "./HomesStep";
import { countText, dayText, endText, whenText } from "./words";
import { say, sayCommas, sayCount, sayWith } from "../../../../src/kit/lib/words";

const FAILED = say("That file couldn't be read. Choose it again.");

interface Result {
  photos: number;
  /** Only what was in the files. */
  seen: Seen;
  found: Suggestions;
  /** The flight log, and how many of its flights Travel has already. */
  log: { read: FlightLog; known: number } | null;
  /** The trips of Travel's own file that aren't here yet, how many are, and the ones that couldn't be read. */
  own: { fresh: readonly TripInFile[]; there: number; faults: readonly Fault[] } | null;
  hollow: boolean;
}

type One = FoundTrip | JourneyDraft | TripInFile;

/** Some of them are wanted, or not. */
type Put = (some: readonly One[], on: boolean) => void;

type Stage =
  | { is: "choosing"; problem: string | null }
  | { is: "reading"; done: number; all: number }
  | { is: "homes"; homes: readonly ShownHome[]; read: Read }
  | { is: "found"; result: Result; read: Read; homes: readonly ShownHome[] | null };

/** What the files hold, before any trip is made of it. */
interface Read {
  got: Exported;
  /** The days in them. */
  seen: Seen;
  /** With the days from before, so that homes are known from all of them. */
  all: Seen;
}

/** The homes to ask about: the ones they said before, with the ones that are new. */
function homesOf({ got, all }: Read, said: readonly Home[] | null, country: string | null) {
  const worked = proposeHomes(nightsOf(all, got.moments, got.nights), all, country);
  if (said === null) return worked;
  const isNew = (home: Home): boolean => {
    const at = townSpot(home);
    return at !== null && farFrom(said.filter(isPlaced), { ...home, at }) > TOGETHER_KM;
  };
  return [...said, ...worked.filter((home) => home.nights > 0 && isNew(home))];
}

/** So many of the airports it doesn't know are named. */
const UNKNOWN_SHOWN = 10;

const isEmpty = ({ seen, found, own }: Result): boolean =>
  seen.size === 0 &&
  found.trips.length + found.flights.length + found.legs.length === 0 &&
  (own?.fresh.length ?? 0) === 0;

export function ImportDialog({
  store,
  onList,
  onClose,
}: {
  store: TravelStore;
  /** They have a list of their own. */
  onList: () => void;
  onClose: () => void;
}) {
  const [exact, setExact] = useState(false);
  const [stage, setStage] = useState<Stage>({ is: "choosing", problem: null });
  /** Which of the trips, and of the flights, aren't wanted. */
  const [without, setWithout] = useState<ReadonlySet<One>>(new Set());
  const stopped = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);

  const read = async (files: readonly File[]) => {
    setStage({ is: "reading", done: 0, all: 0 });
    const reading: Reading = {
      stopped: () => stopped.current,
      onProgress: (done, all) => {
        if (!stopped.current) setStage({ is: "reading", done, all });
      },
    };
    try {
      const got = await readExport(files, reading);
      if (got === null) return;
      const { seen: kept, homes, home, homeGuessed } = store.get();
      const seen = seenFrom(got.moments, exact);
      const read: Read = { got, seen, all: merged(kept, seen) };
      // Flights alone say nothing about nights.
      if (seen.size === 0) show(read, null);
      else {
        const country = homeGuessed ? null : home;
        setStage({ is: "homes", read, homes: homesOf(read, homes, country) });
      }
    } catch (error) {
      if (stopped.current) return;
      setStage({
        is: "choosing",
        problem: error instanceof ExportError ? error.message : FAILED,
      });
    }
  };

  /** The trips there are with these homes, or with the ones that are known when nobody was asked. */
  const show = (read: Read, asked: readonly ShownHome[] | null) => {
    const { got, seen, all } = read;
    const { trips, homes, home, homeGuessed } = store.get();
    const lived = asked ?? livedIn(homes, all, homeGuessed ? null : home);
    const found = suggest(all, got, trips, lived);
    const fresh = found.trips.filter((t) => [...seen.keys()].some((d) => d >= t.from && d <= t.to));
    const logged = got.log && tripsOfLog(got.log.flights, trips);
    // A drive to work and back every day is no journey to write down, so nobody has to untick hundreds.
    setWithout(new Set(found.legs));
    setStage({
      is: "found",
      read,
      homes: asked,
      result: {
        photos: got.photos,
        seen,
        found: {
          trips: [...fresh, ...(logged?.trips ?? [])].sort((a, b) =>
            a.from < b.from ? 1 : a.from > b.from ? -1 : 0,
          ),
          flights: [...found.flights, ...(logged?.flights ?? [])],
          legs: found.legs,
        },
        hollow: got.hollow,
        log: got.log && { read: got.log, known: logged?.known ?? 0 },
        own: got.own && { ...notThere(got.own.trips, trips), faults: got.own.faults },
      },
    });
  };

  /** Other trips in the place of one or two of them. They are wanted if one of those was. */
  const replace = (
    old: readonly FoundTrip[],
    made: readonly FoundTrip[],
    trips: readonly FoundTrip[],
  ) => {
    if (stage.is !== "found") return;
    const { result } = stage;
    if (old.every((one) => without.has(one))) setWithout(new Set([...without, ...made]));
    setStage({ ...stage, result: { ...result, found: { ...result.found, trips } } });
  };
  const split = (trip: FoundTrip, places: readonly number[]) => {
    if (stage.is !== "found") return;
    const { trips, made } = withSplit(stage.result.found.trips, trip, places);
    replace([trip], made, trips);
  };
  const join = (trip: FoundTrip) => {
    if (stage.is !== "found") return;
    const { trips } = stage.result.found;
    const done = withJoin(trips, trip);
    if (done) replace([trip, trips[trips.indexOf(trip) + 1]], [done.made], done.trips);
  };

  const keep = ({ seen, found, own }: Result, homes: readonly ShownHome[] | null) => {
    if (homes !== null) store.setHomes(bare(homes));
    if (seen.size > 0) store.addSeen(seen);
    store.addFound(
      found.trips.filter((t) => !without.has(t)),
      [...found.flights, ...found.legs].filter((f) => !without.has(f)),
    );
    if (own !== null) store.addFromFile(own.fresh.filter((t) => !without.has(t)));
    onClose();
  };
  const tick: Put = (some, on) => {
    const next = new Set(without);
    for (const one of some) {
      if (on) next.delete(one);
      else next.add(one);
    }
    setWithout(next);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Bring in trips")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          {stage.is === "found" && stage.homes !== null && (
            <Button
              variant="tertiary"
              onClick={() => setStage({ is: "homes", read: stage.read, homes: stage.homes ?? [] })}
            >
              {say("Change the homes")}
            </Button>
          )}
          {stage.is === "homes" ? (
            <Button variant="primary" onClick={() => show(stage.read, stage.homes)}>
              {say("Show the trips")}
            </Button>
          ) : stage.is === "found" ? (
            <Button
              variant="primary"
              disabled={isEmpty(stage.result)}
              onClick={() => keep(stage.result, stage.homes)}
            >
              {say("Keep them")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={stage.is === "reading"}
              onClick={() => input.current?.click()}
            >
              {stage.is === "reading" ? say("Reading…") : say("Choose the files")}
            </Button>
          )}
        </>
      }
    >
      <input
        ref={input}
        type="file"
        multiple
        accept=".zip,.json,.tgz,.csv"
        aria-label={say("Files to bring in")}
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file can be chosen again after this.
          event.target.value = "";
          if (files.length > 0) void read(files);
        }}
      />
      <div className="mt-4 space-y-4 text-sm leading-relaxed text-ink2">
        {stage.is === "choosing" && (
          <>
            {stage.problem !== null && (
              <Callout tone="warning" size="md">
                {stage.problem}
              </Callout>
            )}
            <FromPm
              onLook={() => {
                store.askForTickets();
                onClose();
              }}
            />
            <FromList onList={onList} />
            <FromFile />
            <Exactness exact={exact} onChange={setExact} />
          </>
        )}
        {stage.is === "reading" && (
          <p role="status">
            {stage.all === 0
              ? say("Opening the files…")
              : say("Read {done} of {all}. The pictures themselves aren't opened.", {
                  done: formatNumber(stage.done),
                  all: formatNumber(stage.all),
                })}
          </p>
        )}
        {stage.is === "homes" && (
          <HomesStep homes={stage.homes} onChange={(homes) => setStage({ ...stage, homes })} />
        )}
        {stage.is === "found" && (
          <Findings
            result={stage.result}
            without={without}
            onTick={tick}
            onSplit={split}
            onJoin={join}
          />
        )}
      </div>
    </Dialog>
  );
}

function FromPm({ onLook }: { onLook: () => void }) {
  return (
    <section data-help="travel-tickets" className="space-y-2">
      <h3 className="font-semibold text-ink">{say("From your calendar and your mail")}</h3>
      <p>
        {say(
          "PM looks for flights, trains and hotels, for trips to come and past ones. You tick the ones Travel gets.",
        )}
      </p>
      <Button onClick={onLook}>{say("Look there")}</Button>
    </section>
  );
}

function FromList({ onList }: { onList: () => void }) {
  return (
    <section data-help="travel-list" className="space-y-2 border-t border-rule pt-4">
      <h3 className="font-semibold text-ink">{say("From a list of your own")}</h3>
      <p>
        {say(
          "Notes, a table or a Notion export. A model makes trips of it, on this computer unless you say otherwise.",
        )}
      </p>
      <Button onClick={onList}>{say("Bring in a list")}</Button>
    </section>
  );
}

function FromFile() {
  const strong = { b: (c: ReactNode) => <strong className="font-semibold text-ink">{c}</strong> };
  return (
    <>
      <div className="space-y-2 border-t border-rule pt-4">
        <h3 className="font-semibold text-ink">{say("From a file")}</h3>
        <p>
          {say(
            "An export of Google Photos, Timeline or Snapchat, a flight log of OpenFlights or myFlightradar24, or Travel's own file. They are read on this computer, and nothing is sent anywhere.",
          )}
        </p>
        <Collapsible title={say("How to get these files")} defaultOpen={false}>
          <ul className="list-disc space-y-2 pl-5 pt-2">
            <li>
              {sayWith(
                "<b>Google Photos:</b> at takeout.google.com, choose only Google Photos, and .zip as the file type. Choose all the zip files here together. They can stay zipped.",
                strong,
              )}
            </li>
            <li>
              {sayWith(
                "<b>Timeline:</b> on an Android phone, open Settings, Location, Location services, Timeline, and choose Export Timeline data. On an iPhone it is in the Google Maps app, in the settings for personal content. Copy that file to this computer.",
                strong,
              )}
            </li>
            <li>
              {sayWith(
                "<b>Snapchat:</b> at accounts.snapchat.com, open My Data, switch on Export JSON Files, and choose the locations and the memories. Travel reads only when and where, never a chat or a picture.",
                strong,
              )}
            </li>
            <li data-help="travel-flight-logs">
              {sayWith(
                "<b>OpenFlights or myFlightradar24:</b> both give you your flights as a .csv file. In OpenFlights it is Backup to CSV, in the settings. In myFlightradar24 it is under Export, in the settings.",
                strong,
              )}
            </li>
            <li data-help="travel-file">
              {sayWith(
                "<b>Travel's own file:</b> what Save all trips to a file made, or a list of your own written the same way.",
                strong,
              )}
            </li>
          </ul>
        </Collapsible>
      </div>
      <Callout tone="warning" size="md">
        {say(
          "Google Takeout on the web has no Timeline data, though you can choose it there: the file is empty. Only your phone can export it.",
        )}
      </Callout>
    </>
  );
}

function Exactness({ exact, onChange }: { exact: boolean; onChange: (exact: boolean) => void }) {
  const name = useId();
  const options: [boolean, string, string][] = [
    [false, say("Only the town"), say("Lisbon, on 3 March.")],
    [
      true,
      say("The exact spot"),
      say("The place on the map as well, which can be your home, a doctor or a friend's address."),
    ],
  ];
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-xs font-medium text-ink2">
        {say("What to remember of each day")}
      </legend>
      {options.map(([value, label, about]) => (
        <Choice
          key={label}
          kind="radio"
          name={name}
          checked={exact === value}
          onChange={() => onChange(value)}
          title={label}
          about={about}
        />
      ))}
    </fieldset>
  );
}

function Findings({
  result: { photos, seen, found, log, own, hollow },
  without,
  onTick,
  onSplit,
  onJoin,
}: {
  result: Result;
  without: ReadonlySet<One>;
  onTick: Put;
  onSplit: (trip: FoundTrip, places: readonly number[]) => void;
  onJoin: (trip: FoundTrip) => void;
}) {
  const nothing = found.trips.length + found.flights.length + found.legs.length === 0;
  const towns = new Set([...seen.values()].flat().map((s) => `${s.country}:${s.town}`));
  if (
    log === null &&
    own === null &&
    seen.size === 0 &&
    found.flights.length + found.legs.length === 0
  ) {
    return (
      <>
        {hollow && <Hollow />}
        <p role="status">
          {say("None of the {photos} says where it was taken.", {
            photos: countText(photos, "photo"),
          })}
        </p>
      </>
    );
  }
  // A log alone has no days, only flights.
  const fromGoogle = photos > 0 || seen.size > 0;
  return (
    <>
      {hollow && <Hollow />}
      {log !== null && (
        <div role="status" className="space-y-1">
          <LogFindings {...log} />
        </div>
      )}
      {own !== null && (
        <>
          <OwnFindings {...own} />
          <Ticks
            title={say("Trips in Travel's file")}
            of={own.fresh}
            without={without}
            onTick={onTick}
          >
            {(trip) => [tripName({ ...trip, id: "", cover: "" }), aboutOwn(trip)]}
          </Ticks>
        </>
      )}
      {fromGoogle && (
        <p role="status">
          {photos > 0
            ? nothing
              ? say(
                  "Found {size} in {size2}, from {photos}. There is no trip in them that isn't in Travel already.",
                  {
                    size: countText(seen.size, "day"),
                    size2: countText(towns.size, "town"),
                    photos: countText(photos, "photo"),
                  },
                )
              : say("Found {size} in {size2}, from {photos}. Untick what isn't right.", {
                  size: countText(seen.size, "day"),
                  size2: countText(towns.size, "town"),
                  photos: countText(photos, "photo"),
                })
            : nothing
              ? say(
                  "Found {size} in {size2}. There is no trip in them that isn't in Travel already.",
                  { size: countText(seen.size, "day"), size2: countText(towns.size, "town") },
                )
              : say("Found {size} in {size2}. Untick what isn't right.", {
                  size: countText(seen.size, "day"),
                  size2: countText(towns.size, "town"),
                })}
        </p>
      )}
      <FoundTrips
        trips={found.trips}
        isOn={(trip) => !without.has(trip)}
        {...{ onTick, onSplit, onJoin }}
      />
      <Ticks title={say("More flights")} of={found.flights} without={without} onTick={onTick}>
        {(flight) => aboutJourney(flight)}
      </Ticks>
      {found.legs.length > 0 && (
        <Collapsible
          title={say("Long journeys by train, coach, car or ferry ({n})", {
            n: formatNumber(found.legs.length),
          })}
          defaultOpen={false}
        >
          <div className="pt-2">
            <Ticks
              title={say("In none of the trips")}
              of={found.legs}
              without={without}
              onTick={onTick}
            >
              {(leg) => aboutJourney(leg)}
            </Ticks>
          </div>
        </Collapsible>
      )}
    </>
  );
}

const aboutJourney = (journey: JourneyDraft): [string, string] => [
  journeyName(journey),
  say("{day} · {from} to {to}", {
    day: dayText(journey.day),
    from: endText(journey.from),
    to: endText(journey.to),
  }),
];

const Hollow = () => (
  <Callout tone="warning" size="md">
    {HOLLOW}
  </Callout>
);

function LogFindings({ read, known }: { read: FlightLog; known: number }) {
  const { flights, undated, unplaced, unknown } = read;
  const all = countText(flights.length, "flight");
  return (
    <>
      <p>
        {flights.length === 0
          ? say("The flight log has no flight that Travel can read.")
          : known === flights.length
            ? say("Travel has every flight in the flight log already.")
            : known > 0
              ? say(
                  "Found {flights} in the flight log. Travel has {known} of them already. Untick what isn't right.",
                  { flights: all, known: formatNumber(known) },
                )
              : say("Found {flights} in the flight log. Untick what isn't right.", {
                  flights: all,
                })}
      </p>
      {undated > 0 && (
        <p>
          {sayCount(
            undated,
            "{n} line without a whole date was left out.",
            "{n} lines without a whole date were left out.",
            { n: formatNumber(undated) },
          )}
        </p>
      )}
      {unplaced > 0 && (
        <p>
          {sayCount(
            unplaced,
            "{n} line has an airport Travel doesn't know, so it was left out: {airports}.",
            "{n} lines have an airport Travel doesn't know, so they were left out: {airports}.",
            {
              n: formatNumber(unplaced),
              airports: sayCommas([...unknown].slice(0, UNKNOWN_SHOWN)),
            },
          )}
        </p>
      )}
    </>
  );
}

/** "May 2009 · 2 places · 1 journey · 4 costs". */
export const aboutOwn = (trip: TripInFile): string =>
  [
    whenText(trip),
    ...(
      [
        [trip.stays.length, "place"],
        [trip.journeys.length, "journey"],
        [trip.costs.length, "cost"],
        [trip.papers.length, "document"],
      ] as const
    ).flatMap(([n, of]) => (n === 0 ? [] : [countText(n, of)])),
  ].join(" · ");

/** So many of the trips that couldn't be read say why. */
const FAULTS_SHOWN = 50;

function OwnFindings({
  fresh,
  there,
  faults,
}: {
  fresh: readonly TripInFile[];
  there: number;
  faults: readonly Fault[];
}) {
  return (
    <>
      <p role="status">
        {fresh.length === 0
          ? there === 0
            ? say("There is no trip in Travel's file that can be brought in.")
            : say("Travel has every trip in its file already.")
          : there === 0
            ? say("Found {trips} in Travel's file. Untick what you don't want.", {
                trips: countText(fresh.length, "trip"),
              })
            : say(
                "Found {trips} in Travel's file that you don't have yet, and {there} that you do. Untick what you don't want.",
                { trips: countText(fresh.length, "trip"), there: formatNumber(there) },
              )}
      </p>
      {faults.length > 0 && (
        <Callout tone="warning" size="md">
          <p>
            {sayCount(
              faults.length,
              "{n} trip is left out, because something in it can't be read. Put it right in the file and bring that in again: what is here by then is skipped.",
              "{n} trips are left out, because something in them can't be read. Put it right in the file and bring that in again: what is here by then is skipped.",
              { n: formatNumber(faults.length) },
            )}
          </p>
          <ul className="pm-scrollbars mt-2 max-h-48 space-y-1 overflow-y-auto">
            {faults.slice(0, FAULTS_SHOWN).map(({ number, name, why }) => (
              <li key={number} className="break-words">
                {name === ""
                  ? say("Trip {number}: {why}", { number, why: why.join(" ") })
                  : say("Trip {number}, {name}: {why}", { number, name, why: why.join(" ") })}
              </li>
            ))}
          </ul>
        </Callout>
      )}
    </>
  );
}

function Ticks<T extends One>({
  title,
  of,
  without,
  onTick,
  children,
}: {
  title: string;
  of: readonly T[];
  without: ReadonlySet<One>;
  onTick: Put;
  /** Its name, and what it is. */
  children: (one: T) => [string, string];
}) {
  const { tick } = useTickRun(of, onTick);
  if (of.length === 0) return null;
  return (
    <fieldset>
      <legend className="mb-1 text-xs font-medium text-ink2">{title}</legend>
      <RunHint of={of.length} />
      <div className="pm-scrollbars max-h-64 space-y-2 overflow-y-auto">
        {of.map((one, n) => {
          const [title, about] = children(one);
          return (
            <Choice
              key={n}
              kind="checkbox"
              checked={!without.has(one)}
              onChange={(event) => tick(event, one, event.target.checked)}
              title={title}
              about={about}
            />
          );
        })}
      </div>
    </fieldset>
  );
}
