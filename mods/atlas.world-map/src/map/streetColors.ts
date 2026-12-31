// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The colours of the fuller street map (fuller.ts). It is the one place with colours that aren't PM's: a
// street map is read by them (green for a wood, orange for a motorway), so its grounds and roads are the same
// in every look, one set for the light and one for the dark. Its names, lines and pins still come from PM's
// theme, and are moved until they can be read on every one of those grounds (colors.test.ts).

import {
  css,
  mix,
  parseColor,
  readTheme,
  standingOut,
  travelColors,
  type Lab,
  type Palette,
} from "./colors";
import type { StreetPalette } from "./fuller";

/** The colours of the fuller street map: those every map has, and those only it has (fuller.ts). */
export interface StreetColors {
  colors: Palette;
  streets: StreetPalette;
}

/** The grounds, roads and kinds of place of the fuller street map. */
type Own = Record<
  Exclude<keyof StreetPalette, "kinds"> | "land" | "sea" | "green" | "sand" | "ice" | "town",
  string
> &
  Record<"building" | "street" | "path" | "rail", string>;

const BY_DAY: Own = {
  land: "#f7f4ee",
  sea: "#a6cfe6",
  green: "#d6e9c3",
  wood: "#b9dba6",
  park: "#c9e8b4",
  farm: "#f0efd6",
  wetland: "#cbe5d8",
  sand: "#f3e5b4",
  rock: "#e2dcd1",
  ice: "#eaf5fa",
  town: "#efebe6",
  work: "#e4dfea",
  shops: "#f8e3da",
  school: "#f4ebc8",
  hospital: "#f8dadb",
  cemetery: "#cfdcc5",
  sport: "#bce4c8",
  parking: "#e6e6ec",
  building: "#ddd3c7",
  buildingEdge: "#c4b7a6",
  path: "#b08968",
  street: "#ffffff",
  streetEdge: "#c9c1b4",
  tertiary: "#fffbe0",
  secondary: "#fdee9c",
  roadEdge: "#cdb665",
  primary: "#fbd46a",
  trunk: "#f7b058",
  motorway: "#ee8b55",
  mainRoadEdge: "#b5703a",
  rail: "#8d8a94",
  ferry: "#5b93b5",
};

const BY_NIGHT: Own = {
  land: "#2c2f35",
  sea: "#0f2132",
  green: "#2f4034",
  wood: "#264232",
  park: "#2f4a35",
  farm: "#35372e",
  wetland: "#274341",
  sand: "#474130",
  rock: "#3c3a37",
  ice: "#41505b",
  town: "#32353b",
  work: "#393544",
  shops: "#433734",
  school: "#433f33",
  hospital: "#4b363a",
  cemetery: "#344238",
  sport: "#2f4d40",
  parking: "#383b43",
  building: "#434750",
  buildingEdge: "#565b66",
  path: "#8a7763",
  street: "#565b65",
  streetEdge: "#1d2025",
  tertiary: "#66645a",
  secondary: "#79704e",
  roadEdge: "#1d1f22",
  primary: "#957c42",
  trunk: "#a26d39",
  motorway: "#ad5a3b",
  mainRoadEdge: "#1a1b1e",
  rail: "#7f828c",
  ferry: "#4a7894",
};

/** What a kind of place is told by, before it is made to stand out. The kind is also in its name. */
const KINDS: StreetPalette["kinds"] = {
  food: "#b8541c",
  shop: "#8a4fae",
  sight: "#8a5a2b",
  transit: "#2763b5",
  health: "#c0353f",
  nature: "#2f7a3a",
};

/** The colours of the fuller street map, in the light or the dark of PM's theme. */
export function streetPalette(vars: Readonly<Record<string, string>>): StreetColors {
  const { token, bg, ink, dark, far } = readTheme(vars);
  const own = dark ? BY_NIGHT : BY_DAY;
  const { land, sea, green, sand, ice, town, building, street, path, rail, ...streets } = own;
  const lab = (color: string) => parseColor(color) as Lab;
  const surfaces = [
    ...[land, green, sand, ice, town, streets.wood, streets.park, streets.farm, streets.wetland],
    ...[streets.rock, streets.work, streets.shops, streets.school, streets.hospital],
    ...[streets.cemetery, streets.sport, streets.parking],
  ].map(lab);
  const grounds = [...surfaces, lab(sea)];
  /** A name or a line, moved as far as it takes to be read on every one of them. */
  const over = (color: Lab, min: number, on = grounds) =>
    // A hair more than `min`: the colour is drawn in whole steps.
    css(standingOut(color, far, on, min * 1.01));
  const ink2 = token("--ink2");
  const accent = token("--accent-text");
  const plant = token("--st-quick");
  const kinds = Object.fromEntries(
    Object.entries(KINDS).map(([kind, color]) => [kind, over(lab(color), 4.5, surfaces)]),
  ) as StreetPalette["kinds"];
  return {
    colors: {
      ...{ land, sea, green, sand, ice, town, building, street, path, rail },
      shore: css(mix(lab(sea), ink, dark ? 0.28 : 0.35)),
      road: streets.secondary,
      mainRoad: streets.primary,
      roadEdge: streets.roadEdge,
      border: over(token("--ink4"), 3),
      area: over(accent, 3),
      label: over(ink, 4.5),
      quietLabel: over(ink2, 4.5),
      seaLabel: over(lab(dark ? "#8fc1df" : "#2a5f80"), 4.5),
      pin: over(accent, 3, [...grounds, bg]),
      now: over(mix(plant, ink, dark ? 0.1 : 0.3), 3, [...grounds, bg]),
      pinEdge: css(bg),
      ...travelColors(vars, lab(land), grounds),
    },
    streets: { ...streets, kinds },
  };
}
