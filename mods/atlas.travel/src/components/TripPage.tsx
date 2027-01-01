// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The page of one trip: its days with the diary, the map, the checklist, what it cost, and everything else it holds.

import { useRef, useState } from "react";
import { Button } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import { isExact, isOver, nights, towns, tripName } from "../trips/trip";
import type { Cost, Day, Journey, Paper, Rates, Stay, TravelStore, Trip } from "../trips/types";
import { Bar } from "./Bar";
import { Cover, shrunk } from "./Cover";
import { TripCosts } from "./Costs";
import { BackIcon } from "./icons";
import { Checklist, Itinerary, nextDay } from "./Itinerary";
import { Section } from "./Section";
import { factsOf, Kind } from "./TripsTab";
import { TripMap } from "./SmallMap";
import { agoText, awayText, placeText, whenText } from "./words";
import { formatNumber } from "../../../../src/kit/lib/format";

/** What a press on the page opens. */
export type Opened =
  | { form: "trip"; trip: Trip }
  | { form: "cut"; trip: Trip }
  | { form: "journey"; trip: Trip; journey: Journey | null }
  | { form: "stay"; trip: Trip; stay: Stay | null }
  | { form: "cost"; trip: Trip; cost: Cost | null }
  | { form: "budget"; trip: Trip }
  | { form: "day"; trip: Trip; day: Day }
  | { form: "rates" };

