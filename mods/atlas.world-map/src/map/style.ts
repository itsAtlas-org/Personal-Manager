// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the map draws, as the drawing library takes it: one description of everything, made anew from the
// scene whenever that changes (the library works out the difference). The data follows the OpenMapTiles
// schema (https://openmaptiles.org/schema/, CC-BY 4.0).
//
// From the bottom up: the sea, the outline of the world's land, then for each square that has data a sheet
// of land and the data on it, then the edges of the downloaded areas, then the names, then the people's
// pins.
//
// Names come from the data and from PM. They reach the drawing only as the text of a label: nothing here
// builds a layer, a filter or an expression from one. Of the people nothing reaches it at all but where a
// pin stands, its shape, and a number (pins.ts).

import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  LineLayerSpecification,
  SourceSpecification,
  StyleSpecification,
  SymbolLayerSpecification,
} from "maplibre-gl";
import { DEEPEST_ZOOM, type Area } from "../lib/pm";
import type { Palette } from "./colors";
import { decodeLand, shores } from "./decodeLand";
import { GROUND_LAYER } from "./ground";
import { LAND } from "./land";
import { pinImage } from "./pinImage";
import type { Pin } from "./pins";

/** The name PM's data goes by in the drawing library, and the scheme its squares are asked for under. */
export const DATA = "map";
export const SCHEME = "pmtile";

/** Everything the drawing depends on. */
export interface Scene {
  colors: Palette;
  /** PM's text size: 1 is 100%. */
  textScale: number;
  /** There is map data to draw. Without it the map is the outline alone, and asks for nothing. */
  hasData: boolean;
  /** The areas to draw the edges of. */
  areas: readonly Area[];
  /** The people's pins, as they are grouped at this distance. */
  pins: readonly Pin[];
  /** The number of the place whose card is open. */
  chosen: number | null;
}

type Shapes = Extract<SourceSpecification, { type: "geojson" }>;

/** The outline is coarse: cut finer than this it only repeats itself. */
const OUTLINE_ZOOM = 6;
const POLYGONS = decodeLand(LAND);
const OUTLINE: Shapes = {
  type: "geojson",
  maxzoom: OUTLINE_ZOOM,
  data: {
    type: "Feature",
    properties: {},
    geometry: { type: "MultiPolygon", coordinates: POLYGONS },
  },
};
const SHORES: Shapes = {
  type: "geojson",
  maxzoom: OUTLINE_ZOOM,
  data: {
    type: "Feature",
    properties: {},
    geometry: { type: "MultiLineString", coordinates: shores(POLYGONS) },
  },
};

/** Where the library asks for PM's data. `round` goes up when all of it must be asked for again: the library
 *  keeps pieces it cut from a square by the square's address, whatever came since. */
export const dataAddress = (round: number): string => `${SCHEME}://${round}/{z}/{x}/{y}`;

const dataSource = (round: number): SourceSpecification => ({
  type: "vector",
  tiles: [dataAddress(round)],
  minzoom: 0,
  maxzoom: DEEPEST_ZOOM,
  // A square that isn't there is drawn from the nearest coarser one that is.
  sparse: true,
});

/** The longest name of an area drawn on the map. */
const LONGEST_NAME = 40;
/** Characters that draw nothing themselves but can turn or hide the text round them. The two that join and
 *  part letters (U+200C, U+200D) aren't among them: Persian is spelt with one. */
const UNSEEN =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu; // eslint-disable-line no-control-regex

/** An area's name as the map draws it: one plain line, cut when it is long. */
export function areaLabel(name: string): string {
  const letters = [...name.replace(UNSEEN, " ").replace(/\s+/gu, " ").trim()];
  return letters.length <= LONGEST_NAME
    ? letters.join("")
    : `${letters
        .slice(0, LONGEST_NAME - 1)
        .join("")
        .trimEnd()}…`;
}

/** The areas' edges, and a point at the middle of each one's top edge for its name. */
function areaShapes(areas: readonly Area[]): Shapes {
  return {
    type: "geojson",
    data: {
      type: "FeatureCollection",
      features: areas.flatMap(({ name, bounds: [w, s, east, n] }) => {
        // An area across the 180 degree line runs on past it.
        const e = east < w ? east + 360 : east;
        const edge = [
          [w, s],
          [e, s],
          [e, n],
          [w, n],
          [w, s],
        ];
        return [
          {
            type: "Feature" as const,
            properties: {},
            geometry: { type: "LineString" as const, coordinates: edge },
          },
          {
            type: "Feature" as const,
            properties: { name: areaLabel(name) },
            geometry: { type: "Point" as const, coordinates: [(w + e) / 2, n] },
          },
        ];
      }),
    },
  };
}

