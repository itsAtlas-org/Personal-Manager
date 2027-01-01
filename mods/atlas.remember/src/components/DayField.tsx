// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A day: typed or picked, or taken from an event of PM's calendar, which then keeps it up to date.

import { DateField, Select } from "../../../../src/kit";
import { formatEventWhen } from "../../../../src/kit/lib/format";
import { say } from "../../../../src/kit/lib/words";
import { dayOfEvent } from "../recall/change";
import type { Coming, EventLink, When } from "../recall/types";
import { Field } from "./Field";

export interface Chosen {
  when: When | null;
  link: EventLink | null;
}

/** An event that can be found again. */
export const linkable = (events: readonly Coming[] | null): (Coming & { uid: string })[] =>
  (events ?? []).filter((event): event is Coming & { uid: string } => event.uid !== null);

const keyOf = ({ uid, start }: EventLink): string => JSON.stringify([uid, start]);

export function DayField({
  label,
  none,
  chosen,
  coming,
  fault = null,
  onChange,
  onEvent,
}: {
  label: string;
  /** What no day at all is called, where there may be none. */
  none?: string;
  chosen: Chosen;
  coming: readonly Coming[] | null;
  fault?: string | null;
  onChange: (chosen: Chosen) => void;
  /** The event that was chosen, for its title. */
  onEvent?: (event: Coming) => void;
}) {
  const events = linkable(coming);
  const { when, link } = chosen;
  const isKnown = link !== null && events.some((event) => keyOf(event) === keyOf(link));
  const value = link !== null ? keyOf(link) : when !== null || none === undefined ? "day" : "";
  return (
    <div className="space-y-2">
      <Field label={label} fault={link === null && value === "day" ? null : fault}>
        {(field) => (
          <Select
            {...field}
            className="w-full"
            value={value}
            onChange={({ target }) => {
              const event = events.find((one) => keyOf(one) === target.value);
              if (event !== undefined) {
                const { uid, start, allDay } = event;
                onChange({ when: { start, allDay }, link: { uid, start } });
                onEvent?.(event);
              } else if (target.value === "day") {
                const day = when === null ? "" : dayOfEvent(when);
                onChange({ when: { start: day, allDay: true }, link: null });
              } else onChange({ when: null, link: null });
            }}
          >
            {none !== undefined && <option value="">{none}</option>}
            <option value="day">{say("A day I choose")}</option>
            {link !== null && !isKnown && (
              <option value={keyOf(link)}>{say("The event it came from")}</option>
            )}
            {events.length > 0 && (
              <optgroup label={say("From your calendar")}>
                {events.map((event) => (
                  <option key={keyOf(event)} value={keyOf(event)}>
                    {say("{when}: {title}", {
                      when: formatEventWhen(event.start, event.allDay),
                      title: event.title,
                    })}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
        )}
      </Field>
      {value === "day" && (
        <Field label={say("Day")} fault={fault}>
          {(field) => (
            <DateField
              id={field.id}
              className="w-full px-3 py-2 text-sm"
              describedBy={field["aria-describedby"]}
              refused={fault !== null}
              value={when?.start ?? ""}
              onCommit={(start) => onChange({ when: { start, allDay: true }, link: null })}
            />
          )}
        </Field>
      )}
    </div>
  );
}
