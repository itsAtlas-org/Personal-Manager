// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The places somebody saved in Google Maps, and their own places in PM, as the map draws them: a full dot where one
// is, an open one where it is only about there, and its name once there is room for it. Their own are larger, in a
// colour of their own, and named from further away.

import type { FeatureCollection, Point } from "geojson";
import type { LayerSpecification } from "maplibre-gl";
import type { OwnPlace } from "../lib/pm";
import type { SavedPlace } from "../lib/saved";
import type { Palette } from "./colors";
import { BOLD, get } from "./parts";
import { onMap } from "./view";

export const SAVED_DOTS = "saved-dots";
export const OWN_DOTS = "own-dots";

/** Names come in from this far. */
const NAMES_FROM = 6;
const OWN_NAMES_FROM = 3;

/** The places of a list, or of all of them for null, each with its number among all. */
export function drawSaved(
  places: readonly SavedPlace[],
  list: string | null,
  chosen: number | null,
): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: places.flatMap((one, n) =>
      list === null || one.list === list
        ? [
            {
              type: "Feature" as const,
              properties: {
                n,
                name: one.name,
                about: one.isExact ? 0 : 1,
                chosen: n === chosen ? 1 : 0,
              },
              geometry: { type: "Point" as const, coordinates: [one.lon, onMap(one.lat)] },
            },
          ]
        : [],
    ),
  };
}

/** Their own places, each with its number. One that is known by its town or postcode alone is only about there. */
export const drawOwn = (
  places: readonly OwnPlace[],
  chosen: number | null,
): FeatureCollection<Point> => ({
  type: "FeatureCollection",
  features: places.map(({ name, at: [lon, lat], exact }, n) => ({
    type: "Feature" as const,
    properties: { n, name, about: exact === "spot" ? 0 : 1, chosen: n === chosen ? 1 : 0 },
    geometry: { type: "Point" as const, coordinates: [lon, onMap(lat)] },
  })),
});

const dots = (
  c: Palette,
  id: string,
  source: string,
  color: string,
  size: number,
): LayerSpecification => ({
  id,
  type: "circle",
  source,
  // The one whose card is open over the others.
  layout: { "circle-sort-key": get("chosen") },
  paint: {
    "circle-radius": [
      "interpolate",
      ["linear"],
      ["zoom"],
      1,
      ["case", ["==", get("chosen"), 1], 7 * size, 3.5 * size],
      12,
      ["case", ["==", get("chosen"), 1], 10 * size, 7 * size],
    ],
    "circle-color": ["case", ["==", get("about"), 1], c.pinEdge, color],
    "circle-stroke-color": ["case", ["==", get("about"), 1], color, c.pinEdge],
    "circle-stroke-width": ["case", ["==", get("about"), 1], 2.5, 1.5],
  },
});

const dotNames = (
  c: Palette,
  textScale: number,
  id: string,
  source: string,
  minzoom: number,
): LayerSpecification => ({
  id,
  type: "symbol",
  source,
  minzoom,
  layout: {
    "text-field": get("name"),
    "text-font": BOLD,
    "text-size": 11.5 * textScale,
    "text-max-width": 9,
    "text-padding": 4,
    "text-variable-anchor": ["top", "bottom", "left", "right"],
    "text-radial-offset": 0.8,
    "symbol-sort-key": ["-", 0, get("chosen")],
  },
  paint: {
    "text-color": c.label,
    "text-halo-color": c.land,
    "text-halo-width": 1.4,
  },
});

export const savedDots = (c: Palette) => dots(c, SAVED_DOTS, "saved", c.saved, 1);
export const savedNames = (c: Palette, textScale: number) =>
  dotNames(c, textScale, "saved-names", "saved", NAMES_FROM);
export const ownDots = (c: Palette) => dots(c, OWN_DOTS, "own", c.own, 1.3);
export const ownNames = (c: Palette, textScale: number) =>
  dotNames(c, textScale, "own-names", "own", OWN_NAMES_FROM);
