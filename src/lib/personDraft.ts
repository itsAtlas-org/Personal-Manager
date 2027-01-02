// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The editor's model of one person, as pure functions: the stored record to editable text,
// validation that mirrors the backend's caps in plain words, and the text back to the draft a save
// sends. No IPC, no React. The backend re-checks everything (it is the authority); this exists so a
// mistake is said next to the field, before the save, and so the dialog can hold half-typed dates
// that aren't values yet.
//
// A draft carries the WHOLE record: `details` replaces the stored list, a detail that keeps its `id`
// is updated in place (so a sync's bookkeeping on it survives) and a stored one the draft leaves out
// is deleted. So every detail of the person goes through here, including kinds the editor draws no
// date or label control for: those keep what they had.

import { inEnglish } from "./said";
import {
  fieldsFromIso,
  isLeapDayBirthday,
  isoFromFields,
  NO_DATE,
  type DateFields,
  type DateMode,
} from "./partialDate";
import {
  isGrouped,
  movePast,
  recordOrder,
  SECTION_KINDS,
  sectionKinds,
  sectionOfKind,
  type GroupedSection,
  type RecordOrder,
  type SectionId,
} from "./personRecord";
import { insertFlatLine } from "./places";
import { isSocial, networkOf, shownName, siteName, socialValue } from "./social";
import type {
  LeapDay,
  NoteBlock,
  Person,
  PersonDetailDraft,
  PersonDetailKind,
  PersonDraft,
} from "./types";
import { formatNumber } from "./format";
import { say } from "../kit/lib/words";

/** Said under the birthday when it is 29 February and the choice is still open. */
export const LEAP_DAY_NEEDED = say("Choose which day to mark the birthday in other years.");

/** Whether the birthday fields read day 29 and month 2, which is when the editor asks which day to
 *  mark in other years (E22). Reads the typed text, not a parsed date: the question appears the
 *  moment the two fields say so, before a year is typed. */
export function readsLeapDay(fields: DateFields): boolean {
  const day = fields.day.trim();
  const month = fields.month.trim();
  return (
    /^[0-9]+$/.test(day) && /^[0-9]+$/.test(month) && Number(day) === 29 && Number(month) === 2
  );
}

// --- the caps (mirror `people::VALUE_MAX`, `NOTES_MAX`, `DETAILS_MAX`) --------------------------------

/** Characters in one value (a name part, a label, a detail's value). */
export const VALUE_MAX = 1_024;
/** Bytes in a person's notes. */
export const NOTES_MAX = 64 * 1_024;
/** Details one person may hold. */
export const DETAILS_MAX = 500;

/** What the backend says when a save finds the record moved (`people::CHANGED_ELSEWHERE`). */
export const CHANGED_ELSEWHERE = say(
  "This person was changed somewhere else since you opened them. Close and reopen them to see the latest.",
);

/** Whether a rejected save was that refusal. The phrase is the backend's constant; matching its
 *  start keeps this working if the ending is reworded. */
export function isChangedElsewhere(err: unknown): boolean {
  return (
    typeof err === "string" && inEnglish(err).startsWith("This person was changed somewhere else")
  );
}

// --- the model -----------------------------------------------------------------------------------------

