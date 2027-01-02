// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pictures of cards, each in a key of its own. A key that begins with `private-` isn't read by PM's assistant, which
// could make nothing of one. They are made small before they are kept: all that Remember has must fit in 50 MB.
//
// The page may load no picture from outside its own folder, and that goes for one it has in hand as well, so a picture
// is unpacked here and drawn on a canvas (components/Picture.tsx).

import { assumeEmpty, getStored, PmError, setStored } from "../lib/pm";
import { say } from "../../../../src/kit/lib/words";

/** As long as its longer side may be, in pixels. */
const SIDE_MOST = 1400;
/** What one may take, in bytes, before it is written as letters. */
const BYTES_MOST = 350_000;
/** How much is lost, tried in turn until it is small enough. */
const TRIES: readonly { side: number; quality: number }[] = [
  { side: SIDE_MOST, quality: 0.85 },
  { side: SIDE_MOST, quality: 0.7 },
  { side: 1000, quality: 0.7 },
  { side: 700, quality: 0.6 },
  { side: 500, quality: 0.5 },
];
/** The biggest file that is opened at all. */
export const FILE_MOST = 40 * 1024 * 1024;
/** What an unpacked picture may measure: more would take all of the memory. */
const PIXELS_MOST = 60_000_000;

const KINDS = /^image\/(?:png|jpeg|webp|gif|bmp|avif)$/;
const keyOf = (id: string): string => `private-picture-${id}`;

export class PictureError extends Error {}

export interface PictureFile {
  type: string;
  /** Its bytes as base64. */
  data: string;
}

const isPictureFile = (v: unknown): v is PictureFile =>
  typeof v === "object" &&
  v !== null &&
  "type" in v &&
  typeof v.type === "string" &&
  KINDS.test(v.type) &&
  "data" in v &&
  typeof v.data === "string" &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(v.data);

const bytesOf = ({ data }: PictureFile): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));

/** Make a picture small enough to keep: of at most so many bytes where that can be, for one of a great many. */
export async function shrink(file: Blob, most = BYTES_MOST): Promise<PictureFile> {
  if (file.size > FILE_MOST) throw new PictureError(say("That picture is too big."));
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PictureError(say("That isn't a picture Remember can open."));
  }
  try {
    const { width, height } = bitmap;
    if (width * height > PIXELS_MOST) throw new PictureError(say("That picture is too big."));
    let smallest: PictureFile | null = null;
    for (const { side, quality } of TRIES) {
      const scale = Math.min(1, side / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const pen = canvas.getContext("2d");
      if (pen === null) break;
      // A JPEG has no clear parts: they would turn black.
      pen.fillStyle = "white";
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const [, type, data] =
        /^data:([^;]+);base64,(.+)$/.exec(canvas.toDataURL("image/jpeg", quality)) ?? [];
      if (data === undefined) break;
      if (data.length * 0.75 <= most) return { type, data };
      if (data.length * 0.75 <= BYTES_MOST) smallest = { type, data };
    }
    if (smallest !== null) return smallest;
  } finally {
    bitmap.close();
  }
  throw new PictureError(say("That picture is too big."));
}

export async function keepPicture(id: string, picture: PictureFile): Promise<void> {
  assumeEmpty(keyOf(id));
  await setStored(keyOf(id), { v: 1, ...picture });
}

/** The pictures of an import are kept before the cards that show them. Their ids stand here meanwhile, so that what an
 *  import left behind, when the page went away in the middle of it, is found and goes. */
const COMING = "private-pictures-coming";

export async function beginPictures(
  ids: readonly string[],
  isShown: (id: string) => boolean,
): Promise<void> {
  await dropLeft(isShown);
  await setStored(COMING, { v: 1, ids });
}
export const endPictures = (): Promise<void> => setStored(COMING, null);

/** Take away what an import left behind, but for what a card does show. */
export async function dropLeft(isShown: (id: string) => boolean): Promise<void> {
  const left = await getStored(COMING);
  if (left === null) return;
  const ids = typeof left === "object" && "ids" in left && Array.isArray(left.ids) ? left.ids : [];
  for (const id of ids) if (typeof id === "string" && !isShown(id)) await dropPicture(id);
  await setStored(COMING, null);
}

/** Chosen in a form that isn't saved yet: shown from here, and stored once a card has it. */
const held = new Map<string, PictureFile>();
export const holdPicture = (id: string, picture: PictureFile): void => void held.set(id, picture);
export const letGo = (id: string): void => void (held.delete(id) && shown.delete(id));
export async function keepHeld(id: string): Promise<void> {
  const picture = held.get(id);
  if (picture === undefined) return;
  await keepPicture(id, picture);
  held.delete(id);
}

/** The last few that were shown, unpacked. */
const SHOWN_MOST = 12;
const shown = new Map<string, Promise<ImageBitmap | null>>();

/** One ready to draw, or null when it is gone or can't be read. */
export function openPicture(id: string): Promise<ImageBitmap | null> {
  const had = shown.get(id);
  if (had !== undefined) return had;
  const opening = (async () => {
    const stored = held.get(id) ?? (await getStored(keyOf(id)));
    if (!isPictureFile(stored)) return null;
    return createImageBitmap(new Blob([bytesOf(stored)], { type: stored.type }));
  })().catch((error: unknown) => {
    // PM was busy or gone: the next time may do better.
    if (error instanceof PmError) shown.delete(id);
    return null;
  });
  shown.set(id, opening);
  for (const [first] of shown) {
    if (shown.size <= SHOWN_MOST) break;
    shown.delete(first);
  }
  return opening;
}

/** Nothing shows it any more. */
export async function dropPicture(id: string): Promise<void> {
  shown.delete(id);
  const had = await getStored(keyOf(id));
  if (had !== null) await setStored(keyOf(id), null);
}
