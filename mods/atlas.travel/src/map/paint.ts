// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Draws the flat map on a canvas: the countries, the ways between the places, the hotspots, and the towns with their
// names as far as there is room. The map that can be zoomed and the small ones on the trips are drawn by this.

import { countryOutlines } from "./outlines";
import { flat, onScreen, type Size, type Spot, type View } from "./flat";
import type { Shape } from "./shapes";
import { wayOver, type Position } from "../places/world";

export interface Look {
  land: string;
  /** Between two countries. */
  line: string;
  seen: string;
  home: string;
  way: string;
  dot: string;
  hot: string;
  ink: string;
  /** Round the dots and the letters, so that they stand out from what is under them. */
  halo: string;
  font: string;
}

export interface Dot {
  at: Position;
  name: string;
  /** One that is still a wish is hollow. */
  hollow?: boolean;
  /** How far from it, on the flat map, the airports are where its lines end. */
  ports?: readonly number[];
}
export interface Flown {
  from: Position;
  to: Position;
  times: number;
  /** One that nobody wrote down is dotted. */
  guessed: boolean;
}

export interface Drawing {
  /** The countries that are filled in, and how strongly, from 0 to 1. */
  seen: ReadonlySet<string>;
  strength: number;
  home: string | null;
  /** The one that was chosen, which has a line round it. */
  chosen: string | null;
  /** The regions of one country over it, and which of them are filled in. */
  regions?: { shapes: readonly Shape[]; seen: ReadonlySet<string> };
  ways: readonly Flown[];
  /** The airports where ways end, and how far away the dot of each one's town is, or null when it isn't shown. */
  ports: readonly { at: Position; name: string; away: number | null }[];
  /** Where ways end that is neither of them: a smaller dot without a name. */
  ends: readonly Position[];
  hot: readonly { at: Position; times: number }[];
  /** The ones that matter most first. */
  dots: readonly Dot[];
  names: boolean;
}

const paths = new WeakMap<Shape, Path2D>();
function pathOf(shape: Shape): Path2D {
  const have = paths.get(shape);
  if (have) return have;
  const path = new Path2D();
  for (const ring of shape.rings) {
    path.moveTo(ring[0], ring[1]);
    for (let n = 2; n < ring.length; n += 2) path.lineTo(ring[n], ring[n + 1]);
    path.closePath();
  }
  paths.set(shape, path);
  return path;
}

interface Arc {
  path: Path2D;
  left: number;
  right: number;
}
const arcs = new WeakMap<Flown, Arc>();
/** The way as it curves over the flat map. It can go on over the map's edge, where the next world begins. */
function arcOf(way: Flown): Arc {
  const have = arcs.get(way);
  if (have) return have;
  const path = new Path2D();
  let [before, left, right] = [NaN, Infinity, -Infinity];
  for (const at of wayOver(way.from, way.to)) {
    const [x, y] = flat(at);
    const on = Number.isNaN(before) ? x : x - Math.round(x - before);
    if (Number.isNaN(before)) path.moveTo(on, y);
    else path.lineTo(on, y);
    [before, left, right] = [on, Math.min(left, on), Math.max(right, on)];
  }
  const arc = { path, left, right };
  arcs.set(way, arc);
  return arc;
}

/** A soft spot of light in the hotspots' colour, drawn once and then only put down. */
const GLOW = 64;
let glow: { of: string; on: HTMLCanvasElement } | null = null;
function glowOf(hot: string): HTMLCanvasElement | null {
  if (glow?.of === hot) return glow.on;
  const on = document.createElement("canvas");
  on.width = on.height = 2 * GLOW;
  const pen = on.getContext("2d");
  if (!pen) return null;
  // Rings of the one colour: a gradient to transparent would need the colour's own parts.
  pen.fillStyle = hot;
  for (let ring = GLOW; ring > 0; ring -= 2) {
    pen.globalAlpha = 0.07 * (1 - ring / GLOW) ** 1.5 + 0.004;
    pen.beginPath();
    pen.arc(GLOW, GLOW, ring, 0, 2 * Math.PI);
    pen.fill();
  }
  glow = { of: hot, on };
  return on;
}

interface Warm {
  at: Spot;
  times: number;
}
/** So near to each other on the screen that two hotspots are one light. */
const TOGETHER = 6;
const gatheredOf = new WeakMap<Drawing["hot"], Map<number, readonly Warm[]>>();
/** The hotspots as they are to be seen from this far: somebody's photos can be at tens of thousands of spots, and
 *  from afar most of them are at the same one. Worked out once for each doubling of the scale. */