// --- expressions ----------------------------------------------------------------------------------

const get = (name: string): ExpressionSpecification => ["get", name];
const isOneOf = (name: string, values: readonly string[]): ExpressionSpecification => [
  "in",
  get(name),
  ["literal", [...values]],
];
const classIs = (...values: string[]): ExpressionSpecification => isOneOf("class", values);

/** A size that grows with the zoom: pairs of zoom and pixels. */
const byZoom = (...stops: [zoom: number, size: number][]): ExpressionSpecification => [
  "interpolate",
  ["exponential", 1.5],
  ["zoom"],
  ...stops.flat(),
];

/** A name in English, else in Latin letters, else as the people there write it. */
const NAME: ExpressionSpecification = [
  "coalesce",
  get("name:en"),
  get("name_en"),
  get("name:latin"),
  get("name"),
];
/** A street's name as its sign has it, in Latin letters where there are any. */
const STREET_NAME: ExpressionSpecification = ["coalesce", get("name:latin"), get("name")];

// The first name of a list says how heavy the letters are; the font is the computer's own.
const PLAIN = ["Map Regular", "system-ui", "sans-serif"];
const BOLD = ["Map Bold", "system-ui", "sans-serif"];
const SLANTED = ["Map Italic", "system-ui", "sans-serif"];

// --- layers ---------------------------------------------------------------------------------------

const ON_LAND = ["!=", get("brunnel"), "tunnel"] satisfies FilterSpecification;

const STREETS = ["minor", "service"];
const ROADS = ["tertiary", "secondary"];
const MAIN_ROADS = ["primary", "trunk", "motorway"];
const PATHS = ["path", "track"];

