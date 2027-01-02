// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The questions. What an item can be asked follows from what is known: somebody without a word about them can't be
// asked for it, and a point of a talk without anything under it is asked by its place.

import { factWords, partialDay } from "../../../../src/kit/peoplePick";
import { say } from "../../../../src/kit/lib/words";
import { birthdayOf } from "./dates";
import { allBlank, gapAnswer, gapNumbers, withGap } from "./gaps";
import {
  dueAt,
  fresh,
  isAsked,
  isNew,
  isOver,
  lastLook,
  MISSED_OFTEN,
  morningIn,
  sameDay,
  startOf,
  sticks,
} from "./timing";
import {
  waysOf,
  type Ask,
  type AskKind,
  type Asks,
  type Box,
  type Deck,
  type Item,
  type Person,
} from "./types";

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

/** A picture as a question or an answer shows it. */
export interface Shown {
  /** Its id (`pictures.ts`). */
  id: string;
  /** The parts that are covered. */
  covered: readonly Box[];
  /** The part that is asked for. */
  asked: Box | null;
}

export const cardKey = ({ item, kind }: Card): string => `${item.id}:${kind}`;

const numberOf = (kind: AskKind): number => Number(kind.slice(kind.indexOf("-") + 1));

const toldOf = (person: Person): Said[] => [
  ...person.facts.filter((fact) => fact.kind !== "birthday").map(factWords),
  ...(person.note === "" ? [] : [{ about: null, said: person.note }]),
];

/** The ways this item can be asked. */
export function kindsOf(item: Item): AskKind[] {
  switch (item.kind) {
    case "point":
      // Without words the other way round would show nothing but a picture, which is enough to ask by.
      return item.both && (item.back !== "" || item.backPicture !== null)
        ? ["back", "front"]
        : ["back"];
    case "date":
      return ["when"];
    case "gap":
      return gapNumbers(item.text).map((n) => `gap-${n}` as const);
    case "steps":
      return ["steps"];
    case "hidden":
      return item.boxes.map(({ n }) => `box-${n}` as const);
    case "person":
      return [
        ...(toldOf(item).length > 0 ? (["who", "name"] as const) : []),
        ...(birthdayOf(item) ? ["birthday" as const] : []),
      ];
  }
}

/** The same item with a memory for each way it can be asked now: what was learnt already stays. */
export function withAsks<T extends Item>(item: T, now: number): T {
  const asks: Asks = {};
  for (const kind of kindsOf(item)) asks[kind] = item.asks[kind] ?? fresh(now);
  return { ...item, asks };
}

/** What it is called in a list, without an answer of it where that can be helped. */
export function nameOf(item: Item): string {
  switch (item.kind) {
    case "person":
      return item.name;
    case "date":
      return item.what;
    case "gap":
      return allBlank(item.text);
    case "steps":
      return item.front;
    case "hidden":
      return item.title === "" ? say("A picture with hidden parts") : item.title;
    case "point":
      return item.front === "" ? say("A picture") : item.front;
  }
}

export function questionOf({ deck, item, kind }: Card): string {
  switch (item.kind) {
    case "person":
      if (kind === "name") return say("Who is this?");
      return kind === "birthday"
        ? say("When is {name}'s birthday?", { name: item.name })
        : say("Who is {name}?", { name: item.name });
    case "date":
      return say("When is it: {what}?", { what: item.what });
    case "gap":
      return withGap(item.text, numberOf(kind));
    case "steps":
      return item.front;
    case "hidden":
      return item.title === "" ? say("What is under the marked part?") : item.title;
    case "point": {
      if (kind === "front") return item.back === "" ? say("What is this?") : item.back;
      if (item.back !== "" || item.backPicture !== null) {
        return item.front === "" ? say("What is this?") : item.front;
      }
      if (item.place !== "") return say("What stands here: {place}?", { place: item.place });
      const before = deck.items[deck.items.findIndex((one) => one.id === item.id) - 1];
      return before?.kind === "point"
        ? say("What comes after “{point}”?", { point: before.front })
        : say("What comes first in “{title}”?", { title: deck.title });
    }
  }
}

/** What is shown with the question, before the answer. */
export const hintsOf = ({ item, kind }: Card): Said[] =>
  kind === "name" && item.kind === "person" ? toldOf(item) : [];

const plain = (said: string): Said[] => (said === "" ? [] : [{ about: null, said }]);

export function answerOf({ item, kind }: Card): Said[] {
  switch (item.kind) {
    case "person":
      if (kind === "name") return plain(item.name);
      return kind === "birthday" ? plain(partialDay(birthdayOf(item) ?? "")) : toldOf(item);
    case "date":
      return plain(partialDay(item.on));
    case "gap":
      return plain(gapAnswer(item.text, numberOf(kind)));
    case "steps":
      return item.steps.map((step, at) => ({ about: null, said: `${at + 1}. ${step}` }));
    case "hidden":
      return plain(item.boxes.find(({ n }) => n === numberOf(kind))?.label ?? "");
    case "point":
      if (kind === "front") return plain(item.front);
      return plain(item.back === "" && item.backPicture === null ? item.front : item.back);
  }
}

/** What helps it stick, for beside the answer. */
export const hookOf = (item: Item): string =>
  item.kind === "person" || item.kind === "date" ? "" : item.hook;

