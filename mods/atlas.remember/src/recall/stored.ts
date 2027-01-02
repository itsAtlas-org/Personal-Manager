// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading back what PM's storage holds. It can be from another version of Remember, or from a backup that was changed,
// so nothing in it is trusted: one thing in it that isn't as written here makes the whole of it "unreadable", and the
// store then leaves it alone. Dropping only the bad item would lose it at the next save.
//
// The keys, and why there are several (`keep.ts` puts them together): PM takes at most 1 MiB in one, and an answer should
// write little.
// - `sets`: every set, with its day, and how many parts there are.
// - `cards-1`, `cards-2` and so on: what is in the sets. PM's assistant may read these and the sets.
// - `private-recall-1` and so on, beside them: when each question comes and how well it sits. Numbers, which would only
//   take room from what the assistant can use: it reads no key whose name begins with `private-`
//   (src-tauri/src/assistant/mod_data.rs).
// - `private-people`: whoever is in a set, known there by the set's id alone.
// - `settings`.
// Remember 1.2 and before kept the cards in `sets`, with what was learnt. That is read too, and written in the new way.

import { readPeoplePicked } from "../../../../src/kit/peoplePick";
import { isoToDate } from "../../../../src/kit/lib/dateField";
import { tidyLine, tidyText } from "./line";
import { gapNumbers } from "./gaps";
import {
  waysOf,
  type Ask,
  type AskKind,
  type Asks,
  type Box,
  type By,
  type Deck,
  type EventLink,
  type Item,
  type Person,
  type Trace,
  type When,
} from "./types";

export type Read<T> = { kind: "none" } | { kind: "ok"; value: T } | { kind: "unreadable" };

export const TITLE_MOST = 120;
export const FRONT_MOST = 1000;
export const BACK_MOST = 4000;
export const NOTE_MOST = 300;
export const HOOK_MOST = 1000;
export const PLACE_MOST = 120;
export const STEPS_MOST = 30;
export const STEP_MOST = 300;
export const BOXES_MOST = 40;
/** In one set, and in all of them: enough for the big decks people share, and few enough to stay quick. */
export const ITEMS_MOST = 10_000;
export const ALL_MOST = 30_000;
export const DECKS_MOST = 300;
/** How many that were never asked come on one day, unless the person says otherwise. */
export const PER_DAY = 20;
export const PER_DAY_MOST = 500;

/** A set without what is in it, as it is stored. */
export type Shelf = Omit<Deck, "items">;
/** What is in a set, but for the people. */
export type Kept = Exclude<Item, Person> & { deck: string };
export type Placed = Person & { deck: string };

const KIND = /^(?:who|name|birthday|back|front|when|steps|(?:gap|box)-\d{1,3})$/;
const isKind = (kind: string): kind is AskKind => KIND.test(kind);

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** What isn't as it should be. Never leaves this file. */
class Odd extends Error {}
const odd = (): never => {
  throw new Odd();
};

const fields = (v: unknown): Fields => (isFields(v) ? v : odd());
const list = (v: unknown, most: number): unknown[] =>
  Array.isArray(v) && v.length <= most ? v : odd();
const flag = (v: unknown): boolean => (typeof v === "boolean" ? v : odd());
const number = (v: unknown, least: number, most: number): number =>
  typeof v === "number" && v >= least && v <= most ? v : odd();
const line = (v: unknown, most: number): string => {
  const text = typeof v === "string" ? tidyLine(v, most) : "";
  return text === "" ? odd() : text;
};
const text = (v: unknown, most: number): string =>
  typeof v === "string" ? tidyText(v, most) : odd();
const idOf = (v: unknown): string =>
  typeof v === "string" && /^[a-z0-9-]{1,64}$/.test(v) ? v : odd();
const orNull = <T>(v: unknown, read: (v: unknown) => T): T | null => (v === null ? null : read(v));
const time = (v: unknown): number => {
  const at = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(at) ? odd() : at;
};
const day = (v: unknown): string => (typeof v === "string" && isoToDate(v) ? v : odd());

