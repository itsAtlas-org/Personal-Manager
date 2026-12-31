// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { PEOPLE, person } from "./testing";
import { buildGraph } from "./graph";
import { layOut, type Places } from "./layout";

const ALL = { you: true, names: true };

/** All at once; `clock` says the time, and each look at it takes 5 ms. */
function placesOf(people = PEOPLE, before: Places = new Map()) {
  let places: Places | null = null;
  let goes = 0;
  let clock = 0;
  const waiting: (() => void)[] = [];
  layOut(
    buildGraph(people, ALL),
    before,
    (done) => (places = done),
    () => (clock += 5),
    (go) => waiting.push(go),
  );
  for (let go = waiting.shift(); go; go = waiting.shift()) {
    goes += 1;
    go();
  }
  return { places: places as unknown as Places, goes };
}

it("gives everybody a place of their own, the same each time, and lets the page breathe", () => {
  const { places, goes } = placesOf();
  const all = [...places.values()];
  expect(all).toHaveLength(7);
  expect(goes).toBeGreaterThan(50);
  for (const [n, a] of all.entries()) {
    for (const b of all.slice(n + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(30);
  }
  expect(placesOf().places).toEqual(places);
});

it("somebody new moves the others only a little", () => {
  const { places } = placesOf();
  const more = [...PEOPLE, person("eve", "Eve", { toYou: ["friend"] })];
  const after = placesOf(more, places).places;
  expect(after.has("eve")).toBe(true);
  for (const [id, at] of places) {
    const now = after.get(id);
    expect(Math.hypot((now?.x ?? 1e9) - at.x, (now?.y ?? 1e9) - at.y), id).toBeLessThan(90);
  }
});

it("called off, it never answers", () => {
  const waiting: (() => void)[] = [];
  let answered = false;
  let clock = 0;
  const stop = layOut(
    buildGraph(PEOPLE, ALL),
    new Map(),
    () => (answered = true),
    () => (clock += 50),
    (go) => waiting.push(go),
  );
  stop();
  waiting.forEach((go) => go());
  expect(waiting).toHaveLength(1);
  expect(answered).toBe(false);
});
