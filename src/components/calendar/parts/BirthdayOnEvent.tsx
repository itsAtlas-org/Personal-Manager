// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whose birthday an event is (#1722): the person, as a link to their record, and their date, which is
// changed here on the person. It's saved as their editor saves it, so it reaches Google or iCloud by that
// one path (I-40), and only where PM sends changes: nothing here writes to a calendar or an address book of
// a company.
//
// Where PM found somebody by the name in the title alone it asks, and keeps the answer: a yes puts them on
// the event, as "Add a person" does, and a no is not asked again.
//
// Mount it keyed by the event's row id, as the details can be re-pointed at another.

import { useState } from "react";
import { birthdayOn, type Whose } from "../../../lib/birthdays";
import { getPerson, notTheirBirthday, putPersonOnEvent, updatePerson } from "../../../lib/ipc";
import {
  describeBirthday,
  fieldsFromIso,
  isoFromFields,
  parsePartial,
  toIso,
  type DateFields,
} from "../../../lib/partialDate";
import {
  LEAP_DAY_NEEDED,
  modelFromPerson,
  modelToDraft,
  readsLeapDay,
} from "../../../lib/personDraft";
import type { CalendarEvent, LeapDay } from "../../../lib/types";
import { say } from "../../../kit/lib/words";
import { LeapDayChoice } from "../../people/LeapDayChoice";
import { PartialDateFields } from "../../people/PartialDateFields";
import { Button } from "../../ui";
import { Field } from "./PopoverField";

interface Props {
  event: CalendarEvent;
  whose: Whose;
  onOpenPerson?: (uid: string) => void;
  /** This window may change the address book. */
  canChange?: boolean;
}

/** The day `ev` is on, with the year of `birthday` when it has one. */
function dayOfEvent(ev: CalendarEvent, birthday: string | null): string | null {
  const on = parsePartial(ev.start.slice(0, 10));
  return on && toIso({ ...on, year: parsePartial(birthday)?.year ?? null });
}

export function BirthdayOnEvent({ event, whose, onOpenPerson, canChange = false }: Props) {
  const { person, fromContact, asking } = whose;
  const { name } = person;
  const [fields, setFields] = useState<DateFields | null>(null);
  const [leap, setLeap] = useState<LeapDay | null>(null);
  const [problem, setProblem] = useState<{ born?: string; leap?: string }>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");

  async function run(change: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setFailed("");
    try {
      await change();
      setFields(null);
    } catch (e) {
      setFailed(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** The person as they are now, with this date. */
  const keep = (born: DateFields, answer: LeapDay | null) =>
    run(async () => {
      const now = await getPerson(person.id);
      await updatePerson(
        person.id,
        modelToDraft({ ...modelFromPerson(now), born, leap: answer }),
        now.updated_at,
      );
    });

  function save() {
    if (!fields) return;
    const { iso, error } = isoFromFields(fields, "born");
    const needed = iso !== null && readsLeapDay(fields) && leap === null;
    setProblem({ born: error ?? undefined, leap: needed ? LEAP_DAY_NEEDED : undefined });
    if (error === null && !needed) void keep(fields, leap);
  }

  if (asking)
    return (
      <Field label={say("Birthday")}>
        <p>{say("Is this {name}'s birthday?", { name })}</p>
        <div className="mt-1 flex gap-1">
          <Button
            variant="secondary"
            size="xs"
            aria-disabled={busy || undefined}
            onClick={() => void run(() => putPersonOnEvent(event.id, person.id, true, "every"))}
          >
            {say("Yes")}
          </Button>
          <Button
            variant="tertiary"
            size="xs"
            aria-disabled={busy || undefined}
            onClick={() => void run(() => notTheirBirthday(event.id, person.id))}
          >
            {say("No")}
          </Button>
        </div>
        <p role="status" className="text-st-due [overflow-wrap:anywhere]">
          {failed}
        </p>
      </Field>
    );

  const told = describeBirthday(person.birthday, new Date(), person.leap_day);
  // One the user put on the calendar by hand can be on another day than the person's page says.
  const here = fromContact ? null : dayOfEvent(event, person.birthday);
  const differs =
    here !== null &&
    birthdayOn(person, Number(event.start.slice(0, 4))) !== event.start.slice(0, 10);

  return (
    <Field label={say("Birthday")}>
      <p>
        {onOpenPerson ? (
          <button
            type="button"
            className="text-accent-text underline underline-offset-2 hover:brightness-110"
            aria-label={say("Open {name}", { name })}
            onClick={() => onOpenPerson(person.uid)}
          >
            {name}
          </button>
        ) : (
          name
        )}
        {told && !fields && <span className="text-ink3"> · {told}</span>}
      </p>
      {fields ? (
        <div className="mt-1 flex flex-col gap-1.5">
          <PartialDateFields
            name={say("Birthday")}
            fields={fields}
            error={problem.born}
            onChange={(next) => {
              setFields(next);
              if (!readsLeapDay(next)) setLeap(null);
            }}
          />
          {readsLeapDay(fields) && (
            <LeapDayChoice value={leap} error={problem.leap} onChange={setLeap} />
          )}
          <p className="text-ink3">
            {say("Saved on {name} in People, and sent on where PM sends your changes.", { name })}
          </p>
          <div className="flex gap-1">
            <Button variant="secondary" size="xs" aria-disabled={busy || undefined} onClick={save}>
              {say("Save")}
            </Button>
            <Button variant="tertiary" size="xs" onClick={() => setFields(null)}>
              {say("Cancel")}
            </Button>
          </div>
        </div>
      ) : (
        canChange && (
          <div className="mt-1 flex flex-wrap gap-1">
            {differs && (
              <Button
                variant="secondary"
                size="xs"
                aria-disabled={busy || undefined}
                onClick={() => void keep(fieldsFromIso(here), null)}
              >
                {say("Put this date on {name}", { name })}
              </Button>
            )}
            <Button
              variant="tertiary"
              size="xs"
              onClick={() => {
                setProblem({});
                setLeap(person.leap_day);
                setFields(fieldsFromIso(person.birthday));
              }}
            >
              {told ? say("Change birthday…") : say("Add birthday…")}
            </Button>
          </div>
        )
      )}
      <p role="status" className="text-st-due [overflow-wrap:anywhere]">
        {failed}
      </p>
    </Field>
  );
}
