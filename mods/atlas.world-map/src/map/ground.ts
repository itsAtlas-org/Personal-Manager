// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The ground under the map's data. The data says where water is and not where land is, so without this
// the coarse outline under it would show through wherever its shore and the real one differ: a bay drawn
// as land, a headland as sea. So every square PM has an answer for gets one more layer, a plain sheet of
// land over all of it, drawn under everything else in the square. "Empty" is such an answer: it means bare
// land, a desert or ice, because open sea comes with a water shape of its own. Where PM has no answer,
// there is no sheet, and the outline stays.

/** The name of the layer. No layer of the data's own schema has a dash. */
export const GROUND_LAYER = "pm-ground";

const EXTENT = 4096;
/** How far the sheet reaches past the square's edges, so that two squares meet without a seam. */
const MARGIN = 128;

/** Numbers as the format writes them: seven bits a byte, the smallest first. */
function varint(n: number): number[] {
  const bytes: number[] = [];
  let rest = n;
  while (rest > 127) {
    bytes.push((rest & 127) | 128);
    rest >>>= 7;
  }
  return [...bytes, rest];
}
/** A step either way, as a number that is never negative. */
const step = (n: number): number => (n < 0 ? -n * 2 - 1 : n * 2);
/** A field that holds bytes, after its number. */
const field = (id: number, bytes: number[]): number[] => [
  (id << 3) | 2,
  ...varint(bytes.length),
  ...bytes,
];

/** The layer, as the bytes of a Mapbox Vector Tile (spec 2.1): one polygon, a square. */
const GROUND: Uint8Array = (() => {
  const side = EXTENT + 2 * MARGIN;
  const shape = [
    ...[9, step(-MARGIN), step(-MARGIN)], // go to the top left corner
    ...[26, step(side), 0, 0, step(side), step(-side), 0], // three sides, clockwise
    15, // and back
  ].flatMap(varint);
  const polygon = [(3 << 3) | 0, 3];
  const layer = [
    ...[(15 << 3) | 0, 2], // the format's version
    ...field(1, [...new TextEncoder().encode(GROUND_LAYER)]),
    ...field(2, [...polygon, ...field(4, shape)]),
    ...[(5 << 3) | 0, ...varint(EXTENT)],
  ];
  return Uint8Array.from(field(3, layer));
})();

/** A copy of a square's data with the ground added. The layers of a square stand one after the other, so
 *  one more goes at the end. */
export function withGround(data: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(data.byteLength + GROUND.length);
  out.set(new Uint8Array(data));
  out.set(GROUND, data.byteLength);
  return out.buffer;
}
