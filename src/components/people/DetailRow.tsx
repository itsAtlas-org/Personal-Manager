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
import type { EditorRow, Problems } from "../../lib/personDraft";
import {
  NETWORK_NAMES,
  SOCIAL_SUGGESTIONS,
  isSocial,
  networkOf,
  shownName,
  socialAddress,
  socialValue,
} from "../../lib/social";
import type { PersonDetailKind } from "../../lib/types";
import { Button, Input, Select, Textarea } from "../ui";
import { PartialDateFields } from "./PartialDateFields";
import { PhoneField } from "./PhoneField";
import { RelationName } from "./RelationName";
import { say, sayAs } from "../../kit/lib/words";

/** The labels each kind suggests, as they are stored: the predefined ones lowercase (the words vCard
 *  and Google use), drawn capitalised by `labelWords`. */
const SUGGESTIONS: Partial<Record<PersonDetailKind, readonly string[]>> = {
  email: ["home", "work"],
  phone: ["mobile", "home", "work"],
  address: ["home", "work"],
  web: [say("Website")],
  date: [say("Anniversary")],
};

const OTHER = "__other__";

// An arrow with nowhere to go is aria-disabled, not disabled (so it can keep focus), and Button
// styles only `:disabled`: this gives it the same inert look, hover included.
export const ARROW_END =
  "aria-disabled:cursor-not-allowed aria-disabled:text-faint aria-disabled:hover:text-faint";

/** Placeholders and the word each kind's value field is known by. */
const VALUE_WORDS: Partial<Record<PersonDetailKind, string>> = {
  email: "name@example.com",
  web: say("Link or handle"),
  nickname: say("Nickname"),
  former_name: say("Former name"),
  custom: say("Value"),
  location: say("Town, country or address"),
};

interface Props {
  row: EditorRow;
  /** What the row is called to a screen reader: "Email 1". */
  name: string;
  problems: Problems;
  /** Nowhere to go that way, for the arrows. */
  first: boolean;
  last: boolean;
  /** What an arrow is called when it moves the row's whole group ("Move all emails up"), else the
   *  row's own name is used. */
  upWords?: string;
  downWords?: string;
  onChange: (patch: Partial<EditorRow>) => void;
  /** `arrow` is the button pressed, kept in view after the move. */
  onMove: (by: -1 | 1, arrow: HTMLElement) => void;
  onRemove: () => void;
  /** The person's own phone numbers, offered beside a WhatsApp box. */
  numbers?: readonly { value: string; country: string | null }[];
  /** Whose record this is, for a relation; undefined for somebody new. */
  self?: number;
}

