// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words for where a person's details are stored. What is where is worked out in Rust, from the copy
// PM and each account last agreed on (`contacts_sync/stored_where.rs`); this only says it. A thing that is
// in every linked place says nothing, only linked places are ever named, and nothing is said to be on its
// way unless PM will send it.

import { providerName } from "./contactsProvider";
import type { DateFields } from "./partialDate";
import type { EditorModel } from "./personDraft";
import { SECTION_KINDS, type SectionId } from "./personRecord";
import type {
  Person,
  PersonDetailKind,
  StoredAccount,
  StoredAt,
  StoredField,
  StoredThing,
  StoredWhere,
} from "./types";
import { say, sayQuoted, sayCommas, sayCount, sayEither, sayList } from "../kit/lib/words";

/** What a read came back with, or null when it isn't an answer. */
export function asStoredWhere(value: unknown): StoredWhere | null {
  const v = value as StoredWhere | null;
  const lists = v !== null && typeof v === "object" ? [v.accounts, v.places, v.things] : [null];
  return lists.every(Array.isArray) ? v : null;
}

const list = (names: readonly string[], word: "and" | "or" = "and") =>
  word === "and" ? sayList(names) : sayEither(names);

const inPmAnd = (names: readonly string[]) => list(["PM", ...names]);

/** "Google", or "Google (ada@example.org)" when two Google accounts are linked. */
export function placeName(
  accounts: readonly StoredAccount[],
  p: { provider: string; account: string },
): string {
  const several = accounts.filter((a) => a.provider === p.provider).length > 1;
  return several ? `${providerName(p.provider)} (${p.account})` : providerName(p.provider);
}

const LACKS: Record<StoredAt["lacks"][number], string> = {
  dates: say("its dates"),
  date: say("one of its dates"),
  label: say("its label"),
  parts: say("some of its parts"),
};

/** Where one thing is, or null when it is in every linked place: "Only in PM", "In PM and Google, not
 *  iCloud", "Waiting to go to Google". */
export function thingWords(stored: StoredWhere, thing: StoredThing): string | null {
  const at = thing.at.flatMap((a, i) => {
    const place = stored.places[i];
    return place ? [{ ...a, name: placeName(stored.accounts, place) }] : [];
  });
  const names = (...states: StoredAt["state"][]) =>
    at.filter((a) => states.includes(a.state)).map((a) => a.name);
  const there = names("same", "partly");
  const not = names("not_there");
  const waiting = names("waiting");
  const unheard = names("unheard");
  const asked = names("asked");

  const said: string[] = [];
  if (not.length > 0) {
    // "Only in PM" is for when no other copy can have it: not one PM can't vouch for either.
    const only =
      there.length === 0 && !stored.elsewhere && names("unheard", "asked", "apart").length === 0;
    said.push(
      only
        ? say("Only in PM")
        : say("In {there}, not {not}", { there: inPmAnd(there), not: list(not, "or") }),
    );
  } else if (there.length > 0 && waiting.length + unheard.length + asked.length > 0) {
    said.push(say("In {there}", { there: inPmAnd(there) }));
  }
  if (waiting.length > 0) said.push(say("Waiting to go to {waiting}", { waiting: list(waiting) }));
  if (unheard.length > 0)
    said.push(say("Sent to {unheard}, no answer yet", { unheard: list(unheard) }));
  if (asked.length > 0)
    said.push(
      say("Waiting for your answer about {asked} in Changes to check", { asked: list(asked) }),
    );
  for (const a of at) {
    if (a.state === "partly") {
      said.push(
        say("{name} has it without {list}", {
          name: a.name,
          list: list(a.lacks.map((l) => LACKS[l])),
        }),
      );
    }
    if (a.state === "not_there" && a.other) {
      said.push(
        thing.field === "label"
          ? say("{name} has it under its old name", { name: a.name })
          : say("{name} has a different one", { name: a.name }),
      );
    }
  }
  return said.length > 0 ? said.join(". ") : null;
}

/** The note beside one thing of the record, or null when there is nothing to say. */
export function noteOn(
  stored: StoredWhere | null,
  field: StoredField,
  id: number | null = null,
): string | null {
  const thing = stored?.things.find((t) => t.field === field && t.id === id);
  return stored && thing ? thingWords(stored, thing) : null;
}

/** Whether PM alone has the person: they were never in a linked account, haven't been sent to one yet, or
 *  were deleted there. */
const onlyInPm = (stored: StoredWhere) => stored.places.length === 0 && !stored.elsewhere;

/** The note on what is PM's own (where you met, the timeline, projects). None when no account is linked,
 *  and none for someone only PM has: the closing line says it all for them. */
export const ownNote = (stored: StoredWhere | null): string | null =>
  stored && stored.accounts.length > 0 && !onlyInPm(stored) ? say("Only in PM") : null;

/** Whether the person has anything under PM's own headings, which each say so for themselves. Where you
 *  met has no heading on your own record. */
export const hasOwnThings = (p: Person): boolean =>
  (!p.is_me && (p.met_where.trim() !== "" || !!p.met_on)) ||
  p.leap_day !== null ||
  p.projects.length > 0 ||
  p.timeline.entries.length > 0 ||
  p.details.some((d) => d.kind === "location" || !!d.place || (d.kind === "to_you" && !p.is_me));

/** Said once for the labels, for accounts whose lists are left alone or were copied once. */
export function labelsApartWords(stored: StoredWhere | null, person: Person): string | null {
  if (!stored || person.labels.length === 0) return null;
  const apart = stored.places.filter((p) => !p.labels);
  if (apart.length === 0) return null;
  return say("Labels aren't kept in step with {list}", {
    list: list(
      apart.map((p) => placeName(stored.accounts, p)),
      "or",
    ),
  });
}