/** Everything drawn from the data but the names. */
function groundLayers(c: Palette): LayerSpecification[] {
  const fill = (
    id: string,
    layer: string,
    color: string,
    rest: { filter?: FilterSpecification; minzoom?: number } = {},
  ): LayerSpecification => ({
    id,
    type: "fill",
    source: DATA,
    "source-layer": layer,
    paint: { "fill-color": color },
    ...rest,
  });
  const line = (
    id: string,
    layer: string,
    paint: LineLayerSpecification["paint"],
    rest: { filter?: FilterSpecification; minzoom?: number } = {},
  ): LayerSpecification => ({
    id,
    type: "line",
    source: DATA,
    "source-layer": layer,
    layout: { "line-cap": "round", "line-join": "round" },
    paint,
    ...rest,
  });

  const service: ExpressionSpecification = ["match", get("class"), "service", 0.5, 1];
  const streetWidth = (edge: number): ExpressionSpecification =>
    [
      "interpolate",
      ["exponential", 1.5],
      ["zoom"],
      ...[12, 0.6],
      ...[14, ["+", ["*", 2, service], edge]],
      ...[18, ["+", ["*", 14, service], edge]],
    ] as ExpressionSpecification;
  const roadWidth = (edge: number) =>
    byZoom([8, 0.5], [12, 2 + edge], [14, 4 + edge], [18, 22 + edge]);
  const mainWidth = (edge: number) =>
    byZoom([5, 0.6], [9, 1.6], [12, 3 + edge], [14, 5.5 + edge], [18, 28 + edge]);
  const inTunnel: ExpressionSpecification = ["match", get("brunnel"), "tunnel", 0.45, 1];

  return [
    {
      ...fill("ground", GROUND_LAYER, c.land),
      paint: { "fill-color": c.land, "fill-antialias": false },
    } as LayerSpecification,
    fill("green", "landcover", c.green, { filter: classIs("wood", "grass", "wetland") }),
    fill("sand", "landcover", c.sand, { filter: classIs("sand", "rock") }),
    fill("ice", "landcover", c.ice, { filter: classIs("ice") }),
    fill("town", "landuse", c.town, {
      filter: classIs(
        "residential",
        "suburb",
        "neighbourhood",
        "commercial",
        "retail",
        "industrial",
      ),
    }),
    fill("park", "park", c.green, { minzoom: 8 }),
    line(
      "river",
      "waterway",
      { "line-color": c.sea, "line-width": byZoom([8, 0.5], [12, 1.5], [18, 10]) },
      { filter: ON_LAND, minzoom: 8 },
    ),
    fill("water", "water", c.sea, { filter: ON_LAND }),
    line(
      "runway",
      "aeroway",
      { "line-color": c.street, "line-width": byZoom([10, 0.6], [14, 8], [18, 60]) },
      { filter: classIs("runway", "taxiway"), minzoom: 10 },
    ),
    fill("building", "building", c.building, { minzoom: 14 }),
    line(
      "path",
      "transportation",
      { "line-color": c.path, "line-width": byZoom([14, 0.7], [18, 2]), "line-dasharray": [2, 2] },
      { filter: classIs(...PATHS), minzoom: 14 },
    ),
    line(
      "street-edge",
      "transportation",
      { "line-color": c.roadEdge, "line-width": streetWidth(1.4), "line-opacity": inTunnel },
      { filter: classIs(...STREETS), minzoom: 14 },
    ),
    line(
      "road-edge",
      "transportation",
      { "line-color": c.roadEdge, "line-width": roadWidth(1.6), "line-opacity": inTunnel },
      { filter: classIs(...ROADS), minzoom: 11 },
    ),
    line(
      "main-road-edge",
      "transportation",
      { "line-color": c.roadEdge, "line-width": mainWidth(1.8), "line-opacity": inTunnel },
      { filter: classIs(...MAIN_ROADS), minzoom: 9 },
    ),
    line(
      "street",
      "transportation",
      { "line-color": c.street, "line-width": streetWidth(0), "line-opacity": inTunnel },
      { filter: classIs(...STREETS), minzoom: 12 },
    ),
    line(
      "road",
      "transportation",
      { "line-color": c.road, "line-width": roadWidth(0), "line-opacity": inTunnel },
      { filter: classIs(...ROADS), minzoom: 8 },
    ),
    line(
      "rail",
      "transportation",
      { "line-color": c.rail, "line-width": byZoom([10, 0.6], [14, 1.2], [18, 3]) },
      { filter: ["all", classIs("rail", "transit"), ON_LAND], minzoom: 10 },
    ),
    line(
      "main-road",
      "transportation",
      { "line-color": c.mainRoad, "line-width": mainWidth(0), "line-opacity": inTunnel },
      { filter: classIs(...MAIN_ROADS), minzoom: 5 },
    ),
    line(
      "state-border",
      "boundary",
      {
        "line-color": c.border,
        "line-width": byZoom([4, 0.4], [10, 1.2]),
        "line-dasharray": [3, 2],
        "line-opacity": 0.7,
      },
      {
        filter: ["all", [">", get("admin_level"), 2], ["<=", get("admin_level"), 4], NOT_AT_SEA],
        minzoom: 4,
      },
    ),
    line(
      "border",
      "boundary",
      { "line-color": c.border, "line-width": byZoom([1, 0.6], [6, 1.4], [12, 2.4]) },
      { filter: ["all", ["<=", get("admin_level"), 2], NOT_AT_SEA, ["!=", get("disputed"), 1]] },
    ),
    line(
      "disputed-border",
      "boundary",
      {
        "line-color": c.border,
        "line-width": byZoom([1, 0.6], [6, 1.4], [12, 2.4]),
        "line-dasharray": [2, 2],
      },
      { filter: ["all", ["<=", get("admin_level"), 2], NOT_AT_SEA, ["==", get("disputed"), 1]] },
    ),
  ];
}

const NOT_AT_SEA = ["!=", get("maritime"), 1] satisfies FilterSpecification;

type Layout = NonNullable<SymbolLayerSpecification["layout"]>;

