// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page knows about finding an address, as pure functions: the words for a pin, a free-text
// address's flat line, and the one line a "where they are now" row keeps. The search itself and the
// composing of an address are Rust's (`searchPlaces`, `composeAddress`): the page never writes an
// address, and never holds the service's reply beyond the dropdown it is showing.

import type { PlaceDraft, PlacePrecision } from "./types";

/** Said wherever a pin from the address search is shown (the licence asks for it). */
export const OSM_CREDIT = "© OpenStreetMap contributors";

/** The dropdown's footer. */
export const SEARCH_CREDIT = `Search by Photon · ${OSM_CREDIT}`;

/** What each precision is called in "Pinned to the building". */
const PRECISION_WORDS: Record<PlacePrecision, string> = {
  building: "the building",
  street: "the street",
  postcode: "the postcode area",
  city: "the town",
  region: "the region",
  country: "the country",
};

/** The record's pin line: "Pinned to the town", or "No pin". */
export function pinLine(place: Pick<PlaceDraft, "precision"> | null | undefined): string {
  if (!place) return "No pin";
  const words = PRECISION_WORDS[place.precision];
  return words ? `Pinned to ${words}` : "Pinned";
}

/** A free-text address with its flat: the flat as a line of its own after the first line. A blank
 *  flat changes nothing. The address stays free text; the flat only becomes a part if a pick later
 *  gives the address parts. */
export function insertFlatLine(text: string, flat: string): string {
  const line = flat.trim();
  if (line === "") return text;
  const lines = text.split("\n");
  lines.splice(1, 0, line);
  return lines.join("\n");
}

/** An address as the one line a "where they are now" row keeps: its lines joined with commas. */
export function oneLine(text: string): string {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .join(", ");
}

/** The language to ask the service for: the page's own, or none. */
export function searchLanguage(): string | null {
  return typeof navigator !== "undefined" && navigator.language ? navigator.language : null;
}
