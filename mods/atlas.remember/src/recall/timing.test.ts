// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// When things come back: often at the start, then less and less, and once more before the day they are for.

import { describe, expect, it } from "vitest";
import { at, deck, HOUR, NOW } from "./testing";
import {
  answered,
  dueAt,
  fresh,
  isAsked,
  lastLook,
  MISSED_OFTEN,
  nextAfter,
  sticks,
} from "./timing";
import type { Ask, Rating } from "./types";

/** Answer at the moment it is due, each time. */
function go(ratings: readonly Rating[], from = NOW): { ask: Ask; at: number[] } {
  let ask = fresh(from);
  const times: number[] = [];
  for (const rating of ratings) {
    const when = Math.max(from, ask.due);
    times.push(when);
    ask = answered(ask, rating, when);
  }
  return { ask, at: [...times, ask.due] };
}

const DAY = 24 * HOUR;

describe("answered", () => {
  it("asks a new thing at once, in a few hours, and the next day", () => {
    const { at: times } = go(["knew", "knew"]);
    expect(times).toEqual([NOW, NOW + 4 * HOUR, at(3)]);
  });

  it("then waits longer each time it was known, up to a year", () => {
    const { ask, at: times } = go(Array<Rating>(14).fill("knew"));
    const waits = times.slice(3).map((time, n) => Math.round((time - times[n + 2]) / DAY));
    expect(waits[0]).toBeGreaterThanOrEqual(2);
    for (const [n, wait] of waits.slice(1).entries()) {
      expect(wait).toBeGreaterThanOrEqual(waits[n]);
    }
    // From the evening it was looked at to a morning a year on.
    expect(Math.max(...waits)).toBeLessThanOrEqual(366);
    expect(Math.max(...waits)).toBeGreaterThanOrEqual(364);
    expect(sticks(ask)).toBe(true);
  });

  it("brings nothing later in the evening: it waits for the morning", () => {
    expect(answered(fresh(at(2, 19)), "knew", at(2, 19)).due).toBe(at(3));
  });

  it("keeps what was forgotten due, and starts over once it is there", () => {
    const { ask } = go(["knew", "knew", "knew"]);
    const lost = answered(ask, "no", ask.due);
    expect([lost.step, lost.due]).toEqual([0, ask.due]);
    expect(sticks(lost)).toBe(false);
    const back = answered(lost, "knew", lost.due + 60_000);
    // FSRS has counted the slip: the look a minute later is no memory of its own.
    expect(back.trace).toEqual(lost.trace);
    expect(back.due).toBe(lost.due + 60_000 + 4 * HOUR);
    expect(answered(back, "knew", back.due).due).toBeGreaterThan(back.due);
  });

  it("brings back sooner what was almost known", () => {
    const { ask } = go(["knew", "knew"]);
    const [almost, knew] = (["almost", "knew"] as const).map((r) => answered(ask, r, ask.due).due);
    expect(almost).toBeLessThan(knew);
    expect(answered(fresh(NOW), "almost", NOW).step).toBe(1);
  });

  it("counts what was forgotten once it was known, not what never was", () => {
    expect(go(["no", "no", "knew"]).ask.missed).toBe(0);
    expect(go(["knew", "no", "no", "knew", "no"]).ask.missed).toBe(2);
    expect(
      go(["knew", ...Array<Rating[]>(MISSED_OFTEN).fill(["no", "knew"]).flat()]).ask.missed,
    ).toBe(MISSED_OFTEN);
  });

  it("remembers when it was asked for the first time", () => {
    expect(go(["knew", "knew", "knew"]).ask.trace?.first).toBe(NOW);
  });

  it("lets go of a day it was moved to", () => {
    expect(answered({ ...fresh(NOW), moved: NOW }, "knew", NOW).moved).toBe(null);
  });
});

describe("dueAt", () => {
  const meeting = { start: new Date(at(4, 10)).toISOString(), allDay: false };
  const known = (last: number): Ask => ({
    step: 3,
    due: at(20),
    moved: null,
    trace: { stability: 18, difficulty: 5, last, first: last },
    missed: 0,
  });

  it("gives what is well known a last look before its day, and only one", () => {
    const set = deck("a", [], { when: meeting });
    expect(lastLook(meeting)).toBe(at(3, 19));
    expect(dueAt(known(at(1)), set, NOW)).toBe(at(3, 19));
    expect(dueAt(known(at(3, 20)), set, at(3, 21))).toBe(at(20));
  });

  it("never puts off what is due before that", () => {
    expect(dueAt(fresh(NOW), deck("a", [], { when: meeting }), NOW)).toBe(NOW);
  });

  it("moves with the meeting, and forgets it once it is over", () => {
    const later = { start: new Date(at(9, 10)).toISOString(), allDay: false };
    expect(dueAt(known(at(1)), deck("a", [], { when: later }), NOW)).toBe(at(8, 19));
    const kept = deck("a", [], { when: meeting, keep: true });
    expect(dueAt(known(at(1)), kept, at(5))).toBe(at(20));
  });

  it("comes when the person said, whatever else holds", () => {
    const moved = { ...known(at(1)), moved: at(3, 7) };
    expect(dueAt(moved, deck("a", [], { when: meeting }), at(3, 20))).toBe(at(3, 7));
  });
});

it("the next time on a button is the one the answer brings, last look and all", () => {
  const test = { when: { start: new Date(at(3, 9)).toISOString(), allDay: false } };
  const { ask } = go(["knew", "knew"]);
  for (const rating of ["almost", "knew"] as const) {
    expect(nextAfter(ask, rating, deck("a"), ask.due)).toBe(answered(ask, rating, ask.due).due);
  }
  expect(nextAfter(fresh(NOW), "knew", deck("a", [], test), NOW)).toBe(NOW + 4 * HOUR);
  expect(nextAfter(ask, "knew", deck("a", [], test), NOW)).toBe(at(2, 18));
});

it("a set stops after its day unless it is kept, and an all-day one lasts the whole day", () => {
  const test = { when: { start: "2027-03-02", allDay: true } };
  expect(isAsked(deck("a", [], test), at(2, 23))).toBe(true);
  expect(isAsked(deck("a", [], test), at(3, 1))).toBe(false);
  expect(isAsked(deck("a", [], { ...test, keep: true }), at(3, 1))).toBe(true);
  expect(isAsked(deck("a"), at(3, 1))).toBe(true);
});
