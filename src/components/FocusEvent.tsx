// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Focus box shows for a line about the calendar (#1447): a new event, or one at another time. A press
// (in the frame of every change, #1713) hands it to the Calendar tab, which makes the change through its own editor and asks what it always asks
// (which of a repeating event, whether to email guests). Nothing here can change a calendar (INVARIANTS.md I-22).

import { useState, type ReactNode } from "react";
import type { EventAt, FocusOrdered } from "../lib/types";
import {
  movedTo,
  movedToThere,
  newAt,
  onThisClock,
  placeOf,
  zoneLost,
  zoneOf,
  type CalendarAsk,
} from "../lib/calendarAsk";
import { DEFAULT_LENGTH_MIN, ghostEvent, type Timing } from "../lib/calendarDrag";
import { whenText } from "./calendar/parts/whenText";
import { dayKey } from "../lib/calendar-layout";
import { ChangeFrame } from "./assistant/ChangeFrame";
import { ConfirmRow } from "./ConfirmRow";
import { Button } from "./ui";
import { say, sayWith } from "../kit/lib/words";

export type AskedOfCalendar = Extract<FocusOrdered, { result: "new_event" | "move_event" }>;

/** Said where the line names a time zone PM doesn't know: the time shown is another one than was meant. */
function ZoneLost({ at }: { at: EventAt }) {
  return at.start !== null && zoneLost(at) ? (
    <span className="block text-xs">
      {say(
        "PM can't tell which time zone you mean, so this time is on this computer's clock. Say it with a city, like Paris time.",
      )}
    </span>
  ) : null;
}

/** A new event as the calendar would write it, to say when it is. */
function newWhen(to: Timing): string {
  return whenText(ghostEvent({ start: "", end: null, all_day: true } as never, to));
}

function OfCalendar({
  title,
  name,
  children,
}: {
  title: string;
  name: string;
  children: ReactNode;
}) {
  return (
    <div className="mt-2">
      <ChangeFrame title={title} name={name}>
        <div className="-mt-2">{children}</div>
      </ChangeFrame>
    </div>
  );
}

export function FocusEvent({
  asked,
  said,
  onGo,
  onNo,
  compact,
  spoken = false,
}: {
  asked: AskedOfCalendar;
  /** The line. */
  said: string;
  onGo: (ask: CalendarAsk) => void;
  onNo: () => void;
  compact: boolean;
  /** PM reads it out itself, in a talk: a screen reader would say it into the microphone. */
  spoken?: boolean;
}) {
  const live = spoken ? "off" : undefined;
  // Where the line fits one event, that one.
  const [picked, setPicked] = useState(0);
  const several = asked.result === "move_event" && asked.events.length > 1;
  const [chosen, setChosen] = useState(false);

  if (asked.result === "new_event") {
    const to = newAt(asked.at, dayKey(new Date()), DEFAULT_LENGTH_MIN);
    const when = newWhen(to);
    const own = newWhen(onThisClock(to, asked.at));
    const zone = zoneOf(asked.at);
    const span = (c: ReactNode) => <span className="font-medium text-ink2">{c}</span>;
    return (
      <OfCalendar title={say("Add to your calendar?")} name={asked.title}>
        <ConfirmRow
          prompt={
            <>
              {zone !== null && own !== when
                ? sayWith(
                    "New event <span>{title}</span>, {when} in {place}. For you that is {own}. You check it in the Calendar before it is saved.",
                    { span, title: asked.title, when, place: placeOf(zone), own },
                  )
                : sayWith(
                    "New event <span>{title}</span>, {when}. You check it in the Calendar before it is saved.",
                    { span, title: asked.title, when },
                  )}
              <ZoneLost at={asked.at} />
            </>
          }
          yes={{ label: say("Open in Calendar") }}
          no={{ label: say("No") }}
          onYes={() => onGo({ kind: "add", title: asked.title, at: asked.at, said })}
          onNo={onNo}
          compact={compact}
        />
      </OfCalendar>
    );
  }

  if (several && !chosen) {
    return (
      <div
        className="mt-2 text-sm text-ink3"
        role="group"
        aria-label={say("Which event do you mean?")}
      >
        <p role="status" aria-live={live} data-aloud="">
          {say("Which event do you mean?")}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {asked.events.map((event, i) => (
            <Button
              key={event.id}
              size="sm"
              data-say="pick"
              className="max-w-full text-left [overflow-wrap:anywhere] whitespace-normal"
              onClick={() => {
                setPicked(i);
                setChosen(true);
              }}
            >
              {event.summary.trim() || say("(no title)")}, {whenText(event)}
            </Button>
          ))}
          <Button variant="tertiary" size="sm" data-say="no" onClick={onNo}>
            {say("None of these")}
          </Button>
        </div>
      </div>
    );
  }

  const event = asked.events[picked];
  const to = movedTo(event, asked.at);
  const there = movedToThere(event, asked.at);
  const place = placeOf(asked.at.zone ?? "");
  const title = (
    <span className="font-medium text-ink2">{event.summary.trim() || say("(no title)")}</span>
  );
  if (!to) {
    return (
      <p role="status" aria-live={live} data-aloud="" className="mt-2 text-sm text-ink3">
        {sayWith("{title} is there already: {event}.", { title, event: whenText(event) })}
      </p>
    );
  }
  return (
    <OfCalendar title={say("Change your calendar?")} name={event.summary}>
      <ConfirmRow
        prompt={
          <>
            {sayWith("Move {title}", { title })}
            <span className="block text-xs">
              {whenText(event)} →{" "}
              <span className="text-ink2">{whenText(ghostEvent(event, to))}</span>
            </span>
            {there && whenText(ghostEvent(event, there)) !== whenText(ghostEvent(event, to)) && (
              <span className="block text-xs">
                {say("In {place} that is {when}.", {
                  place,
                  when: whenText(ghostEvent(event, there)),
                })}
              </span>
            )}
            <ZoneLost at={asked.at} />
          </>
        }
        yes={{ label: say("Move it") }}
        no={{ label: say("No") }}
        onYes={() => onGo({ kind: "move", event, at: asked.at, said })}
        onNo={onNo}
        compact={compact}
      />
    </OfCalendar>
  );
}
