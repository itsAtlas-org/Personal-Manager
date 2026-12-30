// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the map's layers are put together from, for both ways it can look (style.ts, fuller.ts).

import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  LineLayerSpecification,
  SymbolLayerSpecification,
} from "maplibre-gl";

/** The name PM's data goes by in the drawing library. */
export const DATA = "map";

// --- expressions ----------------------------------------------------------------------------------

export const get = (name: string): ExpressionSpecification => ["get", name];
const isOneOf = (name: string, values: readonly string[]): ExpressionSpecification => [
  "in",
  get(name),
  ["literal", [...values]],
];
export const classIs = (...values: string[]): ExpressionSpecification => isOneOf("class", values);

/** A size that grows with the zoom: pairs of zoom and pixels. */
export const byZoom = (...stops: [zoom: number, size: number][]): ExpressionSpecification => [
  "interpolate",
  ["exponential", 1.5],
  ["zoom"],
  ...stops.flat(),
];

/** A name in English, else in Latin letters, else as the people there write it. */
export const NAME: ExpressionSpecification = [
  "coalesce",
  get("name:en"),
  get("name_en"),
  get("name:latin"),
  get("name"),
];
/** A street's name as its sign has it, in Latin letters where there are any. */
export const STREET_NAME: ExpressionSpecification = ["coalesce", get("name:latin"), get("name")];

// The first name of a list says how heavy the letters are; the font is the computer's own.
export const PLAIN = ["Map Regular", "system-ui", "sans-serif"];
export const BOLD = ["Map Bold", "system-ui", "sans-serif"];
export const SLANTED = ["Map Italic", "system-ui", "sans-serif"];

/** Not in a tunnel. */
export const ON_LAND = ["!=", get("brunnel"), "tunnel"] satisfies FilterSpecification;

// --- layers ---------------------------------------------------------------------------------------

export type Rest = { filter?: FilterSpecification; minzoom?: number; maxzoom?: number };

/** One colour, or an expression that gives one. */
export type Color = string | ExpressionSpecification;

/** A surface of the data in one colour. */
export const fill = (
  id: string,
  layer: string,
  color: Color,
  rest: Rest = {},
): LayerSpecification => ({
  id,
  type: "fill",
  source: DATA,
  "source-layer": layer,
  paint: { "fill-color": color },
  ...rest,
});

export const line = (
  id: string,
  layer: string,
  paint: LineLayerSpecification["paint"],
  rest: Rest = {},
): LayerSpecification => ({
  id,
  type: "line",
  source: DATA,
  "source-layer": layer,
  layout: { "line-cap": "round", "line-join": "round" },
  paint,
  ...rest,
});

export type Layout = NonNullable<SymbolLayerSpecification["layout"]>;

/** Letters that grow with the zoom and with PM's text size: pairs of zoom and pixels. */
export const lettersOf =
  (textScale: number) =>
  (...stops: [zoom: number, size: number][]): ExpressionSpecification => [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...stops.flatMap(([zoom, px]) => [zoom, px * textScale]),
  ];

/** Names out of the data, with an edge that parts them from what is under them. */
export const names = (
  id: string,
  layer: string,
  look: {
    color: Color;
    halo: Color;
    haloWidth?: number;
    text?: ExpressionSpecification;
    layout: Layout;
  },
  rest: Rest = {},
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
    "text-halo-color": look.halo,
    "text-halo-width": look.haloWidth ?? 1.5,
  },
  ...rest,
});

/** Along a street or a river. */
export const along: Layout = {
  "symbol-placement": "line",
  "text-rotation-alignment": "map",
};
