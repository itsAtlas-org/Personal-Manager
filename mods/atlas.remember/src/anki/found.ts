// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a file holds, in Remember's own shapes, before anything of it is kept: the sets, their cards, and what had to stay
// behind. Anki's package and a table of words (`cards.ts`, `table.ts`) both end here.

import type { Draft } from "../recall/store";
import type { Asks, Item } from "../recall/types";

export interface FoundCard {
  draft: Draft;
  /** Set aside there, so it isn't asked here either. */
  stopped: boolean;
  /** What was learnt there. Empty for a new one. */
  asks: Asks;
}

export interface FoundSet {
  title: string;
  cards: FoundCard[];
}

export interface Found {
  sets: FoundSet[];
  /** Which file in the package each picture is, by the id its cards have for it. */
  pictures: ReadonlyMap<string, string>;
  /** Cards that say nothing without their sound, and ones with an empty side. */
  onlySound: number;
  empty: number;
  /** Cards that lose something: a second picture on a side, one that isn't in the file, or a sound. */
  morePictures: number;
  noPicture: number;
  noSound: number;
}

/** The same card twice is one: what it says, without who says it or which pictures it has. */
export function signatureOf(card: Draft | Item): string | null {
  switch (card.kind) {
    case "point":
      return JSON.stringify(["point", card.front, card.back, card.frontPicture !== null]);
    case "gap":
      return JSON.stringify(["gap", card.text]);
    case "steps":
      return JSON.stringify(["steps", card.front, card.steps]);
    case "hidden":
      return JSON.stringify([
        "hidden",
        card.title,
        card.boxes.map(({ x, y, w, h }) => [x, y, w, h].map((share) => share.toFixed(3))),
      ]);
    default:
      return null;
  }
}
