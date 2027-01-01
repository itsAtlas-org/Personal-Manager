// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A small map that stands still: where one trip went, or the regions of a country. It says nothing that isn't also
// written beside it.

import { useEffect, useMemo, useRef } from "react";
import { cn } from "../../../../src/kit";
import { fitted, type Spot } from "../map/flat";
import { outlineOf } from "../map/outlines";
import { drawMap, type Drawing } from "../map/paint";
import { isFar, type Region } from "../places/regions";
import { marks, route } from "../trips/mapped";
import type { LineEnds, Trip } from "../trips/types";
import { cornersOf, flats, useMapLook, useShown, useSize } from "./canvas";

const NOTHING: Drawing = {
  ...{ seen: new Set<string>(), strength: 0.45, home: null, chosen: null },
  ...{ ways: [], ports: [], ends: [], hot: [], dots: [], names: false },
};

function StillMap({
  drawing,
  fit,
  room,
  most,
  className,
}: {
  drawing: Drawing;
  /** What has to be on it. */
  fit: readonly Spot[];
  room: number;
  most?: number;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const shown = useShown(box);
  const look = useMapLook(box);
  useEffect(() => {
    const element = canvas.current;
    if (!element || !size || !look || !shown) return;
    const pen = element.getContext("2d");
    if (!pen) return;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    element.width = Math.round(size.width * ratio);
    element.height = Math.round(size.height * ratio);
    drawMap(pen, fitted(fit, size, room, most), size, ratio, drawing, look);
  }, [drawing, fit, room, most, size, shown, look]);
  return (
    <div ref={box} aria-hidden className={cn("relative overflow-hidden", className)}>
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
    </div>
  );
}

/** Where a trip went, with the way there. */
export function TripMap({
  trip,
  lines,
  names = false,
  className,
}: {
  trip: Trip;
  lines: LineEnds;
  names?: boolean;
  className?: string;
}) {
  const { drawing, fit } = useMemo(() => {
    const { towns, ways, ports, countries } = route(trip, lines);
    const outlines = countries.flatMap((country) => outlineOf(country) ?? []);
    return {
      drawing: {
        ...{ ...NOTHING, seen: new Set(countries), ways, names },
        ...marks(
          { ways, ports },
          towns.map(({ at, town }) => ({ at, name: town })),
        ),
      },
      // The places themselves. Where Travel knows none of them, the countries.
      fit: towns.length > 0 ? flats(towns) : outlines.flatMap(cornersOf),
    };
  }, [trip, lines, names]);
  // Close enough to know the country, and far enough to see where in it that was.
  return (
    <StillMap drawing={drawing} fit={fit} room={36} most={names ? 26 : 14} className={className} />
  );
}

/** A country with its regions, the ones somebody has been to filled in. */
export function RegionMap({
  country,
  regions,
  been,
  className,
}: {
  country: string;
  regions: readonly Region[];
  been: ReadonlySet<string>;
  className?: string;
}) {
  const { drawing, fit } = useMemo(
    () => ({
      drawing: { ...NOTHING, regions: { shapes: regions, seen: been } },
      fit: regions.filter((one) => been.has(one.code) || !isFar(country, one)).flatMap(cornersOf),
    }),
    [country, regions, been],
  );
  return (
    <StillMap
      key={country}
      drawing={drawing}
      fit={fit}
      room={14}
      most={400}
      className={className}
    />
  );
}
