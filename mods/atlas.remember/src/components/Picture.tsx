// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A picture on the page, with the parts that are covered. It is drawn on a canvas, because a mod's page may load no
// picture that isn't among its own files; the covers lie over it as shares of its size, so they fit at any.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import type { Shown } from "../recall/cards";
import { openPicture } from "../recall/pictures";
import type { Box } from "../recall/types";

export const placeOf = ({ x, y, w, h }: Pick<Box, "x" | "y" | "w" | "h">) => ({
  left: `${x * 100}%`,
  top: `${y * 100}%`,
  width: `${w * 100}%`,
  height: `${h * 100}%`,
});

/** The picture alone, with whatever lies over it. */
export function Canvas({
  id,
  label,
  low = false,
  fits = false,
  children,
}: {
  id: string;
  label: string;
  /** No higher than a few lines: on Focus, and in a form. */
  low?: boolean;
  /** In a low window it leaves room for the buttons under it. */
  fits?: boolean;
  children?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"opening" | "there" | "gone">("opening");
  useEffect(() => {
    let isOn = true;
    setState("opening");
    void openPicture(id).then((bitmap) => {
      const on = canvas.current;
      if (!isOn || on === null) return;
      if (bitmap !== null) {
        on.width = bitmap.width;
        on.height = bitmap.height;
        on.getContext("2d")?.drawImage(bitmap, 0, 0);
      }
      setState(bitmap === null ? "gone" : "there");
    });
    return () => {
      isOn = false;
    };
  }, [id]);
  return (
    <div className="max-w-full">
      {state !== "there" && (
        <p className="text-sm text-ink3">
          {state === "opening" ? say("Opening the picture…") : say("The picture is missing.")}
        </p>
      )}
      <div className={cn("relative w-fit max-w-full", state !== "there" && "hidden")}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          className={cn(
            "block h-auto w-auto max-w-full rounded-[var(--radius-sm)]",
            low ? "max-h-40" : fits ? "max-h-[min(26rem,45vh)]" : "max-h-[26rem]",
          )}
        />
        {state === "there" && children}
      </div>
    </div>
  );
}

/** As a question or an answer shows it. */
export function Picture({ shown: { id, covered, asked }, low }: { shown: Shown; low?: boolean }) {
  const isCovered = asked !== null && covered.includes(asked);
  return (
    <Canvas
      id={id}
      low={low}
      fits
      label={
        asked === null
          ? say("The picture of this card")
          : isCovered
            ? say("A picture with a marked part that is covered")
            : say("The picture with the marked part uncovered")
      }
    >
      {covered.map((box) => (
        <span
          key={box.n}
          aria-hidden="true"
          style={placeOf(box)}
          className={cn(
            "absolute flex items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border text-sm font-semibold",
            box === asked
              ? "border-accent-ink bg-accent text-accent-ink"
              : "border-ink4 bg-surface text-ink3",
          )}
        >
          {box === asked && "?"}
        </span>
      ))}
      {asked !== null && !isCovered && (
        <span
          aria-hidden="true"
          style={placeOf(asked)}
          className="absolute rounded-[var(--radius-sm)] border-2 border-accent ring-2 ring-surface"
        />
      )}
    </Canvas>
  );
}
