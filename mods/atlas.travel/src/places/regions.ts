// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The regions of a country, for the countries where people count them: the states of the US, the prefectures of
// Japan. A place is in the one whose shape it lies in.

import { appLanguage } from "../../../../src/kit/lib/words";
import { shapeAt, shapesOf, type Shape } from "../map/shapes";
import { REGIONS } from "./regions.data";
import type { Place } from "../trips/types";
import type { Position } from "./world";

export interface Region extends Shape {
  name: string;
}

/** The countries that have them here. */
export const COUNTRIES_WITH_REGIONS: readonly string[] = Object.keys(REGIONS);

const LANGUAGES = ["en", "de", "hi", "zh-Hans"];

const made = new Map<string, readonly Region[]>();

/** All of a country's, by name. None for a country without them. */
export function regionsOf(country: string): readonly Region[] {
  const have = made.get(country);
  if (have) return have;
  if (!(country in REGIONS)) return [];
  const { lines, regions } = REGIONS[country];
  const rows = regions.split(";").map((row) => row.split("|"));
  const column = Math.max(0, LANGUAGES.indexOf(appLanguage()));
  const shapes = shapesOf(
    lines,
    rows.map((row) => ({ code: row[0], rings: row[5] })),
  );
  const found = shapes
    .map((shape, n) => ({ ...shape, name: rows[n][1 + column] }))
    .sort((a, b) => a.name.localeCompare(b.name));
  made.set(country, found);
  return found;
}

/** What lies so far from the rest of its country that the map is drawn without it, until somebody has been there. */
const FAR: Readonly<Record<string, readonly string[]>> = {
  US: ["AK", "HI"],
  ES: ["CANARYIS"],
};
export const isFar = (country: string, { code }: Region): boolean =>
  country in FAR && FAR[country].includes(code);

/** There are 50 states, and the District of Columbia is none of them. */
export const counts = (country: string, code: string): boolean => country !== "US" || code !== "DC";

/** Towns whose middle is nearer to another region's shore, by what Travel calls them. */
const BY_NAME: Readonly<Record<string, string>> = { "US:New York City": "NY", "US:New York": "NY" };

/** The region of its country that a town is in. */
export function regionOf({ country, town }: Place, at: Position): Region | null {
  const regions = regionsOf(country);
  const named = BY_NAME[`${country}:${town}`] as string | undefined;
  return regions.find(({ code }) => code === named) ?? shapeAt(regions, at);
}
