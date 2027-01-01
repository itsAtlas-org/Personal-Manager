// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The forms to change what is there: a trip, a journey, and some days in one place. The two parts of a trip can be
// added with theirs as well; a trip itself begins in AddForm.tsx.

import { useState } from "react";
import { Input, Select } from "../../../../src/kit";
import { formatHM } from "../../../../src/kit/lib/format";
import { meansName } from "../trips/calendar";
import { later, readTime } from "../trips/days";
import { endFrom, NOTHING, type Typed } from "../places/typed";
import { NAME_MOST, NUMBER_MOST, REFERENCE_MOST } from "../trips/stored";
import type {
  Day,
  End,
  Journey,
  JourneyDraft,
  Known,
  Means,
  Stay,
  StayDraft,
  Trip,
  TripDraft,
} from "../trips/types";
import { AboutFields, aboutFrom, aboutOf } from "./AboutFields";
import { DayField } from "./DayField";
import { Field } from "./Field";
import { FormDialog, TextField } from "./FormDialog";
import { PlaceField, typedOf } from "./PlaceField";
import { daysOf, WhenFields, whenOf } from "./WhenFields";
import { say, sayAs } from "../../../../src/kit/lib/words";

/** Two days, the second never before the first. */
function Span({
  from,
  to,
  tried,
  onChange,
}: {
  from: Day | "";
  to: Day | "";
  tried: boolean;
  onChange: (from: Day | "", to: Day | "") => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <DayField
        label={say("First day")}
        value={from}
        tried={tried}
        onChange={(day) => onChange(day, day !== "" && to !== "" ? later(day, to) : to)}
      />
      <DayField
        label={say("Last day")}
        value={to}
        min={from === "" ? undefined : from}
        tried={tried}
        onChange={(day) => onChange(from, day)}
      />
    </div>
  );
}