/** The line near Sources that says the rest: "Everything else here is in PM, Google and iCloud." Null
 *  when no account is linked, or when all PM knows of is a copy it can't vouch for. */
export function closingWords(stored: StoredWhere | null, person: Person): string | null {
  if (!stored || stored.accounts.length === 0) return null;
  if (onlyInPm(stored)) return say("Everything here is only in PM.");
  if (stored.places.length === 0) return null;
  const noted =
    stored.things.length > 0 || hasOwnThings(person) || labelsApartWords(stored, person) !== null;
  const names = stored.places.map((p) => placeName(stored.accounts, p));
  const asOf = stored.places.every((p) => p.current) ? "" : say(", as PM last read it");
  return noted
    ? say("Everything else here is in {names}{asOf}.", { names: inPmAnd(names), asOf })
    : say("Everything here is in {names}{asOf}.", { names: inPmAnd(names), asOf });
}

// --- the header ----------------------------------------------------------------------------------------

/** A note after "Star: ", where only a place's own name keeps its capital. */
const afterColon = (note: string) =>
  /^(In|Only|Waiting|Sent) /.test(note) ? note[0].toLowerCase() + note.slice(1) : note;

/** Before a label's name, until {@link together} says what it is. */
const LABEL = "label ";

/** Several labels are named as one thing: "labels “Tea” and “Work”". They stand last. */
function together(whats: readonly string[]): string[] {
  const labels = whats.filter((w) => w.startsWith(LABEL)).map((w) => w.slice(LABEL.length));
  if (labels.length === 0) return [...whats];
  const named =
    labels.length === 1
      ? say("label {name}", { name: labels[0] })
      : say("labels {names}", { names: list(labels) });
  return [...whats.filter((w) => !w.startsWith(LABEL)), named];
}

/** The notes on what the header shows (the name, other names, the star, the labels), one line for all
 *  that stand alike: "Star, label “Friends”: in PM and Google, not iCloud". */
export function headerNotes(stored: StoredWhere | null, person: Person): string[] {
  if (!stored) return [];
  const details = (kind: PersonDetailKind, word: string) =>
    person.details
      .filter((d) => d.kind === kind)
      .map((d) => [`${word} ${sayQuoted(d.value)}`, noteOn(stored, "detail", d.id)] as const);
  const all = [
    [say("name"), noteOn(stored, "name")] as const,
    [say("the name shown"), noteOn(stored, "shown_name")] as const,
    ...details("nickname", say("nickname")),
    ...details("former_name", say("former name")),
    [say("star"), noteOn(stored, "star")] as const,
    ...person.labels.map(
      (l) => [LABEL + sayQuoted(l.name), noteOn(stored, "label", l.id)] as const,
    ),
  ];
  const alike = new Map<string, string[]>();
  for (const [what, note] of all) {
    if (note !== null) alike.set(note, [...(alike.get(note) ?? []), what]);
  }
  const lines = [...alike].map(([note, whats]) => {
    const what = sayCommas(together(whats));
    return `${what[0].toUpperCase()}${what.slice(1)}: ${afterColon(note)}`;
  });
  const apart = labelsApartWords(stored, person);
  return apart ? [...lines, apart] : lines;
}

// --- the editor ------------------------------------------------------------------------------------------

/** What an account may have no box for, in the words of "has no place for …". */
const BOXES = {
  school: say("schools"),
  former_name: say("former names"),
  custom: say("custom fields"),
  location: say("“Where they are now”"),
  to_you: say("“Relation to you”"),
  met: say("where and when you met"),
  work_dates: say("the dates of a job"),
} as const;
export type Box = keyof typeof BOXES;

/** What an editor section holds of those now: a row of the kind (a blank one too, so it is said before
 *  anything is typed), a job with a date, or where you met. */
export function boxesIn(model: EditorModel, section: SectionId): Box[] {
  const typed = (d: DateFields) => [d.day, d.month, d.year].some((t) => t.trim() !== "");
  if (section === "met") return model.metWhere.trim() !== "" || typed(model.met) ? ["met"] : [];
  const kinds: readonly PersonDetailKind[] = SECTION_KINDS[section];
  const rows = model.rows.filter((r) => kinds.includes(r.kind));
  const dated = rows.some((r) => r.kind === "work" && (typed(r.from) || typed(r.to)));
  return (Object.keys(BOXES) as Box[]).filter((box) =>
    box === "work_dates" ? dated : rows.some((r) => r.kind === box),
  );
}

/** "iCloud has no place for schools; this stays in PM and Google." `into` are the linked accounts the
 *  person is in, or is being added to; one PM isn't sending to is no place a new thing would go. */
export function noBoxWords(
  linked: readonly StoredAccount[],
  into: readonly { provider: string; account: string }[],
  box: Box,
  isMe = false,
): string | null {
  const theirs = linked.filter((a) =>
    into.some((i) => i.provider === a.provider && i.account === a.account),
  );
  const without = theirs.filter((a) => a.no_box.includes(box));
  if (without.length === 0) return null;
  const names = (accounts: StoredAccount[]) => accounts.map((a) => placeName(linked, a));
  const stays = theirs.filter((a) => a.sends && !without.includes(a));
  const what = isMe && box === "location" ? say("“Where you are now”") : BOXES[box];
  return sayCount(
    without.length,
    "{accounts} has no place for {what}; this stays in {places}.",
    "{accounts} have no place for {what}; this stays in {places}.",
    { accounts: list(names(without)), what, places: inPmAnd(names(stays)) },
  );
}
