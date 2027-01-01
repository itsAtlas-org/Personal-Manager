// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The questions. What an item can be asked follows from what is known: somebody without a word about them can't be
// asked for it, and a point of a talk without anything under it is asked by its place.

import { factWords, partialDay } from "../../../../src/kit/peoplePick";
import { say } from "../../../../src/kit/lib/words";
import { birthdayOf } from "./dates";
import { dueAt, fresh, isAsked, startOf, sticks } from "./timing";
import type { Ask, AskKind, Asks, Deck, Item, Person } from "./types";

/** One question of one item. */
export interface Card {
  deck: Deck;
  item: Item;
  kind: AskKind;
}

/** A line of an answer, with what it is about when that needs saying. */
export interface Said {
  about: string | null;
  said: string;
}

export const cardKey = ({ item, kind }: Card): string => `${item.id}:${kind}`;

const toldOf = (person: Person): Said[] => [
  ...person.facts.filter((fact) => fact.kind !== "birthday").map(factWords),
  ...(person.note === "" ? [] : [{ about: null, said: person.note }]),
];

/** The ways this item can be asked. */
export function kindsOf(item: Item): AskKind[] {
  if (item.kind === "point") return ["back"];
  if (item.kind === "date") return ["when"];
  const told = toldOf(item).length > 0;
  return [
    ...(told ? (["who", "name"] as const) : []),
    ...(birthdayOf(item) ? ["birthday" as const] : []),
  ];
}

/** The same item with a memory for each way it can be asked now: what was learnt already stays. */
export function withAsks<T extends Item>(item: T, now: number): T {
  const asks: Asks = {};
  for (const kind of kindsOf(item)) asks[kind] = item.asks[kind] ?? fresh(now);
  return { ...item, asks };
}

export function questionOf({ deck, item, kind }: Card): string {
  if (item.kind === "person") {
    if (kind === "name") return say("Who is this?");
    return kind === "birthday"
      ? say("When is {name}'s birthday?", { name: item.name })
      : say("Who is {name}?", { name: item.name });
  }
  if (item.kind === "date") return say("When is it: {what}?", { what: item.what });
  if (item.back !== "") return item.front;
  const before = deck.items[deck.items.findIndex((one) => one.id === item.id) - 1];
  return before?.kind === "point"
    ? say("What comes after “{point}”?", { point: before.front })
    : say("What comes first in “{title}”?", { title: deck.title });
}

/** What is shown with the question, before the answer. */
export const hintsOf = ({ item, kind }: Card): Said[] =>
  kind === "name" && item.kind === "person" ? toldOf(item) : [];

export function answerOf({ item, kind }: Card): Said[] {
  if (item.kind === "person") {
    if (kind === "name") return [{ about: null, said: item.name }];
    return kind === "birthday"
      ? [{ about: null, said: partialDay(birthdayOf(item) ?? "") }]
      : toldOf(item);
  }
  if (item.kind === "date") return [{ about: null, said: partialDay(item.on) }];
  return [{ about: null, said: item.back === "" ? item.front : item.back }];
}

export const askOf = ({ item, kind }: Card): Ask | undefined => item.asks[kind];

export const cardsOf = (deck: Deck): Card[] =>
  deck.items
    .filter((item) => !item.stopped)
    .flatMap((item) => kindsOf(item).map((kind) => ({ deck, item, kind })))
    .filter((card) => askOf(card) !== undefined);

/** A set that is needed so soon goes before the others. */
const SOON_MS = 7 * 86_400_000;

export interface Timed {
  card: Card;
  due: number;
}

/** Everything that is still asked, by when it comes. Two questions about one person don't follow each other: the
 *  first would give the second away, so the later one waits for its turn at the end of the same moment. Of what
 *  waits already, a set that is needed within a week comes first. */
export function timed(decks: readonly Deck[], now: number): Timed[] {
  const all = decks
    .filter((deck) => isAsked(deck, now))
    .flatMap((deck) =>
      cardsOf(deck).map((card) => ({ card, due: dueAt(askOf(card) as Ask, deck, now) })),
    );
  const second = ({ card }: Timed) => (card.kind === "name" ? 1 : 0);
  const needed = ({ card: { deck } }: Timed) =>
    deck.when === null ? now + SOON_MS : Math.min(startOf(deck.when), now + SOON_MS);
  return all.sort((a, b) =>
    a.due <= now && b.due <= now
      ? second(a) - second(b) || needed(a) - needed(b) || a.due - b.due
      : a.due - b.due,
  );
}

export const dueNow = (decks: readonly Deck[], now: number): Card[] =>
  timed(decks, now)
    .filter(({ due }) => due <= now)
    .map(({ card }) => card);

/** How many of its questions have come through their first looks. */
export function progressOf(deck: Deck): { sure: number; all: number } {
  const asks = cardsOf(deck).map((card) => askOf(card) as Ask);
  return { sure: asks.filter(sticks).length, all: asks.length };
}