/** One detail row as the editor holds it. The date fields are text: half-typed is a state. */
export interface EditorRow {
  /** Local identity for React and focus; not the stored `id`. */
  key: number;
  /** The stored row this edits; null for one added here. */
  id: number | null;
  kind: PersonDetailKind;
  label: string;
  /** The value, as typed. For a `date` detail this is unused: the date is `when`. */
  value: string;
  /** A job title, or a school's field of study. */
  title: string;
  department: string;
  /** A `date` detail's own date. */
  when: DateFields;
  from: DateFields;
  to: DateFields;
  isCurrent: boolean;
  /** What the stored row had, so keys the editor draws no field for survive a save. */
  parts: Record<string, string> | null;
  /** The text the address's parts were last composed into (what they were stored with, until a flat
   *  change asks Rust to compose them again), to tell whether the text was then edited by hand: only
   *  a hand edit drops the parts (and, in Rust, the pin). A social row's stored text too, which its
   *  box shows as a username. */
  storedValue: string;
  /** A link row under Social rather than among the links. Fixed when the row is made, so a row
   *  doesn't jump between the two while its label is typed. */
  social: boolean;
  /** An address's "Flat, floor or unit": the `extended` part when the address has parts, else a line
   *  put after the first line of its text on Save. Not on "where they are now" rows. */
  flat: string;
  /** The stored dates, for kinds the editor draws no date control for. */
  storedFrom: string | null;
  storedTo: string | null;
  /** A phone's country (an ISO code) once one is shown or picked, else null: a number saved before
   *  countries existed carries none, and a null leaves its text exactly as it is on Save. */
  country: string | null;
  /** The person a relation is, or null for a name that is only typed. */
  linked: number | null;
}

export interface EditorModel {
  display: string;
  prefix: string;
  given: string;
  middle: string;
  family: string;
  suffix: string;
  born: DateFields;
  /** The day to mark a 29 February birthday in other years; null until chosen, and always null
   *  while the birthday fields don't read 29 February. */
  leap: LeapDay | null;
  metWhere: string;
  met: DateFields;
  notes: string;
  /** The same with its formatting (lib/personNotes.ts writes both); empty when it has none. */
  noteBlocks: NoteBlock[];
  starred: boolean;
  rows: EditorRow[];
  /** Their own order of the record. Sent beside the draft, never in it. */
  order: RecordOrder;
}

/** Whether the editor draws from/to date fields for this kind. */
export const hasDates = (kind: PersonDetailKind) =>
  kind === "work" || kind === "school" || kind === "location";

/** Whether the editor draws a label control for this kind (a job has none). */
export const hasLabel = (kind: PersonDetailKind) =>
  !["work", "school", "nickname", "former_name", "location", "to_you"].includes(kind);

let nextKey = 1;
export const newKey = () => nextKey++;

/** A blank row of `kind`. */
export function blankRow(kind: PersonDetailKind): EditorRow {
  return {
    key: newKey(),
    id: null,
    kind,
    label: "",
    value: "",
    title: "",
    department: "",
    when: { ...NO_DATE },
    from: { ...NO_DATE },
    to: { ...NO_DATE },
    isCurrent: false,
    parts: null,
    storedValue: "",
    social: false,
    flat: "",
    storedFrom: null,
    storedTo: null,
    country: null,
    linked: null,
  };
}

/** The model for a stored person; with null, an empty one (Add person). */
export function modelFromPerson(person: Person | null): EditorModel {
  if (!person) {
    return {
      display: "",
      prefix: "",
      given: "",
      middle: "",
      family: "",
      suffix: "",
      born: { ...NO_DATE },
      leap: null,
      metWhere: "",
      met: { ...NO_DATE },
      notes: "",
      noteBlocks: [],
      starred: false,
      rows: [],
      order: recordOrder(null),
    };
  }
  // The same order the record lists them in: by kind in section order, then position.
  const kinds = Object.values(SECTION_KINDS).flat();
  const details = [...person.details].sort(
    (a, b) =>
      kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || a.position - b.position || a.id - b.id,
  );
  return {
    display: person.display_name,
    prefix: person.name_prefix,
    given: person.given_name,
    middle: person.middle_name,
    family: person.family_name,
    suffix: person.name_suffix,
    born: fieldsFromIso(person.birthday),
    leap: isLeapDayBirthday(person.birthday) ? person.leap_day : null,
    metWhere: person.met_where,
    met: fieldsFromIso(person.met_on),
    notes: person.notes,
    noteBlocks: person.note_blocks ?? [],
    starred: person.starred,
    order: recordOrder(person.order),
    rows: details.map((d) => {
      const parts = d.parts ?? null;
      const social = d.kind === "web" && isSocial(d.label, d.value);
      return {
        key: newKey(),
        id: d.id,
        kind: d.kind,
        label: d.label,
        value: social ? shownName(networkOf(d.label, d.value), d.value) : d.value,
        social,
        title: parts?.title ?? parts?.field ?? "",
        department: parts?.department ?? "",
        when: d.kind === "date" ? fieldsFromIso(d.value) : { ...NO_DATE },
        from: fieldsFromIso(d.from_date),
        to: fieldsFromIso(d.to_date),
        isCurrent: d.is_current,
        parts,
        storedValue: d.value,
        flat: d.kind === "address" ? (parts?.extended ?? "") : "",
        storedFrom: d.from_date,
        storedTo: d.to_date,
        country: null,
        linked: d.linked?.id ?? null,
      };
    }),
  };
}

