// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the microphone goes on a text box. It isn't part of the box: one button for the whole window goes
// to whichever box the cursor is in, so every box has it, a mod's folder of new ones included.

import type { Field } from "./field";

export interface Spot {
  left: number;
  top: number;
  /** How much of the box's right side it takes up, for the text to keep clear of; 0 beside the box. */
  room: number;
}

/** A box narrower than this has no room for one: the shortcut still works there. */
const NARROW = 140;
/** An editor up to this wide is a note, and gives way like a box. In a page of text every line would move. */
const NOTE = 400;
const GAP = 4;

/** The part of `el` that can be seen: inside the window and everything around it that scrolls. */
function seen(el: Element): { left: number; right: number; top: number; bottom: number } {
  const { left, right, top, bottom } = el.getBoundingClientRect();
  const box = {
    left: Math.max(left, 0),
    right: Math.min(right, window.innerWidth),
    top: Math.max(top, 0),
    bottom: Math.min(bottom, window.innerHeight),
  };
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
    if (getComputedStyle(up).overflowY === "visible") continue;
    const around = up.getBoundingClientRect();
    box.top = Math.max(box.top, around.top);
    box.bottom = Math.min(box.bottom, around.bottom);
  }
  return box;
}

/** Whether nothing else lies there: a box may have a button of its own at its end. */
function isClear(x: number, y: number, field: Field, ours: Element | null): boolean {
  const top = document.elementsFromPoint(x, y).find((el) => !ours?.contains(el));
  return !!top && (top === field || field.contains(top));
}

/** The same for the button's corner, which may lie on what the box stands on: there is only something in
 *  its way if it is something else, like the grip a card is resized by. */
function isFree(x: number, y: number, field: Field, ours: Element | null): boolean {
  const top = document.elementsFromPoint(x, y).find((el) => !ours?.contains(el));
  return !top || top.contains(field) || field.contains(top);
}

/** Where a button of `size` goes on `field`; null when there is no good place. */
export function spotFor(field: Field, size: number, ours: Element | null): Spot | null {
  const box = seen(field);
  const height = box.bottom - box.top;
  if (box.right - box.left < NARROW || height < size / 2) return null;
  // In the middle of one line, in the corner of a taller box.
  const line = height < size * 2;
  const top = line ? box.top + (height - size) / 2 : box.bottom - size - GAP;
  for (let step = 0; step < 3; step++) {
    const left = box.right - (size + GAP) * (step + 1);
    if (
      isClear(left + size / 2, top + size / 2, field, ours) &&
      isFree(left + size - 1, top + size - 1, field, ours)
    ) {
      return { left, top, room: box.right - left + GAP };
    }
  }
  const left = box.right - size;
  if (box.bottom + GAP + size <= window.innerHeight) {
    return { left, top: box.bottom + GAP, room: 0 };
  }
  return box.top - GAP - size >= 0 ? { left, top: box.top - GAP - size, room: 0 } : null;
}

/** Whether `field` is a page of text, which may run under the button. */
export const isPage = (field: Field): boolean =>
  field.isContentEditable && field.clientWidth > NOTE;

/** Keeps the text of a box or a note clear of the button. Returns the way back. */
export function keepClear(field: Field, room: number): () => void {
  if (!room || isPage(field)) return () => {};
  const had = field.style.paddingRight;
  if (parseFloat(getComputedStyle(field).paddingRight) >= room) return () => {};
  const mine = `${Math.ceil(room)}px`;
  field.style.paddingRight = mine;
  return () => {
    if (field.style.paddingRight === mine) field.style.paddingRight = had;
  };
}
