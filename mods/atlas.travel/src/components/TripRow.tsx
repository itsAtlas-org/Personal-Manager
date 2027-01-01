// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One trip in a list: what it is called, when, and all that is in it.

import { useState } from "react";
import { Button } from "../../../../src/kit";
import { formatHM, formatNumber } from "../../../../src/kit/lib/format";
import { journeyName } from "../trips/calendar";
import { kindText } from "../trips/kinds";
import { isOver, parts, towns, tripName } from "../trips/trip";
import type { Cost, Day, Journey, Paper, Rates, Stay, TravelStore, Trip } from "../trips/types";
import { TripCosts } from "./Costs";
import { Line } from "./Line";
import { awayText, dayText, daysText, endText, placeText, whenText } from "./words";
import { say, sayCount } from "../../../../src/kit/lib/words";

/** What a press on the trip opens. */
export type Opened =
  | { form: "trip"; trip: Trip }
  | { form: "journey"; trip: Trip; journey: Journey | null }
  | { form: "stay"; trip: Trip; stay: Stay | null }
  | { form: "cost"; trip: Trip; cost: Cost | null }
  | { form: "rates" };

const joined = (parts: readonly string[]): string => parts.filter((p) => p !== "").join(" · ");

export function TripRow({
  trip,
  today,
  rates,
  store,
  onOpen,
}: {
  trip: Trip;
  today: Day;
  rates: Rates | null;
  store: TravelStore;
  onOpen: (opened: Opened) => void;
}) {
  const name = tripName(trip);
  const places = towns(trip).map(placeText).join("; ");
  const about = joined([
    trip.kind === "" ? "" : kindText(trip.kind),
    trip.people === null
      ? ""
      : sayCount(trip.people, "{n} person", "{n} people", { n: formatNumber(trip.people) }),
  ]);
  const away = isOver(trip, today) ? "" : awayText(trip, today);
  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-xs text-ink3">
          <h3 className="break-words font-head text-base font-semibold text-ink">{name}</h3>
          <p className="font-num">{whenText(trip)}</p>
          {about !== "" && <p className="break-words">{about}</p>}
          {places !== "" && <p className="break-words">{places}</p>}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-2 sm:shrink-0 sm:flex-col sm:items-end">
          {away !== "" && <p className="font-num text-sm text-ink2">{away}</p>}
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              aria-label={say("Add a journey to {name}", { name })}
              onClick={() => onOpen({ form: "journey", trip, journey: null })}
            >
              {say("Add a journey")}
            </Button>
            <Button
              size="sm"
              aria-label={say("Add a place to {name}", { name })}
              onClick={() => onOpen({ form: "stay", trip, stay: null })}
            >
              {say("Add a place")}
            </Button>
            <Button
              size="sm"
              data-help="travel-costs"
              aria-label={say("Add a cost to {name}", { name })}
              onClick={() => onOpen({ form: "cost", trip, cost: null })}
            >
              {say("Add a cost")}
            </Button>
            <Button
              size="sm"
              data-help="travel-documents"
              aria-label={say("Add a document to {name}", { name })}
              onClick={() => store.askForPapers(trip.id)}
            >
              {say("Add a document")}
            </Button>
            <Button
              size="sm"
              variant="tertiary"
              aria-label={say("Edit the trip {name}", { name })}
              onClick={() => onOpen({ form: "trip", trip })}
            >
              {say("Edit")}
            </Button>
          </div>
        </div>
      </div>
      {(trip.details.length > 0 || trip.note !== "") && (
        <div className="space-y-1 text-xs text-ink3">
          {trip.details.length > 0 && (
            <dl className="flex flex-wrap gap-x-4">
              {trip.details.map((detail, n) => (
                <div key={n} className="flex min-w-0 gap-1">
                  <dt>{detail.name === "" ? "" : say("{name}:", { name: detail.name })}</dt>
                  <dd className="min-w-0 break-words text-ink2">{detail.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {trip.note !== "" && <Note text={trip.note} />}
        </div>
      )}
      {trip.journeys.length + trip.stays.length > 0 && (
        <ul aria-label={say("In {name}", { name })} className="space-y-2">
          {parts(trip).map((part) => {
            if (part.kind === "stay") {
              const { stay } = part;
              return (
                <Line
                  key={stay.id}
                  title={
                    stay.where === ""
                      ? stay.town
                      : say("{name}, {text}", { name: stay.where, text: stay.town })
                  }
                  about={stay.from === "" ? "" : daysText(stay)}
                  reference={stay.reference}
                  onEdit={() => onOpen({ form: "stay", trip, stay })}
                />
              );
            }
            const { journey } = part;
            return (
              <Line
                key={journey.id}
                title={journeyName(journey)}
                about={joined([
                  journey.day === "" ? "" : dayText(journey.day),
                  journey.time === "" ? "" : formatHM(journey.time),
                  journey.number,
                  say("{from} to {to}", { from: endText(journey.from), to: endText(journey.to) }),
                ])}
                reference={journey.reference}
                onEdit={() => onOpen({ form: "journey", trip, journey })}
              />
            );
          })}
        </ul>
      )}
      <TripCosts
        name={name}
        costs={trip.costs}
        rates={rates}
        onEdit={(cost) => onOpen({ form: "cost", trip, cost })}
        onRates={() => onOpen({ form: "rates" })}
      />
      {trip.papers.length > 0 && (
        <ul aria-label={say("Documents of {name}", { name })} className="space-y-1">
          {trip.papers.map((paper) => (
            <PaperLine
              key={paper.key}
              paper={paper}
              onOpen={() => store.openPaper(paper.key)}
              onRemove={() => store.removePaper(trip.id, paper.key)}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** From this length on, or with more lines than these, a note shows its beginning until the person asks for the rest. */
const NOTE_SHOWN = 240;
const LINES_SHOWN = 3;

function Note({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const isLong = text.length > NOTE_SHOWN || text.split("\n").length > LINES_SHOWN;
  return (
    <div className="max-w-prose">
      <p className={`whitespace-pre-line break-words ${isLong && !all ? "line-clamp-3" : ""}`}>
        {text}
      </p>
      {isLong && (
        <Button size="sm" variant="tertiary" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? say("Show less") : say("Show the whole note")}
        </Button>
      )}
    </div>
  );
}

function PaperLine({
  paper: { title },
  onOpen,
  onRemove,
}: {
  paper: Paper;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="flex items-center justify-between gap-4 border-l-2 border-rule pl-3">
      <button
        type="button"
        aria-label={say("Open {title}", { title })}
        className="min-w-0 break-words text-left text-sm text-ink2 underline decoration-rule underline-offset-4 hover:text-ink hover:decoration-current"
        onClick={onOpen}
      >
        {title}
      </button>
      <Button
        size="sm"
        variant="tertiary"
        className="shrink-0"
        aria-label={say("Remove {title} from the trip", { title })}
        onClick={onRemove}
      >
        {say("Remove")}
      </Button>
    </li>
  );
}
