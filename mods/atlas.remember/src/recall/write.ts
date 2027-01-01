// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is written in a form, and the card it makes: a question with its answer, a sentence with gaps, or steps in their
// order. The form holds all three, so that going from one shape to another loses no word.

import { gapNumbers } from "./gaps";
import { tidyLine, tidyText } from "./line";
import { pointOf, type Draft } from "./store";
import { BACK_MOST, FRONT_MOST, HOOK_MOST, PLACE_MOST, STEP_MOST, STEPS_MOST } from "./stored";
import type { Gap, Point, Steps } from "./types";

export type Shape = "point" | "gap" | "steps";

export interface Written {
  shape: Shape;
  front: string;
  back: string;
  both: boolean;
  /** The sentence, its gaps in brackets (`gaps.ts`). */
  text: string;
  /** A step on each line. */
  steps: string;
  hook: string;
  place: string;
  frontPicture: string | null;
  backPicture: string | null;
}

export const NOTHING: Written = {
  shape: "point",
  front: "",
  back: "",
  both: false,
  text: "",
  steps: "",
  hook: "",
  place: "",
  frontPicture: null,
  backPicture: null,
};

export function writtenOf(item: Point | Gap | Steps): Written {
  const all = { ...NOTHING, shape: item.kind, hook: item.hook };
  switch (item.kind) {
    case "point": {
      const { front, back, both, place, frontPicture, backPicture } = item;
      return { ...all, front, back, both, place, frontPicture, backPicture };
    }
    case "gap":
      return { ...all, text: item.text, frontPicture: item.picture };
    case "steps":
      return { ...all, front: item.front, steps: item.steps.join("\n") };
  }
}

/** A number or a dash before a step is how somebody writes a list, and no part of it. */
const MARK = /^\s*(?:\d{1,2}[.)]|[-*•])\s+/;

const stepsIn = (text: string): string[] =>
  text
    .split("\n")
    .map((one) => tidyLine(one.replace(MARK, ""), STEP_MOST))
    .filter((one) => one !== "")
    .slice(0, STEPS_MOST);

/** The card it makes, or null while something is missing. */
export function draftOf(written: Written): Draft | null {
  const { shape, both, frontPicture, backPicture } = written;
  const hook = tidyText(written.hook, HOOK_MOST);
  const front = tidyText(written.front, FRONT_MOST);
  if (shape === "gap") {
    const text = tidyText(written.text, BACK_MOST);
    return gapNumbers(text).length === 0
      ? null
      : { kind: "gap", text, hook, picture: frontPicture };
  }
  if (shape === "steps") {
    const steps = stepsIn(written.steps);
    const line = tidyLine(written.front, FRONT_MOST);
    return line === "" || steps.length < 2 ? null : { kind: "steps", front: line, steps, hook };
  }
  if (front === "" && frontPicture === null) return null;
  const back = tidyText(written.back, BACK_MOST);
  return pointOf({
    front,
    back,
    both: both && (back !== "" || backPicture !== null),
    hook,
    place: tidyLine(written.place, PLACE_MOST),
    frontPicture,
    backPicture,
  });
}
