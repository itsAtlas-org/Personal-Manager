// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What an event's "Shows as" and visibility are called, as its details and the changes that wait say them.

import { say, sayAs } from "../../../kit/lib/words";

/** busy/free/tentative/oof/elsewhere → a friendly label. */
export function showAsLabel(v: string): string {
  switch (v) {
    case "free":
      return sayAs("not busy", "Free");
    case "tentative":
      return say("Tentative");
    case "oof":
      return say("Out of office");
    case "elsewhere":
      return say("Working elsewhere");
    default:
      return say("Busy");
  }
}

/** public/private/confidential, or nothing for the calendar's own. */
export function visibilityLabel(v: unknown): string {
  switch (v) {
    case "public":
      return say("Public");
    case "private":
      return say("Private");
    case "confidential":
      return say("Confidential");
    default:
      return say("Calendar default");
  }
}
