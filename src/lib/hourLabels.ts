// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hours down the side of Day and Week, on the region's clock (Settings, "Region format"), as the events
// beside them are (`formatClock`) and as Google Calendar writes them: "13:00" on a 24-hour clock, "1 PM" on a
// 12-hour one. Pure but for the region.

import { regionLocale } from "../kit/lib/region";
import { twelveHourClock } from "./format";

/** The hour lines' labels: the instants `at`, read in `zone` (this computer's when left out). A zone
 *  half an hour off keeps its minutes ("1:30 PM"). */
export function hourLabels(at: readonly Date[], zone?: string): string[] {
  const options = { timeZone: zone };
  if (!twelveHourClock()) {
    const full = new Intl.DateTimeFormat("en-GB", {
      ...options,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    return at.map((d) => full.format(d));
  }
  const region = regionLocale();
  const minutes = new Intl.DateTimeFormat("en-GB", { ...options, minute: "numeric" });
  const hour = new Intl.DateTimeFormat(region, { ...options, hour: "numeric" });
  const both = new Intl.DateTimeFormat(region, { ...options, hour: "numeric", minute: "2-digit" });
  return at.map((d) => (Number(minutes.format(d)) === 0 ? hour : both).format(d));
}
