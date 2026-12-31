// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The picture of a year, to keep or to send to somebody: the map, the numbers and the countries, in PM's own colours
// and letters. It is drawn on a canvas by hand, because a page can't make a picture of itself.

import { countryShapes, drawn, hasShape, middleOf, wayPath, WIDTH } from "../places/world";
import { formatNumber } from "../../../../src/kit/lib/format";
import { sayCommas, say } from "../../../../src/kit/lib/words";
import type { Been } from "../trips/been";

/** Upright, as a phone shows it. */
export const PICTURE = { width: 1080, height: 1350 } as const;
const EDGE = 60;
const INSIDE = PICTURE.width - 2 * EDGE;
const MAP_TOP = 170;
const NUMBERS_TOP = 730;
const COLUMNS = 3;
const ROW = 116;
/** The sizes the names may have: the largest at which all of them fit, or else the smallest. */
const NAME_SIZES = [32, 28, 24, 20];

export interface Colours {
  back: string;
  ink: string;
  quiet: string;
  land: string;
  seen: string;
  way: string;
}
export interface Letters {
  head: string;
  text: string;
  number: string;
}

export interface Pictured {
  title: string;
  /** As the page has them: what it is, and how many. */
  numbers: readonly (readonly [string, string])[];
  /** The countries' names. */
  names: readonly string[];
  been: Been;
  /** Whether the ways flown are drawn. */
  ways: boolean;
}

/** What it needs of a canvas. */
export type Pen = Pick<
  CanvasRenderingContext2D,
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "font"
  | "fillRect"
  | "fillText"
  | "measureText"
  | "fill"
  | "stroke"
  | "save"
  | "restore"
  | "translate"
  | "scale"
  | "beginPath"
  | "arc"
>;

/** The largest size, up to `most`, at which the text fits. */
function sized(
  pen: Pen,
  text: string,
  font: (size: number) => string,
  most: number,
  width: number,
) {
  let size = most;
  pen.font = font(size);
  while (size > 12 && pen.measureText(text).width > width) {
    size -= 2;
    pen.font = font(size);
  }
}

type Fits = (text: string) => boolean;

/** The names in lines that fit, a comma with the name before it, and at the end how many were left out. */
function broken(names: readonly string[], left: number, fits: Fits): string[] {
  const words = sayCommas(names.map((name) => `${name}\n`))
    .split("\n")
    .reduce<string[]>((all, piece, n) => {
      if (n === 0) return [piece];
      const [, mark, rest] = /^([,、]?)\s*(.*)$/u.exec(piece) ?? ["", "", ""];
      all[all.length - 1] += mark;
      return rest === "" ? all : [...all, rest];
    }, []);
  if (left > 0) words.push(say("and {left} more", { left: formatNumber(left) }));
  const found: string[] = [];
  for (const word of words) {
    const last = found[found.length - 1] as string | undefined;
    if (last !== undefined && fits(`${last} ${word}`)) found[found.length - 1] = `${last} ${word}`;
    else found.push(word);
  }
  return found;
}

/** As many of the names as `most` lines hold. */
export function lines(names: readonly string[], most: number, fits: Fits): string[] {
  for (let shown = names.length; shown > 0; shown -= 1) {
    const found = broken(names.slice(0, shown), names.length - shown, fits);
    if (found.length <= most) return found;
  }
  return [];
}

function map(pen: Pen, { been, ways }: Pictured, colours: Colours, path: (d: string) => Path2D) {
  const seen = new Set(been.countries);
  pen.save();
  // The sea at its sides is its margin.
  pen.translate(0, MAP_TOP);
  pen.scale(PICTURE.width / WIDTH, PICTURE.width / WIDTH);
  pen.strokeStyle = colours.back;
  pen.lineWidth = 0.7;
  for (const { country, path: d } of countryShapes()) {
    const shape = path(d);
    pen.fillStyle = seen.has(country) ? colours.seen : colours.land;
    pen.fill(shape, "evenodd");
    pen.stroke(shape);
  }
  // A country too small for a shape is a dot, as on the page.
  pen.fillStyle = colours.seen;
  for (const country of been.countries) {
    const at = hasShape(country) ? null : middleOf(country);
    if (at === null) continue;
    const [x, y] = drawn(at);
    pen.beginPath();
    pen.arc(x, y, 5, 0, 2 * Math.PI);
    pen.fill();
  }
  if (ways) {
    pen.strokeStyle = colours.way;
    pen.lineWidth = 1.6;
    for (const { from, to } of been.ways) pen.stroke(path(wayPath(from, to)));
  }
  pen.restore();
}

export function drawPicture(
  pen: Pen,
  picture: Pictured,
  colours: Colours,
  letters: Letters,
  path: (d: string) => Path2D = (d) => new Path2D(d),
) {
  pen.fillStyle = colours.back;
  pen.fillRect(0, 0, PICTURE.width, PICTURE.height);
  pen.fillStyle = colours.ink;
  sized(pen, picture.title, (size) => `600 ${size}px ${letters.head}`, 64, INSIDE);
  pen.fillText(picture.title, EDGE, 124);
  map(pen, picture, colours, path);

  const column = INSIDE / COLUMNS;
  picture.numbers.forEach(([name, value], n) => {
    const x = EDGE + (n % COLUMNS) * column;
    const y = NUMBERS_TOP + Math.floor(n / COLUMNS) * ROW;
    pen.fillStyle = colours.quiet;
    sized(pen, name, (size) => `400 ${size}px ${letters.text}`, 24, column - 24);
    pen.fillText(name, x, y);
    pen.fillStyle = colours.ink;
    sized(pen, value, (size) => `600 ${size}px ${letters.number}`, 46, column - 24);
    pen.fillText(value, x, y + 48);
  });

  const top = NUMBERS_TOP + Math.ceil(picture.numbers.length / COLUMNS) * ROW + 16;
  pen.fillStyle = colours.ink;
  const fits = (text: string) => pen.measureText(text).width <= INSIDE;
  for (const size of NAME_SIZES) {
    pen.font = `400 ${size}px ${letters.text}`;
    const high = size * 1.4;
    const room = Math.floor((PICTURE.height - EDGE - top) / high) + 1;
    const smallest = size === NAME_SIZES[NAME_SIZES.length - 1];
    if (!smallest && broken(picture.names, 0, fits).length > room) continue;
    lines(picture.names, room, fits).forEach((line, n) => {
      pen.fillText(line, EDGE, top + n * high);
    });
    return;
  }
}
