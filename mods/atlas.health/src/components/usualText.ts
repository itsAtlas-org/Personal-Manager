// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where something lies beside the usual, in words. Never which of them is good.

import { say } from "../../../../src/kit/lib/words";
import type { Place } from "../health/usual";

const PLACES: Record<Place, string> = {
  inside: say("In your usual range"),
  above: say("Above your usual range"),
  below: say("Below your usual range"),
};
export const placeText = (place: Place): string => PLACES[place];