/** The names in the data. A later one goes first where two would overlap. */
function nameLayers(c: Palette, textScale: number): LayerSpecification[] {
  const size = (...stops: [zoom: number, size: number][]): ExpressionSpecification => [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...stops.flatMap(([zoom, px]) => [zoom, px * textScale]),
  ];
  const names = (
    id: string,
    layer: string,
    look: { color: string; halo?: string; text?: ExpressionSpecification; layout: Layout },
    rest: { filter?: FilterSpecification; minzoom?: number; maxzoom?: number } = {},
  ): LayerSpecification => ({
    id,
    type: "symbol",
    source: DATA,
    "source-layer": layer,
    layout: {
      "text-field": look.text ?? NAME,
      "text-font": PLAIN,
      "text-max-width": 9,
      ...look.layout,
    },
    paint: {
      "text-color": look.color,
      "text-halo-color": look.halo ?? c.land,
      "text-halo-width": 1.5,
    },
    ...rest,
  });
  const place = (
    id: string,
    classes: string[],
    layout: Layout,
    rest: { minzoom?: number; maxzoom?: number },
    color = c.label,
  ) =>
    names(
      id,
      "place",
      { color, layout: { "symbol-sort-key": ["coalesce", get("rank"), 99], ...layout } },
      { filter: classIs(...classes), ...rest },
    );
  const along: Layout = { "symbol-placement": "line", "text-rotation-alignment": "map" };
  /** Names of ways that are drawn, and of no others: the data has ferries here too. */
  const street = (id: string, classes: string[], minzoom: number) =>
    names(
      id,
      "transportation_name",
      {
        color: c.quietLabel,
        text: STREET_NAME,
        layout: { ...along, "text-size": size([13, 10], [18, 14]) },
      },
      { filter: classIs(...classes), minzoom },
    );

  return [
    names(
      "house-number",
      "housenumber",
      { color: c.quietLabel, text: get("housenumber"), layout: { "text-size": size([17, 10]) } },
      { minzoom: 17 },
    ),
    street("path-name", PATHS, 14),
    street("street-name", [...STREETS, ...ROADS, ...MAIN_ROADS], 13),
    names(
      "river-name",
      "waterway",
      {
        color: c.seaLabel,
        halo: c.land,
        layout: { ...along, "text-font": SLANTED, "text-size": size([12, 10], [18, 13]) },
      },
      { minzoom: 12 },
    ),
    names(
      "water-name",
      "water_name",
      {
        color: c.seaLabel,
        halo: c.sea,
        layout: { "text-font": SLANTED, "text-max-width": 6, "text-size": size([1, 10], [8, 14]) },
      },
      { filter: ["==", ["geometry-type"], "Point"] },
    ),
    names(
      "lake-name",
      "water_name",
      {
        color: c.seaLabel,
        halo: c.sea,
        layout: { ...along, "text-font": SLANTED, "text-size": size([8, 11], [16, 15]) },
      },
      { filter: ["==", ["geometry-type"], "LineString"], minzoom: 8 },
    ),
    names(
      "airport-name",
      "aerodrome_label",
      { color: c.quietLabel, layout: { "text-size": size([10, 10], [16, 13]) } },
      { minzoom: 10 },
    ),
    place(
      "small-place-name",
      ["suburb", "quarter", "neighbourhood", "hamlet", "isolated_dwelling", "island", "islet"],
      { "text-size": size([11, 10], [16, 14]) },
      { minzoom: 11, maxzoom: 17 },
      c.quietLabel,
    ),
    place(
      "village-name",
      ["village"],
      { "text-size": size([10, 10], [15, 15]) },
      { minzoom: 10, maxzoom: 17 },
    ),
    place(
      "town-name",
      ["town", "borough"],
      { "text-size": size([7, 10], [14, 17]) },
      { minzoom: 7, maxzoom: 16 },
    ),
    place(
      "state-name",
      ["state", "province"],
      { "text-size": size([4, 10], [8, 14]) },
      { minzoom: 4, maxzoom: 9 },
      c.quietLabel,
    ),
    place(
      "city-name",
      ["city"],
      { "text-font": BOLD, "text-size": size([3, 10], [7, 13], [13, 20]) },
      { minzoom: 3, maxzoom: 15 },
    ),
    place(
      "country-name",
      ["country"],
      { "text-font": BOLD, "text-max-width": 7, "text-size": size([1, 9.5], [4, 13], [8, 20]) },
      { minzoom: 1, maxzoom: 9 },
    ),
    place(
      "continent-name",
      ["continent"],
      { "text-font": BOLD, "text-size": size([0, 11]) },
      { maxzoom: 1 },
    ),
  ];
}

