// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reading back what PM's storage holds. It can be from another version of Remember, or from a backup that was changed,
// so nothing in it is trusted: one thing in it that isn't as written here makes the whole of it "unreadable", and the
// store then leaves it alone. Dropping only the bad item would lose it at the next save.
//
// Three keys: the settings; the sets with their points and dates, which PM's assistant may read; and the people, under a name that
// begins with `private-`, which it may not (src-tauri/src/assistant/mod_data.rs). Whoever is in a set is known there
// by the set's id alone.

import { readPeoplePicked } from "../../../../src/kit/peoplePick";
import { isoToDate } from "../../../../src/kit/lib/dateField";
import { tidyLine, tidyText } from "./line";
import type {
  Ask,
  AskKind,
  Asks,
  By,
  DateItem,
  Deck,
  EventLink,
  Person,
  Point,
  Trace,
  When,
} from "./types";

export type Read<T> = { kind: "none" } | { kind: "ok"; value: T } | { kind: "unreadable" };

export const TITLE_MOST = 120;
/** PM's Focus takes 200 characters, and the longest question has a few words round it. */
export const FRONT_MOST = 160;
export const BACK_MOST = 600;
export const NOTE_MOST = 300;
/** More than anybody learns at once, and few enough to stay quick. */
export const ITEMS_MOST = 400;
export const DECKS_MOST = 200;

/** A set without its people, as it is stored. */
export type Shelved = Omit<Deck, "items"> & { items: (Point | DateItem)[] };
export type Placed = Person & { deck: string };

const KINDS: readonly AskKind[] = ["who", "name", "birthday", "back", "when"];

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
  const { stability, difficulty, last } = fields(v);
  return {
    stability: number(stability, 0.001, 36500),
    difficulty: number(difficulty, 1, 10),
    last: time(last),
  };
};

const askIn = (v: unknown): Ask => {
  const { step, due, moved, trace } = fields(v);
  return {
    step: number(step, 0, 9),
    due: time(due),
    moved: orNull(moved, time),
    trace: orNull(trace, traceIn),
  };
};

const asksIn = (v: unknown): Asks =>
  Object.fromEntries(
    Object.entries(fields(v)).map(([kind, ask]) =>
      KINDS.some((one) => one === kind) ? [kind, askIn(ask)] : odd(),
    ),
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

const baseIn = ({ id, by, stopped, asks }: Fields) => ({
  id: idOf(id),
  by: byIn(by),
  stopped: flag(stopped),
  asks: asksIn(asks),
});

function itemIn(v: unknown): Point | DateItem {
  const raw = fields(v);
  const base = baseIn(raw);
  if (raw.kind === "point") {
    return {
      kind: "point",
      ...base,
      front: line(raw.front, FRONT_MOST),
      back: text(raw.back, BACK_MOST),
    };
  }
  if (raw.kind !== "date") return odd();
  return {
    kind: "date",
    ...base,
    what: line(raw.what, FRONT_MOST),
    on: isOn(raw.on) ? raw.on : odd(),
    yearly: flag(raw.yearly),
    link: orNull(raw.link, linkIn),
    seen: orNull(raw.seen, day),
  };
}

function deckIn(v: unknown): Shelved {
  const { id, title, when, link, keep, items } = fields(v);
  return {
    id: idOf(id),
    title: line(title, TITLE_MOST),
    when: orNull(when, whenIn),
    link: orNull(link, linkIn),
    keep: flag(keep),
    items: list(items, ITEMS_MOST).map(itemIn),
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

/** The list in a stored value, each read by `one`. */
function read<T>(
  raw: unknown,
  most: number,
  one: (v: unknown) => T,
  ids: (all: T[]) => string[],
): Read<T[]> {
  if (raw === null) return { kind: "none" };
  try {
    const { v, items } = fields(raw);
    if (v !== 1) odd();
    const value = list(items, most).map(one);
    oneOfEach(ids(value));
    return { kind: "ok", value };
  } catch {
    return { kind: "unreadable" };
  }
}

export const readDecks = (raw: unknown): Read<Shelved[]> =>
  read(raw, DECKS_MOST, deckIn, (all) =>
    all.flatMap((deck) => [deck.id, ...deck.items.map((item) => item.id)]),
  );

export const readPeople = (raw: unknown): Read<Placed[]> =>
  read(raw, DECKS_MOST * ITEMS_MOST, personIn, (all) => all.map((person) => person.id));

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
    Object.entries(asks).map(([kind, { step, due, moved, trace }]) => [
      kind,
      {
        step,
        due: iso(due),
        moved: moved === null ? null : iso(moved),
        trace: trace === null ? null : { ...trace, last: iso(trace.last) },
      },
    ]),
  );

const itemsOut = <T extends { asks: Asks }>(items: readonly T[]) =>
  items.map((item) => ({ ...item, asks: asksOut(item.asks) }));

export const writeDecks = (decks: readonly Shelved[]): unknown => ({
  v: 1,
  items: decks.map((deck) => ({ ...deck, items: itemsOut(deck.items) })),
});

export const writePeople = (people: readonly Placed[]): unknown => ({
  v: 1,
  items: itemsOut(people),
});
