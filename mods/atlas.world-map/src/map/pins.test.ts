// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { spot } from "../testing";
import { Pins, type Pin } from "./pins";
import { CLOSEST_ZOOM } from "./view";

const at = (n: number, lon: number, lat: number, kind: "address" | "now" = "address") =>
  spot({ n, kind, position: { lon, lat, precision: "building" } });
const groups = (pins: Pin[]) => pins.map(({ members }) => [...members].sort((a, b) => a - b));

describe("the pins", () => {
  it("one place is a pin of its own kind, exactly where it is", () => {
    const pins = new Pins([at(1, -30.123456789, 35.987654321), at(2, 10, 50, "now")]);
    for (const step of [0, 7, CLOSEST_ZOOM]) {
      expect(pins.at(step)).toEqual([
        { n: 1, members: [1], shape: "address", lng: -30.123456789, lat: 35.987654321 },
        { n: 2, members: [2], shape: "now", lng: 10, lat: 50 },
      ]);
    }
  });

  it("somebody without a position has none", () => {
    expect(new Pins([spot({ n: 1, position: null })]).at(3)).toEqual([]);
    expect(new Pins([]).at(3)).toEqual([]);
  });

  it("places at the same door share one at any distance", () => {
    const pins = new Pins([at(1, -30, 35), at(2, -30, 35), at(3, -30, 35, "now")]);
    for (let step = 0; step <= CLOSEST_ZOOM; step += 1) {
      const [pin, ...others] = pins.at(step);
      expect(others).toEqual([]);
      expect(pin).toMatchObject({ n: 1, members: [1, 2, 3], shape: "group" });
      expect(pin.lng).toBeCloseTo(-30, 9);
      expect(pin.lat).toBeCloseTo(35, 9);
    }
  });

  it("places share one from where they come too close to tell apart", () => {
    // 0.1 of a degree is 36 pixels at zoom 8, and twice that at 9.
    const pins = new Pins([at(1, -30, 0), at(2, -29.9, 0)]);
    expect(groups(pins.at(9))).toEqual([[1], [2]]);
    expect(groups(pins.at(8))).toEqual([[1, 2]]);
    expect(pins.at(8)[0].lng).toBeCloseTo(-29.95, 9);
    // With larger text the pins are larger too.
    expect(groups(new Pins([at(1, -30, 0), at(2, -29.9, 0)], 2).at(9))).toEqual([[1, 2]]);
  });

  it("places on either side of the 180 degree line are as near as they are", () => {
    const pins = new Pins([at(1, 179.95, 0), at(2, -179.95, 0)]);
    expect(groups(pins.at(9))).toEqual([[1], [2]]);
    expect(groups(pins.at(8))).toEqual([[1, 2]]);
    expect(Math.abs(pins.at(8)[0].lng)).toBeCloseTo(180, 9);
    // One of them further from it: the pin stands between them, on that side.
    const [west] = new Pins([at(1, 179.99, 0), at(2, -179.95, 0)]).at(8);
    expect(west.lng).toBeCloseTo(-179.98, 9);
    const [east] = new Pins([at(1, -179.99, 0), at(2, 179.95, 0)]).at(8);
    expect(east.lng).toBeCloseTo(179.98, 9);
    // The line itself has two names.
    expect(groups(new Pins([at(1, 180, 0), at(2, -180, 0)]).at(CLOSEST_ZOOM))).toEqual([[1, 2]]);
  });

  it("places past the map's own edge stand on it", () => {
    const [north, south] = new Pins([at(1, 0, 90), at(2, 0, -90)]).at(5);
    expect([north.lat, south.lat]).toEqual([85, -85]);
    const [group] = new Pins([at(1, 0, -90), at(2, 0, -89)]).at(5);
    expect(group.lat).toBeCloseTo(-85, 9);
  });

  /** A crowd that is the same each time: 400 places over an invented country, many of them in one town. */
  const crowdAt = (lng: number) =>
    Array.from({ length: 400 }, (_, i) => {
      const random = (seed: number) => (Math.sin(seed * 12.9898) * 43758.5453) % 1;
      const spread = i % 3 === 0 ? 6 : 0.05;
      const lon = lng + random(i + 1) * spread;
      return at(i + 1, lon > 180 ? lon - 360 : lon, 35 + random(i + 1000) * spread);
    });
  const CROWD = crowdAt(-30);
  const CROWDS = [
    ["in the middle of the map", CROWD],
    ["across the 180 degree line", crowdAt(180)],
  ] as const;

  it.each(CROWDS)("everybody is in exactly one, however far away: a crowd %s", (_, crowd) => {
    const pins = new Pins(crowd);
    for (let step = CLOSEST_ZOOM; step >= 0; step -= 1) {
      const all = pins
        .at(step)
        .flatMap(({ members }) => members)
        .sort((a, b) => a - b);
      expect(all, `step ${step}`).toEqual(crowd.map(({ n }) => n));
    }
    expect(pins.at(0)).toHaveLength(1);
    expect(pins.at(CLOSEST_ZOOM).length).toBeGreaterThan(300);
  });

  it.each(CROWDS)("going closer only ever takes a group apart: a crowd %s", (_, crowd) => {
    const pins = new Pins(crowd);
    for (let step = 1; step <= CLOSEST_ZOOM; step += 1) {
      const before = new Map(
        pins.at(step - 1).flatMap((pin, i) => pin.members.map((n) => [n, i] as const)),
      );
      for (const { members } of pins.at(step)) {
        expect(new Set(members.map((n) => before.get(n))).size, `step ${step}`).toBe(1);
      }
    }
  });

  it("are the same whichever distance is asked for first", () => {
    const [down, up] = [new Pins(CROWD), new Pins(CROWD)];
    const fromFar = [3, 9, 15].map((step) => up.at(step));
    const fromNear = [15, 9, 3].map((step) => down.at(step)).reverse();
    expect(fromFar).toEqual(fromNear);
  });

  it("take a distance between two steps for the further one, and one past the ends for the end", () => {
    const pins = new Pins(CROWD);
    expect(pins.at(9.9)).toEqual(pins.at(9));
    expect(pins.at(-2)).toEqual(pins.at(0));
    expect(pins.at(30)).toEqual(pins.at(CLOSEST_ZOOM));
  });
});

describe("where a group comes apart", () => {
  const pins = new Pins([at(1, -30, 0), at(2, -29.9, 0), at(3, -30, 0)]);

  it("is the first step at which they aren't all in one pin", () => {
    expect(pins.apart([1, 2, 3], 2, 16)).toBe(9);
    expect(pins.of(2, 9)?.members).toEqual([2]);
  });

  it("is as close as the map goes by itself when that is too far away, or they share a door", () => {
    expect(pins.apart([1, 2, 3], 2, 7)).toBe(7);
    expect(pins.apart([1, 3], 9, 16)).toBe(16);
    expect(pins.apart([1, 3], 17, 10)).toBe(10);
  });
});
