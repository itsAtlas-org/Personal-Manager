// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { DocumentLocation } from "./types";

const RANK: Record<DocumentLocation["state"], number> = {
  ok: 0,
  unreachable: 1,
  source_missing: 2,
};

/**
 * The copy "Open source" goes to, of a file kept in several places: the healthiest, the first one PM
 * found among equals. The twin of `locations::fetchable`, which picks the copy PM reads the text from
 * and the one `open_source` opens, so the button's label and address name the place it really goes to.
 * `null` when no place has an address.
 */
export function placeToOpen(places: DocumentLocation[]): DocumentLocation | null {
  // The list comes first-found first, and the sort is stable.
  const [best] = [...places].sort((a, b) => RANK[a.state] - RANK[b.state]);
  return best?.external_ref ? best : null;
}
