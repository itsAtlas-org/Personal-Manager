// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A trip's days: the way there, where they stayed, and what was written about each day.

import { Button, Input } from "../../../../src/kit";
import { formatHM } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";
import { journeyName } from "../trips/calendar";
import { daysBetween } from "../trips/days";
import { DAY_MOST, TODO_MOST } from "../trips/stored";
import { isExact, parts, type Part } from "../trips/trip";
import type { Day, DiaryDay, Journey, Stay, ToDo, Trip } from "../trips/types";
import { DayField } from "./DayField";
import { Field } from "./Field";
import { FormDialog } from "./FormDialog";
import { BedIcon, MeansIcon, PenIcon } from "./icons";
import { Line } from "./Line";
import { dayText, daysText, endText, weekdayText } from "./words";
import { useState } from "react";

interface OneDay {
  day: Day | "";
  parts: readonly Part[];
  text: string;
}

/** The days something is known of, in order, and first what has no day. */
function daysOf(trip: Trip): OneDay[] {
  const days = new Map<Day | "", { parts: Part[]; text: string }>();
  const on = (day: Day | "") => {
    const have = days.get(day) ?? { parts: [], text: "" };
    days.set(day, have);
    return have;
  };
  for (const part of parts(trip)) on(part.day).parts.push(part);
  for (const { day, text } of trip.diary) on(day).text = text;
  return [...days]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, { parts, text }]) => ({ day, parts, text }));
}

const joined = (some: readonly string[]): string => some.filter((one) => one !== "").join(" · ");

export function Itinerary({
  trip,
  onJourney,
  onStay,
  onDay,
}: {
  trip: Trip;
  onJourney: (journey: Journey) => void;
  onStay: (stay: Stay) => void;
  /** Write about a day, or change what is written. */
  onDay: (day: Day) => void;
}) {
  const line = (part: Part) => {
    if (part.kind === "stay") {
      const { stay } = part;
      return (
        <Line
          key={stay.id}
          icon={<BedIcon />}
          title={
            stay.where === ""
              ? stay.town
              : say("{name}, {text}", { name: stay.where, text: stay.town })
          }
          about={stay.from === "" ? "" : daysText(stay)}
          reference={stay.reference}
          onEdit={() => onStay(stay)}
        />
      );
    }
    const { journey } = part;
    return (
      <Line
        key={journey.id}
        icon={<MeansIcon by={journey.by} />}
        title={journeyName(journey)}
        about={joined([
          journey.time === "" ? "" : formatHM(journey.time),
          journey.number,
          say("{from} to {to}", { from: endText(journey.from), to: endText(journey.to) }),
        ])}
        reference={journey.reference}
        onEdit={() => onJourney(journey)}
      />
    );
  };
  return (
    <ol className="space-y-5 pt-4">
      {daysOf(trip).map(({ day, parts, text }) => {
        const n = isExact(trip) && day !== "" ? daysBetween(trip.from, day) + 1 : 0;
        return (
          <li key={day} className="space-y-2">
            {day !== "" && (
              <h3 className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-ink">
                {weekdayText(day)}
                <span className="font-num text-xs font-normal text-ink3">
                  {n >= 1 && day <= trip.to ? say("Day {n}", { n }) : dayText(day)}
                </span>
              </h3>
            )}
            {parts.length > 0 && <ul className="space-y-2">{parts.map(line)}</ul>}
            {day !== "" && text !== "" && (
              <div className="flex items-start gap-3 pl-1">
                <PenIcon className="mt-1 h-4 w-4 shrink-0 text-ink3" />
                <p className="min-w-0 max-w-prose flex-1 whitespace-pre-line break-words text-sm leading-relaxed text-ink2">
                  {text}
                </p>
                <Button
                  size="sm"
                  variant="tertiary"
                  className="shrink-0"
                  aria-label={say("Edit what you wrote about {day}", { day: dayText(day) })}
                  onClick={() => onDay(day)}
                >
                  {say("Edit")}
                </Button>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** The day to write about next: today on the trip, or else the first without a word about it. */
export function nextDay(trip: Trip, today: Day): Day {
  if (trip.from === "") return today;
  const written = new Set(trip.diary.map(({ day }) => day));
  if (trip.from <= today && today <= trip.to && !written.has(today)) return today;
  const open = daysOf(trip).find(({ day, text }) => day !== "" && text === "")?.day;
  return open ?? trip.from;
}

export function DayForm({
  day,
  diary,
  onSave,
  onClose,
}: {
  /** The day it opens on. */
  day: Day;
  diary: readonly DiaryDay[];
  onSave: (day: Day, text: string) => void;
  onClose: () => void;
}) {
  const writtenOn = (day: Day | "") => diary.find((one) => one.day === day)?.text ?? "";
  const [on, setOn] = useState<Day | "">(day);
  const [text, setText] = useState(writtenOn(day));
  const [tried, setTried] = useState(false);
  const was = writtenOn(on);
  return (
    <FormDialog
      title={say("Diary")}
      action={say("Save")}
      onClose={onClose}
      onSubmit={() => {
        setTried(true);
        if (on !== "") onSave(on, text);
      }}
      onDelete={was === "" || on === "" ? undefined : () => onSave(on, "")}
    >
      <DayField
        label={say("Day")}
        value={on}
        tried={tried}
        onChange={(next) => {
          // What was typed goes along to a day without a word; one that has some shows them.
          if (next !== "" && (writtenOn(next) !== "" || text === was)) setText(writtenOn(next));
          setOn(next);
        }}
      />
      <Field label={say("What you did")}>
        {(field) => (
          <textarea
            {...field}
            className="pm-input pm-scrollbars w-full resize-y rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2 outline-none transition focus:border-accent-text"
            rows={8}
            value={text}
            maxLength={DAY_MOST}
            onChange={(e) => setText(e.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}

export function Checklist({
  name,
  todos,
  onAdd,
  onTick,
  onRemove,
}: {
  name: string;
  todos: readonly ToDo[];
  onAdd: (text: string) => void;
  onTick: (id: string, done: boolean) => void;
  onRemove: (id: string) => void;
}) {
  const [typed, setTyped] = useState("");
  return (
    <div className="space-y-2">
      {todos.length > 0 && (
        <ul aria-label={say("Checklist of {name}", { name })} className="space-y-1">
          {todos.map(({ id, text, done }) => (
            <li key={id} className="group flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                aria-label={text}
                checked={done}
                onChange={(e) => onTick(id, e.target.checked)}
                className="mt-1 shrink-0 accent-[var(--accent)]"
              />
              <span
                className={`min-w-0 flex-1 break-words ${done ? "text-ink3 line-through" : "text-ink2"}`}
              >
                {text}
              </span>
              <Button
                size="xs"
                variant="tertiary"
                className="shrink-0"
                aria-label={say("Remove {text} from the checklist", { text })}
                onClick={() => onRemove(id)}
              >
                {say("Remove")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (typed.trim() === "") return;
          onAdd(typed);
          setTyped("");
        }}
      >
        <Input
          aria-label={say("Something to do or to pack")}
          placeholder={say("Something to do or to pack")}
          value={typed}
          maxLength={TODO_MOST}
          onChange={(e) => setTyped(e.target.value)}
        />
        <Button type="submit" className="shrink-0">
          {say("Add")}
        </Button>
      </form>
    </div>
  );
}
