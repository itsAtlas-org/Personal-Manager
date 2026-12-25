// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { area } from "../testing";
import { FIRST_VIEW } from "../map/view";
import { noticeFor } from "./notice";
import { CODE, PmError, type Area, type MapStatus } from "./pm";
import { NOTHING_MISSING, type MapState } from "./store";

const from = (over: Partial<MapStatus> = {}): MapStatus => ({
  streaming: false,
  streamMaxZoom: 14,
  attribution: "",
  areas: [],
  ...over,
});
const say = (over: Partial<MapState>) =>
  noticeFor({
    isReady: true,
    status: from({ streaming: true }),
    statusProblem: null,
    windowProblem: null,
    drawProblem: null,
    view: FIRST_VIEW,
    showAreas: true,
    missing: NOTHING_MISSING,
    round: 0,
    ...over,
  });
const missing = (over: Partial<MapState["missing"]>) => ({ ...NOTHING_MISSING, ...over });
const areas = (...states: Area["state"][]) =>
  from({ areas: states.map((state) => area({ state })) });

describe("the one line under the map", () => {
  it("is not there when nothing is wrong, nor before PM has said anything", () => {
    expect(say({})).toBeNull();
    expect(say({ status: null })).toBeNull();
    // The first choice says it all.
    expect(say({ status: from() })).toBeNull();
  });

  it("says what isn't on this computer, with a way to get it", () => {
    expect(say({ missing: missing({ unavailable: "all" }) })).toEqual({
      text: "This part isn't on your computer.",
      action: { does: "area", label: "Get this part" },
    });
    expect(say({ missing: missing({ unavailable: "some" }) })?.text).toBe(
      "Some of this part isn't on your computer.",
    );
  });

  it("says that only closer detail is missing where a whole area is here", () => {
    const near = (zoom: number, lng: number, there: Area) =>
      say({
        status: from({ areas: [there] }),
        view: { ...FIRST_VIEW, lng, lat: 35, zoom },
        missing: missing({ unavailable: "all" }),
      })?.text;
    const at = (lng: number, there: Area) => near(12, lng, there);
    const CLOSER = "Closer detail of this part isn't on your computer.";
    const NOT_HERE = "This part isn't on your computer.";
    expect(at(-30, area({ maxZoom: 10 }))).toBe(CLOSER);
    expect(at(-31, area({ maxZoom: 10 }))).toBe(NOT_HERE);
    expect(at(-30, area({ maxZoom: 10, state: "partial" }))).toBe(NOT_HERE);
    // The map has just come here, and what was missing where it came from is all it knows. This area lacks
    // nothing, however close the map is: there is no closer data than 14.
    expect(near(10.9, -30, area({ maxZoom: 10 }))).toBe(NOT_HERE);
    expect(near(14, -30, area({ maxZoom: 14 }))).toBe(NOT_HERE);
    expect(near(17, -30, area({ maxZoom: 14 }))).toBe(NOT_HERE);
    expect(near(17, -30, area({ maxZoom: 13 }))).toBe(CLOSER);
    // Across the 180 degree line.
    const across = area({ maxZoom: 10, bounds: [170, 30, -170, 40] });
    expect([at(175, across), at(-175, across), at(0, across)]).toEqual([CLOSER, CLOSER, NOT_HERE]);
  });

  it("says why streets are held back", () => {
    expect(say({ missing: missing({ held: true }) })).toEqual({
      text: "Streets aren't streamed while people are shown, so no one learns whose street you're looking at.",
      action: { does: "window", label: "Map data" },
    });
  });

  it("says that a part failed before anything else about it, once", () => {
    const all = missing({ unavailable: "some", held: true, failed: true });
    expect(say({ missing: all, drawProblem: new PmError("No.", "MOD-6002") })).toEqual({
      text: "Part of the map didn't load.",
      action: { does: "retry", label: "Try again" },
    });
  });

  it.each([
    [CODE.permissionOff, /isn't allowed to use map data.*Mods tab/],
    [CODE.unknownCall, /This version of PM can't show map data/],
  ])("says what %s means, whichever call met it", (code, text) => {
    const problem = new PmError("No.", code);
    expect(say({ statusProblem: problem })?.text).toMatch(text);
    expect(say({ windowProblem: problem })?.text).toMatch(text);
    expect(say({ missing: missing({ failed: true }), drawProblem: problem })?.text).toMatch(text);
  });

  it("says when PM is gone, can't say, or opened no window", () => {
    expect(say({ statusProblem: new PmError("Bye.", null, true) })?.text).toMatch(
      /lost its connection/,
    );
    expect(say({ statusProblem: new PmError("No.", "MOD-9001") })).toMatchObject({
      text: "PM couldn't say what map data you have.",
      action: { does: "retry" },
    });
    expect(say({ windowProblem: new PmError("No.", "MOD-9001") })?.text).toMatch(
      /couldn't open its Map data window/,
    );
  });

  it("says what an area is waiting for when there is nothing else to draw", () => {
    expect(say({ status: areas("downloading", "missing") })?.text).toMatch(/is downloading/);
    expect(say({ status: areas("missing") })?.text).toMatch(/can't find the map data/);
    expect(say({ status: areas("ready", "downloading", "missing") })).toBeNull();
  });
});
