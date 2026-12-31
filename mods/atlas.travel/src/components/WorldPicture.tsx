// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The world, with the countries somebody has been to filled in and their flights drawn over it. It comes
// with the mod and says nothing that the page doesn't also say in words.

import { useMemo } from "react";
import { cn } from "../../../../src/kit";
import { countryShapes, drawn, hasShape, HEIGHT, middleOf, wayPath, WIDTH } from "../places/world";
import type { Been } from "../trips/been";

export function WorldPicture({ been }: { been: Been }) {
  const ways = useMemo(() => been.ways.map(({ from, to }) => wayPath(from, to)), [been]);
  const seen = new Set(been.countries);
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden className="h-auto w-full">
      {countryShapes().map(({ country, path }) => (
        <path
          key={country}
          d={path}
          data-seen={seen.has(country) ? country : undefined}
          fillRule="evenodd"
          strokeWidth={0.7}
          className={cn("stroke-bg", seen.has(country) ? "fill-accent" : "fill-border2")}
        />
      ))}
      {been.countries
        .filter((country) => !hasShape(country))
        .map((country) => {
          const at = middleOf(country);
          if (at === null) return null;
          const [x, y] = drawn(at);
          return (
            <circle
              key={country}
              data-seen={country}
              cx={x}
              cy={y}
              r={5}
              strokeWidth={1.5}
              className="fill-accent stroke-bg"
            />
          );
        })}
      {ways.map((way) => (
        <path key={way} d={way} strokeWidth={1.6} className="fill-none stroke-ink2" />
      ))}
    </svg>
  );
}
