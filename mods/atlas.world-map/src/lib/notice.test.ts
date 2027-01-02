// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { OWN, area, spot, status, travels } from "../testing";
import { FIRST_VIEW } from "../map/view";
import { noticeFor } from "./notice";
import { CODE, PmError, type Area } from "./pm";
import { FIRST_SHOWN, NOTHING_MISSING, type MapState } from "./store";

const say = (over: Partial<MapState>, isListOpen = false) =>
  noticeFor(
    {
      isReady: true,
      status: status({ streaming: true }),
      statusProblem: null,
      windowProblem: null,
      drawProblem: null,
      view: FIRST_VIEW,
      ...FIRST_SHOWN,
      missing: NOTHING_MISSING,
      spots: null,
      peopleProblem: null,
      travels: null,
      travelsProblem: null,
      own: null,
      ownProblem: null,
      year: null,
      saved: [],
      savedList: null,
      asked: null,
      hasPieces: true,
      wantsArea: null,
      round: 0,
      ...over,
    },
    isListOpen,
  );
const missing = (over: Partial<MapState["missing"]>) => ({ ...NOTHING_MISSING, ...over });
const areas = (...states: Area["state"][]) =>
  status({ areas: states.map((state) => area({ state })) });

const TRAVELS = [travels()];

describe("why there is no line and no hotspot", () => {
  it("is said while they are shown and there are none", () => {
    const shown = { showRoutes: true, showSpots: true };
    expect(say({ travels: [] })).toBeNull();
    expect(say(shown)?.text).toBe("Looking up where you've been…");
    expect(say({ ...shown, travels: [] })?.text).toMatch(/^Your flights and places come from/);
    expect(say({ ...shown, travels: [travels({ routes: [] })] })?.text).toMatch(/no flight/);
    expect(say({ ...shown, travels: [travels({ spots: [] })] })?.text).toMatch(/no place/);
    expect(say({ showSpots: true, travels: [travels({ routes: [] })] })).toBeNull();
    expect(say({ ...shown, travels: TRAVELS })).toBeNull();
  });

  it("is PM's to say when it can't, or may not", () => {
    const shown = { showSpots: true };
    expect(say({ ...shown, travelsProblem: new PmError("No.") })).toEqual({
      text: "PM couldn't say where you've been.",
      action: { does: "retry", label: "Try again" },
    });
    expect(say({ ...shown, travelsProblem: new PmError("No.", CODE.permissionOff) })?.text).toMatch(
      /isn't allowed to see where you've been.*Mods tab/,
    );
  });
});

describe("why none of their own places is there", () => {
  it("is said while they are shown, and what to do about it", () => {
    expect(say({ own: [] })).toBeNull();
    expect(say({ showOwn: true })?.text).toBe("Looking up your places…");
    expect(say({ showOwn: true, own: [] })?.text).toMatch(/Add them in the Teach tab/);
    expect(say({ showOwn: true, own: OWN })).toBeNull();
    const ownProblem = new PmError("No.");
    expect(say({ showOwn: true, ownProblem })?.action?.label).toBe("Try again");
    const notAllowed = new PmError("No.", CODE.permissionOff);
    expect(say({ showOwn: true, ownProblem: notAllowed })?.text).toMatch(
      /isn't allowed to see your places.*Mods tab/,
    );
  });
});