export function DetailRow({
  row,
  name,
  problems,
  first,
  last,
  upWords,
  downWords,
  onChange,
  onMove,
  onRemove,
  numbers = [],
  self,
}: Props) {
  const at = (field: string) => problems[`row:${row.key}:${field}`];
  const suggestions = row.social ? SOCIAL_SUGGESTIONS : SUGGESTIONS[row.kind];
  const network = row.social ? networkOf(row.label, row.storedValue || row.value) : null;
  // A number with a country is put into its "+" form on Save, so it isn't "just text" yet.
  const readable =
    !network ||
    row.value.trim() === "" ||
    (row.value === shownName(network, row.storedValue)
      ? socialAddress(network, row.storedValue)
      : socialAddress(network, row.value)) !== null ||
    (network === "whatsapp" && !!row.country && /^[\d\s().-]{5,}$/.test(row.value));
  // A saved row says it is a social only by its name or its link's host.
  const movesToLinks =
    row.social &&
    row.value.trim() !== "" &&
    !isSocial(row.label, socialValue(row.label, row.value, row.storedValue));
  const [otherPicked, setOtherPicked] = useState(false);
  // The row as it is now, for an answer that arrives after a keystroke (the composed text of a flat).
  const latest = useRef(row);
  useEffect(() => {
    latest.current = row;
  });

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

  /** A hand edit of an address's text is the person's own words: the parts describe the old text, so
   *  they go (and the flat field, which was one of them). */
  function editAddressText(value: string) {
    onChange({ value, ...(row.parts ? { parts: null, flat: "" } : {}) });
  }
  // aria-disabled, not disabled, on the arrows (below): a row that reaches the end would
  // otherwise disable the very button that has focus, and focus would fall to the page.

  const trimmed = row.label.trim();
  const match = suggestions?.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  const mode = otherPicked ? OTHER : match ? match : trimmed === "" ? "" : OTHER;

  const labelControl = suggestions ? (
    <div className="flex items-center gap-1.5">
      <Select
        compact
        aria-label={say("{name} label", { name })}
        value={mode}
        onChange={(e) => {
          const v = e.target.value;
          setOtherPicked(v === OTHER);
          if (v === OTHER) onChange({ label: match ? "" : row.label });
          else onChange({ label: v });
        }}
      >
        <option value="">{say("No label")}</option>
        {suggestions.map((s) => (
          <option key={s} value={s}>
            {labelWords(s)}
          </option>
        ))}
        <option value={OTHER}>{say("Other label…")}</option>
      </Select>
      {mode === OTHER && (
        <div className="w-32">
          <Input
            aria-label={say("{name} own label", { name })}
            placeholder={say("Your own label")}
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
        aria-label={
          row.kind === "relation"
            ? say("{name} relationship", { name })
            : say("{name} field name", { name })
        }
        placeholder={row.kind === "relation" ? say("Relationship") : say("Field name")}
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
              aria-label={
                work ? say("{name} organisation", { name }) : say("{name} school", { name })
              }
              placeholder={work ? say("Company or organisation") : say("School or university")}
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
            />
          </div>
          <div className="min-w-32 flex-1">
            <Input
              aria-label={
                work ? say("{name} job title", { name }) : say("{name} field of study", { name })
              }
              placeholder={work ? say("Job title") : say("Field of study")}
              value={row.title}
              onChange={(e) => onChange({ title: e.target.value })}
            />
          </div>
          {work && (
            <div className="min-w-32 flex-1">
              <Input
                aria-label={say("{name} department", { name })}
                placeholder={say("Department")}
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
            <span>{sayAs("a day", "From")}</span>
            <PartialDateFields
              name={say("{name} from", { name })}
              fields={row.from}
              error={at("from")}
              onChange={(from) => onChange({ from })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span>{sayAs("a day", "To")}</span>
            <PartialDateFields
              name={say("{name} to", { name })}
              fields={row.to}
              error={at("to")}
              onChange={(to) => onChange({ to })}
            />
          </div>
          <label className="flex items-center gap-1.5 self-center text-ink2">
            <input
              type="checkbox"
              className="accent-[var(--accent)]"
              aria-label={say("{name} is current", { name })}
              checked={row.isCurrent}
              onChange={(e) => onChange({ isCurrent: e.target.checked })}
            />
            {say("Current")}
          </label>
        </div>
      </div>
    );
  } else if (row.kind === "address") {
    body = (
      <div data-help="people-address" className="flex min-w-48 flex-1 flex-col gap-2">
        <div className="flex flex-col gap-1">
          <Textarea
            rows={3}
            aria-label={name}
            placeholder={say("Street, town, postcode, country")}
            value={row.value}
            onChange={(e) => editAddressText(e.target.value)}
          />
          {err("value")}
        </div>
        <div className="flex flex-col gap-1">
          {/* A visible name for the box, which a placeholder stops being once something is typed. */}
          <span className="text-xs text-ink3" aria-hidden="true">
            {say("Flat, floor or unit")}
          </span>
          <Input
            aria-label={say("{name} flat, floor or unit", { name })}
            placeholder={say("Flat, floor or unit")}
            value={row.flat}
            onChange={(e) => changeFlat(e.target.value)}
          />
        </div>
      </div>
    );
  } else if (row.social) {
    body = (
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {network === "whatsapp" ? (
          <>
            <PhoneField row={row} name={name} onChange={onChange} handle />
            {numbers.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {numbers.map((n) => (
                  <Button
                    key={n.value}
                    variant="tertiary"
                    size="xs"
                    onClick={() => onChange({ value: n.value, country: n.country })}
                  >
                    {say("Use {value}", { value: n.value })}
                  </Button>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="min-w-40">
            <Input
              data-dictation="off"
              aria-label={name}
              placeholder={network ? say("Username or profile link") : say("Link or handle")}
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
            />
          </div>
        )}
        {movesToLinks && (
          <p className="text-xs text-ink3">
            {say("Once saved, this goes under Links: PM doesn’t know it as a social network.")}
          </p>
        )}
        {!readable && network && (
          <p className="text-xs text-ink3">
            {network === "instagram"
              ? say("PM keeps this as text: it doesn't read as an {network} username or link.", {
                  network: NETWORK_NAMES[network],
                })
              : network === "whatsapp"
                ? say(
                    "PM keeps this as text: it doesn't read as a {network} username or link, or a number starting with +.",
                    { network: NETWORK_NAMES[network] },
                  )
                : say("PM keeps this as text: it doesn't read as a {network} username or link.", {
                    network: NETWORK_NAMES[network],
                  })}
          </p>
        )}
        {err("value")}
      </div>
    );
  } else if (row.kind === "location") {
    // The place and since when, side by side where there is room.
    body = (
      <div className="flex min-w-48 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-2">
          <div className="min-w-48 flex-1">
            <Input
              aria-label={name}
              placeholder={VALUE_WORDS.location}
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
            />
          </div>
          <div className="flex items-baseline gap-1.5 text-xs text-ink3">
            <span>{say("Since")}</span>
            <PartialDateFields
              name={say("{name} since", { name })}
              fields={row.from}
              error={at("from")}
              onChange={(from) => onChange({ from })}
            />
          </div>
        </div>
        {err("value")}
      </div>
    );
  } else {
    body = (
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {row.kind === "phone" ? (
          <PhoneField row={row} name={name} onChange={onChange} />
        ) : row.kind === "relation" ? (
          <RelationName row={row} name={name} self={self} onChange={onChange} />
        ) : (
          <div className="min-w-40">
            <Input
              aria-label={name}
              placeholder={VALUE_WORDS[row.kind] ?? say("Value")}
              value={row.value}
              onChange={(e) => onChange({ value: e.target.value })}
            />
          </div>
        )}
        {err("value")}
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
          aria-label={upWords ?? say("Move {name} up", { name })}
          title={upWords}
          aria-disabled={first}
          className={ARROW_END}
          onClick={(e) => {
            if (!first) onMove(-1, e.currentTarget);
          }}
        >
          ↑
        </Button>
        <Button
          variant="tertiary"
          size="xs"
          aria-label={downWords ?? say("Move {name} down", { name })}
          title={downWords}
          aria-disabled={last}
          className={ARROW_END}
          onClick={(e) => {
            if (!last) onMove(1, e.currentTarget);
          }}
        >
          ↓
        </Button>
        <Button
          variant="tertiary"
          size="xs"
          aria-label={say("Remove {name}", { name })}
          onClick={onRemove}
        >
          ×
        </Button>
      </div>
    </li>
  );
}