// --- validation ----------------------------------------------------------------------------------------

/** Plain-words problems, by where they show: a field name (`given`, `born`, `notes`, `who`, `details`)
 *  or `row:<key>:<field>` (`value`, `label`, `title`, `department`, `when`, `from`, `to`). */
export type Problems = Record<string, string>;

const chars = (s: string) => [...s].length;
const bytes = (s: string) => new TextEncoder().encode(s).length;

/** The mode each of a row's date fields takes. */
const WHEN_MODE: DateMode = "any";
const SPAN_MODE: DateMode = "dated";

/** The first thing wrong with each field, in words the person can act on. Empty when the model can
 *  be saved. A blank row is not a problem: it is dropped, as the backend drops it. */
export function validateModel(model: EditorModel): Problems {
  const out: Problems = {};
  const single = (key: string, what: string, text: string) => {
    const n = chars(text.trim());
    if (n > VALUE_MAX)
      out[key] = say("The {what} is too long ({n} of {max} characters allowed).", {
        what,
        n: formatNumber(n),
        max: formatNumber(VALUE_MAX),
      });
  };
  single("display", say("name"), model.display);
  single("prefix", say("name prefix"), model.prefix);
  single("given", say("given name"), model.given);
  single("middle", say("middle name"), model.middle);
  single("family", say("family name"), model.family);
  single("suffix", say("name suffix"), model.suffix);
  single("metWhere", say("place you met"), model.metWhere);
  const notesBytes = bytes(model.notes);
  if (notesBytes > NOTES_MAX)
    out.notes = say("The notes are too long ({n} of {max} bytes allowed).", {
      n: formatNumber(notesBytes),
      max: formatNumber(NOTES_MAX),
    });

  const born = isoFromFields(model.born, "born");
  if (born.error) out.born = born.error;
  // A 29 February birthday must say which day to mark in other years, so the strip and the age
  // never guess (E22). Only asked while the fields read 29 February; a date that fails above
  // says that first.
  else if (readsLeapDay(model.born) && model.leap === null) out.leap = LEAP_DAY_NEEDED;
  const met = isoFromFields(model.met, "dated");
  if (met.error) out.met = met.error;

  const kept = model.rows.filter((r) => !isBlank(r));
  if (kept.length > DETAILS_MAX)
    out.details = say("A person can hold up to {detailsmax} details.", { detailsmax: DETAILS_MAX });
  for (const r of model.rows) {
    const at = (field: string) => `row:${r.key}:${field}`;
    if (r.kind === "date") {
      const when = isoFromFields(r.when, WHEN_MODE);
      if (when.error) out[at("when")] = when.error;
    } else {
      single(at("value"), say("value"), r.value);
      // A row with no main text is dropped on save, and with it the job title, dates and the rest
      // the person typed beside it: say so, rather than close the dialog as if they were kept.
      if (r.value.trim() === "" && !out[at("value")] && holdsMore(r))
        out[at("value")] =
          r.kind === "work"
            ? say("Add the company, or remove this row.")
            : r.kind === "school"
              ? say("Add the school, or remove this row.")
              : r.kind === "address"
                ? say("Add the address, or remove this row.")
                : say("Add the place, or remove this row.");
    }
    if (hasLabel(r.kind)) single(at("label"), say("label"), r.label);
    single(at("title"), r.kind === "school" ? say("field of study") : say("job title"), r.title);
    single(at("department"), say("department"), r.department);
    if (hasDates(r.kind)) {
      const from = isoFromFields(r.from, SPAN_MODE);
      if (from.error) out[at("from")] = from.error;
      if (r.kind !== "location") {
        const to = isoFromFields(r.to, SPAN_MODE);
        if (to.error) out[at("to")] = to.error;
      }
    }
  }

  const callable =
    model.display.trim() ||
    model.prefix.trim() ||
    model.given.trim() ||
    model.middle.trim() ||
    model.family.trim() ||
    model.suffix.trim() ||
    kept.some((r) => ["nickname", "work", "email", "phone"].includes(r.kind));
  if (!callable) out.who = say("Give them a name, an email or a phone number.");
  return out;
}

