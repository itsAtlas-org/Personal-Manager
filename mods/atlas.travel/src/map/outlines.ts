// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The countries' outlines for the flat map, unpacked when a map is first shown.

import { COUNTRIES, LINES } from "../places/shapes.data";
import type { Position } from "../places/world";
import { shapeAt, shapesOf, type Shape } from "./shapes";

let outlines: readonly Shape[] | null = null;

/** Each country, and as `00` the land without a code of its own. */
export function countryOutlines(): readonly Shape[] {
  outlines ??= shapesOf(
    LINES,
    COUNTRIES.split(" ").map((entry) => {
      const [code, rings] = entry.split(":");
      return { code, rings };
    }),
  );
  return outlines;
}

export const outlineOf = (country: string): Shape | null =>
  countryOutlines().find(({ code }) => code === country) ?? null;

/** The country at a place, or null at sea and for land without a code. */
export function countryAt(at: Position): string | null {
  const code = shapeAt(countryOutlines(), at)?.code ?? null;
  return code === "00" ? null : code;
}