export function gathered(hot: Drawing["hot"], scale: number): readonly Warm[] {
  const level = Math.ceil(Math.log2(scale));
  const levels = gatheredOf.get(hot) ?? new Map<number, readonly Warm[]>();
  gatheredOf.set(hot, levels);
  const have = levels.get(level);
  if (have) return have;
  const cells = 2 ** level / TOGETHER;
  const found = new Map<string, Warm>();
  for (const { at, times } of hot) {
    const [x, y] = flat(at);
    const key = `${Math.floor(x * cells)},${Math.floor(y * cells)}`;
    const one = found.get(key);
    if (one) one.times += times;
    else found.set(key, { at: [x, y], times });
  }
  const all = [...found.values()];
  levels.set(level, all);
  return all;
}

/** From how many times the window's width on the towns' names are there, unless there are few of them anyway. */
const NAMES_FROM = 3;
const FEW = 14;
const NAMES_MOST = 60;

export const dotSize = (scale: number): number =>
  Math.min(5.5, 2.6 + Math.log2(Math.max(1, scale / 900)) * 0.6);

/** A town's dot grows over its airport, up to this radius. From closer by, the airport stands beside it. */
const COVERS = 8.5;
const isCovered = (away: number, scale: number): boolean => away * scale + 1.5 <= COVERS;
/** As large as a dot is from this far. */
export const dotOver = ({ ports = [] }: Pick<Dot, "ports">, scale: number): number =>
  ports
    .filter((away) => isCovered(away, scale))
    .reduce((most, away) => Math.max(most, away * scale + 1.5), dotSize(scale));

