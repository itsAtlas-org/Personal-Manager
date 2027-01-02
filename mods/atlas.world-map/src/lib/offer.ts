// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Saved places from Google Maps as World Map offers them for the list of the person's own places, which PM keeps and
// they tick for themselves.

import { OFFER_LIMITS } from "../../../../src/kit/mapData";
import { say } from "../../../../src/kit/lib/words";
import { offerPlaces, PmError, type PlaceOffered } from "./pm";
import type { SavedPlace } from "./saved";

export const OFFERED_MOST = OFFER_LIMITS.places;

/** A name as PM takes one: one line without the signs nobody sees, which Google's lists can have. */
const plainName = (name: string): string =>
  [...name.replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim()]
    .slice(0, OFFER_LIMITS.nameChars)
    .join("")
    .trim();

/** As many of them as PM takes at once. One that Google knows only roughly is offered as being about there. */
export const asOffered = (places: readonly SavedPlace[]): PlaceOffered[] =>
  places.slice(0, OFFERED_MOST).map(({ name, lat, lon, isExact }) => ({
    name: plainName(name) || say("No name"),
    kind: "other",
    at: [lon, lat],
    exact: isExact ? "spot" : "postcode",
  }));

/** Ask PM to show them. What went wrong, in words, or null once its window is open. */
export async function offerSaved(places: readonly SavedPlace[]): Promise<string | null> {
  try {
    await offerPlaces(asOffered(places));
    return null;
  } catch (error) {
    return error instanceof PmError ? error.message : say("PM didn't answer.");
  }
}
