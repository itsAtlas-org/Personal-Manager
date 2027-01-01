// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the kinds of the person's own places are called, in Teach and where a mod offers some.

import type { OwnPlaceKind } from "../kit/mapData";
import { say } from "../kit/lib/words";

export const PLACE_KINDS: Record<OwnPlaceKind, string> = {
  home: say("Home"),
  work: say("Work"),
  other: say("Another place"),
};
