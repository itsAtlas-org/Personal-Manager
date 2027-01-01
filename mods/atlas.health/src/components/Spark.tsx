// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The last days of a figure as a small line, with the usual range as a band behind it. The words beside it say where
// the figure lies and the chart under it says every day, so this is only for the eye.

import { colourOf, washOf, type Area } from "../health/palette";

export function Spark({
  values,
  band,
  area,
}: {
  /** One for each place, null for nothing known. */
  values: readonly (number | null)[];
  band: { from: number; to: number } | null;
  area: Area;
}) {
  const known = values.flatMap((value, i) => (value === null ? [] : [{ i, value }]));
  const all = [...known.map(({ value }) => value), ...(band ? [band.from, band.to] : [])];
  if (all.length === 0) return null;
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const wide = Math.max(high - low, Math.abs(high) * 0.01, 0.1);
  const middle = (low + high) / 2;
  const y = (value: number) => 50 - ((value - middle) / wide) * 80;
  const x = (i: number) => (values.length < 2 ? 50 : (i / (values.length - 1)) * 100);
  const last = known[known.length - 1];
  return (
    <span aria-hidden data-spark className="relative mx-1 block h-9">
      {band && (
        <span
          data-band
          className="absolute -inset-x-1 block min-h-1 rounded-[3px]"
          style={{
            top: `${y(band.to)}%`,
            height: `${y(band.from) - y(band.to)}%`,
            background: washOf(area, 18),
          }}
        />
      )}
      <svg
        className="absolute inset-0 h-full w-full overflow-visible"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <polyline
          points={known.map(({ i, value }) => `${x(i)},${y(value)}`).join(" ")}
          fill="none"
          stroke={colourOf(area)}
          strokeWidth={1.75}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {last && (
        <span
          className="absolute block size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface"
          style={{ left: `${x(last.i)}%`, top: `${y(last.value)}%`, background: colourOf(area) }}
        />
      )}
    </span>
  );
}
