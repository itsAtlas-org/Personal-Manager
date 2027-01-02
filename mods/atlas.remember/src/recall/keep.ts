// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The sets, put together from the keys they are kept in (stored.ts says which), and taken apart again. The page works on
// whole sets; what a change made different is worked out here, thing by thing, and written to the keys it is in. An
// answer so writes the one part that holds what was learnt of it, however much there is beside it.
//
// A difference is kept as one, not as what the key holds after it: when another window wrote first, it is made again on
// top of what is there now (lib/shelf.ts), and what that window changed elsewhere stays.

import { assumeEmpty } from "../lib/pm";
import { shelf, type Queue, type Shelf as Store } from "../lib/shelf";
import { kindsOf } from "./cards";
import {
  readIndex,
  readKept,
  readLearnt,
  readPeople,
  writeIndex,
  writeKept,
  writeLearnt,
  writePeople,
  type Index,
  type Kept,
  type Learnt,
  type Placed,
  type Shelf,
} from "./stored";
import { waysOf, type Asks, type Deck, type Item, type Person } from "./types";

/** How full a part gets. PM takes 1 MiB in one key, and a thing in it may still grow. */
export const PART = { items: 1000, asks: 3000, bytes: 600_000 };

interface Patch<T> {
  add: T[];
  put: Map<string, T>;
  drop: Set<string>;
}

const nothing = <T>(): Patch<T> => ({ add: [], put: new Map(), drop: new Set() });
const isNothing = ({ add, put, drop }: Patch<never>): boolean =>
  add.length + put.size + drop.size === 0;

const patched =
  <T extends { id: string }>({ add, put, drop }: Patch<T>) =>
  (list: readonly T[]): T[] => {
    const added = new Set(add.map(({ id }) => id));
    return [
      ...list
        .filter(({ id }) => !drop.has(id) && !added.has(id))
        .map((one) => put.get(one.id) ?? one),
      ...add,
    ];
  };

/** What was learnt is put there whether there was something or not. */
const learntPatched =
  (put: ReadonlyMap<string, Asks>, drop: ReadonlySet<string>) =>
  (list: readonly Learnt[]): Learnt[] => [
    ...list.filter(({ id }) => !drop.has(id) && !put.has(id)),
    ...Array.from(put, ([id, asks]) => ({ id, asks })),
  ];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const shelfOf = ({ id, title, when, link, keep, perDay }: Deck): Shelf => ({
  id,
  title,
  when,
  link,
  keep,
  perDay,
});

/** Only what was asked once, or put off, has something to keep: the rest is due since it was added. */
const learntOf = ({ asks }: Item): Asks =>
  Object.fromEntries(waysOf(asks).filter(([, ask]) => ask.trace !== null || ask.moved !== null));

const contentOf = (item: Item, deck: string) => ({ ...item, asks: {}, deck });

const sizeOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

interface Part {
  cards: Store<readonly Kept[]>;
  learnt: Store<readonly Learnt[]>;
  /** What each holds now; null while it can't be read. */
  items: readonly Kept[] | null;
  asks: readonly Learnt[] | null;
  room: { items: number; asks: number; bytes: number };
}

export interface Keep {
  /** Read everything. Never rejects. */
  open(): Promise<void>;
  /** Store what is different after a change. */
  change(before: readonly Deck[], after: readonly Deck[]): void;
}

