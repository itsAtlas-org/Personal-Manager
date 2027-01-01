// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The trips, over as many of PM's keys as they need: `trips`, `trips-2` and so on. PM takes 1 MiB in one value, and a
// few hundred trips with long notes and many costs are more than that. Each trip is whole in one of them.

import { shelf, type Queue, type Shelf } from "../lib/shelf";
import { readTrips, writeTrips } from "./stored";
import type { Trip } from "./types";

/** A new trip goes in a key that holds less than this, in bytes. */
const FULL_AT = 500_000;
/** What a key may hold at all. A trip that makes it more moves on to the last one. */
const MOST = 900_000;

const keyOf = (n: number): string => (n === 0 ? "trips" : `trips-${n + 1}`);

const encoder = new TextEncoder();
const bytesOf = (trips: readonly Trip[]): number =>
  encoder.encode(JSON.stringify(writeTrips(trips))).length;

export interface Shelves {
  /** Read all of them. Never rejects. */
  open(): Promise<void>;
  add(trips: readonly Trip[]): void;
  /** Make a trip anew, or take it out (null). */
  change(id: string, make: (trip: Trip) => Trip | null): void;
}

export interface ShelvesOptions {
  /** Told of every trip, whenever that is news. Null: some of them can't be read, and nothing is written. */
  show(trips: readonly Trip[] | null, problem: string | null): void;
  queue: Queue;
  /** Told when trips had to wait for a key of their own and are there now. */
  onLate?: () => void;
  /** For the tests. */
  fullAt?: number;
  most?: number;
}

interface One {
  shelf: Shelf<readonly Trip[]>;
  trips: readonly Trip[] | null;
  /** PM has nothing at all under this key, so there is none after it either. */
  unused: boolean;
}

export function shelves({
  show,
  queue,
  onLate,
  fullAt = FULL_AT,
  most = MOST,
}: ShelvesOptions): Shelves {
  const all: One[] = [];
  let opened = false;

  /** Some of them can't be read. Then nothing is written to the others either. */
  const locked = () => all.some((one) => one.trips === null);

  const showAll = (problem: string | null) => {
    if (!opened) return;
    if (locked()) {
      show(null, problem);
      return;
    }
    // One that moves on is in two of them until the first has let it go: the later one is right.
    const byId = new Map(all.flatMap((one) => (one.trips ?? []).map((trip) => [trip.id, trip])));
    show([...byId.values()], problem);
  };

  async function openNext(): Promise<One> {
    const one: One = {
      trips: [],
      unused: false,
      shelf: shelf<readonly Trip[]>({
        key: keyOf(all.length),
        empty: [],
        read: (raw) => {
          one.unused = raw === null;
          return readTrips(raw);
        },
        write: writeTrips,
        show: (trips, problem) => {
          one.trips = trips;
          if (all.includes(one)) showAll(problem);
        },
        queue,
      }),
    };
    await one.shelf.open();
    all.push(one);
    return one;
  }

  /** Put as many of them in the open keys as there is room for, and give back the rest. One that is too large for
   *  any has a key of its own. */
  const place = (trips: readonly Trip[]): readonly Trip[] => {
    let rest = trips;
    for (const { shelf, trips: have } of [...all]) {
      if (have === null) return rest;
      const here: Trip[] = [];
      let bytes = bytesOf(have);
      for (const trip of rest) {
        bytes += bytesOf([trip]);
        if (bytes > fullAt && have.length + here.length > 0) break;
        here.push(trip);
      }
      rest = rest.slice(here.length);
      if (here.length > 0) shelf.change((there) => [...there, ...here]);
    }
    return rest;
  };
  /** Have an empty key ready, so that a trip seldom has to wait for one. */
  const keepOneSpare = () =>
    void queue(async () => {
      if (all[all.length - 1]?.trips?.length !== 0) await openNext();
    });

  const add = (trips: readonly Trip[]) => {
    if (locked()) return;
    const rest = place(trips);
    if (rest.length === 0) {
      keepOneSpare();
      return;
    }
    void queue(async () => {
      await openNext();
      add(rest);
      onLate?.();
    });
  };

  return {
    async open() {
      let last = await openNext();
      while (!last.unused && last.trips !== null) last = await openNext();
      opened = true;
      showAll(null);
    },
    add,
    change(id, make) {
      if (locked()) return;
      const holding = all.filter((one) => one.trips?.some((trip) => trip.id === id));
      const last = holding.pop();
      const old = last?.trips?.find((trip) => trip.id === id);
      if (last === undefined || old === undefined) return;
      const without = (there: readonly Trip[]) => there.filter((trip) => trip.id !== id);
      for (const { shelf } of holding) shelf.change(without);
      const next = make(old);
      const others = without(last.trips ?? []);
      const moves = next !== null && others.length > 0 && bytesOf([...others, next]) > most;
      if (moves && place([next]).length === 0) {
        last.shelf.change(without);
        keepOneSpare();
        return;
      }
      last.shelf.change((there) =>
        there.flatMap((trip) => (trip.id === id ? (make(trip) ?? []) : trip)),
      );
    },
  };
}
