// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Many trips, over as many keys as they need.

import { afterEach, expect, it } from "vitest";
import { connectPm } from "../lib/pm";
import type { Queue } from "../lib/shelf";
import { memoryPm, trip, type MemoryPm } from "../testing";
import { shelves } from "./shelves";
import { writeTrips } from "./stored";
import type { Trip } from "./types";

afterEach(() => connectPm(null));

function make() {
  let writes: Promise<unknown> = Promise.resolve();
  const queue: Queue = (job) => {
    const done = writes.then(job).catch(() => null);
    writes = done;
    return done;
  };
  const seen: { trips: readonly Trip[] | null } = { trips: [] };
  // A bare trip is about 230 bytes.
  const kept = shelves({ show: (trips) => (seen.trips = trips), queue, fullAt: 800, most: 1200 });
  const idle = async (pm: MemoryPm) => {
    let last: unknown;
    do {
      last = writes;
      await last;
      await pm.quiet();
    } while (last !== writes);
  };
  return { kept, seen, idle };
}
const many = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => trip({ id: `t${from + i}` }));
const ids = (trips: readonly Trip[] | null) => (trips ?? []).map((t) => t.id).sort();
const held = (pm: MemoryPm) =>
  [...pm.storage].map(([key, { value }]) => [key, (value as { items: Trip[] }).items.length]);

it("spreads them, and finds them all again", async () => {
  const pm = await memoryPm();
  const one = make();
  await one.kept.open();
  one.kept.add(many(10));
  await one.idle(pm);
  expect(ids(one.seen.trips)).toEqual(ids(many(10)));
  expect(held(pm).length).toBeGreaterThan(2);
  expect(held(pm)[0][0]).toBe("trips");
  expect(held(pm)[1][0]).toBe("trips-2");

  const again = make();
  await again.kept.open();
  expect(ids(again.seen.trips)).toEqual(ids(many(10)));
});

it("finds what is behind a key whose trips are all gone", async () => {
  const pm = await memoryPm({
    seed: { trips: writeTrips([]), "trips-2": writeTrips([]), "trips-3": writeTrips(many(1)) },
  });
  const { kept, seen, idle } = make();
  await kept.open();
  expect(ids(seen.trips)).toEqual(["t0"]);
  kept.change("t0", () => null);
  await idle(pm);
  expect(seen.trips).toEqual([]);
});

it("moves a trip that has grown too long for its key", async () => {
  const pm = await memoryPm({ seed: { trips: writeTrips(many(3)) } });
  const { kept, seen, idle } = make();
  await kept.open();
  const note = "x".repeat(700);
  kept.change("t1", (t) => ({ ...t, note }));
  await idle(pm);
  expect(held(pm)).toEqual([
    ["trips", 2],
    ["trips-2", 1],
  ]);
  expect(seen.trips).toHaveLength(3);
  expect(seen.trips?.find((t) => t.id === "t1")?.note).toBe(note);
});

it("takes the later of two when it was stopped in the middle of moving one", async () => {
  const pm = await memoryPm({
    seed: {
      trips: writeTrips([trip({ id: "t0" })]),
      "trips-2": writeTrips([trip({ id: "t0", name: "New" })]),
    },
  });
  const { kept, seen, idle } = make();
  await kept.open();
  expect(seen.trips?.map((t) => t.name)).toEqual(["New"]);
  kept.change("t0", (t) => ({ ...t, name: "Newer" }));
  await idle(pm);
  expect(held(pm)).toEqual([
    ["trips", 0],
    ["trips-2", 1],
  ]);
  expect(seen.trips?.map((t) => t.name)).toEqual(["Newer"]);
});

it("shows and writes nothing while one of the keys can't be read", async () => {
  const pm = await memoryPm({ seed: { trips: writeTrips(many(1)), "trips-2": { v: 9 } } });
  const { kept, seen, idle } = make();
  await kept.open();
  expect(seen.trips).toBeNull();
  kept.add(many(1, 5));
  kept.change("t0", () => null);
  await idle(pm);
  expect(pm.of("storage.set")).toEqual([]);
});
