// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The countries: what they are called, where they are, and how the small map of them is drawn. Everything
// comes with the mod, so nobody is asked.

import { namesLocale, perRegion } from "../../../../src/kit/lib/region";
import { MIDDLES, SHAPES } from "./world.data";

/** East and north, in degrees. */
export type Position = [number, number];

const middles: ReadonlyMap<string, Position> = new Map(
  MIDDLES.split(" ").map((entry): [string, Position] => {
    const [code, at] = entry.split(":");
    const [east, north] = at.split(",").map(Number);
    return [code, [east, north]];
  }),
);

export const isCountry = (value: unknown): value is string =>
  typeof value === "string" && middles.has(value);

export const middleOf = (country: string): Position | null => middles.get(country) ?? null;

const names = perRegion(() => {
  try {
    return new Intl.DisplayNames(namesLocale(), { type: "region" });
  } catch {
    return null;
  }
});

/** "Portugal". */
export const countryName = (country: string): string => names()?.of(country) ?? country;

const offered = perRegion(() =>
  [...middles.keys()]
    .map((code) => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name)),
);

/** Every country with its name, by name. */
export const countries = (): readonly { code: string; name: string }[] => offered();

/** The country in the person's own language settings ("en-GB"), as a first guess of where they live. */
export function likelyHome(languages: readonly string[]): string | null {
  for (const language of languages) {
    const country = /-([A-Z]{2})\b/.exec(language)?.[1];
    if (isCountry(country)) return country;
  }
  return null;
}

// ---- the map -----------------------------------------------------------------------------------------

/** Degrees north and south that the map shows: the Antarctic isn't on it. */
const TOP = 84;
const BOTTOM = -57;

const RAD = Math.PI / 180;

/** The Natural Earth projection (T. Patterson, 2008; the polynomial of B. Šavrič, 2011), in units of the
 *  globe's radius: the shape of a world map in an atlas. */
function projected([east, north]: Position): Position {
  const f = north * RAD;
  const f2 = f * f;
  const f4 = f2 * f2;
  return [
    east * RAD * (0.8707 - 0.131979 * f2 + f4 * (-0.013791 + f4 * (0.003971 * f2 - 0.001529 * f4))),
    f * (1.007226 + f2 * (0.015085 + f4 * (-0.044475 + 0.028874 * f2 - 0.005916 * f4))),
  ];
}

export const WIDTH = 1000;
const SCALE = WIDTH / (2 * projected([180, 0])[0]);
const HIGHEST = projected([0, TOP])[1];
export const HEIGHT = Math.round((HIGHEST - projected([0, BOTTOM])[1]) * SCALE);

/** Where a place is on the drawing. */
export function drawn(at: Position): Position {
  const [x, y] = projected(at);
  return [WIDTH / 2 + x * SCALE, (HIGHEST - y) * SCALE];
}

const written = (at: Position): string =>
  drawn(at)
    .map((n) => n.toFixed(1))
    .join(" ");

function ringPath(text: string): string {
  let east = 0;
  let north = 0;
  const points = text.split(" ").map((step) => {
    const [dx, dy] = step.split(",").map(Number);
    east += dx;
    north += dy;
    return written([east / 10, north / 10]);
  });
  return `M${points.join("L")}Z`;
}

let shapes: readonly { country: string; path: string }[] | null = null;

/** Each country that is large enough to see, as the `d` of an SVG path. */
export function countryShapes(): readonly { country: string; path: string }[] {
  shapes ??= Object.entries(SHAPES).map(([country, rings]) => ({
    country,
    path: rings.split(";").map(ringPath).join(""),
  }));
  return shapes;
}

/** Whether the map has a shape for it. A country that hasn't is marked by a dot. */
export const hasShape = (country: string): boolean => country in SHAPES;

// ---- distances ---------------------------------------------------------------------------------------

/** The Earth's mean radius. */
const EARTH_KM = 6371.0088;
export const KM_A_MILE = 1.609344;

type Vector = [number, number, number];
const vector = ([east, north]: Position): Vector => [
  Math.cos(north * RAD) * Math.cos(east * RAD),
  Math.cos(north * RAD) * Math.sin(east * RAD),
  Math.sin(north * RAD),
];

/** The angle between two places as seen from the middle of the Earth. */
function angle(a: Vector, b: Vector): number {
  const chord = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  return 2 * Math.asin(Math.min(1, chord / 2));
}

/** The shortest way over the globe, in kilometres. */
export const distance = (a: Position, b: Position): number =>
  EARTH_KM * angle(vector(a), vector(b));

/** That way as places, close enough together to draw. None for the same place, or for the other side of the globe,
 *  where every way is as short. */
export function wayOver(a: Position, b: Position): Position[] {
  const [from, to] = [vector(a), vector(b)];
  const whole = angle(from, to);
  if (whole < 1e-6 || Math.PI - whole < 1e-6) return [];
  const steps = Math.max(2, Math.ceil(whole / (3 * RAD)));
  return Array.from({ length: steps + 1 }, (_, i): Position => {
    const t = i / steps;
    const [p, q] = [Math.sin((1 - t) * whole), Math.sin(t * whole)];
    const [x, y, z] = from.map((v, n) => v * p + to[n] * q);
    return [Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD];
  });
}

/** The same as the `d` of an SVG path. It is cut where the map ends, at 180 degrees. */
export function wayPath(a: Position, b: Position): string {
  let path = "";
  let before: number | null = null;
  for (const at of wayOver(a, b)) {
    const jump = before !== null && Math.abs(at[0] - before) > 180;
    path += `${before === null || jump ? "M" : "L"}${written(at)}`;
    before = at[0];
  }
  return path;
}
