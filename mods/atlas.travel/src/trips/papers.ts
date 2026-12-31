// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The documents of a trip: a ticket, a boarding pass, an insurance. Travel has only their titles and the keys PM
// opens them by; the person ticks them in PM's own list.

import { towns } from "./trip";
import type { Paper, Trip } from "./types";
import { readPaper } from "./stored";

/** What PM's list is asked to put first (`ui.pickDocuments`). */
export interface Wanted {
  /** Words that hardly stand anywhere but on this trip's documents. */
  sure: string[];
  words: string[];
}

/** How many of each PM takes, and how long one may be. */
const WORDS_MOST = 60;
const WORD_MOST = 100;

const some = (words: readonly string[]): string[] =>
  [...new Set(words)]
    .filter((word) => word !== "")
    .slice(0, WORDS_MOST)
    .map((word) => Array.from(word).slice(0, WORD_MOST).join(""));

/** A trip's documents name its bookings, or else its places. */
export function wantedFor(trip: Trip): Wanted {
  const { journeys, stays } = trip;
  return {
    sure: some([
      ...[...journeys, ...stays].map((part) => part.reference),
      ...journeys.map((journey) => journey.number),
    ]),
    words: some([
      ...stays.map((stay) => stay.where),
      ...towns(trip).map((place) => place.town),
      trip.name,
    ]),
  };
}

/** What the person ticked there, as `documents.picked` carries it, without what isn't a document. */
export function readPicked(payload: unknown): Paper[] {
  const documents = (payload as { documents?: unknown } | null)?.documents;
  if (!Array.isArray(documents)) return [];
  return documents.flatMap((raw: unknown) => readPaper(raw) ?? []);
}

/** The ones a trip has, and after them the ones it hasn't. A document that is there already has its title of now. */
export function withPapers(have: readonly Paper[], more: readonly Paper[]): Paper[] {
  const all = new Map([...have, ...more].map((paper) => [paper.key, paper]));
  return [...all.values()];
}