/** A day, or a month and a day. A leap year, so that 29 February is one. */
export const isOn = (v: unknown): v is string =>
  typeof v === "string" &&
  (isoToDate(v) !== null || (/^--\d{2}-\d{2}$/.test(v) && isoToDate(`2000${v.slice(1)}`) !== null));

const traceIn = (v: unknown): Trace => {
  const { stability, difficulty, last, first } = fields(v);
  return {
    stability: number(stability, 0.001, 36500),
    difficulty: number(difficulty, 1, 10),
    last: time(last),
    first: time(first ?? last),
  };
};

const askIn = (v: unknown): Ask => {
  const { step, due, moved, trace, missed } = fields(v);
  return {
    step: number(step, 0, 9),
    due: time(due),
    moved: orNull(moved, time),
    trace: orNull(trace, traceIn),
    missed: number(missed ?? 0, 0, 1_000_000),
  };
};

const asksIn = (v: unknown): Asks =>
  Object.fromEntries(
    Object.entries(fields(v)).map(([kind, ask]) => (isKind(kind) ? [kind, askIn(ask)] : odd())),
  );

const linkIn = (v: unknown): EventLink => {
  const { uid, start } = fields(v);
  return { uid: line(uid, 512), start: line(start, 64) };
};

const whenIn = (v: unknown): When => {
  const { start, allDay } = fields(v);
  time(start);
  return { start: start as string, allDay: flag(allDay) };
};

const byIn = (v: unknown): By => (v === "person" || v === "assistant" ? v : odd());

/** Since when it is there. What is from before this was kept is due since its first question was. */
const addedIn = (v: unknown, asks: Asks): number =>
  v === undefined ? Math.min(Date.now(), ...waysOf(asks).map(([, { due }]) => due)) : time(v);

const baseIn = ({ id, by, stopped, asks, added }: Fields) => {
  const learnt = asks === undefined ? {} : asksIn(asks);
  return {
    id: idOf(id),
    by: byIn(by),
    stopped: flag(stopped),
    added: addedIn(added, learnt),
    asks: learnt,
  };
};

const pictureIn = (v: unknown): string | null => orNull(v ?? null, idOf);
const maybe = (v: unknown, most: number): string => (v === undefined ? "" : text(v, most));

const share = (v: unknown): number => number(v, 0, 1);
const boxIn = (v: unknown): Box => {
  const { n, x, y, w, h, label } = fields(v);
  return {
    n: number(n, 1, 999),
    x: share(x),
    y: share(y),
    w: share(w),
    h: share(h),
    label: text(label, STEP_MOST),
  };
};

const gapsIn = (v: unknown): string => {
  const said = text(v, BACK_MOST);
  return gapNumbers(said).length === 0 ? odd() : said;
};

function itemIn(v: unknown): Exclude<Item, Person> {
  const raw = fields(v);
  const base = baseIn(raw);
  switch (raw.kind) {
    case "point": {
      const point = {
        kind: "point" as const,
        ...base,
        front: text(raw.front, FRONT_MOST),
        back: text(raw.back, BACK_MOST),
        both: raw.both === undefined ? false : flag(raw.both),
        hook: maybe(raw.hook, HOOK_MOST),
        place: maybe(raw.place, PLACE_MOST),
        frontPicture: pictureIn(raw.frontPicture),
        backPicture: pictureIn(raw.backPicture),
      };
      return point.front === "" && point.frontPicture === null ? odd() : point;
    }
    case "date":
      return {
        kind: "date",
        ...base,
        what: line(raw.what, FRONT_MOST),
        on: isOn(raw.on) ? raw.on : odd(),
        yearly: flag(raw.yearly),
        link: orNull(raw.link, linkIn),
        seen: orNull(raw.seen, day),
      };
    case "gap":
      return {
        kind: "gap",
        ...base,
        text: gapsIn(raw.text),
        hook: text(raw.hook, HOOK_MOST),
        picture: pictureIn(raw.picture),
      };
    case "steps":
      return {
        kind: "steps",
        ...base,
        front: line(raw.front, FRONT_MOST),
        steps: list(raw.steps, STEPS_MOST).map((step) => line(step, STEP_MOST)),
        hook: text(raw.hook, HOOK_MOST),
      };
    case "hidden": {
      const boxes = list(raw.boxes, BOXES_MOST).map(boxIn);
      oneOfEach(boxes.map(({ n }) => String(n)));
      return {
        kind: "hidden",
        ...base,
        title: text(raw.title, FRONT_MOST),
        picture: idOf(raw.picture),
        boxes,
        all: flag(raw.all),
        hook: text(raw.hook, HOOK_MOST),
      };
    }
    default:
      return odd();
  }
}

