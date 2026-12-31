// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The three forms: a trip, a journey, and some days in one place.

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Button, Dialog, Input, Select } from "../../../../src/kit";
import { formatHM } from "../../../../src/kit/lib/format";
import { meansName } from "../trips/calendar";
import { later, readTime } from "../trips/days";
import { NAME_MOST, NOTE_MOST, NUMBER_MOST, REFERENCE_MOST } from "../trips/stored";
import type {
  Day,
  Journey,
  JourneyDraft,
  Means,
  Place,
  Stay,
  StayDraft,
  Trip,
  TripDraft,
} from "../trips/types";
import { DayField } from "./DayField";
import { Field } from "./Field";
import { endFrom, NOTHING, PlaceField, typedOf } from "./PlaceField";
import { say, sayAs } from "../../../../src/kit/lib/words";

function FormDialog({
  title,
  action,
  onSubmit,
  onDelete,
  onClose,
  children,
}: {
  title: string;
  /** What the button that keeps it says. */
  action: string;
  onSubmit: () => void;
  onDelete?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          {onDelete && (
            <Button variant="tertiary" className="mr-auto" onClick={onDelete}>
              {say("Take it out")}
            </Button>
          )}
          <Button variant="tertiary" onClick={onClose}>
            {say("Cancel")}
          </Button>
          <Button variant="primary" type="submit" form={id}>
            {action}
          </Button>
        </>
      }
    >
      <form
        id={id}
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit();
        }}
        className="mt-4 space-y-4"
      >
        {children}
      </form>
    </Dialog>
  );
}

function TextField({
  label,
  value,
  most,
  onChange,
}: {
  label: string;
  value: string;
  most: number;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label}>
      {(field) => (
        <Input
          {...field}
          value={value}
          maxLength={most}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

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
  /** The one being changed, or null for a new one, which also says where it goes. */
  trip: Trip | null;
  onSave: (draft: TripDraft, place: Place | null) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(trip?.name ?? "");
  const [place, setPlace] = useState(NOTHING);
  const [from, setFrom] = useState<Day | "">(trip?.from ?? "");
  const [to, setTo] = useState<Day | "">(trip?.to ?? "");
  const [note, setNote] = useState(trip?.note ?? "");
  const [tried, setTried] = useState(false);

  const save = () => {
    setTried(true);
    const where = endFrom(place);
    if (from === "" || to === "" || (trip === null && where === null)) return;
    onSave({ name, from, to, note }, where);
  };
  return (
    <FormDialog
      title={trip === null ? say("Add a trip") : say("Edit this trip")}
      action={trip === null ? say("Add") : say("Save")}
      onSubmit={save}
      onDelete={onDelete}
      onClose={onClose}
    >
      {trip === null && (
        <PlaceField label={say("Where to")} value={place} tried={tried} onChange={setPlace} />
      )}
      <Span
        from={from}
        to={to}
        tried={tried}
        onChange={(first, last) => {
          setFrom(first);
          setTo(last);
        }}
      />
      <TextField label={say("Name (optional)")} value={name} most={NAME_MOST} onChange={setName} />
      <TextField label={say("Note (optional)")} value={note} most={NOTE_MOST} onChange={setNote} />
    </FormDialog>
  );
}

const ALL_MEANS: readonly Means[] = ["flight", "train", "coach", "ferry", "car"];

export function JourneyForm({
  journey,
  start,
  onSave,
  onDelete,
  onClose,
}: {
  journey: Journey | null;
  /** The day a new one starts with. */
  start: Day | "";
  onSave: (draft: JourneyDraft) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [by, setBy] = useState<Means>(journey?.by ?? "flight");
  const [from, setFrom] = useState(journey ? typedOf(journey.from) : NOTHING);
  const [to, setTo] = useState(journey ? typedOf(journey.to) : NOTHING);
  const [day, setDay] = useState<Day | "">(journey?.day ?? start);
  const [time, setTime] = useState(journey && journey.time !== "" ? formatHM(journey.time) : "");
  const [number, setNumber] = useState(journey?.number ?? "");
  const [reference, setReference] = useState(journey?.reference ?? "");
  const [tried, setTried] = useState(false);

  const leaves = readTime(time);
  const save = () => {
    setTried(true);
    const [start, end] = [endFrom(from), endFrom(to)];
    if (start === null || end === null || day === "" || leaves === null) return;
    onSave({ by, day, time: leaves, from: start, to: end, number, reference });
  };
  const flight = by === "flight";
  return (
    <FormDialog
      title={journey === null ? say("Add a flight or journey") : say("Edit this journey")}
      action={journey === null ? say("Add") : say("Save")}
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
        <DayField label={say("Day")} value={day} tried={tried} onChange={setDay} />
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
  trip,
  onSave,
  onDelete,
  onClose,
}: {
  stay: Stay | null;
  /** The days a new one starts with are its trip's. */
  trip: Trip;
  onSave: (draft: StayDraft) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [place, setPlace] = useState(stay ? typedOf({ airport: null, ...stay }) : NOTHING);
  const [from, setFrom] = useState<Day | "">(stay?.from ?? trip.from);
  const [to, setTo] = useState<Day | "">(stay?.to ?? trip.to);
  const [where, setWhere] = useState(stay?.where ?? "");
  const [reference, setReference] = useState(stay?.reference ?? "");
  const [tried, setTried] = useState(false);

  const save = () => {
    setTried(true);
    const end = endFrom(place);
    if (end === null || from === "" || to === "") return;
    onSave({ town: end.town, country: end.country, from, to, where, reference });
  };
  return (
    <FormDialog
      title={stay === null ? say("Add a place") : say("Edit this place")}
      action={stay === null ? say("Add") : say("Save")}
      onSubmit={save}
      onDelete={onDelete}
      onClose={onClose}
    >
      <PlaceField label={say("Where")} value={place} tried={tried} onChange={setPlace} />
      <Span
        from={from}
        to={to}
        tried={tried}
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
