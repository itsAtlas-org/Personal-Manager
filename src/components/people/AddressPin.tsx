// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An address's (or a "where they are now" entry's) pin on the record: how exact it is ("Pinned to the
// building", "Pinned to the town", or "No pin"), with the credit OpenStreetMap asks for when it came
// from the address search, and on a saved address "Find on map".
//
// The record's time line offers the same button for a "where they are now" row it can't place.
//
// Find on map runs Find with the address as it is stored. Choosing a match offers two things: pin it
// (only the pin is stored, so nothing Google or Apple holds changes and nothing is sent) or use that
// address (the text and parts are replaced too, an ordinary edit that is sent when sending is on).
// The pin is PM's alone: it settles the person's time difference, and is kept for the World Map when
// it comes.

import { useEffect, useRef, useState } from "react";
import { pinAddress } from "../../lib/ipc";
import { labelWords } from "../../lib/people";
import { theirZone } from "../../lib/personTime";
import { usePlaceSearchState } from "../../lib/placeSearchState";
import { OSM_CREDIT, pinLine } from "../../lib/places";
import type { Person, PersonDetail, PlaceMatch } from "../../lib/types";
import { Button } from "../ui";
import { FindPanel } from "./FindPanel";
import { listId, optionId, usePlaceFind } from "./usePlaceFind";

interface Props {
  person: Person;
  d: PersonDetail;
  trashed: boolean;
  /** One write; the tab says its failure and reads the record again. Resolves to whether it worked. */
  run: (write: () => Promise<unknown>) => Promise<boolean>;
}

export function AddressPin({ person, d, trashed, run }: Props) {
  const search = usePlaceSearchState();
  // When the record's time line can't tell this row's time it offers Find on map itself, so the
  // button isn't drawn a second time under the row.
  const offeredAbove =
    person.zone_hint?.detail_id === d.id && theirZone(person.zone_hint, new Date()) === null;
  const canFind = d.kind === "address" && !trashed && !offeredAbove;
  // "No pin" only means something where a pin can be made: with the address search off, a row
  // without one says nothing rather than repeating "No pin" under every address.
  if (!d.place && search?.on !== true) return null;
  return (
    <div className="mt-1 flex flex-col gap-1 text-xs text-ink3">
      <p>
        {pinLine(d.place)}
        {d.place?.source === "photon" && <span>. {OSM_CREDIT}</span>}
      </p>
      {canFind && <FindOnMap person={person} d={d} run={run} />}
    </div>
  );
}

/** The button, its matches and what to do with one. For a "where they are now" row (offered only
 *  by the record's time line) a match can only be pinned: the row has no parts to replace. */
export function FindOnMap({ person, d, run }: Omit<Props, "trashed">) {
  const [picked, setPicked] = useState<PlaceMatch | null>(null);
  const find = usePlaceFind(d.value, setPicked);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const pinRef = useRef<HTMLButtonElement>(null);
  const backToFind = useRef(false);
  const id = `find-on-map-${d.id}`;

  // Focus follows the swap between the button and the "Pin this address" group, so the keys never
  // fall to the page: into the group when a match is picked, back to the button when it is cancelled.
  useEffect(() => {
    if (picked !== null) pinRef.current?.focus();
    else if (backToFind.current) {
      backToFind.current = false;
      buttonRef.current?.focus();
    }
  }, [picked]);

  if (!find.shown) return null;
  const what = d.kind === "address" ? "address" : "place";

  function cancelPick() {
    backToFind.current = true;
    setPicked(null);
  }

  async function apply(parts: Record<string, string> | null) {
    if (!picked) return;
    const pin = picked.pin;
    setPicked(null);
    await run(() => pinAddress(person.id, d.id, pin, parts));
    buttonRef.current?.focus();
  }

  /** "Use this address": the match's parts, the flat the row already has kept. */
  const replacement = (m: PlaceMatch): Record<string, string> => ({
    ...m.parts,
    ...(d.parts?.extended ? { extended: d.parts.extended } : {}),
  });

  // The record has no text field to hold focus, so the list is driven from the button and what is
  // under it: the arrow keys move, Enter picks the highlighted match, Escape closes it.
  function onKeyDown(e: React.KeyboardEvent) {
    if (picked !== null) {
      // The "Pin this address" group's own: Escape backs out of it, never out of the record.
      if (e.key === "Escape") {
        e.stopPropagation();
        cancelPick();
      }
      return;
    }
    if (find.phase === "idle") return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (find.phase !== "list") return;
      e.preventDefault();
      find.move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter" && find.pickActive()) {
      e.preventDefault();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      find.close();
    }
  }

  return (
    <div
      className="flex flex-col gap-1"
      onKeyDown={onKeyDown}
      // A list left open doesn't stay on the record once focus has gone elsewhere.
      onBlur={(e) => {
        if (find.phase === "list" && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          find.close();
        }
      }}
    >
      {picked === null ? (
        <>
          <div>
            <Button
              ref={buttonRef}
              variant="secondary"
              size="xs"
              // The visible words come first, so "click Find on map" finds it; the address is said after.
              aria-label={`Find on map, ${labelWords(d.label) || what}`}
              // Not `disabled` while it looks: that would drop the focus the arrow keys need, and a
              // second press does nothing anyway.
              aria-disabled={find.phase === "busy" || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:text-ink4"
              onClick={find.press}
              // The combobox pattern, as on an editor's address box: the button keeps focus and says
              // which match is highlighted.
              role="combobox"
              aria-haspopup="listbox"
              aria-expanded={find.phase === "list"}
              aria-controls={listId(id)}
              aria-activedescendant={
                find.phase === "list" && find.active >= 0 ? optionId(id, find.active) : undefined
              }
            >
              Find on map
            </Button>
          </div>
          <FindPanel
            find={find}
            id={id}
            label={`${labelWords(d.label) || (d.kind === "address" ? "Address" : "Place")} search`}
            fieldRef={buttonRef}
            sends={d.kind === "address" ? "saved" : "saved_place"}
          />
        </>
      ) : (
        <div
          role="group"
          aria-label={`Pin this ${what}`}
          className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-ink4 p-2"
        >
          <p className="text-ink2">
            <strong>{picked.title}</strong>
            {picked.subtitle !== "" && <span>, {picked.subtitle}</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button ref={pinRef} variant="secondary" size="xs" onClick={() => void apply(null)}>
              Pin it
            </Button>
            {d.kind === "address" && (
              <Button variant="secondary" size="xs" onClick={() => void apply(replacement(picked))}>
                Use this address
              </Button>
            )}
            <Button variant="tertiary" size="xs" onClick={cancelPick}>
              Cancel
            </Button>
          </div>
          {d.kind === "address" && (
            <p className="text-ink4">
              Pin it keeps the address as it is. Use this address writes it the way that country
              does. Like any other change, it is sent to Google or iCloud if you have turned that
              on.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
