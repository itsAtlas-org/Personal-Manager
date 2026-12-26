// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// An invented town, drawn into real map squares while the tests run (#1269). `fakeMapData.ts` serves
// them in place of PM's, so a map mod can be built, tested and looked at with no map service, and the
// repository holds no map data of anyone's: nothing here comes from OpenStreetMap, and there is no such
// place. Exampleton stands on an island of its own in open sea, west of France, so nobody can take it
// for somewhere real. Ships nowhere: only tests and the stand-in import it.
//
// The squares are Mapbox Vector Tiles, version 2.1, in the OpenMapTiles schema's layer and field names
// (the few a street map needs: water, landcover, landuse, transportation, transportation_name,
// building, place). `fakeMapData.test.ts` reads them back with the reader MapLibre itself uses.

import type { MapBounds, TileAddress } from "./mapData";

export const TOWN_NAME = "Exampleton";
/** Where its middle is. */
export const TOWN_MIDDLE = { lat: 48, lon: -12 } as const;

/** Metres round the Earth at the equator: a map of zoom 0 is one square this wide. */
const EQUATOR = 40_075_016.686;
/** Units across a square, and how far past its edge shapes run so that lines join up. */
const EXTENT = 4096;
const EDGE = 64;

const ISLAND_RADIUS = 6000;
const BLOCK = 400;
/** Streets each way from the middle, so the town is nine by nine streets. */
const STREETS = 4;
const TOWN_HALF = BLOCK * STREETS;

const ORDINALS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];

/** Metres east and north of the town's middle. */
type Spot = readonly [east: number, north: number];
type Units = [x: number, y: number];

const worldX = (lon: number) => (lon + 180) / 360;
const worldY = (lat: number) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
};
const lonAt = (x: number) => x * 360 - 180;
const latAt = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

const MIDDLE = { x: worldX(TOWN_MIDDLE.lon), y: worldY(TOWN_MIDDLE.lat) };
/** One metre at the town, as a share of the whole world's width. */
const METRE = 1 / (EQUATOR * Math.cos((TOWN_MIDDLE.lat * Math.PI) / 180));

/** The position of a spot in town, for the invented addresses. */
export function townPosition(east: number, north: number): { lat: number; lon: number } {
  return { lat: latAt(MIDDLE.y - north * METRE), lon: lonAt(MIDDLE.x + east * METRE) };
}

const corner = (metres: number): MapBounds => {
  const low = townPosition(-metres, -metres);
  const high = townPosition(metres, metres);
  return [low.lon, low.lat, high.lon, high.lat];
};
/** The town's streets with a little round them, and the whole island: areas to "download". */
export const TOWN_BOUNDS: MapBounds = corner(TOWN_HALF + 200);
export const ISLAND_BOUNDS: MapBounds = corner(ISLAND_RADIUS);

/** What part of the world a square shows. */
export function tileBounds({ z, x, y }: TileAddress): MapBounds {
  const size = 2 ** z;
  return [lonAt(x / size), latAt((y + 1) / size), lonAt((x + 1) / size), latAt(y / size)];
}

/** The square of zoom `z` that shows a position. */
export function tileAt(z: number, { lat, lon }: { lat: number; lon: number }): TileAddress {
  const size = 2 ** z;
  const square = (share: number) => Math.min(size - 1, Math.max(0, Math.floor(share * size)));
  return { z, x: square(worldX(lon)), y: square(worldY(lat)) };
}

// ---- the town ---------------------------------------------------------------------------------------

type Tags = Record<string, string | number>;
type Shape =
  | { kind: "point"; at: Spot }
  | { kind: "line"; from: Spot; to: Spot }
  | { kind: "area"; ring: readonly Spot[] };
interface Item {
  layer: string;
  /** The first zoom it is drawn at. */
  from: number;
  shape: Shape;
  tags: Tags;
}

const box = (east: number, north: number, width: number, height: number): Shape => ({
  kind: "area",
  ring: [
    [east, north],
    [east + width, north],
    [east + width, north + height],
    [east, north + height],
  ],
});

const ISLAND: Spot[] = Array.from({ length: 12 }, (_, i) => {
  const angle = (i * Math.PI) / 6;
  return [ISLAND_RADIUS * Math.cos(angle), ISLAND_RADIUS * Math.sin(angle)];
});

function street(from: Spot, to: Spot, name: string, kind: "primary" | "minor"): Item[] {
  const shape: Shape = { kind: "line", from, to };
  return [
    {
      layer: "transportation",
      from: kind === "primary" ? 7 : 12,
      shape,
      tags: { class: kind },
    },
    { layer: "transportation_name", from: 12, shape, tags: { class: kind, name } },
  ];
}