export function TripForm({
  trip,
  onSave,
  onDelete,
  onClose,
}: {
  trip: Trip;
  onSave: (draft: TripDraft) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [when, setWhen] = useState(() => whenOf(trip));
  const [about, setAbout] = useState(() => aboutOf(trip));
  const [tried, setTried] = useState(false);

  const save = () => {
    setTried(true);
    const [days, rest] = [daysOf(when), aboutFrom(about)];
    if (days !== null && rest !== null) onSave({ ...days, ...rest });
  };
  return (
    <FormDialog
      title={say("Edit this trip")}
      action={say("Save")}
      onSubmit={save}
      onDelete={onDelete}
      onClose={onClose}
    >
      <WhenFields value={when} tried={tried} onChange={setWhen} />
      <AboutFields value={about} tried={tried} onChange={setAbout} />
    </FormDialog>
  );
}

/** What a place's field begins with: the known place in Travel's own words, or else the words there are. */
const startOf = (found: Typed | undefined, kept: End | undefined): Typed => {
  const end = found?.end ?? kept;
  return end ? typedOf(end) : (found ?? NOTHING);
};

export const ALL_MEANS: readonly Means[] = ["flight", "train", "coach", "ferry", "car"];

export function JourneyForm({
  journey,
  found,
  start,
  dayNeeded = true,
  onSave,
  onDelete,
  onClose,
}: {
  journey: Journey | null;
  /** What is known of a new one already. */
  found?: Omit<JourneyDraft, "from" | "to"> & { from: Typed; to: Typed };
  /** The day a new one starts with. */
  start: Day | "";
  /** Not of a trip that nobody knows the days of. */
  dayNeeded?: boolean;
  onSave: (draft: JourneyDraft) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const known = found ?? journey;
  const [by, setBy] = useState<Means>(known?.by ?? "flight");
  const [from, setFrom] = useState(startOf(found?.from, journey?.from));
  const [to, setTo] = useState(startOf(found?.to, journey?.to));
  const [day, setDay] = useState<Day | "">(known?.day ?? start);
  const [time, setTime] = useState(known && known.time !== "" ? formatHM(known.time) : "");
  const [number, setNumber] = useState(known?.number ?? "");
  const [reference, setReference] = useState(known?.reference ?? "");
  const [tried, setTried] = useState(false);

  const leaves = readTime(time);
  const save = () => {
    setTried(true);
    const [start, end] = [endFrom(from), endFrom(to)];
    if (start === null || end === null || leaves === null || (day === "" && dayNeeded)) return;
    onSave({ by, day, time: leaves, from: start, to: end, number, reference });
  };
  const flight = by === "flight";
  return (
    <FormDialog
      title={known === null ? say("Add a journey") : say("Edit this journey")}
      action={known === null ? say("Add") : say("Save")}
      onSubmit={save}
      onDelete={onDelete}
      onClose={onClose}
    >
      <Field label={say("How")}>
        {(field) => (
          <Select
            {...field}
            className="w-full"
            value={by}
            onChange={(e) => {
              const next = ALL_MEANS.find((m) => m === e.target.value);
              if (next) setBy(next);
            }}
          >
            {ALL_MEANS.map((m) => (
              <option key={m} value={m}>
                {meansName(m)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <PlaceField
        label={sayAs("a place", "From")}
        flight={flight}
        value={from}
        tried={tried}
        onChange={setFrom}
      />
      <PlaceField
        label={sayAs("a place", "To")}
        flight={flight}
        value={to}
        tried={tried}
        onChange={setTo}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <DayField
          label={dayNeeded ? say("Day") : say("Day (optional)")}
          value={day}
          tried={tried && dayNeeded}
          onChange={setDay}
        />
        <Field
          label={say("Leaves at (optional)")}
          fault={tried && leaves === null ? say("Type a time, such as 09:40.") : null}
        >
          {(field) => (
            <Input
              {...field}
              className="font-num"
              value={time}
              maxLength={10}
              autoComplete="off"
              onChange={(e) => setTime(e.target.value)}
            />
          )}
        </Field>
        <TextField
          label={flight ? say("Flight number (optional)") : say("Number (optional)")}
          value={number}
          most={NUMBER_MOST}
          onChange={setNumber}
        />
        <TextField
          label={say("Booking reference (optional)")}
          value={reference}
          most={REFERENCE_MOST}
          onChange={setReference}
        />
      </div>
    </FormDialog>
  );
}

export function StayForm({
  stay,
  found,
  trip,
  onSave,
  onDelete,
  onClose,
}: {
  stay: Stay | null;
  /** What is known of a new one already. */
  found?: Omit<StayDraft, "town" | "country"> & { place: Typed };
  /** The days a new one starts with are its trip's, and it needs some only where the trip has them. */
  trip: { from: Day | ""; to: Day | ""; known?: Known };
  onSave: (draft: StayDraft) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const known = found ?? stay;
  const [place, setPlace] = useState(
    startOf(found?.place, stay ? { airport: null, ...stay } : undefined),
  );
  const exact = trip.known === undefined || trip.known === "day";
  const [from, setFrom] = useState<Day | "">(known?.from ?? (exact ? trip.from : ""));
  const [to, setTo] = useState<Day | "">(known?.to ?? (exact ? trip.to : ""));
  const [where, setWhere] = useState(known?.where ?? "");
  const [reference, setReference] = useState(known?.reference ?? "");
  const [tried, setTried] = useState(false);

  const save = () => {
    setTried(true);
    const end = endFrom(place);
    if (end === null || (from === "") !== (to === "") || (from === "" && exact)) return;
    onSave({ town: end.town, country: end.country, from, to, where, reference });
  };
  return (
    <FormDialog
      title={known === null ? say("Add a place") : say("Edit this place")}
      action={known === null ? say("Add") : say("Save")}
      onSubmit={save}
      onDelete={onDelete}
      onClose={onClose}
    >
      <PlaceField label={say("Where")} value={place} tried={tried} onChange={setPlace} />
      <Span
        from={from}
        to={to}
        tried={tried && (exact || from !== "" || to !== "")}
        onChange={(first, last) => {
          setFrom(first);
          setTo(last);
        }}
      />
      <TextField
        label={say("Hotel or address (optional)")}
        value={where}
        most={NAME_MOST}
        onChange={setWhere}
      />
      <TextField
        label={say("Booking reference (optional)")}
        value={reference}
        most={REFERENCE_MOST}
        onChange={setReference}
      />
    </FormDialog>
  );
}
