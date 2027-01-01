// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a trip shows at its top: the person's own picture, or a small map of where it went.

import { useEffect, useRef, useState } from "react";
import { cn } from "../../../../src/kit";
import type { TravelStore, Trip } from "../trips/types";
import { useShown, useSize } from "./canvas";
import { TripMap } from "./SmallMap";

/** A page may not show a picture by its address, only draw one. */
const pictureOf = (jpeg: string): Promise<ImageBitmap> =>
  createImageBitmap(
    new Blob([Uint8Array.from(atob(jpeg), (letter) => letter.charCodeAt(0))], {
      type: "image/jpeg",
    }),
  );

export function Cover({
  trip,
  store,
  names = false,
  className,
}: {
  trip: Trip;
  store: TravelStore;
  names?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const shown = useShown(box);
  const [picture, setPicture] = useState<ImageBitmap | null>(null);
  const { id, cover } = trip;
  useEffect(() => {
    if (cover === "" || !shown) return;
    let gone = false;
    void store
      .cover(id)
      .then((jpeg) => (jpeg === null ? null : pictureOf(jpeg)))
      .catch(() => null)
      .then((read) => {
        if (!gone) setPicture(read);
      });
    return () => {
      gone = true;
      setPicture(null);
    };
  }, [store, id, cover, shown]);
  useEffect(() => {
    const element = canvas.current;
    if (!element || !size || !picture) return;
    const pen = element.getContext("2d");
    if (!pen) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const [wide, high] = [Math.round(size.width * ratio), Math.round(size.height * ratio)];
    [element.width, element.height] = [wide, high];
    // All of the box, and what is too much of the picture goes at its edges.
    const scale = Math.max(wide / picture.width, high / picture.height);
    const [w, h] = [picture.width * scale, picture.height * scale];
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, (wide - w) / 2, (high - h) / 2, w, h);
  });
  return (
    <div ref={box} aria-hidden className={cn("relative overflow-hidden bg-surface", className)}>
      {picture === null ? (
        <TripMap trip={trip} lines={store.get().lines} names={names} className="h-full w-full" />
      ) : (
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
      )}
    </div>
  );
}

/** As wide or as high as a kept picture may be, and how good. That is some 100 to 200 KB. */
const KEPT = 1200;
const GOOD = 0.8;

/** A photo of the person's, small enough to keep: the letters of a JPEG. Rejects when it is no picture. */
export async function shrunk(file: Blob): Promise<string> {
  const picture = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, KEPT / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("no canvas");
  pen.imageSmoothingQuality = "high";
  // A JPEG has nothing to see through, and would be black there.
  pen.fillStyle = "white";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", GOOD).replace(/^data:image\/jpeg;base64,/, "");
}
