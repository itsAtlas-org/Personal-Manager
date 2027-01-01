// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The flights, trains and stays the person picked in PM's list, as Travel understood them. They look through
// them, put right what isn't, and say where one goes that the ticket didn't. Nothing is kept before that.

import { useState, type ReactNode } from "react";
import { Button, Callout, Dialog } from "../../../../src/kit";
import { formatHM, formatNumber } from "../../../../src/kit/lib/format";
import { useTickRun } from "../../../../src/kit/lib/useTickRun";
import { typedOf } from "./PlaceField";
import { journeyName } from "../trips/calendar";
import { guess, isKnown, lacksAirport, ticketOf, type Found } from "../tickets/guess";
import type { Picked } from "../tickets/picked";
import type { Ticket, Trip } from "../trips/types";
import { Choice, RunHint } from "./Choice";
import { JourneyForm, StayForm } from "./forms";
import { dayText, daysText, endText, placeText } from "./words";
import { say, sayCount } from "../../../../src/kit/lib/words";

interface Item {
  id: number;
  found: Found;
  wanted: boolean;
}

/** Its name, and what is known of it. */
function wordsOf(ticket: Ticket): [string, string] {
  if ("stay" in ticket) {
    const { stay } = ticket;
    const place = placeText(stay);
    return [
      stay.where === "" ? place : stay.where,
      [daysText(stay), ...(stay.where === "" ? [] : [place])].join(" · "),
    ];
  }
  const { journey } = ticket;
  const { day, time, from, to, number } = journey;
  return [
    journeyName(journey),
    [
      time === ""
        ? dayText(day)
        : say("{day} at {time}", { day: dayText(day), time: formatHM(time) }),
      say("{from} to {to}", { from: endText(from), to: endText(to) }),
      number,
      lacksAirport(journey) ? say("Edit it to say which airport") : "",
    ]
      .filter((part) => part !== "")
      .join(" · "),
  ];
}

/** What the person has to say about one that has a place missing. */
function missingIn(found: Found): string {
  if (found.is === "stay")
    return say("{found} · Which town was it in?", { found: daysText(found) });
  const { day, from, to } = found;
  const [start, end] = [from.end === null, to.end === null];
  const asked =
    start && end ? say("From where to where?") : start ? say("From where?") : say("Where to?");
  return `${dayText(day)} · ${asked}`;
}

/** The same one, with what the form says. */
const corrected = (found: Found, ticket: Ticket): Found => {
  if ("stay" in ticket) {
    const { town, country, ...rest } = ticket.stay;
    const place = typedOf({ airport: null, town, country });
    return { ...rest, is: "stay", said: found.said, place };
  }
  const { from, to, ...rest } = ticket.journey;
  return { ...rest, is: "journey", said: found.said, from: typedOf(from), to: typedOf(to) };
};

export function TicketsDialog({
  picked,
  trips,
  onDone,
}: {
  picked: readonly Picked[];
  trips: readonly Trip[];
  /** What is to be kept, which is nothing when they leave. */
  onDone: (tickets: readonly Ticket[]) => void;
}) {
  const [all, setAll] = useState<readonly Item[]>(() =>
    guess(picked, trips).map((found, id) => ({ id, found, wanted: true })),
  );
  const [editing, setEditing] = useState<Item | null>(null);

  /** With what each comes to, which is null while a place is missing. */
  const read = all.map((item) => ({ ...item, ticket: ticketOf(item.found) }));
  const fresh = read.filter(({ found }) => !isKnown(found, trips));
  const ready = fresh.flatMap(({ ticket, ...item }) =>
    ticket === null ? [] : { ...item, ticket },
  );
  const missing = fresh.filter(({ ticket }) => ticket === null);
  const wanted = ready.filter((item) => item.wanted).map((item) => item.ticket);

  const change = (id: number, make: (item: Item) => Item) =>
    setAll((items) => items.map((item) => (item.id === id ? make(item) : item)));

  const { tick } = useTickRun(
    ready.map((item) => item.id),
    (ids, on) =>
      setAll((items) =>
        items.map((item) => (ids.includes(item.id) ? { ...item, wanted: on } : item)),
      ),
  );

  if (editing !== null) {
    const { id, found } = editing;
    const close = () => setEditing(null);
    const save = (said: Ticket) => {
      change(id, (item) => ({ ...item, found: corrected(found, said), wanted: true }));
      close();
    };
    if (found.is === "stay") {
      return (
        <StayForm
          stay={null}
          found={found}
          trip={found}
          onClose={close}
          onSave={(stay) => save({ stay })}
        />
      );
    }
    return (
      <JourneyForm
        journey={null}
        found={found}
        start={found.day}
        onClose={close}
        onSave={(journey) => save({ journey })}
      />
    );
  }

  const here = all.length - fresh.length;
  return (
    <Dialog
      open
      onClose={() => onDone([])}
      title={say("Bring in tickets")}
      footer={
        <>
          <Button variant="tertiary" onClick={() => onDone([])}>
            {fresh.length === 0 ? say("Close") : say("Cancel")}
          </Button>
          {fresh.length > 0 && (
            <Button variant="primary" disabled={wanted.length === 0} onClick={() => onDone(wanted)}>
              {wanted.length === 0
                ? say("Keep them")
                : say("Keep {n}", { n: formatNumber(wanted.length) })}
            </Button>
          )}
        </>
      }
    >
      <div className="mt-4 space-y-4 text-sm leading-relaxed text-ink2">
        <p role="status">
          {here > 0
            ? fresh.length === 0
              ? say("All of them are in Travel already.")
              : `${sayCount(here, "{here} of the {n2} is in Travel already.", "{here} of the {n2} are in Travel already.", { here: formatNumber(here), n2: formatNumber(all.length) })} `
            : ""}
          {fresh.length > 0
            ? say(
                "This is how Travel understood them. Each goes in the trip it belongs to, or begins one.",
              )
            : ""}
        </p>
        {missing.length > 0 && (
          <Callout tone="info" size="md">
            {sayCount(
              missing.length,
              "One doesn't say where it goes. It is left out unless you fill that in.",
              "{n2} don't say where they go. They are left out unless you fill that in.",
              { n2: formatNumber(missing.length) },
            )}
          </Callout>
        )}
        {missing.length > 0 && (
          <List title={say("Something is missing")}>
            {missing.map((item) => (
              <li key={item.id} className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  <span className="block break-words text-ink">{item.found.said}</span>
                  <span className="block break-words font-num text-xs text-ink3">
                    {missingIn(item.found)}
                  </span>
                </span>
                <Button size="sm" onClick={() => setEditing(item)}>
                  {say("Fill in")}
                </Button>
              </li>
            ))}
          </List>
        )}
        <RunHint of={ready.length} />
        {ready.length > 0 && (
          <List title={say("Untick what you don't want")}>
            {ready.map((item) => {
              const [title, about] = wordsOf(item.ticket);
              return (
                <li key={item.id} className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <Choice
                      kind="checkbox"
                      checked={item.wanted}
                      onChange={(event) => tick(event, item.id, event.target.checked)}
                      title={title}
                      about={about}
                    />
                  </div>
                  <Button
                    size="sm"
                    variant="tertiary"
                    aria-label={say("Edit {title}, {about}", { title, about })}
                    onClick={() => setEditing(item)}
                  >
                    {say("Edit")}
                  </Button>
                </li>
              );
            })}
          </List>
        )}
      </div>
    </Dialog>
  );
}

function List({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="mb-1 text-xs font-medium text-ink2">{title}</h3>
      <ul className="space-y-2">{children}</ul>
    </section>
  );
}