const keptIn = (v: unknown): Kept => ({ ...itemIn(v), deck: idOf(fields(v).deck) });

function shelfIn(v: unknown): Shelf {
  const { id, title, when, link, keep, perDay } = fields(v);
  return {
    id: idOf(id),
    title: line(title, TITLE_MOST),
    when: orNull(when, whenIn),
    link: orNull(link, linkIn),
    keep: flag(keep),
    perDay: perDay === undefined ? PER_DAY : number(perDay, 1, PER_DAY_MOST),
  };
}

function personIn(v: unknown): Placed {
  const raw = fields(v);
  // The kit's reader holds the facts to what PM sends. It passes over a kind it doesn't know.
  const [{ key, name, facts }] = readPeoplePicked({ people: [raw], last: true }).people;
  return {
    kind: "person",
    ...baseIn(raw),
    deck: idOf(raw.deck),
    key,
    name: line(name, FRONT_MOST),
    facts,
    note: text(raw.note, NOTE_MOST),
    seen: orNull(raw.seen, day),
  };
}

const oneOfEach = (ids: readonly string[]): void => {
  if (new Set(ids).size !== ids.length) odd();
};

const idsOf = (all: readonly { id: string }[]): string[] => all.map(({ id }) => id);

/** What a stored value holds, read by `one`. */
function read<T>(raw: unknown, one: (v: Fields) => T): Read<T> {
  if (raw === null) return { kind: "none" };
  try {
    return { kind: "ok", value: one(fields(raw)) };
  } catch {
    return { kind: "unreadable" };
  }
}

function listIn<T extends { id: string }>(
  { v, items }: Fields,
  most: number,
  one: (v: unknown) => T,
): T[] {
  if (v !== 1) odd();
  const value = list(items, most).map(one);
  oneOfEach(idsOf(value));
  return value;
}

/** The sets, and in how many parts what is in them is kept. */
export interface Index {
  parts: number;
  decks: Shelf[];
  /** What was kept with the sets before there were parts. */
  old: Kept[];
}
/** As many parts as there can be, each with a key for what is in it and one for what was learnt. */
export const PARTS_MOST = 200;

function indexIn(raw: Fields): Index {
  if (raw.v === 1) {
    const all = list(raw.items, DECKS_MOST);
    const decks = all.map(shelfIn);
    const old = all.flatMap((deck, at) =>
      list(fields(deck).items, ITEMS_MOST).map((item) => ({ ...itemIn(item), deck: decks[at].id })),
    );
    oneOfEach([...idsOf(decks), ...idsOf(old)]);
    return { parts: 0, decks, old };
  }
  if (raw.v !== 2) odd();
  const decks = list(raw.items, DECKS_MOST).map(shelfIn);
  oneOfEach(idsOf(decks));
  const parts = number(raw.parts, 0, PARTS_MOST);
  return Number.isInteger(parts) ? { parts, decks, old: [] } : odd();
}

export const readIndex = (raw: unknown): Read<Index> => read(raw, indexIn);
export const readKept = (raw: unknown): Read<Kept[]> =>
  read(raw, (all) => listIn(all, ITEMS_MOST, keptIn));
