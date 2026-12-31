// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The store over a fake PM that keeps storage by PM's own revision rule: what is kept, what is sent to
// the Calendar, and what happens when either can't be done.

import { afterEach, describe, expect, it } from "vitest";
import type { MapLayer } from "../../../../src/kit/mapData";
import { connectPm } from "../lib/pm";
import { at, flight, memoryPm, refuse, stay, trip, type MemoryPm } from "../testing";
import type { Entry } from "./calendar";
import { createTravelStore } from "./store";
import type { TravelStore } from "./types";

let store: TravelStore;

afterEach(() => {
  store.close();
  connectPm(null);
});

async function open(seed: Record<string, unknown> = {}, answers = {}): Promise<MemoryPm> {
  const pm = await memoryPm({ seed, answers });
  let ids = 0;
  store = createTravelStore({
    today: () => "2026-02-01",
    newId: () => `new${(ids += 1)}`,
    likelyHome: () => "GB",
  });
  void store.start();
  await settled(pm);
  return pm;
}
const settled = async (pm: MemoryPm) => {
  await pm.quiet();
  await store.idle();
};
const kept = (pm: MemoryPm) => pm.storage.get("trips")?.value as { items: unknown[] } | undefined;
const labels = (pm: MemoryPm) => {
  const sets = pm.of("calendar.overlay.set");
  return (sets[sets.length - 1].args as { entries: Entry[] }).entries.map((e) => e.label);
};

const draft = { name: "", from: "2026-03-03", to: "2026-03-10", note: "" };
const lisbon = { town: "Lisbon", country: "PT" };

describe("the store", () => {
  it("starts with what is kept, and writes nothing", async () => {
    const pm = await open({ trips: { v: 1, items: [trip({ stays: [stay()] })] } });
    expect(store.get()).toMatchObject({ ready: true, home: "GB", locked: false, notice: null });
    expect(store.get().trips).toEqual([trip({ stays: [stay()] })]);
    expect(labels(pm)).toEqual(["Lisbon: first day", "Lisbon: last day"]);
    expect(pm.of("storage.set")).toEqual([]);
  });

  it("keeps a new trip with its place, and moves the place when the days move", async () => {
    const pm = await open();
    store.addTrip(draft, lisbon);
    store.changeTrip("new1", { ...draft, to: "2026-03-12" });
    await settled(pm);
    expect(kept(pm)?.items).toEqual([
      trip({ id: "new1", to: "2026-03-12", stays: [stay({ id: "new2", to: "2026-03-12" })] }),
    ]);
  });

  it("begins a trip with a flight, and the flight back joins it", async () => {
    const pm = await open();
    store.addJourney(null, flight());
    store.addJourney(null, flight({ day: "2026-03-20", from: at("LIS"), to: at("LHR") }));
    await settled(pm);
    expect(store.get().trips).toHaveLength(1);
    expect(store.get().trips[0]).toMatchObject({ from: "2026-03-03", to: "2026-03-20" });
    expect(labels(pm)).toEqual(["Flight to Lisbon", "Flight to London"]);
  });

  it("changes and takes out the parts of a trip", async () => {
    const pm = await open({
      trips: { v: 1, items: [trip({ stays: [stay()], journeys: [flight()] })] },
    });
    store.changeJourney("t1", "f1", flight({ number: "XY 1" }));
    store.addStay("t1", stay({ town: "Porto", from: "2026-03-10", to: "2026-03-14" }));
    store.changeStay("t1", "s1", stay({ where: "Example Hotel" }));
    expect(store.get().trips[0]).toMatchObject({
      to: "2026-03-14",
      journeys: [{ id: "f1", number: "XY 1" }],
      stays: [{ id: "s1", where: "Example Hotel" }, { town: "Porto" }],
    });
    store.removeJourney("t1", "f1");
    store.removeStay("t1", "s1");
    expect(store.get().trips[0]).toMatchObject({ journeys: [], stays: [{ town: "Porto" }] });
    store.removeTrip("t1");
    await settled(pm);
    expect(kept(pm)?.items).toEqual([]);
    expect(labels(pm)).toEqual([]);
  });

  it("remembers where the person lives", async () => {
    const pm = await open();
    store.setHome("NL");
    await settled(pm);
    expect(pm.storage.get("settings")?.value).toEqual({ v: 1, home: "NL" });
    store.setHome(null);
    expect(store.get().home).toBeNull();
  });
});

