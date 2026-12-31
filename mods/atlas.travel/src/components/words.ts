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
import { say, sayCount } from "../../../../src/kit/lib/words";

/** "14-02-2027". Always with its year: the page lists several. */
export const dayText = (day: Day): string => formatDateFull(`${day}T12:00`);

/** "14-02-2027 to 21-02-2027, 7 nights". */
export function daysText(span: { from: Day; to: Day }): string {
  if (span.from === span.to) return dayText(span.from);
  return say("{from} to {to}, {countText}", {
    from: dayText(span.from),
    to: dayText(span.to),
    countText: countText(nights(span), "night"),
  });
}

/** "1 night", "1,204 nights". */
export function countText(
  n: number,
  of: "night" | "day" | "hour" | "town" | "photo" | "flight" | "airport" | "airline",
): string {
  const shown = { n: formatNumber(n) };
  switch (of) {
    case "night":
      return sayCount(n, "{n} night", "{n} nights", shown);
    case "day":
      return sayCount(n, "{n} day", "{n} days", shown);
    case "hour":
      return sayCount(n, "{n} hour", "{n} hours", shown);
    case "town":
      return sayCount(n, "{n} town", "{n} towns", shown);
    case "photo":
      return sayCount(n, "{n} photo", "{n} photos", shown);
    case "flight":
      return sayCount(n, "{n} flight", "{n} flights", shown);
    case "airport":
      return sayCount(n, "{n} airport", "{n} airports", shown);
    case "airline":
      return sayCount(n, "{n} airline", "{n} airlines", shown);
  }
}

/** "today", "in 12 days", or "now" for a trip that has begun. */
export function awayText(from: Day, today: Day): string {
  const days = daysBetween(today, from);
  if (days < 0) return say("now");
  if (days === 0) return say("today");
  return days === 1 ? say("tomorrow") : say("in {days} days", { days });
}

export const placeText = ({ town, country }: Place): string =>
  say("{name}, {text}", { name: town, text: countryName(country) });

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
    ? say("{formatNumber} miles", { formatNumber: formatNumber(Math.round(km / KM_A_MILE)) })
    : say("{formatNumber} km", { formatNumber: formatNumber(Math.round(km)) });
}

/** "about 43 hours": it is worked out, not known. */
export const hoursText = (hours: number): string =>
  hours === 0
    ? countText(0, "hour")
    : say("about {hours}", { hours: countText(Math.round(hours), "hour") });