/** Whether a job, school or place row with no main text still holds something typed beside it. */
function holdsMore(r: EditorRow): boolean {
  const any = (f: DateFields) =>
    f.day.trim() !== "" || f.month.trim() !== "" || f.year.trim() !== "";
  if (r.kind === "location") return any(r.from);
  if (r.kind === "address") return r.flat.trim() !== "";
  if (r.kind !== "work" && r.kind !== "school") return false;
  return (
    r.title.trim() !== "" || r.department.trim() !== "" || any(r.from) || any(r.to) || r.isCurrent
  );
}

/** A row with nothing in its value: dropped on save, like the backend does. */
export function isBlank(r: EditorRow): boolean {
  if (r.kind === "date") {
    const w = r.when;
    return w.day.trim() === "" && w.month.trim() === "" && w.year.trim() === "";
  }
  return r.value.trim() === "";
}

// --- to a draft ------------------------------------------------------------------------------------------

function draftOf(r: EditorRow): PersonDetailDraft {
  let value = r.social ? socialValue(r.label, r.value, r.storedValue) : r.value;
  if (r.kind === "date") value = isoFromFields(r.when, WHEN_MODE).iso ?? "";

  let parts: Record<string, string> | null = r.parts;
  if (r.kind === "work" || r.kind === "school") {
    const next: Record<string, string> = { ...(r.parts ?? {}) };
    const key = r.kind === "school" ? "field" : "title";
    // Set what is typed; take out what was cleared, so an emptied field is gone, not kept.
    for (const [k, v] of [
      [key, r.title.trim()],
      ...(r.kind === "work" ? ([["department", r.department.trim()]] as const) : []),
    ]) {
      if (v) next[k] = v;
      else delete next[k];
    }
    parts = Object.keys(next).length > 0 ? next : null;
  } else if (r.kind === "address") {
    if (parts !== null && value.trim() !== r.storedValue.trim()) {
      // The structured parts describe the text they were read from. Once the text is edited they no
      // longer do, and the text is the person's own: it stands alone.
      parts = null;
    } else if (parts !== null) {
      // Untouched text: the flat field is the `extended` part. Rust composes the text again when it
      // changed (the stored text never depends on the page).
      const next = { ...parts };
      if (r.flat.trim()) next.extended = r.flat.trim();
      else delete next.extended;
      parts = next;
    } else {
      // Free text: the flat is a line of its own after the first one, and the address stays text.
      value = insertFlatLine(value, r.flat);
    }
  }

  const spans = hasDates(r.kind);
  const from = spans ? isoFromFields(r.from, SPAN_MODE).iso : r.storedFrom;
  const to = r.kind === "location" || !spans ? r.storedTo : isoFromFields(r.to, SPAN_MODE).iso;
  let label = hasLabel(r.kind) ? r.label.trim() : r.label;
  // A new or changed one only: a row left as it was stays as its address book wrote it.
  if (r.social && label === "" && value !== r.storedValue) label = siteName(value) ?? "";
  return {
    id: r.id,
    kind: r.kind,
    label,
    value,
    parts,
    from_date: from,
    to_date: to,
    is_current: r.isCurrent,
    linked: r.linked,
  };
}

