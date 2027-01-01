// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The calendar changes made without a connection (#1723): the count in the calendar's header with the list
// behind it, and the same lines in an event's details. A change that only waits can be taken back. One PM
// has to ask about says why, and where the same field was changed in both places it shows both versions to
// choose from; nothing of either side is dropped without that choice.

import { useState } from "react";
import { Button, Popover } from "../../ui";
import { Markdown } from "../../../lib/markdown";
import {
  clashName,
  waitingChoices,
  waitingKind,
  waitingText,
} from "../../../lib/calendarEdit/waiting";
import { reminderText } from "../../../lib/calendarEdit/reminders";
import { sayFor } from "../../../lib/calendarEdit/serviceWords";
import type {
  CalendarEvent,
  Clash,
  ClashField,
  RemindersDraft,
  WaitingAnswer,
  WaitingChange,
} from "../../../lib/types";
import { eventColour } from "../../../theme/eventPalette";
import { say } from "../../../kit/lib/words";
import { Field } from "./PopoverField";
import { showAsLabel, visibilityLabel } from "./showAs";
import { whenText } from "./whenText";

/** Sends an answer; rejects with the words for why it didn't count. */
export type OnAnswer = (change: WaitingChange, answer: WaitingAnswer) => Promise<unknown>;

function Side({ field, value, allDay }: { field: ClashField; value: unknown; allDay: boolean }) {
  const empty = <span className="text-ink3">{say("None")}</span>;
  switch (field) {
    case "time":
      return <>{whenText(value as CalendarEvent)}</>;
    case "show_as":
      return <>{showAsLabel(String(value ?? ""))}</>;
    case "visibility":
      return <>{visibilityLabel(value)}</>;
    case "colour":
      return <>{eventColour(value as string | null)?.name ?? say("The calendar's colour")}</>;
    case "reminders": {
      const set = value as RemindersDraft | null;
      if (!set || set.use_default) return <>{say("The calendar's own")}</>;
      if (set.overrides.length === 0) return empty;
      return <>{set.overrides.map((r) => reminderText(r, allDay)).join(", ")}</>;
    }
    case "description":
      return value ? (
        <div className="max-h-24 overflow-y-auto">
          <Markdown plainLines>{String(value)}</Markdown>
        </div>
      ) : (
        empty
      );
    default:
      return value ? <>{String(value)}</> : empty;
  }
}

/** One field both sides changed: the two versions, one of them chosen. */
function ClashChoice({
  clash,
  allDay,
  theirsName,
  mine,
  onPick,
}: {
  clash: Clash;
  allDay: boolean;
  theirsName: string;
  mine: boolean | undefined;
  onPick: (mine: boolean) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-ink3">{clashName(clash.field)}</legend>
      {[true, false].map((side) => (
        <label key={String(side)} className="mt-0.5 flex items-start gap-1.5">
          <input
            type="radio"
            className="mt-0.5 accent-[var(--accent)]"
            checked={mine === side}
            onChange={() => onPick(side)}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span className="text-ink3">{side ? say("Yours:") : theirsName}</span>{" "}
            <Side field={clash.field} value={side ? clash.mine : clash.theirs} allDay={allDay} />
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Why a change waits or what PM asks about it, and the buttons. Mount it keyed by the change and its
 *  version: an answer is for what was on screen. */
export function WaitingLine({ change, onAnswer }: { change: WaitingChange; onAnswer: OnAnswer }) {
  const [picked, setPicked] = useState<Partial<Record<ClashField, boolean>>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const worded = sayFor(change.calendar_id);

  async function answer(said: WaitingAnswer) {
    if (busy) return;
    setBusy(true);
    setFailed("");
    try {
      await onAnswer(change, said);
    } catch (e) {
      setFailed(worded(String(e)));
    } finally {
      setBusy(false);
    }
  }

  const { clashes } = change;
  const chosen = clashes.every((c) => picked[c.field] !== undefined);
  return (
    <div className="flex flex-col gap-1.5">
      <p className={change.state === "asks" ? "text-ink" : "text-ink3"}>{waitingText(change)}</p>
      {clashes.map((clash) => (
        <ClashChoice
          key={clash.field}
          clash={clash}
          allDay={change.all_day}
          theirsName={worded(say("In Google:"))}
          mine={picked[clash.field]}
          onPick={(mine) => setPicked((was) => ({ ...was, [clash.field]: mine }))}
        />
      ))}
      <div className="flex flex-wrap gap-1">
        {clashes.length > 0 && (
          <Button
            size="xs"
            aria-disabled={busy || !chosen || undefined}
            onClick={() => {
              if (!chosen) return setFailed(say("Choose one of the two for each line first."));
              const mine = clashes.map((c) => c.field).filter((field) => picked[field]);
              void answer({ say: "fields", mine });
            }}
          >
            {say("Keep these")}
          </Button>
        )}
        {waitingChoices(change).map((choice) => (
          <Button
            key={choice.label}
            variant={choice.main ? "primary" : "secondary"}
            size="xs"
            aria-disabled={busy || undefined}
            onClick={() => void answer(choice.answer)}
          >
            {choice.label}
          </Button>
        ))}
      </div>
      <p role="status" className="text-st-due [overflow-wrap:anywhere]">
        {failed}
      </p>
    </div>
  );
}

/** The same, as a line of an event's details. */
export function WaitingOnEvent(props: { change: WaitingChange; onAnswer: OnAnswer }) {
  return (
    <Field label={props.change.state === "asks" ? say("Your answer") : say("Not sent yet")}>
      <WaitingLine {...props} />
    </Field>
  );
}

/** The header's count, with every change behind it: a deleted event is on no grid, so this is the only
 *  place it can be taken back. Nothing at all when none waits. */
export function WaitingButton({
  changes,
  onAnswer,
}: {
  changes: readonly WaitingChange[];
  onAnswer: OnAnswer;
}) {
  if (changes.length === 0) return null;
  const asks = changes.filter((c) => c.state === "asks").length;
  // What needs an answer comes first.
  const inOrder = [...changes].sort(
    (a, b) => Number(b.state === "asks") - Number(a.state === "asks"),
  );
  return (
    <Popover
      align="right"
      escapeClipping
      ariaLabel={say("Changes not sent yet")}
      panelClassName="w-80 max-h-[min(28rem,70vh)] overflow-y-auto"
      trigger={({ open, toggle }) => (
        <Button
          variant={asks > 0 ? "secondary" : "tertiary"}
          size="bar"
          onClick={toggle}
          aria-expanded={open}
          data-help="calendar-waiting"
        >
          {asks > 0
            ? say("Your answer needed: {count}", { count: asks })
            : say("Not sent yet: {count}", { count: changes.length })}
        </Button>
      )}
    >
      <ul className="flex flex-col divide-y divide-border px-3 text-xs">
        {inOrder.map((change) => (
          <li key={`${change.id}:${change.rev}`} className="py-2">
            <p className="font-semibold text-ink [overflow-wrap:anywhere]">
              {change.title.trim() || say("(no title)")}
            </p>
            <p className="mb-1 text-ink3">
              {waitingKind(change)} · {whenText(change as unknown as CalendarEvent)}
            </p>
            <WaitingLine change={change} onAnswer={onAnswer} />
          </li>
        ))}
      </ul>
    </Popover>
  );
}
