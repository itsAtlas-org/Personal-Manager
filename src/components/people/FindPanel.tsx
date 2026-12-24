// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Find shows under a field: the disclosure on the first press on this computer, the dropdown of
// matches, or the one quiet line when nothing came back. The dropdown is a listbox in flow under the
// field (so a dialog's scroll never clips it), driven from the field's own keys (the combobox
// pattern the Calendar's guest field uses): the field keeps focus and says which option is
// highlighted through `aria-activedescendant`.
//
// The disclosure says what is sent, to whom and that komoot, whose public server this is by default,
// publishes no terms on what it keeps, so PM can't promise anything about that. PM asks once on this
// computer; a restored backup asks again.

import { useEffect, useRef } from "react";
import { SEARCH_CREDIT } from "../../lib/places";
import { Button } from "../ui";
import { listId, optionId, type PlaceFind } from "./usePlaceFind";

interface Props {
  find: PlaceFind;
  /** The field's id stem: the listbox and its options are named from it. */
  id: string;
  /** What the group is called to a screen reader: "Address 1 search". */
  label: string;
  /** Where focus goes back to when the disclosure is cancelled. */
  fieldRef: React.RefObject<HTMLElement | null>;
  /** What Find sends: the words typed in a field, or an address or a "where they are now" place
   *  already saved on the record. */
  sends?: "typed" | "saved" | "saved_place";
}

export function FindPanel({ find, id, label, fieldRef, sends = "typed" }: Props) {
  const { phase, matches, active, state } = find;
  const agreeRef = useRef<HTMLButtonElement>(null);

  // The disclosure takes focus: it is a question that needs an answer before anything is sent.
  useEffect(() => {
    if (phase === "ask") agreeRef.current?.focus();
  }, [phase]);

  const komoot = state?.is_default === true;

  return (
    <>
      {phase === "ask" && (
        <div
          role="group"
          aria-label={`${label}: before the first search`}
          className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-ink4 p-2 text-xs text-ink2"
          // Focus is on the disclosure's own button, so Escape would reach the dialog and start its
          // close-and-discard flow: it cancels the question and nothing else.
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            find.cancel();
            fieldRef.current?.focus();
          }}
        >
          <p>
            {sends === "saved" ? (
              <>
                Find on map sends this saved address to <strong>{find.host}</strong>, which looks up
                places from OpenStreetMap. It sends that address text
              </>
            ) : sends === "saved_place" ? (
              <>
                Find on map sends this saved place to <strong>{find.host}</strong>, which looks up
                places from OpenStreetMap. It sends that text
              </>
            ) : (
              <>
                Find sends what you've typed in this field to <strong>{find.host}</strong>, which
                looks up places from OpenStreetMap. It sends that text
              </>
            )}
            , the language PM is in and your IP address, and nothing else: not their name or any
            other detail. It never sends anything while you type or when you save.
          </p>
          {komoot && (
            <p>
              That server is run by komoot, who publish no terms on what they keep, so PM can't
              promise what happens to the text there. You can point PM at your own server, or turn
              Find off, in Settings → Connectors → Address search.
            </p>
          )}
          <p>PM asks once on this computer.</p>
          <div className="flex gap-2">
            <Button
              ref={agreeRef}
              variant="secondary"
              size="xs"
              onClick={() => {
                // This button goes with the question; the arrow keys that pick a match are the field's.
                fieldRef.current?.focus();
                find.agree();
              }}
            >
              Find
            </Button>
            <Button
              variant="tertiary"
              size="xs"
              onClick={() => {
                find.cancel();
                fieldRef.current?.focus();
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      <div hidden={phase !== "list"} className="flex flex-col gap-1">
        <ul
          role="listbox"
          id={listId(id)}
          aria-label={`${label} matches`}
          className="m-0 list-none rounded-[var(--radius-sm)] border border-ink4 p-0 py-1"
        >
          {matches.map((m, i) => (
            <li
              key={`${m.title}|${m.subtitle}|${m.pin.lat}|${m.pin.lon}`}
              id={optionId(id, i)}
              role="option"
              aria-selected={i === active}
              // A press picks it without taking focus from the field.
              onMouseDown={(e) => {
                e.preventDefault();
                find.pick(m);
              }}
              onMouseMove={() => find.setActive(i)}
              className={`cursor-pointer px-2 py-1 ${i === active ? "bg-accent-soft" : "hover:bg-surface"}`}
            >
              <span className="block truncate text-sm text-ink2">{m.title}</span>
              {m.subtitle !== "" && (
                <span className="block truncate text-xs text-ink4">{m.subtitle}</span>
              )}
            </li>
          ))}
        </ul>
        {phase === "list" && <p className="text-xs text-ink4">{SEARCH_CREDIT}</p>}
      </div>
      {/* Always mounted, so a result is heard as it appears. */}
      <div role="status" className="text-xs text-ink3">
        {phase === "busy" && "Searching…"}
        {phase === "list" &&
          `${matches.length} ${matches.length === 1 ? "place" : "places"} found. Use the arrow keys.`}
        {phase === "none" && "No places found for that."}
        {phase === "failed" && "Couldn't reach the address search"}
      </div>
    </>
  );
}
