// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the fuller street map has beyond the plain one (style.ts): more kinds of ground, roads coloured by
// what they are, road numbers, and the names of parks, peaks, stations, shops and sights. All of it is in the
// squares PM already gives, so this look asks nobody for anything more.

import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import type { Palette } from "./colors";
import {
  BOLD,
  NAME,
  SLANTED,
  along,
  byZoom,
  classIs,
  fill,
  get,
  lettersOf,
  line,
  names,
  type Layout,
} from "./parts";
import type { WayColors } from "./style";

/** A kind of place that has a colour of its own. */
export type Kind = "food" | "shop" | "sight" | "transit" | "health" | "nature";

/** The colours only this look has. The rest are in `Palette`. */
export interface StreetPalette {
  wood: string;
  park: string;
  farm: string;
  wetland: string;
  rock: string;
  /** Factories, offices, railway yards. */
  work: string;
  shops: string;
  school: string;
  hospital: string;
  cemetery: string;
  sport: string;
  parking: string;
  buildingEdge: string;
  streetEdge: string;
  tertiary: string;
  secondary: string;
  roadEdge: string;
  primary: string;
  trunk: string;
  motorway: string;
  mainRoadEdge: string;
  ferry: string;
  /** What the name of each kind of place is written in. */
  kinds: Record<Kind, string>;
}

/** What the land is covered with, from the widest to what stands on it. */
export const fullerSurfaces = (c: Palette, s: StreetPalette): LayerSpecification[] => [
  fill("town", "landuse", c.town, {
    filter: classIs("residential", "suburb", "quarter", "neighbourhood"),
  }),
  fill("farm", "landcover", s.farm, { filter: classIs("farmland") }),
  fill("green", "landcover", c.green, { filter: classIs("grass") }),
  fill("park", "park", s.park, { minzoom: 6 }),
  fill("wood", "landcover", s.wood, { filter: classIs("wood") }),
  fill("wetland", "landcover", s.wetland, { filter: classIs("wetland") }),
  fill("sand", "landcover", c.sand, { filter: classIs("sand") }),
  fill("rock", "landcover", s.rock, { filter: classIs("rock") }),
  fill("ice", "landcover", c.ice, { filter: classIs("ice") }),
  fill("work", "landuse", s.work, {
    filter: classIs("industrial", "railway", "garages", "quarry", "landfill", "dam"),
  }),
  fill("shops", "landuse", s.shops, { filter: classIs("commercial", "retail") }),
  fill("school", "landuse", s.school, {
    filter: classIs("school", "university", "college", "kindergarten", "library"),
  }),
  fill("hospital", "landuse", s.hospital, { filter: classIs("hospital") }),
  fill("cemetery", "landuse", s.cemetery, { filter: classIs("cemetery") }),
  fill("leisure", "landuse", s.park, { filter: classIs("zoo", "theme_park", "playground") }),
  fill("sport", "landuse", s.sport, { filter: classIs("stadium", "pitch", "track") }),
  fill("parking", "landuse", s.parking, {
    filter: classIs("parking", "bus_station"),
    minzoom: 14,
  }),
];

/** What goes under the roads: the edges of buildings, and the ferries' ways over the water. */
export const fullerWays = (_: Palette, s: StreetPalette): LayerSpecification[] => [
  line(
    "building-edge",
    "building",
    { "line-color": s.buildingEdge, "line-width": byZoom([15, 0.4], [18, 1.2]) },
    { minzoom: 15 },
  ),
  line(
    "ferry",
    "transportation",
    { "line-color": s.ferry, "line-width": byZoom([8, 0.7], [14, 1.4]), "line-dasharray": [4, 3] },
    { filter: classIs("ferry"), minzoom: 8 },
  ),
];

/** Each road in the colour of its kind. */
export const wayColors = (c: Palette, s: StreetPalette): WayColors => ({
  path: c.path,
  street: c.street,
  road: ["match", get("class"), "secondary", s.secondary, s.tertiary],
  mainRoad: ["match", get("class"), "motorway", s.motorway, "trunk", s.trunk, s.primary],
  streetEdge: s.streetEdge,
  roadEdge: s.roadEdge,
  mainRoadEdge: s.mainRoadEdge,
  rail: c.rail,
});