export const readPeople = (raw: unknown): Read<Placed[]> =>
  read(raw, (all) => listIn(all, ALL_MOST, personIn));

/** Whether it can be read again once it is kept. For what somebody else's app wrote. */
export const isKeepable = (item: Item): boolean => {
  const { id, asks } = item;
  return (
    readKept(writeKept([{ ...item, deck: "a" } as Kept])).kind === "ok" &&
    readLearnt(writeLearnt([{ id, asks }])).kind === "ok"
  );
};

/** What was learnt of one thing, by its id. */
export interface Learnt {
  id: string;
  asks: Asks;
}

/** Times in seconds, so that a part of a thousand things stays small: step, due, put off to, how often it was forgotten,
 *  and, once it was asked, stability, difficulty, when last and when first. */
function learntIn(v: unknown): Ask {
  const [step, due, moved, missed, stability, difficulty, last, first] = list(v, 8);
  const at = (one: unknown) => number(one, -62_135_596_800, 253_402_300_799) * 1000;
  return {
    step: number(step, 0, 9),
    due: at(due),
    moved: orNull(moved, at),
    missed: number(missed, 0, 1_000_000),
    trace:
      stability === undefined
        ? null
        : {
            stability: number(stability, 0.001, 36500),
            difficulty: number(difficulty, 1, 10),
            last: at(last),
            first: at(first),
          },
  };
}

export const readLearnt = (raw: unknown): Read<Learnt[]> =>
  read(raw, ({ v, asks }) => {
    if (v !== 1) odd();
    return Object.entries(fields(asks)).map(([id, all]) => ({
      id: idOf(id),
      asks: Object.fromEntries(
        Object.entries(fields(all)).map(([kind, ask]) =>
          isKind(kind) ? [kind, learntIn(ask)] : odd(),
        ),
      ),
    }));
  });

export interface Settings {
  choices: boolean;
}

export function readSettings(raw: unknown): Read<Settings> {
  if (raw === null) return { kind: "none" };
  if (!isFields(raw) || raw.v !== 1 || typeof raw.choices !== "boolean") {
    return { kind: "unreadable" };
  }
  return { kind: "ok", value: { choices: raw.choices } };
}

export const writeSettings = (settings: Settings): unknown => ({ v: 1, ...settings });

const iso = (at: number): string => new Date(at).toISOString();

const asksOut = (asks: Asks) =>
  Object.fromEntries(
    waysOf(asks).map(([kind, { step, due, moved, trace, missed }]) => [
      kind,
      {
        step,
        due: iso(due),
        moved: moved === null ? null : iso(moved),
        missed,
        trace: trace === null ? null : { ...trace, last: iso(trace.last), first: iso(trace.first) },
      },
    ]),
  );

export const writeIndex = ({ parts, decks }: Index): unknown => ({ v: 2, parts, items: decks });

/** What was learnt stands in the part beside it. */
const bare = ({ asks, added, ...rest }: Kept) => {
  void asks;
  return { ...rest, added: iso(added) };
};
export const writeKept = (items: readonly Kept[]): unknown => ({ v: 1, items: items.map(bare) });

const seconds = (at: number): number => Math.round(at / 1000);

const learntOut = ({ step, due, moved, missed, trace }: Ask): unknown[] => [
  step,
  seconds(due),
  moved === null ? null : seconds(moved),
  missed,
  ...(trace === null
    ? []
    : [trace.stability, trace.difficulty, seconds(trace.last), seconds(trace.first)]),
];

export const writeLearnt = (learnt: readonly Learnt[]): unknown => ({
  v: 1,
  asks: Object.fromEntries(
    learnt.map(({ id, asks }) => [
      id,
      Object.fromEntries(waysOf(asks).map(([kind, ask]) => [kind, learntOut(ask)])),
    ]),
  ),
});

export const writePeople = (people: readonly Placed[]): unknown => ({
  v: 1,
  items: people.map((person) => ({
    ...person,
    added: iso(person.added),
    asks: asksOut(person.asks),
  })),
});