describe("what is left for World Map", () => {
  const layers = (pm: MemoryPm) => pm.of("map.layer.set").map(({ args }) => args as MapLayer);
  const past = trip({
    from: "2026-01-03",
    to: "2026-01-10",
    journeys: [flight({ day: "2026-01-03" })],
  });

  it("is all of it at the start, and again after each change, once for several in a row", async () => {
    const pm = await open({ trips: { v: 1, items: [past] } });
    expect(layers(pm).map(({ routes }) => routes.length)).toEqual([1]);
    store.addSeen(
      new Map([["2025-05-01", [{ town: "Porto", country: "PT", count: 3, at: null }]]]),
    );
    await settled(pm);
    expect(layers(pm)[layers(pm).length - 1].spots.map(([, , , year]) => year)).toContain(2025);
    const before = layers(pm).length;
    store.removeTrip("t1");
    store.addTrip({ ...draft, from: "2026-01-20", to: "2026-01-21" }, lisbon);
    await settled(pm);
    expect(layers(pm)).toHaveLength(before + 1);
    expect(layers(pm)[before].routes).toEqual([]);
    store.forgetSeen();
    await settled(pm);
    expect(layers(pm)[layers(pm).length - 1].spots.map(([, , , year]) => year)).toEqual([2026]);
  });

  it("is nothing while the trips can't be read", async () => {
    expect(layers(await open({ trips: { v: 9 } }))).toEqual([]);
  });

  it("is the person's to forbid without a word about it, and any other trouble is said", async () => {
    await open({}, { "map.layer.set": refuse("MOD-2001") });
    expect(store.get().notice).toBeNull();
    store.close();
    await open({}, { "map.layer.set": refuse("MOD-9001", "PM failed.") });
    expect(store.get().notice).toBe("World Map couldn't be brought up to date. PM failed.");
  });
});

describe("when something is in the way", () => {
  it("leaves alone what it can't read, and sends the Calendar nothing", async () => {
    const pm = await open({ trips: { v: 9 } });
    expect(store.get()).toMatchObject({ locked: true, trips: [] });
    store.addTrip(draft, lisbon);
    await settled(pm);
    expect(pm.of("storage.set")).toEqual([]);
    expect(pm.of("calendar.overlay.set")).toEqual([]);
  });

  it("makes a change again when another window wrote first", async () => {
    const pm = await open();
    pm.storage.set("trips", { value: { v: 1, items: [trip()] }, revision: 5 });
    store.addTrip(draft, lisbon);
    await settled(pm);
    expect(kept(pm)?.items).toHaveLength(2);
    expect(store.get().trips).toHaveLength(2);
  });

  it("says that a change wasn't kept, and takes it off the page", async () => {
    const pm = await open();
    pm.answer("storage.set", refuse("MOD-4002", "There is no room."));
    store.addTrip(draft, lisbon);
    await settled(pm);
    expect(store.get()).toMatchObject({
      trips: [],
      notice: "Your change wasn't saved. There is no room.",
    });
    expect(labels(pm)).toEqual([]);
    store.dismissNotice();
    expect(store.get().notice).toBeNull();
  });

  it("refuses a draft that can't be kept", async () => {
    await open();
    store.addTrip({ ...draft, to: "2026-01-01" }, lisbon);
    expect(store.get()).toMatchObject({ trips: [], notice: "That can't be kept as it is." });
  });
});
