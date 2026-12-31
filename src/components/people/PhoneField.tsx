// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A phone number's box in the editor, with the country beside it. The country is a button that opens
// a searchable list of countries by name with their calling code ("United Kingdom +44"), never bare
// codes, because +1 and +7 belong to several countries. The number lays itself out as it is typed, and
// a "+" at the front switches the country to the one the number names. The phone library loads here
// and nowhere else (a dynamic import), so the rest of the app doesn't carry it.
//
// The row holds the country (`EditorRow.country`); Save turns the number into its international form
// (`savedPhone`). Until the library has loaded the box is a plain one: typing is never held up.

import { useEffect, useRef, useState } from "react";
import {
  callingCode,
  countryOptions,
  filterCountries,
  loadPhoneLib,
  shownCountry,
  typePhone,
  type PhoneLib,
} from "../../lib/phoneNumber";
import type { EditorRow } from "../../lib/personDraft";
import { Button, Input, Popover, intoPanel, outOfPanel } from "../ui";
import { say } from "../../kit/lib/words";

/** How many countries the list shows at once; the filter narrows the rest. */
const MAX_LISTED = 60;

/** The library once it has loaded, or null before that (and if it never does). */
function usePhoneLib(): PhoneLib | null {
  const [lib, setLib] = useState<PhoneLib | null>(null);
  useEffect(() => {
    let live = true;
    loadPhoneLib().then(
      (l) => live && setLib(l),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return lib;
}

interface Props {
  row: EditorRow;
  /** What the row is called to a screen reader: "Phone 1". */
  name: string;
  onChange: (patch: Partial<EditorRow>) => void;
  /** A WhatsApp box, which takes a username too: letters can be typed, the country is put away
   *  while there are some, and a number read back from its link (bare digits) is laid out. */
  handle?: boolean;
}

export function PhoneField({ row, name, onChange, handle = false }: Props) {
  const lib = usePhoneLib();
  const numberRef = useRef<HTMLInputElement>(null);
  const shown = lib ? shownCountry(lib, row.value, row.country) : row.country;
  const international = row.value.trimStart().startsWith("+");
  const lettered = handle && /[a-z]/i.test(row.value);
  const text =
    handle && lib && /^\+\d+$/.test(row.value)
      ? typePhone(lib, row.value, null, true).value
      : row.value;
  // Digits in a WhatsApp box may be the start of a username, so only a "+" number is laid out there.
  const laysOut = (typed: string) => !handle || typed.trimStart().startsWith("+");

  return (
    <div data-help="people-phone" className="flex min-w-0 items-stretch gap-2">
      {lib && !lettered && (
        <CountryPicker
          lib={lib}
          name={name}
          value={shown}
          // A number that starts with "+" names its own country: the list then only tells apart the
          // countries that share its calling code (+44 is also Jersey, Guernsey and the Isle of Man).
          onlyCode={international && shown ? callingCode(lib, shown) : null}
          onPick={(iso) => {
            onChange({
              country: iso,
              // The number is laid out for the country just picked; with none, it stays as it is.
              value: iso ? typePhone(lib, row.value, iso, laysOut(row.value)).value : row.value,
            });
            // The list goes with the pick, and the number is what comes next.
            numberRef.current?.focus();
          }}
        />
      )}
      <div className="min-w-40 flex-1">
        <Input
          data-dictation="off"
          ref={numberRef}
          aria-label={name}
          placeholder={handle ? say("Username or phone number") : say("Phone number")}
          inputMode={handle ? "text" : "tel"}
          value={text}
          onChange={(e) => {
            const next = e.target.value;
            if (!lib) {
              onChange({ value: next });
              return;
            }
            // Only text added at the end is laid out: a backspace over a space, or an edit in the
            // middle, must not be put straight back (and would throw the cursor to the end).
            const adding = next.length > text.length;
            const atEnd = e.target.selectionStart === next.length;
            onChange(typePhone(lib, next, row.country, adding && atEnd && laysOut(next)));
          }}
        />
      </div>
    </div>
  );
}

function CountryPicker({
  lib,
  name,
  value,
  onlyCode,
  onPick,
}: {
  lib: PhoneLib;
  name: string;
  value: string | null;
  onlyCode: string | null;
  onPick: (iso: string | null) => void;
}) {
  const [filter, setFilter] = useState("");
  const all = countryOptions(lib);
  const code = value ? callingCode(lib, value) : null;
  const pool = onlyCode ? all.filter((o) => o.code === onlyCode) : all;
  const matches = filterCountries(pool, filter);
  const listed = matches.slice(0, MAX_LISTED);
  const label = value && code ? `${value} +${code}` : say("Country");
  const current = all.find((o) => o.iso === value);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  return (
    <Popover
      escapeClipping
      withinDialog
      ariaLabel={say("{name} country", { name })}
      panelClassName="w-72"
      rootClassName="flex"
      trigger={({ open, toggle }) => (
        <Button
          ref={button}
          variant="secondary"
          size="sm"
          className="min-w-[5.5rem]"
          aria-label={
            current
              ? say("{name} country: {name2} +{code}", {
                  name,
                  name2: current.name,
                  code: current.code,
                })
              : say("{name} country: none chosen", { name })
          }
          aria-expanded={open}
          title={current ? `${current.name} +${current.code}` : say("Pick the number's country")}
          onClick={() => {
            // A search left from the last time (closed with Escape or a click outside) starts empty.
            if (!open) setFilter("");
            toggle();
          }}
          onKeyDown={(e) => {
            if (open) intoPanel(e, panel.current);
          }}
        >
          <span className="whitespace-nowrap font-num text-xs">{label}</span>
        </Button>
      )}
    >
      {({ close }) => (
        <div
          ref={panel}
          className="flex flex-col gap-1"
          onKeyDown={(e) => outOfPanel(e, panel.current, button.current, close)}
        >
          <Input
            autoFocus
            aria-label={say("Search {name} countries", { name })}
            placeholder={say("Search country or code…")}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {onlyCode && (
            <p className="m-0 px-2 text-xs text-ink3">
              {say(
                "This number starts with +{onlyCode}, so only countries with that code are listed. Change the start of the number to change country.",
                { onlyCode },
              )}
            </p>
          )}
          <ul className="m-0 max-h-56 list-none overflow-auto p-0">
            {!onlyCode && filter.trim() === "" && (
              <li>
                <button
                  type="button"
                  className="flex w-full rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-ink3 hover:bg-surface hover:text-ink"
                  onClick={() => {
                    onPick(null);
                    setFilter("");
                    close();
                  }}
                >
                  {say("No country")}
                </button>
              </li>
            )}
            {listed.map((o) => (
              <li key={o.iso}>
                <button
                  type="button"
                  aria-pressed={o.iso === value}
                  className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-ink2 hover:bg-surface hover:text-ink aria-pressed:font-semibold"
                  onClick={() => {
                    onPick(o.iso);
                    setFilter("");
                    close();
                  }}
                >
                  <span className="truncate">{o.name}</span>
                  <span className="shrink-0 font-num text-[0.6875rem] text-ink3">+{o.code}</span>
                </button>
              </li>
            ))}
            {listed.length === 0 && (
              <li className="px-2 py-1 text-xs text-ink3">{say("No match.")}</li>
            )}
            {matches.length > listed.length && (
              <li className="px-2 py-1 text-xs text-ink3">
                {say("Keep typing to narrow the list.")}
              </li>
            )}
          </ul>
        </div>
      )}
    </Popover>
  );
}
