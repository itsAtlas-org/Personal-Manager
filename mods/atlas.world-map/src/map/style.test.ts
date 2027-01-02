// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { area, travels } from "../testing";
import { palette } from "./colors";
import { readPinImage } from "./pinImage";
import type { Pin } from "./pins";
import { GROUND_LAYER } from "./ground";
import { streetPalette } from "./streetColors";
import { drawTravels } from "./travels";
import { PIN_LAYERS, areaLabel, buildStyle, dataAddress, type Scene } from "./style";

const scene = (over: Partial<Scene> = {}): Scene => ({
  colors: palette({}),
  streets: null,
  textScale: 1,
  hasData: true,
  areas: [],
  travels: null,
  saved: null,
  own: null,
  pins: [],
  chosen: null,
  ...over,
});
const layerIds = (over?: Partial<Scene>) => buildStyle(scene(over)).layers.map(({ id }) => id);

/** A name made to do harm: markup, a turned line, and 200 characters. */
const HOSTILE = `<img src=x onerror=alert(1)>\u202egnp.\u2066{name}["get","id"]\u0000${"a".repeat(200)}`;

describe("the map before anything is chosen", () => {
  it("is the outline alone, and has nowhere to ask for more", () => {
    const { sources, layers } = buildStyle(scene({ hasData: false }));
    expect(Object.keys(sources)).toEqual(["outline", "shores", "areas", "pins"]);
    expect(JSON.stringify(sources)).not.toMatch(/:\/\//);
    expect(layers.filter((layer) => "source" in layer && layer.source === "map")).toEqual([]);
  });
});

const LOOKS: [string, Partial<Scene>, string[]][] = [
  ["the plain look", {}, []],
  ["the fuller street map", streetPalette({}), ["mountain_peak", "poi"]],
];

describe.each(LOOKS)("the map with data, in %s", (_, look, more) => {
  it("takes its data from PM and nothing at all from the web", () => {
    const style = buildStyle(scene(look));
    expect(style.sources.map).toMatchObject({
      type: "vector",
      tiles: ["pmtile://0/{z}/{x}/{y}"],
      maxzoom: 14,
      sparse: true,
    });
    expect(style).not.toHaveProperty("glyphs");
    expect(style).not.toHaveProperty("sprite");
    expect(JSON.stringify(style).match(/[a-z]+:\/\//g)).toEqual(["pmtile://"]);
    expect(JSON.stringify(style)).not.toMatch(/"(?:fill|line|background)-pattern"/);
  });

  it("asks for its data under a new address each round, and changes nothing else", () => {
    const style = buildStyle(scene(look), 3);
    expect(style.sources.map).toMatchObject({ tiles: [dataAddress(3)] });
    expect(dataAddress(3)).not.toBe(dataAddress(4));
    expect(style.layers).toEqual(buildStyle(scene(look)).layers);
  });

  it("draws the ground first of all the data, over the outline and under the names", () => {
    const ids = layerIds(look);
    const { layers } = buildStyle(scene(look));
    expect(ids.slice(0, 4)).toEqual(["sea", "outline", "shores", "ground"]);
    expect(layers[3]).toMatchObject({ "source-layer": GROUND_LAYER });
    const names = layers.slice(
      layers.findIndex((layer) => layer.type === "symbol"),
      ids.indexOf("pin-group"),
    );
    expect(names.length).toBeGreaterThan(5);
    expect(names.every((layer) => layer.type === "symbol")).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names every kind of thing by the data's own schema", () => {
    const { layers } = buildStyle(scene(look));
    const used = new Set(
      layers.flatMap((layer) => ("source-layer" in layer ? [layer["source-layer"]] : [])),
    );
    expect([...used].sort()).toEqual(
      [
        GROUND_LAYER,
        ...["aerodrome_label", "aeroway", "boundary", "building", "housenumber", "landcover"],
        ...["landuse", "park", "place", "transportation", "transportation_name", "water"],
        ...["water_name", "waterway", ...more],
      ].sort(),
    );
  });

  it("names a city before the region it is in, and a country before both", () => {
    // The library places the last layer's names first, and leaves out what no longer fits: the other way
    // round, "Île-de-France" takes the place of Paris.
    const ids = buildStyle(scene(look)).layers.map(({ id }) => id);
    const order = ["state-name", "city-name", "country-name"].map((id) => ids.indexOf(id));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("names only the ways it draws, from where it draws them, and so no ferry", () => {
    /** Each kind of way in a layer of the data, and the zoom it first shows at. */
    const firstSeen = (sourceLayer: string) => {
      const seen = new Map<string, number>();
      for (const layer of buildStyle(scene(look)).layers) {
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
      buildStyle(scene({ ...look, textScale }))
        .layers.flatMap((layer) =>
          layer.type === "symbol" && layer.layout?.["text-field"]
            ? [layer.layout["text-size"] as unknown[] | number]
            : [],
        )
        .map((size) => (typeof size === "number" ? size : Number(size[4])));
    expect(sizes(1.3)).toEqual(sizes(1).map((px) => px * 1.3));
    expect(Math.min(...sizes(1))).toBeGreaterThanOrEqual(9.5);
  });
});

describe("the fuller street map", () => {
  const STREETS = streetPalette({});
  const layerOf = (id: string, over: Partial<Scene> = STREETS) =>
    buildStyle(scene(over)).layers.find((layer) => layer.id === id);

  it("is drawn from the very same data, so changing the look asks for nothing", () => {
    expect(buildStyle(scene(STREETS)).sources).toEqual(buildStyle(scene()).sources);
  });

  it("has everything the plain look has, and more of the ground and of the names", () => {
    const [plain, fuller] = [layerIds(), layerIds(STREETS)];
    expect(fuller).toEqual(expect.arrayContaining(plain));
    for (const id of ["wood", "farm", "hospital", "ferry", "spot-name", "road-number"]) {
      expect(plain).not.toContain(id);
      expect(fuller).toContain(id);
    }
  });

  it("colours a road by its kind", () => {
    const { streets } = STREETS;
    const drawn = JSON.stringify(layerOf("main-road")?.paint);
    for (const color of [streets.motorway, streets.trunk, streets.primary]) {
      expect(drawn).toContain(color);
    }
    expect(JSON.stringify(layerOf("main-road", {})?.paint)).not.toContain(streets.motorway);
  });

  it("says towns before parks and stations, and those before shops and streets", () => {
    // The last layer's names are placed first.
    const ids = layerIds(STREETS);
    const order = ["spot-name", "street-name", "road-number", "park-name", "town-name"];
    const at = order.map((id) => ids.indexOf(id));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("draws no dot for a place without a name", () => {
    for (const id of ["spot-name", "station-name", "peak-name"]) {
      expect(JSON.stringify(layerOf(id)?.["filter" as never])).toContain('["has","name"]');
    }
  });

  it("is the outline alone too while there is no data", () => {
    expect(layerIds({ ...STREETS, hasData: false })).toEqual(layerIds({ hasData: false }));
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

describe("the people's pins", () => {
  const pin = (over: Partial<Pin> = {}): Pin => ({
    ...{ n: 1, members: [1], shape: "address", lng: -30, lat: 35 },
    ...over,
  });
  const PINS = [
    pin(),
    pin({ n: 2, members: [2], shape: "now", lng: -29 }),
    pin({ n: 3, members: [3, 4, 5], shape: "group", lng: -28 }),
  ];
  const shapes = (over: Partial<Scene>) =>
    (
      buildStyle(scene(over)).sources.pins as unknown as {
        data: { features: { properties: Record<string, unknown>; geometry: unknown }[] };
      }
    ).data.features;

  it("stand over everything else on the map, with data and without", () => {
    for (const hasData of [true, false]) {
      expect(layerIds({ hasData, pins: PINS }).slice(-3)).toEqual([
        "pin-group",
        "pin-count",
        "pin",
      ]);
    }
    expect(layerIds()).toEqual(expect.arrayContaining(PIN_LAYERS));
  });

  it("are given to the library as where they stand, a shape and numbers, and nothing else", () => {
    expect(shapes({ pins: PINS, chosen: 1 }).map(({ properties }) => properties)).toEqual([
      { n: 2, shape: "now", count: 1, chosen: false },
      { n: 3, shape: "group", count: 3, chosen: false },
      // The one whose card is open comes last, which draws it over the others.
      { n: 1, shape: "address", count: 1, chosen: true },
    ]);
    expect(shapes({ pins: PINS })[0].geometry).toEqual({ type: "Point", coordinates: [-30, 35] });
  });

  it("mark the group that the chosen one is in", () => {
    const marked = shapes({ pins: PINS, chosen: 5 }).filter(({ properties }) => properties.chosen);
    expect(marked.map(({ properties }) => properties.n)).toEqual([3]);
  });

  it("change nothing of how the map is drawn, whoever is on it", () => {
    expect(buildStyle(scene({ pins: PINS, chosen: 2 })).layers).toEqual(buildStyle(scene()).layers);
  });

  it("are told apart by shape as well as by colour, and grow with PM's text size", () => {
    const looks = (textScale: number) => {
      const layer = buildStyle(scene({ textScale })).layers.find(({ id }) => id === "pin");
      const names = JSON.stringify(layer).match(/pin\|[^"]*/g) ?? [];
      return names.map((name) => readPinImage(name));
    };
    const [chosenNow, chosenAddress, now, address] = looks(1);
    expect([chosenNow, now].map((look) => look?.shape)).toEqual(["now", "now"]);
    expect([chosenAddress, address].map((look) => look?.shape)).toEqual(["address", "address"]);
    expect(now?.fill).not.toBe(address?.fill);
    expect([chosenNow, chosenAddress, now, address].map((look) => look?.isChosen)).toEqual([
      ...[true, true],
      ...[false, false],
    ]);
    expect(looks(1.3).map((look) => look?.scale)).toEqual([1.3, 1.3, 1.3, 1.3]);
  });
});

describe("where the person was and flew", () => {
  const all = { showRoutes: true, showSpots: true, year: null };

  it.each(LOOKS)("is drawn in %s too, with a colour for every part", (_, look) => {
    const { layers } = buildStyle(scene({ ...look, travels: drawTravels([travels()], all) }));
    const own = layers.filter(({ id }) => id.startsWith("travel"));
    expect(own).toHaveLength(5);
    expect(JSON.stringify(own)).not.toMatch(/null|undefined/);
  });

  it("lies over the ground and under the names, and its own names over those", () => {
    expect(layerIds()).not.toContain("travel-routes");
    const ids = layerIds({ travels: drawTravels([travels()], all) });
    const at = (id: string) => ids.indexOf(id);
    expect(at("travel-heat")).toBeGreaterThan(at("building"));
    expect(at("travel-heat")).toBeLessThan(at("travel-routes"));
    expect(at("travel-names")).toBeLessThan(at("pin-group"));
    const firstName = ids.findIndex(
      (id) => /name|label|town|city|country/.test(id) && at(id) > at("travel-routes"),
    );
    expect(at("travel-routes")).toBeLessThan(firstName);
  });

  it("a name reaches the drawing as one plain line in the data, and nowhere else", () => {
    const hostile = travels({ places: travels().places.map((p) => ({ ...p, name: HOSTILE })) });
    const { sources, layers } = buildStyle(scene({ travels: drawTravels([hostile], all) }));
    expect(JSON.stringify(layers)).not.toContain("onerror");
    expect(JSON.stringify(sources["travel-names"])).toContain(JSON.stringify(areaLabel(HOSTILE)));
    expect(JSON.stringify(sources["travel-names"])).not.toMatch(/\\u202e|\u202e|a{60}/);
  });
});
