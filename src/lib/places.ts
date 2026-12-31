// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page knows about addresses, as pure functions: the words for a stored pin and a free-text
// address's flat line. Composing an address from its parts is Rust's (`composeAddress`): the page
// never writes one.

import type { PlacePrecision } from "./types";
import { say } from "../kit/lib/words";

/** Said wherever a stored pin from OpenStreetMap is shown (the licence asks for it). */
export const OSM_CREDIT = "© OpenStreetMap contributors";

/** What each precision is called in "Pinned to the building". */
const PRECISION_WORDS: Record<PlacePrecision, string> = {
  building: say("the building"),
  street: say("the street"),
  postcode: say("the postcode area"),
  city: say("the town"),
  region: say("the region"),
  country: say("the country"),
};

/** The record's pin line: "Pinned to the town". */
export function pinLine(place: { precision: PlacePrecision }): string {
  const words = PRECISION_WORDS[place.precision];
  return words ? say("Pinned to {words}", { words }) : say("Pinned");
}

/** A free-text address with its flat: the flat as a line of its own after the first line. A blank
 *  flat changes nothing. The address stays free text. */
export function insertFlatLine(text: string, flat: string): string {
  const line = flat.trim();
  if (line === "") return text;
  const lines = text.split("\n");
  lines.splice(1, 0, line);
  return lines.join("\n");
}