export function TripPage({
  trip,
  canCut,
  today,
  rates,
  store,
  onOpen,
  back,
  onBack,
}: {
  trip: Trip;
  /** It can be split, or there is another one to join it with. */
  canCut: boolean;
  today: Day;
  rates: Rates | null;
  store: TravelStore;
  onOpen: (opened: Opened) => void;
  /** What the way back leads to. */
  back: string;
  onBack: () => void;
}) {
  const name = tripName(trip);
  const over = isOver(trip, today);
  const when = over ? agoText(trip, today) : awayText(trip, today);
  const places = towns(trip).map(placeText).join("; ");
  // The nights stand beside the days already.
  const facts = factsOf(trip, rates).slice(
    isExact(trip) && nights({ from: trip.from, to: trip.to }) > 0 ? 1 : 0,
  );
  const done = trip.todos.filter((one) => one.done).length;
  return (
    <div className="space-y-6">
      <Button size="sm" variant="tertiary" onClick={onBack}>
        <BackIcon />
        {back}
      </Button>
      <header className="pm-card overflow-hidden rounded-[var(--radius)] border border-border2 bg-panel">
        <Cover trip={trip} store={store} names className="h-48 w-full sm:h-64" />
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 p-4 sm:p-5">
          <div className="min-w-0 flex-1 basis-64 space-y-1 text-sm text-ink3">
            <h2 className="break-words font-head text-2xl font-semibold text-ink">{name}</h2>
            <p className="font-num text-ink2">
              {whenText(trip)}
              {when !== "" && <span className="text-accent-text"> · {when}</span>}
            </p>
            {places !== "" && <p className="break-words">{places}</p>}
            <p className="flex flex-wrap gap-x-4 gap-y-1">
              <Kind of={trip.kind} />
              {facts.map((fact) => (
                <span key={fact} className="font-num">
                  {fact}
                </span>
              ))}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <CoverButtons trip={trip} store={store} />
            {canCut && (
              <Button size="sm" variant="tertiary" onClick={() => onOpen({ form: "cut", trip })}>
                {say("Split or join")}
              </Button>
            )}
            <Button
              size="sm"
              aria-label={say("Edit the trip {name}", { name })}
              onClick={() => onOpen({ form: "trip", trip })}
            >
              {say("Edit")}
            </Button>
          </div>
        </div>
      </header>
      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
        <div className="min-w-0 space-y-8">
          {(trip.note !== "" || trip.details.length > 0) && <About trip={trip} />}
          <Section
            title={say("Day by day")}
            help="travel-diary"
            beside={
              <div className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  onClick={() => onOpen({ form: "day", trip, day: nextDay(trip, today) })}
                >
                  {say("Write about a day")}
                </Button>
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
              </div>
            }
          >
            <Itinerary
              trip={trip}
              onJourney={(journey) => onOpen({ form: "journey", trip, journey })}
              onStay={(stay) => onOpen({ form: "stay", trip, stay })}
              onDay={(day) => onOpen({ form: "day", trip, day })}
            />
          </Section>
        </div>
        <div className="min-w-0 space-y-8">
          {trip.cover !== "" && places !== "" && (
            <TripMap
              trip={trip}
              lines={store.get().lines}
              names
              className="h-52 w-full rounded-[var(--radius)] border border-border2 bg-surface"
            />
          )}
          {/* A past trip without a list has nothing left to pack. */}
          {(!over || trip.todos.length > 0) && (
            <Section
              title={say("Checklist")}
              beside={
                trip.todos.length > 0 && (
                  <p className="font-num text-xs text-ink3">
                    {say("{done} of {all} done", {
                      done: formatNumber(done),
                      all: formatNumber(trip.todos.length),
                    })}
                  </p>
                )
              }
            >
              <div className="space-y-3 pt-3">
                {trip.todos.length > 0 && <Bar share={done / trip.todos.length} />}
                <Checklist
                  name={name}
                  todos={trip.todos}
                  onAdd={(text) => store.addToDo(trip.id, text)}
                  onTick={(id, isDone) => store.tickToDo(trip.id, id, isDone)}
                  onRemove={(id) => store.removeToDo(trip.id, id)}
                />
              </div>
            </Section>
          )}
          <Section
            title={say("Costs")}
            help="travel-costs"
            beside={
              <div className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  aria-label={say("Add a cost to {name}", { name })}
                  onClick={() => onOpen({ form: "cost", trip, cost: null })}
                >
                  {say("Add a cost")}
                </Button>
                <Button
                  size="sm"
                  variant="tertiary"
                  onClick={() => onOpen({ form: "budget", trip })}
                >
                  {trip.budget === null ? say("Set a budget") : say("Change the budget")}
                </Button>
              </div>
            }
          >
            <div className="pt-3">
              {trip.costs.length === 0 && trip.budget === null ? (
                <p className="text-sm text-ink3">{say("Nothing yet.")}</p>
              ) : (
                <TripCosts
                  trip={trip}
                  name={name}
                  rates={rates}
                  onEdit={(cost) => onOpen({ form: "cost", trip, cost })}
                  onRates={() => onOpen({ form: "rates" })}
                />
              )}
            </div>
          </Section>
          <Section
            title={say("Documents")}
            help="travel-documents"
            beside={
              <Button
                size="sm"
                aria-label={say("Add a document to {name}", { name })}
                onClick={() => store.askForPapers(trip.id)}
              >
                {say("Add a document")}
              </Button>
            }
          >
            {trip.papers.length === 0 ? (
              <p className="pt-3 text-sm text-ink3">{say("Nothing yet.")}</p>
            ) : (
              <ul aria-label={say("Documents of {name}", { name })} className="space-y-1 pt-3">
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
          </Section>
        </div>
      </div>
    </div>
  );
}

/** A picture of the person's own at the top, or the map again. */
function CoverButtons({ trip, store }: { trip: Trip; store: TravelStore }) {
  const file = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <input
        ref={file}
        type="file"
        accept="image/*"
        aria-label={say("Picture for the top")}
        className="hidden"
        onChange={(event) => {
          const [chosen] = event.target.files ?? [];
          event.target.value = "";
          if (!chosen) return;
          setFailed(false);
          shrunk(chosen).then(
            (jpeg) => store.setCover(trip.id, jpeg),
            () => setFailed(true),
          );
        }}
      />
      {failed && (
        <p role="status" className="basis-full text-xs text-ink2">
          {say("That picture can't be read. A JPEG or a PNG works.")}
        </p>
      )}
      {trip.cover !== "" && (
        <Button size="sm" variant="tertiary" onClick={() => store.setCover(trip.id, null)}>
          {say("Show the map here")}
        </Button>
      )}
      <Button size="sm" variant="tertiary" onClick={() => file.current?.click()}>
        {trip.cover === "" ? say("Use a picture of yours") : say("Change the picture")}
      </Button>
    </>
  );
}

/** From this length on, or with more lines than these, a note shows its beginning until the person asks for the rest. */
const NOTE_SHOWN = 600;
const LINES_SHOWN = 8;

function About({ trip: { note, details } }: { trip: Trip }) {
  const [all, setAll] = useState(false);
  const isLong = note.length > NOTE_SHOWN || note.split("\n").length > LINES_SHOWN;
  return (
    <div className="space-y-3 text-sm">
      {details.length > 0 && (
        <dl className="flex flex-wrap gap-x-8 gap-y-2">
          {details.map((detail, n) => (
            <div key={n} className="min-w-0">
              <dt className="text-xs text-ink3">{detail.name}</dt>
              <dd className="min-w-0 break-words text-ink2">{detail.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {note !== "" && (
        <div className="max-w-prose">
          <p
            className={`whitespace-pre-line break-words leading-relaxed text-ink2 ${isLong && !all ? "line-clamp-8" : ""}`}
          >
            {note}
          </p>
          {isLong && (
            <Button size="sm" variant="tertiary" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? say("Show less") : say("Show the whole note")}
            </Button>
          )}
        </div>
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
    <li className="flex items-center justify-between gap-4">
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
