// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the two kinds of pin look like: a drop with a round hole for an address, a flag for where somebody
// is now. The map and the page's own buttons draw them from the same outlines.
//
// The drawing library asks for a picture by name, when it first needs one. The name says all there is to
// know about it, so nothing has to be kept ready, and another theme simply asks for other names.

export type PinShape = "address" | "now";

/** The outlines, in a box of 24 by 24 that stands on the place itself with the middle of its lower side. They keep
 *  2 from each side, for the line round the chosen one. */
export const PIN_OUTLINE: Record<PinShape, string> = {
  address: "M12 22C12 22 19 14.4 19 9.2A7 7 0 0 0 5 9.2C5 14.4 12 22 12 22Z",
  now: "M10.7 22V2.5L20.5 7.2L13.3 11.4V22Z",
};
/** The hole in the drop, filled together with its outline by the even-odd rule. */
export const PIN_HOLE: Record<PinShape, string> = {
  address: "M12 12A2.8 2.8 0 1 1 12 6.4A2.8 2.8 0 0 1 12 12Z",
  now: "",
};
const BOX = 24;

export interface PinLook {
  shape: PinShape;
  isChosen: boolean;
  scale: number;
  fill: string;
  edge: string;
  /** The line round the chosen one. */
  mark: string;
}

const NAME = "pin|";

export const pinImage = ({ shape, isChosen, scale, fill, edge, mark }: PinLook): string =>
  NAME + [shape, isChosen ? 1 : 0, scale, fill, edge, mark].join("|");

/** What a picture's name says, or null when it isn't one of ours. */
export function readPinImage(name: string): PinLook | null {
  if (!name.startsWith(NAME)) return null;
  const [shape, isChosen, scale, fill, edge, mark] = name.slice(NAME.length).split("|");
  if (shape !== "address" && shape !== "now") return null;
  return { shape, isChosen: isChosen === "1", scale: Number(scale), fill, edge, mark };
}

/** The width of a pin on the map, in pixels at PM's usual text size, and of the chosen one. */
const SIZE = 30;
const CHOSEN_SIZE = 40;

/** Draw a pin. Null where the page can't draw at all. `density` is the screen's pixels to one of the page's. */
export function drawPin(look: PinLook, density: number): ImageData | null {
  const side = Math.ceil((look.isChosen ? CHOSEN_SIZE : SIZE) * look.scale * density);
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const pen = canvas.getContext("2d");
  if (!pen) return null;
  pen.scale(side / BOX, side / BOX);
  const outline = new Path2D(PIN_OUTLINE[look.shape]);
  pen.lineJoin = "round";
  if (look.isChosen) {
    pen.strokeStyle = look.mark;
    pen.lineWidth = 4;
    pen.stroke(outline);
  }
  pen.strokeStyle = look.edge;
  pen.lineWidth = look.isChosen ? 1.8 : 2.6;
  pen.stroke(outline);
  pen.fillStyle = look.edge;
  pen.fill(outline);
  pen.fillStyle = look.fill;
  pen.fill(new Path2D(PIN_OUTLINE[look.shape] + PIN_HOLE[look.shape]), "evenodd");
  return pen.getImageData(0, 0, side, side);
}
