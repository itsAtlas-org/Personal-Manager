// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A model's ideas for the trips there are: names, splits and joins. Each is a line to tick, and none is ticked before.

import { useState } from "react";
import { Button, Callout, Dialog } from "../../../../src/kit";
import { formatNumber } from "../../../../src/kit/lib/format";
import { useTickRun } from "../../../../src/kit/lib/useTickRun";
import { say, sayCount } from "../../../../src/kit/lib/words";
import { follow, ideasFor, type Idea, type Ideas } from "../asking/ideas";
import { tripName } from "../trips/trip";
import type { TravelStore, Trip } from "../trips/types";
import { Choice, RunHint } from "./Choice";
import { AskingLine } from "./ListDialog";
import { OnlineChoice, Refused } from "./OnlineChoice";
import { useAsking } from "./useAsking";
import { countText, whenText } from "./words";

const some = (parts: readonly string[]): string => parts.filter((part) => part !== "").join(" · ");

function wordsOf(idea: Idea): [string, string] {
  const old = tripName(idea.trip);
  switch (idea.is) {
    case "name":
      return [say("Call it “{name}”", { name: idea.name }), some([old, whenText(idea.trip)])];
    case "split":
      return [
        say("Split {name} before {place}", { name: old, place: idea.before.town }),
        some([whenText(idea.trip), idea.why]),
      ];
    case "join":
      return [
        say("Join {name} with {other}", { name: old, other: tripName(idea.next) }),
        some([whenText(idea.trip), whenText(idea.next), idea.why]),
      ];
  }
}

export function IdeasDialog({
  trips,
  store,
  onClose,
}: {
  trips: readonly Trip[];
  store: TravelStore;
  onClose: () => void;
}) {
  const [got, setGot] = useState<Ideas | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<Idea>>(new Set());
  const { online, setOnline, progress, error, run, stop } = useAsking();
  const { tick } = useTickRun(got?.ideas ?? [], (ideas: readonly Idea[], on) => {
    const next = new Set(ticked);
    for (const idea of ideas) {
      if (on) next.add(idea);
      else next.delete(idea);
    }
    setTicked(next);
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={say("Ideas for your trips")}
      footer={
        progress !== null ? (
          <Button onClick={stop}>{say("Stop")}</Button>
        ) : (
          <>
            <Button variant="tertiary" onClick={onClose}>
              {say("Close")}
            </Button>
            {got === null ? (
              <Button
                variant="primary"
                onClick={() => void run((asking) => ideasFor(trips, asking), setGot)}
              >
                {say("Ask the model")}
              </Button>
            ) : (
              got.ideas.length > 0 && (
                <Button
                  variant="primary"
                  disabled={ticked.size === 0}
                  onClick={() => {
                    follow([...ticked], store);
                    onClose();
                  }}
                >
                  {say("Do what is ticked")}
                </Button>
              )
            )}
          </>
        )
      }
    >
      <div data-help="travel-ideas" className="mt-4 space-y-4 text-sm leading-relaxed text-ink2">
        {error !== null && <Refused error={error} online={online} />}
        {progress !== null ? (
          <AskingLine {...progress} />
        ) : got === null ? (
          <>
            <p>
              {say(
                "A model looks at {trips} and suggests a name for each one without, and where one trip may be two, or two may be one. You tick what is right.",
                { trips: countText(trips.length, "trip") },
              )}
            </p>
            <p>
              {say(
                "It gets each trip's name, kind, days, places and journeys. Your notes, diary, costs, hotels and booking references stay out.",
              )}
            </p>
            <OnlineChoice online={online} onChange={setOnline} />
          </>
        ) : (
          <>
            <p role="status">
              {got.ideas.length === 0
                ? say("The model has no idea for the trips it looked at.")
                : say("A model can be wrong. Tick what is right, and nothing else changes.")}
            </p>
            {got.ideas.length > 0 && (
              <fieldset>
                <legend className="mb-1 text-xs font-medium text-ink2">{say("Ideas")}</legend>
                <RunHint of={got.ideas.length} />
                <div className="pm-scrollbars max-h-96 space-y-2 overflow-y-auto">
                  {got.ideas.map((idea, n) => {
                    const [title, about] = wordsOf(idea);
                    return (
                      <Choice
                        key={n}
                        kind="checkbox"
                        checked={ticked.has(idea)}
                        onChange={(event) => tick(event, idea, event.target.checked)}
                        title={title}
                        about={about}
                      />
                    );
                  })}
                </div>
              </fieldset>
            )}
            {got.missed.length > 0 && (
              <Callout tone="warning" size="md">
                <p>
                  {sayCount(
                    got.missed.length,
                    "{n} trip wasn't looked at.",
                    "{n} trips weren't looked at.",
                    { n: formatNumber(got.missed.length) },
                  )}{" "}
                  {got.why}
                </p>
              </Callout>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
