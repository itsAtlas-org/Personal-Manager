// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a person's time is measured against: now, and where this computer is now, so it stays right
// while travelling. The zone PM is set to stands in only when the computer's own can't be read.

import { useNowTick } from "../../lib/useNowTick";
import { deviceTimeZone, useOptionalUserTime } from "../../theme";

/** A clock that shows minutes is checked this often, so it turns over close to the computer's. */
const CLOCK_TICK_MS = 10_000;

/** Now, and the zone here. */
export interface ZoneClock {
  now: Date;
  mine: string;
}

export function useZoneClock(periodMs = CLOCK_TICK_MS): ZoneClock {
  const user = useOptionalUserTime();
  const now = useNowTick(periodMs);
  return { now, mine: user ? (user.deviceZone ?? user.timeZone) : deviceTimeZone() };
}
