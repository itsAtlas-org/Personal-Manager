// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Remember keeps. An item is one thing to remember; it has an id that stays, and says who wrote it. Each way it
// is asked has its own memory, because knowing a name from a face's story is another thing than the other way round.
//
// Times are milliseconds since 1970 here, and ISO texts where they are stored (`stored.ts`).

import type { PickedFact } from "../../../../src/kit/peoplePick";

/** `YYYY-MM-DD`, on this computer's calendar. */
export type Day = string;

/** What FSRS knows of one memory: how long it lasts, how hard it is, and when it was last looked at. */
export interface Trace {
  stability: number;
  difficulty: number;
  last: number;
}

/** One way an item is asked. */
export interface Ask {
  /** How often it was known since it was new or forgotten, up to `EARLY` (timing.ts). */
  step: number;
  due: number;
  /** When somebody said it should come instead, until it is answered. */
  moved: number | null;
  trace: Trace | null;
}

/** `who`: what there is to know of a person. `name`: whose this is. `back`: what a point says. `when`: a date. */
export type AskKind = "who" | "name" | "birthday" | "back" | "when";
export type Asks = Partial<Record<AskKind, Ask>>;

/** Who wrote it: the person, or the assistant, and the person agreed. */
export type By = "person" | "assistant";

/** An event of PM's calendar, which has its own date. */
export interface EventLink {
  uid: string;
  start: string;
}

interface Base {
  id: string;
  by: By;
  /** It stays, but isn't asked any more. */
  stopped: boolean;
  asks: Asks;
}

export interface Person extends Base {
  kind: "person";
  /** The contact's, or null for a guest who isn't in the address book. */
  key: string | null;
  name: string;
  facts: PickedFact[];
  /** What the person wrote about them here. */
  note: string;
  /** The day on which the reminder of a birthday was last put away. */
  seen: Day | null;
}

export interface Point extends Base {
  kind: "point";
  front: string;
  /** Empty for a point of a talk, which is asked by its place. */
  back: string;
}

export interface DateItem extends Base {
  kind: "date";
  what: string;
  /** `YYYY-MM-DD`, or `--MM-DD` for one whose year isn't known. */
  on: string;
  yearly: boolean;
  link: EventLink | null;
  /** The day on which its reminder was last put away. */
  seen: Day | null;
}

export type Item = Person | Point | DateItem;

export interface When {
  /** An ISO time, or a `YYYY-MM-DD` when it is all day. */
  start: string;
  allDay: boolean;
}

/** Things that belong together: for a meeting, a talk, a test, or for good. */
export interface Deck {
  id: string;
  title: string;
  when: When | null;
  link: EventLink | null;
  /** Goes on being asked after its day. */
  keep: boolean;
  items: Item[];
}

/** How it went. */
export type Rating = "no" | "almost" | "knew";

/** An event of `calendar.agenda`. */
export interface Coming {
  uid: string | null;
  title: string;
  start: string;
  allDay: boolean;
  recurring: boolean;
}
