// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The canvas under a map: as large as its box, as sharp as the screen, and drawn anew when PM's look changes.

import { useEffect, useState, type RefObject } from "react";
import { flat, type Size } from "../map/flat";
import type { Look } from "../map/paint";
import type { Shape } from "../map/shapes";
import type { Position } from "../places/world";
import { useLook, wearing } from "./wearing";

/** How large an element is, for as long as it is there. Null until it has a size. */
export function useSize(of: RefObject<HTMLElement | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useEffect(() => {
    const element = of.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [of]);
  return size;
}

/** Whether an element has been on the screen, or is about to be: a hundred small maps aren't drawn at once. */
export function useShown(of: RefObject<HTMLElement | null>): boolean {
  const [shown, setShown] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = of.current;
    if (!element || shown) return;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setShown(true);
      },
      { rootMargin: "300px" },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [of, shown]);
  return shown;
}

/** PM's colours for a map. Null until the element is there. */
export function useMapLook(of: RefObject<HTMLElement | null>): Look | null {
  const [look, setLook] = useState<Look | null>(null);
  const worn = useLook();
  useEffect(() => {
    if (!of.current) return;
    const { colour, font } = wearing(of.current);
    setLook({
      ...{ land: colour("--border2"), line: colour("--bg"), seen: colour("--accent") },
      ...{ home: colour("--ink3"), way: colour("--ink"), dot: colour("--accent-text") },
      ...{ hot: colour("--hot"), ink: colour("--ink"), halo: colour("--bg"), font: font("--ui") },
    });
  }, [of, worn]);
  return look;
}

/** The corners of a shape's box, without the far islands of a country that has some: what is larger than a fifth of
 *  its largest part counts. */
export function cornersOf({ rings }: Shape): (readonly [number, number])[] {
  const boxes = rings.map((ring) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let n = 0; n < ring.length; n += 2) {
      box[0] = Math.min(box[0], ring[n]);
      box[1] = Math.min(box[1], ring[n + 1]);
      box[2] = Math.max(box[2], ring[n]);
      box[3] = Math.max(box[3], ring[n + 1]);
    }
    return { box, area: (box[2] - box[0]) * (box[3] - box[1]) };
  });
  const most = Math.max(...boxes.map(({ area }) => area));
  return boxes
    .filter(({ area }) => area >= most / 5)
    .flatMap(({ box: [left, top, right, bottom] }) => [
      [left, top] as const,
      [right, bottom] as const,
    ]);
}

export const flats = (places: readonly { at: Position }[]) => places.map(({ at }) => flat(at));