/** The edges and names of the areas the person downloaded. */
function areaLayers(c: Palette, textScale: number): LayerSpecification[] {
  return [
    {
      id: "area-edge",
      type: "line",
      source: "areas",
      filter: ["==", ["geometry-type"], "LineString"],
      layout: { "line-join": "round" },
      paint: { "line-color": c.area, "line-width": 2, "line-dasharray": [3, 1.5] },
    },
    {
      id: "area-name",
      type: "symbol",
      source: "areas",
      filter: ["==", ["geometry-type"], "Point"],
      layout: {
        "text-field": get("name"),
        "text-font": BOLD,
        "text-size": 12 * textScale,
        "text-anchor": "bottom",
        "text-offset": [0, -0.3],
        "text-max-width": 14,
      },
      paint: { "text-color": c.area, "text-halo-color": c.land, "text-halo-width": 1.5 },
    },
  ];
}

/** The layers a press on the map is held against. */
export const PIN_LAYERS = ["pin", "pin-group"];

function pinShapes(pins: readonly Pin[], chosen: number | null): Shapes {
  const isChosen = ({ members }: Pin) => chosen !== null && members.includes(chosen);
  // The chosen one is drawn last, so over all others.
  const inOrder = [...pins.filter((pin) => !isChosen(pin)), ...pins.filter(isChosen)];
  return {
    type: "geojson",
    data: {
      type: "FeatureCollection",
      features: inOrder.map((pin) => ({
        type: "Feature" as const,
        properties: {
          n: pin.n,
          shape: pin.shape,
          count: pin.members.length,
          chosen: isChosen(pin),
        },
        geometry: { type: "Point" as const, coordinates: [pin.lng, pin.lat] },
      })),
    },
  };
}

/** The people's pins, told apart by shape as well as by colour, and a ring with a number for a group. */
function pinLayers(c: Palette, textScale: number): LayerSpecification[] {
  const isGroup: FilterSpecification = ["==", get("shape"), "group"];
  const image = (shape: "address" | "now", isChosen: boolean) =>
    pinImage({
      shape,
      isChosen,
      scale: textScale,
      fill: shape === "now" ? c.now : c.pin,
      edge: c.pinEdge,
      mark: c.label,
    });
  return [
    {
      id: "pin-group",
      type: "circle",
      source: "pins",
      filter: isGroup,
      paint: {
        "circle-radius": ["*", textScale, ["step", get("count"), 13, 10, 15, 100, 18, 1000, 21]],
        "circle-color": c.pinEdge,
        "circle-stroke-color": ["case", get("chosen"), c.label, c.pin],
        "circle-stroke-width": ["case", get("chosen"), 4.5, 3],
      },
    },
    {
      id: "pin-count",
      type: "symbol",
      source: "pins",
      filter: isGroup,
      layout: {
        "text-field": ["to-string", get("count")],
        "text-font": BOLD,
        "text-size": 12 * textScale,
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: { "text-color": c.label },
    },
    {
      id: "pin",
      type: "symbol",
      source: "pins",
      filter: ["!=", get("shape"), "group"],
      layout: {
        "icon-image": [
          "case",
          get("chosen"),
          ["match", get("shape"), "now", image("now", true), image("address", true)],
          ["match", get("shape"), "now", image("now", false), image("address", false)],
        ],
        "icon-anchor": "bottom",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        // As they come: the chosen one last.
        "symbol-z-order": "source",
      },
    },
  ];
}

/** The whole map for a scene. */
export function buildStyle(
  { colors, textScale, hasData, areas, pins, chosen }: Scene,
  round = 0,
): StyleSpecification {
  return {
    version: 8,
    // A new theme is worn at once.
    transition: { duration: 0, delay: 0 },
    sources: {
      outline: OUTLINE,
      shores: SHORES,
      areas: areaShapes(areas),
      pins: pinShapes(pins, chosen),
      ...(hasData ? { [DATA]: dataSource(round) } : {}),
    },
    layers: [
      { id: "sea", type: "background", paint: { "background-color": colors.sea } },
      {
        id: "outline",
        type: "fill",
        source: "outline",
        paint: { "fill-color": colors.land },
      },
      {
        id: "shores",
        type: "line",
        source: "shores",
        layout: { "line-join": "round" },
        paint: { "line-color": colors.shore, "line-width": 1 },
      },
      ...(hasData ? groundLayers(colors) : []),
      ...areaLayers(colors, textScale).slice(0, 1),
      ...(hasData ? nameLayers(colors, textScale) : []),
      ...areaLayers(colors, textScale).slice(1),
      ...pinLayers(colors, textScale),
    ],
  };
}