export function keep({
  queue,
  show,
}: {
  queue: Queue;
  /** Told all of it once it is read, and again when it isn't what the page was told: another window wrote, or a change
   *  could not be kept, which `problem` then says. Null when something there can't be read. */
  show: (decks: Deck[] | null, problem: string | null) => void;
}): Keep {
  let index: Index | null = { parts: 0, decks: [], old: [] };
  let people: readonly Placed[] | null = [];
  const parts: Part[] = [];
  let ready = false;
  /** A change of this page's own is being handed over: it is shown already. */
  let own = false;

  const joined = (): Deck[] | null => {
    if (index === null || people === null) return null;
    const into = new Map<string, Item[]>(index.decks.map(({ id }) => [id, []]));
    const had = new Set<string>();
    const put = (item: Item, deck: string) => {
      if (!had.has(item.id)) into.get(deck)?.push(item);
      had.add(item.id);
    };
    for (const { deck, ...person } of people) put(person as Person, deck);
    for (const part of parts) {
      if (part.items === null || part.asks === null) return null;
      const learnt = new Map(part.asks.map(({ id, asks }) => [id, asks]));
      for (const { deck, ...kept } of part.items) {
        const item = kept as Item;
        const asks = learnt.get(item.id) ?? {};
        for (const kind of kindsOf(item)) {
          asks[kind] ??= { step: 0, due: item.added, moved: null, missed: 0, trace: null };
        }
        put({ ...item, asks }, deck);
      }
    }
    return index.decks.map((deck) => ({ ...deck, items: into.get(deck.id) ?? [] }));
  };
  const tell = (problem: string | null) => {
    if (own || !ready) return;
    void openParts().then(() => show(joined(), problem));
  };

  const indexShelf = shelf<Index>({
    key: "sets",
    empty: { parts: 0, decks: [], old: [] },
    read: readIndex,
    write: writeIndex,
    show: (value, problem) => {
      index = value;
      tell(problem);
    },
    queue,
  });
  const peopleShelf = shelf<readonly Placed[]>({
    key: "private-people",
    empty: [],
    read: readPeople,
    write: writePeople,
    show: (value, problem) => {
      people = value;
      tell(problem);
    },
    queue,
  });

  const addPart = (): Part => {
    const n = parts.length + 1;
    const part = { items: [], asks: [], room: { ...PART } } as unknown as Part;
    part.cards = shelf<readonly Kept[]>({
      key: `cards-${n}`,
      empty: [],
      read: readKept,
      write: writeKept,
      show: (value, problem) => {
        part.items = value;
        tell(problem);
      },
      queue,
    });
    part.learnt = shelf<readonly Learnt[]>({
      key: `private-recall-${n}`,
      empty: [],
      read: readLearnt,
      write: writeLearnt,
      show: (value, problem) => {
        part.asks = value;
        tell(problem);
      },
      queue,
    });
    parts.push(part);
    return part;
  };
  const measure = (part: Part) => {
    const items = part.items ?? [];
    part.room = {
      items: PART.items - items.length,
      asks: PART.asks - items.reduce((sum, item) => sum + kindsOf(item).length, 0),
      bytes: PART.bytes - sizeOf(items),
    };
  };
  /** The parts the list names that aren't open here yet. */
  async function openParts(): Promise<void> {
    while (index !== null && parts.length < index.parts) {
      const part = addPart();
      await part.cards.open();
      await part.learnt.open();
      measure(part);
    }
  }

  /** The part a new thing goes into: one with room that doesn't come before what its set has already. */
  const roomFor = (item: Kept, from: number): number => {
    const needs = { items: 1, asks: kindsOf(item).length, bytes: sizeOf(item) };
    const fits = ({ room }: Part) =>
      room.items >= needs.items && room.asks >= needs.asks && room.bytes >= needs.bytes;
    let at = parts.findIndex((part, n) => n >= from && fits(part));
    if (at < 0) {
      at = parts.length;
      const part = addPart();
      // Nobody wrote there, as far as is known. If somebody did, PM says so, and it is read then.
      assumeEmpty(`cards-${at + 1}`);
      assumeEmpty(`private-recall-${at + 1}`);
      part.cards.begin();
      part.learnt.begin();
    }
    const { room } = parts[at];
    room.items -= needs.items;
    room.asks -= needs.asks;
    room.bytes -= needs.bytes;
    return at;
  };

  function change(before: readonly Deck[], after: readonly Deck[]): void {
    if (index === null) return;
    const decks = nothing<Shelf>();
    const persons = nothing<Placed>();
    const cards = new Map<number, Patch<Kept>>();
    const learnt = new Map<number, { put: Map<string, Asks>; drop: Set<string> }>();
    const cardsOf = (at: number) => {
      const patch = cards.get(at) ?? nothing<Kept>();
      cards.set(at, patch);
      return patch;
    };
    const learntIn = (at: number) => {
      const patch = learnt.get(at) ?? { put: new Map<string, Asks>(), drop: new Set<string>() };
      learnt.set(at, patch);
      return patch;
    };

    const partOf = new Map<string, number>();
    const lastOf = new Map<string, number>();
    parts.forEach((part, at) => {
      for (const { id, deck } of part.items ?? []) {
        partOf.set(id, at);
        lastOf.set(deck, at);
      }
    });

    const were = new Map(before.map((deck) => [deck.id, deck]));
    const are = new Set(after.map(({ id }) => id));
    for (const { id, items } of before) {
      if (are.has(id)) continue;
      decks.drop.add(id);
      items.forEach(gone);
    }
    for (const deck of after) {
      const was = were.get(deck.id);
      if (was === deck) continue;
      const meta = shelfOf(deck);
      if (was === undefined) decks.add.push(meta);
      else if (!same(shelfOf(was), meta)) decks.put.set(deck.id, meta);
      if (was?.items === deck.items) continue;
      const had = new Map((was?.items ?? []).map((item) => [item.id, item]));
      for (const item of deck.items) {
        const old = had.get(item.id);
        had.delete(item.id);
        if (old === undefined) come(item, deck.id);
        else if (old !== item) other(old, item, deck.id);
      }
      had.forEach(gone);
    }

    function gone({ id, kind }: Item) {
      if (kind === "person") return void persons.drop.add(id);
      const at = partOf.get(id);
      if (at === undefined) return;
      cardsOf(at).drop.add(id);
      learntIn(at).drop.add(id);
    }
    function come(item: Item, deck: string) {
      if (item.kind === "person") return void persons.add.push({ ...item, deck });
      const kept = contentOf(item, deck) as Kept;
      const at = roomFor(kept, lastOf.get(deck) ?? 0);
      lastOf.set(deck, at);
      cardsOf(at).add.push(kept);
      const asks = learntOf(item);
      if (Object.keys(asks).length > 0) learntIn(at).put.set(item.id, asks);
    }
    function other(old: Item, item: Item, deck: string) {
      if (item.kind === "person") {
        if (!same(old, item)) persons.put.set(item.id, { ...item, deck });
        return;
      }
      const at = partOf.get(item.id);
      if (at === undefined) return;
      const kept = contentOf(item, deck);
      if (!same(contentOf(old, deck), kept)) cardsOf(at).put.set(item.id, kept as Kept);
      const asks = learntOf(item);
      if (!same(learntOf(old), asks)) learntIn(at).put.set(item.id, asks);
    }

    own = true;
    // The parts before the list that names them: what the list doesn't know yet is as good as not there.
    cards.forEach((patch, at) => parts[at].cards.change(patched(patch)));
    learnt.forEach(({ put, drop }, at) => parts[at].learnt.change(learntPatched(put, drop)));
    if (!isNothing(persons as Patch<never>)) peopleShelf.change(patched(persons));
    const most = parts.length;
    if (!isNothing(decks as Patch<never>) || most > index.parts) {
      indexShelf.change((value) => ({
        parts: Math.max(most, value.parts),
        decks: patched(decks)(value.decks),
        old: [],
      }));
    }
    own = false;
  }

  /** What was kept with the sets goes into parts. */
  function renew() {
    if (index === null || index.old.length === 0) return;
    const { decks, old } = index;
    const bareDecks = decks.map((deck) => ({ ...deck, items: [] }));
    change(
      bareDecks,
      decks.map((deck) => ({
        ...deck,
        items: old
          .filter((item) => item.deck === deck.id)
          .map(({ deck: of, ...item }) => (void of, item as Item)),
      })),
    );
  }

  return {
    async open() {
      await indexShelf.open();
      await peopleShelf.open();
      await openParts();
      if (joined() !== null) renew();
      ready = true;
      show(joined(), null);
    },
    change,
  };
}