/** The data's classes of place, by the kind they are drawn as. Any other is written like a street. */
const PLACES: Record<Kind, string[]> = {
  food: ["restaurant", "fast_food", "cafe", "bar", "beer", "ice_cream", "bakery"],
  shop: ["shop", "grocery", "clothing_store", "alcohol_shop", "butcher", "music", "laundry"],
  sight: [
    ...["attraction", "castle", "museum", "monument", "art_gallery", "theatre", "cinema"],
    ...["place_of_worship", "town_hall", "library", "stadium"],
  ],
  transit: ["railway", "bus", "aerialway", "harbor", "bicycle_rental"],
  health: ["hospital", "pharmacy", "doctors", "dentist", "veterinary"],
  nature: ["park", "garden", "zoo", "golf", "campsite", "picnic_site", "playground", "cemetery"],
};

/** Of no use on a map, or so many that they hide the rest. */
const LEFT_OUT = ["entrance", "atm", "waste_basket", "recycling", "bollard", "gate", "office"];

/** The names only this look has, in three heights between the others: `spots` give way to a street's name,
 *  `roads` go over it, and `sights` go over both but not over the name of a town. */
export function fullerNames(
  c: Palette,
  { kinds }: StreetPalette,
  textScale: number,
): Record<"spots" | "roads" | "sights", LayerSpecification[]> {
  const size = lettersOf(textScale);
  const halo = c.land;
  /** A dot where the place is, with its name under it. Both come and go as one. */
  const dotted = (text: ExpressionSpecification, dot = "●"): ExpressionSpecification =>
    [
      "format",
      ...[dot, { "font-scale": 0.8 }],
      ...["\n", {}],
      ...[text, {}],
    ] as unknown as ExpressionSpecification;
  const byRank: Layout = { "symbol-sort-key": ["coalesce", get("rank"), 99] };
  const spot = (
    id: string,
    classes: ExpressionSpecification,
    ranks: ExpressionSpecification | number,
    minzoom: number,
  ) =>
    names(
      id,
      "poi",
      {
        color: [
          "match",
          get("class"),
          ...Object.entries(PLACES).flatMap(([kind, list]) => [list, kinds[kind as Kind]]),
          c.quietLabel,
        ] as unknown as ExpressionSpecification,
        halo,
        text: dotted(NAME),
        layout: { ...byRank, "text-size": size([14, 10], [18, 12]), "text-max-width": 8 },
      },
      { filter: ["all", ["has", "name"], classes, ["<=", get("rank"), ranks]], minzoom },
    );
  const station = classIs("railway", "aerialway", "harbor");
  const isPoint: ExpressionSpecification = ["==", ["geometry-type"], "Point"];

  return {
    spots: [
      // Every stop of a town would hide the rest, so they come last.
      spot("stop-name", classIs("bus"), 9999, 17),
      spot(
        "spot-name",
        ["all", ["!", station], ["!", classIs("bus", ...LEFT_OUT)]],
        // The closer the map, the less a place has to matter.
        ["step", ["zoom"], 5, 15, 14, 16, 40, 17, 9999],
        14,
      ),
    ],
    roads: [
      names(
        "road-number",
        "transportation_name",
        {
          color: c.label,
          halo,
          haloWidth: 2.5,
          text: get("ref"),
          layout: {
            ...along,
            "text-rotation-alignment": "viewport",
            "text-font": BOLD,
            "symbol-spacing": 400,
            "text-size": size([7, 9.5], [16, 11.5]),
          },
        },
        {
          filter: ["all", classIs("motorway", "trunk", "primary"), ["has", "ref"]],
          minzoom: 7,
        },
      ),
    ],
    sights: [
      spot("station-name", station, ["step", ["zoom"], 3, 14, 20, 15, 9999], 13),
      names(
        "peak-name",
        "mountain_peak",
        {
          color: kinds.sight,
          halo,
          text: dotted(
            ["case", ["has", "ele"], ["concat", NAME, "\n", ["to-string", get("ele")], " m"], NAME],
            "▲",
          ),
          layout: { ...byRank, "text-size": size([10, 10], [16, 13]) },
        },
        { filter: ["all", classIs("peak", "volcano"), ["has", "name"]], minzoom: 10 },
      ),
      names(
        "park-name",
        "park",
        {
          color: kinds.nature,
          halo,
          layout: { ...byRank, "text-font": SLANTED, "text-size": size([8, 10], [15, 13]) },
        },
        { filter: ["all", isPoint, ["has", "name"]], minzoom: 8 },
      ),
    ],
  };
}
