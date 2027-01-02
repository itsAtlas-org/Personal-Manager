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
  /** When it was asked for the first time. */
  first: number;
}

/** One way an item is asked. */
export interface Ask {
  /** How often it was known since it was new or forgotten, up to `EARLY` (timing.ts). */
  step: number;
  due: number;
  /** When somebody said it should come instead, until it is answered. */
  moved: number | null;
  trace: Trace | null;
  /** How often it was forgotten after it had been known. */
  missed: number;
}

/** `who`: what there is to know of a person. `name`: whose this is. `back`: what a point says, and `front` the other way
 *  round. `when`: a date. `steps`: a list in its order. `gap-2`: the gap with that number. `box-2`: what is under that
 *  box of a picture. */
export type AskKind =
  | "who"
  | "name"
  | "birthday"
  | "back"
  | "front"
  | "when"
  | "steps"
  | `gap-${number}`
  | `box-${number}`;
export type Asks = Partial<Record<AskKind, Ask>>;

/** Each way, with what is known of it. */
export const waysOf = (asks: Asks): [AskKind, Ask][] =>
  Object.entries(asks).filter((one): one is [AskKind, Ask] => one[1] !== undefined);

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
  /** When it was added: a question that was never asked is due since then. */
  added: number;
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
  /** It is asked from its answer as well. */
  both: boolean;
  /** What helps it stick: a reason, an example, a silly picture in words. Shown with the answer. */
  hook: string;
  /** Where it stands on a way the person knows by heart. Empty when it is on none. */
  place: string;
  /** Pictures of its two sides, by their ids (`pictures.ts`). */
  frontPicture: string | null;
  backPicture: string | null;
}

/** A sentence with gaps, each asked by itself (`gaps.ts` says how they are written). */
export interface Gap extends Base {
  kind: "gap";
  text: string;
  hook: string;
  picture: string | null;
}

/** Steps in their order, asked as one. */
export interface Steps extends Base {
  kind: "steps";
  front: string;
  steps: string[];
  hook: string;
}

/** A part of a picture, each side as a share of the picture's. */
export interface Box {
  /** Its number in this picture, which stays when others go. */
  n: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** What is under it. Empty when seeing it is the answer. */
  label: string;
}

/** A picture with hidden parts. */
export interface Hidden extends Base {
  kind: "hidden";
  title: string;
  picture: string;
  boxes: Box[];
  /** The other parts stay hidden while one is asked. */
  all: boolean;
  hook: string;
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

export type Item = Person | Point | DateItem | Gap | Steps | Hidden;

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
  /** How many that were never asked come on one day, at most. */
  perDay: number;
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
