// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who knows whom in the address book, as a mod's page sees it (#1406, mod API 1.14): the names, the
// shapes and the strict reader. First-party only, and outside the mod API's stability promise.
// `tests/people-relations-fixtures.json` holds the examples that the reader here and PM's Rust side
// (`src-tauri/src/mods/api/relation_calls.rs`) must both agree with.
//
// The reader throws on anything but the shape written here, so a PM that answers something else is an
// error at the call; a field it doesn't know is left out, because a later PM may add one.
//
// Names, labels and words are other people's. Draw them as plain text, never as HTML or Markdown, and keep
// none of them: PM answers afresh each time, so that nothing is left behind when a person goes.

/** Only a first-party mod may ask for it, and one that does may ask for `storage` and `ui.tab` beside it and
 *  nothing else. */
export const RELATIONS_PERMISSION = "people.relations";

export const RELATION_CALL = {
  relations: "people.relations",
  /** `{ person }`, `{ opened: true }`: PM's People tab, on that person. Somebody who has gone isn't an error:
   *  the tab is simply open. */
  openContact: "ui.openContact",
} as const;

/** `people.relationsChanged`: ask again. It says nothing of who changed. */
export const RELATION_EVENT = { changed: "people.relationsChanged" } as const;

/** The most people one answer carries. */
export const PEOPLE_PER_PAGE = 500;

/** One relation written on somebody's record: to one of the person's contacts, by the key of their own row,
 *  or to a name that is only typed. */
export type Relation = {
  /** What the other one is to them: "Sister". Empty when nobody gave a word for it. */
  word: string;
} & ({ person: string; name: null } | { person: null; name: string });

/** Somebody who has a relation or is one. */
export interface RelatedPerson {
  /** For `ui.openContact`, and what a relation points at. Means nothing outside this vault. */
  person: string;
  name: string;
  /** The user's own record. */
  me: boolean;
  /** What they are to the user, as PM stores it: "close friend", or a word of the user's own. */
  toYou: string[];
  /** Their labels, each by its whole path. */
  labels: string[];
  relations: Relation[];
}

/** `people.relations({ cursor? })`. A relation can point at somebody on another page. */
export interface RelationsPage {
  people: RelatedPerson[];
  /** Send it back as `cursor` for the next page; null on the last one. */
  next: string | null;
  /** How many contacts are on no page, because nothing says who they are to anybody. */
  others: number;
}

/** PM answered, but not in the shape above. Its text repeats nothing of the answer. */
export class RelationAnswerError extends Error {
  constructor() {
    super("PM's answer to people.relations wasn't in the shape it promises");
    this.name = "RelationAnswerError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const areTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((one) => typeof one === "string");

function readRelation(raw: unknown): Relation {
  if (isRecord(raw) && typeof raw.word === "string") {
    const { word, person, name } = raw;
    if (isId(person) && name === null) return { word, person, name };
    if (person === null && typeof name === "string") return { word, person, name };
  }
  throw new RelationAnswerError();
}

function readPerson(raw: unknown): RelatedPerson {
  if (
    !isRecord(raw) ||
    !isId(raw.person) ||
    !isId(raw.name) ||
    typeof raw.me !== "boolean" ||
    !areTexts(raw.toYou) ||
    !areTexts(raw.labels) ||
    !Array.isArray(raw.relations)
  ) {
    throw new RelationAnswerError();
  }
  const { person, name, me, toYou, labels } = raw;
  return { person, name, me, toYou, labels, relations: raw.relations.map(readRelation) };
}

/** `people.relations`'s answer. */
export function readRelationsPage(value: unknown): RelationsPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.people) ||
    value.people.length > PEOPLE_PER_PAGE ||
    (value.next !== null && !isId(value.next)) ||
    typeof value.others !== "number" ||
    !Number.isSafeInteger(value.others) ||
    value.others < 0
  ) {
    throw new RelationAnswerError();
  }
  return { people: value.people.map(readPerson), next: value.next, others: value.others };
}
