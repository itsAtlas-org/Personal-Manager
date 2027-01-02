// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { OWN, status } from "../testing";
import type { SavedPlace } from "../lib/saved";
import { palette } from "./colors";
import { OWN_DOTS, SAVED_DOTS, drawOwn, drawSaved } from "./saved";
import { buildStyle } from "./style";
import { zoomToSaved } from "./view";

const place = (over: Partial<SavedPlace> = {}): SavedPlace => ({
  ...{ name: "Harbour Bakery", list: "", lat: 55.1, lon: 9.2, isExact: true },
  ...over,
});
const PLACES = [place(), place({ list: "Lakes", isExact: false }), place({ list: "Lakes" })];

describe("the saved places on the map", () => {
  it("keep their numbers when only one list is drawn", () => {
    expect(drawSaved(PLACES, null, null).features).toHaveLength(3);
    const lakes = drawSaved(PLACES, "Lakes", 2).features.map(({ properties }) => properties);
    expect(lakes).toEqual([
      { n: 1, name: "Harbour Bakery", about: 1, chosen: 0 },
      { n: 2, name: "Harbour Bakery", about: 0, chosen: 1 },
    ]);
    expect(drawSaved(PLACES, "Gone", null).features).toEqual([]);
  });

  it("are in the picture only while they are shown, under the people's pins", () => {
    const scene = {
      ...{ colors: palette({}), streets: null, textScale: 1, hasData: true },
      ...{ areas: [], travels: null, own: null, pins: [], chosen: null },
    };
    const ids = (saved: ReturnType<typeof drawSaved> | null) =>
      buildStyle({ ...scene, saved }).layers.map(({ id }) => id);
    expect(ids(null).filter((id) => id.startsWith("saved"))).toEqual([]);
    const shown = ids(drawSaved(PLACES, null, null));
    expect(shown.filter((id) => id.startsWith("saved"))).toEqual([SAVED_DOTS, "saved-names"]);
    expect(shown[shown.length - 1]).not.toBe("saved-names");
  });

  it("their own places are over those, and open where PM knows only the town", () => {
    const own = drawOwn(OWN, 1);
    expect(own.features.map(({ properties }) => properties)).toEqual([
      { n: 0, name: "Gull Steps", about: 0, chosen: 0 },
      { n: 1, name: "Aunt Rowan's", about: 1, chosen: 1 },
    ]);
    const ids = buildStyle({
      ...{ colors: palette({}), streets: null, textScale: 1, hasData: true },
      ...{ areas: [], travels: null, pins: [], chosen: null },
      ...{ saved: drawSaved(PLACES, null, null), own },
    }).layers.map(({ id }) => id);
    const places = ids.filter((id) => /^(saved|own)-/.test(id));
    expect(places).toEqual([SAVED_DOTS, OWN_DOTS, "saved-names", "own-names"]);
  });

  it("a name made to do harm is one short plain line", () => {
    const hostile = place({ name: `<b>\u202egnp.\n${"a".repeat(200)}` });
    const scene = {
      ...{ colors: palette({}), streets: null, textScale: 1, hasData: true },
      ...{ areas: [], travels: null, own: null, pins: [], chosen: null },
      saved: drawSaved([hostile], null, null),
    };
    const { saved } = buildStyle(scene).sources as Record<string, { data?: unknown }>;
    const name = (saved.data as ReturnType<typeof drawSaved>).features[0].properties?.name;
    expect(name).not.toMatch(/[\u202e\n]/);
    expect(name.length).toBeLessThan(80);
  });
});

describe("how close the map goes to one", () => {
  it("is to its street while the map is streamed that far, and less for one about there", () => {
    const streets = status({ streaming: true, streamMaxZoom: 14 });
    const exact = zoomToSaved(place(), streets, true);
    const about = zoomToSaved(place({ isExact: false }), streets, true);
    expect(exact).toBe(15);
    expect(about).toBe(13);
  });

  it("is to its town while PM holds streets back, and to its country on the outline", () => {
    const held = status({ streaming: true, streamMaxZoom: 10 });
    expect(zoomToSaved(place(), held, true)).toBeLessThanOrEqual(11);
    expect(zoomToSaved(place(), null, null)).toBe(4);
  });
});
