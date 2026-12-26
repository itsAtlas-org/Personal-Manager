// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { area, status } from "../testing";
import { FIRST_VIEW } from "../map/view";
import { noticeFor } from "./notice";
import { CODE, PmError, type Area } from "./pm";
import { NOTHING_MISSING, type MapState } from "./store";

const say = (over: Partial<MapState>) =>
  noticeFor({
    isReady: true,
    status: status({ streaming: true }),
    statusProblem: null,
    windowProblem: null,
    drawProblem: null,
    view: FIRST_VIEW,
    showAreas: true,
    missing: NOTHING_MISSING,
    hasPieces: true,
    wantsArea: false,
    round: 0,
    ...over,
  });
const missing = (over: Partial<MapState["missing"]>) => ({ ...NOTHING_MISSING, ...over });
const areas = (...states: Area["state"][]) =>
  status({ areas: states.map((state) => area({ state })) });

describe("the one line under the map", () => {
  it("is not there when nothing is wrong, nor before PM has said anything", () => {
    expect(say({})).toBeNull();
    expect(say({ status: null })).toBeNull();
  });

  it("leaves it to the first choice, until the person has said that they want an area", () => {
    const bare = { status: status(), hasPieces: false, missing: missing({ unavailable: "all" }) };
    expect(say(bare)).toBeNull();
    expect(say({ ...bare, hasPieces: null })).toBeNull();
    expect(say({ ...bare, wantsArea: true })).toEqual({
      text: "Go to the place you want on this outline, then choose Download this area.",
    });
    // With streaming off, what PM kept is still there: then this is a map like any other.
    expect(say({ ...bare, hasPieces: true })?.text).toBe("This part isn't on your computer.");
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
        status: status({ areas: [there] }),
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
    // PM keeps a window that was just closed shut for ten seconds.
    expect(say({ windowProblem: new PmError("No.", CODE.tooFast) })?.text).toMatch(
      /so soon after it was closed. Try once more in a few seconds/,
    );
  });

  it("says that a part is still on its way where an area is being downloaded", () => {
    const at = (lng: number, over: Partial<MapState> = {}) =>
      say({
        status: areas("downloading", "missing"),
        view: { ...FIRST_VIEW, lng, lat: 35, zoom: 14 },
        missing: missing({ unavailable: "some" }),
        ...over,
      });
    expect(at(-30)).toEqual({
      text: "This part is still being downloaded.",
      action: { does: "window", label: "Map data" },
    });
    expect(at(-31)?.text).toBe("Some of this part isn't on your computer.");
    expect(at(-30, { status: areas("partial") })?.text).toBe(
      "Some of this part isn't on your computer.",
    );
    expect(at(-30, { missing: NOTHING_MISSING })).toBeNull();
  });

  it("says that an area can't be found where nothing else fills the gap", () => {
    const gone = (over: Partial<MapState>) =>
      say({ status: areas("missing"), missing: missing({ unavailable: "all" }), ...over });
    const LOST = /^PM can't find the map data you downloaded/;
    expect(gone({ hasPieces: false })?.text).toMatch(LOST);
    // What PM kept while it streamed may be there all the same, for some of it.
    expect(gone({})?.text).toMatch(LOST);
    expect(gone({ missing: NOTHING_MISSING })).toBeNull();
    // The person is told to connect the drive, and not to download the same area again.
    const at = (lng: number, ready: Partial<Area>, unavailable: "some" | "all" = "all") =>
      gone({
        status: status({ areas: [area(ready), area({ id: "a2", state: "missing" })] }),
        view: { ...FIRST_VIEW, lng, lat: 35, zoom: 14 },
        missing: missing({ unavailable }),
      })?.text;
    const ELSEWHERE = { bounds: [10, 20, 11, 21] } satisfies Partial<Area>;
    expect(at(-30, ELSEWHERE)).toMatch(LOST);
    expect(at(-31, ELSEWHERE)).toBe("This part isn't on your computer.");
    expect(at(-30, { maxZoom: 13 })).toMatch(LOST);
    // The same area was downloaded again since: the drive would bring nothing more.
    expect(at(-30, {}, "some")).toBe("Some of this part isn't on your computer.");
  });
});
