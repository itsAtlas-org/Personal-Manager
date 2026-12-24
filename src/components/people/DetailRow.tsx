// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One value in the editor: its label, the value itself (and the parts a job or an address has beside
// it), dates where the kind has them, and the arrows and the remove button that go with every row.
// The row holds nothing of its own except whether "Other label…" was picked; the dialog owns the
// model and every change goes up as a patch.
//
// Labels come as a short list of suggestions per kind plus "Other label…", which opens a free text
// field: a label is the person's own word ("Spotify", "Godmother"), never a closed list. Kinds whose
// label IS the content (a relationship, a custom field's name) are always the free field.

import { useEffect, useRef, useState } from "react";
import { composeAddress } from "../../lib/ipc";
import { labelWords } from "../../lib/people";
import { hasDates, type EditorRow, type Problems } from "../../lib/personDraft";
import { OSM_CREDIT, oneLine, pinLine } from "../../lib/places";
import type { PersonDetailKind, PlaceMatch } from "../../lib/types";
import { Button, Input, Select } from "../ui";
import { PartialDateFields } from "./PartialDateFields";
import { PhoneField } from "./PhoneField";
import { PlaceField } from "./PlaceField";

/** The labels each kind suggests, as they are stored: the predefined ones lowercase (the words vCard
 *  and Google use), drawn capitalised by `labelWords`. */
const SUGGESTIONS: Partial<Record<PersonDetailKind, readonly string[]>> = {
  email: ["home", "work"],
  phone: ["mobile", "home", "work"],
  address: ["home", "work"],
  web: ["Website", "Instagram", "LinkedIn", "Spotify", "Discord"],
  date: ["Anniversary"],
};

const OTHER = "__other__";

// An arrow at the end of its kind is aria-disabled, not disabled (so it can keep focus), and Button
// styles only `:disabled`: this gives it the same inert look, hover included.
const ARROW_END =
  "aria-disabled:cursor-not-allowed aria-disabled:text-faint aria-disabled:hover:text-faint";

/** Placeholders and the word each kind's value field is known by. */
const VALUE_WORDS: Partial<Record<PersonDetailKind, string>> = {
  email: "name@example.com",
  web: "Link or handle",
  nickname: "Nickname",
  former_name: "Former name",
  relation: "Their name",
  custom: "Value",
  location: "Town, country or address",
};

