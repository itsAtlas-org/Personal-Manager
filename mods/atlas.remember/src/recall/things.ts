// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Remember has that PM's assistant may suggest to move or to pause, and how a yes of the person's is made here.
// PM asks them first, every time, and only then hands over an order (`assistant.things.set`).
//
// Nobody is in this list: what is known of people stays here, and their names with it. And an order may come twice, so
// making one that is made already does nothing.

import { dateToIso, isoToDate, todayIso } from "../../../../src/kit/lib/dateField";
import * as change from "./change";
import type { Change } from "./change";
import { nameOf } from "./cards";
import { nextTime } from "./dates";
import { clip, tidyLine } from "./line";
import { dueAt, isAsked, morningIn, startOf } from "./timing";
import { waysOf, type Ask, type Asks, type Day, type Deck, type Item, type When } from "./types";

export interface Thing {
  id: string;
  title: string;
  /** A day of its own, or when it comes up next. */
  on?: Day;
  next?: Day;
  /** Its day comes from somewhere else. */
  fixed?: true;
  /** Only what can be paused says so. */
  paused?: boolean;
}

/** What the person said yes to, for one thing. */
export interface Order {
  id: string;
  on?: Day;
  next?: Day;
  paused?: boolean;
}

/** What PM takes. */
export const THINGS_MOST = 500;
const TITLE_MOST = 200;

/** A set's id beside the items' ids. */
const SET = "set:";

const dayOf = (at: number): Day => dateToIso(new Date(at));

const titled = (text: string): string => clip(tidyLine(text, TITLE_MOST + 1), TITLE_MOST);

const asksOf = (items: readonly Item[]): Ask[] =>
  items.filter((item) => !item.stopped).flatMap(({ asks }) => asksIn(asks));
const asksIn = (asks: Asks): Ask[] => waysOf(asks).map(([, ask]) => ask);

/** The day the first of these comes up, also when that has passed: it is due since then. */
function firstDay(asks: readonly Ask[], deck: Deck, now: number): Day | null {
  const due = asks.map((ask) => dueAt(ask, deck, now));
  return due.length === 0 ? null : dayOf(Math.min(...due));
}

const upNext = (day: Day | null): Pick<Thing, "next"> => (day === null ? {} : { next: day });

function setThing(deck: Deck, now: number): Thing {
  const base = { id: `${SET}${deck.id}`, title: titled(deck.title) };
  if (deck.when === null) return { ...base, ...upNext(firstDay(asksOf(deck.items), deck, now)) };
  return { ...base, on: dayOf(startOf(deck.when)), ...(deck.link ? { fixed: true } : {}) };
}

function itemThing(item: Item, deck: Deck, now: number): Thing | null {
  if (item.kind === "person") return null;
  const paused = item.stopped;
  if (item.kind !== "date") {
    const next = firstDay(asksIn(item.asks), deck, now);
    return { id: item.id, title: titled(nameOf(item)), ...upNext(next), paused };
  }
  const on = nextTime(item.on, item.yearly, todayIso(new Date(now)));
  if (on === null) return null;
  // A birthday is what it is, and an event's day is the calendar's.
  const own = !item.yearly && item.link === null && !item.on.startsWith("-");
  return { id: item.id, title: titled(item.what), on, ...(own ? {} : { fixed: true }), paused };
}

/** Everything of it that still counts: the sets first, then what is in them, the soonest first. */
export function thingsOf(decks: readonly Deck[], now: number): Thing[] {
  const asked = decks.filter((deck) => isAsked(deck, now));
  const day = ({ on, next }: Thing) => on ?? next ?? "9999";
  const items = asked
    .flatMap((deck) => deck.items.map((item) => itemThing(item, deck, now)))
    .filter((thing) => thing !== null)
    .sort((a, b) => (day(a) < day(b) ? -1 : day(a) > day(b) ? 1 : 0));
  return [...asked.map((deck) => setThing(deck, now)), ...items]
    .filter(({ title }) => title !== "")
    .slice(0, THINGS_MOST);
}

/** In the morning of that day. */
const morningOf = (day: Day): number | null => {
  const at = isoToDate(day);
  return at === null ? null : morningIn(at.getTime(), 0);
};

/** So that the first of these comes up on that day. Later: whatever would come before then comes on it. Sooner: what
 *  would have come first does. What was put off to the day they come up now goes back to its own day where that is the
 *  one asked for, which is how a move is taken back. */
function moveAll(items: readonly Item[], deck: Deck, day: Day, now: number): Item[] {
  const first = firstDay(asksOf(items), deck, now);
  const at = morningOf(day);
  if (first === null || first === day || at === null) return [...items];
  const onAll = (edit: (ask: Ask, due: Day) => Ask): Item[] =>
    items.map((item) => {
      if (item.stopped) return item;
      const asks = waysOf(item.asks).map(([kind, ask]) => [
        kind,
        edit(ask, dayOf(dueAt(ask, deck, now))),
      ]);
      return { ...item, asks: Object.fromEntries(asks) };
    });
  const back = onAll((ask, due) => (due === first ? { ...ask, moved: null } : ask));
  if (firstDay(asksOf(back), deck, now) === day) return back;
  return onAll((ask, due) => (due < day || due === first ? { ...ask, moved: at } : ask));
}

/** The same time of day on another day. */
function onDay(when: When, day: Day): When {
  const to = isoToDate(day);
  if (to === null) return when;
  if (when.allDay) return { start: day, allDay: true };
  const from = new Date(startOf(when));
  const at = new Date(
    to.getFullYear(),
    to.getMonth(),
    to.getDate(),
    from.getHours(),
    from.getMinutes(),
  );
  return { start: at.toISOString(), allDay: false };
}

const inSet = (order: Order, now: number): Change => {
  const id = order.id.slice(SET.length);
  return (decks) =>
    decks.map((deck) => {
      if (deck.id !== id) return deck;
      if (order.on !== undefined && deck.when !== null && deck.link === null) {
        return { ...deck, when: onDay(deck.when, order.on) };
      }
      return order.next !== undefined && deck.when === null
        ? { ...deck, items: moveAll(deck.items, deck, order.next, now) }
        : deck;
    });
};

const onItem = (order: Order, now: number): Change => {
  const { id, on, next, paused } = order;
  return (decks) => {
    // A paused one is moved as well: it may be both in one order.
    const moved = decks.map((deck) => ({
      ...deck,
      items: deck.items.map((item) => {
        if (item.id !== id) return item;
        if (item.kind !== "person" && item.kind !== "date" && next !== undefined) {
          const [as] = moveAll([{ ...item, stopped: false }], deck, next, now);
          return { ...as, stopped: item.stopped };
        }
        if (item.kind === "date" && on !== undefined && !item.yearly && item.link === null) {
          return item.on === on ? item : { ...item, on, seen: null };
        }
        return item;
      }),
    }));
    return paused === undefined ? moved : change.stop(id, paused)(moved);
  };
};

/** Make what the person said yes to. What is gone, or isn't an order about what is here, changes nothing. */
export const carryOut =
  (orders: readonly Order[], now: number): Change =>
  (decks) =>
    orders.reduce<Deck[]>(
      (all, order) => (order.id.startsWith(SET) ? inSet(order, now) : onItem(order, now))(all),
      [...decks],
    );
