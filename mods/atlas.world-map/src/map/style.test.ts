// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { area } from "../testing";
import { palette } from "./colors";
import { GROUND_LAYER } from "./ground";
import { areaLabel, buildStyle, dataAddress, type Scene } from "./style";

const scene = (over: Partial<Scene> = {}): Scene => ({
  colors: palette({}),
  textScale: 1,
  hasData: true,
  areas: [],
  ...over,
});
const layerIds = (over?: Partial<Scene>) => buildStyle(scene(over)).layers.map(({ id }) => id);

/** A name made to do harm: markup, a turned line, and 200 characters. */
const HOSTILE = `<img src=x onerror=alert(1)>\u202egnp.\u2066{name}["get","id"]\u0000${"a".repeat(200)}`;

describe("the map before anything is chosen", () => {
  it("is the outline alone, and has nowhere to ask for more", () => {
    const { sources, layers } = buildStyle(scene({ hasData: false }));
    expect(Object.keys(sources)).toEqual(["outline", "shores", "areas"]);
    expect(JSON.stringify(sources)).not.toMatch(/:\/\//);
    expect(layers.filter((layer) => "source" in layer && layer.source === "map")).toEqual([]);
  });
});

describe("the map with data", () => {
  it("takes its data from PM and nothing at all from the web", () => {
    const style = buildStyle(scene());
    expect(style.sources.map).toMatchObject({
      type: "vector",
      tiles: ["pmtile://0/{z}/{x}/{y}"],
      maxzoom: 14,
      sparse: true,
    });
    expect(style).not.toHaveProperty("glyphs");
    expect(style).not.toHaveProperty("sprite");
    expect(JSON.stringify(style).match(/[a-z]+:\/\//g)).toEqual(["pmtile://"]);
    expect(JSON.stringify(style)).not.toMatch(/"(?:icon|fill|line|background)-(?:image|pattern)"/);
  });

  it("asks for its data under a new address each round, and changes nothing else", () => {
    const style = buildStyle(scene(), 3);
    expect(style.sources.map).toMatchObject({ tiles: [dataAddress(3)] });
    expect(dataAddress(3)).not.toBe(dataAddress(4));
    expect(style.layers).toEqual(buildStyle(scene()).layers);
  });

  it("draws the ground first of all the data, over the outline and under the names", () => {
    const ids = layerIds();
    const { layers } = buildStyle(scene());
    expect(ids.slice(0, 4)).toEqual(["sea", "outline", "shores", "ground"]);
    expect(layers[3]).toMatchObject({ "source-layer": GROUND_LAYER });
    const firstName = layers.findIndex((layer) => layer.type === "symbol");
    expect(layers.slice(firstName).every((layer) => layer.type === "symbol")).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names every kind of thing by the data's own schema", () => {
    const { layers } = buildStyle(scene());
    const used = new Set(
      layers.flatMap((layer) => ("source-layer" in layer ? [layer["source-layer"]] : [])),
    );
    expect([...used].sort()).toEqual(
      [
        GROUND_LAYER,
        ...["aerodrome_label", "aeroway", "boundary", "building", "housenumber", "landcover"],
        ...["landuse", "park", "place", "transportation", "transportation_name", "water"],
        ...["water_name", "waterway"],
      ].sort(),
    );
  });

  it("names a city before the region it is in, and a country before both", () => {
    // The library places the last layer's names first, and leaves out what no longer fits: the other way
    // round, "Île-de-France" takes the place of Paris.
    const ids = buildStyle(scene()).layers.map(({ id }) => id);
    const order = ["state-name", "city-name", "country-name"].map((id) => ids.indexOf(id));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("names only the ways it draws, from where it draws them, and so no ferry", () => {
    /** Each kind of way in a layer of the data, and the zoom it first shows at. */
    const firstSeen = (sourceLayer: string) => {
      const seen = new Map<string, number>();
      for (const layer of buildStyle(scene()).layers) {
        if (!("source-layer" in layer) || layer["source-layer"] !== sourceLayer) continue;
        const kinds = /\["get","class"\],\["literal",\["([^\]]*)"\]/.exec(
          JSON.stringify(layer.filter),
        );
        // A layer that takes any kind there is.
        for (const kind of kinds?.[1].split('","') ?? ["any"]) {
          seen.set(kind, Math.min(seen.get(kind) ?? 99, layer.minzoom ?? 0));
        }
      }
      return seen;
    };
    const drawn = firstSeen("transportation");
    const named = [...firstSeen("transportation_name")];
    expect(named.map(([kind]) => kind)).toContain("minor");
    for (const [kind, zoom] of named) {
      expect([kind, zoom >= (drawn.get(kind) ?? 99)]).toEqual([kind, true]);
    }
  });

  it("grows its names with PM's text size", () => {
    const sizes = (textScale: number) =>
      buildStyle(scene({ textScale }))
        .layers.flatMap((layer) =>
          layer.type === "symbol" ? [layer.layout?.["text-size"] as unknown[] | number] : [],
        )
        .map((size) => (typeof size === "number" ? size : Number(size[4])));
    expect(sizes(1.3)).toEqual(sizes(1).map((px) => px * 1.3));
    expect(Math.min(...sizes(1))).toBeGreaterThanOrEqual(9.5);
  });
});

describe("the areas", () => {
  it("are drawn as an edge and a name each, and run on past the 180 degree line", () => {
    const { sources } = buildStyle(
      scene({ areas: [area(), area({ id: "b", bounds: [170, -20, -170, -10] })] }),
    );
    const { data } = sources.areas as unknown as {
      data: { features: { geometry: { type: string; coordinates: number[][] } }[] };
    };
    expect(data.features.map(({ geometry }) => geometry.type)).toEqual([
      ...["LineString", "Point"],
      ...["LineString", "Point"],
    ]);
    expect(data.features[2].geometry.coordinates).toEqual([
      ...[
        [170, -20],
        [190, -20],
        [190, -10],
        [170, -10],
      ],
      [170, -20],
    ]);
  });

  it("a name is one plain line: nothing unseen in it, and cut when it is long", () => {
    expect(areaLabel("  Merrow\n Isle ")).toBe("Merrow Isle");
    expect(areaLabel("مرسى")).toBe("مرسى");
    // Persian parts two letters of a word with a mark of its own.
    expect(areaLabel("خانه\u200cی ما")).toBe("خانه\u200cی ما");
    expect(areaLabel("\u202eelsI worreM\u202c")).toBe("elsI worreM");
    const cut = areaLabel(HOSTILE);
    expect([...cut]).toHaveLength(40);
    expect(cut.startsWith("<img src=x onerror=alert(1)>")).toBe(true);
    expect([...areaLabel("🏝".repeat(50))]).toEqual([...Array(39).fill("🏝"), "…"]);
  });

  it("a hostile name is only ever the text of its own label", () => {
    const plain = buildStyle(scene({ areas: [area()] }));
    const hostile = buildStyle(scene({ areas: [area({ name: HOSTILE, id: HOSTILE })] }));
    // The same layers, filters and expressions to the letter, whatever the name.
    expect(hostile.layers).toEqual(plain.layers);
    const found = JSON.stringify(hostile.sources).split("onerror").length - 1;
    expect(found).toBe(1);
  });
});