interface Props {
  row: EditorRow;
  /** What the row is called to a screen reader: "Email 1". */
  name: string;
  problems: Problems;
  /** First and last of its kind, for the arrows. */
  first: boolean;
  last: boolean;
  onChange: (patch: Partial<EditorRow>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}

export function DetailRow({ row, name, problems, first, last, onChange, onMove, onRemove }: Props) {
  const at = (field: string) => problems[`row:${row.key}:${field}`];
  const suggestions = SUGGESTIONS[row.kind];
  const [otherPicked, setOtherPicked] = useState(false);
  // The row as it is now, for an answer that arrives after a keystroke (the composed text of a flat).
  const latest = useRef(row);
  useEffect(() => {
    latest.current = row;
  });

  /** A pick fills an address from the match: its parts (the flat kept, a PO box gone), the text Rust
   *  composes from them, and the pin. The page never writes the address itself. */
  async function pickAddress(m: PlaceMatch) {
    const flat = row.flat.trim();
    const parts: Record<string, string> = { ...m.parts };
    if (flat) parts.extended = flat;
    let text = m.text;
    if (flat) {
      try {
        text = await composeAddress(parts);
      } catch {
        // Rust composes it again on Save.
      }
    }
    onChange({ parts, value: text, storedValue: text, place: m.pin });
  }

  /** A flat typed on an address that has parts is its `extended` part: the text is composed again
   *  (by Rust), and what that makes isn't a hand edit. */
  function changeFlat(flat: string) {
    onChange({ flat });
    const parts = row.parts;
    if (!parts || row.value.trim() !== row.storedValue.trim()) return;
    const next: Record<string, string> = { ...parts };
    if (flat.trim()) next.extended = flat.trim();
    else delete next.extended;
    const was = row.value;
    Promise.resolve()
      .then(() => composeAddress(next))
      .then(
        (text) => {
          const now = latest.current;
          // Only if the person hasn't moved on since: the flat or the text.
          if (now.flat === flat && now.value === was && typeof text === "string") {
            onChange({ value: text, storedValue: text });
          }
        },
        () => undefined,
      );
  }

  /** A hand edit of an address's text is the person's own words: the parts and any pin picked
   *  describe the old text, so they go (and the flat field, which was one of the parts). */
  function editAddressText(value: string) {
    onChange({
      value,
      ...(row.parts ? { parts: null, flat: "" } : {}),
      ...(row.place ? { place: null } : {}),
    });
  }
  // aria-disabled, not disabled, on the arrows (below): a row that reaches the end of its kind would
  // otherwise disable the very button that has focus, and focus would fall to the page.

  const trimmed = row.label.trim();
  const match = suggestions?.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  const mode = otherPicked ? OTHER : match ? match : trimmed === "" ? "" : OTHER;

  const labelControl = suggestions ? (
    <div className="flex items-center gap-1.5">
      <Select
        compact
        aria-label={`${name} label`}
        value={mode}
        onChange={(e) => {
          const v = e.target.value;
          setOtherPicked(v === OTHER);
          if (v === OTHER) onChange({ label: match ? "" : row.label });
          else onChange({ label: v });
        }}
      >
        <option value="">No label</option>
        {suggestions.map((s) => (
          <option key={s} value={s}>
            {labelWords(s)}
          </option>
        ))}
        <option value={OTHER}>Other label…</option>
      </Select>
      {mode === OTHER && (
        <div className="w-32">
          <Input
            aria-label={`${name} own label`}
            placeholder="Your own label"
            value={row.label}
            onChange={(e) => {
              // Typing here is choosing "own label", even when the text comes to equal a suggestion
              // or goes empty: the box must stay under the cursor, not turn back into the list.
              setOtherPicked(true);
              onChange({ label: e.target.value });
            }}
          />
        </div>
      )}
    </div>
  ) : row.kind === "relation" || row.kind === "custom" ? (
    <div className="w-36">
      <Input
        aria-label={`${name} ${row.kind === "relation" ? "relationship" : "field name"}`}
        placeholder={row.kind === "relation" ? "Relationship" : "Field name"}
        value={row.label}
        onChange={(e) => onChange({ label: e.target.value })}
      />
    </div>
  ) : null;

  const err = (field: string) =>
    at(field) && (
      <p role="alert" className="text-xs text-st-due">
        {at(field)}
      </p>
    );

  let body;
  if (row.kind === "date") {
    body = (
      <PartialDateFields
        name={name}
        fields={row.when}
        error={at("when")}
        onChange={(when) => onChange({ when })}
      />
    );
  } else if (row.kind === "work" || row.kind === "school") {
    const work = row.kind === "work";
    body = (
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <div className="min-w-40 flex-1">
            <Input
              aria-label={`${name} ${work ? "organisation" : "school"}`}
              placeholder={work ? "Company or organisation" : "School or university"}
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
            />
          </div>
          <div className="min-w-32 flex-1">
            <Input
              aria-label={`${name} ${work ? "job title" : "field of study"}`}
              placeholder={work ? "Job title" : "Field of study"}
              value={row.title}
              onChange={(e) => onChange({ title: e.target.value })}
            />
          </div>
          {work && (
            <div className="min-w-32 flex-1">
              <Input
                aria-label={`${name} department`}
                placeholder="Department"
                value={row.department}
                onChange={(e) => onChange({ department: e.target.value })}
              />
            </div>
          )}
        </div>
        {err("value")}
        {err("title")}
        {err("department")}
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2 text-xs text-ink3">
          <div className="flex flex-col gap-1">
            <span>From</span>
            <PartialDateFields
              name={`${name} from`}
              fields={row.from}
              error={at("from")}
              onChange={(from) => onChange({ from })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span>To</span>
            <PartialDateFields
              name={`${name} to`}
              fields={row.to}
              error={at("to")}
              onChange={(to) => onChange({ to })}
            />
          </div>
          <label className="flex items-center gap-1.5 self-center text-ink2">
            <input
              type="checkbox"
              className="accent-[var(--accent)]"
              aria-label={`${name} is current`}
              checked={row.isCurrent}
              onChange={(e) => onChange({ isCurrent: e.target.checked })}
            />
            Current
          </label>
        </div>
      </div>
    );
  } else if (row.kind === "address") {
    body = (
      <div data-help="people-address" className="flex min-w-48 flex-1 flex-col gap-2">
        <PlaceField
          name={name}
          multiline
          placeholder="Street, town, postcode, country"
          value={row.value}
          onText={editAddressText}
          onPick={pickAddress}
          error={err("value")}
        />
        <div className="flex flex-col gap-1">
          {/* A visible name for the box, which a placeholder stops being once something is typed. */}
          <span className="text-xs text-ink3" aria-hidden="true">
            Flat, floor or unit
          </span>
          <Input
            aria-label={`${name} flat, floor or unit`}
            placeholder="Flat, floor or unit"
            value={row.flat}
            onChange={(e) => changeFlat(e.target.value)}
          />
        </div>
        {row.place && (
          <p className="text-xs text-ink3">
            {pinLine(row.place)}. {OSM_CREDIT}
          </p>
        )}
      </div>
    );
  } else {
    body = (
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {row.kind === "phone" ? (
          <PhoneField row={row} name={name} onChange={onChange} />
        ) : row.kind === "location" ? (
          <>
            <PlaceField
              name={name}
              multiline={false}
              placeholder={VALUE_WORDS.location ?? "Value"}
              value={row.value}
              // A place's pin is for the words it was picked with: edit them and it goes.
              onText={(value) => onChange({ value, ...(row.place ? { place: null } : {}) })}
              onPick={(m) => onChange({ value: oneLine(m.text), place: m.pin })}
            />
            {row.place && (
              <p className="text-xs text-ink3">
                {pinLine(row.place)}. {OSM_CREDIT}
              </p>
            )}
          </>
        ) : (
          <div className="min-w-40">
            <Input
              aria-label={name}
              placeholder={VALUE_WORDS[row.kind] ?? "Value"}
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
            />
          </div>
        )}
        {err("value")}
        {hasDates(row.kind) && (
          <div className="flex flex-col gap-1 text-xs text-ink3">
            <span>Since</span>
            <PartialDateFields
              name={`${name} since`}
              fields={row.from}
              error={at("from")}
              onChange={(from) => onChange({ from })}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <li data-row={row.key} className="flex flex-wrap items-start gap-2">
      {labelControl}
      {body}
      {err("label")}
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          variant="tertiary"
          size="xs"
          aria-label={`Move ${name} up`}
          aria-disabled={first}
          className={ARROW_END}
          onClick={() => {
            if (!first) onMove(-1);
          }}
        >
          ↑
        </Button>
        <Button
          variant="tertiary"
          size="xs"
          aria-label={`Move ${name} down`}
          aria-disabled={last}
          className={ARROW_END}
          onClick={() => {
            if (!last) onMove(1);
          }}
        >
          ↓
        </Button>
        <Button variant="tertiary" size="xs" aria-label={`Remove ${name}`} onClick={onRemove}>
          ×
        </Button>
      </div>
    </li>
  );
}