function buildTown(): Item[] {
  const items: Item[] = [
    {
      layer: "landuse",
      from: 8,
      shape: box(-TOWN_HALF, -TOWN_HALF, 2 * TOWN_HALF, 2 * TOWN_HALF),
      tags: { class: "residential" },
    },
    // The park fills one block, with no houses on it.
    { layer: "landcover", from: 8, shape: box(20, 20, 360, 360), tags: { class: "grass" } },
    ...street([-5000, 0], [5000, 0], "Harbour Road", "primary"),
    ...street([0, -5000], [0, 5000], "Lighthouse Road", "primary"),
    {
      layer: "place",
      from: 0,
      shape: { kind: "point", at: [0, 0] },
      tags: { class: "town", name: TOWN_NAME, rank: 10 },
    },
  ];
  // The other eight each way: "Streets" run east, "Lanes" run north, numbered from the south-west.
  let ordinal = 0;
  for (let i = -STREETS; i <= STREETS; i++) {
    if (i === 0) continue;
    const at = i * BLOCK;
    const nth = ORDINALS[ordinal++];
    items.push(...street([-TOWN_HALF, at], [TOWN_HALF, at], `${nth} Street`, "minor"));
    items.push(...street([at, -TOWN_HALF], [at, TOWN_HALF], `${nth} Lane`, "minor"));
  }
  for (let col = -STREETS; col < STREETS; col++) {
    for (let row = -STREETS; row < STREETS; row++) {
      if (col === 0 && row === 0) continue;
      for (const [east, north] of [
        [40, 40],
        [220, 40],
        [40, 220],
        [220, 220],
      ]) {
        items.push({
          layer: "building",
          from: 13,
          shape: box(col * BLOCK + east, row * BLOCK + north, 140, 140),
          tags: { render_height: 6 + ((col + row + 2 * STREETS) % 4) * 3 },
        });
      }
    }
  }
  return items;
}

let built: Item[] | null = null;
const town = () => (built ??= buildTown());

// ---- into a square ----------------------------------------------------------------------------------

const LOW = -EDGE;
const HIGH = EXTENT + EDGE;

/** The part of a ring inside the square and its edge (Sutherland and Hodgman). Every ring here is
 *  convex, so what is left is one ring. */
function clipRing(ring: Units[]): Units[] {
  let points = ring;
  for (const axis of [0, 1] as const) {
    for (const [limit, keep] of [
      [LOW, (v: number) => v >= LOW],
      [HIGH, (v: number) => v <= HIGH],
    ] as const) {
      const kept: Units[] = [];
      points.forEach((point, i) => {
        const before = points[(i + points.length - 1) % points.length];
        if (keep(point[axis]) !== keep(before[axis])) {
          const t = (limit - before[axis]) / (point[axis] - before[axis]);
          kept.push([
            before[0] + t * (point[0] - before[0]),
            before[1] + t * (point[1] - before[1]),
          ]);
        }
        if (keep(point[axis])) kept.push(point);
      });
      points = kept;
    }
  }
  return points;
}

/** The part of a straight line inside the square and its edge (Liang and Barsky), or null. */
function clipLine([x0, y0]: Units, [x1, y1]: Units): Units[] | null {
  let start = 0;
  let end = 1;
  for (const [from, step] of [
    [x0, x1 - x0],
    [y0, y1 - y0],
  ]) {
    if (step === 0) {
      if (from < LOW || from > HIGH) return null;
      continue;
    }
    const a = (LOW - from) / step;
    const b = (HIGH - from) / step;
    start = Math.max(start, Math.min(a, b));
    end = Math.min(end, Math.max(a, b));
  }
  if (start >= end) return null;
  const at = (t: number): Units => [x0 + t * (x1 - x0), y0 + t * (y1 - y0)];
  return [at(start), at(end)];
}

/** Whole units, with no point twice in a row. */
function rounded(points: Units[], closed: boolean): Units[] {
  const out: Units[] = [];
  for (const [x, y] of points) {
    const p: Units = [Math.round(x), Math.round(y)];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  if (closed && out.length > 1) {
    const [first, last] = [out[0], out[out.length - 1]];
    if (first[0] === last[0] && first[1] === last[1]) out.pop();
  }
  return out;
}

const doubleArea = (ring: Units[]) =>
  ring.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = ring[(i + 1) % ring.length];
    return sum + x * nextY - nextX * y;
  }, 0);

/** A ring wound as the format asks (an outer ring's area is positive, a hole's negative), or null for
 *  one too small to see at this zoom. */
function wound(ring: Units[], hole: boolean): Units[] | null {
  const clean = rounded(ring, true);
  const area = clean.length < 3 ? 0 : doubleArea(clean);
  if (area === 0) return null;
  return area > 0 === hole ? clean.reverse() : clean;
}

// ---- the file format --------------------------------------------------------------------------------

/** Just enough of Protocol Buffers to write a tile. */
class Message {
  readonly bytes: number[] = [];

