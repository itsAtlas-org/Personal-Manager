// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { memo } from "react";

// The week (or month) rows of a Month or Year stream settle onto the row nearest the top, but only the
// rows near the viewport are drawn. Were the drawn rows themselves the snap points, the list of points
// would change every time the drawn slice moved, and WebKit answers a changed list by moving the
// scroll to the same INDEX in the new one: a jump of exactly the rows swapped, which moves the slice
// again, and so on to the end of the stream. So the rows carry no snap of their own, and this layer
// holds one empty marker per row of the WHOLE stream, which never changes while the slice moves.
// Props are plain numbers and the component is memoised, so a slice move doesn't render it again.

interface Props {
  /** How many rows the whole stream has. */
  rows: number;
  /** The distance from one row's top to the next. */
  stride: number;
  /** A marker's height: the row's own. */
  height: number;
  /** Where the first row starts, from the top of the scroller's content (its padding, if any). */
  offset?: number;
}

export const SnapMarkers = memo(function SnapMarkers({ rows, stride, height, offset = 0 }: Props) {
  return (
    // The stride is announced for the wheel (lib/scrollAxis.ts): a write of less than half a row is
    // pulled back by the snap, so it has to know how far apart the rows are.
    <div
      aria-hidden
      data-snap-stride={stride}
      className="pointer-events-none absolute inset-x-0 top-0"
    >
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="absolute inset-x-0 snap-start"
          style={{ top: `${offset + i * stride}px`, height: `${height}px` }}
        />
      ))}
    </div>
  );
});
