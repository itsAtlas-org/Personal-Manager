// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from "vitest";
import codes from "../../../../ERROR_CODES.md?raw";
import { CODE, PmError, connectPm } from "../lib/pm";
import { memoryPm, refuse } from "../testing";
import { createHealthStore, readSettings } from "./store";
import { ANSWER, TRIPS } from "./testing";

afterEach(() => connectPm(null));

const NOW = () => new Date(2026, 2, 5, 9);

describe("what was kept", () => {
  it("is read whatever it is", () => {
    const first = {
      span: "day",
      as: "chart",
      movement: "steps",
      body: "resting_heart_rate",
      trips: false,
    };
    for (const odd of [
      null,
      3,
      "year",
      [],
      { span: "decade", as: 1, movement: "weight", trips: 1 },
    ])
      expect(readSettings(odd)).toEqual(first);
    const kept = { span: "year", as: "table", movement: "distance", body: "weight", trips: true };
    expect(readSettings({ ...kept, later: true })).toEqual(kept);
  });

  it("is written one change after the other, and never over what couldn't be read", async () => {
    const pm = await memoryPm({ answers: { "health.read": ANSWER } });
    const store = createHealthStore(undefined, NOW);
    await store.start();
    store.change({ as: "table" });
    store.change({ span: "month" });
    await store.idle();
    expect(pm.storage.get("settings")).toMatchObject({
      revision: 2,
      value: { span: "month", as: "table" },
    });
    const broken = await memoryPm({
      answers: {
        "health.read": ANSWER,
        "storage.get": { refuse: { code: "MOD-5001", message: "" } },
      },
    });
    const other = createHealthStore(undefined, NOW);
    await other.start();
    other.change({ as: "table" });
    await other.idle();
    expect(other.get().settings.as).toBe("table");
    expect(broken.of("storage.set")).toEqual([]);
  });
});

describe("the days on the page", () => {
  it("are asked for together with as many before them, and a day with all that says what is usual", async () => {
    const read = vi.fn(async () => ANSWER);
    const store = createHealthStore(read, NOW);
    await store.start();
    store.change({ span: "week" });
    await vi.waitFor(() => expect(store.get().answer?.span).toBe("week"));
    store.move(-1);
    await vi.waitFor(() => expect(store.get().answer?.of.from).toBe("2026-02-23"));
    store.goTo("2026-03-05");
    store.change({ span: "year" });
    await vi.waitFor(() => expect(store.get().answer?.span).toBe("year"));
    expect(read.mock.calls.slice(0, 3)).toEqual([
      ["2025-11-13", "2026-03-06"],
      ["2026-02-23", "2026-03-09"],
      ["2026-02-16", "2026-03-02"],
    ]);
    expect(read.mock.lastCall).toEqual(["2025-01-01", "2027-01-01"]);
  });

  it("begin with the newest day there is something of, and only the first time", async () => {
    const early = { ...ANSWER, last: "2026-03-03", days: ANSWER.days.slice(0, 4), sessions: [] };
    const store = createHealthStore(async () => early, NOW);
    await store.start();
    expect(store.get()).toMatchObject({
      shown: { from: "2026-03-03", to: "2026-03-04" },
      answer: { of: { from: "2026-03-03" } },
    });
    store.goTo("2026-03-05");
    await store.refresh();
    await vi.waitFor(() => expect(store.get().answer?.of.from).toBe("2026-03-05"));
    expect(store.get().shown.from).toBe("2026-03-05");
  });

  it("go from a year to its last week, or to today's where that is in it", async () => {
    const store = createHealthStore(async () => ANSWER, NOW);
    store.change({ span: "year" });
    store.move(-1);
    store.change({ span: "week" });
    expect(store.get().shown.from).toBe("2025-12-29");
    store.goTo("2026-03-05");
    store.change({ span: "year" });
    store.change({ span: "month" });
    expect(store.get().shown.from).toBe("2026-03-01");
  });
});

describe("when PM won't say", () => {
  it("nothing stays on a page that may not have it, and a slip leaves what was there", async () => {
    let fail: Error | null = null;
    const store = createHealthStore(async () => {
      if (fail) throw fail;
      return ANSWER;
    }, NOW);
    await store.refresh();
    fail = new PmError("PM is locked.", "MOD-5001");
    await store.refresh();
    expect(store.get()).toMatchObject({
      answer: { said: ANSWER },
      problem: { text: "PM is locked.", permission: false },
    });
    fail = new PmError("No.", CODE.permissionOff);
    await store.refresh();
    expect(store.get()).toMatchObject({ answer: null, problem: { permission: true } });
    expect(codes).toContain(CODE.permissionOff);
  });
});

describe("the trips", () => {
  it("are asked for only when they are wanted, and then the days of one are asked for whole", async () => {
    const pm = await memoryPm({
      answers: { "health.read": ANSWER, "trips.read": { left: TRIPS } },
    });
    const store = createHealthStore(undefined, NOW);
    await store.start();
    expect(store.get().away).toBeNull();
    expect(pm.of("trips.read")).toEqual([]);
    store.goTo("2026-02-26");
    store.change({ trips: true, span: "week" });
    await vi.waitFor(() => expect(store.get().away?.trips).toHaveLength(1));
    // The week of 23 February, and the trip that goes on until 2 March.
    await vi.waitFor(() =>
      expect(pm.of("health.read").pop()?.args).toEqual({ from: "2026-02-16", to: "2026-03-03" }),
    );
    store.change({ trips: false });
    await vi.waitFor(() => expect(store.get().away).toBeNull());
    await store.idle();
    expect(pm.of("trips.read")).toHaveLength(1);
  });

  it("that PM won't say leave the figures as they are", async () => {
    await memoryPm({
      seed: { settings: { trips: true } },
      answers: { "health.read": ANSWER, "trips.read": refuse("MOD-2001") },
    });
    const store = createHealthStore(undefined, NOW);
    await store.start();
    expect(store.get()).toMatchObject({ away: null, problem: null });
    expect(store.get().awayProblem).toContain("isn't allowed to read your trips");
    expect(store.get().answer?.said).toEqual(ANSWER);
  });
});