/** The picture with the question, or with the answer. Null when there is none. */
export function shownOf({ item, kind }: Card, answered: boolean): Shown | null {
  const bare = (id: string | null): Shown | null =>
    id === null ? null : { id, covered: [], asked: null };
  if (item.kind === "point") {
    return bare((kind === "front") === answered ? item.frontPicture : item.backPicture);
  }
  if (item.kind === "gap") return bare(item.picture);
  if (item.kind !== "hidden") return null;
  const asked = item.boxes.find(({ n }) => n === numberOf(kind)) ?? null;
  const others = item.all ? item.boxes.filter((box) => box !== asked) : [];
  const covered = answered || asked === null ? others : [...others, asked];
  return { id: item.picture, covered, asked };
}

/** Every picture an item has. */
export function picturesOf(item: Item): string[] {
  const all =
    item.kind === "point"
      ? [item.frontPicture, item.backPicture]
      : item.kind === "gap" || item.kind === "hidden"
        ? [item.picture]
        : [];
  return all.filter((id) => id !== null);
}

export const askOf = ({ item, kind }: Card): Ask | undefined => item.asks[kind];

export const cardsOf = (deck: Deck): Card[] =>
  deck.items
    .filter((item) => !item.stopped)
    .flatMap((item) => kindsOf(item).map((kind) => ({ deck, item, kind })))
    .filter((card) => askOf(card) !== undefined);

/** A set that is needed so soon goes before the others. */
const DAY = 86_400_000;
const SOON_MS = 7 * DAY;

export interface Timed {
  card: Card;
  due: number;
}

/** In which order those come that were never asked: first what has another question that was learnt before today, then
 *  one of each thing, and the other ways round after them. */
function inTurn(cards: readonly Card[], now: number): Card[] {
  const begun: Card[] = [];
  const firsts: Card[] = [];
  const seconds: Card[] = [];
  const had = new Set<string>();
  for (const card of cards) {
    const traces = waysOf(card.item.asks).map(([, { trace }]) => trace);
    if (traces.some((trace) => trace !== null && !sameDay(trace.first, now))) begun.push(card);
    else if (had.has(card.item.id) || traces.some((trace) => trace !== null)) seconds.push(card);
    else firsts.push(card);
    had.add(card.item.id);
  }
  return [...begun, ...firsts, ...seconds];
}

/** When each question of a set comes. Of those that were never asked only so many come on one day, and more when the day
 *  the set is for would come before all of them were. */
export function timesOf(deck: Deck, now: number): Timed[] {
  const cards = cardsOf(deck);
  const dueOf = (card: Card) => dueAt(askOf(card) as Ask, deck, now);
  const waiting = cards.filter((card) => isNew(askOf(card) as Ask) && dueOf(card) <= now);
  if (waiting.length === 0) return cards.map((card) => ({ card, due: dueOf(card) }));
  const begun = cards.filter((card) => {
    const trace = askOf(card)?.trace;
    return trace != null && sameDay(trace.first, now);
  }).length;
  const days =
    deck.when === null || isOver(deck, now)
      ? Infinity
      : Math.max(1, Math.ceil((lastLook(deck.when) - now) / DAY));
  const most = Math.max(deck.perDay, Math.ceil((waiting.length + begun) / days));
  const room = Math.max(0, most - begun);
  const later = new Map(
    inTurn(waiting, now)
      .slice(room)
      .map((card, at) => [cardKey(card), morningIn(now, 1 + Math.floor(at / most))]),
  );
  return cards.map((card) => ({ card, due: later.get(cardKey(card)) ?? dueOf(card) }));
}

/** Everything that is still asked, by when it comes. Of what waits already, a set that is needed within a week comes
 *  first. One question about a thing gives the other way round away, so that one waits until the others needed as soon
 *  were asked. */
export function timed(decks: readonly Deck[], now: number): Timed[] {
  const all = decks.filter((deck) => isAsked(deck, now)).flatMap((deck) => timesOf(deck, now));
  const needed = ({ card: { deck } }: Timed) =>
    deck.when === null ? now + SOON_MS : Math.min(startOf(deck.when), now + SOON_MS);
  const isTurned = ({ kind }: Card) => kind === "name" || kind === "front";
  const waits = all.filter(({ due }) => due <= now);
  const begin = new Set(waits.flatMap(({ card }) => (isTurned(card) ? [] : [card.item.id])));
  const second = ({ card }: Timed) => (isTurned(card) && begin.has(card.item.id) ? 1 : 0);
  return [
    ...waits.sort((a, b) => needed(a) - needed(b) || second(a) - second(b) || a.due - b.due),
    ...all.filter(({ due }) => due > now).sort((a, b) => a.due - b.due),
  ];
}
export const dueNow = (decks: readonly Deck[], now: number): Card[] =>
  timed(decks, now)
    .filter(({ due }) => due <= now)
    .map(({ card }) => card);

/** How its questions stand: how many have come through their first looks, how many are on the way there, and how many
 *  were never asked. */
export function progressOf(deck: Deck): { sure: number; some: number; none: number; all: number } {
  const asks = cardsOf(deck).map((card) => askOf(card) as Ask);
  const sure = asks.filter(sticks).length;
  const none = asks.filter(({ trace }) => trace === null).length;
  return { sure, none, some: asks.length - sure - none, all: asks.length };
}

/** What keeps being forgotten: it needs another shape more than another look. */
export const missedOften = (decks: readonly Deck[]): Card[] =>
  decks.flatMap(cardsOf).filter((card) => (askOf(card)?.missed ?? 0) >= MISSED_OFTEN);
