// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which names and words there is room for at a zoom. A name that would stand on another one, or on a dot, is
// left out until the map is closer: whoever is joined to the most people comes first. Worked out on the
// screen's own scale, where a letter has one size at every zoom.

import type { Graph, Line } from "./graph";
import { radiusOf, type Places } from "./layout";
import { drawnRadius } from "./view";

export const NAME_PX = 12;
export const WORD_PX = 10.5;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** About how wide a text is drawn: a Chinese character is as wide as it is tall, a Latin letter about half. */
export function widthOf(text: string, px: number): number {
  let ems = 0;
  for (const letter of text)
    ems += /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(letter) ? 1 : 0.55;
  return ems * px;
}

/** Boxes that don't overlap, found again by the square of the screen they are in. */
class Room {
  private readonly squares = new Map<string, Box[]>();
  private static readonly SIDE = 64;

  private *keys({ left, right, top, bottom }: Box): Generator<string> {
    const at = (v: number) => Math.floor(v / Room.SIDE);
    for (let x = at(left); x <= at(right); x += 1) {
      for (let y = at(top); y <= at(bottom); y += 1) yield `${x} ${y}`;
    }
  }

  isFree(box: Box): boolean {
    for (const key of this.keys(box)) {
      const there = this.squares.get(key) ?? [];
      const meets = there.some(
        (b) => b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top,
      );
      if (meets) return false;
    }
    return true;
  }

  take(box: Box): void {
    for (const key of this.keys(box)) {
      const there = this.squares.get(key);
      if (there) there.push(box);
      else this.squares.set(key, [box]);
    }
  }
}

const around = (x: number, y: number, width: number, height: number): Box => ({
  left: x - width / 2,
  right: x + width / 2,
  top: y - height / 2,
  bottom: y + height / 2,
});

/** A word on a line, nearer the one it describes: "Mum" stands by the mum. */
export interface PlacedWord {
  key: string;
  line: string;
  word: string;
  /** Where it stands on the map. */
  x: number;
  y: number;
}

/** What a line's words are and where. The same word both ways ("Cousin") is said once, in the middle. */
export function wordsOn(line: Line, places: Places): PlacedWord[] {
  const [a, b] = [places.get(line.a), places.get(line.b)];
  if (!a || !b) return [];
  const said = (of: string) => [
    ...new Set(line.words.filter((w) => w.of === of && w.word !== "").map((w) => w.word)),
  ];
  const [ofA, ofB] = [said(line.a).join(", "), said(line.b).join(", ")];
  const at = (word: string, share: number): PlacedWord => ({
    key: `${line.id} ${word}`,
    line: line.id,
    word,
    x: a.x + (b.x - a.x) * share,
    y: a.y + (b.y - a.y) * share,
  });
  if (ofA === ofB) return ofA === "" ? [] : [at(ofA, 0.5)];
  return [
    ...(ofA === "" ? [] : [at(ofA, ofB === "" ? 0.42 : 0.3)]),
    ...(ofB === "" ? [] : [at(ofB, ofA === "" ? 0.58 : 0.7)]),
  ];
}

/** How far along its line a word may move for want of room: never so far that it stands by the other one. */
const NUDGES = [0, 0.08, -0.08, 0.15, -0.15];

export interface Readable {
  names: ReadonlySet<string>;
  words: readonly PlacedWord[];
}

/** `shown` is only the ones that aren't dimmed, when some are: then every one of them has a name, and their
 *  words keep clear of those. */
export function readable(
  graph: Graph,
  places: Places,
  k: number,
  nameOf: (id: string) => string,
  shown?: { dots: ReadonlySet<string>; lines: readonly Line[] },
): Readable {
  const room = new Room();
  const dots = graph.dots
    .filter(({ id }) => shown === undefined || shown.dots.has(id))
    .sort((a, b) => Number(b.kind === "you") - Number(a.kind === "you") || b.ties - a.ties);
  for (const { id, ties } of dots) {
    const at = places.get(id);
    const across = 2 * drawnRadius(radiusOf(ties), k) * k;
    if (at) room.take(around(at.x * k, at.y * k, across, across));
  }
  const names = new Set<string>();
  for (const { id, ties } of dots) {
    const at = places.get(id);
    if (!at) continue;
    const below = at.y * k + drawnRadius(radiusOf(ties), k) * k + 2 + NAME_PX / 2;
    const box = around(at.x * k, below + 1, widthOf(nameOf(id), NAME_PX) + 4, NAME_PX);
    if (shown === undefined && !room.isFree(box)) continue;
    room.take(box);
    names.add(id);
  }
  const words: PlacedWord[] = [];
  for (const line of shown?.lines ?? graph.lines) {
    const [a, b] = [places.get(line.a), places.get(line.b)];
    if (!a || !b) continue;
    for (const word of wordsOn(line, places)) {
      for (const nudge of NUDGES) {
        const [x, y] = [word.x + (b.x - a.x) * nudge, word.y + (b.y - a.y) * nudge];
        const box = around(x * k, y * k, widthOf(word.word, WORD_PX) + 4, WORD_PX + 2);
        if (!room.isFree(box)) continue;
        room.take(box);
        words.push({ ...word, x, y });
        break;
      }
    }
  }
  return { names, words };
}
