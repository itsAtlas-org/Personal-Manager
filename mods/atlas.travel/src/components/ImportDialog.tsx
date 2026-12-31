// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in a Google Photos or Timeline export: how exact, which files, and then what was found, of which
// the person ticks what is right. Nothing is kept before they say so.

import { useEffect, useId, useRef, useState } from "react";
import { Button, Callout, Dialog } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { readExport, type Reading } from "../exports/read";
import { merged, seenFrom, type Seen } from "../exports/seen";
import { suggest, type Suggestions } from "../exports/suggest";
import { ExportError } from "../exports/zip";
import { tripName } from "../trips/trip";
import { journeyName } from "../trips/calendar";
import type { FoundTrip, JourneyDraft, TravelStore } from "../trips/types";
import { Choice } from "./Choice";
import { countText, dayText, daysText, endText } from "./words";
import { say, sayWith } from "../../../../src/kit/lib/words";

const FAILED = say("That file couldn't be read. Choose it again.");

interface Result {
  photos: number;
  /** Only what was in the files. */
  seen: Seen;
  found: Suggestions;
}

type Stage =
  | { is: "choosing"; problem: string | null }
  | { is: "reading"; done: number; all: number }
  | { is: "found"; result: Result };

const named = ({ from, to, stays, journeys }: FoundTrip): string =>
  tripName({
    id: "",
    name: "",
    note: "",
    from,
    to,
    stays: stays.map((s) => ({ id: "", ...s })),
    journeys: journeys.map((j) => ({ id: "", ...j })),
    papers: [],
  });

export function ImportDialog({ store, onClose }: { store: TravelStore; onClose: () => void }) {
  const [exact, setExact] = useState(false);
  const [stage, setStage] = useState<Stage>({ is: "choosing", problem: null });
  /** Which of the trips, and of the flights, aren't wanted. */
  const [without, setWithout] = useState<ReadonlySet<FoundTrip | JourneyDraft>>(new Set());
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
      const { trips, seen: kept, home, homeGuessed } = store.get();
      const seen = seenFrom(got.moments, exact);
      // With the days from before, so that home is known from all of them.
      const found = suggest(merged(kept, seen), got.flights, trips, homeGuessed ? null : home);
      const fresh = found.trips.filter((t) =>
        [...seen.keys()].some((d) => d >= t.from && d <= t.to),
      );
      setWithout(new Set());
      setStage({
        is: "found",
        result: { photos: got.photos, seen, found: { ...found, trips: fresh } },
      });
    } catch (error) {
      if (stopped.current) return;
      setStage({
        is: "choosing",
        problem: error instanceof ExportError ? error.message : FAILED,
      });
    }
  };

  const keep = ({ seen, found }: Result) => {
    store.addSeen(seen);
    store.addFound(
      found.trips.filter((t) => !without.has(t)),
      found.flights.filter((f) => !without.has(f)),
    );
    onClose();
  };
  const tick = (one: FoundTrip | JourneyDraft) => {
    const next = new Set(without);
    if (!next.delete(one)) next.add(one);
    setWithout(next);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Bring in your places from Google")}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          {stage.is === "found" ? (
            <Button
              variant="primary"
              disabled={stage.result.seen.size === 0 && stage.result.found.flights.length === 0}
              onClick={() => keep(stage.result)}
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
        accept=".zip,.json,.tgz"
        aria-label={say("Files from Google")}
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
            <HowTo />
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
        {stage.is === "found" && <Findings result={stage.result} without={without} onTick={tick} />}
      </div>
    </Dialog>
  );
}

function HowTo() {
  return (
    <>
      <p>
        {say(
          "Travel reads when and where your photos were taken, and finds your trips in it. The files are read on this computer, and nothing is sent anywhere.",
        )}
      </p>
      <ul className="list-disc space-y-2 pl-5">
        <li>
          {sayWith(
            "<b>Google Photos:</b> at takeout.google.com, choose only Google Photos, and .zip as the file type. Choose all the zip files here together. They can stay zipped.",
            { b: (c) => <strong className="font-semibold text-ink">{c}</strong> },
          )}
        </li>
        <li>
          {sayWith(
            "<b>Timeline:</b> on an Android phone, open Settings, Location, Location services, Timeline, and choose Export Timeline data. Copy that file to this computer.",
            { b: (c) => <strong className="font-semibold text-ink">{c}</strong> },
          )}
        </li>
      </ul>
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
      <legend className="mb-1 text-xs font-medium text-ink2">{say("What to remember")}</legend>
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
  result: { photos, seen, found },
  without,
  onTick,
}: {
  result: Result;
  without: ReadonlySet<FoundTrip | JourneyDraft>;
  onTick: (one: FoundTrip | JourneyDraft) => void;
}) {
  const towns = new Set([...seen.values()].flat().map((s) => `${s.country}:${s.town}`));
  if (seen.size === 0 && found.flights.length === 0) {
    return (
      <p role="status">
        {say("None of the {photos} says where it was taken.", {
          photos: countText(photos, "photo"),
        })}
      </p>
    );
  }
  return (
    <>
      <p role="status">
        {photos > 0
          ? found.trips.length + found.flights.length === 0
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
          : found.trips.length + found.flights.length === 0
            ? say(
                "Found {size} in {size2}. There is no trip in them that isn't in Travel already.",
                { size: countText(seen.size, "day"), size2: countText(towns.size, "town") },
              )
            : say("Found {size} in {size2}. Untick what isn't right.", {
                size: countText(seen.size, "day"),
                size2: countText(towns.size, "town"),
              })}
      </p>
      <Ticks title={say("Trips")} of={found.trips} without={without} onTick={onTick}>
        {(trip) => [
          named(trip),
          [
            daysText(trip),
            trip.journeys.length > 0 ? countText(trip.journeys.length, "flight") : "",
          ]
            .filter((part) => part !== "")
            .join(" · "),
        ]}
      </Ticks>
      <Ticks
        title={say("Flights on their own")}
        of={found.flights}
        without={without}
        onTick={onTick}
      >
        {(flight) => [
          journeyName(flight),
          say("{day} · {from} to {to}", {
            day: dayText(flight.day),
            from: endText(flight.from),
            to: endText(flight.to),
          }),
        ]}
      </Ticks>
    </>
  );
}

function Ticks<T extends FoundTrip | JourneyDraft>({
  title,
  of,
  without,
  onTick,
  children,
}: {
  title: string;
  of: readonly T[];
  without: ReadonlySet<FoundTrip | JourneyDraft>;
  onTick: (one: T) => void;
  /** Its name, and what it is. */
  children: (one: T) => [string, string];
}) {
  if (of.length === 0) return null;
  return (
    <fieldset>
      <legend className="mb-1 text-xs font-medium text-ink2">{title}</legend>
      <div className="pm-scrollbars max-h-64 space-y-2 overflow-y-auto">
        {of.map((one, n) => {
          const [title, about] = children(one);
          return (
            <Choice
              key={n}
              kind="checkbox"
              checked={!without.has(one)}
              onChange={() => onTick(one)}
              title={title}
              about={about}
            />
          );
        })}
      </div>
    </fieldset>
  );
}