export function drawMap(
  pen: CanvasRenderingContext2D,
  view: View,
  size: Size,
  ratio: number,
  drawing: Drawing,
  look: Look,
): void {
  const { width, height } = size;
  const { x, y, scale } = view;
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.clearRect(0, 0, width * ratio, height * ratio);
  const half = { across: width / 2 / scale, down: height / 2 / scale };
  const [top, bottom] = [y - half.down, y + half.down];
  const px = 1 / scale;
  pen.lineJoin = "round";
  pen.lineCap = "round";

  for (const world of [-1, 0, 1]) {
    const [left, right] = [x - half.across - world, x + half.across - world];
    if (right < 0 || left > 1) continue;
    const shows = ({ box }: Shape) =>
      box[2] >= left && box[0] <= right && box[3] >= top && box[1] <= bottom;
    pen.setTransform(
      ...([ratio * scale, 0, 0, ratio * scale] as const),
      ratio * (width / 2 + (world - x) * scale),
      ratio * (height / 2 - y * scale),
    );
    const visible = countryOutlines().filter(shows);
    for (const shape of visible) {
      const isHome = shape.code === drawing.home;
      pen.fillStyle = look.land;
      pen.fill(pathOf(shape), "evenodd");
      if (!isHome && !drawing.seen.has(shape.code)) continue;
      pen.fillStyle = isHome ? look.home : look.seen;
      pen.globalAlpha = isHome ? 0.28 : drawing.strength;
      pen.fill(pathOf(shape), "evenodd");
      pen.globalAlpha = 1;
    }
    pen.strokeStyle = look.line;
    pen.lineWidth = 0.8 * px;
    for (const shape of visible) pen.stroke(pathOf(shape));
    if (drawing.regions) {
      const { shapes, seen } = drawing.regions;
      for (const shape of shapes.filter(shows)) {
        pen.fillStyle = seen.has(shape.code) ? look.seen : look.land;
        pen.fill(pathOf(shape), "evenodd");
        pen.stroke(pathOf(shape));
      }
    }
    const chosen = visible.find(({ code }) => code === drawing.chosen);
    if (chosen) {
      pen.strokeStyle = look.ink;
      pen.lineWidth = 1.6 * px;
      pen.stroke(pathOf(chosen));
    }
    if (drawing.hot.length === 0) continue;
    const light = glowOf(look.hot);
    const warm = gathered(drawing.hot, scale);
    const most = warm.reduce((least, { times }) => Math.max(least, times), 1);
    if (light === null) continue;
    for (const { at, times } of warm) {
      const [a, b] = at;
      const share = Math.log2(1 + times) / Math.log2(1 + most);
      const far = (12 + 26 * share) * px;
      if (a + far < left || a - far > right || b + far < top || b - far > bottom) continue;
      pen.globalAlpha = 0.45 + 0.55 * share;
      pen.drawImage(light, a - far, b - far, 2 * far, 2 * far);
    }
    pen.globalAlpha = 1;
  }

  // A way can begin in one world and end in the next, so each is looked at by itself.
  pen.strokeStyle = look.way;
  for (const way of drawing.ways) {
    const arc = arcOf(way);
    for (const world of [-2, -1, 0, 1, 2]) {
      if (arc.right + world < x - half.across || arc.left + world > x + half.across) continue;
      pen.setTransform(
        ...([ratio * scale, 0, 0, ratio * scale] as const),
        ratio * (width / 2 + (world - x) * scale),
        ratio * (height / 2 - y * scale),
      );
      pen.globalAlpha = 0.75;
      pen.lineWidth = Math.min(3.5, 1.1 + 0.45 * Math.log2(way.times)) * px;
      pen.setLineDash(way.guessed ? [0.1 * px, 4.5 * px] : []);
      if (way.guessed) pen.lineWidth = 2 * px;
      pen.stroke(arc.path);
    }
  }
  pen.setLineDash([]);
  pen.globalAlpha = 1;

  pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  const across = dotSize(scale);
  pen.fillStyle = look.way;
  for (const end of drawing.ends) {
    const at = onScreen(view, size, flat(end));
    pen.beginPath();
    pen.arc(at[0], at[1], 0.6 * across, 0, 2 * Math.PI);
    pen.fill();
  }
  const seenHere: { at: Spot; name: string; across: number }[] = [];
  const portsHere: typeof seenHere = [];
  for (const port of drawing.ports) {
    if (port.away !== null && isCovered(port.away, scale)) continue;
    const at = onScreen(view, size, flat(port.at));
    pen.beginPath();
    pen.arc(at[0], at[1], 0.75 * across, 0, 2 * Math.PI);
    pen.fillStyle = look.way;
    pen.fill();
    pen.strokeStyle = look.halo;
    pen.lineWidth = 1.2;
    pen.stroke();
    portsHere.push({ at, name: port.name, across });
  }
  // The one that matters most is drawn last, on top.
  for (const dot of [...drawing.dots].reverse()) {
    const at = onScreen(view, size, flat(dot.at));
    const isNear = at[0] > -9 && at[0] < width + 9 && at[1] > -9 && at[1] < height + 9;
    if (!isNear) continue;
    const wide = dotOver(dot, scale);
    pen.beginPath();
    pen.arc(at[0], at[1], wide, 0, 2 * Math.PI);
    pen.fillStyle = dot.hollow ? look.halo : look.dot;
    pen.fill();
    pen.strokeStyle = dot.hollow ? look.dot : look.halo;
    pen.lineWidth = dot.hollow ? 1.8 : 1.2;
    pen.stroke();
    seenHere.push({ at, name: dot.name, across: wide });
  }
  if (!drawing.names) return;
  // The towns first. An airport has its name where there is room for it then.
  const all = [...seenHere.reverse(), ...portsHere];
  if (scale < NAMES_FROM * width && all.length > FEW) return;
  writeNames(pen, all.slice(0, NAMES_MOST), size, look);
}

/** The names beside their dots, where they cover no other name, the ones that matter most first. */
function writeNames(
  pen: CanvasRenderingContext2D,
  dots: readonly { at: Spot; name: string; across: number }[],
  { width }: Size,
  look: Look,
) {
  const HIGH = 14;
  pen.font = `500 12px ${look.font}`;
  pen.textBaseline = "middle";
  pen.lineWidth = 3.5;
  const taken: [number, number, number, number][] = [];
  for (const { at, name, across } of dots) {
    const wide = pen.measureText(name).width;
    const beside = across + 5;
    const sides = [at[0] + beside, at[0] - beside - wide];
    const left = sides.find((start) => {
      const box = [start, at[1] - HIGH / 2, start + wide, at[1] + HIGH / 2] as const;
      if (box[0] < 2 || box[2] > width - 2) return false;
      return taken.every((t) => box[2] < t[0] || box[0] > t[2] || box[3] < t[1] || box[1] > t[3]);
    });
    if (left === undefined) continue;
    taken.push([left, at[1] - HIGH / 2, left + wide, at[1] + HIGH / 2]);
    pen.strokeStyle = look.halo;
    pen.strokeText(name, left, at[1]);
    pen.fillStyle = look.ink;
    pen.fillText(name, left, at[1]);
  }
}
