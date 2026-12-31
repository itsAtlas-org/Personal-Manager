// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Shared sort ranking for document importance (Documents table, its To review list, focus-view Files).
// Higher = more important. Archive sits below everything — below an untriaged document (null → 0) —
// so deliberately shelved files sink to the bottom when sorting by importance.

import type { Importance } from "./types";

/** The levels a user can choose, highest first. `archive` is the explicit "shelved" level, distinct from
 *  untriaged `null`: a deliberately archived document is hidden from the Map and sinks to the bottom of
 *  importance-sorted lists, while a brand-new untriaged one still shows. */
export const IMPORTANCE_LEVELS = ["high", "medium", "low", "archive"] as const;

export const IMPORTANCE_RANK: Record<string, number> = {
  high: 3,
  medium: 2,
  low: 1,
  archive: -1,
};

/** Sort weight for an importance value; untriaged (`null`) is 0, above archive. */
export const rankImportance = (imp: Importance): number => (imp ? (IMPORTANCE_RANK[imp] ?? 0) : 0);
