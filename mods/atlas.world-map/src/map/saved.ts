// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The places somebody saved in Google Maps, as the map draws them: a full dot where one is, an open one where it is
// only about there, and its name once there is room for it.

import type { FeatureCollection, Point } from "geojson";
import type { LayerSpecification } from "maplibre-gl";
import type { SavedPlace } from "../lib/saved";
import type { Palette } from "./colors";
import { BOLD, get } from "./parts";
import { onMap } from "./view";

export const SAVED_DOTS = "saved-dots";

/** Names come in from this far. */
const NAMES_FROM = 6;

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

export const savedDots = (c: Palette): LayerSpecification => ({
  id: SAVED_DOTS,
  type: "circle",
  source: "saved",
  // The one whose card is open over the others.
  layout: { "circle-sort-key": get("chosen") },
  paint: {
    "circle-radius": [
      "interpolate",
      ["linear"],
      ["zoom"],
      1,
      ["case", ["==", get("chosen"), 1], 7, 3.5],
      12,
      ["case", ["==", get("chosen"), 1], 10, 7],
    ],
    "circle-color": ["case", ["==", get("about"), 1], c.pinEdge, c.saved],
    "circle-stroke-color": ["case", ["==", get("about"), 1], c.saved, c.pinEdge],
    "circle-stroke-width": ["case", ["==", get("about"), 1], 2.5, 1.5],
  },
});

export const savedNames = (c: Palette, textScale: number): LayerSpecification => ({
  id: "saved-names",
  type: "symbol",
  source: "saved",
  minzoom: NAMES_FROM,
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
