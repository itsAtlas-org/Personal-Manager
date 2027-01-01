// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The people somebody picked for a mod in PM's own list (mod API 1.20, `people.pick`): the names, the shapes, the
// strict reader, and how a thing PM knows of somebody is said. First-party only, and outside the mod API's stability
// promise. PM's list says each thing with the same words as the mod, so what is ticked is what is shown later.
//
// The reader throws on anything but the shape written here; a field it doesn't know is left out, because a later PM
// may add one, and so is a thing of a kind it doesn't know.
//
// All of it is other people's. Draw it as plain text, never as HTML or Markdown, and send it nowhere.

import { localFormat, monthAndYear } from "./lib/format";
import { toYouWord } from "./lib/toYouWords";
import { say } from "./lib/words";

export const PEOPLE_PICK_PERMISSION = "people.pick";

/** `{ event?: { uid, start } }`, `{ opened: true }`: PM's own list, with whoever is at that event first. */
export const PICK_PEOPLE_CALL = "ui.pickPeople";

/** To the frame that asked, once the person pressed the button there: `{ people, last }`, in several messages when
 *  there is much to tell. */
export const PEOPLE_PICKED_EVENT = "people.picked";

const KINDS = [
  "work",
  "toYou",
  "relation",
  "relationOf",
  "nickname",
  "met",
  "lastMet",
  "location",
  "school",
  "birthday",
  "notes",
] as const;
export type FactKind = (typeof KINDS)[number];

/** One thing PM knows of somebody. */
export interface PickedFact {
  kind: FactKind;
  /** What a relation is called ("Sister"); empty for the other kinds. */
  label: string;
  /** The company, the other person's name, the place, the words of a note. */
  value: string;
  /** What they do at the work in `value`. */
  title: string | null;
  /** `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or `--MM-DD` for a birthday without its year. */
  on: string | null;
}

export interface PickedPerson {
  /** The same each time for the same contact, and for `ui.openPerson`'s eyes only otherwise. Null for a guest who
   *  isn't in the address book. */
  key: string | null;
  name: string;
  facts: PickedFact[];
}

export interface PeoplePicked {
  people: PickedPerson[];
  /** False while more of the same press is to come. */
  last: boolean;
}

/** PM sent something else. Its text repeats nothing of it. */
export class PeoplePickedError extends Error {
  constructor() {
    super("PM's people.picked wasn't in the shape it promises");
    this.name = "PeoplePickedError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

function readFact(raw: unknown): PickedFact[] {
  if (!isRecord(raw) || typeof raw.kind !== "string") throw new PeoplePickedError();
  const kind = KINDS.find((one) => one === raw.kind);
  if (kind === undefined) return [];
  const { label, value, title, on } = raw;
  if (
    typeof label !== "string" ||
    typeof value !== "string" ||
    !isTextOrNull(title) ||
    !isTextOrNull(on)
  ) {
    throw new PeoplePickedError();
  }
  return [{ kind, label, value, title, on }];
}

function readPerson(raw: unknown): PickedPerson {
  if (
    !isRecord(raw) ||
    !isTextOrNull(raw.key) ||
    raw.key === "" ||
    typeof raw.name !== "string" ||
    raw.name === "" ||
    !Array.isArray(raw.facts)
  ) {
    throw new PeoplePickedError();
  }
  return { key: raw.key, name: raw.name, facts: raw.facts.flatMap(readFact) };
}

/** What `people.picked` carries. */
export function readPeoplePicked(raw: unknown): PeoplePicked {
  if (!isRecord(raw) || !Array.isArray(raw.people) || typeof raw.last !== "boolean") {
    throw new PeoplePickedError();
  }
  return { people: raw.people.map(readPerson), last: raw.last };
}

const dayAndMonth = localFormat({ day: "numeric", month: "long" });
const wholeDay = localFormat({ day: "numeric", month: "long", year: "numeric" });

/** "14 May 1990", "May 1990", "1990" or "14 May"; what isn't a day is said as it is. */
export function partialDay(on: string): string {
  const [, year, month, day] = /^(\d{4}|-)(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(on) ?? [];
  if (year === undefined) return on;
  // A leap year, so that 29 February stays itself.
  const at = new Date(year === "-" ? 2000 : Number(year), Number(month ?? 1) - 1, Number(day ?? 1));
  if (year === "-") return day === undefined ? on : dayAndMonth(at);
  if (month === undefined) return year;
  return day === undefined ? monthAndYear(at) : wholeDay(at);
}

const joined = (...parts: (string | null)[]): string =>
  parts.filter((part) => part !== null && part !== "").join(", ");

const capital = (word: string): string => {
  const [first = "", ...rest] = word.trim();
  return first.toLocaleUpperCase() + rest.join("");
};

/** What a thing is about ("Work"), and what there is to say of it ("Product lead, Fennel Bikes"). */
export function factWords({ kind, label, value, title, on }: PickedFact): {
  about: string;
  said: string;
} {
  const when = on === null ? null : partialDay(on);
  switch (kind) {
    case "work":
      return { about: say("Work"), said: joined(title, value) };
    case "toYou":
      return { about: say("To you"), said: toYouWord(value) };
    case "relation":
      return { about: label === "" ? say("Related to") : capital(label), said: value };
    case "relationOf":
      return {
        about: say("To others"),
        said: say("{relation} of {name}", { relation: capital(label), name: value }),
      };
    case "nickname":
      return { about: say("Also called"), said: value };
    case "met":
      return { about: say("How you met"), said: joined(value, when) };
    case "lastMet":
      return { about: say("You last met"), said: joined(when, value) };
    case "location":
      return {
        about: say("Lives in"),
        said: when === null ? value : say("{place}, since {day}", { place: value, day: when }),
      };
    case "school":
      return { about: say("School"), said: value };
    case "birthday":
      return { about: say("Birthday"), said: when ?? value };
    case "notes":
      return { about: say("Your notes"), said: value };
  }
}
