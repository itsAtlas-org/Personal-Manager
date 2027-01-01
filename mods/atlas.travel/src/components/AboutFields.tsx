// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What else a trip has: its name, what kind it was, how many went, a note, and details by the person's own names.

import { useState } from "react";
import { Button, Input, Select } from "../../../../src/kit";
import { isListed, kinds, kindText } from "../trips/kinds";
import {
  DETAIL_NAME_MOST,
  DETAIL_VALUE_MOST,
  DETAILS_MOST,
  isPeople,
  KIND_MOST,
  NAME_MOST,
  NOTE_MOST,
} from "../trips/stored";
import type { Detail, TripDraft } from "../trips/types";
import { Field } from "./Field";
import { TextField } from "./FormDialog";
import { say, sayCommas } from "../../../../src/kit/lib/words";

export interface About {
  name: string;
  kind: string;
  /** As it is typed. */
  people: string;
  note: string;
  details: readonly Detail[];
}

export const aboutOf = (trip: TripDraft | null): About => ({
  name: trip?.name ?? "",
  kind: trip?.kind ?? "",
  people: trip === null || trip.people === null ? "" : String(trip.people),
  note: trip?.note ?? "",
  details: trip?.details ?? [],
});

const peopleIn = (text: string): number | null | undefined => {
  if (text.trim() === "") return null;
  const n = Number(text);
  return isPeople(n) ? n : undefined;
};

/** What was filled in, or null while something in it isn't right. */
export function aboutFrom({
  people,
  details,
  ...rest
}: About): Omit<TripDraft, "from" | "to" | "known"> | null {
  const many = peopleIn(people);
  if (many === undefined) return null;
  const filled = details.filter(({ name, value }) => `${name}${value}`.trim() !== "");
  return { ...rest, people: many, details: filled };
}

const OWN = "own";

export function AboutFields({
  value,
  tried,
  onChange,
}: {
  value: About;
  tried: boolean;
  onChange: (value: About) => void;
}) {
  const { name, kind, people, note, details } = value;
  const put = (change: Partial<About>) => onChange({ ...value, ...change });
  const [own, setOwn] = useState(kind !== "" && !isListed(kind));
  const change = (at: number, to: Partial<Detail>) =>
    put({ details: details.map((d, n) => (n === at ? { ...d, ...to } : d)) });
  return (
    <>
      <TextField
        label={say("Name (optional)")}
        value={name}
        most={NAME_MOST}
        onChange={(to) => put({ name: to })}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={say("Kind of trip (optional)")}>
          {(field) => (
            <Select
              {...field}
              className="w-full"
              value={own ? OWN : kind}
              onChange={(e) => {
                const next = e.target.value;
                setOwn(next === OWN);
                put({ kind: next === OWN ? "" : next });
              }}
            >
              <option value="">{say("Not said")}</option>
              {kinds.map((one) => (
                <option key={one} value={one}>
                  {kindText(one)}
                </option>
              ))}
              <option value={OWN}>{say("Something else")}</option>
            </Select>
          )}
        </Field>
        <TextField
          label={say("How many went (optional)")}
          value={people}
          most={4}
          number
          fault={tried && peopleIn(people) === undefined ? say("Type a number, such as 2.") : null}
          onChange={(to) => put({ people: to })}
        />
      </div>
      {own && (
        <TextField
          label={say("What kind it was")}
          value={kind}
          most={KIND_MOST}
          onChange={(to) => put({ kind: to })}
        />
      )}
      <Field label={say("Note (optional)")}>
        {(field) => (
          <textarea
            {...field}
            className="pm-input pm-scrollbars w-full resize-y rounded-[var(--radius-sm)] border border-ink4 bg-surface px-3 py-2 text-sm text-ink2 outline-none transition focus:border-accent-text"
            rows={4}
            value={note}
            maxLength={NOTE_MOST}
            onChange={(e) => put({ note: e.target.value })}
          />
        )}
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-ink2">{say("Details")}</legend>
        <p className="text-xs text-ink3">
          {say("Anything else worth keeping, by a name of your own: {examples}.", {
            examples: sayCommas([say("Ship"), say("Resort"), say("Kilometres skied")]),
          })}
        </p>
        {details.map((detail, n) => (
          <div key={n} className="flex items-center gap-2">
            <Input
              aria-label={say("Name of detail {n}", { n: n + 1 })}
              className="min-w-0 basis-2/5"
              value={detail.name}
              maxLength={DETAIL_NAME_MOST}
              autoComplete="off"
              onChange={(e) => change(n, { name: e.target.value })}
            />
            <Input
              aria-label={say("Value of detail {n}", { n: n + 1 })}
              className="min-w-0"
              value={detail.value}
              maxLength={DETAIL_VALUE_MOST}
              autoComplete="off"
              onChange={(e) => change(n, { value: e.target.value })}
            />
            <Button
              type="button"
              size="sm"
              variant="tertiary"
              className="shrink-0"
              aria-label={say("Take out detail {n}", { n: n + 1 })}
              onClick={() => put({ details: details.filter((_, at) => at !== n) })}
            >
              {say("Remove")}
            </Button>
          </div>
        ))}
        {details.length < DETAILS_MOST && (
          <Button
            type="button"
            size="sm"
            onClick={() => put({ details: [...details, { name: "", value: "" }] })}
          >
            {say("Add a detail")}
          </Button>
        )}
      </fieldset>
    </>
  );
}