  varint(value: number): this {
    let rest = value;
    while (rest > 0x7f) {
      this.bytes.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    this.bytes.push(rest);
    return this;
  }

  number(field: number, value: number): this {
    return this.varint(field * 8).varint(value);
  }

  block(field: number, bytes: ArrayLike<number>): this {
    this.varint(field * 8 + 2).varint(bytes.length);
    for (let i = 0; i < bytes.length; i++) this.bytes.push(bytes[i]);
    return this;
  }

  text(field: number, value: string): this {
    return this.block(field, new TextEncoder().encode(value));
  }

  packed(field: number, values: number[]): this {
    const inner = new Message();
    for (const v of values) inner.varint(v);
    return this.block(field, inner.bytes);
  }
}

const POINT = 1;
const LINE = 2;
const AREA = 3;

/** Paths as the format's drawing commands: each step is from the last point, whichever path it was. */
function commands(paths: Units[][], type: number): number[] {
  const out: number[] = [];
  let [x, y] = [0, 0];
  const step = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);
  for (const path of paths) {
    path.forEach(([px, py], i) => {
      if (i === 0) out.push((1 << 3) | 1);
      else if (i === 1) out.push(((path.length - 1) << 3) | 2);
      out.push(step(px - x), step(py - y));
      [x, y] = [px, py];
    });
    if (type === AREA) out.push((1 << 3) | 7);
  }
  return out;
}

class Layer {
  private readonly keys: string[] = [];
  private readonly values: (string | number)[] = [];
  private readonly features: Message[] = [];

  add(type: number, paths: Units[][], tags: Tags) {
    const pairs: number[] = [];
    for (const [key, value] of Object.entries(tags)) {
      pairs.push(indexOf(this.keys, key), indexOf(this.values, value));
    }
    const feature = new Message().number(1, this.features.length + 1).packed(2, pairs);
    this.features.push(feature.number(3, type).packed(4, commands(paths, type)));
  }

  message(name: string): Message {
    const out = new Message().number(15, 2).text(1, name);
    for (const feature of this.features) out.block(2, feature.bytes);
    for (const key of this.keys) out.text(3, key);
    for (const value of this.values) {
      const inner = new Message();
      out.block(
        4,
        (typeof value === "string" ? inner.text(1, value) : inner.number(5, value)).bytes,
      );
    }
    return out.number(5, EXTENT);
  }
}

function indexOf<T>(all: T[], value: T): number {
  const found = all.indexOf(value);
  return found >= 0 ? found : all.push(value) - 1;
}

/** The square `tile` as PM would hand it over, unpacked and in a buffer of its own; null where nothing
 *  is mapped, which PM answers with `empty`. As on the real map (looked at on 25-12-2026), that is bare
 *  land: here, the parts of the island with no street on them. A square of open sea is not empty, it
 *  holds one shape, the sea. */
export function townTile(tile: TileAddress): ArrayBuffer | null {
  const scale = 2 ** tile.z * EXTENT;
  const place = ([east, north]: Spot): Units => [
    (MIDDLE.x + east * METRE) * scale - tile.x * EXTENT,
    (MIDDLE.y - north * METRE) * scale - tile.y * EXTENT,
  ];
  const layers = new Map<string, Layer>();
  const add = (layer: string, type: number, paths: Units[][], tags: Tags) => {
    const into = layers.get(layer) ?? new Layer();
    layers.set(layer, into);
    into.add(type, paths, tags);
  };

  // The sea is the whole square, a little further than anything else is drawn so the island's edge
  // never lies on its edge, with the island cut out of it.
  const far = EDGE * 2;
  const sea: Units[] = [
    [-far, -far],
    [EXTENT + far, -far],
    [EXTENT + far, EXTENT + far],
    [-far, EXTENT + far],
  ];
  const land = wound(clipRing(ISLAND.map(place)), true);
  const allLand = land !== null && -doubleArea(land) >= 2 * (EXTENT + 2 * EDGE) ** 2;
  if (!allLand) add("water", AREA, land ? [sea, land] : [sea], { class: "ocean" });

  for (const { layer, from, shape, tags } of town()) {
    if (tile.z < from) continue;
    if (shape.kind === "point") {
      const [[x, y]] = rounded([place(shape.at)], false);
      if (x >= 0 && x < EXTENT && y >= 0 && y < EXTENT) add(layer, POINT, [[[x, y]]], tags);
    } else if (shape.kind === "line") {
      const line = rounded(clipLine(place(shape.from), place(shape.to)) ?? [], false);
      if (line.length === 2) add(layer, LINE, [line], tags);
    } else {
      const ring = wound(clipRing(shape.ring.map(place)), false);
      if (ring) add(layer, AREA, [ring], tags);
    }
  }

  if (layers.size === 0) return null;
  const out = new Message();
  for (const [name, layer] of layers) out.block(3, layer.message(name).bytes);
  return new Uint8Array(out.bytes).buffer;
}
