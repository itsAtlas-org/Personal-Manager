// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A place the person types. What the mod knows is offered under the field as they type: airports for a
// flight, towns for anything else. A place it doesn't know is as good, and then it asks for the country.

import { useId, useState, type KeyboardEvent } from "react";
import { cn, Input, Select } from "../../../../src/kit";
import { endOf, findTowns, fold } from "../places/airports";
import { offeredAirports, offeredTowns } from "../places/countryNames";
import { NOTHING, type Typed } from "../places/typed";
import { countries } from "../places/world";
import { NAME_MOST } from "../trips/stored";
import type { End } from "../trips/types";
import { Field } from "./Field";
import { endText, placeText } from "./words";
import { say } from "../../../../src/kit/lib/words";

const MOST = 6;

interface Offer {
  key: string;
  label: string;
  end: End;
}

const offersFor = (typed: string, flight: boolean): Offer[] =>
  flight
    ? offeredAirports(typed, MOST).map((a) => ({
        key: a.code,
        label: `${a.code}, ${a.name}${fold(a.name).includes(fold(a.town)) ? "" : `, ${a.town}`}`,
        end: endOf(a),
      }))
    : offeredTowns(typed, MOST).map((t) => ({
        key: `${t.country}:${t.town}`,
        label: placeText(t),
        end: { airport: null, ...t },
      }));

export const typedOf = (end: End): Typed => ({
  text: end.airport === null ? end.town : endText(end),
  end,
  country: end.country,
});

export function PlaceField({
  label,
  flight = false,
  value,
  tried,
  onChange,
}: {
  label: string;
  flight?: boolean;
  value: Typed;
  /** The form was sent off, so what is missing is said. */
  tried: boolean;
  onChange: (value: Typed) => void;
}) {
  const list = useId();
  const [open, setOpen] = useState(false);
  /** The offer the arrow keys are on. */
  const [at, setAt] = useState(0);
  const offers = open && value.end === null ? offersFor(value.text, flight) : [];
  const unknown = value.end === null && value.text.trim() !== "" && !open;

  const take = (offer: Offer) => {
    onChange(typedOf(offer.end));
    setOpen(false);
  };
  /** Leaving the field takes an offer only when it is just what was typed. */
  const leave = () => {
    const wanted = fold(value.text);
    const same = offers.filter((o) =>
      flight ? o.key.toLowerCase() === wanted : fold(o.end.town) === wanted,
    );
    if (same.length === 1) take(same[0]);
    else if (!flight && same.length > 1) {
      // Of several towns with one name, the one with an airport is meant, if only one has.
      const large = findTowns(value.text, same.length + MOST).filter(
        (t) => fold(t.town) === wanted,
      );
      const [only] = same.filter((o) => large.some((t) => t.country === o.end.country));
      if (large.length === 1 && only) take(only);
    }
    setOpen(false);
  };
  const press = (event: KeyboardEvent) => {
    if (offers.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setAt((at + (event.key === "ArrowDown" ? 1 : offers.length - 1)) % offers.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      take(offers[Math.min(at, offers.length - 1)]);
    } else if (event.key === "Escape") {
      // Only the list closes, not the form it is in.
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div className="space-y-2">
      <Field
        label={label}
        fault={tried && value.text.trim() === "" ? say("Say where.") : null}
        about={flight ? say("A town, or an airport's three letters.") : undefined}
      >
        {(field) => (
          <div className="relative">
            <Input
              {...field}
              role="combobox"
              aria-expanded={offers.length > 0}
              aria-controls={list}
              aria-autocomplete="list"
              aria-activedescendant={
                offers.length > 0 ? `${list}-${Math.min(at, offers.length - 1)}` : undefined
              }
              value={value.text}
              maxLength={NAME_MOST}
              autoComplete="off"
              onChange={(e) => {
                onChange({ ...NOTHING, text: e.target.value });
                setAt(0);
                setOpen(true);
              }}
              onKeyDown={press}
              // What a ticket said and no place was found for, such as a country: what there is for it.
              onFocus={() => setOpen(value.text !== "" && value.end === null)}
              onBlur={leave}
            />
            <ul
              id={list}
              role="listbox"
              aria-label={say("{label}: places", { label })}
              hidden={offers.length === 0}
              className="absolute inset-x-0 top-full z-10 mt-1 max-h-56 overflow-y-auto rounded-[var(--radius-sm)] border border-ink4 bg-panel py-1 text-sm text-ink shadow-lg"
            >
              {offers.map((offer, n) => (
                <li
                  key={offer.key}
                  id={`${list}-${n}`}
                  role="option"
                  aria-selected={n === at}
                  // The field keeps the focus, so leaving it doesn't close the list under the pointer.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => take(offer)}
                  onMouseMove={() => setAt(n)}
                  className={cn("cursor-pointer px-3 py-1.5", n === at && "bg-accent-soft")}
                >
                  {offer.label}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Field>
      {unknown && (
        <Field
          label={say("Country of {text}", { text: value.text.trim() })}
          about={
            flight
              ? say("Travel doesn't know this airport, so its distance isn't counted.")
              : undefined
          }
          fault={tried && value.country === "" ? say("Choose the country.") : null}
        >
          {(field) => (
            <Select
              {...field}
              className="w-full"
              value={value.country}
              onChange={(e) => onChange({ ...value, country: e.target.value })}
            >
              <option value="" disabled>
                {say("Choose")}
              </option>
              {countries().map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </div>
  );
}
