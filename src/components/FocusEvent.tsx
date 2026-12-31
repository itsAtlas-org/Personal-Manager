// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Focus box shows for a line about the calendar (#1447): a new event, or one at another time. A press
// hands it to the Calendar tab, which makes the change through its own editor and asks what it always asks
// (which of a repeating event, whether to email guests). Nothing here can change a calendar (INVARIANTS.md I-22).

import { useState } from "react";
import type { FocusOrdered } from "../lib/types";
import { movedTo, newAt, type CalendarAsk } from "../lib/calendarAsk";
import { DEFAULT_LENGTH_MIN, ghostEvent, type Timing } from "../lib/calendarDrag";
import { whenText } from "./calendar/parts/whenText";
import { dayKey } from "../lib/calendar-layout";
import { ConfirmRow } from "./ConfirmRow";
import { Button } from "./ui";
import { say, sayWith } from "../kit/lib/words";

export type AskedOfCalendar = Extract<FocusOrdered, { result: "new_event" | "move_event" }>;

/** A new event as the calendar would write it, to say when it is. */
function newWhen(to: Timing): string {
  return whenText(ghostEvent({ start: "", end: null, all_day: true } as never, to));
}

export function FocusEvent({
  asked,
  said,
  onGo,
  onNo,
  compact,
}: {
  asked: AskedOfCalendar;
  /** The line. */
  said: string;
  onGo: (ask: CalendarAsk) => void;
  onNo: () => void;
  compact: boolean;
}) {
  // Where the line fits one event, that one.
  const [picked, setPicked] = useState(0);
  const several = asked.result === "move_event" && asked.events.length > 1;
  const [chosen, setChosen] = useState(false);

  if (asked.result === "new_event") {
    const to = newAt(asked.at, dayKey(new Date()), DEFAULT_LENGTH_MIN);
    const when = newWhen(to);
    return (
      <ConfirmRow
        prompt={
          <>
            {sayWith(
              "New event <span>{title}</span>, {when}. You check it in the Calendar before it is saved.",
              {
                span: (c) => <span className="font-medium text-ink2">{c}</span>,
                title: asked.title,
                when,
              },
            )}
          </>
        }
        yes={{ label: say("Open in Calendar") }}
        no={{ label: say("No") }}
        onYes={() => onGo({ kind: "add", title: asked.title, at: asked.at, said })}
        onNo={onNo}
        compact={compact}
      />
    );
  }

  if (several && !chosen) {
    return (
      <div
        className="mt-2 text-sm text-ink3"
        role="group"
        aria-label={say("Which event do you mean?")}
      >
        <p role="status">{say("Which event do you mean?")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {asked.events.map((event, i) => (
            <Button
              key={event.id}
              size="sm"
              className="max-w-full text-left [overflow-wrap:anywhere] whitespace-normal"
              onClick={() => {
                setPicked(i);
                setChosen(true);
              }}
            >
              {event.summary.trim() || say("(no title)")}, {whenText(event)}
            </Button>
          ))}
          <Button variant="tertiary" size="sm" onClick={onNo}>
            {say("None of these")}
          </Button>
        </div>
      </div>
    );
  }

  const event = asked.events[picked];
  const to = movedTo(event, asked.at);
  const title = (
    <span className="font-medium text-ink2">{event.summary.trim() || say("(no title)")}</span>
  );
  if (!to) {
    return (
      <p role="status" className="mt-2 text-sm text-ink3">
        {sayWith("{title} is there already: {event}.", { title, event: whenText(event) })}
      </p>
    );
  }
  return (
    <ConfirmRow
      prompt={
        <>
          {sayWith("Move {title}", { title })}
          <span className="block text-xs">
            {whenText(event)} → <span className="text-ink2">{whenText(ghostEvent(event, to))}</span>
          </span>
        </>
      }
      yes={{ label: say("Move it") }}
      no={{ label: say("No") }}
      onYes={() => onGo({ kind: "move", event, at: asked.at, said })}
      onNo={onNo}
      compact={compact}
    />
  );
}