/** The draft to send: the whole record, blank rows dropped, rows in the order the editor shows
 *  them (the backend numbers each kind's rows from 0 in that order). Call after `validateModel`
 *  came back empty. */
export function modelToDraft(model: EditorModel): PersonDraft {
  const birthday = isoFromFields(model.born, "born").iso;
  return {
    display_name: model.display.trim(),
    given_name: model.given,
    middle_name: model.middle,
    family_name: model.family,
    name_prefix: model.prefix,
    name_suffix: model.suffix,
    birthday,
    leap_day: isLeapDayBirthday(birthday) ? model.leap : null,
    met_where: model.metWhere,
    met_on: isoFromFields(model.met, "dated").iso,
    notes: model.notes,
    note_blocks: model.noteBlocks,
    starred: model.starred,
    details: model.rows.filter((r) => !isBlank(r)).map(draftOf),
  };
}

/** A section's rows as the editor draws them: grouped by kind in the section's order (the person's
 *  own, `order`), each kind in the order the rows are held in, which a save numbers. */
export function rowsOfSection(
  rows: readonly EditorRow[],
  id: SectionId,
  order: RecordOrder = recordOrder(null),
): EditorRow[] {
  if (id === "social") return rows.filter((r) => r.social);
  return sectionKinds(id, order).flatMap((k) => rows.filter((r) => r.kind === k && !r.social));
}

/** Whether two rows are neighbours in the editor: the same kind, under the same heading. */
export const sameGroup = (a: EditorRow, b: EditorRow) => a.kind === b.kind && a.social === b.social;

/** Swap a row with the next one of its own kind (`by` -1 up, +1 down). This is the order that is
 *  stored with the value (the first email is the primary one); a row at the end of its kind stays
 *  put here, and [`stepRow`] moves its whole group. */
export function moveRow(rows: readonly EditorRow[], key: number, by: -1 | 1): EditorRow[] {
  const next = [...rows];
  const i = next.findIndex((r) => r.key === key);
  if (i < 0) return next;
  let j = i + by;
  while (j >= 0 && j < next.length && !sameGroup(next[j], next[i])) j += by;
  if (j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** What an arrow on a row does: move the row among its own kind, move its whole kind past the
 *  next one in its section (`group`, that section's new order), or nothing (null: it is at the
 *  end). */
export function stepRow(
  model: Pick<EditorModel, "rows" | "order">,
  key: number,
  by: -1 | 1,
): { rows: EditorRow[] } | { section: GroupedSection; group: PersonDetailKind[] } | null {
  const row = model.rows.find((r) => r.key === key);
  if (!row) return null;
  const own = model.rows.filter((r) => sameGroup(r, row));
  if (own[own.indexOf(row) + by]) return { rows: moveRow(model.rows, key, by) };
  const section = sectionOfKind(row.kind);
  if (row.social || !isGrouped(section)) return null;
  const held = model.order[section];
  const shown = rowsOfSection(model.rows, section, model.order).map((r) => r.kind);
  const next = movePast(held, row.kind, by, shown, SECTION_KINDS[section]);
  return next.join() === held.join() ? null : { section, group: next };
}

/** Whether two models hold the same edits (is there anything to lose by closing?). */
export function sameModel(a: EditorModel, b: EditorModel): boolean {
  // `key` is only local identity: two models with the same edits differ in it by construction.
  const flat = (m: EditorModel) =>
    JSON.stringify({ ...m, rows: m.rows.map((r) => ({ ...r, key: 0 })) });
  return flat(a) === flat(b);
}
