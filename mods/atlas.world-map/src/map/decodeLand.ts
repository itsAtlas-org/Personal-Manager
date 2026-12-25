// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reads the outline in land.ts back into rings of [longitude, latitude].

export type Position = [number, number];
/** A piece of land: its shore, then any water inside it. Each ring ends where it starts. */
export type Polygon = Position[][];

function ring(text: string): Position[] {
  let x = 0;
  let y = 0;
  const points = text.split(" ").map((step): Position => {
    const [dx, dy] = step.split(",").map(Number);
    x += dx;
    y += dy;
    return [x / 100, y / 100];
  });
  return [...points, points[0]];
}

export function decodeLand(land: readonly (readonly string[])[]): Polygon[] {
  return land.map((rings) => rings.map(ring));
}

/** Whether the step from `a` to `b` follows the edge of a flat map: where 180 degrees east meets 180 west,
 *  or the South Pole. The data closes its shapes there, but no shore runs along it. */
const followsEdge = ([ax, ay]: Position, [bx, by]: Position): boolean =>
  (Math.abs(ax) === 180 && ax === bx) || (ay === -90 && by === -90);

/** The shores as lines: every ring, without its steps along the edge of the map. */
export function shores(land: readonly Polygon[]): Position[][] {
  return land.flat().flatMap((points) => {
    const lines: Position[][] = [[points[0]]];
    for (let i = 1; i < points.length; i += 1) {
      if (followsEdge(points[i - 1], points[i])) lines.push([points[i]]);
      else lines[lines.length - 1].push(points[i]);
    }
    return lines.filter((line) => line.length > 1);
  });
}
