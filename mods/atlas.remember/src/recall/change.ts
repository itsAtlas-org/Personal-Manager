// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The changes, each a function of what is there, so one that met another window's is made again on top of it. An item
// is found by its id and its set, and a change about one that is gone does nothing.

import { dateToIso } from "../../../../src/kit/lib/dateField";
import { withAsks } from "./cards";
import { answered, startOf } from "./timing";
import type { AskKind, Ask, Coming, Deck, Item, Rating } from "./types";

const inDeck =
  (id: string, change: (deck: Deck) => Deck) =>
  (decks: readonly Deck[]): Deck[] =>
    decks.map((deck) => (deck.id === id ? change(deck) : deck));

/** Change one item, wherever it is. */
const onItem =
  (id: string, change: (item: Item) => Item) =>
  (decks: readonly Deck[]): Deck[] =>
    decks.map((deck) =>
      deck.items.some((item) => item.id === id)
        ? { ...deck, items: deck.items.map((item) => (item.id === id ? change(item) : item)) }
        : deck,
    );

const onAsk = (id: string, kind: AskKind, change: (ask: Ask) => Ask) =>
  onItem(id, (item) => {
    const ask = item.asks[kind];
    return ask === undefined ? item : { ...item, asks: { ...item.asks, [kind]: change(ask) } };
  });

export type Change = (decks: readonly Deck[]) => Deck[];

export const addDeck =
  (deck: Deck): Change =>
  (decks) => [...decks, deck];

export const editDeck = (id: string, edit: Partial<Omit<Deck, "id" | "items">>): Change =>
  inDeck(id, (deck) => ({ ...deck, ...edit }));

export const removeDeck =
  (id: string): Change =>
  (decks) =>
    decks.filter((deck) => deck.id !== id);

/** Put these into a set. Somebody who is in it already, picked again, has what PM knows now and keeps what was learnt
 *  and written here. */
export const addItems = (
  deckId: string,
  items: readonly Item[],
  now: number,
  most: number,
): Change =>
  inDeck(deckId, (deck) => {
    const all = [...deck.items];
    for (const item of items) {
      const at = all.findIndex(
        (one) =>
          one.kind === "person" &&
          item.kind === "person" &&
          (item.key === null ? one.key === null && one.name === item.name : one.key === item.key),
      );
      const had = all[at];
      if (had?.kind === "person" && item.kind === "person") {
        all[at] = withAsks({ ...had, name: item.name, facts: item.facts }, now);
      } else if (all.length < most) {
        all.push(withAsks(item, now));
      }
    }
    return { ...deck, items: all };
  });

export const editItem = (id: string, edit: (item: Item) => Item, now: number): Change =>
  onItem(id, (item) => withAsks(edit(item), now));

export const removeItem =
  (id: string): Change =>
  (decks) =>
    decks.map((deck) =>
      deck.items.some((item) => item.id === id)
        ? { ...deck, items: deck.items.filter((item) => item.id !== id) }
        : deck,
    );

/** Not asked any more, or asked again. */
export const stop = (id: string, stopped: boolean): Change =>
  onItem(id, (item) => ({ ...item, stopped }));

/** Every question of it comes at this time instead. */
export const move = (id: string, at: number): Change =>
  onItem(id, (item) => ({
    ...item,
    asks: Object.fromEntries(
      Object.entries(item.asks).map(([kind, ask]) => [kind, { ...ask, moved: at }]),
    ),
  }));

export const moveOne = (id: string, kind: AskKind, at: number): Change =>
  onAsk(id, kind, (ask) => ({ ...ask, moved: at }));

export const answer = (id: string, kind: AskKind, rating: Rating, now: number): Change =>
  onAsk(id, kind, (ask) => answered(ask, rating, now));

/** The reminder of this day was read: it comes back with the next one. */
/** The reminder of a day was put away, on that day of the calendar. */
export const saw = (id: string, day: string): Change =>
  onItem(id, (item) => (item.kind === "point" ? item : { ...item, seen: day }));

/** The day an event of the calendar has now, when it isn't the one that was kept. Of a series only the time that was
 *  chosen counts: which of the others it became isn't known. */
function movedTo(
  link: { uid: string; start: string } | null,
  events: readonly Coming[],
): Coming | null {
  if (link === null) return null;
  const same = events.filter(({ uid }) => uid === link.uid);
  if (same.length !== 1 || same[0].recurring || same[0].start === link.start) return null;
  return same[0];
}

/** What came from the calendar, with the calendar's dates. The same list when nothing moved. */
export function followCalendar(decks: readonly Deck[], events: readonly Coming[]): readonly Deck[] {
  let changed = false;
  const followed = decks.map((deck): Deck => {
    const to = movedTo(deck.link, events);
    const items = deck.items.map((item): Item => {
      const day = item.kind === "date" ? movedTo(item.link, events) : null;
      if (day === null || item.kind !== "date") return item;
      changed = true;
      return { ...item, on: dayOfEvent(day), link: { uid: day.uid ?? "", start: day.start } };
    });
    if (to === null) return { ...deck, items };
    changed = true;
    return {
      ...deck,
      items,
      when: { start: to.start, allDay: to.allDay },
      link: { uid: to.uid ?? "", start: to.start },
    };
  });
  return changed ? followed : decks;
}

/** The day it begins, on this computer's calendar. */
export const dayOfEvent = (event: Pick<Coming, "start" | "allDay">): string =>
  dateToIso(new Date(startOf(event)));
