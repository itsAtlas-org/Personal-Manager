// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The few words more than one part of the page writes.

import { formatDateFull, formatNumber } from "../../../../src/kit/lib/format";
import { regionLocale } from "../../../../src/kit/lib/region";
import { airport, fold } from "../places/airports";
import { countryName, KM_A_MILE } from "../places/world";
import { daysBetween } from "../trips/days";
import { nights } from "../trips/trip";
import type { Day, End, Place } from "../trips/types";

/** "14-02-2027". Always with its year: the page lists several. */
export const dayText = (day: Day): string => formatDateFull(`${day}T12:00`);

/** "14-02-2027 to 21-02-2027, 7 nights". */
export function daysText(span: { from: Day; to: Day }): string {
  if (span.from === span.to) return dayText(span.from);
  return `${dayText(span.from)} to ${dayText(span.to)}, ${countText(nights(span), "night")}`;
}

/** "1 night", "1,204 nights". */
export const countText = (n: number, one: string): string =>
  `${formatNumber(n)} ${one}${n === 1 ? "" : "s"}`;

/** "today", "in 12 days", or "now" for a trip that has begun. */
export function awayText(from: Day, today: Day): string {
  const days = daysBetween(today, from);
  if (days < 0) return "now";
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

export const placeText = ({ town, country }: Place): string => `${town}, ${countryName(country)}`;

/** "London Gatwick (LGW)", "Osaka Kansai (KIX)", or the town. */
export function endText(end: End): string {
  const known = airport(end.airport);
  if (known === null) return end.town;
  const { name, town, code } = known;
  return `${fold(name).includes(fold(town)) ? name : `${town} ${name}`} (${code})`;
}

/** A distance as the region has it: miles in the United States, kilometres anywhere else. */
export function distanceText(km: number): string {
  const locale = new Intl.NumberFormat(regionLocale()).resolvedOptions().locale;
  return locale.endsWith("-US")
    ? `${formatNumber(Math.round(km / KM_A_MILE))} miles`
    : `${formatNumber(Math.round(km))} km`;
}

/** "about 43 hours": it is worked out, not known. */
export const hoursText = (hours: number): string =>
  hours === 0 ? "0 hours" : `about ${countText(Math.round(hours), "hour")}`;
