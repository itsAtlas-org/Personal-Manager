// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A place that is still words: as a form holds it, and as a calendar has it.

import type { End } from "../trips/types";

/** The words, and the place they stand for once it is known which. */
export interface Typed {
  text: string;
  end: End | null;
  /** The country of a place the mod doesn't know, "" until it is chosen. */
  country: string;
}

export const NOTHING: Typed = { text: "", end: null, country: "" };

/** The place that is meant, or null when there is something left to say. */
export function endFrom({ text, end, country }: Typed): End | null {
  if (end !== null) return end;
  const town = text.trim();
  return town === "" || country === "" ? null : { airport: null, town, country };
}
