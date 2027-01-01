// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one form for something new. With a last day it is a trip: the place, and the way there and back when that is
// said. Without one it is only a journey, which goes in the trip it belongs to by its day.

import { useState } from "react";
import { Collapsible, Input, Select } from "../../../../src/kit";
import { endFrom, NOTHING } from "../places/typed";
import { meansName } from "../trips/calendar";
import { readTime } from "../trips/days";
import { NUMBER_MOST, REFERENCE_MOST } from "../trips/stored";
import type { JourneyDraft, Means, Place, TripDraft } from "../trips/types";
import { AboutFields, aboutFrom, aboutOf } from "./AboutFields";
import { Choice } from "./Choice";
import { Field } from "./Field";
import { FormDialog, TextField } from "./FormDialog";
import { ALL_MEANS } from "./forms";
import { PlaceField } from "./PlaceField";
import { daysOf, WhenFields, whenOf } from "./WhenFields";
import { say } from "../../../../src/kit/lib/words";

export function AddForm({
  onTrip,
  onJourney,
  onClose,
}: {
  onTrip: (draft: TripDraft, place: Place, journeys: readonly JourneyDraft[]) => void;
  onJourney: (draft: JourneyDraft) => void;
  onClose: () => void;
}) {
  const [to, setTo] = useState(NOTHING);
  const [when, setWhen] = useState(() => whenOf(null));
  const [by, setBy] = useState<Means | "">("");
  const [from, setFrom] = useState(NOTHING);
  const [time, setTime] = useState("");
  const [number, setNumber] = useState("");
  const [reference, setReference] = useState("");
  const [back, setBack] = useState(true);
  const [about, setAbout] = useState(() => aboutOf(null));
  const [more, setMore] = useState(false);
  const [tried, setTried] = useState(false);

  const exact = when.known === "day";
  /** A way there without a last day: nothing says that somebody stayed. */
  const isJourney = by !== "" && exact && when.to === "";
  const leaves = readTime(time);

  const save = () => {
    setTried(true);
    const [place, start] = [endFrom(to), endFrom(from)];
    if (place === null || (by !== "" && (start === null || leaves === null))) return;
    const way = (change: Partial<JourneyDraft>): JourneyDraft[] =>
      by === "" || start === null || leaves === null
        ? []
        : [
            {
              by,
              day: when.from,
              time: leaves,
              from: start,
              to: place,
              number,
              reference,
              ...change,
            },
          ];
    if (isJourney) {
      const [journey] = way({});
      if (journey.day !== "") onJourney(journey);
      return;
    }
    const [days, rest] = [daysOf(when), aboutFrom(about)];
    if (rest === null) setMore(true);
    if (days === null || rest === null || start === undefined) return;
    const there = way({ day: exact ? days.from : "" });
    const home =
      start !== null && back
        ? way({
            ...{ day: exact ? days.to : "", time: "", number: "", from: place, to: start },
          })
        : [];
    onTrip({ ...days, ...rest }, { town: place.town, country: place.country }, [...there, ...home]);
  };

  const flight = by === "flight";
  return (
    <FormDialog title={say("Add a trip")} action={say("Add")} onSubmit={save} onClose={onClose}>
      <PlaceField
        label={say("Where to")}
        flight={flight}
        value={to}
        tried={tried}
        onChange={setTo}
      />
      <Field label={say("How do you get there? (optional)")}>
        {(field) => (
          <Select
            {...field}
            className="w-full"
            value={by}
            onChange={(e) => setBy(ALL_MEANS.find((m) => m === e.target.value) ?? "")}
          >
            <option value="">{say("Not said")}</option>
            {ALL_MEANS.map((m) => (
              <option key={m} value={m}>
                {meansName(m)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {by !== "" && (
        <PlaceField
          label={say("Where from")}
          flight={flight}
          value={from}
          tried={tried}
          onChange={setFrom}
        />
      )}
      <WhenFields
        value={when}
        tried={tried}
        endNeeded={by === ""}
        endAbout={
          by === "" ? undefined : say("Leave it empty for the journey alone, without a stay.")
        }
        onChange={setWhen}
      />
      {by !== "" && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {exact && (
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
          )}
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
      )}
      {by !== "" && !isJourney && (
        <Choice
          kind="checkbox"
          checked={back}
          title={say("And back the same way")}
          about={exact ? say("On the last day.") : ""}
          onChange={(e) => setBack(e.target.checked)}
        />
      )}
      {!isJourney && (
        <Collapsible
          title={say("Name, kind of trip, note and details")}
          open={more}
          onOpenChange={setMore}
        >
          <div className="space-y-4 px-1 pb-1 pt-3">
            <AboutFields value={about} tried={tried} onChange={setAbout} />
          </div>
        </Collapsible>
      )}
    </FormDialog>
  );
}
