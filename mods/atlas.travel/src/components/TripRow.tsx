// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One trip in a list: what it is called, when, and all that is in it.

import { Button } from "../../../../src/kit";
import { formatHM } from "../../../../src/kit/lib/format";
import { journeyName } from "../trips/calendar";
import { parts, towns, tripName } from "../trips/trip";
import type { Day, Journey, Paper, Stay, TravelStore, Trip } from "../trips/types";
import { awayText, dayText, daysText, endText, placeText } from "./words";
import { say, sayWith } from "../../../../src/kit/lib/words";

/** What a press on the trip opens. */
export type Opened =
  | { form: "trip"; trip: Trip }
  | { form: "journey"; trip: Trip; journey: Journey | null }
  | { form: "stay"; trip: Trip; stay: Stay | null };

const joined = (parts: readonly string[]): string => parts.filter((p) => p !== "").join(" · ");

export function TripRow({
  trip,
  today,
  store,
  onOpen,
}: {
  trip: Trip;
  today: Day;
  store: TravelStore;
  onOpen: (opened: Opened) => void;
}) {
  const name = tripName(trip);
  const places = towns(trip).map(placeText).join("; ");
  const ahead = trip.to >= today;
  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-56 space-y-0.5 text-xs text-ink3">
          <h3 className="break-words font-head text-base font-semibold text-ink">{name}</h3>
          <p className="font-num">{daysText(trip)}</p>
          {places !== "" && <p className="break-words">{places}</p>}
          {trip.note !== "" && <p className="break-words">{trip.note}</p>}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-2 sm:shrink-0 sm:flex-col sm:items-end">
          {ahead && <p className="font-num text-sm text-ink2">{awayText(trip.from, today)}</p>}
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              aria-label={say("Add a flight or journey to {name}", { name })}
              onClick={() => onOpen({ form: "journey", trip, journey: null })}
            >
              {say("Add a flight")}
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
                  about={daysText(stay)}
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
                  dayText(journey.day),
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

function Line({
  title,
  about,
  reference,
  onEdit,
}: {
  title: string;
  about: string;
  reference: string;
  onEdit: () => void;
}) {
  return (
    <li className="flex items-start justify-between gap-4 border-l-2 border-rule pl-3">
      <div className="min-w-0 text-xs text-ink3">
        <p className="break-words text-sm text-ink2">{title}</p>
        <p className="break-words font-num">{about}</p>
        {reference !== "" && (
          <p className="break-words">
            {sayWith("Booking reference <span>{reference}</span>", {
              span: (c) => <span className="select-all font-num text-ink2">{c}</span>,
              reference,
            })}
          </p>
        )}
      </div>
      <Button
        size="sm"
        variant="tertiary"
        className="shrink-0"
        aria-label={say("Edit {title}", { title })}
        onClick={onEdit}
      >
        {say("Edit")}
      </Button>
    </li>
  );
}