describe("the one line under the map", () => {
  it("is not there when nothing is wrong, nor before PM has said anything", () => {
    expect(say({})).toBeNull();
    expect(say({ status: null })).toBeNull();
  });

  it("leaves it to the first choice, until the person has said that they want an area", () => {
    const bare = { status: status(), hasPieces: false, missing: missing({ unavailable: "all" }) };
    expect(say(bare)).toBeNull();
    expect(say({ ...bare, hasPieces: null })).toBeNull();
    expect(say({ ...bare, wantsArea: "only" })).toEqual({
      text: "Go to the place you want on this outline, then choose Download this area.",
    });
    // With streaming off, what PM kept is still there: then this is a map like any other.
    expect(say({ ...bare, hasPieces: true })?.text).toBe("This part isn't on your computer.");
  });

  it("tells whoever wants both how to get an area, once the map is streamed, and lets them leave it", () => {
    const both = { wantsArea: "too" } as const;
    expect(say(both)).toEqual({
      text: "The map is streamed now. To keep a place on your computer too, go close to it, then choose Download this area.",
      action: { does: "leave", label: "Not now" },
    });
    // Not before that: the choice still stands there.
    expect(say({ ...both, status: status(), hasPieces: false })).toBeNull();
    // Whatever is wrong with the map comes first.
    expect(say({ ...both, missing: missing({ failed: true }) })?.text).toMatch(/^Part of the map/);
  });

  it("says what isn't on this computer, with a way to get it", () => {
    expect(say({ missing: missing({ unavailable: "all" }) })).toMatchObject({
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
    const held = { missing: missing({ held: true }) };
    expect(say({ ...held, showPeople: true })).toEqual({
      text: "Streets aren't streamed while people are shown, so no one learns whose street you're looking at.",
      action: { does: "window", label: "Map data" },
    });
    expect(say({ ...held, showSpots: true, travels: TRAVELS })?.text).toBe(
      "Streets aren't streamed while your travels are shown, so no one learns which streets you know.",
    );
    expect(say({ ...held, showOwn: true, own: OWN })?.text).toBe(
      "Streets aren't streamed while your places are shown, so no one learns which streets are yours.",
    );
    // PM couldn't be told that nobody is shown any more.
    expect(say(held)).toEqual({
      text: "PM still holds streets back, because people, your travels or your places were shown. If trying again is no use, open this tab again.",
      action: { does: "retry", label: "Try again" },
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
    expect(say({ windowProblem: { window: "data", error: problem } })?.text).toMatch(text);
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
    const error = new PmError("No.", "MOD-9001");
    expect(say({ windowProblem: { window: "data", error } })?.text).toMatch(
      /couldn't open its Map data window/,
    );
    // PM opens no window beside another of its dialogs, and says so as "too fast".
    const refused = new PmError("No.", CODE.tooFast);
    expect(say({ windowProblem: { window: "data", error: refused } })?.text).toBe(
      "PM couldn't open its Map data window just now. If something else is open in PM, close it, then try again.",
    );
    expect(say({ windowProblem: { window: "person", error } })?.text).toMatch(
      /couldn't open its People tab/,
    );
  });

  it("says why there is nobody on the map, before anything about the map itself", () => {
    const all = missing({ unavailable: "some", held: true, failed: true });
    const about = (problem: PmError) => say({ peopleProblem: problem, missing: all });
    expect(about(new PmError("No.", "MOD-9001"))).toEqual({
      text: "PM couldn't say where people are.",
      action: { does: "retry", label: "Try again" },
    });
    expect(about(new PmError("No.", CODE.permissionOff))).toMatchObject({
      text: "World Map isn't allowed to see where people live. You can allow it in PM's Mods tab.",
      action: { does: "retry" },
    });
    expect(about(new PmError("No.", CODE.unknownCall))).toEqual({
      text: "This version of PM can't show people on the map. Update PM, then open this tab again.",
    });
  });

  it("says why nobody is on the map while people are shown, when there is nothing else to say", () => {
    const home = spot();
    const lost = spot({ n: 2, group: "work", position: null });
    const why = (over: Partial<MapState>) => say({ showPeople: true, ...over })?.text;
    expect(say({ showPeople: true })).toEqual({
      text: "Looking up where people are…",
      isInList: true,
    });
    expect(why({ spots: [] })).toBe("Nobody in PM's People tab has an address yet.");
    expect(why({ spots: [home, lost], hidden: ["home", "work"] })).toBe(
      "Nobody has a place of the kinds you chose.",
    );
    expect(why({ spots: [home, lost], hidden: ["home"] })).toBe(
      "PM couldn't put any of the addresses on the map yet.",
    );
    expect(why({ spots: [home, lost] })).toBeUndefined();
    expect(say({ spots: [] })).toBeNull();
    // Over the outline too, and before PM has said what there is to draw.
    expect(why({ spots: [], status: status() })).toMatch(/^Nobody/);
    expect(why({ spots: [], status: null })).toMatch(/^Nobody/);
    expect(why({ spots: [], missing: missing({ held: true }) })).toMatch(/^Streets/);
    // A part that isn't here goes first only where the list says the rest.
    const view = { ...FIRST_VIEW, lng: -30, lat: 35, zoom: 14 };
    const gone = { showPeople: true, spots: [], missing: missing({ unavailable: "all" }), view };
    for (const [status, text] of [
      [areas("partial"), "This part isn't on your computer."],
      [areas("downloading"), "This part is still being downloaded."],
      [areas("missing"), "PM can't find the map data you downloaded."],
    ] as const) {
      expect(say({ ...gone, status })?.text).toMatch(/^Nobody/);
      expect(say({ ...gone, status }, true)?.text).toContain(text);
    }
    // What to do on the outline does go first: nobody else says it.
    const outline = { ...gone, status: status(), hasPieces: false, wantsArea: "only" as const };
    expect(say(outline)?.text).toMatch(/^Go to the place/);
  });

  it("says that a part is still on its way where an area is being downloaded", () => {
    const at = (lng: number, over: Partial<MapState> = {}) =>
      say({
        status: areas("downloading", "missing"),
        view: { ...FIRST_VIEW, lng, lat: 35, zoom: 14 },
        missing: missing({ unavailable: "some" }),
        ...over,
      });
    expect(at(-30)).toMatchObject({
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
